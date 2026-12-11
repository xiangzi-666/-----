import { DatabaseSync } from 'node:sqlite';
import { existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const db = new DatabaseSync('E:/抖音流水线/.studio-runtime/studio.sqlite', { readOnly: true });
const parse = (r) => { try { return JSON.parse(r.record); } catch { return {}; } };
const jobs = new Map(db.prepare('select record from jobs').all().map(parse).map((j) => [j.id, j]));
const sha = (p) => (existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex') : null);

for (const id of process.argv.slice(2)) {
  const j = jobs.get(id);
  if (!j) { console.log('MISSING', id); continue; }
  const out = {
    id: j.id,
    status: j.status,
    created: j.created,
    planVersionId: j.input?.planVersionId,
    planSha256: j.input?.planSha256,
    parentJob: j.parent ?? j.voiceParent ?? null,
    rework: j.rework ?? null,
    finalArtifact: j.finalArtifact ?? null,
    stageStatus: Object.fromEntries(Object.entries(j.stages ?? {}).map(([k, v]) => [k, v.status])),
    compose: j.stages?.compose?.result ?? null,
    quality: j.stages?.quality?.result ?? null,
    review: j.review ?? null,
    reviewDesk: j.reviewDesk ?? null,
    error: j.error ?? null,
    errorCode: j.errorCode ?? null,
  };
  console.log('\n=====', id, '=====');
  console.log(JSON.stringify(out, null, 1).slice(0, 6000));
  const vid = j.stages?.compose?.result?.output;
  if (vid) {
    const p = `E:/抖音流水线/.studio-runtime/video/${vid}`;
    console.log('VIDEO PATH:', p, existsSync(p) ? `size=${statSync(p).size}` : 'MISSING', 'sha=', sha(p));
  }
}
