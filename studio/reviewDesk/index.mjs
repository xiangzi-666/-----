// 审片台业务：待审队列、时间点批注、镜头意见、通过/驳回（Ops W5 权威）、
// 镜头级返工子版本、父子版本对比、审核后手动导出。
//
// 边界：
// - 人工结论只写 Ops W5 confirm；本模块只读镜像，不写第二套审核库。
// - 返工只生成子方案（plan_versions.parentId），父方案/父成片不改写。
// - 导出必须同时满足：W5 已批准 + 技术通过 + 当前成片 SHA 与审核时一致。
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { getRecord, listRecords, appendEvent } from '../db.mjs';
import { planShotRework, planDirectorShotRework, canonical, sha256, shotHashes, validateTimeline } from './reworkPlan.mjs';
import { createOps } from './ops.mjs';
import { directorApi, directorTask, directorResult } from '../directorClient.mjs';
import { isDirectorPlanRecord, shotsFromDirectorPlan } from '../planSupport.mjs';

const SCHEMA = 'studio.review-desk/1';
const CATEGORIES = new Set(['story', 'visual', 'audio', 'subtitle', 'pace', 'technical', 'other']);
const SEVERITIES = new Set(['blocker', 'major', 'minor', 'info']);
const TECH_LABEL = { pass: '已通过', fail: '明确失败', not_run: '未执行', unknown: '无法判断' };
const ART_LABEL = { pass: '已通过', fail: '明确失败', pending: '未完成', blocked: '已阻断（未执行多模态）', unknown: '无法判断' };

function fail(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function now() { return new Date().toISOString(); }
function isUuid(value) { return typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value); }

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
}

function clip(text, limit) { return String(text ?? '').slice(0, limit); }

function shotList(planOrDsl) {
  if (!planOrDsl) return [];
  if (isDirectorPlanRecord(planOrDsl)) {
    return shotsFromDirectorPlan(planOrDsl).map(shot => ({
      id: shot.id, index: shot.index, scene: shot.scene ?? null, intent: shot.intent ?? null,
      description: shot.description ?? '', action: shot.action ?? '', shotSize: shot.shotSize ?? 'medium',
      startFrame: shot.startFrame, endFrame: shot.endFrame, durationFrames: shot.durationFrames,
      timeStart: shot.startSeconds, timeEnd: shot.endSeconds,
      camera: shot.camera ?? [], events: shot.events ?? [],
      contentHash: sha256({
        id: shot.id, scene: shot.scene, durationFrames: shot.durationFrames,
        camera: (shot.camera ?? []).map(({ start, ...rest }) => rest),
        events: (shot.events ?? []).map(({ start_frame, startFrame, ...rest }) => rest),
      }),
    }));
  }
  const dsl = planOrDsl.dsl ?? planOrDsl;
  return (dsl?.timeline ?? []).map((shot, index) => {
    const fps = dsl?.project?.fps ?? 30;
    return {
      id: shot.id, index, scene: shot.scene ?? null, intent: shot.intent ?? null,
      startFrame: shot.start, endFrame: shot.end, durationFrames: shot.end - shot.start,
      timeStart: Number((shot.start / fps).toFixed(3)), timeEnd: Number((shot.end / fps).toFixed(3)),
      camera: shot.camera ?? [], events: shot.events ?? [],
      contentHash: sha256((() => { const copy = JSON.parse(JSON.stringify(shot)); delete copy.start; delete copy.end;
        for (const cue of copy.camera ?? []) delete cue.start; for (const event of copy.events ?? []) delete event.start; return copy; })()),
    };
  });
}

function technicalSummary(job, plan, files, review) {
  const quality = files.quality?.result ?? files.quality ?? null;
  const l1 = files.l1 ?? null;
  const productionReview = files.review ?? null;
  const stage = job.stages?.quality ?? null;
  const checks = Array.isArray(quality?.checks) ? quality.checks.map(check => ({
    id: check.name ?? check.id ?? null, status: check.status ?? 'unknown', detail: check.detail ?? '',
    metrics: check.metrics ?? null,
  })) : [];
  const issues = (l1?.technical?.checks ?? []).map(issue => ({
    id: issue.id ?? null, severity: issue.severity ?? 'info', category: issue.category ?? null,
    basis: issue.basis ?? issue.evidence?.rule ?? null, description: issue.description ?? '',
    shotId: issue.location?.shot_id ?? null,
    timeStart: issue.location?.time_start_ms != null ? Number((issue.location.time_start_ms / 1000).toFixed(3)) : null,
    timeEnd: issue.location?.time_end_ms != null ? Number((issue.location.time_end_ms / 1000).toFixed(3)) : null,
    frameStart: issue.location?.frame_start ?? null, frameEnd: issue.location?.frame_end ?? null,
    suggestion: issue.suggestion ?? null, source: 'review-l1',
  }));
  const hardFail = productionReview?.hard_fail ?? null;
  let status = 'not_run';
  let authority = 'none';
  if (typeof review?.technicalPass === 'boolean' || typeof job.review?.technical_pass === 'boolean') {
    const value = typeof job.review?.technical_pass === 'boolean' ? job.review.technical_pass : review.technicalPass;
    status = value ? 'pass' : 'fail';
    authority = 'studio.job.review';
  }
  if (l1?.verdict?.technical_pass === false) { status = 'fail'; authority = 'review-l1.verdict'; }
  else if (l1?.verdict?.technical_pass === true && status === 'not_run') { status = 'unknown'; authority = 'review-l1.verdict'; }
  if (quality?.status) {
    if (quality.status === 'fail') { status = 'fail'; authority = 'quality.json'; }
    else if (quality.status === 'pass' && status !== 'fail') { status = 'pass'; authority = 'quality.json'; }
    else if (quality.status === 'skipped' || quality.status === 'unknown') { status = status === 'fail' ? 'fail' : 'unknown'; authority = 'quality.json'; }
  }
  if (stage?.status === 'failed' && status === 'not_run') { status = 'fail'; authority = 'studio.job.stage'; }
  if (stage?.status === 'succeeded' && status === 'not_run') { status = 'unknown'; authority = 'studio.job.stage'; }
  if (status === 'pass' && !checks.length && !quality && !l1 && !productionReview) {
    status = 'unknown'; authority = 'none';
  }
  const semantic = job.review?.semantic ?? productionReview?.semantic?.status ?? null;
  const executed = status === 'pass' || status === 'fail';
  return {
    status, label: TECH_LABEL[status], authority,
    executed, executedAt: job.stages?.quality?.ended ?? null,
    summary: productionReview?.verdict?.summary ?? productionReview?.summary ?? quality?.notes?.join?.('；') ?? null,
    verdict: productionReview?.verdict ?? null,
    checks, issues,
    hardFail: hardFail ? {
      failed: hardFail.failed === true || (hardFail.blockers?.length ?? 0) > 0,
      count: hardFail.count ?? null, items: hardFail.items ?? hardFail.blockers ?? [],
    } : null,
    semantic: {
      status: semantic, countsAsMultimodal: semantic === 'scored',
      label: semantic === 'scored' ? '已执行（多模态）' : semantic === 'text_only' ? '仅文本辅助，不计入多模态通过'
        : semantic === 'blocked' ? '未执行（模型未配置或不可达）' : semantic === 'skipped' ? '未执行' : '未执行',
    },
    notes: [
      status === 'not_run' ? '技术检查未执行：没有质量报告，不能视为通过。' : null,
      status === 'unknown' ? '质量报告存在但无法得出明确结论：不能视为通过。' : null,
      status === 'fail' ? '技术检查明确失败：人工不能标记通过。' : null,
      semantic && semantic !== 'scored' ? '多模态艺术评审未形成有效分数，只作为阻断/提示，不冒充通过。' : null,
    ].filter(Boolean),
    stage: stage ? { status: stage.status, error: stage.error ?? null, attempt: stage.attempt ?? null } : null,
    files: { quality: Boolean(files.quality), l1: Boolean(files.l1), productionReview: Boolean(files.review) },
  };
}

export function createReviewDesk({ db, runtime, project, state, readJob, commitJob, startJob, projectApi }) {
  const ops = createOps({ project, runtime });
  const shaCache = new Map();

  async function artifactSha(path, statInfo) {
    const key = `${path}:${statInfo.size}:${statInfo.mtimeMs}`;
    if (shaCache.has(key)) return shaCache.get(key);
    const hash = createHash('sha256');
    await new Promise((resolvePromise, reject) => {
      const stream = createReadStream(path);
      stream.on('data', chunk => hash.update(chunk));
      stream.on('error', reject);
      stream.on('end', resolvePromise);
    });
    const value = hash.digest('hex');
    shaCache.set(key, value);
    return value;
  }

  async function finalArtifact(job) {
    const path = join(runtime, 'video', 'videos', `${job.id}.mp4`);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return null;
    const sha256Value = await artifactSha(path, info);
    return {
      kind: 'final_video', path: `video/videos/${job.id}.mp4`, absolutePath: path,
      sha256: sha256Value, bytes: info.size, mtime: info.mtime.toISOString(),
      capturedAt: job.finalArtifact?.capturedAt ?? null,
      recordedSha256: job.finalArtifact?.sha256 ?? null,
      batch: job.batch ?? 1,
      url: `/api/jobs/${job.id}/files/final.mp4`,
    };
  }

  function annotations(job) {
    return Array.isArray(job.reviewDesk?.annotations) ? job.reviewDesk.annotations : [];
  }

  function decisions(job) {
    return Array.isArray(job.reviewDesk?.decisions) ? job.reviewDesk.decisions : [];
  }

  function exportsOf(job) {
    return Array.isArray(job.reviewDesk?.exports) ? job.reviewDesk.exports : [];
  }

  function isStale(entry, finalArtifactValue, job) {
    return !entry?.artifact || !finalArtifactValue ||
      entry.artifact.sha256 !== finalArtifactValue.sha256 || Number(entry.artifact.batch) !== Number(job.batch ?? 1);
  }

  async function jobContext(jobId) {
    const job = readJob(jobId);
    if (!job) throw fail(404, '任务不存在');
    const plan = job.input?.planVersionId ? getRecord(db, 'plan_versions', job.input.planVersionId) : null;
    const projectRecord = job.input?.projectId ? getRecord(db, 'projects', job.input.projectId) : null;
    return { job, plan, project: projectRecord };
  }

  function ensureProject(job, projectId) {
    if (projectId && job.input?.projectId && job.input.projectId !== projectId) {
      throw fail(403, '任务不属于当前项目', 'PROJECT_ISOLATION');
    }
  }

  async function desk(jobId) {
    const { job, plan, project: projectRecord } = await jobContext(jobId);
    const view = await state.jobView(jobId);
    const finalValue = await finalArtifact(job);
    const folder = join(runtime, 'jobs', jobId);
    const [quality, l1, productionReview] = await Promise.all([
      readJson(join(folder, 'quality.json')),
      readJson(join(folder, 'review-l1.json')),
      readJson(join(folder, 'quality-review.json')),
    ]);
    const review = view.state.review ?? {};
    const technical = technicalSummary(job, plan, { quality, l1, review: productionReview }, review);
    const versions = plan ? listRecords(db, 'plan_versions').filter(item => item.projectId === plan.projectId) : [];
    const children = plan ? versions.filter(item => item.parentId === plan.id).sort((a, b) => a.versionNo - b.versionNo) : [];
    const parent = plan?.parentId ? getRecord(db, 'plan_versions', plan.parentId) : null;
    const annotationsList = annotations(job).map(item => ({ ...item, stale: isStale(item, finalValue, job), resolved: Boolean(item.resolved) }));
    const decisionsList = decisions(job).map(item => ({ ...item, stale: isStale(item, finalValue, job) }));
    const exportsList = exportsOf(job).map(item => ({ ...item, stale: item.artifact?.sha256 !== finalValue?.sha256 }));
    const shots = plan ? shotList(plan) : [];
    const shotRework = plan?.rework ?? null;
    for (const shot of shots) {
      const items = annotationsList.filter(item => item.shotId === shot.id && !item.stale);
      shot.annotationCount = items.length;
      shot.blockerCount = items.filter(item => item.severity === 'blocker' && !item.resolved).length;
      shot.reworkRole = shotRework?.targetShotId === shot.id ? 'target'
        : shotRework && shot.index > (shots.find(item => item.id === shotRework.targetShotId)?.index ?? -1) ? 'shifted' : null;
    }
    const opsTasks = (await ops.allTasks()).filter(task => task.input?.job_id === job.id).slice(0, 20);
    const humanTask = opsTasks.find(task => task.id === review.humanEvidence?.taskId) ?? null;
    const humanBound = review.humanEvidence?.bound === true && Boolean(humanTask);
    const human = {
      status: review.humanStatus ?? 'pending',
      authority: review.humanAuthority ?? 'none',
      // 只有严格绑定当前任务、且 Ops 任务确实属于当前 job 时才展示 taskId/结论时间。
      // 同方案其他任务的 W5 只能作为冲突证据，不能出现在本任务的“人工终审”卡里。
      taskId: humanBound ? humanTask.id : null,
      bound: humanBound,
      decidedAt: humanBound ? (review.humanEvidence?.decidedAt ?? review.humanAt ?? null) : null,
      by: humanBound ? (humanTask?.confirm?.by ?? null) : null,
      notes: humanBound ? (review.humanNotes ?? null) : null,
      artifact: humanBound ? (review.humanEvidence?.artifact ?? null) : null,
      conflicts: (view.conflicts ?? []).filter(item => String(item.code ?? '').startsWith('REVIEW_HUMAN')),
    };
    const blockers = [
      ...(Array.isArray(review.releaseBlockers) ? review.releaseBlockers : []),
      ...(technical.status === 'pass' ? [] : ['技术检查未明确通过']),
      ...(review.artStatus === 'fail' ? ['艺术评审明确失败'] : []),
    ].filter(Boolean);
    return {
      schema: SCHEMA,
      generatedAt: now(),
      job: {
        id: job.id, status: job.status, businessStatus: view.state.job,
        batch: job.batch ?? 1, created: job.created, updated: job.updated,
        error: job.error ?? null, errorCode: job.errorCode ?? null,
        mode: job.input?.mode ?? null, execution: job.execution ?? null,
      },
      refs: {
        projectId: job.input?.projectId ?? null, projectName: projectRecord?.name ?? null,
        scriptVersionId: job.input?.scriptVersionId ?? null,
        versionId: plan?.id ?? null, versionNo: plan?.versionNo ?? null, versionLabel: plan ? `v${plan.versionNo}` : null,
        directorTaskId: job.input?.directorTaskId ?? null,
      },
      artifact: finalValue ? {
        ...finalValue, batch: job.batch ?? 1,
        reviewSha256: human.artifact?.sha256 ?? null,
        matchesReview: human.artifact?.sha256 ? human.artifact.sha256 === finalValue.sha256 : null,
      } : null,
      technical,
      artistic: {
        status: review.artStatus ?? 'unknown', label: ART_LABEL[review.artStatus] ?? '无法判断',
        authority: review.artAuthority ?? 'none',
        summary: review.artStatus === 'blocked' ? technical.semantic.label : (review.verdict ?? null),
        semantic: technical.semantic,
      },
      human,
      release: {
        eligible: review.releaseEligible === true && technical.status === 'pass' && review.artStatus !== 'fail',
        studioEligible: review.releaseEligible === true,
        blockers: [...new Set(blockers)],
        exportAllowed: review.releaseEligible === true && technical.status === 'pass' && review.artStatus !== 'fail',
        publishAllowed: false,
        publishReason: '本地人工创作模式不自动取得抖音发布资格',
        automaticPublication: false,
        manualExport: true,
        note: '发布未启用自动执行；批准后仅允许手动导出，且导出文件必须与审核 SHA 一致。',
      },
      plan: plan ? {
        id: plan.id, versionNo: plan.versionNo, status: plan.status, parentId: plan.parentId ?? null,
        dslSha256: plan.dslSha256 ?? null, title: plan.plan?.title ?? null,
        rework: plan.rework ?? null,
      } : null,
      parentVersion: parent ? { id: parent.id, versionNo: parent.versionNo, status: parent.status } : null,
      childVersions: children.map(item => ({ id: item.id, versionNo: item.versionNo, status: item.status, targetShotId: item.rework?.targetShotId ?? null })),
      shots,
      annotations: annotationsList,
      decisions: decisionsList,
      exports: exportsList,
      ops: {
        base: ops.bases[0] ?? null,
        tasks: opsTasks.map(task => ({ id: task.id, status: task.status, decision: task.confirm?.decision ?? null, decidedAt: task.confirm?.decided_at ?? null,
          artifactSha256: task.input?.artifact_sha256 ?? null, batch: task.input?.job_batch ?? null })),
      },
      capabilities: {
        annotation: true, decisions: ['approved', 'rejected'], rework: ['durationFrames', 'move', 'pacing', 'camera', 'propState', 'action', 'assetReplace', 'lines', 'subtitlePolicy', 'pause'],
        renderScope: 'full-film', voiceReuse: 'per-line', manualExport: true, autoPublish: false,
        notes: [
          '镜头返工只生成子方案，父方案与父成片保留。',
          'Engine 只支持整片渲染；未受影响镜头的“内容哈希”保持不变，但不产生单镜头视频文件。',
          '多模态艺术评审未执行时，release 允许人工导出，但界面必须显示“未执行”，不能显示为通过。',
        ],
      },
    };
  }

  async function annotate(jobId, input = {}) {
    const { job } = await jobContext(jobId);
    const text = clip(input.text, 1000).trim();
    if (!text) throw fail(400, '批注不能为空', 'ANNOTATION_EMPTY');
    const category = CATEGORIES.has(input.category) ? input.category : 'other';
    const severity = SEVERITIES.has(input.severity) ? input.severity : 'info';
    const finalValue = await finalArtifact(job);
    if (!finalValue) throw fail(409, '没有真实成片，不能进入审片批注', 'NO_FINAL_ARTIFACT');
    const plan = job.input?.planVersionId ? getRecord(db, 'plan_versions', job.input.planVersionId) : null;
    const fps = plan?.dsl?.project?.fps ?? 30;
    const frames = plan?.dsl?.timeline?.at(-1)?.end ?? null;
    let frame = Number.isInteger(input.frame) ? input.frame : null;
    let timeSeconds = Number.isFinite(Number(input.timeSeconds)) ? Number(input.timeSeconds) : null;
    if (frame === null && timeSeconds !== null) frame = Math.round(timeSeconds * fps);
    if (timeSeconds === null && frame !== null) timeSeconds = frame / fps;
    if (frame === null && input.shotId) {
      const shot = plan?.dsl?.timeline?.find(item => item.id === input.shotId);
      if (!shot) throw fail(400, '镜头不属于当前方案', 'SHOT_NOT_FOUND');
      frame = shot.start; timeSeconds = shot.start / fps;
    }
    if (frame === null) throw fail(400, '请给出时间点（秒/帧）或镜头', 'ANNOTATION_TIME_REQUIRED');
    if (frame < 0 || (frames !== null && frame >= frames)) throw fail(400, '批注时间超出成片范围');
    const shotId = input.shotId && plan?.dsl?.timeline?.some(item => item.id === input.shotId) ? input.shotId
      : plan?.dsl?.timeline?.find(shot => frame >= shot.start && frame < shot.end)?.id ?? null;
    const record = {
      id: randomUUID(), text, category, severity, timeSeconds: Number(timeSeconds.toFixed(3)),
      frame, shotId, author: clip(input.author ?? 'human.reviewer', 100), createdAt: now(),
      resolved: false,
      artifact: { sha256: finalValue.sha256, bytes: finalValue.bytes, batch: job.batch ?? 1, jobId, planVersionId: plan?.id ?? null },
    };
    let saved = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const fresh = readJob(jobId);
      fresh.reviewDesk = fresh.reviewDesk && typeof fresh.reviewDesk === 'object' ? fresh.reviewDesk : {};
      fresh.reviewDesk.annotations = [...(fresh.reviewDesk.annotations ?? []), record].slice(-500);
      try {
        commitJob(fresh, fresh.rev, [{
          type: 'review.annotation.added', projectId: fresh.input?.projectId ?? null,
          planId: fresh.input?.planVersionId ?? null, versionId: fresh.input?.planVersionId ?? null, jobId,
          status: fresh.status, actor: record.author,
          detail: { annotationId: record.id, category, severity, shotId, frame, artifactSha256: record.artifact.sha256 },
        }]);
        saved = record;
        break;
      } catch (error) {
        if (error.code !== 'STATE_CONFLICT') throw error;
      }
    }
    if (!saved) throw fail(409, '批注写入冲突，请重试', 'STATE_CONFLICT');
    return { annotation: saved, desk: await desk(jobId) };
  }

  async function resolveAnnotation(jobId, annotationId, input = {}) {
    let result = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const fresh = readJob(jobId);
      if (!fresh) throw fail(404, '任务不存在');
      const items = fresh.reviewDesk?.annotations ?? [];
      const index = items.findIndex(item => item.id === annotationId);
      if (index < 0) throw fail(404, '批注不存在');
      const next = { ...items[index], resolved: input.resolved !== false, resolvedAt: now(), resolvedBy: clip(input.author ?? 'human.reviewer', 100), resolution: clip(input.note ?? '', 500) };
      fresh.reviewDesk.annotations = [...items.slice(0, index), next, ...items.slice(index + 1)];
      try {
        commitJob(fresh, fresh.rev, [{
          type: 'review.annotation.resolved', projectId: fresh.input?.projectId ?? null, jobId,
          planId: fresh.input?.planVersionId ?? null, versionId: fresh.input?.planVersionId ?? null,
          status: fresh.status, actor: next.resolvedBy, detail: { annotationId, resolved: next.resolved },
        }]);
        result = next;
        break;
      } catch (error) {
        if (error.code !== 'STATE_CONFLICT') throw error;
      }
    }
    if (!result) throw fail(409, '批注状态写入冲突，请重试', 'STATE_CONFLICT');
    return { annotation: result, desk: await desk(jobId) };
  }

  async function decide(jobId, input = {}) {
    const decision = input.decision;
    if (!['approved', 'rejected'].includes(decision)) throw fail(400, 'decision 只能是 approved / rejected');
    const { job, plan } = await jobContext(jobId);
    const finalValue = await finalArtifact(job);
    if (!finalValue) throw fail(409, '没有真实成片，不能记录人工审核结论', 'NO_FINAL_ARTIFACT');
    const view = await state.jobView(jobId);
    const review = view.state.review ?? {};
    const folder = join(runtime, 'jobs', jobId);
    const [quality, l1, productionReview] = await Promise.all([
      readJson(join(folder, 'quality.json')), readJson(join(folder, 'review-l1.json')), readJson(join(folder, 'quality-review.json')),
    ]);
    const technical = technicalSummary(job, plan, { quality, l1, review: productionReview }, review);
    if (decision === 'approved') {
      if (technical.status !== 'pass') {
        throw fail(409, `技术检查状态为“${technical.label}”，不能标记通过`, 'TECH_NOT_PASS');
      }
      if (review.artStatus === 'fail') throw fail(409, '艺术评审明确失败，不能标记通过', 'ART_FAILED');
      const blockers = annotations(job).filter(item =>
        item.severity === 'blocker' && !item.resolved && item.artifact?.sha256 === finalValue.sha256);
      if (blockers.length && input.acknowledgeBlockers !== true) {
        throw fail(409, `还有 ${blockers.length} 条未解决的阻断批注，请先处理或显式确认`, 'OPEN_BLOCKERS');
      }
    }
    const notes = clip(input.notes ?? '', 4000);
    if (decision === 'rejected' && !notes.trim()) throw fail(400, '驳回必须填写意见', 'NOTES_REQUIRED');

    let opsTask = null;
    let confirmed = null;
    let attempted = false;
    if (decision === 'approved' || technical.status === 'pass') {
      attempted = true;
      if (input.opsTaskId) {
        opsTask = await ops.readTask(String(input.opsTaskId));
        if (!opsTask) throw fail(404, '指定的 Ops 任务不存在');
        if (opsTask.input?.job_id !== job.id || opsTask.input?.artifact_sha256 !== finalValue.sha256 ||
          Number(opsTask.input?.job_batch) !== Number(job.batch ?? 1)) {
          throw fail(409, '指定的 Ops 任务与当前成片身份不一致', 'OPS_TASK_MISMATCH');
        }
      } else {
        opsTask = (await ops.findWaiting({ jobId, sha256: finalValue.sha256, batch: job.batch ?? 1 })) ??
          waits(await ops.findBound({ jobId, sha256: finalValue.sha256, batch: job.batch ?? 1 }));
        if (!opsTask) {
          const created = await ops.createReviewTask({ job, plan, artifact: finalValue, notes, actor: input.author ?? 'human.reviewer' });
          await ops.runTask(created.id);
          opsTask = await ops.readTask(created.id);
        }
      }
      if (opsTask?.status !== 'waiting_approval') {
        const statusText = opsTask?.error ?? opsTask?.status ?? '未知';
        throw fail(409, `Ops W5 尚未到达人工门（${statusText}）`, 'OPS_GATE_NOT_READY');
      }
      confirmed = await ops.confirmTask(opsTask.id, { approve: decision === 'approved', notes, by: clip(input.author ?? 'human.reviewer', 100) });
      if (!confirmed?.task) throw fail(502, 'Ops 未返回确认结果', 'OPS_CONFIRM_MISSING');
      const after = await ops.readTask(opsTask.id);
      if (after?.confirm?.decision !== (decision === 'approved' ? 'approved' : 'rejected')) {
        throw fail(502, 'Ops 确认结果未落库，拒绝伪造审核结论', 'OPS_CONFIRM_UNVERIFIED');
      }
    }

    const decisionRecord = {
      id: randomUUID(), decision, notes, author: clip(input.author ?? 'human.reviewer', 100), at: now(),
      artifact: { sha256: finalValue.sha256, bytes: finalValue.bytes, batch: job.batch ?? 1, jobId, planVersionId: plan?.id ?? null },
      opsTaskId: opsTask?.id ?? null,
      opsAuthority: opsTask?.id ? 'ops.w5.confirm' : 'none',
      technical: { status: technical.status, label: technical.label },
      artistic: { status: review.artStatus ?? 'unknown' },
      annotations: annotations(job).filter(item => item.artifact?.sha256 === finalValue.sha256).map(item => item.id),
      note: attempted && !opsTask ? 'Ops W5 未建立人工门，结论仅作为审片记录' : null,
    };
    let saved = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const fresh = readJob(jobId);
      fresh.reviewDesk = fresh.reviewDesk && typeof fresh.reviewDesk === 'object' ? fresh.reviewDesk : {};
      fresh.reviewDesk.decisions = [...(fresh.reviewDesk.decisions ?? []), decisionRecord].slice(-200);
      fresh.reviewDesk.lastDecision = decisionRecord;
      if (opsTask?.id) {
        fresh.review = {
          ...(fresh.review ?? {}), humanStatus: decision, humanAt: decisionRecord.at, humanBy: decisionRecord.author,
          humanAuthority: 'ops.w5.confirm', opsTaskId: opsTask.id, artifact_sha256: finalValue.sha256,
        };
      }
      try {
        commitJob(fresh, fresh.rev, [{
          type: 'review.decision.recorded', projectId: fresh.input?.projectId ?? null,
          planId: fresh.input?.planVersionId ?? null, versionId: fresh.input?.planVersionId ?? null, jobId,
          status: fresh.status, actor: decisionRecord.author,
          detail: { decision, opsTaskId: opsTask?.id ?? null, artifactSha256: finalValue.sha256, batch: fresh.batch ?? 1,
            technical: technical.status, artistic: review.artStatus ?? 'unknown', notes: notes.slice(0, 500) },
        }]);
        saved = decisionRecord;
        break;
      } catch (error) {
        if (error.code !== 'STATE_CONFLICT') throw error;
      }
    }
    if (!saved) throw fail(409, '审核结论写入冲突，请重试', 'STATE_CONFLICT');
    return { decision: saved, desk: await desk(jobId) };
  }

  function waits(task) { return task?.status === 'waiting_approval' ? task : null; }

  async function requestRework(jobId, input = {}) {
    const { job, plan, project: projectRecord } = await jobContext(jobId);
    if (!plan) throw fail(409, '任务没有关联方案，不能做镜头级返工', 'NO_PLAN');
    const finalValue = await finalArtifact(job);
    if (!finalValue) throw fail(409, '没有真实成片，不能基于时间点返工', 'NO_FINAL_ARTIFACT');
    const shotId = String(input.shotId ?? '').trim();
    if (!shotId) throw fail(400, '请选择要返工的镜头');
    const instruction = clip(input.instruction ?? '', 1000);
    const mode = ['manual', 'director', 'auto'].includes(input.mode) ? input.mode : 'manual';
    const changes = input.changes && typeof input.changes === 'object' ? input.changes : {};
    const audioChanges = input.audioChanges && typeof input.audioChanges === 'object' ? input.audioChanges : null;

    if (mode !== 'manual') {
      if (!plan.directorTaskId) {
        if (mode === 'director') throw fail(409, '该方案不是导演任务产物，不能用导演 revise；请用结构化返工', 'NO_DIRECTOR_TASK');
      } else if (Object.keys(changes).length) {
        throw fail(400, '导演 revise 只接受自然语言 instruction，不接受结构化 changes；请用 manual 模式', 'DIRECTOR_MODE_STRUCTURED');
      } else if (mode === 'director' || plan.directorTaskId) {
        return requestDirectorRework({ job, plan, finalValue, shotId, instruction, input });
      }
    }
    const requestId = sha256(canonical({ parentPlanId: plan.id, shotId, changes, audioChanges, instruction })).slice(0, 24);
    const existing = listRecords(db, 'plan_versions').find(item => item.projectId === plan.projectId && item.rework?.requestId === requestId);
    if (existing) return { plan: existing, report: existing.rework?.report ?? null, reused: true, desk: await desk(jobId) };
    let computed;
    const isDirPlan = isDirectorPlanRecord(plan);
    const assetIndex = await readJson(join(runtime, 'asset-index.json'));
    try {
      computed = isDirPlan
        ? planDirectorShotRework(plan, { shotId, changes, instruction, requestedBy: input.author ?? 'human.reviewer', assetIndex })
        : planShotRework(plan.dsl, { shotId, changes, instruction, requestedBy: input.author ?? 'human.reviewer', assetIndex });
    } catch (error) {
      if (error.status) throw error;
      throw fail(422, '返工参数无法应用到方案', 'REWORK_FAILED');
    }
    const requestedAt = now();
    const rework = {
      schema: 'studio.rework/1', requestId, source: 'manual-structured',
      parentPlanId: plan.id, parentVersionNo: plan.versionNo, parentJobId: job.id,
      parentFinal: { sha256: finalValue.sha256, bytes: finalValue.bytes, batch: job.batch ?? 1 },
      targetShotId: shotId, instruction, audioChanges,
      changes: computed.report.changes, impact: computed.report.impact,
      otherShotsUnchanged: computed.report.otherShotsUnchanged,
      parentUntouched: true,
      annotations: annotations(job).filter(item => item.artifact?.sha256 === finalValue.sha256).map(item => item.id),
      requestedBy: clip(input.author ?? 'human.reviewer', 100), requestedAt,
      report: computed.report,
    };
    const planDisplay = isDirPlan
      ? {
          ...computed.plan,
          rework: { targetShotId: shotId, instruction, changes: computed.report.changes, parentVersionNo: plan.versionNo },
        }
      : (plan.plan ? {
          ...plan.plan,
          rework: { targetShotId: shotId, instruction, changes: computed.report.changes, parentVersionNo: plan.versionNo },
        } : { title: `${plan.plan?.title ?? projectRecord?.name ?? '作品'} · 镜头返工`, rework: { targetShotId: shotId, instruction } });
    const saved = await projectApi('POST', '/api/plans', isDirPlan
      ? {
          projectId: plan.projectId, scriptVersionId: plan.scriptVersionId,
          plan: planDisplay, binding: computed.binding, timeline: computed.timeline,
          directorInput: plan.directorInput ?? null, dialogue: plan.dialogue ?? null,
          validation: computed.validation ?? null, findings: computed.findings ?? [],
          parentId: plan.id, status: 'draft', source: 'manual', planOrigin: 'manual',
          reviewNotes: instruction || `镜头 ${shotId} 返工`,
          rework,
        }
      : {
          projectId: plan.projectId, scriptVersionId: plan.scriptVersionId, dsl: computed.dsl, plan: planDisplay,
          parentId: plan.id, status: 'draft', source: 'manual', reviewNotes: instruction || `镜头 ${shotId} 返工`,
          rework,
        }, { db });
    const created = saved.body;
    appendEvent(db, {
      type: 'rework.plan.created', projectId: plan.projectId, planId: created.id, versionId: created.id,
      actor: rework.requestedBy, detail: {
        requestId, parentPlanId: plan.id, parentJobId: job.id, targetShotId: shotId,
        frameDelta: computed.report.frameDelta, changes: computed.report.changes,
        otherShotsUnchanged: computed.report.otherShotsUnchanged,
        parentFinalSha256: finalValue.sha256,
      },
    });
    return { plan: created, report: computed.report, rework, reused: false, desk: await desk(jobId) };
  }

  async function requestDirectorRework({ job, plan, finalValue, shotId, instruction, input }) {
    if (instruction.trim().length < 4) throw fail(400, '导演 revise 至少 4 个字', 'INSTRUCTION_REQUIRED');
    const requestId = sha256(canonical({ parentPlanId: plan.id, shotId, instruction })).slice(0, 24);
    const existing = listRecords(db, 'plan_versions').find(item => item.projectId === plan.projectId && item.rework?.requestId === requestId);
    if (existing) return { pending: false, plan: existing, reused: true, desk: await desk(job.id) };
    const response = await directorApi('POST', `/api/director/tasks/${encodeURIComponent(plan.directorTaskId)}/rework`, {
      instruction, shotId, title: plan.plan?.title ?? null, idempotencyKey: `studio-rework:${requestId}`,
    });
    if (response.status !== 202) throw fail(response.status, response.body?.error ?? '导演 revise 未能创建任务', 'DIRECTOR_REWORK_FAILED');
    const task = response.body.task;
    appendEvent(db, {
      type: 'rework.director.requested', projectId: plan.projectId, planId: plan.id, versionId: plan.id, jobId: job.id,
      actor: input.author ?? 'human.reviewer',
      detail: { requestId, parentTaskId: plan.directorTaskId, childTaskId: task?.id ?? null, shotId, instruction,
        parentFinalSha256: finalValue.sha256 },
    });
    return {
      pending: true, mode: 'director', requestId, parentPlanId: plan.id, shotId,
      task: task ? { id: task.id, state: task.state ?? null } : null,
      note: '导演 revise 已创建子任务；完成后调用 /api/review/director/import 导入为子方案。',
      desk: await desk(job.id),
    };
  }

  async function importDirector(planId, input = {}) {
    const plan = getRecord(db, 'plan_versions', planId);
    if (!plan) throw fail(404, '方案不存在');
    const taskId = String(input.taskId ?? '').trim();
    const task = await directorTask(taskId).catch(error => { throw fail(error.status ?? 502, error.message, error.code); });
    if (!['succeeded', 'completed'].includes(task.state)) {
      throw fail(409, `导演任务尚未完成（${task.state ?? 'unknown'}）`, 'DIRECTOR_NOT_DONE');
    }
    const result = await directorResult(taskId);
    const dsl = result.result?.dsl ?? null;
    validateTimeline(dsl);
    const reworkInfo = result.result?.rework ?? null;
    const report = {
      schema: 'studio.rework/1', algorithm: 'director-agent@54d660e', source: 'director-agent',
      generatedAt: now(), targetShotId: reworkInfo?.targetShotId ?? input.shotId ?? null,
      changes: reworkInfo?.changes ?? [], frameDelta: reworkInfo?.frameShift ?? 0,
      otherShotsUnchanged: reworkInfo?.otherShotsUnchanged ?? null, parentUntouched: reworkInfo?.parentUntouched ?? true,
      shotHashes: shotHashes(dsl), impact: null, instruction: task.instruction ?? '',
    };
    const child = await projectApi('POST', '/api/plans', {
      projectId: plan.projectId, scriptVersionId: plan.scriptVersionId, dsl, plan: { ...(plan.plan ?? {}), rework: report },
      parentId: plan.id, status: 'draft', source: 'agent', directorTaskId: taskId,
      reviewNotes: `导演 revise：${task.instruction ?? ''}`,
      rework: { ...report, parentPlanId: plan.id, parentJobId: input.parentJobId ?? null, parentFinal: input.parentFinal ?? null, requestId: taskId },
    }, { db });
    return { plan: child.body, report, task: { id: taskId, state: task.state } };
  }

  async function produce(planId, input = {}) {
    const plan = getRecord(db, 'plan_versions', planId);
    if (!plan) throw fail(404, '方案不存在');
    if (plan.status !== 'approved') throw fail(409, '返工子方案尚未确认，不能开始生产', 'PLAN_NOT_APPROVED');
    const parentJobId = String(input.parentJobId ?? plan.rework?.parentJobId ?? '');
    if (!isUuid(parentJobId)) throw fail(400, '缺少父任务 parentJobId');
    const parent = readJob(parentJobId);
    if (!parent) throw fail(404, '父任务不存在');
    if (parent.input?.projectId !== plan.projectId) throw fail(403, '父任务不属于该方案项目', 'PROJECT_ISOLATION');
    if (parent.input?.planVersionId !== plan.parentId) throw fail(409, '父任务的方案版本不是该返工方案的父版本', 'REWORK_PARENT_MISMATCH');
    if (plan.rework?.parentFinal?.sha256) {
      const parentFinal = await finalArtifact(parent);
      if (!parentFinal || parentFinal.sha256 !== plan.rework.parentFinal.sha256) {
        throw fail(409, '父成片已变化，与被审核的成片 SHA 不一致；请重新确认返工依据', 'PARENT_FINAL_CHANGED');
      }
    }
    const delta = Number(plan.rework?.report?.frameDelta ?? 0);
    const starts = delta === 0 && Array.isArray(parent.input?.starts) ? parent.input.starts : [];
    const ac = plan.rework?.audioChanges ?? {};
    const parentLines = Array.isArray(parent.input?.lines) ? parent.input.lines : [];
    const nextLines = Array.isArray(ac.lines)
      ? ac.lines
      : (typeof ac.script === 'string'
        ? ac.script.split(/\r?\n/).filter(Boolean)
        : (parentLines.length ? parentLines : null));
    // 父任务台词可能是结构化对象；直接 join 会把每句压成 "[object Object]"。
    const nextScript = (nextLines ?? []).map(item => typeof item === 'string' ? item : (item?.text ?? '')).join('\n');
    const isDirPlan = isDirectorPlanRecord(plan);
    const created = await startJob({
      brief: parent.input?.brief ?? '', script: nextScript,
      ...(nextLines ? { lines: nextLines } : {}),
      ...(Array.isArray(parent.input?.lineAnchors) ? { lineAnchors: parent.input.lineAnchors } : {}),
      ...(ac.subtitlePolicy ? { subtitlePolicy: ac.subtitlePolicy } : (parent.input?.subtitlePolicy ? { subtitlePolicy: parent.input.subtitlePolicy } : {})),
      ...(ac.voiceMap ? { voiceMap: ac.voiceMap } : (parent.input?.voiceMap ? { voiceMap: parent.input.voiceMap } : {})),
      ...(ac.soundDesign ? { soundDesign: ac.soundDesign } : (parent.input?.soundDesign ? { soundDesign: parent.input.soundDesign } : {})),
      scriptVersionId: plan.scriptVersionId ?? parent.input?.scriptVersionId ?? null,
      projectId: plan.projectId, planVersionId: plan.id,
      ...(isDirPlan
        ? { mode: 'plan', directorInput: plan.directorInput ?? parent.input?.directorInput, directorModel: 'none' }
        : { dsl: plan.dsl, mode: 'import' }),
      assets: parent.input?.assets ?? [], outputLayout: parent.input?.outputLayout ?? 'native',
      voice: parent.input?.voice ?? '', voiceSample: parent.input?.voiceSample?.id ?? null,
      tones: parent.input?.tones ?? [], starts,
      designSilence: Array.isArray(ac.designSilence) ? ac.designSilence : (parent.input?.designSilence ?? []),
      idempotencyKey: `rework-produce:${plan.id}:${parent.id}`,
      reworkOfJobId: parent.id, reworkPlanId: plan.id, voiceParentJobId: parent.id, rework: plan.rework,
      author: input.author ?? 'human.reviewer',
    });
    const job = readJob(created.id);
    if (!job.rework || !job.voiceParent) {
      job.rework = {
        requestId: plan.rework?.requestId ?? null, parentJobId: parent.id, parentPlanId: plan.parentId,
        childPlanId: plan.id, targetShotId: plan.rework?.targetShotId ?? null, parentFinal: plan.rework?.parentFinal ?? null,
        requestedAt: plan.rework?.requestedAt ?? null,
      };
      job.voiceParent = { id: parent.id, lines: parent.input?.lines ?? [], voice: parent.input?.voice ?? '',
        tones: parent.input?.tones ?? [], sampleHash: parent.input?.voiceSample?.sha256 ?? null, regenerate: [] };
      commitJob(job, job.rev, [{
        type: 'rework.production.started', projectId: plan.projectId, planId: plan.id, versionId: plan.id, jobId: job.id,
        status: job.status, actor: input.author ?? 'studio.reviewDesk',
        detail: { parentJobId: parent.id, parentPlanId: plan.parentId, targetShotId: plan.rework?.targetShotId ?? null,
          parentFinalSha256: plan.rework?.parentFinal?.sha256 ?? null },
      }]);
    }
    return { job: await state.jobView(job.id), desk: await desk(job.id) };
  }

  async function compare(planId) {
    const plan = getRecord(db, 'plan_versions', planId);
    if (!plan) throw fail(404, '方案不存在');
    if (!plan.parentId) throw fail(409, '该方案没有父版本，无法比对', 'NO_PARENT');
    const parent = getRecord(db, 'plan_versions', plan.parentId);
    if (!parent) throw fail(409, '父方案不存在', 'PARENT_MISSING');
    if (parent.projectId !== plan.projectId) throw fail(403, '跨项目版本不能比对', 'PROJECT_ISOLATION');
    const before = shotList(parent);
    const after = shotList(plan);
    const beforeMap = new Map(before.map(item => [item.id, item]));
    const afterMap = new Map(after.map(item => [item.id, item]));
    const target = plan.rework?.targetShotId ?? null;
    const shots = after.map(item => {
      const previous = beforeMap.get(item.id);
      return {
        id: item.id, index: item.index,
        parent: previous ? { startFrame: previous.startFrame, endFrame: previous.endFrame, durationFrames: previous.durationFrames, contentHash: previous.contentHash } : null,
        child: { startFrame: item.startFrame, endFrame: item.endFrame, durationFrames: item.durationFrames, contentHash: item.contentHash },
        startDelta: previous ? item.startFrame - previous.startFrame : null,
        durationDelta: previous ? item.durationFrames - previous.durationFrames : null,
        contentChanged: previous ? previous.contentHash !== item.contentHash : true,
        role: item.id === target ? 'target' : previous && previous.contentHash === item.contentHash ? (previous.startFrame !== item.startFrame ? 'shifted' : 'unchanged') : 'changed',
      };
    });
    const latestJob = jobId => {
      if (!jobId) return null;
      const job = readJob(jobId);
      return job ? { id: job.id, status: job.status, batch: job.batch ?? 1, final: job.finalArtifact ? { sha256: job.finalArtifact.sha256, bytes: job.finalArtifact.bytes } : null } : null;
    };
    const parentJobs = listRecords(db, 'jobs').filter(job => job.input?.planVersionId === parent.id);
    const childJobs = listRecords(db, 'jobs').filter(job => job.input?.planVersionId === plan.id);
    return {
      schema: 'studio.rework-compare/1', generatedAt: now(),
      parent: { id: parent.id, versionNo: parent.versionNo, status: parent.status, dslSha256: parent.dslSha256, jobs: parentJobs.map(job => latestJob(job.id)) },
      child: { id: plan.id, versionNo: plan.versionNo, status: plan.status, dslSha256: plan.dslSha256, jobs: childJobs.map(job => latestJob(job.id)) },
      targetShotId: target, rework: plan.rework ?? null, shots,
      summary: {
        frameDelta: (after.at(-1)?.endFrame ?? 0) - (before.at(-1)?.endFrame ?? 0),
        contentChanged: shots.filter(item => item.contentChanged).map(item => item.id),
        shifted: shots.filter(item => item.role === 'shifted').map(item => item.id),
        otherShotsUnchanged: plan.rework?.otherShotsUnchanged ?? null,
        parentUntouched: true,
      },
    };
  }

  async function exportFinal(jobId, input = {}) {
    const deskValue = await desk(jobId);
    if (!deskValue.artifact) throw fail(409, '没有真实成片，不能导出', 'NO_FINAL_ARTIFACT');
    const isDraft = input.mode === 'draft';
    if (isDraft) {
      const job = readJob(jobId);
      const exportId = randomUUID();
      const projectId = job.input?.projectId ?? 'unlinked';
      const versionLabel = deskValue.refs.versionLabel ?? 'unversioned';
      const folder = join(runtime, 'exports', projectId, versionLabel, 'drafts');
      await mkdir(folder, { recursive: true });
      const name = `DRAFT-PREVIEW-${jobId}-b${deskValue.job.batch}-${deskValue.artifact.sha256.slice(0, 12)}.mp4`;
      const destination = join(folder, name);
      await copyFile(join(runtime, 'video', 'videos', `${jobId}.mp4`), destination);
      const info = await stat(destination);
      const exportedSha = await artifactSha(destination, info);
      const receipt = {
        schema: 'studio.export-receipt/1', exportId, exportKind: 'draft_preview', draft: true, approved: false,
        warning: '未审核预览草稿，不可作为正式审核成片使用',
        exportedAt: now(), exportedBy: clip(input.author ?? 'human.reviewer', 100),
        jobId, projectId, versionId: deskValue.refs.planVersionId, versionNo: deskValue.refs.versionNo,
        batch: deskValue.job.batch,
        file: `exports/${projectId}/${versionLabel}/drafts/${name}`,
        artifact: { sha256: exportedSha, bytes: info.size },
      };
      const next = readJob(jobId);
      next.reviewDesk = next.reviewDesk ?? {};
      next.reviewDesk.exports = [...(next.reviewDesk.exports ?? []), receipt];
      commitJob(next, next.rev, [{
        type: 'review.draft_exported', projectId: next.input?.projectId ?? null, jobId,
        actor: receipt.exportedBy, detail: { exportId, sha256: exportedSha, draft: true },
      }]);
      return { receipt, downloadUrl: `/api/review/exports/${exportId}/file`, desk: await desk(jobId) };
    }
    if (deskValue.human.status !== 'approved' || deskValue.human.authority !== 'ops.w5.confirm' || !deskValue.human.bound) {
      throw fail(409, '人工审核尚未通过 Ops W5 权威确认，不能导出', 'HUMAN_NOT_APPROVED');
    }
    if (deskValue.technical.status !== 'pass') throw fail(409, '技术检查未通过，不能导出', 'TECH_NOT_PASS');
    if (deskValue.artistic.status === 'fail') throw fail(409, '艺术评审明确失败，不能导出', 'ART_FAILED');
    if (deskValue.release.eligible !== true) throw fail(409, `发布门禁未通过：${deskValue.release.blockers.join('；')}`, 'RELEASE_BLOCKED');
    const reviewedSha = deskValue.human.artifact?.sha256 ?? null;
    if (!reviewedSha) throw fail(409, 'Ops W5 审核记录缺少成片 SHA，不能证明导出对象', 'REVIEW_SHA_MISSING');
    const currentSha = deskValue.artifact.sha256;
    if (currentSha !== reviewedSha) {
      throw fail(409, `当前成片 SHA ${currentSha.slice(0, 12)} 与被审核 SHA ${reviewedSha.slice(0, 12)} 不一致`, 'SHA_MISMATCH');
    }
    const reviewedBatch = Number(deskValue.human.artifact?.batch ?? deskValue.ops?.tasks?.find(task => task.decision === 'approved')?.batch ?? 0);
    if (reviewedBatch && reviewedBatch !== Number(deskValue.job.batch)) {
      throw fail(409, '审核批次与当前成片批次不一致，旧审核不能批准新批次', 'BATCH_MISMATCH');
    }
    const job = readJob(jobId);
    const exportId = randomUUID();
    const projectId = job.input?.projectId ?? 'unlinked';
    const versionLabel = deskValue.refs.versionLabel ?? 'unversioned';
    const folder = join(runtime, 'exports', projectId, versionLabel);
    await mkdir(folder, { recursive: true });
    const name = `${jobId}-b${deskValue.job.batch}-${currentSha.slice(0, 12)}.mp4`;
    const destination = join(folder, name);
    await copyFile(join(runtime, 'video', 'videos', `${jobId}.mp4`), destination);
    const info = await stat(destination);
    // 导出不是“相信 copyFile”：对落盘文件再算一次 SHA，避免磁盘/网络文件系统上的静默损坏。
    const exportedSha = await artifactSha(destination, info);
    if (exportedSha !== currentSha) {
      throw fail(500, `导出复制校验失败：落盘 SHA ${exportedSha.slice(0, 12)} 与审核 SHA ${currentSha.slice(0, 12)} 不一致`, 'EXPORT_COPY_MISMATCH');
    }
    const sidecars = {};
    const srtSrc = join(runtime, 'video', 'subtitles', `${jobId}.srt`);
    if (await stat(srtSrc).then(s => s.isFile(), () => false)) {
      const srtName = `${jobId}-b${deskValue.job.batch}.srt`;
      await copyFile(srtSrc, join(folder, srtName));
      sidecars.srt = `exports/${projectId}/${versionLabel}/${srtName}`;
    }
    if (input.includeScript !== false && Array.isArray(job.input?.lines) && job.input.lines.length) {
      const scriptName = `${jobId}-b${deskValue.job.batch}-script.txt`;
      const scriptText = job.input.lines.map(item => typeof item === 'string' ? item : (item.text ?? '')).join('\n');
      await writeFile(join(folder, scriptName), scriptText, 'utf8');
      sidecars.script = `exports/${projectId}/${versionLabel}/${scriptName}`;
    }
    const planRefId = job.input?.planVersionId ?? deskValue.refs?.planId ?? deskValue.refs?.planVersionId ?? null;
    if (input.includePlan !== false && planRefId) {
      const planRec = getRecord(db, 'plan_versions', planRefId);
      if (planRec) {
        const planName = `${jobId}-b${deskValue.job.batch}-plan.json`;
        await writeFile(join(folder, planName), JSON.stringify({ plan: planRec.plan ?? null, dsl: planRec.dsl ?? null }, null, 2), 'utf8');
        sidecars.plan = `exports/${projectId}/${versionLabel}/${planName}`;
      }
    }
    const receipt = {
      schema: 'studio.export-receipt/1', exportId, exportKind: 'approved_final', draft: false, approved: true, sidecars, exportedAt: now(), exportedBy: clip(input.author ?? 'human.reviewer', 100),
      jobId, projectId, versionId: deskValue.refs.versionId, versionNo: deskValue.refs.versionNo,
      batch: deskValue.job.batch, file: `exports/${projectId}/${versionLabel}/${name}`,
      artifact: { sha256: currentSha, bytes: info.size, path: `video/videos/${jobId}.mp4`, mtime: deskValue.artifact.mtime },
      review: {
        authority: 'ops.w5.confirm', opsTaskId: deskValue.human.taskId, decidedAt: deskValue.human.decidedAt,
        decidedBy: deskValue.human.by, reviewedSha256: reviewedSha, technical: deskValue.technical.status,
        artistic: deskValue.artistic.status,
      },
      note: '手动导出：文件与 W5 审核时的成片 SHA 逐字节一致；未触发自动发布。',
    };
    receipt.receiptSha256 = createHash('sha256').update(canonical(receipt)).digest('hex');
    await writeFile(join(folder, `${name}.receipt.json`), JSON.stringify(receipt, null, 2));
    await writeFile(join(runtime, 'jobs', jobId, 'export-receipt.json'), JSON.stringify(receipt, null, 2));
    const record = { ...receipt, download: `/api/review/exports/${exportId}/file` };
    let saved = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const fresh = readJob(jobId);
      fresh.reviewDesk = fresh.reviewDesk && typeof fresh.reviewDesk === 'object' ? fresh.reviewDesk : {};
      fresh.reviewDesk.exports = [...(fresh.reviewDesk.exports ?? []), record].slice(-50);
      try {
        commitJob(fresh, fresh.rev, [{
          type: 'review.exported', projectId, planId: deskValue.refs.versionId, versionId: deskValue.refs.versionId,
          jobId, status: fresh.status, actor: record.exportedBy,
          detail: { exportId, sha256: currentSha, bytes: info.size, batch: deskValue.job.batch, opsTaskId: deskValue.human.taskId },
        }]);
        saved = true;
        break;
      } catch (error) {
        if (error.code !== 'STATE_CONFLICT') throw error;
      }
    }
    if (!saved) throw fail(409, '导出回执写入冲突，请重试', 'STATE_CONFLICT');
    return { export: record, desk: await desk(jobId) };
  }

  async function exportRecord(exportId) {
    for (const job of listRecords(db, 'jobs')) {
      const record = (job.reviewDesk?.exports ?? []).find(item => item.exportId === exportId);
      if (!record) continue;
      const absolute = resolve(runtime, ...record.file.split('/'));
      const root = resolve(runtime, 'exports');
      if (!absolute.startsWith(root)) throw fail(403, '导出文件路径非法');
      const info = await stat(absolute).catch(() => null);
      if (!info?.isFile()) throw fail(404, '导出文件不存在');
      return { record, path: absolute, bytes: info.size };
    }
    throw fail(404, '导出记录不存在');
  }

  async function queue(query = {}) {
    const projectId = query.projectId ? String(query.projectId) : null;
    const jobs = listRecords(db, 'jobs')
      .filter(job => !projectId || job.input?.projectId === projectId)
      .filter(job => job.stages?.compose?.status === 'succeeded' || job.finalArtifact || job.stages?.quality?.status)
      .sort((a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')))
      .slice(0, Math.min(Number(query.limit ?? 60), 200));
    const items = [];
    for (const job of jobs) {
      const finalValue = await finalArtifact(job);
      if (!finalValue) continue;
      const plan = job.input?.planVersionId ? getRecord(db, 'plan_versions', job.input.planVersionId) : null;
      const projectRecord = job.input?.projectId ? getRecord(db, 'projects', job.input.projectId) : null;
      const folder = join(runtime, 'jobs', job.id);
      const [quality, l1, productionReview] = await Promise.all([
        readJson(join(folder, 'quality.json')), readJson(join(folder, 'review-l1.json')), readJson(join(folder, 'quality-review.json')),
      ]);
      const technical = technicalSummary(job, plan, { quality, l1, review: productionReview },
        { techStatus: job.review?.technical_pass === true ? 'pass' : job.review?.technical_pass === false ? 'fail' : 'pending' });
      const annotationsList = annotations(job).filter(entry => entry.artifact?.sha256 === finalValue.sha256);
      const latestDecision = decisions(job).filter(item => !isStale(item, finalValue, job)).at(-1) ?? null;
      items.push({
        jobId: job.id, projectId: job.input?.projectId ?? null, projectName: projectRecord?.name ?? null,
        versionId: plan?.id ?? null, versionLabel: plan ? `v${plan.versionNo}` : null,
        businessStatus: job.status, batch: job.batch ?? 1,
        techStatus: technical.status, technicalLabel: technical.label,
        artStatus: job.review?.semantic === 'scored' ? 'pass' : job.review?.semantic === 'blocked' || job.review?.semantic === 'skipped' ? 'blocked' : 'pending',
        humanStatus: job.review?.humanStatus ?? 'pending', humanAuthority: job.review?.humanAuthority ?? 'none',
        releaseEligible: job.review?.humanStatus === 'approved' && technical.status === 'pass' && job.review?.semantic !== 'fail' && job.review?.artifact_sha256 === finalValue.sha256,
        final: finalValue, annotationCount: annotationsList.length,
        blockerCount: annotationsList.filter(entry => entry.severity === 'blocker' && !entry.resolved).length,
        latestDecision: latestDecision ? { decision: latestDecision.decision, at: latestDecision.at } : null,
        updatedAt: job.updated, createdAt: job.created,
      });
    }
    return { schema: 'studio.review-queue/1', generatedAt: now(), count: items.length, items };
  }

  return { desk, annotate, resolveAnnotation, decide, requestRework, importDirector, produce, compare, exportFinal, exportRecord, queue, technicalSummary, shotList };
}
