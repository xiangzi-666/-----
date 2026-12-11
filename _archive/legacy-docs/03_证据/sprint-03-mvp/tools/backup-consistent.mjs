// 一致性备份：SQLite VACUUM INTO + 配置/代码快照清单
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, copyFileSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const stamp = process.argv[2] ?? new Date().toISOString().replace(/[:.]/g, '-');
const root = 'E:/抖音流水线';
const out = join(root, '.studio-runtime', 'backups', `deploy-${stamp}`);
mkdirSync(out, { recursive: true });

const dbs = [
  ['studio', join(root, '.studio-runtime', 'studio.sqlite')],
  ['ops', join(root, '06_n8n调度', 'data', 'ops.sqlite')],
];
const manifest = { stamp, createdAt: new Date().toISOString(), databases: [], files: [] };

for (const [name, src] of dbs) {
  if (!existsSync(src)) { manifest.databases.push({ name, src, error: 'missing' }); continue; }
  const dest = join(out, `${name}.sqlite`);
  const db = new DatabaseSync(src);
  db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  const check = new DatabaseSync(dest, { readOnly: true });
  const quick = check.prepare('pragma quick_check').get();
  const integrity = Object.values(quick)[0];
  // 关键表计数
  const counts = {};
  for (const t of ['projects', 'jobs', 'plan_versions', 'script_versions', 'state_events', 'usage_log']) {
    try { counts[t] = check.prepare(`select count(*) c from "${t}"`).get().c; } catch { counts[t] = null; }
  }
  check.close();
  db.close();
  manifest.databases.push({ name, src, dest, quickCheck: integrity, counts });
}

const files = [
  ['studio/.env', join(root, 'studio', '.env')],
  ['compose.yaml', join(root, 'compose.yaml')],
  ['stack/ports.json', join(root, 'stack', 'ports.json')],
  ['stack/versions.json', join(root, 'stack', 'versions.json')],
  ['engine-capabilities.json', join(root, 'engine-capabilities.json')],
  ['06_n8n调度/data/ops.token', join(root, '06_n8n调度', 'data', 'ops.token')],
  ['06_n8n调度/data/n8n.api.key', join(root, '06_n8n调度', 'data', 'n8n.api.key')],
];
for (const [label, src] of files) {
  if (!existsSync(src)) { manifest.files.push({ label, error: 'missing' }); continue; }
  const dest = join(out, label.replace(/[\\/]/g, '__'));
  copyFileSync(src, dest);
  manifest.files.push({ label, dest, bytes: readFileSync(src).length });
}

writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
console.log(JSON.stringify(manifest, null, 2));
console.log('BACKUP_DIR=' + out);
