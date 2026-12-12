import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase, insertVersioned, getRecord, readRev, saveVersioned } from './db.mjs';
import { projectApi } from './projects.mjs';
import { buildManualDirectorPlan, DIRECTOR_PLAN_FORMAT, LEGACY_DSL_FORMAT } from './planSupport.mjs';
import { createPreviewQueue, inspectPreviewTarget, patchPlanPreview } from './previewQueue.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitFor(fn, { timeout = 20000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error(`${label} 超时${lastError ? `：${lastError.message}` : ''}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise(r => child.once('exit', r)),
    new Promise(r => setTimeout(r, 4000)),
  ]);
  if (child.exitCode === null && process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  }
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeDescriptor(ref, kind, extra = {}) {
  const assetId = ref.split('@')[0];
  return {
    schema: 'asset-descriptor/1',
    asset_id: assetId,
    version: 1,
    kind,
    status: 'approved',
    display_name: extra.display_name ?? assetId,
    tags: extra.tags ?? [kind],
    provenance: { source: 'phase2-preview-test', created_at: '2026-12-11T00:00:00Z' },
    canvas: { width: 32, height: 32, pixels_per_unit: 1, scale: 1 },
    origin: { anchor: 'foot_anchor', local: [16, 31] },
    bounds: { left: -8, top: -30, right: 8, bottom: 0 },
    facing: { default: 'right', supported: ['left', 'right'], mirror: true },
    actions: kind === 'character'
      ? [
          { id: 'idle', display_name: '待机', frames: 16, fps: 30, loop: true },
          { id: 'walk', display_name: '行走', frames: 24, fps: 30, loop: true },
        ]
      : [],
    ...(kind === 'scene' ? {
      scene: { ground_y: 139, walk_bounds: { left: 16, right: 304 }, obstacles: [] },
    } : {}),
    ...extra,
  };
}

function seedRuntime(dir) {
  const descDir = join(dir, 'descriptors');
  mkdirSync(descDir, { recursive: true });
  const assets = {};
  const specs = [
    { ref: 'scene/courtyard_day@1', kind: 'scene', display_name: '白天院落', tags: ['院落', '白天'] },
    { ref: 'character/postman_eli@1', kind: 'character', display_name: '邮差伊莱', tags: ['邮差', '送信'] },
  ];
  for (const spec of specs) {
    const desc = makeDescriptor(spec.ref, spec.kind, { display_name: spec.display_name, tags: spec.tags });
    const descPath = join(descDir, `${spec.ref.replace(/[@/]/g, '_')}.json`);
    const descText = JSON.stringify(desc, null, 2);
    writeFileSync(descPath, descText);
    assets[spec.ref] = {
      ref: spec.ref,
      asset_id: spec.ref.split('@')[0],
      version: 1,
      kind: spec.kind,
      display_name: spec.display_name,
      content_hash: sha256(Buffer.from(spec.ref)),
      descriptor_path: descPath,
      descriptor_sha256: sha256(Buffer.from(descText)),
      descriptor_status: 'approved',
      descriptor_missing: false,
      production_eligible: true,
      quarantined: false,
    };
  }
  writeFileSync(join(dir, 'asset-index.json'), JSON.stringify({ schema: 'asset-index/1', assets }, null, 2));
}

function makeSampleLegacyDsl() {
  return {
    dsl: 'director-dsl',
    version: '0.1',
    project: { title: 'legacy-preview', fps: 30 },
    scenes: [{ id: 'SC1', asset: 'scene/courtyard_day@1', groundY: 139 }],
    cast: [{ id: 'actor1', asset: 'character/postman_eli@1', x: 160, y: 139 }],
    timeline: [{ id: 'S01', scene: 'SC1', start: 0, end: 60, intent: '站立', camera: [{ action: 'fixed' }], events: [] }],
  };
}

// 1x1 valid PNG bytes
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function startStubRenderer(runtimeDir, { failAll = false, delayMs = 25 } = {}) {
  const calls = [];
  let inFlightRender = 0;
  let maxConcurrentRender = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', async () => {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ready: !failAll, busy: inFlightRender > 0 }));
        return;
      }
      const match = /^\/(compile-plan|compile|render)\/([a-f0-9-]{36})$/.exec(req.url ?? '');
      if (!match || req.method !== 'POST') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      const [, action, jobId] = match;
      calls.push({ action, jobId, key: req.headers['x-studio-key'] ?? '' });
      if (failAll) {
        res.writeHead(422, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'stub renderer forced failure' }));
        return;
      }

      const jobDir = join(runtimeDir, 'jobs', jobId);
      if (action === 'compile-plan') {
        if (!existsSync(join(jobDir, 'plan.json')) || !existsSync(join(jobDir, 'binding.json'))) {
          res.writeHead(422, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'missing plan.json or binding.json' }));
          return;
        }
        writeFileSync(join(jobDir, 'ir.json'), JSON.stringify({ project: { fps: 30, frame_count: 60 }, assets: [] }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ fps: 30, frames: 60, canvas: { width: 1920, height: 1080 }, assets: [] }));
        return;
      }

      if (action === 'compile') {
        if (!existsSync(join(jobDir, 'dsl.json'))) {
          res.writeHead(422, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'missing dsl.json' }));
          return;
        }
        writeFileSync(join(jobDir, 'ir.json'), JSON.stringify({ project: { fps: 30, frame_count: 45 }, assets: [] }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ fps: 30, frames: 45, canvas: { width: 320, height: 180 }, assets: [] }));
        return;
      }

      if (action === 'render') {
        if (inFlightRender > 0) {
          res.writeHead(422, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Godot 正在渲染，稍后可重试' }));
          return;
        }
        inFlightRender += 1;
        maxConcurrentRender = Math.max(maxConcurrentRender, inFlightRender);
        try {
          await new Promise(r => setTimeout(r, delayMs));
          const ir = JSON.parse(readFileSync(join(jobDir, 'ir.json'), 'utf8'));
          const framesCount = Number(ir.project?.frame_count ?? 60);
          const framesDir = join(runtimeDir, 'renders', jobId, 'attempt-1', 'frames');
          mkdirSync(framesDir, { recursive: true });
          writeFileSync(join(framesDir, 'frame00000000.png'), TINY_PNG);
          const rootHash = sha256(TINY_PNG);
          writeFileSync(
            join(jobDir, 'render-manifest.json'),
            JSON.stringify({
              manifest: 'render-manifest/1',
              fps: 30,
              total_frames: framesCount,
              frames_sha256_root: rootHash,
              status: 'pass',
              frames: { dir: framesDir, count: framesCount },
            }),
          );
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            frames: framesCount,
            hash: rootHash,
            directory: `renders/${jobId}/attempt-1/frames`,
          }));
        } finally {
          inFlightRender -= 1;
        }
      }
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    server,
    calls,
    getMaxConcurrentRender: () => maxConcurrentRender,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

async function api(base, method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      'x-studio-request': '1',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: response.status, headers: response.headers, body: json, text };
}

async function startDirectorStub() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const body = text ? JSON.parse(text) : {};
      if (req.method === 'POST' && req.url === '/v1/plans') {
        const input = body.input ?? {};
        const sceneRef = input.locations?.[0]?.sceneRef ?? 'scene/courtyard_day@1';
        const primaryChar = input.cast?.[0] ?? { role: '主角', id: 'actor1', assetRef: 'character/postman_eli@1' };
        const charRef = primaryChar.assetRef ?? 'character/postman_eli@1';
        const charRole = primaryChar.role ?? '主角';
        const result = {
          runId: 'run-p2-stub',
          status: 'pass',
          findings: [],
          provenance: { modelProducedArt: false },
          modelCalls: [],
          plan: {
            title: input.title || '故事自动方案',
            logline: input.brief || '自动生成',
            shots: [{ id: 'S01', sceneId: 'SC1', durationSeconds: 2, description: '角色入场', action: '站立' }],
          },
          binding: {
            schema: 'plan-binding/1',
            scene_map: { SC1: { scene_ref: sceneRef } },
            character_map: {
              [charRole]: {
                instance_id: 'actor1',
                asset_ref: charRef,
                position: { x: 110, y: 139 },
                facing: 'right',
                action: 'idle',
              },
            },
            prop_map: {},
            event_map: { S01: [] },
            camera_map: { S01: [{ id: 'cam-S01', start: 0, duration: 60, action: 'fixed', position: { x: 160, y: 90 } }] },
            transition_map: { S01: 'cut' },
          },
          timeline: {
            schema: 'director-timeline/1',
            fps: 30,
            totalFrames: 60,
            shots: [{ shotId: 'S01', startFrame: 0, endFrame: 60, durationFrames: 60, events: [] }],
          },
        };
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

// ─── Unit Tests ──────────────────────────────────────────────────────────────

test('P2-1 单元测试：patchPlanPreview 在并发 status 变更（STATE_CONFLICT）时重试并保留 status=approved', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2-cas-'));
  const db = openDatabase(dir);
  try {
    const planId = randomUUID();
    const built = buildManualDirectorPlan({ title: '并发安全测试' });
    insertVersioned(db, 'plan_versions', planId, {
      id: planId,
      projectId: randomUUID(),
      versionNo: 1,
      planFormat: DIRECTOR_PLAN_FORMAT,
      plan: built.plan,
      binding: built.binding,
      timeline: built.timeline,
      status: 'draft',
      preview: null,
    });

    let raced = false;
    const updated = patchPlanPreview(db, planId, {
      status: 'ready',
      job_id: randomUUID(),
      frames: 120,
      real_godot: true,
      simulated: false,
    }, {
      onBeforeSave(attempt, latest, rev) {
        if (attempt === 0 && !raced) {
          raced = true;
          saveVersioned(db, 'plan_versions', planId, { ...latest, status: 'approved' }, rev);
        }
      },
    });

    assert.equal(raced, true);
    assert.equal(updated.status, 'approved', '并发确认状态绝不能被 preview 回写覆盖');
    assert.equal(updated.preview.status, 'ready');
    assert.equal(updated.preview.frames, 120);
    assert.equal(readRev(db, 'plan_versions', planId), 2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-1 单元测试：inspectPreviewTarget 区分 director-plan/1、legacy dsl 与不支持的方案', () => {
  const built = buildManualDirectorPlan({ title: '检查' });
  const dirPlan = inspectPreviewTarget({
    planFormat: DIRECTOR_PLAN_FORMAT,
    plan: built.plan,
    binding: built.binding,
    timeline: built.timeline,
  });
  assert.equal(dirPlan.mode, 'director-plan');

  const schemaPlan = inspectPreviewTarget({
    schema: 'director-plan/1',
    shots: built.plan.shots,
    binding: built.binding,
  });
  assert.equal(schemaPlan.mode, 'director-plan');

  const dslPlan = inspectPreviewTarget({
    planFormat: LEGACY_DSL_FORMAT,
    dsl: makeSampleLegacyDsl(),
  });
  assert.equal(dslPlan.mode, 'legacy-dsl');

  assert.throws(
    () => inspectPreviewTarget({ id: 'x', plan: { title: 'no binding' }, dsl: null }),
    err => err.status === 400 && err.code === 'PREVIEW_UNSUPPORTED_PLAN',
  );
});

test('P2-1 单元测试：previewQueue 串行 FIFO 调度（并发触发不撞 422）且支持 legacy/director-plan 与失败无假帧', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'p2-queue-'));
  seedRuntime(dir);
  const db = openDatabase(dir);
  const stub = await startStubRenderer(dir, { delayMs: 30 });
  t.after(() => {
    db.close();
    stub.server.close();
    stub.server.closeAllConnections?.();
    rmSync(dir, { recursive: true, force: true });
  });

  const projectId = randomUUID();
  const built = buildManualDirectorPlan({ title: '队列测试' });
  const p1 = randomUUID();
  const p2 = randomUUID();
  const p3 = randomUUID();

  insertVersioned(db, 'plan_versions', p1, {
    id: p1, projectId, versionNo: 1, planFormat: DIRECTOR_PLAN_FORMAT,
    plan: built.plan, binding: built.binding, timeline: built.timeline, status: 'draft', preview: null,
  });
  insertVersioned(db, 'plan_versions', p2, {
    id: p2, projectId, versionNo: 2, planFormat: LEGACY_DSL_FORMAT,
    dsl: makeSampleLegacyDsl(), status: 'draft', preview: null,
  });
  insertVersioned(db, 'plan_versions', p3, {
    id: p3, projectId, versionNo: 3, planFormat: DIRECTOR_PLAN_FORMAT,
    plan: built.plan, binding: built.binding, timeline: built.timeline, status: 'draft', preview: null,
  });

  const queue = createPreviewQueue({
    db,
    runtime: dir,
    getRenderUrl: () => stub.baseUrl,
    key: 'test-key',
    busyRetries: 0,
  });

  const [e1, e2, e3] = [queue.enqueue(p1), queue.enqueue(p2), queue.enqueue(p3)];
  assert.equal(e1.status, 'queued');
  assert.equal(e2.status, 'queued');
  assert.equal(e3.status, 'queued');
  assert.equal(queue.status().pendingCount, 3);

  const [r1, r2, r3] = await Promise.all([e1.promise, e2.promise, e3.promise]);
  assert.equal(stub.getMaxConcurrentRender(), 1, '渲染必须严格串行，同时最多 1 个 render');
  assert.equal(r1.status, 'ready');
  assert.equal(r2.status, 'ready');
  assert.equal(r3.status, 'ready');

  const renderOrder = stub.calls.filter(c => c.action === 'render').map(c => c.jobId);
  assert.deepEqual(renderOrder, [e1.previewJobId, e2.previewJobId, e3.previewJobId]);

  const compileForP1 = stub.calls.find(c => c.jobId === e1.previewJobId && c.action !== 'render');
  const compileForP2 = stub.calls.find(c => c.jobId === e2.previewJobId && c.action !== 'render');
  assert.equal(compileForP1.action, 'compile-plan');
  assert.equal(compileForP2.action, 'compile');
  assert.equal(existsSync(join(dir, 'jobs', e1.previewJobId, 'asset-index.json')), true);
  assert.equal(existsSync(join(dir, 'jobs', e2.previewJobId, 'dsl.json')), true);

  const stored2 = getRecord(db, 'plan_versions', p2);
  assert.equal(stored2.preview.status, 'ready');
  assert.equal(stored2.preview.frames, 45);
  assert.equal(stored2.preview.real_godot, true);
  assert.equal(stored2.preview.simulated, false);

  // 未配置或不可达渲染器：标记 failed，不伪造帧
  const offlineQueue = createPreviewQueue({
    db,
    runtime: dir,
    getRenderUrl: () => 'http://127.0.0.1:1',
    key: 'test-key',
    requestTimeoutMs: 1500,
    busyRetries: 0,
  });
  const eFail = offlineQueue.enqueue(p3);
  const rFail = await eFail.promise;
  assert.equal(rFail.status, 'failed');
  const storedFail = getRecord(db, 'plan_versions', p3);
  assert.equal(storedFail.preview.status, 'failed');
  assert.equal(storedFail.preview.real_godot, true);
  assert.ok(storedFail.preview.error);
});

// ─── HTTP Integration Tests against studio/server.mjs ────────────────────────

test('P2-1 HTTP 集成测试：manual/generate/story 自动预演 + POST /api/plans/:id/preview + legacy/blocked/offline', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p2-http-'));
  seedRuntime(runtimeDir);
  const stub = await startStubRenderer(runtimeDir, { delayMs: 25 });
  const directorStub = await startDirectorStub();
  const studioPort = await freePort();
  const logs = [];
  const child = spawn(process.execPath, ['studio/server.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(studioPort),
      STUDIO_BIND: '127.0.0.1',
      STUDIO_RUNTIME: runtimeDir,
      STUDIO_PROJECT: REPO_ROOT,
      STUDIO_RENDER: stub.baseUrl,
      STUDIO_TEST_PIPELINE: 'fake',
      STUDIO_STATE_MODEL: 'v1',
      DIRECTOR_AGENT_URL: directorStub.baseUrl,
      DIRECTOR_API_TOKEN: 'p2-test-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', d => logs.push(String(d)));
  child.stderr?.on('data', d => logs.push(String(d)));

  t.after(async () => {
    await stopChild(child);
    stub.server.close();
    stub.server.closeAllConnections?.();
    directorStub.server.close();
    directorStub.server.closeAllConnections?.();
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => {
    const res = await fetch(`${base}/api/state/meta`).catch(() => null);
    return res?.ok === true;
  }, { label: 'Studio server 启动' });

  const projRes = await api(base, 'POST', '/api/projects', { name: 'P2-1 预演测试项目', brief: '测试自动预演' });
  assert.equal(projRes.status, 201, projRes.text);
  const projectId = projRes.body.id;

  // 1) POST /api/plans/manual 自动触发预演
  const manualRes = await api(base, 'POST', '/api/plans/manual', {
    projectId,
    title: '自动预演手动方案',
    sceneRef: 'scene/courtyard_day@1',
    characters: [{ id: 'eli', role: '邮差', assetRef: 'character/postman_eli@1', x: 120, y: 139 }],
    shots: [{ id: 'S01', durationSeconds: 2, description: '站定', cameraAction: 'fixed' }],
  });
  assert.equal(manualRes.status, 201, manualRes.text);
  assert.ok(manualRes.body.preview?.job_id, '201 应立即带出排队中的 preview.job_id');

  const readyManual = await waitFor(async () => {
    const r = await api(base, 'GET', `/api/plans/${manualRes.body.id}`);
    return r.body?.preview?.status === 'ready' ? r.body : null;
  }, { label: 'manual 方案预演完成' });
  assert.equal(readyManual.preview.frames, 60);
  assert.equal(readyManual.preview.real_godot, true);
  assert.equal(readyManual.preview.simulated, false);

  const manifestRes = await api(base, 'GET', `/api/preview/${readyManual.preview.job_id}/manifest`);
  assert.equal(manifestRes.status, 200, manifestRes.text);
  assert.equal(manifestRes.body.frames, 60);

  const frameRes = await fetch(`${base}/api/preview/${readyManual.preview.job_id}/frame/0`);
  assert.equal(frameRes.status, 200);
  assert.match(frameRes.headers.get('content-type') ?? '', /image\/png/);

  // 2) autoPreview: false 不自动触发
  const skipRes = await api(base, 'POST', '/api/plans/manual', {
    projectId,
    title: '跳过自动预演',
    autoPreview: false,
    sceneRef: 'scene/courtyard_day@1',
    characters: [{ id: 'eli', role: '邮差', assetRef: 'character/postman_eli@1', x: 120, y: 139 }],
  });
  assert.equal(skipRes.status, 201);
  assert.equal(skipRes.body.preview, null);

  // 手动通过 POST /api/plans/:id/preview 触发，并同时并发 PUT status='approved'
  const triggerRes = await api(base, 'POST', `/api/plans/${skipRes.body.id}/preview`, {});
  assert.equal(triggerRes.status, 202, triggerRes.text);
  assert.ok(['queued', 'rendering', 'ready'].includes(triggerRes.body.status));
  assert.ok(triggerRes.body.previewJobId);

  const approveRes = await api(base, 'PUT', `/api/plans/${skipRes.body.id}`, { status: 'approved' });
  assert.equal(approveRes.status, 200, approveRes.text);

  const readyTriggered = await waitFor(async () => {
    const r = await api(base, 'GET', `/api/plans/${skipRes.body.id}`);
    return r.body?.preview?.status === 'ready' ? r.body : null;
  }, { label: '手动触发预演完成' });
  assert.equal(readyTriggered.status, 'approved', '后台预演回写不得覆盖已确认状态');

  // 3) POST /api/plans/story 自动触发预演
  const storyRes = await api(base, 'POST', '/api/plans/story', {
    projectId,
    title: '故事自动预演',
    script: '邮差：早安！这封信请收好。',
    planningMode: 'deterministic',
  });
  assert.equal(storyRes.status, 201, storyRes.text);
  const readyStory = await waitFor(async () => {
    const r = await api(base, 'GET', `/api/plans/${storyRes.body.plan.id}`);
    return r.body?.preview?.status === 'ready' ? r.body : null;
  }, { label: 'story 方案预演完成' });
  assert.equal(readyStory.preview.real_godot, true);

  // 4) POST /api/plans/generate（blocked 不触发；正常触发）
  const genRes = await api(base, 'POST', '/api/plans/generate', {
    projectId,
    planningMode: 'deterministic',
    directorInput: {
      schema: 'director-input/1',
      title: '生成自动预演',
      brief: '院落测试',
      script: '邮差走进院落。',
      cast: [{ id: 'postman_eli', role: '邮差', kind: 'character', assetRef: 'character/postman_eli@1', requiresActions: ['idle'] }],
      locations: [{ key: 'SC1', name: '白天院落', sceneRef: 'scene/courtyard_day@1' }],
      durationTargetSeconds: { min: 6, max: 12 },
      production: true,
    },
  });
  assert.equal(genRes.status, 201, genRes.text);
  if (genRes.body.validation?.status !== 'blocked') {
    const readyGen = await waitFor(async () => {
      const r = await api(base, 'GET', `/api/plans/${genRes.body.id}`);
      return r.body?.preview?.status === 'ready' ? r.body : null;
    }, { label: 'generate 方案预演完成' });
    assert.equal(readyGen.preview.real_godot, true);
  }

  // 5) Legacy DSL 方案触发预演 -> 走 /compile/:id + /render/:id
  const legacyPlanRes = await api(base, 'POST', '/api/plans', {
    projectId,
    source: 'import',
    dsl: makeSampleLegacyDsl(),
  });
  assert.equal(legacyPlanRes.status, 201, legacyPlanRes.text);
  const legacyTrigger = await api(base, 'POST', `/api/plans/${legacyPlanRes.body.id}/preview`, {});
  assert.equal(legacyTrigger.status, 202, legacyTrigger.text);
  const readyLegacy = await waitFor(async () => {
    const r = await api(base, 'GET', `/api/plans/${legacyPlanRes.body.id}`);
    return r.body?.preview?.status === 'ready' ? r.body : null;
  }, { label: 'legacy DSL 预演完成' });
  assert.equal(readyLegacy.preview.frames, 45);
  assert.ok(
    stub.calls.some(c => c.jobId === legacyTrigger.body.previewJobId && c.action === 'compile'),
    'legacy DSL 必须走 /compile/:id',
  );

  // 6) 不支持预演的方案（缺少 dsl 与 binding）返回 400 PREVIEW_UNSUPPORTED_PLAN
  const unsupportedId = randomUUID();
  const directDb = openDatabase(runtimeDir);
  try {
    insertVersioned(directDb, 'plan_versions', unsupportedId, {
      id: unsupportedId,
      projectId,
      versionNo: 99,
      planFormat: LEGACY_DSL_FORMAT,
      dsl: null,
      plan: null,
      binding: null,
      timeline: null,
      status: 'draft',
    });
  } finally {
    directDb.close();
  }
  const unsupportedRes = await api(base, 'POST', `/api/plans/${unsupportedId}/preview`, {});
  assert.equal(unsupportedRes.status, 400, unsupportedRes.text);
  assert.equal(unsupportedRes.body.code, 'PREVIEW_UNSUPPORTED_PLAN');

  const notFoundRes = await api(base, 'POST', `/api/plans/${randomUUID()}/preview`, {});
  assert.equal(notFoundRes.status, 404);

  // 7) 真实集成：校验 stub 服务只出现单并发
  assert.equal(stub.getMaxConcurrentRender(), 1, `logs: ${logs.join('')}`);
});

// ─── Optional Live Godot Renderer Integration Test (127.0.0.1:18767) ────────

test('P2-1 实机 Godot 渲染器集成探测（http://127.0.0.1:18767 可用时真实编译并渲染）', { timeout: 120000 }, async (t) => {
  const health = await fetch('http://127.0.0.1:18767/health', { signal: AbortSignal.timeout(1500) })
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null);
  const realRuntime = resolve(REPO_ROOT, '.studio-runtime');
  const keyFile = join(realRuntime, 'worker.key');
  if (!health?.ready || health?.busy || !existsSync(keyFile)) {
    t.skip('宿主 Godot 渲染器 127.0.0.1:18767 未就绪或正忙，跳过实机渲染探测');
    return;
  }

  const workerKey = readFileSync(keyFile, 'utf8').trim();
  const tempDbDir = mkdtempSync(join(tmpdir(), 'p2-live-db-'));
  const db = openDatabase(tempDbDir);
  let previewJobId = null;

  t.after(() => {
    db.close();
    rmSync(tempDbDir, { recursive: true, force: true });
    if (previewJobId) {
      rmSync(join(realRuntime, 'jobs', previewJobId), { recursive: true, force: true });
      rmSync(join(realRuntime, 'renders', previewJobId), { recursive: true, force: true });
    }
  });

  const projectId = randomUUID();
  const planId = randomUUID();
  const built = buildManualDirectorPlan({
    title: 'Phase2 实机预演验证',
    sceneRef: 'scene/courtyard_day@1',
    characters: [{ id: 'courier', role: '邮差', assetRef: 'character/postman_eli@1', x: 110, y: 139, action: 'walk' }],
    shots: [{ id: 'S01', durationFrames: 30, description: '实机短镜头', cameraAction: 'fixed', moveToX: 140 }],
  });

  insertVersioned(db, 'plan_versions', planId, {
    id: planId,
    projectId,
    versionNo: 1,
    planFormat: DIRECTOR_PLAN_FORMAT,
    plan: built.plan,
    binding: built.binding,
    timeline: built.timeline,
    status: 'draft',
    preview: null,
  });

  const queue = createPreviewQueue({
    db,
    runtime: realRuntime,
    getRenderUrl: () => 'http://127.0.0.1:18767',
    key: workerKey,
    busyRetries: 1,
  });

  const queued = queue.enqueue(planId);
  previewJobId = queued.previewJobId;
  const result = await queued.promise;
  assert.equal(result.status, 'ready', `实机 Godot 预演失败: ${result.error ?? ''}`);
  assert.ok(result.preview.frames >= 30);
  assert.ok(result.preview.hash);
  assert.equal(result.preview.real_godot, true);
  assert.equal(result.preview.simulated, false);
  assert.equal(existsSync(join(realRuntime, 'jobs', previewJobId, 'render-manifest.json')), true);
});
