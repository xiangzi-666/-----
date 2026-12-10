// T1-3 Studio 可观测性单元测试（无外部网络，全部受控）。
// 覆盖：usage 归一化、错误分类、调用明细幂等/敏感字段、阶段用量兼容层、
// 诊断判决、chat 真实调用埋点（成功/无 usage/429/超时/取消/无效输出）。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase, listRecords } from '../db.mjs';
import { createObservability } from '../observability/index.mjs';
import { classifyObservabilityError } from '../observability/errors.mjs';
import { diagnoseJob } from '../observability/diagnostics.mjs';
import { usageDetail, chat } from '../pipeline.mjs';

function tempObs() {
  const runtime = mkdtempSync(join(tmpdir(), 'studio-obs-'));
  const db = openDatabase(runtime);
  return { runtime, db, obs: createObservability({ db, state: null, runtime }) };
}

const JOB = {
  id: 'job-obs-1',
  execution: 'exec-obs-1',
  batch: 2,
  config: { director: { modelId: 'model-1', providerId: 'provider-1', model: 'mock-director' } },
  input: { projectId: 'project-1', planVersionId: 'plan-1', directorTaskId: 'director-task-1' },
};

function healthView({ state = {}, links = {}, ...rest } = {}) {
  return {
    generatedAt: new Date().toISOString(),
    refs: { jobId: 'job-1', projectId: 'project-1', planVersionId: 'plan-1' },
    state: {
      job: 'running',
      technicalStatus: 'running',
      failureKind: null,
      resumeFrom: 'render',
      batch: 1,
      stages: [
        { stage: 'direct', status: 'succeeded', attempt: 1, started: '2026-12-10T00:00:00.000Z', ended: '2026-12-10T00:01:00.000Z', durationSeconds: 60 },
        { stage: 'render', status: 'running', attempt: 1, started: '2026-12-10T00:01:00.000Z', ended: null, durationSeconds: null },
      ],
      review: { techStatus: 'unknown', humanStatus: 'pending' },
      ...state,
    },
    links: { execution: { id: 'exec-1' }, opsTasks: [], opsAvailable: true, directorTask: {}, ...links },
    history: [{ at: '2026-12-10T00:01:00.000Z' }],
    ...rest,
  };
}

test('usage 归一化：完整、缺失、部分都不伪造 0', () => {
  const full = usageDetail({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120,
    prompt_tokens_details: { cached_tokens: 30 }, completion_tokens_details: { reasoning_tokens: 7 } });
  assert.deepEqual(full, { inputTokens: 100, outputTokens: 20, totalTokens: 120, cachedInputTokens: 30,
    reasoningTokens: 7, usageSource: 'provider' });
  assert.equal(usageDetail(undefined).usageSource, 'unknown');
  assert.equal(usageDetail(undefined).totalTokens, null);
  const partial = usageDetail({ total_tokens: 15 });
  assert.equal(partial.usageSource, 'provider_partial');
  assert.equal(partial.inputTokens, null);
  assert.equal(partial.totalTokens, 15);
});

test('错误分类：模型侧与服务侧、429/401/超时/上下文/DSL 各自可辨', () => {
  assert.equal(classifyObservabilityError({ status: 429 }).code, 'MODEL_RATE_LIMIT');
  assert.equal(classifyObservabilityError({ status: 401 }).code, 'MODEL_AUTH_FAILED');
  assert.equal(classifyObservabilityError({ status: 503, kind: 'model' }).code, 'MODEL_SERVER_ERROR');
  assert.equal(classifyObservabilityError({ status: 503 }).code, 'SERVICE_UNAVAILABLE');
  assert.equal(classifyObservabilityError({ message: 'The operation was aborted due to timeout' }).code, 'MODEL_TIMEOUT');
  assert.equal(classifyObservabilityError({ message: 'context length exceeded' }).code, 'MODEL_CONTEXT_LIMIT');
  assert.equal(classifyObservabilityError({ message: '导演没有返回有效 DSL' }).code, 'DIRECTOR_DSL_INVALID');
  const legacy = classifyObservabilityError({ code: 'N8N_DISPATCH_FAILED', message: 'boom' });
  assert.equal(legacy.code, 'SERVICE_UNAVAILABLE');
  assert.equal(legacy.legacyCode, 'N8N_DISPATCH_FAILED');
  assert.equal(classifyObservabilityError({ code: 'STAGE_FAILED' }).code, 'STAGE_FAILED');
});

test('调用明细：callId 幂等、敏感字段不入库、blocked 不计 sent', () => {
  const { db, obs } = tempObs();
  const row = {
    callId: 'call-1', jobId: 'job-1', projectId: 'project-1', stage: 'direct', attempt: 1, agentRole: 'director',
    status: 'ok', sent: true, inputTokens: 10, outputTokens: 4, totalTokens: 14, usageSource: 'provider',
    errorMessage: 'upstream echoed apiKey=sk-secret2 and Bearer abc.def',
    apiKey: 'sk-secret', authorization: 'Bearer secret', extra: { token: 'x' },
  };
  const first = obs.ingest([row]);
  assert.deepEqual(first.accepted, ['call-1']);
  const again = obs.ingest([row]);
  assert.deepEqual(again.duplicates, ['call-1']);
  assert.deepEqual(again.rejected, []);
  const stored = obs.getCall('call-1');
  assert.equal(stored.inputTokens, 10);
  assert.equal(stored.apiKey, undefined);
  assert.equal(JSON.stringify(stored).includes('sk-secret'), false);
  assert.equal(JSON.stringify(stored).includes('Bearer'), false);
  assert.equal(JSON.stringify(stored).includes('abc.def'), false, '错误文本中的认证头也必须脱敏');
  assert.equal(obs.emptyTotals().tokensComplete, null, '零调用不得声称 token 完整');

  const blocked = obs.ingest([{ callId: 'call-blocked', jobId: 'job-1', projectId: 'project-1', stage: 'direct', status: 'blocked',
    sent: false, errorCode: 'MODEL_BUDGET_EXCEEDED' }]);
  assert.deepEqual(blocked.accepted, ['call-blocked']);
  obs.ingest([{ callId: 'call-unknown', jobId: 'job-1', projectId: 'project-1', stage: 'review', attempt: 1, status: 'ok', sent: true }]);
  const totals = obs.summary({ jobId: 'job-1' }).groups[0];
  assert.equal(totals.sentCalls, 2);
  assert.equal(totals.blockedCalls, 1);
  assert.equal(totals.knownTotalTokens, 14);
  assert.equal(totals.tokenUnknownCalls, 1);
  assert.equal(totals.tokensComplete, false, '存在未知 token 的调用时不得声称 token 完整');
});

test('阶段用量兼容层：真实 sent 计数、无 usage 记 unknown、写 usage_log 幂等', () => {
  const { db, obs } = tempObs();
  obs.ingest([
    { callId: 'c1', jobId: JOB.id, stage: 'direct', attempt: 1, status: 'ok', sent: true, totalTokens: 100, inputTokens: 80, outputTokens: 20, usageSource: 'provider' },
    { callId: 'c2', jobId: JOB.id, stage: 'direct', attempt: 1, status: 'error', sent: true, errorCode: 'MODEL_RATE_LIMIT' },
    { callId: 'c3', jobId: JOB.id, stage: 'direct', attempt: 1, status: 'blocked', sent: false, errorCode: 'MODEL_BUDGET_EXCEEDED' },
  ]);
  const usage = obs.buildStageUsage({ job: JOB, stage: 'direct', attempt: 1, status: 'failed', started: new Date(Date.now() - 1000).toISOString(), ended: new Date().toISOString() });
  assert.equal(usage.calls, 2);
  assert.equal(usage.modelCalls, 2);
  assert.equal(usage.blockedCalls, 1);
  assert.equal(usage.totalTokens, 100);
  assert.equal(usage.tokensComplete, false);
  assert.equal(usage.unknownTokenCalls, 1);
  assert.equal(usage.usageSource, 'provider_partial');
  assert.equal(usage.stage, 'direct');
  assert.equal(usage.attempt, 1);
  obs.writeStageUsage(JOB.id, usage);
  obs.writeStageUsage(JOB.id, usage);
  const rows = listRecords(db, 'usage_log').filter(item => item.id === usage.id);
  assert.equal(rows.length, 1, '同一 stage/attempt 重复写不产生第二条');
  assert.equal(rows[0].calls, 2);

  const empty = obs.buildStageUsage({ job: JOB, stage: 'voice', attempt: 1, calls: [] });
  assert.equal(empty.calls, 0);
  assert.equal(empty.totalTokens, null);
  assert.equal(empty.usageSource, 'unknown');
});

test('诊断：成功、失败、取消仍在跑、排队未启动、人工等待、停滞、证据不足', () => {
  const now = Date.parse('2026-12-10T00:20:00.000Z');
  assert.equal(diagnoseJob({ jobView: healthView({ state: { job: 'done', technicalStatus: 'succeeded' } }), now }).verdict, 'succeeded');

  const failed = healthView({ state: { job: 'partial', technicalStatus: 'failed', failureKind: 'stage_failed', stages: [
    { stage: 'direct', status: 'succeeded', started: '2026-12-10T00:00:00.000Z', ended: '2026-12-10T00:01:00.000Z' },
    { stage: 'render', status: 'failed', attempt: 2, started: '2026-12-10T00:02:00.000Z', ended: '2026-12-10T00:03:00.000Z', errorCode: 'STAGE_TIMEOUT' },
  ] } });
  const failedResult = diagnoseJob({ jobView: failed, now });
  assert.equal(failedResult.verdict, 'failed');
  assert.equal(failedResult.failedStage, 'render');
  assert.match(failedResult.suggestedAction, /render/);

  const cancelled = diagnoseJob({ jobView: healthView({ state: { job: 'cancelled', technicalStatus: 'cancelled', stages: [
    { stage: 'render', status: 'running', started: '2026-12-10T00:01:00.000Z' },
  ] } }), now });
  assert.equal(cancelled.verdict, 'cancelled_execution_still_running');

  const queued = diagnoseJob({ jobView: healthView({ state: { job: 'queued', technicalStatus: 'queued', stages: [] }, history: [{ at: '2026-12-10T00:00:00.000Z' }] }), now });
  assert.equal(queued.verdict, 'dispatched_not_started');
  assert.equal(queued.waitingOn, 'business_start');

  const human = diagnoseJob({ jobView: healthView({ state: {
    job: 'needs_review', technicalStatus: 'succeeded', stages: [{ stage: 'quality', status: 'succeeded', started: '2026-12-10T00:00:00.000Z', ended: '2026-12-10T00:10:00.000Z' }],
    review: { techStatus: 'pass', humanStatus: 'pending' },
  } }), now });
  assert.equal(human.verdict, 'waiting_human_review');

  const stalled = diagnoseJob({ jobView: healthView({ history: [{ at: '2026-12-10T00:00:00.000Z' }] }), now });
  assert.equal(stalled.verdict, 'workflow_stalled');
  assert.match(stalled.basis.join('|'), /15 分钟/);

  const unreachable = diagnoseJob({ jobView: healthView({ history: [{ at: '2026-12-10T00:00:00.000Z' }], links: { opsAvailable: false, execution: { id: 'exec-1' }, directorTask: { source: 'unreachable' } } }), now });
  assert.equal(unreachable.verdict, 'service_unreachable');

  const insufficient = diagnoseJob({ jobView: { refs: { jobId: 'old-job' }, state: { job: 'unknown', stages: [] }, history: [] }, now });
  assert.equal(insufficient.verdict, 'insufficient_evidence');
  assert.equal(insufficient.confidence, 'low');

  // 长任务仍在阈值内不得误判为失败或停滞。
  const longRunning = diagnoseJob({ jobView: healthView({ history: [{ at: new Date(now - 60000).toISOString() }] }), now });
  assert.equal(longRunning.verdict, 'waiting_external');
});

test('导演同步：缺少强标识必须拒绝，不允许凭 projectId 猜测', async () => {
  const { obs } = tempObs();
  const result = await obs.handleRequest({ method: 'POST', pathname: '/api/observability/sync/director/task-1', searchParams: new URLSearchParams(), body: { projectId: 'project-1' } });
  assert.equal(result.status, 400);
  assert.equal(result.body.error.code, 'STRONG_ID_REQUIRED');
});

async function mockModel(handler) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    requests.push(payload);
    await handler(payload, response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, requests, base: `http://127.0.0.1:${server.address().port}` };
}

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

test('chat 埋点：一次真实请求 = 一条调用记录，usage 完整', async () => {
  const { db, obs } = tempObs();
  const model = await mockModel((payload, response) => json(response, 200, {
    model: payload.model, choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
  }));
  try {
    const config = { url: model.base, model: 'mock-full', key: 'secret-key' };
    const result = await chat(config, [{ role: 'user', content: 'hi' }], undefined, {
      job: JOB, stage: 'direct', attempt: 3, agentRole: 'director', telemetry: obs,
    });
    assert.equal(result.tokens, 15);
    assert.ok(result.callId);
    const calls = obs.list({ jobId: JOB.id });
    assert.equal(calls.rows.length, 1);
    const call = calls.rows[0];
    assert.equal(call.stage, 'direct');
    assert.equal(call.attempt, 3);
    assert.equal(call.agentRole, 'director');
    assert.equal(call.providerModelName, 'mock-full');
    assert.equal(call.status, 'ok');
    assert.equal(call.sent, true);
    assert.equal(call.inputTokens, 12);
    assert.equal(call.outputTokens, 3);
    assert.equal(call.totalTokens, 15);
    assert.equal(call.usageSource, 'provider');
    assert.equal(call.projectId, 'project-1');
    assert.equal(call.versionId, 'plan-1');
    assert.equal(call.executionId, 'exec-obs-1');
    assert.equal(call.directorTaskId, 'director-task-1');
    assert.equal(JSON.stringify(call).includes('secret-key'), false);
    assert.equal(model.requests.length, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM model_calls').get().n, 1);
  } finally { model.server.close(); }
});

test('chat 埋点：供应商不返回 usage 记为 unknown，不写 0', async () => {
  const { obs } = tempObs();
  const model = await mockModel((payload, response) => json(response, 200, {
    model: payload.model, choices: [{ message: { content: 'hello' } }],
  }));
  try {
    await chat({ url: model.base, model: 'mock-no-usage' }, [{ role: 'user', content: 'hi' }], undefined, {
      job: JOB, stage: 'review', attempt: 1, agentRole: 'reviewer', telemetry: obs,
    });
    const call = obs.list({ jobId: JOB.id }).rows[0];
    assert.equal(call.totalTokens, null);
    assert.equal(call.inputTokens, null);
    assert.equal(call.usageSource, 'unknown');
  } finally { model.server.close(); }
});

test('chat 埋点：429/超时/取消/空响应分别落为可区分错误码', async () => {
  const { obs } = tempObs();
  const model = await mockModel(async (payload, response) => {
    if (payload.model === 'mock-429') return json(response, 429, { error: { message: 'rate limit' } });
    if (payload.model === 'mock-timeout') { await new Promise(resolve => setTimeout(resolve, 400)); return json(response, 200, { choices: [{ message: { content: 'late' } }] }); }
    return json(response, 200, { choices: [{ message: { content: '' } }] });
  });
  try {
    await assert.rejects(chat({ url: model.base, model: 'mock-429' }, [{ role: 'user', content: 'x' }], undefined, {
      job: JOB, stage: 'direct', attempt: 1, agentRole: 'director', telemetry: obs,
    }), error => error.code === 'MODEL_RATE_LIMIT');

    await assert.rejects(chat({ url: model.base, model: 'mock-timeout', params: { timeoutMs: 80 } }, [{ role: 'user', content: 'x' }], undefined, {
      job: JOB, stage: 'direct', attempt: 2, agentRole: 'director', telemetry: obs,
    }), error => error.code === 'MODEL_TIMEOUT');

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(chat({ url: model.base, model: 'mock-cancel' }, [{ role: 'user', content: 'x' }], controller.signal, {
      job: JOB, stage: 'direct', attempt: 3, agentRole: 'director', telemetry: obs,
    }), error => error.code === 'TASK_CANCELLED');

    await assert.rejects(chat({ url: model.base, model: 'mock-empty' }, [{ role: 'user', content: 'x' }], undefined, {
      job: JOB, stage: 'direct', attempt: 4, agentRole: 'director', telemetry: obs,
    }), error => error.code === 'MODEL_RESPONSE_INVALID');

    const rows = obs.list({ jobId: JOB.id }).rows;
    const byStatus = Object.fromEntries(rows.map(row => [`${row.attempt}:${row.status}`, row]));
    assert.equal(byStatus['1:error'].errorCode, 'MODEL_RATE_LIMIT');
    assert.equal(byStatus['2:timeout'].errorCode, 'MODEL_TIMEOUT');
    assert.equal(byStatus['3:cancelled'].errorCode, 'TASK_CANCELLED');
    assert.equal(byStatus['4:invalid_output'].errorCode, 'MODEL_RESPONSE_INVALID');
    const totals = obs.summary({ jobId: JOB.id }).groups[0];
    assert.equal(totals.timeoutCalls, 1);
    assert.equal(totals.cancelledCalls, 1);
    assert.equal(totals.invalidOutputCalls, 1);
    assert.equal(totals.tokensComplete, false);
    assert.equal(totals.knownTotalTokens, 0, '无 usage 的调用不得把已知 token 虚增为 0 以上的假值');
  } finally { model.server.close(); }
});
