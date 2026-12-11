import { DatabaseSync } from 'node:sqlite';
const file = 'E:/抖音流水线/.studio-runtime/studio.sqlite';
const db = new DatabaseSync(file, { readOnly: true });
const parse = (r) => { try { return JSON.parse(r.record); } catch { return {}; } };
console.log('=== projects ===');
const projects = new Map();
for (const r of db.prepare('select record from projects').all()) {
  const p = parse(r);
  projects.set(p.id, p);
  console.log([p.id, p.name, p.status ?? '', p.createdAt ?? p.created_at ?? ''].join(' | '));
}
console.log('\n=== jobs (recent 30 by any timestamp) ===');
const jobs = db.prepare('select record from jobs').all().map(parse);
jobs.sort((a, b) => String(b.createdAt ?? b.created_at ?? '').localeCompare(String(a.createdAt ?? a.created_at ?? '')));
for (const j of jobs.slice(0, 30)) {
  console.log([
    j.id,
    (projects.get(j.projectId ?? j.project_id)?.name ?? j.projectId ?? '').slice(0, 14),
    j.status,
    j.stage ?? '',
    j.createdAt ?? j.created_at ?? '',
    (j.video?.path ?? j.output?.video ?? j.result?.videoPath ?? ''),
  ].join(' | '));
}
console.log('\n=== plan_versions ===');
for (const pv of db.prepare('select record from plan_versions').all().map(parse)) {
  console.log([pv.id, pv.projectId ?? pv.project_id, pv.version ?? '', pv.status ?? '', pv.planSha256 ?? pv.sha256 ?? '', pv.createdAt ?? ''].join(' | '));
}
