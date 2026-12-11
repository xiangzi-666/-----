// 集成分支只读冒烟：对生产库副本启动新服务，验证读模型 / 诊断 / 适配器清单。
// 不建任务、不跑阶段、不写生产库。
import { writeFileSync } from 'node:fs';

const base = process.env.SMOKE_BASE ?? 'http://127.0.0.1:18994';
const out = process.env.SMOKE_OUT ?? 'smoke.json';
const headers = { 'X-Studio-Request': '1' };

async function get(path) {
  const response = await fetch(`${base}${path}`, { headers });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { path, status: response.status, body };
}

const meta = await get('/api/state/meta');
const adapters = await get('/api/execution/adapters');
const usage = await get('/api/usage');
const jobs = await get('/api/jobs');
const ids = Array.isArray(jobs.body) ? jobs.body.slice(0, 3).map(job => job.id) : [];
const details = [];
for (const id of ids) {
  details.push(await get(`/api/state/jobs/${id}`));
  details.push(await get(`/api/observability/jobs/${id}`));
}
const report = {
  checkedAt: new Date().toISOString(),
  base,
  meta: { status: meta.status, enabled: meta.body?.enabled, schema: meta.body?.schemaVersion, testPipeline: meta.body?.testPipeline },
  adapters: { status: adapters.status, ids: (adapters.body?.adapters ?? []).map(item => `${item.id}:${item.status}`) },
  usage: { status: usage.status, aggregate: usage.body?.aggregate ?? null },
  jobs: { status: jobs.status, count: Array.isArray(jobs.body) ? jobs.body.length : null },
  details: details.map(item => ({
    path: item.path, status: item.status,
    verdict: item.body?.diagnosis?.verdict ?? item.body?.state?.job ?? null,
    error: item.body?.error ?? null,
  })),
};
writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if ([meta, adapters, usage, jobs, ...details].some(item => item.status >= 500)) process.exit(1);
