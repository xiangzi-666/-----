import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { putRecord } from './db.mjs';
import { productionPlanInput } from './projects.mjs';

const projectId = '11111111-1111-1111-1111-111111111111';
const planId = '22222222-2222-2222-2222-222222222222';
const dsl = { dsl: 'director-dsl', timeline: [{ id: 's1', start: 0, end: 10 }] };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE plan_versions (id TEXT PRIMARY KEY, record TEXT NOT NULL);');
  return db;
}

function seed(db, overrides = {}) {
  putRecord(db, 'plan_versions', planId, { id: planId, projectId, dsl, status: 'approved', ...overrides });
}

test('draft 方案提交生产返回 409', () => {
  const db = makeDb();
  seed(db, { status: 'draft' });
  assert.throws(() => productionPlanInput(db, projectId, planId, undefined), error => {
    assert.equal(error.status, 409);
    assert.match(error.message, /方案尚未确认，不能进入正式生产/);
    return true;
  });
});

test('approved 方案但 DSL 被篡改返回 400', () => {
  const db = makeDb();
  seed(db);
  const tampered = { dsl: 'director-dsl', timeline: [{ id: 's1', start: 0, end: 999 }] };
  assert.throws(() => productionPlanInput(db, projectId, planId, tampered), error => {
    assert.equal(error.status, 400);
    assert.match(error.message, /提交的 DSL 与已确认方案不一致/);
    return true;
  });
});

test('approved 方案不带 DSL 使用方案内 DSL 并通过', () => {
  const db = makeDb();
  seed(db);
  assert.deepEqual(productionPlanInput(db, projectId, planId, undefined), dsl);
});

test('键顺序不同但内容一致的 DSL 通过规范化比较', () => {
  const db = makeDb();
  seed(db);
  const reordered = { timeline: [{ end: 10, start: 0, id: 's1' }], dsl: 'director-dsl' };
  assert.deepEqual(productionPlanInput(db, projectId, planId, reordered), dsl);
});
