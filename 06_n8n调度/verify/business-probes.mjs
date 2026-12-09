// ENG-01 真实业务探针：导演 / 渲染 / 配音各一条，走真实服务与真实产物。
// 用法：
//   node 06_n8n调度/verify/business-probes.mjs director --out E:\D06_evidence\probes
//   node 06_n8n调度/verify/business-probes.mjs render   --out E:\D06_evidence\probes [--dsl <path>]
//   node 06_n8n调度/verify/business-probes.mjs voice    --out E:\D06_evidence\probes
// 说明：director 需要 17861 与本地模型 18080 在线；render 需要 18767 在线；voice 从 studio 容器访问 studio-tts:5000。
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, copyFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const projectRoot = resolve(flag('--project', process.env.PROJECT_ROOT ?? resolve(here, '..', '..')));
const runtime = join(projectRoot, '.studio-runtime');
const mode = args[0];
const outDir = resolve(flag('--out', join(runtime, 'probes')));
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');

const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const secret = file => { try { return readFileSync(file, 'utf8').trim(); } catch { return ''; } };
const write = (name, value) => {
  const path = join(outDir, name);
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
  console.log(`证据：${path}`);
  return path;
};

async function directorProbe() {
  const base = flag('--base', 'http://127.0.0.1:17861');
  const key = secret(join(runtime, 'director.key'));
  if (!key) throw new Error('缺少 .studio-runtime/director.key，导演 Agent 与工作台将无法互相鉴权');
  const productionId = `ops-probe-${stamp}`;
  const payload = {
    productionId,
    title: `连通探针 ${stamp}`,
    brief: '黄昏检修平台（scene/platform_dusk@1）：检修员（character/pilot_scout@1）站在控制柱旁，第 60 帧抬手按下按钮（prop/button_l@1），信号灯由暗转亮。单镜头 4 秒 120 帧，竖屏，无对白，不要走位。',
    script: '检修员按下按钮，信号灯亮了。',
    mode: 'api',
    reviewRequired: false,
    budget: { maxWallClockMs: 300000, maxModelCalls: 12, maxToolCalls: 16, maxTokens: 200000 },
  };
  const started = new Date().toISOString();
  const response = await fetch(`${base}/v1/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-director-key': key },
    body: JSON.stringify(payload),
  });
  const created = await response.json();
  if (!response.ok) throw new Error(`导演任务创建失败 HTTP ${response.status}: ${JSON.stringify(created).slice(0, 500)}`);
  const taskId = created.task?.id;
  if (!taskId) throw new Error(`导演任务缺少 id：${JSON.stringify(created).slice(0, 300)}`);
  console.log(`导演任务 ${taskId} 已创建（${response.status}），开始真实执行`);

  const deadline = Date.now() + 300000;
  let task = created.task;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 3000));
    const poll = await fetch(`${base}/v1/tasks/${encodeURIComponent(taskId)}`, { headers: { 'x-director-key': key } });
    const body = await poll.json();
    task = body.task ?? task;
    process.stdout.write(`  ${new Date().toISOString()} state=${task.state} phase=${task.phase ?? ''}\n`);
    if (['succeeded', 'failed', 'cancelled'].includes(task.state)) break;
  }
  if (task.state !== 'succeeded') {
    write('director-probe.json', { at: started, taskId, state: task.state, failure: task.failure ?? task.error ?? null, payload });
    throw new Error(`导演任务未成功：state=${task.state}`);
  }
  const resultResponse = await fetch(`${base}/v1/tasks/${encodeURIComponent(taskId)}/result`, { headers: { 'x-director-key': key } });
  const resultBody = await resultResponse.json();
  if (!resultResponse.ok) throw new Error(`导演结果读取失败 HTTP ${resultResponse.status}`);
  const workspace = resultBody.result?.artifacts?.workspace ?? task.workspace;
  let dslPath = null;
  for (const candidate of [join(workspace ?? '', 'plan', 'dsl.json'), join(task.workspace ?? '', 'plan', 'dsl.json')]) {
    if (existsSync(candidate)) { dslPath = candidate; break; }
  }
  if (!dslPath) throw new Error('导演任务成功但未找到 plan/dsl.json');
  const dsl = JSON.parse(readFileSync(dslPath, 'utf8'));
  const frames = dsl.timeline?.at(-1)?.end ?? null;
  const dslCopy = join(outDir, `director-dsl-${stamp}.json`);
  copyFileSync(dslPath, dslCopy);
  const summary = {
    at: started, base, taskId, state: task.state, planState: task.planState, planVersion: task.planVersion,
    modelSnapshot: task.modelSnapshot ?? null,
    usage: resultBody.result?.usage ?? task.usage ?? null,
    workspace, dslPath, dslCopy, dslSha256: sha256(dslCopy), shots: dsl.timeline?.length ?? null, frames,
    productionId,
  };
  write('director-probe.json', summary);
  console.log(`导演探针通过：${taskId}，${summary.shots} 镜头 / ${frames} 帧，DSL ${summary.dslSha256.slice(0, 12)}`);
  return summary;
}

async function renderProbe() {
  const base = flag('--base', 'http://127.0.0.1:18767');
  const key = secret(join(runtime, 'worker.key'));
  if (!key) throw new Error('缺少 .studio-runtime/worker.key');
  let dslPath = flag('--dsl', null);
  if (!dslPath) {
    const last = join(outDir, 'director-probe.json');
    if (!existsSync(last)) throw new Error('没有 --dsl，且找不到 director-probe.json；先跑 director 探针');
    const summary = JSON.parse(readFileSync(last, 'utf8'));
    dslPath = summary.dslCopy ?? summary.dslPath;
  }
  if (!existsSync(dslPath)) throw new Error(`DSL 不存在：${dslPath}`);
  const jobId = randomUUID();
  const jobDir = join(runtime, 'jobs', jobId);
  mkdirSync(jobDir, { recursive: true });
  copyFileSync(dslPath, join(jobDir, 'dsl.json'));
  const headers = { 'content-type': 'application/json', 'x-studio-key': key };

  const compileStarted = Date.now();
  const compileResponse = await fetch(`${base}/compile/${jobId}`, { method: 'POST', headers, body: '{}' });
  const compile = await compileResponse.json();
  if (!compileResponse.ok) throw new Error(`编译失败 HTTP ${compileResponse.status}: ${JSON.stringify(compile).slice(0, 500)}`);
  console.log(`编译通过：${compile.frames} 帧 ${JSON.stringify(compile.canvas)}（${Date.now() - compileStarted}ms）`);

  const renderStarted = Date.now();
  const renderResponse = await fetch(`${base}/render/${jobId}`, { method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(600000) });
  const render = await renderResponse.json();
  if (!renderResponse.ok) throw new Error(`渲染失败 HTTP ${renderResponse.status}: ${JSON.stringify(render).slice(0, 500)}`);
  const manifest = join(jobDir, 'render-manifest.json');
  const verify = join(jobDir, 'render-verify.json');
  const summary = {
    at: new Date().toISOString(), base, jobId, jobDir, dsl: dslPath, frames: render.frames, rootHash: render.hash,
    directory: render.directory, renderMs: Date.now() - renderStarted,
    manifestSha256: existsSync(manifest) ? sha256(manifest) : null,
    verifySha256: existsSync(verify) ? sha256(verify) : null,
    verify: existsSync(verify) ? JSON.parse(readFileSync(verify, 'utf8')) : null,
  };
  write('render-probe.json', summary);
  console.log(`渲染探针通过：job ${jobId}，${render.frames} 帧，root ${String(render.hash).slice(0, 12)}`);
  return summary;
}

function wavInfo(path) {
  const buffer = readFileSync(path);
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') throw new Error('不是有效 WAV 文件');
  let offset = 12;
  let fmt = null;
  let dataBytes = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') fmt = { channels: buffer.readUInt16LE(offset + 10), sampleRate: buffer.readUInt32LE(offset + 12), bits: buffer.readUInt16LE(offset + 22) };
    if (id === 'data') dataBytes = size;
    offset += 8 + size + (size % 2);
  }
  if (!fmt || dataBytes === null) throw new Error('WAV 缺少 fmt/data 块');
  return { bytes: buffer.length, sampleRate: fmt.sampleRate, channels: fmt.channels, bits: fmt.bits,
    seconds: +(dataBytes / (fmt.sampleRate * fmt.channels * (fmt.bits / 8))).toFixed(3) };
}

async function voiceProbe() {
  const container = flag('--container', process.env.STUDIO_CONTAINER ?? 'douyin-studio-studio-1');
  const text = flag('--text', '信号灯亮了，检查完毕。');
  const name = `voice-${stamp}.wav`;
  const inside = `/runtime/voice-probes/${name}`;
  const script = `
const fs = require('node:fs');
(async () => {
  const r = await fetch('http://studio-tts:5000/speech', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: process.env.PROBE_TEXT, instruction: '用平实自然的普通话，像一位检修员在确认设备。', speed: 1 }) });
  if (!r.ok) { const detail = await r.text(); console.error('HTTP ' + r.status + ' ' + detail.slice(0, 300)); process.exit(2); }
  const buffer = Buffer.from(await r.arrayBuffer());
  fs.mkdirSync('/runtime/voice-probes', { recursive: true });
  fs.writeFileSync(${JSON.stringify(inside)}, buffer);
  console.log(JSON.stringify({ status: r.status, path: ${JSON.stringify(inside)}, model: r.headers.get('x-tts-model'), duration: r.headers.get('x-audio-duration'), bytes: buffer.length }));
})();
`;
  const started = new Date().toISOString();
  const result = spawnSync('docker', ['exec', '-e', `PROBE_TEXT=${text}`, container, 'node', '-e', script], { encoding: 'utf8', timeout: 240000 });
  if (result.status !== 0) throw new Error(`配音调用失败：${(result.stderr || result.stdout || '').trim().slice(-600)}`);
  const meta = JSON.parse(result.stdout.trim().split('\n').at(-1));
  const hostPath = join(runtime, 'voice-probes', name);
  if (!existsSync(hostPath)) throw new Error(`配音文件未落到运行时目录：${hostPath}`);
  const info = wavInfo(hostPath);
  const copy = join(outDir, name);
  copyFileSync(hostPath, copy);
  const summary = {
    at: started, container, endpoint: 'http://studio-tts:5000/speech', text, model: meta.model,
    headerDuration: meta.duration, wav: copy, wavBytes: info.bytes, seconds: info.seconds,
    sampleRate: info.sampleRate, channels: info.channels, bits: info.bits, sha256: sha256(copy),
  };
  write('voice-probe.json', summary);
  console.log(`配音探针通过：${info.seconds}s / ${info.sampleRate}Hz，${info.bytes} B，sha ${summary.sha256.slice(0, 12)}`);
  return summary;
}

const modes = { director: directorProbe, render: renderProbe, voice: voiceProbe };
if (!modes[mode]) {
  console.error('用法：node business-probes.mjs <director|render|voice> [--out <dir>]');
  process.exit(2);
}
try {
  await modes[mode]();
} catch (error) {
  console.error(`探针失败：${error.message}`);
  process.exit(1);
}
