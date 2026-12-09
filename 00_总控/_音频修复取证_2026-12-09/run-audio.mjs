// 真实配音取证（一次性容器内执行，不改动正在运行的 studio 容器）：
// docker run --rm --network n8n-net --user root -v "<repo>:/project" -v "<repo>/.studio-runtime:/runtime" \
//   -e STUDIO_TTS=... -e STUDIO_VIDEO=... -e STUDIO_PORTRAIT=... --entrypoint node docker.n8n.io/n8nio/n8n \
//   /project/00_总控/_音频修复取证_2026-12-09/run-audio.mjs
// 只调用本机已在运行的服务，不重启、不抢端口、不写他人任务目录；产物全部落在独立的新 job 与 ../_音频修复取证 目录。
import { mkdir, readFile, writeFile, copyFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createPipeline } from '/project/studio/pipeline.mjs';

const runtime = '/runtime';
const out = '/project/00_总控/_音频修复取证_2026-12-09';
const sourceId = '71aed8b2-5669-498e-9aeb-80af68af49e6';
const A = 'a0d10a01-0000-4000-8000-0000000000a1';
const B = 'a0d10a01-0000-4000-8000-0000000000b2';

const linesA = ['先走到检修台前，核对指示灯。', '按下按钮，信号灯亮了。', '灯很稳，转身离开。'];
const linesB = ['先走到检修台前，确认指示灯。', '按下按钮，信号灯亮了。', '灯很稳，转身离开。'];
const anchors = ['shot-01-move', { anchor: 'shot-02-press', lead: 0.15 }, 'shot-03-move'];
const designSilence = [{ start: 4.5, end: 5.5, reason: '走位结束到按压之前的停顿：让观众先看清平台与按钮位置' }];
const voice = '自然普通话，平稳克制，检修现场的口吻';
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
const record = { schema: 'audio-evidence/1', at: new Date().toISOString(), jobs: { A, B }, durations: {} };

async function copyInto(name, source) {
  const target = join(out, name);
  await copyFile(source, target);
  const info = await stat(target);
  return { name, bytes: info.size, sha256: sha(await readFile(target)) };
}

const dsl = JSON.parse(await readFile(join(runtime, 'jobs', sourceId, 'dsl.json'), 'utf8'));
const manifest = JSON.parse(await readFile(join(runtime, 'jobs', sourceId, 'render-manifest.json'), 'utf8'));
const directory = manifest.frames.dir.replace(/\\/g, '/').split('/.studio-runtime/')[1];
const plan = { fps: manifest.fps, frames: manifest.total_frames, canvas: { width: dsl.project.width, height: dsl.project.height }, assets: [] };
record.source = { job: sourceId, frames: manifest.total_frames, fps: manifest.fps, directory, framesRoot: manifest.root };

const pipeline = createPipeline({
  runtime, project: '/project',
  urls: { tts: process.env.STUDIO_TTS, video: process.env.STUDIO_VIDEO, portrait: process.env.STUDIO_PORTRAIT, render: process.env.STUDIO_RENDER },
  key: (await readFile(join(runtime, 'worker.key'), 'utf8')).trim(),
  lookup: () => ({}),
});

const base = { starts: [], tones: [], outputLayout: 'portrait', voice, soundDesign: {}, designSilence, lineAnchors: anchors };
const stages = { compile: { result: plan }, render: { result: { frames: manifest.total_frames, directory } } };

async function makeJob(id, input, parent) {
  const folder = join(runtime, 'jobs', id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'dsl.json'), JSON.stringify(dsl));
  return { id, input, config: {}, stages: JSON.parse(JSON.stringify(stages)), ...(parent ? { parent } : {}) };
}

async function stage(job, name, fn) {
  const started = Date.now();
  const result = await fn(job);
  return { result, ms: Date.now() - started };
}

// A：本轮全新台词，三句都真实调用 CosyVoice
const jobA = await makeJob(A, { ...base, lines: linesA });
const voiceA = await stage(jobA, 'voice', pipeline.voice);
record.durations.voiceA = voiceA.ms;
record.voiceA = { calls: voiceA.result.calls, cache: voiceA.result.cache, model: voiceA.result.model,
  cues: voiceA.result.cues, audit: voiceA.result.audit, designedSilence: voiceA.result.designedSilence, mix: voiceA.result.mix?.path };

// B：在 A 的基础上只改第一句，验证"仅新句重生成 + 其余命中缓存"
const jobB = await makeJob(B, { ...base, lines: linesB }, { id: A, lines: linesA, voice, tones: [], sampleHash: undefined, regenerate: [0] });
const voiceB = await stage(jobB, 'voice', pipeline.voice);
record.durations.voiceB = voiceB.ms;
jobB.stages.voice = { status: 'succeeded', result: voiceB.result };
record.voiceB = { calls: voiceB.result.calls, cache: voiceB.result.cache, model: voiceB.result.model,
  cues: voiceB.result.cues, audit: voiceB.result.audit, designedSilence: voiceB.result.designedSilence, mix: voiceB.result.mix?.path,
  takes: JSON.parse(await readFile(join(runtime, 'jobs', B, 'audio-plan.json'), 'utf8')).takes };

const composeB = await stage(jobB, 'compose', pipeline.compose);
record.durations.composeB = composeB.ms;
jobB.stages.compose = { status: 'succeeded', result: composeB.result };
record.composeB = composeB.result;

const qualityB = await stage(jobB, 'quality', pipeline.quality);
record.durations.qualityB = qualityB.ms;
record.qualityB = qualityB.result;

// 证据落盘（全部复制，不改原目录）
record.files = [];
for (const name of ['voice-1.wav', 'voice-2.wav', 'voice-3.wav']) {
  record.files.push(await copyInto(`配音_本轮A_${name}`, join(runtime, 'jobs', A, name)));
  record.files.push(await copyInto(`配音_本轮B_${name}`, join(runtime, 'jobs', B, name)));
}
record.files.push(await copyInto('配音A_混音轨.wav', join(runtime, 'video', 'audio', `${A}-mix.wav`)));
record.files.push(await copyInto('配音B_混音轨.wav', join(runtime, 'video', 'audio', `${B}-mix.wav`)));
record.files.push(await copyInto('成片_18s竖屏.mp4', join(runtime, 'video', 'videos', `${B}.mp4`)));
record.files.push(await copyInto('字幕_本轮B.srt', join(runtime, 'video', 'subtitles', `${B}.srt`)));
record.files.push(await copyInto('音频方案_本轮B.json', join(runtime, 'jobs', B, 'audio-plan.json')));
record.files.push(await copyInto('音频自检_本轮B.json', join(runtime, 'jobs', B, 'audio-audit.json')));
record.files.push(await copyInto('成片音频自检_本轮B.json', join(runtime, 'jobs', B, 'audio-film-audit.json')));
record.files.push(await copyInto('质量自检_本轮B.json', join(runtime, 'jobs', B, 'quality.json')));
record.files.push(await copyInto('音效库清单.json', join(runtime, 'video', 'audio', 'audio-index.json')));

// 旧样片对照：同一服务、同一阈值下的静音检测
const legacy = { input: `videos/${sourceId}.mp4`, output_dir: 'analysis/audit_d03_baseline', overwrite: true, silence_db: -45, min_silence_seconds: 0.4 };
const response = await fetch(`${process.env.STUDIO_VIDEO}/analysis/audio`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(legacy) });
const created = await response.json();
let legacyJob = null;
for (let attempt = 0; attempt < 240; attempt += 1) {
  const state = await (await fetch(`${process.env.STUDIO_VIDEO}/jobs/${created.job_id}`)).json();
  if (state.status === 'succeeded') { legacyJob = state; break; }
  if (state.status === 'failed') throw new Error(`旧样片静音检测失败：${state.error}`);
  await new Promise(resolve => setTimeout(resolve, 500));
}
record.legacySilence = { intervals: legacyJob.result?.silence?.intervals ?? [], threshold: -45, min: 0.4 };
record.files.push(await copyInto('旧样片_静音检测.json', join(runtime, 'video', 'analysis', 'audit_d03_baseline', 'audio.json')));

await writeFile(join(out, '运行记录.json'), JSON.stringify(record, null, 2));
console.log(JSON.stringify({ ok: true, jobA: A, jobB: B, voiceA: record.voiceA, voiceB: { calls: record.voiceB.calls, cache: record.voiceB.cache },
  compose: record.composeB, quality: { passed: record.qualityB?.passed, checks: record.qualityB?.checks?.length },
  legacy: record.legacySilence.intervals }, null, 1));
