import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, putRecord, tableCounts, listStateEvents } from './db.mjs';
import { createOpsBridge, nullableFiniteNumber } from './opsBridge.mjs';
import { sha256 } from './resourceMeta.mjs';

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

async function waitFor(fn, { timeout = 20000, interval = 150, label = 'condition' } = {}) {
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
    provenance: { source: 'phase3-ops-test', created_at: '2026-12-12T00:00:00Z' },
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
      scene: {
        ground_y: 139,
        walk_bounds: { left: 16, right: 304 },
        obstacles: [],
      },
    } : {}),
    ...extra,
  };
}

function seedRuntime(dir) {
  const descDir = join(dir, 'descriptors');
  mkdirSync(descDir, { recursive: true });
  const assets = {};
  const specs = [
    { ref: 'scene/courtyard_day@1', kind: 'scene', display_name: '白天院落', tags: ['院落', '白天', '室外'] },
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

function buildPlanResponseFromInput(directorInput) {
  const sceneRef = directorInput?.locations?.[0]?.sceneRef ?? 'scene/courtyard_day@1';
  const primaryChar = directorInput?.cast?.[0] ?? { role: '主角', id: 'actor1', assetRef: 'character/postman_eli@1' };
  return {
    runId: 'run-ops-stub',
    status: 'pass',
    findings: [],
    provenance: { modelProducedArt: false },
    modelCalls: [],
    plan: {
      title: directorInput.title || '选题立项方案',
      logline: directorInput.brief || '测试',
      shots: [{ id: 'S01', sceneId: 'SC1', durationSeconds: 4, description: '角色入场', action: '站立' }],
    },
    binding: {
      schema: 'plan-binding/1',
      scene_map: { SC1: { scene_ref: sceneRef } },
      character_map: {
        [primaryChar.role ?? '主角']: {
          instance_id: 'actor1',
          asset_ref: primaryChar.assetRef ?? 'character/postman_eli@1',
          position: { x: 160, y: 139 },
          facing: 'right',
          action: 'idle',
        },
      },
      prop_map: {},
      event_map: { S01: [] },
      camera_map: { S01: [{ id: 'cam-S01', start: 0, duration: 120, action: 'fixed', position: { x: 160, y: 90 } }] },
      transition_map: { S01: 'cut' },
    },
    timeline: {
      schema: 'director-timeline/1',
      fps: 30,
      totalFrames: 120,
      shots: [{ shotId: 'S01', startFrame: 0, endFrame: 120, durationFrames: 120, events: [] }],
    },
  };
}

async function startDirectorStub() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const body = text ? JSON.parse(text) : {};
      calls.push({ method: req.method, url: req.url, body });
      if (req.method === 'POST' && req.url === '/v1/plans') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(buildPlanResponseFromInput(body.input)));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, calls, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function startMockOpsServer(expectedToken = 'test-ops-token') {
  const tasks = [
    {
      task_id: '00000000-0000-4000-8000-000000000001',
      workflow_id: 'W0',
      project_id: null,
      status: 'succeeded',
      created_at: '2026-12-12T01:00:00Z',
      stages: {
        ideate: {
          status: 'succeeded',
          data: {
            planner: { provenance: 'rules-v1' },
            candidates: [
              { topic: '下雨天邮差给流浪猫撑伞', angle: '无对白微动作转折', score: 9.2, based_on: ['item-1'] },
            ],
          },
        },
      },
    },
    {
      task_id: '00000000-0000-4000-8000-000000000007',
      workflow_id: 'W7',
      project_id: null,
      status: 'waiting_approval',
      created_at: '2026-12-12T02:00:00Z',
      input: { job_id: 'job-w7-sample' },
      stages: {
        platform_preflight: { status: 'succeeded', data: { preview_id: 'prev-1' } },
      },
    },
    {
      task_id: '00000000-0000-4000-8000-000000000008',
      workflow_id: 'W8',
      project_id: null,
      status: 'succeeded',
      created_at: '2026-12-12T03:00:00Z',
      stages: {
        collect_metrics: { status: 'succeeded', data: { available: 1, total: 1 } },
      },
    },
  ];

  const schedules = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: '每日 W0 采集',
      workflow_id: 'W0',
      cron: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      enabled: true,
      last_run_at: null,
      next_run_at: '2026-12-13T01:00:00Z',
    },
  ];

  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      calls.push({ method: req.method, path: url.pathname + url.search, body });

      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ready: true, service: 'mock-ops' }));
        return;
      }

      if (req.headers['x-ops-key'] !== expectedToken) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'OPS_KEY_INVALID', code: 'OPS_KEY_INVALID' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/internal/ops/overview') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ counts: { W0: { succeeded: 1 }, W7: { waiting_approval: 1 } }, schedules, active: [] }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/internal/ops/tasks') {
        const wf = url.searchParams.get('workflow_id');
        const filtered = wf ? tasks.filter(t => t.workflow_id === wf) : tasks;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ tasks: filtered, count: filtered.length }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/internal/ops/tasks') {
        const id = `aaaaaaaa-aaaa-4aaa-8aaa-${String(tasks.length + 1).padStart(12, '0')}`;
        const created = {
          task_id: id,
          workflow_id: body.workflow_id,
          project_id: body.project_id ?? null,
          status: 'queued',
          input: body.input ?? {},
          stages: {},
          created_at: new Date().toISOString(),
        };
        tasks.unshift(created);
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ task: created, reused: false }));
        return;
      }

      const runMatch = /^\/internal\/ops\/tasks\/([^/]+)\/run$/.exec(url.pathname);
      if (req.method === 'POST' && runMatch) {
        const task = tasks.find(t => t.task_id === runMatch[1]);
        if (!task) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }
        task.status = task.workflow_id === 'W7' ? 'waiting_approval' : 'succeeded';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ task, results: [{ stage: 'mock', status: 'ok' }] }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/internal/ops/schedules') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ schedules }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/internal/ops/schedules') {
        const sched = {
          id: `22222222-2222-4222-8222-${String(schedules.length + 1).padStart(12, '0')}`,
          name: body.name,
          workflow_id: body.workflow_id,
          cron: body.cron,
          timezone: 'Asia/Shanghai',
          enabled: body.enabled !== false,
          last_run_at: null,
          next_run_at: '2026-12-13T02:00:00Z',
        };
        schedules.push(sched);
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ schedule: sched }));
        return;
      }

      const schedActionMatch = /^\/internal\/ops\/schedules\/([^/]+)\/(pause|resume|run)$/.exec(url.pathname);
      if (req.method === 'POST' && schedActionMatch) {
        const [, sid, action] = schedActionMatch;
        const sched = schedules.find(s => s.id === sid);
        if (!sched) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }
        if (action === 'pause') {
          sched.enabled = false;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ schedule: sched }));
          return;
        }
        if (action === 'resume') {
          sched.enabled = true;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ schedule: sched }));
          return;
        }
        const runTask = {
          task_id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(tasks.length + 1).padStart(12, '0')}`,
          workflow_id: sched.workflow_id,
          schedule_id: sched.id,
          status: 'queued',
          created_at: new Date().toISOString(),
        };
        tasks.unshift(runTask);
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ task: runTask, reused: false }));
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unknown route' }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, calls, tasks, schedules, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function startMockDouyinServer() {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ready: true, cli: { status: 'ok', version: '1.0.12' } }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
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

// ─── 1. Additive DB Tables ──────────────────────────────────────────────────

test('P3-3 单元测试：SQLite 增量运营表与 tableCounts 完整保留旧表', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-ops-db-'));
  const db = openDatabase(dir);
  try {
    const counts = tableCounts(db);
    assert.equal(counts.ops_topic_leads, 0);
    assert.equal(counts.ops_publish_ledger, 0);
    assert.equal(counts.ops_metrics_feedback, 0);
    assert.equal(counts.jobs, 0);
    assert.equal(counts.projects, 0);
    assert.equal(counts.reference_analyses, 0);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── 2. Unit: Metrics null preservation & Manual Publish Validation ─────────

test('P3-3 单元测试：W8 指标严格保留 null（绝不强转 0），W7 手动发布校验 jobId 存在并写事件', () => {
  assert.equal(nullableFiniteNumber(undefined), null);
  assert.equal(nullableFiniteNumber(null), null);
  assert.equal(nullableFiniteNumber(''), null);
  assert.equal(nullableFiniteNumber('   '), null);
  assert.equal(nullableFiniteNumber('abc'), null);
  assert.equal(nullableFiniteNumber(Number.NaN), null);
  assert.equal(nullableFiniteNumber(0), 0);
  assert.equal(nullableFiniteNumber('0'), 0);
  assert.equal(nullableFiniteNumber(42.5), 42.5);

  const dir = mkdtempSync(join(tmpdir(), 'p3-ops-unit-'));
  const db = openDatabase(dir);
  try {
    const bridge = createOpsBridge({ db, runtime: dir, project: dir });

    assert.throws(
      () => bridge.addTopicLead({ topic: '   ' }),
      err => err.status === 400 && err.code === 'TOPIC_REQUIRED',
    );

    assert.throws(
      () => bridge.recordManualPublish({ jobId: 'missing-job-id', title: '测试' }),
      err => err.status === 404 && err.code === 'JOB_NOT_FOUND',
    );

    const jobId = 'aaaaaaaa-1111-4111-8111-111111111111';
    putRecord(db, 'jobs', jobId, {
      id: jobId,
      status: 'succeeded',
      input: { projectId: 'proj-1', brief: '测试成片' },
    });

    const ledger = bridge.recordManualPublish({
      jobId,
      title: '邮差送信短片',
      platformItemId: 'dy-item-998',
      publishUrl: 'https://www.douyin.com/video/998',
      notes: '人工发布并勾选 AI 标识',
    });
    assert.equal(ledger.method, 'manual_backfill');
    assert.equal(ledger.cliAutoPublish, false);
    assert.equal(ledger.aiLabel, true);
    assert.equal(ledger.projectId, 'proj-1');

    const metrics = bridge.recordMetrics({
      ledgerId: ledger.id,
      playCount: undefined,
      completionRate: '',
      diggCount: 25,
      commentCount: null,
      shareCount: 0,
      note: '首日仅看到点赞与分享，播放/完播未采集',
    });
    assert.equal(metrics.playCount, null);
    assert.equal(metrics.completionRate, null);
    assert.equal(metrics.commentCount, null);
    assert.equal(metrics.diggCount, 25);
    assert.equal(metrics.shareCount, 0);
    assert.equal(metrics.jobId, jobId);
    assert.equal(metrics.platformItemId, 'dy-item-998');

    const events = listStateEvents(db, { jobId });
    assert.equal(events.some(e => e.type === 'ops.publish.recorded'), true);
    assert.equal(events.some(e => e.type === 'ops.metrics.recorded'), true);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── 3. HTTP Integration: Offline Ops & Douyin Honest Degradation ───────────

test('P3-3 HTTP 集成测试（离线场景）：Ops 8788 与 Douyin 8120 离线时诚实返回离线状态与 503，不伪造能力', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p3-ops-offline-'));
  const opsDataDir = join(runtimeDir, 'ops-data');
  mkdirSync(opsDataDir, { recursive: true });
  seedRuntime(runtimeDir);

  const deadOpsPort = await freePort();
  const deadDouyinPort = await freePort();
  const studioPort = await freePort();

  // Seed read-only ops.sqlite + publish/records.jsonl + metrics/latest.json to test local read fallback
  const opsDbFile = join(opsDataDir, 'ops.sqlite');
  const opsDb = new DatabaseSync(opsDbFile);
  opsDb.exec(`
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, project_id TEXT, schedule_id TEXT,
      trigger_type TEXT NOT NULL, status TEXT NOT NULL, current_stage TEXT, started_at TEXT,
      finished_at TEXT, retry_count INTEGER NOT NULL DEFAULT 0, error_code TEXT, error TEXT,
      idempotency_key TEXT, input TEXT NOT NULL, stages TEXT NOT NULL, artifact_refs TEXT NOT NULL,
      warnings TEXT NOT NULL DEFAULT '[]', parent_task_id TEXT, confirm TEXT NOT NULL DEFAULT '{}',
      resume INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  opsDb.prepare(`INSERT INTO tasks (id, workflow_id, trigger_type, status, input, stages, artifact_refs, created_at, updated_at)
    VALUES (?, 'W0', 'manual', 'succeeded', '{}', ?, '[]', '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')`)
    .run('w0-offline-1', JSON.stringify({
      ideate: { status: 'succeeded', data: { candidates: [{ topic: '离线只读库中的 W0 选题', angle: '测试角度', score: 8.5 }] } },
    }));
  opsDb.close();

  const publishJsonl = join(opsDataDir, 'records.jsonl');
  writeFileSync(publishJsonl, `${JSON.stringify({ task_id: 'w7-1', job_id: 'j-1', published: false, reason: 'UNSUPPORTED_CAPABILITY' })}\n`);
  const metricsJson = join(opsDataDir, 'latest.json');
  writeFileSync(metricsJson, JSON.stringify({ archived_at: '2026-12-12T00:00:00Z', available: 0, total: 0, items: [] }));

  const child = spawn(process.execPath, ['studio/server.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(studioPort),
      STUDIO_BIND: '127.0.0.1',
      STUDIO_RUNTIME: runtimeDir,
      STUDIO_PROJECT: REPO_ROOT,
      STUDIO_TEST_PIPELINE: 'fake',
      STUDIO_STATE_MODEL: 'v1',
      STUDIO_OPS: `http://127.0.0.1:${deadOpsPort}`,
      STUDIO_OPS_FALLBACK: `http://127.0.0.1:${deadOpsPort}`,
      STUDIO_OPS_DB: opsDbFile,
      STUDIO_OPS_TOKEN_FILE: join(opsDataDir, 'missing.token'),
      STUDIO_DOUYIN: `http://127.0.0.1:${deadDouyinPort}`,
      STUDIO_OPS_PUBLISH_JSONL: publishJsonl,
      STUDIO_OPS_METRICS_JSON: metricsJson,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await stopChild(child);
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => (await fetch(`${base}/api/state/meta`).catch(() => null))?.ok === true, { label: 'Studio server 启动' });

  // SPA /operations fallback
  const spaRes = await api(base, 'GET', '/operations');
  assert.equal(spaRes.status, 200);
  assert.match(spaRes.headers.get('content-type') ?? '', /text\/html/);

  // Douyin offline status + honest 501 capabilities
  const dyRes = await api(base, 'GET', '/api/douyin/status');
  assert.equal(dyRes.status, 200);
  assert.equal(dyRes.body.online, false);
  assert.equal(dyRes.body.ready, false);
  assert.equal(dyRes.body.cliVersion, '1.0.12');
  assert.equal(dyRes.body.capabilities.auth, 'offline');
  assert.equal(dyRes.body.capabilities.publishConfirm, 'unsupported_501');
  assert.equal(dyRes.body.capabilities.search, 'unsupported_501');
  assert.match(dyRes.body.limitationNote, /501 UNSUPPORTED_CAPABILITY/);

  // Overview honest offline
  const ovRes = await api(base, 'GET', '/api/ops/overview');
  assert.equal(ovRes.status, 200);
  assert.equal(ovRes.body.ops.online, false);
  assert.equal(ovRes.body.ops.ready, false);
  assert.equal(ovRes.body.douyin.online, false);

  // Schedules honest unavailable
  const schedRes = await api(base, 'GET', '/api/ops/schedules');
  assert.equal(schedRes.status, 200);
  assert.equal(schedRes.body.available, false);
  assert.deepEqual(schedRes.body.schedules, []);

  // Proxy mutations honestly fail 503 when Ops/Douyin offline
  const collectErr = await api(base, 'POST', '/api/ops/w0', { action: 'collect', source: 'manual', items: [{ title: 'x' }] });
  assert.equal(collectErr.status, 503);

  const schedCreateErr = await api(base, 'POST', '/api/ops/schedules', { workflow_id: 'W0', cron: '0 9 * * *' });
  assert.equal(schedCreateErr.status, 503);

  const schedCtrlErr = await api(base, 'POST', '/api/ops/schedules/11111111-1111-4111-8111-111111111111/pause', {});
  assert.equal(schedCtrlErr.status, 503);

  const preflightErr = await api(base, 'POST', '/api/ops/w7/preflight', { jobId: 'j-1' });
  assert.equal(preflightErr.status, 503);

  // Fallback reads from ops.sqlite / records.jsonl / latest.json still work offline
  const w0Offline = await api(base, 'GET', '/api/ops/w0');
  assert.equal(w0Offline.status, 200);
  assert.equal(w0Offline.body.opsAvailable, false);
  assert.equal(w0Offline.body.opsSource, 'ops_sqlite_readonly');
  assert.equal(w0Offline.body.w0Candidates.some(c => c.topic === '离线只读库中的 W0 选题'), true);

  const w7Offline = await api(base, 'GET', '/api/ops/w7');
  assert.equal(w7Offline.status, 200);
  assert.equal(w7Offline.body.jsonlRecords.length, 1);
  assert.equal(w7Offline.body.jsonlRecords[0].reason, 'UNSUPPORTED_CAPABILITY');

  const w8Offline = await api(base, 'GET', '/api/ops/w8');
  assert.equal(w8Offline.status, 200);
  assert.equal(w8Offline.body.latestSnapshot?.archived_at, '2026-12-12T00:00:00Z');
});

// ─── 4. HTTP Integration: Mock Ops 8788 + Mock Douyin 8120 + Full Workflows ──

test('P3-3 HTTP 集成测试（在线 Mock）：W0 采集/采纳立项 + 定时控制 + W7 台账/预检 + W8 指标保留 null', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p3-ops-online-'));
  const opsDataDir = join(runtimeDir, 'ops-data');
  mkdirSync(opsDataDir, { recursive: true });
  seedRuntime(runtimeDir);

  const tokenFile = join(opsDataDir, 'ops.token');
  writeFileSync(tokenFile, 'test-ops-token');
  const publishJsonl = join(opsDataDir, 'records.jsonl');
  writeFileSync(publishJsonl, `${JSON.stringify({ task_id: '00000000-0000-4000-8000-000000000007', job_id: 'j-prev', published: false, reason: 'UNSUPPORTED_CAPABILITY' })}\n`);
  const metricsJson = join(opsDataDir, 'latest.json');
  writeFileSync(metricsJson, JSON.stringify({ archived_at: '2026-12-12T03:00:00Z', available: 1, total: 1, items: [{ item_id: 'dy-1', metrics: { digg_count: 10 } }] }));

  const mockOps = await startMockOpsServer('test-ops-token');
  const mockDouyin = await startMockDouyinServer();
  const directorStub = await startDirectorStub();
  const studioPort = await freePort();

  const child = spawn(process.execPath, ['studio/server.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(studioPort),
      STUDIO_BIND: '127.0.0.1',
      STUDIO_RUNTIME: runtimeDir,
      STUDIO_PROJECT: REPO_ROOT,
      STUDIO_TEST_PIPELINE: 'fake',
      STUDIO_STATE_MODEL: 'v1',
      DIRECTOR_AGENT_URL: directorStub.baseUrl,
      DIRECTOR_API_TOKEN: 'phase3-ops-key',
      STUDIO_OPS: mockOps.baseUrl,
      STUDIO_OPS_FALLBACK: mockOps.baseUrl,
      STUDIO_OPS_TOKEN_FILE: tokenFile,
      STUDIO_DOUYIN: mockDouyin.baseUrl,
      STUDIO_OPS_PUBLISH_JSONL: publishJsonl,
      STUDIO_OPS_METRICS_JSON: metricsJson,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await stopChild(child);
    mockOps.server.close();
    mockOps.server.closeAllConnections?.();
    mockDouyin.server.close();
    mockDouyin.server.closeAllConnections?.();
    directorStub.server.close();
    directorStub.server.closeAllConnections?.();
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => (await fetch(`${base}/api/state/meta`).catch(() => null))?.ok === true, { label: 'Studio server 启动' });

  // 4a. Overview & Douyin status online
  const ovRes = await api(base, 'GET', '/api/ops/overview');
  assert.equal(ovRes.status, 200);
  assert.equal(ovRes.body.ops.online, true);
  assert.equal(ovRes.body.ops.ready, true);
  assert.equal(ovRes.body.ops.tokenValid, true);
  assert.equal(ovRes.body.douyin.online, true);
  assert.equal(ovRes.body.douyin.capabilities.auth, 'available');
  assert.equal(ovRes.body.douyin.capabilities.publishConfirm, 'unsupported_501');
  assert.equal(ovRes.body.douyin.capabilities.search, 'unsupported_501');

  // 4b. W0 list + manual lead + collect + adopt with autoPlan
  const w0List1 = await api(base, 'GET', '/api/ops/w0');
  assert.equal(w0List1.status, 200);
  assert.equal(w0List1.body.opsAvailable, true);
  assert.equal(w0List1.body.w0Candidates.length, 1);

  const leadRes = await api(base, 'POST', '/api/ops/w0', {
    action: 'lead',
    topic: '老街修表匠修好旧怀表',
    angle: '用齿轮特写串联回忆',
    source: 'manual',
    score: 9.5,
    notes: '适合 20 秒像素短片',
  });
  assert.equal(leadRes.status, 201, leadRes.text);
  assert.equal(leadRes.body.topic, '老街修表匠修好旧怀表');

  const collectRes = await api(base, 'POST', '/api/ops/w0', {
    action: 'collect',
    source: 'manual',
    items: [{ item_id: 'm1', title: '巷口猫面包店' }],
  });
  assert.equal(collectRes.status, 202, collectRes.text);
  assert.equal(collectRes.body.task.workflow_id, 'W0');

  const adoptRes = await api(base, 'POST', '/api/ops/w0/adopt', {
    leadId: leadRes.body.id,
    script: '邮差伊莱走进院落，停下脚步递出包裹。',
    autoPlan: true,
    planningMode: 'deterministic',
  });
  assert.equal(adoptRes.status, 201, adoptRes.text);
  assert.ok(adoptRes.body.project?.id);
  assert.ok(adoptRes.body.script?.id);
  assert.ok(adoptRes.body.plan?.id);
  assert.equal(adoptRes.body.lead.adoptedProjectId, adoptRes.body.project.id);

  // 4c. Schedules list / create / pause / resume / run
  const schedList = await api(base, 'GET', '/api/ops/schedules');
  assert.equal(schedList.status, 200);
  assert.equal(schedList.body.available, true);
  assert.equal(schedList.body.schedules.length, 1);

  const schedCreate = await api(base, 'POST', '/api/ops/schedules', {
    workflow_id: 'W8',
    name: '每日 W8 回收',
    cron: '30 21 * * *',
  });
  assert.equal(schedCreate.status, 201, schedCreate.text);
  const schedId = schedCreate.body.schedule.id;

  const pauseRes = await api(base, 'POST', `/api/ops/schedules/${schedId}/pause`, {});
  assert.equal(pauseRes.status, 200);
  assert.equal(pauseRes.body.schedule.enabled, false);

  const resumeRes = await api(base, 'POST', `/api/ops/schedules/${schedId}/resume`, {});
  assert.equal(resumeRes.status, 200);
  assert.equal(resumeRes.body.schedule.enabled, true);

  const runRes = await api(base, 'POST', `/api/ops/schedules/${schedId}/run`, {});
  assert.equal(runRes.status, 200);
  assert.equal(runRes.body.task.workflow_id, 'W8');

  // 4d. W7 manual publish backfill + preflight + list merge
  // First create a real job in Studio via fake pipeline
  const prodRes = await api(base, 'POST', '/api/plans/story', {
    title: '台账测试短片',
    script: '邮差伊莱走进院落。',
    planningMode: 'deterministic',
    autoApprove: true,
    autoPreview: false,
  });
  assert.equal(prodRes.status, 201, prodRes.text);

  const jobCreate = await api(base, 'POST', '/api/jobs', {
    mode: 'plan',
    projectId: prodRes.body.project.id,
    planVersionId: prodRes.body.plan.id,
    scriptVersionId: prodRes.body.script.id,
  });
  assert.equal(jobCreate.status, 202, jobCreate.text);
  const realJobId = jobCreate.body.id;

  const w7Post = await api(base, 'POST', '/api/ops/w7', {
    jobId: realJobId,
    title: '邮差与院落（AI动画）',
    platformItemId: 'aweme-778899',
    publishUrl: 'https://www.douyin.com/video/778899',
    notes: '手工上传并勾选 AI 生成标识',
  });
  assert.equal(w7Post.status, 201, w7Post.text);
  assert.equal(w7Post.body.method, 'manual_backfill');
  assert.equal(w7Post.body.cliAutoPublish, false);
  assert.equal(w7Post.body.aiLabel, true);

  const preflightRes = await api(base, 'POST', '/api/ops/w7/preflight', {
    jobId: realJobId,
    title: '预检测试',
  });
  assert.equal(preflightRes.status, 202, preflightRes.text);
  assert.equal(preflightRes.body.task.workflow_id, 'W7');

  const w7List = await api(base, 'GET', '/api/ops/w7');
  assert.equal(w7List.status, 200);
  assert.equal(w7List.body.entries.length, 1);
  assert.equal(w7List.body.jsonlRecords.length, 1);
  assert.ok(w7List.body.w7Tasks.length >= 2);

  // 4e. W8 metrics backfill preserving null for missing playCount & completionRate
  const w8Post = await api(base, 'POST', '/api/ops/w8', {
    ledgerId: w7Post.body.id,
    diggCount: 66,
    commentCount: '',
    shareCount: 0,
    note: '官方未提供完播率与播放量',
  });
  assert.equal(w8Post.status, 201, w8Post.text);
  assert.equal(w8Post.body.playCount, null, '缺失 playCount 必须严格保留为 null');
  assert.equal(w8Post.body.completionRate, null, '缺失 completionRate 必须严格保留为 null');
  assert.equal(w8Post.body.commentCount, null, '空字符串 commentCount 必须严格保留为 null');
  assert.equal(w8Post.body.diggCount, 66);
  assert.equal(w8Post.body.shareCount, 0);

  const w8List = await api(base, 'GET', '/api/ops/w8');
  assert.equal(w8List.status, 200);
  assert.equal(w8List.body.entries.length, 1);
  assert.equal(w8List.body.entries[0].playCount, null);
  assert.equal(w8List.body.entries[0].completionRate, null);
  assert.ok(w8List.body.latestSnapshot);
  assert.ok(w8List.body.w8Tasks.length >= 1);
});

test('P3-3 回归测试：nullableFiniteNumber 严禁把布尔值或数组强转为 0/1', () => {
  assert.equal(nullableFiniteNumber(false), null);
  assert.equal(nullableFiniteNumber(true), null);
  assert.equal(nullableFiniteNumber([]), null);
  assert.equal(nullableFiniteNumber({}), null);
  assert.equal(nullableFiniteNumber(0), 0);
});
