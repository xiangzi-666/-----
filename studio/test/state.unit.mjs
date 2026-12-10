// T1-2 状态语义单元测试：node --test studio/test/state.unit.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, insertVersioned, readRev, saveVersioned, appendEvent, listStateEvents, transaction, armEventWriteFailure, disarmEventWriteFailure } from '../db.mjs';
import { validatePlanJobLink } from '../projects.mjs';
import {
  assertPlanTransition, planTransitionAllowed, reviewView, jobStatusView, versionStatusView, projectStatusView,
  shotView, jobConflicts, planConflicts,
} from '../businessState.mjs';

const dsl = { dsl: 'director-dsl', project: { fps: 30 }, timeline: [
  { id: 'shot-01', scene: 'a', start: 0, end: 150, intent: '开场' },
  { id: 'shot-02', scene: 'b', start: 150, end: 300, intent: '收尾' },
] };
const plan = { id: 'plan-1', projectId: 'project-1', versionNo: 1, status: 'approved', dsl, dslSha256: 'hash' };
const final = { kind: 'final_video', name: 'final.mp4', exists: true, bytes: 10, mtime: '2026-12-10T00:00:00Z', sha256: 'a'.repeat(64) };
const baseJob = {
  id: 'job-1', status: 'succeeded', rev: 3, batch: 1, input: { projectId: 'project-1', planVersionId: 'plan-1' },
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

test('业务状态：ops W5 人工通过 + 成片存在 = approved', () => {
  const view = jobStatusView(baseJob, { final }, { opsReview: {
    taskId: 'w5', decision: 'approved', decidedAt: '2026-12-10T00:00:00Z', bound: true,
    artifact: { sha256: final.sha256, capturedAt: '2026-12-09T23:59:00Z' },
  } });
  assert.equal(view.businessStatus, 'approved');
  assert.equal(view.review.humanAuthority, 'ops.w5.confirm');
  assert.equal(view.review.releaseEligible, true);
});

test('发布门禁：人工通过但成片缺失 = needs_review，不得 approved', () => {
  const view = jobStatusView(baseJob, { final: { exists: false } }, { opsReview: {
    taskId: 'w5', decision: 'approved', decidedAt: '2026-12-10T00:00:00Z', bound: true,
  } });
  assert.equal(view.businessStatus, 'failed');
  assert.equal(view.failureKind, 'final_artifact_missing');
  assert.equal(view.review.overall, 'human_approved_not_releasable');
  assert.ok(view.conflicts.some(item => item.code === 'REVIEW_HUMAN_APPROVED_NOT_RELEASABLE'));
});

test('发布门禁：人工通过不得绕过艺术评审失败', () => {
  const job = { ...baseJob, review: { ...baseJob.review, semantic: 'fail' } };
  const view = jobStatusView(job, { final }, { opsReview: {
    taskId: 'w5', decision: 'approved', decidedAt: '2026-12-10T00:00:00Z', bound: true,
    artifact: { sha256: final.sha256, capturedAt: '2026-12-09T23:59:00Z' },
  } });
  assert.equal(view.businessStatus, 'failed');
  assert.equal(view.failureKind, 'art_review_failed');
  assert.ok(view.conflicts.some(item => item.code === 'JOB_STATUS_ART_CONFLICT'));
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

test('项目状态：只按 active version 聚合，历史成功不传给当前版本', () => {
  const project = { activeVersionId: 'plan-2' };
  const plan1 = { ...plan, id: 'plan-1', versionNo: 1 };
  const plan2 = { ...plan, id: 'plan-2', versionNo: 2, status: 'draft' };
  const jobs = [
    { jobId: 'j1', versionId: 'plan-1', businessStatus: 'approved' },
    { jobId: 'j2', versionId: 'plan-2', businessStatus: 'running' },
  ];
  assert.equal(projectStatusView({}, {}).status, 'empty');
  assert.equal(projectStatusView({}, { scripts: [{}] }).status, 'scripted');
  assert.equal(projectStatusView(project, { scripts: [{}], plans: [plan1, plan2], jobs }).status, 'producing');
  assert.equal(projectStatusView(project, { scripts: [{}], plans: [plan1, plan2], jobs: [{ ...jobs[0], businessStatus: 'failed' }] }).status, 'plan_review');
  assert.equal(projectStatusView({ archived: true }, {}).status, 'archived');
});

test('项目状态：同一版本失败不掩盖另一版本成功，当前版本失败 = attention', () => {
  const plan1 = { ...plan, id: 'plan-1', versionNo: 1, status: 'approved' };
  const plan2 = { ...plan, id: 'plan-2', versionNo: 2, status: 'approved' };
  const jobs = [
    { jobId: 'j1', versionId: 'plan-1', businessStatus: 'failed' },
    { jobId: 'j2', versionId: 'plan-2', businessStatus: 'approved' },
  ];
  assert.equal(projectStatusView({ activeVersionId: 'plan-2' }, { scripts: [{}], plans: [plan1, plan2], jobs }).status, 'approved_release');
  assert.equal(projectStatusView({ activeVersionId: 'plan-1' }, { scripts: [{}], plans: [plan1, plan2], jobs }).status, 'attention');
});

test('项目状态：无显式 activeVersionId 时 latest 兜底并标记来源', () => {
  const plan1 = { ...plan, id: 'plan-1', versionNo: 1, status: 'approved' };
  const plan2 = { ...plan, id: 'plan-2', versionNo: 2, status: 'draft' };
  const view = projectStatusView({}, { scripts: [{}], plans: [plan1, plan2], jobs: [{ jobId: 'j1', versionId: 'plan-1', businessStatus: 'approved' }] });
  assert.equal(view.activeVersionId, 'plan-2');
  assert.equal(view.latestVersionId, 'plan-2');
  assert.equal(view.activeVersionSource, 'latest_version_fallback');
  assert.equal(view.status, 'plan_review');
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

test('方案冲突：关联任务的 project/plan/script/director 错配必须报错', () => {
  const linked = { id: 'job-1', input: { projectId: 'project-2', planVersionId: 'plan-2', scriptVersionId: 'script-2', directorTaskId: 'task-2' } };
  const target = { ...plan, jobId: 'job-1', scriptVersionId: 'script-1', directorTaskId: 'task-1' };
  const list = planConflicts(target, { jobIds: new Set(['job-1']), jobs: [linked], planIds: new Set(['plan-1']), siblingPlans: [target] });
  assert.ok(list.some(item => item.code === 'PLAN_JOB_PROJECT_MISMATCH'));
  assert.ok(list.some(item => item.code === 'PLAN_JOB_VERSION_MISMATCH'));
  assert.ok(list.some(item => item.code === 'PLAN_JOB_SCRIPT_MISMATCH'));
  assert.ok(list.some(item => item.code === 'PLAN_JOB_DIRECTOR_MISMATCH'));
});

test('方案冲突：历史孤立任务只读报 UNLINKED，不自动归属', () => {
  const linked = { id: 'job-1', input: {} };
  const target = { ...plan, jobId: 'job-1' };
  const list = planConflicts(target, { jobIds: new Set(['job-1']), jobs: [linked], planIds: new Set(['plan-1']), siblingPlans: [target] });
  assert.ok(list.some(item => item.code === 'PLAN_JOB_UNLINKED'));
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

test('事务：事件写入失败时状态与事件一起回滚', () => {
  const dir = mkdtempSync(join(tmpdir(), 't12-tx-'));
  try {
    const db = openDatabase(dir);
    const record = { id: 'job-tx', status: 'queued' };
    armEventWriteFailure();
    assert.throws(() => transaction(db, () => {
      insertVersioned(db, 'jobs', record.id, record);
      appendEvent(db, { type: 'job.created', jobId: record.id });
    }), error => error.code === 'EVENT_WRITE_FAILED');
    assert.equal(readRev(db, 'jobs', record.id), null, '回滚后任务记录必须不存在');
    assert.equal(listStateEvents(db, { jobId: record.id }).length, 0, '回滚后事件必须不存在');
    disarmEventWriteFailure();
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('事务：嵌套调用加入外层事务，外层回滚时内层状态一并回滚', () => {
  const dir = mkdtempSync(join(tmpdir(), 't12-nested-'));
  try {
    const db = openDatabase(dir);
    const record = { id: 'job-nested', status: 'queued' };
    assert.throws(() => transaction(db, () => {
      transaction(db, () => insertVersioned(db, 'jobs', record.id, record));
      throw new Error('外层失败');
    }), /外层失败/);
    assert.equal(readRev(db, 'jobs', record.id), null);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('事件 detail 超长截断仍是合法 JSON，不产生半截字符串', () => {
  const dir = mkdtempSync(join(tmpdir(), 't12-detail-'));
  try {
    const db = openDatabase(dir);
    const event = appendEvent(db, { type: 'test.large', jobId: 'job-detail', detail: { blob: 'x'.repeat(30000) } });
    const row = db.prepare('SELECT detail FROM state_events WHERE id=?').get(event.id);
    const parsed = JSON.parse(row.detail);
    assert.equal(parsed.truncated, true);
    assert.ok(parsed.preview.length <= 18000);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('方案关联：导演任务冲突拒绝，合法关联通过', () => {
  const dir = mkdtempSync(join(tmpdir(), 't12-link-'));
  let db = null;
  try {
    db = openDatabase(dir);
    const target = { id: '11111111-1111-1111-1111-111111111111', projectId: 'project-1', scriptVersionId: 'script-1', directorTaskId: 'task-1' };
    insertVersioned(db, 'plan_versions', target.id, target);
    assert.throws(() => validatePlanJobLink(db, target, '33333333-3333-3333-3333-333333333333'), error => error.code === 'PLAN_JOB_NOT_FOUND');
    const job = { id: '22222222-2222-2222-2222-222222222222', input: { projectId: 'project-1', planVersionId: '11111111-1111-1111-1111-111111111111', scriptVersionId: 'script-1', directorTaskId: 'task-2' } };
    insertVersioned(db, 'jobs', job.id, job);
    assert.throws(() => validatePlanJobLink(db, target, job.id), error => error.code === 'PLAN_JOB_DIRECTOR_MISMATCH');
    job.input.directorTaskId = 'task-1';
    saveVersioned(db, 'jobs', job.id, job, 0);
    assert.equal(validatePlanJobLink(db, target, job.id).id, job.id);
  } finally {
    try { db?.close(); } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true });
  }
});
