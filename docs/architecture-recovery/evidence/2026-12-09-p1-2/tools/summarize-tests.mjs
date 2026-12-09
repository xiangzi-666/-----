// 从真实 e2e-result.json 派生一致性/并发测试证据，不改变原始结果。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const here = import.meta.dirname;
const dir = join(here, '..');
const e2e = JSON.parse(readFileSync(join(dir, 'e2e-result.json'), 'utf8'));
const before = JSON.parse(readFileSync(join(dir, 'live-state-before.json'), 'utf8'));
const after = JSON.parse(readFileSync(join(dir, 'live-state-after.json'), 'utf8'));
const diff = JSON.parse(readFileSync(join(dir, 'live-state-diff.json'), 'utf8'));

function pick(fragment) {
  const step = e2e.steps.find(item => item.name.includes(fragment));
  if (!step) throw new Error(`缺少测试步骤：${fragment}`);
  if (step.status !== 'PASS') throw new Error(`测试步骤未通过：${fragment}`);
  return step;
}

const common = {
  schema: 't1-2-test-evidence/1',
  generatedAt: new Date().toISOString(),
  source: 'e2e-result.json',
  command: 'node studio/test/state.e2e.mjs --out docs/architecture-recovery/evidence/2026-12-09-p1-2',
  environment: {
    pipeline: '受控 fake pipeline（STUDIO_TEST_PIPELINE=fake）',
    note: '真实 HTTP 服务 + 真实 SQLite；阶段执行器为受控结果，不是真实动画生产',
    ok: e2e.ok,
    steps: e2e.steps.length,
  },
};

const consistency = {
  ...common,
  limitations: [
    'E2E 阶段执行器为受控 fake pipeline，不是真实动画生产',
    '生产库仅只读盘点与只读副本兼容测试，未写入生产库',
    'C07 是生产库盘点前后计数核对，不是 HTTP 用例',
  ],
  cases: [
    {
      id: 'C01-authority-meta', step: pick('读模型元数据').name,
      assertions: ['schemaVersion=state-read-model/1', 'enabled=true', 'testPipeline=true', '人工终审权威包含 ops.sqlite'],
      observed: pick('读模型元数据').detail,
    },
    {
      id: 'C02-project-isolation', step: pick('建立两个独立项目').name,
      assertions: ['两个项目均 201 创建', '两个剧本分别归属各自项目', '后续任务/版本不串项目'],
      observed: pick('建立两个独立项目').detail,
    },
    {
      id: 'C03-version-link', step: pick('版本/项目/审片队列').name,
      assertions: ['版本状态 needs_review', '项目状态 needs_review', '审片队列包含该任务', '镜头数从 DSL 派生为 2'],
      observed: { ...pick('版本/项目/审片队列').detail, shots: pick('真实接口完成 A 项目全阶段').detail.shots },
    },
    {
      id: 'C04-consistency-report', step: pick('一致性报告').name,
      assertions: ['projects=2', 'jobs>=4', 'duplicate-plan-per-director-task=pass'],
      observed: pick('一致性报告').detail,
    },
    {
      id: 'C05-history-readonly', step: pick('服务重启').name,
      assertions: ['重启后旧任务可读', 'queued→interrupted 且业务状态 failed', '旧 /api/jobs 仍返回 >=5 条'],
      observed: pick('服务重启').detail,
    },
    {
      id: 'C06-legacy-toggle', step: pick('legacy').name,
      assertions: ['/api/state/* 返回 503', '旧 /api/jobs 正常返回 200', '旧任务状态仍为 succeeded'],
      observed: pick('legacy').detail,
    },
    {
      id: 'C07-production-counts', step: '生产库盘点前后计数一致',
      assertions: ['projects=6', 'jobs=22', 'script_versions=8', 'plan_versions=6', '前后计数完全相等'],
      observed: { before: before.counts, after: after.counts, equal: diff.countsEqual },
    },
  ],
};

const concurrency = {
  ...common,
  limitations: [
    '并发写用两个 HTTP PUT 持同一 rev 竞争，未构造多进程同时写 SQLite',
    'SQLite 为单进程同步写入，CAS 条件更新是最终防线；多进程部署需换成带事务的数据库或串行写入',
    '未执行真实动画生产，阶段结果由 fake pipeline 产生',
  ],
  cases: [
    {
      id: 'P01-plan-cas', step: pick('并发写入同一方案').name,
      assertions: ['两个写者同 rev 并发更新，恰好 1 个 200', '恰好 1 个 409 且 code=STATE_CONFLICT', '冲突响应 currentRev=base+1', '读模型显示胜者状态，旧快照不覆盖'],
      observed: pick('并发写入同一方案').detail,
    },
    {
      id: 'P02-duplicate-stage', step: pick('同一阶段重复回调').name,
      assertions: ['重复 quality 回调 200 且 reused=true', 'attempt 仍为 1，不重复写'],
      observed: pick('同一阶段重复回调').detail,
    },
    {
      id: 'P03-retry-history', step: pick('失败重试').name,
      assertions: ['compile 首次 422→partial/stage_failed', 'retry 后 compile attempt=2', 'retryCount=1 且 statusHistory 保留', 'job.stage.failed 与 job.retry.requested 事件存在'],
      observed: pick('失败重试').detail,
    },
    {
      id: 'P04-cancel-late', step: pick('取消任务后').name,
      assertions: ['取消后运行中回调 409', 'direct 阶段记为 cancelled', 'succeededStages 为空', 'job.stage.discarded_late 事件存在'],
      observed: pick('取消任务后').detail,
    },
    {
      id: 'P05-job-idempotency', step: pick('任务幂等与项目隔离').name,
      assertions: ['同项目同 key 返回同一 jobId', '跨项目同 key 生成不同 jobId', '显式同 ID 跨项目 409'],
      observed: pick('任务幂等与项目隔离').detail,
    },
    {
      id: 'P06-restart-recovery', step: pick('服务重启').name,
      assertions: ['重启后 queued 任务标记 interrupted', '业务状态 failed 而非 running', 'job.interrupted 事件存在', '旧接口仍可读'],
      observed: pick('服务重启').detail,
    },
  ],
};

writeFileSync(join(dir, 'consistency-tests.json'), JSON.stringify(consistency, null, 2) + '\n', 'utf8');
writeFileSync(join(dir, 'concurrency-tests.json'), JSON.stringify(concurrency, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ consistency: consistency.cases.length, concurrency: concurrency.cases.length, ok: e2e.ok }));
