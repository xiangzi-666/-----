// T1-2 统一业务读取（读模型 v1）。
// 权威原则：
// - Studio SQLite 是项目、剧本、创作版本（方案）、任务、阶段、技术评审、产物记录的唯一权威。
// - Ops SQLite 只作为“工作流执行记录 / 人工终审门”的只读观察源，必须按强 ID 关联，禁止按项目猜。
// - Director 任务目录/HTTP 只作为创作过程状态观察源；不可用时标记 unknown，不伪造。
// - 文件系统只证明产物存在，不证明通过审核。
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  conflict, jobConflicts, planConflicts, shotView, reviewView, jobStatusView, versionStatusView, projectStatusView,
  PLAN_STATUSES, STAGE_STATUSES, succeededStageNames, firstUnfinishedStage,
} from './businessState.mjs';

export const STATE_SCHEMA = 'state-read-model/1';

const JOB_FILE_KINDS = [
  ['plan', 'plan.json', 'plan'],
  ['binding', 'binding.json', 'plan'],
  ['timeline', 'timeline.json', 'plan'],
  ['director_validation', 'director-validation.json', 'plan'],
  ['director_findings', 'director-findings.json', 'plan'],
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
    planFormat: plan.planFormat ?? (plan.binding && plan.timeline ? 'director-plan/1' : 'director-dsl/0.1'),
    planOrigin: plan.planOrigin ?? plan.source ?? 'manual',
    source: plan.source ?? 'manual',
    parentId: plan.parentId ?? null,
    scriptVersionId: plan.scriptVersionId ?? null,
    directorTaskId: plan.directorTaskId ?? null,
    directorRunId: plan.directorRunId ?? null,
    dslSha256: plan.dslSha256 ?? null,
    planSha256: plan.planSha256 ?? null,
    rework: plan.rework ? {
      requestId: plan.rework.requestId ?? null,
      parentPlanId: plan.rework.parentPlanId ?? null,
      parentVersionNo: plan.rework.parentVersionNo ?? null,
      targetShotId: plan.rework.targetShotId ?? null,
      source: plan.rework.source ?? null,
      otherShotsUnchanged: plan.rework.otherShotsUnchanged === true,
      parentUntouched: plan.rework.parentUntouched !== false,
      requestedAt: plan.rework.requestedAt ?? null,
    } : null,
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

function sha256File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function fileArtifact(runtime, id, [kind, name, group], options = {}) {
  const path = join(runtime, 'jobs', id, name);
  const details = await stat(path).catch(() => null);
  if (!details?.isFile()) return { kind, name, group, path: `jobs/${id}/${name}`, exists: false, bytes: 0, mtime: null, sha256: null };
  return {
    kind, name, group, path: `jobs/${id}/${name}`,
    exists: true, bytes: details.size, mtime: details.mtime.toISOString(),
    sha256: options.hash ? await sha256File(path).catch(() => null) : null,
  };
}

export function createStateModel({ db, runtime, project, env = process.env }) {
  const enabled = String(env.STUDIO_STATE_MODEL ?? 'v1') !== 'legacy';
  const opsDbPath = env.STUDIO_OPS_DB ?? join(project, '06_n8n调度', 'data', 'ops.sqlite');
  const directorTasksDir = env.STUDIO_DIRECTOR_TASKS_DIR ?? null;
  const artifactHashCache = new Map();

  async function cachedSha256(path, details) {
    const key = `${path}|${details.size}|${details.mtimeMs}`;
    if (artifactHashCache.has(key)) return artifactHashCache.get(key);
    const digest = await sha256File(path).catch(() => null);
    if (digest) {
      if (artifactHashCache.size > 200) artifactHashCache.clear();
      artifactHashCache.set(key, digest);
    }
    return digest;
  }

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

  function parseField(value, fallback) {
    if (typeof value === 'string') return parseJson(value, fallback);
    return value ?? fallback;
  }

  function mapOpsTask(row) {
    return {
      id: row.task_id ?? row.id,
      workflowId: row.workflow_id ?? row.workflowId ?? null,
      projectId: row.project_id ?? row.projectId ?? null,
      status: row.status,
      currentStage: row.current_stage ?? row.currentStage ?? null,
      triggerType: row.trigger_type ?? row.triggerType ?? null,
      startedAt: row.started_at ?? row.startedAt ?? null,
      finishedAt: row.finished_at ?? row.finishedAt ?? null,
      errorCode: row.error_code ?? row.errorCode ?? null,
      error: row.error ?? null,
      retryCount: row.retry_count ?? row.retryCount ?? 0,
      input: parseField(row.input, {}),
      stages: parseField(row.stages, {}),
      artifacts: parseField(row.artifact_refs ?? row.artifacts, []),
      confirm: parseField(row.confirm, {}),
      parentTaskId: row.parent_task_id ?? row.parentTaskId ?? null,
      createdAt: row.created_at ?? row.createdAt ?? null,
      updatedAt: row.updated_at ?? row.updatedAt ?? null,
    };
  }

  /**
   * Ops 业务库优先；Studio 容器无法跨 Windows bind mount 读 WAL 时，
   * 通过本机 Ops 内部 API 读取同一份任务摘要。两条路径都不写 Ops 库。
   */
  async function readOps() {
    if (!existsSync(opsDbPath)) return { available: false, path: opsDbPath, tasks: [], error: 'ops.sqlite 不存在' };
    let ops = null;
    try {
      ops = new DatabaseSync(opsDbPath, { readOnly: true });
      const tasks = ops.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT 500').all().map(mapOpsTask);
      return { available: true, path: opsDbPath, source: 'sqlite', tasks, error: null };
    } catch (error) {
      const dbError = String(error.message ?? error);
      const base = String(env.STUDIO_OPS ?? env.STUDIO_OPS_FALLBACK ?? 'http://127.0.0.1:8788').replace(/\/+$/, '');
      const tokenFile = join(project, '06_n8n调度', 'data', 'ops.token');
      let token = '';
      try { token = String(readFileSync(tokenFile, 'utf8')).trim(); } catch { token = ''; }
      if (!token) return { available: false, path: opsDbPath, tasks: [], error: dbError };
      try {
        const response = await fetch(`${base}/internal/ops/tasks?limit=500`, {
          headers: { 'x-ops-key': token },
          signal: AbortSignal.timeout(5000),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !Array.isArray(payload.tasks)) {
          return { available: false, path: opsDbPath, tasks: [], error: `${dbError}; ops http ${response.status}` };
        }
        const tasks = payload.tasks.map(mapOpsTask);
        return { available: true, path: base, source: 'http', tasks, error: null };
      } catch (httpError) {
        return { available: false, path: opsDbPath, tasks: [], error: `${dbError}; ${String(httpError.message ?? httpError)}` };
      }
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

  function opsPlanId(task) {
    return task.input?.plan_version_id ?? task.stages?.plan_save?.data?.plan_version_id ?? null;
  }

  function normalizeSha(value) {
    const text = String(value ?? '').trim().toLowerCase();
    return /^[a-f0-9]{64}$/.test(text) ? text : null;
  }

  function reviewBindingConflict(code, message, refs, severity = 'error') {
    return conflict(code, severity, message, refs);
  }

  /**
   * 人工终审只接受 ops W5，并且必须同时满足：
   * - input.job_id 严格等于当前任务；
   * - projectId / plan_version_id 不冲突；
   * - 若 W5 声明成片 sha256，必须与当前成片一致；
   * - 审核时间不得早于当前成片生成/捕获时间（同 job 重新生成后旧结论失效）；
   * - 不带 job_id 的 plan-only W5 只能作为 unbound 历史证据，不能批准任何任务。
   */
  function humanReviewFromOps(opsMatch, job, plan, artifacts) {
    if (!opsMatch?.available) return null;
    const jobId = job?.id ?? null;
    const planId = plan?.id ?? job?.input?.planVersionId ?? null;
    const projectId = job?.input?.projectId ?? null;
    const w5 = (opsMatch.tasks ?? []).filter(task => task.workflowId === 'W5' && task.confirm?.decision);
    if (!w5.length) return null;

    const strictJob = jobId ? w5.filter(task => task.input?.job_id === jobId) : [];
    const samePlan = planId ? w5.filter(task => opsPlanId(task) === planId) : [];
    const planOnly = samePlan.filter(task => !task.input?.job_id);
    const otherJob = samePlan.filter(task => task.input?.job_id && task.input?.job_id !== jobId);

    if (!strictJob.length) {
      const conflicts = [];
      if (otherJob.length) {
        conflicts.push(reviewBindingConflict('REVIEW_HUMAN_OTHER_JOB', '同一方案下存在绑定其他任务的 W5 结论，未证明属于当前任务，禁止套用', {
          job: jobId, planId, otherJobIds: otherJob.map(task => task.input.job_id), opsTasks: otherJob.map(task => task.id),
        }, 'warn'));
      }
      if (planOnly.length) {
        conflicts.push(reviewBindingConflict('REVIEW_HUMAN_PLAN_ONLY_UNBOUND', 'W5 没有 input.job_id，只能作为 unbound 历史证据，不能自动批准任务', {
          job: jobId, planId, opsTasks: planOnly.map(task => task.id),
        }, 'warn'));
      }
      if (!conflicts.length) return null;
      const latest = samePlan.slice().sort((a, b) => String(a.updatedAt ?? '').localeCompare(String(b.updatedAt ?? ''))).at(-1);
      return {
        taskId: latest?.id ?? null,
        decision: latest?.confirm?.decision ?? null,
        notes: latest?.confirm?.notes ?? null,
        by: latest?.confirm?.by ?? null,
        decidedAt: latest?.confirm?.decided_at ?? null,
        stage: latest?.confirm?.stage ?? null,
        bound: false,
        artifact: null,
        conflicts,
      };
    }

    const relevant = strictJob
      .filter(task => !projectId || !task.projectId || task.projectId === projectId)
      .sort((a, b) => String(a.confirm?.decided_at ?? a.updatedAt ?? '').localeCompare(String(b.confirm?.decided_at ?? b.updatedAt ?? '')));
    if (!relevant.length) {
      return {
        taskId: strictJob.at(-1)?.id ?? null,
        decision: strictJob.at(-1)?.confirm?.decision ?? null,
        decidedAt: strictJob.at(-1)?.confirm?.decided_at ?? null,
        bound: false,
        artifact: null,
        conflicts: [reviewBindingConflict('REVIEW_HUMAN_PROJECT_MISMATCH', 'W5 绑定了当前任务，但 projectId 属于另一个项目，禁止跨项目套用', {
          job: jobId, expectedProjectId: projectId, opsProjectIds: strictJob.map(task => task.projectId),
        })],
      };
    }
    const latest = relevant.at(-1);
    const conflicts = [];
    if (latest.input?.plan_version_id && planId && latest.input.plan_version_id !== planId) {
      conflicts.push(reviewBindingConflict('REVIEW_HUMAN_PLAN_MISMATCH', 'W5 的 plan_version_id 与当前任务方案不一致', {
        job: jobId, planId, opsPlanId: latest.input.plan_version_id, opsTask: latest.id,
      }));
    }
    if (latest.projectId && projectId && latest.projectId !== projectId) {
      conflicts.push(reviewBindingConflict('REVIEW_HUMAN_PROJECT_MISMATCH', 'W5 的 projectId 与当前任务项目不一致', {
        job: jobId, projectId, opsProjectId: latest.projectId, opsTask: latest.id,
      }));
    }

    const final = artifacts?.final ?? null;
    const recorded = job?.finalArtifact ?? null;
    if (!final?.exists) {
      conflicts.push(reviewBindingConflict('REVIEW_HUMAN_ARTIFACT_MISSING', '当前任务没有最终成片，人工结论不能证明该成片通过', { job: jobId, opsTask: latest.id }));
    }
    const recordedMatches = Boolean(recorded && final?.exists && Number(recorded.bytes) === Number(final.bytes) && recorded.mtime === final.mtime);
    if (recorded && final?.exists && !recordedMatches) {
      conflicts.push(reviewBindingConflict('REVIEW_ARTIFACT_IDENTITY_DRIFT', '成片在采集身份后发生变化，不能用旧审核或旧指纹证明当前文件', {
        job: jobId, recordedMtime: recorded.mtime, currentMtime: final.mtime, recordedBytes: recorded.bytes, currentBytes: final.bytes,
      }));
    }
    const artifact = final?.exists ? {
      path: final.path,
      bytes: final.bytes,
      mtime: final.mtime,
      sha256: final.sha256 ?? recorded?.sha256 ?? null,
      capturedAt: recorded?.capturedAt ?? final.mtime,
      batch: recorded?.batch ?? job?.batch ?? null,
    } : null;
    const claimedSha = normalizeSha(
      latest.input?.artifact_sha256 ?? latest.input?.final_sha256 ?? latest.input?.artifact?.sha256 ?? latest.input?.sha256,
    );
    const claimedRaw = latest.input?.artifact_sha256 ?? latest.input?.final_sha256 ?? latest.input?.artifact?.sha256 ?? latest.input?.sha256;
    if (claimedRaw && !claimedSha) {
      conflicts.push(reviewBindingConflict('REVIEW_HUMAN_ARTIFACT_HASH_INVALID', 'W5 声明的成片 sha256 格式非法，无法验证成片身份', { job: jobId, opsTask: latest.id }));
    } else if (claimedSha && !artifact?.sha256) {
      conflicts.push(reviewBindingConflict('REVIEW_HUMAN_ARTIFACT_HASH_UNVERIFIABLE', 'W5 声明了成片 sha256，但当前无法计算成片哈希', { job: jobId, opsTask: latest.id }));
    } else if (claimedSha && artifact?.sha256 && claimedSha !== artifact.sha256) {
      conflicts.push(reviewBindingConflict('REVIEW_HUMAN_STALE_ARTIFACT', 'W5 审核的成片 sha256 与当前成片不一致，旧审核不得自动批准', {
        job: jobId, opsTask: latest.id, opsSha256: claimedSha, currentSha256: artifact.sha256,
      }));
    }

    const decidedAt = latest.confirm?.decided_at ?? null;
    const decidedMs = decidedAt ? Date.parse(decidedAt) : NaN;
    if (!Number.isFinite(decidedMs)) {
      conflicts.push(reviewBindingConflict('REVIEW_HUMAN_TIME_MISSING', 'W5 缺少可解析的审核时间，无法证明结论晚于当前成片', { job: jobId, opsTask: latest.id }));
    } else if (artifact?.capturedAt) {
      const artifactMs = Date.parse(artifact.capturedAt);
      if (Number.isFinite(artifactMs) && artifactMs > decidedMs + 2000) {
        conflicts.push(reviewBindingConflict('REVIEW_HUMAN_STALE_ARTIFACT', '成片生成时间晚于人工审核时间，旧审核不得自动批准当前成片', {
          job: jobId, opsTask: latest.id, decidedAt, artifactAt: artifact.capturedAt,
        }));
      }
    }
    const claimedBatch = Number(latest.input?.job_batch ?? latest.input?.batch);
    if (Number.isInteger(claimedBatch) && Number.isInteger(job?.batch) && claimedBatch !== job.batch) {
      conflicts.push(reviewBindingConflict('REVIEW_HUMAN_BATCH_MISMATCH', 'W5 审核的执行批次与当前任务批次不一致', {
        job: jobId, opsTask: latest.id, opsBatch: claimedBatch, currentBatch: job.batch,
      }));
    }

    return {
      taskId: latest.id,
      decision: latest.confirm.decision,
      notes: latest.confirm.notes ?? null,
      by: latest.confirm.by ?? null,
      decidedAt,
      stage: latest.confirm.stage ?? null,
      bound: conflicts.length === 0,
      artifact,
      conflicts,
    };
  }

  async function artifactsFor(job, runtime, includeFrames = false) {
    const items = await Promise.all(JOB_FILE_KINDS.map(item => fileArtifact(runtime, job.id, item)));
    const finalPath = join(runtime, 'video', 'videos', `${job.id}.mp4`);
    const finalStat = await stat(finalPath).catch(() => null);
    items.push({
      kind: 'final_video', name: 'final.mp4', group: 'production', path: `video/videos/${job.id}.mp4`,
      exists: Boolean(finalStat?.isFile()), bytes: finalStat?.size ?? 0, mtime: finalStat?.mtime?.toISOString() ?? null,
      sha256: finalStat?.isFile() ? await cachedSha256(finalPath, finalStat) : null,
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

  function releasableArtifact(jobState) {
    const final = jobState.artifacts?.final;
    if (!jobState.review?.releaseEligible || !final?.exists) return null;
    return {
      projectId: jobState.projectId,
      versionId: jobState.versionId,
      jobId: jobState.jobId,
      path: final.path,
      bytes: final.bytes,
      sha256: final.sha256 ?? null,
      reviewTaskId: jobState.review.humanEvidence?.taskId ?? null,
      reviewedAt: jobState.review.humanAt ?? null,
    };
  }

  async function projectStateFor(record, all, ops = null) {
    ops = ops ?? await readOps();
    const scripts = all.scripts.filter(item => item.projectId === record.id);
    const plans = all.plans.filter(item => item.projectId === record.id);
    const jobs = all.jobs.filter(item => item.input?.projectId === record.id);
    const jobStates = [];
    for (const job of jobs) {
      const plan = plans.find(item => item.id === job.input?.planVersionId) ?? null;
      const script = scripts.find(item => item.id === job.input?.scriptVersionId) ?? null;
      const opsMatch = matchOps(ops, { jobId: job.id, planId: plan?.id, directorTaskId: job.input?.directorTaskId ?? plan?.directorTaskId, projectId: record.id });
      const artifacts = await artifactsFor(job, runtime, false);
      const review = reviewView(job, artifacts, { opsReview: humanReviewFromOps(opsMatch, job, plan, artifacts) });
      const state = jobStatusView(job, artifacts, { review });
      jobStates.push({
        jobId: job.id, projectId: record.id, versionId: job.input?.planVersionId ?? null,
        versionNo: plan?.versionNo ?? null, status: job.status,
        businessStatus: state.businessStatus, failureKind: state.failureKind, review, artifacts,
        created: job.created,
        conflicts: [...jobConflicts(job, { projectIds: all.projectIds, plan, script })],
      });
    }
    const releasableArtifacts = jobStates.map(releasableArtifact).filter(Boolean);
    const stateSummary = projectStatusView(record, { scripts, plans, jobs: jobStates, directorTasks: [], releasableArtifacts });
    return { scripts, plans, jobs, jobStates, releasableArtifacts, stateSummary };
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
    const ops = await readOps();
    const opsMatch = matchOps(ops, {
      jobId: job.id, planId: job.input?.planVersionId, directorTaskId: job.input?.directorTaskId ?? plan?.directorTaskId, projectId: job.input?.projectId,
    });
    const artifacts = await artifactsFor(job, runtime, true);
    const opsReview = humanReviewFromOps(opsMatch, job, plan, artifacts);
    const review = reviewView(job, artifacts, { opsReview });
    const jobState = jobStatusView(job, artifacts, { review });
    const projectSummary = projectRecord ? await projectStateFor(projectRecord, all, ops) : null;
    const director = await directorLink(job.input?.directorTaskId ?? plan?.directorTaskId, plan, options);
    const linkedTasks = opsMatch.strong
      .slice()
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
      .map(opsTaskView);
    const conflicts = [
      ...jobConflicts(job, { projectIds: all.projectIds, plan, script }),
      ...(plan ? planConflicts(plan, { planIds: all.planIds, jobIds: all.jobIds, jobs: all.jobs, siblingPlans: all.plans }) : []),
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
        projectStatus: projectSummary?.stateSummary?.status ?? null,
        batch: job.batch ?? null,
        finalArtifact: job.finalArtifact ?? null,
        artifactHistory: job.artifactHistory ?? [],
        reviewHistory: job.reviewHistory ?? [],
        review: {
          techStatus: review.techStatus, techAuthority: review.techAuthority, techDetail: review.techDetail,
          artStatus: review.artStatus, artAuthority: review.artAuthority,
          humanStatus: review.humanStatus, humanAuthority: review.humanAuthority,
          overall: review.overall, blocking: review.blocking, verdict: review.verdict, gateDecision: review.gateDecision,
          releaseEligible: review.releaseEligible, releaseBlockers: review.releaseBlockers,
          report: review.report, evidence: review.evidence,
          humanNotes: review.humanNotes, humanAt: review.humanAt, humanEvidence: review.humanEvidence,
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
    const ops = await readOps();
    const opsForPlan = matchOps(ops, { planId: plan.id, directorTaskId: plan.directorTaskId, projectId: plan.projectId });
    const jobViews = [];
    for (const job of jobs) jobViews.push(await jobView(job.id, options));
    const shots = shotView(plan);
    const director = await directorLink(plan.directorTaskId, plan, options);
    const conflicts = [
      ...planConflicts(plan, { planIds: all.planIds, jobIds: all.jobIds, jobs: all.jobs, siblingPlans: siblings }),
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
      ...children.filter(plan => plan.rework).map(plan => ({
        requestId: plan.rework.requestId ?? plan.id,
        source: plan.rework.source ?? 'manual-structured',
        parentJobId: plan.rework.parentJobId ?? null,
        parentVersionId: plan.rework.parentPlanId ?? plan.parentId ?? null,
        childVersionId: plan.id,
        targetShotId: plan.rework.targetShotId ?? null,
        changes: plan.rework.changes ?? [],
        otherShotsUnchanged: plan.rework.otherShotsUnchanged === true,
        parentUntouched: plan.rework.parentUntouched !== false,
        status: plan.status,
        createdAt: plan.createdAt ?? null,
      })),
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
      jobs: jobViews.map(view => ({
        jobId: view.refs.jobId, state: view.state.job, technicalStatus: view.state.technicalStatus,
        review: view.state.review, releaseEligible: view.state.review.releaseEligible,
        final: view.artifacts.final, batch: view.state.batch,
        createdAt: view.refs.jobId ? jobs.find(job => job.id === view.refs.jobId)?.created : null,
      })),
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
    const ops = await readOps();
    const rollup = await projectStateFor(record, all, ops);
    const { scripts, plans, jobStates, releasableArtifacts } = rollup;
    const directorTasks = [];
    for (const plan of plans) {
      if (!plan.directorTaskId) continue;
      const link = await directorLink(plan.directorTaskId, plan, options);
      if (link.taskId) directorTasks.push({ taskId: link.taskId, status: link.status, state: link.state, planId: plan.id, failure: link.failure, targetShotId: link.targetShotId });
    }
    const stateSummary = projectStatusView(record, { scripts, plans, jobs: jobStates, directorTasks, releasableArtifacts });
    const conflicts = [
      ...jobStates.flatMap(job => job.conflicts),
      ...plans.flatMap(plan => planConflicts(plan, { planIds: all.planIds, jobIds: all.jobIds, jobs: all.jobs, siblingPlans: all.plans })),
    ];
    return {
      schemaVersion: STATE_SCHEMA,
      model: 'v1',
      generatedAt: new Date().toISOString(),
      project: {
        id: record.id, name: record.name, brief: record.brief, archived: record.archived,
        activeVersionId: record.activeVersionId ?? null, createdAt: record.createdAt, updatedAt: record.updatedAt,
      },
      state: stateSummary,
      scripts: scripts.map(scriptSummary),
      versions: plans.map(plan => {
        const planJobs = jobStates.filter(job => job.versionId === plan.id);
        const view = versionStatusView(plan, planJobs.map(job => ({ id: job.jobId, businessStatus: job.businessStatus })));
        return {
          ...planSummary(plan),
          active: stateSummary.activeVersionId === plan.id,
          jobs: planJobs.map(job => job.jobId),
          jobCount: planJobs.length,
          releasableCount: planJobs.filter(job => job.review.releaseEligible).length,
          status: view.status,
        };
      }),
      jobs: jobStates.map(job => ({
        jobId: job.jobId, versionId: job.versionId, status: job.status, businessStatus: job.businessStatus,
        failureKind: job.failureKind,
        review: {
          techStatus: job.review.techStatus, artStatus: job.review.artStatus, humanStatus: job.review.humanStatus,
          overall: job.review.overall, releaseEligible: job.review.releaseEligible,
          humanAuthority: job.review.humanAuthority, humanEvidence: job.review.humanEvidence,
        },
        final: job.artifacts?.final ?? null,
        created: job.created,
      })),
      releasableArtifacts,
      directorTasks,
      ops: { available: ops.available, strongCount: matchOps(ops, { projectId }).strong.length, weakCount: matchOps(ops, { projectId }).weak.length },
      conflicts: dedupeConflicts(conflicts),
    };
  }

  async function projectsView() {
    const all = data();
    const ops = await readOps();
    const items = [];
    for (const record of all.projects) {
      const rollup = await projectStateFor(record, all, ops);
      items.push({
        projectId: record.id,
        name: record.name,
        archived: Boolean(record.archived),
        status: rollup.stateSummary.status,
        activeVersionId: rollup.stateSummary.activeVersionId,
        latestVersionId: rollup.stateSummary.latestVersionId,
        activeVersionSource: rollup.stateSummary.activeVersionSource,
        activeJobId: rollup.stateSummary.activeJobId,
        releasableCount: rollup.releasableArtifacts.length,
        scriptCount: rollup.scripts.length,
        versionCount: rollup.plans.length,
        jobCount: rollup.jobs.length,
        latestVersion: rollup.stateSummary.latestVersionId,
        updatedAt: record.updatedAt ?? record.createdAt ?? null,
      });
    }
    return items;
  }

  async function reviewQueue() {
    const all = data();
    const ops = await readOps();
    const items = [];
    for (const job of all.jobs) {
      const artifacts = await artifactsFor(job, runtime, false);
      const plan = job.input?.planVersionId ? all.plans.find(item => item.id === job.input.planVersionId) : null;
      const opsMatch = matchOps(ops, { jobId: job.id, planId: plan?.id, directorTaskId: job.input?.directorTaskId ?? plan?.directorTaskId, projectId: job.input?.projectId });
      const opsReview = humanReviewFromOps(opsMatch, job, plan, artifacts);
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
        releaseEligible: review.releaseEligible,
        releaseBlockers: review.releaseBlockers,
        humanEvidence: review.humanEvidence,
        opsTasks: opsMatch.strong.filter(task => task.workflowId === 'W5').map(task => ({ taskId: task.id, status: task.status, decision: task.confirm?.decision ?? null })),
        final: artifacts.final,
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
    const ops = await readOps();
    const conflicts = [];
    const checks = [];
    const seen = new Map();
    for (const job of all.jobs) {
      const plan = job.input?.planVersionId ? all.plans.find(item => item.id === job.input.planVersionId) : null;
      const script = job.input?.scriptVersionId ? all.scripts.find(item => item.id === job.input.scriptVersionId) : null;
      const opsMatch = matchOps(ops, { jobId: job.id, planId: plan?.id, directorTaskId: job.input?.directorTaskId ?? plan?.directorTaskId, projectId: job.input?.projectId });
      const artifacts = await artifactsFor(job, runtime, false);
      const review = reviewView(job, artifacts, { opsReview: humanReviewFromOps(opsMatch, job, plan, artifacts) });
      const state = jobStatusView(job, artifacts, { review });
      const items = [
        ...jobConflicts(job, { projectIds: all.projectIds, plan, script }),
        ...jobStateConflicts(review, state),
        ...warningsFromOps(opsMatch, job, plan),
      ];
      for (const item of items) { conflicts.push({ ...item, refs: { ...item.refs, job: job.id } }); }
    }
    for (const plan of all.plans) {
      for (const item of planConflicts(plan, { planIds: all.planIds, jobIds: all.jobIds, jobs: all.jobs, siblingPlans: all.plans })) {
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
      project: 'studio.sqlite.projects（activeVersionId 为项目当前版本权威；缺省按最新版本兜底并显式标记）',
      script: 'studio.sqlite.script_versions',
      version: 'studio.sqlite.plan_versions',
      plan: 'studio.sqlite.plan_versions',
      job: 'studio.sqlite.jobs',
      stage: 'studio.sqlite.jobs(stages)',
      technicalReview: 'studio.sqlite.jobs(review) + .studio-runtime/jobs/<id>/quality.json|review-l1.json',
      humanReview: 'ops.sqlite.tasks(W5).confirm（唯一人工门写入点，必须 input.job_id 严格相等；plan-only 只作 unbound 证据）',
      artReview: 'studio.sqlite.jobs(review.semantic)；无视觉能力时 blocked',
      artifact: '.studio-runtime（final sha256 + bytes + mtime + capturedAt，只证明身份，不证明通过）',
      release: 'review.releaseEligible：技术 pass + 艺术非 fail + ops W5 绑定通过 + 当前成片存在',
      execution: 'n8n execution id（仅追踪；重复回调必须同时匹配 dispatch 与 executionId）',
      ops: 'ops.sqlite.tasks（只读观察，不提供最终业务状态）',
      director: 'director task.json / 17861（只读观察创作过程）',
    },
    eventContract: {
      table: 'state_events',
      fields: ['id', 'at', 'type', 'project_id', 'version_id', 'plan_id', 'job_id', 'execution_id', 'stage', 'attempt', 'status', 'error_code', 'actor', 'detail'],
      types: ['project.created', 'project.active_version.changed', 'script.created', 'plan.created', 'plan.reused', 'plan.status.changed', 'job.created', 'job.dispatched', 'job.stage.started', 'job.stage.succeeded', 'job.stage.failed', 'job.stage.reused', 'job.stage.discarded_late', 'job.cancelled', 'job.retry.requested', 'job.interrupted', 'review.recorded', 'review.annotation.added', 'review.annotation.resolved', 'review.decision.recorded', 'review.exported', 'rework.plan.created', 'rework.director.requested', 'rework.production.started'],
    },
    meta() {
      return {
        schemaVersion: STATE_SCHEMA, model: 'v1', enabled,
        authority: this.authority, eventContract: this.eventContract,
        entities: ['Project', 'Script', 'CreativeVersion', 'DirectorPlan', 'Shot', 'Job', 'StageExecution', 'Artifact', 'Review', 'ReworkRequest'],
        entrypoints: ['GET /api/state/meta', 'GET /api/state/projects', 'GET /api/state/projects/:projectId', 'GET /api/state/versions/:planId', 'GET /api/state/jobs/:jobId', 'GET /api/state/reviews', 'GET /api/state/consistency', 'PUT /api/projects/:projectId/active-version'],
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
