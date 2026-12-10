import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { test, after } from 'node:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPipeline } from './pipeline.mjs';

// 本文件的配音、混音、编码、字幕烧录、音频分析全部由本进程内的测试替身应答，
// 只验证 pipeline 的接线与时间编排；真实 CosyVoice 与真实成片在独立取证目录留证。

const dsl = {
  dsl: 'director-dsl', schemaVersion: '0.1', project: { fps: 30, width: 320, height: 180 },
  scenes: [{ id: 'platform_dusk', bounds: { left: 8, right: 306 } }],
  timeline: [
    { id: 'shot-01', start: 0, end: 150, intent: '走近', events: [
      { id: 'shot-01-move', type: 'move', subject: 'scout', start: 5, duration: 125, to: { x: 140, y: 139 } }] },
    { id: 'shot-02', start: 150, end: 390, intent: '按压', events: [
      { id: 'shot-02-move', type: 'move', subject: 'scout', start: 155, duration: 155, to: { x: 189, y: 139 } },
      { id: 'shot-02-press', type: 'interact', subject: 'scout', start: 315, duration: 45, target: 'button', point: 'press' },
      { id: 'shot-02-signal', type: 'set_state', subject: 'button', start: 323, duration: 0, state: { signal: 'on' } }] },
    { id: 'shot-03', start: 390, end: 540, intent: '离开', events: [
      { id: 'shot-03-move', type: 'move', subject: 'scout', start: 395, duration: 125, to: { x: 140, y: 139 } }] },
  ],
};

function speechWave(seconds = 1.5, rate = 24000) {
  const header = Buffer.alloc(44);
  const length = Math.round(seconds * rate) * 2;
  header.write('RIFF', 0); header.writeUInt32LE(36 + length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(length, 40);
  const pcm = Buffer.alloc(length);
  for (let index = 0; index < length / 2; index += 1) {
    pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 240 * index / rate) * 6000), index * 2);
  }
  return Buffer.concat([header, pcm]);
}

const live = [];
after(() => { for (const server of live) { server.closeAllConnections?.(); server.close(); } });

async function stub({ silence = [{ start: 4.6, end: 5.4, duration: 0.8 }], filmSilence = null } = {}) {
  const seen = { speech: [], mix: [], encode: [], burn: [], analysis: [] };
  const jobs = new Map();
  let counter = 0;
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    const send = payload => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(payload)); };
    if (request.url === '/speech') {
      seen.speech.push(JSON.parse(text));
      response.writeHead(200, { 'content-type': 'audio/wav', 'x-tts-model': 'stub-cosyvoice', 'x-audio-duration': '1.5' });
      return response.end(speechWave());
    }
    if (request.url.startsWith('/jobs/')) {
      const id = request.url.split('/')[2];
      return send(jobs.get(id) ?? { status: 'failed', error: 'unknown' });
    }
    if (request.url === '/audio/mix') {
      seen.mix.push(JSON.parse(text));
      const id = `mix-${counter += 1}`;
      jobs.set(id, { job_id: id, status: 'succeeded', result: {} });
      return send({ job_id: id });
    }
    if (request.url === '/analysis/audio') {
      const body = JSON.parse(text);
      seen.analysis.push(body);
      const id = `an-${counter += 1}`;
      const intervals = String(body.output_dir ?? '').includes('-final') ? (filmSilence ?? silence) : silence;
      jobs.set(id, { job_id: id, status: 'succeeded', result: { silence: { intervals, threshold_dbfs: -45 } } });
      return send({ job_id: id });
    }
    if (request.url === '/video/encode' || request.url === '/subtitle/burn') {
      seen[request.url === '/video/encode' ? 'encode' : 'burn'].push(JSON.parse(text));
      const id = `job-${counter += 1}`;
      jobs.set(id, { job_id: id, status: 'succeeded' });
      return send({ job_id: id });
    }
    if (request.url.startsWith('/portrait/')) {
      const id = `job-${counter += 1}`;
      jobs.set(id, { job_id: id, status: 'succeeded' });
      return send({ job_id: id, output: 'videos/native.mp4' });
    }
    response.writeHead(404); response.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  live.push(server);
  return { server, seen, base: `http://127.0.0.1:${server.address().port}` };
}

async function jobFor(root, id, input) {
  const folder = join(root, 'jobs', id);  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'dsl.json'), JSON.stringify(dsl));
  return {
    id, input: { lines: [], starts: [], tones: [], outputLayout: 'native', voice: '平稳克制', soundDesign: {},
      designSilence: [{ start: 4.5, end: 5.5, reason: '走位结束后的停顿，留给画面' }], ...input },
    config: {}, stages: {
      compile: { result: { fps: 30, frames: 540, canvas: { width: 320, height: 180 } } },
      render: { result: { frames: 540, directory: `renders/${id}/frames` } },
    },
  };
}

test('配音阶段：真实音频长度排字幕、按事件触发音效、混音并自检', async () => {
  const { server, seen, base } = await stub();
  const root = join('.studio-runtime', 'dev-scratch', 'pipeline-audio', 'ok');
  await rm(root, { recursive: true, force: true });
  try {
    const pipeline = createPipeline({ runtime: root, project: '.', urls: { tts: base, video: base, portrait: base, render: '' },
      key: 'test', lookup: () => ({}) });
    const job = await jobFor(root, 'job-ok', {
      lines: ['按下按钮，信号灯亮了。', '灯稳了，转身离开。', '收工走人。'],
      lineAnchors: ['shot-02-press', { anchor: 'shot-03-move' }],
    });
    const result = await pipeline.voice(job);
    assert.equal(result.calls, 3);
    assert.equal(seen.speech.length, 3);
    assert.equal(result.cues[0].anchor, 'shot-02-press');
    assert.equal(result.cues[0].start, 10.15);
    assert.equal(result.cues[0].text, '按下按钮，信号灯亮了。');
    assert.equal(result.cues[1].start, 13.217);
    const mix = seen.mix[0];
    assert.equal(mix.duration, 18);
    assert(mix.inputs.length >= 3);
    const press = mix.inputs.filter(layer => layer.path.includes('button-press'));
    assert.equal(press.length, 1);
    assert.equal(press[0].offset, 10.5);
    const chime = mix.inputs.filter(layer => layer.path.includes('signal-on'));
    assert.equal(chime[0].offset, 10.767);
    assert(mix.inputs.some(layer => layer.path.includes('ambience')));
    const srt = await readFile(join(root, 'video', 'subtitles', 'job-ok.srt'), 'utf8');
    assert.match(srt, /00:00:10,150 --> 00:00:11,650/);
    const plan = JSON.parse(await readFile(join(root, 'jobs', 'job-ok', 'audio-plan.json'), 'utf8'));
    assert.equal(plan.mix.library['sfx/button-press@1'].license.includes('原创'), true);
    assert.equal(plan.audit.verdict, 'pass');
    assert.equal(result.audit.verdict, 'pass');
    assert.equal(result.designedSilence[0].start, 4.5);
    const key = plan.keyTimes.rows.find(row => row.event === 'shot-02-press');
    assert.equal(key.frame, 315);
    assert.equal(key.sfx[0].at, 10.5);
  } finally { server.close(); }
});

test('结构化字幕策略：字符串台词也能按 lineAnchors 落到对应镜头', async () => {
  const { server, base } = await stub();
  const root = join('.studio-runtime', 'dev-scratch', 'pipeline-audio', 'anchors');
  await rm(root, { recursive: true, force: true });
  try {
    const pipeline = createPipeline({ runtime: root, project: '.', urls: { tts: base, video: base, portrait: base, render: '' },
      key: 'test', lookup: () => ({}) });
    const job = await jobFor(root, 'job-anchors', {
      lines: ['按下按钮，信号灯亮了。', '灯稳了，转身离开。'],
      lineAnchors: ['shot-02-press', 'shot-03-move'],
      subtitlePolicy: 'full',
      designSilence: [{ start: 0, end: 10.5, reason: '开场留白，等待角色入画' }],
    });
    const result = await pipeline.voice(job);
    assert.equal(result.cues[0].shot, 'shot-02');
    assert.ok(result.cues[0].start >= 10, `第一句应落在第二镜的事件附近：${result.cues[0].start}`);
    assert.equal(result.cues[1].shot, 'shot-03');
    assert.ok(result.cues[1].start >= 12.5, `第二句应落在第三镜，而不是回到第一镜：${result.cues[1].start}`);
  } finally { server.close(); }
});

test('成片合成：混音轨送到编码与字幕烧录，成片静音自检不过则阻断', async () => {
  const { server, seen, base } = await stub({ filmSilence: [{ start: 5.85, end: 18, duration: 12.15 }] });
  const root = join('.studio-runtime', 'dev-scratch', 'pipeline-audio', 'compose');
  await rm(root, { recursive: true, force: true });
  try {
    const pipeline = createPipeline({ runtime: root, project: '.', urls: { tts: base, video: base, portrait: base, render: '' },
      key: 'test', lookup: () => ({}) });
    const job = await jobFor(root, 'job-compose', { lines: ['按下按钮，信号灯亮了。'], lineAnchors: ['shot-02-press'] });
    const voice = await pipeline.voice(job);
    job.stages.voice = { status: 'succeeded', result: voice };
    await assert.rejects(pipeline.compose(job), /非设计静音/);
    assert.equal(seen.encode.at(-1).audio.path, 'audio/job-compose-mix.wav');
    assert.equal(seen.burn.at(-1).subtitle, 'subtitles/job-compose.srt');

    const clean = await stub();
    const pipeline2 = createPipeline({ runtime: join(root, 'clean'), project: '.',
      urls: { tts: clean.base, video: clean.base, portrait: clean.base, render: '' }, key: 'test', lookup: () => ({}) });
    const job2 = await jobFor(join(root, 'clean'), 'job-clean', { lines: ['按下按钮，信号灯亮了。'], lineAnchors: ['shot-02-press'] });
    job2.stages.voice = { status: 'succeeded', result: await pipeline2.voice(job2) };
    const composed = await pipeline2.compose(job2);
    assert.equal(composed.output, 'videos/job-clean.mp4');
    assert.equal(composed.audio.verdict, 'pass');
    assert.equal(clean.seen.encode.at(-1).output, 'videos/job-clean-native.mp4');
    assert.equal(clean.seen.burn.at(-1).video, 'videos/job-clean-native.mp4');
    clean.server.close();
  } finally { server.close(); }
});

test('显式起点把旁白放到动作之前会被配音阶段拒绝（D-04 回归）', async () => {
  const { server, base } = await stub();
  const root = join('.studio-runtime', 'dev-scratch', 'pipeline-audio', 'early');
  await rm(root, { recursive: true, force: true });
  try {
    const pipeline = createPipeline({ runtime: root, project: '.', urls: { tts: base, video: base, portrait: base, render: '' },
      key: 'test', lookup: () => ({}) });
    const job = await jobFor(root, 'job-early', { lines: ['检修员按下按钮，信号亮了。'], starts: [0], lineAnchors: ['shot-02-press'] });
    await assert.rejects(pipeline.voice(job), /旁白会先于画面动作/);
  } finally { server.close(); }
});

test('无台词任务也产出环境音与混音，字幕为空但不报错', async () => {
  const { server, seen, base } = await stub();
  const root = join('.studio-runtime', 'dev-scratch', 'pipeline-audio', 'silent');
  await rm(root, { recursive: true, force: true });
  try {
    const pipeline = createPipeline({ runtime: root, project: '.', urls: { tts: base, video: base, portrait: base, render: '' },
      key: 'test', lookup: () => ({}) });
    const job = await jobFor(root, 'job-silent', { lines: [] });
    const result = await pipeline.voice(job);
    assert.equal(result.cues.length, 0);
    assert.equal(result.subtitle, null);
    assert.equal(result.calls, 0);
    assert.equal(seen.speech.length, 0);
    assert(seen.mix[0].inputs.length >= 1);
    assert(seen.mix[0].inputs.some(layer => layer.path.includes('ambience')));
    assert(!seen.mix[0].inputs.some(layer => layer.path.includes('job-silent.wav')));
  } finally { server.close(); }
});
