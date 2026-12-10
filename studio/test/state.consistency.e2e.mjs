// T1-2 BUG-01..05 真实 HTTP 一致性验收（受控 fake pipeline，不冒充真实渲染）。
// 覆盖：W5 严格任务/成片绑定、active version 隔离、事务回滚、方案任务关联、迟到/重试边界。
// 运行：node studio/test/state.consistency.e2e.mjs --out <evidence-dir>
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const root = resolve(import.meta.dirname, '..', '..');
const outArg = process.argv.find((value, index, list) => list[index - 1] === '--out');
const work = 'E:/t1-2-consistency';
const runtime = join(work, 'runtime');
const opsPath = join(work, 'ops.sqlite');
const outDir = outArg ? resolve(outArg) : join(work, 'evidence');
rmSync(work, { recursive: true, force: true });
mkdirSync(runtime, { recursive: true });
mkdirSync(outDir, { recursive: true });

const steps = [];
let child = null;
let n8n = null;
let baseUrl = '';
let key = '';
let n8nPort = 0;
let port = 0;
const result = { startedAt: new Date().toISOString(), work, runtime, steps, data: {} };

function step(name, detail, status = 'PASS') {
  steps.push({ name, detail, status, at: new Date().toISOString() });
  console.log(`[${status}] ${name}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
function fail(message, detail) {
  const error = new Error(`${message}${detail ? `：${JSON.stringify(detail)}` : ''}`);
  error.detail = detail;
  throw error;
}
async function freePort() {
  return new Promise(resolvePort => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolvePort(value)); });
  });
}
async function call(method, path, body, headers = {}, timeoutMs = 30000) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = { raw: text }; }
  return { status: response.status, body: payload };
}
const api = (method, path, body) => call(method, path, body, { 'x-studio-request': '1' });
const internal = (stage, jobId, dispatch, execution) => call('POST', `/internal/stages/${stage}`, { id: jobId, dispatch, execution }, { 'x-studio-key': key });
const internalHook = () => call('POST', '/internal/test/fail-next-event', {}, { 'x-studio-key': key });

async function waitForServer(attempts = 150) {
  for (let index = 0; index < attempts; index += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/state/meta`, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch { /* retry */ }
    await delay(100);
  }
  throw new Error('服务未在预期时间内启动');
}
async function startStudio() {
  port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, STUDIO_RUNTIME: runtime, STUDIO_PROJECT: root, PORT: String(port),
    STUDIO_BIND: '127.0.0.1', STUDIO_N8N: `http://127.0.0.1:${n8nPort}/webhook/test`,
    STUDIO_OPS_DB: opsPath, STUDIO_TEST_PIPELINE: 'fake', STUDIO_TEST_HOOKS: '1',
  };
  child = spawn(process.execPath, ['server.mjs'], { cwd: join(root, 'studio'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {});
  child.stderr.on('data', chunk => { if (String(chunk).trim()) console.error('[studio]', String(chunk).trim().slice(0, 300)); });
  await waitForServer();
  key = readFileSync(join(runtime, 'worker.key'), 'utf8').trim();
  await delay(50);
}
async function stopStudio() {
  if (!child) return;
  const current = child;
  child = null;
  current.kill();
  await new Promise(resolveStop => current.once('close', resolveStop));
  await delay(150);
}

const dsl = { dsl: 'director-dsl', project: { fps: 30 }, timeline: [{ id: 'shot-01', scene: 'test', start: 0, end: 120, intent: '验收' }] };
const allStages = ['direct', 'review', 'compile', 'render', 'voice', 'compose', 'quality'];

async function createProject(name) {
  const response = await api('POST', '/api/projects', { name, brief: name });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id;
}
async function createScript(projectId) {
  const response = await api('POST', `/api/projects/${projectId}/scripts`, { title: '验收剧本', body: '第一句\n第二句' });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id;
}
async function createPlan(projectId, scriptVersionId, { status = 'approved', directorTaskId = null, suffix = '' } = {}) {
  const response = await api('POST', '/api/plans', {
    projectId, scriptVersionId, dsl, status, directorTaskId: directorTaskId ?? `task-${randomUUID()}`,
    productionId: `workspace-${randomUUID()}`, reviewNotes: suffix || null,
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body;
}
async function createJob({ projectId = null, planVersionId = null, scriptVersionId = null, brief = '一致性验收', id = null, mode = 'production' } = {}) {
  const response = await api('POST', '/api/jobs', { id, projectId, planVersionId, scriptVersionId, brief, mode });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  return response.body;
}
async function jobLegacy(id) {
  const response = await api('GET', `/api/jobs/${id}`);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}
async function runStages(id, execution, list = allStages) {
  for (const name of list) {
    const job = await jobLegacy(id);
    const response = await internal(name, id, job.dispatch, execution);
    assert.equal(response.status, 200, `${name} 应成功：${JSON.stringify(response.body)}`);
  }
}
async function stateJob(id) {
  const response = await api('GET', `/api/state/jobs/${id}`);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}
async function stateProject(id) {
  const response = await api('GET', `/api/state/projects/${id}`);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

function ensureOpsSchema() {
  const db = new DatabaseSync(opsPath);
  db.exec(`CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, project_id TEXT, schedule_id TEXT,
    trigger_type TEXT NOT NULL, status TEXT NOT NULL, current_stage TEXT, started_at TEXT, finished_at TEXT,
    retry_count INTEGER NOT NULL DEFAULT 0, error_code TEXT, error TEXT, idempotency_key TEXT,
    input TEXT NOT NULL, stages TEXT NOT NULL, artifact_refs TEXT NOT NULL, warnings TEXT NOT NULL DEFAULT '[]',
    parent_task_id TEXT, confirm TEXT NOT NULL DEFAULT '{}', resume INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  db.close();
}
function addW5({ id = randomUUID(), jobId = null, planId = null, projectId = null, decision = 'approved', decidedAt = null, sha256 = null, batch = null, notes = '验收' } = {}) {
  const at = decidedAt ?? new Date(Date.now() + 5000).toISOString();
  const input = {};
  if (jobId) input.job_id = jobId;
  if (planId) input.plan_version_id = planId;
  if (sha256) input.artifact_sha256 = sha256;
  if (Number.isInteger(batch)) input.job_batch = batch;
  input.notes = notes;
  const confirm = { stage: 'human_gate', decision, by: 'consistency-e2e', notes, decided_at: at, requested_at: at };
  const db = new DatabaseSync(opsPath);
  db.prepare(`INSERT INTO tasks (id, workflow_id, project_id, trigger_type, status, current_stage, input, stages, artifact_refs, confirm, created_at, updated_at)
    VALUES (?, 'W5', ?, 'manual', 'done', 'human_gate', ?, '{}', '[]', ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id, input=excluded.input, confirm=excluded.confirm, updated_at=excluded.updated_at`)
    .run(id, projectId, JSON.stringify(input), JSON.stringify(confirm), at, at);
  db.close();
  return { id, at };
}

function deleteW5(id) {
  const db = new DatabaseSync(opsPath);
  db.prepare('DELETE FROM tasks WHERE id=?').run(id);
  db.close();
}

async function waitForApproval(jobId, expected, label) {
  for (let index = 0; index < 40; index += 1) {
    const state = await stateJob(jobId);
    if (state.state.job === expected) return state;
    await delay(100);
  }
  const state = await stateJob(jobId);
  fail(`${label} 未达到 ${expected}`, { actual: state.state.job, review: state.state.review });
}

try {
  ensureOpsSchema();
  n8n = createServer((request, response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"ok":true}'); });
  await new Promise(resolveListen => n8n.listen(0, '127.0.0.1', resolveListen));
  n8nPort = n8n.address().port;
  await startStudio();
  step('一致性验收服务启动（fake pipeline + 独立 ops.sqlite）', { port, ops: opsPath });

  // ---------------------------------------------------------------
  // BUG-01：同一方案 A1/A2；A1 有严格 W5，A2 只能 unbound，不能继承。
  // ---------------------------------------------------------------
  const projectA = await createProject('BUG-01 审核隔离');
  const scriptA = await createScript(projectA);
  const planA = await createPlan(projectA, scriptA, { status: 'approved' });
  await api('PUT', `/api/projects/${projectA}/active-version`, { versionId: planA.id });
  const jobA1 = await createJob({ projectId: projectA, planVersionId: planA.id, scriptVersionId: scriptA, brief: 'A1 审核绑定' });
  const jobA2 = await createJob({ projectId: projectA, planVersionId: planA.id, scriptVersionId: scriptA, brief: 'A2 同方案不同任务' });
  await runStages(jobA1.id, 'exec-a1');
  await runStages(jobA2.id, 'exec-a2');
  const beforeW5 = await stateJob(jobA2.id);
  const finalA2 = beforeW5.artifacts.final;
  assert.equal(beforeW5.state.job, 'needs_review');
  assert.equal(finalA2.exists, true);

  const w5A1 = addW5({ jobId: jobA1.id, planId: planA.id, sha256: null, batch: 1 });
  const approvedA1 = await waitForApproval(jobA1.id, 'approved', 'A1 严格 W5');
  assert.equal(approvedA1.state.review.releaseEligible, true);
  assert.equal(approvedA1.state.review.humanEvidence.taskId, w5A1.id);
  const stillA2 = await stateJob(jobA2.id);
  assert.equal(stillA2.state.job, 'needs_review', 'A1 的 W5 不得套到 A2');
  assert.equal(stillA2.state.review.humanStatus, 'pending');
  step('BUG-01：严格 job_id 的 W5 只批准 A1，同方案 A2 仍待审', { jobA1: approvedA1.state.job, jobA2: stillA2.state.job });

  const planOnlyW5 = addW5({ planId: planA.id, decision: 'approved', sha256: null });
  const planOnlyA2 = await stateJob(jobA2.id);
  assert.equal(planOnlyA2.state.job, 'needs_review');
  assert.ok(planOnlyA2.conflicts.some(item => item.code === 'REVIEW_HUMAN_PLAN_ONLY_UNBOUND'));
  assert.equal(planOnlyA2.state.review.humanStatus, 'pending');
  step('BUG-01：plan-only W5 只作为 unbound 历史证据，不自动批准', { conflicts: planOnlyA2.conflicts.map(item => item.code) });

  const hashBad = addW5({ jobId: jobA2.id, planId: planA.id, sha256: 'f'.repeat(64), batch: 1 });
  const hashState = await stateJob(jobA2.id);
  assert.equal(hashState.state.job, 'needs_review');
  assert.equal(hashState.state.review.releaseEligible, false);
  assert.ok(hashState.conflicts.some(item => item.code === 'REVIEW_HUMAN_STALE_ARTIFACT'));
  step('BUG-01：W5 sha256 与当前成片不一致 → 旧审核不得批准', { task: hashBad.id });

  const staleW5 = addW5({ jobId: jobA2.id, planId: planA.id, sha256: finalA2.sha256, batch: 1, decidedAt: '2000-01-01T00:00:00Z' });
  const staleTime = await stateJob(jobA2.id);
  assert.equal(staleTime.state.job, 'needs_review');
  assert.ok(staleTime.conflicts.some(item => item.code === 'REVIEW_HUMAN_STALE_ARTIFACT'));
  step('BUG-01：审核时间早于当前成片捕获时间 → 过期审核', { decidedAt: '2000-01-01' });

  addW5({ jobId: jobA2.id, planId: planA.id, projectId: projectA, sha256: finalA2.sha256, batch: 1 });
  const goodA2 = await stateJob(jobA2.id);
  assert.equal(goodA2.state.job, 'approved', '严格 job_id + 当前 sha 应批准');
  assert.equal(goodA2.state.review.releaseEligible, true);

  // 跨项目 W5：单独任务只有 project_id=B 的记录，必须拒绝。
  const projectB = await createProject('BUG-01 跨项目');
  const jobCross = await createJob({ projectId: projectA, planVersionId: planA.id, scriptVersionId: scriptA, brief: '跨项目审核' });
  await runStages(jobCross.id, 'exec-cross');
  const crossW5 = addW5({ jobId: jobCross.id, planId: planA.id, projectId: projectB, sha256: null });
  const crossState = await stateJob(jobCross.id);
  assert.equal(crossState.state.job, 'needs_review');
  assert.ok(crossState.conflicts.some(item => item.code === 'REVIEW_HUMAN_PROJECT_MISMATCH'));
  step('BUG-01：W5 project_id 与任务项目冲突 → 跨项目结论拒绝', { job: crossState.state.job });

  // 重试同 job：旧 W5 不得自动批准新批次。
  const retryJob = await createJob({ projectId: projectA, planVersionId: planA.id, scriptVersionId: scriptA, brief: '[fail:quality] 重试旧审核' });
  await runStages(retryJob.id, 'exec-r1', allStages.filter(name => name !== 'quality'));
  const qualityFail = await internal('quality', retryJob.id, (await jobLegacy(retryJob.id)).dispatch, 'exec-r1');
  assert.equal(qualityFail.status, 422, JSON.stringify(qualityFail.body));
  const finalR = (await stateJob(retryJob.id)).artifacts.final;
  const oldW5 = addW5({ jobId: retryJob.id, planId: planA.id, sha256: finalR.sha256, batch: 1 });
  await waitForApproval(retryJob.id, 'partial', '重试前技术失败'); // 技术失败优先，人工不能覆盖；已成功阶段保留为 partial
  const retryResponse = await api('POST', `/api/jobs/${retryJob.id}/retry`, {});
  assert.equal(retryResponse.status, 200, JSON.stringify(retryResponse.body));
  await runStages(retryJob.id, 'exec-r2', ['quality']);
  const afterRetry = await stateJob(retryJob.id);
  assert.equal(afterRetry.state.job, 'needs_review', '重试后旧 W5 不得批准');
  assert.ok(afterRetry.conflicts.some(item => ['REVIEW_HUMAN_STALE_ARTIFACT', 'REVIEW_HUMAN_BATCH_MISMATCH'].includes(item.code)), JSON.stringify(afterRetry.conflicts));
  assert.ok(afterRetry.state.reviewHistory.length >= 1, '旧评审必须进入 reviewHistory');
  step('BUG-01/05：重试后旧 W5 失效，成片/评审历史保留', { batch: afterRetry.state.batch, oldW5: oldW5.id, reviewHistory: afterRetry.state.reviewHistory.length });

  // ---------------------------------------------------------------
  // BUG-02：active version 隔离
  // ---------------------------------------------------------------
  const projectV = await createProject('BUG-02 版本隔离');
  const scriptV = await createScript(projectV);
  const planV1 = await createPlan(projectV, scriptV, { status: 'approved' });
  await api('PUT', `/api/projects/${projectV}/active-version`, { versionId: planV1.id });
  const jobV1 = await createJob({ projectId: projectV, planVersionId: planV1.id, scriptVersionId: scriptV, brief: 'V1 成功' });
  await runStages(jobV1.id, 'exec-v1');
  addW5({ jobId: jobV1.id, planId: planV1.id, sha256: (await stateJob(jobV1.id)).artifacts.final.sha256 });
  await waitForApproval(jobV1.id, 'approved', 'V1 批准');
  const projectRelease = await stateProject(projectV);
  assert.equal(projectRelease.state.status, 'approved_release');
  assert.equal(projectRelease.state.activeVersionId, planV1.id);
  assert.ok(projectRelease.state.releasableArtifacts.some(item => item.jobId === jobV1.id));

  const planV2 = await createPlan(projectV, scriptV, { status: 'draft' });
  const projectDraftV2 = await stateProject(projectV);
  assert.equal(projectDraftV2.state.status, 'approved_release', '显式 activeVersion=V1 时新 V2 draft 不能自动抢走当前版本');
  assert.equal(projectDraftV2.state.activeVersionId, planV1.id);
  assert.equal(projectDraftV2.state.activeVersionSource, 'project.activeVersionId');
  assert.ok(projectDraftV2.state.releasableArtifacts.some(item => item.jobId === jobV1.id), '历史发布资格可查但不决定当前状态');
  assert.equal(projectDraftV2.versions.find(version => version.planId === planV2.id).active, false);
  const activeV2 = await api('PUT', `/api/projects/${projectV}/active-version`, { versionId: planV2.id });
  assert.equal(activeV2.status, 200);
  const projectSwitchV2 = await stateProject(projectV);
  assert.equal(projectSwitchV2.state.status, 'plan_review');
  assert.equal(projectSwitchV2.state.activeVersionId, planV2.id);
  assert.equal(projectSwitchV2.state.activeVersionSource, 'project.activeVersionId');
  assert.ok(projectSwitchV2.state.releasableArtifacts.some(item => item.jobId === jobV1.id), '切到 V2 后 V1 产物仍作为历史可查');
  assert.equal(projectSwitchV2.versions.find(version => version.planId === planV2.id).active, true);
  step('BUG-02：显式 activeVersion 优先；手动切到 V2 draft 后项目回 plan_review', { active: projectSwitchV2.state.activeVersionId });

  await api('PUT', `/api/plans/${planV2.id}`, { status: 'approved', rev: planV2.rev });
  await api('PUT', `/api/projects/${projectV}/active-version`, { versionId: planV2.id });
  const jobV2 = await createJob({ projectId: projectV, planVersionId: planV2.id, scriptVersionId: scriptV, brief: 'V2 生产' });
  await runStages(jobV2.id, 'exec-v2', ['direct']);
  const projectProducing = await stateProject(projectV);
  assert.equal(projectProducing.state.status, 'producing');
  assert.equal(projectProducing.state.activeJobId, jobV2.id);
  assert.equal(projectProducing.state.releasableArtifacts.filter(item => item.versionId === planV2.id).length, 0);
  step('BUG-02：V2 producing 时项目 producing，当前版本无发布产物', { activeJob: projectProducing.state.activeJobId });

  const cancelV2 = await api('POST', `/api/jobs/${jobV2.id}/cancel`, {});
  assert.equal(cancelV2.status, 200, JSON.stringify(cancelV2.body));
  await api('PUT', `/api/projects/${projectV}/active-version`, { versionId: planV1.id });
  const projectBackV1 = await stateProject(projectV);
  assert.equal(projectBackV1.state.status, 'approved_release');
  assert.equal(projectBackV1.state.historyAlerts.length >= 1, true, JSON.stringify({ historyAlerts: projectBackV1.state.historyAlerts, jobs: projectBackV1.jobs.map(job => ({ id: job.jobId, versionId: job.versionId, status: job.businessStatus })) }));
  step('BUG-02：切回 V1 后恢复 approved_release，V2 失败只进历史告警', { historyAlerts: projectBackV1.state.historyAlerts });

  // V1 失败 + V2 成功：历史失败不得污染当前。
  const projectF = await createProject('BUG-02 历史失败');
  const scriptF = await createScript(projectF);
  const planF1 = await createPlan(projectF, scriptF, { status: 'approved' });
  await api('PUT', `/api/projects/${projectF}/active-version`, { versionId: planF1.id });
  const jobF1 = await createJob({ projectId: projectF, planVersionId: planF1.id, scriptVersionId: scriptF, brief: '[fail:direct] V1 失败' });
  const f1 = await internal('direct', jobF1.id, (await jobLegacy(jobF1.id)).dispatch, 'exec-f1');
  assert.equal(f1.status, 422);
  const planF2 = await createPlan(projectF, scriptF, { status: 'approved' });
  await api('PUT', `/api/projects/${projectF}/active-version`, { versionId: planF2.id });
  const jobF2 = await createJob({ projectId: projectF, planVersionId: planF2.id, scriptVersionId: scriptF, brief: 'V2 成功' });
  await runStages(jobF2.id, 'exec-f2');
  addW5({ jobId: jobF2.id, planId: planF2.id, sha256: (await stateJob(jobF2.id)).artifacts.final.sha256 });
  await waitForApproval(jobF2.id, 'approved', 'F2 批准');
  const projectFState = await stateProject(projectF);
  assert.equal(projectFState.state.status, 'approved_release');
  assert.ok(projectFState.state.historyAlerts.some(item => item.kind.includes('failed')));
  step('BUG-02：历史 V1 失败不污染当前 V2 发布', { status: projectFState.state.status });

  // 同一版本多任务：只有一个通过时项目 needs_review。
  const projectM = await createProject('BUG-02 同版本多任务');
  const scriptM = await createScript(projectM);
  const planM = await createPlan(projectM, scriptM, { status: 'approved' });
  await api('PUT', `/api/projects/${projectM}/active-version`, { versionId: planM.id });
  const jobM1 = await createJob({ projectId: projectM, planVersionId: planM.id, scriptVersionId: scriptM, brief: 'M1' });
  const jobM2 = await createJob({ projectId: projectM, planVersionId: planM.id, scriptVersionId: scriptM, brief: 'M2' });
  await runStages(jobM1.id, 'exec-m1');
  await runStages(jobM2.id, 'exec-m2');
  addW5({ jobId: jobM1.id, planId: planM.id, sha256: (await stateJob(jobM1.id)).artifacts.final.sha256 });
  await waitForApproval(jobM1.id, 'approved', 'M1 批准');
  const projectMOne = await stateProject(projectM);
  assert.equal(projectMOne.state.status, 'needs_review');
  assert.equal(projectMOne.state.releasableArtifacts.length, 1);
  assert.equal(projectMOne.state.releasableArtifacts[0].jobId, jobM1.id);
  addW5({ jobId: jobM2.id, planId: planM.id, sha256: (await stateJob(jobM2.id)).artifacts.final.sha256 });
  await waitForApproval(jobM2.id, 'approved', 'M2 批准');
  const projectMAll = await stateProject(projectM);
  assert.equal(projectMAll.state.status, 'approved_release');
  assert.equal(projectMAll.state.releasableArtifacts.length, 2);
  step('BUG-02：同版本多任务，releasableArtifacts 精确到 job，不按方案整体继承', { first: projectMOne.state.status, all: projectMAll.state.status });

  // ---------------------------------------------------------------
  // BUG-03：事务回滚（事件插入失败 → 状态与事件一起不落库）
  // ---------------------------------------------------------------
  const jobsBefore = (await api('GET', '/api/state/consistency')).body.counts.jobs;
  const rollbackId = randomUUID();
  const armed = await internalHook();
  assert.equal(armed.status, 200);
  const rollbackCreate = await api('POST', '/api/jobs', { id: rollbackId, projectId: projectA, planVersionId: planA.id, scriptVersionId: scriptA, brief: '事务回滚' });
  assert.notEqual(rollbackCreate.status, 202);
  const missing = await api('GET', `/api/jobs/${rollbackId}`);
  assert.equal(missing.status, 404);
  const jobsAfter = (await api('GET', '/api/state/consistency')).body.counts.jobs;
  assert.equal(jobsAfter, jobsBefore, '事件失败时任务创建与 dispatched 事件都回滚');
  step('BUG-03：事件写入失败 → 任务创建/状态/事件全部回滚', { status: rollbackCreate.status });

  const stageRollback = await createJob({ projectId: projectA, planVersionId: planA.id, scriptVersionId: scriptA, brief: '阶段事务回滚' });
  await internalHook();
  const directRollback = await internal('direct', stageRollback.id, (await jobLegacy(stageRollback.id)).dispatch, 'exec-rb');
  assert.notEqual(directRollback.status, 200);
  const rbState = await stateJob(stageRollback.id);
  assert.notEqual(rbState.state.stages.find(stage => stage.stage === 'direct')?.status, 'succeeded');
  const rbEvents = await api('GET', `/api/state/events?jobId=${stageRollback.id}`);
  assert.equal(rbEvents.body.events.some(event => event.type === 'job.stage.succeeded'), false);
  step('BUG-03：阶段成功事件失败 → 不产生虚假 succeeded 状态/事件', { direct: rbState.state.stages.find(stage => stage.stage === 'direct')?.status });

  // CAS 失败不写事件：并发改方案已由 state.e2e 覆盖，这里校验事件计数。
  const casPlan = await createPlan(projectA, scriptA, { status: 'draft' });
  const casBefore = (await api('GET', `/api/state/events?planId=${casPlan.id}&type=plan.status.changed`)).body.events.length;
  const stalePut = await api('PUT', `/api/plans/${casPlan.id}`, { status: 'approved', rev: 99 });
  assert.equal(stalePut.status, 409);
  const casAfter = (await api('GET', `/api/state/events?planId=${casPlan.id}&type=plan.status.changed`)).body.events.length;
  assert.equal(casAfter, casBefore);
  step('BUG-03：CAS 失败不留下状态事件', { events: casAfter });

  // ---------------------------------------------------------------
  // BUG-04：方案关联任务约束
  // ---------------------------------------------------------------
  const planA2 = await createPlan(projectA, scriptA, { status: 'approved' });
  const jobA3 = await createJob({ projectId: projectA, planVersionId: planA2.id, scriptVersionId: scriptA, brief: 'A3 V2' });
  const wrongVersion = await api('PUT', `/api/plans/${planA.id}`, { jobId: jobA3.id });
  assert.equal(wrongVersion.status, 409);
  assert.equal(wrongVersion.body.code, 'PLAN_JOB_VERSION_MISMATCH');
  const planB = await createPlan(projectB, await createScript(projectB), { status: 'approved' });
  const wrongProject = await api('PUT', `/api/plans/${planB.id}`, { jobId: jobA1.id });
  assert.equal(wrongProject.status, 409);
  assert.equal(wrongProject.body.code, 'PLAN_JOB_PROJECT_MISMATCH');
  const orphanJob = await createJob({ mode: 'pilot', brief: '无项目历史任务' });
  const wrongOrphan = await api('PUT', `/api/plans/${planA.id}`, { jobId: orphanJob.id });
  assert.equal(wrongOrphan.status, 409);
  assert.equal(wrongOrphan.body.code, 'PLAN_JOB_UNLINKED');
  const correctLink = await api('PUT', `/api/plans/${planA.id}`, { jobId: jobA1.id });
  assert.equal(correctLink.status, 200, JSON.stringify(correctLink.body));
  const clearLink = await api('PUT', `/api/plans/${planA.id}`, { jobId: null });
  assert.equal(clearLink.status, 200);
  step('BUG-04：跨版本/跨项目/孤立任务拒绝，正确关联与清除关联可用', {
    version: wrongVersion.body.code, project: wrongProject.body.code, orphan: wrongOrphan.body.code,
  });

  // 清理本测试刻意注入的非法历史 W5，只保留合法记录；非法记录已在上面逐项断言过。
  for (const id of [planOnlyW5.id, hashBad.id, staleW5.id, crossW5.id, oldW5.id]) deleteW5(id);

  const consistency = await api('GET', '/api/state/consistency');
  assert.equal(consistency.status, 200);
  assert.equal(consistency.body.ok, true, JSON.stringify(consistency.body.conflicts));
  result.data.counts = consistency.body.counts;
  result.data.samples = { projectA, planA: planA.id, jobA1: jobA1.id, jobA2: jobA2.id, projectV, jobV1: jobV1.id };
  step('最终一致性：无 error 级冲突', consistency.body.counts);
  result.ok = true;
} catch (error) {
  result.ok = false;
  result.error = String(error?.stack ?? error);
  step('一致性验收失败', { message: String(error?.message ?? error), detail: error?.detail ?? null }, 'FAIL');
  process.exitCode = 1;
} finally {
  try { await stopStudio(); } catch { /* ignore */ }
  try { n8n?.close(); } catch { /* ignore */ }
  result.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'consistency-e2e-result.json'), JSON.stringify(result, null, 2), 'utf8');
}
