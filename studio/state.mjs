// T1-2 统一业务读取（读模型 v1）。
// 权威原则：
// - Studio SQLite 是项目、剧本、创作版本（方案）、任务、阶段、技术评审、产物记录的唯一权威。
// - Ops SQLite 只作为“工作流执行记录 / 人工终审门”的只读观察源，必须按强 ID 关联，禁止按项目猜。
// - Director 任务目录/HTTP 只作为创作过程状态观察源；不可用时标记 unknown，不伪造。
// - 文件系统只证明产物存在，不证明通过审核。
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  conflict, jobConflicts, planConflicts, shotView, reviewView, jobStatusView, versionStatusView, projectStatusView,
  PLAN_STATUSES, STAGE_STATUSES, succeededStageNames, firstUnfinishedStage,
} from './businessState.mjs';

export const STATE_SCHEMA = 'state-read-model/1';

const JOB_FILE_KINDS = [
  ['dsl', 'dsl.json', 'plan'],
  ['ir', 'ir.json', 'production'],
  ['compile_report', 'compile-report.json', 'production'],
  ['render_manifest', 'render-manifest.json', 'production'],
  ['render_verify', 'render-verify.json', 'production'],
  ['quality', 'quality.json', 'review'],
  ['quality_review', 'quality-review.json', 'review'],
  ['review_evidence', 'review-evidence.json', 'review'],
  ['review_l1', 'review-l1.json', 'review'],
  ['review_l1_sidecar', 'review-l1.sidecar.json', 'review'],
  ['review_human', 'review-human.json', 'review'],
  ['audio_plan', 'audio-plan.json', 'production'],
  ['audio_audit', 'audio-audit.json', 'production'],
  ['audio_film_audit', 'audio-film-audit.json', 'production'],
  ['portrait_safety', 'portrait-safety.json', 'production'],
  ['subtitles', 'subtitles.srt', 'production'],
  ['assets', 'assets.json', 'plan'],
  ['director_review', 'director-review.json', 'plan'],
];

function parseJson(text, fallback = null) {
  try { return JSON.parse(text); } catch { return fallback; }
}

function readJsonFile(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

function rowsWithRev(db, table) {
  return db.prepare(`SELECT record, rev FROM ${table} ORDER BY rowid`).all()
    .map(row => ({ ...parseJson(row.record, {}), rev: Number(row.rev ?? 0) }));
}

function elapsedSeconds(started, ended) {
  if (!started) return null;
  const end = ended ? Date.parse(ended) : Date.now();
  const begin = Date.parse(started);
  if (!Number.isFinite(begin) || !Number.isFinite(end)) return null;
  return Number(((end - begin) / 1000).toFixed(3));
}

function dedupeConflicts(list) {
  const seen = new Map();
  for (const item of list ?? []) {
    const key = `${item.code}|${JSON.stringify(item.refs ?? {})}`;
    if (!seen.has(key)) seen.set(key, item);
  }
  return [...seen.values()];
}

function jobSummary(job) {
  return {
    jobId: job.id,
    projectId: job.input?.projectId ?? null,
    scriptVersionId: job.input?.scriptVersionId ?? null,
    versionId: job.input?.planVersionId ?? null,
    planId: job.input?.planVersionId ?? null,
    directorTaskId: job.input?.directorTaskId ?? null,
    mode: job.input?.mode ?? null,
    status: job.status,
    rev: Number(job.rev ?? 0),
    created: job.created ?? null,
    updated: job.updated ?? null,
    errorCode: job.errorCode ?? null,
    error: job.error ?? null,
  };
}

function planSummary(plan) {
  return {
    planId: plan.id,
    versionId: plan.id,
    projectId: plan.projectId,
    versionNo: plan.versionNo,
    label: `v${plan.versionNo}`,
    status: plan.status,
    parentId: plan.parentId ?? null,
    scriptVersionId: plan.scriptVersionId ?? null,
    directorTaskId: plan.directorTaskId ?? null,
    dslSha256: plan.dslSha256 ?? null,
    createdAt: plan.createdAt ?? null,
    updatedAt: plan.updatedAt ?? null,
  };
}

function scriptSummary(script) {
  return {
    scriptVersionId: script.id,
    projectId: script.projectId,
    versionNo: script.versionNo,
    title: script.title ?? null,
    status: script.status ?? null,
    parentId: script.parentId ?? null,
    lineCount: Array.isArray(script.lines) ? script.lines.length : 0,
    createdAt: script.createdAt ?? null,
  };
}

function stageView(job) {
  const entries = Object.entries(job.stages ?? {}).filter(([, value]) => value && typeof value === 'object');
  return entries.map(([name, stage]) => ({
    stage: name,
    status: STAGE_STATUSES.includes(stage.status) ? stage.status : 'pending',
    attempt: Number.isInteger(stage.attempt) ? stage.attempt : null,
    executionId: stage.executionId ?? job.execution ?? null,
    started: stage.started ?? null,
    ended: stage.ended ?? null,
    durationSeconds: elapsedSeconds(stage.started, stage.ended),
    errorCode: stage.errorCode ?? null,
    error: stage.error ? String(stage.error).slice(0, 500) : null,
    resultKeys: stage.result && typeof stage.result === 'object' ? Object.keys(stage.result).slice(0, 20) : [],
  }));
}

async function fileArtifact(runtime, id, [kind, name, group]) {
  const path = join(runtime, 'jobs', id, name);
  const details = await stat(path).catch(() => null);
  if (!details?.isFile()) return { kind, name, group, path: `jobs/${id}/${name}`, exists: false, bytes: 0, mtime: null };
  return { kind, name, group, path: `jobs/${id}/${name}`, exists: true, bytes: details.size, mtime: details.mtime.toISOString() };
}

export function createStateModel({ db, runtime, project, env = process.env }) {
  const enabled = String(env.STUDIO_STATE_MODEL ?? 'v1') !== 'legacy';
  const opsDbPath = env.STUDIO_OPS_DB ?? join(project, '06_n8n调度', 'data', 'ops.sqlite');
  const directorTasksDir = env.STUDIO_DIRECTOR_TASKS_DIR ?? null;

  function data() {
    const projects = rowsWithRev(db, 'projects');
    const scripts = rowsWithRev(db, 'script_versions');
    const plans = rowsWithRev(db, 'plan_versions');
    const jobs = rowsWithRev(db, 'jobs');
    const projectIds = new Set(projects.map(item => item.id));
    const planIds = new Set(plans.map(item => item.id));
    const jobIds = new Set(jobs.map(item => item.id));
    const scriptIds = new Set(scripts.map(item => item.id));
    return { projects, scripts, plans, jobs, projectIds, planIds, jobIds, scriptIds };
  }

  function readOps() {
    if (!existsSync(opsDbPath)) return { available: false, path: opsDbPath, tasks: [], error: 'ops.sqlite 不存在' };
    let ops = null;
    try {
      ops = new DatabaseSync(opsDbPath, { readOnly: true });
      const tasks = ops.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT 500').all().map(row => ({
        id: row.id,
        workflowId: row.workflow_id,
        projectId: row.project_id ?? null,
        status: row.status,
        currentStage: row.current_stage ?? null,
        triggerType: row.trigger_type,
        startedAt: row.started_at ?? null,
        finishedAt: row.finished_at ?? null,
        errorCode: row.error_code ?? null,
        error: row.error ?? null,
        retryCount: row.retry_count ?? 0,
        input: parseJson(row.input, {}),
        stages: parseJson(row.stages, {}),
        artifacts: parseJson(row.artifact_refs, []),
        confirm: parseJson(row.confirm, {}),
        parentTaskId: row.parent_task_id ?? null,
        createdAt: row.created_at ?? null,
        updatedAt: row.updated_at ?? null,
      }));
      return { available: true, path: opsDbPath, tasks, error: null };
    } catch (error) {
      return { available: false, path: opsDbPath, tasks: [], error: String(error.message ?? error) };
    } finally {
      try { ops?.close(); } catch { /* ignore */ }
    }
  }

  function readDirectorTask(taskId) {
    if (!taskId) return null;
    if (directorTasksDir) {
      const file = join(directorTasksDir, taskId, 'task.json');
      const record = readJsonFile(file);
      return record ? { source: 'filesystem', task: record } : { source: 'filesystem', task: null };
    }
    return { source: 'not_checked', task: null };
  }

  async function fetchDirectorTask(taskId) {
    if (!taskId) return null;
    const direct = readDirectorTask(taskId);
    if (direct?.task) return direct;
    if (direct?.source === 'filesystem') return direct;
    const base = String(env.DIRECTOR_AGENT_URL ?? 'http://127.0.0.1:17861').replace(/\/+$/, '');
    let token = String(env.DIRECTOR_API_TOKEN ?? '');
    if (!token) token = String(readFileSync(join(runtime, 'director.key'), 'utf8') ?? '').trim();
    try {
      const response = await fetch(`${base}/v1/tasks/${encodeURIComponent(taskId)}`, {
        headers: token ? { 'x-director-key': token } : {},
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return { source: 'http', task: null, status: response.status };
      const payload = await response.json().catch(() => ({}));
      return { source: 'http', task: payload.task ?? null };
    } catch (error) {
      return { source: 'http', task: null, error: String(error.message ?? error) };
    }
  }

  /** 强 ID 关联 ops 任务：W4 prepare.data.job_id、monitor.data.job_id、任何 input.job_id；再按 plan_version_id / director_task_id 关联。 */
  function matchOps(ops, { jobId, planId, directorTaskId, projectId }) {
    if (!ops.available) return { available: false, tasks: [], strong: [], weak: [], note: ops.error };
    const strong = [];
    const weak = [];
    for (const task of ops.tasks) {
      const reasons = [];
      if (jobId && (task.stages?.prepare?.data?.job_id === jobId || task.stages?.monitor?.data?.job_id === jobId || task.input?.job_id === jobId)) {
        reasons.push('job_id');
      }
      if (planId && (task.stages?.plan_save?.data?.plan_version_id === planId || task.input?.plan_version_id === planId)) {
        reasons.push('plan_version_id');
      }
      if (directorTaskId && (task.stages?.plan_save?.data?.director_task_id === directorTaskId || task.input?.director_task_id === directorTaskId)) {
        reasons.push('director_task_id');
      }
      if (reasons.length) strong.push({ ...task, match: reasons });
      else if (projectId && task.projectId === projectId) weak.push({ ...task, match: [] });
    }
    return { available: true, path: ops.path, tasks: ops.tasks, strong, weak, note: null };
  }

  function opsTaskView(task) {
    return {
      taskId: task.id,
      workflowId: task.workflowId,
      status: task.status,
      currentStage: task.currentStage,
      triggerType: task.triggerType,
      match: task.match ?? [],
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      errorCode: task.errorCode,
      error: task.error,
      retryCount: task.retryCount,
      confirm: task.confirm?.decision ? {
        stage: task.confirm.stage ?? null,
        decision: task.confirm.decision,
        by: task.confirm.by ?? null,
        notes: task.confirm.notes ?? null,
        decidedAt: task.confirm.decided_at ?? null,
      } : null,
      stages: Object.fromEntries(Object.entries(task.stages ?? {}).map(([name, value]) => [name, value?.status ?? 'unknown'])),
      artifacts: (task.artifacts ?? []).map(item => ({ stage: item.stage ?? null, name: item.name ?? null, path: item.path ?? null, bytes: item.bytes ?? null, sha256: item.sha256 ?? null })),
    };
  }

  function humanReviewFromOps(opsMatch, jobId, planId) {
    const w5 = opsMatch.strong.filter(task => task.workflowId === 'W5' && task.confirm?.decision);
    const relevant = w5.filter(task => (jobId && task.input?.job_id === jobId) || (planId && task.input?.plan_version_id === planId));
    if (!relevant.length) return null;
    const latest = relevant.sort((a, b) => String(a.updatedAt ?? '').localeCompare(String(b.updatedAt ?? ''))).at(-1);
    return {
      taskId: latest.id,
      decision: latest.confirm.decision,
      notes: latest.confirm.notes ?? null,
      by: latest.confirm.by ?? null,
      decidedAt: latest.confirm.decided_at ?? null,
      stage: latest.confirm.stage ?? null,
    };
  }

  async function artifactsFor(job, runtime, includeFrames = false) {
    const items = await Promise.all(JOB_FILE_KINDS.map(item => fileArtifact(runtime, job.id, item)));
    const finalPath = join(runtime, 'video', 'videos', `${job.id}.mp4`);
    const finalStat = await stat(finalPath).catch(() => null);
    items.push({
      kind: 'final_video', name: 'final.mp4', group: 'production', path: `video/videos/${job.id}.mp4`,
      exists: Boolean(finalStat?.isFile()), bytes: finalStat?.size ?? 0, mtime: finalStat?.mtime?.toISOString() ?? null,
    });
    if (includeFrames) {
      const manifest = readJsonFile(join(runtime, 'jobs', job.id, 'render-manifest.json'));
      if (manifest) {
        items.push({
          kind: 'frames', name: 'frames', group: 'production',
          path: manifest.frames?.dir ?? manifest.frames_dir ?? null,
          exists: Boolean(manifest.frames?.dir ?? manifest.frames_dir),
          bytes: null, mtime: null, count: Number(manifest.frames?.count ?? manifest.total_frames ?? 0),
        });
      }
    }
    const byName = Object.fromEntries(items.map(item => [item.name, item]));
    return {
      items,
      final: byName['final.mp4'],
      quality: readJsonFile(join(runtime, 'jobs', job.id, 'quality.json')),
      l1: readJsonFile(join(runtime, 'jobs', job.id, 'review-l1.json')),
      human: readJsonFile(join(runtime, 'jobs', job.id, 'review-human.json')),
      manifest: readJsonFile(join(runtime, 'jobs', job.id, 'render-manifest.json')),
    };
  }

  function baseRefs(job, plan, projectRecord, script) {
    return {
      projectId: job.input?.projectId ?? null,
      scriptVersionId: job.input?.scriptVersionId ?? null,
      versionId: job.input?.planVersionId ?? null,
      planId: job.input?.planVersionId ?? null,
      jobId: job.id,
      executionId: job.execution ?? null,
      directorTaskId: job.input?.directorTaskId ?? plan?.directorTaskId ?? null,
      project: projectRecord ? { id: projectRecord.id, name: projectRecord.name } : null,
      script: script ? scriptSummary(script) : null,
      version: plan ? planSummary(plan) : null,
      resolved: {
        project: Boolean(projectRecord),
        script: script ? true : (job.input?.scriptVersionId ? false : null),
        version: plan ? true : (job.input?.planVersionId ? false : null),
      },
    };
  }

  async function directorLink(taskId, plan, options) {
    if (!taskId) return { taskId: null, status: 'not_applicable', task: null, conflicts: [] };
    let record = readDirectorTask(taskId);
    if ((!record || !record.task) && (options?.reconcileDirector || directorTasksDir)) record = await fetchDirectorTask(taskId);
    if (!record) record = { source: 'not_checked', task: null };
    const task = record.task;
    const conflicts = [];
    if (!task && record.source === 'filesystem') {
      conflicts.push(conflict('DIRECTOR_TASK_MISSING', 'error', '方案引用的导演任务在导演数据目录中不存在', { directorTaskId: taskId }));
    }
    if (task && plan?.projectId) {
      const key = String(task.idempotencyKey ?? '');
      const tags = Array.isArray(task.tags) ? task.tags : [];
      const mention = key.includes(plan.projectId) || tags.includes(plan.projectId);
      if (!mention) {
        conflicts.push(conflict('DIRECTOR_TASK_PROJECT_UNVERIFIED', 'info', '导演任务未携带项目标识，无法用强证据确认归属', { directorTaskId: taskId, projectId: plan.projectId }));
      }
    }
    return {
      taskId,
      status: task ? 'resolved' : (record.source === 'not_checked' ? 'not_checked' : 'unknown'),
      source: record.source,
      state: task?.state ?? null,
      phase: task?.phase ?? null,
      planState: task?.planState ?? null,
      planVersion: task?.planVersion ?? null,
      failure: task?.failure ?? null,
      usage: task?.usage ?? null,
      createdAt: task?.createdAt ?? null,
      updatedAt: task?.updatedAt ?? null,
      parentTaskId: task?.parentTaskId ?? null,
      targetShotId: task?.targetShotId ?? null,
      task,
      conflicts,
    };
  }

  function warningsFromOps(opsMatch, job, plan) {
    const conflicts = [];
    const w4 = opsMatch.strong.filter(task => task.workflowId === 'W4');
    const w5 = opsMatch.strong.filter(task => task.workflowId === 'W5');
    const w2 = opsMatch.strong.filter(task => task.workflowId === 'W2');
    if (opsMatch.available && !opsMatch.strong.length && (job.input?.projectId || plan)) {
      conflicts.push(conflict('OPS_LINK_MISSING', 'warn', '任务没有任何 ops 工作流执行记录可对账', { job: job.id }));
    }
    for (const task of w4) {
      const studio = task.stages?.monitor?.data?.studio_status;
      if (studio && studio !== job.status && task.status !== 'pending') {
        conflicts.push(conflict('OPS_STUDIO_STATUS_DIVERGENCE', 'error', 'ops W4 记录的 studio 状态与当前任务状态不一致', { job: job.id, opsTask: task.id, opsStudioStatus: studio, studioStatus: job.status }));
      }
    }
    if (w5.length && !job.review) {
      conflicts.push(conflict('REVIEW_HUMAN_NOT_MIRRORED', 'warn', 'ops 已有 W5 评审记录，studio 任务没有评审对象', { job: job.id, opsTask: w5.map(task => task.id) }));
    }
    if (w2.length && plan && w2.some(task => task.stages?.plan_save?.data?.plan_version_id !== plan.id)) {
      conflicts.push(conflict('OPS_PLAN_VERSION_DIVERGENCE', 'error', 'ops W2 保存的方案版本与任务引用的方案不一致', { job: job.id, planId: plan.id, w2: w2.map(task => task.id) }));
    }
    return conflicts;
  }

  async function jobView(jobId, options = {}) {
    const all = data();
    const job = all.jobs.find(item => item.id === jobId);
    if (!job) {
      const error = new Error('任务不存在');
      error.status = 404;
      throw error;
    }
    const plan = job.input?.planVersionId ? all.plans.find(item => item.id === job.input.planVersionId) : null;
    const projectRecord = job.input?.projectId ? all.projects.find(item => item.id === job.input.projectId) : null;
    const script = job.input?.scriptVersionId ? all.scripts.find(item => item.id === job.input.scriptVersionId) : null;
    const ops = readOps();
    const opsMatch = matchOps(ops, {
      jobId: job.id, planId: job.input?.planVersionId, directorTaskId: job.input?.directorTaskId ?? plan?.directorTaskId, projectId: job.input?.projectId,
    });
    const artifacts = await artifactsFor(job, runtime, true);
    const opsReview = humanReviewFromOps(opsMatch, job.id, plan?.id);
    const review = reviewView(job, artifacts, { opsReview });
    const jobState = jobStatusView(job, artifacts, { review });
    const director = await directorLink(job.input?.directorTaskId ?? plan?.directorTaskId, plan, options);
    const linkedTasks = opsMatch.strong
      .slice()
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
      .map(opsTaskView);
    const conflicts = [
      ...jobConflicts(job, { projectIds: all.projectIds, plan, script }),
      ...(plan ? planConflicts(plan, { planIds: all.planIds, jobIds: all.jobIds, siblingPlans: all.plans }) : []),
      ...review.conflicts,
      ...jobState.conflicts,
      ...warningsFromOps(opsMatch, job, plan),
      ...director.conflicts,
    ];
    if (conflicts.some(item => item.code === 'JOB_PLAN_UNKNOWN')) {
      conflicts.push(conflict('JOB_VERSION_BROKEN', 'error', '无法建立创作版本链路：planVersionId 指向不存在的方案', { job: job.id }));
    }
    return {
      schemaVersion: STATE_SCHEMA,
      model: 'v1',
      generatedAt: new Date().toISOString(),
      refs: baseRefs(job, plan, projectRecord, script),
      state: {
        job: jobState.businessStatus,
        technicalStatus: jobState.technicalStatus,
        failureKind: jobState.failureKind,
        resumeFrom: jobState.resumeFrom,
        projectStatus: projectRecord ? projectStatusView(projectRecord, {
          scripts: all.scripts.filter(item => item.projectId === projectRecord.id),
          plans: all.plans.filter(item => item.projectId === projectRecord.id),
          jobs: all.jobs.filter(item => item.input?.projectId === projectRecord.id),
        }).status : null,
        review: {
          techStatus: review.techStatus, techAuthority: review.techAuthority, techDetail: review.techDetail,
          artStatus: review.artStatus, artAuthority: review.artAuthority,
          humanStatus: review.humanStatus, humanAuthority: review.humanAuthority,
          overall: review.overall, blocking: review.blocking, verdict: review.verdict, gateDecision: review.gateDecision,
          report: review.report, evidence: review.evidence,
          humanNotes: review.humanNotes, humanAt: review.humanAt,
        },
        stages: stageView(job),
        succeededStages: succeededStageNames(job),
        nextStage: firstUnfinishedStage(job),
      },
      artifacts: {
        items: artifacts.items,
        final: artifacts.final,
        count: artifacts.items.filter(item => item.exists).length,
      },
      links: {
        directorTask: {
          taskId: director.taskId, status: director.status, source: director.source, state: director.state,
          phase: director.phase, planState: director.planState, planVersion: director.planVersion,
          failure: director.failure, usage: director.usage, targetShotId: director.targetShotId,
        },
        opsTasks: linkedTasks,
        opsAvailable: opsMatch.available,
        opsPath: opsMatch.path,
        opsStrongCount: opsMatch.strong.length,
        opsWeakCount: opsMatch.weak.length,
        execution: { id: job.execution ?? null, source: 'studio.job.execution', note: 'n8n execution id，仅作执行追踪' },
      },
      history: listEventsFor(job.id, options.eventLimit ?? 60),
      conflicts: dedupeConflicts(conflicts),
      status: job.status,
    };
  }

  function listEventsFor(jobId, limit = 60) {
    try {
      return db.prepare('SELECT * FROM state_events WHERE job_id=? ORDER BY at DESC LIMIT ?').all(jobId, limit)
        .map(row => ({ ...row, detail: parseJson(row.detail, null) }));
    } catch { return []; }
  }

  async function versionView(planId, options = {}) {
    const all = data();
    const plan = all.plans.find(item => item.id === planId);
    if (!plan) {
      const error = new Error('方案版本不存在');
      error.status = 404;
      throw error;
    }
    const projectRecord = all.projects.find(item => item.id === plan.projectId) ?? null;
    const script = plan.scriptVersionId ? all.scripts.find(item => item.id === plan.scriptVersionId) ?? null : null;
    const jobs = all.jobs.filter(job => job.input?.planVersionId === plan.id);
    const siblings = all.plans.filter(item => item.projectId === plan.projectId);
    const children = all.plans.filter(item => item.parentId === plan.id);
    const ops = readOps();
    const opsForPlan = matchOps(ops, { planId: plan.id, directorTaskId: plan.directorTaskId, projectId: plan.projectId });
    const jobViews = [];
    for (const job of jobs) jobViews.push(await jobView(job.id, options));
    const shots = shotView(plan);
    const director = await directorLink(plan.directorTaskId, plan, options);
    const conflicts = [
      ...planConflicts(plan, { planIds: all.planIds, jobIds: all.jobIds, siblingPlans: siblings }),
      ...jobViews.flatMap(view => view.conflicts.map(item => ({ ...item, refs: { ...item.refs, job: view.refs.jobId } }))),
      ...director.conflicts,
    ];
    const reviews = jobViews.map(view => ({
      jobId: view.refs.jobId,
      businessStatus: view.state.job,
      techStatus: view.state.review.techStatus,
      artStatus: view.state.review.artStatus,
      humanStatus: view.state.review.humanStatus,
      authority: { tech: view.state.review.techAuthority, art: view.state.review.artAuthority, human: view.state.review.humanAuthority },
      report: view.state.review.report,
      evidence: view.state.review.evidence,
      conflicts: view.conflicts,
    }));
    const reworkRequests = [
      ...jobs.filter(job => job.parent).map(job => ({
        requestId: job.id,
        source: 'studio.job.revise',
        parentJobId: job.parent.id,
        parentVersionId: plan.id,
        regenerateShots: job.parent.regenerate ?? [],
        reason: null,
        notes: null,
        createdAt: job.created ?? null,
      })),
      ...jobs.filter(job => Array.isArray(job.notes) && job.notes.length).map(job => ({
        requestId: `${job.id}:notes`,
        source: 'studio.job.notes',
        parentJobId: job.id,
        parentVersionId: plan.id,
        regenerateShots: [],
        reason: null,
        notes: job.notes,
        createdAt: job.updated ?? null,
      })),
    ];
    const status = versionStatusView(plan, jobViews.map(view => ({ id: view.refs.jobId, businessStatus: view.state.job })));
    return {
      schemaVersion: STATE_SCHEMA,
      model: 'v1',
      generatedAt: new Date().toISOString(),
      refs: {
        projectId: plan.projectId, scriptVersionId: plan.scriptVersionId ?? null,
        versionId: plan.id, planId: plan.id, directorTaskId: director.taskId,
        project: projectRecord ? { id: projectRecord.id, name: projectRecord.name } : null,
        script: script ? scriptSummary(script) : null,
      },
      version: {
        ...planSummary(plan),
        status: status.status,
        planStatus: plan.status,
        parent: plan.parentId ? all.plans.find(item => item.id === plan.parentId) ? planSummary(all.plans.find(item => item.id === plan.parentId)) : null : null,
        children: children.map(planSummary),
        siblingCount: siblings.length,
        isLatest: siblings.slice().sort((a, b) => Number(b.versionNo) - Number(a.versionNo))[0]?.id === plan.id,
      },
      shots,
      jobs: jobViews.map(view => ({ jobId: view.refs.jobId, state: view.state.job, technicalStatus: view.state.technicalStatus, review: view.state.review, createdAt: view.refs.jobId ? jobs.find(job => job.id === view.refs.jobId)?.created : null })),
      reviews,
      reworkRequests,
      artifacts: {
        planDsl: { path: `jobs/${plan.id}/dsl.json`, exists: false, note: '方案 DSL 存于 SQLite；预览帧在 preview 字段' },
        preview: plan.preview ?? null,
        jobs: jobViews.map(view => ({ jobId: view.refs.jobId, items: view.artifacts.items, final: view.artifacts.final })),
      },
      directorTask: {
        taskId: director.taskId, status: director.status, state: director.state, failure: director.failure,
        planState: director.planState, planVersion: director.planVersion, parentTaskId: director.parentTaskId,
      },
      ops: { available: opsForPlan.available, strongCount: opsForPlan.strong.length, tasks: opsForPlan.strong.map(opsTaskView) },
      conflicts: dedupeConflicts(conflicts),
    };
  }

  async function projectView(projectId, options = {}) {
    const all = data();
    const record = all.projects.find(item => item.id === projectId);
    if (!record) {
      const error = new Error('项目不存在');
      error.status = 404;
      throw error;
    }
    const scripts = all.scripts.filter(item => item.projectId === projectId).sort((a, b) => Number(a.versionNo) - Number(b.versionNo));
    const plans = all.plans.filter(item => item.projectId === projectId).sort((a, b) => Number(a.versionNo) - Number(b.versionNo));
    const jobs = all.jobs.filter(item => item.input?.projectId === projectId);
    const ops = readOps();
    const opsForProject = matchOps(ops, { projectId });
    const directorTasks = [];
    for (const plan of plans) {
      if (!plan.directorTaskId) continue;
      const link = await directorLink(plan.directorTaskId, plan, options);
      if (link.taskId) directorTasks.push({ taskId: link.taskId, status: link.status, state: link.state, planId: plan.id, failure: link.failure, targetShotId: link.targetShotId });
    }
    const jobStates = [];
    for (const job of jobs) {
      const jobPlan = plans.find(plan => plan.id === job.input?.planVersionId) ?? null;
      const jobScript = scripts.find(script => script.id === job.input?.scriptVersionId) ?? null;
      const jobOps = matchOps(ops, {
        jobId: job.id, planId: jobPlan?.id, directorTaskId: job.input?.directorTaskId ?? jobPlan?.directorTaskId, projectId,
      });
      const artifacts = await artifactsFor(job, runtime, false);
      const opsReview = humanReviewFromOps(jobOps, job.id, jobPlan?.id);
      const review = reviewView(job, artifacts, { opsReview });
      const state = jobStatusView(job, artifacts, { review });
      jobStates.push({
        jobId: job.id, versionId: job.input?.planVersionId ?? null, status: job.status,
        businessStatus: state.businessStatus, failureKind: state.failureKind, review,
        created: job.created,
        conflicts: [...jobConflicts(job, { projectIds: all.projectIds, plan: jobPlan, script: jobScript })],
      });
    }
    const stateSummary = projectStatusView(record, { scripts, plans, jobs: jobStates, directorTasks });
    const conflicts = [
      ...jobStates.flatMap(job => job.conflicts),
      ...plans.flatMap(plan => planConflicts(plan, { planIds: all.planIds, jobIds: all.jobIds, siblingPlans: all.plans })),
    ];
    return {
      schemaVersion: STATE_SCHEMA,
      model: 'v1',
      generatedAt: new Date().toISOString(),
      project: { id: record.id, name: record.name, brief: record.brief, archived: record.archived, createdAt: record.createdAt, updatedAt: record.updatedAt },
      state: stateSummary,
      scripts: scripts.map(scriptSummary),
      versions: plans.map(plan => ({
        ...planSummary(plan),
        jobs: jobStates.filter(job => job.versionId === plan.id).map(job => job.jobId),
        status: (() => {
          const view = versionStatusView(plan, jobStates.filter(job => job.versionId === plan.id).map(job => ({ id: job.jobId, businessStatus: job.businessStatus })));
          return view.status;
        })(),
      })),
      jobs: jobStates.map(job => ({
        jobId: job.jobId, versionId: job.versionId, status: job.status, businessStatus: job.businessStatus,
        failureKind: job.failureKind,
        review: { techStatus: job.review.techStatus, artStatus: job.review.artStatus, humanStatus: job.review.humanStatus, overall: job.review.overall },
        created: job.created,
      })),
      directorTasks,
      ops: { available: opsForProject.available, strongCount: opsForProject.strong.length, weakCount: opsForProject.weak.length },
      conflicts: dedupeConflicts(conflicts),
    };
  }

  async function projectsView() {
    const all = data();
    return all.projects.map(record => {
      const scripts = all.scripts.filter(item => item.projectId === record.id);
      const plans = all.plans.filter(item => item.projectId === record.id);
      const jobs = all.jobs.filter(item => item.input?.projectId === record.id);
      return {
        projectId: record.id,
        name: record.name,
        archived: Boolean(record.archived),
        status: projectStatusView(record, { scripts, plans, jobs }).status,
        scriptCount: scripts.length,
        versionCount: plans.length,
        jobCount: jobs.length,
        latestVersion: plans.slice().sort((a, b) => Number(b.versionNo) - Number(a.versionNo))[0]?.id ?? null,
        updatedAt: record.updatedAt ?? record.createdAt ?? null,
      };
    });
  }

  async function reviewQueue() {
    const all = data();
    const ops = readOps();
    const items = [];
    for (const job of all.jobs) {
      const artifacts = await artifactsFor(job, runtime, false);
      const plan = job.input?.planVersionId ? all.plans.find(item => item.id === job.input.planVersionId) : null;
      const opsMatch = matchOps(ops, { jobId: job.id, planId: plan?.id, directorTaskId: job.input?.directorTaskId ?? plan?.directorTaskId, projectId: job.input?.projectId });
      const opsReview = humanReviewFromOps(opsMatch, job.id, plan?.id);
      const review = reviewView(job, artifacts, { opsReview });
      const state = jobStatusView(job, artifacts, { review });
      const pending = review.techStatus === 'pass' && review.humanStatus === 'pending';
      if (!pending && state.businessStatus !== 'needs_review') continue;
      const project = job.input?.projectId ? all.projects.find(item => item.id === job.input.projectId) : null;
      items.push({
        jobId: job.id,
        projectId: job.input?.projectId ?? null,
        projectName: project?.name ?? null,
        versionId: plan?.id ?? null,
        versionLabel: plan ? `v${plan.versionNo}` : null,
        businessStatus: state.businessStatus,
        techStatus: review.techStatus,
        artStatus: review.artStatus,
        humanStatus: review.humanStatus,
        humanAuthority: review.humanAuthority,
        opsTasks: opsMatch.strong.filter(task => task.workflowId === 'W5').map(task => ({ taskId: task.id, status: task.status, decision: task.confirm?.decision ?? null })),
        final: artifacts.items.find(item => item.kind === 'final_video') ?? null,
        createdAt: job.created,
        nextAction: 'open_review',
      });
    }
    // ops W5 待人工门但 studio 尚未建评审对象：作为孤儿待办列出，不挂到任何项目。
    for (const task of ops.tasks.filter(item => item.workflowId === 'W5' && item.status === 'waiting_approval')) {
      const jobId = task.input?.job_id ?? null;
      if (jobId && all.jobIds.has(jobId)) continue;
      items.push({
        jobId, projectId: task.projectId ?? null, projectName: null, versionId: null, versionLabel: null,
        businessStatus: 'needs_review', techStatus: 'unknown', artStatus: 'unknown', humanStatus: 'pending',
        humanAuthority: 'ops.w5.gate', opsTasks: [{ taskId: task.id, status: task.status, decision: null }],
        final: null, createdAt: task.createdAt, nextAction: 'confirm_ops_gate', orphan: true,
      });
    }
    return {
      schemaVersion: STATE_SCHEMA, model: 'v1', generatedAt: new Date().toISOString(),
      count: items.length,
      byProject: Object.fromEntries([...new Set(items.map(item => item.projectId ?? 'unlinked'))].map(key => [key, items.filter(item => (item.projectId ?? 'unlinked') === key).length])),
      items,
    };
  }

  async function consistency() {
    const all = data();
    const ops = readOps();
    const conflicts = [];
    const checks = [];
    const seen = new Map();
    for (const job of all.jobs) {
      const plan = job.input?.planVersionId ? all.plans.find(item => item.id === job.input.planVersionId) : null;
      const script = job.input?.scriptVersionId ? all.scripts.find(item => item.id === job.input.scriptVersionId) : null;
      const opsMatch = matchOps(ops, { jobId: job.id, planId: plan?.id, directorTaskId: job.input?.directorTaskId ?? plan?.directorTaskId, projectId: job.input?.projectId });
      const artifacts = await artifactsFor(job, runtime, false);
      const review = reviewView(job, artifacts, { opsReview: humanReviewFromOps(opsMatch, job.id, plan?.id) });
      const state = jobStatusView(job, artifacts, { review });
      const items = [
        ...jobConflicts(job, { projectIds: all.projectIds, plan, script }),
        ...jobStateConflicts(review, state),
        ...warningsFromOps(opsMatch, job, plan),
      ];
      for (const item of items) { conflicts.push({ ...item, refs: { ...item.refs, job: job.id } }); }
    }
    for (const plan of all.plans) {
      for (const item of planConflicts(plan, { planIds: all.planIds, jobIds: all.jobIds, siblingPlans: all.plans })) {
        conflicts.push({ ...item, refs: { ...item.refs, plan: plan.id } });
      }
    }
    // 同一 directorTaskId 重复建方案 = 重复业务写入
    const byDirector = new Map();
    for (const plan of all.plans.filter(item => item.directorTaskId)) {
      byDirector.set(plan.directorTaskId, [...(byDirector.get(plan.directorTaskId) ?? []), plan.id]);
    }
    const duplicatePlans = [...byDirector.entries()].filter(([, ids]) => ids.length > 1);
    for (const [taskId, ids] of duplicatePlans) {
      conflicts.push(conflict('PLAN_DUPLICATE_WRITE', 'error', '同一个导演任务被写成多个方案版本', { directorTaskId: taskId, planIds: ids }));
    }
    // 多个项目并行任务不能串联：检查 job 的 project/plan/script 一致性已覆盖；此处检查同一 idempotency 跨项目
    checks.push({ id: 'projects', status: 'pass', detail: `${all.projects.length} 个项目` });
    checks.push({ id: 'jobs', status: 'pass', detail: `${all.jobs.length} 个任务` });
    checks.push({ id: 'plans', status: 'pass', detail: `${all.plans.length} 个创作版本` });
    checks.push({ id: 'duplicate-plan-per-director-task', status: duplicatePlans.length ? 'fail' : 'pass', detail: `重复 ${duplicatePlans.length} 组` });
    checks.push({ id: 'ops-readable', status: ops.available ? 'pass' : 'warn', detail: ops.available ? `${ops.tasks.length} 条任务` : ops.error });
    checks.push({ id: 'job-project-unlinked', status: 'pass', detail: `${all.jobs.filter(job => !job.input?.projectId).length} 个历史任务 unlinked（保留只读，不归属任何项目）` });
    const unique = dedupeConflicts(conflicts);
    const grouped = Object.fromEntries([...new Set(unique.map(item => item.code))].map(code => {
      const list = unique.filter(item => item.code === code);
      return [code, { code, severity: list[0]?.severity ?? 'warn', count: list.length, samples: list.slice(0, 5) }];
    }));
    return {
      schemaVersion: STATE_SCHEMA, model: 'v1', generatedAt: new Date().toISOString(),
      ok: !unique.some(item => item.severity === 'error'),
      counts: { projects: all.projects.length, scripts: all.scripts.length, plans: all.plans.length, jobs: all.jobs.length, conflicts: unique.length },
      checks,
      conflicts: grouped,
      all: unique,
    };
  }

  function jobStateConflicts(review, state) {
    const list = [];
    for (const item of review.conflicts ?? []) list.push(item);
    for (const item of state.conflicts ?? []) list.push(item);
    return list;
  }

  return {
    schema: STATE_SCHEMA,
    enabled,
    authority: {
      project: 'studio.sqlite.projects', script: 'studio.sqlite.script_versions', version: 'studio.sqlite.plan_versions',
      plan: 'studio.sqlite.plan_versions', job: 'studio.sqlite.jobs', stage: 'studio.sqlite.jobs(stages)',
      technicalReview: 'studio.sqlite.jobs(review) + .studio-runtime/jobs/<id>/quality.json|review-l1.json',
      humanReview: 'ops.sqlite.tasks(W5).confirm（唯一人工门写入点，按 job_id 强关联）',
      artReview: 'studio.sqlite.jobs(review.semantic)；无视觉能力时 blocked',
      artifact: '.studio-runtime（只读存在性，不代表通过）',
      execution: 'n8n execution id（仅追踪）',
      ops: 'ops.sqlite.tasks（只读观察，不提供最终业务状态）',
      director: 'director task.json / 17861（只读观察创作过程）',
    },
    eventContract: {
      table: 'state_events',
      fields: ['id', 'at', 'type', 'project_id', 'version_id', 'plan_id', 'job_id', 'execution_id', 'stage', 'attempt', 'status', 'error_code', 'actor', 'detail'],
      types: ['project.created', 'script.created', 'plan.created', 'plan.reused', 'plan.status.changed', 'job.created', 'job.dispatched', 'job.stage.started', 'job.stage.succeeded', 'job.stage.failed', 'job.stage.reused', 'job.stage.discarded_late', 'job.cancelled', 'job.retry.requested', 'job.interrupted', 'review.recorded'],
    },
    meta() {
      return {
        schemaVersion: STATE_SCHEMA, model: 'v1', enabled,
        authority: this.authority, eventContract: this.eventContract,
        entities: ['Project', 'Script', 'CreativeVersion', 'DirectorPlan', 'Shot', 'Job', 'StageExecution', 'Artifact', 'Review', 'ReworkRequest'],
        entrypoints: ['GET /api/state/meta', 'GET /api/state/projects', 'GET /api/state/projects/:projectId', 'GET /api/state/versions/:planId', 'GET /api/state/jobs/:jobId', 'GET /api/state/reviews', 'GET /api/state/consistency'],
        idSemantics: {
          projectId: 'studio.projects.id',
          scriptVersionId: 'studio.script_versions.id，必须与 projectId 一致',
          versionId: '= planId（创作版本与方案版本当前一对一，禁止填 jobId）',
          planId: 'studio.plan_versions.id',
          jobId: 'studio.jobs.id',
          executionId: 'n8n execution.id，仅执行追踪',
          directorTaskId: 'director task id，仅创作过程',
        },
      };
    },
    jobView, versionView, projectView, projectsView, reviewQueue, consistency,
    readOps, matchOps,
  };
}
