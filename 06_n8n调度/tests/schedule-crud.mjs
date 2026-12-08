// 计划 CRUD / 立即执行 / 暂停恢复 / 幂等 / 取消 —— 真实调用记录
const token = process.argv[2];
const base = 'http://127.0.0.1:8788';
const H = { 'x-ops-key': token, 'content-type': 'application/json' };

async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const log = [];
const record = (label, value) => { log.push({ label, value }); console.log(label, JSON.stringify(value)); };

// 1) 编辑计划：把测试期每分钟的 cron 改成每天 09:00
const edit = await call('PATCH', '/internal/ops/schedules/2f850d57-bf7a-4642-8860-b4d0150c348a', { cron: '0 9 * * *', name: 'W0 定时策划 · 每日 09:00' });
record('patch-daily', { status: edit.status, cron: edit.body?.schedule?.cron, next: edit.body?.schedule?.next_run_at, enabled: edit.body?.schedule?.enabled });

// 2) 新建临时计划
const created = await call('POST', '/internal/ops/schedules', { workflow_id: 'W6', name: '临时 CRUD 计划', cron: '0 3 * * *', input: {} });
const id = created.body.schedule.id;
record('create', { status: created.status, id, cron: created.body.schedule.cron, next: created.body.schedule.next_run_at, enabled: created.body.schedule.enabled });

record('pause', (await call('POST', `/internal/ops/schedules/${id}/pause`)).body.schedule.enabled);
record('resume', (await call('POST', `/internal/ops/schedules/${id}/resume`)).body.schedule.enabled);
const renamed = await call('PATCH', `/internal/ops/schedules/${id}`, { name: '临时 CRUD 计划（改名）' });
record('rename', { name: renamed.body.schedule.name, cron: renamed.body.schedule.cron });

// 3) 立即执行 → 建任务并执行
const run = await call('POST', `/internal/ops/schedules/${id}/run`);
const taskId = run.body.task.task_id;
record('run-now', { status: run.status, task_id: taskId, reused: run.body.reused, trigger: run.body.task.trigger_type, schedule: run.body.task.schedule_id });
const executed = await call('POST', `/internal/ops/tasks/${taskId}/run`, {});
record('run-task', { status: executed.status, task_status: executed.body?.task?.status ?? executed.body?.status });

// 4) 删除计划（任务记录保留）
record('delete', (await call('DELETE', `/internal/ops/schedules/${id}`)).body.ok);

// 5) 幂等：同一 idempotency_key 两次创建
const idemBody = { workflow_id: 'W1', trigger_type: 'manual', input: { script: '幂等测试台词' }, idempotency_key: 'idem-test-2026-12-08-w1' };
const first = await call('POST', '/internal/ops/tasks', idemBody);
const second = await call('POST', '/internal/ops/tasks', idemBody);
record('idempotency', { first: { id: first.body.task.task_id, status: first.status, reused: first.body.reused }, second: { id: second.body.task.task_id, status: second.status, reused: second.body.reused }, same: first.body.task.task_id === second.body.task.task_id });

// 6) 取消
const cancelled = await call('POST', `/internal/ops/tasks/${first.body.task.task_id}/cancel`);
record('cancel', { status: cancelled.status, task_status: cancelled.body.task?.status ?? cancelled.body?.status, code: cancelled.body.task?.error_code });
const afterCancel = await call('POST', `/internal/ops/tasks/${first.body.task.task_id}/run`, {});
record('run-after-cancel', { status: afterCancel.status, code: afterCancel.body?.code });

// 7) 未知计划 404 / 未知阶段 400
record('schedule-404', (await call('GET', '/internal/ops/schedules/00000000-0000-0000-0000-000000000000')).status === 404);
const unknownStage = await call('POST', `/internal/ops/tasks/${taskId}/stages/not_a_stage`);
record('unknown-stage', { status: unknownStage.status, code: unknownStage.body?.code });

const fs = await import('node:fs');
fs.writeFileSync(new URL('../evidence/schedule-crud.json', import.meta.url), JSON.stringify({ at: new Date().toISOString(), log }, null, 2));
