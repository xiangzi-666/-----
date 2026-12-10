// 只读取证：外部导演仓历史预算耗尽案例 task-mxfo158a-ba2ba0。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const taskDir = 'E:/AnimationLab/director-agent/data/tasks/task-mxfo158a-ba2ba0';
const out = process.argv[2];
const task = JSON.parse(readFileSync(join(taskDir, 'task.json'), 'utf8'));
const lines = readFileSync(join(taskDir, 'usage.jsonl'), 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
const sum = key => lines.reduce((acc, row) => acc + (Number.isFinite(row[key]) ? row[key] : 0), 0);
const inputTotal = sum('inputTokens');
const outputTotal = sum('outputTokens');
const explicitTotal = sum('totalTokens');
const statusCounts = {};
for (const row of lines) statusCounts[row.status ?? 'unknown'] = (statusCounts[row.status ?? 'unknown'] ?? 0) + 1;
const events = readFileSync(join(taskDir, 'events.jsonl'), 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
const eventCounts = {};
for (const event of events) eventCounts[event.type ?? 'unknown'] = (eventCounts[event.type ?? 'unknown'] ?? 0) + 1;
const result = {
  schemaVersion: 'director.historical-case.v1',
  generatedAt: new Date().toISOString(),
  readOnly: true,
  taskId: task.id,
  source: taskDir,
  taskState: task.state,
  failure: task.failure,
  recordedUsage: task.usage,
  budget: task.budget,
  usageRows: lines.length,
  usageStatusCounts: statusCounts,
  computed: {
    inputTokens: inputTotal,
    outputTokens: outputTotal,
    totalTokens: explicitTotal || inputTotal + outputTotal,
    totalTokensSource: explicitTotal ? 'provider_total_tokens' : 'sum(input+output); legacy rows lacked total_tokens',
    latencyMs: sum('latencyMs'),
    firstCallAt: lines[0]?.startedAt ?? lines[0]?.ts ?? null,
    lastCallAt: lines.at(-1)?.endedAt ?? lines.at(-1)?.ts ?? null,
    lastCallId: lines.at(-1)?.callId ?? lines.at(-1)?.id ?? null,
  },
  eventCounts,
  finding: '任务失败为 budget_model_calls_exceeded，但 task.usage 全 0；用量只存在于 usage.jsonl，失败路径未回填。T1-3 的 readUsageTotals + 失败回填修复该缺口。',
  limitations: [
    '历史 usage.jsonl 行没有 callId（旧格式），因此无法为每次调用补出稳定 callId；本报告不编造 callId。',
    '历史行未记录 provider 的 cached/reasoning token，标为 unavailable，不按 0 解释。',
  ],
};
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ rows: lines.length, statuses: statusCounts, tokens: result.computed.totalTokens, recorded: task.usage, events: eventCounts }, null, 2));
