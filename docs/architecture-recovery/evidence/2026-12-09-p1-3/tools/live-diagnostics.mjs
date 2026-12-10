// T1-3 只读取证：对生产 Studio/Ops 数据库做一致性快照后运行诊断。
// 不直接打开生产库写入；先 VACUUM INTO 到临时目录，再在副本上运行读模型。
// 用法：node live-diagnostics.mjs <out.json>
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// 脚本在 docs/.../tools/ 下：按自身位置回推仓库根，避免写死某个 worktree。
const here = import.meta.dirname;
const repo = resolve(here, '..', '..', '..', '..', '..');
const load = name => import(pathToFileURL(join(repo, 'studio', name)).href);
const { openDatabase } = await load('db.mjs');
const { createStateModel } = await load('state.mjs');
const { createObservability } = await load('observability/index.mjs');

const outFile = resolve(process.argv[2] ?? 'live-diagnostics.json');
const project = repo;
const productionRuntime = resolve(process.env.STUDIO_RUNTIME ?? join(repo, '.studio-runtime'));
// 数据库来源与产物目录分开：允许只替换 runtime 来复现“隔离 runtime 缺视频”的历史问题。
const studioDb = resolve(process.env.STUDIO_DB ?? join(productionRuntime, 'studio.sqlite'));
const productionOps = resolve(process.env.STUDIO_OPS_DB ?? join(repo, '06_n8n调度', 'data', 'ops.sqlite'));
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
const haveStudio = snapshot(studioDb, studioCopy);
const haveOps = snapshot(productionOps, opsCopy);

const result = {
  schemaVersion: 'studio.observability.live-diagnostics.v1',
  generatedAt: new Date().toISOString(),
  readOnly: true,
  source: { studio: studioDb, runtime: productionRuntime, ops: productionOps, copiedTo: work },
  available: { studio: haveStudio, ops: haveOps },
  jobs: [],
  verdictCounts: {},
  legacyUsageFindings: null,
  notes: [
    '生产库仅通过 VACUUM INTO 生成临时副本；所有读取发生在副本上。',
    '历史任务早于 T1-2/T1-3，缺少 state_events 与 model_calls 时输出 insufficient_evidence，不编造调用次数。',
    `成片/证据文件按生产 runtime 读取（${productionRuntime}）；不再用空临时目录判断成片丢失。`,
  ],
};

if (haveStudio) {
  // 只读诊断必须能看到真实产物，否则“文件不存在”会被误判成片丢失。
  // 这里直接沿用生产 runtime（只读访问），数据库副本仍在 work 下。
  const runtime = productionRuntime;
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

