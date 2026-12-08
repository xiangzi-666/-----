import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { join } from 'node:path';

/**
 * SQLite 持久化层（第一阶段）。
 * 旧三表 jobs / settings / resources 保持原结构；新表沿用「id TEXT PRIMARY KEY, record TEXT NOT NULL」风格。
 * 迁移全部为 CREATE TABLE IF NOT EXISTS，不执行破坏性 ALTER / DROP / DELETE。
 */

const NEW_TABLES = [
  'providers',
  'models',
  'agent_bindings',
  'projects',
  'script_versions',
  'plan_versions',
  'usage_log',
];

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
    CREATE TABLE IF NOT EXISTS usage_log (id TEXT PRIMARY KEY, record TEXT NOT NULL);`);
  return db;
}

export function tableCounts(db) {
  const result = {};
  for (const table of ['jobs', 'settings', 'resources', ...NEW_TABLES]) {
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
