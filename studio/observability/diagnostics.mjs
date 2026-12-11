/**
 * Read-only workflow diagnosis (T1-3 §9).
 *
 * Distinguishes a healthy long task from a stalled workflow WITHOUT killing or
 * cancelling anything. Every verdict carries its evidence; missing historical
 * data yields `insufficient_evidence` instead of a fabricated failure.
 */

export const DIAGNOSIS_SCHEMA = 'studio.diagnosis.v1';

export const DEFAULT_THRESHOLDS = Object.freeze({
  /** No business progress for this long ⇒ stalled (never used as "failed"). */
  stallMs: 15 * 60 * 1000,
  /** A dispatch with no first stage within this window ⇒ dispatched_not_started. */
  dispatchGraceMs: 120 * 1000,
  /** Human review waiting is normal; only flag after this long. */
  humanReviewWarnMs: 24 * 60 * 60 * 1000,
});

const EXTERNAL_STAGES = new Set(['direct', 'review', 'compile', 'render', 'voice', 'compose', 'quality']);

function time(value) {
  const parsed = Date.parse(value ?? '');
  return Number.isFinite(parsed) ? parsed : null;
}

function maxIso(values) {
  let best = null;
  let bestTime = -Infinity;
  for (const value of values) {
    const parsed = time(value);
    if (parsed !== null && parsed > bestTime) { bestTime = parsed; best = new Date(parsed).toISOString(); }
  }
  return best;
}

export function stageEntries(view) {
  const raw = view?.state?.stages;
  // T1-2 `state.stages` is an ordered array of { stage, started, ended, ... }.
  const list = Array.isArray(raw) ? raw.map(item => [item.stage ?? item.name, item]) : Object.entries(raw ?? {});
  return list.map(([name, stage]) => ({
    name,
    status: stage.status ?? null,
    startedAt: stage.started ?? stage.startedAt ?? null,
    endedAt: stage.ended ?? stage.endedAt ?? null,
    durationMs: Number.isFinite(stage.durationMs) ? stage.durationMs
      : Number.isFinite(stage.durationSeconds) ? Math.round(stage.durationSeconds * 1000) : null,
    attempt: stage.attempt ?? null,
    errorCode: stage.errorCode ?? null,
    error: stage.error ?? null,
    executionId: stage.executionId ?? null,
  }));
}

export function diagnoseJob({ jobView, calls = [], now = Date.now(), thresholds = {}, opsAvailable = null }) {
  const limits = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const view = jobView ?? {};
  const state = view.state ?? {};
  const stages = stageEntries(view);
  const history = Array.isArray(view.history) ? view.history : [];
  const links = view.links ?? {};
  const opsTasks = Array.isArray(links.opsTasks) ? links.opsTasks : [];
  const latestOps = opsTasks[opsTasks.length - 1] ?? null;
  const director = links.directorTask ?? {};
  const jobStatus = String(state.job ?? view.status ?? 'unknown');
  const technical = state.technicalStatus ?? null;

  const runningStage = stages.find(stage => stage.status === 'running') ?? null;
  const failedStage = stages.find(stage => stage.status === 'failed') ?? null;
  const succeeded = stages.filter(stage => stage.status === 'succeeded');
  const lastSucceededStage = succeeded.length ? succeeded[succeeded.length - 1].name : null;
  const currentStage = runningStage?.name ?? failedStage?.name ?? state.nextStage ?? null;

  const lastProgressAt = maxIso([
    history[0]?.at,
    ...stages.flatMap(stage => [stage.startedAt, stage.endedAt]),
    state.review?.humanAt,
    latestOps?.finishedAt,
    latestOps?.startedAt,
  ]);
  const sinceLastProgressMs = lastProgressAt ? Math.max(0, now - Date.parse(lastProgressAt)) : null;
  // Execution identity lives under links.execution in the T1-2 read model.
  const executionId = links.execution?.id ?? runningStage?.executionId ?? latestOps?.executionId ?? null;
  const opsStatus = latestOps?.status ?? null;
  const opsStage = latestOps?.currentStage ?? null;

  const basis = [];
  const push = (text, evidence) => basis.push(evidence === undefined ? text : `${text}（${evidence}）`);

  let verdict;
  let confidence = history.length ? (latestOps || director.taskId ? 'high' : 'medium') : (stages.length ? 'medium' : 'low');
  let waitingOn = null;
  let suggestedAction;

  const humanPending = state.review?.humanStatus === 'pending' || state.review?.humanStatus === 'requested';
  const techPass = state.review?.techStatus === 'passed' || state.review?.techStatus === 'ok' || state.review?.techStatus === 'pass';
  const businessSucceeded = ['succeeded', 'done', 'approved'].includes(jobStatus);
  const businessFailed = ['failed', 'partial', 'rejected'].includes(jobStatus);

  if (businessSucceeded || jobStatus === 'needs_review') {
    if (jobStatus === 'needs_review' && humanPending) {
      verdict = 'waiting_human_review';
      waitingOn = 'human';
      push('技术审核已完成，等待人工确认', state.review?.humanStatus);
      if (sinceLastProgressMs !== null && sinceLastProgressMs > limits.humanReviewWarnMs) {
        push('人工等待已超过提醒阈值，但这不构成工作流空转', `${Math.round(sinceLastProgressMs / 3600000)}h`);
      }
      suggestedAction = '等待人工审核；不要自动取消或重跑。';
    } else if (jobStatus === 'needs_review') {
      verdict = 'succeeded';
      push('业务状态 needs_review，但人工已给出结论', state.review?.humanStatus);
      suggestedAction = '核对发布门禁与人工结论；无需重跑。';
    } else {
      verdict = 'succeeded';
      push(`业务状态 ${jobStatus}，最后成功阶段 ${lastSucceededStage ?? 'n/a'}`, view.generatedAt);
      suggestedAction = '无需恢复；产物可直接追溯。';
    }
  } else if (state.failureKind === 'interrupted') {
    verdict = 'interrupted';
    push(`服务重启中断（业务状态 ${jobStatus}），没有可信结果`, state.failureKind);
    suggestedAction = '确认服务已恢复后，从最后成功阶段重试；不要复用已中断的执行。';
  } else if (businessFailed || technical === 'failed') {
    verdict = 'failed';
    push(`业务状态 ${jobStatus}${failedStage ? `，失败阶段 ${failedStage.name}` : ''}`,
      failedStage?.errorCode ?? state.failureKind ?? undefined);
    suggestedAction = state.resumeFrom
      ? `修复失败原因后从 ${state.resumeFrom} 阶段恢复；不要重跑已成功阶段。`
      : '先查看失败阶段错误与模型调用记录，再决定是否重跑。';
  } else if (jobStatus === 'cancelled') {
    const stageStillRunning = Boolean(runningStage);
    const opsRunning = opsStatus === 'running' || opsStatus === 'started' || opsStatus === 'queued';
    if (stageStillRunning || opsRunning) {
      verdict = 'cancelled_execution_still_running';
      waitingOn = 'execution';
      push('业务已取消，但阶段或工作流仍未结束', `stage=${runningStage?.name ?? 'n/a'}, ops=${opsStatus ?? 'n/a'}`);
      suggestedAction = '只读观察；确认执行器自行结束后再清理，不自动杀进程。';
    } else {
      verdict = 'cancelled';
      push('业务状态 cancelled，且未发现仍在运行的阶段');
      suggestedAction = '无需恢复；如需继续，从取消前的最后成功阶段新建任务。';
    }
  } else if (jobStatus === 'queued') {
    const dispatched = Boolean(executionId || latestOps);
    const waited = sinceLastProgressMs ?? 0;
    if (dispatched && waited >= limits.dispatchGraceMs) {
      verdict = 'dispatched_not_started';
      waitingOn = 'business_start';
      push(`已调度 ${Math.round(waited / 1000)}s，但没有任何阶段启动`, `execution=${executionId ?? 'unknown'}`);
      suggestedAction = '核对 n8n execution 与 Studio 回调令牌；不要重复派发。';
    } else {
      verdict = 'queued';
      waitingOn = 'dispatch';
      push('任务在队列中，尚未派发');
      suggestedAction = '等待派发；超过宽限期再检查调度。';
    }
  } else if (opsStatus === 'failed') {
    verdict = 'failed';
    push('Ops 任务失败', latestOps?.errorCode ?? latestOps?.error ?? undefined);
    suggestedAction = '先修复 ops 任务错误，再从当前阶段的 attempt+1 重试。';
  } else if (director.taskId && String(director.status ?? '').toLowerCase() === 'running' && (!sinceLastProgressMs || sinceLastProgressMs < limits.stallMs)) {
    verdict = 'waiting_director';
    waitingOn = 'director';
    push('导演任务仍在运行，最近有进展', director.taskId);
    suggestedAction = `轮询导演任务 ${director.taskId} 的 /v1/tasks/:id/usage；不要重复提交同一 brief。`;
  } else if (jobStatus === 'running' && runningStage && EXTERNAL_STAGES.has(runningStage.name) && (sinceLastProgressMs ?? 0) < limits.stallMs) {
    verdict = 'waiting_external';
    waitingOn = runningStage.name;
    push(`阶段 ${runningStage.name} 正在执行，距最后进展 ${Math.round((sinceLastProgressMs ?? 0) / 1000)}s`, `attempt=${runningStage.attempt ?? 'n/a'}`);
    suggestedAction = '等待当前阶段返回；仅在超过阶段超时后检查下游服务。';
  } else if (jobStatus === 'running' && (sinceLastProgressMs ?? 0) < limits.stallMs) {
    verdict = 'long_running';
    waitingOn = runningStage?.name ?? currentStage;
    push(`任务仍在运行，距最后进展 ${Math.round((sinceLastProgressMs ?? 0) / 1000)}s，未超过停滞阈值`);
    suggestedAction = '继续观察；长任务不等同于失败。';
  } else if (jobStatus === 'running' && (sinceLastProgressMs ?? 0) >= limits.stallMs) {
    const serviceDown = opsAvailable === false || director.source === 'unreachable';
    verdict = serviceDown ? 'service_unreachable' : 'workflow_stalled';
    waitingOn = currentStage;
    push(`业务仍为 running，但已 ${Math.round((sinceLastProgressMs ?? 0) / 60000)} 分钟没有有效进展`,
      `阈值 ${Math.round(limits.stallMs / 60000)} 分钟`);
    if (latestOps) push(`工作流 ${latestOps.workflowId ?? ''} ${latestOps.status ?? ''} 停在 ${opsStage ?? 'n/a'}`);
    if (serviceDown) push('外部服务不可达（Director/Ops 读取失败）');
    if (calls.length) {
      const lastCall = calls[0];
      push(`最近一次模型调用 ${lastCall.callId}（${lastCall.status}）`, lastCall.endedAt ?? lastCall.startedAt);
    }
    suggestedAction = '只读排查：核对 execution 状态、最后成功阶段与等待阶段；不要自动取消或无限重试。';
  } else {
    verdict = 'insufficient_evidence';
    push('缺少 state_events / 阶段时间戳，无法判断是否停滞');
    confidence = 'low';
    suggestedAction = '该任务早于可观测性改造；仅能依据现有阶段记录，不要据此判定失败。';
  }

  return {
    schemaVersion: DIAGNOSIS_SCHEMA,
    generatedAt: new Date().toISOString(),
    readOnly: true,
    jobId: view.refs?.jobId ?? null,
    projectId: view.refs?.projectId ?? null,
    versionId: view.refs?.planVersionId ?? null,
    business: {
      status: jobStatus,
      technicalStatus: technical,
      failureKind: state.failureKind ?? null,
      resumeFrom: state.resumeFrom ?? null,
      batch: state.batch ?? null,
    },
    currentStage,
    lastSucceededStage,
    failedStage: failedStage?.name ?? null,
    waitingOn,
    lastProgressAt,
    sinceLastProgressMs,
    lastProgressSource: history.length ? 'state_events' : (stages.length ? 'stage_timestamps' : 'none'),
    workflow: {
      executionId,
      opsTaskId: latestOps?.taskId ?? null,
      opsWorkflowId: latestOps?.workflowId ?? null,
      opsStatus,
      opsStage,
      retryCount: latestOps?.retryCount ?? null,
      opsAvailable: opsAvailable ?? links.opsAvailable ?? null,
    },
    director: {
      taskId: director.taskId ?? null,
      status: director.status ?? null,
      phase: director.phase ?? null,
      failure: director.failure ?? null,
      usage: director.usage ?? null,
    },
    model: {
      calls: calls.length,
      sentCalls: calls.filter(call => call.sent !== false).length,
      blockedCalls: calls.filter(call => call.sent === false).length,
      lastCallAt: calls[0]?.endedAt ?? calls[0]?.startedAt ?? null,
      lastCallId: calls[0]?.callId ?? null,
    },
    verdict,
    confidence,
    basis,
    suggestedAction,
  };
}
