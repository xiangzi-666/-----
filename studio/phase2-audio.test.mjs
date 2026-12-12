import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  timelineAnchors,
  timelineAnchorsFromPlan,
  scheduleTimeline,
  computeRecommendedShotExtensions,
  TimelineOverflowError,
} from './audio.mjs';
import { parseMonoPcmWav } from './audio-tts.mjs';
import { createPipeline } from './pipeline.mjs';
import {
  buildManualDirectorPlan,
  applyManualPlanEdits,
} from './planSupport.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitFor(fn, { timeout = 20000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error(`${label} 超时${lastError ? `：${lastError.message}` : ''}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise(r => child.once('exit', r)),
    new Promise(r => setTimeout(r, 4000)),
  ]);
  if (child.exitCode === null && process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  }
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeMonoWav(seconds = 2.0, rate = 24000) {
  const header = Buffer.alloc(44);
  const dataLen = Math.round(seconds * rate) * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataLen, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataLen, 40);
  const pcm = Buffer.alloc(dataLen);
  for (let i = 0; i < dataLen / 2; i += 1) {
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 260 * i) / rate) * 5000), i * 2);
  }
  return Buffer.concat([header, pcm]);
}

function makeTake(seconds, rate = 24000) {
  return { rate, samples: Buffer.alloc(Math.round(seconds * rate) * 2) };
}

function makeDescriptor(ref, kind, extra = {}) {
  const assetId = ref.split('@')[0];
  return {
    schema: 'asset-descriptor/1',
    asset_id: assetId,
    version: 1,
    kind,
    status: 'approved',
    display_name: extra.display_name ?? assetId,
    tags: extra.tags ?? [kind],
    provenance: { source: 'phase2-audio-test', created_at: '2026-12-11T00:00:00Z' },
    canvas: { width: 32, height: 32, pixels_per_unit: 1, scale: 1 },
    origin: { anchor: 'foot_anchor', local: [16, 31] },
    bounds: { left: -8, top: -30, right: 8, bottom: 0 },
    facing: { default: 'right', supported: ['left', 'right'], mirror: true },
    actions: kind === 'character'
      ? [
          { id: 'idle', display_name: '待机', frames: 16, fps: 30, loop: true },
          { id: 'walk', display_name: '行走', frames: 24, fps: 30, loop: true },
        ]
      : [],
    ...(kind === 'scene' ? {
      scene: { ground_y: 139, walk_bounds: { left: 16, right: 304 }, obstacles: [] },
    } : {}),
    ...extra,
  };
}

function seedRuntime(dir) {
  const descDir = join(dir, 'descriptors');
  mkdirSync(descDir, { recursive: true });
  const assets = {};
  const specs = [
    { ref: 'scene/courtyard_day@1', kind: 'scene', display_name: '白天院落', tags: ['院落', '白天'] },
    { ref: 'character/postman_eli@1', kind: 'character', display_name: '邮差伊莱', tags: ['邮差', '送信'] },
  ];
  for (const spec of specs) {
    const desc = makeDescriptor(spec.ref, spec.kind, { display_name: spec.display_name, tags: spec.tags });
    const descPath = join(descDir, `${spec.ref.replace(/[@/]/g, '_')}.json`);
    const descText = JSON.stringify(desc, null, 2);
    writeFileSync(descPath, descText);
    assets[spec.ref] = {
      ref: spec.ref,
      asset_id: spec.ref.split('@')[0],
      version: 1,
      kind: spec.kind,
      display_name: spec.display_name,
      content_hash: sha256(Buffer.from(spec.ref)),
      descriptor_path: descPath,
      descriptor_sha256: sha256(Buffer.from(descText)),
      descriptor_status: 'approved',
      descriptor_missing: false,
      production_eligible: true,
      quarantined: false,
    };
  }
  writeFileSync(join(dir, 'asset-index.json'), JSON.stringify({ schema: 'asset-index/1', assets }, null, 2));
}

async function startStubAudioServices({ defaultDurationSec = 2.0, failTts = false } = {}) {
  const seen = { speech: [], mix: [] };
  const videoJobs = new Map();
  let counter = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const textBody = Buffer.concat(chunks).toString('utf8');
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ready: !failTts, model: 'stub-cosyvoice-3' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/speech') {
        if (failTts) {
          res.writeHead(502, { 'content-type': 'text/plain' });
          res.end('stub tts upstream failure');
          return;
        }
        const parsed = textBody ? JSON.parse(textBody) : {};
        seen.speech.push(parsed);
        const dur = String(parsed.text ?? '').includes('超长') ? 5.2 : defaultDurationSec;
        const wavBuf = makeMonoWav(dur, 24000);
        res.writeHead(200, {
          'content-type': 'audio/wav',
          'x-tts-model': 'stub-cosyvoice-3',
          'x-audio-duration': String(dur),
        });
        res.end(wavBuf);
        return;
      }
      if (req.method === 'POST' && req.url === '/audio/mix') {
        const parsed = textBody ? JSON.parse(textBody) : {};
        seen.mix.push(parsed);
        const id = `mix-${++counter}`;
        videoJobs.set(id, { job_id: id, status: 'succeeded', result: {} });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ job_id: id }));
        return;
      }
      if (req.method === 'GET' && req.url?.startsWith('/jobs/')) {
        const id = req.url.split('/')[2];
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(videoJobs.get(id) ?? { status: 'failed', error: 'unknown' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/webhook') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'POST' && /^\/compile-plan\/[a-f0-9-]{36}$/.test(req.url ?? '')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ fps: 30, frames: 90, canvas: { width: 1920, height: 1080 }, assets: [] }));
        return;
      }
      if (req.method === 'POST' && /^\/render\/[a-f0-9-]{36}$/.test(req.url ?? '')) {
        const jobId = req.url.split('/').at(-1);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ frames: 90, hash: 'a'.repeat(64), directory: `renders/${jobId}/frames` }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    server,
    seen,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    setFailTts(v) { failTts = v; },
  };
}

async function api(base, method, path, body, extraHeaders = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      'x-studio-request': '1',
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: response.status, headers: response.headers, body: json, text };
}

// ─── Unit Tests ──────────────────────────────────────────────────────────────

test('P2-3 单元测试：scheduleTimeline() 输出 shotId 与 recommendedFrames（含 sequence 回落至末镜头）', () => {
  const dsl = {
    project: { fps: 30 },
    timeline: [
      { id: 'S01', start: 0, end: 90, events: [] },
      { id: 'S02', start: 90, end: 180, events: [] },
    ],
  };
  const timeline = timelineAnchors(dsl, { fps: 30 }); // 6s total

  // 1) 显式绑定到 S01 的台词超时 5.2s
  const explicitRes = scheduleTimeline({
    lines: [{ kind: 'dialogue', text: '第一镜超长台词', shotId: 'S01' }],
    takes: [makeTake(5.2)],
    timeline,
    duration: 6,
  });
  // 注意：这里 5.2s < 6s (总片长)，不触发整片 overflow；若总时长 3s（单镜）则触发
  assert.equal(explicitRes.overflows.length, 0);

  const singleShotTimeline = timelineAnchors({
    project: { fps: 30 },
    timeline: [{ id: 'S01', start: 0, end: 90, events: [] }],
  }, { fps: 30 }); // 3s
  const singleRes = scheduleTimeline({
    lines: [{ kind: 'dialogue', text: '超长台词', shotId: 'S01' }],
    takes: [makeTake(4.2)],
    timeline: singleShotTimeline,
    duration: 3,
  });
  assert.equal(singleRes.overflows.length, 1);
  assert.equal(singleRes.overflows[0].shotId, 'S01');
  assert.ok(Number.isInteger(singleRes.overflows[0].recommendedFrames));
  assert.ok(singleRes.overflows[0].recommendedFrames >= Math.ceil((4.2 + 0.15) * 30));

  // 2) sequence 顺排台词越出总片长：shotId 回落到最后一个镜头 S02，且 recommendedFrames 足以容纳全句
  const seqRes = scheduleTimeline({
    lines: ['第一句短台词', '第二句顺排长台词'],
    takes: [makeTake(2.5), makeTake(5.0)],
    timeline,
    duration: 6,
  });
  assert.equal(seqRes.overflows.length, 1);
  assert.equal(seqRes.overflows[0].line, 1);
  assert.equal(seqRes.overflows[0].shotId, 'S02');
  assert.ok(seqRes.overflows[0].recommendedFrames > 90);
  const extensions = computeRecommendedShotExtensions(seqRes.overflows, timeline);
  assert.equal(extensions.length, 1);
  assert.equal(extensions[0].shotId, 'S02');
  assert.equal(extensions[0].currentFrames, 90);
  assert.equal(extensions[0].recommendedFrames, seqRes.overflows[0].recommendedFrames);

  // 验证按 recommendedFrames 延长 S02 后再次排程不再溢出
  const extendedTimeline = timelineAnchors({
    project: { fps: 30 },
    timeline: [
      { id: 'S01', start: 0, end: 90, events: [] },
      { id: 'S02', start: 90, end: 90 + extensions[0].recommendedFrames, events: [] },
    ],
  }, { fps: 30 });
  const retryRes = scheduleTimeline({
    lines: ['第一句短台词', '第二句顺排长台词'],
    takes: [makeTake(2.5), makeTake(5.0)],
    timeline: extendedTimeline,
    duration: extendedTimeline.duration,
  });
  assert.equal(retryRes.overflows.length, 0);
});

test('P2-3 单元测试：voiceTimeline() 在抛出 TimelineOverflowError 前必存 audio-plan.json 与 audio-audit.json', async (t) => {
  const audioStub = await startStubAudioServices({ defaultDurationSec: 4.5 });
  const root = mkdtempSync(join(tmpdir(), 'p2-voice-overflow-'));
  t.after(() => {
    audioStub.server.close();
    audioStub.server.closeAllConnections?.();
    rmSync(root, { recursive: true, force: true });
  });

  const built = buildManualDirectorPlan({
    title: '溢出落盘测试',
    shots: [{ id: 'S01', durationFrames: 90, description: '短镜头', cameraAction: 'fixed' }],
  });

  const jobId = randomUUID();
  const jobDir = join(root, 'jobs', jobId);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(jobDir, 'plan.json'), JSON.stringify(built.plan));
  writeFileSync(join(jobDir, 'binding.json'), JSON.stringify(built.binding));
  writeFileSync(join(jobDir, 'timeline.json'), JSON.stringify(built.timeline));

  const pipeline = createPipeline({
    runtime: root,
    project: REPO_ROOT,
    urls: { tts: audioStub.baseUrl, video: audioStub.baseUrl, portrait: '', render: '' },
    key: 'test',
    lookup: () => ({}),
  });

  // plain-string lines on director-plan/1 (mode: 'plan') must route through voiceTimeline()
  const job = {
    id: jobId,
    input: {
      mode: 'plan',
      confirmedPlan: true,
      lines: ['这句普通字符串台词在3秒镜头里会超时'],
      audioOverflowPolicy: 'fail',
    },
    config: {},
    stages: {
      compile: { result: { fps: 30, frames: 90, canvas: { width: 1920, height: 1080 } } },
      render: { result: { frames: 90, directory: `renders/${jobId}/frames` } },
    },
  };

  let caught = null;
  try {
    await pipeline.voice(job);
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof TimelineOverflowError, '应抛出 TimelineOverflowError');
  assert.equal(caught.code, 'TIMELINE_OVERFLOW');
  assert.ok(Array.isArray(caught.overflows) && caught.overflows.length === 1);
  assert.equal(caught.overflows[0].shotId, 'S01');
  assert.ok(caught.overflows[0].recommendedFrames > 90);
  assert.ok(Array.isArray(caught.recommendedExtensions) && caught.recommendedExtensions.length === 1);

  assert.equal(existsSync(join(jobDir, 'audio-plan.json')), true, 'audio-plan.json 必须在抛错前保存');
  assert.equal(existsSync(join(jobDir, 'audio-audit.json')), true, 'audio-audit.json 必须在抛错前保存');
  const savedPlan = JSON.parse(readFileSync(join(jobDir, 'audio-plan.json'), 'utf8'));
  const savedAudit = JSON.parse(readFileSync(join(jobDir, 'audio-audit.json'), 'utf8'));
  assert.equal(savedPlan.overflows.length, 1);
  assert.equal(savedPlan.overflows[0].shotId, 'S01');
  assert.equal(savedAudit.verdict, 'fail');
  assert.equal(savedAudit.overflows.length, 1);

  // report 模式不抛错并正常完成
  const reportJobId = randomUUID();
  const reportDir = join(root, 'jobs', reportJobId);
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(join(reportDir, 'plan.json'), JSON.stringify(built.plan));
  writeFileSync(join(reportDir, 'binding.json'), JSON.stringify(built.binding));
  writeFileSync(join(reportDir, 'timeline.json'), JSON.stringify(built.timeline));

  const reportJob = {
    ...job,
    id: reportJobId,
    input: { ...job.input, audioOverflowPolicy: 'report' },
  };
  const reportOut = await pipeline.voice(reportJob);
  assert.equal(reportOut.overflowPolicy, 'report');
  assert.equal(reportOut.audit.overflows.length, 1);
});

test('P2-3 单元测试：planSupport 持久化 voiceMap / voiceSample / subtitlePolicy / soundDesign 与批量 shotExtensions', () => {
  const sampleId = randomUUID();
  const built = buildManualDirectorPlan({
    title: '音频配置持久化测试',
    shots: [
      { id: 'S01', durationFrames: 90 },
      { id: 'S02', durationFrames: 90 },
    ],
    dialogue: {
      lines: [{ kind: 'dialogue', speaker: '邮差', text: '早安', shotId: 'S01' }],
      voiceMap: {
        邮差: { presetId: 'dialogue_young_male', instruction: '诚恳青年男声', speed: 1.05, voiceSampleId: sampleId },
      },
      voiceSample: sampleId,
      subtitlePolicy: 'dialogue_only',
    },
    soundDesign: {
      bgm: true,
      bgmAsset: 'bgm/letter-winter',
      bgmVolume: 0.3,
      ambience: true,
      ambienceAsset: 'ambience/platform-dusk',
      ambienceVolume: 0.2,
      voiceVolume: 1.1,
    },
  });
  assert.equal(built.dialogue.voiceSample, sampleId);
  assert.equal(built.dialogue.subtitlePolicy, 'dialogue_only');
  assert.equal(built.dialogue.voiceMap['邮差'].speed, 1.05);
  assert.equal(built.soundDesign.bgmAsset, 'bgm/letter-winter');

  const edited = applyManualPlanEdits(
    { planFormat: 'director-plan/1', ...built },
    {
      shotExtensions: [
        { shotId: 'S01', durationFrames: 135 },
        { shotId: 'S02', durationFrames: 150 },
      ],
      soundDesign: { bgmVolume: 0.25 },
    },
  );
  assert.equal(edited.timeline.shots[0].durationFrames, 135);
  assert.equal(edited.timeline.shots[1].startFrame, 135);
  assert.equal(edited.timeline.shots[1].durationFrames, 150);
  assert.equal(edited.timeline.totalFrames, 285);
  assert.equal(edited.soundDesign.bgmVolume, 0.25);
  assert.equal(edited.soundDesign.bgmAsset, 'bgm/letter-winter');
  assert.equal(edited.dialogue.voiceSample, sampleId);
});

// ─── HTTP Integration Tests against studio/server.mjs ────────────────────────

test('P2-3 HTTP 集成测试：preview / check-audio / extend-for-audio / 持久化 / TIMELINE_OVERFLOW 结构化错误', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p2-audio-http-'));
  seedRuntime(runtimeDir);
  const audioStub = await startStubAudioServices({ defaultDurationSec: 2.0 });
  const studioPort = await freePort();
  const logs = [];

  const child = spawn(process.execPath, ['studio/server.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(studioPort),
      STUDIO_BIND: '127.0.0.1',
      STUDIO_RUNTIME: runtimeDir,
      STUDIO_PROJECT: REPO_ROOT,
      STUDIO_TTS: audioStub.baseUrl,
      STUDIO_VIDEO: audioStub.baseUrl,
      STUDIO_RENDER: audioStub.baseUrl,
      STUDIO_N8N: `${audioStub.baseUrl}/webhook`,
      STUDIO_STATE_MODEL: 'v1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', d => logs.push(String(d)));
  child.stderr?.on('data', d => logs.push(String(d)));

  t.after(async () => {
    await stopChild(child);
    audioStub.server.close();
    audioStub.server.closeAllConnections?.();
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => {
    const res = await fetch(`${base}/api/state/meta`).catch(() => null);
    return res?.ok === true;
  }, { label: 'Studio server 启动' });

  // 1) 上传一个已授权 WAV 参考音频和一个未授权 WAV
  const wavB64 = makeMonoWav(2.5, 24000).toString('base64');
  const sampleRes = await api(base, 'POST', '/api/resources', {
    filename: 'eli-voice.wav',
    base64: wavB64,
    name: '伊莱原声',
    voiceAllowed: true,
  });
  assert.equal(sampleRes.status, 201, sampleRes.text);
  const sampleId = sampleRes.body.id;

  const unauthRes = await api(base, 'POST', '/api/resources', {
    filename: 'unauth.wav',
    base64: wavB64,
    voiceAllowed: false,
  });
  assert.equal(unauthRes.status, 201);

  // 2) POST /api/audio/preview：JSON + raw WAV + voiceSampleId + 失败不造假音频
  const prevJson = await api(base, 'POST', '/api/audio/preview', {
    text: '早安，这是试听台词。',
    voiceId: 'dialogue_young_male',
    speed: 1.05,
    voiceSampleId: sampleId,
  });
  assert.equal(prevJson.status, 200, prevJson.text);
  assert.equal(prevJson.body.ok, true);
  assert.equal(prevJson.body.mime, 'audio/wav');
  assert.ok(prevJson.body.durationSec > 0);
  const decodedWav = parseMonoPcmWav(Buffer.from(prevJson.body.audioBase64, 'base64'));
  assert.equal(decodedWav.rate, 24000);

  const prevWav = await fetch(`${base}/api/audio/preview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-studio-request': '1' },
    body: JSON.stringify({ text: '原始音频流试听', format: 'wav' }),
  });
  assert.equal(prevWav.status, 200);
  assert.match(prevWav.headers.get('content-type') ?? '', /audio\/wav/);
  const wavBuf = Buffer.from(await prevWav.arrayBuffer());
  assert.equal(parseMonoPcmWav(wavBuf).rate, 24000);

  const badSamplePrev = await api(base, 'POST', '/api/audio/preview', {
    text: '未授权样本',
    voiceSampleId: unauthRes.body.id,
  });
  assert.equal(badSamplePrev.status, 400);

  // TTS 不可用时清晰返回 502/503，绝不返回假音频
  audioStub.setFailTts(true);
  const downPrev = await api(base, 'POST', '/api/audio/preview', { text: '上游失败测试' });
  assert.ok([502, 503].includes(downPrev.status), `期望 502/503，实际 ${downPrev.status}`);
  audioStub.setFailTts(false);

  // 3) 创建项目与短镜头方案（90 帧 = 3.0s），写入超长台词（5.2s）+ voiceMap + voiceSample + soundDesign
  const projRes = await api(base, 'POST', '/api/projects', { name: 'P2-3 音频测试项目' });
  assert.equal(projRes.status, 201);
  const projectId = projRes.body.id;

  const planRes = await api(base, 'POST', '/api/plans/manual', {
    projectId,
    title: '音频溢出与恢复方案',
    autoPreview: false,
    sceneRef: 'scene/courtyard_day@1',
    characters: [{ id: 'eli', role: '邮差', assetRef: 'character/postman_eli@1', x: 120, y: 139 }],
    shots: [{ id: 'S01', durationFrames: 90, description: '短镜头', cameraAction: 'fixed' }],
    dialogue: {
      lines: [{ kind: 'dialogue', speaker: '邮差', text: '这是一句超长台词需要延长镜头。', shotId: 'S01' }],
      voiceMap: { 邮差: { instruction: '沉稳男声', speed: 1.0, voiceSampleId: sampleId } },
      voiceSample: sampleId,
      subtitlePolicy: 'full',
    },
    soundDesign: {
      bgm: true,
      bgmAsset: 'bgm/letter-winter',
      bgmVolume: 0.32,
      ambience: true,
      ambienceAsset: 'ambience/platform-dusk',
      ambienceVolume: 0.22,
      voiceVolume: 1.0,
    },
  });
  assert.equal(planRes.status, 201, planRes.text);
  const parentPlan = planRes.body;
  assert.equal(parentPlan.dialogue.voiceSample, sampleId);
  assert.equal(parentPlan.dialogue.voiceMap['邮差'].instruction, '沉稳男声');
  assert.equal(parentPlan.soundDesign.bgmAsset, 'bgm/letter-winter');
  assert.equal(parentPlan.soundDesign.bgmVolume, 0.32);

  // PUT /api/plans/:id 也能更新并持久化 soundDesign & voiceMap
  const putPlan = await api(base, 'PUT', `/api/plans/${parentPlan.id}`, {
    soundDesign: { ...parentPlan.soundDesign, bgmVolume: 0.28 },
  });
  assert.equal(putPlan.status, 200, putPlan.text);
  assert.equal(putPlan.body.soundDesign.bgmVolume, 0.28);

  // 4) POST /api/plans/:id/check-audio 检测溢出
  const checkBefore = await api(base, 'POST', `/api/plans/${parentPlan.id}/check-audio`, {});
  assert.equal(checkBefore.status, 200, checkBefore.text);
  assert.equal(checkBefore.body.ok, false);
  assert.equal(checkBefore.body.overflows.length, 1);
  assert.equal(checkBefore.body.overflows[0].shotId, 'S01');
  assert.ok(checkBefore.body.overflows[0].recommendedFrames > 90);

  // 5) POST /api/plans/:id/extend-for-audio 生成子版本，父版本保持不变
  const extendRes = await api(base, 'POST', `/api/plans/${parentPlan.id}/extend-for-audio`, {
    setActive: true,
    autoPreview: false,
  });
  assert.equal(extendRes.status, 201, extendRes.text);
  assert.equal(extendRes.body.extended, true);
  assert.equal(extendRes.body.parentPlanId, parentPlan.id);
  const childPlan = extendRes.body.plan;
  assert.equal(childPlan.parentId, parentPlan.id);
  assert.equal(childPlan.versionNo, 2);
  assert.ok(childPlan.timeline.shots[0].durationFrames >= checkBefore.body.overflows[0].recommendedFrames);
  assert.equal(childPlan.soundDesign.bgmVolume, 0.28);
  assert.equal(childPlan.dialogue.voiceSample, sampleId);

  const parentReload = await api(base, 'GET', `/api/plans/${parentPlan.id}`);
  assert.equal(parentReload.body.timeline.shots[0].durationFrames, 90, '父版本时长不得被改动');

  // 延长后的子版本再次 check-audio 应全部通过
  const checkAfter = await api(base, 'POST', `/api/plans/${childPlan.id}/check-audio`, {});
  assert.equal(checkAfter.status, 200, checkAfter.text);
  assert.equal(checkAfter.body.ok, true);
  assert.equal(checkAfter.body.overflows.length, 0);

  // 6) 验证父版本批准后提交 POST /api/jobs：继承 voiceMap / voiceSample / soundDesign / audioOverflowPolicy，
  //    并在内部执行 /internal/stages/voice 命中 TIMELINE_OVERFLOW 时将结构化 overflows 落库
  const approveParent = await api(base, 'PUT', `/api/plans/${parentPlan.id}`, { status: 'approved' });
  assert.equal(approveParent.status, 200);

  const jobRes = await api(base, 'POST', '/api/jobs', {
    projectId,
    planVersionId: parentPlan.id,
    mode: 'plan',
    audioOverflowPolicy: 'fail',
  });
  assert.equal(jobRes.status, 202, jobRes.text);
  const job = jobRes.body;
  assert.equal(job.input.audioOverflowPolicy, 'fail');
  assert.equal(job.input.voiceSample.id, sampleId);
  assert.equal(job.input.voiceMap['邮差'].instruction, '沉稳男声');
  assert.equal(job.input.soundDesign.bgmAsset, 'bgm/letter-winter');

  // 通过 /internal/stages/* 触发 direct -> review -> compile -> render(跳过真实Godot, 仅在job记录注入前置成功态来测voice阶段)
  const workerKey = readFileSync(join(runtimeDir, 'worker.key'), 'utf8').trim();
  const internalCall = async (stageName, body) => {
    const r = await fetch(`${base}/internal/stages/${stageName}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-studio-key': workerKey },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };

  // 运行 direct -> review -> compile -> render -> voice，验证 voice 阶段 TIMELINE_OVERFLOW 持久化结构化 overflows & errorDetail
  const execId = randomUUID();
  const rDirect = await internalCall('direct', { id: job.id, dispatch: job.dispatch, execution: execId });
  assert.equal(rDirect.status, 200, JSON.stringify(rDirect.body));
  const rReview = await internalCall('review', { id: job.id, dispatch: job.dispatch, execution: execId });
  assert.equal(rReview.status, 200, JSON.stringify(rReview.body));
  const rCompile = await internalCall('compile', { id: job.id, dispatch: job.dispatch, execution: execId });
  assert.equal(rCompile.status, 200, JSON.stringify(rCompile.body));
  const rRender = await internalCall('render', { id: job.id, dispatch: job.dispatch, execution: execId });
  assert.equal(rRender.status, 200, JSON.stringify(rRender.body));
  const rVoice = await internalCall('voice', { id: job.id, dispatch: job.dispatch, execution: execId });
  assert.equal(rVoice.status, 422);

  const failedJobRes = await api(base, 'GET', `/api/jobs/${job.id}`);
  assert.equal(failedJobRes.status, 200);
  assert.equal(failedJobRes.body.errorCode, 'TIMELINE_OVERFLOW');
  assert.ok(Array.isArray(failedJobRes.body.stages.voice.overflows));
  assert.equal(failedJobRes.body.stages.voice.overflows[0].shotId, 'S01');
  assert.ok(failedJobRes.body.stages.voice.overflows[0].recommendedFrames > 90);
  assert.ok(Array.isArray(failedJobRes.body.errorDetail?.overflows));
  assert.equal(existsSync(join(runtimeDir, 'jobs', job.id, 'audio-plan.json')), true);
  assert.equal(existsSync(join(runtimeDir, 'jobs', job.id, 'audio-audit.json')), true);

  // 验证 POST /api/plans/:id/extend-for-audio 支持从 jobId 读取溢出并生成子版本
  const explicitExt = await api(base, 'POST', `/api/plans/${parentPlan.id}/extend-for-audio`, {
    jobId: job.id,
    autoPreview: false,
  });
  assert.equal(explicitExt.status, 201, explicitExt.text);
  assert.ok(explicitExt.body.plan.timeline.shots[0].durationFrames > 90);
  assert.ok(logs.length >= 0);
});

// ─── Optional Live CosyVoice Integration Test via studio (127.0.0.1:8787) ───

test('P2-3 实机 CosyVoice 集成测试（http://127.0.0.1:8787 /api/audio/preview）', { timeout: 240000 }, async (t) => {
  const health = await fetch('http://127.0.0.1:8787/api/health', { signal: AbortSignal.timeout(2000) })
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null);
  const ttsReady = Array.isArray(health) && health.some(s => s.name === 'tts' && s.ready === true);
  if (!ttsReady) {
    t.skip('实机 Studio 8787 或 studio-tts 服务未就绪，跳过实机 CosyVoice 探测');
    return;
  }

  // 检查是否已挂载新版 /api/audio/preview（重启容器后生效）
  const res = await fetch('http://127.0.0.1:8787/api/audio/preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-studio-request': '1' },
    body: JSON.stringify({
      text: '你好。',
      voiceId: 'narrator_calm',
      speed: 1.0,
    }),
    signal: AbortSignal.timeout(220000),
  });
  if (res.status === 404) {
    t.skip('运行中的 studio 容器尚未重启加载新版 /api/audio/preview');
    return;
  }
  assert.equal(res.status, 200, `实机 /api/audio/preview 失败: HTTP ${res.status}`);
  const payload = await res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.mime, 'audio/wav');
  assert.ok(payload.durationSec > 0.3, `实机生成音频时长过短: ${payload.durationSec}`);
  const wav = parseMonoPcmWav(Buffer.from(payload.audioBase64, 'base64'));
  assert.ok(wav.rate >= 16000);
});
