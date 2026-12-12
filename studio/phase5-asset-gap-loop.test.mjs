import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import { createSealer, openDatabase, putRecord } from './db.mjs';
import { PROBE_SCHEMA, probeFingerprint } from './modelCapability.mjs';
import { assetCatalog, registerCustomAsset, sha256 } from './resourceMeta.mjs';
import { createPreviewQueue } from './previewQueue.mjs';
import { matchAssetsForStory, orchestrateStoryPlan } from './storyOrchestrator.mjs';
import {
  analyzeStoryAssetGaps,
  approveAndRegisterGeneratedAsset,
  exportGeneratedAssetBundle,
  generateAssetWithService,
  normalizeAssetSlug,
  resolveAssetServiceRoot,
} from './assetGenerator.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const DEFAULT_HOST_ASSET_ROOT = 'C:/Users/10839/Doubao/chats/2026-12-07/new-chat-2/asset-service/assets';

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function makeSolidPng(width, height, rgba = [60, 120, 220, 255]) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rowStride = 1 + width * 4;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * rowStride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      const pxOff = rowOff + 1 + x * 4;
      raw[pxOff] = rgba[0];
      raw[pxOff + 1] = rgba[1];
      raw[pxOff + 2] = rgba[2];
      raw[pxOff + 3] = rgba[3];
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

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
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body, text };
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
    provenance: { source: 'phase5-asset-gap-test', created_at: '2026-12-12T00:00:00Z' },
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
    ...(kind === 'scene'
      ? { scene: { ground_y: 139, walk_bounds: { left: 16, right: 304 }, obstacles: [] } }
      : {}),
    ...extra,
  };
}

function seedRuntime(dir) {
  const descDir = join(dir, 'descriptors');
  mkdirSync(descDir, { recursive: true });
  const assets = {};
  for (const spec of [
    { ref: 'scene/courtyard_day@1', kind: 'scene', display_name: '白天院落', tags: ['院落', '白天', '室外'] },
    { ref: 'character/postman_eli@1', kind: 'character', display_name: '邮差伊莱', tags: ['邮差', '送信'] },
  ]) {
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

function seedAssetGeneratorModel(db, sealer) {
  const providerId = 'prov-asset-gen';
  const modelId = 'model-asset-gen';
  const baseUrl = 'http://127.0.0.1:9999/v1';
  const modelName = 'pixel-coder-v1';
  putRecord(db, 'providers', providerId, {
    id: providerId,
    name: 'Asset Gen Stub Provider',
    kind: 'language',
    protocol: 'openai-compatible',
    baseUrl,
    enabled: true,
    archived: false,
    apiKeySealed: sealer.seal('test-key'),
    keyLast4: '-key',
  });
  putRecord(db, 'models', modelId, {
    id: modelId,
    providerId,
    modelName,
    providerModelName: modelName,
    displayName: modelName,
    enabled: true,
    archived: false,
    available: true,
    capabilities: { text: true, imageInput: false },
    probe: {
      testedAt: new Date().toISOString(),
      probeSchema: PROBE_SCHEMA,
      fingerprint: probeFingerprint({ baseUrl, protocol: 'openai-compatible', modelName, modelVersion: '' }),
      items: [
        { id: 'text', status: 'supported', at: new Date().toISOString() },
      ],
    },
  });
  putRecord(db, 'agent_bindings', 'asset_generator', {
    id: 'asset_generator',
    agentKey: 'asset_generator',
    modelId,
    enabled: true,
    configVersion: 1,
    params: {},
    requiredCapabilities: [],
    optionalCapabilities: [],
  });
}

async function startAssetServiceStub(assetRootDir, { asyncPoll = true } = {}) {
  const requests = [];
  const jobs = new Map();
  let jobCounter = 0;

  const STRICT_ALLOWED = {
    generate: new Set(['name', 'source', 'template', 'params', 'build_script', 'source_image', 'clean', 'palette', 'scale', 'formats', 'output_dir', 'overwrite']),
    validate: new Set(['path', 'sheet_json', 'expect']),
    register: new Set(['asset_id', 'source_dir', 'display_name', 'tags', 'metadata']),
    approve: new Set(['asset_id', 'reviewer', 'note']),
    export: new Set(['asset_id', 'note', 'target_project']),
    verify: new Set(['bundle_id']),
  };

  function checkStrictFields(kind, body) {
    const allowed = STRICT_ALLOWED[kind];
    const extraKeys = Object.keys(body || {}).filter(k => !allowed.has(k));
    if (extraKeys.length) {
      return { status: 422, detail: extraKeys.map(k => ({ loc: ['body', k], msg: 'Extra inputs are not permitted' })) };
    }
    return null;
  }

  function writeStubArtifacts(kind, slug) {
    const dirRel = `${kind}s/${slug}`;
    const fullDir = join(assetRootDir, dirRel);
    mkdirSync(fullDir, { recursive: true });

    const [w, h] = kind === 'scene' ? [320, 180] : kind === 'prop' ? [16, 16] : [32, 32];
    const primaryRel = `${dirRel}/${slug}.png`;
    const scaledRel = `${dirRel}/${slug}@${kind === 'scene' ? 4 : 8}x.png`;
    writeFileSync(join(assetRootDir, primaryRel), makeSolidPng(w, h, [40, 180, 120, 255]));
    writeFileSync(join(assetRootDir, scaledRel), makeSolidPng(w * 2, h * 2, [40, 180, 120, 255]));

    const outputs = [
      { kind: 'png', path: primaryRel },
      { kind: 'png_scaled', path: scaledRel },
    ];

    if (kind === 'character') {
      const sheetPngRel = `${dirRel}/${slug}_sheet.png`;
      const sheetJsonRel = `${dirRel}/${slug}_sheet.json`;
      const gifRel = `${dirRel}/${slug}.gif`;
      writeFileSync(join(assetRootDir, sheetPngRel), makeSolidPng(128, 32, [220, 90, 90, 255]));
      writeFileSync(join(assetRootDir, sheetJsonRel), JSON.stringify({
        frames: [
          { frame: { x: 0, y: 0, w: 32, h: 32 }, duration: 180 },
          { frame: { x: 32, y: 0, w: 32, h: 32 }, duration: 180 },
          { frame: { x: 64, y: 0, w: 32, h: 32 }, duration: 180 },
          { frame: { x: 96, y: 0, w: 32, h: 32 }, duration: 180 },
        ],
      }));
      writeFileSync(join(assetRootDir, gifRel), Buffer.from('GIF89a\x01\x00\x01\x00\x00\xff\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'binary'));
      outputs.push(
        { kind: 'sheet', path: sheetPngRel },
        { kind: 'sheet_json', path: sheetJsonRel },
        { kind: 'gif', path: gifRel },
      );
    }

    return {
      asset: { dir: dirRel, primary: primaryRel },
      canvas: [w, h],
      frames: kind === 'character' ? 4 : 1,
      art_origin: 'stub_generated',
      template: kind,
      palette: 'sweetie16',
      outputs,
    };
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const rawBuf = Buffer.concat(chunks);
      const isMultipart = String(req.headers['content-type'] ?? '').includes('multipart/form-data');
      const body = !isMultipart && rawBuf.length ? JSON.parse(rawBuf.toString('utf8')) : null;
      requests.push({ method: req.method, pathname: url.pathname, query: url.search, body, isMultipart, rawSize: rawBuf.length });

      const send = (status, data) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(data));
      };

      // Upload multipart
      if (req.method === 'POST' && url.pathname === '/assets/upload') {
        return send(200, { path: 'uploads/stub_uploaded.png', bytes: rawBuf.length });
      }

      // Generate character / scene / prop
      const genMatch = /^\/assets\/(character|scene|prop)$/.exec(url.pathname);
      if (req.method === 'POST' && genMatch) {
        const strictErr = checkStrictFields('generate', body);
        if (strictErr) return send(422, { detail: strictErr.detail });

        const kind = genMatch[1];
        const slug = String(body.name ?? '');
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) {
          return send(422, { error: { code: 'INVALID_SLUG', message: 'name must be lowercase slug' } });
        }

        // Simulate build_script failure if script contains RAISE_SCRIPT_ERROR
        if (body.source === 'build_script' && String(body.build_script ?? '').includes('RAISE_SCRIPT_ERROR')) {
          jobCounter += 1;
          const jid = `job-fail-${jobCounter}`;
          return send(200, {
            job_id: jid,
            status: 'failed',
            error: { code: 'SCRIPT_FAILED', message: 'NameError: undefined variable foo', details: { stderr: 'line 3: foo' } },
            logs: ['running build_script', 'NameError'],
          });
        }

        jobCounter += 1;
        const jid = `job-ok-${jobCounter}`;
        const result = writeStubArtifacts(kind, slug);

        if (asyncPoll) {
          jobs.set(jid, { polls: 0, result });
          return send(202, {
            job_id: jid,
            status: 'queued',
            poll_url: `/jobs/${jid}`,
            result: null,
            error: null,
          });
        }
        return send(200, { job_id: jid, status: 'succeeded', result, error: null });
      }

      // Poll job
      const pollMatch = /^\/jobs\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && pollMatch) {
        const entry = jobs.get(pollMatch[1]);
        if (!entry) return send(404, { error: { code: 'JOB_NOT_FOUND', message: 'job not found' } });
        entry.polls += 1;
        if (entry.polls === 1) {
          return send(200, { job_id: pollMatch[1], status: 'running', result: null, error: null });
        }
        return send(200, { job_id: pollMatch[1], status: 'succeeded', result: entry.result, error: null });
      }

      // Validate
      if (req.method === 'POST' && url.pathname === '/assets/validate') {
        const strictErr = checkStrictFields('validate', body);
        if (strictErr) return send(422, { detail: strictErr.detail });

        const pathStr = String(body.path ?? '');
        if (pathStr.includes('fail_validate')) {
          return send(200, {
            verdict: { passed: false, errors: 1, warnings: 0 },
            checks: [{ id: 'alpha_purity', level: 'error', passed: false, message: 'semi-transparent pixels detected' }],
            image: { size: [32, 32] },
          });
        }
        return send(200, {
          verdict: { passed: true, errors: 0, warnings: 0 },
          checks: [{ id: 'pixel_grid', level: 'info', passed: true, message: 'ok' }],
          image: { size: body.sheet_json ? [128, 32] : [32, 32] },
        });
      }

      // Register / Approve / Delivery Export / Delivery Verify
      if (req.method === 'POST' && url.pathname === '/assets/register') {
        const strictErr = checkStrictFields('register', body);
        if (strictErr) return send(422, { detail: strictErr.detail });
        return send(200, { ok: true, asset_id: body.asset_id, version: 1 });
      }
      if (req.method === 'POST' && url.pathname === '/assets/approve') {
        const strictErr = checkStrictFields('approve', body);
        if (strictErr) return send(422, { detail: strictErr.detail });
        return send(200, { ok: true, asset_id: body.asset_id, status: 'approved' });
      }
      if (req.method === 'POST' && url.pathname === '/delivery/export') {
        const strictErr = checkStrictFields('export', body);
        if (strictErr) return send(422, { detail: strictErr.detail });
        return send(200, {
          bundle_id: 'bundle-p5-001',
          asset: { asset_id: body.asset_id, version: 1 },
          manifest: '/exchange/outbox/bundle-p5-001/manifest.json',
          godot: { resource_dir: 'res://assets/generated' },
        });
      }
      if (req.method === 'POST' && url.pathname === '/delivery/verify') {
        const strictErr = checkStrictFields('verify', body);
        if (strictErr) return send(422, { detail: strictErr.detail });
        return send(200, { ok: true, bundle_id: body.bundle_id, verified: true });
      }

      return send(404, { error: { code: 'NOT_FOUND', message: 'stub route not found' } });
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, requests, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

// ─── R3-1: storyOrchestrator fallback metadata & assetWarnings ───────────────

test('R3 单元测试：matchAssetsForStory 与 orchestrateStoryPlan 在回退默认资产时附带非破坏性 fallback 与 assetWarnings', async () => {
  const catalog = [
    { id: 'scene/courtyard_day@1', kind: 'scene', name: '白天院落', tags: ['院落'], executable: true, production: true },
    { id: 'character/postman_eli@1', kind: 'character', name: '邮差伊莱', tags: ['邮差'], actions: [{ id: 'walk' }], executable: true, production: true },
  ];

  const fallbackRes = matchAssetsForStory(catalog, {
    title: '深海潜艇奇遇',
    script: '潜艇船长走进驾驶舱，按下红色的声呐按钮。',
  });
  assert.equal(fallbackRes.scene.id, 'scene/courtyard_day@1');
  assert.equal(fallbackRes.characters[0].id, 'character/postman_eli@1');
  assert.deepEqual(fallbackRes.fallback, { sceneFallback: true, characterFallback: true });

  const matchedRes = matchAssetsForStory(catalog, {
    title: '院落送信',
    script: '邮差伊莱走进院落。',
  });
  assert.deepEqual(matchedRes.fallback, { sceneFallback: false, characterFallback: false });

  // orchestrateStoryPlan integration
  const dir = mkdtempSync(join(tmpdir(), 'p5-r3-orch-'));
  seedRuntime(dir);
  const db = openDatabase(dir);
  try {
    const project = { id: 'proj-1', name: '测试', brief: '测试', activeVersionId: null };
    putRecord(db, 'projects', project.id, project);
    const result = await orchestrateStoryPlan({
      projectId: project.id,
      title: '太空站维修',
      script: '宇航员来到太空站修理机械臂。',
      planningMode: 'deterministic',
      useKnowledge: false,
    }, {
      db,
      runtime: dir,
      projectApi: async (method, path, body) => {
        if (method === 'POST' && path.endsWith('/scripts')) {
          return { body: { id: 'scr-1', ...body } };
        }
        if (method === 'POST' && path === '/api/plans') {
          return { body: { id: 'plan-1', ...body } };
        }
        if (method === 'PUT' && path.endsWith('/active-version')) {
          return { body: { ...project, activeVersionId: body.versionId } };
        }
        return { body: {} };
      },
      assetCatalogFn: async () => catalog,
      resourceOverrides: () => new Map(),
      readAssetIndexSafe: async () => JSON.parse(readFileSync(join(dir, 'asset-index.json'), 'utf8')),
      readCapabilitiesSafe: async () => null,
      readSceneGeometry: async () => ({ scenes: {}, characters: {} }),
      requestPlanFn: async (input) => ({
        runId: 'run-orch',
        status: 'pass',
        findings: [],
        provenance: { modelProducedArt: false },
        modelCalls: [],
        plan: { title: input.title, logline: input.brief, shots: [{ id: 'S01', sceneId: 'SC1', durationSeconds: 3 }] },
        binding: {
          schema: 'plan-binding/1',
          scene_map: { SC1: { scene_ref: 'scene/courtyard_day@1' } },
          character_map: { 邮差伊莱: { instance_id: 'a1', asset_ref: 'character/postman_eli@1', position: { x: 160, y: 139 }, facing: 'right', action: 'idle' } },
          prop_map: {},
          event_map: { S01: [] },
          camera_map: { S01: [{ id: 'c1', start: 0, duration: 90, action: 'fixed', position: { x: 160, y: 90 } }] },
          transition_map: { S01: 'cut' },
        },
        timeline: { schema: 'director-timeline/1', fps: 30, totalFrames: 90, shots: [{ shotId: 'S01', startFrame: 0, endFrame: 90, durationFrames: 90, events: [] }] },
      }),
      directorModelConfigFn: () => null,
      ingestPlanModelCallsFn: () => {},
    });

    assert.equal(result.matchedAssets.fallbackUsed, true);
    assert.deepEqual(result.matchedAssets.fallback, { sceneFallback: true, characterFallback: true });
    assert.equal(Array.isArray(result.assetWarnings), true);
    assert.equal(result.assetWarnings.length, 2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── R3-2: analyzeStoryAssetGaps & slug normalization & empty catalog ────────

test('R3 单元测试：analyzeStoryAssetGaps 空库不抛 409、全小写 slug 归一、识别可复用与缺失建议', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'p5-r3-empty-cat-'));
  try {
    // 1. 空 script -> 400 SCRIPT_REQUIRED
    await assert.rejects(
      () => analyzeStoryAssetGaps({ runtimeDir: emptyDir, script: '   ' }),
      err => err.status === 400 && err.code === 'SCRIPT_REQUIRED',
    );

    // 2. 空资产目录绝不抛 409 NO_EXECUTABLE_SCENE/CHARACTER
    const emptyGap = await analyzeStoryAssetGaps({
      runtimeDir: emptyDir,
      title: '空库分析',
      script: '场景：深夜小巷\n侦探：是谁拿着灯笼？\n侦探举起灯笼。',
    });
    assert.equal(emptyGap.hasGaps, true);
    assert.equal(emptyGap.fallbackPreview.scene, null);
    assert.deepEqual(emptyGap.fallbackPreview.characters, []);
    assert.ok(emptyGap.missing.length >= 2);

    // 3. 全小写 slug 规范化（含大写字母与中文）
    assert.match(normalizeAssetSlug('Cyber_Knight_V2', 'character'), /^[a-z0-9][a-z0-9_-]{0,63}$/);
    assert.equal(normalizeAssetSlug('Cyber_Knight_V2', 'character'), 'cyber_knight_v2');
    assert.equal(normalizeAssetSlug('侦探', 'character'), 'detective');
    assert.match(normalizeAssetSlug('未知神秘机械师', 'character'), /^custom_[a-f0-9]{8}$/);
    for (const item of emptyGap.missing) {
      assert.match(item.slug, /^[a-z0-9][a-z0-9_-]{0,63}$/, `slug ${item.slug} 必须全小写合规`);
      assert.ok(item.suggestion.appearance);
      assert.ok(item.suggestion.palette);
      assert.ok(item.suggestion.canvas?.width > 0);
    }
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

// ─── R3-3: assetGenerator 单元测试（template/202轮询/build_script LLM修复重试/source_image/validate/approve/export/503）

test('R3 单元测试：assetGenerator 覆盖 template、202轮询、build_script LLM修复重试、source_image、sheet校验与 503/502 诊断', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p5-r3-gen-unit-'));
  const assetRoot = mkdtempSync(join(tmpdir(), 'p5-r3-stub-root-'));
  seedRuntime(dir);
  const db = openDatabase(dir);
  const sealer = createSealer(Buffer.alloc(32, 5));
  seedAssetGeneratorModel(db, sealer);

  const stub = await startAssetServiceStub(assetRoot, { asyncPoll: true });

  try {
    // 1. template character (32x32, 4 frames) + 202 JobView polling + sheet validation + approve uses _sheet.png
    const charRec = await generateAssetWithService({
      db,
      sealer,
      runtimeDir: dir,
      assetServiceUrl: stub.baseUrl,
      assetServiceRoot: assetRoot,
      pollIntervalMs: 15,
      payload: {
        kind: 'character',
        name: 'Night_Guard',
        source: 'template',
        params: { cloth: '#3b5dc9', extraUiNoise: 'must-strip' },
        extraIgnoredField: 'should-not-reach-asset-service',
      },
    });
    assert.equal(charRec.status, 'succeeded');
    assert.equal(charRec.slug, 'night_guard');
    assert.deepEqual(charRec.canvas, [32, 32]);
    assert.equal(charRec.frames, 4);
    assert.ok(charRec.files.primary);
    assert.ok(charRec.files.sheet);
    assert.ok(charRec.files.sheetJson);

    // 验证向 /assets/character 发出的请求严格遵循 StrictModel 白名单且使用了 32x32
    const charGenReq = stub.requests.find(r => r.pathname === '/assets/character');
    assert.equal(charGenReq.body.params.size, 32);
    assert.equal('extraUiNoise' in charGenReq.body.params, false);
    assert.equal('extraIgnoredField' in charGenReq.body, false);

    // 验证 /jobs/:id 被轮询
    assert.ok(stub.requests.some(r => r.pathname.startsWith('/jobs/')), '202 JobView 必须触发轮询');

    // 验证 /assets/validate 分别校验了主图与 _sheet.png + _sheet.json
    const valReqs = stub.requests.filter(r => r.pathname === '/assets/validate');
    assert.equal(valReqs.length, 2, '多帧角色应分别校验 primary 与 sheet+sheet_json');
    assert.equal(valReqs[0].body.path, 'characters/night_guard/night_guard.png');
    assert.equal(valReqs[1].body.path, 'characters/night_guard/night_guard_sheet.png');
    assert.equal(valReqs[1].body.sheet_json, 'characters/night_guard/night_guard_sheet.json');

    // 审批入库：将 _sheet.png 传给 registerCustomAsset 并被 assetCatalog 发现
    const approved = await approveAndRegisterGeneratedAsset({
      runtimeDir: dir,
      genId: charRec.genId,
      approved: true,
    });
    assert.equal(approved.ref, 'character/night_guard@1');
    const registeredSheetPath = approved.registered.descriptor.actions[0].clip.sheet_png;
    assert.ok(registeredSheetPath && existsSync(registeredSheetPath));
    assert.equal(
      Buffer.compare(
        readFileSync(registeredSheetPath),
        readFileSync(join(assetRoot, 'characters', 'night_guard', 'night_guard_sheet.png')),
      ),
      0,
      '审批入库时应将多帧 _sheet.png 写入自定义资产精灵表',
    );
    assert.equal(approved.registered.descriptor.actions[0].frames, 4);
    const catAfterApprove = await assetCatalog({ runtimeDir: dir, include: 'production' });
    assert.equal(catAfterApprove.some(a => a.id === 'character/night_guard@1'), true, '入库后 assetCatalog 应立即可见');

    // 导出交付包：register -> approve -> delivery/export -> delivery/verify
    const exported = await exportGeneratedAssetBundle({
      runtimeDir: dir,
      genId: charRec.genId,
      assetServiceUrl: stub.baseUrl,
      reviewer: 'qa-tester',
    });
    assert.equal(exported.delivery.bundleId, 'bundle-p5-001');
    assert.equal(exported.delivery.verify.verified, true);

    // 2. prop (16) & scene (320x180) template params
    const propRec = await generateAssetWithService({
      runtimeDir: dir,
      assetServiceUrl: stub.baseUrl,
      assetServiceRoot: assetRoot,
      pollIntervalMs: 10,
      payload: { kind: 'prop', name: '古铜钥匙', slug: 'brass_key', source: 'template', params: { type: 'key' } },
    });
    assert.equal(propRec.status, 'succeeded');
    assert.deepEqual(propRec.canvas, [16, 16]);
    const propReq = stub.requests.find(r => r.pathname === '/assets/prop');
    assert.equal(propReq.body.params.size, 16);

    const sceneRec = await generateAssetWithService({
      runtimeDir: dir,
      assetServiceUrl: stub.baseUrl,
      assetServiceRoot: assetRoot,
      pollIntervalMs: 10,
      payload: { kind: 'scene', name: '夜巷背景', slug: 'night_alley', source: 'template', params: { theme: 'night' } },
    });
    assert.equal(sceneRec.status, 'succeeded');
    assert.deepEqual(sceneRec.canvas, [320, 180]);
    const sceneReq = stub.requests.find(r => r.pathname === '/assets/scene');
    assert.equal(sceneReq.body.params.width, 320);
    assert.equal(sceneReq.body.params.height, 180);

    // 3. build_script 失败 + LLM 修复重试闭环 (maxRetries=2)
    let llmCalls = 0;
    let capturedSecondPrompt = '';
    const retryRec = await generateAssetWithService({
      db,
      sealer,
      runtimeDir: dir,
      assetServiceUrl: stub.baseUrl,
      assetServiceRoot: assetRoot,
      pollIntervalMs: 10,
      payload: {
        kind: 'prop',
        name: '修复后灯笼',
        slug: 'repaired_lantern',
        source: 'build_script',
        buildScript: 'import pixelstudio\n# RAISE_SCRIPT_ERROR\n',
        maxRetries: 2,
      },
      chatFn: async (_cfg, messages) => {
        llmCalls += 1;
        capturedSecondPrompt = messages[1]?.content ?? '';
        return {
          text: '```python\nimport pixelstudio\ns = pixelstudio.Sprite(16, 16)\ns.save_png("repaired_lantern.png")\n```',
        };
      },
    });
    assert.equal(llmCalls, 1, '第 1 次脚本执行失败后应调用 LLM 修复 1 次');
    assert.ok(capturedSecondPrompt.includes('SCRIPT_FAILED'), 'LLM 修复请求应携带 failureContext 错误摘要');
    assert.equal(retryRec.status, 'succeeded');
    assert.equal(retryRec.attempts.length, 2);
    assert.equal(retryRec.attempts[0].status, 'failed');
    assert.equal(retryRec.attempts[1].status, 'succeeded');

    // 4. source_image upload + clean
    const cleanRec = await generateAssetWithService({
      runtimeDir: dir,
      assetServiceUrl: stub.baseUrl,
      assetServiceRoot: assetRoot,
      pollIntervalMs: 10,
      payload: {
        kind: 'prop',
        name: '清洗后道具',
        slug: 'cleaned_item',
        source: 'source_image',
        imageBase64: makeSolidPng(16, 16).toString('base64'),
        clean: { strip_checker: true, max_colors: 16, harden_alpha: true },
      },
    });
    assert.equal(cleanRec.status, 'succeeded');
    assert.equal(stub.requests.some(r => r.pathname === '/assets/upload' && r.isMultipart), true);
    const cleanReq = stub.requests.filter(r => r.pathname === '/assets/prop').at(-1);
    assert.equal(cleanReq.body.source, 'source_image');
    assert.equal(cleanReq.body.source_image, 'uploads/stub_uploaded.png');
    assert.equal(cleanReq.body.clean.max_colors, 16);

    // 5. 503 ASSET_SERVICE_ROOT_UNCONFIGURED 诊断契约（若宿主机默认路径不存在）或缺失文件结构化 502（绝不裸抛 ENOENT）
    if (!existsSync(DEFAULT_HOST_ASSET_ROOT)) {
      const prevRoot = process.env.STUDIO_ASSET_SERVICE_ROOT;
      const prevAlt = process.env.ASSET_SERVICE_ASSETS_DIR;
      delete process.env.STUDIO_ASSET_SERVICE_ROOT;
      delete process.env.ASSET_SERVICE_ASSETS_DIR;
      try {
        assert.throws(
          () => resolveAssetServiceRoot('/nonexistent/asset-service-root'),
          err => err.status === 503 && err.code === 'ASSET_SERVICE_ROOT_UNCONFIGURED',
        );
      } finally {
        if (prevRoot !== undefined) process.env.STUDIO_ASSET_SERVICE_ROOT = prevRoot;
        if (prevAlt !== undefined) process.env.ASSET_SERVICE_ASSETS_DIR = prevAlt;
      }
    } else {
      assert.equal(resolveAssetServiceRoot(assetRoot), assetRoot);
    }
  } finally {
    stub.server.close();
    stub.server.closeAllConnections?.();
    db.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(assetRoot, { recursive: true, force: true });
  }
});

// ─── R3-4: HTTP /api/resources/* 路由顺序、缺口分析、生成、预览、审批、导出与校验 ─

test('R3 HTTP 契约：/api/resources/gap-analysis、generate、generated/:id/preview|approve|export 与 INVALID_GENERATED_ID', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p5-r3-http-'));
  const assetRoot = mkdtempSync(join(tmpdir(), 'p5-r3-http-assets-'));
  seedRuntime(runtimeDir);
  const stub = await startAssetServiceStub(assetRoot, { asyncPoll: true });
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
      STUDIO_ASSET: stub.baseUrl,
      STUDIO_ASSET_SERVICE_ROOT: assetRoot,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await stopChild(child);
    stub.server.close();
    stub.server.closeAllConnections?.();
    rmSync(runtimeDir, { recursive: true, force: true });
    rmSync(assetRoot, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => (await fetch(`${base}/api/state/meta`).catch(() => null))?.ok === true, {
    label: 'Studio server 启动 (R3)',
  });

  // 1. 缺口分析 400 SCRIPT_REQUIRED
  const badGap = await api(base, 'POST', '/api/resources/gap-analysis', { script: '' });
  assert.equal(badGap.status, 400);
  assert.equal(badGap.body.code, 'SCRIPT_REQUIRED');

  // 2. 缺口分析命中可复用（邮差/院落）与缺失（侦探/竹林/灯笼）
  const gapRes = await api(base, 'POST', '/api/resources/gap-analysis', {
    title: '夜雨递信',
    script: '场景：竹林\n邮差伊莱：天快黑了。\n侦探：把那盏灯笼递过来。\n侦探拿起灯笼走进竹林。',
  });
  assert.equal(gapRes.status, 200, gapRes.text);
  assert.equal(gapRes.body.hasGaps, true);
  assert.equal(gapRes.body.reusable.characters.some(c => c.id === 'character/postman_eli@1'), true);
  assert.equal(gapRes.body.missing.some(m => m.kind === 'character' && m.name === '侦探'), true);
  assert.equal(gapRes.body.missing.some(m => m.kind === 'scene' && m.name === '竹林'), true);
  assert.equal(gapRes.body.missing.some(m => m.kind === 'prop' && m.name === '灯笼'), true);

  // 3. 路由顺序与 INVALID_GENERATED_ID 校验
  const badGenId = await api(base, 'GET', '/api/resources/generated/bad!id');
  assert.equal(badGenId.status, 400, badGenId.text);
  assert.equal(badGenId.body.code, 'INVALID_GENERATED_ID');

  const badPreviewId = await api(base, 'GET', '/api/resources/generated/bad!id/preview');
  assert.equal(badPreviewId.status, 400, badPreviewId.text);
  assert.equal(badPreviewId.body.code, 'INVALID_GENERATED_ID');

  // 4. POST /api/resources/generate
  const genRes = await api(base, 'POST', '/api/resources/generate', {
    kind: 'character',
    name: '侦探',
    slug: 'detective',
    source: 'template',
    params: { size: 32, cloth: '#29366f' },
  });
  assert.equal(genRes.status, 201, genRes.text);
  const genId = genRes.body.genId;
  assert.ok(genId);
  assert.equal(genRes.body.status, 'succeeded');

  // 5. GET /api/resources/generated & GET /api/resources/generated/:id/preview
  const listRes = await api(base, 'GET', '/api/resources/generated');
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.items.some(i => i.genId === genId), true);

  const previewScaled = await fetch(`${base}/api/resources/generated/${genId}/preview?variant=scaled`);
  assert.equal(previewScaled.status, 200);
  assert.match(previewScaled.headers.get('content-type') ?? '', /image\/png/);
  const previewBuf = Buffer.from(await previewScaled.arrayBuffer());
  assert.equal(previewBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

  const previewSheet = await fetch(`${base}/api/resources/generated/${genId}/preview?variant=sheet`);
  assert.equal(previewSheet.status, 200);
  assert.match(previewSheet.headers.get('content-type') ?? '', /image\/png/);

  // 6. POST /api/resources/generated/:id/approve -> Studio 自定义资产库立即生效
  const approveRes = await api(base, 'POST', `/api/resources/generated/${genId}/approve`, {
    approved: true,
  });
  assert.equal(approveRes.status, 200, approveRes.text);
  assert.equal(approveRes.body.ref, 'character/detective@1');

  const resourcesAfter = await api(base, 'GET', '/api/resources');
  assert.equal(resourcesAfter.status, 200);
  assert.equal(resourcesAfter.body.some(r => r.id === 'character/detective@1'), true);

  // 7. POST /api/resources/generated/:id/export -> Godot 交付导出闭环
  const exportRes = await api(base, 'POST', `/api/resources/generated/${genId}/export`, {
    reviewer: 'qa-http',
    targetProject: 'godot-asset-lab',
  });
  assert.equal(exportRes.status, 200, exportRes.text);
  assert.equal(exportRes.body.ok, true);
  assert.equal(exportRes.body.delivery.bundleId, 'bundle-p5-001');
  assert.equal(exportRes.body.delivery.verify.verified, true);
});

// ─── Gate 2 回归：palette 白名单、sheet_json/rig 持久化、previewQueue 合并与 prepareHostAssetIndex ───

test('R3/Gate2 回归：palette 中文描述白名单过滤 + approveAndRegisterGeneratedAsset 持久化 sheet_json 与角色 rig/actions clip', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p5-r3-gate2-rig-'));
  const assetRoot = mkdtempSync(join(tmpdir(), 'p5-r3-gate2-root-'));
  seedRuntime(dir);
  const stub = await startAssetServiceStub(assetRoot, { asyncPoll: false });

  try {
    // 1. 中文描述性 palette 不透传；合法命名 palette (sweetie16) 透传
    const chinesePaletteRec = await generateAssetWithService({
      runtimeDir: dir,
      assetServiceUrl: stub.baseUrl,
      assetServiceRoot: assetRoot,
      payload: {
        kind: 'character',
        name: 'palette_guard',
        source: 'template',
        palette: '明快像素色板 sweetie16（钴蓝 #3b5dc9 + 暖金 #ffcd75）',
      },
    });
    assert.equal(chinesePaletteRec.status, 'succeeded');
    const firstGenReq = stub.requests.find(r => r.pathname === '/assets/character' && r.body?.name === 'palette_guard');
    assert.equal('palette' in firstGenReq.body, false, '中文描述性 palette 不得透传到 asset-service');

    const namedPaletteRec = await generateAssetWithService({
      runtimeDir: dir,
      assetServiceUrl: stub.baseUrl,
      assetServiceRoot: assetRoot,
      payload: {
        kind: 'character',
        name: 'named_palette_hero',
        source: 'template',
        palette: 'sweetie16',
      },
    });
    assert.equal(namedPaletteRec.status, 'succeeded');
    const secondGenReq = stub.requests.find(r => r.pathname === '/assets/character' && r.body?.name === 'named_palette_hero');
    assert.equal(secondGenReq.body.palette, 'sweetie16', '合法命名 palette 应透传');

    // 2. approveAndRegisterGeneratedAsset + registerCustomAsset：sheet_json 与完整角色 rig/actions[].clip
    const approved = await approveAndRegisterGeneratedAsset({
      runtimeDir: dir,
      genId: namedPaletteRec.genId,
      approved: true,
    });
    const entry = approved.registered.entry;
    const desc = approved.registered.descriptor;

    assert.ok(entry.sheet_png && existsSync(entry.sheet_png), '自定义资产应落盘 sheet_png');
    assert.ok(entry.sheet_json && existsSync(entry.sheet_json), '自定义资产应同步落盘 sheet_json');

    assert.ok(Array.isArray(desc.foot_anchor) && desc.foot_anchor.length === 2, 'character 应含 foot_anchor');
    assert.equal(desc.rig?.model, 'limb_v1', 'character 应含 rig');
    assert.equal(desc.default_action, 'idle', 'character 应含 default_action');
    assert.ok(desc.contact_points && typeof desc.contact_points === 'object', 'character 应含 contact_points');

    for (const actionId of ['idle', 'walk']) {
      const act = desc.actions.find(a => a.id === actionId);
      assert.ok(act, `character.actions 应包含 ${actionId}`);
      assert.equal(act.clip?.mode, 'sheet');
      assert.equal(act.clip?.sheet_png, entry.sheet_png);
      assert.equal(act.clip?.sheet_json, entry.sheet_json);
      assert.ok(Array.isArray(act.clip?.frame_durations_frames) && act.clip.frame_durations_frames.length > 0);
      const sum = act.clip.frame_durations_frames.reduce((a, b) => a + b, 0);
      assert.equal(sum, act.frames, `${actionId} frame_durations_frames 总和必须等于 frames`);
    }
  } finally {
    stub.server.close();
    stub.server.closeAllConnections?.();
    rmSync(dir, { recursive: true, force: true });
    rmSync(assetRoot, { recursive: true, force: true });
  }
});

test('R3/Gate2 回归：previewQueue 写入含自定义资产的 asset-index.json + renderer prepareHostAssetIndex 路径重定位与 sha256 重算', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p5-r3-preview-reloc-'));
  seedRuntime(dir);
  const db = openDatabase(dir);

  try {
    // 1. 注册一个自定义角色并验证 previewQueue 写入合并后的 jobDir/asset-index.json
    const reg = await registerCustomAsset({
      runtimeDir: dir,
      approved: true,
      spriteBase64: makeSolidPng(128, 32).toString('base64'),
      spriteFilename: 'custom_scout_sheet.png',
      sheetJson: JSON.stringify({
        frames: [
          { frame: { x: 0, y: 0, w: 32, h: 32 }, duration: 100 },
          { frame: { x: 32, y: 0, w: 32, h: 32 }, duration: 100 },
          { frame: { x: 64, y: 0, w: 32, h: 32 }, duration: 100 },
          { frame: { x: 96, y: 0, w: 32, h: 32 }, duration: 100 },
        ],
      }),
      descriptor: {
        schema: 'asset-descriptor/1',
        asset_id: 'character/custom_scout',
        version: 1,
        kind: 'character',
        status: 'approved',
        display_name: '自定义斥候',
        canvas: { width: 32, height: 32, pixels_per_unit: 1, scale: 1 },
        origin: { anchor: 'foot_anchor', local: [16, 31] },
        bounds: { left: -8, top: -30, right: 8, bottom: 0 },
        facing: { default: 'right', supported: ['left', 'right'], mirror: true },
        actions: [{ id: 'idle', display_name: '待机', frames: 4, fps: 30, loop: true }],
      },
    });

    const planId = '11111111-2222-4333-8444-555555555555';
    putRecord(db, 'plan_versions', planId, {
      id: planId,
      projectId: 'proj-pq',
      planFormat: 'director-plan/1',
      plan: { title: '自定义资产预演', shots: [{ id: 'S01', durationSeconds: 2 }] },
      binding: {
        schema: 'plan-binding/1',
        scene_map: { SC1: { scene_ref: 'scene/courtyard_day@1' } },
        character_map: { 斥候: { instance_id: 'scout1', asset_ref: reg.ref, position: { x: 160, y: 139 }, facing: 'right', action: 'idle' } },
        prop_map: {},
        camera_map: { S01: [] },
        event_map: { S01: [] },
        transition_map: { S01: 'cut' },
      },
      timeline: {
        schema: 'director-timeline/1',
        fps: 30,
        totalFrames: 60,
        shots: [{ shotId: 'S01', startFrame: 0, endFrame: 60, durationFrames: 60, events: [] }],
      },
      status: 'approved',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const queue = createPreviewQueue({
      db,
      runtime: dir,
      getRenderUrl: 'http://127.0.0.1:19999',
      requestFn: async (url) => {
        if (String(url).includes('/render/')) {
          return { frames: 60, hash: 'deadbeef', directory: 'renders/test' };
        }
        return { ok: true };
      },
    });

    const queued = queue.enqueue(planId);
    const outcome = await queued.promise;
    await queue.waitIdle();
    queue.close();

    assert.equal(outcome.status, 'ready');
    const pinnedIndexPath = join(dir, 'jobs', queued.previewJobId, 'asset-index.json');
    assert.equal(existsSync(pinnedIndexPath), true, 'previewQueue 必须写出 jobDir/asset-index.json');
    const pinnedIndex = JSON.parse(readFileSync(pinnedIndexPath, 'utf8'));
    assert.ok(pinnedIndex.assets?.[reg.ref], '合并后的 jobDir/asset-index.json 必须包含自定义资产条目');

    // 2. 在隔离的子进程中验证 renderer.mjs prepareHostAssetIndex 将容器 /runtime/... 路径重定位到宿主机并重算 descriptor_sha256
    const rendererRuntime = mkdtempSync(join(tmpdir(), 'p5-renderer-rt-'));
    const hostRuntime = mkdtempSync(join(tmpdir(), 'p5-host-rt-'));
    const jobDir = join(hostRuntime, 'jobs', 'job-reloc-1');
    mkdirSync(join(hostRuntime, 'custom-assets', 'descriptors'), { recursive: true });
    mkdirSync(join(hostRuntime, 'custom-assets', 'sprites'), { recursive: true });
    mkdirSync(jobDir, { recursive: true });
    writeFileSync(join(rendererRuntime, 'worker.key'), 'test-worker-key');

    const hostPng = join(hostRuntime, 'custom-assets', 'sprites', 'character_hero_1.png');
    const hostSheetJson = join(hostRuntime, 'custom-assets', 'sprites', 'character_hero_1_sheet.json');
    const hostDesc = join(hostRuntime, 'custom-assets', 'descriptors', 'character_hero_1.json');
    writeFileSync(hostPng, makeSolidPng(32, 32));
    writeFileSync(hostSheetJson, JSON.stringify({ frames: [{ frame: { x: 0, y: 0, w: 32, h: 32 }, duration: 100 }] }));
    writeFileSync(hostDesc, JSON.stringify({
      schema: 'asset-descriptor/1',
      asset_id: 'character/hero',
      version: 1,
      kind: 'character',
      actions: [{
        id: 'idle',
        frames: 4,
        clip: {
          mode: 'sheet',
          sheet_png: '/runtime/custom-assets/sprites/character_hero_1.png',
          sheet_json: '/runtime/custom-assets/sprites/character_hero_1_sheet.json',
        },
      }],
    }));

    const inputIndexPath = join(jobDir, 'asset-index.json');
    writeFileSync(inputIndexPath, JSON.stringify({
      schema: 'asset-index/1',
      assets: {
        'character/hero@1': {
          ref: 'character/hero@1',
          kind: 'character',
          descriptor_path: '/runtime/custom-assets/descriptors/character_hero_1.json',
          sheet_png: '/runtime/custom-assets/sprites/character_hero_1.png',
          sheet_json: '/runtime/custom-assets/sprites/character_hero_1_sheet.json',
          descriptor_sha256: 'stale-sha',
        },
      },
    }));

    try {
      const script = `
        import { prepareHostAssetIndex } from './studio/renderer.mjs';
        const out = await prepareHostAssetIndex(process.env.TEST_JOB_DIR, process.env.TEST_IN_INDEX, process.env.TEST_HOST_RT);
        console.log(JSON.stringify({ out }));
        process.exit(0);
      `;
      const childRes = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          STUDIO_RUNTIME: rendererRuntime,
          STUDIO_RENDER_PORT: '0',
          STUDIO_RENDER_BIND: '127.0.0.1',
          TEST_JOB_DIR: jobDir,
          TEST_IN_INDEX: inputIndexPath,
          TEST_HOST_RT: hostRuntime,
        },
        encoding: 'utf8',
      });
      assert.equal(childRes.status, 0, `renderer 子进程退出异常: ${childRes.stderr}`);

      const resolvedPath = join(jobDir, 'asset-index.resolved.json');
      assert.equal(existsSync(resolvedPath), true);
      const resolvedIndex = JSON.parse(readFileSync(resolvedPath, 'utf8'));
      const row = resolvedIndex.assets['character/hero@1'];

      assert.equal(row.sheet_png, hostPng);
      assert.equal(row.sheet_json, hostSheetJson);
      assert.equal(row.descriptor_path.startsWith(join(jobDir, 'custom-descriptors')), true);
      const writtenDescBytes = readFileSync(row.descriptor_path);
      const writtenDesc = JSON.parse(writtenDescBytes.toString('utf8'));
      assert.equal(writtenDesc.actions[0].clip.sheet_png, hostPng);
      assert.equal(writtenDesc.actions[0].clip.sheet_json, hostSheetJson);
      assert.equal(row.descriptor_sha256, sha256(writtenDescBytes), 'descriptor_sha256 必须按重写后的描述符字节重算');
    } finally {
      rmSync(rendererRuntime, { recursive: true, force: true });
      rmSync(hostRuntime, { recursive: true, force: true });
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
