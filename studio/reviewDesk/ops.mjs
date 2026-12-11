// Ops W5 适配器：审片通过/驳回仍只写 Ops 的 confirm，Studio 只读镜像。
// 这里不建立第二套审核表；读取只是核对“同一条 W5 任务、同一个成片 SHA、同一个批次”。
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';

function fail(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

// Ops 的 tasks 表是列式 schema（id/workflow_id/status/input/stages/confirm...），
// 不是 record JSON 列。读模型必须按真实列名取，再解析 JSON 列。
function taskRecord(row) {
  if (!row?.id) return null;
  return {
    id: row.id,
    workflow_id: row.workflow_id,
    project_id: row.project_id,
    status: row.status,
    current_stage: row.current_stage,
    error: row.error ?? '',
    error_code: row.error_code ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    input: parseJson(row.input, {}),
    stages: parseJson(row.stages, {}),
    artifact_refs: parseJson(row.artifact_refs, []),
    warnings: parseJson(row.warnings, []),
    confirm: parseJson(row.confirm, {}),
    parent_task_id: row.parent_task_id ?? null,
  };
}

export function createOps({ project, runtime }) {
  const bases = [...new Set([process.env.STUDIO_OPS, process.env.STUDIO_OPS_FALLBACK ?? 'http://127.0.0.1:8788']
    .filter(Boolean).map(value => String(value).replace(/\/$/, '')))];
  const dbPath = process.env.STUDIO_OPS_DB ?? join(project, '06_n8n调度', 'data', 'ops.sqlite');
  const tokenFile = process.env.STUDIO_OPS_TOKEN_FILE ?? (process.env.STUDIO_OPS_DB ? join(dirname(dbPath), 'ops.token') : null);

  async function token() {
    for (const candidate of [tokenFile, join(project, '06_n8n调度', 'data', 'ops.token'), join(runtime, 'ops.token')].filter(Boolean)) {
      const value = await readFile(candidate, 'utf8').catch(() => '');
      if (value.trim()) return value.trim();
    }
    throw fail(503, '调度适配器令牌不可用：请先启动 Ops', 'OPS_TOKEN_MISSING');
  }

  async function request(method, path, payload) {
    const key = await token();
    let last;
    for (const base of bases) {
      try {
        const response = await fetch(`${base}${path}`, {
          method, headers: { 'content-type': 'application/json', 'x-ops-key': key },
          body: payload === undefined ? undefined : JSON.stringify(payload),
          signal: AbortSignal.timeout(60000),
        });
        const text = await response.text();
        let body = {};
        try { body = text ? JSON.parse(text) : {}; } catch { body = { error: text.slice(0, 300) }; }
        if (!response.ok) {
          const error = fail(response.status, body.error ?? `Ops HTTP ${response.status}`, body.code ?? `OPS_HTTP_${response.status}`);
          throw error;
        }
        return body;
      } catch (error) {
        if (error.status) throw error;
        last = error;
      }
    }
    throw fail(503, `调度适配器不可达：${String(last?.message ?? '').slice(0, 200)}`, 'OPS_UNREACHABLE');
  }

  function readTaskFromDb(taskId) {
    let db;
    try {
      // Windows bind mount + WAL 下 readOnly 可能返回 disk I/O error；immutable
      // 只在 HTTP 读取失败时作为只读兜底，正常路径始终走 Ops HTTP。
      const source = `file:${dbPath.replaceAll('\\', '/')}?immutable=1`;
      db = new DatabaseSync(source, { readOnly: true });
      const row = db.prepare(`SELECT id, workflow_id, project_id, status, current_stage, error, error_code,
        created_at, updated_at, input, stages, artifact_refs, warnings, confirm, parent_task_id
        FROM tasks WHERE id=?`).get(taskId);
      return taskRecord(row);
    } catch {
      return null;
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
  }

  function allTasksFromDb() {
    let db;
    try {
      const source = `file:${dbPath.replaceAll('\\', '/')}?immutable=1`;
      db = new DatabaseSync(source, { readOnly: true });
      return db.prepare(`SELECT id, workflow_id, project_id, status, current_stage, error, error_code,
        created_at, updated_at, input, stages, artifact_refs, warnings, confirm, parent_task_id
        FROM tasks WHERE workflow_id='W5' ORDER BY rowid DESC`).all()
        .map(taskRecord).filter(Boolean);
    } catch {
      return [];
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
  }

  function taskFromApi(value) {
    if (!value) return null;
    return taskRecord({ ...value, id: value.id ?? value.task_id });
  }

  async function readTask(taskId) {
    try {
      const body = await request('GET', `/internal/ops/tasks/${encodeURIComponent(taskId)}`);
      return taskFromApi(body?.task ?? body);
    } catch {
      return readTaskFromDb(taskId);
    }
  }

  async function allTasks() {
    try {
      const body = await request('GET', '/internal/ops/tasks?limit=200');
      return (Array.isArray(body?.tasks) ? body.tasks : []).map(taskFromApi).filter(Boolean);
    } catch {
      return allTasksFromDb();
    }
  }

  function matches(task, { jobId, sha256, batch }) {
    if (task?.workflow_id !== 'W5' || task.input?.job_id !== jobId) return false;
    // Ops 的 summary 接口只回传业务标识，可能没有 artifact_sha256/job_batch；
    // 缺失时不能伪造匹配，但同一 job 的人工门仍可识别（SHA 在 confirm 后会再核验）。
    if (sha256 && task.input?.artifact_sha256 && task.input.artifact_sha256 !== sha256) return false;
    if (batch && task.input?.job_batch !== undefined && Number(task.input.job_batch) !== Number(batch)) return false;
    return true;
  }

  async function findWaiting({ jobId, sha256, batch }) {
    return (await allTasks()).find(task => task.status === 'waiting_approval' && matches(task, { jobId, sha256, batch })) ?? null;
  }

  async function findBound({ jobId, sha256, batch }) {
    return (await allTasks()).find(task => ['waiting_approval', 'succeeded', 'failed'].includes(task.status) && matches(task, { jobId, sha256, batch })) ?? null;
  }

  async function createReviewTask({ job, plan, artifact, notes, actor }) {
    const body = {
      workflow_id: 'W5', trigger_type: 'manual', project_id: job.input?.projectId ?? null,
      idempotency_key: `studio-review:${job.id}:${job.batch}:${artifact.sha256}`,
      input: {
        job_id: job.id,
        project_id: job.input?.projectId ?? null,
        plan_version_id: plan?.id ?? job.input?.planVersionId ?? null,
        script_version_id: job.input?.scriptVersionId ?? null,
        artifact_sha256: artifact.sha256,
        artifact_bytes: artifact.bytes,
        artifact_path: artifact.path,
        job_batch: job.batch,
        source: 'studio.reviewDesk',
        notes: String(notes ?? '').slice(0, 4000),
        actor: actor ?? null,
      },
    };
    const created = await request('POST', '/internal/ops/tasks', body);
    const task = created.task;
    // Ops 的 HTTP summary 用 task_id；SQLite 记录用 id。两种都必须认。
    const id = task?.task_id ?? task?.id;
    if (!id) throw fail(502, 'Ops 未返回 W5 任务', 'OPS_TASK_MISSING');
    return { ...task, id };
  }

  async function runTask(taskId) {
    return request('POST', `/internal/ops/tasks/${taskId}/run`);
  }

  async function confirmTask(taskId, { approve, notes, by }) {
    return request('POST', `/internal/ops/tasks/${taskId}/confirm`, { approve: Boolean(approve), notes: String(notes ?? '').slice(0, 4000), by });
  }

  return { bases, dbPath, token, request, readTask, allTasks, findWaiting, findBound, createReviewTask, runTask, confirmTask };
}
