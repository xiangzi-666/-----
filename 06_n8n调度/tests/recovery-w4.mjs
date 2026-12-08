// 恢复测试用 W4 生产任务：人工 DSL + 120 秒监控窗口
import { readFileSync } from 'node:fs';

const token = process.argv[2];
const action = process.argv[3] ?? 'create';
const taskId = process.argv[4];
const H = { 'x-ops-key': token, 'content-type': 'application/json' };
const base = 'http://127.0.0.1:8788';

async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

if (action === 'create') {
  const dsl = JSON.parse(readFileSync('E:/抖音流水线/06_n8n调度/tests/fixtures/w2-manual-dsl.json', 'utf8'));
  dsl.project = { ...(dsl.project ?? {}), id: '6d340799-12f4-4b1e-877f-a623cac44b38', title: 'AI-3 恢复测试 · 断点续跑' };
  const created = await call('POST', '/internal/ops/tasks', {
    workflow_id: 'W4', project_id: '6d340799-12f4-4b1e-877f-a623cac44b38', trigger_type: 'manual',
    idempotency_key: 'recovery-test-2026-12-08-w4',
    input: {
      brief: 'AI-3 恢复测试：模拟调度适配器重启后从断点续跑',
      dsl,
      lines: ['夜里，小队长按下按钮。', '平台亮起，任务完成。', '他抬头看向远处。'],
      plan_version_id: '25bfd12b-352d-4b40-ae7b-bc64ceceefba',
      monitor_seconds: 120,
    },
  });
  console.log(JSON.stringify({ status: created.status, task_id: created.body.task?.task_id, reused: created.body.reused }, null, 1));
} else if (action === 'run') {
  const started = await call('POST', `/internal/ops/tasks/${taskId}/run`, {});
  console.log(JSON.stringify({ status: started.status, task: started.body?.task?.status ?? started.body?.status, stage: started.body?.current_stage ?? started.body?.task?.current_stage }, null, 1));
} else if (action === 'retry') {
  const retried = await call('POST', `/internal/ops/tasks/${taskId}/retry`);
  console.log(JSON.stringify({ status: retried.status, task: retried.body?.task?.status ?? retried.body?.status, stage: retried.body?.current_stage ?? retried.body?.task?.current_stage }, null, 1));
  const resumed = await call('POST', '/internal/ops/resume-all', { limit: 3 });
  console.log(JSON.stringify(resumed.body, null, 1));
} else if (action === 'show') {
  const got = await call('GET', `/internal/ops/tasks/${taskId}`);
  const t = got.body.task ?? got.body;
  console.log(JSON.stringify({
    status: t.status, stage: t.current_stage, code: t.error_code, retry: t.retry_count,
    stages: Object.fromEntries(Object.entries(t.stages).map(([k, v]) => [k, { status: v.status, code: v.code ?? null, started: v.started, ended: v.ended }])),
    artifacts: t.artifact_refs.map(a => ({ stage: a.stage, name: a.name, sha256: a.sha256, bytes: a.bytes })),
  }, null, 1));
} else if (action === 'events') {
  const got = await call('GET', `/internal/ops/tasks/${taskId}/events`);
  console.log(JSON.stringify(got.body.events.map(e => ({ at: e.at ?? e.created_at, type: e.type, stage: e.stage, detail: e.detail ?? null })), null, 1));
}
