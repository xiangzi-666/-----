/**
 * 字幕解析与"预期台词 / 时间锚点"对齐。
 *
 * 本模块只读取 SRT（生产链实际烧录的那一份），不重复 FFmpeg 分析：
 * 静音、音画漂移、字幕时间轴合法性仍由 review-runtime(L1) 调用 video-service 完成。
 * 这里补的是 L1 明确不做、但验收基线（VID-02 / RULE-SUB / RULE-SYNC）要求的部分：
 *   1) 字幕是否存在（含烧录字幕的来源证据）；
 *   2) 预期台词是否都被字幕覆盖；
 *   3) 台词起始是否落在语义事件锚点上（例如"按下按钮"必须出现在真实按压时刻）。
 */

const TIME = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/;

function toMs(h, m, s, ms) {
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
}

/** 归一化字幕文本，仅用于配对，不改变展示文本。 */
export function normalizeText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/[。，、；：！？…—·"'“”‘’（）()《》<>!?,.;:]/g, '')
    .toLowerCase();
}

/**
 * 解析 SRT。容忍 BOM、CRLF、缺序号、序号乱序；时间轴无法解析的块会被记录而不参与判定。
 * @returns {{cues: Array<{index:number,start:number,end:number,text:string}>, problems: string[]}}
 */
export function parseSrt(source) {
  const problems = [];
  const text = String(source ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n{2,}/).map(block => block.trim()).filter(Boolean);
  const cues = [];
  for (const [offset, block] of blocks.entries()) {
    const lines = block.split('\n');
    let stamp = -1;
    let match = null;
    for (let index = 0; index < lines.length; index += 1) {
      match = TIME.exec(lines[index]);
      if (match) { stamp = index; break; }
    }
    if (!match) {
      problems.push(`第 ${offset + 1} 块没有可解析的时间轴`);
      continue;
    }
    const start = toMs(match[1], match[2], match[3], match[4]);
    const end = toMs(match[5], match[6], match[7], match[8]);
    const body = lines.slice(stamp + 1).join('\n').trim();
    if (!body) {
      problems.push(`第 ${offset + 1} 块字幕正文为空`);
      continue;
    }
    if (end <= start) problems.push(`第 ${offset + 1} 块出点早于入点`);
    cues.push({ index: cues.length, start, end, text: body });
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return { cues, problems };
}

/** 字幕时间覆盖率：并集时长占全片时长的比例，以及未被覆盖的间隙。 */
export function coverage(cues, durationSeconds, { minGapMs = 1500 } = {}) {
  const durationMs = Math.max(0, Math.round(Number(durationSeconds) * 1000));
  const intervals = cues
    .map(cue => [Math.max(0, cue.start), Math.min(durationMs || cue.end, cue.end)])
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of intervals) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  const covered = merged.reduce((sum, [start, end]) => sum + (end - start), 0);
  const gaps = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) gaps.push({ start: cursor, end: start });
    cursor = Math.max(cursor, end);
  }
  if (durationMs > cursor) gaps.push({ start: cursor, end: durationMs });
  const significant = gaps
    .filter(gap => gap.end - gap.start >= minGapMs)
    .map(gap => ({ start: gap.start, end: gap.end, duration: gap.end - gap.start }));
  return {
    duration_ms: durationMs,
    covered_ms: covered,
    ratio: durationMs ? covered / durationMs : 0,
    gaps: significant,
    largest_gap_ms: gaps.reduce((max, gap) => Math.max(max, gap.end - gap.start), 0),
  };
}

function frameOf(ms, fps) {
  if (!Number.isFinite(fps) || fps <= 0) return null;
  return Math.floor(Math.round(Number(ms) * fps / 1000));
}

function issue({ basis, severity, kind, description, suggestion, evidence, location, needsHuman = false, confidence = 0.9 }) {
  return {
    severity, category: basis === 'RULE-SYNC' ? 'sync' : 'subtitle', layer: 1,
    description, evidence: { kind, ...evidence }, basis, suggestion,
    needs_human: needsHuman, confidence, location: location ?? {},
  };
}

/**
 * 把字幕与"预期台词 + 时间锚点"做配对。锚点优先取用户在制作台显式填写的 starts，
 * 其次取 job.input.subtitleAnchors / 任务目录 subtitle-anchors.json；都没有时只做存在性与覆盖率判定。
 *
 * line-anchor/1：容差按台词类型分开——action_sync 用 toleranceMs（默认 1000ms，RULE-SYNC）；
 * dialogue/narration 用 shotToleranceMs（镜头/帧锚点容差）；不做统一 eventId 门禁。
 * subtitlePolicy = 'off' 时只做配对与 orphan 检查，不做覆盖率；designed_pause 不应出现在 expected 里。
 *
 * @param {object} args
 * @param {Array} args.cues
 * @param {Array<{line:number,text:string,expectedStart?:number,expectedEnd?:number,eventId?:string,shotId?:string,kind?:string,toleranceMs?:number,source?:string}>} args.expected
 * @param {number} args.fps
 * @param {number} args.duration 秒
 * @param {object|null} args.subtitlePresence {present:boolean, source:'burned_srt'|'external_srt'|'subtitle_stream'|'none', burnIn:boolean}
 * @param {number} args.toleranceMs 语义事件对齐容差（action_sync 默认）
 * @param {number} args.shotToleranceMs dialogue/narration 镜头容差（默认 700ms）
 * @param {'full'|'dialogue_only'|'intent_only'|'off'|null} args.subtitlePolicy 项目字幕策略；null 保持旧行为
 * @param {boolean} args.checkOrphans 是否把"未匹配任何预期台词的字幕条"记为 orphan（默认关，保持兼容）
 */
export function checkSubtitleAndAnchors({
  cues, expected = [], fps = 30, duration = 0, subtitlePresence = { present: false, source: 'none', burnIn: false },
  toleranceMs = 1000, coverageMinRatio = 0.5, requireSubtitle = expected.length > 0,
  shotToleranceMs = 700, subtitlePolicy = null, checkOrphans = false,
}) {
  const issues = [];
  const reused = [];
  if (!subtitlePresence.present) {
    if (!requireSubtitle) {
      return { issues: [], matched: [], unmatched: [], coverage: null, skipped: '无台词且不要求字幕，按无字幕片处理' };
    }
    issues.push(issue({
      basis: 'RULE-SUB', severity: 'blocker', kind: 'missing',
      description: '规范要求字幕，但成片没有字幕流、没有外挂 SRT，也没有烧录记录。',
      suggestion: '补齐 SRT 并重新烧录/混流后重新导出。',
      evidence: { subtitle_presence: subtitlePresence, cue_count: cues.length },
      location: { track: 'subtitle' },
      confidence: 0.99,
    }));
    return { issues, matched: [], unmatched: expected.map(item => item.line) };
  }

  const matched = [];
  const matchedCueIndexes = new Set();
  const unmatched = [];
  for (const item of expected) {
    const normalized = normalizeText(item.text);
    if (!normalized) continue;
    let index = cues.findIndex((cue, cueIndex) => !matchedCueIndexes.has(cueIndex) && normalizeText(cue.text) === normalized);
    if (index < 0) {
      index = cues.findIndex((cue, cueIndex) => !matchedCueIndexes.has(cueIndex)
        && (normalizeText(cue.text).includes(normalized) || normalized.includes(normalizeText(cue.text))));
    }
    if (index < 0) {
      unmatched.push(item.line);
      issues.push(issue({
        basis: 'RULE-SUB', severity: 'critical', kind: 'expected_line',
        description: `预期台词第 ${item.line + 1} 句没有出现在字幕里：「${item.text}」。`,
        suggestion: '确认该句是否被删改；若保留台词，补回字幕并重新烧录。',
        evidence: { line: item.line, text: item.text, anchors: item.expectedStart ?? null, subtitle_source: subtitlePresence.source },
        location: { time_start_ms: item.expectedStart != null ? Math.round(item.expectedStart * 1000) : null, track: 'subtitle', shot_id: item.shotId ?? null },
        confidence: 0.95,
      }));
      continue;
    }
    const cue = cues[index];
    matchedCueIndexes.add(index);
    matched.push({ line: item.line, cueIndex: index, start: cue.start, text: cue.text });
    if (item.expectedStart == null) continue;
    // line-anchor/1：容差按台词类型取值。basis 兼容旧数据：无 kind（事件锚点语义）仍记 RULE-SYNC，
    // 显式 dialogue/narration 属于镜头容差判定，记 RULE-SUB。
    const itemTolerance = item.toleranceMs != null ? item.toleranceMs
      : item.kind === 'action_sync' ? toleranceMs
      : item.kind === 'dialogue' || item.kind === 'narration' ? shotToleranceMs
      : toleranceMs;
    const basis = item.kind === 'dialogue' || item.kind === 'narration' ? 'RULE-SUB' : 'RULE-SYNC';
    const drift = cue.start - Math.round(item.expectedStart * 1000);
    if (Math.abs(drift) > itemTolerance) {
      const shot = item.shotId ?? null;
      issues.push(issue({
        basis, severity: 'critical', kind: 'event_anchor',
        description: `第 ${item.line + 1} 句${item.kind ? `（${item.kind}）` : ''}「${item.text}」字幕出现在 ${(cue.start / 1000).toFixed(2)}s，`
          + `但对应锚点在 ${Number(item.expectedStart).toFixed(2)}s，错位 ${(Math.abs(drift) / 1000).toFixed(2)}s（容差 ${(itemTolerance / 1000).toFixed(2)}s）。`,
        suggestion: item.kind === 'action_sync'
          ? '按事件真实发生时刻重排台词并重新配音/烧录；必要时缩短前一句或插入停顿。'
          : '按镜头/帧锚点核对台词起点；若是设计留白请显式声明 designed_pause。',
        evidence: {
          line: item.line, text: item.text, drift_ms: drift,
          expected_start_ms: Math.round(item.expectedStart * 1000), actual_start_ms: cue.start,
          tolerance_ms: itemTolerance, line_kind: item.kind ?? null,
          event_id: item.eventId ?? null, anchor_source: item.source ?? 'unknown',
        },
        location: {
          time_start_ms: cue.start, time_end_ms: cue.end,
          frame_start: frameOf(cue.start, fps), frame_end: frameOf(cue.end, fps),
          shot_id: shot, track: 'both',
        },
        confidence: 0.95,
      }));
    } else {
      reused.push({ line: item.line, cue_start_ms: cue.start, expected_start_ms: Math.round(item.expectedStart * 1000), shot_id: item.shotId ?? null });
    }
  }

  // line-anchor/1：orphan 字幕（出现在成片里却不属于任何预期台词）默认只在显式开启时记 issue。
  if (checkOrphans && subtitlePolicy !== 'off' && expected.length) {
    for (const [cueIndex, cue] of cues.entries()) {
      if (matchedCueIndexes.has(cueIndex)) continue;
      issues.push(issue({
        basis: 'RULE-SUB', severity: 'major', kind: 'orphan',
        description: `字幕条「${cue.text}」(${(cue.start / 1000).toFixed(2)}s) 没有对应任何预期台词，疑似错配或占位字幕。`,
        suggestion: '核对字幕来源；禁止用无意义字幕凑覆盖率。',
        evidence: { cue_index: cueIndex, text: cue.text, subtitle_source: subtitlePresence.source, policy: subtitlePolicy ?? 'unknown' },
        location: { time_start_ms: cue.start, time_end_ms: cue.end, track: 'subtitle' },
        confidence: 0.9,
      }));
    }
  }

  // 覆盖率只在有台词时判断；subtitle_policy=off 时成片本就不带字幕，不做覆盖率与空档判定。
  // 空档是否合法由设计留白（designed_pause）声明决定，不设跨作品统一覆盖率。
  if (expected.length && duration > 0 && subtitlePolicy !== 'off') {
    const report = coverage(cues, duration);
    if (report.ratio < coverageMinRatio) {
      issues.push(issue({
        basis: 'RULE-SUB', severity: 'major', kind: 'coverage',
        description: `字幕只覆盖 ${(report.ratio * 100).toFixed(0)}% 的成片（${(report.covered_ms / 1000).toFixed(2)}s/${duration.toFixed(2)}s），`
          + `最长空档 ${(report.largest_gap_ms / 1000).toFixed(2)}s。`,
        suggestion: '复核后半段是否漏挂字幕；若为设计留白，请人工确认后放行。',
        evidence: { coverage: report, min_ratio: coverageMinRatio, subtitle_source: subtitlePresence.source, burn_in: subtitlePresence.burnIn },
        location: { track: 'subtitle' },
        needsHuman: true,
        confidence: 0.85,
      }));
    }
  }
  return { issues, matched, unmatched,
    coverage: expected.length && duration > 0 && subtitlePolicy !== 'off' ? coverage(cues, duration) : null };
}
