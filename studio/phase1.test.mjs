import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from './db.mjs';
import { projectApi } from './projects.mjs';
import { assetCatalog, assetDetail, sha256 } from './resourceMeta.mjs';
import { extractDialogueFromScript, matchAssetsForStory, orchestrateStoryPlan } from './storyOrchestrator.mjs';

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
    provenance: { source: 'phase1-test', created_at: '2026-12-11T00:00:00Z' },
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
    { ref: 'prop/letter@1', kind: 'prop', display_name: '信件', tags: ['信', '信封'] },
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
  const charRef = primaryChar.assetRef ?? 'character/postman_eli@1';
  const charRole = primaryChar.role ?? '主角';
  return {
    runId: 'run-stub-1',
    status: 'pass',
    findings: [],
    provenance: { modelProducedArt: false },
    modelCalls: [],
    plan: {
      title: directorInput.title || '故事自动方案',
      logline: directorInput.brief || '自动生成',
      shots: [{ id: 'S01', sceneId: 'SC1', durationSeconds: 4, description: '角色入场', action: '站立' }],
    },
    binding: {
      schema: 'plan-binding/1',
      scene_map: { SC1: { scene_ref: sceneRef } },
      character_map: {
        [charRole]: {
          instance_id: 'actor1',
          asset_ref: charRef,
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
        const result = buildPlanResponseFromInput(body.input);
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, calls, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function api(base, method, path, body, headers = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      'x-studio-request': '1',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: response.status, headers: response.headers, body: json, text };
}

// ─── Unit Tests: P1-2 resourceMeta overrides ───────────────────────────────

test('P1-2 单元测试：assetCatalog / assetDetail 合并 overrides，archived 后从 production 过滤', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phase1-meta-'));
  try {
    seedRuntime(dir);
    const overrides = new Map([
      ['character/postman_eli@1', {
        id: 'character/postman_eli@1',
        name: '自定义邮差名称',
        notes: '已保存备注',
        archived: true,
        tags: ['邮差', '自定义标签'],
      }],
    ]);

    const prodWithoutOverrides = await assetCatalog({ runtimeDir: dir });
    assert.equal(prodWithoutOverrides.length, 3, '不传 overrides 时保持向后兼容');

    const prodWithOverrides = await assetCatalog({ runtimeDir: dir, include: 'production', overrides });
    assert.equal(prodWithOverrides.some(a => a.id === 'character/postman_eli@1'), false, '归档资产必须从 production 列表剔除');

    const allWithOverrides = await assetCatalog({ runtimeDir: dir, include: 'all', overrides });
    const eli = allWithOverrides.find(a => a.id === 'character/postman_eli@1');
    assert.ok(eli);
    assert.equal(eli.name, '自定义邮差名称');
    assert.equal(eli.displayName, '自定义邮差名称');
    assert.equal(eli.notes, '已保存备注');
    assert.equal(eli.archived, true);
    assert.equal(eli.availability.state, 'archived');
    assert.equal(eli.production, false);
    assert.deepEqual(eli.tags, ['邮差', '自定义标签']);

    const detail = await assetDetail({ runtimeDir: dir, id: 'character/postman_eli@1', overrides });
    assert.equal(detail.name, '自定义邮差名称');
    assert.equal(detail.archived, true);
    assert.equal(detail.availability.state, 'archived');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Unit Tests: P1-3 dialogue extraction & asset matching ──────────────────

test('P1-3 单元测试：extractDialogueFromScript 纯描写返回 null，超长多句严格限幅 <= 24x250', () => {
  const pureProse = '傍晚的院落里，邮差沿着小路走入。\n镜头一：老人站在屋檐下等待。\n场景：农家院落，光线渐暗。';
  assert.equal(extractDialogueFromScript(pureProse), null, '纯舞台描写不应强行提取台词');

  const lines = [];
  for (let i = 1; i <= 30; i++) {
    const longClause = `第${i}句，` + '这是一段比较长的对白内容，'.repeat(24) + '请收好这封信！';
    lines.push(`邮差：${longClause}`);
  }
  const extracted = extractDialogueFromScript(lines.join('\n'));
  assert.ok(extracted);
  assert.ok(extracted.lines.length <= 24, `句数应 <= 24，实际 ${extracted.lines.length}`);
  for (const line of extracted.lines) {
    assert.ok(line.length >= 1 && line.length <= 250, `单句长度应 <= 250，实际 ${line.length}`);
  }
});

test('P1-3 单元测试：orchestrateStoryPlan 在无可用场景/角色时抛出 409', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phase1-story-err-'));
  const db = openDatabase(dir);
  try {
    await assert.rejects(
      () => orchestrateStoryPlan({ script: '邮差走进院子。' }, {
        db,
        runtime: dir,
        projectApi,
        assetCatalogFn: async () => [],
        resourceOverrides: () => new Map(),
        readAssetIndexSafe: async () => null,
        readCapabilitiesSafe: async () => null,
        readSceneGeometry: async () => ({}),
        requestPlanFn: async () => { throw new Error('should not be called'); },
        directorModelConfigFn: () => null,
      }),
      error => error.status === 409 && error.code === 'NO_EXECUTABLE_SCENE',
    );
    assert.throws(
      () => matchAssetsForStory([{ id: 'scene/courtyard_day@1', kind: 'scene', executable: true, production: true }], { script: '测试' }),
      error => error.status === 409 && error.code === 'NO_EXECUTABLE_CHARACTER',
    );
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Full HTTP Integration Tests (P1-1 ~ P1-5) ──────────────────────────────

test('Phase 1 HTTP 集成测试：P1-1 项目CRUD + P1-2 资产持久化/删除 + P1-3 故事一键规划 + P1-4 角色状态 + P1-5 SPA Fallback', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'phase1-http-'));
  seedRuntime(runtimeDir);
  const directorStub = await startDirectorStub();
  const n8nStub = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise(r => n8nStub.listen(0, '127.0.0.1', r));
  const n8nUrl = `http://127.0.0.1:${n8nStub.address().port}/webhook/stub`;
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
      STUDIO_N8N: n8nUrl,
      STUDIO_TEST_PIPELINE: 'fake',
      STUDIO_STATE_MODEL: 'v1',
      DIRECTOR_AGENT_URL: directorStub.baseUrl,
      DIRECTOR_API_TOKEN: 'phase1-test-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', d => logs.push(String(d)));
  child.stderr?.on('data', d => logs.push(String(d)));

  t.after(async () => {
    await stopChild(child);
    n8nStub.close();
    n8nStub.closeAllConnections?.();
    directorStub.server.close();
    directorStub.server.closeAllConnections?.();
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => {
    const res = await fetch(`${base}/api/state/meta`).catch(() => null);
    return res?.ok === true;
  }, { label: 'Studio server 启动' });

  // ---- P1-5: SPA Fallback & MIME & API Isolation ----
  for (const spaPath of ['/projects', '/projects/abc-123/workbench', '/review', '/assets', '/settings']) {
    const page = await api(base, 'GET', spaPath);
    assert.equal(page.status, 200, `${spaPath} 应返回 200 index.html，实际: ${page.status} ${logs.join('')}`);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    assert.match(page.text, /<!doctype html|<html/i);
  }
  for (const missingAsset of ['/assets/missing.js', '/assets/missing.mjs', '/assets/missing.css', '/missing.svg', '/missing.woff2']) {
    const res = await api(base, 'GET', missingAsset);
    assert.equal(res.status, 404, `不存在的静态文件 ${missingAsset} 必须返回 404，不能回退 index.html`);
  }
  const missingApi = await api(base, 'GET', '/api/does-not-exist');
  assert.equal(missingApi.status, 404);
  assert.equal(typeof missingApi.body, 'object');
  const missingUpload = await api(base, 'GET', '/uploads/nonexistent.png');
  assert.equal(missingUpload.status, 404);

  // ---- P1-4: Role Categories & Legacy Settings Deprecation ----
  const bindings = await api(base, 'GET', '/api/agent-bindings');
  assert.equal(bindings.status, 200);
  assert.equal(bindings.body.director.wired, true);
  assert.equal(bindings.body.director.roleCategory, 'live');
  assert.equal(bindings.body.reviewer.roleCategory, 'live');
  assert.equal(bindings.body.script_writer.wired, false);
  assert.equal(bindings.body.script_writer.roleCategory, 'extended');
  assert.equal(bindings.body.video_reviewer.roleCategory, 'extended');

  const pool = await api(base, 'GET', '/api/model-pool');
  assert.equal(pool.status, 200);
  assert.equal(pool.body.roles.director.roleCategory, 'live');
  assert.equal(pool.body.roles.script_writer.roleCategory, 'extended');

  const readiness = await api(base, 'GET', '/api/model-readiness');
  assert.equal(readiness.status, 200);
  assert.equal(readiness.body.roles.director.roleCategory, 'live');
  assert.equal(readiness.body.roles.optimizer.roleCategory, 'extended');

  const settings = await api(base, 'GET', '/api/settings');
  assert.equal(settings.status, 200);
  assert.equal(settings.body.director.deprecated, true);
  assert.equal(settings.body.director.managedBy, '/api/agent-bindings');
  assert.equal(settings.body.reviewer.deprecated, true);
  assert.equal(settings.body.voice.deprecated, undefined);
  const voiceSave = await api(base, 'POST', '/api/settings/voice', { url: 'http://127.0.0.1:5000', model: 'cosyvoice' });
  assert.equal(voiceSave.status, 200);

  // ---- P1-2: Production Asset Override Persistence & Reference Upload/Register/Delete ----
  const eliId = 'character/postman_eli@1';
  const eliSave = await api(base, 'PATCH', `/api/resources/${encodeURIComponent(eliId)}`, {
    name: '送信邮差（改名测试）',
    notes: '这是持久化后的备注',
    archived: true,
    tags: ['邮差', '持久化'],
  });
  assert.equal(eliSave.status, 200, eliSave.text);
  assert.equal(eliSave.body.name, '送信邮差（改名测试）');
  assert.equal(eliSave.body.notes, '这是持久化后的备注');
  assert.equal(eliSave.body.archived, true);
  assert.equal(eliSave.body.availability.state, 'archived');

  const prodList = await api(base, 'GET', '/api/resources');
  assert.equal(prodList.body.some(item => item.id === eliId), false, '归档后的生产资产不应出现在默认 production 列表');

  const allList = await api(base, 'GET', '/api/resources?include=all');
  const eliReloaded = allList.body.find(item => item.id === eliId);
  assert.ok(eliReloaded);
  assert.equal(eliReloaded.name, '送信邮差（改名测试）');
  assert.equal(eliReloaded.notes, '这是持久化后的备注');
  assert.equal(eliReloaded.archived, true);

  const eliMeta = await api(base, 'GET', `/api/resources/${encodeURIComponent(eliId)}?meta=1`);
  assert.equal(eliMeta.status, 200);
  assert.equal(eliMeta.body.name, '送信邮差（改名测试）');

  // 取消归档，让后续 P1-3 故事编排可以使用该角色
  const eliUnarchive = await api(base, 'PUT', `/api/resources/${encodeURIComponent(eliId)}`, { archived: false });
  assert.equal(eliUnarchive.status, 200);
  assert.equal(eliUnarchive.body.archived, false);

  // 索引资产禁止物理删除 + /register 路径不会与带斜杠 ID 冲突
  const eliDelete = await api(base, 'DELETE', `/api/resources/${encodeURIComponent(eliId)}`);
  assert.equal(eliDelete.status, 409);
  assert.equal(eliDelete.body.code, 'ASSET_INDEX_PROTECTED');

  const eliRegister = await api(base, 'POST', `/api/resources/${eliId}/register`, { reviewStatus: 'pending_review' });
  assert.equal(eliRegister.status, 409, '带 / 的资产 ID 走 /register 不应被当成 404');
  assert.equal(eliRegister.body.code, 'ASSET_INDEX_PROTECTED');

  // 上传参考图片 + 元数据 + register + 物理删除
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const uploaded = await api(base, 'POST', '/api/resources', {
    filename: 'concept.png',
    base64: pngBytes.toString('base64'),
    name: '场景参考图',
    kind: '参考图',
    category: 'concept',
    notes: '初版氛围图',
    registerForReview: true,
  });
  assert.equal(uploaded.status, 201, uploaded.text);
  assert.ok(uploaded.body.id);
  assert.equal(uploaded.body.suffix, '.png');
  assert.ok(uploaded.body.sha256);
  assert.equal(uploaded.body.uploaded, true);
  assert.equal(uploaded.body.reviewStatus, 'pending_review');
  assert.equal(uploaded.body.notes, '初版氛围图');

  const registered = await api(base, 'POST', `/api/resources/${uploaded.body.id}/register`, {
    reviewStatus: 'approved_reference',
    notes: '已核对参考图',
  });
  assert.equal(registered.status, 200);
  assert.equal(registered.body.reviewStatus, 'approved_reference');
  assert.equal(registered.body.production, false, '参考图审定后仍不可冒充 Godot 可执行资产');

  const uploadPath = join(runtimeDir, 'uploads', `${uploaded.body.id}.png`);
  assert.equal(existsSync(uploadPath), true);
  const deletedUpload = await api(base, 'DELETE', `/api/resources/${uploaded.body.id}`);
  assert.equal(deletedUpload.status, 200);
  assert.equal(deletedUpload.body.deleted, true);
  assert.equal(existsSync(uploadPath), false, '物理文件应被删除');
  const afterDelete = await api(base, 'GET', `/api/resources/${uploaded.body.id}?meta=1`);
  assert.equal(afterDelete.status, 404);

  // ---- P1-3: One-Click Story Orchestration ----
  const longDialogue = Array.from({ length: 28 }, (_, i) => `邮差：第${i + 1}句台词，${'很长的一段说明文字'.repeat(20)}，请收信！`).join('\n');
  const storyRes = await api(base, 'POST', '/api/plans/story', {
    title: '故事一键入流测试',
    script: longDialogue,
    planningMode: 'deterministic',
    autoApprove: true,
  });
  assert.equal(storyRes.status, 201, storyRes.text);
  assert.ok(storyRes.body.project?.id);
  assert.equal(storyRes.body.project.activeVersionId, storyRes.body.plan.id);
  assert.ok(storyRes.body.script?.id);
  assert.equal(storyRes.body.plan.planFormat, 'director-plan/1');
  assert.equal(storyRes.body.plan.status, 'approved');
  assert.equal(storyRes.body.matchedAssets.scene.id, 'scene/courtyard_day@1');
  assert.equal(storyRes.body.matchedAssets.characters[0].id, eliId);
  assert.ok(storyRes.body.plan.dialogue.lines.length <= 24);
  for (const line of storyRes.body.plan.dialogue.lines) {
    assert.ok(line.length <= 250);
  }

  // 直接用生成的方案提交 POST /api/jobs，不得出现 400 台词/缺少 cast 等错误
  const storyJob = await api(base, 'POST', '/api/jobs', {
    projectId: storyRes.body.project.id,
    scriptVersionId: storyRes.body.script.id,
    planVersionId: storyRes.body.plan.id,
    mode: 'plan',
  });
  assert.equal(storyJob.status, 202, storyJob.text);

  // 显式 planningMode: 'ai' 未绑定模型时必须 409
  const aiUnbound = await api(base, 'POST', '/api/plans/story', {
    projectId: storyRes.body.project.id,
    script: '邮差敲门。',
    planningMode: 'ai',
  });
  assert.equal(aiUnbound.status, 409);
  assert.equal(aiUnbound.body.code, 'MODEL_BINDING_MISSING');

  // ---- P1-1: Project Update, Archive & Protected Delete ----
  const projId = storyRes.body.project.id;
  const projBefore = await api(base, 'GET', `/api/projects/${projId}`);
  const rev0 = projBefore.body.rev;
  assert.equal(rev0, 1);

  const conflictUpdate = await api(base, 'PUT', `/api/projects/${projId}`, { name: '冲突测试', rev: 999 });
  assert.equal(conflictUpdate.status, 409);
  assert.equal(conflictUpdate.body.code, 'STATE_CONFLICT');

  const updatedProj = await api(base, 'PATCH', `/api/projects/${projId}`, {
    name: '已重命名项目',
    brief: '更新后的简介',
    rev: rev0,
  });
  assert.equal(updatedProj.status, 200, updatedProj.text);
  assert.equal(updatedProj.body.name, '已重命名项目');
  assert.equal(updatedProj.body.brief, '更新后的简介');

  // 项目下有 queued 的 storyJob，必须触发 PROJECT_HAS_ACTIVE_JOBS
  const activeDelete = await api(base, 'DELETE', `/api/projects/${projId}?force=1`);
  assert.equal(activeDelete.status, 409);
  assert.equal(activeDelete.body.code, 'PROJECT_HAS_ACTIVE_JOBS');

  // 取消任务后，因为包含 approved plan，不归档直接删除必须触发 PROJECT_ARCHIVE_REQUIRED
  const cancelJob = await api(base, 'POST', `/api/jobs/${storyJob.body.id}/cancel`, {});
  assert.equal(cancelJob.status, 200);
  const unarchivedDelete = await api(base, 'DELETE', `/api/projects/${projId}`);
  assert.equal(unarchivedDelete.status, 409);
  assert.equal(unarchivedDelete.body.code, 'PROJECT_ARCHIVE_REQUIRED');

  // 归档再取消归档检查事件，再归档后删除成功
  const archivedProj = await api(base, 'PATCH', `/api/projects/${projId}`, { archived: true });
  assert.equal(archivedProj.status, 200);
  assert.equal(archivedProj.body.archived, true);
  assert.ok(archivedProj.body.archivedAt);

  const unarchivedProj = await api(base, 'PATCH', `/api/projects/${projId}`, { archived: false });
  assert.equal(unarchivedProj.status, 200);
  assert.equal(unarchivedProj.body.archived, false);
  assert.equal(unarchivedProj.body.archivedAt, null);

  // 使用 ?force=1 强制删除未归档且含已确认方案的项目
  const forcedDelete = await api(base, 'DELETE', `/api/projects/${projId}?force=1`);
  assert.equal(forcedDelete.status, 200, forcedDelete.text);
  assert.equal(forcedDelete.body.deleted, true);
  assert.ok(forcedDelete.body.counts.plans >= 1);
  assert.ok(forcedDelete.body.counts.scripts >= 1);
  assert.ok(forcedDelete.body.counts.jobs >= 1);

  const afterProjGet = await api(base, 'GET', `/api/projects/${projId}`);
  assert.equal(afterProjGet.status, 404);

  const events = await api(base, 'GET', `/api/state/events?projectId=${projId}&limit=50`);
  const eventTypes = new Set(events.body.events.map(e => e.type));
  assert.ok(eventTypes.has('project.updated'));
  assert.ok(eventTypes.has('project.archived'));
  assert.ok(eventTypes.has('project.unarchived'));
  assert.ok(eventTypes.has('project.deleted'));
});
