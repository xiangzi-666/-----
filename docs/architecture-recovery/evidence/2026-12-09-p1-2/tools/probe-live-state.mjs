// T1-2 现状取证：只读扫描 studio / ops / director 三处业务状态，输出真实冲突样本。
// 用法：node probe-live-state.mjs --studio <studio.sqlite> --ops <ops.sqlite> --director <tasks dir> --out <json>
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const studioPath = arg('studio');
const opsPath = arg('ops');
const directorDir = arg('director');
const outPath = arg('out');

function rows(db, sql) {
  return db.prepare(sql).all();
}

function parse(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

const report = { generatedAt: new Date().toISOString(), studio: studioPath, ops: opsPath, director: directorDir, findings: {}, samples: {} };

const sdb = new DatabaseSync(studioPath, { readOnly: true });
report.counts = {};
for (const table of ['jobs', 'projects', 'script_versions', 'plan_versions', 'resources', 'settings', 'usage_log']) {
  try { report.counts[table] = sdb.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; } catch { report.counts[table] = null; }
}
const jobs = rows(sdb, 'SELECT record FROM jobs').map(row => parse(row.record, null)).filter(Boolean);
const projects = rows(sdb, 'SELECT record FROM projects').map(row => parse(row.record, null)).filter(Boolean);
const scripts = rows(sdb, 'SELECT record FROM script_versions').map(row => parse(row.record, null)).filter(Boolean);
const plans = rows(sdb, 'SELECT record FROM plan_versions').map(row => parse(row.record, null)).filter(Boolean);

const projectIds = new Set(projects.map(p => p.id));
const scriptIds = new Set(scripts.map(s => s.id));
const planIds = new Set(plans.map(p => p.id));
const jobIds = new Set(jobs.map(j => j.id));

const f = {};
f.jobsTotal = jobs.length;
f.planVersionsTotal = plans.length;
f.projectsTotal = projects.length;
f.jobsWithoutProject = jobs.filter(j => !j.input?.projectId).map(j => j.id);
f.jobsWithUnknownProject = jobs.filter(j => j.input?.projectId && !projectIds.has(j.input.projectId)).map(j => ({ job: j.id, projectId: j.input.projectId }));
f.jobsWithUnknownScript = jobs.filter(j => j.input?.scriptVersionId && !scriptIds.has(j.input.scriptVersionId)).map(j => ({ job: j.id, scriptVersionId: j.input.scriptVersionId }));
f.jobsWithUnknownPlan = jobs.filter(j => j.input?.planVersionId && !planIds.has(j.input.planVersionId)).map(j => ({ job: j.id, planVersionId: j.input.planVersionId }));
f.planProjectMismatch = jobs.filter(j => {
  const plan = plans.find(p => p.id === j.input?.planVersionId);
  return plan && j.input?.projectId && plan.projectId !== j.input.projectId;
}).map(j => ({ job: j.id, jobProject: j.input.projectId, plan: j.input.planVersionId, planProject: plans.find(p => p.id === j.input.planVersionId)?.projectId }));
f.scriptProjectMismatch = jobs.filter(j => {
  const script = scripts.find(s => s.id === j.input?.scriptVersionId);
  return script && j.input?.projectId && script.projectId !== j.input.projectId;
}).map(j => ({ job: j.id, jobProject: j.input.projectId, script: j.input.scriptVersionId, scriptProject: scripts.find(s => s.id === j.input.scriptVersionId)?.projectId }));

// 同一 directorTaskId 被写成多个方案版本 = 重复业务写入
const byDirectorTask = new Map();
for (const plan of plans) {
  if (!plan.directorTaskId) continue;
  byDirectorTask.set(plan.directorTaskId, [...(byDirectorTask.get(plan.directorTaskId) ?? []), plan.id]);
}
f.duplicatePlansPerDirectorTask = [...byDirectorTask.entries()].filter(([, ids]) => ids.length > 1).map(([taskId, ids]) => ({ directorTaskId: taskId, planIds: ids }));

// 一个方案版本被多个任务引用 / 方案声明 productionId 与任务不一致
f.multipleJobsPerPlan = [...new Set(jobs.map(j => j.input?.planVersionId).filter(Boolean))]
  .map(planId => ({ planId, jobs: jobs.filter(j => j.input.planVersionId === planId).map(j => j.id) }))
  .filter(item => item.jobs.length > 1);
f.planProductionIdNotJob = plans.filter(p => p.productionId && !jobIds.has(p.productionId)).map(p => ({ planId: p.id, productionId: p.productionId }));
f.planJobIdMismatch = plans.filter(p => p.jobId && !jobIds.has(p.jobId)).map(p => ({ planId: p.id, jobId: p.jobId }));

// 执行状态 vs 业务状态冲突
f.succeededButReviewFailed = jobs.filter(j => j.status === 'succeeded' && ['fail', 'failed', 'rejected'].includes(j.review?.status))
  .map(j => ({ job: j.id, status: j.status, review: j.review?.status, technicalPass: j.review?.technical_pass }));
f.failedButFinalArtifact = [];
f.statusWithoutStages = jobs.filter(j => !j.stages || Object.keys(j.stages).length === 0).map(j => ({ job: j.id, status: j.status }));
f.runningWithoutStageRunning = jobs.filter(j => j.status === 'running' && !Object.values(j.stages ?? {}).some(s => s.status === 'running'))
  .map(j => ({ job: j.id, status: j.status, stages: Object.fromEntries(Object.entries(j.stages ?? {}).map(([k, v]) => [k, v.status])) }));
f.stageOrderAnomaly = jobs.map(j => {
  const names = Object.keys(j.stages ?? {});
  const failedIndex = names.findIndex(name => j.stages[name].status !== 'succeeded');
  if (failedIndex < 0) return null;
  const laterSucceeded = names.slice(failedIndex + 1).filter(name => j.stages[name].status === 'succeeded');
  return laterSucceeded.length ? { job: j.id, firstNonSucceeded: names[failedIndex], laterSucceeded } : null;
}).filter(Boolean);
f.reviewMissingOnSucceeded = jobs.filter(j => j.status === 'succeeded' && !j.review).map(j => j.id);
f.cancelledWithSucceededStage = jobs.filter(j => j.status === 'cancelled'
  && Object.values(j.stages ?? {}).some(s => s.status === 'succeeded')).map(j => ({ job: j.id, stages: Object.fromEntries(Object.entries(j.stages ?? {}).map(([k, v]) => [k, v.status])) }));
f.interrupted = jobs.filter(j => j.status === 'interrupted').length;
f.projectWithoutScript = projects.filter(p => !scripts.some(s => s.projectId === p.id)).map(p => p.id);
f.projectScriptButNoPlan = projects.filter(p => scripts.some(s => s.projectId === p.id) && !plans.some(pl => pl.projectId === p.id)).map(p => p.id);
f.approvedPlanNoJob = plans.filter(p => p.status === 'approved' && !jobs.some(j => j.input?.planVersionId === p.id))
  .map(p => ({ planId: p.id, projectId: p.projectId, productionId: p.productionId ?? null }));
f.reviewQueue = jobs.filter(j => j.review?.status === 'pending_human_final').map(j => ({ job: j.id, projectId: j.input?.projectId ?? null, review: j.review?.status }));

// 阶段耗时/尝试缺失：无法区分重试
f.stageWithoutAttempt = jobs.map(j => Object.entries(j.stages ?? {}).filter(([, v]) => !Number.isInteger(v.attempt)).length).reduce((a, b) => a + b, 0);
f.jobsWithoutRev = jobs.filter(j => !Number.isInteger(j.rev)).length;

const samples = {};
samples.job = jobs.slice(0, 3).map(j => ({
  id: j.id, status: j.status, created: j.created, updated: j.updated,
  input: { projectId: j.input?.projectId ?? null, scriptVersionId: j.input?.scriptVersionId ?? null, planVersionId: j.input?.planVersionId ?? null, directorTaskId: j.input?.directorTaskId ?? null, mode: j.input?.mode },
  stages: Object.fromEntries(Object.entries(j.stages ?? {}).map(([k, v]) => [k, v.status])),
  review: j.review ? { status: j.review.status, technical: j.review.technical_pass } : null,
  parent: j.parent ?? null,
}));
samples.plan = plans.slice(0, 3).map(p => ({
  id: p.id, projectId: p.projectId, versionNo: p.versionNo, status: p.status, parentId: p.parentId,
  directorTaskId: p.directorTaskId ?? null, productionId: p.productionId ?? null, jobId: p.jobId ?? null,
  shots: Array.isArray(p.dsl?.timeline) ? p.dsl.timeline.length : null,
}));

// ops 任务
report.ops = { tasks: [], findings: {} };
if (opsPath && existsSync(opsPath)) {
  const odb = new DatabaseSync(opsPath, { readOnly: true });
  const tasks = odb.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT 200').all();
  report.ops.tasks = tasks.length;
  report.ops.findings.byStatus = Object.fromEntries(Object.entries(tasks.reduce((acc, task) => { acc[task.status] = (acc[task.status] ?? 0) + 1; return acc; }, {})));
  report.ops.findings.withProject = tasks.filter(t => t.project_id).length;
  report.ops.findings.projectNotInStudio = [...new Set(tasks.map(t => t.project_id).filter(Boolean))].filter(id => !projectIds.has(id));
  report.ops.findings.studioJobIdsInInput = tasks.filter(t => parse(t.input, {})?.id && jobIds.has(parse(t.input, {})?.id)).length;
  report.ops.findings.samples = tasks.slice(0, 5).map(t => ({
    id: t.id, workflow: t.workflow_id, projectId: t.project_id, status: t.status, stage: t.current_stage,
    inputKeys: Object.keys(parse(t.input, {})), stages: Object.keys(parse(t.stages, {})),
  }));
  const events = odb.prepare('SELECT COUNT(*) AS n FROM events').get().n;
  report.ops.findings.events = events;
}

// director 任务
report.director = { tasks: 0, findings: {} };
if (directorDir && existsSync(directorDir)) {
  const records = readdirSync(directorDir).filter(name => name.startsWith('task-')).map(name => {
    const file = join(directorDir, name, 'task.json');
    return existsSync(file) ? parse(readFileSync(file, 'utf8'), null) : null;
  }).filter(Boolean);
  report.director.tasks = records.length;
  report.director.findings.byState = Object.fromEntries(Object.entries(records.reduce((acc, task) => { acc[task.state] = (acc[task.state] ?? 0) + 1; return acc; }, {})));
  report.director.findings.productionIdLinkedToJob = records.filter(t => t.productionId && jobIds.has(t.productionId)).length;
  report.director.findings.productionIdUnknown = records.filter(t => t.productionId && !jobIds.has(t.productionId)).length;
  report.director.findings.studioPlanDirectorTaskIds = plans.filter(p => p.directorTaskId).length;
  report.director.findings.directorTaskIdsSeenInPlans = [...new Set(plans.map(p => p.directorTaskId).filter(Boolean))];
  report.director.findings.missingDirectorTasks = [...new Set(plans.map(p => p.directorTaskId).filter(Boolean))].filter(id => !records.some(t => t.id === id));
  report.director.findings.samples = records.slice(0, 3).map(t => ({ id: t.id, state: t.state, planState: t.planState, productionId: t.productionId ?? null, idempotencyKey: t.idempotencyKey ?? null }));
}

report.findings = f;
report.samples = samples;
if (outPath) writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
else console.log(JSON.stringify(report, null, 2));
