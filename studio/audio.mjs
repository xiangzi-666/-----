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

export function classifyCrossShot({ index, kind = 'narration', start, end, shot, allowCrossShot = false, shotTolerance = 0.7 }) {
  if (!shot || (start >= shot.start - 0.001 && end <= shot.end + 0.05)) return null;
  const range = `${round(start)}–${round(end)}s`;
  const shotRange = `${round(shot.start)}–${round(shot.end)}s`;
  if (kind === 'narration') {
    return {
      line: index, code: 'CROSS_SHOT', crossShotType: 'narration_bridge',
      shot: shot.id, severity: 'note', allowed: true,
      message: `第 ${index + 1} 句旁白 ${range} 合理跨出镜头 ${shot.id}（${shotRange}），允许跨镜衔接`,
    };
  }
  if (kind === 'dialogue') {
    const withinTol = start >= shot.start - 0.001 && end <= shot.end + shotTolerance;
    if (allowCrossShot || withinTol) {
      return {
        line: index, code: 'CROSS_SHOT', crossShotType: 'dialogue_allowed',
        shot: shot.id, severity: 'note', allowed: true,
        message: `第 ${index + 1} 句对话 ${range} 跨出镜头 ${shot.id}（${shotRange}），在允许跨镜范围内`,
      };
    }
    return {
      line: index, code: 'CROSS_SHOT_DIALOGUE', crossShotType: 'dialogue_overrun',
      shot: shot.id, severity: 'warning', allowed: false,
      message: `第 ${index + 1} 句对话 ${range} 跨出镜头 ${shot.id}（${shotRange}）超过容差 ${shotTolerance}s`,
      recommendations: [
        `把镜头 ${shot.id} 延长至 ${round(end)}s 之后`,
        '拆分为两句对白或标记 allowCrossShot: true',
      ],
    };
  }
  return {
    line: index, code: 'CROSS_SHOT_ACTION_ERROR', crossShotType: 'action_mismatch',
    shot: shot.id, severity: 'fail', allowed: false,
    message: `第 ${index + 1} 句 action_sync ${range} 越出镜头 ${shot.id}（${shotRange}），动作同步不允许跨镜头错位`,
    recommendations: [
      `延长镜头 ${shot.id} 时长或提前事件帧，使语音与画面动作保持在同一镜头内`,
    ],
  };
}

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
    const lineKind = mapped.kind ?? (typeof lines[index] === 'object' ? lines[index]?.kind : null) ?? 'narration';
    const crossIssue = classifyCrossShot({ index, kind: lineKind, start, end, shot, allowCrossShot: Boolean(mapped.allowCrossShot) });
    if (crossIssue) issues.push(crossIssue);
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

// ---------------------------------------------------------------------------
// line-anchor/1：四类台词（dialogue / narration / action_sync / designed_pause）。
// 规则（D-05 / line-anchor 1 契约）：
//   - 仅 action_sync 强制绑定 eventId，禁止 sequence 兜底；
//   - dialogue 锚定 speaker + shot (+ startFrame)；narration 锚定 shot (+ startFrame)；
//   - designed_pause 记录 durationFrames + reason，不产生语音与字幕，不进字幕分母；
//   - action_sync 漂移容差 1000ms；dialogue/narration 用镜头/帧容差；
//   - 不设跨作品统一字幕覆盖率；required 台词必须有且只有一条匹配字幕。
// 语音时长一律来自真实 WAV（TTS 返回样本数），不按字数估算。
// ---------------------------------------------------------------------------

export const LINE_ANCHOR_SCHEMA = 'line-anchor/1';

export const LINE_KINDS = ['dialogue', 'narration', 'action_sync', 'designed_pause'];

export const TIMELINE_DEFAULTS = {
  actionSyncToleranceMs: 1000,   // RULE-SYNC：action_sync 与事件锚点最大漂移
  shotToleranceMs: 700,          // dialogue/narration 允许越出镜头边界的容差
  minGap: 0.15,                  // 句间最小间隔
  maxSubtitleChars: 18,          // 单条字幕最大字符数（超过即拆分）
  maxSubtitleSeconds: 4.5,       // 单条字幕最大时长
  maxSpeedUp: 1.15,              // 推荐语速加速上限（TTS 支持区间内，不做无限加速）
  declaredGapSeconds: 5,         // 超过 5s 的无字幕空档必须声明设计留白
};

/** 台词与导演时间轴不兼容时的结构化错误：位置、实际时长、可用时间、推荐处理。 */
export class TimelineOverflowError extends Error {
  constructor(overflows) {
    const first = overflows[0];
    const detail = overflows.map(item =>
      `第 ${item.line + 1} 句（${item.kind}${item.speaker ? `/${item.speaker}` : ''}）在 ${item.position} 处超时：` +
      `实际语音 ${item.actualDuration}s，可用 ${item.available}s；推荐：${item.recommendations.join('；')}`).join('\n');
    super(`台词与导演时间轴不兼容（${overflows.length} 处）：\n${detail}`);
    this.name = 'TimelineOverflowError';
    this.code = 'TIMELINE_OVERFLOW';
    this.overflows = overflows;
  }
}

/**
 * 归一化台词输入。字符串视为 dialogue；对象按 line-anchor/1 校验。
 * @param {Array<string|object>} lines
 * @returns {Array} 归一化后的条目，kind ∈ LINE_KINDS
 */
export function normalizeLines(lines) {
  if (!Array.isArray(lines)) throw new Error('lines 必须是数组');
  return lines.map((raw, index) => {
    if (typeof raw === 'string') {
      if (!raw.trim()) throw new Error(`第 ${index + 1} 句台词为空`);
      return { index, text: raw.trim(), kind: 'dialogue', speaker: null, eventId: null,
        shotId: null, startFrame: null, required: true, subtitleRequired: null,
        durationFrames: null, reason: null, speed: null, lead: null };
    }
    if (!raw || typeof raw !== 'object') throw new Error(`第 ${index + 1} 条台词输入无效`);
    const kind = raw.kind ?? 'dialogue';
    if (!LINE_KINDS.includes(kind)) {
      throw new Error(`第 ${index + 1} 条台词 kind「${kind}」无效，必须是 ${LINE_KINDS.join('/')}`);
    }
    const text = String(raw.text ?? '').trim();
    if (kind !== 'designed_pause') {
      if (!text) throw new Error(`第 ${index + 1} 条（${kind}）缺少台词文本`);
    }
    if (kind === 'designed_pause') {
      const durationFrames = Number(raw.durationFrames ?? raw.duration_frames ?? NaN);
      if (!Number.isFinite(durationFrames) || durationFrames <= 0) {
        throw new Error(`第 ${index + 1} 条 designed_pause 必须声明正数 durationFrames`);
      }
      const reason = String(raw.reason ?? '').trim();
      if (!reason) throw new Error(`第 ${index + 1} 条 designed_pause 缺少 reason（设计留白必须写明理由）`);
    }
    if (kind === 'action_sync' && !raw.eventId) {
      throw new Error(`第 ${index + 1} 条 action_sync 台词「${text}」必须显式绑定 eventId（禁止 sequence 兜底）`);
    }
    return {
      index, text, kind, speaker: raw.speaker ?? null, eventId: raw.eventId ?? raw.event_id ?? null,
      shotId: raw.shotId ?? raw.shot_id ?? null, startFrame: Number.isFinite(Number(raw.startFrame)) ? Number(raw.startFrame) : null,
      required: raw.required !== false, subtitleRequired: raw.subtitleRequired ?? raw.subtitle_required ?? null,
      durationFrames: Number.isFinite(Number(raw.durationFrames)) ? Number(raw.durationFrames) : null,
      reason: raw.reason ?? null, speed: Number.isFinite(Number(raw.speed)) ? Number(raw.speed) : null,
      lead: Number.isFinite(Number(raw.lead)) ? Number(raw.lead) : null,
    };
  });
}

/**
 * 四类台词的锚点解析。explicit lead 仅允许微调；action_sync 缺事件、事件不存在都直接报错。
 * @returns {Array<{entry, anchor: {id, kind, start, startFrame, shotId, shotStart, shotEnd}|null, source}>}
 */
export function anchorLines({ lines, timeline }) {
  const eventsById = new Map(timeline.events.map(event => [event.id, event]));
  const shotsById = new Map(timeline.shots.map(shot => [shot.id, shot]));
  return normalizeLines(lines).map(entry => {
    if (entry.kind === 'designed_pause') return { entry, anchor: null, source: 'designed_pause' };
    if (entry.kind === 'action_sync') {
      const event = eventsById.get(entry.eventId);
      if (!event) throw new Error(`第 ${entry.index + 1} 条 action_sync 台词绑定的 eventId「${entry.eventId}」不在方案事件表里`);
      const shot = timeline.shots[event.shotIndex] ?? null;
      return { entry, anchor: { id: event.id, kind: event.kind, start: event.start, startFrame: event.startFrame,
        shotId: event.shotId, shotStart: shot?.start ?? null, shotEnd: shot?.end ?? null }, source: 'event' };
    }
    // dialogue / narration：shotId 优先，其次 startFrame 所在镜头；都没有则顺排（记录 source 供复核）。
    let shot = entry.shotId ? shotsById.get(entry.shotId) : null;
    if (entry.shotId && !shot) throw new Error(`第 ${entry.index + 1} 条 ${entry.kind} 指定的镜头 ${entry.shotId} 不在方案里`);
    if (!shot && entry.startFrame != null) {
      shot = timeline.shots.find(item => entry.startFrame >= item.startFrame && entry.startFrame <= item.endFrame) ?? null;
      if (!shot) throw new Error(`第 ${entry.index + 1} 条 ${entry.kind} 的 startFrame ${entry.startFrame} 超出所有镜头`);
    }
    if (shot) {
      const preferredFrame = entry.startFrame ?? shot.startFrame;
      return { entry, anchor: { id: shot.id, kind: 'shot', start: preferredFrame / timeline.fps,
        startFrame: preferredFrame, shotId: shot.id, shotStart: shot.start, shotEnd: shot.end }, source: 'shot' };
    }
    return { entry, anchor: null, source: 'sequence' };
  });
}

/**
 * 用真实音频时长把四类台词排上时间轴（designed_pause 只占位不发声）。
 * 溢出/漂移不静默修正：写成结构化 overflows / issues，由调用方决定门禁行为。
 *
 * @param {object} args
 * @param {Array<{rate:number, samples:Buffer}>} args.takes 每句真实 WAV（designed_pause 位置传 null）
 * @returns {{cues, designedSilence, issues, overflows, mapping}}
 */
function resolveOverflowTarget(anchor, start, end, seconds, span, timeline, fps, paddingSec) {
  const shots = Array.isArray(timeline?.shots) ? timeline.shots : [];
  const fallbackShot = shots.at(-1) ?? null;
  const targetShot = anchor?.shotId
    ? (shots.find(item => item.id === anchor.shotId) ?? fallbackShot)
    : fallbackShot;
  const shotId = targetShot?.id ?? null;
  const currentFrames = targetShot
    ? Math.max(15, Math.round(targetShot.endFrame - targetShot.startFrame))
    : null;
  const neededByEnd = targetShot
    ? Math.ceil((Math.max(seconds, end - targetShot.start) + paddingSec) * fps)
    : Math.ceil((seconds + paddingSec) * fps);
  const neededByTotalDelta = targetShot
    ? currentFrames + Math.ceil((Math.max(0, end - span) + paddingSec) * fps)
    : Math.ceil((seconds + paddingSec) * fps);
  const recommendedFrames = Math.max(15, currentFrames ?? 15, neededByEnd, neededByTotalDelta);
  return { shotId, recommendedFrames };
}

export function computeRecommendedShotExtensions(overflows = [], timeline = null) {
  const shots = Array.isArray(timeline?.shots) ? timeline.shots : [];
  const byShot = new Map();
  for (const ov of Array.isArray(overflows) ? overflows : []) {
    const shotId = ov?.shotId ?? shots.at(-1)?.id ?? null;
    const recFrames = Number(ov?.recommendedFrames);
    if (!shotId || !Number.isFinite(recFrames) || recFrames < 15) continue;
    const current = shots.find(s => s.id === shotId);
    const currentFrames = current ? Math.round(current.endFrame - current.startFrame) : null;
    const prev = byShot.get(shotId);
    const nextRec = Math.max(prev?.recommendedFrames ?? 0, Math.ceil(recFrames));
    const lines = prev ? [...prev.lines, ov.line] : (ov.line !== undefined ? [ov.line] : []);
    byShot.set(shotId, {
      shotId,
      currentFrames,
      recommendedFrames: nextRec,
      deltaFrames: currentFrames != null ? Math.max(0, nextRec - currentFrames) : null,
      lines,
    });
  }
  return [...byShot.values()].filter(item => item.deltaFrames === null || item.deltaFrames > 0);
}

export function scheduleTimeline({ lines, takes, timeline, duration, minGap = DEFAULTS.minGap ?? TIMELINE_DEFAULTS.minGap,
  actionSyncToleranceMs = TIMELINE_DEFAULTS.actionSyncToleranceMs, shotToleranceMs = TIMELINE_DEFAULTS.shotToleranceMs }) {
  const normalized = anchorLines({ lines, timeline });
  if (normalized.length !== takes.length) throw new Error('台词数量与配音条数不一致');
  const spoken = normalized.filter(item => item.entry.kind !== 'designed_pause');
  const rate = spoken.length ? takes[normalized.findIndex(item => item.entry.kind !== 'designed_pause')]?.rate : takes.find(Boolean)?.rate;
  if (spoken.length && !Number.isFinite(rate)) throw new Error('配音缺少采样率');
  const fps = Number(timeline?.fps) || DEFAULTS.fps;
  const paddingSec = Math.max(0.1, Number.isFinite(minGap) ? minGap : TIMELINE_DEFAULTS.minGap);
  const span = Number.isFinite(duration) && duration > 0 ? duration : timeline.duration;
  const tolerance = actionSyncToleranceMs / 1000;
  const shotTolerance = shotToleranceMs / 1000;
  const cues = [];
  const designedSilence = [];
  const issues = [];
  const overflows = [];
  const mapping = [];
  let cursor = 0;
  let previousEnd = -Infinity;
  for (let position = 0; position < normalized.length; position += 1) {
    const { entry, anchor, source } = normalized[position];
    const take = takes[position];
    if (entry.kind === 'designed_pause') {
      const seconds = entry.durationFrames / timeline.fps;
      const start = Math.max(cursor, previousEnd === -Infinity ? 0 : previousEnd + minGap);
      const end = start + seconds;
      if (end > span + 0.001) {
        const target = resolveOverflowTarget(anchor, start, end, seconds, span, timeline, fps, paddingSec);
        overflows.push({ line: entry.index, position, kind: entry.kind,
          shotId: target.shotId, recommendedFrames: target.recommendedFrames,
          positionDetail: `设计停顿 ${round(start)}s 起`,
          actualDuration: round(seconds), available: round(Math.max(0, span - start)),
          recommendations: [`缩短停顿至 ${round(Math.max(0, span - start))}s 以内`, '延长片长（修改镜头时长）'], speaker: entry.speaker });
        continue;
      }
      designedSilence.push({ start: round(start), end: round(end), duration: round(seconds), reason: entry.reason, line: entry.index });
      cursor = end;
      previousEnd = end;
      mapping.push({ line: entry.index, kind: entry.kind, anchor: null, source });
      continue;
    }
    if (!take || !take.rate || !take.samples?.length) throw new Error(`第 ${entry.index + 1} 句缺少真实配音（${entry.kind}）`);
    if (spoken.length && take.rate !== rate) throw new Error('配音采样率不一致');
    const seconds = take.samples.length / 2 / take.rate;
    if (seconds <= 0) throw new Error(`第 ${entry.index + 1} 句配音为空`);
    let start;
    if (anchor) {
      const lead = entry.lead ?? (entry.kind === 'action_sync' ? 0 : 0.25);
      start = anchor.start - lead;
    } else {
      start = previousEnd === -Infinity ? 0 : previousEnd + minGap;
    }
    start = Math.max(start, 0, previousEnd === -Infinity ? 0 : previousEnd + minGap, cursor);
    const end = start + seconds;

    // 时间兼容性：优先报告，不静默改写。
    if (end > span + 0.001) {
      const target = resolveOverflowTarget(anchor, start, end, seconds, span, timeline, fps, paddingSec);
      overflows.push({ line: entry.index, position, kind: entry.kind, speaker: entry.speaker,
        shotId: target.shotId, recommendedFrames: target.recommendedFrames,
        positionDetail: anchor ? `锚点 ${anchor.id}（${round(anchor.start)}s）` : `顺排 ${round(start)}s 起`,
        actualDuration: round(seconds), available: round(Math.max(0, span - start)),
        recommendations: overflowAdvice({ seconds, available: span - start, anchor, maxSpeedUp: TIMELINE_DEFAULTS.maxSpeedUp, kind: entry.kind }) });
    }
    if (anchor?.shotId && end <= span) {
      const targetShot = timeline.shots.find(item => item.id === anchor.shotId) ?? { id: anchor.shotId, start: anchor.shotStart ?? 0, end: anchor.shotEnd };
      const cross = classifyCrossShot({
        index: entry.index, kind: entry.kind, start, end, shot: targetShot,
        allowCrossShot: Boolean(entry.allowCrossShot), shotTolerance,
      });
      if (cross) issues.push(cross);
    }
    if (entry.kind === 'action_sync') {
      const drift = Math.abs(start - anchor.start);
      if (drift > tolerance) {
        issues.push({ line: entry.index, code: 'SYNC_DRIFT', anchor: anchor.id, severity: 'fail',
          driftMs: Math.round(drift * 1000), toleranceMs: Math.round(tolerance * 1000),
          message: `第 ${entry.index + 1} 句 action_sync 与事件 ${anchor.id} 漂移 ${round(drift)}s，超过容差 ${tolerance}s（RULE-SYNC）` });
      }
    }
    if (source === 'sequence') {
      issues.push({ line: entry.index, code: 'SEQUENCE_ANCHOR', anchor: null, severity: 'note',
        message: `第 ${entry.index + 1} 句 ${entry.kind} 无镜头锚点，按顺序排在 ${round(start)}s（${entry.kind} 允许顺排，但需人工复核语义）` });
    }
    cues.push({ line: entry.index, position, text: entry.text, kind: entry.kind, speaker: entry.speaker,
      required: entry.required, start: round(start), end: round(end), duration: round(seconds),
      anchor: anchor?.id ?? null, anchorStart: anchor ? round(anchor.start) : null,
      shot: anchor?.shotId ?? null, source, driftMs: entry.kind === 'action_sync' ? Math.round(Math.abs(start - anchor.start) * 1000) : null });
    mapping.push({ line: entry.index, kind: entry.kind, anchor: anchor?.id ?? null, source, speaker: entry.speaker });
    cursor = end;
    previousEnd = end;
  }
  return { cues, designedSilence, issues, overflows, mapping, rate };
}

function overflowAdvice({ seconds, available, anchor, maxSpeedUp, kind }) {
  const advice = [];
  if (available > 0 && seconds / available <= maxSpeedUp) {
    advice.push(`语速加速至 ${(seconds / available).toFixed(2)}x（≤${maxSpeedUp}x 自然范围）`);
  } else if (available > 0) {
    advice.push(`可用时间不足自然加速范围（需 ${(seconds / available).toFixed(2)}x > ${maxSpeedUp}x），不建议无限加速`);
  }
  const shift = seconds - Math.max(0, available);
  if (anchor) advice.push(`把镜头 ${anchor.shotId ?? anchor.id} 终点后移 ≥${round(shift)}s 并同步后移后续镜头`);
  else advice.push('压缩前文或延长片长后再排这句');
  advice.push('由导演/人工改写台词（本系统不自动删改台词）');
  if (kind === 'dialogue' || kind === 'narration') advice.push('可拆分为两句分摊到相邻镜头');
  return advice;
}

/**
 * subtitle_policy 字幕生成。分母只算实际有语音且按策略应出字幕的台词；
 * designed_pause 永不生成字幕、不进分母。
 *
 * @param {'full'|'dialogue_only'|'intent_only'|'off'} policy
 */
export function buildSubtitles({ cues, policy = 'full', maxChars = TIMELINE_DEFAULTS.maxSubtitleChars,
  maxSeconds = TIMELINE_DEFAULTS.maxSubtitleSeconds, duration }) {
  if (!['full', 'dialogue_only', 'intent_only', 'off'].includes(policy)) {
    throw new Error(`subtitle_policy「${policy}」无效，必须是 full/dialogue_only/intent_only/off`);
  }
  if (policy === 'off') {
    return { policy, cues: [], parts: [], requiredChecks: [], orphans: [], denominator: 0 };
  }
  const eligible = cues.filter(cue => {
    if (cue.kind === 'designed_pause') return false;
    if (policy === 'full') return true;
    if (policy === 'dialogue_only') return cue.kind === 'dialogue' || cue.kind === 'action_sync';
    if (policy === 'intent_only') {
      // cue 上没有 subtitleRequired 字段时按 required 兜底（scheduleTimeline 的 cue 形状）。
      const explicit = cue.subtitleRequired ?? cue.subtitle_required;
      if (explicit != null) return explicit === true;
      return cue.required !== false;
    }
    return false;
  });
  const denominator = eligible.length;
  const parts = [];
  const requiredChecks = [];
  const notes = [];
  for (const cue of eligible) {
    const pieces = splitCueText(cue.text, maxChars);
    const count = pieces.length;
    const spanSeconds = cue.end - cue.start;
    // 字幕条数跟随文本拆分：不能为凑单条时长重复文本；音频长、文本短时记 note 供复核。
    const step = spanSeconds / count;
    const grouped = pieces.map((textPart, index) => {
      const start = round(cue.start + index * step);
      const end = round(index === count - 1 ? cue.end : cue.start + (index + 1) * step);
      if (!textPart.trim()) throw new Error(`第 ${cue.line + 1} 句字幕拆分出现空文本段`);
      return { line: cue.line, part: parts.length + index, text: textPart, start, end,
        kind: cue.kind, speaker: cue.speaker, required: cue.required };
    });
    parts.push(...grouped);
    const rejoined = grouped.map(item => item.text).join('');
    if (rejoined !== cue.text) throw new Error(`第 ${cue.line + 1} 句字幕拆分改变了原文：「${rejoined}」≠「${cue.text}」`);
    for (let index = 1; index < grouped.length; index += 1) {
      if (grouped[index].start < grouped[index - 1].end - 0.02) {
        throw new Error(`第 ${cue.line + 1} 句字幕拆分出现时间重叠`);
      }
    }
    if (grouped.at(-1).end - grouped[0].start > maxSeconds && count === 1) {
      notes.push({ line: cue.line, detail: `第 ${cue.line + 1} 句单条字幕 ${round(spanSeconds)}s 超过建议 ${maxSeconds}s，但文本无法再拆分（原文保留）` });
    }
    if (cue.required) requiredChecks.push({ line: cue.line, cues: grouped.length,
      first: grouped[0].start, last: grouped.at(-1).end });
  }
  return { policy, cues: eligible, parts, requiredChecks, orphans: [], denominator, notes };
}

/** 按标点拆分长句；无标点的超长句按字符硬拆，所有拆分拼接后等于原文。 */
export function splitCueText(text, maxChars = TIMELINE_DEFAULTS.maxSubtitleChars) {
  const source = String(text ?? '');
  if ([...source].length <= maxChars) return [source];
  const clauses = source.split(/(?<=[，。！？；…、：,.!?;:])/).filter(Boolean);
  const pieces = [];
  let buffer = '';
  const flush = () => { if (buffer) { pieces.push(buffer); buffer = ''; } };
  for (const clause of clauses) {
    if ([...clause].length > maxChars) {
      flush();
      const chars = [...clause];
      for (let index = 0; index < chars.length; index += maxChars) pieces.push(chars.slice(index, index + maxChars).join(''));
      continue;
    }
    if ([...buffer + clause].length > maxChars) flush();
    buffer += clause;
  }
  flush();
  if (pieces.join('') !== source) throw new Error('长句拆分改变了原文');
  return pieces;
}

/**
 * 未声明空档检查：成片里 > declaredGapSeconds 的无字幕空档必须落在设计留白内，
 * 否则要求导演补 designed_pause 或补台词，不允许"看起来像漏字幕"。
 */
export function checkUndeclaredGaps({ parts, designedSilence = [], duration, threshold = TIMELINE_DEFAULTS.declaredGapSeconds }) {
  if (!Number.isFinite(duration) || duration <= 0) return { gaps: [], ok: true };
  const intervals = parts.map(part => [part.start, part.end]).sort((left, right) => left[0] - right[0]);
  const gaps = [];
  let cursor = 0;
  for (const [start, end] of intervals) {
    if (start > cursor) gaps.push({ start: round(cursor), end: round(start) });
    cursor = Math.max(cursor, end);
  }
  if (duration > cursor) gaps.push({ start: round(cursor), end: round(duration) });
  const significant = gaps
    .filter(gap => gap.end - gap.start >= threshold)
    .map(gap => ({ ...gap, duration: round(gap.end - gap.start),
      coveredByDesignedSilence: designedSilence.some(item => gap.start >= item.start - 0.2 && gap.end <= item.end + 0.2) }));
  return { gaps: significant, ok: significant.every(gap => gap.coveredByDesignedSilence) };
}

/**
 * line-anchor/1 音频验收。与旧 auditAudio 的区别：按 kind 分开阈值与判定，
 * RULE-SYNC 只针对 action_sync；designed_pause 显式记录，不计漏字幕。
 */
export function auditTimelineAudio({ lines, takes, timeline, duration, cues = [], designedSilence = [],
  issues = [], overflows = [], subtitle = null, subtitlePolicy = 'full',
  actionSyncToleranceMs = TIMELINE_DEFAULTS.actionSyncToleranceMs, shotToleranceMs = TIMELINE_DEFAULTS.shotToleranceMs,
  timestamp = null }) {
  const normalized = normalizeLines(lines);
  const checks = [];
  const spoken = normalized.filter(item => item.kind !== 'designed_pause');
  const pauses = normalized.filter(item => item.kind === 'designed_pause');

  checks.push({ name: 'line_kinds', status: 'pass',
    detail: `${spoken.length} 句语音（dialogue ${normalized.filter(item => item.kind === 'dialogue').length} / narration ${normalized.filter(item => item.kind === 'narration').length} / action_sync ${normalized.filter(item => item.kind === 'action_sync').length}），designed_pause ${pauses.length} 段`,
    metrics: { kinds: normalized.map(item => item.kind) } });

  const syncBindings = normalized.filter(item => item.kind === 'action_sync');
  const unbound = syncBindings.filter(item => !item.eventId);
  checks.push({ name: 'action_sync_binding', status: unbound.length ? 'fail' : 'pass',
    detail: unbound.length ? `${unbound.length} 条 action_sync 缺少 eventId` : `${syncBindings.length} 条 action_sync 全部显式绑定事件`,
    metrics: { total: syncBindings.length, unbound: unbound.map(item => item.index) } });

  const drifts = issues.filter(issue => issue.code === 'SYNC_DRIFT');
  const driftMax = Math.max(0, ...cues.filter(cue => cue.kind === 'action_sync').map(cue => cue.driftMs ?? 0));
  checks.push({ name: 'action_sync_drift', basis: 'RULE-SYNC',
    status: drifts.length || driftMax > actionSyncToleranceMs ? 'fail' : 'pass',
    detail: `action_sync 最大漂移 ${driftMax}ms（容差 ${actionSyncToleranceMs}ms）`,
    metrics: { driftMaxMs: driftMax, toleranceMs: actionSyncToleranceMs, violations: drifts } });

  const shotOverruns = issues.filter(issue => issue.code === 'SHOT_OVERRUN');
  checks.push({ name: 'dialogue_narration_anchor',
    status: shotOverruns.some(issue => issue.severity === 'fail') ? 'fail' : shotOverruns.length ? 'warn' : 'pass',
    detail: shotOverruns.length
      ? `${shotOverruns.length} 句越出镜头边界（容差 ${shotToleranceMs}ms）：${shotOverruns.map(issue => issue.message).join('；')}`
      : `dialogue/narration 按镜头+帧锚定（容差 ${shotToleranceMs}ms），不强制事件绑定`,
    metrics: { toleranceMs: shotToleranceMs, overruns: shotOverruns } });

  checks.push({ name: 'designed_pause', status: pauses.length ? 'pass' : 'skipped',
    detail: pauses.length
      ? `${designedSilence.length} 段设计停顿（共 ${round(designedSilence.reduce((sum, item) => sum + item.duration, 0))}s），理由已记录，不计漏字幕`
      : '本片没有声明 designed_pause',
    metrics: { intervals: designedSilence, count: pauses.length } });

  checks.push({ name: 'timeline_overflow', status: overflows.length ? 'fail' : 'pass',
    detail: overflows.length
      ? `${overflows.length} 句与时间轴不兼容：${overflows.map(item => `第 ${item.line + 1} 句实际 ${item.actualDuration}s / 可用 ${item.available}s`).join('；')}`
      : '全部语音按真实时长放进时间轴',
    metrics: { overflows } });

  const required = normalized.filter(item => item.kind !== 'designed_pause' && item.required);
  const subtitleChecks = subtitle?.requiredChecks ?? [];
  const missingRequired = required.filter(item => !subtitleChecks.some(check => check.line === item.index));
  checks.push({ name: 'required_lines', status: missingRequired.length ? 'fail' : 'pass',
    detail: `required 台词 ${required.length} 句，缺失字幕 ${missingRequired.length} 句（designed_pause 不进分母）`,
    metrics: { required: required.map(item => item.index), missing: missingRequired.map(item => item.index),
      denominator: subtitle?.denominator ?? null } });

  const gaps = subtitle && duration ? checkUndeclaredGaps({ parts: subtitle.parts, designedSilence, duration }) : null;
  checks.push({ name: 'undeclared_gaps', status: !gaps ? 'skipped' : gaps.ok ? 'pass' : 'fail',
    detail: gaps
      ? (gaps.gaps.length
        ? `${gaps.gaps.length} 个 ≥${TIMELINE_DEFAULTS.declaredGapSeconds}s 空档，未声明为设计留白的 ${gaps.gaps.filter(gap => !gap.coveredByDesignedSilence).length} 个`
        : `无 ≥${TIMELINE_DEFAULTS.declaredGapSeconds}s 空档`)
      : '无字幕策略，跳过空档检查',
    metrics: gaps?.gaps ?? null });

  const fail = checks.some(check => check.status === 'fail');
  const warn = checks.some(check => check.status === 'warn');
  return { schema: LINE_ANCHOR_SCHEMA, subtitlePolicy, timestamp: timestamp ?? null, checks,
    verdict: fail ? 'fail' : warn ? 'warn' : 'pass', overflows, issues,
    designedSilence, subtitleDenominator: subtitle?.denominator ?? 0 };
}
