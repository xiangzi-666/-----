// T1-2 状态语义单元测试：node --test studio/test/state.unit.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, insertVersioned, readRev, saveVersioned, appendEvent, listStateEvents } from '../db.mjs';
import {
  assertPlanTransition, planTransitionAllowed, reviewView, jobStatusView, versionStatusView, projectStatusView,
  shotView, jobConflicts, planConflicts,
} from '../businessState.mjs';

const dsl = { dsl: 'director-dsl', project: { fps: 30 }, timeline: [
  { id: 'shot-01', scene: 'a', start: 0, end: 150, intent: '开场' },
  { id: 'shot-02', scene: 'b', start: 150, end: 300, intent: '收尾' },
] };
const plan = { id: 'plan-1', projectId: 'project-1', versionNo: 1, status: 'approved', dsl, dslSha256: 'hash' };
const final = { kind: 'final_video', name: 'final.mp4', exists: true };
const baseJob = {
  id: 'job-1', status: 'succeeded', rev: 3, input: { projectId: 'project-1', planVersionId: 'plan-1' },
  stages: {
    direct: { status: 'succeeded', attempt: 1 },
    review: { status: 'succeeded', attempt: 1 },
    compile: { status: 'succeeded', attempt: 1 },
    render: { status: 'succeeded', attempt: 1 },
    voice: { status: 'succeeded', attempt: 1 },
    compose: { status: 'succeeded', attempt: 1 },
    quality: { status: 'succeeded', attempt: 1 },
  },
  review: { status: 'pending_human_final', technical_pass: true, semantic: 'blocked', verdict: 'pass' },
  config: { reviewer: { capabilities: { image: false } } },
};

test('方案状态机：合法迁移与回退拦截', () => {
  assert.equal(planTransitionAllowed('draft', 'approved'), true);
  assert.equal(planTransitionAllowed('submitted', 'approved'), true);
  assert.equal(planTransitionAllowed('approved', 'revised'), true);
  assert.equal(planTransitionAllowed('approved', 'draft'), false);
  assert.equal(planTransitionAllowed('approved', 'submitted'), false);
  assert.throws(() => assertPlanTransition('approved', 'draft'), error => error.code === 'ILLEGAL_PLAN_TRANSITION' && error.status === 409);
});

test('业务状态：技术通过 + 人工待审 = needs_review，不等于完成', () => {
  const view = jobStatusView(baseJob, { final, quality: null, l1: null, human: null }, {});
  assert.equal(view.businessStatus, 'needs_review');
  assert.equal(view.review.techStatus, 'pass');
  assert.equal(view.review.humanStatus, 'pending');
  assert.equal(view.review.artStatus, 'blocked');
});

test('业务状态：ops W5 人工通过 = approved', () => {
  const view = jobStatusView(baseJob, { final }, { opsReview: { taskId: 'w5', decision: 'approved', decidedAt: '2026-12-10T00:00:00Z' } });
  assert.equal(view.businessStatus, 'approved');
  assert.equal(view.review.humanAuthority, 'ops.w5.confirm');
});

test('业务状态：技术评审失败不能被技术成功掩盖', () => {
  const job = { ...baseJob, review: { status: 'fail', technical_pass: false, semantic: 'blocked', blocking: ['hard_fail'] } };
  const view = jobStatusView(job, { final }, {});
  assert.equal(view.businessStatus, 'failed');
  assert.equal(view.failureKind, 'technical_review_failed');
  assert.ok(view.conflicts.some(item => item.code === 'JOB_STATUS_REVIEW_CONFLICT'));
});

test('业务状态：取消但仍保留已成功阶段 = cancelled + partial 提示', () => {
  const job = { ...baseJob, status: 'cancelled', stages: { direct: { status: 'succeeded', attempt: 1 }, review: { status: 'cancelled', attempt: 1 } } };
  const view = jobStatusView(job, { final: { exists: false } }, {});
  assert.equal(view.businessStatus, 'cancelled');
  assert.ok(view.conflicts.some(item => item.code === 'JOB_PARTIAL_AFTER_CANCEL'));
});

test('业务状态：记录成功但成片缺失 = failed', () => {
  const view = jobStatusView(baseJob, { final: { exists: false } }, {});
  assert.equal(view.businessStatus, 'failed');
  assert.equal(view.failureKind, 'final_artifact_missing');
});

test('业务状态：完成但没有任何评审记录 = done + 明确冲突', () => {
  const job = { ...baseJob, review: undefined, config: {} };
  const view = jobStatusView(job, { final }, {});
  assert.equal(view.businessStatus, 'done');
  assert.ok(view.conflicts.some(item => item.code === 'JOB_REVIEW_MISSING'));
});

test('创作版本状态：approved 方案 + queued 任务 = producing', () => {
  assert.equal(versionStatusView(plan, [{ id: 'j', businessStatus: 'queued' }]).status, 'producing');
  assert.equal(versionStatusView(plan, [{ id: 'j', businessStatus: 'needs_review' }]).status, 'needs_review');
  assert.equal(versionStatusView(plan, [{ id: 'j', businessStatus: 'approved' }]).status, 'approved_release');
  assert.equal(versionStatusView({ ...plan, status: 'revised' }, []).status, 'rework');
  assert.equal(versionStatusView(plan, []).status, 'approved');
});

test('项目状态：空 / 已写剧本 / 生产中 / 需处理', () => {
  assert.equal(projectStatusView({}, {}).status, 'empty');
  assert.equal(projectStatusView({}, { scripts: [{}] }).status, 'scripted');
  assert.equal(projectStatusView({}, { scripts: [{}], plans: [plan], jobs: [{ businessStatus: 'running' }] }).status, 'producing');
  assert.equal(projectStatusView({}, { scripts: [{}], plans: [plan], jobs: [{ businessStatus: 'failed' }] }).status, 'attention');
  assert.equal(projectStatusView({ archived: true }, {}).status, 'archived');
});

test('镜头投影：从 DSL timeline 派生，不伪造镜头产物', () => {
  const shots = shotView(plan);
  assert.equal(shots.length, 2);
  assert.equal(shots[0].shotId, 'shot-01');
  assert.equal(shots[1].durationSeconds, 5);
  assert.deepEqual(shots[0].productionArtifacts, []);
});

test('关联冲突：剧本/方案跨项目错配必须报错', () => {
  const job = { ...baseJob, input: { projectId: 'project-1', planVersionId: 'plan-1', scriptVersionId: 'script-1' } };
  const list = jobConflicts(job, {
    projectIds: new Set(['project-1']),
    plan: { id: 'plan-1', projectId: 'project-2', directorTaskId: 'task-a' },
    script: { id: 'script-1', projectId: 'project-3' },
  });
  assert.ok(list.some(item => item.code === 'JOB_PLAN_PROJECT_MISMATCH'));
  assert.ok(list.some(item => item.code === 'JOB_SCRIPT_PROJECT_MISMATCH'));
});

test('方案冲突：productionId 不是 jobId 不得当任务关联', () => {
  const list = planConflicts({ ...plan, productionId: 'project-1' }, { jobIds: new Set(['job-1']), planIds: new Set(['plan-1']), siblingPlans: [plan] });
  assert.ok(list.some(item => item.code === 'PLAN_PRODUCTION_ID_NOT_JOB'));
});

test('条件更新：过期 rev 返回 STATE_CONFLICT，不覆盖新写入', () => {
  const dir = mkdtempSync(join(tmpdir(), 't12-state-'));
  try {
    const db = openDatabase(dir);
    const record = { id: 'job-cas', status: 'queued' };
    insertVersioned(db, 'jobs', record.id, record);
    assert.equal(readRev(db, 'jobs', record.id), 0);
    record.status = 'running';
    assert.equal(saveVersioned(db, 'jobs', record.id, record, 0), 1);
    const stale = { ...record, status: 'failed' };
    assert.throws(() => saveVersioned(db, 'jobs', record.id, stale, 0), error => error.code === 'STATE_CONFLICT' && error.currentRev === 1);
    assert.equal(readRev(db, 'jobs', record.id), 1);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('事件表：追加后可按 jobId 查询，detail 保留 JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 't12-events-'));
  try {
    const db = openDatabase(dir);
    appendEvent(db, { type: 'job.created', jobId: 'job-e', projectId: 'p-e', detail: { stage: 'direct', attempt: 1 } });
    const events = listStateEvents(db, { jobId: 'job-e' });
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].detail, { stage: 'direct', attempt: 1 });
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('评审权威：studio 记录与 quality.json 冲突必须显式报错', () => {
  const review = reviewView({ ...baseJob }, { quality: { result: { status: 'fail', checks: [{ name: 'fps', status: 'fail' }] } } }, {});
  assert.equal(review.techStatus, 'pass');
  assert.ok(review.conflicts.some(item => item.code === 'REVIEW_TECH_DIVERGENCE'));
});
