// W4 真实 webhook 证据采集。
// 入口是工作台 POST /api/jobs（server.mjs 内部向 n8n webhook 派发），或直接提供已有 job id/dispatch 调 webhook。
// 禁止直接调用 /internal/stages/*；本脚本只读取 studio 公开 API 与 n8n execution 数据库。
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, mkdtempSync, rmSync, existsSync, statSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const args = process.argv.slice(2);
const arg = (name, fallback = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const outFile = resolve(repoRoot, arg('--out', 'docs/architecture-recovery/evidence/2026-12-09-p1-1/w4-webhook.json'));
const studioBase = arg('--studio', 'http://127.0.0.1:8787');
const webhookUrl = arg('--webhook-url', 'http://127.0.0.1:5678/webhook/douyin-studio-v1');
const timeoutSec = Number(arg('--timeout', '600'));
const directWebhook = args.includes('--direct-webhook');
const givenJobId = arg('--job-id');
const givenDispatch = arg('--dispatch');
const brief = arg('--brief', '一只像素风小猫在夜晚的城市屋顶散步，发现一盏发光的灯笼，镜头缓缓推近，画面温暖安静。');
const ports = JSON.parse(readFileSync(resolve(repoRoot, 'stack/ports.json'), 'utf8'));
const n8nContainer = ports.services.n8n.container;

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    // 制作台要求写操作带 x-studio-request 头；否则返回 403「请求缺少制作台标识」。
    headers: { 'x-studio-request': '1', ...(options.headers ?? {}) },
    signal: AbortSignal.timeout(options.timeout ?? 20000),
  });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
  return { status: response.status, body };
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', timeout: options.timeout ?? 30000 });
  if (result.status !== 0) throw new Error(`${command} 失败: ${(result.stderr || result.stdout || `exit ${result.status}`).trim().slice(-500)}`);
  return result.stdout.trim();
}

async function pickAssets() {
  const result = await fetchJson(`${studioBase}/api/resources`);
  if (result.status !== 200 || !Array.isArray(result.body)) return [];
  // 资产 id 形如 character/pilot_scout@1，取已交付且未归档的真实目录项。
  const usable = result.body.filter(item => item && item.id && item.archived !== true && !/^@/.test(String(item.id)));
  const byKind = {};
  for (const item of usable) {
    const kind = String(item.kind ?? 'other');
    if (!byKind[kind]) byKind[kind] = item.id;
  }
  const picked = Object.values(byKind).slice(0, 3);
  return picked;
}

async function createJob() {
  const assets = await pickAssets();
  const payload = { mode: assets.length ? 'production' : 'pilot', brief, assets, outputLayout: 'portrait' };
  const result = await fetchJson(`${studioBase}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    timeout: 30000,
  });
  if (result.status !== 202 && result.status !== 200) throw new Error(`创建任务失败 HTTP ${result.status}: ${JSON.stringify(result.body).slice(0, 500)}`);
  return { job: result.body, payload, assets };
}

async function triggerWebhook(jobId, dispatch) {
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: jobId, dispatch }),
    signal: AbortSignal.timeout(20000),
  });
  return { status: response.status, body: (await response.text()).slice(0, 500) };
}

function copyN8nDb() {
  const tmp = mkdtempSync(join(tmpdir(), 't11-w4-db-'));
  const dbPath = join(tmp, 'database.sqlite');
  run('docker', ['cp', `${n8nContainer}:/home/node/.n8n/database.sqlite`, dbPath]);
  return { tmp, dbPath };
}

async function findExecution(jobId, startedAfter) {
  const { DatabaseSync } = await import('node:sqlite');
  const { tmp, dbPath } = copyN8nDb();
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    // n8n 3.x 把执行数据放在 execution_data（executionId 关联），execution_entity 没有 data 列。
    const rows = db.prepare(`
      SELECT e.id, e.workflowId, e.mode, e.status, e.startedAt, e.stoppedAt,
             d.data, d.workflowData
      FROM execution_entity e
      LEFT JOIN execution_data d ON d.executionId = e.id
      WHERE e.workflowId = 'DouyinStudioV1' AND e.mode = 'webhook'
      ORDER BY e.startedAt DESC LIMIT 30
    `).all();
    db.close();
    return rows
      .filter(row => !jobId || String(row.data ?? '').includes(jobId) || String(row.workflowData ?? '').includes(jobId))
      // 传入既有 job id 时不再按时间窗过滤：该 job 的 execution 可能早于本次脚本启动时间。
      .filter(row => !startedAfter || givenJobId || !row.startedAt
        || Date.parse(row.startedAt.replace(' ', 'T') + 'Z') >= startedAfter - 60000)
      .map(row => ({
        id: row.id,
        workflowId: row.workflowId,
        mode: row.mode,
        status: row.status,
        startedAt: row.startedAt,
        stoppedAt: row.stoppedAt,
        binds_job: Boolean(jobId && (String(row.data ?? '').includes(jobId) || String(row.workflowData ?? '').includes(jobId))),
        data_excerpt: String(row.data ?? '').slice(0, 1200),
      }));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function waitForExecution(jobId, startedAfter) {
  const deadline = Date.now() + timeoutSec * 1000;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const rows = await findExecution(jobId, startedAfter);
      if (rows.length) return rows;
    } catch (error) { lastError = error.message; }
    await sleep(3000);
  }
  throw new Error(`未找到 mode=webhook 的 n8n execution${lastError ? `：${lastError}` : ''}`);
}

async function waitForJob(jobId) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const result = await fetchJson(`${studioBase}/api/jobs/${jobId}`);
    if (result.status === 200 && result.body?.id) {
      const status = String(result.body.status ?? '');
      if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(status)) return result.body;
    }
    await sleep(3000);
  }
  throw new Error(`studio job ${jobId} 在 ${timeoutSec}s 内未进入终态`);
}

function probeFinal(jobId) {
  const candidates = [
    resolve(repoRoot, '.studio-runtime/video/videos', `${jobId}.mp4`),
    resolve(repoRoot, '.studio-runtime/videos', `${jobId}.mp4`),
  ];
  const file = candidates.find(path => existsSync(path));
  if (!file) return { file: null, exists: false };
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size', '-of', 'json', file], { encoding: 'utf8' });
  return {
    file: file.replace(/\\/g, '/'),
    exists: true,
    size: statSync(file).size,
    ffprobe_ok: probe.status === 0,
    ffprobe: probe.status === 0 ? JSON.parse(probe.stdout) : (probe.error?.message ?? probe.stderr?.slice(0, 300) ?? 'ffprobe unavailable'),
  };
}

const startedAfter = Date.now();
let job = null;
let webhookResponse = null;
let payload = null;
try {
  if (givenJobId) {
    job = (await fetchJson(`${studioBase}/api/jobs/${givenJobId}`)).body;
    if (!job?.id) throw new Error(`未找到 studio job ${givenJobId}`);
    if (!givenDispatch) throw new Error('--direct-webhook 需要 --dispatch');
    webhookResponse = await triggerWebhook(job.id, givenDispatch);
    payload = { id: job.id, dispatch: givenDispatch };
  } else {
    const created = await createJob();
    job = created.job;
    payload = created.payload;
    // /api/jobs 已通过 studio 内部 n8n 客户端提交到真实 webhook；不直接驱动任何内部阶段。
    webhookResponse = { status: 'auto-dispatched-by-workbench', body: 'studio server.mjs enqueue() 已 POST n8n webhook' };
  }

  const executions = await waitForExecution(job.id, startedAfter);
  const finalJob = await waitForJob(job.id);
  const stageNames = ['direct', 'review', 'compile', 'render', 'voice', 'compose', 'quality'];
  const stages = Object.fromEntries(stageNames.map(name => [name, finalJob.stages?.[name]?.status ?? 'not_run']));
  const businessOk = finalJob.status === 'succeeded' && stages.quality === 'succeeded';
  const failedStage = stageNames.find(name => stages[name] === 'failed') ?? null;
  // 调度结果与业务结果分开判定：n8n 真实收到 webhook 并推进即调度成功；
  // 成片质量、导演产出等属业务结果，可能因 P2/P3 已知缺陷失败，不得混为一谈。
  const execution = executions.find(item => item.binds_job) ?? executions[0] ?? null;
  const schedulingOk = Boolean(execution)
    && execution.workflowId === 'DouyinStudioV1'
    && execution.mode === 'webhook';

  const report = {
    at: new Date().toISOString(),
    result: schedulingOk ? (businessOk ? 'PASS' : 'SCHEDULE_PASS_BUSINESS_FAIL') : 'FAIL',
    scheduling_ok: schedulingOk,
    business_ok: businessOk,
    entry: directWebhook || givenJobId ? 'direct-webhook' : 'workbench-api-auto-webhook',
    webhook_url: webhookUrl,
    request: { id: job.id, dispatch_redacted: Boolean(payload?.dispatch), mode: payload?.mode },
    webhook_response: webhookResponse,
    n8n_execution: execution ? {
      id: execution.id,
      workflowId: execution.workflowId,
      mode: execution.mode,
      status: execution.status,
      startedAt: execution.startedAt,
      stoppedAt: execution.stoppedAt,
      binds_job: execution.binds_job,
    } : null,
    n8n_executions: executions,
    studio_job: {
      id: finalJob.id,
      status: finalJob.status,
      error: finalJob.error ?? null,
      failed_stage: failedStage,
      stages,
    },
    final_video: finalJob.status === 'succeeded' ? probeFinal(finalJob.id) : { exists: false, note: '任务未成功，无成片' },
    note: 'HTTP 200/onReceived 不作为成功依据；成功由 mode=webhook execution + studio 终态 + 成片/失败阶段共同判定。',
  };
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(report, null, 2));
  process.exit(schedulingOk ? 0 : 1);
} catch (error) {
  const report = { at: new Date().toISOString(), result: 'FAIL', error: error.message, job_id: job?.id ?? null };
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.error(JSON.stringify(report, null, 2));
  process.exit(1);
}
