/**
 * 《最后一封信》真实端到端验证（Sprint 2 音频）——真实服务，无测试替身。
 *
 * 手写人工剧本（不调用 AI 生成）：两角色对话（林晚/沈青）、旁白、一次 action_sync、
 * 一段 designed_pause、一条需要拆分的长台词。
 *
 * 真实链路：CosyVoice TTS（docker 容器代理）→ 真实时长排程（line-anchor/1）→
 * video-service /audio/mix 多轨混音（人声/音效/环境音/BGM）→ /video/encode 真实 FFmpeg
 * → /subtitle/burn 烧录字幕 → /analysis/audio 静音复检 → ffprobe 验证参数。
 *
 * 用法：node studio/test/last-letter.e2e.mjs
 * 环境变量：
 *   VIDEO_URL     默认 http://127.0.0.1:8102
 *   TTS_CONTAINER 默认 douyin-studio-studio-1（宿主直连 TTS 不可用时经该容器代理）
 *   E2E_DATA_ROOT 默认 <repo>/.studio-runtime/video（video-service 的 /data）
 *   E2E_PREFIX    默认 e2e/sprint02-audio/last-letter
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timelineAnchors, scheduleTimeline, buildSubtitles, auditTimelineAudio,
  normalizeLines, formatSrt, checkUndeclaredGaps, planSound } from '../audio.mjs';
import { synthesizeAll, parseMonoPcmWav } from '../audio-tts.mjs';
import { ensureAudioAssets } from '../audio-sfx.mjs';
import { workbenchAudioSummary } from '../audio-workbench.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const MAIN_REPO = resolve(REPO, '..', '..');
const VIDEO_URL = (process.env.VIDEO_URL ?? 'http://127.0.0.1:8102').replace(/\/+$/, '');
const TTS_URL = (process.env.TTS_URL ?? '').trim();
const TTS_CONTAINER = process.env.TTS_CONTAINER ?? 'douyin-studio-studio-1';
// video-service 的 /data 挂载在主仓运行时（compose 项目目录），E2E 数据必须写在那里才对服务可见。
const DATA_ROOT = process.env.E2E_DATA_ROOT ?? join(MAIN_REPO, '.studio-runtime', 'video');
const TTS_TMP_HOST = process.env.TTS_TMP_HOST ?? join(MAIN_REPO, '.studio-runtime', 'tmp');
const TTS_TMP_CONTAINER = process.env.TTS_TMP_CONTAINER ?? '/runtime/tmp';
const PREFIX = process.env.E2E_PREFIX ?? 'temp/sprint02-audio/last-letter';
const JOB_DIR = join(DATA_ROOT, PREFIX);
const FPS = 30;
const DURATION = 43;

// ---------------------------------------------------------------------------
// 手写剧本《最后一封信》：冬夜，林晚拆读亡姐沈青的最后一封信。
// 镜头与事件由人工导演（本文件即导演方案），不调用 AI。
// 时长按真实 TTS 实测校准：长句约 13–15s，S04 收在 43s 片长内。
// ---------------------------------------------------------------------------
const dsl = {
  dsl: 'director-dsl', schemaVersion: '0.1',
  project: { id: 'last-letter', title: '最后一封信', fps: FPS, width: 320, height: 180 },
  scenes: [{ id: 'room_night', name: '冬夜小屋', width: 320, height: 180, groundY: 150 }],
  timeline: [
    { id: 'S01', start: 0, end: 240, intent: '雪夜开场，旁白交代', events: [
      { id: 'S01-snow', type: 'move', subject: 'lin', start: 20, duration: 180, to: { x: 160, y: 150 } }] },
    { id: 'S02', start: 240, end: 570, intent: '林晚走近与拆信', events: [
      { id: 'S02-open', type: 'interact', subject: 'lin', start: 450, duration: 30, target: 'letter', point: 'press' }] },
    { id: 'S03', start: 570, end: 810, intent: '姐姐的画外音', events: [] },
    { id: 'S04', start: 810, end: 1290, intent: '长段读信收尾', events: [] },
  ],
};

const scriptLines = [
  { kind: 'narration', text: '一九四八年的冬天，邮差再没走过结冰的山路。', shotId: 'S01' },
  { kind: 'dialogue', text: '姐，这是你留给我的最后一句话吗？', speaker: '林晚', shotId: 'S02', startFrame: 240 },
  { kind: 'action_sync', text: '我拆开了这封信。', speaker: '林晚', eventId: 'S02-open' },
  { kind: 'designed_pause', durationFrames: 75, reason: '拆信后两秒半的沉默，导演要求保留的情绪停顿' },
  { kind: 'dialogue', text: '晚晚，别等了。把我的那一份，也好好地活下去。', speaker: '沈青', shotId: 'S03' },
  { kind: 'dialogue', speaker: '林晚', shotId: 'S04', speed: 1.05, required: true,
    text: '我把信读了一遍又一遍，从屋檐读到炉火熄灭，从黄昏读到天亮，每一个字都像你还坐在我对面，可我伸手时，只有雪落的声音。' },
];

const voiceMap = {
  林晚: { instruction: '以清亮的少女音色朗读，情感真挚克制。', speed: 1.0 },
  沈青: { instruction: '以温柔的成年女性音色轻声朗读，像回忆中的画外音。', speed: 0.95 },
};
const defaultVoice = { instruction: '以沉稳的男性旁白音色朗读，语速平缓，吐字清晰。', speed: 1.0 };

// ---------------------------------------------------------------------------
// TTS 传输：宿主无法直连 studio-tts（未发布端口）时，经 studio 容器代理。
// Windows 下 `docker exec -i` 的 stdin 管道不可靠，故用容器挂载的共享目录
// （/runtime ↔ 主仓 .studio-runtime）做请求/响应临时文件交换，不依赖 stdin/stdout 管道。
// ---------------------------------------------------------------------------

function dockerTtsTransport(container, { tmpHost = TTS_TMP_HOST, tmpContainer = TTS_TMP_CONTAINER } = {}) {
  return async (url, init) => {
    const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const requestHost = join(tmpHost, `tts-req-${nonce}.json`);
    const responseHost = join(tmpHost, `tts-res-${nonce}.bin`);
    const metaHost = join(tmpHost, `tts-meta-${nonce}.json`);
    const requestContainer = `${tmpContainer}/tts-req-${nonce}.json`;
    const responseContainer = `${tmpContainer}/tts-res-${nonce}.bin`;
    const metaContainer = `${tmpContainer}/tts-meta-${nonce}.json`;
    await mkdir(tmpHost, { recursive: true });
    await writeFile(requestHost, init.body);
    const script = [
      "const fs=require('node:fs');",
      `const payload=fs.readFileSync('${requestContainer}','utf8');`,
      "fetch(process.argv[1],{method:'POST',headers:{'content-type':'application/json'},body:payload})",
      '.then(async r=>{',
      `const b=Buffer.from(await r.arrayBuffer());fs.writeFileSync('${responseContainer}',b);`,
      `fs.writeFileSync('${metaContainer}',JSON.stringify({status:r.status,model:r.headers.get('x-tts-model')}));})`,
      ".catch(e=>{console.error('TTS_PROXY_ERR '+String(e));process.exit(1);});",
    ].join('');
    const t0 = Date.now();
    await new Promise((resolvePromise, reject) => {
      execFile('docker', ['exec', container, 'node', '-e', script, url], { timeout: 330000, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) return reject(new Error(`docker TTS 代理失败：${String(stderr).slice(0, 300) || error.message}`));
          resolvePromise(stdout);
        });
    });
    const meta = JSON.parse(await readFile(metaHost, 'utf8'));
    const body = await readFile(responseHost);
    for (const file of [requestHost, responseHost, metaHost]) await rm(file, { force: true });
    log(`TTS 代理返回 ${meta.status}，${body.length} bytes，耗时 ${Math.round((Date.now() - t0) / 1000)}s`);
    return {
      ok: meta.status >= 200 && meta.status < 300, status: meta.status,
      headers: { get: key => key.toLowerCase() === 'x-tts-model' ? meta.model : null },
      arrayBuffer: async () => body,
      text: async () => body.toString('utf8'),
    };
  };
}

async function videoService(endpoint, data, { timeout = 900000 } = {}) {
  const response = await fetch(`${VIDEO_URL}${endpoint}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(timeout),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${endpoint} HTTP ${response.status}：${JSON.stringify(payload).slice(0, 500)}`);
  return payload;
}

async function pollJob(jobId, label) {
  const deadline = Date.now() + 900000;
  while (Date.now() < deadline) {
    const response = await fetch(`${VIDEO_URL}/jobs/${encodeURIComponent(jobId)}`, { signal: AbortSignal.timeout(15000) });
    const job = await response.json();
    if (['succeeded', 'completed', 'success'].includes(job.status)) return job;
    if (['failed', 'cancelled', 'canceled'].includes(job.status)) {
      throw new Error(`${label} 失败：${String(job.error?.message ?? job.error ?? '').slice(0, 500)}`);
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 1000));
  }
  throw new Error(`${label} 超时`);
}

function run(command, args, options = {}) {
  // Windows 下偶发 spawn UNKNOWN(-4094)：同参数重试最多 3 次。
  const attempt = left => new Promise((resolvePromise, reject) => {
    execFile(command, args, { maxBuffer: 64 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (!error) return resolvePromise(stdout);
      if (left > 0 && (error.code === 'UNKNOWN' || error.errno === -4094)) {
        return setTimeout(() => attempt(left - 1).then(resolvePromise, reject), 500);
      }
      reject(new Error(`${command} ${args.join(' ')} 失败：${String(stderr).slice(0, 500) || error.message}`));
    });
  });
  return attempt(2);
}

const log = message => console.log(`[last-letter] ${message}`);

// ---------------------------------------------------------------------------

const takesReport = [];
const evidence = {};

try {
  const transport = TTS_URL ? null : dockerTtsTransport(TTS_CONTAINER);

  // 1. 时间轴锚点（人工导演方案）
  const timeline = timelineAnchors(dsl, { fps: FPS, frames: DURATION * FPS });
  assert.equal(timeline.duration, DURATION);
  log(`时间轴：${timeline.shots.map(shot => `${shot.id}(${shot.start}–${shot.end}s)`).join(' ')}，事件 ${timeline.events.length} 个`);

  // 2. 真实 TTS（角色音色映射、内容哈希缓存、单句重试、真实时长）
  await mkdir(join(DATA_ROOT, PREFIX, 'audio'), { recursive: true });
  await mkdir(join(DATA_ROOT, 'audio', 'cache'), { recursive: true });
  const t0 = Date.now();
  const { takes, report, model: voiceModel } = await synthesizeAll({
    entries: normalizeLines(scriptLines), url: TTS_URL || 'http://studio-tts:5000',
    voiceMap, defaultVoice, cacheDir: join(DATA_ROOT, 'audio', 'cache'), fetchImpl: transport,
    retries: 3,
  });
  for (const [index, item] of report.entries()) {
    if (item.buffer) await writeFile(join(DATA_ROOT, PREFIX, 'audio', `voice-${index + 1}.wav`), item.buffer);
    delete item.buffer;
    if (item.duration) log(`第 ${index + 1} 句（${item.kind}${item.speaker ? `/${item.speaker}` : ''}）真实时长 ${item.duration}s，来源 ${item.origin}，音色语速 ${item.voice.speed}`);
  }
  takesReport.push(...report);
  log(`TTS 完成（${report.filter(item => item.origin === 'generated').length} 次调用，${Math.round((Date.now() - t0) / 1000)}s），模型 ${voiceModel}`);
  evidence.tts = { model: voiceModel, takes: report.map(({ buffer, ...rest }) => rest) };

  // 音色一致性：同一角色两句话的音色指令必须完全一致（跨镜头）；行级语速微调是合法的语速配置。
  const linLines = report.filter(item => item.speaker === '林晚');
  assert.equal(new Set(linLines.map(item => item.voice.instruction)).size, 1);
  assert.ok(linLines.every(item => item.voice.speed >= 0.7 && item.voice.speed <= 1.4));

  // 3. 真实时长排程（action_sync 对齐事件锚点；设计停顿显式占位）
  const scheduled = scheduleTimeline({ lines: normalizeLines(scriptLines), takes, timeline, duration: DURATION });
  assert.equal(scheduled.overflows.length, 0, `剧本应全部放得下：${JSON.stringify(scheduled.overflows)}`);
  const syncCue = scheduled.cues.find(cue => cue.kind === 'action_sync');
  assert.ok(syncCue.driftMs <= 1000, `action_sync 漂移 ${syncCue.driftMs}ms 超过 1000ms`);
  log(`action_sync「${syncCue.text}」起点 ${syncCue.start}s，事件锚点 ${syncCue.anchorStart}s，漂移 ${syncCue.driftMs}ms`);
  log(`设计停顿：${scheduled.designedSilence.map(item => `${item.start}–${item.end}s（${item.reason}）`).join('；')}`);

  // 4. 字幕（subtitle_policy=full，长句拆分，designed_pause 不出字幕）
  const subtitle = buildSubtitles({ cues: scheduled.cues, policy: 'full', duration: DURATION });
  assert.equal(subtitle.denominator, 5);
  const longParts = subtitle.parts.filter(part => part.line === 5);
  assert.ok(longParts.length > 1, '长台词应被拆分为多条字幕');
  assert.equal(longParts.map(part => part.text).join(''), normalizeLines(scriptLines)[5].text);
  for (const part of subtitle.parts) {
    assert.ok([...part.text].length <= 18, `字幕单条超长：${part.text}`);
  }
  const gaps = checkUndeclaredGaps({ parts: subtitle.parts, designedSilence: scheduled.designedSilence, duration: DURATION });
  assert.equal(gaps.ok, true, `存在未声明的字幕空档：${JSON.stringify(gaps.gaps)}`);
  const srt = formatSrt(subtitle.parts);
  await writeFile(join(DATA_ROOT, PREFIX, 'subtitles.srt'), srt);
  log(`字幕：${subtitle.parts.length} 条（长句拆 ${longParts.length} 条），无 ≥5s 未声明空档`);

  // 5. 音频质量门禁（line-anchor/1 审计）
  const audit = auditTimelineAudio({ lines: scriptLines, takes, timeline, duration: DURATION,
    cues: scheduled.cues, designedSilence: scheduled.designedSilence, issues: scheduled.issues,
    overflows: scheduled.overflows, subtitle, subtitlePolicy: 'full', timestamp: new Date().toISOString() });
  assert.equal(audit.verdict, 'pass', `音频自检未过：${JSON.stringify(audit.checks.filter(c => c.status !== 'pass'), null, 1)}`);
  log(`音频审计 verdict=pass（${audit.checks.length} 项检查）`);

  // 6. 人声轨 + 多轨混音（人声/音效/环境音/BGM 独立音量）
  const library = await ensureAudioAssets({ directory: JOB_DIR, duration: DURATION, gaps: scheduled.designedSilence });
  const sound = planSound({ timeline, duration: DURATION, library, designedSilence: scheduled.designedSilence });
  const rate = scheduled.rate;
  const track = Buffer.alloc(Math.floor(DURATION * rate) * 2);
  for (const cue of scheduled.cues) {
    const take = takes[scheduled.mapping.findIndex(item => item.line === cue.line)];
    if (!take) continue;
    take.samples.copy(track, Math.round(cue.start * rate) * 2);
  }
  const voiceWav = join(DATA_ROOT, PREFIX, 'audio', 'voice-track.wav');
  await writeFile(voiceWav, (() => {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0); header.writeUInt32LE(36 + track.length, 4); header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
    header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(track.length, 40);
    return Buffer.concat([header, track]);
  })());

  const inputs = [{ path: `${PREFIX}/audio/voice-track.wav`, volume: 1, offset: 0 }];
  for (const layer of sound.layers) {
    inputs.push({ path: `${PREFIX}/${library[layer.asset].path}`, volume: layer.volume, offset: layer.at });
  }
  inputs.push({ path: `${PREFIX}/${library['ambience/platform-dusk'].path}`, volume: sound.ambience.volume, offset: 0,
    fade_in: sound.ambience.fadeIn, fade_out: sound.ambience.fadeOut });
  inputs.push({ path: `${PREFIX}/${library['bgm/letter-winter'].path}`, volume: 0.6, offset: 0,
    fade_in: 1.2, fade_out: 1.5 });
  log(`混音 ${inputs.length} 轨：voice 1 / sfx ${sound.layers.length} / ambience / bgm`);
  const mixJob = await videoService('/audio/mix', { inputs, output: `${PREFIX}/audio/mix.wav`, duration: DURATION,
    sample_rate: 48000, normalize: true, target_lufs: -16, overwrite: true });
  await pollJob(mixJob.job_id ?? mixJob.id, '/audio/mix');

  // 7. 真实画面（宿主生成 480×270 16:9 静帧序列，最近邻 2x 缩放到 960×540 由 encode 完成）
  const framesDir = `${PREFIX}/frames`;
  await run('docker', ['exec', 'douyin-studio-studio-video-1', 'sh', '-c',
    `rm -rf /data/${framesDir} && mkdir -p /data/${framesDir} && ffmpeg -v error -y -f lavfi -i color=c=0x141b2e:s=480x270:d=${DURATION}:r=${FPS} -start_number 0 -frames:v ${DURATION * FPS} /data/${framesDir}/frame%04d.png`]);
  const encodeJob = await videoService('/video/encode', { frames_dir: framesDir, pattern: 'frame%04d.png',
    input_fps: FPS, frame_count: DURATION * FPS, output: `${PREFIX}/last-letter-native.mp4`,
    canvas: { width: 960, height: 540, fps: FPS }, audio: { path: `${PREFIX}/audio/mix.wav` }, overwrite: true });
  await pollJob(encodeJob.job_id ?? encodeJob.id, '/video/encode');
  log('编码完成（H.264 960×540 含混音）');

  // 8. 烧录字幕
  const burnJob = await videoService('/subtitle/burn', { video: `${PREFIX}/last-letter-native.mp4`,
    subtitle: `${PREFIX}/subtitles.srt`, output: `${PREFIX}/last-letter.mp4`,
    style: { font_name: 'Noto Sans CJK SC', font_size: 20, margin_v: 18 }, overwrite: true });
  await pollJob(burnJob.job_id ?? burnJob.id, '/subtitle/burn');
  log('字幕烧录完成');

  // 9. 成片静音复检（设计停顿不算缺失）
  const analysis = await videoService('/analysis/audio', { input: `${PREFIX}/last-letter.mp4`,
    output_dir: `${PREFIX}/analysis`, overwrite: true, silence_db: -45, min_silence_seconds: 0.4 });
  const analysisJob = analysis.job_id ? await pollJob(analysis.job_id, '/analysis/audio') : analysis;
  const intervals = analysisJob.result?.silence?.intervals ?? [];
  const unexpected = intervals.filter(item => item.duration >= 1.5 &&
    !scheduled.designedSilence.some(pause => item.start >= pause.start - 0.15 && item.end <= pause.end + 0.15));
  assert.equal(unexpected.length, 0, `成片存在非设计静音：${JSON.stringify(unexpected)}`);
  log(`成片静音复检通过（检出 ${intervals.length} 段静音，均落在设计停顿/句间自然间隙内）`);

  // 10. ffprobe 验证成片参数
  const probe = JSON.parse(await run('docker', ['exec', 'douyin-studio-studio-video-1',
    'ffprobe', '-v', 'error', '-show_format', '-show_streams', '-of', 'json', `/data/${PREFIX}/last-letter.mp4`]));
  const videoStream = probe.streams.find(stream => stream.codec_type === 'video');
  const audioStream = probe.streams.find(stream => stream.codec_type === 'audio');
  assert.equal(videoStream.codec_name, 'h264');
  assert.equal(audioStream.codec_name, 'aac');
  assert.equal(`${videoStream.width}x${videoStream.height}`, '960x540');
  assert.ok(Math.abs(videoStream.avg_frame_rate && evalFraction(videoStream.avg_frame_rate) - FPS) < 0.01,
    `帧率 ${videoStream.avg_frame_rate} 应为 ${FPS}`);
  assert.ok(Math.abs(Number(probe.format.duration) - DURATION) < 1.5, `时长 ${probe.format.duration} 偏离 ${DURATION}s`);
  log(`ffprobe：h264 ${videoStream.width}×${videoStream.height} @ ${videoStream.avg_frame_rate}fps + aac ${audioStream.sample_rate}Hz，时长 ${Number(probe.format.duration).toFixed(2)}s`);
  evidence.ffprobe = { video: videoStream.codec_name, audio: audioStream.codec_name,
    resolution: `${videoStream.width}x${videoStream.height}`, duration: probe.format.duration };

  // 11. 过长台词的真实结构化错误：把长句真实录音塞进 4 秒的镜头
  const tightTimeline = timelineAnchors({ project: { fps: FPS }, timeline: [
    { id: 'T01', start: 0, end: 120, events: [] }] }, { fps: FPS });
  const longTake = takes[5];
  const tight = scheduleTimeline({ lines: [{ kind: 'dialogue', text: normalizeLines(scriptLines)[5].text, shotId: 'T01' }],
    takes: [longTake], timeline: tightTimeline, duration: 4 });
  assert.equal(tight.overflows.length, 1);
  const overflow = tight.overflows[0];
  assert.ok(overflow.actualDuration > overflow.available);
  assert.ok(overflow.recommendations.length >= 3);
  log(`过长台词结构化错误：实际 ${overflow.actualDuration}s / 可用 ${overflow.available}s，推荐：${overflow.recommendations[0]}`);

  // 12. 返工模拟：只改一句（第 2 句换台词），其余复用原始录音
  const reworkLines = scriptLines.map((line, index) => index === 1
    ? { ...line, text: '姐，你走后的第一个冬天，格外冷。' } : line);
  const existing = {};
  for (const [index, item] of report.entries()) {
    if (index === 1) continue;
    existing[index] = { text: item.kind === 'designed_pause' ? '' : normalizeLines(scriptLines)[index].text,
      instruction: item.voice?.instruction, speed: item.voice?.speed, sha256: item.sha256,
      buffer: item.kind === 'designed_pause' ? null : await readFile(join(DATA_ROOT, PREFIX, 'audio', `voice-${index + 1}.wav`)) };
  }
  const t1 = Date.now();
  // 返工断言必须独立于上一次运行留下的共享 TTS 缓存；否则同一句会在重跑时命中缓存，
  // 被误判为“没有重新生成”。缓存只作为加速层，不影响复用/重生成的语义。
  const reworkCacheDir = join(DATA_ROOT, PREFIX, 'audio', 'cache-rework');
  await rm(reworkCacheDir, { recursive: true, force: true });
  const rework = await synthesizeAll({ entries: normalizeLines(reworkLines), url: TTS_URL || 'http://studio-tts:5000',
    voiceMap, defaultVoice, cacheDir: reworkCacheDir, fetchImpl: transport, existing,
    retries: 3 });
  const reworkReport = rework.report.map(({ buffer, ...rest }) => rest);
  assert.equal(reworkReport.filter(item => item.origin === 'generated').length, 1, '返工应只重生成被修改的句子');
  assert.equal(reworkReport.filter(item => item.origin === 'reused').length, 4, '其余四句应复用原录音');
  const reusedSha = reworkReport.filter(item => item.origin === 'reused').map(item => item.sha256).sort();
  const originalSha = report.filter(item => item.kind !== 'designed_pause' && item.line !== 1).map(item => item.sha256).sort();
  assert.deepEqual(reusedSha, originalSha);
  log(`返工验证：仅第 2 句重合成，其余 4 句复用原录音（${Math.round((Date.now() - t1) / 1000)}s，未触碰其它镜头资源）`);

  // 13. 落盘音频方案与工作台汇总
  const planReport = {
    schema: 'audio-plan/1', lineAnchor: 'line-anchor/1', job: 'e2e-last-letter',
    duration: DURATION, fps: FPS, frames: DURATION * FPS, subtitlePolicy: 'full', voiceModel,
    lines: normalizeLines(scriptLines).map(({ text, kind, speaker, required, eventId, shotId, reason, durationFrames }) =>
      ({ text, kind, speaker, required, eventId, shotId, reason, durationFrames })),
    anchors: timeline.events.map(anchor => ({ id: anchor.id, kind: anchor.kind, shot: anchor.shotId, frame: anchor.startFrame, time: anchor.start })),
    mapping: scheduled.mapping, takes: report.map(({ buffer, ...rest }) => rest),
    cues: scheduled.cues, subtitle: { policy: 'full', parts: subtitle.parts, denominator: subtitle.denominator },
    designedSilence: { intervals: scheduled.designedSilence }, issues: scheduled.issues, overflows: scheduled.overflows,
    audit, mix: { path: `${PREFIX}/audio/mix.wav`, layers: inputs },
    output: `${PREFIX}/last-letter.mp4`, subtitleFile: `${PREFIX}/subtitles.srt`,
  };
  await writeFile(join(DATA_ROOT, PREFIX, 'audio-plan.json'), JSON.stringify(planReport, null, 2));
  const summary = await workbenchAudioSummary(join(DATA_ROOT, PREFIX), planReport);
  assert.ok(summary.lines.length === 6 && summary.characters.length === 2);
  assert.equal(summary.syncErrors.length, 0);
  assert.ok(summary.finalVideo.endsWith('last-letter.mp4'));
  await writeFile(join(DATA_ROOT, PREFIX, 'workbench-audio.json'), JSON.stringify(summary, null, 2));
  log(`工作台汇总：${summary.lines.length} 句台词 / ${summary.characters.length} 个角色音色 / ${summary.subtitleIntervals.length} 段字幕，同步错误 ${summary.syncErrors.length}`);

  console.log('\nE2E_PASS', JSON.stringify({
    output: `${PREFIX}/last-letter.mp4`,
    subtitle: `${PREFIX}/subtitles.srt`,
    plan: `${PREFIX}/audio-plan.json`,
    workbench: `${PREFIX}/workbench-audio.json`,
    ...evidence.ffprobe,
    ttsModel: voiceModel,
  }, null, 2));
} catch (error) {
  console.error('\nE2E_FAIL', error);
  process.exitCode = 1;
}

function evalFraction(value) {
  const [left, right] = String(value).split('/').map(Number);
  return right ? left / right : left;
}
