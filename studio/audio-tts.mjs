/**
 * TTS 生产客户端（单句粒度）：角色音色解析、内容哈希缓存、单句重试、真实时长记录。
 *
 * 只对接现有 CosyVoice/TTS 服务契约（POST /speech：text/instruction/speed/reference，
 * 返回单声道 PCM16 WAV），不新建第二套 TTS。TTS 不可用时明确抛错，不静默降级为静音。
 * 所有纯函数可单测；网络传输可注入（宿主直连或经容器代理）。
 */

import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export const TTS_DEFAULTS = {
  retries: 1,          // 单句失败后的重试次数（单句重试，不整批作废）
  timeoutMs: 300000,
  minSpeed: 0.7,
  maxSpeed: 1.4,       // 与 TTS 服务 /speech 的 speed 参数区间一致
};

export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * 解析角色音色。同一 speaker 全片返回同一配置（跨镜头音色一致）；
 * 未登记的角色回落 defaultVoice 并在结果里标明，避免静音色漂移。
 * @param {object} args
 * @param {Record<string, {instruction?:string, speed?:number, referenceHash?:string}>|null} args.voiceMap
 * @param {{instruction?:string, speed?:number}} [args.defaultVoice]
 * @returns {{speaker:string|null, instruction:string, speed:number, registered:boolean}}
 */
export function resolveVoice({ voiceMap = null, defaultVoice = null, speaker = null }) {
  const base = { instruction: '请以自然的普通话叙述。', speed: 1 };
  const registered = Boolean(voiceMap && speaker != null && voiceMap[speaker]);
  const config = registered ? voiceMap[speaker] : (voiceMap && speaker != null ? defaultVoice : defaultVoice) ?? {};
  const preset = config?.presetId ? VOICE_PRESETS.find(item => item.id === config.presetId) : null;
  const speed = Number(config?.speed ?? preset?.defaultSpeed ?? base.speed);
  if (!Number.isFinite(speed) || speed < TTS_DEFAULTS.minSpeed || speed > TTS_DEFAULTS.maxSpeed) {
    throw new Error(`角色「${speaker ?? '默认'}」的语速 ${config?.speed} 无效（${TTS_DEFAULTS.minSpeed}–${TTS_DEFAULTS.maxSpeed}）`);
  }
  return {
    speaker,
    instruction: String(config?.instruction || preset?.instruction || base.instruction),
    speed: Number(speed.toFixed(3)),
    registered,
    ...(config?.voiceSampleId ? { voiceSampleId: String(config.voiceSampleId) } : {}),
  };
}

/** 缓存键：文本 + 音色指令 + 语速 + 参考音频。任一变化都重新合成，保证音色一致性可复算。 */
export function ttsCacheKey({ text, instruction, speed, model, referenceHash = '' }) {
  return sha256(JSON.stringify({ text, instruction, speed, model: model ?? null, referenceHash })).slice(0, 32);
}

/** 校验并解析单声道 PCM16 WAV，返回 {samples, rate, duration}。与 pipeline 的 wav() 同一契约。 */
export function parseMonoPcmWav(buffer) {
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
  const rate = format.readUInt32LE(4);
  return { samples, rate, duration: Number((samples.length / 2 / rate).toFixed(3)) };
}

/**
 * 合成一句台词：缓存命中直接返回；未命中调用 TTS，失败按句重试。
 * 返回真实时长（来自 WAV 样本数，绝不按字数估算）。
 *
 * @param {object} args
 * @param {(url:string, init:object)=>Promise<Response>} [args.fetchImpl] 可注入传输（宿主直连/容器代理/测试替身）
 * @param {string} [args.referenceHash] 参考音频哈希（仅参与缓存键）
 * @returns {Promise<{buffer:Buffer, samples:Buffer, rate:number, duration:number, sha256:string,
 *                     fromCache:boolean, attempts:number, cacheKey:string, model:string|null}>}
 */
export async function synthesizeLine({
  url, text, instruction, speed = 1, model = null, reference = null, referenceHash = '',
  cacheDir = null, retries = TTS_DEFAULTS.retries, timeoutMs = TTS_DEFAULTS.timeoutMs,
  signal = null, fetchImpl = null,
}) {
  if (!url) throw new Error('TTS 服务地址为空：请在任务配置或 STUDIO_TTS 中提供可用配音服务');
  const doFetch = fetchImpl ?? ((target, init) => fetch(target, init));
  const key = ttsCacheKey({ text, instruction, speed, model, referenceHash });
  if (cacheDir) {
    await mkdir(cacheDir, { recursive: true });
    const cached = await readFile(join(cacheDir, `${key}.wav`)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (cached) {
      const parsed = parseMonoPcmWav(cached);
      return { buffer: cached, ...parsed, sha256: sha256(cached), fromCache: true, attempts: 0, cacheKey: key, model: null };
    }
  }
  let lastError = null;
  for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
    try {
      const requestSignal = signal ?? (Number.isFinite(timeoutMs) && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined);
      const response = await doFetch(`${String(url).replace(/\/+$/, '')}/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text, instruction, speed,
          ...(reference ? { reference: Buffer.isBuffer(reference) ? reference.toString('base64') : String(reference) } : {}),
          ...(model ? { model } : {}),
        }),
        signal: requestSignal,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`TTS /speech HTTP ${response.status}：${detail.slice(0, 300)}`);
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      const parsed = parseMonoPcmWav(buffer);
      if (parsed.duration <= 0) throw new Error('TTS 返回空音频');
      if (cacheDir) await writeFile(join(cacheDir, `${key}.wav`), buffer);
      return { buffer, ...parsed, sha256: sha256(buffer), fromCache: false, attempts: attempt,
        cacheKey: key, model: response.headers.get('x-tts-model') ?? null };
    } catch (error) {
      lastError = error;
      if (signal?.aborted) break;
    }
  }
  throw new Error(`第「${text.slice(0, 20)}…」句配音失败（已重试 ${retries} 次，TTS 不可用或返回无效）：${lastError?.message ?? lastError}`);
}

/**
 * 批量合成：逐句调用，逐句记录（文件名、来源、真实时长、音色）。
 * designed_pause 位置传 null take，直接产出占位记录。
 */
export async function synthesizeAll({ entries, url, voiceMap, defaultVoice, model = null, referenceResolver = null,
  cacheDir = null, retries = TTS_DEFAULTS.retries, signal = null, fetchImpl = null, existing = null }) {
  const takes = [];
  const report = [];
  let model_ = model;
  for (const entry of entries) {
    if (entry.kind === 'designed_pause') {
      takes.push(null);
      report.push({ line: entry.index, kind: entry.kind, origin: 'designed_pause', duration: null, file: null });
      continue;
    }
    const voice = resolveVoice({ voiceMap, defaultVoice, speaker: entry.speaker });
    // 行级语速覆盖优先（单句微调），其次角色配置；都在 TTS 服务允许区间内。
    const speed = entry.speed != null && Number.isFinite(Number(entry.speed)) ? Number(entry.speed) : voice.speed;
    const reference = referenceResolver ? await referenceResolver(entry, voice) : null;
    const referenceHash = reference ? sha256(reference) : '';
    // 返工复用：existing 提供 {text, instruction, speed, sha256} 时，且内容一致，沿用原文件由调用方提供 buffer。
    const previous = existing?.[entry.index] ?? null;
    const reusable = previous && previous.text === entry.text && previous.instruction === voice.instruction &&
      previous.speed === speed && previous.sha256;
    let result;
    if (reusable && previous.buffer) {
      const parsed = parseMonoPcmWav(previous.buffer);
      result = { buffer: previous.buffer, ...parsed, sha256: previous.sha256, fromCache: true, attempts: 0, cacheKey: null, model: previous.model ?? null };
    } else {
      result = await synthesizeLine({ url, text: entry.text, instruction: voice.instruction, speed,
        model, reference, referenceHash, cacheDir, retries, signal, fetchImpl });
    }
    model_ ||= result.model;
    takes.push({ rate: result.rate, samples: result.samples });
    report.push({
      line: entry.index, kind: entry.kind, speaker: entry.speaker ?? null,
      voice: { instruction: voice.instruction, speed, registered: voice.registered },
      file: `voice-${entry.index + 1}.wav`, sha256: result.sha256, rate: result.rate,
      duration: result.duration, origin: result.fromCache ? (previous ? 'reused' : 'cache') : 'generated',
      attempts: result.attempts, model: result.model, cacheKey: result.cacheKey,
      buffer: result.buffer,
    });
  }
  return { takes, report, model: model_ };
}

export const VOICE_PRESETS = [
  { id: 'narrator_calm', label: '沉稳旁白（男）', instruction: '请用温和、克制的成年男声，语速偏慢，句间留半拍。', defaultSpeed: 0.95 },
  { id: 'narrator_warm', label: '温和旁白（女）', instruction: '请用温暖、细腻的成年女声，清晰自然地讲述。', defaultSpeed: 1.0 },
  { id: 'dialogue_young_male', label: '青年男声', instruction: '请用自然、诚恳的青年男声说话。', defaultSpeed: 1.0 },
  { id: 'dialogue_young_female', label: '青年女声', instruction: '请用清亮、柔和的青年女声说话。', defaultSpeed: 1.0 },
  { id: 'dialogue_elder_female', label: '长辈女声', instruction: '请用慈祥、略带沧桑的老年女声说话，语速舒缓。', defaultSpeed: 0.9 },
];

export function getSupportedVoiceCapabilities() {
  return {
    engine: 'cosyvoice',
    endpoint: 'POST /speech',
    speedRange: { min: TTS_DEFAULTS.minSpeed, max: TTS_DEFAULTS.maxSpeed, step: 0.05 },
    supportsInstruction: true,
    supportsReferenceAudio: true,
    perCharacterConsistent: true,
    presets: VOICE_PRESETS,
  };
}
