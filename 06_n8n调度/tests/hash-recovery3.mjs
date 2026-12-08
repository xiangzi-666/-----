// 产物哈希核对测试：成功阶段的产物被改动后，resume-all 只重置该阶段
import { appendFileSync } from 'node:fs';

const token = process.argv[2];
const base = 'http://127.0.0.1:8788';
const H = { 'x-ops-key': token, 'content-type': 'application/json' };

async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const created = await call('POST', '/internal/ops/tasks', {
  workflow_id: 'W1', project_id: '6d340799-12f4-4b1e-877f-a623cac44b38', trigger_type: 'manual',
  idempotency_key: 'hash-recovery-2026-12-08-w1-c',
  input: { script: '小队长检查设备。\n屏幕上出现绿色信号。\n他按下启动按钮。', title: '哈希核对测试剧本', project_id: '6d340799-12f4-4b1e-877f-a623cac44b38' },
});
const id = created.body.task.task_id;
console.log('task', id, created.status);

const input = await call('POST', `/internal/ops/tasks/${id}/stages/script_input`, {});
const review = await call('POST', `/internal/ops/tasks/${id}/stages/script_review`, {});
console.log('stages', input.body.stage_status, review.body.stage_status);

const before = await call('GET', `/internal/ops/tasks/${id}`);
const scriptArtifact = before.body.task.artifact_refs.find(a => a.stage === 'script_input');
console.log('script.json before', JSON.stringify(scriptArtifact));

// 篡改产物：追加一个空格，改变 sha256
appendFileSync(scriptArtifact.path, ' ');
const tampered = await call('GET', `/internal/ops/tasks/${id}`);

const retried = await call('POST', `/internal/ops/tasks/${id}/retry`);
console.log('retry', retried.status, retried.body.task?.status, retried.body.task?.current_stage);

const resumed = await call('POST', '/internal/ops/resume-all', { limit: 3 });
console.log('resume-all', JSON.stringify(resumed.body.results.map(r => ({ task: r.task.task_id, status: r.task.status, results: r.results }))));

const after = await call('GET', `/internal/ops/tasks/${id}`);
const t = after.body.task;
console.log('after', JSON.stringify({
  status: t.status, retry: t.retry_count,
  stages: Object.fromEntries(Object.entries(t.stages).map(([k, v]) => [k, { status: v.status, started: v.started, ended: v.ended }])),
  artifacts: t.artifact_refs.map(a => ({ stage: a.stage, name: a.name, sha256: a.sha256 })),
}, null, 1));

const events = (await call('GET', `/internal/ops/tasks/${id}/events`)).body.events.map(e => e.type ?? e.kind);
console.log('events', JSON.stringify(events));

