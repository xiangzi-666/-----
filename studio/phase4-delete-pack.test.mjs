import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { sha256 } from './resourceMeta.mjs';
import { extractZipEntries } from './knowledgePack.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SAMPLE_ZIP_PATH = join(REPO_ROOT, '拆解素材', 'video_1_pixel_animation_research_pack.zip');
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
    provenance: { source: 'phase4-delete-pack-test', created_at: '2026-12-12T00:00:00Z' },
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
      ? {
          scene: {
            ground_y: 139,
            walk_bounds: { left: 16, right: 304 },
            obstacles: [],
          },
        }
      : {}),
    ...extra,
  };
}

function seedRuntime(runtimeDir) {
  const descDir = join(runtimeDir, 'descriptors');
  mkdirSync(descDir, { recursive: true });
  const eliDesc = makeDescriptor('character/postman_eli@1', 'character', { display_name: '送信邮差伊莱' });
  const yardDesc = makeDescriptor('scene/courtyard_day@1', 'scene', { display_name: '昼间院落' });
  const eliText = JSON.stringify(eliDesc, null, 2);
  const yardText = JSON.stringify(yardDesc, null, 2);
  const eliPath = join(descDir, 'postman_eli.json');
  const yardPath = join(descDir, 'courtyard_day.json');
  writeFileSync(eliPath, eliText);
  writeFileSync(yardPath, yardText);

  writeFileSync(join(runtimeDir, 'asset-index.json'), JSON.stringify({
    generated_at: '2026-12-12T00:00:00Z',
    assets: {
      'character/postman_eli@1': {
        ref: 'character/postman_eli@1',
        asset_id: 'character/postman_eli',
        version: 1,
        kind: 'character',
        display_name: '送信邮差伊莱',
        content_hash: sha256(Buffer.from(eliText)),
        descriptor_path: eliPath,
        descriptor_status: 'approved',
        descriptor_sha256: sha256(Buffer.from(eliText)),
        descriptor_missing: false,
        quarantined: false,
        production_eligible: true,
        exclusion_reasons: [],
      },
      'scene/courtyard_day@1': {
        ref: 'scene/courtyard_day@1',
        asset_id: 'scene/courtyard_day',
        version: 1,
        kind: 'scene',
        display_name: '昼间院落',
        content_hash: sha256(Buffer.from(yardText)),
        descriptor_path: yardPath,
        descriptor_status: 'approved',
        descriptor_sha256: sha256(Buffer.from(yardText)),
        descriptor_missing: false,
        quarantined: false,
        production_eligible: true,
        exclusion_reasons: [],
      },
    },
  }, null, 2));
  writeFileSync(join(runtimeDir, 'capabilities.json'), JSON.stringify({
    actions: ['idle', 'walk', 'talk'],
    emotions: ['neutral', 'happy', 'urgent'],
    camera_shots: ['wide', 'medium', 'close_up'],
  }, null, 2));
  writeFileSync(join(runtimeDir, 'scene-geometry.json'), JSON.stringify({
    'scene/courtyard_day@1': { ground_y: 139, walk_bounds: { left: 16, right: 304 }, obstacles: [] },
  }, null, 2));
}

function startDirectorStub() {
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    req.resume();
    req.on('end', () => {
      if (url.pathname === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (url.pathname === '/v1/plans') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          runId: 'run-p4-stub',
          status: 'pass',
          findings: [],
          provenance: { modelProducedArt: false },
          modelCalls: [],
          plan: {
            title: '测试方案',
            logline: '桩导演方案',
            shots: [{ id: 'S01', sceneId: 'SC1', durationSeconds: 4, description: '入场', action: '站立' }],
          },
          binding: {
            schema: 'plan-binding/1',
            scene_map: { SC1: { scene_ref: 'scene/courtyard_day@1' } },
            character_map: {
              邮差: {
                instance_id: 'actor1',
                asset_ref: 'character/postman_eli@1',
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
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  return new Promise((resolveSrv, reject) => {
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      resolveSrv({ server: srv, baseUrl: `http://127.0.0.1:${srv.address().port}` });
    });
  });
}

test('Phase 4 回归：删除闭环（自定义资产/软归档、剧本、方案、任务、运营台账）+ Gemini 20文件拆解包导入与导演规则激活', { timeout: 60000 }, async (t) => {
  assert.equal(existsSync(SAMPLE_ZIP_PATH), true, `样本拆解包不存在: ${SAMPLE_ZIP_PATH}`);

  // 0. 直接验证 ZIP 解压器能提取全部 20 个文件
  const zipBuf = readFileSync(SAMPLE_ZIP_PATH);
  const zipEntries = extractZipEntries(zipBuf);
  assert.equal(zipEntries.length, 20, `样本 ZIP 应包含 20 个文件，实际: ${zipEntries.length}`);
  assert.equal(zipEntries.some(e => e.filename === '18_knowledge_candidates.json'), true);

  const runtimeDir = mkdtempSync(join(tmpdir(), 'p4-del-pack-'));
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
      DIRECTOR_API_TOKEN: 'phase4-test-key',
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
  await waitFor(async () => (await fetch(`${base}/api/state/meta`).catch(() => null))?.ok === true, {
    label: 'Studio server 启动',
  });

  // ─── 1. 资产物理删除（自定义资产）与内置索引软归档/恢复 ───
  const customDraft = await api(base, 'POST', '/api/resources/custom/draft', {
    name: '临时巡夜守卫',
    kind: 'character',
    slug: 'temp_night_guard',
    prompt: '手持风灯的像素守卫',
  });
  assert.equal(customDraft.status, 200, customDraft.text);

  const createdCustom = await api(base, 'POST', '/api/resources/custom', {
    descriptor: customDraft.body.descriptor,
    spriteBase64: TINY_PNG_BASE64,
    spriteFilename: 'temp_night_guard.png',
    approved: true,
  });
  assert.equal(createdCustom.status, 201, createdCustom.text);
  const customRef = createdCustom.body.ref;
  assert.equal(customRef, 'character/temp_night_guard@1');

  const delCustom = await api(base, 'DELETE', `/api/resources/${encodeURIComponent(customRef)}`);
  assert.equal(delCustom.status, 200, delCustom.text);
  assert.equal(delCustom.body.deleted, true);

  const afterCustomDel = await api(base, 'GET', '/api/resources?include=all');
  assert.equal(afterCustomDel.status, 200);
  assert.equal(afterCustomDel.body.some(r => r.id === customRef), false, '自定义资产物理删除后应从列表消失');

  // 内置索引资产：不带 ?soft=1 仍返回 409 ASSET_INDEX_PROTECTED
  const eliId = 'character/postman_eli@1';
  const eliHard = await api(base, 'DELETE', `/api/resources/${encodeURIComponent(eliId)}`);
  assert.equal(eliHard.status, 409);
  assert.equal(eliHard.body.code, 'ASSET_INDEX_PROTECTED');

  // 带 ?soft=1 时软归档，不在默认生产列表，仍在 ?include=all 且可恢复
  const eliSoft = await api(base, 'DELETE', `/api/resources/${encodeURIComponent(eliId)}?soft=1`);
  assert.equal(eliSoft.status, 200, eliSoft.text);
  assert.equal(eliSoft.body.ok, true);
  assert.equal(eliSoft.body.archived, true);
  assert.equal(eliSoft.body.softDeleted, true);

  const prodAfterSoft = await api(base, 'GET', '/api/resources');
  assert.equal(prodAfterSoft.body.some(r => r.id === eliId), false, '软归档后不应出现在默认生产库');

  const allAfterSoft = await api(base, 'GET', '/api/resources?include=all');
  const eliArchivedItem = allAfterSoft.body.find(r => r.id === eliId);
  assert.ok(eliArchivedItem);
  assert.equal(eliArchivedItem.archived, true);

  const eliRestore = await api(base, 'PUT', `/api/resources/${encodeURIComponent(eliId)}`, { archived: false });
  assert.equal(eliRestore.status, 200, eliRestore.text);
  assert.equal(eliRestore.body.archived, false);

  // ─── 2. 剧本、方案（含 activeVersionId 回退）、任务与运营台账 W0/W7/W8 删除 ───
  const projRes = await api(base, 'POST', '/api/projects', {
    name: '删除闭环验证项目',
    brief: '验证脚本、方案、任务和台账删除',
  });
  assert.equal(projRes.status, 201, projRes.text);
  const projId = projRes.body.id;

  const s1 = await api(base, 'POST', `/api/projects/${projId}/scripts`, { title: '第一稿', body: '邮差敲门。' });
  const s2 = await api(base, 'POST', `/api/projects/${projId}/scripts`, { title: '第二稿', body: '邮差递信后停顿。' });
  assert.equal(s1.status, 201);
  assert.equal(s2.status, 201);

  const delScript1 = await api(base, 'DELETE', `/api/projects/${projId}/scripts/${s1.body.id}`);
  assert.equal(delScript1.status, 200, delScript1.text);
  assert.equal(delScript1.body.deleted, true);

  const projAfterScriptDel = await api(base, 'GET', `/api/projects/${projId}`);
  assert.equal(projAfterScriptDel.body.scripts.some(s => s.id === s1.body.id), false);
  assert.equal(projAfterScriptDel.body.scripts.some(s => s.id === s2.body.id), true);

  const p1Story = await api(base, 'POST', '/api/plans/story', {
    projectId: projId,
    title: '方案 V1',
    script: '邮差：敲门送第一封信。',
    planningMode: 'deterministic',
    autoApprove: true,
    autoPreview: false,
  });
  const p2Story = await api(base, 'POST', '/api/plans/story', {
    projectId: projId,
    title: '方案 V2',
    script: '邮差：走进院落并停顿半秒。',
    planningMode: 'deterministic',
    autoApprove: true,
    autoPreview: false,
  });
  assert.equal(p1Story.status, 201, p1Story.text);
  assert.equal(p2Story.status, 201, p2Story.text);
  const p1 = { body: p1Story.body.plan };
  const p2 = { body: p2Story.body.plan };

  const projTwoPlans = await api(base, 'GET', `/api/projects/${projId}`);
  assert.equal(projTwoPlans.body.activeVersionId, p2.body.id);

  // 删除当前 activeVersionId p2 -> 自动回退为 p1
  const delPlan2 = await api(base, 'DELETE', `/api/plans/${p2.body.id}`);
  assert.equal(delPlan2.status, 200, delPlan2.text);
  assert.equal(delPlan2.body.deleted, true);

  const projOnePlan = await api(base, 'GET', `/api/projects/${projId}`);
  assert.equal(projOnePlan.body.activeVersionId, p1.body.id);

  // 创建任务并验证：运行中/排队中拒绝删除，终态可删除
  const jobRes = await api(base, 'POST', '/api/jobs', {
    mode: 'plan',
    projectId: projId,
    scriptVersionId: s2.body.id,
    planVersionId: p1.body.id,
  });
  assert.equal(jobRes.status, 202, jobRes.text);
  const jobId = jobRes.body.id;

  // 若仍处于活跃状态，尝试删除必须被 409 拦截
  const activeCheck = await api(base, 'GET', `/api/jobs/${jobId}`);
  if (activeCheck.body.status === 'queued' || activeCheck.body.status === 'running') {
    const rejectDel = await api(base, 'DELETE', `/api/jobs/${jobId}`);
    assert.equal(rejectDel.status, 409);
  }

  // 取消并等待终态
  await api(base, 'POST', `/api/jobs/${jobId}/cancel`, {});
  const finishedJob = await waitFor(async () => {
    const j = await api(base, 'GET', `/api/jobs/${jobId}`);
    if (j.status === 200 && ['canceled', 'succeeded', 'failed'].includes(j.body.status)) {
      return j.body;
    }
    return null;
  }, { label: '等待任务进入终态' });
  assert.ok(['canceled', 'succeeded', 'failed'].includes(finishedJob.status));

  const delJob = await api(base, 'DELETE', `/api/jobs/${jobId}`);
  assert.equal(delJob.status, 200, delJob.text);
  assert.equal(delJob.body.deleted, true);
  const jobAfterDel = await api(base, 'GET', `/api/jobs/${jobId}`);
  assert.equal(jobAfterDel.status, 404);

  // 删除剩余方案 p1 -> activeVersionId 变为 null
  const delPlan1 = await api(base, 'DELETE', `/api/plans/${p1.body.id}`);
  assert.equal(delPlan1.status, 200, delPlan1.text);
  const projEmptyPlan = await api(base, 'GET', `/api/projects/${projId}`);
  assert.equal(projEmptyPlan.body.activeVersionId, null);

  // 运营 W0 / W7 / W8 删除
  const w0Lead = await api(base, 'POST', '/api/ops/w0', {
    action: 'lead',
    topic: '待删除 W0 选题',
    angle: '验证 W0 清理',
    source: 'manual',
    score: 8.5,
  });
  assert.equal(w0Lead.status, 201, w0Lead.text);
  const delW0 = await api(base, 'DELETE', `/api/ops/w0/${encodeURIComponent(w0Lead.body.id)}`);
  assert.equal(delW0.status, 200, delW0.text);
  const w0List = await api(base, 'GET', '/api/ops/w0');
  assert.equal((w0List.body.leads || []).some(l => l.id === w0Lead.body.id), false);

  // 为 W7 建一个终态任务
  const job2 = await api(base, 'POST', '/api/jobs', {
    mode: 'prompt',
    brief: '台账测试任务',
  });
  assert.equal(job2.status, 202, job2.text);
  const w7Entry = await api(base, 'POST', '/api/ops/w7', {
    jobId: job2.body.id,
    title: '待删除发布台账',
    notes: '验证 W7 删除',
  });
  assert.equal(w7Entry.status, 201, w7Entry.text);

  const w8Entry = await api(base, 'POST', '/api/ops/w8', {
    ledgerId: w7Entry.body.id,
    diggCount: 12,
    shareCount: 1,
    note: '验证 W8 删除',
  });
  assert.equal(w8Entry.status, 201, w8Entry.text);

  const delW8 = await api(base, 'DELETE', `/api/ops/w8/${encodeURIComponent(w8Entry.body.id)}`);
  assert.equal(delW8.status, 200, delW8.text);
  const w8List = await api(base, 'GET', '/api/ops/w8');
  assert.equal((w8List.body.entries || []).some(m => m.id === w8Entry.body.id), false);

  const delW7 = await api(base, 'DELETE', `/api/ops/w7/${encodeURIComponent(w7Entry.body.id)}`);
  assert.equal(delW7.status, 200, delW7.text);
  const w7List = await api(base, 'GET', '/api/ops/w7');
  assert.equal((w7List.body.entries || []).some(e => e.id === w7Entry.body.id), false);

  // ─── 3. Gemini 20 文件拆解包导入、分类管理、文件安全读取、批量晋升激活导演规则、检索与连带删除 ───
  const taxRes = await api(base, 'GET', '/api/knowledge/taxonomy');
  assert.equal(taxRes.status, 200, taxRes.text);
  assert.ok(Array.isArray(taxRes.body.categories) && taxRes.body.categories.length >= 5);
  assert.ok(Array.isArray(taxRes.body.statuses) && taxRes.body.statuses.includes('curated') && taxRes.body.statuses.includes('verified'));
  assert.ok(Array.isArray(taxRes.body.dimensions) && taxRes.body.dimensions.length >= 4);

  const imported = await api(base, 'POST', '/api/knowledge/references/import-pack', {
    filename: 'video_1_pixel_animation_research_pack.zip',
    zipBase64: zipBuf.toString('base64'),
    archiveCategory: 'pixel_craft',
    archiveStatus: 'inbox',
    rating: 5,
    genre: '像素动画',
    tags: ['gemini-pack', 'pixel-combat'],
  });
  assert.equal(imported.status, 201, imported.text);
  const refId = imported.body.id;
  assert.equal(imported.body.archiveCategory, 'pixel_craft');
  assert.equal(imported.body.archiveStatus, 'inbox');
  assert.equal(imported.body.rating, 5);
  assert.equal(imported.body.packFiles?.length, 20);
  assert.equal(imported.body.candidates?.length, 16);
  assert.equal(imported.body.candidates.some(c => c.knowledgeId === 'KN_001'), true);
  assert.equal(imported.body.candidates.some(c => c.knowledgeId === 'KN_016'), true);
  assert.ok(imported.body.packSummary?.fingerprint, '应从 15_creative_fingerprint.json 提取创作指纹');

  const packDiskDir = join(runtimeDir, 'knowledge-packs', refId);
  assert.equal(existsSync(join(packDiskDir, '01_video_profile.md')), true);
  assert.equal(existsSync(join(packDiskDir, '18_knowledge_candidates.json')), true);

  // 安全读取归档文件 + 拦截路径穿越
  const fileOk = await api(base, 'GET', `/api/knowledge/references/${refId}/files/01_video_profile.md`);
  assert.equal(fileOk.status, 200, fileOk.text);
  assert.equal(fileOk.body.filename, '01_video_profile.md');
  assert.ok(fileOk.body.content.length > 20);

  const fileTraversal = await api(
    base,
    'GET',
    `/api/knowledge/references/${refId}/files/${encodeURIComponent('../../package.json')}`,
  );
  assert.ok([400, 403, 404].includes(fileTraversal.status), `路径穿越应被拒绝，实际: ${fileTraversal.status}`);

  // 更新归档分类 / 状态 / 评分
  const patched = await api(base, 'PATCH', `/api/knowledge/references/${refId}`, {
    archiveCategory: 'cinematography',
    archiveStatus: 'curated',
    rating: 4,
    tags: ['director-ref', 'pacing'],
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.body.archiveCategory, 'cinematography');
  assert.equal(patched.body.archiveStatus, 'curated');
  assert.equal(patched.body.rating, 4);

  // 批量将导演类候选知识晋升为案例 + 激活导演规则
  const directorCandidateIds = imported.body.candidates
    .filter(c => c.stage === 'director')
    .slice(0, 3)
    .map(c => c.knowledgeId);
  assert.ok(directorCandidateIds.length >= 1, '样本包应包含至少一条 director 阶段知识候选');

  const promoted = await api(base, 'POST', `/api/knowledge/references/${refId}/promote-candidates`, {
    candidateIds: directorCandidateIds,
    saveAsCases: true,
    createRules: true,
    activateRules: true,
  });
  assert.equal(promoted.status, 200, promoted.text);
  assert.equal(promoted.body.createdCases.length, directorCandidateIds.length);
  assert.equal(promoted.body.createdRules.length, directorCandidateIds.length);
  assert.equal(promoted.body.createdRules.every(r => r.status === 'active'), true);
  assert.ok(['curated', 'verified'].includes(promoted.body.reference.archiveStatus));

  // 导演阶段按需检索必须命中已激活规则
  const retrieved = await api(base, 'POST', '/api/knowledge/retrieve', {
    stage: 'director',
    genre: '像素动画',
    query: promoted.body.createdRules[0].title,
    maxRules: 5,
    maxCases: 5,
    maxChars: 2000,
  });
  assert.equal(retrieved.status, 200, retrieved.text);
  assert.ok(retrieved.body.rules.some(r => r.id === promoted.body.createdRules[0].id));
  assert.ok(retrieved.body.promptInjection.includes(promoted.body.createdRules[0].title));

  // 删除拆解参考必须同时清理磁盘拆解包目录
  const delRef = await api(base, 'DELETE', `/api/knowledge/references/${refId}`);
  assert.equal(delRef.status, 200, delRef.text);
  assert.equal(delRef.body.deleted, true);
  assert.equal(existsSync(packDiskDir), false, `删除参考拆解时应清理 ${packDiskDir}`);
});

test('Phase 4 批量能力回归：多 ZIP 批量导入、去重、跨包晋升导演规则、批量更新/删除与本地 拆解素材/ 一键扫描导入', { timeout: 90000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p4-batch-pack-'));
  seedRuntime(runtimeDir);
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await stopChild(child);
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => (await fetch(`${base}/api/state/meta`).catch(() => null))?.ok === true, {
    label: 'Studio server 启动 (batch)',
  });

  // 1. 多 ZIP 批量导入（覆盖不同 schema 的 3 个真实包）
  const packNames = [
    'miaoxiao_video_research_package.zip',
    'pixel_economics_ep17_research_pack.zip',
    'video_1_research_deliverables.zip',
  ];
  const items = packNames.map((name) => ({
    filename: name,
    zipBase64: readFileSync(join(REPO_ROOT, '拆解素材', name)).toString('base64'),
  }));

  const batch1 = await api(base, 'POST', '/api/knowledge/references/import-pack-batch', {
    items,
    defaultCategory: 'auto',
    defaultStatus: 'inbox',
    defaultRating: 5,
    skipDuplicates: true,
  });
  assert.equal(batch1.status, 201, batch1.text);
  assert.equal(batch1.body.summary.total, 3);
  assert.equal(batch1.body.summary.importedCount, 3, JSON.stringify(batch1.body.failed));
  assert.equal(batch1.body.summary.failedCount, 0);
  const refIds = batch1.body.imported.map(r => r.id);

  // 重复导入同一批应全部跳过
  const batchDup = await api(base, 'POST', '/api/knowledge/references/import-pack-batch', {
    items,
    skipDuplicates: true,
  });
  assert.equal(batchDup.status, 201);
  assert.equal(batchDup.body.summary.importedCount, 0);
  assert.equal(batchDup.body.summary.skippedCount, 3);

  // 2. 批量修改分类、状态与评分
  const batchUpd = await api(base, 'POST', '/api/knowledge/references/batch-update', {
    ids: refIds,
    archiveCategory: 'cinematography',
    archiveStatus: 'curated',
    rating: 4,
    tags: ['batch-checked'],
    mergeTags: true,
  });
  assert.equal(batchUpd.status, 200, batchUpd.text);
  assert.equal(batchUpd.body.updated.length, 3);
  assert.equal(batchUpd.body.updated.every(r => r.archiveCategory === 'cinematography' && r.archiveStatus === 'curated' && r.rating === 4), true);

  // 3. 跨包批量晋升导演规则（不得因 [KN_001] 前缀冲突互相覆盖/跳过）
  const batchProm = await api(base, 'POST', '/api/knowledge/references/batch-promote', {
    referenceIds: refIds,
    stages: ['director'],
    saveAsCases: true,
    createRules: true,
    activateRules: true,
  });
  assert.equal(batchProm.status, 200, batchProm.text);
  assert.equal(batchProm.body.processedReferences.length, 3);
  assert.ok(batchProm.body.createdRules.length >= 3, `跨包应创建至少 3 条独立规则，实际: ${batchProm.body.createdRules.length}`);
  assert.equal(batchProm.body.createdRules.every(r => r.status === 'active'), true);

  // 4. 批量删除并校验磁盘目录同步清除
  const batchDel = await api(base, 'POST', '/api/knowledge/references/batch-delete', { ids: refIds });
  assert.equal(batchDel.status, 200, batchDel.text);
  assert.equal(batchDel.body.deletedIds.length, 3);
  for (const id of refIds) {
    assert.equal(existsSync(join(runtimeDir, 'knowledge-packs', id)), false);
  }

  // 5. 本地 拆解素材/ 一键扫描导入全部 9 个 ZIP + 二次幂等跳过
  const local1 = await api(base, 'POST', '/api/knowledge/references/import-local', {
    archiveCategory: 'auto',
    skipDuplicates: true,
  });
  assert.equal(local1.status, 201, local1.text);
  assert.equal(local1.body.summary.total, 9);
  assert.equal(local1.body.summary.importedCount, 9, JSON.stringify(local1.body.failed));
  assert.equal(local1.body.summary.failedCount, 0);

  const local2 = await api(base, 'POST', '/api/knowledge/references/import-local', {
    skipDuplicates: true,
  });
  assert.equal(local2.status, 201);
  assert.equal(local2.body.summary.importedCount, 0);
  assert.equal(local2.body.summary.skippedCount, 9);
});

