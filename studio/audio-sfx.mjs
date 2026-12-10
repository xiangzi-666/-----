import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// 轻量音效与环境底噪全部由本文件按固定参数合成，属项目原创资产。
// 合成是确定性的：同一 seed 与同一参数得到同一 WAV 和同一 sha256，便于在证据里核对。
export const RATE = 48000;
export const LICENSE = '项目原创（studio/audio-sfx.mjs 合成，自有版权，可用于本项目成片）';
export const SOURCE = 'synthetic:studio/audio-sfx.mjs@1';

const SEED = 0x5eed1234;

export function noise(seed = SEED) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

function envelope(t, attack, decay) {
  if (t < attack) return attack > 0 ? t / attack : 1;
  return Math.exp(-(t - attack) / Math.max(decay, 1e-6));
}

function peak(samples) {
  let value = 0;
  for (const sample of samples) value = Math.max(value, Math.abs(sample));
  return value || 1;
}

function scale(samples, target) {
  const factor = target / peak(samples);
  for (let index = 0; index < samples.length; index += 1) samples[index] *= factor;
  return samples;
}

function seconds(duration) { return new Float32Array(Math.max(1, Math.round(duration * RATE))); }

/** 按键：极短的点击瞬态 + 低频落座，像机械按钮被按到底。 */
export function press() {
  const samples = seconds(0.22);
  const random = noise(SEED + 7);
  for (let index = 0; index < samples.length; index += 1) {
    const t = index / RATE;
    const click = random() * envelope(t, 0.002, 0.010) * 0.7;
    const body = Math.sin(2 * Math.PI * 640 * t) * envelope(t, 0.001, 0.028) * 0.35;
    const thud = Math.sin(2 * Math.PI * 128 * t) * envelope(t, 0.004, 0.045) * 0.5;
    samples[index] = click + body + thud;
  }
  return scale(samples, 0.5);
}

/** 指示灯亮起：两声上行提示音，尾音留 1 秒便于混音时听清。 */
export function signal() {
  const samples = seconds(1.10);
  const random = noise(SEED + 11);
  for (let index = 0; index < samples.length; index += 1) {
    const t = index / RATE;
    const low = Math.sin(2 * Math.PI * 880 * t) * envelope(t, 0.06, 0.42) * 0.55;
    const high = t > 0.10 ? Math.sin(2 * Math.PI * 1320 * (t - 0.10)) * envelope(t - 0.10, 0.05, 0.34) * 0.35 : 0;
    const tick = random() * envelope(t, 0.001, 0.006) * 0.15;
    samples[index] = low + high + tick;
  }
  return scale(samples, 0.45);
}

/** 脚步：低频触地 + 轻微摩擦噪声。 */
export function step() {
  const samples = seconds(0.26);
  const random = noise(SEED + 13);
  let filtered = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const t = index / RATE;
    filtered += 0.18 * (random() - filtered);
    const thud = Math.sin(2 * Math.PI * 96 * t) * envelope(t, 0.006, 0.055) * 0.6;
    const scuff = filtered * envelope(t, 0.004, 0.05) * 0.5;
    samples[index] = thud + scuff;
  }
  return scale(samples, 0.35);
}

/**
 * 环境底噪：低通噪声 + 55Hz 低频 + 慢速起伏，按设计留白切出真实静音段。
 * gaps 内（及两侧 0.12s）线性归零，避免混音边界出现台阶声。
 */
export function ambience(duration, gaps = [], seed = SEED + 17) {
  const samples = seconds(duration);
  const random = noise(seed);
  let slow = 0;
  let hum = 0;
  const ramp = 0.12;
  for (let index = 0; index < samples.length; index += 1) {
    const t = index / RATE;
    slow += 0.012 * (random() - slow);
    hum += 0.004 * (random() - hum);
    const lfo = 0.72 + 0.28 * Math.sin(2 * Math.PI * 0.11 * t + 0.6);
    const value = (slow * 0.9 + Math.sin(2 * Math.PI * 55 * t) * 0.16 + hum * 0.5) * lfo;
    let gain = 1;
    for (const gap of gaps) {
      if (t <= gap.start - ramp || t >= gap.end + ramp) continue;
      if (t < gap.start) gain = Math.min(gain, (gap.start - t) / ramp);
      else if (t > gap.end) gain = Math.min(gain, (t - gap.end) / ramp);
      else gain = 0;
    }
    samples[index] = value * gain;
  }
  return scale(samples, 0.12);
}

/**
 * 音乐床（原创合成）：慢速分解和弦（C-G-Am-F），正弦+轻泛音，按片长生成。
 * gaps 内线性归零（与 ambience 相同的 0.12s 缓坡），人声轨保持独立音量不被压过。
 */
export function musicBed(duration, gaps = [], seed = SEED + 29) {
  const samples = seconds(duration);
  const random = noise(seed);
  // C3 大调进行：C (C3 E3 G3) → G (G2 B2 D3) → Am (A2 C3 E3) → F (F2 A2 C3)，每和弦 4s。
  const chords = [
    [130.81, 164.81, 196.00],
    [98.00, 123.47, 146.83],
    [110.00, 130.81, 164.81],
    [87.31, 110.00, 130.81],
  ];
  const chordLength = 4;
  const ramp = 0.12;
  for (let index = 0; index < samples.length; index += 1) {
    const t = index / RATE;
    const chord = chords[Math.floor(t / chordLength) % chords.length];
    const beat = (t % chordLength) / chordLength;
    let value = 0;
    for (const [frequency, weight] of chord.map((f, i) => [f, [1, 0.8, 0.65][i]])) {
      // 分解琶音：每个音在和弦内错峰起音，柔和的攻击-衰减。
      const notePhase = (beat * 3 + chord.indexOf(frequency) * 0.33) % 1;
      const attack = Math.min(1, notePhase / 0.08);
      const decay = Math.exp(-notePhase * 2.2);
      value += Math.sin(2 * Math.PI * frequency * t) * attack * decay * weight * 0.5;
    }
    // 轻微随机呼吸感，避免机械感。
    value += random() * 0.004;
    let gain = 1;
    for (const gap of gaps) {
      if (t <= gap.start - ramp || t >= gap.end + ramp) continue;
      if (t < gap.start) gain = Math.min(gain, (gap.start - t) / ramp);
      else if (t > gap.end) gain = Math.min(gain, (t - gap.end) / ramp);
      else gain = 0;
    }
    samples[index] = value * gain;
  }
  return scale(samples, 0.10);
}

export function wav(samples, rate = RATE) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + samples.length * 2, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(samples.length * 2, 40);
  const pcm = Buffer.alloc(samples.length * 2);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index]));
    pcm.writeInt16LE(Math.round(value * 32767), index * 2);
  }
  return Buffer.concat([header, pcm]);
}

export const KINDS = {
  'sfx/button-press@1': { file: 'button-press@1.wav', make: press, purpose: '按键接触' },
  'sfx/signal-on@1': { file: 'signal-on@1.wav', make: signal, purpose: '指示灯亮起' },
  'sfx/step@1': { file: 'step@1.wav', make: step, purpose: '角色迈步' },
};

export const hash = buffer => createHash('sha256').update(buffer).digest('hex');

/**
 * 生成/校验音效库并返回清单。文件写到 video 数据根下的 audio/sfx，随任务运行目录保存，不进代码仓库。
 * @param {{directory: string, duration: number, gaps?: Array<{start:number,end:number}>}} options
 */
export async function ensureAudioAssets({ directory, duration, gaps = [] }) {
  const folder = join(directory, 'audio', 'sfx');
  await mkdir(folder, { recursive: true });
  const entries = {};
  for (const [id, spec] of Object.entries(KINDS)) {
    const samples = spec.make();
    const buffer = wav(samples);
    const path = `audio/sfx/${spec.file}`;
    const existing = await readFile(join(directory, path)).then(data => hash(data), () => null);
    if (existing !== hash(buffer)) await writeFile(join(folder, spec.file), buffer);
    entries[id] = { id, path, sha256: hash(buffer), rate: RATE, channels: 1,
      duration: Number((samples.length / RATE).toFixed(3)), source: SOURCE, license: LICENSE, purpose: spec.purpose };
  }
  const bedSamples = ambience(duration, gaps);
  const bedName = `ambience-${duration.toFixed(2)}-${gaps.map(gap => `${gap.start.toFixed(2)}_${gap.end.toFixed(2)}`).join('_') || 'solid'}.wav`;
  const bedBuffer = wav(bedSamples);
  const bedPath = `audio/sfx/${bedName}`;
  const existingBed = await readFile(join(directory, bedPath)).then(data => hash(data), () => null);
  if (existingBed !== hash(bedBuffer)) await writeFile(join(folder, bedName), bedBuffer);
  entries['ambience/platform-dusk'] = { id: 'ambience/platform-dusk', path: bedPath, sha256: hash(bedBuffer),
    rate: RATE, channels: 1, duration: Number((bedSamples.length / RATE).toFixed(3)),
    source: `${SOURCE}#ambience`, license: LICENSE, purpose: '黄昏检修平台环境底噪（原创合成）',
    designSilence: gaps };
  const bgmSamples = musicBed(duration, gaps);
  const bgmName = `bgm-${duration.toFixed(2)}-${gaps.map(gap => `${gap.start.toFixed(2)}_${gap.end.toFixed(2)}`).join('_') || 'solid'}.wav`;
  const bgmBuffer = wav(bgmSamples);
  const bgmPath = `audio/sfx/${bgmName}`;
  const existingBgm = await readFile(join(directory, bgmPath)).then(data => hash(data), () => null);
  if (existingBgm !== hash(bgmBuffer)) await writeFile(join(folder, bgmName), bgmBuffer);
  entries['bgm/letter-winter'] = { id: 'bgm/letter-winter', path: bgmPath, sha256: hash(bgmBuffer),
    rate: RATE, channels: 1, duration: Number((bgmSamples.length / RATE).toFixed(3)),
    source: `${SOURCE}#bgm`, license: LICENSE, purpose: '冬季信件音乐床（原创合成，C-G-Am-F 慢琶音）',
    designSilence: gaps };
  const index = { schema: 'audio-index/1', generator: SOURCE, seed: SEED, rate: RATE, entries };
  await writeFile(join(directory, 'audio', 'audio-index.json'), JSON.stringify(index, null, 2));
  return entries;
}


const ALLOWED_LOCAL_EXT = new Set(['.wav', '.mp3', '.ogg', '.flac', '.m4a']);

/**
 * 列出本地合法音频资源（内置原创合成 + <directory>/audio/library 下的本地合法音频）。
 */
export async function listLocalAudioLibrary(directory) {
  const items = [
    ...Object.entries(KINDS).map(([id, spec]) => ({
      id, kind: 'sfx', path: `audio/sfx/${spec.file}`, source: SOURCE, license: LICENSE, purpose: spec.purpose, builtin: true,
    })),
    { id: 'ambience/platform-dusk', kind: 'ambience', path: 'audio/sfx/ambience.wav', source: `${SOURCE}#ambience`, license: LICENSE, purpose: '黄昏检修平台环境底噪（原创合成）', builtin: true },
    { id: 'bgm/letter-winter', kind: 'bgm', path: 'audio/sfx/bgm.wav', source: `${SOURCE}#bgm`, license: LICENSE, purpose: '冬季信件音乐床（原创合成，C-G-Am-F 慢琶音）', builtin: true },
  ];
  const libDir = join(directory, 'audio', 'library');
  try {
    const entries = await readdir(libDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const dot = entry.name.lastIndexOf('.');
      const ext = dot >= 0 ? entry.name.slice(dot).toLowerCase() : '';
      if (!ALLOWED_LOCAL_EXT.has(ext)) continue;
      const relPath = `audio/library/${entry.name}`;
      const info = await stat(join(libDir, entry.name));
      items.push({
        id: `local/${entry.name}`,
        kind: entry.name.toLowerCase().includes('bgm') ? 'bgm' : entry.name.toLowerCase().includes('amb') ? 'ambience' : 'sfx',
        path: relPath,
        bytes: info.size,
        source: 'local-library',
        license: '用户本地合法音频资源',
        purpose: entry.name,
        builtin: false,
      });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return items;
}

/**
 * 解析并校验本地合法音频资源（禁止路径穿越）。
 */
export async function resolveLocalAudioAsset(directory, ref, library = {}) {
  if (!ref) return null;
  if (library[ref]) return library[ref];
  const text = String(ref).trim().replace(/\\/g, '/');
  if (text.includes('..') || text.startsWith('/')) {
    throw new Error(`非法音频资源路径「${ref}」：禁止越出本地音频目录`);
  }
  const normalized = text.startsWith('local/') ? `audio/library/${text.slice(6)}`
    : text.startsWith('audio/library/') ? text
    : `audio/library/${text}`;
  const dot = normalized.lastIndexOf('.');
  const ext = dot >= 0 ? normalized.slice(dot).toLowerCase() : '';
  if (!ALLOWED_LOCAL_EXT.has(ext)) {
    throw new Error(`音频资源「${ref}」格式不受支持，仅允许 ${[...ALLOWED_LOCAL_EXT].join('/')}`);
  }
  const abs = join(directory, normalized);
  const info = await stat(abs).catch(() => null);
  if (!info || !info.isFile()) {
    throw new Error(`本地音频资源不存在：${normalized}`);
  }
  return {
    id: ref,
    path: normalized,
    source: 'local-library',
    license: '用户本地合法音频资源',
    bytes: info.size,
  };
}

/**
 * 人声优先混音音量计算：有人声时自动压低 BGM 与环境音上限，保证人声清晰度。
 */
export function voiceFirstMixConfig(soundDesign = {}, hasVoice = true) {
  const voiceFirst = soundDesign?.voiceFirst !== false;
  const voiceVolume = Number.isFinite(Number(soundDesign?.voiceVolume)) ? Number(soundDesign.voiceVolume) : 1.0;
  let bgmVolume = Number.isFinite(Number(soundDesign?.bgmVolume)) ? Number(soundDesign.bgmVolume) : (voiceFirst && hasVoice ? 0.4 : 0.6);
  let ambienceVolume = Number.isFinite(Number(soundDesign?.ambienceVolume)) ? Number(soundDesign.ambienceVolume) : (voiceFirst && hasVoice ? 0.28 : 0.45);
  const sfxVolume = Number.isFinite(Number(soundDesign?.sfxVolume)) ? Number(soundDesign.sfxVolume) : 0.85;
  if (voiceFirst && hasVoice) {
    bgmVolume = Math.min(bgmVolume, Math.max(0.15, voiceVolume * 0.45));
    ambienceVolume = Math.min(ambienceVolume, Math.max(0.1, voiceVolume * 0.35));
  }
  return {
    voiceFirst,
    voiceVolume: Number(voiceVolume.toFixed(3)),
    bgmVolume: Number(bgmVolume.toFixed(3)),
    ambienceVolume: Number(ambienceVolume.toFixed(3)),
    sfxVolume: Number(sfxVolume.toFixed(3)),
  };
}
