import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('E:/抖音流水线/.studio-runtime/studio.sqlite', { readOnly: true });
const parse = (r) => { try { return JSON.parse(r.record); } catch { return {}; } };
const jobs = db.prepare('select record from jobs').all().map(parse);
const keys = new Set();
for (const j of jobs) for (const k of Object.keys(j)) keys.add(k);
console.log('TOP KEYS:', [...keys].join(', '));
const withProj = jobs.filter((j) => JSON.stringify(j).includes('c58df1bd'));
console.log('jobs mentioning project id:', withProj.length);
for (const j of withProj) {
  const s = JSON.stringify(j);
  console.log(j.id, j.status, j.created, s.match(/c58df1bd[^"]*/)?.[0] ?? '');
  console.log('  keys:', Object.keys(j).join(','));
}
