import { randomUUID, createHash } from 'node:crypto';
import { appendEvent, getRecord, insertVersioned, listRecords, putRecord, saveVersioned, fail } from './db.mjs';
import { PLAN_STATUSES, assertPlanTransition } from './businessState.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const PLAN_STATUS = PLAN_STATUSES;

function now() { return new Date().toISOString(); }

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
      archived: false, createdAt: now(), updatedAt: now(),
    };
    insertVersioned(db, 'projects', record.id, record);
    appendEvent(db, { type: 'project.created', projectId: record.id, detail: { name: record.name } });
    return { status: 201, body: record };
  }

  const projectMatch = /^\/api\/projects\/([a-f0-9-]{36})(?:\/(scripts|plans))?$/.exec(path);
  if (projectMatch) {
    const [, id, section] = projectMatch;
    const project = getRecord(db, 'projects', id);
    if (!project) throw fail(404, '项目不存在');

    if (!section && method === 'GET') {
      return { status: 200, body: {
        ...project,
        scripts: listRecords(db, 'script_versions').filter(s => s.projectId === id).reverse(),
        plans: listRecords(db, 'plan_versions').filter(p => p.projectId === id).reverse(),
        jobs: jobSummary(db, id),
      } };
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
      putRecord(db, 'script_versions', record.id, record);
      appendEvent(db, { type: 'script.created', projectId: id, detail: { scriptVersionId: record.id, versionNo: record.versionNo } });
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
    if (!body.dsl || typeof body.dsl !== 'object') throw fail(400, '方案缺少 DSL 文档');
    if (body.plan !== undefined && (typeof body.plan !== 'object' || body.plan === null)) throw fail(400, '导演展示方案必须是 JSON 对象');
    if (body.jobId !== undefined && body.jobId !== null) {
      if (!uuid.test(String(body.jobId)) || !getRecord(db, 'jobs', String(body.jobId))) throw fail(400, 'jobId 无效：方案不能引用不存在的任务');
    }
    const directorTaskId = typeof body.directorTaskId === 'string' && body.directorTaskId.trim() ? body.directorTaskId.trim() : null;
    const dslSha256 = createHash('sha256').update(JSON.stringify(body.dsl)).digest('hex');

    // 幂等：同一项目 + 同一导演任务只允许一个方案版本。重复提交（W2 重试）返回原版本，不重复写业务数据。
    if (directorTaskId) {
      const existing = listRecords(db, 'plan_versions')
        .find(plan => plan.projectId === projectId && plan.directorTaskId === directorTaskId);
      if (existing) {
        if (existing.dslSha256 && existing.dslSha256 !== dslSha256) {
          throw fail(409, '同一导演任务提交了不同 DSL；返工请创建新的导演任务与版本，不能覆盖已保存方案');
        }
        appendEvent(db, { type: 'plan.reused', projectId, planId: existing.id, versionId: existing.id, directorTaskId, detail: { reason: 'duplicate directorTaskId' } });
        return { status: 200, body: { ...existing, reused: true } };
      }
    }

    const parent = parentId ? getRecord(db, 'plan_versions', parentId) : null;
    const diff = parent ? diffPlans(parent.dsl, body.dsl) : null;
    const record = {
      id: randomUUID(), projectId, scriptVersionId: scriptVersionId || null,
      versionNo: nextVersion(db, 'plan_versions', projectId),
      // 两个字段刻意分开：dsl 是可编译文档，plan 是导演给用户看的展示方案。
      // 旧实现把展示方案当成 DSL 保存，导致 W4 编译失败；此处不再复用同一字段。
      dsl: body.dsl,
      plan: body.plan ?? null,
      dslSha256,
      source: ['agent', 'import', 'manual'].includes(body.source) ? body.source : 'manual',
      parentId, diff,
      status: PLAN_STATUS.includes(body.status) ? body.status : 'draft',
      reviewNotes: body.reviewNotes ?? null,
      jobId: body.jobId ?? null,
      directorTaskId,
      // productionId 是导演侧生产工作区 id（历史字段），不是 studio jobId；
      // 任务关联只认 input.planVersionId / input.directorTaskId，读模型会标记该字段不可当 jobId 使用。
      productionId: typeof body.productionId === 'string' ? body.productionId : null,
      preview: body.preview && typeof body.preview === 'object' ? body.preview : null,
      toolUsage: Array.isArray(body.toolUsage) ? body.toolUsage.slice(0, 200) : [],
      createdAt: now(), updatedAt: now(),
    };
    insertVersioned(db, 'plan_versions', record.id, record);
    appendEvent(db, {
      type: 'plan.created', projectId, planId: record.id, versionId: record.id,
      status: record.status, detail: { versionNo: record.versionNo, parentId, directorTaskId, source: record.source },
    });
    return { status: 201, body: record };
  }

  const planMatch = /^\/api\/plans\/([a-f0-9-]{36})(\/diff)?$/.exec(path);
  if (planMatch) {
    const [, id, diffAction] = planMatch;
    const plan = getRecord(db, 'plan_versions', id);
    if (!plan) throw fail(404, '方案版本不存在');
    if (method === 'GET' && !diffAction) return { status: 200, body: plan };
    if (method === 'GET' && diffAction) {
      const parent = plan.parentId ? getRecord(db, 'plan_versions', plan.parentId) : null;
      return { status: 200, body: parent ? diffPlans(parent.dsl, plan.dsl) : { added: [], removed: [], changed: [], note: '首个方案版本，无父版本可比对。' } };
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
        if (body.jobId !== null && (!uuid.test(String(body.jobId)) || !getRecord(db, 'jobs', String(body.jobId)))) {
          throw fail(400, 'jobId 无效：方案不能引用不存在的任务');
        }
        next.jobId = body.jobId;
      }
      // 预演发生在方案保存之后：godot_preview 完成后把真实帧信息回填到同一方案版本。
      if (body.preview !== undefined) next.preview = body.preview && typeof body.preview === 'object' ? body.preview : null;
      next.updatedAt = now();
      // 可选乐观锁：调用方传 rev 时，版本不符直接 409，不覆盖并发写入。
      const expectedRev = Number.isInteger(body.rev) ? body.rev : undefined;
      const rev = saveVersioned(db, 'plan_versions', id, next, expectedRev);
      if (next.status !== previousStatus) {
        appendEvent(db, {
          type: 'plan.status.changed', projectId: plan.projectId, planId: id, versionId: id,
          status: next.status, actor: 'studio.planApi', detail: { from: previousStatus, to: next.status, rev },
        });
      }
      return { status: 200, body: { ...next, rev } };
    }
  }

  return null;
}
