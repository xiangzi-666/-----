import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createSealer, openDatabase, putRecord, tableCounts } from './db.mjs';
import { PROBE_SCHEMA, probeFingerprint } from './modelCapability.mjs';
import { sha256 } from './resourceMeta.mjs';
import {
  activateRule,
  analyzeReferenceWithModel,
  createExperiment,
  createManualReference,
  decideExperiment,
  deleteCase,
  deleteReference,
  deleteRule,
  listCases,
  listExperiments,
  listReferences,
  listRules,
  retrieveKnowledgeForTask,
  rollbackRule,
  saveCase,
  saveRule,
  suggestOptimizations,
  updateCase,
} from './knowledge.mjs';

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
    provenance: { source: 'phase3-knowledge-test', created_at: '2026-12-12T00:00:00Z' },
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

function seedReadyModel(db, sealer, { role = 'optimizer', imageInput = false } = {}) {
  const providerId = `prov-${role}`;
  const modelId = `model-${role}-${imageInput ? 'mm' : 'text'}`;
  const baseUrl = 'http://127.0.0.1:9999/v1';
  const protocol = 'openai-compatible';
  const modelName = imageInput ? 'vision-opt-1' : 'text-opt-1';

  putRecord(db, 'providers', providerId, {
    id: providerId,
    name: `Test Provider (${role})`,
    kind: 'language',
    protocol,
    baseUrl,
    enabled: true,
    archived: false,
    apiKeySealed: sealer.seal('test-secret-key'),
    keyLast4: '-key',
  });

  const probeItems = [
    { id: 'text', status: 'supported', at: new Date().toISOString() },
    { id: 'structuredOutput', status: 'supported', at: new Date().toISOString() },
    { id: 'imageInput', status: imageInput ? 'supported' : 'unsupported', at: new Date().toISOString() },
  ];

  putRecord(db, 'models', modelId, {
    id: modelId,
    providerId,
    modelName,
    providerModelName: modelName,
    displayName: modelName,
    enabled: true,
    archived: false,
    available: true,
    capabilities: { text: true, structuredOutput: true, imageInput },
    probe: {
      testedAt: new Date().toISOString(),
      probeSchema: PROBE_SCHEMA,
      fingerprint: probeFingerprint({ baseUrl, protocol, modelName, modelVersion: '' }),
      items: probeItems,
    },
  });

  putRecord(db, 'agent_bindings', role, {
    id: role,
    agentKey: role,
    modelId,
    enabled: true,
    configVersion: 1,
    params: {},
    requiredCapabilities: [],
    optionalCapabilities: [],
  });

  return { providerId, modelId, modelName };
}

function buildPlanResponseFromInput(directorInput) {
  const sceneRef = directorInput?.locations?.[0]?.sceneRef ?? 'scene/courtyard_day@1';
  const primaryChar = directorInput?.cast?.[0] ?? { role: '主角', id: 'actor1', assetRef: 'character/postman_eli@1' };
  return {
    runId: 'run-k-stub',
    status: 'pass',
    findings: [],
    provenance: { modelProducedArt: false },
    modelCalls: [],
    plan: {
      title: directorInput.title || '知识注入方案',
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
        const result = buildPlanResponseFromInput(body.input);
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, calls, baseUrl: `http://127.0.0.1:${server.address().port}` };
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

// ─── 1. Additive DB tables & tableCounts ─────────────────────────────────────

test('P3-2 单元测试：SQLite 增量知识表与 tableCounts 完整保留旧表', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-k-db-'));
  const db = openDatabase(dir);
  try {
    const counts = tableCounts(db);
    assert.equal(counts.reference_analyses, 0);
    assert.equal(counts.knowledge_cases, 0);
    assert.equal(counts.knowledge_rules, 0);
    assert.equal(counts.knowledge_experiments, 0);
    assert.equal(counts.projects, 0);
    assert.equal(counts.plan_versions, 0);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── 2. Reference Dissection (Manual + Unbound + Text-Only + Multimodal) ─────

test('P3-2 单元测试：手动导入严格区分观察/推断，模型未绑定与纯文本拒绝不伪造，多模态分析落库', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-k-ref-'));
  mkdirSync(join(dir, 'uploads'), { recursive: true });
  const db = openDatabase(dir);
  const sealer = createSealer(Buffer.alloc(32, 7));

  try {
    // 2a. Manual import
    const manual = createManualReference(db, {
      title: '雨夜悬疑短片拆解',
      genre: '悬疑',
      observations: ['0-3s 远景展示雨夜街道', '3-5s 邮差推门前停顿 0.8s'],
      inferences: ['停顿用于制造不确定感'],
      transferableMethods: ['推门前加 0.8s 停顿和门框特写'],
      sourceSpecifics: ['原作复杂的实时雨滴反射粒子'],
      rawNotes: 'Gemini 外部拆解笔记原文',
    });
    assert.equal(manual.analysisSource, 'manual_import');
    assert.equal(manual.modelEvaluated, false);
    assert.deepEqual(manual.observations, ['0-3s 远景展示雨夜街道', '3-5s 邮差推门前停顿 0.8s']);
    assert.deepEqual(manual.inferences, ['停顿用于制造不确定感']);
    assert.equal(listReferences(db).length, 1);

    // 2b. Model unbound -> honest 409 KNOWLEDGE_MODEL_NOT_READY
    await assert.rejects(
      () => analyzeReferenceWithModel({
        db,
        runtime: dir,
        sealer,
        payload: { title: '未绑定测试', notes: '一些文字' },
      }),
      err => err.status === 409 && err.code === 'KNOWLEDGE_MODEL_NOT_READY',
    );

    // 2c. Text-only optimizer bound, images supplied without allowTextOnly -> honest 409 KNOWLEDGE_MODEL_TEXT_ONLY
    seedReadyModel(db, sealer, { role: 'optimizer', imageInput: false });
    const imgId = '11111111-1111-4111-8111-111111111111';
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    writeFileSync(join(dir, 'uploads', `${imgId}.png`), pngBytes);
    putRecord(db, 'resources', imgId, { id: imgId, name: 'keyframe-1', suffix: '.png', uploaded: true });

    await assert.rejects(
      () => analyzeReferenceWithModel({
        db,
        runtime: dir,
        sealer,
        payload: { title: '关键帧测试', resourceIds: [imgId] },
      }),
      err => err.status === 409 && err.code === 'KNOWLEDGE_MODEL_TEXT_ONLY',
    );

    // 2d. Multimodal optimizer bound -> invokes chatFn with image_url and persists modelEvaluated=true
    seedReadyModel(db, sealer, { role: 'optimizer', imageInput: true });
    let capturedMessages = null;
    const aiRef = await analyzeReferenceWithModel({
      db,
      runtime: dir,
      sealer,
      payload: {
        title: '多模态关键帧拆解',
        genre: '悬疑',
        resourceIds: [imgId],
        notes: '第 1 帧参考',
      },
      chatFn: async (_config, messages) => {
        capturedMessages = messages;
        return {
          model: 'vision-opt-1',
          text: JSON.stringify({
            title: '多模态关键帧拆解',
            genre: '悬疑',
            observations: ['角色位于画面右侧三分线，左侧留出门口阴影'],
            inferences: ['通过负空间暗示门后有人'],
            transferableMethods: ['人物偏置构图配合门口负空间'],
            sourceSpecifics: ['原作高精细手绘纹理'],
          }),
        };
      },
    });
    assert.ok(Array.isArray(capturedMessages?.[1]?.content));
    assert.equal(capturedMessages[1].content.some(part => part.type === 'image_url'), true);
    assert.equal(aiRef.analysisSource, 'model_dissection');
    assert.equal(aiRef.modelEvaluated, true);
    assert.equal(aiRef.modality, 'multimodal_frames');
    assert.equal(listReferences(db).length, 2);

    deleteReference(db, manual.id);
    assert.equal(listReferences(db).length, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── 3. Cases, Rules Lifecycle, Retrieval Budget, Experiments & Rollback ─────

test('P3-2 单元测试：案例/规则生命周期 + 按需检索字符预算 + A/B 差异计算与回滚', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-k-life-'));
  const db = openDatabase(dir);
  const sealer = createSealer(Buffer.alloc(32, 9));

  try {
    const c1 = saveCase(db, {
      title: '门口停顿悬念案例',
      genre: '悬疑',
      stage: 'director',
      goal: '制造推门悬念',
      technique: '先给门框中景，角色停顿 0.8 秒再推门',
      effect: '增强紧张感',
      tags: ['悬疑', '停顿'],
      status: 'draft',
    });
    const c2 = updateCase(db, c1.id, { status: 'verified' });
    assert.equal(c2.status, 'verified');
    assert.equal(listCases(db, { status: 'verified' }).length, 1);

    const draftRule = saveRule(db, {
      title: '草稿规则不应被检索',
      stage: 'director',
      genre: '悬疑',
      content: '这是草稿内容，未验证不能注入。',
      tags: ['悬疑'],
    });
    assert.equal(draftRule.status, 'draft');

    const activeRule = saveRule(db, {
      title: '悬疑开场停顿法则',
      stage: 'director',
      genre: '悬疑',
      content: '角色接触关键门或道具前保留 0.8s 观察停顿并配合特写。',
      tags: ['悬疑', '停顿', '特写'],
    });
    const activated = activateRule(db, activeRule.id, { notes: '初版激活' });
    assert.equal(activated.status, 'active');
    assert.equal(activated.previousStatus, 'draft');
    assert.ok(activated.activatedAt);

    // Budget test: add a second long active rule and cap maxChars
    const activeRule2 = saveRule(db, {
      title: '超长辅助规则',
      stage: 'director',
      genre: '悬疑',
      content: '这是一条很长的规则内容，'.repeat(20),
      tags: ['悬疑'],
    });
    activateRule(db, activeRule2.id);

    const retrieval = retrieveKnowledgeForTask(db, {
      genre: '悬疑',
      stage: 'director',
      query: '邮差 停顿 特写',
      maxRules: 5,
      maxCases: 3,
      maxChars: 140,
    });
    assert.ok(retrieval.totalChars <= 140, `totalChars (${retrieval.totalChars}) 必须 <= 140`);
    assert.equal(retrieval.truncated, true);
    assert.equal(retrieval.rules.some(r => r.id === draftRule.id), false, 'draft 规则绝不能被检索');
    assert.equal(retrieval.promptInjection.includes('草稿内容'), false);

    // Experiment with real plan_versions + jobs in SQLite
    putRecord(db, 'plan_versions', 'plan-base', {
      id: 'plan-base',
      versionNo: 1,
      findings: [
        { severity: 'error', code: 'E1', message: '错1' },
        { severity: 'warning', code: 'W1', message: '警1' },
      ],
      validation: { status: 'blocked', counts: { error: 1, warning: 1 } },
      plan: { shots: [{ id: 'S01' }] },
      timeline: { totalFrames: 90, shots: [{ shotId: 'S01' }] },
    });
    putRecord(db, 'plan_versions', 'plan-cand', {
      id: 'plan-cand',
      versionNo: 2,
      findings: [],
      validation: { status: 'pass', counts: { error: 0, warning: 0 } },
      plan: { shots: [{ id: 'S01' }, { id: 'S02' }] },
      timeline: { totalFrames: 120, shots: [{ shotId: 'S01' }, { shotId: 'S02' }] },
    });
    putRecord(db, 'jobs', 'job-base', {
      id: 'job-base',
      status: 'completed',
      review: { technical_pass: true, aesthetic_weighted: 4.2 },
    });
    putRecord(db, 'jobs', 'job-cand', {
      id: 'job-cand',
      status: 'completed',
      review: {
        technical_pass: false,
        aesthetic_weighted: 3.1,
        issues: [{ category: 'narrative', description: '节奏过慢' }],
      },
      reviewDesk: {
        annotations: [{ id: 'ann-1', shotId: 'S01', category: 'pace', severity: 'major', text: '停顿过长导致拖沓' }],
      },
    });

    // Plan improvement experiment
    const expImproved = createExperiment(db, {
      title: '方案校验对照',
      ruleId: activeRule.id,
      baselinePlanId: 'plan-base',
      candidatePlanId: 'plan-cand',
    });
    assert.equal(expImproved.verdict, 'improved');
    assert.equal(expImproved.delta.errorCountDelta, -1);
    assert.equal(expImproved.delta.findingCountDelta, -2);

    // Job regression experiment -> decide rollback_rule
    const expRegressed = createExperiment(db, {
      title: '成片审片回归对照',
      ruleId: activeRule.id,
      baselineJobId: 'job-base',
      candidateJobId: 'job-cand',
    });
    assert.equal(expRegressed.verdict, 'regressed');
    assert.equal(expRegressed.delta.technicalPassDelta, -1);
    assert.ok(expRegressed.delta.aestheticWeightedDelta < 0);

    const decided = decideExperiment(db, expRegressed.id, {
      decision: 'rollback_rule',
      reason: '导致技术质检失败与审美分数下降',
    });
    assert.equal(decided.experiment.status, 'decided');
    assert.equal(decided.experiment.decision, 'rollback_rule');
    assert.equal(decided.rule.status, 'rolled_back');
    assert.equal(decided.rule.previousStatus, 'active');
    assert.equal(decided.rule.rollbackReason, '导致技术质检失败与审美分数下降');

    // Rolled back rule must be excluded from retrieval
    const afterRollback = retrieveKnowledgeForTask(db, {
      genre: '悬疑',
      stage: 'director',
      query: '停顿 特写',
      maxChars: 1800,
    });
    assert.equal(afterRollback.rules.some(r => r.id === activeRule.id), false, 'rolled_back 规则绝不能再被检索');

    // Optimizer heuristic fallback when unbound
    const heuristic = await suggestOptimizations({
      db,
      sealer,
      payload: { jobId: 'job-cand', planId: 'plan-base' },
    });
    assert.equal(heuristic.source, 'rule_heuristic');
    assert.equal(heuristic.modelEvaluated, false);
    assert.ok(heuristic.hypotheses.length >= 1);

    await assert.rejects(
      () => suggestOptimizations({ db, sealer, payload: { jobId: 'job-cand', requireModel: true } }),
      err => err.status === 409 && err.code === 'KNOWLEDGE_MODEL_NOT_READY',
    );

    // Manual rollback & delete cleanup
    const rolled = rollbackRule(db, activeRule2.id, { reason: '手动清理' });
    assert.equal(rolled.status, 'rolled_back');
    deleteRule(db, draftRule.id);
    deleteCase(db, c1.id);
    assert.equal(listRules(db).some(r => r.id === draftRule.id), false);
    assert.equal(listCases(db).length, 0);
    assert.equal(listExperiments(db).length, 2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── 4. HTTP Integration: Knowledge API + Story/Plan Retrieval Injection ─────

test('P3-2 HTTP 集成测试：/api/knowledge/* 闭环 + /api/plans/story 与 /api/plans/generate 知识注入 + /knowledge SPA', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p3-k-http-'));
  seedRuntime(runtimeDir);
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
      STUDIO_TEST_PIPELINE: 'fake',
      STUDIO_STATE_MODEL: 'v1',
      DIRECTOR_AGENT_URL: directorStub.baseUrl,
      DIRECTOR_API_TOKEN: 'phase3-test-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', d => logs.push(String(d)));
  child.stderr?.on('data', d => logs.push(String(d)));

  t.after(async () => {
    await stopChild(child);
    directorStub.server.close();
    directorStub.server.closeAllConnections?.();
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => {
    const res = await fetch(`${base}/api/state/meta`).catch(() => null);
    return res?.ok === true;
  }, { label: 'Studio server 启动' });

  // SPA /knowledge route
  const spaPage = await api(base, 'GET', '/knowledge');
  assert.equal(spaPage.status, 200, `SPA /knowledge 应返回 200，实际: ${spaPage.status} ${logs.join('')}`);
  assert.match(spaPage.headers.get('content-type') ?? '', /text\/html/);

  // Summary & readiness
  const summaryRes = await api(base, 'GET', '/api/knowledge/summary');
  assert.equal(summaryRes.status, 200);
  assert.equal(summaryRes.body.optimizer.wired, true);
  assert.equal(summaryRes.body.optimizer.roleCategory, 'live');
  assert.equal(summaryRes.body.optimizer.ready, false);

  // Manual reference
  const refRes = await api(base, 'POST', '/api/knowledge/references', {
    title: '送信节奏参考',
    genre: '日常',
    observations: ['角色走近信箱前停顿半秒'],
    inferences: ['半秒停顿让观众看清手里的信'],
    transferableMethods: ['交付信件前增加短停顿'],
    sourceSpecifics: ['原作夕阳滤镜'],
  });
  assert.equal(refRes.status, 201, refRes.text);
  assert.equal(refRes.body.analysisSource, 'manual_import');
  assert.equal(refRes.body.modelEvaluated, false);

  // Unbound /api/knowledge/analyze -> 409 KNOWLEDGE_MODEL_NOT_READY
  const analyzeUnbound = await api(base, 'POST', '/api/knowledge/analyze', {
    title: '无模型拆解',
    notes: '测试文本',
  });
  assert.equal(analyzeUnbound.status, 409);
  assert.equal(analyzeUnbound.body.code, 'KNOWLEDGE_MODEL_NOT_READY');

  // Case + Rule lifecycle
  const caseRes = await api(base, 'POST', '/api/knowledge/cases', {
    referenceId: refRes.body.id,
    title: '交付信件前停顿',
    genre: '通用',
    stage: 'director',
    goal: '突出关键道具信件',
    technique: '角色走到目标点后停顿 15 帧再触发交付动作',
    effect: '动作意图更清晰',
    tags: ['邮差', '信件', '停顿'],
    status: 'verified',
  });
  assert.equal(caseRes.status, 201);

  const draftRuleRes = await api(base, 'POST', '/api/knowledge/rules', {
    title: '未激活草稿规则',
    stage: 'director',
    genre: '通用',
    content: '草稿规则内容不得注入规划。',
  });
  assert.equal(draftRuleRes.status, 201);

  const activeRuleRes = await api(base, 'POST', '/api/knowledge/rules', {
    title: '邮差动作停顿规则',
    stage: 'director',
    genre: '通用',
    content: '角色进入院落交接信件前先停顿 0.5 秒并保持朝向一致。',
    tags: ['邮差', '院落', '停顿'],
    caseIds: [caseRes.body.id],
  });
  assert.equal(activeRuleRes.status, 201);
  const activateRes = await api(base, 'POST', `/api/knowledge/rules/${activeRuleRes.body.id}/activate`, {
    notes: 'HTTP 激活',
  });
  assert.equal(activateRes.status, 200);
  assert.equal(activateRes.body.status, 'active');

  // Retrieval preview API
  const retrieveRes = await api(base, 'POST', '/api/knowledge/retrieve', {
    stage: 'director',
    query: '邮差 院落',
    maxChars: 500,
  });
  assert.equal(retrieveRes.status, 200);
  assert.ok(retrieveRes.body.totalChars <= 500);
  assert.equal(retrieveRes.body.rules.some(r => r.id === activeRuleRes.body.id), true);
  assert.equal(retrieveRes.body.rules.some(r => r.id === draftRuleRes.body.id), false);

  // Story orchestration injects knowledgeHints & appliedRuleIds
  const storyRes = await api(base, 'POST', '/api/plans/story', {
    title: '知识注入故事测试',
    script: '邮差伊莱走进院落，停顿片刻后敲响木门。',
    planningMode: 'deterministic',
    autoPreview: false,
  });
  assert.equal(storyRes.status, 201, storyRes.text);
  assert.ok(Array.isArray(storyRes.body.plan.appliedRuleIds));
  assert.equal(storyRes.body.plan.appliedRuleIds.includes(activeRuleRes.body.id), true);
  assert.equal(storyRes.body.plan.appliedRuleIds.includes(draftRuleRes.body.id), false);
  assert.match(storyRes.body.plan.directorInput.knowledgeHints, /邮差动作停顿规则/);

  // Verify directorStub actually received knowledgeHints
  assert.match(directorStub.calls.at(-1).body.input.knowledgeHints, /邮差动作停顿规则/);

  // /api/plans/generate also injects knowledgeHints & appliedRuleIds
  const genRes = await api(base, 'POST', '/api/plans/generate', {
    projectId: storyRes.body.project.id,
    planningMode: 'deterministic',
    autoPreview: false,
    directorInput: {
      schema: 'director-input/1',
      title: '生成接口注入测试',
      brief: '邮差在院落交信',
      script: '邮差走进院落。',
      cast: [{ id: 'eli', role: '邮差', kind: 'character', assetRef: 'character/postman_eli@1', requiresActions: ['idle'] }],
      locations: [{ key: 'SC1', name: '院落', sceneRef: 'scene/courtyard_day@1' }],
    },
  });
  assert.equal(genRes.status, 201, genRes.text);
  assert.ok(Array.isArray(genRes.body.appliedRuleIds));
  assert.equal(genRes.body.appliedRuleIds.includes(activeRuleRes.body.id), true);
  assert.match(genRes.body.directorInput.knowledgeHints, /邮差动作停顿规则/);

  // Create experiment + decide rollback_rule -> rolls back activeRuleRes
  const expRes = await api(base, 'POST', '/api/knowledge/experiments', {
    title: 'HTTP 对照实验与回滚',
    ruleId: activeRuleRes.body.id,
    baselinePlanId: storyRes.body.plan.id,
    candidatePlanId: genRes.body.id,
    metricsBefore: { aestheticWeighted: 4.1 },
    metricsAfter: { aestheticWeighted: 3.4 },
  });
  assert.equal(expRes.status, 201);
  assert.equal(expRes.body.verdict, 'regressed');

  const decideRes = await api(base, 'POST', `/api/knowledge/experiments/${expRes.body.id}/decide`, {
    decision: 'rollback_rule',
    reason: '审美分回退，确认回滚',
  });
  assert.equal(decideRes.status, 200);
  assert.equal(decideRes.body.rule.status, 'rolled_back');

  // After rollback, POST /api/plans/generate no longer injects rolled_back rule
  const genAfterRollback = await api(base, 'POST', '/api/plans/generate', {
    projectId: storyRes.body.project.id,
    planningMode: 'deterministic',
    autoPreview: false,
    directorInput: {
      schema: 'director-input/1',
      title: '回滚后生成测试',
      brief: '邮差在院落交信',
      script: '邮差走进院落。',
      cast: [{ id: 'eli', role: '邮差', kind: 'character', assetRef: 'character/postman_eli@1', requiresActions: ['idle'] }],
      locations: [{ key: 'SC1', name: '院落', sceneRef: 'scene/courtyard_day@1' }],
    },
  });
  assert.equal(genAfterRollback.status, 201);
  assert.equal((genAfterRollback.body.appliedRuleIds ?? []).includes(activeRuleRes.body.id), false);

  // Optimize heuristic endpoint
  const optRes = await api(base, 'POST', '/api/knowledge/optimize', {
    planId: genRes.body.id,
    feedback: '希望开头停顿更自然',
  });
  assert.equal(optRes.status, 200);
  assert.equal(optRes.body.source, 'rule_heuristic');
  assert.equal(optRes.body.modelEvaluated, false);
  assert.ok(Array.isArray(optRes.body.hypotheses) && optRes.body.hypotheses.length >= 1);
});

test('P3-2 回归测试：retrieveKnowledgeForTask 传入 maxChars=null/空字符串时应回退默认预算而非归零，且过小预算不残留空标题', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-k-budget-null-'));
  const db = openDatabase(dir);
  try {
    const rule = saveRule(db, {
      title: '停顿节奏规则',
      stage: 'director',
      genre: '通用',
      content: '角色入场前保持半秒停顿以便观众识别主体。',
      tags: ['停顿'],
    });
    activateRule(db, rule.id);

    for (const badBudget of [null, '']) {
      const res = retrieveKnowledgeForTask(db, {
        stage: 'director',
        query: '停顿',
        maxChars: badBudget,
      });
      assert.equal(res.rules.length, 1, `maxChars=${JSON.stringify(badBudget)} 不应将预算清零`);
      assert.ok(res.totalChars > 0);
    }

    const tiny = retrieveKnowledgeForTask(db, {
      stage: 'director',
      query: '停顿',
      maxChars: 15,
    });
    assert.equal(tiny.rules.length, 0);
    assert.equal(tiny.promptInjection, '', '装不下任何条目时不应残留空段落标题');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
