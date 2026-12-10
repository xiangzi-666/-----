// T1-3 只读取证：对生产 Studio/Ops 数据库做一致性快照后运行诊断。
// 不直接打开生产库写入；先 VACUUM INTO 到临时目录，再在副本上运行读模型。
// 用法：node live-diagnostics.mjs <out.json>
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from 'file:///E:/抖音流水线/.worktrees/T1-3/studio/db.mjs';
import { createStateModel } from 'file:///E:/抖音流水线/.worktrees/T1-3/studio/state.mjs';
import { createObservability } from 'file:///E:/抖音流水线/.worktrees/T1-3/studio/observability/index.mjs';

const outFile = resolve(process.argv[2] ?? 'live-diagnostics.json');
const project = 'E:/抖音流水线/.worktrees/T1-3';
const productionRuntime = 'E:/抖音流水线/.studio-runtime';
const productionOps = 'E:/抖音流水线/06_n8n调度/data/ops.sqlite';
const work = mkdtempSync(join(tmpdir(), 't1-3-live-'));
mkdirSync(work, { recursive: true });

function snapshot(source, target) {
  if (!existsSync(source)) return false;
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  } finally { db.close(); }
  return true;
}

const studioCopy = join(work, 'studio.sqlite');
const opsCopy = join(work, 'ops.sqlite');
const haveStudio = snapshot(join(productionRuntime, 'studio.sqlite'), studioCopy);
const haveOps = snapshot(productionOps, opsCopy);

const result = {
  schemaVersion: 'studio.observability.live-diagnostics.v1',
  generatedAt: new Date().toISOString(),
  readOnly: true,
  source: { studio: join(productionRuntime, 'studio.sqlite'), ops: productionOps, copiedTo: work },
  available: { studio: haveStudio, ops: haveOps },
  jobs: [],
  verdictCounts: {},
  legacyUsageFindings: null,
  notes: [
    '生产库仅通过 VACUUM INTO 生成临时副本；所有读取发生在副本上。',
    '历史任务早于 T1-2/T1-3，缺少 state_events 与 model_calls 时输出 insufficient_evidence，不编造调用次数。',
  ],
};

if (haveStudio) {
  const runtime = mkdtempSync(join(work, 'runtime-'));
  const db = openDatabase(work);
  // openDatabase 只创建缺失表/列；副本本身已是生产结构，不会回写生产库。
  const opsPath = haveOps ? opsCopy : join(work, 'missing-ops.sqlite');
  const state = createStateModel({ db, runtime, project, env: { ...process.env, STUDIO_OPS_DB: opsPath, STUDIO_DIRECTOR_TASKS_DIR: '' } });
  const obs = createObservability({ db, state, runtime });
  const jobs = db.prepare('SELECT id, record FROM jobs ORDER BY rowid').all().map(row => JSON.parse(row.record));
  for (const job of jobs) {
    try {
      const detail = await obs.jobDetail(job.id, { callLimit: 500 });
      result.jobs.push({
        jobId: job.id, status: job.status, business: detail.job,
        verdict: detail.diagnosis.verdict, waitingOn: detail.diagnosis.waitingOn,
        currentStage: detail.diagnosis.currentStage, failedStage: detail.diagnosis.failedStage,
        lastProgressAt: detail.diagnosis.lastProgressAt, basis: detail.diagnosis.basis,
        suggestedAction: detail.diagnosis.suggestedAction,
        calls: detail.calls.length, sentCalls: detail.totals.sentCalls, knownTotalTokens: detail.totals.knownTotalTokens,
        tokensComplete: detail.totals.tokensComplete,
      });
      result.verdictCounts[detail.diagnosis.verdict] = (result.verdictCounts[detail.diagnosis.verdict] ?? 0) + 1;
    } catch (error) {
      result.jobs.push({ jobId: job.id, status: job.status, error: String(error?.message ?? error).slice(0, 300) });
    }
  }
  result.jobs.sort((a, b) => String(a.status).localeCompare(String(b.status)) || String(a.jobId).localeCompare(String(b.jobId)));
  // 旧 usage_log 缺口取证：只统计，不修改。
  const usage = db.prepare('SELECT record FROM usage_log').all().map(row => JSON.parse(row.record));
  result.legacyUsageFindings = {
    rows: usage.length,
    jobs: new Set(usage.map(row => row.jobId)).size,
    rowsWithZeroTokens: usage.filter(row => Number(row.totalTokens ?? 0) === 0).length,
    rowsWithStageField: usage.filter(row => row.stage).length,
    rowsWithAttemptField: usage.filter(row => row.attempt).length,
    rowsWithCallIds: usage.filter(row => Array.isArray(row.callIds) && row.callIds.length).length,
    rowsWithCallsOne: usage.filter(row => Number(row.calls ?? 0) === 1).length,
    sample: usage.slice(0, 5),
  };
}

writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ outFile, jobs: result.jobs.length, verdicts: result.verdictCounts, usage: result.legacyUsageFindings }, null, 2));
