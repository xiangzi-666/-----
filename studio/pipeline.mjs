import { mkdir, readFile, writeFile, copyFile, unlink } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  timelineAnchors, timelineAnchorsFromPlan, inferLineAnchors, scheduleDialogue, formatSrt, dialogueCoverage,
  planInfoCues, validateDesignSilence, planSound, auditAudio, keyTimes, classifySilence, DEFAULTS,
  normalizeLines, scheduleTimeline, buildSubtitles, auditTimelineAudio, TimelineOverflowError, LINE_ANCHOR_SCHEMA,
  computeRecommendedShotExtensions,
} from './audio.mjs';
import { requestPlan } from './directorClient.mjs';
import { planBundleSha256 } from './planSupport.mjs';
import { synthesizeAll } from './audio-tts.mjs';
import { ensureAudioAssets, hash as digest, resolveLocalAudioAsset, voiceFirstMixConfig } from './audio-sfx.mjs';
import { buildReviewRequest, reviewProduction } from './review/index.mjs';
import { profileFor, validateDsl } from './safe-area.mjs';
import { createExecutionLayer } from './execution/index.mjs';
import { request } from './execution/http.mjs';
import { usageDetail } from './execution/contracts.mjs';

// 兼容旧调用方：HTTP 原语与 usage 归一化都来自执行层，不再有第二份实现。
export { request, usageDetail };

/**
 * 模型请求的超时只有一个口径：任务快照里的 timeoutMs（T1-4 写入 config.timeoutMs），
 * 兼容旧调用方写在 config.params.timeoutMs 的写法，都没有时退回 150s。
 */
export function modelTimeoutMs(config) {
  const candidates = [config?.timeoutMs, config?.params?.timeoutMs];
  for (const value of candidates) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
  }
  return 150000;
}
// 业务层不直接依赖供应商协议：一次模型请求统一交给执行适配层，
// 由适配器决定报文、认证、超时、取消与调用遥测。
const defaultExecution = createExecutionLayer();

/**
 * One chat completion = one real model execution.
 * `meta` is optional so existing callers keep working; when provided, the call is
 * recorded in the telemetry store with its exact stage/attempt identity.
 * 返回值保持旧契约：{ text, model, tokens }；带遥测时附加 usage / callId。
 */
export async function chat(config, messages, signal, meta = null) {
  if (!config?.url || !config?.model) throw new Error('请先为这个节点设置 Base URL 和模型');
  const execution = meta?.execution ?? defaultExecution;
  const timeoutMs = modelTimeoutMs(config);
  const result = await execution.executeModel({
    adapterId: config.adapterId ?? meta?.adapterId ?? null,
    model: {
      providerId: config.providerId ?? null,
      providerName: config.providerName ?? null,
      modelId: config.modelId ?? null,
      modelName: config.model,
      baseUrl: config.url,
      key: config.key ?? '',
      params: config.params ?? null,
      body: config.body ?? null,
      capabilities: config.capabilities ?? null,
      contextWindowTokens: config.contextWindowTokens ?? null,
      maxOutputTokens: config.maxOutputTokens ?? null,
    },
    messages,
    context: {
      jobId: meta?.job?.id ?? null,
      projectId: meta?.job?.input?.projectId ?? null,
      planId: meta?.job?.input?.planVersionId ?? null,
      versionId: meta?.job?.input?.planVersionId ?? null,
      directorTaskId: meta?.job?.input?.directorTaskId ?? null,
      executionId: meta?.job?.execution ?? null,
      dispatch: meta?.job?.batch != null ? String(meta.job.batch) : null,
      stage: meta?.stage ?? null,
      attempt: meta?.attempt ?? null,
      agentRole: meta?.agentRole ?? null,
      timeoutMs,
      configSnapshotId: config.configSnapshotId ?? config.snapshot?.hash ?? null,
      traceId: meta?.job?.input?.directorTaskId ? `director:${meta.job.input.directorTaskId}` : null,
    },
  }, {
    protocol: config.providerProtocol ?? null,
    signal,
    timeoutMs,
    telemetry: meta?.telemetry ?? null,
    job: meta?.job ?? null,
    stage: meta?.stage ?? null,
    attempt: meta?.attempt ?? null,
    agentRole: meta?.agentRole ?? null,
    config,
  });

  if (result.ok) {
    const text = result.output.text ?? '';
    return {
      text,
      model: result.meta?.serverModel ?? config.model,
      tokens: result.usage?.totalTokens ?? null,
      ...(meta?.telemetry ? { usage: result.usage, callId: result.meta?.callId ?? null } : {}),
    };
  }
  const error = Object.assign(new Error(result.error?.message ?? '模型执行失败'), {
    code: result.error?.code ?? 'MODEL_ERROR',
    upstreamStatus: result.error?.httpStatus ?? null,
    modelCallId: result.meta?.callId ?? null,
  });
  throw error;
}


function jsonText(text) {
  return JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
}

function wav(buffer) {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('配音服务没有返回 WAV');
  }
  let format;
  let samples;
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const kind = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > buffer.length) throw new Error('WAV 分块超出文件长度');
    if (kind === 'fmt ' && size >= 16) format = buffer.subarray(start, start + size);
    if (kind === 'data') samples = buffer.subarray(start, start + size);
    offset = start + size + (size % 2);
  }
  if (!format || !samples?.length || samples.length % 2 || format.readUInt16LE(0) !== 1 ||
    format.readUInt16LE(2) !== 1 || format.readUInt16LE(14) !== 16) throw new Error('配音需要单声道 PCM16 WAV');
  return { samples, rate: format.readUInt32LE(4) };
}

function wave(samples, rate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + samples.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

function timecode(seconds) {
  return new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23).replace('.', ',');
}

export function assembleVoice(lines, takes, duration, starts = []) {
  const rate = takes[0]?.rate ?? 24000;
  const track = Buffer.alloc(Math.floor(duration * rate) * 2);
  let cursor = 0;
  const cues = lines.map((text, index) => {
    const take = takes[index];
    if (take.rate !== rate) throw new Error('配音采样率不一致');
    if (starts[index] !== undefined) {
      const target = Math.round(starts[index] * rate);
      if (target < cursor) throw new Error(`第 ${index + 1} 句台词与上一句重叠，请调后开始时间`);
      cursor = target;
    }
    const end = cursor + take.samples.length / 2;
    if (end * 2 > track.length) throw new Error(`第 ${index + 1} 句台词超出镜头时长，请缩短台词或调整语速`);
    take.samples.copy(track, cursor * 2);
    const cue = { line: index, text, start: cursor / rate, end: end / rate };
    cursor = end + Math.round(rate * 0.2);
    return cue;
  });
  const srt = cues.map((cue, index) => `${index + 1}\n${timecode(cue.start)} --> ${timecode(cue.end)}\n${cue.text}\n`).join('\n');
  return { audio: wave(track, rate), cues, srt };
}

/**
 * 终审执行：容器内 studio 没有 python/ffmpeg，L1 依赖宿主的 review-runtime。
 * 配置了 REVIEW_RUNNER_URL 时交给宿主运行器（studio/review/runner.mjs）执行；
 * 未配置时就地执行（宿主直接跑 studio 的场景）。两条路都是 fail-closed，不做降级通过。
 */
async function runReview(reviewRequest, runtime, signal) {
  const runner = (process.env.REVIEW_RUNNER_URL ?? '').trim();
  if (!runner) return reviewProduction(reviewRequest, { runtimeDir: runtime, signal });
  const response = await request(`${runner.replace(/\/+$/, '')}/review`, {
    data: { request: reviewRequest },
    headers: { 'x-review-key': process.env.REVIEW_RUNNER_TOKEN ?? '' },
    timeout: 1500000,
    signal,
  });
  const payload = await response.json();
  if (!payload?.report) throw new Error('宿主评审运行器没有返回终审报告');
  return payload;
}

export function createPipeline({ runtime, project, urls, key, lookup, telemetry = null, execution = null }) {
  const pathFor = (id, name) => join(runtime, 'jobs', id, name);
  const save = (id, name, value) => writeFile(pathFor(id, name), JSON.stringify(value, null, 2));
  const read = async (id, name) => JSON.parse(await readFile(pathFor(id, name), 'utf8'));

  /** Mark the exact request whose output was unusable (still an HTTP success). */
  async function invalidOutput(callId, code, message) {
    if (callId && telemetry?.markInvalidOutput) {
      // 兼容同步/异步两种实现：不能假设返回值一定带 .catch。
      try { await Promise.resolve(telemetry.markInvalidOutput(callId, { errorCode: code, errorMessage: message })); } catch { /* 标记失败不覆盖原始错误 */ }
    }
  }

  /** 已确认方案的 DSL：正常由 direct 阶段落盘，重跑时也接受任务输入里的原样副本。 */
  const timelineFor = async (job, plan) => {
    // plan 模式没有 dsl.json：用 director plan + timeline 还原同一套绝对帧锚点。
    const planned = await read(job.id, 'timeline.json').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (planned) {
      const directorPlan = await read(job.id, 'plan.json');
      const binding = await read(job.id, 'binding.json').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      return timelineAnchorsFromPlan(directorPlan, planned, { fps: planned.fps ?? plan.fps ?? 30, binding });
    }
    const dsl = await read(job.id, 'dsl.json').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return job.input.dsl ?? null;
    });
    if (!dsl) throw new Error('缺少 dsl.json / timeline.json：没有已确认方案就无法把台词排到动作锚点上');
    return timelineAnchors(dsl, { fps: plan.fps, frames: plan.frames });
  };
  const bridge = async (stage, id, signal) => (await request(`${urls.render}/${stage}/${id}`, {
    method: 'POST', headers: { 'x-studio-key': key }, timeout: 660000, signal })).json();
  const fixture = join(import.meta.dirname, 'samples', 'fixture-dsl.json');

  /**
   * 素材描述符（C 竖屏安全区校核用）。asset-index 里是宿主绝对路径；
   * 容器内不可读时按 STUDIO_ASSET_ROOT 下同名相对路径重定位，重定位失败就不进 map，
   * 由调用方把"描述符不可读"如实记为 blocked，而不是当成通过。
   */
  function descriptorMap() {
    const indexPath = join(runtime, 'asset-index.json');
    const map = {};
    if (!existsSync(indexPath)) return map;
    let index;
    try { index = JSON.parse(readFileSync(indexPath, 'utf8')); } catch { return map; }
    const root = (process.env.STUDIO_ASSET_ROOT ?? '').trim();
    for (const entry of Object.values(index.assets ?? {})) {
      const declared = entry?.descriptor_path;
      if (!declared || !entry?.ref) continue;
      let file = declared;
      if (!existsSync(file) && root) {
        const tail = declared.replaceAll('\\', '/').split('/assets/')[1];
        if (tail) file = join(root, tail);
      }
      if (!existsSync(file)) continue;
      try { map[entry.ref] = JSON.parse(readFileSync(file, 'utf8')); } catch { /* 单条描述符损坏不拖垮整批 */ }
    }
    return map;
  }

  async function video(workId, endpoint, data, signal, receiptName) {
    const receipt = receiptName ?? `${endpoint.replaceAll('/', '-')}.receipt.json`;
    const recorded = await read(workId, receipt).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    let job = recorded ?? await (await request(`${urls.video}${endpoint}`, { data, signal })).json();
    const id = job.job_id ?? job.id;
    if (!id) throw new Error('视频服务未返回任务编号');
    if (!recorded) await save(workId, receipt, { job_id: id });
    const statusUrl = `${urls.video}/jobs/${encodeURIComponent(id)}`;
    const deadline = Date.now() + 720000;
    try { while (Date.now() < deadline) {
      if (['succeeded', 'completed', 'success'].includes(job.status)) return job;
      if (['failed', 'cancelled', 'canceled'].includes(job.status)) {
        await unlink(pathFor(workId, receipt));
        throw new Error(`视频服务 ${endpoint} ${job.status}：${String(job.error?.message ?? job.error ?? '').slice(0, 1000)}`);
      }
      await sleep(1000, undefined, { signal });
      try { job = await (await request(statusUrl, { signal, timeout: 10000 })).json(); }
      catch (error) {
        if (signal?.aborted || (error.upstreamStatus && error.upstreamStatus < 500)) throw error;
        await sleep(2000, undefined, { signal });
      }
    } } catch (error) {
      if (signal?.aborted) await request(`${statusUrl}/cancel`, { method: 'POST', timeout: 5000 }).catch(() => {});
      throw error;
    }
    throw new Error(`视频服务作业 ${id} 超时`);
  }

  /**
   * line-anchor/1 结构化台词的配音阶段（Sprint 2 音频）：
   * 四类台词（dialogue/narration/action_sync/designed_pause）、角色音色映射、
   * 内容哈希缓存 + 单句重试、真实 WAV 时长排程、subtitle_policy 字幕、BGM 轨。
   * 与旧 voice() 共享 TTS/视频服务与落盘约定；旧纯字符串路径保持原样。
   */
  async function voiceTimeline(job, signal, { plan, timeline, duration, audioFolder, subtitleFolder }) {
    const entries = normalizeLines(job.input.lines);
    // 工作台提交的 plan 任务通常只有字符串台词 + 逐句 lineAnchors；
    // 这里把锚点写回结构化条目，避免所有台词都落回第一镜（RULE-SYNC 漂移）。
    if (Array.isArray(job.input.lineAnchors)) {
      for (let index = 0; index < entries.length; index += 1) {
        const key = job.input.lineAnchors[index];
        if (!key || entries[index].shotId || entries[index].kind === 'designed_pause') continue;
        const shot = timeline.shots.find(item => item.id === key);
        if (shot) { entries[index].shotId = key; entries[index].startFrame = shot.startFrame; continue; }
        const event = timeline.events.find(item => item.id === key);
        if (event) {
          entries[index].shotId = event.shotId;
          entries[index].startFrame = event.startFrame;
        }
      }
    }
    const config = lookup(job, 'voice');
    const speechUrl = config.url || urls.tts;
    const cacheDir = join(runtime, 'video', 'audio', 'cache');
    await mkdir(cacheDir, { recursive: true });

    // 返工复用：未点名重生成的句子，若台词与音色配置不变，沿用父任务原始录音（不重新合成）。
    const parentPlan = job.parent ? await read(job.parent.id, 'audio-plan.json').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }) : null;
    const regenerate = new Set(job.parent?.regenerate ?? []);
    const existing = {};
    if (job.parent && parentPlan) {
      for (const entry of entries) {
        if (regenerate.has(entry.index)) continue;
        const previous = parentPlan.takes?.find(item => item.line === entry.index);
        const previousLine = parentPlan.lines?.[entry.index];
        const sameText = previousLine?.text === entry.text;
        const voice = resolveEntryVoice(job, entry);
        const sameVoice = previous?.voice?.instruction === voice.instruction && previous?.voice?.speed === voice.speed;
        if (previous?.file && sameText && sameVoice) {
          const buffer = await readFile(pathFor(job.parent.id, previous.file)).catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return null;
          });
          if (buffer) existing[entry.index] = { text: entry.text, instruction: previous.voice?.instruction,
            speed: previous.voice?.speed, sha256: previous.sha256, buffer, model: previous.model ?? null };
        }
      }
    }

    const uploadsDir = join(runtime, 'uploads');
    const referenceCache = new Map();
    const loadSampleBuffer = async (sampleId) => {
      if (!sampleId) return null;
      if (referenceCache.has(sampleId)) return referenceCache.get(sampleId);
      const buf = await readFile(join(uploadsDir, `${sampleId}.wav`)).catch(error => {
        if (error.code === 'ENOENT') throw new Error(`找不到授权音色参考文件 ${sampleId}.wav`);
        throw error;
      });
      referenceCache.set(sampleId, buf);
      return buf;
    };
    const globalSampleId = typeof job.input.voiceSample === 'string'
      ? job.input.voiceSample
      : (job.input.voiceSample?.id ?? null);
    const referenceResolver = async (entry) => {
      const speakerSampleId = entry.speaker ? job.input.voiceMap?.[entry.speaker]?.voiceSampleId : null;
      const targetId = speakerSampleId || globalSampleId;
      if (!targetId) return null;
      return loadSampleBuffer(targetId);
    };

    const { takes, report: takesReport, model: voiceModel } = await synthesizeAll({
      entries, url: speechUrl, voiceMap: job.input.voiceMap ?? null,
      defaultVoice: { instruction: job.input.voice ?? undefined },
      referenceResolver,
      cacheDir, signal,
      existing,
    });
    for (const item of takesReport) {
      if (item.buffer) await writeFile(pathFor(job.id, item.file), item.buffer);
      delete item.buffer;
    }
    const calls = takesReport.filter(item => item.origin === 'generated').length;

    const overflowPolicy = job.input.audioOverflowPolicy
      ?? (job.input.audioPolicy === 'report' ? 'report' : 'fail');
    const designedLegacy = validateDesignSilence(job.input.designSilence ?? [], { duration });
    const scheduled = scheduleTimeline({ lines: entries, takes, timeline, duration });
    const designedIntervals = [...designedLegacy.intervals, ...scheduled.designedSilence]
      .sort((left, right) => left.start - right.start);
    const library = await ensureAudioAssets({ directory: join(runtime, 'video'), duration, gaps: designedIntervals });

    const subtitlePolicy = job.input.subtitlePolicy ?? (entries.length ? 'full' : 'off');
    const subtitle = entries.length
      ? buildSubtitles({ cues: scheduled.cues, policy: subtitlePolicy, duration })
      : { policy: subtitlePolicy, cues: [], parts: [], requiredChecks: [], orphans: [], denominator: 0, notes: [] };

    const spokenIndexes = entries.map(entry => entry.index).filter(index => entries[index].kind !== 'designed_pause');
    const spokenCues = scheduled.cues.filter(cue => cue.kind !== 'designed_pause');
    const rate = scheduled.rate ?? 24000;
    const coverage = spokenIndexes.length
      ? dialogueCoverage({ lines: spokenIndexes.map(index => entries[index].text),
        cues: spokenCues, takes: spokenIndexes.map(index => takes[index]).filter(Boolean), rate })
      : null;

    const sound = planSound({ timeline, duration, library, designedSilence: designedIntervals,
      stepSeconds: job.input.soundDesign?.stepSeconds ?? DEFAULTS.stepSeconds });
    const mixConfig = voiceFirstMixConfig(job.input.soundDesign, spokenIndexes.length > 0);
    const recommendedExtensions = scheduled.overflows.length
      ? computeRecommendedShotExtensions(scheduled.overflows, timeline)
      : [];
    const audit = auditTimelineAudio({ lines: entries, takes, timeline, duration,
      cues: scheduled.cues, designedSilence: designedIntervals, issues: scheduled.issues,
      overflows: scheduled.overflows, subtitle, subtitlePolicy, timestamp: new Date().toISOString() });

    const buildPlanReport = ({ mixPath = null, inputs = [] } = {}) => ({
      schema: 'audio-plan/1', lineAnchor: LINE_ANCHOR_SCHEMA, job: job.id,
      duration, fps: plan.fps, frames: plan.frames,
      subtitlePolicy, overflowPolicy, voiceModel: voiceModel ?? null,
      soundDesign: job.input.soundDesign ?? null,
      lines: entries.map(({ text, kind, speaker, required, eventId, shotId, startFrame, reason, durationFrames }) =>
        ({ text, kind, speaker, required, eventId, shotId, startFrame, reason, durationFrames })),
      anchors: [
        ...timeline.events.map(anchor => ({ id: anchor.id, kind: anchor.kind, shot: anchor.shotId, frame: anchor.startFrame, time: anchor.start })),
        ...timeline.shots.map(shot => ({ id: shot.id, kind: 'shot', shot: shot.id, frame: shot.startFrame, time: shot.start })),
      ],
      mapping: scheduled.mapping, takes: takesReport,
      cues: scheduled.cues, infoCues: [],
      subtitle: { policy: subtitlePolicy, parts: subtitle.parts, denominator: subtitle.denominator, notes: subtitle.notes ?? [] },
      designedSilence: { intervals: designedIntervals, totalSeconds: Number(designedIntervals.reduce((sum, item) => sum + item.duration, 0).toFixed(3)) },
      mix: { path: mixPath, voiceFirst: mixConfig.voiceFirst, volumes: mixConfig, layers: inputs, library: Object.fromEntries(Object.entries(library).map(([id, entry]) =>
        [id, { path: entry.path, sha256: entry.sha256, source: entry.source, license: entry.license, duration: entry.duration }])) },
      keyTimes: keyTimes({ timeline, cues: scheduled.cues, library, sound }),
      issues: scheduled.issues, overflows: scheduled.overflows, recommendedExtensions, coverage, audit,
    });

    // 时间轴不兼容：先把 audio-plan.json 与 audio-audit.json（含 overflows）落盘，再按策略决定是否抛错。
    if (scheduled.overflows.length && overflowPolicy !== 'report') {
      await save(job.id, 'audio-plan.json', buildPlanReport());
      await save(job.id, 'audio-audit.json', audit);
      const err = new TimelineOverflowError(scheduled.overflows);
      err.overflows = scheduled.overflows;
      err.recommendedExtensions = recommendedExtensions;
      throw err;
    }

    // 人声轨：按排程起点逐句放置（真实样本数，不按字数估算）。report 模式下溢出句截到片尾。
    const inputs = [];
    if (spokenIndexes.length > 0) {
      const track = Buffer.alloc(Math.floor(duration * rate) * 2);
      for (const cue of scheduled.cues) {
        const take = takes[scheduled.mapping.findIndex(item => item.line === cue.line)];
        if (!take) continue;
        const offset = Math.round(cue.start * rate) * 2;
        take.samples.copy(track, offset, 0, Math.max(0, Math.min(take.samples.length, track.length - offset)));
      }
      const voiceTrack = wave(track, rate);
      await writeFile(join(audioFolder, `${job.id}.wav`), voiceTrack);
      inputs.push({ path: `audio/${job.id}.wav`, volume: mixConfig.voiceVolume, offset: 0 });
    }
    for (const layer of sound.layers) {
      const overrideRef = job.input.soundDesign?.sfxOverrides?.[layer.asset] ?? null;
      const asset = overrideRef ? await resolveLocalAudioAsset(join(runtime, 'video'), overrideRef, library) : library[layer.asset];
      if (!asset) throw new Error(`音效库缺少 ${layer.asset}`);
      inputs.push({ path: asset.path, volume: Number((layer.volume * mixConfig.sfxVolume).toFixed(3)), offset: layer.at });
    }
    if (job.input.soundDesign?.ambience !== false) {
      const ambRef = job.input.soundDesign?.ambienceAsset ?? 'ambience/platform-dusk';
      const ambAsset = await resolveLocalAudioAsset(join(runtime, 'video'), ambRef, library);
      inputs.push({ path: ambAsset.path, volume: mixConfig.ambienceVolume, offset: 0,
        fade_in: sound.ambience.fadeIn, fade_out: sound.ambience.fadeOut });
    }
    if (job.input.soundDesign?.bgm !== false && (job.input.soundDesign?.bgmAsset || library['bgm/letter-winter'])) {
      const bgmRef = job.input.soundDesign?.bgmAsset ?? 'bgm/letter-winter';
      const bgmAsset = await resolveLocalAudioAsset(join(runtime, 'video'), bgmRef, library);
      inputs.push({ path: bgmAsset.path, volume: mixConfig.bgmVolume, offset: 0,
        fade_in: 1.2, fade_out: 1.5 });
    }
    if (inputs.length > 32) throw new Error(`混音层数 ${inputs.length} 超过视频服务的 32 层上限`);

    let mixPath = null;
    if (inputs.length) {
      mixPath = `audio/${job.id}-mix.wav`;
      await video(job.id, '/audio/mix', { inputs, output: mixPath, duration, sample_rate: 48000,
        normalize: true, target_lufs: -16, overwrite: true }, signal);
    }

    const srt = subtitle.parts.length ? formatSrt(subtitle.parts) : '';
    if (srt) {
      await writeFile(join(subtitleFolder, `${job.id}.srt`), srt);
      await writeFile(pathFor(job.id, 'subtitles.srt'), srt);
    }

    const planReport = buildPlanReport({ mixPath, inputs });
    await save(job.id, 'audio-plan.json', planReport);
    await save(job.id, 'audio-audit.json', audit);

    if (overflowPolicy !== 'report' && job.input.audioPolicy !== 'report' && audit.verdict === 'fail') {
      const failed = audit.checks.filter(check => check.status === 'fail').map(check => `${check.name}：${check.detail}`);
      throw new Error(`音频自检未通过（${failed.length} 项）：${failed.join('；')}`);
    }
    return {
      cues: scheduled.cues, audio: mixPath ?? (spokenIndexes.length ? `audio/${job.id}.wav` : null),
      voiceTrack: spokenIndexes.length ? `audio/${job.id}.wav` : null,
      subtitle: srt ? `subtitles/${job.id}.srt` : null,
      subtitlePolicy, overflowPolicy, voiceModel: voiceModel ?? null,
      model: voiceModel ?? config.model ?? undefined, calls,
      cache: { hits: takesReport.filter(item => item.origin === 'cache' || item.origin === 'reused').length, calls },
      mix: mixPath ? { path: mixPath, layers: inputs.length, library: planReport.mix.library } : null,
      designedSilence: designedIntervals, audit: { verdict: audit.verdict, report: 'audio-audit.json', coverage, issues: scheduled.issues, overflows: scheduled.overflows, recommendedExtensions },
      anchors: planReport.anchors,
    };
  }

  // 结构化台词的音色解析（用于返工比对音色是否变化）。
  function resolveEntryVoice(job, entry) {
    const map = job.input.voiceMap ?? {};
    const config = (entry.speaker && map[entry.speaker]) || { instruction: job.input.voice ?? '请以自然的普通话叙述。', speed: 1 };
    return { instruction: String(config.instruction ?? '请以自然的普通话叙述。'), speed: Number(config.speed ?? 1) };
  }

  return {
    async direct(job, signal, run = null) {
      // Sprint-2/3 正式链路：
      // 1) 若任务绑定了已确认的 director-plan/1（confirmedPlan=true），直接校验完整性并落盘，绝不静默重跑覆盖；
      // 2) 否则通过 director-agent /v1/plans 生成（ai/local 模式必须传真实 modelConfig 并回传遥测）。
      if (job.input.mode === 'plan') {
        if (job.input.confirmedPlan && job.input.plan && job.input.binding && job.input.timeline) {
          const actualSha = planBundleSha256({ plan: job.input.plan, binding: job.input.binding, timeline: job.input.timeline });
          if (job.input.planSha256 && job.input.planSha256 !== actualSha) {
            throw new Error('已确认导演方案完整性哈希校验失败，拒绝生产');
          }
          const validation = job.input.validation ?? { status: 'pass', counts: { info: 0, warning: 0, error: 0 } };
          const findings = Array.isArray(job.input.findings) ? job.input.findings : [];
          await save(job.id, 'plan.json', job.input.plan);
          await save(job.id, 'binding.json', job.input.binding);
          await save(job.id, 'timeline.json', job.input.timeline);
          await save(job.id, 'director-validation.json', validation);
          await save(job.id, 'director-findings.json', findings);
          const errors = findings.filter(item => item.severity === 'error').map(item => `${item.code}: ${item.message}`);
          if (validation.status === 'blocked' || errors.length) {
            throw new Error(`已确认导演方案存在阻断问题（${errors.length} 处）：${errors.slice(0, 3).join('；')}`);
          }
          return {
            source: 'confirmed-plan',
            planVersionId: job.input.planVersionId ?? null,
            planSha256: actualSha,
            runId: job.input.directorRunId ?? null,
            status: validation.status ?? 'pass',
            validation: validation.status ?? 'pass',
            findings: findings.length,
            policy: null,
          };
        }
        const directorInput = job.input.directorInput;
        if (!directorInput || !Array.isArray(directorInput.cast)) throw new Error('plan 模式需要 directorInput（至少含 cast[]）');
        const requestedModel = job.input.directorModel ?? 'none';
        let modelConfig = null;
        if (['local', 'ai'].includes(requestedModel)) {
          const bound = lookup(job, 'director');
          if (!bound?.url || !bound?.model) {
            throw Object.assign(new Error('导演 AI 模式规划未绑定可用模型，请在模型配置中绑定后再试'), { code: 'MODEL_BINDING_MISSING' });
          }
          modelConfig = {
            providerId: bound.providerId ?? undefined,
            modelId: bound.modelId ?? undefined,
            configVersion: bound.configVersion ?? undefined,
            configSnapshotId: bound.configSnapshotId ?? bound.snapshot?.hash ?? undefined,
            baseUrl: String(bound.url).replace('host.docker.internal', '127.0.0.1').replace('://localhost', '://127.0.0.1'),
            modelName: bound.providerModelName ?? bound.model,
            contextWindowTokens: bound.contextWindowTokens ?? undefined,
            params: bound.params ?? undefined,
            capabilities: bound.capabilities ?? undefined,
            budget: bound.budget ?? undefined,
            apiKey: bound.key || undefined,
          };
        }
        const planned = await requestPlan(directorInput, {
          model: requestedModel,
          modelConfig,
          traceId: job.id,
          maxModelCalls: job.input.maxModelCalls,
          signal,
        });
        if (!planned?.plan || !planned?.binding || !planned?.timeline) throw new Error('导演服务没有返回 plan/binding/timeline');
        if (telemetry?.ingest && Array.isArray(planned.modelCalls) && planned.modelCalls.length) {
          const nowIso = new Date().toISOString();
          telemetry.ingest(planned.modelCalls.map(call => ({
            jobId: job.id,
            traceId: call.traceId ?? `job:${job.id}`,
            projectId: job.input.projectId ?? null,
            versionId: job.input.planVersionId ?? null,
            planId: job.input.planVersionId ?? null,
            directorTaskId: job.input.directorTaskId ?? null,
            executionId: run?.executionId ?? job.execution ?? null,
            dispatch: job.batch != null ? String(job.batch) : null,
            stage: 'direct',
            attempt: run?.attempt ?? 1,
            agentRole: 'director',
            providerId: call.providerId ?? modelConfig?.providerId ?? null,
            modelId: call.modelId ?? modelConfig?.modelId ?? null,
            providerModelName: call.serverModel ?? call.modelName ?? modelConfig?.modelName ?? null,
            configSnapshotId: call.configSnapshotId ?? modelConfig?.configSnapshotId ?? null,
            callId: call.callId,
            status: call.status === 'invalid_output' ? 'error' : call.status,
            sent: call.sent !== false,
            httpStatus: call.httpStatus ?? null,
            errorCode: call.status === 'invalid_output' ? 'MODEL_RESPONSE_INVALID'
              : call.status === 'timeout' ? 'MODEL_TIMEOUT'
                : call.status === 'blocked' ? 'MODEL_BUDGET_EXCEEDED'
                  : (call.httpStatus >= 400 ? `MODEL_HTTP_${call.httpStatus}` : null),
            errorMessage: call.error ?? null,
            startedAt: nowIso,
            endedAt: nowIso,
            durationMs: call.latencyMs ?? null,
            inputTokens: call.inputTokens ?? null,
            outputTokens: call.outputTokens ?? null,
            totalTokens: call.totalTokens ?? null,
            cachedInputTokens: call.cachedInputTokens ?? null,
            reasoningTokens: call.reasoningTokens ?? null,
            usageSource: call.usageSource ?? 'unknown',
            finishReason: call.finishReason ?? null,
            toolCalls: 0,
          })), { source: 'director.plan' });
        }
        await save(job.id, 'plan.json', planned.plan);
        await save(job.id, 'binding.json', planned.binding);
        await save(job.id, 'timeline.json', planned.timeline);
        await save(job.id, 'director-validation.json', planned.validation ?? {});
        await save(job.id, 'director-findings.json', planned.findings ?? []);
        if (planned.status === 'blocked') {
          const errors = (planned.findings ?? []).filter(item => item.severity === 'error').map(item => `${item.code}: ${item.message}`);
          throw new Error(`导演方案被阻断（${errors.length} 处）：${errors.slice(0, 3).join('；')}`);
        }
        return { source: 'director-plan', runId: planned.runId, status: planned.status, validation: planned.validation?.status ?? null,
          findings: (planned.findings ?? []).length, policy: planned.policy ?? null,
          modelCalls: Array.isArray(planned.modelCalls) ? planned.modelCalls.length : 0 };
      }
      if (job.input.mode === 'pilot') {
        await copyFile(fixture, pathFor(job.id, 'dsl.json'));
        return { source: '项目试镜样例' };
      }
      if (job.input.mode === 'import') {
        await save(job.id, 'dsl.json', job.input.dsl);
        return { source: '导入的导演 DSL' };
      }
      const template = JSON.parse(await readFile(fixture, 'utf8'));
      const meta = { job, stage: 'direct', attempt: run?.attempt ?? 1, agentRole: 'director', telemetry, execution };
      const result = await chat(lookup(job, 'director'), [
        { role: 'system', content: '你是二维像素动画导演。返回单个 director-dsl/0.1 JSON 对象。给定模板为真实可运行例子。保留 30fps，事件只可引用用户选择的生产素材、已有状态和动作。每个分镜包含有意义的可执行事件。不要输出 Markdown。' },
        { role: 'user', content: JSON.stringify({ brief: job.input.brief, assets: job.input.assets, template }) },
      ], signal, meta);
      let dsl;
      try {
        dsl = jsonText(result.text);
      } catch (error) {
        await invalidOutput(result.callId, 'DIRECTOR_DSL_INVALID', `导演输出不是合法 JSON：${error.message}`.slice(0, 800));
        throw Object.assign(new Error('导演没有返回有效 DSL'), { code: 'DIRECTOR_DSL_INVALID' });
      }
      if (dsl.dsl !== 'director-dsl' || !Array.isArray(dsl.timeline) || !dsl.timeline.length) {
        await invalidOutput(result.callId, 'DIRECTOR_DSL_INVALID', '导演没有返回有效 DSL');
        throw Object.assign(new Error('导演没有返回有效 DSL'), { code: 'DIRECTOR_DSL_INVALID' });
      }
      await save(job.id, 'dsl.json', dsl);
      return { model: result.model, tokens: result.tokens, usage: result.usage, callId: result.callId };
    },
    async review(job, signal, run = null) {
      // plan 模式的方案校验：以导演框架的确定性校验为门（与编译器同口径的站位/事件/时间轴），
      // 不把“模型说可以”当成通过依据；模型评审只在 production(DSL) 路径里做语义复核。
      if (job.input.mode === 'plan') {
        const validation = await read(job.id, 'director-validation.json');
        const findings = await read(job.id, 'director-findings.json');
        const errors = findings.filter(item => item.severity === 'error');
        const report = { schema: 'plan-review/1', pass: errors.length === 0 && validation.status !== 'blocked',
          status: validation.status ?? null, counts: validation.counts ?? null, errors,
          warnings: findings.filter(item => item.severity === 'warning').map(item => item.code), at: new Date().toISOString() };
        await save(job.id, 'director-review.json', report);
        if (!report.pass) throw new Error(`方案校验未通过（${errors.length} 处错误）：${errors.slice(0, 3).map(item => `${item.code}: ${item.message}`).join('；')}`);
        return { pass: true, source: 'director-validation', status: report.status, errors: 0, warnings: report.warnings.length };
      }
      if (job.input.mode !== 'production') return { source: '仅运行编译契约校验' };
      const dsl = await read(job.id, 'dsl.json');
      const meta = { job, stage: 'review', attempt: run?.attempt ?? 1, agentRole: 'reviewer', telemetry, execution };
      const evaluation = await chat(lookup(job, 'reviewer'), [
        { role: 'system', content: '独立检查脚本叙事、镜头、资产契合度。严格输出 JSON {"pass":true,"notes":"..."} 或 {"pass":false,"notes":"..."}。' },
        { role: 'user', content: JSON.stringify({ brief: job.input.brief, dsl }) },
      ], signal, meta);
      let result;
      try {
        result = jsonText(evaluation.text);
      } catch (error) {
        await invalidOutput(evaluation.callId, 'MODEL_RESPONSE_INVALID', `复核输出不是合法 JSON：${error.message}`.slice(0, 800));
        throw Object.assign(new Error('导演复核没有返回有效 JSON'), { code: 'MODEL_RESPONSE_INVALID' });
      }
      await save(job.id, 'director-review.json', result);
      if (result.pass !== true) throw new Error('导演方案需要修改，见导演复核报告');
      return { pass: true, model: evaluation.model, tokens: evaluation.tokens, usage: evaluation.usage, callId: evaluation.callId };
    },
    async compile(job, signal) {
      if (job.input.mode === 'plan') {
        // 渲染工作器的 compile-plan 直接跑 dslcompiler compile-plan；
        // 返回源画布与交付画布：源 320×180，交付 1920×1080（整数 ×6 最近邻）。
        const result = await bridge('compile-plan', job.id, signal);
        if (!result?.frames || !result?.fps) throw new Error('compile-plan 没有返回帧数/帧率');
        return { ...result, portraitSafety: null };
      }
      const result = await bridge('compile', job.id, signal);
      if (job.input.assets.some(asset => !result.assets.includes(asset))) throw new Error('实际编译资产与项目选择不一致');
      // 竖屏安全区门禁（C/D-05）：编译后用同一份已确认 DSL 校验角色/道具/接触点是否落在 810×1440 可见窗口内。
      // 只做检查并留下可定位到镜头/帧的报告；不自动改分镜。audioPolicy 之外单独用 compositionPolicy 控制是否强制。
      let safety = null;
      if (job.input.outputLayout === 'portrait') {
        const dsl = await read(job.id, 'dsl.json').catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return job.input.dsl ?? null;
        });
        if (!dsl) throw new Error('竖屏任务缺少 dsl.json，无法做安全区校核');
        const descriptors = descriptorMap();
        const reportable = (job.input.compositionPolicy ?? 'enforce') === 'report';
        if (!Object.keys(descriptors).length) {
          safety = { schema: 'portrait-safety/1', status: 'blocked', reason: '素材描述符不可读（容器内需挂载 assets 并设 STUDIO_ASSET_ROOT）',
            generatedAt: new Date().toISOString() };
          await save(job.id, 'portrait-safety.json', safety);
          if (!reportable) throw new Error('竖屏安全区校核受阻：没有可读的素材描述符，无法判断角色/道具是否出画');
        } else {
          safety = validateDsl(dsl, descriptors, { profile: profileFor('portrait'), fps: result.fps ?? dsl.project?.fps ?? 30 });
          await save(job.id, 'portrait-safety.json', safety);
          if (safety.summary?.ok !== true && !reportable) {
            const first = safety.summary?.firstBadShot ? `首个问题镜头 ${safety.summary.firstBadShot}` : '存在越界';
            const advice = (safety.feedback ?? []).slice(0, 3).join('；');
            throw new Error(`竖屏安全区校核未通过（${first}，${safety.summary?.findings ?? 0} 处）：${advice}。报告见 portrait-safety.json`);
          }
        }
      }
      return { ...result, portraitSafety: safety ? {
        report: 'portrait-safety.json', status: safety.status ?? null, verdict: safety.summary?.verdict ?? null,
        findings: safety.summary?.findings ?? null, firstBadShot: safety.summary?.firstBadShot ?? null,
      } : null };
    },
    async render(job, signal) { return bridge('render', job.id, signal); },
    async voice(job, signal) {
      const lines = job.input.lines;
      const plan = job.stages.compile.result;
      const duration = plan.frames / plan.fps;
      const audioFolder = join(runtime, 'video', 'audio');
      const subtitleFolder = join(runtime, 'video', 'subtitles');
      await Promise.all([mkdir(audioFolder, { recursive: true }), mkdir(subtitleFolder, { recursive: true })]);

      // 时间锚点一律取自已确认方案的镜头边界与关键事件帧，不接受人工口头时刻。
      const timeline = await timelineFor(job, plan);

      // line-anchor/1 结构化路径：所有 director-plan/1 / story 任务及带结构化配置的任务统一走 voiceTimeline()，
      // 保留 legacy DSL 无结构化字段路径（如 verify-pipeline-audio.test.mjs）不变。
      const isDirectorPlanJob = job.input.mode === 'plan' || job.input.planFormat === 'director-plan/1' || Boolean(job.input.confirmedPlan);
      const hasSoundDesign = Boolean(job.input.soundDesign && typeof job.input.soundDesign === 'object' && Object.keys(job.input.soundDesign).length);
      const structuredLines = Array.isArray(job.input.lines) &&
        (isDirectorPlanJob ||
          job.input.lines.some(item => item && typeof item === 'object') ||
          job.input.voiceMap || job.input.subtitlePolicy || job.input.audioOverflowPolicy || hasSoundDesign);
      if (structuredLines) {
        const plan = job.stages.compile.result;
        return voiceTimeline(job, signal, {
          plan, timeline, duration: plan.frames / plan.fps,
          audioFolder, subtitleFolder,
        });
      }
      const designed = validateDesignSilence(job.input.designSilence ?? [], { duration });
      const library = await ensureAudioAssets({ directory: join(runtime, 'video'), duration, gaps: designed.intervals });

      const takes = [];
      const takesReport = [];
      let calls = 0;
      let model = '';
      const config = lookup(job, 'voice');
      const speechUrl = config.url || urls.tts;
      if (job.input.voiceSample && new URL(speechUrl).hostname !== 'studio-tts') {
        throw new Error('上传的参考音频仅发送到本项目的 Docker 配音服务');
      }
      const reference = job.input.voiceSample ? await readFile(join(runtime, 'uploads', `${job.input.voiceSample.id}.wav`)) : null;
      const voiceSource = job.voiceParent ?? job.parent ?? null;
      for (const [index, line] of lines.entries()) {
        const name = `voice-${index + 1}.wav`;
        const source = voiceSource && !voiceSource.regenerate?.includes(index) && voiceSource.lines[index] === line &&
          job.input.voice === voiceSource.voice && job.input.tones?.[index] === voiceSource.tones?.[index] &&
          job.input.voiceSample?.sha256 === voiceSource.sampleHash;
        const cached = source ? await readFile(pathFor(voiceSource.id, name)).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          throw new Error(`第 ${index + 1} 句缺少原录音，请明确选择重新生成该句`);
        }) : null;
        const response = cached ? null : await request(`${speechUrl}/speech`, {
          data: { text: line, model: config.model || undefined, instruction: [job.input.voice, job.input.tones?.[index]].filter(Boolean).join(' '),
            reference: reference?.toString('base64') },
          headers: config.key ? { authorization: `Bearer ${config.key}` } : {},
          timeout: 300000, signal });
        if (response) {
          calls++;
          model ||= response.headers.get('x-tts-model') ?? '';
        }
        const buffer = cached ?? Buffer.from(await response.arrayBuffer());
        const take = wav(buffer);
        takes.push(take);
        await writeFile(pathFor(job.id, name), buffer);
        takesReport.push({ line: index, file: name, origin: cached ? 'cache' : 'generated', parent: cached ? voiceSource.id : null,
          sha256: digest(buffer), duration: Number((take.samples.length / 2 / take.rate).toFixed(3)), rate: take.rate });
      }

      const mapping = lines.length ? inferLineAnchors(lines, timeline, { explicit: job.input.lineAnchors }) : [];
      const scheduled = lines.length
        ? scheduleDialogue({ lines, takes, timeline, starts: job.input.starts ?? [], mapping, duration })
        : { cues: [], issues: [{ code: 'NO_DIALOGUE', message: '本任务没有台词，字幕按信息条目与音效编排', severity: 'note' }] };
      const infoCues = planInfoCues({ timeline, captions: job.input.captions ?? [] });
      const cues = [...scheduled.cues, ...infoCues].sort((left, right) => left.start - right.start);
      const srt = formatSrt(cues);
      let voiceTrack = null;
      if (lines.length) {
        voiceTrack = assembleVoice(lines, takes, duration, scheduled.cues.map(cue => cue.start)).audio;
        await writeFile(join(audioFolder, `${job.id}.wav`), voiceTrack);
      }

      const sound = planSound({ timeline, duration, library, designedSilence: designed.intervals,
        stepSeconds: job.input.soundDesign?.stepSeconds ?? DEFAULTS.stepSeconds });
      const inputs = [];
      if (voiceTrack) inputs.push({ path: `audio/${job.id}.wav`, volume: 1, offset: 0 });
      for (const layer of sound.layers) {
        const asset = library[layer.asset];
        if (!asset) throw new Error(`音效库缺少 ${layer.asset}`);
        inputs.push({ path: asset.path, volume: layer.volume, offset: layer.at });
      }
      if (job.input.soundDesign?.ambience !== false) {
        inputs.push({ path: library['ambience/platform-dusk'].path, volume: sound.ambience.volume, offset: 0,
          fade_in: sound.ambience.fadeIn, fade_out: sound.ambience.fadeOut });
      }
      if (inputs.length > 32) throw new Error(`混音层数 ${inputs.length} 超过视频服务的 32 层上限`);

      let mixPath = null;
      const silence = null;
      if (inputs.length) {
        mixPath = `audio/${job.id}-mix.wav`;
        await video(job.id, '/audio/mix', { inputs, output: mixPath, duration, sample_rate: 48000,
          normalize: true, target_lufs: -16, overwrite: true }, signal);
      }

      const coverage = dialogueCoverage({ lines, cues, takes, rate: takes[0]?.rate, captions: job.input.captions ?? [] });
      const thresholds = { nonDesignSilence: job.input.audioThresholds?.nonDesignSilence ?? DEFAULTS.nonDesignSilence };
      const audit = auditAudio({ mode: 'plan', lines, cues, takes, rate: takes[0]?.rate, timestamp: new Date().toISOString(),
        duration, silence, designedSilence: designed.intervals, coverage, issues: scheduled.issues, thresholds });
      const planReport = {
        schema: 'audio-plan/1', job: job.id, duration, fps: plan.fps, frames: plan.frames,
        anchors: timeline.events.map(anchor => ({ id: anchor.id, kind: anchor.kind, shot: anchor.shotId, frame: anchor.startFrame, time: anchor.start })),
        mapping: mapping.map((item, index) => ({ line: index, text: item.text, anchor: item.anchor?.id ?? null, source: item.source })),
        takes: takesReport, cues, infoCues, designedSilence: designed,
        mix: { path: mixPath, layers: inputs, library: Object.fromEntries(Object.entries(library).map(([id, entry]) =>
          [id, { path: entry.path, sha256: entry.sha256, source: entry.source, license: entry.license, duration: entry.duration }])) },
        keyTimes: keyTimes({ timeline, cues, library, sound }),
        issues: scheduled.issues, coverage, audit,
      };
      await save(job.id, 'audio-plan.json', planReport);
      await save(job.id, 'audio-audit.json', audit);
      await writeFile(join(subtitleFolder, `${job.id}.srt`), srt);
      await writeFile(pathFor(job.id, 'subtitles.srt'), srt);

      if (job.input.audioPolicy !== 'report' && audit.verdict === 'fail') {
        const failed = audit.checks.filter(check => check.status === 'fail').map(check => `${check.name}：${check.detail}`);
        throw new Error(`音频自检未通过（${failed.length} 项）：${failed.join('；')}`);
      }
      return { cues, audio: mixPath ?? (voiceTrack ? `audio/${job.id}.wav` : null),
        voiceTrack: voiceTrack ? `audio/${job.id}.wav` : null, subtitle: cues.length ? `subtitles/${job.id}.srt` : null,
        model: model || config.model || undefined, calls,
        cache: { hits: takesReport.filter(item => item.origin === 'cache').length, calls },
        mix: mixPath ? { path: mixPath, layers: inputs.length, library: keyTimes({ timeline, cues, library, sound }).library } : null,
        designedSilence: designed.intervals, audit: { verdict: audit.verdict, report: 'audio-audit.json', coverage, issues: scheduled.issues },
        anchors: timeline.events.map(anchor => ({ id: anchor.id, kind: anchor.kind, frame: anchor.startFrame, time: anchor.start })) };
    },
    async compose(job, signal) {
      const plan = job.stages.compile.result;
      const render = job.stages.render.result;
      const voice = job.stages.voice.result;
      if (plan.frames !== render.frames) throw new Error(`渲染输出 ${render.frames} 帧，预期 ${plan.frames} 帧`);
      const output = `videos/${job.id}.mp4`;
      const portrait = job.input.outputLayout === 'portrait';
      const audio = voice.mix?.path ?? voice.audio;
      const rough = portrait || voice.subtitle ? `videos/${job.id}-native.mp4` : output;
      // plan 模式交付 1080p：源帧由视频服务整数 ×6 最近邻放大，不做插值模糊。
      const { width, height } = job.input.mode === 'plan'
        ? { width: 1920, height: 1080 }
        : plan.canvas;
      await video(job.id, '/video/encode', { frames_dir: render.directory, pattern: 'frame*.png', input_fps: plan.fps,
        frame_count: plan.frames, output: rough, canvas: { width, height, fps: plan.fps },
        ...(audio ? { audio: { path: audio } } : {}), overwrite: true }, signal);
      const input = portrait ? (await (await request(`${urls.portrait}/portrait/${job.id}`, {
        method: 'POST', headers: { 'x-studio-key': key }, timeout: 510000, signal })).json()).output : rough;
      if (voice.subtitle) await video(job.id, '/subtitle/burn', { video: input, subtitle: voice.subtitle, output,
        style: { font_name: 'Noto Sans CJK SC', font_size: portrait ? 22 : Math.max(20, Math.round(height / 1080 * 48)),
          margin_v: portrait ? 42 : Math.max(18, Math.round(height / 1080 * 48)) }, overwrite: true }, signal);
      else if (input !== output) await copyFile(join(runtime, 'video', input), join(runtime, 'video', output));

      let report = null;
      let verdict = 'skipped';
      if (audio) {
        const duration = plan.frames / plan.fps;
        const measured = await video(job.id, '/analysis/audio', { input: output, output_dir: `analysis/${job.id}-final`,
          overwrite: true, silence_db: DEFAULTS.silenceDb, min_silence_seconds: 0.4 }, signal, 'analysis-audio-film.receipt.json');
        const silence = measured.result?.silence?.intervals ?? [];
        const designed = voice.designedSilence ?? [];
        const over = classifySilence(silence, designed).unexpected
          .filter(item => item.duration >= (job.input.audioThresholds?.nonDesignSilence ?? DEFAULTS.nonDesignSilence));
        verdict = over.length ? 'fail' : 'pass';
        report = { schema: 'audio-film-audit/1', output, duration, silence, designedSilence: designed,
          nonDesign: over, threshold: job.input.audioThresholds?.nonDesignSilence ?? DEFAULTS.nonDesignSilence,
          verdict, at: new Date().toISOString() };
        await save(job.id, 'audio-film-audit.json', report);
        if (job.input.audioPolicy !== 'report' && verdict === 'fail') {
          throw new Error(`成片仍有 ${over.length} 段非设计静音（最长 ${Math.max(...over.map(item => item.duration))} 秒）：${over.map(item => `${item.start}–${item.end}s`).join('，')}`);
        }
      }
      return { output, audio: { mix: audio ?? null, verdict, report: report ? 'audio-film-audit.json' : null, subtitle: voice.subtitle ?? null } };
    },
    async quality(job, signal) {
      // 生产终审（D/D-07/QA-01）：L1 技术门 + 字幕/锚点对齐 + 语义评审；无多模态模型时记录受阻，不伪造通过。
      // 任一环节不可用都 fail-closed：L1 缺失直接失败，语义缺失记 blocked，最终仍需人工终审。
      const videoReviewer = lookup(job, 'video_reviewer');
      const reviewer = lookup(job, 'reviewer');
      const selectedModel = videoReviewer?.url ? videoReviewer : (reviewer?.url ? reviewer : null);
      const reviewModel = selectedModel ? {
        ...selectedModel,
        ...(selectedModel.capabilities ? {
          capabilities: {
            ...selectedModel.capabilities,
            ...(selectedModel.capabilities.imageInput === undefined && selectedModel.capabilities.image !== undefined
              ? { imageInput: selectedModel.capabilities.image }
              : {}),
          },
        } : {}),
      } : null;
      const reviewRequest = buildReviewRequest(job, {
        runtimeDir: runtime,
        outDir: join(runtime, 'jobs', job.id, 'review'),
        mirrorDir: join(runtime, 'jobs', job.id),
        model: reviewModel,
      });
      const review = await runReview(reviewRequest, runtime, signal);
      const report = review.report;
      if (report.hard_fail?.failed) {
        const list = report.hard_fail.items
          .map(item => `${item.basis}@${item.location?.time_start_ms ?? item.location?.frame_start ?? '-'}`)
          .join('；');
        const blocked = new Error(`成片终审命中硬失败（${list}）。报告已保留：quality-review.json / review-evidence.json`);
        // 失败也要把终审结论带回任务记录，工作台才能在失败态显示拦截项（QA-01/UI-04）。
        blocked.review = {
          status: 'fail', technical_pass: report.verdict?.technical_pass === true,
          verdict: report.verdict?.result ?? null, gate_decision: report.verdict?.gate_decision ?? null,
          semantic: report.layers?.semantic?.status ?? null,
          blocking: report.hard_fail.items.map(item => item.basis),
          report: 'quality-review.json', evidence: 'review-evidence.json', l1: 'review-l1.json',
          aesthetic_weighted: report.aesthetic_weighted ?? null,
        };
        throw blocked;
      }
      return {
        report: 'quality-review.json',
        evidence: 'review-evidence.json',
        l1: 'review-l1.json',
        verdict: report.verdict.result,
        technicalPass: report.verdict.technical_pass,
        finalStatus: report.verdict.final_state,
        gateDecision: report.verdict.gate_decision,
        blocking: (report.hard_fail?.items ?? []).map(item => item.basis),
        semantic: report.layers?.semantic?.status ?? null,
        aestheticWeighted: report.aesthetic_weighted ?? null,
      };
    },
  };
}

