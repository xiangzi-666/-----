/**
 * Observability service for Studio (T1-3).
 *
 * - Ingest/read model-call telemetry (idempotent by callId).
 * - Build job summaries, stage detail, call detail and aggregates.
 * - Read-only diagnosis of stalls / dispatch gaps.
 * - Bridge one Director Agent task's already-recorded calls into Studio using
 *   STRONG ids only (jobId / planId supplied by the caller; never guessed).
 *
 * This module never mutates jobs, plans, reviews or state_events.
 */
import { putRecord } from '../db.mjs';
import { directorUsage } from '../directorClient.mjs';
import { classifyObservabilityError, ERROR_TAXONOMY, isModelErrorCode } from './errors.mjs';
import { diagnoseJob, stageEntries, DIAGNOSIS_SCHEMA, DEFAULT_THRESHOLDS } from './diagnostics.mjs';
import {
  OBS_SCHEMA_VERSION,
  aggregateCalls,
  createEmptyTotals,
  getCall,
  ingestCalls,
  listCalls,
  migrate,
  summary as summaryStore,
  telemetryMeta,
  updateCallOutcome,
} from './store.mjs';

export { OBS_SCHEMA_VERSION, ERROR_TAXONOMY, DIAGNOSIS_SCHEMA };

const STAGE_AGENT = {
  direct: 'director',
  review: 'reviewer',
  voice: 'voice',
};

function nowIso() {
  return new Date().toISOString();
}

export function createObservability({ db, state, runtime = null, logger = console } = {}) {
  migrate(db);

  function list(filters = {}) {
    return listCalls(db, filters);
  }

  function ingest(calls, options = {}) {
    return ingestCalls(db, calls, options);
  }

  /**
   * Build one recorder per stage. `finish` writes exactly one telemetry row; it
   * never touches business state.
   */
  function beginCall({ job, stage, attempt, agentRole, config = null, extra = {} } = {}) {
    const startedAt = nowIso();
    const startedMs = Date.now();
    const model = config ?? {};
    const base = {
      jobId: job?.id ?? null,
      traceId: job?.input?.directorTaskId ? `director:${job.input.directorTaskId}` : job?.id ? `job:${job.id}` : null,
      projectId: job?.input?.projectId ?? null,
      versionId: job?.input?.planVersionId ?? null,
      planId: job?.input?.planVersionId ?? null,
      directorTaskId: job?.input?.directorTaskId ?? null,
      executionId: job?.execution ?? null,
      dispatch: job?.batch != null ? String(job.batch) : null,
      stage,
      attempt,
      agentRole,
      providerId: model.providerId ?? null,
      modelId: model.modelId ?? null,
      providerModelName: model.providerModelName ?? model.model ?? model.modelName ?? null,
      configSnapshotId: model.snapshot?.hash ?? model.configSnapshotId ?? model.snapshotHash ?? null,
      source: 'studio.pipeline',
      ...extra,
    };
    return {
      callId: null,
      startedAt,
      async finish(result = {}) {
        const callId = result.callId ?? `call-${globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;
        const endedAt = nowIso();
        const row = {
          ...base,
          callId,
          status: result.status ?? 'ok',
          sent: result.sent !== false,
          httpStatus: result.httpStatus ?? null,
          errorCode: result.errorCode ?? null,
          errorMessage: result.errorMessage ?? result.error ?? null,
          retryable: result.retryable ?? null,
          startedAt,
          endedAt,
          durationMs: result.durationMs ?? (Date.now() - startedMs),
          inputTokens: result.inputTokens ?? null,
          outputTokens: result.outputTokens ?? null,
          totalTokens: result.totalTokens ?? null,
          cachedInputTokens: result.cachedInputTokens ?? null,
          reasoningTokens: result.reasoningTokens ?? null,
          usageSource: result.usageSource ?? 'unknown',
          finishReason: result.finishReason ?? null,
          toolCalls: result.toolCalls ?? 0,
          truncated: result.truncated === true,
          detail: result.detail ?? null,
        };
        const outcome = (() => {
          try {
            return { ...ingest([row], { source: 'studio.pipeline' }), persisted: true };
          } catch (error) {
            // Telemetry must never turn a successful model call into a business
            // failure. Keep the callId for correlation and report the loss.
            try { logger?.error?.('observability: failed to persist model call', error?.message ?? error); } catch { /* ignore */ }
            return {
              accepted: [], duplicates: [], rejected: [{ callId, issues: [{ field: 'persistence', reason: 'write_failed' }] }],
              warnings: [], schemaVersion: OBS_SCHEMA_VERSION, persisted: false,
              error: String(error?.message ?? error).slice(0, 300),
            };
          }
        })();
        return { callId, ...outcome };
      },
    };
  }

  function stageCalls(jobId, stage, attempt) {
    return listCalls(db, { jobId, stage, attempt, limit: 500 }).rows;
  }

  /**
   * Per-attempt view for the workbench. State events are authoritative for the
   * attempt lifecycle; model calls add token/call detail. A late telemetry row
   * can extend `callIds` but never rewrites the attempt status.
   */
  function stageAttempts(name, stage, rows, history) {
    const map = new Map();
    const ensure = attempt => {
      const key = Math.max(1, Math.round(Number(attempt) || 1));
      if (!map.has(key)) {
        map.set(key, {
          attempt: key, status: null, startedAt: null, endedAt: null, durationMs: null,
          executionId: null, errorCode: null, calls: 0, blockedCalls: 0, tokens: null,
          callIds: [], sources: [],
        });
      }
      return map.get(key);
    };
    for (const event of history) {
      if (event.stage !== name || event.attempt == null) continue;
      const entry = ensure(event.attempt);
      if (!entry.sources.includes('state_events')) entry.sources.push('state_events');
      if (event.at && (!entry.startedAt || event.at < entry.startedAt)) entry.startedAt = event.at;
      if (event.at && (!entry.endedAt || event.at > entry.endedAt)) entry.endedAt = event.at;
      if (event.execution_id) entry.executionId = event.execution_id;
      if (event.error_code) entry.errorCode = event.error_code;
      if (event.status === 'started' || event.status === 'running') {
        if (!entry.status || entry.status === 'started') entry.status = 'running';
      } else if (event.status === 'succeeded' || event.status === 'failed' || event.status === 'cancelled') {
        // Terminal events win over an earlier "started" row.
        entry.status = event.status;
      }
    }
    for (const row of rows) {
      const entry = ensure(row.attempt);
      if (!entry.sources.includes('model_calls')) entry.sources.push('model_calls');
      if (row.sent === false || row.status === 'blocked') entry.blockedCalls += 1;
      else entry.calls += 1;
      if (row.callId) entry.callIds.push(row.callId);
      if (row.executionId) entry.executionId = row.executionId;
      if (row.errorCode) entry.errorCode = row.errorCode;
      if (row.startedAt && (!entry.startedAt || row.startedAt < entry.startedAt)) entry.startedAt = row.startedAt;
      if (row.endedAt && (!entry.endedAt || row.endedAt > entry.endedAt)) entry.endedAt = row.endedAt;
      if (!entry.status && row.status !== 'blocked') {
        entry.status = row.status === 'ok' ? 'succeeded' : row.status === 'cancelled' ? 'cancelled' : 'failed';
      }
    }
    // The current business stage is authoritative for its own attempt status.
    if (stage?.attempt != null) {
      const current = ensure(stage.attempt);
      if (stage.status) current.status = stage.status;
      if (stage.executionId) current.executionId = stage.executionId;
      if (stage.errorCode) current.errorCode = stage.errorCode;
      if (stage.startedAt && (!current.startedAt || stage.startedAt < current.startedAt)) current.startedAt = stage.startedAt;
      if (stage.endedAt && (!current.endedAt || stage.endedAt > current.endedAt)) current.endedAt = stage.endedAt;
    }
    return [...map.values()]
      .sort((a, b) => a.attempt - b.attempt)
      .map(entry => {
        const duration = entry.startedAt && entry.endedAt
          ? Math.max(0, Date.parse(entry.endedAt) - Date.parse(entry.startedAt))
          : null;
        const attemptRows = rows.filter(row => row.attempt === entry.attempt);
        const attemptTotals = aggregateCalls(attemptRows);
        return {
          ...entry,
          durationMs: Number.isFinite(entry.durationMs) ? entry.durationMs : duration,
          status: entry.status ?? 'unknown',
          tokens: {
            input: attemptTotals.knownInputTokens,
            output: attemptTotals.knownOutputTokens,
            total: attemptTotals.knownTotalTokens,
            complete: attemptTotals.tokensComplete,
            unknownCalls: attemptTotals.tokenUnknownCalls,
          },
        };
      });
  }

  function buildStageUsage({ job, stage, attempt, status = 'ok', started, ended, error = null, agentKey, config = null, calls = null } = {}) {
    const agent = agentKey ?? STAGE_AGENT[stage] ?? 'director';
    const rows = calls ?? stageCalls(job.id, stage, attempt);
    const totals = aggregateCalls(rows);
    const binding = config ?? job.config?.[agent] ?? null;
    const durationMs = started && ended ? Math.max(0, Date.parse(ended) - Date.parse(started)) : null;
    const tokenRows = rows.filter(row => row.sent !== false);
    const tokensKnown = tokenRows.length === 0
      ? false
      : tokenRows.every(row => row.usageSource === 'provider' || row.usageSource === 'provider_partial' || row.usageSource === 'estimated');
    return {
      id: `usage:${job.id}:${stage}:${attempt}`,
      projectId: job.input?.projectId ?? null,
      jobId: job.id,
      planId: job.input?.planVersionId ?? null,
      versionId: job.input?.planVersionId ?? null,
      directorTaskId: job.input?.directorTaskId ?? null,
      executionId: job.execution ?? null,
      agentKey: agent,
      agentRole: binding?.agentRole ?? agent,
      stage,
      attempt,
      modelId: binding?.modelId ?? null,
      providerId: binding?.providerId ?? null,
      modelName: binding?.providerModelName ?? binding?.model ?? binding?.modelName ?? null,
      providerModelName: binding?.providerModelName ?? binding?.model ?? binding?.modelName ?? null,
      providerName: binding?.providerName ?? null,
      providerProtocol: binding?.providerProtocol ?? null,
      configSnapshotId: binding?.configSnapshotId ?? binding?.snapshot?.hash ?? null,
      role: binding?.role ?? agent,
      reasoningEffort: binding?.params?.reasoningEffort ?? null,
      contextWindow: binding?.contextWindowTokens ?? null,
      budget: binding?.budget ?? null,
      calls: totals.sentCalls,
      modelCalls: totals.sentCalls,
      blockedCalls: totals.blockedCalls,
      toolCalls: 0,
      inputTokens: tokensKnown ? totals.knownInputTokens : (totals.tokenKnownCalls ? totals.knownInputTokens : null),
      outputTokens: tokensKnown ? totals.knownOutputTokens : (totals.tokenKnownCalls ? totals.knownOutputTokens : null),
      totalTokens: tokensKnown ? totals.knownTotalTokens : (totals.tokenKnownCalls ? totals.knownTotalTokens : null),
      tokenKnownCalls: totals.tokenKnownCalls,
      unknownTokenCalls: totals.tokenUnknownCalls,
      tokensComplete: totals.tokensComplete,
      usageSource: tokensKnown ? 'provider' : totals.tokenKnownCalls ? 'provider_partial' : 'unknown',
      callIds: rows.map(row => row.callId),
      status: status === 'ok' ? 'ok' : 'failed',
      error: error ? String(error).slice(0, 800) : null,
      durationMs,
      costUsd: null,
      costStatus: 'unknown',
      billingSource: 'unknown',
      simulated: false,
      recordedAt: nowIso(),
      schemaVersion: OBS_SCHEMA_VERSION,
    };
  }

  function writeStageUsage(jobId, record) {
    putRecord(db, 'usage_log', record.id, record);
    return record;
  }

  /** Convenience used by server on stage success/failure. */
  function recordStageUsage(input) {
    const record = buildStageUsage(input);
    return writeStageUsage(input.job.id, record);
  }

  async function jobDetail(jobId, options = {}) {
    if (!state?.jobView) {
      const error = new Error('observability: state model is required for job views');
      error.status = 500;
      throw error;
    }
    const view = await state.jobView(jobId, { eventLimit: options.eventLimit ?? 60 });
    let directorSync = null;
    const directorTaskId = view.links?.directorTask?.taskId ?? null;
    if (options.syncDirector && directorTaskId) {
      try {
        directorSync = await syncDirector(directorTaskId, {
          jobId,
          projectId: view.refs?.projectId ?? null,
          versionId: view.refs?.planVersionId ?? null,
          planId: view.refs?.planVersionId ?? null,
          executionId: view.links?.execution?.id ?? null,
        });
      } catch (error) {
        directorSync = { available: false, error: String(error?.message ?? error).slice(0, 300) };
      }
    }
    const calls = listCalls(db, { jobId, limit: options.callLimit ?? 500 }).rows;
    const totals = aggregateCalls(calls);
    const stageDetails = stageEntries(view).map(stage => {
      const name = stage.name;
      const rows = calls.filter(call => call.stage === name);
      const stageTotals = aggregateCalls(rows);
      const attempts = stageAttempts(name, stage, rows, view.history ?? []);
      return {
        name,
        status: stage.status ?? 'pending',
        startedAt: stage.startedAt,
        endedAt: stage.endedAt,
        durationMs: stage.durationMs,
        attempt: stage.attempt ?? 0,
        attempts,
        executionId: stage.executionId,
        errorCode: stage.errorCode,
        error: stage.error ?? null,
        calls: stageTotals.sentCalls,
        blockedCalls: stageTotals.blockedCalls,
        tokens: {
          input: stageTotals.knownInputTokens,
          output: stageTotals.knownOutputTokens,
          total: stageTotals.knownTotalTokens,
          complete: stageTotals.tokensComplete,
          unknownCalls: stageTotals.tokenUnknownCalls,
        },
        models: Object.keys(stageTotals.byModel),
        callIds: rows.map(row => row.callId),
      };
    });
    const diagnosis = diagnoseJob({
      jobView: view,
      calls,
      thresholds: options.thresholds ?? {},
      opsAvailable: view.links?.opsAvailable ?? null,
    });
    return {
      schemaVersion: OBS_SCHEMA_VERSION,
      generatedAt: nowIso(),
      readOnly: true,
      job: {
        id: jobId,
        status: view.state?.job ?? null,
        technicalStatus: view.state?.technicalStatus ?? null,
        failureKind: view.state?.failureKind ?? null,
        resumeFrom: view.state?.resumeFrom ?? null,
        batch: view.state?.batch ?? null,
        projectId: view.refs?.projectId ?? null,
        planVersionId: view.refs?.planVersionId ?? null,
        directorTaskId,
        executionId: view.links?.execution?.id ?? null,
        createdAt: view.refs?.createdAt ?? null,
      },
      totals: { ...totals, tokensComplete: totals.sentCalls ? totals.tokensComplete : null },
      calls,
      stages: stageDetails,
      diagnosis,
      directorSync,
      notes: [
        'calls 仅来自 model_calls 遥测表；blocked 记录计入 blockedCalls，不计入 sentCalls。',
        'tokens.complete=false 表示有调用未返回 usage；未知 token 不按 0 统计。',
      ],
    };
  }

  function bindingError(code, message, status = 409) {
    const error = new Error(message);
    error.status = status;
    error.code = code;
    return error;
  }

  function jobRecord(jobId) {
    if (!jobId) return null;
    const row = db.prepare('SELECT record FROM jobs WHERE id=?').get(jobId);
    if (!row) return null;
    try { return JSON.parse(row.record); } catch { return null; }
  }

  function jobsForPlan(planId) {
    if (!planId) return [];
    const rows = db.prepare('SELECT record FROM jobs ORDER BY rowid DESC LIMIT 200').all();
    return rows
      .map(row => { try { return JSON.parse(row.record); } catch { return null; } })
      .filter(job => job && job.input?.planVersionId === planId);
  }

  /**
   * 遥测归属只接受能落到真实业务对象、且互相一致的强关联：
   * - jobId 必须存在；
   * - planId / projectId 若给出，必须与该任务记录一致；
   * - 该任务必须已经链接到本次同步的 directorTaskId。
   * 返回的是任务记录反推出的权威 refs，不采信调用方自报的归属。
   */
  function verifyDirectorRefs(directorTaskId, refs = {}) {
    const wanted = {
      jobId: refs.jobId ?? null,
      planId: refs.planId ?? refs.versionId ?? null,
      projectId: refs.projectId ?? null,
      executionId: refs.executionId ?? null,
    };
    if (!wanted.jobId && !wanted.planId) {
      throw bindingError('STRONG_ID_REQUIRED', '同步导演调用必须提供 jobId 或 planId，禁止仅凭 projectId 猜测执行归属。', 400);
    }
    let job = wanted.jobId ? jobRecord(wanted.jobId) : null;
    if (wanted.jobId && !job) {
      throw bindingError('JOB_NOT_FOUND', `任务 ${wanted.jobId} 不存在，拒绝关联导演遥测`, 404);
    }
    if (!job) {
      const candidates = jobsForPlan(wanted.planId);
      if (!candidates.length) throw bindingError('PLAN_NOT_FOUND', `方案 ${wanted.planId} 没有对应任务，拒绝关联导演遥测`, 404);
      if (candidates.length > 1) {
        throw bindingError('AMBIGUOUS_PLAN', `方案 ${wanted.planId} 对应 ${candidates.length} 个任务，请显式提供 jobId`);
      }
      [job] = candidates;
    }
    const input = job.input ?? {};
    if (wanted.planId && input.planVersionId !== wanted.planId) {
      throw bindingError('PLAN_MISMATCH', `任务 ${job.id} 不属于方案 ${wanted.planId}，拒绝跨方案关联`);
    }
    if (wanted.projectId && input.projectId !== wanted.projectId) {
      throw bindingError('PROJECT_MISMATCH', `任务 ${job.id} 不属于项目 ${wanted.projectId}，拒绝跨项目关联`);
    }
    if (!input.directorTaskId) {
      throw bindingError('DIRECTOR_LINK_MISSING', `任务 ${job.id} 未链接导演任务，不能接收导演遥测`);
    }
    if (input.directorTaskId !== directorTaskId) {
      throw bindingError('DIRECTOR_TASK_MISMATCH', `任务 ${job.id} 关联的导演任务是 ${input.directorTaskId}，与本次同步的 ${directorTaskId} 不一致`);
    }
    if (wanted.executionId && job.execution && wanted.executionId !== job.execution) {
      throw bindingError('EXECUTION_MISMATCH', `任务 ${job.id} 当前执行批次是 ${job.execution}，与 ${wanted.executionId} 不一致`);
    }
    return {
      jobId: job.id,
      projectId: input.projectId ?? null,
      planId: input.planVersionId ?? null,
      versionId: input.planVersionId ?? null,
      executionId: wanted.executionId ?? job.execution ?? null,
    };
  }

  async function syncDirector(directorTaskId, refs = {}) {
    const verified = verifyDirectorRefs(directorTaskId, refs);
    const usage = await directorUsage(directorTaskId);
    const calls = Array.isArray(usage?.calls) ? usage.calls : [];
    const conflicts = [];
    const enriched = [];
    for (const call of calls) {
      // 调用自带的归属优先；只补空，不覆盖；与已验证归属冲突的调用整条拒绝。
      const conflict = ['jobId', 'planId', 'projectId'].find(field => {
        const own = call[field] ?? (field === 'planId' ? call.planVersionId : null);
        return own != null && own !== verified[field];
      });
      if (conflict) {
        conflicts.push({ callId: call.callId ?? null, field: conflict, reason: 'ref_mismatch' });
        continue;
      }
      enriched.push({
        ...call,
        jobId: call.jobId ?? verified.jobId,
        projectId: call.projectId ?? verified.projectId,
        planId: call.planId ?? call.planVersionId ?? verified.planId,
        versionId: call.versionId ?? call.planVersionId ?? verified.versionId,
        executionId: call.executionId ?? verified.executionId,
        directorTaskId,
        source: call.source ?? 'director-agent',
        ingestedFrom: 'director.sync',
      });
    }
    const outcome = ingest(enriched, { source: 'director.sync' });
    return {
      available: true,
      directorTaskId,
      jobId: verified.jobId,
      projectId: verified.projectId,
      planId: verified.planId,
      taskState: usage?.state ?? null,
      taskFailure: usage?.failure ?? null,
      budget: usage?.budget ?? null,
      usage: usage?.usage ?? null,
      totals: usage?.totals ?? null,
      ingested: outcome.accepted.length,
      duplicates: outcome.duplicates.length,
      rejected: outcome.rejected.length,
      conflicts: conflicts.length,
      conflictDetail: conflicts.slice(0, 20),
      callIds: outcome.accepted,
    };
  }

  async function handleRequest({ method, pathname, searchParams, body } = {}) {
    const queryFilters = () => {
      const filters = {};
      for (const [key, value] of searchParams ?? []) filters[key] = value;
      return filters;
    };

    if (method === 'POST' && pathname === '/internal/telemetry/calls') {
      const payload = body ?? {};
      const calls = Array.isArray(payload) ? payload : (payload.calls ?? []);
      if (!Array.isArray(calls)) {
        return { status: 400, body: { error: { code: 'INVALID_BODY', message: 'calls 必须是数组' } } };
      }
      const outcome = ingest(calls, { source: payload.source ?? 'http.ingest' });
      return { status: 202, body: outcome };
    }

    if (method === 'GET' && pathname === '/api/observability/meta') {
      return { status: 200, body: { ...telemetryMeta(), taxonomy: ERROR_TAXONOMY } };
    }

    if (method === 'GET' && pathname === '/api/observability/calls') {
      const filters = queryFilters();
      const result = listCalls(db, filters);
      return { status: 200, body: { ...result, totals: aggregateCalls(result.rows), schemaVersion: OBS_SCHEMA_VERSION } };
    }

    if (method === 'GET' && pathname === '/api/observability/call') {
      const callId = searchParams?.get('callId');
      if (!callId) return { status: 400, body: { error: { code: 'MISSING_CALL_ID', message: 'callId 必填' } } };
      const call = getCall(db, callId);
      if (!call) return { status: 404, body: { error: { code: 'CALL_NOT_FOUND', message: '调用不存在' } } };
      return { status: 200, body: { call, classification: classifyObservabilityError({ code: call.errorCode, message: call.errorMessage }) } };
    }

    if (method === 'GET' && pathname === '/api/observability/summary') {
      const filters = queryFilters();
      return { status: 200, body: summaryStore(db, filters) };
    }

    let match = /^\/api\/observability\/jobs\/([^/]+)$/.exec(pathname ?? '');
    if (method === 'GET' && match) {
      const jobId = decodeURIComponent(match[1]);
      const body = await jobDetail(jobId, {
        syncDirector: searchParams?.get('syncDirector') === '1',
        callLimit: Number(searchParams?.get('limit') ?? 500),
      });
      return { status: 200, body };
    }

    match = /^\/api\/observability\/stages\/([^/]+)$/.exec(pathname ?? '');
    if (method === 'GET' && match) {
      const jobId = decodeURIComponent(match[1]);
      const detail = await jobDetail(jobId, { callLimit: 1 });
      return { status: 200, body: { schemaVersion: OBS_SCHEMA_VERSION, generatedAt: nowIso(), jobId, stages: detail.stages } };
    }

    match = /^\/api\/observability\/diagnose\/([^/]+)$/.exec(pathname ?? '');
    if (method === 'GET' && match) {
      const jobId = decodeURIComponent(match[1]);
      const detail = await jobDetail(jobId, { callLimit: 1 });
      return { status: 200, body: detail.diagnosis };
    }

    match = /^\/api\/observability\/sync\/director\/([^/]+)$/.exec(pathname ?? '');
    if (method === 'POST' && match) {
      const directorTaskId = decodeURIComponent(match[1]);
      const jobId = searchParams?.get('jobId') ?? body?.jobId ?? null;
      const planId = searchParams?.get('planId') ?? body?.planId ?? null;
      const projectId = searchParams?.get('projectId') ?? body?.projectId ?? null;
      if (!jobId && !planId) {
        return {
          status: 400,
          body: {
            error: {
              code: 'STRONG_ID_REQUIRED',
              message: '同步导演调用必须提供 jobId 或 planId，禁止仅凭 projectId 猜测执行归属。',
            },
          },
        };
      }
      const result = await syncDirector(directorTaskId, {
        jobId,
        planId,
        versionId: planId,
        projectId,
      });
      return { status: 202, body: result };
    }

    return null;
  }

  function classify(input) {
    return classifyObservabilityError(input);
  }

  function markInvalidOutput(callId, { errorCode = 'MODEL_RESPONSE_INVALID', errorMessage = null } = {}) {
    return updateCallOutcome(db, callId, { status: 'invalid_output', errorCode, errorMessage });
  }

  return {
    schemaVersion: OBS_SCHEMA_VERSION,
    migrate: () => migrate(db),
    meta: () => ({ ...telemetryMeta(), taxonomy: ERROR_TAXONOMY }),
    ingest,
    list,
    summary: filters => summaryStore(db, filters),
    getCall: callId => getCall(db, callId),
    jobDetail,
    syncDirector,
    beginCall,
    markInvalidOutput,
    stageCalls,
    buildStageUsage,
    writeStageUsage,
    recordStageUsage,
    handleRequest,
    classify,
    isModelErrorCode,
    emptyTotals: createEmptyTotals,
    constants: { DIAGNOSIS_SCHEMA, DEFAULT_THRESHOLDS },
  };
}
