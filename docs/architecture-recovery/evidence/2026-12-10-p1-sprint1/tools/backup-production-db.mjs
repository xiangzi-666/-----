// 集成前正式库备份 + 可恢复性校验（只读源库，不改生产）。
// 产出：backup-<ts>/studio.sqlite, ops.sqlite, manifest.json；并对副本做 quick_check 与行数核对。
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const runtimeDir = resolve(process.env.STUDIO_RUNTIME ?? join(repo, '.studio-runtime'));
const opsDbPath = resolve(process.env.STUDIO_OPS_DB ?? join(repo, '06_n8n调度', 'data', 'ops.sqlite'));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = join(runtimeDir, 'backups', `sprint1-${stamp}`);
mkdirSync(outDir, { recursive: true });

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function backup(source, name) {
  if (!existsSync(source)) return { name, source, skipped: true, reason: 'source_not_found' };
  const target = join(outDir, name);
  const db = new DatabaseSync(source, { readOnly: true });
  db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  db.close();
  const check = new DatabaseSync(target, { readOnly: true });
  const integrity = check.prepare('PRAGMA quick_check').get();
  const tables = check.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name);
  const counts = {};
  for (const table of tables) {
    if (/^(sqlite_)/.test(table)) continue;
    try { counts[table] = check.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n; } catch { counts[table] = null; }
  }
  check.close();
  return {
    name, source, target,
    bytes: statSync(target).size,
    sha256: sha256(target),
    integrity: integrity.quick_check,
    tables: tables.length,
    counts,
    copiedAt: new Date().toISOString(),
  };
}

const studio = backup(join(runtimeDir, 'studio.sqlite'), 'studio.sqlite');
const ops = backup(opsDbPath, 'ops.sqlite');

// 恢复演练：把副本再复制一份到临时目录并打开，证明“可独立恢复”，不依赖源库。
const restored = join(outDir, 'restored-check');
mkdirSync(restored, { recursive: true });
let restoreCheck = null;
if (!studio.skipped) {
  const copy = join(restored, 'studio.sqlite');
  copyFileSync(studio.target, copy);
  const db = new DatabaseSync(copy, { readOnly: false });
  restoreCheck = {
    quickCheck: db.prepare('PRAGMA quick_check').get().quick_check,
    jobs: db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,
    usageRows: db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='usage_log'").get().n
      ? db.prepare('SELECT COUNT(*) AS n FROM usage_log').get().n : 0,
    callRows: db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='model_calls'").get().n
      ? db.prepare('SELECT COUNT(*) AS n FROM model_calls').get().n : 0,
  };
  db.close();
}

const manifest = { generatedAt: new Date().toISOString(), runtimeDir, outDir, studio, ops, restoreCheck };
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify(manifest, null, 2));
