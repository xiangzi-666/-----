// 证据导出：ops 状态 + n8n 执行记录 + 工作流清单（导出前先确认服务在线）
import { writeFileSync, mkdirSync } from 'node:fs';

const token = process.argv[2];
const n8nKey = process.argv[3];
const base = 'http://127.0.0.1:8788';
mkdirSync(new URL('../evidence/', import.meta.url), { recursive: true });

const ops = async (path) => (await fetch(base + path, { headers: { 'x-ops-key': token } })).json();
const n8n = async (path) => (await fetch('http://127.0.0.1:5678/api/v1' + path, { headers: { 'X-N8N-API-KEY': n8nKey } })).json();

const out = {
  exported_at: new Date().toISOString(),
  health: await ops('/health'),
  overview: await ops('/internal/ops/overview'),
  schedules: (await ops('/internal/ops/schedules')).schedules,
  tasks: (await ops('/internal/ops/tasks?limit=200')).tasks,
};

writeFileSync(new URL('../evidence/ops-state.json', import.meta.url), JSON.stringify(out, null, 2));

const wf = await n8n('/workflows?limit=50');
writeFileSync(new URL('../evidence/n8n-workflows.json', import.meta.url), JSON.stringify((wf.data ?? []).map(w => ({ id: w.id, name: w.name, active: w.active, nodes: w.nodes?.length ?? 0, updatedAt: w.updatedAt })), null, 2));

const ex = await n8n('/executions?limit=100&includeData=false');
writeFileSync(new URL('../evidence/n8n-executions.json', import.meta.url), JSON.stringify((ex.data ?? []).map(e => ({ id: e.id, workflowId: e.workflowId, status: e.status, mode: e.mode, startedAt: e.startedAt, stoppedAt: e.stoppedAt })), null, 2));

console.log(JSON.stringify({
  tasks: out.tasks.length,
  schedules: out.schedules.map(s => ({ id: s.id, workflow: s.workflow_id, cron: s.cron, next: s.next_run_at, last: s.last_run_at, enabled: s.enabled })),
  counts: out.overview.counts,
  workflows: (wf.data ?? []).length,
  executions: (ex.data ?? []).length,
}, null, 1));
