import http from 'node:http';
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, dataDir, opsToken } from './config.mjs';
import { WORKFLOWS, HANDLERS, GATES } from './workflows.mjs';
import {
  db, getTask, listTasks, insertTask, updateTask, findTaskByIdempotency, addEvent, taskEvents,
  listSchedules, getSchedule, putSchedule, dueSchedules, nextCronRun,
} from './db.mjs';
import { studio, douyin, directorTask, directorResult, UpstreamError } from './clients.mjs';

const active = new Map();
const ts = () => new Date().toISOString();

function json(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(body);
}

async function body(request, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(chunk);
  }
  if (!size) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return JSON.parse(raw); }
  catch { throw Object.assign(new Error(`请求需要有效 JSON 对象（收到 ${size} 字节：${raw.slice(0, 80)}）`), { status: 400 }); }
}

function requireWorkflow(id) {
  if (id === 'W3') throw Object.assign(new Error('W3 素材生产暂未接线：等待 AI-4 素材生产服务契约；本工作流不创建占位任务，也不冒充已完成'), { status: 409, code: 'WORKFLOW_RESERVED' });
  const definition = WORKFLOWS[id];
  if (!definition) throw Object.assign(new Error(`未知工作流：${id}`), { status: 400, code: 'UNKNOWN_WORKFLOW' });
  return definition;
}

function summary(task) {
  if (!task) return null;
  return {
    task_id: task.id, workflow_id: task.workflow_id, project_id: task.project_id, schedule_id: task.schedule_id,
    trigger_type: task.trigger_type, status: task.status, current_stage: task.current_stage,
    started_at: task.started_at, finished_at: task.finished_at, retry_count: task.retry_count,
    error_code: task.error_code, error: task.error, warnings: task.warnings,
    // 只暴露状态关联需要的业务标识；不把完整输入（含提示词/大对象）带出 Ops。
    input: task.input ? {
      job_id: task.input.job_id ?? null,
      plan_version_id: task.input.plan_version_id ?? null,
      project_id: task.input.project_id ?? null,
      director_task_id: task.input.director_task_id ?? null,
      // 审核台绑定当前成片必须核对 SHA/批次；只暴露身份字段，不带出完整输入。
      artifact_sha256: task.input.artifact_sha256 ?? null,
      artifact_bytes: task.input.artifact_bytes ?? null,
      job_batch: task.input.job_batch ?? null,
    } : null,
    artifact_refs: task.artifact_refs, confirm: task.confirm, parent_task_id: task.parent_task_id,
    stages: Object.fromEntries(Object.entries(task.stages ?? {}).map(([name, value]) => [name, {
      status: value.status, code: value.code ?? null, message: value.message ?? null,
      started: value.started ?? null, ended: value.ended ?? null, artifact_count: (value.artifacts ?? []).length,
      // 工作台需要方案版本、导演任务号与生产 job 号；只暴露业务标识，不回传完整 DSL。
      data: value.data ? Object.fromEntries(Object.entries(value.data).filter(([key]) => key !== 'dsl' && key !== 'plan')) : null,
    }])),
    created_at: task.created_at, updated_at: task.updated_at,
  };
}

function coveredStage(task, name) {
  return ['succeeded', 'skipped'].includes(task.stages?.[name]?.status);
}

async function executeStage(task, stageName) {
  const workflow = requireWorkflow(task.workflow_id);
  if (!workflow.stages.includes(stageName)) throw Object.assign(new Error(`阶段不属于 ${task.workflow_id}：${stageName}`), { status: 400, code: 'UNKNOWN_STAGE' });
  if (task.status === 'cancelled') throw Object.assign(new Error('任务已取消'), { status: 409, code: 'CANCELLED' });
  if (task.status === 'blocked') throw Object.assign(new Error('任务被外部条件阻断，先解除阻断再重试'), { status: 409, code: 'BLOCKED' });
  if (task.stages?.[stageName] && coveredStage(task, stageName)) {
    return { reused: true, task, stage: stageName, status: task.stages[stageName].status, done: task.status === 'succeeded' };
  }
  const index = workflow.stages.indexOf(stageName);
  for (const previous of workflow.stages.slice(0, index)) {
    if (!coveredStage(task, previous)) throw Object.assign(new Error(`前置阶段 ${previous} 尚未完成`), { status: 409, code: 'PRECONDITION' });
  }
  if (active.has(task.id)) throw Object.assign(new Error('任务正在执行，请稍后'), { status: 409, code: 'BUSY' });

  active.set(task.id, stageName);
  const started = ts();
  const stages = { ...(task.stages ?? {}), [stageName]: { status: 'running', started } };
  updateTask(task.id, {
    status: task.status === 'queued' ? 'running' : task.status,
    current_stage: stageName, stages, resume: 0,
    started_at: task.started_at ?? started, error: null, error_code: null,
  });
  addEvent(task.id, 'stage_start', stageName, null);
  try {
    const handler = HANDLERS[task.workflow_id]?.[stageName];
    if (!handler) throw new Error(`阶段没有实现：${stageName}`);
    const result = await handler(getTask(task.id), task.input ?? {});
    const current = getTask(task.id);
    const previousArtifacts = current.artifact_refs ?? [];
    const artifacts = [...previousArtifacts, ...(result.artifacts ?? []).map(item => ({ stage: stageName, at: ts(), ...item }))];
    const warnings = [...(current.warnings ?? []), ...(result.warnings ?? [])];

    if (result.status === 'gate') {
      current.stages[stageName] = { status: 'gate', started, ended: ts(), data: result.data };
      const next = updateTask(task.id, {
        status: 'waiting_approval', current_stage: stageName, stages: current.stages,
        artifact_refs: artifacts, warnings, confirm: { stage: stageName, prompt: result.data?.prompt, requested_at: ts() },
      });
      addEvent(task.id, 'gate_waiting', stageName, result.data);
      return { task: next, stage: stageName, status: 'gate', gate: true, done: false, prompt: result.data?.prompt };
    }
    if (result.status === 'pending') {
      current.stages[stageName] = { status: 'pending', started, data: result.data };
      const next = updateTask(task.id, {
        status: 'queued', current_stage: stageName, stages: current.stages,
        artifact_refs: artifacts, warnings, resume: 1,
      });
      addEvent(task.id, 'stage_pending', stageName, result.data);
      return { task: next, stage: stageName, status: 'pending', pending: true, done: false, data: result.data };
    }
    if (result.status === 'blocked' || result.status === 'failed') {
      current.stages[stageName] = { status: result.status, started, ended: ts(), code: result.code ?? null, message: result.message, data: result.data };
      const next = updateTask(task.id, {
        status: result.status === 'blocked' ? 'blocked' : 'failed', current_stage: stageName,
        stages: current.stages, artifact_refs: artifacts, warnings,
        error_code: result.code ?? (result.status === 'blocked' ? 'EXTERNAL_BLOCKED' : 'STAGE_FAILED'),
        error: result.message ?? '阶段失败', resume: 0,
      });
      addEvent(task.id, result.status === 'blocked' ? 'stage_blocked' : 'stage_failed', stageName, { code: result.code, message: result.message });
      return { task: next, stage: stageName, status: result.status, error_code: next.error_code, error: next.error, done: true };
    }

    // ok / skipped
    current.stages[stageName] = {
      status: result.status === 'skipped' ? 'skipped' : 'succeeded',
      started, ended: ts(),
      ...(result.status === 'skipped' ? { code: result.code ?? 'SKIPPED', message: result.message } : {}),
      data: result.data ?? {},
    };
    const nextIndex = index + 1;
    const nextStage = workflow.stages[nextIndex] ?? null;
    const finished = workflow.stages.every(name => coveredStage({ stages: current.stages }, name));
    const next = updateTask(task.id, {
      status: finished ? 'succeeded' : 'running', current_stage: finished ? null : nextStage,
      stages: current.stages, artifact_refs: artifacts, warnings,
      finished_at: finished ? ts() : null,
      ...(result.project_id ? { project_id: result.project_id } : {}),
    });
    addEvent(task.id, 'stage_succeeded', stageName, result.data ? { keys: Object.keys(result.data ?? {}) } : null);
    if (finished) addEvent(task.id, 'task_succeeded', null, null);
    return { task: next, stage: stageName, status: next.stages[stageName].status, done: finished, data: result.data };
  } catch (error) {
    const current = getTask(task.id);
    const code = error.code ?? (error.status >= 500 ? 'UPSTREAM_UNAVAILABLE' : 'STAGE_ERROR');
    current.stages[stageName] = { status: 'failed', started, ended: ts(), code, message: String(error.message).slice(0, 3000) };
    const next = updateTask(task.id, {
      status: 'failed', current_stage: stageName, stages: current.stages,
      error_code: code, error: String(error.message).slice(0, 3000), resume: 0,
    });
    addEvent(task.id, 'stage_error', stageName, { code, message: String(error.message).slice(0, 500) });
    return { task: next, stage: stageName, status: 'failed', error_code: code, error: next.error, done: true };
  } finally {
    active.delete(task.id);
  }
}

function idempotencyKey(payload, window) {
  if (payload.idempotency_key) return String(payload.idempotency_key);
  const base = createHash('sha256').update(JSON.stringify({
    workflow: payload.workflow_id, schedule: payload.schedule_id ?? null,
    window: window ?? null, project: payload.project_id ?? null, input: payload.input ?? {},
  })).digest('hex');
  return `${payload.workflow_id}:${window ? `${window}:` : ''}${base}`;
}

function createTask(payload, window = null) {
  requireWorkflow(payload.workflow_id);
  if (!['manual', 'schedule', 'event', 'dispatch'].includes(payload.trigger_type)) {
    throw Object.assign(new Error('trigger_type 必须是 manual / schedule / event / dispatch'), { status: 400, code: 'INVALID_TRIGGER' });
  }
  const key = idempotencyKey(payload, window);
  const existing = findTaskByIdempotency(key);
  if (existing) {
    addEvent(existing.id, 'idempotent_reuse', null, { key });
    return { task: existing, reused: true };
  }
  const workflow = WORKFLOWS[payload.workflow_id];
  const task = insertTask({
    id: randomUUID(), workflow_id: payload.workflow_id, project_id: payload.project_id ?? payload.input?.project_id ?? null,
    schedule_id: payload.schedule_id ?? null, trigger_type: payload.trigger_type,
    status: 'queued', current_stage: workflow.stages[0], input: payload.input ?? {},
    idempotency_key: key, parent_task_id: payload.parent_task_id ?? null,
  });
  addEvent(task.id, 'task_created', null, { workflow_id: payload.workflow_id, trigger: payload.trigger_type, key });
  return { task, reused: false };
}

async function runRemaining(taskId) {
  let task = getTask(taskId);
  if (!task) throw Object.assign(new Error('任务不存在'), { status: 404 });
  const workflow = requireWorkflow(task.workflow_id);
  const results = [];
  for (const stage of workflow.stages) {
    if (coveredStage(task, stage)) continue;
    if (task.status === 'waiting_approval' || task.status === 'blocked') break;
    const result = await executeStage(task, stage);
    results.push({ stage: result.stage, status: result.status, reused: Boolean(result.reused) });
    task = getTask(taskId);
    if (result.gate || result.status === 'pending' || result.status === 'failed' || result.status === 'blocked') break;
  }
  return { task: summary(getTask(taskId)), results };
}

/** 启动恢复：把上次进程遗留的 running 阶段标记为 interrupted，保留已完成产物。 */
function reconcile() {
  const rows = db.prepare("SELECT * FROM tasks WHERE status IN ('running','queued','waiting_approval')").all();
  for (const row of rows.map(item => JSON.parse(JSON.stringify(item)))) {
    const task = getTask(row.id);
    if (!task || active.has(task.id)) continue;
    if (task.status === 'queued') continue;
    // 人工门禁只是等审批，没有正在执行的阶段，重启后必须保留 waiting_approval，不能误判为中断
    if (task.status === 'waiting_approval' && task.stages?.[task.current_stage]?.status === 'gate') continue;
    for (const [name, stage] of Object.entries(task.stages ?? {})) {
      if (stage.status === 'running' || stage.status === 'pending') {
        task.stages[name] = { ...stage, status: 'interrupted', ended: ts(), message: '调度适配器重启，阶段状态中断，可从该阶段重试' };
      }
    }
    updateTask(task.id, {
      status: 'interrupted', current_stage: task.current_stage,
      stages: task.stages, error_code: 'ORCHESTRATOR_RESTART',
      error: '调度适配器重启，已保留完成阶段；确认后可重试续跑', resume: 0,
    });
    addEvent(task.id, 'reconciled', task.current_stage, { previous_status: task.status });
  }
}

/** 重试/确认后由恢复流程续跑；只续未完成阶段。 */
async function resumeAll(limit = 5) {
  const rows = db.prepare("SELECT * FROM tasks WHERE resume=1 AND status IN ('queued','running','interrupted') ORDER BY updated_at LIMIT ?").all(limit);
  const results = [];
  for (const row of rows) {
    if (active.has(row.id)) continue;
    const task = getTask(row.id);
    const workflow = requireWorkflow(task.workflow_id);
    // 产物哈希核对：已成功阶段在 artifact_refs 登记了 sha256，文件缺失或哈希不符则从该阶段起重置
    let resetFrom = null;
    const brokenList = [];
    for (const name of workflow.stages) {
      const stage = task.stages?.[name];
      if (stage?.status !== 'succeeded') continue;
      const broken = (task.artifact_refs ?? []).filter(item => item.stage === name && item.path && (!existsSync(item.path) || require_hash(item.path) !== item.sha256));
      if (broken.length) {
        brokenList.push({ stage: name, artifacts: broken.map(item => item.name) });
        if (!resetFrom || workflow.stages.indexOf(name) < workflow.stages.indexOf(resetFrom)) resetFrom = name;
      }
    }
    if (resetFrom) {
      const index = workflow.stages.indexOf(resetFrom);
      for (const name of workflow.stages.slice(index)) {
        if (task.stages?.[name] && ['succeeded', 'skipped'].includes(task.stages[name].status)) {
          task.stages[name] = { status: 'pending', message: '上游产物校验失败，需重跑该阶段' };
        }
      }
      task.artifact_refs = (task.artifact_refs ?? []).filter(item => workflow.stages.indexOf(item.stage) < index);
      addEvent(task.id, 'artifact_mismatch', resetFrom, { broken: brokenList, reset_stages: workflow.stages.slice(index) });
    }
    updateTask(task.id, { stages: task.stages, status: 'queued', resume: 0, artifact_refs: task.artifact_refs });
    results.push(await runRemaining(task.id));
  }
  return results;
}

function require_hash(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

async function health() {
  const probe = async (name, url, headers) => {
    try { const response = await fetch(url, { headers, signal: AbortSignal.timeout(3000) }); return { name, ready: response.ok, status: response.status }; }
    catch { return { name, ready: false, status: null }; }
  };
  const [studioHealth, rendererHealth, directorHealth, douyinHealth] = await Promise.all([
    probe('studio', `${config.studio}/api/health`, { 'x-studio-request': '1' }),
    probe('renderer', `${config.renderer}/health`),
    probe('director', `${config.director}/healthz`, config.directorKey ? { 'x-director-key': config.directorKey } : undefined),
    probe('douyin', `${config.douyin}/health`),
  ]);
  let detail = [];
  try {
    const response = await fetch(`${config.studio}/api/health`, { headers: { 'x-studio-request': '1' }, signal: AbortSignal.timeout(3000) });
    detail = await response.json();
  } catch { detail = []; }
  // ready 是启动门禁口径：studio 与 renderer 都在线才允许继续跑生产阶段；douyin 属可选能力。
  const ready = Boolean(studioHealth.ready && rendererHealth.ready);
  return {
    ok: true, ready, service: 'ai3-n8n-orchestrator', version: '1.0.0', at: ts(), timezone: config.timezone,
    ports: { studio: config.studio, renderer: config.renderer, director: config.director, douyin: config.douyin },
    studio: studioHealth, renderer: rendererHealth, director: directorHealth, douyin: douyinHealth,
    studio_detail: detail,
    keys: { worker: Boolean(config.workerKey), director: Boolean(config.directorKey), douyin: Boolean(config.douyinToken) },
  };
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);
  const path = url.pathname;
  const method = request.method;
  try {
    if (method === 'GET' && (path === '/health' || path === '/api/ops/health')) return json(response, 200, await health());

    const supplied = Buffer.from(request.headers['x-ops-key'] ?? '');
    const expected = Buffer.from(opsToken);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return json(response, 401, { error: '调度密钥无效', code: 'OPS_KEY_INVALID' });
    }

    if (method === 'GET' && path === '/internal/ops/overview') {
      const counts = {};
      for (const row of db.prepare('SELECT workflow_id, status, COUNT(*) AS n FROM tasks GROUP BY workflow_id, status').all()) {
        counts[row.workflow_id] ??= {};
        counts[row.workflow_id][row.status] = row.n;
      }
      return json(response, 200, { counts, schedules: listSchedules(), active: [...active.entries()] });
    }
    // 导演服务任务桥：编排器在宿主机上可直接读导演工作区，把结果与可编译 DSL 交给工作台。
    const directorMatch = /^\/internal\/ops\/director\/tasks\/(task-[a-z0-9-]+)$/.exec(path);
    if (method === 'GET' && directorMatch) {
      const directorTaskId = directorMatch[1];
      const { payload: taskPayload } = await directorTask(directorTaskId);
      const task = taskPayload.task;
      let result = null;
      let dsl = null;
      if (task.resultPath) {
        try { result = (await directorResult(directorTaskId)).payload.result ?? null; } catch { result = null; }
      }
      const workspace = result?.artifacts?.workspace ?? task.workspace;
      for (const candidate of [join(workspace, 'plan', 'dsl.json'), join(task.workspace, 'plan', 'dsl.json')]) {
        if (existsSync(candidate)) { dsl = JSON.parse(readFileSync(candidate, 'utf8')); break; }
      }
      return json(response, 200, { task, result, dsl, preview: result?.preview ?? null });
    }
    if (method === 'GET' && path === '/internal/ops/tasks') {
      const filter = {
        workflow_id: url.searchParams.get('workflow_id') ?? undefined,
        status: url.searchParams.get('status') ?? undefined,
        project_id: url.searchParams.get('project_id') ?? undefined,
        schedule_id: url.searchParams.get('schedule_id') ?? undefined,
        limit: url.searchParams.get('limit') ?? undefined,
      };
      const rows = listTasks(filter);
      return json(response, 200, { tasks: rows.map(summary), count: rows.length });
    }
    if (method === 'POST' && path === '/internal/ops/tasks/claim') {
      const payload = await body(request);
      requireWorkflow(payload.workflow_id);
      const stale = new Date(Date.now() - 120000).toISOString();
      const row = db.prepare(`SELECT id, status FROM tasks WHERE workflow_id=? AND (status='queued' OR (status='running' AND updated_at<?)) ORDER BY created_at LIMIT 1`)
        .get(payload.workflow_id, stale);
      if (!row) return json(response, 200, { task: null });
      const task = getTask(row.id);
      if (active.has(task.id)) return json(response, 200, { task: null, busy: true });
      const next = updateTask(task.id, { status: 'running', resume: 0, error_code: task.error_code });
      addEvent(task.id, 'claimed', task.current_stage, { previous_status: row.status });
      return json(response, 202, { task: summary(next) });
    }

    if (method === 'POST' && path === '/internal/ops/tasks') {
      const payload = await body(request);
      const { task, reused } = createTask(payload, payload.idempotency_window ?? null);
      return json(response, reused ? 200 : 202, { task: summary(task), reused });
    }
    const taskMatch = /^\/internal\/ops\/tasks\/([a-f0-9-]{36})(?:\/(events|stages\/([a-z_]+)|run|confirm|retry|cancel))?$/.exec(path);
    if (taskMatch) {
      const [, id, action, stage] = taskMatch;
      const task = getTask(id);
      if (!task) return json(response, 404, { error: '任务不存在', code: 'TASK_NOT_FOUND' });
      if (method === 'GET' && !action) return json(response, 200, { task: summary(task), events: taskEvents(id).slice(-50) });
      if (method === 'GET' && action === 'events') return json(response, 200, { events: taskEvents(id) });

      if (method === 'POST' && stage) {
        const result = await executeStage(task, stage);
        return json(response, 200, {
          task_id: id, workflow_id: task.workflow_id, stage: result.stage, stage_status: result.status,
          task_status: getTask(id).status, current_stage: getTask(id).current_stage,
          gate: Boolean(result.gate), prompt: result.prompt ?? null,
          pending: Boolean(result.pending), done: Boolean(result.done), reused: Boolean(result.reused),
          error_code: result.error_code ?? null, error: result.error ?? null,
          data: result.data ?? null, warnings: getTask(id).warnings,
        });
      }

      if (method === 'POST' && action === 'run') {
        const payload = await body(request);
        const from = payload.from_stage;
        if (from) {
          const workflow = requireWorkflow(task.workflow_id);
          if (!workflow.stages.includes(from)) return json(response, 400, { error: `未知阶段：${from}` });
          const stages = { ...(task.stages ?? {}) };
          for (const name of workflow.stages.slice(workflow.stages.indexOf(from))) {
            stages[name] = { status: 'pending' };
          }
          updateTask(id, { stages, status: 'queued', retry_count: task.retry_count + 1, error: null, error_code: null, resume: 0, finished_at: null });
          addEvent(id, 'run_from_stage', from, null);
        }
        const result = await runRemaining(id);
        return json(response, 200, result);
      }

      if (method === 'POST' && action === 'confirm') {
        const payload = await body(request);
        if (task.status !== 'waiting_approval') return json(response, 409, { error: `任务不在审批状态（${task.status}）`, code: 'NOT_WAITING' });
        const gateStage = task.confirm?.stage;
        const approve = payload.approve === true;
        const stages = { ...(task.stages ?? {}) };
        if (approve) stages[gateStage] = { ...(stages[gateStage] ?? {}), status: 'succeeded', ended: ts(), data: { ...(stages[gateStage]?.data ?? {}), decision: 'approved', notes: payload.notes ?? '' } };
        else stages[gateStage] = { ...(stages[gateStage] ?? {}), status: 'failed', ended: ts(), code: 'HUMAN_REJECTED', message: payload.notes ?? '人工拒绝' };
        const workflow = WORKFLOWS[task.workflow_id];
        const nextIndex = workflow.stages.indexOf(gateStage) + 1;
        const done = approve && workflow.stages.slice(nextIndex).length === 0;
        let updated = updateTask(id, {
          status: approve ? (done ? 'succeeded' : 'queued') : 'failed',
          stages, current_stage: approve ? (workflow.stages[nextIndex] ?? null) : gateStage,
          finished_at: approve && done ? ts() : null,
          confirm: { ...(task.confirm ?? {}), decision: approve ? 'approved' : 'rejected', by: payload.by ?? null, notes: payload.notes ?? '', decided_at: ts() },
          resume: approve && !done ? 1 : 0,
          error_code: approve ? null : 'HUMAN_REJECTED', error: approve ? null : (payload.notes ?? '人工拒绝'),
        });
        addEvent(id, approve ? 'gate_approved' : 'gate_rejected', gateStage, { by: payload.by ?? null });

        // 审批副作用：只做已约定契约允许的动作
        let sideEffect = null;
        if (approve && task.workflow_id === 'W2') {
          const planId = task.stages?.plan_save?.data?.plan_version_id;
          let approvedDsl = null;
          if (planId) {
            try { await studio('PUT', `/api/plans/${planId}`, { status: 'approved', reviewNotes: 'W2 人工确认通过' }); sideEffect = { plan_status: 'approved' }; }
            catch (error) { sideEffect = { plan_status_error: String(error.message).slice(0, 200) }; }
            try {
              const { payload } = await studio('GET', `/api/plans/${planId}`);
              approvedDsl = payload?.dsl ?? null;
            } catch (error) {
              sideEffect = { ...(sideEffect ?? {}), plan_read_error: String(error.message).slice(0, 200) };
            }
          }
          // W4 只消费“已确认版本”的可编译 DSL，不再回退到导演展示方案。
          const plan = approvedDsl ?? task.stages?.director_plan?.data?.dsl;
          if (!plan) {
            sideEffect = { ...(sideEffect ?? {}), chain_error: '没有可编译 DSL，无法创建 W4' };
          } else {
            const chained = createTask({
              workflow_id: 'W4', trigger_type: 'event', parent_task_id: id, project_id: task.project_id,
              input: {
                dsl: plan, plan_version_id: planId, script_version_id: task.input?.script_version_id ?? null,
                director_task_id: task.stages?.director_plan?.data?.director_task_id ?? null,
                assets: task.input?.assets ?? [],
                lines: task.input?.lines ?? [], script: task.input?.script ?? '', brief: task.input?.brief ?? '',
                voice: task.input?.voice ?? null,
                output_layout: task.input?.output_layout ?? 'portrait',
              },
              idempotency_key: `W2->W4:${id}`,
            }, null);
            sideEffect = { ...(sideEffect ?? {}), chain_task_id: chained.task.id, chain_reused: chained.reused, plan_version_id: planId };
          }
          updated = updateTask(id, { status: updated.status });
        }
        if (approve && task.workflow_id === 'W7' && !done) {
          sideEffect = { publish_note: '官方 CLI 无投稿命令，后续节点只做记录' };
        }
        // W5 人工放行后还有归档阶段；n8n 的线性链在 gate 节点已结束，这里异步补跑剩余阶段。
        if (approve && task.workflow_id === 'W5' && !done) {
          setTimeout(() => { runRemaining(id).catch(error => addEvent(id, 'resume_error', null, { message: String(error.message).slice(0, 300) })); }, 200);
          sideEffect = { ...(sideEffect ?? {}), resume: 'scheduled' };
        }
        return json(response, 200, { task: summary(getTask(id)), approve, side_effect: sideEffect });
      }

      if (method === 'POST' && action === 'retry') {
        if (['succeeded', 'cancelled'].includes(task.status)) return json(response, 409, { error: '任务已结束，不能重试', code: 'NOT_RETRYABLE' });
        if (active.has(id)) return json(response, 409, { error: '任务正在执行', code: 'BUSY' });
        const stages = { ...(task.stages ?? {}) };
        for (const [name, stage] of Object.entries(stages)) {
          if (['failed', 'blocked', 'interrupted', 'pending', 'gate'].includes(stage.status)) stages[name] = { status: 'pending', message: null };
        }
        const firstPending = WORKFLOWS[task.workflow_id].stages.find(name => !coveredStage({ stages }, name));
        const next = updateTask(id, {
          status: 'queued', stages, current_stage: firstPending ?? null, resume: 1,
          retry_count: task.retry_count + 1, error: null, error_code: null, finished_at: null,
        });
        addEvent(id, 'retry', firstPending ?? null, { attempt: next.retry_count });
        return json(response, 202, { task: summary(next) });
      }

      if (method === 'POST' && action === 'cancel') {
        if (['succeeded', 'cancelled'].includes(task.status)) return json(response, 409, { error: '任务已结束', code: 'NOT_CANCELLABLE' });
        const next = updateTask(id, { status: 'cancelled', resume: 0, finished_at: ts(), error_code: 'USER_CANCELLED', error: '用户取消' });
        addEvent(id, 'cancel', null, null);
        return json(response, 200, { task: summary(next) });
      }
      return json(response, 405, { error: '方法不支持' });
    }

    if (method === 'GET' && path === '/internal/ops/schedules') {
      return json(response, 200, { schedules: listSchedules(url.searchParams.get('workflow_id') ?? undefined) });
    }
    if (method === 'POST' && path === '/internal/ops/schedules') {
      const payload = await body(request);
      requireWorkflow(payload.workflow_id);
      const cron = String(payload.cron ?? '').trim();
      const next = nextCronRun(cron, new Date());
      const record = putSchedule({
        id: payload.id ?? randomUUID(), name: String(payload.name ?? `${payload.workflow_id} 定时`).slice(0, 100),
        workflow_id: payload.workflow_id, cron, timezone: config.timezone,
        enabled: payload.enabled !== false, input: payload.input ?? {}, next_run_at: next,
      });
      addEvent(null, 'schedule_created', null, { schedule_id: record.id, workflow_id: record.workflow_id, cron });
      return json(response, 201, { schedule: record });
    }
    const scheduleMatch = /^\/internal\/ops\/schedules\/([a-f0-9-]{36})(?:\/(run|pause|resume))?$/.exec(path);
    if (scheduleMatch) {
      const [, id, action] = scheduleMatch;
      const schedule = getSchedule(id);
      if (!schedule) return json(response, 404, { error: '定时任务不存在' });
      if (method === 'PATCH' && !action) {
        const payload = await body(request);
        const patch = { ...schedule };
        if (payload.cron) patch.cron = String(payload.cron);
        if (payload.name) patch.name = String(payload.name).slice(0, 100);
        if (payload.input) patch.input = payload.input;
        if (payload.enabled !== undefined) patch.enabled = Boolean(payload.enabled);
        patch.next_run_at = nextCronRun(patch.cron, new Date());
        const record = putSchedule(patch);
        addEvent(null, 'schedule_updated', null, { schedule_id: id });
        return json(response, 200, { schedule: record });
      }
      if (method === 'DELETE' && !action) {
        db.prepare('DELETE FROM schedules WHERE id=?').run(id);
        addEvent(null, 'schedule_deleted', null, { schedule_id: id });
        return json(response, 200, { ok: true });
      }
      if (method === 'POST' && action === 'pause') return json(response, 200, { schedule: putSchedule({ ...schedule, enabled: false }) });
      if (method === 'POST' && action === 'resume') return json(response, 200, { schedule: putSchedule({ ...schedule, enabled: true, next_run_at: nextCronRun(schedule.cron, new Date()) }) });
      if (method === 'POST' && action === 'run') {
        const window = ts();
        const { task, reused } = createTask({
          workflow_id: schedule.workflow_id, trigger_type: 'manual', schedule_id: id, input: schedule.input ?? {},
        }, window);
        return json(response, 202, { task: summary(task), reused });
      }
    }
    if (method === 'POST' && path === '/internal/ops/schedules/claim') {
      const payload = await body(request);
      const due = dueSchedules(payload.workflow_id);
      if (!due.length) return json(response, 200, { task: null, due: 0 });
      const schedule = due[0];
      const window = schedule.next_run_at;
      const { task, reused } = createTask({
        workflow_id: schedule.workflow_id, trigger_type: 'schedule', schedule_id: schedule.id, input: schedule.input ?? {},
      }, window);
      putSchedule({ ...schedule, last_run_at: ts(), next_run_at: nextCronRun(schedule.cron, new Date()) });
      addEvent(task.id, 'schedule_claimed', null, { schedule_id: schedule.id, window, reused });
      return json(response, 202, { task: summary(task), reused, window });
    }
    if (method === 'GET' && path === '/internal/ops/schedules/due') {
      return json(response, 200, { due: dueSchedules(url.searchParams.get('workflow_id') ?? undefined) });
    }
    if (method === 'POST' && path === '/internal/ops/resume-all') {
      const payload = await body(request).catch(() => ({}));
      return json(response, 200, { results: await resumeAll(Number(payload.limit ?? 5)) });
    }
    if (method === 'GET' && path === '/internal/ops/artifacts') {
      const taskId = url.searchParams.get('task_id');
      const task = getTask(taskId);
      if (!task) return json(response, 404, { error: '任务不存在' });
      return json(response, 200, { artifact_refs: task.artifact_refs });
    }
    return json(response, 404, { error: '接口不存在' });
  } catch (error) {
    const status = error.status ?? (error instanceof UpstreamError ? 502 : 500);
    if (!response.headersSent) json(response, status, { error: String(error.message).slice(0, 2000), code: error.code ?? 'OPS_ERROR' });
  }
});
server.requestTimeout = 0;
server.listen(config.port, config.bind, () => {
  reconcile();
  console.log(`[ops] listening ${config.bind}:${config.port} tz=${config.timezone} data=${dataDir}`);
});

process.on('SIGTERM', () => { server.close(() => process.exit(0)); });
process.on('SIGINT', () => { server.close(() => process.exit(0)); });
