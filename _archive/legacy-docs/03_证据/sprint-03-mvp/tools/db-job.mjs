import { DatabaseSync } from 'node:sqlite';
const file = 'E:/抖音流水线/.studio-runtime/studio.sqlite';
const db = new DatabaseSync(file, { readOnly: true });
const parse = (r) => { try { return JSON.parse(r.record); } catch { return {}; } };
const target = process.argv[2];
const jobs = db.prepare('select record from jobs').all().map(parse);
const hit = jobs.filter((j) => !target || j.projectId === target || j.project_id === target);
console.log('matched', hit.length);
if (hit.length) console.log(JSON.stringify(hit[0], null, 2).slice(0, 4000));
