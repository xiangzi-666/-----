import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';

/**
 * SQLite 持久化层（第一阶段）。
 * 旧三表 jobs / settings / resources 保持原结构；新表沿用「id TEXT PRIMARY KEY, record TEXT NOT NULL」风格。
 * 迁移全部为 CREATE TABLE IF NOT EXISTS + 增量列，不执行破坏性 ALTER / DROP / DELETE。
 */

const NEW_TABLES = [
  'providers',
  'models',
  'agent_bindings',
  'projects',
  'script_versions',
  'plan_versions',
  'usage_log',
  'reference_analyses',
  'knowledge_cases',
  'knowledge_rules',
  'knowledge_experiments',
  'ops_topic_leads',
  'ops_publish_ledger',
  'ops_metrics_feedback',
];

/** 需要条件更新（rev CAS）的表；rev 为增量列，老记录默认 0。 */
const VERSIONED_TABLES = ['jobs', 'projects', 'script_versions', 'plan_versions'];

export function openDatabase(runtimeDir) {
  const db = new DatabaseSync(join(runtimeDir, 'studio.sqlite'));
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS resources (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS providers (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS models (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_bindings (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS script_versions (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plan_versions (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS usage_log (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reference_analyses (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge_cases (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge_rules (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge_experiments (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ops_topic_leads (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ops_publish_ledger (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ops_metrics_feedback (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS state_events (
      id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      type TEXT NOT NULL,
      project_id TEXT,
      version_id TEXT,
      plan_id TEXT,
      job_id TEXT,
      execution_id TEXT,
      stage TEXT,
      attempt INTEGER,
      status TEXT,
      error_code TEXT,
      actor TEXT,
      detail TEXT
    );
    CREATE INDEX IF NOT EXISTS state_events_job ON state_events(job_id, at);
    CREATE INDEX IF NOT EXISTS state_events_project ON state_events(project_id, at);
    CREATE INDEX IF NOT EXISTS state_events_plan ON state_events(plan_id, at);`);
  // 增量列：只在缺失时补齐，不重写任何历史 record。
  for (const table of VERSIONED_TABLES) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);
    if (!columns.includes('rev')) db.exec(`ALTER TABLE ${table} ADD COLUMN rev INTEGER NOT NULL DEFAULT 0`);
  }
  return db;
}

export function tableCounts(db) {
  const result = {};
  for (const table of ['jobs', 'settings', 'resources', ...NEW_TABLES, 'state_events']) {
    result[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  }
  return result;
}

export function getRecord(db, table, id) {
  const row = db.prepare(`SELECT record FROM ${table} WHERE id=?`).get(id);
  return row ? JSON.parse(row.record) : null;
}

export function listRecords(db, table) {
  return db.prepare(`SELECT record FROM ${table} ORDER BY rowid`).all().map(row => JSON.parse(row.record));
}

export function putRecord(db, table, id, record) {
  db.prepare(`INSERT INTO ${table} (id, record) VALUES (?, ?)
    ON CONFLICT(id) DO UPDATE SET record=excluded.record`).run(id, JSON.stringify(record));
}

export function deleteRecord(db, table, id) {
  db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
}

/** 读取权威版本号；记录不存在返回 null。 */
export function readRev(db, table, id) {
  const row = db.prepare(`SELECT rev FROM ${table} WHERE id=?`).get(id);
  return row ? Number(row.rev ?? 0) : null;
}

/** 新增带版本号的记录（rev=0）。 */
export function insertVersioned(db, table, id, record) {
  db.prepare(`INSERT INTO ${table} (id, record, rev) VALUES (?, ?, 0)`).run(id, JSON.stringify(record));
  record.rev = 0;
  return 0;
}

/**
 * 条件更新：`UPDATE ... WHERE id=? AND rev=?`，changes=0 即并发冲突。
 * 这是 T1-2 唯一的任务/方案写入原语；业务代码不得直接 UPDATE record。
 */
export function saveVersioned(db, table, id, record, expectedRev) {
  const current = readRev(db, table, id);
  if (current === null) throw fail(404, '记录不存在');
  if (expectedRev !== undefined && expectedRev !== null && Number(expectedRev) !== current) {
    const error = fail(409, '状态已被其他写入更新，请重新读取后再提交');
    error.code = 'STATE_CONFLICT';
    error.currentRev = current;
    error.expectedRev = Number(expectedRev);
    throw error;
  }
  const next = current + 1;
  const result = db.prepare(`UPDATE ${table} SET record=?, rev=? WHERE id=? AND rev=?`)
    .run(JSON.stringify(record), next, id, current);
  if (Number(result.changes) !== 1) {
    const error = fail(409, '并发写入冲突：记录版本已变化');
    error.code = 'STATE_CONFLICT';
    error.currentRev = readRev(db, table, id);
    throw error;
  }
  record.rev = next;
  return next;
}

const transactionDepth = new WeakMap();
let failNextEvent = false;

/**
 * 轻量同步事务：只允许包住本地 SQLite 状态更新与事件追加，
 * 禁止在 fn 内等待网络、模型、渲染或任何 Promise。
 * 嵌套调用加入外层事务；提交/回滚以最外层为准。
 */
export function transaction(db, fn) {
  const depth = transactionDepth.get(db) ?? 0;
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  transactionDepth.set(db, 1);
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      throw new Error('transaction callback must be synchronous');
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 保留原始错误 */ }
    throw error;
  } finally {
    transactionDepth.delete(db);
  }
}

/** 测试专用：让下一次 appendEvent 抛错，用于验证状态与事件同时回滚。 */
export function armEventWriteFailure() {
  failNextEvent = true;
}
export function disarmEventWriteFailure() {
  failNextEvent = false;
}

function eventDetailText(detail) {
  if (detail === undefined || detail === null) return null;
  let full;
  try { full = JSON.stringify(detail); } catch { return JSON.stringify({ truncated: true, error: 'detail_not_serializable' }); }
  if (full.length <= 20000) return full;
  return JSON.stringify({ truncated: true, originalChars: full.length, preview: full.slice(0, 18000) });
}

/** 追加不可变业务事件（T1-3 的事件契约）；detail 超限时保留合法 JSON，不截断成非法字符串。 */
export function appendEvent(db, event) {
  if (failNextEvent) {
    failNextEvent = false;
    const error = fail(500, '事件写入失败（测试注入）');
    error.code = 'EVENT_WRITE_FAILED';
    throw error;
  }
  const record = {
    id: event.id ?? randomUUID(),
    at: event.at ?? new Date().toISOString(),
    type: event.type,
    projectId: event.projectId ?? null,
    versionId: event.versionId ?? null,
    planId: event.planId ?? null,
    jobId: event.jobId ?? null,
    executionId: event.executionId ?? null,
    stage: event.stage ?? null,
    attempt: Number.isInteger(event.attempt) ? event.attempt : null,
    status: event.status ?? null,
    errorCode: event.errorCode ?? null,
    actor: event.actor ?? 'studio',
    detail: event.detail === undefined ? null : event.detail,
  };
  db.prepare(`INSERT INTO state_events (id, at, type, project_id, version_id, plan_id, job_id, execution_id, stage, attempt, status, error_code, actor, detail)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    record.id, record.at, record.type, record.projectId, record.versionId, record.planId, record.jobId,
    record.executionId, record.stage, record.attempt, record.status, record.errorCode, record.actor,
    eventDetailText(record.detail),
  );
  return record;
}

export function listStateEvents(db, filter = {}) {
  const conditions = [];
  const params = [];
  for (const [field, column] of [['jobId', 'job_id'], ['projectId', 'project_id'], ['planId', 'plan_id'], ['type', 'type'], ['stage', 'stage']]) {
    if (filter[field] === undefined || filter[field] === null || filter[field] === '') continue;
    conditions.push(`${column}=?`);
    params.push(filter[field]);
  }
  const limit = Math.min(Math.max(Number(filter.limit ?? 100), 1), 1000);
  const sql = `SELECT * FROM state_events ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY at DESC LIMIT ?`;
  return db.prepare(sql).all(...params, limit).map(row => ({ ...row, detail: safeJson(row.detail, null) }));
}

function safeJson(value, fallback) {
  try { return value === null ? fallback : JSON.parse(value); } catch { return fallback; }
}

/** AES-256-GCM seal/open，密钥由运行时本地 settings.key 派生，与旧版 settings 密钥机制一致。 */
export function createSealer(encryptionKey) {
  function seal(value) {
    if (!value) return '';
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  function open(value) {
    if (!value) return '';
    const bytes = Buffer.from(value, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', encryptionKey, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
  }

  return { seal, open };
}

export function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

export const AGENT_KEYS = [
  'director',
  'reviewer',
  'script_writer',
  'asset_generator',
  'video_reviewer',
  'optimizer',
  'voice_tts',
];

export const MODEL_ROLES = [
  'director',
  'reviewer',
  'script_writer',
  'asset_generator',
  'video_reviewer',
  'optimizer',
  'voice_tts',
];
