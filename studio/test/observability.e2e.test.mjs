// T1-3 真实服务端到端测试：真实 Studio server + 真实 pipeline + 受控本地模型服务。
// 覆盖：单次/多次调用、usage 有无、429、两项目并行、同项目不同版本、
// 阶段 attempt 重试、迟到/重复遥测、重启后仍可读、诊断与阶段详情。
// 运行：node --test studio/test/observability.e2e.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '..', '..');
const e2eRoot = 'E:/t1-3-e2e';
mkdirSync(e2eRoot, { recursive: true });
const work = mkdtempSync(join(e2eRoot, 'run-'));
const runtime = join(work, 'runtime');
mkdirSync(runtime, { recursive: true });

let child = null;
let baseUrl = '';
let key = '';
let modelServer = null;
let modelBase = '';
let n8nServer = null;
let n8nBase = '';
const requests = [];
const flaky = { count: 0, armed: false };

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

const DSL = { dsl: 'director-dsl', project: { fps: 30 }, timeline: [
  { id: 'shot-1', scene: 'platform_dusk', start: 0, end: 90, events: [] },
] };

async function startModelServer() {
  const { PROBE_PNG_RED_DATA_URL, PROBE_PNG_BLUE_DATA_URL } = await import('../probeMedia.mjs');
  modelServer = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    requests.push({ model: payload.model, at: new Date().toISOString() });
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const last = messages.at(-1);
    const blocks = Array.isArray(last?.content) ? last.content : [];
    const textOf = value => (typeof value === 'string' ? value : Array.isArray(value) ? value.map(item => item.text ?? '').join('') : '');
    const systemText = messages.filter(item => item.role === 'system').map(item => textOf(item.content)).join('\n');

    // 能力探测（T1-4）需要受控服务返回可判定的响应，否则模型永远停留在“未实测”，
    // 生产任务会被预检挡住。这里按探测请求的形态逐一应答，全部是本测试内的假数据。
    if (payload.stream === true) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('data: {"choices":[{"delta":{"content":"1"}}]}\n\n');
      response.write('data: {"choices":[{"delta":{"content":"2"}}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }
    const image = blocks.find(block => block.type === 'image_url');
    if (image) {
      const url = image.image_url?.url ?? '';
      const answer = url === PROBE_PNG_RED_DATA_URL ? '红' : url === PROBE_PNG_BLUE_DATA_URL ? '蓝' : '未知';
      return json(response, 200, { model: 'probe-server',
        choices: [{ message: { content: answer }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 } });
    }
    if (blocks.some(block => block.type === 'video_url')) {
      return json(response, 200, { model: 'probe-server',
        choices: [{ message: { content: '1' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 } });
    }
    if (Array.isArray(payload.tools) && payload.tools.length) {
      return json(response, 200, { model: 'probe-server',
        choices: [{
          message: { role: 'assistant', content: null,
            tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'get_server_time', arguments: '{}' } }] },
          finish_reason: 'tool_calls',
        }],
        usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } });
    }
    if (messages.some(item => item.role === 'tool')) {
      return json(response, 200, { model: 'probe-server',
        choices: [{ message: { content: '服务器时间是 2026-12-08T12:00:00+08:00' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } });
    }
    if (/只输出 JSON/.test(systemText)) {
      return json(response, 200, { model: 'probe-server',
        choices: [{ message: { content: '{"ok":true,"n":3}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } });
    }

    if (payload.model === 'dir-a') {
      return json(response, 200, { model: 'dir-a-server',
        choices: [{ message: { content: JSON.stringify(DSL) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } });
    }
    if (payload.model === 'dir-b') {
      return json(response, 200, { model: 'dir-b-server',
        choices: [{ message: { content: JSON.stringify({ ...DSL, timeline: [{ ...DSL.timeline[0], id: 'shot-b' }] }) } }],
        usage: { total_tokens: 7 } });
    }
    if (payload.model === 'rev-a') {
      return json(response, 200, { model: 'rev-a-server', choices: [{ message: { content: '{"pass":true,"notes":"ok"}' } }] });
    }
    if (payload.model === 'rev-flaky') {
      // 只对“探测完成后的第一次业务请求”返回 429，保证能力探测本身是干净的。
      if (flaky.armed && flaky.count === 0) {
        flaky.count += 1;
        return json(response, 429, { error: { message: 'rate limit' } });
      }
      return json(response, 200, { model: 'rev-flaky-server', choices: [{ message: { content: '{"pass":true,"notes":"retry ok"}' } }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } });
    }
    return json(response, 404, { error: { message: `unknown model ${payload.model}` } });
  });
  await new Promise(done => modelServer.listen(0, '127.0.0.1', done));
  modelBase = `http://127.0.0.1:${modelServer.address().port}`;
}

async function startN8n() {
  n8nServer = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  });
  await new Promise(done => n8nServer.listen(0, '127.0.0.1', done));
  n8nBase = `http://127.0.0.1:${n8nServer.address().port}`;
}

async function freePort() {
  return new Promise(done => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => { const p = server.address().port; server.close(() => done(p)); });
  });
}

async function waitForServer(attempts = 120) {
  for (let index = 0; index < attempts; index += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/observability/meta`, { signal: AbortSignal.timeout(400) });
      if (response.ok) return;
    } catch { /* retry */ }
    await delay(100);
  }
  throw new Error('Studio 未在预期时间内启动');
}

async function startStudio() {
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    STUDIO_RUNTIME: runtime,
    STUDIO_PROJECT: root,
    PORT: String(port),
    STUDIO_BIND: '127.0.0.1',
    STUDIO_N8N: `${n8nBase}/webhook/test`,
    STUDIO_OPS_DB: join(work, 'no-ops.sqlite'),
    STUDIO_STATE_MODEL: 'v1',
  };
  child = spawn(process.execPath, ['server.mjs'], { cwd: join(root, 'studio'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {});
  child.stderr.on('data', chunk => { if (String(chunk).trim()) console.error('[studio]', String(chunk).trim().slice(0, 300)); });
  await waitForServer();
  key = readFileSync(join(runtime, 'worker.key'), 'utf8').trim();
}

async function stopStudio() {
  if (!child) return;
  const current = child;
  child = null;
  current.kill();
  await new Promise(done => current.once('close', done));
  await delay(200);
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

async function internal(stage, job) {
  return call('POST', `/internal/stages/${stage}`, { id: job.id, dispatch: job.dispatch, execution: job.execution }, { 'x-studio-key': key }, 60000);
}

async function createProject(name) {
  const response = await api('POST', '/api/projects', { name, brief: `${name} brief` });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const script = await api('POST', `/api/projects/${response.body.id}/scripts`, { title: `${name} 剧本`, body: '第一句。' });
  assert.equal(script.status, 201, JSON.stringify(script.body));
  return { project: response.body, script: script.body };
}

async function createPlan(projectId, scriptId, directorTaskId, dsl = DSL) {
  const response = await api('POST', '/api/plans', {
    projectId, scriptVersionId: scriptId, dsl, status: 'approved', directorTaskId,
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const active = await api('PUT', `/api/projects/${projectId}/active-version`, { versionId: response.body.id });
  assert.equal(active.status, 200, JSON.stringify(active.body));
  return response.body;
}

async function createProviderModel(role, modelName) {
  const provider = await api('POST', '/api/providers', {
    name: `mock-${modelName}`, kind: 'language', protocol: 'openai-compatible', baseUrl: modelBase,
    billing: 'free', enabled: true,
  });
  assert.equal(provider.status, 201, JSON.stringify(provider.body));
  const model = await api('POST', '/api/models', {
    providerId: provider.body.id, modelName, role,
    params: { timeoutMs: 3000, retries: 1 },
  });
  assert.equal(model.status, 201, JSON.stringify(model.body));
  // T1-4 之后，生产任务只接受“已实测”的能力；这里对受控模型服务跑一次角色级探测。
  const probe = await api('POST', `/api/models/${model.body.id}/test`, { scope: 'role' });
  assert.equal(probe.status, 200, JSON.stringify(probe.body));
  if (modelName === 'rev-flaky') flaky.armed = true;
  return model.body;
}

async function createJob({ projectId, scriptId, planId, overrides, key: idem }) {
  const response = await api('POST', '/api/jobs', {
    projectId, scriptVersionId: scriptId, planVersionId: planId,
    brief: 'T1-3 可观测性验证', mode: 'production', lines: ['第一句。'],
    idempotencyKey: idem, modelOverrides: overrides,
  });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  return response.body;
}

const jobOf = async id => (await api('GET', `/api/jobs/${id}`)).body;
const obsJob = async id => (await api('GET', `/api/observability/jobs/${id}`)).body;

test('T1-3 端到端：调用明细、阶段关联、重试、隔离、重启与诊断', { timeout: 180000 }, async () => {
  await startModelServer();
  await startN8n();
  await startStudio();
  try {
    const build = await createProject('可观测性项目 A');
    const other = await createProject('可观测性项目 B');
    const planA = await createPlan(build.project.id, build.script.id, 'task-obs-a');
    const planA2 = await createPlan(build.project.id, build.script.id, 'task-obs-a2',
      { ...DSL, timeline: [{ ...DSL.timeline[0], id: 'shot-a2' }] });
    const planB = await createPlan(other.project.id, other.script.id, 'task-obs-b');

    const dirA = await createProviderModel('director', 'dir-a');
    const dirB = await createProviderModel('director', 'dir-b');
    const revA = await createProviderModel('reviewer', 'rev-a');
    const revFlaky = await createProviderModel('reviewer', 'rev-flaky');

    const jobA = await createJob({ projectId: build.project.id, scriptId: build.script.id, planId: planA.id,
      overrides: { director: dirA.id, reviewer: revA.id }, key: 'obs-a' });
    const jobB = await createJob({ projectId: other.project.id, scriptId: other.script.id, planId: planB.id,
      overrides: { director: dirB.id, reviewer: revA.id }, key: 'obs-b' });
    const jobA2 = await createJob({ projectId: build.project.id, scriptId: build.script.id, planId: planA2.id,
      overrides: { director: dirA.id, reviewer: revA.id }, key: 'obs-a2' });
    const jobRetry = await createJob({ projectId: build.project.id, scriptId: build.script.id, planId: planA.id,
      overrides: { director: dirA.id, reviewer: revFlaky.id }, key: 'obs-retry' });

    // 两个项目并行执行 direct。
    const [runA, runB, runA2] = await Promise.all([jobOf(jobA.id), jobOf(jobB.id), jobOf(jobA2.id)]);
    const [directA, directB, directA2] = await Promise.all([
      internal('direct', runA), internal('direct', runB), internal('direct', runA2),
    ]);
    assert.equal(directA.status, 200, JSON.stringify(directA.body));
    assert.equal(directB.status, 200, JSON.stringify(directB.body));
    assert.equal(directA2.status, 200, JSON.stringify(directA2.body));

    const detailA = await obsJob(jobA.id);
    assert.equal(detailA.calls.length, 1);
    const callA = detailA.calls[0];
    assert.equal(callA.stage, 'direct');
    assert.equal(callA.attempt, 1);
    assert.equal(callA.agentRole, 'director');
    assert.equal(callA.projectId, build.project.id);
    assert.equal(callA.versionId, planA.id);
    assert.equal(callA.modelId, dirA.id);
    assert.equal(callA.providerModelName, 'dir-a');
    assert.equal(callA.inputTokens, 100);
    assert.equal(callA.outputTokens, 20);
    assert.equal(callA.totalTokens, 120);
    assert.equal(callA.usageSource, 'provider');
    assert.equal(callA.status, 'ok');
    assert.equal(detailA.stages.find(stage => stage.name === 'direct').calls, 1);
    assert.equal(detailA.stages.find(stage => stage.name === 'direct').attempt, 1);

    const detailB = await obsJob(jobB.id);
    assert.equal(detailB.calls.length, 1);
    assert.equal(detailB.calls[0].projectId, other.project.id);
    assert.equal(detailB.calls[0].modelId, dirB.id);
    assert.equal(detailB.calls[0].usageSource, 'provider_partial', '只有 total_tokens 时不得声称字段完整');
    assert.equal(detailB.calls[0].inputTokens, null);
    assert.equal(detailB.calls[0].totalTokens, 7);

    const detailA2 = await obsJob(jobA2.id);
    assert.equal(detailA2.calls[0].versionId, planA2.id, '同项目不同版本不得混淆');
    assert.notEqual(detailA2.calls[0].versionId, planA.id);

    // review 成功（无 usage → unknown，不记 0）。
    const reviewA = await internal('review', await jobOf(jobA.id));
    assert.equal(reviewA.status, 200, JSON.stringify(reviewA.body));
    const afterReview = await obsJob(jobA.id);
    const reviewCall = afterReview.calls.find(call => call.stage === 'review');
    assert.ok(reviewCall);
    assert.equal(reviewCall.agentRole, 'reviewer');
    assert.equal(reviewCall.totalTokens, null);
    assert.equal(reviewCall.usageSource, 'unknown');
    assert.equal(afterReview.totals.knownTotalTokens, 120);
    assert.equal(afterReview.totals.tokensComplete, false);
    assert.equal(afterReview.stages.find(stage => stage.name === 'review').calls, 1);

    // 429 失败 → 精确错误码；attempt 2 成功保留两条记录。
    await internal('direct', await jobOf(jobRetry.id));
    const failedReview = await internal('review', await jobOf(jobRetry.id));
    assert.equal(failedReview.status, 422, JSON.stringify(failedReview.body));
    const retryJob = await jobOf(jobRetry.id);
    assert.equal(retryJob.status, 'failed');
    assert.equal(retryJob.errorCode, 'MODEL_RATE_LIMIT');
    assert.equal(retryJob.stages.review.status, 'failed');
    assert.equal(retryJob.stages.review.errorCode, 'MODEL_RATE_LIMIT');
    const afterFail = await obsJob(jobRetry.id);
    const failedCall = afterFail.calls.find(call => call.stage === 'review' && call.attempt === 1);
    assert.equal(failedCall.status, 'error');
    assert.equal(failedCall.errorCode, 'MODEL_RATE_LIMIT');
    const usageFailed = (await api('GET', `/api/usage?jobId=${jobRetry.id}`)).body;
    const reviewUsage = usageFailed.rows.find(row => row.stage === 'review');
    assert.equal(reviewUsage.calls, 1);
    assert.equal(reviewUsage.status, 'failed');

    // 清理 job 失败态后重试 review：真实第二次请求，旧 attempt 记录不覆盖。
    const resume = await api('POST', `/api/jobs/${jobRetry.id}/retry`, {});
    assert.equal(resume.status, 200, JSON.stringify(resume.body));
    const retryRun = await jobOf(jobRetry.id);
    const secondReview = await internal('review', retryRun);
    assert.equal(secondReview.status, 200, JSON.stringify(secondReview.body));
    const afterRetry = await obsJob(jobRetry.id);
    const reviewCalls = afterRetry.calls.filter(call => call.stage === 'review').sort((a, b) => a.attempt - b.attempt);
    assert.equal(reviewCalls.length, 2, '两次真实请求必须各有一条记录');
    assert.equal(reviewCalls[0].status, 'error');
    assert.equal(reviewCalls[1].status, 'ok');
    assert.equal(reviewCalls[1].totalTokens, 7);
    const retryStage = afterRetry.stages.find(stage => stage.name === 'review');
    assert.equal(retryStage.attempt, 2);
    assert.equal(retryStage.calls, 2);
    assert.equal(retryStage.blockedCalls, 0);
    assert.equal(retryStage.attempts.length, 2, '阶段详情必须保留每次 attempt');
    assert.equal(retryStage.attempts[0].attempt, 1);
    assert.equal(retryStage.attempts[0].status, 'failed');
    assert.equal(retryStage.attempts[0].calls, 1);
    assert.equal(retryStage.attempts[1].attempt, 2);
    assert.equal(retryStage.attempts[1].status, 'succeeded');
    assert.equal(retryStage.attempts[1].calls, 1);

    // 迟到遥测：只追加调用明细，不改变业务状态；重复上报幂等。
    const beforeLate = await jobOf(jobA.id);
    const late = {
      callId: 'call-late-0001', traceId: 'trace-late', jobId: jobA.id, projectId: build.project.id,
      versionId: planA.id, planId: planA.id, stage: 'direct', attempt: 99, agentRole: 'director',
      status: 'ok', sent: true, totalTokens: 999, usageSource: 'provider',
      startedAt: new Date(Date.now() - 3600000).toISOString(), endedAt: new Date(Date.now() - 3599000).toISOString(),
    };
    const ingest = await call('POST', '/internal/telemetry/calls', { calls: [late] }, { 'x-studio-key': key });
    assert.equal(ingest.status, 202, JSON.stringify(ingest.body));
    assert.deepEqual(ingest.body.accepted, ['call-late-0001']);
    const ingestAgain = await call('POST', '/internal/telemetry/calls', { calls: [late] }, { 'x-studio-key': key });
    assert.deepEqual(ingestAgain.body.duplicates, ['call-late-0001']);
    const afterLate = await jobOf(jobA.id);
    assert.equal(afterLate.status, beforeLate.status, '迟到遥测不得修改业务状态');
    assert.equal(afterLate.rev, beforeLate.rev, '迟到遥测不得写入业务记录');

    // 汇总：按项目/模型分组可读。
    const summary = await api('GET', '/api/observability/summary?groupBy=project');
    assert.equal(summary.status, 200);
    assert.ok(summary.body.groups.some(group => group.key === build.project.id && group.sentCalls >= 2));
    const modelSummary = await api('GET', '/api/observability/summary?groupBy=model');
    assert.ok(modelSummary.body.groups.some(group => group.key === dirA.id));

    // 诊断：成功/失败任务的结论与恢复位置。
    const diagnosis = await api('GET', `/api/observability/diagnose/${jobRetry.id}`);
    assert.equal(diagnosis.status, 200);
    assert.equal(diagnosis.body.readOnly, true);
    assert.notEqual(diagnosis.body.verdict, 'failed');
    assert.equal(diagnosis.body.failedStage, null, '重试成功后旧失败不应再算当前失败阶段');

    // 重启后历史调用仍可读取。
    await stopStudio();
    await startStudio();
    const afterRestart = await obsJob(jobA.id);
    assert.ok(afterRestart.calls.length >= 3, `重启后应保留调用明细，实际 ${afterRestart.calls.length}`);
    assert.ok(afterRestart.calls.some(call => call.callId === 'call-late-0001'));
    const restartMeta = await api('GET', '/api/observability/meta');
    assert.equal(restartMeta.status, 200);
    assert.match(restartMeta.body.authority.businessState, /state_events/);
  } finally {
    await stopStudio();
    if (modelServer) modelServer.close();
    if (n8nServer) n8nServer.close();
    rmSync(work, { recursive: true, force: true });
  }
});

