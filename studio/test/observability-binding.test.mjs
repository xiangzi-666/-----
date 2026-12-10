// 导演遥测归属校验（集成负责人加固）。
// 覆盖：未知 job / 跨项目 / 跨方案 / 未链接 / 错链接导演任务全部拒绝；
// 合法关联只补空不覆盖，调用自带的其他项目 jobId 整条拒绝。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const runtime = mkdtempSync(join(tmpdir(), 'studio-obs-binding-'));

const directorCalls = [
  { callId: 'dir-call-1', status: 'ok', sent: true, stage: 'direct', attempt: 1, totalTokens: 10, usageSource: 'provider' },
  { callId: 'dir-call-2', status: 'ok', sent: true, stage: 'direct', attempt: 1, totalTokens: 5, usageSource: 'provider' },
];

const director = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ state: 'succeeded', usage: { calls: 2 }, totals: {}, calls: directorCalls }));
});
await new Promise(resolve => director.listen(0, '127.0.0.1', resolve));
process.env.DIRECTOR_AGENT_URL = `http://127.0.0.1:${director.address().port}`;

const { openDatabase, insertVersioned } = await import('../db.mjs');
const { createObservability } = await import('../observability/index.mjs');

function jobOf({ id, projectId, planId, directorTaskId }) {
  return {
    id,
    execution: 'exec-1',
    batch: 1,
    config: {},
    input: { projectId, planVersionId: planId, directorTaskId },
  };
}

function seed() {
  const dir = mkdtempSync(join(tmpdir(), 'studio-obs-binding-run-'));
  const db = openDatabase(dir);
  insertVersioned(db, 'jobs', 'job-a', jobOf({ id: 'job-a', projectId: 'project-a', planId: 'plan-a', directorTaskId: 'task-a' }));
  insertVersioned(db, 'jobs', 'job-b', jobOf({ id: 'job-b', projectId: 'project-b', planId: 'plan-b', directorTaskId: 'task-b' }));
  insertVersioned(db, 'jobs', 'job-free', jobOf({ id: 'job-free', projectId: 'project-a', planId: 'plan-a', directorTaskId: null }));
  return { db, obs: createObservability({ db, state: null, runtime: dir }) };
}

async function sync(obs, directorTaskId, refs, searchParams = new URLSearchParams()) {
  try {
    const result = await obs.handleRequest({
      method: 'POST', pathname: `/api/observability/sync/director/${directorTaskId}`, searchParams, body: refs,
    });
    return result;
  } catch (error) {
    return { status: error.status ?? 500, body: { error: { code: error.code ?? null, message: error.message } } };
  }
}

test('导演同步：未知任务/跨项目/跨方案/未链接/错链接一律拒绝', async () => {
  const { obs } = seed();

  const missing = await sync(obs, 'task-a', { jobId: 'job-does-not-exist' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'JOB_NOT_FOUND');

  const crossProject = await sync(obs, 'task-a', { jobId: 'job-a', projectId: 'project-b' });
  assert.equal(crossProject.status, 409);
  assert.equal(crossProject.body.error.code, 'PROJECT_MISMATCH');

  const crossPlan = await sync(obs, 'task-a', { jobId: 'job-a', planId: 'plan-b' });
  assert.equal(crossPlan.status, 409);
  assert.equal(crossPlan.body.error.code, 'PLAN_MISMATCH');

  const wrongTask = await sync(obs, 'task-b', { jobId: 'job-a' });
  assert.equal(wrongTask.status, 409);
  assert.equal(wrongTask.body.error.code, 'DIRECTOR_TASK_MISMATCH');

  const unlinked = await sync(obs, 'task-a', { jobId: 'job-free' });
  assert.equal(unlinked.status, 409);
  assert.equal(unlinked.body.error.code, 'DIRECTOR_LINK_MISSING');

  const unknownPlan = await sync(obs, 'task-a', { planId: 'plan-nowhere' });
  assert.equal(unknownPlan.status, 404);
  assert.equal(unknownPlan.body.error.code, 'PLAN_NOT_FOUND');

  const noStrongId = await sync(obs, 'task-a', { projectId: 'project-a' });
  assert.equal(noStrongId.status, 400);
  assert.equal(noStrongId.body.error.code, 'STRONG_ID_REQUIRED');

  const nothingIngested = obs.list({ directorTaskId: 'task-a' });
  assert.equal(nothingIngested.rows.length, 0, '被拒绝的关联不得留下任何遥测行');
});

test('导演同步：合法关联只补空不覆盖，调用自带的其他项目归属整条拒绝', async () => {
  const { obs } = seed();
  directorCalls[1].projectId = 'project-b'; // 导演侧声称属于另一个项目 → 必须拒绝

  const ok = await sync(obs, 'task-a', { jobId: 'job-a', projectId: 'project-a', planId: 'plan-a' });
  assert.equal(ok.status, 202, JSON.stringify(ok.body));
  assert.equal(ok.body.ingested, 1);
  assert.equal(ok.body.conflicts, 1);
  assert.equal(ok.body.jobId, 'job-a');
  assert.equal(ok.body.projectId, 'project-a', '归属以任务记录为准，不采信调用方猜测');
  assert.equal(ok.body.planId, 'plan-a');

  const rows = obs.list({ jobId: 'job-a' }).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].callId, 'dir-call-1');
  assert.equal(rows[0].projectId, 'project-a');
  assert.equal(rows[0].planId, 'plan-a');
  assert.equal(rows[0].executionId, 'exec-1');
  assert.equal(rows[0].directorTaskId, 'task-a');
  assert.equal(rows[0].source, 'director-agent');

  const otherProject = obs.list({ jobId: 'job-b' }).rows;
  assert.equal(otherProject.length, 0, '冲突调用不得被改写成 job-a 的记录');
});

test('cleanup', () => new Promise(resolve => director.close(resolve)));


