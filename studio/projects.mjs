import { randomUUID, createHash } from 'node:crypto';
import { appendEvent, deleteRecord, getRecord, insertVersioned, listRecords, putRecord, readRev, saveVersioned, fail, transaction } from './db.mjs';
import { PLAN_STATUSES, assertPlanTransition } from './businessState.mjs';
import {
  DIRECTOR_PLAN_FORMAT, LEGACY_DSL_FORMAT, isDirectorPlanRecord,
  planBundleSha256, diffDirectorPlans, canonicalJson,
} from './planSupport.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const PLAN_STATUS = PLAN_STATUSES;

function now() { return new Date().toISOString(); }

/**
 * 镜头级返工元数据：只允许审片模块写入的已知字段，避免把任意对象塞进方案记录。
 * 完整影响报告（含逐镜头哈希）保留在 rework.report；父方案与父成片只读引用。
 */
function normalizeRework(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const text = (item, limit) => typeof item === 'string' ? item.slice(0, limit) : null;
  const parentFinal = value.parentFinal && typeof value.parentFinal === 'object' ? {
    sha256: /^[a-f0-9]{64}$/.test(String(value.parentFinal.sha256 ?? '')) ? String(value.parentFinal.sha256) : null,
    bytes: Number.isFinite(Number(value.parentFinal.bytes)) ? Number(value.parentFinal.bytes) : null,
    batch: Number.isFinite(Number(value.parentFinal.batch)) ? Number(value.parentFinal.batch) : null,
  } : null;
  const report = value.report && typeof value.report === 'object' ? value.report : null;
  return {
    schema: 'studio.rework/1',
    requestId: text(value.requestId, 80),
    source: ['manual-structured', 'director-agent'].includes(value.source) ? value.source : 'manual-structured',
    parentPlanId: text(value.parentPlanId, 36),
    parentVersionNo: Number.isFinite(Number(value.parentVersionNo)) ? Number(value.parentVersionNo) : null,
    parentJobId: text(value.parentJobId, 36),
    parentFinal,
    targetShotId: text(value.targetShotId, 80),
    instruction: text(value.instruction, 1000) ?? '',
    changes: Array.isArray(value.changes) ? value.changes.slice(0, 50) : [],
    impact: value.impact && typeof value.impact === 'object' ? value.impact : null,
    otherShotsUnchanged: value.otherShotsUnchanged === true,
    parentUntouched: value.parentUntouched !== false,
    annotations: Array.isArray(value.annotations) ? value.annotations.filter(item => typeof item === 'string').slice(0, 200) : [],
    requestedBy: text(value.requestedBy, 100),
    requestedAt: text(value.requestedAt, 40),
    report,
  };
}


function linkError(code, message, refs = {}) {
  const error = fail(409, message);
  error.code = code;
  error.refs = refs;
  return error;
}

/** 新写入方案↔任务关联的唯一校验：项目、方案、剧本、导演任务必须一致；历史孤立任务不得靠改 jobId 归入项目。 */
export function validatePlanJobLink(db, plan, jobId) {
  const job = getRecord(db, 'jobs', String(jobId));
  if (!uuid.test(String(jobId)) || !job) {
    const error = fail(400, 'jobId 无效：方案不能引用不存在的任务');
    error.code = 'PLAN_JOB_NOT_FOUND';
    throw error;
  }
  const input = job.input ?? {};
  if (!input.projectId) {
    throw linkError('PLAN_JOB_UNLINKED', '历史任务没有 projectId，不能通过修改 jobId 自动归入项目', { jobId, planId: plan.id });
  }
  if (input.projectId !== plan.projectId) {
    throw linkError('PLAN_JOB_PROJECT_MISMATCH', '任务属于其他项目，不能挂到当前方案', { jobId, planId: plan.id, planProjectId: plan.projectId, jobProjectId: input.projectId });
  }
  if (!input.planVersionId || input.planVersionId !== plan.id) {
    throw linkError('PLAN_JOB_VERSION_MISMATCH', '任务引用的方案版本与当前方案不一致', { jobId, planId: plan.id, jobPlanId: input.planVersionId ?? null });
  }
  if (input.scriptVersionId && plan.scriptVersionId && input.scriptVersionId !== plan.scriptVersionId) {
    throw linkError('PLAN_JOB_SCRIPT_MISMATCH', '任务与方案引用了不同剧本版本', { jobId, planId: plan.id, planScriptVersionId: plan.scriptVersionId, jobScriptVersionId: input.scriptVersionId });
  }
  if (input.directorTaskId && plan.directorTaskId && input.directorTaskId !== plan.directorTaskId) {
    throw linkError('PLAN_JOB_DIRECTOR_MISMATCH', '任务与方案引用了不同导演任务', { jobId, planId: plan.id, planDirectorTaskId: plan.directorTaskId, jobDirectorTaskId: input.directorTaskId });
  }
  return job;
}

function nextVersion(db, table, projectId) {
  const rows = listRecords(db, table).filter(r => r.projectId === projectId);
  return rows.length ? Math.max(...rows.map(r => r.versionNo)) + 1 : 1;
}

function jobSummary(db, projectId) {
  return db.prepare('SELECT record FROM jobs ORDER BY rowid DESC LIMIT 100').all()
    .map(row => JSON.parse(row.record))
    .filter(job => job.input?.projectId === projectId)
    .map(job => ({
      id: job.id, status: job.status, mode: job.input?.mode, planVersionId: job.input?.planVersionId ?? null,
      scriptVersionId: job.input?.scriptVersionId ?? null, created: job.created, brief: job.input?.brief ?? '',
    }));
}

function timelineId(entry, index) {
  return entry?.id ?? entry?.shotId ?? entry?.sceneId ?? `index-${index}`;
}

/** 方案版本差异：按条目 id 比对 DSL timeline，返回增 / 删 / 改清单。 */
export function diffPlans(parentDsl, dsl) {
  const parentEntries = Array.isArray(parentDsl?.timeline) ? parentDsl.timeline : [];
  const entries = Array.isArray(dsl?.timeline) ? dsl.timeline : [];
  const parentMap = new Map(parentEntries.map((e, i) => [timelineId(e, i), e]));
  const currentMap = new Map(entries.map((e, i) => [timelineId(e, i), e]));
  const added = [...currentMap.keys()].filter(id => !parentMap.has(id));
  const removed = [...parentMap.keys()].filter(id => !currentMap.has(id));
  const changed = [...currentMap.keys()].filter(id => parentMap.has(id)
    && JSON.stringify(parentMap.get(id)) !== JSON.stringify(currentMap.get(id)));
  return { added, removed, changed, note: '第一阶段整帧重新渲染；尚未实现镜头级增量渲染。' };
}

/** 递归按键名排序后序列化，用于 DSL 规范化比较（忽略键顺序差异）。 */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]));
  }
  return value;
}
function canonicalDsl(dsl) {
  return JSON.stringify(sortKeys(dsl));
}

/**
 * 正式生产输入校验：方案必须存在、归属所选项目、状态为 approved，
 * 且（若同时提交 DSL）与方案内 DSL 键排序规范化后一致；返回方案内 DSL 作为输入。
 */
export function productionPlanInput(db, projectId, planVersionId, inputDsl) {
  const plan = getRecord(db, 'plan_versions', planVersionId);
  if (!plan) throw fail(400, '所选方案版本不存在');
  if (projectId && plan.projectId !== projectId) throw fail(400, '方案版本不属于所选项目');
  if (plan.status !== 'approved') throw fail(409, '方案尚未确认，不能进入正式生产');
  if (inputDsl !== undefined && canonicalDsl(inputDsl) !== canonicalDsl(plan.dsl)) {
    throw fail(400, '提交的 DSL 与已确认方案不一致');
  }
  return plan.dsl;
}

/**
 * Sprint-3 正式 plan 模式已确认方案校验：
 * 确认方案必须为 director-plan/1、归属所选项目、状态为 approved，
 * 校验 plan/binding/timeline 完整性与哈希，禁止提交后被静默重新生成或篡改。
 */
export function productionPlanBundle(db, projectId, planVersionId, submitted = {}) {
  const record = getRecord(db, 'plan_versions', planVersionId);
  if (!record) throw fail(400, '所选方案版本不存在');
  if (projectId && record.projectId !== projectId) throw fail(400, '方案版本不属于所选项目');
  if (record.status !== 'approved') throw fail(409, '方案尚未确认，不能进入正式生产');
  if (!isDirectorPlanRecord(record) || !record.plan || !record.binding || !record.timeline) {
    throw fail(400, '所选方案不是有效的 director-plan/1 创作版本（缺少 plan/binding/timeline）');
  }
  if (submitted.plan !== undefined && canonicalJson(submitted.plan) !== canonicalJson(record.plan)) {
    throw fail(400, '提交的导演方案 plan 与已确认版本不一致');
  }
  if (submitted.binding !== undefined && canonicalJson(submitted.binding) !== canonicalJson(record.binding)) {
    throw fail(400, '提交的绑定清单 binding 与已确认版本不一致');
  }
  if (submitted.timeline !== undefined && canonicalJson(submitted.timeline) !== canonicalJson(record.timeline)) {
    throw fail(400, '提交的时间轴 timeline 与已确认版本不一致');
  }
  const computedSha = planBundleSha256({ plan: record.plan, binding: record.binding, timeline: record.timeline });
  if (record.planSha256 && record.planSha256 !== computedSha) {
    throw fail(409, '已确认导演方案的完整性哈希校验失败，拒绝生产');
  }
  return {
    plan: record.plan,
    binding: record.binding,
    timeline: record.timeline,
    directorInput: record.directorInput ?? null,
    validation: record.validation ?? null,
    findings: Array.isArray(record.findings) ? record.findings : [],
    dialogue: record.dialogue ?? null,
    planSha256: computedSha,
    directorRunId: record.directorRunId ?? null,
  };
}

export async function projectApi(method, path, body, deps) {
  const { db } = deps;

  if (method === 'GET' && path === '/api/projects') {
    const projects = listRecords(db, 'projects').map(project => {
      const scripts = listRecords(db, 'script_versions').filter(s => s.projectId === project.id);
      const plans = listRecords(db, 'plan_versions').filter(p => p.projectId === project.id);
      return { ...project, scriptCount: scripts.length, planCount: plans.length, jobs: jobSummary(db, project.id) };
    });
    return { status: 200, body: projects.reverse() };
  }

  if (method === 'POST' && path === '/api/projects') {
    const name = String(body.name ?? '').trim().slice(0, 120);
    if (!name) throw fail(400, '请填写项目名称');
    const record = {
      id: randomUUID(), name, brief: String(body.brief ?? '').trim().slice(0, 10000),
      archived: false, activeVersionId: null, createdAt: now(), updatedAt: now(),
    };
    transaction(db, () => {
      insertVersioned(db, 'projects', record.id, record);
      appendEvent(db, { type: 'project.created', projectId: record.id, detail: { name: record.name } });
    });
    return { status: 201, body: record };
  }

  const projectMatch = /^\/api\/projects\/([a-f0-9-]{36})(?:\/(scripts|plans|active-version))?$/.exec(path);
  if (projectMatch) {
    const [, id, section] = projectMatch;
    const project = getRecord(db, 'projects', id);
    if (!project) throw fail(404, '项目不存在');

    if (!section && method === 'GET') {
      return { status: 200, body: {
        ...project,
        rev: readRev(db, 'projects', id),
        scripts: listRecords(db, 'script_versions').filter(s => s.projectId === id).reverse(),
        plans: listRecords(db, 'plan_versions').filter(p => p.projectId === id).reverse(),
        jobs: jobSummary(db, id),
      } };
    }

    if (!section && (method === 'PUT' || method === 'PATCH')) {
      const nextName = body.name !== undefined ? String(body.name ?? '').trim().slice(0, 120) : project.name;
      if (!nextName) throw fail(400, '请填写项目名称');
      const nextBrief = body.brief !== undefined ? String(body.brief ?? '').trim().slice(0, 10000) : (project.brief ?? '');
      const hasArchived = body.archived !== undefined;
      const nextArchived = hasArchived ? Boolean(body.archived) : Boolean(project.archived);
      const nextArchivedAt = hasArchived
        ? (nextArchived ? (project.archivedAt ?? now()) : null)
        : (project.archivedAt ?? null);
      const next = {
        ...project,
        name: nextName,
        brief: nextBrief,
        archived: nextArchived,
        archivedAt: nextArchivedAt,
        updatedAt: now(),
      };
      const expectedRev = Number.isInteger(body.rev) ? body.rev : undefined;
      const rev = transaction(db, () => {
        const savedRev = saveVersioned(db, 'projects', id, next, expectedRev);
        appendEvent(db, {
          type: 'project.updated',
          projectId: id,
          actor: 'studio.projectApi',
          detail: { name: next.name, archived: next.archived, rev: savedRev },
        });
        if (hasArchived && Boolean(project.archived) !== nextArchived) {
          appendEvent(db, {
            type: nextArchived ? 'project.archived' : 'project.unarchived',
            projectId: id,
            actor: 'studio.projectApi',
            detail: { name: next.name, archivedAt: next.archivedAt, rev: savedRev },
          });
        }
        return savedRev;
      });
      return { status: 200, body: { ...next, rev } };
    }

    if (!section && method === 'DELETE') {
      const force = deps?.search instanceof URLSearchParams
        ? ['1', 'true'].includes(String(deps.search.get('force') ?? '').toLowerCase())
        : (typeof deps?.search === 'string'
          ? ['1', 'true'].includes(String(new URLSearchParams(deps.search).get('force') ?? '').toLowerCase())
          : Boolean(body?.force));
      const projectJobs = db.prepare('SELECT id, record FROM jobs').all()
        .map(row => ({ id: row.id, ...JSON.parse(row.record) }))
        .filter(job => job.input?.projectId === id);
      const activeJob = projectJobs.find(job => ['queued', 'running'].includes(job.status));
      if (activeJob) {
        throw linkError('PROJECT_HAS_ACTIVE_JOBS', '项目包含正在排队或运行中的任务，请先取消后再删除', { projectId: id, jobId: activeJob.id });
      }
      const scripts = listRecords(db, 'script_versions').filter(s => s.projectId === id);
      const plans = listRecords(db, 'plan_versions').filter(p => p.projectId === id);
      const hasProducedArtifact = projectJobs.some(job => job.stages?.compose?.status === 'succeeded' || Boolean(job.finalArtifact));
      const hasApprovedPlan = plans.some(p => p.status === 'approved');
      if ((hasProducedArtifact || hasApprovedPlan) && !project.archived && !force) {
        throw linkError('PROJECT_ARCHIVE_REQUIRED', '项目包含已确认方案或成片产物，请先归档或传 ?force=1 确认删除', { projectId: id });
      }
      transaction(db, () => {
        for (const p of plans) deleteRecord(db, 'plan_versions', p.id);
        for (const s of scripts) deleteRecord(db, 'script_versions', s.id);
        for (const j of projectJobs) deleteRecord(db, 'jobs', j.id);
        deleteRecord(db, 'projects', id);
        appendEvent(db, {
          type: 'project.deleted',
          projectId: id,
          actor: 'studio.projectApi',
          detail: {
            name: project.name,
            deletedScripts: scripts.length,
            deletedPlans: plans.length,
            deletedJobs: projectJobs.length,
            force,
          },
        });
      });
      return {
        status: 200,
        body: {
          ok: true,
          deleted: true,
          id,
          counts: { scripts: scripts.length, plans: plans.length, jobs: projectJobs.length },
        },
      };
    }

    if (section === 'active-version') {
      if (method === 'GET') {
        const plans = listRecords(db, 'plan_versions').filter(plan => plan.projectId === id);
        const latest = plans.slice().sort((a, b) => Number(b.versionNo ?? 0) - Number(a.versionNo ?? 0))[0] ?? null;
        return {
          status: 200,
          body: {
            projectId: id,
            activeVersionId: project.activeVersionId ?? null,
            latestVersionId: latest?.id ?? null,
            activeVersionSource: project.activeVersionId ? 'project.activeVersionId' : 'latest_version_fallback',
          },
        };
      }
      if (method === 'POST' || method === 'PUT') {
        const versionId = body.versionId === null ? null : String(body.versionId ?? '');
        let plan = null;
        if (versionId !== null) {
          if (!uuid.test(versionId)) throw fail(400, 'versionId 无效');
          plan = getRecord(db, 'plan_versions', versionId);
          if (!plan || plan.projectId !== id) throw fail(400, 'versionId 不属于当前项目');
        }
        const next = { ...project, activeVersionId: versionId, updatedAt: now() };
        const expectedRev = Number.isInteger(body.rev) ? body.rev : undefined;
        const rev = transaction(db, () => {
          const savedRev = saveVersioned(db, 'projects', id, next, expectedRev);
          appendEvent(db, {
            type: 'project.active_version.changed', projectId: id, planId: versionId, versionId,
            actor: 'studio.projectApi',
            detail: { from: project.activeVersionId ?? null, to: versionId, rev: savedRev, versionNo: plan?.versionNo ?? null },
          });
          return savedRev;
        });
        return { status: 200, body: { ...next, rev } };
      }
      throw fail(405, 'active-version 只支持 GET/POST/PUT');
    }

    if (section === 'scripts' && method === 'GET') {
      return { status: 200, body: listRecords(db, 'script_versions').filter(s => s.projectId === id).reverse() };
    }

    if (section === 'scripts' && method === 'POST') {
      const parentId = body.parentId || null;
      if (parentId && (!uuid.test(parentId) || getRecord(db, 'script_versions', parentId)?.projectId !== id)) {
        throw fail(400, '父剧本版本无效');
      }
      const lines = String(body.body ?? '').split('\n').map(t => t.trim()).filter(Boolean);
      const record = {
        id: randomUUID(), projectId: id, versionNo: nextVersion(db, 'script_versions', id),
        title: String(body.title ?? project.name).trim().slice(0, 200),
        body: String(body.body ?? '').slice(0, 20000), lines,
        source: ['manual', 'ai'].includes(body.source) ? body.source : 'manual',
        parentId, status: 'draft', createdAt: now(),
      };
      transaction(db, () => {
        putRecord(db, 'script_versions', record.id, record);
        appendEvent(db, { type: 'script.created', projectId: id, detail: { scriptVersionId: record.id, versionNo: record.versionNo } });
      });
      return { status: 201, body: record };
    }

    if (section === 'plans' && method === 'GET') {
      return { status: 200, body: listRecords(db, 'plan_versions').filter(p => p.projectId === id).reverse() };
    }
  }

  if (method === 'POST' && path === '/api/plans') {
    const projectId = String(body.projectId ?? '');
    const project = getRecord(db, 'projects', projectId);
    if (!project) throw fail(400, '请选择有效项目');
    const scriptVersionId = String(body.scriptVersionId ?? '');
    const script = scriptVersionId ? getRecord(db, 'script_versions', scriptVersionId) : null;
    if (scriptVersionId && (!script || script.projectId !== projectId)) throw fail(400, '剧本版本与项目不匹配');
    const parentId = body.parentId || null;
    if (parentId && (!uuid.test(parentId) || getRecord(db, 'plan_versions', parentId)?.projectId !== projectId)) {
      throw fail(400, '父方案版本无效');
    }
    const isDirectorPlan = Boolean(body.plan && typeof body.plan === 'object' && body.binding && typeof body.binding === 'object' && body.timeline && typeof body.timeline === 'object');
    if (!isDirectorPlan && (!body.dsl || typeof body.dsl !== 'object')) {
      throw fail(400, '方案缺少 director-plan/1（plan + binding + timeline）或兼容 DSL 文档');
    }
    if (body.plan !== undefined && body.plan !== null && typeof body.plan !== 'object') throw fail(400, '导演展示方案必须是 JSON 对象');
    if (body.jobId !== undefined && body.jobId !== null) {
      const jobId = String(body.jobId);
      const job = getRecord(db, 'jobs', jobId);
      if (!uuid.test(jobId) || !job) throw fail(400, 'jobId 无效：方案不能引用不存在的任务');
      const input = job.input ?? {};
      if (!input.projectId) throw linkError('PLAN_JOB_UNLINKED', '历史任务没有 projectId，不能通过修改 jobId 自动归入项目', { jobId });
      if (input.projectId !== projectId) throw linkError('PLAN_JOB_PROJECT_MISMATCH', '任务属于其他项目，不能挂到当前项目方案', { jobId, projectId, jobProjectId: input.projectId });
      // 新方案尚无 id，不能让已有任务“事后认领”；必须先建方案，再由任务/方案更新显式绑定。
      throw linkError('PLAN_JOB_VERSION_MISMATCH', '创建新方案时不能直接关联已有任务；请先创建方案，再在方案更新中按当前版本显式关联', { jobId, jobPlanId: input.planVersionId ?? null });
    }
    const directorTaskId = typeof body.directorTaskId === 'string' && body.directorTaskId.trim() ? body.directorTaskId.trim() : null;
    const directorRunId = typeof body.directorRunId === 'string' && body.directorRunId.trim() ? body.directorRunId.trim() : null;
    const dslSha256 = body.dsl && typeof body.dsl === 'object'
      ? createHash('sha256').update(JSON.stringify(body.dsl)).digest('hex')
      : null;
    const planSha256 = isDirectorPlan
      ? planBundleSha256({ plan: body.plan, binding: body.binding, timeline: body.timeline })
      : null;

    // 幂等：同一项目 + 同一导演任务只允许一个方案版本。重复提交（W2 重试）返回原版本，不重复写业务数据。
    if (directorTaskId) {
      const existing = listRecords(db, 'plan_versions')
        .find(plan => plan.projectId === projectId && plan.directorTaskId === directorTaskId);
      if (existing) {
        if ((dslSha256 && existing.dslSha256 && existing.dslSha256 !== dslSha256) ||
            (planSha256 && existing.planSha256 && existing.planSha256 !== planSha256)) {
          throw fail(409, '同一导演任务提交了不同方案；返工请创建新的导演任务与版本，不能覆盖已保存方案');
        }
        transaction(db, () => appendEvent(db, { type: 'plan.reused', projectId, planId: existing.id, versionId: existing.id, directorTaskId, detail: { reason: 'duplicate directorTaskId' } }));
        return { status: 200, body: { ...existing, reused: true } };
      }
    }

    const parent = parentId ? getRecord(db, 'plan_versions', parentId) : null;
    const nextDraftForDiff = { plan: body.plan, binding: body.binding, timeline: body.timeline };
    const diff = parent
      ? (isDirectorPlan && isDirectorPlanRecord(parent) ? diffDirectorPlans(parent, nextDraftForDiff) : diffPlans(parent.dsl, body.dsl))
      : null;
    const source = ['agent', 'import', 'manual', 'deterministic'].includes(body.source) ? body.source : 'manual';
    const planOrigin = ['manual', 'deterministic', 'ai', 'import'].includes(body.planOrigin)
      ? body.planOrigin
      : (source === 'agent' ? 'ai' : source);
    const dialogue = body.dialogue && typeof body.dialogue === 'object' ? {
      lines: Array.isArray(body.dialogue.lines) ? body.dialogue.lines.map(l => typeof l === 'object' ? l : String(l ?? '').trim()).filter(Boolean) : [],
      starts: Array.isArray(body.dialogue.starts) ? body.dialogue.starts : [],
      lineAnchors: Array.isArray(body.dialogue.lineAnchors) ? body.dialogue.lineAnchors : [],
      voice: typeof body.dialogue.voice === 'string' ? body.dialogue.voice.slice(0, 140) : '请以自然的普通话叙述。',
      voiceMap: body.dialogue.voiceMap && typeof body.dialogue.voiceMap === 'object' ? body.dialogue.voiceMap : null,
      subtitlePolicy: typeof body.dialogue.subtitlePolicy === 'string' ? body.dialogue.subtitlePolicy : null,
    } : null;
    const record = {
      id: randomUUID(), projectId, scriptVersionId: scriptVersionId || null,
      versionNo: nextVersion(db, 'plan_versions', projectId),
      planFormat: isDirectorPlan ? DIRECTOR_PLAN_FORMAT : LEGACY_DSL_FORMAT,
      planOrigin,
      // 两个字段刻意分开：dsl 是旧版可编译文档，plan/binding/timeline 是新版 director-plan/1。
      dsl: isDirectorPlan ? (body.dsl ?? null) : body.dsl,
      plan: body.plan ?? null,
      binding: isDirectorPlan ? body.binding : null,
      timeline: isDirectorPlan ? body.timeline : null,
      directorInput: body.directorInput && typeof body.directorInput === 'object' ? body.directorInput : null,
      validation: body.validation && typeof body.validation === 'object' ? body.validation : null,
      findings: Array.isArray(body.findings) ? body.findings : [],
      dialogue,
      modelSummary: body.modelSummary && typeof body.modelSummary === 'object' ? body.modelSummary : null,
      dslSha256,
      planSha256,
      source,
      parentId, diff,
      status: PLAN_STATUS.includes(body.status) ? body.status : 'draft',
      reviewNotes: body.reviewNotes ?? null,
      jobId: body.jobId ?? null,
      directorTaskId,
      directorRunId,
      // productionId 是导演侧生产工作区 id（历史字段），不是 studio jobId；
      // 任务关联只认 input.planVersionId / input.directorTaskId，读模型会标记该字段不可当 jobId 使用。
      productionId: typeof body.productionId === 'string' ? body.productionId : null,
      preview: body.preview && typeof body.preview === 'object' ? body.preview : null,
      toolUsage: Array.isArray(body.toolUsage) ? body.toolUsage.slice(0, 200) : [],
      rework: normalizeRework(body.rework),
      createdAt: now(), updatedAt: now(),
    };
    transaction(db, () => {
      insertVersioned(db, 'plan_versions', record.id, record);
      appendEvent(db, {
        type: 'plan.created', projectId, planId: record.id, versionId: record.id,
        status: record.status, detail: {
          versionNo: record.versionNo, parentId, directorTaskId, directorRunId,
          source: record.source, planFormat: record.planFormat, planOrigin: record.planOrigin,
          reworkRequestId: record.rework?.requestId ?? null, reworkTargetShotId: record.rework?.targetShotId ?? null,
        },
      });
    });
    return { status: 201, body: record };
  }

  const scriptDeleteMatch = /^\/api\/projects\/([a-f0-9-]{36})\/scripts\/([a-f0-9-]{36})$/.exec(path);
  if (scriptDeleteMatch && method === 'DELETE') {
    const [, projectId, scriptId] = scriptDeleteMatch;
    const project = getRecord(db, 'projects', projectId);
    if (!project) throw fail(404, '项目不存在');
    const script = getRecord(db, 'script_versions', scriptId);
    if (!script || script.projectId !== projectId) throw fail(404, '剧本版本不存在');
    transaction(db, () => {
      deleteRecord(db, 'script_versions', scriptId);
      appendEvent(db, {
        type: 'script.deleted',
        projectId,
        actor: 'studio.projectApi',
        detail: { scriptVersionId: scriptId, versionNo: script.versionNo },
      });
    });
    return { status: 200, body: { ok: true, deleted: true, id: scriptId } };
  }

  const planMatch = /^\/api\/plans\/([a-f0-9-]{36})(\/diff)?$/.exec(path);
  if (planMatch) {
    const [, id, diffAction] = planMatch;
    const plan = getRecord(db, 'plan_versions', id);
    if (!plan) throw fail(404, '方案版本不存在');
    if (method === 'DELETE' && !diffAction) {
      const activeJob = db.prepare('SELECT id, record FROM jobs').all()
        .map(row => ({ id: row.id, ...JSON.parse(row.record) }))
        .find(job => job.input?.planVersionId === id && ['queued', 'running'].includes(job.status));
      if (activeJob) {
        throw linkError('PLAN_HAS_ACTIVE_JOBS', '该方案版本有正在运行的制作任务，请先取消任务后再删除', { planId: id, jobId: activeJob.id });
      }
      const project = getRecord(db, 'projects', plan.projectId);
      let nextActiveVersionId = project?.activeVersionId ?? null;
      transaction(db, () => {
        deleteRecord(db, 'plan_versions', id);
        if (project && project.activeVersionId === id) {
          const remaining = listRecords(db, 'plan_versions')
            .filter(p => p.projectId === plan.projectId && p.id !== id)
            .sort((a, b) => Number(b.versionNo ?? 0) - Number(a.versionNo ?? 0));
          nextActiveVersionId = remaining[0]?.id ?? null;
          saveVersioned(db, 'projects', project.id, { ...project, activeVersionId: nextActiveVersionId, updatedAt: now() });
        }
        appendEvent(db, {
          type: 'plan.deleted',
          projectId: plan.projectId,
          planId: id,
          versionId: id,
          actor: 'studio.projectApi',
          detail: { versionNo: plan.versionNo, nextActiveVersionId },
        });
      });
      return { status: 200, body: { ok: true, deleted: true, id, nextActiveVersionId } };
    }
    if (method === 'GET' && !diffAction) return { status: 200, body: plan };
    if (method === 'GET' && diffAction) {
      const parent = plan.parentId ? getRecord(db, 'plan_versions', plan.parentId) : null;
      if (!parent) return { status: 200, body: { added: [], removed: [], changed: [], note: '首个方案版本，无父版本可比对。' } };
      return {
        status: 200,
        body: isDirectorPlanRecord(plan) && isDirectorPlanRecord(parent)
          ? diffDirectorPlans(parent, plan)
          : diffPlans(parent.dsl, plan.dsl),
      };
    }
    if (method === 'PUT') {
      const next = { ...plan };
      const previousStatus = plan.status;
      if (body.status !== undefined) {
        if (!PLAN_STATUS.includes(body.status)) throw fail(400, '方案状态无效');
        // 状态机：只允许设计文档定义的迁移，approved 不得静默回退为 draft/submitted。
        assertPlanTransition(plan.status, body.status);
        next.status = body.status;
      }
      if (body.reviewNotes !== undefined) next.reviewNotes = String(body.reviewNotes).slice(0, 5000);
      if (body.jobId !== undefined) {
        if (body.jobId !== null) validatePlanJobLink(db, plan, String(body.jobId));
        next.jobId = body.jobId;
      }
      // 预演发生在方案保存之后：godot_preview 完成后把真实帧信息回填到同一方案版本。
      if (body.preview !== undefined) next.preview = body.preview && typeof body.preview === 'object' ? body.preview : null;
      next.updatedAt = now();
      // 可选乐观锁：调用方传 rev 时，版本不符直接 409，不覆盖并发写入。
      const expectedRev = Number.isInteger(body.rev) ? body.rev : undefined;
      const rev = transaction(db, () => {
        const savedRev = saveVersioned(db, 'plan_versions', id, next, expectedRev);
        if (next.status !== previousStatus) {
          appendEvent(db, {
            type: 'plan.status.changed', projectId: plan.projectId, planId: id, versionId: id,
            status: next.status, actor: 'studio.planApi', detail: { from: previousStatus, to: next.status, rev: savedRev },
          });
        }
        return savedRev;
      });
      return { status: 200, body: { ...next, rev } };
    }
  }

  return null;
}
