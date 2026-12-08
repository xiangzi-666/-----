import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { dataDir } from './config.mjs';

mkdirSync(dataDir, { recursive: true });
export const db = new DatabaseSync(join(dataDir, 'ops.sqlite'));

db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  project_id TEXT,
  schedule_id TEXT,
  trigger_type TEXT NOT NULL,
  status TEXT NOT NULL,
  current_stage TEXT,
  started_at TEXT,
  finished_at TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error TEXT,
  idempotency_key TEXT,
  input TEXT NOT NULL,
  stages TEXT NOT NULL,
  artifact_refs TEXT NOT NULL,
  warnings TEXT NOT NULL DEFAULT '[]',
  parent_task_id TEXT,
  confirm TEXT NOT NULL DEFAULT '{}',
  resume INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_idem ON tasks(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_workflow ON tasks(workflow_id, created_at);
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  input TEXT NOT NULL DEFAULT '{}',
  last_run_at TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT,
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  stage TEXT,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS collected_items (
  item_key TEXT PRIMARY KEY,
  item_id TEXT,
  source TEXT NOT NULL,
  first_task_id TEXT,
  first_seen_at TEXT NOT NULL,
  payload TEXT
);
`);
try { db.exec('ALTER TABLE tasks ADD COLUMN resume INTEGER NOT NULL DEFAULT 0'); } catch { /* 已存在 */ }

const now = () => new Date().toISOString();

export function decodeTask(row) {
  if (!row) return null;
  return {
    ...row,
    input: safeJson(row.input, {}),
    stages: safeJson(row.stages, {}),
    artifact_refs: safeJson(row.artifact_refs, []),
    warnings: safeJson(row.warnings, []),
    confirm: safeJson(row.confirm, {}),
  };
}

function safeJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

export function getTask(id) {
  return decodeTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(id));
}

export function listTasks(filter = {}) {
  const limit = Number(filter.limit ?? 50);
  const fields = { workflow_id: filter.workflow_id, status: filter.status, project_id: filter.project_id, schedule_id: filter.schedule_id };
  const conditions = [];
  const params = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue;
    conditions.push(`${key}=?`);
    params.push(value);
  }
  const sql = `SELECT * FROM tasks ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`;
  return db.prepare(sql).all(...params, limit).map(decodeTask);
}

export function insertTask(task) {
  const ts = now();
  db.prepare(`INSERT INTO tasks (id, workflow_id, project_id, schedule_id, trigger_type, status, current_stage,
      started_at, finished_at, retry_count, error_code, error, idempotency_key, input, stages, artifact_refs,
      warnings, parent_task_id, confirm, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    task.id, task.workflow_id, task.project_id ?? null, task.schedule_id ?? null, task.trigger_type,
    task.status, task.current_stage ?? null, task.started_at ?? null, task.finished_at ?? null,
    task.retry_count ?? 0, task.error_code ?? null, task.error ?? null, task.idempotency_key ?? null,
    JSON.stringify(task.input ?? {}), JSON.stringify(task.stages ?? {}), JSON.stringify(task.artifact_refs ?? []),
    JSON.stringify(task.warnings ?? []), task.parent_task_id ?? null, JSON.stringify(task.confirm ?? {}),
    ts, ts,
  );
  return getTask(task.id);
}

export function updateTask(id, patch) {
  const current = getTask(id);
  if (!current) throw Object.assign(new Error('任务不存在'), { status: 404 });
  const next = { ...current, ...patch, updated_at: now() };
  db.prepare(`UPDATE tasks SET project_id=?, schedule_id=?, status=?, current_stage=?, started_at=?, finished_at=?,
      retry_count=?, error_code=?, error=?, idempotency_key=?, input=?, stages=?, artifact_refs=?, warnings=?,
      parent_task_id=?, confirm=?, resume=?, updated_at=? WHERE id=?`).run(
    next.project_id ?? null, next.schedule_id ?? null, next.status, next.current_stage ?? null,
    next.started_at ?? null, next.finished_at ?? null, next.retry_count ?? 0, next.error_code ?? null,
    next.error ?? null, next.idempotency_key ?? null, JSON.stringify(next.input ?? {}),
    JSON.stringify(next.stages ?? {}), JSON.stringify(next.artifact_refs ?? []),
    JSON.stringify(next.warnings ?? []), next.parent_task_id ?? null, JSON.stringify(next.confirm ?? {}),
    next.resume ? 1 : 0, next.updated_at, id,
  );
  return getTask(id);
}

export function findTaskByIdempotency(key) {
  if (!key) return null;
  return decodeTask(db.prepare('SELECT * FROM tasks WHERE idempotency_key=?').get(key));
}

export function addEvent(taskId, type, stage, detail) {
  db.prepare('INSERT INTO events (task_id, at, type, stage, detail) VALUES (?,?,?,?,?)')
    .run(taskId ?? null, now(), type, stage ?? null, detail ? JSON.stringify(detail).slice(0, 20000) : null);
}

export function taskEvents(taskId) {
  return db.prepare('SELECT * FROM events WHERE task_id=? ORDER BY id').all(taskId)
    .map(row => ({ ...row, detail: safeJson(row.detail, null) }));
}

export function listSchedules(workflowId) {
  const rows = workflowId
    ? db.prepare('SELECT * FROM schedules WHERE workflow_id=? ORDER BY created_at').all(workflowId)
    : db.prepare('SELECT * FROM schedules ORDER BY created_at').all();
  return rows.map(row => ({ ...row, enabled: Boolean(row.enabled), input: safeJson(row.input, {}) }));
}

export function getSchedule(id) {
  const row = db.prepare('SELECT * FROM schedules WHERE id=?').get(id);
  return row ? { ...row, enabled: Boolean(row.enabled), input: safeJson(row.input, {}) } : null;
}

export function putSchedule(record) {
  const ts = now();
  db.prepare(`INSERT INTO schedules (id, name, workflow_id, cron, timezone, enabled, input, last_run_at, next_run_at, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, workflow_id=excluded.workflow_id, cron=excluded.cron,
        timezone=excluded.timezone, enabled=excluded.enabled, input=excluded.input, last_run_at=excluded.last_run_at,
        next_run_at=excluded.next_run_at, updated_at=excluded.updated_at`).run(
    record.id, record.name, record.workflow_id, record.cron, record.timezone ?? 'Asia/Shanghai',
    record.enabled ? 1 : 0, JSON.stringify(record.input ?? {}), record.last_run_at ?? null,
    record.next_run_at ?? null, record.created_at ?? ts, ts,
  );
  return getSchedule(record.id);
}

// ---------- 最小 cron 解析（5 段，分钟粒度，Asia/Shanghai 固定） ----------
export function parseCron(expr) {
  const fields = String(expr ?? '').trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('cron 需要 5 段（分 时 日 月 周）');
  const ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  return fields.map((field, index) => {
    const set = new Set();
    for (const part of field.split(',')) {
      const [range, stepText] = part.split('/');
      const step = stepText ? Number(stepText) : 1;
      if (!Number.isInteger(step) || step < 1) throw new Error(`cron 步长无效：${part}`);
      let [min, max] = ranges[index];
      if (range !== '*') {
        const [a, b] = range.split('-').map(Number);
        if (!Number.isInteger(a)) throw new Error(`cron 字段无效：${part}`);
        min = a;
        max = b === undefined || Number.isNaN(b) ? a : b;
      }
      for (let value = min; value <= max; value += step) set.add(value);
    }
    return set;
  });
}

export function cronMatches(cron, date) {
  const [minutes, hours, days, months, weekdays] = parseCron(cron);
  const weekday = date.getDay();
  if (!minutes.has(date.getMinutes()) || !hours.has(date.getHours())) return false;
  if (!months.has(date.getMonth() + 1)) return false;
  // 日/周同时给出时按“或”处理（与常见 cron 语义一致）
  const dayOk = days.has(date.getDate());
  const weekOk = weekdays.has(weekday);
  const dayStar = String(cron).split(/\s+/)[2] === '*';
  const weekStar = String(cron).split(/\s+/)[4] === '*';
  if (!dayStar && !weekStar) return dayOk || weekOk;
  return dayOk && weekOk;
}

export function nextCronRun(cron, from = new Date()) {
  const cursor = new Date(from.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  for (let index = 0; index < 366 * 24 * 60; index++) {
    if (cronMatches(cron, cursor)) return new Date(cursor.getTime()).toISOString();
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  throw new Error('cron 在一年内没有可执行时间');
}

export function dueSchedules(workflowId, at = new Date()) {
  return listSchedules(workflowId).filter(schedule =>
    schedule.enabled && schedule.next_run_at && Date.parse(schedule.next_run_at) <= at.getTime());
}
