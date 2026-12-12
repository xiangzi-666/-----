import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, putRecord } from './db.mjs';
import { ROLE_PROFILES, PROBE_SCHEMA, probeFingerprint } from './modelCapability.mjs';
import * as modelsFacade from './models.mjs';
import {
  validateAssetDescriptor,
  registerCustomAsset,
  generateCustomDescriptorDraft,
  assetCatalog,
  assetDetail,
  loadAssetIndex,
  sha256,
} from './resourceMeta.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

// 1×1 transparent PNG fixture
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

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

async function api(base, method, path, data) {
  const headers = {};
  if (!['GET', 'HEAD'].includes(method)) headers['x-studio-request'] = '1';
  if (data !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, headers: res.headers, body, text };
}

function seedBaseAssetIndex(runtimeDir) {
  const descDir = join(runtimeDir, 'descriptors');
  mkdirSync(descDir, { recursive: true });
  const desc = {
    schema: 'asset-descriptor/1',
    asset_id: 'scene/courtyard_day',
    version: 1,
    kind: 'scene',
    status: 'approved',
    display_name: '白天院落',
    canvas: { width: 320, height: 180, pixels_per_unit: 1, scale: 1 },
    origin: { anchor: 'top_left', local: [0, 0] },
    bounds: { left: 0, top: 0, right: 320, bottom: 180 },
    facing: { default: 'right', supported: ['right'], mirror: false },
    scene: { ground_y: 139, walk_bounds: { left: 16, right: 304 }, obstacles: [] },
  };
  const descText = JSON.stringify(desc, null, 2);
  const descPath = join(descDir, 'scene_courtyard_day_1.json');
  writeFileSync(descPath, descText);
  const index = {
    generated_at: '2026-12-12T00:00:00Z',
    assets: {
      'scene/courtyard_day@1': {
        ref: 'scene/courtyard_day@1',
        asset_id: 'scene/courtyard_day',
        version: 1,
        kind: 'scene',
        display_name: '白天院落',
        content_hash: 'a'.repeat(64),
        descriptor_path: descPath,
        descriptor_status: 'approved',
        descriptor_sha256: sha256(Buffer.from(descText)),
        descriptor_missing: false,
        quarantined: false,
        production_eligible: true,
        exclusion_reasons: [],
      },
    },
  };
  const indexPath = join(runtimeDir, 'asset-index.json');
  const raw = JSON.stringify(index, null, 2);
  writeFileSync(indexPath, raw);
  return { indexPath, raw };
}

// ─── Unit Tests: P3-1 Asset Descriptor Validation, Registration & Draft ──────

test('P3-1 单元测试：validateAssetDescriptor 校验合法/非法 character/scene/prop 描述符', () => {
  const validChar = validateAssetDescriptor({
    schema: 'asset-descriptor/1',
    asset_id: 'character/lantern_guard',
    version: 1,
    kind: 'character',
    display_name: '夜巡守卫',
    canvas: { width: 32, height: 32 },
    origin: { anchor: 'foot_anchor', local: [16, 31] },
    bounds: { left: -8, top: -30, right: 8, bottom: 0 },
    facing: { default: 'right', supported: ['left', 'right'] },
    actions: [{ id: 'idle', frames: 16 }],
  });
  assert.equal(validChar.ok, true);
  assert.deepEqual(validChar.errors, []);
  assert.equal(validChar.normalized.actions[0].fps, 30);

  const validScene = validateAssetDescriptor({
    schema: 'asset-descriptor/1',
    asset_id: 'scene/night_alley',
    version: 1,
    kind: 'scene',
    display_name: '夜间小巷',
    canvas: { width: 320, height: 180 },
    origin: { anchor: 'top_left', local: [0, 0] },
    bounds: { left: 0, top: 0, right: 320, bottom: 180 },
    facing: { default: 'right', supported: ['right'] },
    scene: { ground_y: 139, walk_bounds: { left: 12, right: 308 } },
  });
  assert.equal(validScene.ok, true);

  const invalid = validateAssetDescriptor({
    schema: 'wrong-schema/0',
    asset_id: 'prop/bad_char',
    version: 0,
    kind: 'character',
    display_name: '',
    canvas: { width: -10, height: 0 },
    origin: { anchor: '', local: [1] },
    bounds: { left: 10, top: 10, right: 5, bottom: 5 },
    facing: { default: 'up', supported: [] },
    actions: [],
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.length >= 6);
  assert.equal(invalid.normalized, null);
});

test('P3-1 单元测试：registerCustomAsset 写入 custom-assets/catalog.json，合并入 assetCatalog 且不改动 asset-index.json', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-custom-asset-'));
  try {
    const { indexPath, raw: originalIndex } = seedBaseAssetIndex(dir);

    // 未批准且无精灵图：进入 pending_review，不进 production
    const pendingRes = await registerCustomAsset({
      runtimeDir: dir,
      descriptor: {
        schema: 'asset-descriptor/1',
        asset_id: 'prop/lantern',
        version: 1,
        kind: 'prop',
        display_name: '铜灯笼',
        canvas: { width: 24, height: 24 },
        origin: { anchor: 'base_center', local: [12, 23] },
        bounds: { left: -8, top: -18, right: 8, bottom: 0 },
        facing: { default: 'right', supported: ['left', 'right'] },
        prop: { states: [{ id: 'idle' }] },
      },
      approved: false,
    });
    assert.equal(pendingRes.ref, 'prop/lantern@1');
    assert.equal(pendingRes.entry.descriptor_status, 'pending_review');
    assert.equal(pendingRes.entry.production_eligible, false);
    assert.ok(existsSync(join(dir, 'custom-assets', 'catalog.json')));

    // approved=true 且无 sprite 且无 allowNoSprite：拒绝 400
    await assert.rejects(
      () => registerCustomAsset({
        runtimeDir: dir,
        descriptor: {
          schema: 'asset-descriptor/1',
          asset_id: 'character/guard',
          version: 1,
          kind: 'character',
          display_name: '守卫',
          canvas: { width: 32, height: 32 },
          origin: { anchor: 'foot_anchor', local: [16, 31] },
          bounds: { left: -8, top: -30, right: 8, bottom: 0 },
          facing: { default: 'right', supported: ['left', 'right'] },
          actions: [{ id: 'idle', frames: 16 }],
        },
        approved: true,
      }),
      err => err.status === 400 && err.code === 'SPRITE_REQUIRED',
    );

    // approved=true 且携带 PNG 精灵图：进入 production
    const approvedRes = await registerCustomAsset({
      runtimeDir: dir,
      descriptor: {
        schema: 'asset-descriptor/1',
        asset_id: 'character/guard',
        version: 1,
        kind: 'character',
        display_name: '夜巡守卫',
        canvas: { width: 32, height: 32 },
        origin: { anchor: 'foot_anchor', local: [16, 31] },
        bounds: { left: -8, top: -30, right: 8, bottom: 0 },
        facing: { default: 'right', supported: ['left', 'right'] },
        actions: [{ id: 'idle', frames: 16 }],
      },
      spriteBase64: TINY_PNG_BASE64,
      spriteFilename: 'guard.png',
      approved: true,
    });
    assert.equal(approvedRes.entry.descriptor_status, 'approved');
    assert.equal(approvedRes.entry.production_eligible, true);
    assert.ok(existsSync(approvedRes.spritePath));
    assert.ok(existsSync(join(dir, 'thumbnails', `${approvedRes.entry.content_hash}.png`)));

    const mergedIndex = await loadAssetIndex(dir);
    assert.ok(mergedIndex.assets['scene/courtyard_day@1']);
    assert.ok(mergedIndex.assets['character/guard@1']);
    assert.ok(mergedIndex.assets['prop/lantern@1']);

    const prodList = await assetCatalog({ runtimeDir: dir, include: 'production' });
    assert.equal(prodList.some(a => a.id === 'scene/courtyard_day@1'), true);
    assert.equal(prodList.some(a => a.id === 'character/guard@1'), true);
    assert.equal(prodList.some(a => a.id === 'prop/lantern@1'), false);

    const allList = await assetCatalog({ runtimeDir: dir, include: 'all' });
    assert.equal(allList.some(a => a.id === 'prop/lantern@1'), true);

    const detail = await assetDetail({ runtimeDir: dir, id: 'character/guard@1' });
    assert.equal(detail.hash.descriptorVerified, true);
    assert.equal(detail.displayName, '夜巡守卫');

    // 内置 asset-index.json 必须完全不被修改
    assert.equal(readFileSync(indexPath, 'utf8'), originalIndex);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P3-1 单元测试：generateCustomDescriptorDraft 确定性模板回退与 asset_generator 绑定调用', async () => {
  assert.equal(ROLE_PROFILES.asset_generator.wired, true);
  const dir = mkdtempSync(join(tmpdir(), 'p3-draft-'));
  const db = openDatabase(dir);
  const sealer = { seal: v => `sealed:${v}`, open: v => String(v).replace(/^sealed:/, '') };
  try {
    // 1. 未绑定时默认回退 deterministic_template
    const fallback = await generateCustomDescriptorDraft({
      name: '古老茶壶',
      kind: 'prop',
      prompt: '放在桌上的青花瓷茶壶',
      db,
      sealer,
    });
    assert.equal(fallback.source, 'deterministic_template');
    assert.equal(fallback.modelEvaluated, false);
    assert.equal(fallback.validation.ok, true);
    assert.equal(fallback.descriptor.kind, 'prop');

    // 2. requireModel=true 时未绑定抛出 409
    await assert.rejects(
      () => generateCustomDescriptorDraft({ name: '测试', kind: 'character', db, sealer, requireModel: true }),
      err => err.status === 409 && err.code === 'MODEL_BINDING_MISSING',
    );

    // 3. 绑定已探测的 asset_generator 模型并传入 chatFn mock
    const providerId = '11111111-1111-4111-8111-111111111111';
    const modelId = '22222222-2222-4222-8222-222222222222';
    const baseUrl = 'http://127.0.0.1:18080/v1';
    putRecord(db, 'providers', providerId, {
      id: providerId,
      name: 'Mock Provider',
      kind: 'language',
      protocol: 'openai-compatible',
      baseUrl,
      apiKeySealed: sealer.seal('test-key'),
      enabled: true,
    });
    putRecord(db, 'models', modelId, {
      id: modelId,
      providerId,
      modelName: 'mock-asset-gen',
      providerModelName: 'mock-asset-gen',
      displayName: 'Mock Asset Gen',
      role: 'asset_generator',
      enabled: true,
      available: true,
      probe: {
        testedAt: new Date().toISOString(),
        probeSchema: PROBE_SCHEMA,
        fingerprint: probeFingerprint({ baseUrl, protocol: 'openai-compatible', modelName: 'mock-asset-gen' }),
        items: [{ id: 'text', status: 'supported' }],
      },
    });
    putRecord(db, 'agent_bindings', 'asset_generator', {
      id: 'asset_generator',
      agentKey: 'asset_generator',
      modelId,
      enabled: true,
      configVersion: 1,
    });

    const aiDraft = await generateCustomDescriptorDraft({
      name: '竹林小径',
      kind: 'scene',
      prompt: '地面线 142',
      db,
      sealer,
      chatFn: async () => ({
        text: JSON.stringify({
          schema: 'asset-descriptor/1',
          asset_id: 'scene/bamboo_path',
          version: 1,
          kind: 'scene',
          display_name: '竹林小径',
          canvas: { width: 320, height: 180 },
          origin: { anchor: 'top_left', local: [0, 0] },
          bounds: { left: 0, top: 0, right: 320, bottom: 180 },
          facing: { default: 'right', supported: ['right'] },
          scene: { ground_y: 142, walk_bounds: { left: 10, right: 310 }, obstacles: [] },
        }),
      }),
    });
    assert.equal(aiDraft.source, 'asset_generator_model');
    assert.equal(aiDraft.modelEvaluated, true);
    assert.equal(aiDraft.modelInfo.modelName, 'mock-asset-gen');
    assert.equal(aiDraft.descriptor.scene.ground_y, 142);
    assert.equal(aiDraft.validation.ok, true);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Unit Tests: P3-4 Facade Exports & Renderer Env Parameterization ────────

test('P3-4 单元测试：studio/models.mjs 外观导出全部 14 个符号且行为一致', async () => {
  const expectedExports = [
    'mergeMcpProbeItems',
    'endpointFor',
    'isDoubaoProvider',
    'findDoubaoProvider',
    'getBinding',
    'resolveModelDetailed',
    'resolveModel',
    'resolveAgentConfig',
    'freezeModelSnapshot',
    'classifyFailure',
    'classifyConnectionError',
    'recordUsage',
    'fetchModelCatalog',
    'modelApi',
  ];
  for (const name of expectedExports) {
    assert.equal(typeof modelsFacade[name], 'function', `models.mjs 缺少导出 ${name}`);
  }
  assert.equal(modelsFacade.endpointFor('http://127.0.0.1:8080', 'models'), 'http://127.0.0.1:8080/v1/models');
  assert.equal(modelsFacade.classifyFailure({ upstreamStatus: 429 }).kind, 'rate_limited');
  assert.equal(modelsFacade.classifyConnectionError({ cause: { code: 'ECONNREFUSED' } }).kind, 'refused');

  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE providers (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE models (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE agent_bindings (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE usage_log (id TEXT PRIMARY KEY, record TEXT NOT NULL);`);
  try {
    const res = await modelsFacade.modelApi('GET', '/api/model-pool', {}, { db, sealer: { seal: v => v, open: v => v } });
    assert.equal(res.status, 200);
    assert.equal(Array.isArray(res.body.models), true);
    assert.equal(res.body.roles.asset_generator.wired, true);
  } finally {
    db.close();
  }
});

test('P3-4 单元测试：studio/renderer.mjs 支持 STUDIO_* 环境变量覆写路径', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-renderer-env-'));
  const port = await freePort();
  const keyFile = join(dir, 'worker.key');
  const pythonStub = join(dir, 'python.exe');
  const indexStub = join(dir, 'asset-index.json');
  const harnessStub = join(dir, 'Invoke-IRRender.ps1');
  writeFileSync(keyFile, 'test-worker-key');
  writeFileSync(pythonStub, 'stub');
  writeFileSync(indexStub, '{}');
  writeFileSync(harnessStub, '# stub');

  const child = spawn(process.execPath, ['studio/renderer.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      STUDIO_RUNTIME: dir,
      STUDIO_RENDER_PORT: String(port),
      STUDIO_RENDER_BIND: '127.0.0.1',
      ANIMATION_LAB: join(dir, 'lab'),
      STUDIO_DSL_COMPILER: join(dir, 'custom-compiler'),
      STUDIO_PYTHON: pythonStub,
      STUDIO_RENDER_HARNESS: harnessStub,
      STUDIO_ASSET_INDEX: indexStub,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await stopChild(child);
    rmSync(dir, { recursive: true, force: true });
  });

  const health = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`).catch(() => null);
    if (!res) return null;
    return { status: res.status, body: await res.json() };
  }, { label: 'renderer.mjs health' });

  assert.equal(health.status, 200);
  assert.equal(health.body.ready, true);
});

// ─── HTTP Integration Tests: P3-1 + P3-4 Modular Server Routes ───────────────

test('P3-1 & P3-4 HTTP 集成测试：server.mjs 模块化路由、自定义资产工作流与引擎能力边界', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p3-assets-http-'));
  const { indexPath, raw: originalIndex } = seedBaseAssetIndex(runtimeDir);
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
      STUDIO_TEST_PIPELINE: 'fake',
      STUDIO_STATE_MODEL: 'v1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', d => logs.push(String(d)));
  child.stderr?.on('data', d => logs.push(String(d)));

  t.after(async () => {
    await stopChild(child);
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => {
    const res = await fetch(`${base}/api/state/meta`).catch(() => null);
    return res?.ok === true;
  }, { label: 'Studio server 启动' });

  // 1. SPA Fallback & 核心模块路由连通性
  const spa = await api(base, 'GET', '/assets');
  assert.equal(spa.status, 200, logs.join(''));
  assert.match(spa.headers.get('content-type') ?? '', /text\/html/);

  const health = await api(base, 'GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(Array.isArray(health.body), true);

  const knowledgeSummary = await api(base, 'GET', '/api/knowledge/summary');
  assert.equal(knowledgeSummary.status, 200);
  assert.equal(typeof knowledgeSummary.body.counts, 'object');

  const opsOverview = await api(base, 'GET', '/api/ops/overview');
  assert.equal(opsOverview.status, 200);
  assert.equal(typeof opsOverview.body.counts, 'object');

  const jobs = await api(base, 'GET', '/api/jobs');
  assert.equal(jobs.status, 200);
  assert.deepEqual(jobs.body, []);

  // 2. GET /api/engine/capabilities
  const caps = await api(base, 'GET', '/api/engine/capabilities');
  assert.equal(caps.status, 200);
  assert.equal(caps.body.available, true);
  assert.equal(caps.body.schema, 'engine-capabilities/2');
  assert.ok(caps.body.unsupported.includes('facial-expression'));
  assert.ok(caps.body.unsupported.includes('prop-handheld-attachment'));
  assert.ok(caps.body.unsupported.includes('headless-render'));
  assert.ok(caps.body.verified.length > 0);
  assert.ok(caps.body.limited.length > 0);

  // 3. POST /api/resources/custom/draft
  const draft = await api(base, 'POST', '/api/resources/custom/draft', {
    name: '夜巡守卫',
    kind: 'character',
    slug: 'night_guard',
    prompt: '持灯巡逻',
  });
  assert.equal(draft.status, 200);
  assert.equal(draft.body.source, 'deterministic_template');
  assert.equal(draft.body.modelEvaluated, false);
  assert.equal(draft.body.validation.ok, true);
  assert.equal(draft.body.descriptor.asset_id, 'character/night_guard');

  // 4. POST /api/resources/custom/validate
  const badVal = await api(base, 'POST', '/api/resources/custom/validate', {
    descriptor: { schema: 'asset-descriptor/1', kind: 'character' },
  });
  assert.equal(badVal.status, 200);
  assert.equal(badVal.body.ok, false);
  assert.ok(badVal.body.errors.length > 0);

  const okVal = await api(base, 'POST', '/api/resources/custom/validate', {
    descriptor: draft.body.descriptor,
  });
  assert.equal(okVal.status, 200);
  assert.equal(okVal.body.ok, true);

  // 5. POST /api/resources/custom (approved=true + sprite)
  const created = await api(base, 'POST', '/api/resources/custom', {
    descriptor: draft.body.descriptor,
    spriteBase64: TINY_PNG_BASE64,
    spriteFilename: 'night_guard.png',
    approved: true,
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.ref, 'character/night_guard@1');
  assert.equal(created.body.entry.production_eligible, true);

  // 6. 列表合并 & 缩略图可取回 & 内置 asset-index.json 未改写
  const prodAssets = await api(base, 'GET', '/api/resources?include=production');
  assert.equal(prodAssets.status, 200);
  assert.equal(prodAssets.body.some(a => a.id === 'character/night_guard@1'), true);
  assert.equal(prodAssets.body.some(a => a.id === 'scene/courtyard_day@1'), true);

  const thumb = await api(base, 'GET', `/api/thumbnails/${created.body.entry.content_hash}.png`);
  assert.equal(thumb.status, 200);
  assert.match(thumb.headers.get('content-type') ?? '', /image\/png/);

  assert.equal(readFileSync(indexPath, 'utf8'), originalIndex);

  // 7. 回归测试：已批准的自定义角色与自定义场景必须通过 /api/plans/manual 校验（不报 ASSET_NOT_FOUND）
  const sceneDraft = await api(base, 'POST', '/api/resources/custom/draft', {
    name: '灯笼小巷',
    kind: 'scene',
    slug: 'lantern_alley',
    prompt: '石板路与灯笼墙',
  });
  assert.equal(sceneDraft.status, 200);
  const createdScene = await api(base, 'POST', '/api/resources/custom', {
    descriptor: sceneDraft.body.descriptor,
    spriteBase64: TINY_PNG_BASE64,
    spriteFilename: 'lantern_alley.png',
    approved: true,
  });
  assert.equal(createdScene.status, 201);
  assert.equal(createdScene.body.ref, 'scene/lantern_alley@1');

  const proj = await api(base, 'POST', '/api/projects', {
    name: '自定义资产校验项目',
    brief: '验证自定义角色与场景进入方案校验',
  });
  assert.equal(proj.status, 201);

  const manualPlan = await api(base, 'POST', '/api/plans/manual', {
    projectId: proj.body.id,
    title: '自定义资产手动方案',
    sceneRef: 'scene/lantern_alley@1',
    sceneName: '灯笼小巷',
    groundY: 139,
    characters: [
      {
        id: 'guard',
        role: '夜巡守卫',
        assetRef: 'character/night_guard@1',
        x: 160,
        y: 139,
        facing: 'right',
        action: 'idle',
      },
    ],
    autoPreview: false,
  });
  assert.equal(manualPlan.status, 201, manualPlan.text);
  assert.notEqual(manualPlan.body.validation?.status, 'blocked');
  assert.equal(
    (manualPlan.body.findings ?? []).some(f => f.code === 'ASSET_NOT_FOUND' || f.code === 'ASSET_NOT_PRODUCTION_USABLE'),
    false,
    `不应触发资产缺失校验失败: ${JSON.stringify(manualPlan.body.findings)}`,
  );
  assert.equal(manualPlan.body.binding?.scene_map?.SC1?.scene_ref, 'scene/lantern_alley@1');
  assert.equal(manualPlan.body.binding?.character_map?.['夜巡守卫']?.asset_ref, 'character/night_guard@1');

  const recheck = await api(base, 'POST', `/api/plans/${manualPlan.body.id}/validate`, {});
  assert.equal(recheck.status, 200);
  assert.notEqual(recheck.body.status, 'blocked');
  assert.equal(recheck.body.findings.some(f => f.code === 'ASSET_NOT_FOUND'), false);
});

test('P3-1 回归测试：并发调用 registerCustomAsset 不得丢失 custom-assets/catalog.json 条目', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-custom-conc-'));
  try {
    const slugs = ['conc_0', 'conc_1', 'conc_2', 'conc_3', 'conc_4'];
    await Promise.all(slugs.map(slug => registerCustomAsset({
      runtimeDir: dir,
      descriptor: {
        schema: 'asset-descriptor/1',
        asset_id: `character/${slug}`,
        version: 1,
        kind: 'character',
        display_name: slug,
        canvas: { width: 32, height: 32 },
        origin: { anchor: 'foot_anchor', local: [16, 31] },
        bounds: { left: -8, top: -30, right: 8, bottom: 0 },
        facing: { default: 'right', supported: ['left', 'right'] },
        actions: [{ id: 'idle', frames: 16 }],
      },
      spriteBase64: TINY_PNG_BASE64,
      approved: true,
    })));
    const idx = await loadAssetIndex(dir);
    for (const slug of slugs) {
      assert.ok(idx.assets[`character/${slug}@1`], `并发注册后丢失自定义资产 character/${slug}@1`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
