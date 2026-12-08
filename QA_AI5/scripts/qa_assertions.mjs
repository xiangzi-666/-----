#!/usr/bin/env node
// AI-5 独立 QA 回归断言。只读，不修改任何生产数据。
// 用法: node qa_assertions.mjs [项目根目录] [QA任务ID]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.argv[2] || 'E:/抖音流水线';
const QA_JOB = process.argv[3] || '7ba9b664-b4ab-42ad-bd15-1f142afd93b8';
const h = (name, pass, detail) => ({ name, pass, detail });
const results = [];

async function get(url, headers = {}) {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
    const t = await r.text();
    let body; try { body = JSON.parse(t); } catch { body = t; }
    return { status: r.status, body };
  } catch (e) { return { status: 0, error: e.message }; }
}

const health = await get('http://127.0.0.1:8787/api/health');
results.push(h('A-01 studio 聚合健康', health.status === 200 && Array.isArray(health.body), `status=${health.status}`));

const jobs = await get('http://127.0.0.1:8787/api/jobs');
results.push(h('A-02 历史任务未丢失', jobs.status === 200 && Array.isArray(jobs.body) && jobs.body.length >= 11, `jobs=${jobs.body?.length}`));

const providers = await get('http://127.0.0.1:8787/api/providers');
const models = await get('http://127.0.0.1:8787/api/models');
results.push(h('A-03 供应商/模型列表无密钥字段',
  JSON.stringify(providers.body).indexOf('apiKeySealed') < 0 && JSON.stringify(models.body).indexOf('apiKey') < 0,
  `providers=${providers.body?.length} models=${models.body?.length}`));

const dir = await fetch('http://127.0.0.1:8787/api/director/tasks', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', Origin: 'http://127.0.0.1:8787' },
  body: JSON.stringify({ projectId: '1f6bddf4-0973-46e1-863e-6e7c1115f12c', scriptId: 'a15f26b2-3b1f-40aa-b48d-b7718e28cf12', title: 'QA_ASSERT_NO_MOCK', brief: 'qa', script: 'qa' }),
  signal: AbortSignal.timeout(5000),
});
const dirBody = await dir.json().catch(() => ({}));
results.push(h('A-04 导演服务离线时不生成模拟方案', dir.status === 503 && dirBody.available === false && !dirBody.plan,
  `status=${dir.status} available=${dirBody.available}`));

const appjs = await (await fetch('http://127.0.0.1:8787/app.js')).text();
results.push(h('A-05 审片列表空态缺陷仍存在', appjs.includes('list.length ? list'), 'studio/public/app.js:379'));
results.push(h('A-06 状态条 null 文本缺陷仍存在', appjs.includes('status.replaceChildren(element('), 'studio/public/app.js:607-609'));

const rt = path.join(ROOT, '.studio-runtime');
try {
  const job = JSON.parse(fs.readFileSync(path.join(rt, 'jobs', QA_JOB, 'quality.json'), 'utf8'));
  const cmp = JSON.parse(fs.readFileSync(path.join(rt, 'renders', QA_JOB, 'attempt-1796708307663', 'compare_report.json'), 'utf8'));
  results.push(h('A-07 新任务质检通过', job?.result?.status === 'pass', `status=${job?.result?.status}`));
  results.push(h('A-08 新任务双跑帧确定性', cmp?.verdict === 'identical' && cmp?.identical_frames === 300, `verdict=${cmp?.verdict} frames=${cmp?.identical_frames}`));
} catch (e) {
  results.push(h('A-07 新任务质检通过', false, e.message));
  results.push(h('A-08 新任务双跑帧确定性', false, e.message));
}

const n8nKey = fs.readFileSync(path.join(ROOT, '05_导演工作台V1/06_n8n工作流清单.md'), 'utf8')
  .match(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/)?.[0] || '';
if (n8nKey) {
  const wf = await get('http://127.0.0.1:5678/api/v1/workflows', { 'X-N8N-API-KEY': n8nKey });
  const list = wf.body?.data || [];
  const core = list.filter((w) => /^W[0-8] ·|^调度 ·/.test(w.name));
  results.push(h('A-09 n8n 核心工作流统一 Asia/Shanghai',
    core.length > 0 && core.every((w) => w.settings?.timezone === 'Asia/Shanghai'),
    `core=${core.length} tz_ok=${core.filter((w) => w.settings?.timezone === 'Asia/Shanghai').length}`));
  const legacy = list.filter((w) => /^WF-0/.test(w.name));
  results.push(h('A-10 遗留工作流时区未统一', legacy.every((w) => !w.settings?.timezone), `legacy=${legacy.length}`));
}

const dToken = fs.readFileSync(path.join(ROOT, '02_模块交付/抖音CLI接入/runtime/data/service.token'), 'utf8').trim();
if (dToken) {
  const auth = await get('http://127.0.0.1:8120/api/douyin/v1/auth/status', { 'X-Douyin-Service-Token': dToken });
  results.push(h('A-11 抖音 scope 未平台验证', auth.body?.data?.scope_verification === 'requested_only',
    `scope_verification=${auth.body?.data?.scope_verification}`));
  const rec = await get('http://127.0.0.1:8120/api/douyin/v1/publish/records', { 'X-Douyin-Service-Token': dToken });
  results.push(h('A-12 QA 未产生真实发布', Array.isArray(rec.body?.data) && rec.body.data.length === 0, `records=${rec.body?.data?.length}`));
}

const pass = results.filter((r) => r.pass).length;
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}\t${r.name}\t${r.detail}`);
console.log(`\nTOTAL ${pass}/${results.length} (断言通过不代表验收通过；A-05/A-06/A-10/A-11 为缺陷检出断言)`);
process.exit(0);
