#!/usr/bin/env node
// AI-5 独立 QA 只读探针。所有敏感值只在进程内使用，不写入证据文件。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.argv[2] || 'E:/抖音流水线';
const OUT = process.argv[3] || path.join(ROOT, '.worktrees/ai5-qa/QA_AI5/evidence');
const QA_JOB = process.argv[4] || '7ba9b664-b4ab-42ad-bd15-1f142afd93b8';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, headers = {}, timeout = 5000) {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
    const t = await r.text();
    let body;
    try { body = JSON.parse(t); } catch { body = t.slice(0, 500); }
    return { url, status: r.status, body };
  } catch (e) {
    return { url, status: 0, error: e.message };
  }
}
function readSecret(file, pattern) {
  try {
    const s = fs.readFileSync(file, 'utf8');
    if (pattern) return s.match(pattern)?.[0] || '';
    return s.trim();
  } catch { return ''; }
}
function summary(v) {
  if (Array.isArray(v)) return { type: 'array', length: v.length };
  if (v && typeof v === 'object') return { type: 'object', keys: Object.keys(v).slice(0, 30) };
  return { type: typeof v, value: v };
}

const n8nKey = readSecret(
  path.join(ROOT, '05_导演工作台V1/06_n8n工作流清单.md'),
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/
);
const douyinToken = readSecret(path.join(ROOT, '02_模块交付/抖音CLI接入/runtime/data/service.token'));

const report = {
  generatedAt: new Date().toISOString(),
  tester: 'AI-5 独立 QA',
  root: ROOT,
  secretsUsedButNotLogged: { n8nKey: !!n8nKey, douyinToken: !!douyinToken },
  services: {},
  studio: {},
  n8n: {},
  douyin: {},
  productionChain: {},
  notes: [],
};

for (const [name, url] of Object.entries({
  studio: 'http://127.0.0.1:8787/api/health',
  renderer: 'http://127.0.0.1:18767/health',
  asset: 'http://127.0.0.1:8101/health',
  video: 'http://127.0.0.1:8102/health',
  orchestrator: 'http://127.0.0.1:8788/health',
  n8n: 'http://127.0.0.1:5678/healthz',
  director: 'http://127.0.0.1:17861/healthz',
  douyin: 'http://127.0.0.1:8120/health',
})) {
  const r = await get(url);
  report.services[name] = { status: r.status, summary: summary(r.body) };
}

for (const [name, p] of Object.entries({
  jobs: '/api/jobs',
  projects: '/api/projects',
  providers: '/api/providers',
  models: '/api/models',
  bindings: '/api/agent-bindings',
  usage: '/api/usage',
  resources: '/api/resources',
  settings: '/api/settings',
})) {
  const r = await get('http://127.0.0.1:8787' + p);
  const b = r.body;
  const agg = b?.aggregate;
  report.studio[name] = {
    status: r.status,
    length: Array.isArray(b) ? b.length : undefined,
    aggregate: agg ? summary(agg) : undefined,
    first: Array.isArray(b) && b.length ? summary(b[0]) : undefined,
  };
}

if (n8nKey) {
  const h = { 'X-N8N-API-KEY': n8nKey };
  const wf = await get('http://127.0.0.1:5678/api/v1/workflows', h);
  const ex = await get('http://127.0.0.1:5678/api/v1/executions?limit=200', h);
  const workflows = Array.isArray(wf.body?.data) ? wf.body.data : (Array.isArray(wf.body) ? wf.body : []);
  const executions = Array.isArray(ex.body?.data) ? ex.body.data : (Array.isArray(ex.body) ? ex.body : []);
  const statusCount = {};
  executions.forEach((x) => { statusCount[x.status] = (statusCount[x.status] || 0) + 1; });
  report.n8n = {
    workflows: workflows.length,
    active: workflows.filter((w) => w.active).length,
    workflowsWithAsiaShanghai: workflows.filter((w) => w.settings?.timezone === 'Asia/Shanghai').map((w) => w.name),
    workflowsWithoutTimezone: workflows.filter((w) => !w.settings?.timezone).map((w) => w.name),
    scheduleTriggers: workflows.flatMap((w) => (w.nodes || []).filter((n) => /scheduleTrigger/i.test(n.type)).map((n) => `${w.name}/${n.name}`)),
    executions: executions.length,
    executionStatus: statusCount,
  };
}

if (douyinToken) {
  const h = { 'X-Douyin-Service-Token': douyinToken };
  for (const [name, p] of Object.entries({
    cliVersion: '/api/douyin/v1/cli/version',
    capabilities: '/api/douyin/v1/capabilities',
    authStatus: '/api/douyin/v1/auth/status',
    jobs: '/api/douyin/v1/jobs',
    tasks: '/api/douyin/v1/tasks',
    publishRecords: '/api/douyin/v1/publish/records',
  })) {
    const r = await get('http://127.0.0.1:8120' + p, h);
    const b = r.body?.data ?? r.body;
    report.douyin[name] = {
      status: r.status,
      length: Array.isArray(b) ? b.length : undefined,
      loggedIn: b?.logged_in,
      scopeVerification: b?.scope_verification,
      maskedOpenId: b?.open_id_masked ? '[MASKED]' : undefined,
      capabilitiesCount: Array.isArray(b?.items) ? b.items.length : undefined,
    };
  }
}

const rt = path.join(ROOT, '.studio-runtime');
try {
  const job = JSON.parse(fs.readFileSync(path.join(rt, 'studio.sqlite'), 'utf8').toString().slice(0, 0) || '{}');
  void job;
} catch { /* sqlite 由只读 SQL 另行核对 */ }
try {
  const verify = JSON.parse(fs.readFileSync(path.join(rt, 'jobs', QA_JOB, 'render-verify.json'), 'utf8'));
  const compare = JSON.parse(fs.readFileSync(path.join(rt, 'renders', QA_JOB, 'attempt-1796708307663', 'compare_report.json'), 'utf8'));
  const qualityRaw = fs.readFileSync(path.join(rt, 'jobs', QA_JOB, 'quality.json'), 'utf8');
  const quality = JSON.parse(qualityRaw);
  report.productionChain = {
    jobId: QA_JOB,
    renderVerdict: verify?.checks?.reconstruction?.verdict ?? 'see_compare_report',
    comparedFrames: verify?.checks?.reconstruction?.compared_frames,
    identicalFrames: verify?.checks?.reconstruction?.identical_frames,
    compareVerdict: compare?.verdict,
    compareIdenticalFrames: compare?.identical_frames,
    qualityStatus: quality?.result?.status,
    finalMp4Exists: fs.existsSync(path.join(rt, 'video/videos', `${QA_JOB}.mp4`)),
    note: 'renderVerdict 以 compare_report.json 为准；quality.json 中 job_id 为 video-service 侧作业号，非 studio 作业号。',
  };
} catch (e) {
  report.notes.push('生产链产物读取失败: ' + e.message);
}

fs.mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, `qa_probe_${Date.now()}.json`);
fs.writeFileSync(file, JSON.stringify(report, null, 2), 'utf8');
console.log('WROTE ' + file);
console.log('n8n=' + report.n8n.workflows + ' workflows, ' + report.n8n.executions + ' executions');
console.log('studio jobs=' + report.studio.jobs.length + ', director=' + report.services.director.status);
console.log('qa job quality=' + report.productionChain.qualityStatus + ', identical=' + report.productionChain.compareIdenticalFrames);
void sleep;
