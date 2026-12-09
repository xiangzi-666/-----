// T1-2 历史数据兼容读：把生产库与产物目录复制到临时运行时，用新代码启动真实服务，
// 验证历史 job/plan 的 project/version 关联不被改写、不被错误挂到其他项目。
// 生产目录只读，不写回；本脚本不改生产 runtime。
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const root = resolve(import.meta.dirname, '..', '..');
const source = 'E:/抖音流水线/.studio-runtime';
const work = 'E:/t1-2-legacy';
const outArg = process.argv.find((value, index, list) => list[index - 1] === '--out');
const outDir = outArg ? resolve(outArg) : join(work, 'evidence');
const runtime = join(work, 'runtime');
rmSync(work, { recursive: true, force: true });
mkdirSync(runtime, { recursive: true });
mkdirSync(outDir, { recursive: true });

for (const entry of ['studio.sqlite', 'studio.sqlite-wal', 'studio.sqlite-shm', 'asset-index.json']) {
  if (existsSync(join(source, entry))) copyFileSync(join(source, entry), join(runtime, entry));
}
function copyTree(src, dest) {
  mkdirSync(dest, { recursive: true });
  for (const item of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, item.name);
    const to = join(dest, item.name);
    if (item.isDirectory()) copyTree(from, to);
    else if (item.isFile()) copyFileSync(from, to);
  }
}
for (const dir of ['jobs', 'video', 'uploads', 'thumbnails', 'renders']) {
  if (existsSync(join(source, dir))) copyTree(join(source, dir), join(runtime, dir));
}
console.log('[legacy] runtime 副本已建立');

const legacyJobId = '0dbf74cf-32b8-47ca-a838-f31d4b7cd645';
const legacyPlanId = 'eb514e4a-dc33-461e-b04c-350a1343bf72';
const sourceDb = new DatabaseSync(join(source, 'studio.sqlite'), { readOnly: true });
const before = {
  jobs: sourceDb.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,
  projects: sourceDb.prepare('SELECT COUNT(*) AS n FROM projects').get().n,
  plans: sourceDb.prepare('SELECT COUNT(*) AS n FROM plan_versions').get().n,
  scripts: sourceDb.prepare('SELECT COUNT(*) AS n FROM script_versions').get().n,
};
const legacyJob = JSON.parse(sourceDb.prepare('SELECT record FROM jobs WHERE id=?').get(legacyJobId).record);
const jobsWithoutProject = sourceDb.prepare('SELECT record FROM jobs').all().map(row => JSON.parse(row.record)).filter(job => !job.input?.projectId).length;
sourceDb.close();
console.log('[legacy] 源库计数', JSON.stringify(before));

const steps = [];
function step(name, detail, status = 'PASS') {
  steps.push({ name, detail, status, at: new Date().toISOString() });
  console.log(`[${status}] ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
}

async function call(method, path, headers = {}) {
  const response = await fetch(`${baseUrl}${path}`, { method, headers, signal: AbortSignal.timeout(15000) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const n8n = createServer((request, response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"ok":true}'); });
await new Promise(resolveListen => n8n.listen(0, '127.0.0.1', resolveListen));
const n8nPort = n8n.address().port;
const port = 18987;
const baseUrl = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: join(root, 'studio'),
  env: { ...process.env, STUDIO_RUNTIME: runtime, STUDIO_PROJECT: root, PORT: String(port), STUDIO_BIND: '127.0.0.1',
    STUDIO_N8N: `http://127.0.0.1:${n8nPort}/webhook/test`, STUDIO_OPS_DB: 'E:/t1-2-legacy/no-ops.sqlite',
    STUDIO_STATE_MODEL: 'v1', STUDIO_TEST_PIPELINE: 'off' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', () => {});
child.stderr.on('data', chunk => { if (String(chunk).trim()) console.error('[legacy]', String(chunk).trim().slice(0, 300)); });

const result = { startedAt: new Date().toISOString(), steps, before, jobsWithoutProject };
try {
  let ready = false;
  for (let index = 0; index < 100; index += 1) {
    try { const response = await fetch(`${baseUrl}/api/state/meta`); if (response.ok) { ready = true; break; } } catch { /* retry */ }
    await delay(100);
  }
  assert.equal(ready, true, '服务未启动');
  const job = await call('GET', `/api/state/jobs/${legacyJobId}`);
  assert.equal(job.status, 200, JSON.stringify(job.body));
  assert.equal(job.body.refs.projectId, legacyJob.input?.projectId ?? null);
  assert.equal(job.body.refs.versionId, legacyJob.input?.planVersionId ?? null);
  assert.ok(job.body.conflicts.some(item => item.code === 'JOB_PROJECT_UNLINKED'), '历史无项目任务必须标记 unlinked');
  assert.notEqual(job.body.state.job, 'approved');
  step('历史任务读取：project/version 与原始记录一致，无项目任务标记 unlinked', {
    job: legacyJobId, projectId: job.body.refs.projectId, versionId: job.body.refs.versionId, state: job.body.state.job,
  });

  const plan = await call('GET', `/api/state/versions/${legacyPlanId}`);
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  assert.ok(plan.body.conflicts.some(item => item.code === 'PLAN_PRODUCTION_ID_NOT_JOB'), '历史 productionId 混用必须标记');
  step('历史方案读取：productionId 不被当成 jobId，冲突显式列出', {
    plan: legacyPlanId, versionStatus: plan.body.version.status, conflicts: plan.body.conflicts.map(item => item.code),
  });

  const projects = await call('GET', '/api/state/projects');
  assert.equal(projects.status, 200);
  assert.equal(projects.body.projects.length, before.projects);
  const projectList = await call('GET', '/api/projects');
  assert.equal(projectList.body.length, before.projects);
  const jobs = await call('GET', '/api/jobs');
  assert.equal(jobs.body.length, before.jobs);
  step('旧接口与新读模型的项目/任务数量一致（无意外减少）', { projects: before.projects, jobs: before.jobs });

  const consistency = await call('GET', '/api/state/consistency');
  assert.equal(consistency.status, 200);
  assert.equal(consistency.body.counts.projects, before.projects);
  assert.equal(consistency.body.counts.jobs, before.jobs);
  assert.equal(consistency.body.counts.plans, before.plans);
  step('一致性报告覆盖全部历史数据，计数与原始库一致', consistency.body.counts);

  result.after = {
    jobs: jobs.body.length,
    projects: projectList.body.length,
    plans: consistency.body.counts.plans,
  };
  result.ok = true;
} catch (error) {
  result.ok = false;
  result.error = { message: String(error.message ?? error), stack: String(error.stack ?? '').slice(0, 2000) };
  step('历史数据兼容读失败', result.error.message, 'FAIL');
  process.exitCode = 1;
} finally {
  child.kill();
  await new Promise(resolveStop => child.once('close', resolveStop));
  n8n.close();
  result.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'legacy-read.json'), JSON.stringify(result, null, 2), 'utf8');
}
console.log(JSON.stringify({ ok: result.ok, steps: steps.length }, null, 2));
