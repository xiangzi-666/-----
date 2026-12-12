// T1-2 业务状态语义与派生规则（纯函数，无 I/O）。
// 设计口径：docs/design/05_状态矩阵.md 与 06_业务契约到界面语言.md。
// 本模块只负责“把真实记录解释成业务状态”，不写数据库、不发请求。
import { isDirectorPlanRecord, shotsFromDirectorPlan } from './planSupport.mjs';

export const PLAN_STATUSES = ['draft', 'submitted', 'approved', 'revised'];

/** 合法方案状态迁移。拒绝 approved → draft/submitted 这类回退，避免已确认方案被静默降级。 */
export const PLAN_TRANSITIONS = {
  draft: ['submitted', 'approved', 'revised'],
  submitted: ['approved', 'revised'],
  approved: ['revised'],
  revised: ['submitted', 'approved'],
};

/** 执行阶段状态。pending 表示尚未落库；skipped 是编排层显式跳过。 */
export const STAGE_STATUSES = ['pending', 'running', 'succeeded', 'failed', 'skipped', 'cancelled', 'interrupted'];

/** 任务业务状态（对齐设计文档 3.3，另加 rejected 表达人工驳回）。 */
export const JOB_BUSINESS_STATUSES = ['queued', 'running', 'needs_review', 'done', 'approved', 'failed', 'partial', 'cancelled', 'rejected'];

/** 创作版本状态（对齐设计文档 3.2）。 */
export const VERSION_STATUSES = ['script', 'directing', 'plan_review', 'approved', 'producing', 'needs_review', 'approved_release', 'rework', 'partial', 'cancelled', 'rejected'];

/** 项目状态（对齐设计文档 3.1，额外提供 attention 表达“有失败/部分任务”）。 */
export const PROJECT_STATUSES = ['empty', 'scripted', 'directing', 'plan_review', 'approved', 'producing', 'needs_review', 'approved_release', 'attention', 'archived'];

export const REVIEW_TECH = ['pending', 'pass', 'fail'];
export const REVIEW_ART = ['blocked', 'pending', 'pass', 'fail'];
export const REVIEW_HUMAN = ['pending', 'approved', 'rejected'];
export const ALLOWED_HUMAN_AUTHORITIES = new Set(['ops.w5.confirm', 'studio.reviewDesk.local']);

const STAGE_ORDER = ['direct', 'review', 'compile', 'render', 'voice', 'compose', 'quality'];

export function nowIso() {
  return new Date().toISOString();
}

export function planTransitionAllowed(from, to) {
  if (!PLAN_STATUSES.includes(from) || !PLAN_STATUSES.includes(to)) return false;
  if (from === to) return true;
  return (PLAN_TRANSITIONS[from] ?? []).includes(to);
}

export function assertPlanTransition(from, to) {
  if (planTransitionAllowed(from, to)) return true;
  const error = new Error(`方案状态不能从 ${from} 变为 ${to}`);
  error.status = 409;
  error.code = 'ILLEGAL_PLAN_TRANSITION';
  error.from = from;
  error.to = to;
  throw error;
}

function stageEntries(job) {
  const stages = job?.stages && typeof job.stages === 'object' ? job.stages : {};
  return Object.entries(stages).filter(([, value]) => value && typeof value === 'object');
}

function stageStatus(job, name) {
  return job?.stages?.[name]?.status ?? 'pending';
}

export function succeededStageNames(job) {
  return stageEntries(job).filter(([, value]) => value.status === 'succeeded').map(([name]) => name);
}

export function firstUnfinishedStage(job) {
  const present = stageEntries(job).map(([name]) => name);
  const ordered = STAGE_ORDER.filter(name => present.includes(name) || stageStatus(job, name) !== 'pending');
  for (const name of ordered) {
    if (stageStatus(job, name) !== 'succeeded' && stageStatus(job, name) !== 'skipped') return name;
  }
  for (const name of present) {
    if (stageStatus(job, name) !== 'succeeded' && stageStatus(job, name) !== 'skipped') return name;
  }
  return null;
}

function blockerList(job, artifacts) {
  const succeeded = succeededStageNames(job);
  const hasCompose = succeeded.includes('compose') || stageStatus(job, 'compose') === 'succeeded';
  return {
    succeeded,
    expectsFinal: hasCompose || Boolean(job?.review) || Boolean(artifacts?.quality) || Boolean(artifacts?.l1),
    hasFinal: Boolean(artifacts?.final?.exists),
  };
}

/**
 * 评审三轴派生。权威优先级：
 * 技术轴：studio job.review（质量阶段写入）> quality.json > review-l1.json > pending
 * 艺术轴：studio job.review.semantic > reviewer 能力判断（无视觉能力=blocked）> pending
 * 人工轴：ops W5 confirm.decision（唯一人工门写入点）> job.review.humanStatus > review-human.json.decision > pending
 * 多个来源不一致时只记录 conflict，不静默覆盖。
 */
export function reviewView(job, artifacts = {}, options = {}) {
  const studioReview = job?.review && typeof job.review === 'object' ? job.review : null;
  const quality = artifacts?.quality ?? null;
  const l1 = artifacts?.l1 ?? null;
  const humanFile = artifacts?.human ?? null;
  const opsReview = options.opsReview ?? null;
  const conflicts = [];

  let techStatus = 'pending';
  let techAuthority = 'none';
  let techDetail = null;
  if (studioReview && typeof studioReview.technical_pass === 'boolean') {
    techStatus = studioReview.technical_pass ? 'pass' : 'fail';
    techAuthority = 'studio.job.review';
    techDetail = studioReview.verdict ?? studioReview.status ?? null;
  }
  if (techAuthority === 'none' && quality?.result?.status) {
    techStatus = quality.result.status === 'pass' ? 'pass' : 'fail';
    techAuthority = 'files.quality.json';
    techDetail = (quality.result.checks ?? []).filter(check => check.status !== 'pass').map(check => check.name).join(',') || null;
  }
  if (techAuthority === 'none' && typeof l1?.verdict?.technical_pass === 'boolean') {
    techStatus = l1.verdict.technical_pass ? 'pass' : 'fail';
    techAuthority = 'files.review-l1.json';
    techDetail = l1.verdict.result ?? null;
  }
  if (studioReview?.technical_pass === true && quality?.result?.status === 'fail') {
    conflicts.push(conflict('REVIEW_TECH_DIVERGENCE', 'warn', 'studio 记录技术通过，但 quality.json 判失败', { job: job?.id }));
  }
  if (studioReview?.technical_pass === true && typeof l1?.verdict?.technical_pass === 'boolean' && l1.verdict.technical_pass === false) {
    conflicts.push(conflict('REVIEW_TECH_DIVERGENCE', 'warn', 'studio 记录技术通过，但 review-l1.json 判不通过', { job: job?.id, l1: l1?.verdict?.result ?? null }));
  }

  let artStatus = 'pending';
  let artAuthority = 'none';
  if (studioReview && typeof studioReview.semantic === 'string') {
    if (studioReview.semantic === 'scored' || studioReview.semantic === 'pass') artStatus = 'pass';
    else if (studioReview.semantic === 'fail') artStatus = 'fail';
    else if (['blocked', 'skipped', 'text_only'].includes(studioReview.semantic)) artStatus = 'blocked';
    else artStatus = REVIEW_ART.includes(studioReview.semantic) ? studioReview.semantic : 'pending';
    artAuthority = 'studio.job.review.semantic';
  }
  if (artAuthority === 'none') {
    const hasVisionFor = cfg => {
      const caps = cfg?.capabilities ?? {};
      if (caps.image === true || caps.image === 'supported') return true;
      if (caps.imageInput === true || caps.imageInput === 'supported') return true;
      if (caps.multimodal === true || caps.multimodal === 'supported') return true;
      const items = Array.isArray(cfg?.probe?.items) ? cfg.probe.items : [];
      return items.some(item => (item?.id === 'imageInput' || item?.id === 'image') && item?.status === 'supported');
    };
    const hasVision = hasVisionFor(job?.config?.video_reviewer) || hasVisionFor(job?.config?.reviewer);
    artStatus = hasVision ? 'pending' : 'blocked';
    artAuthority = hasVision ? 'binding.pending' : 'binding.no_vision_capability';
  }

  let humanStatus = 'pending';
  let humanAuthority = 'none';
  let humanNotes = null;
  let humanAt = null;
  let humanBy = null;
  const opsBound = opsReview?.bound === true;
  const normalizedStudioSha = typeof studioReview?.artifact_sha256 === 'string' && /^[a-f0-9]{64}$/i.test(studioReview.artifact_sha256.trim())
    ? studioReview.artifact_sha256.trim().toLowerCase()
    : null;
  const normalizedFinalSha = typeof artifacts?.final?.sha256 === 'string'
    ? artifacts.final.sha256.trim().toLowerCase()
    : null;
  const studioLocalClaimed = studioReview?.humanAuthority === 'studio.reviewDesk.local'
    && ['approved', 'rejected'].includes(studioReview?.humanStatus);
  const studioBatchMatches = studioReview?.batch == null || job?.batch == null
    || Number(studioReview.batch) === Number(job.batch);
  const studioShaMatches = Boolean(normalizedStudioSha)
    && (!artifacts?.final?.exists || (Boolean(normalizedFinalSha) && normalizedStudioSha === normalizedFinalSha));
  const localBound = Boolean(studioLocalClaimed && studioShaMatches && studioBatchMatches);

  if (opsReview && ['approved', 'rejected'].includes(opsReview.decision) && opsBound) {
    humanStatus = opsReview.decision;
    humanAuthority = 'ops.w5.confirm';
    humanNotes = opsReview.notes ?? null;
    humanAt = opsReview.decidedAt ?? null;
    humanBy = opsReview.by ?? null;
  } else if (localBound) {
    humanStatus = studioReview.humanStatus;
    humanAuthority = 'studio.reviewDesk.local';
    humanNotes = studioReview.humanNotes ?? null;
    humanAt = studioReview.humanAt ?? null;
    humanBy = studioReview.humanBy ?? null;
  } else if (opsReview && Array.isArray(opsReview.conflicts) && opsReview.conflicts.length) {
    humanAuthority = 'ops.w5.unbound';
    for (const item of opsReview.conflicts) conflicts.push(item);
  }
  if (humanAuthority === 'none' && studioLocalClaimed && !localBound) {
    humanAuthority = 'studio.reviewDesk.unbound';
    if (!studioShaMatches) {
      conflicts.push(conflict('REVIEW_HUMAN_STALE_ARTIFACT', 'error', '本地工作台人工终审的成片 SHA256 与当前成片不一致，旧审核不得批准', {
        job: job?.id, reviewedSha256: normalizedStudioSha, currentSha256: normalizedFinalSha,
      }));
    } else if (!studioBatchMatches) {
      conflicts.push(conflict('REVIEW_HUMAN_BATCH_MISMATCH', 'error', '本地工作台人工终审的批次与当前任务批次不一致', {
        job: job?.id, reviewedBatch: studioReview?.batch ?? null, currentBatch: job?.batch ?? null,
      }));
    }
  }
  if (humanAuthority === 'none' && studioReview && REVIEW_HUMAN.includes(studioReview.humanStatus)) {
    humanStatus = studioReview.humanStatus;
    humanAuthority = studioReview.humanAuthority || 'studio.job.review';
    humanNotes = studioReview.humanNotes ?? null;
    humanAt = studioReview.humanAt ?? null;
    humanBy = studioReview.humanBy ?? null;
  }
  if (humanAuthority === 'none' && REVIEW_HUMAN.includes(humanFile?.decision)) {
    humanStatus = humanFile.decision;
    humanAuthority = 'files.review-human.json';
    humanNotes = (humanFile.notes ?? []).map(note => note.text).filter(Boolean).join('\n') || null;
    humanAt = humanFile.reviewed_at ?? null;
  }
  if (humanAuthority === 'ops.w5.confirm' && ['approved', 'rejected'].includes(studioReview?.humanStatus) && studioReview.humanStatus !== humanStatus) {
    conflicts.push(conflict('REVIEW_HUMAN_DIVERGENCE', 'error', '人工终审结论在 ops 与 studio 不一致', { job: job?.id, ops: humanStatus, studio: studioReview.humanStatus }));
  }
  if (humanAuthority === 'ops.w5.confirm' && !studioReview?.humanStatus) {
    conflicts.push(conflict('REVIEW_HUMAN_NOT_MIRRORED', 'warn', '人工终审结论只存在于 ops W5，studio 任务未记录', { job: job?.id, opsTask: opsReview?.taskId ?? null }));
  }

  // 发布门禁：技术、艺术、人工、成片身份必须同时满足；人工通过不能单独发布。
  const humanBound = (humanAuthority === 'ops.w5.confirm' && opsBound) || (humanAuthority === 'studio.reviewDesk.local' && localBound);
  const releaseBlockers = [];
  if (techStatus !== 'pass') releaseBlockers.push('REVIEW_RELEASE_TECH_NOT_PASS');
  if (artStatus === 'fail') releaseBlockers.push('REVIEW_RELEASE_ART_FAILED');
  if (humanStatus !== 'approved') releaseBlockers.push('REVIEW_RELEASE_HUMAN_NOT_APPROVED');
  if (!ALLOWED_HUMAN_AUTHORITIES.has(humanAuthority)) releaseBlockers.push('REVIEW_RELEASE_HUMAN_AUTHORITY_INVALID');
  if (!humanBound) releaseBlockers.push('REVIEW_RELEASE_HUMAN_UNBOUND');
  if (!artifacts?.final?.exists) releaseBlockers.push('REVIEW_RELEASE_ARTIFACT_MISSING');
  const releaseEligible = releaseBlockers.length === 0;
  if (humanStatus === 'approved' && !releaseEligible) {
    conflicts.push(conflict('REVIEW_HUMAN_APPROVED_NOT_RELEASABLE', 'error',
      '人工已通过，但技术/艺术/成片身份/审核绑定不满足发布资格，不得视为可发布',
      { job: job?.id, blockers: releaseBlockers }));
  }
  if (artStatus === 'fail' && humanStatus === 'approved') {
    conflicts.push(conflict('REVIEW_HUMAN_BYPASS_ART_FAILED', 'error', '人工通过不得绕过艺术评审失败', { job: job?.id }));
  }

  let overall = 'pending';
  if (techStatus === 'fail') overall = 'technical_failed';
  else if (artStatus === 'fail') overall = 'art_failed';
  else if (humanStatus === 'rejected') overall = 'rejected';
  else if (humanStatus === 'approved' && releaseEligible) overall = 'approved';
  else if (humanStatus === 'approved') overall = 'human_approved_not_releasable';
  else if (techStatus === 'pass') overall = 'human_pending';

  return {
    techStatus, techAuthority, techDetail,
    artStatus, artAuthority,
    humanStatus, humanAuthority, humanNotes, humanAt, humanBy,
    overall,
    releaseEligible,
    releaseBlockers,
    humanEvidence: humanAuthority === 'studio.reviewDesk.local' && localBound
      ? {
          taskId: null,
          bound: true,
          artifact: {
            sha256: studioReview.artifact_sha256,
            batch: studioReview.batch ?? job?.batch ?? 1,
          },
          decidedAt: studioReview.humanAt ?? null,
          by: studioReview.humanBy ?? null,
        }
      : (opsReview ? {
          taskId: opsReview.taskId ?? null,
          bound: opsBound,
          artifact: opsReview.artifact ?? null,
          decidedAt: opsReview.decidedAt ?? null,
          by: opsReview.by ?? null,
        } : null),
    verdict: studioReview?.verdict ?? l1?.verdict?.result ?? null,
    gateDecision: studioReview?.gate_decision ?? l1?.verdict?.gate_decision ?? null,
    blocking: studioReview?.blocking ?? (l1?.hard_fail?.items ?? []).map(item => item.basis) ?? [],
    report: studioReview?.report ?? null,
    evidence: studioReview?.evidence ?? null,
    l1Report: studioReview?.l1 ?? null,
    recorded: Boolean(studioReview) || Boolean(quality) || Boolean(l1) || Boolean(opsReview) || Boolean(humanFile),
    conflicts,
  };
}

/**
 * 任务业务状态。关键原则：
 * - 技术状态（job.status=succeeded）不等于业务通过；技术评审失败必须是 failed。
 * - 失败/取消但已有成功阶段 = partial，已保留产物不丢。
 * - 产物缺失时不能显示完成。
 */
export function jobStatusView(job, artifacts = {}, options = {}) {
  const status = String(job?.status ?? 'queued');
  const blockers = blockerList(job, artifacts);
  const review = options.review ?? reviewView(job, artifacts, options);
  const conflicts = [];
  const succeeded = blockers.succeeded.length;
  let businessStatus = 'queued';
  let failureKind = null;
  let resumeFrom = firstUnfinishedStage(job);

  if (status === 'cancelled') {
    businessStatus = 'cancelled';
    failureKind = 'cancelled';
    if (succeeded > 0) conflicts.push(conflict('JOB_PARTIAL_AFTER_CANCEL', 'info', '任务已取消，但已完成阶段与产物仍保留', { job: job?.id, succeededStages: blockers.succeeded }));
  } else if (status === 'queued') {
    businessStatus = 'queued';
  } else if (status === 'running') {
    businessStatus = 'running';
  } else if (status === 'interrupted') {
    businessStatus = succeeded > 0 ? 'partial' : 'failed';
    failureKind = 'interrupted';
  } else if (status === 'failed') {
    businessStatus = succeeded > 0 ? 'partial' : 'failed';
    failureKind = 'stage_failed';
  } else if (status === 'succeeded') {
    if (blockers.expectsFinal && !blockers.hasFinal) {
      businessStatus = 'failed';
      failureKind = 'final_artifact_missing';
      conflicts.push(conflict('JOB_FINAL_ARTIFACT_MISSING', 'error', '任务记录为成功，但最终成片文件不存在', { job: job?.id }));
    } else if (review.techStatus === 'fail') {
      businessStatus = 'failed';
      failureKind = 'technical_review_failed';
      conflicts.push(conflict('JOB_STATUS_REVIEW_CONFLICT', 'error', '任务记录为成功，但技术评审未通过', { job: job?.id }));
    } else if (review.artStatus === 'fail') {
      businessStatus = 'failed';
      failureKind = 'art_review_failed';
      conflicts.push(conflict('JOB_STATUS_ART_CONFLICT', 'error', '任务记录为成功，但艺术评审失败；人工通过不得覆盖', { job: job?.id }));
    } else if (review.humanStatus === 'approved' && review.releaseEligible) {
      businessStatus = 'approved';
    } else if (review.humanStatus === 'approved') {
      businessStatus = 'needs_review';
      failureKind = 'review_not_releasable';
      conflicts.push(conflict('JOB_APPROVED_NOT_RELEASABLE', 'error', '人工已通过，但发布门禁未全部满足，任务仍不可发布', { job: job?.id, blockers: review.releaseBlockers ?? [] }));
    } else if (review.humanStatus === 'rejected') {
      businessStatus = 'rejected';
      failureKind = 'human_rejected';
    } else if (review.recorded) {
      businessStatus = 'needs_review';
    } else {
      businessStatus = 'done';
      conflicts.push(conflict('JOB_REVIEW_MISSING', 'warn', '任务已完成，但没有任何技术/人工评审记录', { job: job?.id }));
    }
  } else {
    businessStatus = 'failed';
    failureKind = 'unknown_status';
    conflicts.push(conflict('JOB_STATUS_UNKNOWN', 'error', '任务状态不在已知集合内', { job: job?.id, status }));
  }

  return { businessStatus, technicalStatus: status, failureKind, resumeFrom, review, conflicts: [...(review.conflicts ?? []), ...conflicts], succeededStages: blockers.succeeded };
}

/** 创作版本（= 方案版本）状态。 */
export function versionStatusView(plan, jobs = [], options = {}) {
  const planStatus = String(plan?.status ?? 'draft');
  let status = 'plan_review';
  if (planStatus === 'revised') status = 'rework';
  else if (planStatus === 'approved') status = 'approved';

  if (planStatus === 'approved' && jobs.length) {
    const views = jobs.map(job => job.businessStatus ?? job.status);
    if (views.some(value => ['queued', 'running'].includes(value))) status = 'producing';
    else if (views.some(value => value === 'needs_review')) status = 'needs_review';
    else if (views.some(value => value === 'approved')) status = 'approved_release';
    else if (views.some(value => value === 'rejected')) status = 'rejected';
    else if (views.some(value => value === 'cancelled')) status = 'cancelled';
    else if (views.some(value => ['failed', 'partial'].includes(value))) status = 'partial';
    else if (views.some(value => value === 'done')) status = 'needs_review';
  }
  return { status, planStatus, jobCount: jobs.length, jobs: jobs.map(job => job.id ?? job.jobId) };
}

/** 项目状态：只按 active version 聚合；历史版本告警单独保留，不决定当前主状态。 */
export function projectStatusView(project, data = {}) {
  const scripts = data.scripts ?? [];
  const plans = data.plans ?? [];
  const jobs = data.jobs ?? [];
  const latest = plans.slice().sort((a, b) =>
    Number(b.versionNo ?? 0) - Number(a.versionNo ?? 0) || String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))[0] ?? null;
  const requested = project?.activeVersionId ?? null;
  const explicit = requested ? plans.find(plan => plan.id === requested) ?? null : null;
  const active = explicit ?? latest;
  const activeVersionSource = explicit ? 'project.activeVersionId' : (latest ? 'latest_version_fallback' : 'none');
  const versionIdOf = job => job.versionId ?? job.input?.planVersionId ?? null;
  const activeJobs = active ? jobs.filter(job => versionIdOf(job) === active.id) : [];
  const historyJobs = active ? jobs.filter(job => versionIdOf(job) !== active.id) : jobs;
  const statuses = activeJobs.map(job => job.businessStatus ?? job.status);
  const historyStatuses = historyJobs.map(job => job.businessStatus ?? job.status);
  const alerts = [];
  const historyAlerts = [];
  if (statuses.some(value => ['failed', 'partial'].includes(value))) alerts.push({ kind: 'job_failed_or_partial' });
  if (statuses.some(value => value === 'rejected')) alerts.push({ kind: 'human_rejected' });
  if (statuses.some(value => value === 'cancelled')) alerts.push({ kind: 'job_cancelled' });
  if (historyStatuses.some(value => ['failed', 'partial'].includes(value))) historyAlerts.push({ kind: 'historical_job_failed_or_partial' });
  if (historyStatuses.some(value => value === 'rejected')) historyAlerts.push({ kind: 'historical_human_rejected' });
  if (historyStatuses.some(value => value === 'cancelled')) historyAlerts.push({ kind: 'historical_job_cancelled' });

  const base = {
    activeVersionId: active?.id ?? null,
    latestVersionId: latest?.id ?? null,
    activeVersionSource,
    activeVersionNo: active?.versionNo ?? null,
    activeJobId: activeJobs.slice().sort((a, b) => String(b.created ?? '').localeCompare(String(a.created ?? '')))[0]?.jobId ?? null,
    activeJobIds: activeJobs.map(job => job.jobId ?? job.id).filter(Boolean),
    historyVersionCount: new Set(historyJobs.map(versionIdOf).filter(Boolean)).size,
    historyJobCount: historyJobs.length,
    historyAlerts,
    releasableArtifacts: data.releasableArtifacts ?? [],
  };
  if (project?.archived) return { ...base, status: 'archived', alerts: [], nextAction: 'unarchive' };
  if (!scripts.length) return { ...base, status: 'empty', alerts: [], nextAction: 'create_script' };
  if (!plans.length) {
    const directing = data.directorTasks?.some(task => ['running', 'queued', 'awaiting_review'].includes(task.state));
    return { ...base, status: directing ? 'directing' : 'scripted', alerts: [], nextAction: directing ? 'wait_or_open_task' : 'submit_director' };
  }

  if (statuses.some(value => value === 'running' || value === 'queued')) {
    return { ...base, status: 'producing', alerts, nextAction: 'watch_job' };
  }
  if (statuses.some(value => value === 'needs_review')) {
    return { ...base, status: 'needs_review', alerts, nextAction: 'open_review' };
  }
  if (statuses.some(value => value === 'approved')) {
    return { ...base, status: 'approved_release', alerts, nextAction: 'release' };
  }
  if (alerts.length) return { ...base, status: 'attention', alerts, nextAction: 'handle_task' };
  if (active?.status === 'approved') return { ...base, status: 'approved', alerts, nextAction: 'start_production' };
  if (active?.status === 'revised') return { ...base, status: 'plan_review', alerts, nextAction: 'revise_plan' };
  return { ...base, status: 'plan_review', alerts, nextAction: 'confirm_plan' };
}

/** 镜头投影：优先支持新版 director-plan/1（plan + binding + timeline），兼容旧版 DSL timeline。 */
export function shotView(plan) {
  if (isDirectorPlanRecord(plan)) {
    return shotsFromDirectorPlan(plan).map(shot => ({
      shotId: shot.shotId,
      index: shot.index,
      scene: shot.scene,
      startFrame: shot.startFrame,
      endFrame: shot.endFrame,
      durationFrames: shot.durationFrames,
      durationSeconds: shot.durationSeconds,
      intent: shot.description || shot.action || null,
      eventCount: Array.isArray(shot.events) ? shot.events.length : 0,
      binding: 'derived-from-director-plan',
      productionArtifacts: [],
      note: '来自已保存的 director-plan/1 与 plan-binding/1。',
    }));
  }
  const timeline = Array.isArray(plan?.dsl?.timeline) ? plan.dsl.timeline : [];
  const fps = Number(plan?.dsl?.project?.fps ?? 30);
  return timeline.map((entry, index) => {
    const start = Number.isFinite(Number(entry?.start)) ? Number(entry.start) : null;
    const end = Number.isFinite(Number(entry?.end)) ? Number(entry.end) : null;
    const frames = start !== null && end !== null ? Math.max(0, end - start) : null;
    return {
      shotId: String(entry?.id ?? `shot-${String(index + 1).padStart(2, '0')}`),
      index,
      scene: entry?.scene ?? null,
      startFrame: start,
      endFrame: end,
      durationFrames: frames,
      durationSeconds: frames === null ? null : Number((frames / (fps || 30)).toFixed(3)),
      intent: entry?.intent ?? null,
      eventCount: Array.isArray(entry?.events) ? entry.events.length : 0,
      binding: 'derived-from-dsl',
      productionArtifacts: [],
      note: '镜头级产物与返工上下文属于 P3，当前不伪造。',
    };
  });
}

export function conflict(code, severity, message, refs = {}) {
  return { code, severity, message, refs };
}

/**
 * 任务级冲突扫描（不依赖服务）：
 * - 业务关联缺失/错配
 * - 阶段顺序异常
 * - 成功但无产物/无评审
 * - 阶段无 attempt（老数据无法区分重试）
 */
export function jobConflicts(job, ctx = {}) {
  const conflicts = [];
  const input = job?.input ?? {};
  const projectIds = ctx.projectIds ?? null;
  const plan = ctx.plan ?? null;
  const script = ctx.script ?? null;

  if (!input.projectId) {
    conflicts.push(conflict('JOB_PROJECT_UNLINKED', 'warn', '历史任务没有 projectId，只能标记 unlinked，不得挂到任何项目', { job: job?.id }));
  } else if (projectIds && !projectIds.has(input.projectId)) {
    conflicts.push(conflict('JOB_PROJECT_UNKNOWN', 'error', '任务引用的项目不存在', { job: job?.id, projectId: input.projectId }));
  }
  if (input.scriptVersionId && !script) {
    conflicts.push(conflict('JOB_SCRIPT_UNKNOWN', 'error', '任务引用的剧本版本不存在', { job: job?.id, scriptVersionId: input.scriptVersionId }));
  }
  if (script && input.projectId && script.projectId !== input.projectId) {
    conflicts.push(conflict('JOB_SCRIPT_PROJECT_MISMATCH', 'error', '剧本版本属于另一个项目', { job: job?.id, projectId: input.projectId, scriptProjectId: script.projectId }));
  }
  if (input.planVersionId && !plan) {
    conflicts.push(conflict('JOB_PLAN_UNKNOWN', 'error', '任务引用的方案版本不存在', { job: job?.id, planVersionId: input.planVersionId }));
  }
  if (plan && input.projectId && plan.projectId !== input.projectId) {
    conflicts.push(conflict('JOB_PLAN_PROJECT_MISMATCH', 'error', '方案版本属于另一个项目', { job: job?.id, projectId: input.projectId, planProjectId: plan.projectId }));
  }
  if (plan && input.directorTaskId && plan.directorTaskId && input.directorTaskId !== plan.directorTaskId) {
    conflicts.push(conflict('JOB_DIRECTOR_TASK_MISMATCH', 'error', '任务与方案引用了不同的导演任务', { job: job?.id, jobTask: input.directorTaskId, planTask: plan.directorTaskId }));
  }
  if (!input.planVersionId && input.mode !== 'pilot' && ['succeeded'].includes(job?.status)) {
    conflicts.push(conflict('JOB_PLAN_UNLINKED', 'warn', '任务已完成但没有方案版本，无法归入创作版本', { job: job?.id }));
  }

  const present = Object.keys(job?.stages ?? {});
  const firstBad = present.findIndex(name => !['succeeded', 'skipped'].includes(job.stages[name]?.status));
  if (firstBad >= 0) {
    const later = present.slice(firstBad + 1).filter(name => job.stages[name]?.status === 'succeeded');
    if (later.length) {
      conflicts.push(conflict('JOB_STAGE_ORDER_ANOMALY', 'error', '失败/中断阶段之后仍有阶段被标记成功', { job: job?.id, blockedAt: present[firstBad], laterSucceeded: later }));
    }
  }
  const missingAttempts = Object.values(job?.stages ?? {}).filter(stage => stage && typeof stage === 'object' && !Number.isInteger(stage.attempt));
  if (missingAttempts.length) {
    conflicts.push(conflict('JOB_STAGE_ATTEMPT_MISSING', 'info', '历史阶段没有 attempt，无法区分重复执行', { job: job?.id, stages: missingAttempts.length }));
  }
  if (!Number.isInteger(job?.rev)) {
    conflicts.push(conflict('JOB_REV_MISSING', 'info', '历史任务没有版本号 rev，首次写入时增量补齐', { job: job?.id }));
  }
  return conflicts;
}

/** 方案（创作版本）级冲突扫描。 */
export function planConflicts(plan, ctx = {}) {
  const conflicts = [];
  if (plan?.productionId && !(ctx.jobIds ?? new Set()).has(plan.productionId)) {
    conflicts.push(conflict('PLAN_PRODUCTION_ID_NOT_JOB', 'warn',
      'plan.productionId 不是 studio jobId（历史字段混用），不得作为任务关联', { planId: plan.id, productionId: plan.productionId }));
  }
  if (plan?.jobId && !(ctx.jobIds ?? new Set()).has(plan.jobId)) {
    conflicts.push(conflict('PLAN_JOB_ID_UNKNOWN', 'error', '方案引用的 jobId 不存在', { planId: plan.id, jobId: plan.jobId }));
  }
  const linkedJob = plan?.jobId ? (ctx.jobs ?? []).find(job => job.id === plan.jobId) ?? null : null;
  if (linkedJob) {
    const input = linkedJob.input ?? {};
    if (!input.projectId) {
      conflicts.push(conflict('PLAN_JOB_UNLINKED', 'error', '方案关联了没有 projectId 的历史孤立任务，只读报冲突，不回写', { planId: plan.id, jobId: plan.jobId }));
    } else if (plan.projectId && input.projectId !== plan.projectId) {
      conflicts.push(conflict('PLAN_JOB_PROJECT_MISMATCH', 'error', '方案关联的任务属于另一个项目', { planId: plan.id, jobId: plan.jobId, planProjectId: plan.projectId, jobProjectId: input.projectId }));
    }
    if (input.planVersionId && input.planVersionId !== plan.id) {
      conflicts.push(conflict('PLAN_JOB_VERSION_MISMATCH', 'error', '方案关联的任务引用了另一个方案版本', { planId: plan.id, jobId: plan.jobId, jobPlanId: input.planVersionId }));
    }
    if (input.scriptVersionId && plan.scriptVersionId && input.scriptVersionId !== plan.scriptVersionId) {
      conflicts.push(conflict('PLAN_JOB_SCRIPT_MISMATCH', 'error', '方案与关联任务引用了不同剧本版本', { planId: plan.id, jobId: plan.jobId, planScriptVersionId: plan.scriptVersionId, jobScriptVersionId: input.scriptVersionId }));
    }
    if (input.directorTaskId && plan.directorTaskId && input.directorTaskId !== plan.directorTaskId) {
      conflicts.push(conflict('PLAN_JOB_DIRECTOR_MISMATCH', 'error', '方案与关联任务引用了不同导演任务', { planId: plan.id, jobId: plan.jobId, planDirectorTaskId: plan.directorTaskId, jobDirectorTaskId: input.directorTaskId }));
    }
  }
  if (plan?.parentId && !(ctx.planIds ?? new Set()).has(plan.parentId)) {
    conflicts.push(conflict('PLAN_PARENT_MISSING', 'error', '方案声明的父版本不存在', { planId: plan.id, parentId: plan.parentId }));
  }
  const siblings = (ctx.siblingPlans ?? []).filter(item => item.projectId === plan?.projectId);
  if (!plan?.parentId && siblings.length > 1 && Number(plan?.versionNo) > 1) {
    conflicts.push(conflict('PLAN_VERSION_PARENT_GAP', 'warn', '同一项目存在多个版本，但该版本没有父版本，版本树无法闭合', { planId: plan.id, versionNo: plan.versionNo, siblings: siblings.length }));
  }
  if (isDirectorPlanRecord(plan)) {
    const shots = plan?.timeline?.shots;
    if (!Array.isArray(shots) || !shots.length) {
      conflicts.push(conflict('PLAN_TIMELINE_INVALID', 'error', 'director-plan/1 方案缺少可用的 timeline.shots', { planId: plan.id }));
    }
    if (!plan?.planSha256) {
      conflicts.push(conflict('PLAN_HASH_MISSING', 'info', 'director-plan/1 方案缺少 planSha256，无法校验方案未被改写', { planId: plan.id }));
    }
    if (plan?.validation?.status === 'blocked') {
      conflicts.push(conflict('PLAN_VALIDATION_BLOCKED', 'error', '导演方案校验状态为 blocked，需修复后才能投入生产', { planId: plan.id }));
    }
  } else {
    const timeline = plan?.dsl?.timeline;
    if (!Array.isArray(timeline) || !timeline.length) {
      conflicts.push(conflict('PLAN_DSL_INVALID', 'error', '方案没有可用的 DSL timeline，无法派生镜头', { planId: plan.id }));
    }
    const dslSha = plan?.dslSha256;
    if (!dslSha) conflicts.push(conflict('PLAN_DSL_HASH_MISSING', 'info', '历史方案没有 DSL 哈希，无法校验方案未被改写', { planId: plan.id }));
  }
  return conflicts;
}
