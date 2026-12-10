// T1-4 只读盘点：生产库模型配置现状（不写入、不修改）。
// 运行：& 'C:\Program Files\nodejs\node.exe' docs/architecture-recovery/evidence/2026-12-09-p1-4/tools/inventory.mjs [dbPath]
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';

const dbPath = process.argv[2] ?? 'E:/抖音流水线/.studio-runtime/studio.sqlite';
if (!existsSync(dbPath)) {
  console.error(JSON.stringify({ error: 'DB_NOT_FOUND', dbPath }));
  process.exit(2);
}
const db = new DatabaseSync(dbPath, { readOnly: true });
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name);
const counts = Object.fromEntries(tables.map(name => [name, db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n]));
const readAll = table => db.prepare(`SELECT record FROM ${table} ORDER BY rowid`).all().map(row => JSON.parse(row.record));
const settings = Object.fromEntries(db.prepare('SELECT id, value FROM settings').all().map(row => {
  let parsed = null;
  try { parsed = JSON.parse(row.value); } catch { parsed = { invalid: true }; }
  const safe = { ...parsed };
  for (const key of ['key', 'apiKey', 'apiKeySealed']) if (key in safe) safe[key] = safe[key] ? '[REDACTED]' : '';
  return [row.id, safe];
}));
const providers = readAll('providers').map(record => {
  const { apiKeySealed, ...rest } = record;
  return { ...rest, hasSealedKey: Boolean(apiKeySealed) };
});
const models = readAll('models').map(record => ({
  id: record.id, providerId: record.providerId, modelName: record.modelName, role: record.role,
  enabled: record.enabled, capabilities: record.capabilities ?? null,
  probe: record.probe ? { ok: record.probe.ok, testedAt: record.probe.testedAt, probeSchema: record.probe.probeSchema ?? null, fingerprint: record.probe.fingerprint ?? null } : null,
}));
const bindings = readAll('agent_bindings');
const jobs = readAll('jobs').map(job => ({
  id: job.id, status: job.status, created: job.created,
  configKeys: Object.keys(job.config ?? {}),
  director: job.config?.director ? {
    model: job.config.director.model ?? null, modelId: job.config.director.modelId ?? null,
    providerId: job.config.director.providerId ?? null, hasSnapshot: Boolean(job.config.director.snapshot),
    snapshotHash: job.config.director.snapshot?.hash ?? null,
  } : null,
  reviewer: job.config?.reviewer ? {
    model: job.config.reviewer.model ?? null, modelId: job.config.reviewer.modelId ?? null,
    providerId: job.config.reviewer.providerId ?? null, hasSnapshot: Boolean(job.config.reviewer.snapshot),
  } : null,
  modelOverrides: job.input?.modelOverrides ?? null,
}));
const usage = readAll('usage_log');
console.log(JSON.stringify({
  dbPath, tables, counts,
  settings,
  providers, models, bindings,
  jobsSummary: {
    total: jobs.length,
    withDirectorModelId: jobs.filter(job => job.director?.modelId).length,
    withDirectorSnapshot: jobs.filter(job => job.director?.hasSnapshot).length,
    withReviewerModelId: jobs.filter(job => job.reviewer?.modelId).length,
    withModelOverrides: jobs.filter(job => job.modelOverrides && Object.keys(job.modelOverrides).length).length,
    sample: jobs.slice(-6),
  },
  usageSummary: {
    rows: usage.length,
    withModelId: usage.filter(row => row.modelId).length,
    withProviderId: usage.filter(row => row.providerId).length,
    agentKeys: [...new Set(usage.map(row => row.agentKey))],
  },
}, null, 2));
db.close();
