/* 方案布局、台词/事件时间、字幕策略与版本差异。全部为原型计算，不调用后端。 */
import { clamp } from './util.js';

export function layoutPlan(plan) {
  if (!plan) return null;
  let cursor = 0;
  const shots = plan.shots.map((item, index) => {
    const start = cursor;
    const end = start + Number(item.duration || 0);
    cursor = end;
    return { ...item, index, start, end };
  });
  const events = (plan.events || []).map(event => {
    const target = shots.find(item => item.id === event.shotId);
    return { ...event, start: target ? target.start + Number(event.at || 0) : 0 };
  });
  const lines = (plan.lines || []).map((item, index) => {
    const target = shots.find(shot => shot.id === item.shotId);
    let start = target ? target.start + Number(item.at || 0) : 0;
    if (item.kind === 'action_sync' && item.eventId) {
      const anchor = events.find(event => event.id === item.eventId);
      if (anchor) start = anchor.start;
    }
    const duration = item.kind === 'designed_pause'
      ? Number(item.pauseDuration || 0)
      : Number(item.voiceDuration || 0);
    return { ...item, index, start, end: start + duration, shotStart: target?.start ?? 0 };
  });
  const total = cursor;
  return { ...plan, shots, events, lines, total, frames: Math.round(total * (plan.fps || 30)), fps: plan.fps || 30 };
}

export function cueList(plan, mode = 'full') {
  if (!plan) return [];
  const laid = plan.shots ? plan : layoutPlan(plan);
  const included = laid.lines.filter(item => {
    if (item.kind === 'designed_pause') return false;
    if (mode === 'off') return false;
    if (mode === 'full') return true;
    if (mode === 'dialogue_only') return item.kind === 'dialogue' || item.kind === 'action_sync';
    if (mode === 'intent_only') return item.subtitleRequired === true;
    return false;
  });
  return included.map((item, index) => {
    const next = included[index + 1];
    const maxEnd = next ? Math.max(item.start + 0.8, next.start - 0.08) : laid.total - 0.2;
    return {
      id: `cue-${item.id}`,
      lineId: item.id,
      text: item.text,
      start: item.start,
      end: clamp(item.end, item.start + 0.8, Math.max(item.start + 0.8, maxEnd)),
      kind: item.kind,
      speaker: item.speaker,
    };
  });
}

export function cueAt(cues, time) {
  return cues.find(cue => time >= cue.start && time <= cue.end) || null;
}

export function requiredLineStats(plan, policy = { mode: 'full' }) {
  if (!plan) return { required: 0, optional: 0, excluded: 0, matched: 0, missing: 0, orphan: 0, duplicate: 0, mismatch: 0, rate: 0 };
  const laid = plan.shots ? plan : layoutPlan(plan);
  const voiceLines = laid.lines.filter(item => item.kind !== 'designed_pause' && item.text);
  const required = voiceLines.filter(item => {
    if (policy.mode === 'off') return false;
    if (policy.mode === 'full') return true;
    if (policy.mode === 'dialogue_only') return item.kind === 'dialogue' || item.kind === 'action_sync';
    if (policy.mode === 'intent_only') return item.subtitleRequired === true;
    return false;
  });
  const cues = cueList(laid, policy.mode);
  const matched = required.filter(item => cues.some(cue => cue.lineId === item.id)).length;
  const missing = required.length - matched;
  const requiredCues = cues.filter(cue => required.some(item => item.id === cue.lineId));
  const orphan = cues.filter(cue => !required.some(item => item.id === cue.lineId)).length;
  const duplicate = Math.max(0, requiredCues.length - new Set(requiredCues.map(cue => cue.lineId)).size);
  const mismatch = 0;
  const pauses = laid.lines.filter(item => item.kind === 'designed_pause').length;
  return {
    required: required.length, optional: Math.max(0, voiceLines.length - required.length), excluded: pauses,
    matched, missing, orphan, duplicate, mismatch, rate: required.length ? requiredCues.length / required.length : 1,
  };
}

export function scriptLineStats(lines = [], mode = 'full') {
  const voice = lines.filter(item => item.kind !== 'designed_pause' && item.text);
  const required = voice.filter(item => {
    if (mode === 'off') return false;
    if (mode === 'full') return true;
    if (mode === 'dialogue_only') return item.kind === 'dialogue' || item.kind === 'action_sync';
    if (mode === 'intent_only') return item.subtitleRequired === true;
    return false;
  });
  const excluded = lines.filter(item => item.kind === 'designed_pause').length;
  return { required: required.length, optional: Math.max(0, voice.length - required.length), excluded };
}

export function findShotAt(plan, time) {
  if (!plan) return null;
  return plan.shots.find(shot => time >= shot.start && time < shot.end) || plan.shots[plan.shots.length - 1] || null;
}

export function shotById(plan, shotId) {
  return plan?.shots?.find(shot => shot.id === shotId) || null;
}

export function lineById(plan, lineId) {
  return plan?.lines?.find(item => item.id === lineId) || null;
}

export function diffPlans(parent, child) {
  if (!parent || !child) return { rows: [], changed: [] };
  const p = parent.shots ? parent : layoutPlan(parent);
  const c = child.shots ? child : layoutPlan(child);
  const rows = [];
  const first = p.shots[0];
  const parentById = new Map(p.shots.map(shot => [shot.id, shot]));
  for (const shot of c.shots) {
    const before = parentById.get(shot.id);
    const durationDelta = Number((shot.duration - (before?.duration || 0)).toFixed(2));
    const startDelta = Number((shot.start - (before?.start || 0)).toFixed(2));
    const contentChanged = before && (before.title !== shot.title || before.description !== shot.description);
    if (durationDelta || startDelta || contentChanged) {
      rows.push({
        id: shot.id, title: shot.title, beforeStart: before?.start ?? 0, afterStart: shot.start,
        beforeDuration: before?.duration ?? 0, afterDuration: shot.duration,
        startDelta, durationDelta, contentChanged,
      });
    }
  }
  const parentLineIds = new Set(p.lines.map(item => item.id));
  const linesChanged = c.lines.filter(item => {
    const before = p.lines.find(line => line.id === item.id);
    if (!before) return true;
    return Math.abs(before.start - item.start) > 0.05 || Math.abs(before.end - item.end) > 0.05;
  }).map(item => {
    const before = p.lines.find(line => line.id === item.id);
    return {
      id: item.id, text: item.text, kind: item.kind, speaker: item.speaker,
      beforeStart: before?.start ?? 0, afterStart: item.start,
      delta: Number((item.start - (before?.start || 0)).toFixed(2)),
    };
  });
  return {
    rows, changed: rows.map(row => row.id), linesChanged,
    totalBefore: p.total, totalAfter: c.total,
    note: '只改目标镜头；其余镜头内容保留，时间起点按累计时长平移。',
  };
}

export function shotCount(plan) { return plan?.shots?.length || 0; }

export function formatShotRange(shot) {
  return `${shot.start.toFixed(1)}–${shot.end.toFixed(1)}s`;
}
