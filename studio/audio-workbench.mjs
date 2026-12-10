/**
 * 工作台音频数据接口（只读汇总）。
 *
 * 从任务目录的 audio-plan.json / audio-audit.json / 时间轴计划中提取工作台需要的八类数据：
 * 台词列表、角色音色、配音状态、字幕时间段、音频预览、音轨配置、同步错误、最终视频产物。
 * 本模块不做任何写操作、不依赖 server.mjs；集成负责人可把它挂到任意只读端点。
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const WORKBENCH_AUDIO_SCHEMA = 'workbench-audio/1';

export async function readJobJson(jobDir, name) {
  try {
    return JSON.parse(await readFile(join(jobDir, name), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * 汇总一个任务的音频/字幕/混音状态。
 * @param {string} jobDir 任务目录（含 audio-plan.json）
 * @param {object} [plan] 可选：已读入的 audio-plan.json（避免重复读盘）
 * @returns {object|null} workbench-audio/1 汇总；没有音频计划时返回 null
 */
export async function workbenchAudioSummary(jobDir, plan = null) {
  const audioPlan = plan ?? await readJobJson(jobDir, 'audio-plan.json');
  if (!audioPlan) return null;
  const audit = audioPlan.audit ?? await readJobJson(jobDir, 'audio-audit.json');
  const takes = audioPlan.takes ?? [];
  const cues = audioPlan.cues ?? [];
  const subtitle = audioPlan.subtitle ?? null;
  const lines = (audioPlan.lines ?? []).map((entry, index) => {
    const take = takes.find(item => item.line === index) ?? null;
    const lineCues = cues.filter(cue => cue.line === index);
    return {
      index,
      text: entry.text ?? null,
      kind: entry.kind ?? 'dialogue',
      speaker: entry.speaker ?? null,
      required: entry.required !== false,
      status: entry.kind === 'designed_pause' ? 'designed_pause'
        : take ? (take.origin === 'cache' ? 'cached' : take.origin === 'reused' ? 'reused' : 'generated') : 'missing',
      duration: take?.duration ?? null,
      start: lineCues[0]?.start ?? null,
      end: lineCues.at(-1)?.end ?? null,
      driftMs: lineCues[0]?.driftMs ?? null,
      files: take?.file ? [take.file] : [],
    };
  });

  // 角色音色：同一角色全片一份配置，来自配音记录。
  const characters = new Map();
  for (const item of takes) {
    if (!item?.speaker) continue;
    if (!characters.has(item.speaker)) {
      characters.set(item.speaker, {
        speaker: item.speaker,
        instruction: item.voice?.instruction ?? null,
        speed: item.voice?.speed ?? null,
        registered: item.voice?.registered ?? false,
        lineCount: 0,
      });
    }
    characters.get(item.speaker).lineCount += 1;
  }

  // 字幕时间段：按烧录粒度（parts）或 cue 粒度给出。
  const subtitleIntervals = (subtitle?.parts ?? cues).map(part => ({
    start: part.start, end: part.end, text: part.text,
    line: part.line ?? null, kind: part.kind ?? null,
  }));

  // 音轨配置与同步错误。
  const mix = audioPlan.mix ?? {};
  const layers = mix.layers ?? [];
  const trackKind = layer => {
    const path = String(layer?.path ?? '');
    if (path.includes('-mix.wav')) return null;
    if (path.endsWith('.wav') && path.includes('voice')) return 'voice';
    if (path.includes('bgm')) return 'bgm';
    if (path.includes('ambience')) return 'ambience';
    if (path.includes('sfx')) return 'sfx';
    return 'voice';
  };
  const syncErrors = [
    ...(audioPlan.issues ?? []).filter(issue => issue.severity === 'fail' || issue.code === 'SYNC_DRIFT' || issue.code === 'TIMELINE_OVERFLOW'),
    ...(audioPlan.overflows ?? []).map(item => ({ code: 'TIMELINE_OVERFLOW', line: item.line, severity: 'fail',
      message: `${item.positionDetail}：实际 ${item.actualDuration}s / 可用 ${item.available}s；推荐：${item.recommendations.join('；')}` })),
  ];

  return {
    schema: WORKBENCH_AUDIO_SCHEMA,
    job: audioPlan.job ?? null,
    duration: audioPlan.duration ?? null,
    fps: audioPlan.fps ?? null,
    subtitlePolicy: audioPlan.subtitlePolicy ?? subtitle?.policy ?? 'full',
    lines,
    characters: [...characters.values()],
    voiceModel: audioPlan.voiceModel ?? takes.find(item => item.model)?.model ?? null,
    ttsCalls: takes.filter(item => item.origin === 'generated').length,
    cacheHits: takes.filter(item => item.origin === 'cache' || item.origin === 'reused').length,
    subtitleIntervals,
    designedSilence: audioPlan.designedSilence?.intervals ?? audioPlan.designedSilence ?? [],
    tracks: {
      voice: layers.find(layer => trackKind(layer) === 'voice') ?? null,
      bgm: layers.find(layer => trackKind(layer) === 'bgm') ?? null,
      ambience: layers.find(layer => trackKind(layer) === 'ambience') ?? null,
      sfx: layers.filter(layer => trackKind(layer) === 'sfx'),
    },
    preview: {
      mix: mix.path ?? audioPlan.audio ?? null,
      voiceTrack: audioPlan.voiceTrack ?? null,
      perLine: takes.filter(item => item.file).map(item => ({ line: item.line, file: item.file })),
      subtitleFile: audioPlan.subtitleFile ?? null,
    },
    syncErrors,
    audit: audit ? { verdict: audit.verdict, checks: (audit.checks ?? []).map(check => ({ name: check.name, status: check.status })) } : null,
    finalVideo: audioPlan.output ?? null,
  };
}
