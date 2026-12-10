/**
 * 配音、字幕与音效的时间编排模块（audio-plan/1）。
 *
 * 设计原则：
 * 1. 时间锚点只来自已确认的方案：镜头边界（timeline[].start/end 帧）和关键事件帧（interactions / set_state / move）。
 *    台词与字幕的起点按锚点计算，再用真实 WAV 长度决定终点，避免"旁白先于画面动作"。
 * 2. 字幕文本只允许等于台词本身（或显式登记的信息条目），不允许改字、合并或截断。
 * 3. 留白分两类：设计要求（需写明理由与区间）和意外静音（按阈值判失败）。
 * 4. 本模块不生成音频文件，也不调用服务，全部是纯函数，便于单测和复算。
 */

export const SCHEMA = 'audio-plan/1';

export const DEFAULTS = {
  fps: 30,
  minGap: 0.2,          // 两句台词之间至少留 0.2s，与 assembleVoice 的固定间隔一致
  maxLead: 0.6,         // 台词最多提前锚点 0.6s，超过即判"旁白早于动作"
  lead: { press: 0.35, signal: 0.3, contact: 0.35, state: 0.25, move: -0.05 },
  nonDesignSilence: 1.5, // 非设计静音上限（秒），低于评审系统 RULE-SILENCE 的 2s 触发线
  silenceDb: -45,
  coverage: 0.999,
  stepSeconds: 0.55,
  maxSfx: 28,
};

const KEYWORDS = {
  press: ['按', '按下', '按动', '按钮', '触碰', '接触', '按到'],
  signal: ['亮', '亮了', '亮起', '点亮', '信号', '灯', '指示'],
  contact: ['碰', '触', '接触'],
  move: ['走', '走到', '迈步', '移动', '退', '后退', '转身', '离开', '回到', '靠近', '上前'],
  state: ['停', '站', '稳定', '确认', '观察', '等'],
  idle: ['停', '站', '稳定', '确认', '观察', '等'],
};

function classify(event) {
  if (event.type === 'interact') {
    const probe = `${event.point ?? ''} ${event.kind ?? ''}`.toLowerCase();
    return /press|push|tap|touch/.test(probe) ? 'press' : 'contact';
  }
  if (event.type === 'set_state') {
    const values = Object.values(event.state ?? {}).map(value => String(value).toLowerCase());
    if (values.some(value => ['on', 'lit', 'bright', 'true', '1', '亮'].includes(value))) return 'signal';
    return 'state';
  }
  if (event.type === 'move') return 'move';
  return event.type ?? 'event';
}

export function describe(anchor) {
  const text = `${anchor.subject ?? ''} ${anchor.target ?? ''}`;
  const words = KEYWORDS[anchor.kind] ?? [];
  return `${text} ${words.join(' ')}`;
}

/**
 * 从导演 DSL 提取镜头与事件时间锚点（帧）并换算成秒。
 * 帧数以下游编译结果为准（frames），缺失时用最后镜头终点。
 */
export function timelineAnchors(dsl, { fps = DEFAULTS.fps, frames } = {}) {
  if (!dsl || !Array.isArray(dsl.timeline) || !dsl.timeline.length) throw new Error('方案缺少 timeline，无法排配音');
  const shots = dsl.timeline.map((shot, index) => ({
    id: shot.id ?? `shot-${index + 1}`, index,
    startFrame: shot.start, endFrame: shot.end, start: shot.start / fps, end: shot.end / fps,
    intent: shot.intent ?? '',
  }));
  for (let index = 1; index < shots.length; index += 1) {
    if (shots[index].startFrame !== shots[index - 1].endFrame) {
      throw new Error(`镜头 ${shots[index].id} 起点 ${shots[index].startFrame} 与上一镜头终点 ${shots[index - 1].endFrame} 不连续`);
    }
  }
  const total = Number.isFinite(frames) ? frames : Math.max(...shots.map(shot => shot.endFrame));
  const events = [];
  dsl.timeline.forEach((shot, shotIndex) => {
    for (const [eventIndex, event] of (shot.events ?? []).entries()) {
      const startFrame = Math.max(shot.start, Math.min(shot.end, event.start ?? shot.start));
      const endFrame = Math.min(shot.end, startFrame + Math.max(0, event.duration ?? 0));
      events.push({
        id: event.id ?? `${shots[shotIndex].id}-event-${eventIndex + 1}`, shotId: shots[shotIndex].id,
        shotIndex, type: event.type, subject: event.subject ?? null, target: event.target ?? null,
        point: event.point ?? null, kind: classify(event), state: event.state ?? null,
        startFrame, endFrame, start: startFrame / fps, end: endFrame / fps,
      });
    }
  });
  return { schema: SCHEMA, fps, frames: total, duration: total / fps, shots, events };
}

/**
 * 从导演 plan + timeline 提取同一口径的时间锚点（plan 模式没有 DSL）。
 * 事件帧是镜头内相对帧，这里统一换算成整片绝对帧；镜头边界取 timeline.json。
 */
export function timelineAnchorsFromPlan(plan, timeline, { fps = DEFAULTS.fps, binding = null } = {}) {
  if (!timeline?.shots?.length) throw new Error('导演时间线缺少 shots，无法排配音');
  if (!plan?.shots?.length) throw new Error('导演方案缺少 shots，无法排配音');
  const shots = timeline.shots.map((shot, index) => {
    const startFrame = Number(shot.startFrame);
    const endFrame = startFrame + Number(shot.durationFrames);
    return { id: shot.shotId ?? `shot-${index + 1}`, index, startFrame, endFrame, start: startFrame / fps, end: endFrame / fps, intent: '' };
  });
  const events = [];
  for (const shot of shots) {
    const shotPlan = plan.shots.find(item => item.id === shot.id);
    // 正式链路的事件在 binding.event_map（plan 本体只保留镜头叙述），两边字段名也不同。
    const sourceEvents = binding?.event_map?.[shot.id] ?? shotPlan?.events ?? [];
    for (const [eventIndex, event] of sourceEvents.entries()) {
      const startFrame = shot.startFrame + Number(event.startFrame ?? event.start_frame ?? 0);
      const duration = Number(event.durationFrames ?? event.duration_frames ?? 0);
      const endFrame = Math.min(shot.endFrame, startFrame + Math.max(0, duration));
      events.push({
        id: event.id ?? `${shot.id}-event-${eventIndex + 1}`, shotId: shot.id, shotIndex: shot.index,
        type: event.type, subject: event.subject ?? null, target: event.target ?? null,
        point: event.point ?? null, kind: classify(event), state: event.state ?? null,
        startFrame, endFrame, start: startFrame / fps, end: endFrame / fps,
        intent: event.intent ?? '',
      });
    }
  }
  const total = Number(timeline.totalFrames ?? (shots.length ? shots.at(-1).endFrame : 0));
  return { schema: SCHEMA, fps, frames: total, duration: total / fps, shots, events };
}

function score(text, anchor) {  const haystack = describe(anchor);
  let value = 0;
  for (const word of KEYWORDS[anchor.kind] ?? []) {
    if (!text.includes(word)) continue;
    value += 1;
    if (haystack.includes(word)) value += 0.5;
  }
  return value;
}

/**
 * 台词 → 锚点。
 * explicit 优先（来自确认方案或人工指定），否则按台词关键词在事件里就近匹配，最后按顺序落到下一个事件。
 * 返回值写明来源，方便复核时区分"人工指定"与"机器推断"。
 */
export function inferLineAnchors(lines, timeline, { explicit } = {}) {
  const anchors = timeline.events;
  const byId = new Map(anchors.map(anchor => [anchor.id, anchor]));
  for (const shot of timeline.shots) byId.set(shot.id, { ...shot, kind: 'shot' });
  if (explicit) {
    if (!Array.isArray(explicit) || explicit.length > lines.length) throw new Error('lineAnchors 数量不能多于台词句数');
    return lines.map((text, index) => {
      const item = explicit[index];
      if (!item) return { text, anchor: null, source: 'none', score: 0 };
      const key = typeof item === 'string' ? item : item.anchor;
      const anchor = byId.get(key);
      if (!anchor) throw new Error(`第 ${index + 1} 句指定的锚点 ${key} 不在方案里`);
      const lead = typeof item === 'object' && Number.isFinite(item.lead) ? item.lead : undefined;
      return { text, anchor, source: 'explicit', score: null, lead };
    });
  }
  const used = new Set();
  let cursor = -1;
  return lines.map(text => {
    const hits = anchors
      .filter(anchor => anchor.startFrame > cursor && !used.has(anchor.id))
      .map(anchor => ({ anchor, score: score(text, anchor) }))
      .filter(hit => hit.score > 0)
      .sort((left, right) => right.score - left.score || left.anchor.startFrame - right.anchor.startFrame);
    const hit = hits[0];
    if (hit) { used.add(hit.anchor.id); cursor = hit.anchor.startFrame; return { text, anchor: hit.anchor, source: 'keyword', score: hit.score }; }
    const next = anchors.find(anchor => anchor.startFrame > cursor);
    if (next) { used.add(next.id); cursor = next.startFrame; return { text, anchor: next, source: 'sequence', score: 0 }; }
    return { text, anchor: null, source: 'none', score: 0 };
  });
}

function round(value) { return Math.round(value * 1000) / 1000; }

/**
 * 用真实音频长度把台词排到锚点上。
 * - starts 显式给出时照用，但早于锚点超过 maxLead 直接拒绝（D-04 的回归点）。
 * - 无显式起点时按锚点类型给固定提前量（press/signal 提前 ~0.3s，move 起始后略延）。
 * - 超片长、句间重叠、锚点后越位（越过下一句锚点或镜头终点）都写成结构化 issue。
 */
export function scheduleDialogue({
  lines, takes, timeline, starts = [], mapping = [], duration,
  minGap = DEFAULTS.minGap, maxLead = DEFAULTS.maxLead,
}) {
  if (!Array.isArray(lines) || lines.length !== takes.length) throw new Error('台词数量与配音条数不一致');
  const rate = takes[0]?.rate;
  if (!Number.isFinite(rate)) throw new Error('配音缺少采样率');
  const span = Number.isFinite(duration) && duration > 0 ? duration : timeline.duration;
  const cues = [];
  const issues = [];
  let previousEnd = -Infinity;
  for (let index = 0; index < lines.length; index += 1) {
    const take = takes[index];
    if (take.rate !== rate) throw new Error('配音采样率不一致');
    const seconds = take.samples.length / 2 / rate;
    if (seconds <= 0) throw new Error(`第 ${index + 1} 句配音为空`);
    const mapped = mapping[index] ?? {};
    const anchor = mapped.anchor ?? null;
    let start;
    if (starts[index] !== undefined) {
      start = starts[index];
      if (!Number.isFinite(start) || start < 0) throw new Error(`第 ${index + 1} 句起点无效`);
      if (anchor && anchor.start - start > maxLead) {
        throw new Error(`第 ${index + 1} 句台词比锚点「${anchor.id}」早 ${(anchor.start - start).toFixed(2)} 秒，` +
          `超过允许的 ${maxLead} 秒：旁白会先于画面动作，请把起点移到 ${round(anchor.start - maxLead)} 秒之后`);
      }
    } else {
      const lead = mapped.lead ?? (anchor ? (DEFAULTS.lead[anchor.kind] ?? 0.25) : 0.25);
      start = anchor ? anchor.start - lead : previousEnd === -Infinity ? 0 : previousEnd + minGap;
    }
    start = Math.max(start, 0, previousEnd === -Infinity ? 0 : previousEnd + minGap);
    if (start + seconds > span) {
      throw new Error(`第 ${index + 1} 句需要 ${seconds.toFixed(2)} 秒，但 ${span.toFixed(2)} 秒片长里只剩 ${(span - start).toFixed(2)} 秒：` +
        '请缩短台词、调后起点或减少句数');
    }
    const end = start + seconds;
    const nextAnchor = mapping[index + 1]?.anchor ?? null;
    if (anchor && nextAnchor && end + minGap > nextAnchor.start) {
      issues.push({ line: index, code: 'ANCHOR_OVERRUN', anchor: nextAnchor.id,
        message: `第 ${index + 1} 句停在 ${round(end)} 秒，越过下一句锚点 ${round(nextAnchor.start)} 秒`, severity: 'warning' });
    }
    const shot = anchor ? timeline.shots.find(item => item.id === (anchor.shotId ?? anchor.id)) ?? null : null;
    if (shot && (start < shot.start - 0.001 || end > shot.end + 0.05)) {
      issues.push({ line: index, code: 'CROSS_SHOT', shot: shot.id,
        message: `第 ${index + 1} 句 ${round(start)}–${round(end)} 秒跨出镜头 ${shot.id} 的 ${round(shot.start)}–${round(shot.end)} 秒`, severity: 'note' });
    }
    if (!anchor) issues.push({ line: index, code: 'NO_ANCHOR', message: `第 ${index + 1} 句没有可用锚点，按上一句顺排`, severity: 'warning' });
    if (mapped.source === 'sequence') issues.push({ line: index, code: 'SEQUENCE_ANCHOR',
      anchor: anchor?.id ?? null, message: `第 ${index + 1} 句的锚点由顺序推断（${anchor?.id ?? '无'}），语义是否对上需人工复核`, severity: 'warning' });
    cues.push({
      line: index, text: lines[index], start: round(start), end: round(end),
      duration: round(seconds), anchor: anchor?.id ?? null, anchorKind: anchor?.kind ?? null,
      anchorStart: anchor ? round(anchor.start) : null,
      lead: anchor ? round(anchor.start - start) : null,
      shot: shot?.id ?? null, source: mapped.source ?? 'none', crossShot: Boolean(shot && (start < shot.start || end > shot.end)),
    });
    previousEnd = end;
  }
  return { cues, issues };
}

export function timecode(seconds) {
  const total = Math.max(0, Math.round(seconds * 1000));
  const hh = String(Math.floor(total / 3600000)).padStart(2, '0');
  const mm = String(Math.floor(total / 60000) % 60).padStart(2, '0');
  const ss = String(Math.floor(total / 1000) % 60).padStart(2, '0');
  const ms = String(total % 1000).padStart(3, '0');
  return `${hh}:${mm}:${ss},${ms}`;
}

/** 字幕只用台词原文；每个 cue 一条，不做合并、改写或截断。 */
export function formatSrt(cues) {
  return cues.map((cue, index) => {
    if (!String(cue.text ?? '').trim()) throw new Error(`第 ${index + 1} 条字幕没有文本`);
    return `${index + 1}\n${timecode(cue.start)} --> ${timecode(cue.end)}\n${cue.text}\n`;
  }).join('\n');
}

/** 有源音频按样本活动量算出真实发声区间，用于核对字幕是否漏盖台词。 */
export function speechSpans(takes, rate, { level = 0.004 } = {}) {
  return takes.map(take => {
    const samples = take.samples;
    let first = -1;
    let last = -1;
    for (let index = 0; index < samples.length / 2; index += 1) {
      if (Math.abs(samples.readInt16LE(index * 2)) / 32768 <= level) continue;
      if (first < 0) first = index;
      last = index;
    }
    if (first < 0) return null;
    return { start: first / rate, end: (last + 1) / rate };
  });
}

/**
 * 字幕覆盖：逐句核对"应出现"的台词与信息都有 cue，且 cue 覆盖真实发声区间。
 * spanRatio 只作参考——短片允许稀疏对白，判定以 lineRatio 与 speechRatio 为准。
 */
export function dialogueCoverage({ lines, cues, takes, rate, captions = [] }) {
  const spans = speechSpans(takes, rate);
  const missing = [];
  const gaps = [];
  lines.forEach((text, index) => {
    const cue = cues.find(item => item.line === index);
    const span = spans[index];
    if (!cue) { missing.push({ line: index, reason: '没有字幕条目' }); return; }
    if (cue.text !== text) missing.push({ line: index, reason: `字幕文本与台词不一致：${cue.text}` });
    if (!span) return;
    const start = cue.start + span.start;
    const end = cue.start + span.end;
    if (start > cue.start + 0.02 || end < cue.end - 0.02) gaps.push({ line: index, start: round(start), end: round(end) });
  });
  const captionsReport = captions.map((caption, index) => {
    const cue = cues.find(item => item.caption === index);
    return { index, text: caption.text, covered: Boolean(cue), start: cue?.start ?? null, end: cue?.end ?? null };
  });
  const speechSeconds = spans.reduce((sum, span) => sum + (span ? span.end - span.start : 0), 0);
  const cueSeconds = cues.filter(cue => cue.caption === undefined).reduce((sum, cue) => sum + (cue.end - cue.start), 0);
  const first = cues.length ? Math.min(...cues.map(cue => cue.start)) : 0;
  const last = cues.length ? Math.max(...cues.map(cue => cue.end)) : 0;
  return {
    lines: lines.length, cues: cues.length,
    lineRatio: lines.length ? (lines.length - missing.length) / lines.length : 1,
    speechSeconds: round(speechSeconds), cueSeconds: round(cueSeconds),
    speechRatio: speechSeconds > 0 ? round(Math.min(1, cueSeconds / speechSeconds)) : 1,
    span: { start: round(first), end: round(last) },
    spanRatio: last > first ? round(cueSeconds / (last - first)) : 0,
    missing, gaps, captions: captionsReport,
  };
}

/** 信息字幕：只允许在缺失台词覆盖的关键事件上出现，文本由调用方登记，本模块不改写。 */
export function planInfoCues({ captions = [], timeline }) {
  const byId = new Map(timeline.events.map(anchor => [anchor.id, anchor]));
  for (const shot of timeline.shots) byId.set(shot.id, shot);
  return captions.map((caption, index) => {
    const anchor = byId.get(caption.anchor);
    if (!anchor) throw new Error(`信息字幕「${caption.text}」的锚点 ${caption.anchor} 不在方案里`);
    if (!String(caption.text ?? '').trim()) throw new Error('信息字幕缺少文本');
    const start = round(Number.isFinite(caption.start) ? caption.start : anchor.start);
    const end = round(start + Math.max(0.5, Number(caption.duration ?? 1.4)));
    return { caption: index, text: caption.text, start, end, anchor: anchor.id, source: 'caption' };
  });
}

/** 设计留白：必须写明理由、在片长内、互不重叠，且不能压在台词上。 */
export function validateDesignSilence(intervals = [], { duration, cues = [] }) {
  const normalized = intervals.map((interval, index) => {
    const start = Number(interval.start);
    const end = Number(interval.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) throw new Error(`第 ${index + 1} 个设计留白区间无效`);
    if (end > duration + 0.001) throw new Error(`第 ${index + 1} 个设计留白超出片长 ${duration} 秒`);
    const reason = String(interval.reason ?? '').trim();
    if (!reason) throw new Error(`第 ${index + 1} 个设计留白缺少理由`);
    for (const cue of cues) {
      if (start < cue.end - 0.05 && end > cue.start + 0.05) throw new Error(`设计留白 ${start}–${end} 与第 ${cue.line + 1} 句台词重叠`);
    }
    return { start: round(start), end: round(end), duration: round(end - start), reason };
  }).sort((left, right) => left.start - right.start);
  for (let index = 1; index < normalized.length; index += 1) {
    if (normalized[index].start < normalized[index - 1].end) throw new Error('设计留白区间互相重叠');
  }
  return { intervals: normalized, totalSeconds: round(normalized.reduce((sum, item) => sum + item.duration, 0)) };
}

/**
 * 音效编排：事件触发，按键/亮灯各一条，迈步按步频铺满移动区间；环境底噪由整片留白参数生成。
 * 触发时刻直接取事件起始帧，不经人手猜测。
 */
export function planSound({ timeline, duration, library, designedSilence = [], stepSeconds = DEFAULTS.stepSeconds, maxSfx = DEFAULTS.maxSfx }) {
  if (!library?.['sfx/button-press@1'] || !library?.['sfx/signal-on@1'] || !library?.['sfx/step@1']) throw new Error('音效库缺少必备条目');
  const layers = [];
  for (const anchor of timeline.events) {
    if (anchor.kind === 'press' || anchor.kind === 'contact') {
      layers.push({ role: 'sfx', asset: 'sfx/button-press@1', at: round(anchor.start), volume: 1,
        purpose: `${anchor.kind === 'press' ? '按键' : '接触'}：${anchor.id}`, trigger: anchor.id, kind: 'impact' });
    } else if (anchor.kind === 'signal') {
      layers.push({ role: 'sfx', asset: 'sfx/signal-on@1', at: round(anchor.start), volume: 0.9,
        purpose: `状态变化：${anchor.id}`, trigger: anchor.id, kind: 'cue' });
    } else if (anchor.kind === 'move' && anchor.end > anchor.start) {
      for (let at = anchor.start + 0.12; at < anchor.end - 0.05; at += stepSeconds) {
        layers.push({ role: 'sfx', asset: 'sfx/step@1', at: round(at), volume: 0.55,
          purpose: `迈步：${anchor.id}`, trigger: anchor.id, kind: 'footstep' });
      }
    }
  }
  if (layers.length > maxSfx) {
    const keep = Math.ceil(layers.length / maxSfx);
    const thinned = layers.filter((layer, index) => index % keep === 0);
    layers.length = 0;
    layers.push(...thinned);
  }
  const ambience = {
    role: 'ambience', asset: 'ambience/platform-dusk', at: 0, volume: 1.0,
    fadeIn: duration > 3 ? 0.8 : 0.3, fadeOut: duration > 3 ? 1.2 : 0.3,
    purpose: '黄昏检修平台环境底噪（原创合成），按设计留白切段', designedSilence,
  };
  return {
    layers, ambience,
    counts: {
      total: layers.length, press: layers.filter(layer => layer.asset === 'sfx/button-press@1').length,
      signal: layers.filter(layer => layer.asset === 'sfx/signal-on@1').length,
      step: layers.filter(layer => layer.asset === 'sfx/step@1').length,
    },
  };
}

/** 把服务返回的静音区间与设计留白比对，得到"非设计静音"。 */
export function classifySilence(intervals = [], designed = [], tolerance = 0.15) {
  const within = (start, end) => designed.some(item => start >= item.start - tolerance && end <= item.end + tolerance);
  const unexpected = intervals.filter(item => !within(item.start, item.end))
    .map(item => ({ start: round(item.start), end: round(item.end), duration: round(item.end - item.start) }));
  return {
    detected: intervals.map(item => ({ start: round(item.start), end: round(item.end), duration: round(item.end - item.start) })),
    designed: designed.map(item => ({ start: item.start, end: item.end, duration: item.duration, reason: item.reason })),
    unexpected,
    unexpectedSeconds: round(unexpected.reduce((sum, item) => sum + item.duration, 0)),
  };
}

/**
 * 音频验收：台词覆盖、字幕与真实发声的对应、锚点提前量、非设计静音、设计留白说明。
 * 只有本任务带音频方案（新任务）才作为门禁；旧任务只出报告，不改变既有结论。
 */
export function auditAudio({
  mode = 'plan', lines = [], cues = [], takes = [], rate, timestamp, duration,
  silence = [], designedSilence = [], coverage, issues = [], thresholds = {},
}) {
  const limit = { ...DEFAULTS, ...thresholds };
  const checks = [];
  if (mode !== 'plan') {
    return { schema: SCHEMA, mode, checks: [{ name: 'audio_plan', status: 'skipped', detail: '旧任务没有音频方案，仅记录现状' }], verdict: 'skipped' };
  }
  const lineRatio = coverage?.lineRatio ?? (lines.length ? 0 : 1);
  checks.push({ name: 'dialogue_coverage', status: lineRatio >= limit.coverage ? 'pass' : 'fail',
    detail: `${coverage?.cues ?? cues.length}/${lines.length} 句有字幕，缺 ${coverage?.missing?.length ?? 0} 句`,
    metrics: { lineRatio, missing: coverage?.missing ?? [] } });
  const speechRatio = coverage?.speechRatio ?? 0;
  checks.push({ name: 'speech_subtitle_fit', status: speechRatio >= limit.coverage ? 'pass' : 'fail',
    detail: `字幕时长/发声时长 ${speechRatio}`, metrics: { speechRatio, gaps: coverage?.gaps ?? [] } });
  const early = issues.filter(issue => issue.code === 'EARLY_ANCHOR');
  const overrun = issues.filter(issue => issue.code === 'ANCHOR_OVERRUN');
  const earlyCues = cues.filter(cue => cue.anchorStart !== null && cue.anchorStart - cue.start > limit.maxLead);
  const status = early.length || earlyCues.length ? 'fail' : overrun.length ? 'warn' : 'pass';
  checks.push({ name: 'anchor_alignment', status,
    detail: `${cues.length} 句台词最大提前量 ${Math.max(0, ...cues.map(cue => round((cue.anchorStart ?? cue.start) - cue.start)))} 秒（上限 ${limit.maxLead}）`,
    metrics: { early: early.length + earlyCues.length, overrun: overrun.length, maxLead: limit.maxLead } });
  const classified = Array.isArray(silence) ? classifySilence(silence, designedSilence) : null;
  const over = classified ? classified.unexpected.filter(item => item.duration >= limit.nonDesignSilence) : [];
  checks.push({ name: 'non_design_silence', status: classified ? (over.length ? 'fail' : 'pass') : 'pending',
    detail: classified
      ? (over.length ? `${over.length} 段非设计静音 ≥ ${limit.nonDesignSilence}s，最长 ${Math.max(...over.map(item => item.duration))}s`
        : `无 ≥ ${limit.nonDesignSilence}s 的非设计静音（检出 ${classified.detected.length} 段，均在设计留白内）`)
      : '混音轨不直接做静音分析（视频服务只接受视频容器），改在成片阶段用同一服务复检',
    metrics: { threshold: limit.nonDesignSilence, unexpected: classified?.unexpected ?? null } });
  checks.push({ name: 'designed_silence', status: designedSilence.length ? 'pass' : 'skipped',
    detail: designedSilence.length ? `${designedSilence.length} 段设计留白，共 ${round(designedSilence.reduce((sum, item) => sum + item.duration, 0))} 秒，理由已记录` : '本任务没有声明的设计留白',
    metrics: { intervals: designedSilence } });
  const last = cues.length ? Math.max(...cues.map(cue => cue.end)) : 0;
  checks.push({ name: 'subtitle_within_video', status: last <= duration + 0.05 ? 'pass' : 'fail',
    detail: `最后一条字幕结束于 ${round(last)} 秒，片长 ${round(duration)} 秒`, metrics: { last, duration } });
  const verdict = checks.some(check => check.status === 'fail') ? 'fail'
    : checks.some(check => check.status === 'warn') ? 'warn' : 'pass';
  return { schema: SCHEMA, mode, timestamp: timestamp ?? null, checks, verdict,
    silence: classified, coverage, issues };}

/** 关键时间对照：帧 / 锚点 / 音效 / 台词 / 实测发声，供复核逐点比对。 */
export function keyTimes({ timeline, cues, library, sound, voiceSpans = [] }) {
  const rows = [];
  for (const anchor of timeline.events) {
    if (!['press', 'signal', 'contact'].includes(anchor.kind) && anchor.kind !== 'move') continue;
    const sfx = sound.layers.filter(layer => layer.trigger === anchor.id).map(layer => ({ asset: layer.asset, at: layer.at }));
    const near = cues.filter(cue => cue.anchor === anchor.id).map(cue => ({ line: cue.line, start: cue.start, end: cue.end, delta: round(cue.start - anchor.start) }));
    rows.push({ event: anchor.id, kind: anchor.kind, frame: anchor.startFrame, time: round(anchor.start),
      shot: anchor.shotId, sfx, lines: near });
  }
  return { fps: timeline.fps, rows, library: Object.values(library).map(entry => ({ id: entry.id, path: entry.path, sha256: entry.sha256 })) };
}
