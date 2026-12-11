import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync, statSync } from 'node:fs';
const db = new DatabaseSync('E:/抖音流水线/.studio-runtime/studio.sqlite', { readOnly: true });
const parse = (r) => { try { return JSON.parse(r.record); } catch { return {}; } };
const jobs = new Map(db.prepare('select record from jobs').all().map(parse).map((j) => [j.id, j]));
for (const id of process.argv.slice(2)) {
  const j = jobs.get(id);
  if (!j) { console.log('MISSING', id); continue; }
  console.log('\n================', id, '================');
  console.log(JSON.stringify(j, null, 1).slice(0, 12000));
}
