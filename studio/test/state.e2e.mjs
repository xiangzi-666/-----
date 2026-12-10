// T1-2 真实服务接口集成测试（受控执行器 fake pipeline）。
// 覆盖：两个项目隔离、方案幂等/状态机、任务幂等、阶段顺序与重复回调、
// 失败重试保留历史、取消后迟到回调丢弃、服务重启恢复、读模型开关回退、旧接口兼容。
// 运行：node studio/test/state.e2e.mjs
// 结果写入 .worktrees/T1-2/docs/architecture-recovery/evidence/2026-09-...（由 --out 指定）。
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..', '..');
const outArg = process.argv.find((value, index, list) => list[index - 1] === '--out');
const work = 'E:/t1-2-e2e';
const runtime = join(work, 'runtime');
const outDir = outArg ? resolve(outArg) : join(work, 'evidence');
rmSync(work, { recursive: true, force: true });
mkdirSync(runtime, { recursive: true });
mkdirSync(outDir, { recursive: true });

const steps = [];
let child = null;
let baseUrl = '';
let port = 0;
let key = '';
let n8n = null;
let n8nPort = 0;

function step(name, detail, status = 'PASS') {
  steps.push({ name, detail, status, at: new Date().toISOString() });
  console.log(`[${status}] ${name}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}

async function freePort() {
  return new Promise((resolvePort) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const value = server.address().port;
      server.close(() => resolvePort(value));
    });
  });
}

async function call(method, path, body, headers = {}, timeoutMs = 15000) {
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

async function api(method, path, body) {
  return call(method, path, body, { 'x-studio-request': '1' });
}

async function internal(stage, jobId, dispatch, execution) {
  return call('POST', `/internal/stages/${stage}`, { id: jobId, dispatch, execution }, { 'x-studio-key': key }, 30000);
}

async function waitForServer(attempts = 100) {
  for (let index = 0; index < attempts; index += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/state/meta`, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch { /* retry */ }
    await delay(100);
  }
  throw new Error('服务未在预期时间内启动');
}

async function startStudio({ legacy = false } = {}) {
  port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    STUDIO_RUNTIME: runtime,
    STUDIO_PROJECT: root,
    PORT: String(port),
    STUDIO_BIND: '127.0.0.1',
    STUDIO_N8N: `http://127.0.0.1:${n8nPort}/webhook/test`,
    STUDIO_OPS_DB: join(work, 'no-ops.sqlite'),
    STUDIO_TEST_PIPELINE: 'fake',
    STUDIO_STATE_MODEL: legacy ? 'legacy' : 'v1',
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

async function legacyJob(id) {
  const response = await api('GET', `/api/jobs/${id}`);
  assert.equal(response.status, 200, `GET /api/jobs/${id} 应成功：${JSON.stringify(response.body)}`);
  return response.body;
}

async function stateJob(id, options = '') {
  const response = await api('GET', `/api/state/jobs/${id}${options}`);
  return response;
}

async function stageRun(id, stage, execution) {
  const job = await legacyJob(id);
  const response = await internal(stage, id, job.dispatch, execution);
  return { response, job };
}

const dslA = { dsl: 'director-dsl', project: { fps: 30 }, timeline: [
  { id: 'shot-01', scene: 'platform_dusk', start: 0, end: 150, intent: '开场' },
  { id: 'shot-02', scene: 'platform_night', start: 150, end: 300, intent: '收尾' },
] };
const dslB = { dsl: 'director-dsl', project: { fps: 30 }, timeline: [
  { id: 'shot-b1', scene: 'room', start: 0, end: 120, intent: 'B 开场' },
] };

const result = { startedAt: new Date().toISOString(), work, runtime, steps, data: {} };

try {
  // 受控 n8n：只回 200，不执行任何阶段；真实阶段由测试逐条调用内部接口。
  n8n = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  });
  await new Promise(resolveListen => n8n.listen(0, '127.0.0.1', resolveListen));
  n8nPort = n8n.address().port;

  await startStudio();
  const meta = await api('GET', '/api/state/meta');
  assert.equal(meta.body.model, 'v1');
  assert.equal(meta.body.enabled, true);
  assert.equal(meta.body.testPipeline, true);
  assert.ok(meta.body.authority.humanReview.includes('ops.sqlite'));
  step('读模型元数据与权威表可读取', { schema: meta.body.schemaVersion, entities: meta.body.entities.length });

  // 1. 两个独立项目 + 剧本
  const projectA = await api('POST', '/api/projects', { name: 'T1-2 项目 A', brief: '并发一致性验证 A' });
  const projectB = await api('POST', '/api/projects', { name: 'T1-2 项目 B', brief: '并发一致性验证 B' });
  assert.equal(projectA.status, 201);
  assert.equal(projectB.status, 201);
  const projectAId = projectA.body.id;
  const projectBId = projectB.body.id;
  const scriptA = await api('POST', `/api/projects/${projectAId}/scripts`, { title: 'A 剧本', body: '第一句\n第二句' });
  const scriptB = await api('POST', `/api/projects/${projectBId}/scripts`, { title: 'B 剧本', body: 'B 第一句' });
  assert.equal(scriptA.status, 201);
  assert.equal(scriptB.status, 201);
  step('建立两个独立项目与剧本', { projectA: projectAId, projectB: projectBId });

  // 2. 方案幂等 + 状态机
  const planAResponse = await api('POST', '/api/plans', {
    projectId: projectAId, scriptVersionId: scriptA.body.id, dsl: dslA, status: 'approved',
    directorTaskId: 'task-t12-a', productionId: 'director-workspace-a',
  });
  assert.equal(planAResponse.status, 201);
  const planAId = planAResponse.body.id;
  const setActiveA = await api('PUT', `/api/projects/${projectAId}/active-version`, { versionId: planAId });
  assert.equal(setActiveA.status, 200);
  assert.equal(setActiveA.body.activeVersionId, planAId);
  const duplicatePlan = await api('POST', '/api/plans', {
    projectId: projectAId, scriptVersionId: scriptA.body.id, dsl: dslA, status: 'approved',
    directorTaskId: 'task-t12-a', productionId: 'director-workspace-a',
  });
  assert.equal(duplicatePlan.status, 200);
  assert.equal(duplicatePlan.body.id, planAId);
  assert.equal(duplicatePlan.body.reused, true);
  const conflictPlan = await api('POST', '/api/plans', {
    projectId: projectAId, scriptVersionId: scriptA.body.id, dsl: { ...dslA, timeline: [dslA.timeline[0]] },
    status: 'approved', directorTaskId: 'task-t12-a',
  });
  assert.equal(conflictPlan.status, 409);
  step('同一导演任务重复建方案 = 复用，不重复写；不同 DSL = 409', { planA: planAId, duplicate: duplicatePlan.body.reused });

  const planBResponse = await api('POST', '/api/plans', {
    projectId: projectBId, scriptVersionId: scriptB.body.id, dsl: dslB, status: 'draft', directorTaskId: 'task-t12-b',
  });
  assert.equal(planBResponse.status, 201);
  const planBId = planBResponse.body.id;
  const approveB = await api('PUT', `/api/plans/${planBId}`, { status: 'approved', rev: planBResponse.body.rev });
  assert.equal(approveB.status, 200);
  const illegal = await api('PUT', `/api/plans/${planBId}`, { status: 'draft' });
  assert.equal(illegal.status, 409);
  assert.equal(illegal.body.error.includes('不能从 approved'), true);
  step('方案状态机：submitted/draft → approved 合法，approved → draft 拒绝', { planB: planBId, illegalStatus: illegal.status });

  // 2b. 两个并发写入者拿同一个 rev 更新同一方案：只能一个成功，另一个 STATE_CONFLICT。
  const planC = await api('POST', '/api/plans', {
    projectId: projectAId, scriptVersionId: scriptA.body.id, dsl: { ...dslA, timeline: [dslA.timeline[0]] },
    status: 'approved', directorTaskId: 'task-t12-c',
  });
  assert.equal(planC.status, 201);
  const planCId = planC.body.id;
  const baseRev = planC.body.rev;
  const [write1, write2] = await Promise.all([
    api('PUT', `/api/plans/${planCId}`, { status: 'revised', rev: baseRev }),
    api('PUT', `/api/plans/${planCId}`, { status: 'approved', rev: baseRev }),
  ]);
  const winners = [write1, write2].filter(item => item.status === 200);
  const losers = [write1, write2].filter(item => item.status === 409);
  assert.equal(winners.length, 1, `并发写应恰好一个成功：${JSON.stringify([write1.status, write2.status])}`);
  assert.equal(losers.length, 1, `并发写应恰好一个冲突：${JSON.stringify([write1.status, write2.status])}`);
  assert.equal(losers[0].body.code, 'STATE_CONFLICT');
  assert.equal(losers[0].body.currentRev, baseRev + 1, '冲突响应必须带最新 rev，读取方不得沿用旧快照');
  const planCLatest = await api('GET', `/api/state/versions/${planCId}`);
  assert.equal(planCLatest.status, 200);
  assert.equal(planCLatest.body.version.status, winners[0].body.status === 'revised' ? 'rework' : 'approved');
  step('并发写入同一方案：一个成功、一个 STATE_CONFLICT，旧 rev 不覆盖新状态', {
    planC: planCId, winnerStatus: winners[0].body.status, conflictRev: losers[0].body.currentRev,
  });

  // 3. 任务幂等：同一项目同一 key 复用；跨项目同 key 生成不同任务；显式同 id 跨项目 409
  const jobAResponse = await api('POST', '/api/jobs', {
    projectId: projectAId, scriptVersionId: scriptA.body.id, planVersionId: planAId,
    brief: 'T1-2 项目 A 生产', mode: 'production', idempotencyKey: 't12-job-a',
  });
  assert.equal(jobAResponse.status, 202, JSON.stringify(jobAResponse.body));
  const jobAId = jobAResponse.body.id;
  const jobAAgain = await api('POST', '/api/jobs', {
    projectId: projectAId, scriptVersionId: scriptA.body.id, planVersionId: planAId,
    brief: 'T1-2 项目 A 生产', mode: 'production', idempotencyKey: 't12-job-a',
  });
  assert.equal(jobAAgain.status, 202, JSON.stringify(jobAAgain.body));
  assert.equal(jobAAgain.body.id, jobAId);
  const jobBResponse = await api('POST', '/api/jobs', {
    projectId: projectBId, scriptVersionId: scriptB.body.id, planVersionId: planBId,
    brief: '[fail:compile] T1-2 项目 B 失败重试', mode: 'production', idempotencyKey: 't12-job-b',
  });
  assert.equal(jobBResponse.status, 202, JSON.stringify(jobBResponse.body));
  const jobBId = jobBResponse.body.id;
  const sameKeyOtherProject = await api('POST', '/api/jobs', {
    projectId: projectBId, scriptVersionId: scriptB.body.id, planVersionId: planBId,
    brief: 'T1-2 项目 B 同 key', mode: 'production', idempotencyKey: 't12-job-a',
  });
  assert.equal(sameKeyOtherProject.status, 202, JSON.stringify(sameKeyOtherProject.body));
  assert.notEqual(sameKeyOtherProject.body.id, jobAId, '同一幂等键在另一个项目不得复用 A 的任务');
  const sharedId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const explicitA = await api('POST', '/api/jobs', { id: sharedId, projectId: projectBId, brief: '显式 ID B', mode: 'pilot' });
  assert.equal(explicitA.status, 202, JSON.stringify(explicitA.body));
  const explicitB = await api('POST', '/api/jobs', { id: sharedId, projectId: projectAId, brief: '显式 ID A', mode: 'pilot' });
  assert.equal(explicitB.status, 409);
  step('任务幂等与项目隔离：同项目复用、跨项目不串、显式同 ID 409', { jobA: jobAId, jobB: jobBId, cross: explicitB.status });

  // 4. 完整阶段流转 + 读模型
  for (const stage of ['direct', 'review', 'compile', 'render', 'voice', 'compose', 'quality']) {
    const { response } = await stageRun(jobAId, stage, 'exec-a');
    assert.equal(response.status, 200, `${stage} 应成功：${JSON.stringify(response.body)}`);
  }
  const jobAState = await stateJob(jobAId);
  assert.equal(jobAState.status, 200, JSON.stringify(jobAState.body));
  assert.equal(jobAState.body.state.job, 'needs_review');
  assert.equal(jobAState.body.state.review.techStatus, 'pass');
  assert.equal(jobAState.body.state.review.humanStatus, 'pending');
  assert.equal(jobAState.body.artifacts.final.exists, true);
  assert.equal(jobAState.body.refs.projectId, projectAId);
  assert.equal(jobAState.body.refs.versionId, planAId);
  assert.ok(jobAState.body.state.stages.every(stage => stage.attempt === 1));
  step('真实接口完成 A 项目全阶段：技术通过、人工待审、成片存在', { state: jobAState.body.state.job, shots: (await api('GET', `/api/state/versions/${planAId}`)).body.shots.length });

  const versionA = await api('GET', `/api/state/versions/${planAId}`);
  assert.equal(versionA.status, 200);
  assert.equal(versionA.body.version.status, 'needs_review');
  assert.equal(versionA.body.shots.length, 2);
  assert.equal(versionA.body.jobs.length, 1);
  const projectAState = await api('GET', `/api/state/projects/${projectAId}`);
  assert.equal(projectAState.status, 200);
  assert.equal(projectAState.body.state.status, 'needs_review');
  assert.equal(projectAState.body.versions[0].status, 'needs_review');
  assert.equal((await api('GET', '/api/state/projects')).body.projects.length, 2);
  const queue = await api('GET', '/api/state/reviews');
  assert.ok(queue.body.items.some(item => item.jobId === jobAId));
  step('版本/项目/审片队列均从统一读模型可见', { project: projectAState.body.state.status, version: versionA.body.version.status, queue: queue.body.count });

  // 5. 重复阶段回调幂等
  const duplicateQuality = await internal('quality', jobAId, (await legacyJob(jobAId)).dispatch, 'exec-a');
  assert.equal(duplicateQuality.status, 200);
  assert.equal(duplicateQuality.body.reused, true);
  const stateAfterDuplicate = await stateJob(jobAId);
  assert.equal(stateAfterDuplicate.body.state.job, 'needs_review');
  const qualityAttempts = stateAfterDuplicate.body.state.stages.find(stage => stage.stage === 'quality');
  assert.equal(qualityAttempts.attempt, 1);
  step('同一阶段重复回调 = reused，不重复写、attempt 不增加', { qualityAttempt: qualityAttempts.attempt });

  // 6. 失败 → 重试 → 复用成功阶段，保留历史
  for (const stage of ['direct', 'review', 'compile']) {
    const { response } = await stageRun(jobBId, stage, 'exec-b');
    if (stage === 'compile') {
      assert.equal(response.status, 422, JSON.stringify(response.body));
    } else {
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
  }
  const failedState = await stateJob(jobBId);
  assert.equal(failedState.body.state.job, 'partial');
  assert.equal(failedState.body.state.failureKind, 'stage_failed');
  const retry = await api('POST', `/api/jobs/${jobBId}/retry`, {});
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  for (const stage of ['direct', 'review', 'compile', 'render', 'voice', 'compose', 'quality']) {
    const { response } = await stageRun(jobBId, stage, 'exec-b2');
    assert.equal(response.status, 200, `${stage} 第 2 次应成功：${JSON.stringify(response.body)}`);
  }
  const retriedState = await stateJob(jobBId);
  assert.equal(retriedState.body.state.job, 'needs_review');
  const compileStage = retriedState.body.state.stages.find(stage => stage.stage === 'compile');
  assert.equal(compileStage.attempt, 2);
  const jobBLegacy = await legacyJob(jobBId);
  assert.ok(Array.isArray(jobBLegacy.statusHistory) && jobBLegacy.statusHistory.length >= 1);
  assert.equal(jobBLegacy.retryCount, 1);
  const events = await api('GET', `/api/state/events?jobId=${jobBId}`);
  assert.ok(events.body.events.some(event => event.type === 'job.retry.requested'));
  assert.ok(events.body.events.some(event => event.type === 'job.stage.failed'));
  step('失败重试：旧失败记录保留，compile attempt=2，statusHistory + 事件双历史', { retryCount: jobBLegacy.retryCount, compileAttempt: compileStage.attempt });

  // 7. 取消后迟到回调必须丢弃
  const jobCResponse = await api('POST', '/api/jobs', {
    projectId: projectAId, planVersionId: planAId, brief: '[slow:direct] 取消迟到回调验证', mode: 'production',
  });
  assert.equal(jobCResponse.status, 202, JSON.stringify(jobCResponse.body));
  const jobCId = jobCResponse.body.id;
  const jobCDispatch = (await legacyJob(jobCId)).dispatch;
  const pendingDirect = internal('direct', jobCId, jobCDispatch, 'exec-c');
  await delay(120);
  const cancelC = await api('POST', `/api/jobs/${jobCId}/cancel`, {});
  assert.equal(cancelC.status, 200);
  const late = await pendingDirect;
  assert.equal(late.status, 409, `迟到回调应 409：${JSON.stringify(late.body)}`);
  const cancelledState = await stateJob(jobCId);
  assert.equal(cancelledState.body.state.job, 'cancelled');
  assert.equal(cancelledState.body.state.stages.find(stage => stage.stage === 'direct').status, 'cancelled');
  assert.equal(cancelledState.body.state.succeededStages.length, 0);
  const cancelEvents = await api('GET', `/api/state/events?jobId=${jobCId}`);
  assert.ok(cancelEvents.body.events.some(event => event.type === 'job.stage.discarded_late'));
  step('取消任务后，运行中的阶段回调被丢弃；不产生 succeeded 记录', { state: cancelledState.body.state.job, lateStatus: late.status });

  // 8. 一致性报告
  const consistency = await api('GET', '/api/state/consistency');
  assert.equal(consistency.status, 200);
  assert.equal(consistency.body.counts.projects, 2);
  assert.ok(consistency.body.counts.jobs >= 4);
  assert.equal(consistency.body.checks.find(check => check.id === 'duplicate-plan-per-director-task').status, 'pass');
  step('一致性报告：项目/任务计数正确，无重复方案写入', consistency.body.counts);

  // 9. 服务重启恢复
  const jobDResponse = await api('POST', '/api/jobs', { projectId: projectBId, brief: 'T1-2 重启恢复', mode: 'pilot' });
  assert.equal(jobDResponse.status, 202, JSON.stringify(jobDResponse.body));
  const jobDId = jobDResponse.body.id;
  assert.equal((await stateJob(jobDId)).body.state.job, 'queued');
  await stopStudio();
  await startStudio();
  const restarted = await stateJob(jobDId);
  assert.equal(restarted.body.state.technicalStatus, 'interrupted');
  assert.equal(restarted.body.state.job, 'failed');
  const restartEvents = await api('GET', `/api/state/events?jobId=${jobDId}`);
  assert.ok(restartEvents.body.events.some(event => event.type === 'job.interrupted'));
  const legacyList = await api('GET', '/api/jobs');
  assert.equal(legacyList.status, 200);
  assert.ok(legacyList.body.length >= 5);
  step('服务重启：queued 任务标记 interrupted，旧接口仍可读', { state: restarted.body.state.technicalStatus });

  // 10. 读模型一键回退
  await stopStudio();
  await startStudio({ legacy: true });
  const metaLegacy = await api('GET', '/api/state/meta');
  assert.equal(metaLegacy.body.enabled, false);
  const stateLegacy = await api('GET', `/api/state/jobs/${jobAId}`);
  assert.equal(stateLegacy.status, 503);
  const legacyStill = await legacyJob(jobAId);
  assert.equal(legacyStill.status, 'succeeded');
  step('STUDIO_STATE_MODEL=legacy：状态接口 503，原 /api/jobs 正常', { legacyStatus: stateLegacy.status });

  result.finishedAt = new Date().toISOString();
  result.ok = steps.every(item => item.status === 'PASS');
} catch (error) {
  result.ok = false;
  result.error = { message: String(error.message ?? error), stack: String(error.stack ?? '').slice(0, 2000) };
  step('集成测试失败', result.error.message, 'FAIL');
  process.exitCode = 1;
} finally {
  try { await stopStudio(); } catch { /* ignore */ }
  try { n8n?.close(); } catch { /* ignore */ }
  writeFileSync(join(outDir, 'e2e-result.json'), JSON.stringify(result, null, 2), 'utf8');
}

console.log(JSON.stringify({ ok: result.ok, steps: steps.length, failed: steps.filter(item => item.status === 'FAIL').length }, null, 2));

