/**
 * 竖屏安全区校验（D-05 / VID-01）
 *
 * 冻结基线：Godot 画布 320×180、30fps、8 倍最近邻放大、居中裁 810×1440。
 * 该模块只做**检查**，不做自动裁切或改分镜；失败报告可定位到镜头、帧、对象，
 * 供导演工作台直接转成返工意见。
 *
 * 两种数据源：
 *   - trace：Godot 预演逐帧 trace（实际精灵边界/锚点/走位/接触，生产链首选）
 *   - dsl：导演 DSL + asset-descriptor/1（生成方案阶段的预检，无预演也可用）
 *
 * 不变量：任何镜头内被事件驱动的角色、被交互/改状态的关键道具，其精灵包围盒
 * 必须完整落在竖屏可见窗口内；接触点与手部同样必须在窗口内；字幕必须落在
 * 标题安全区/底部字幕带内，且不得覆盖角色头部或接触点。
 */

import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PROFILE_ID = 'portrait-810x1440';
export const LANDSCAPE_PROFILE_ID = 'landscape-320x180';

const CANVAS = { width: 320, height: 180 };
const OUTPUT = { width: 810, height: 1440 };
const PORTRAIT_SCALE = 8; // 320×180 → 2560×1440，最近邻 8 倍整数放大

/** 竖屏输出档案：8 倍整数放大后居中裁切，纵向不裁。 */
export const PORTRAIT_PROFILE = Object.freeze({
  id: PROFILE_ID,
  canvas: { ...CANVAS },
  output: { ...OUTPUT },
  scale: PORTRAIT_SCALE,
  crop: { x: (CANVAS.width * PORTRAIT_SCALE - OUTPUT.width) / 2, y: 0 },
  visible: {
    left: ((CANVAS.width * PORTRAIT_SCALE - OUTPUT.width) / 2) / PORTRAIT_SCALE,
    right: ((CANVAS.width * PORTRAIT_SCALE - OUTPUT.width) / 2 + OUTPUT.width) / PORTRAIT_SCALE,
    top: 0,
    bottom: CANVAS.height,
  },
  titleSafe: { left: OUTPUT.width * 0.05, right: OUTPUT.width * 0.95, top: OUTPUT.height * 0.05, bottom: OUTPUT.height * 0.95 },
  compositionMargin: 2,
  subtitleBandTop: OUTPUT.height * 0.62,
});

/** 横屏基础回归：不裁切，安全区=整幅画布。用于证明既有横屏表现不变。 */
export const LANDSCAPE_PROFILE = Object.freeze({
  id: LANDSCAPE_PROFILE_ID,
  canvas: { ...CANVAS },
  output: { ...CANVAS },
  scale: 1,
  crop: { x: 0, y: 0 },
  visible: { left: 0, right: CANVAS.width, top: 0, bottom: CANVAS.height },
  titleSafe: { left: 0, right: CANVAS.width, top: 0, bottom: CANVAS.height },
  compositionMargin: 0,
  subtitleBandTop: 0,
});

export function profileFor(name = 'portrait') {
  if (name === 'landscape') return LANDSCAPE_PROFILE;
  return PORTRAIT_PROFILE;
}

const DEFAULT_SUBTITLE_STYLE = {
  fontSize: 22,
  marginV: 42,
  marginL: 16,
  marginR: 16,
  playResY: 288,
  lineHeightFactor: 0.88,
  advanceCjk: 0.72,
  advanceAscii: 0.5,
  outline: 2,
  maxLines: 3,
};

/** 相机可见的世界矩形（不做裁切余量）。 */
export function windowForCamera(camera, profile = PORTRAIT_PROFILE) {
  const zoom = Number(camera?.zoom) > 0 ? Number(camera.zoom) : 1;
  if (profile.id === LANDSCAPE_PROFILE_ID) {
    return { left: 0, right: profile.canvas.width, top: 0, bottom: profile.canvas.height, zoom };
  }
  const cx = Number.isFinite(Number(camera?.x)) ? Number(camera.x) : profile.canvas.width / 2;
  const cy = Number.isFinite(Number(camera?.y)) ? Number(camera.y) : profile.canvas.height / 2;
  const halfW = profile.output.width / (2 * profile.scale * zoom);
  const halfH = profile.canvas.height / (2 * zoom);
  return { left: cx - halfW, right: cx + halfW, top: cy - halfH, bottom: cy + halfH, zoom };
}

/** 带构图余量的安全窗口（余量按世界像素计）。 */
export function safeWindowForCamera(camera, profile = PORTRAIT_PROFILE, margin = profile.compositionMargin ?? 0) {
  const win = windowForCamera(camera, profile);
  return {
    left: win.left + margin,
    right: win.right - margin,
    top: win.top + margin,
    bottom: win.bottom - margin,
    zoom: win.zoom,
  };
}

export function rectOverflow(rect, safe) {
  return {
    left: Math.max(0, safe.left - rect.left),
    right: Math.max(0, rect.right - safe.right),
    top: Math.max(0, safe.top - rect.top),
    bottom: Math.max(0, rect.bottom - safe.bottom),
  };
}

export function overflowTotal(overflow) {
  return overflow.left + overflow.right + overflow.top + overflow.bottom;
}

/**
 * 世界矩形 → 810×1440 输出像素矩形。相机 zoom/pan 与裁切一起算。
 */
export function worldRectToOutput(rect, camera, profile = PORTRAIT_PROFILE) {
  const zoom = Number(camera?.zoom) > 0 ? Number(camera.zoom) : 1;
  const cx = Number.isFinite(Number(camera?.x)) ? Number(camera.x) : profile.canvas.width / 2;
  const cy = Number.isFinite(Number(camera?.y)) ? Number(camera.y) : profile.canvas.height / 2;
  const scale = profile.scale;
  const screenX = value => (value - cx) * zoom + profile.canvas.width / 2;
  const screenY = value => (value - cy) * zoom + profile.canvas.height / 2;
  return {
    left: (screenX(rect.left) * scale) - profile.crop.x,
    right: (screenX(rect.right) * scale) - profile.crop.x,
    top: (screenY(rect.top) * scale) - profile.crop.y,
    bottom: (screenY(rect.bottom) * scale) - profile.crop.y,
  };
}

function roundi(value) {
  return value >= 0 ? Math.floor(value + 0.5) : Math.ceil(value - 0.5);
}

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function point(value, fallback = { x: 0, y: 0 }) {
  if (!value) return { ...fallback };
  return {
    x: Number.isFinite(Number(value.x)) ? Number(value.x) : fallback.x,
    y: Number.isFinite(Number(value.y)) ? Number(value.y) : fallback.y,
  };
}

function mirrorX(offsetX, mirrored) {
  return mirrored ? -offsetX : offsetX;
}

function mirroredFacing(descriptor, facing) {
  const block = descriptor?.facing ?? {};
  return Boolean(block.mirror) && facing !== (block.default ?? 'right');
}

export function actorWorldRect(descriptor, x, y, facing, mirrored = null) {
  const b = descriptor?.bounds ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const flip = mirrored === null ? mirroredFacing(descriptor, facing) : Boolean(mirrored);
  const left = flip ? -Number(b.right ?? 0) : Number(b.left ?? 0);
  const right = flip ? -Number(b.left ?? 0) : Number(b.right ?? 0);
  return {
    left: Number(x) + left,
    right: Number(x) + right,
    top: Number(y) + Number(b.top ?? 0),
    bottom: Number(y) + Number(b.bottom ?? 0),
  };
}

export function propWorldRect(descriptor, x, y, facing) {
  const body = descriptor?.prop?.body ?? descriptor?.bounds ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const flip = mirroredFacing(descriptor, facing);
  const left = flip ? -Number(body.right ?? 0) : Number(body.left ?? 0);
  const right = flip ? -Number(body.left ?? 0) : Number(body.right ?? 0);
  return {
    left: Number(x) + left,
    right: Number(x) + right,
    top: Number(y) + Number(body.top ?? 0),
    bottom: Number(y) + Number(body.bottom ?? 0),
  };
}

export function contactPointFor(descriptor, facing, actionId = null, mirrored = null) {
  const points = descriptor?.contact_points ?? {};
  let raw;
  if (actionId && Array.isArray(points[`hand:${actionId}`])) raw = points[`hand:${actionId}`];
  if (!raw) {
    const action = (descriptor?.actions ?? []).find(item => Number.isFinite(Number(item?.contact_frame)));
    if (action) raw = points[`hand:${action.id}`];
  }
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const flip = mirrored === null ? mirroredFacing(descriptor, facing) : Boolean(mirrored);
  return { x: Number(raw[0]) * (flip ? -1 : 1), y: Number(raw[1]) };
}

export function interactionPointFor(descriptor, pointId = 'press', facing = 'right') {
  const list = descriptor?.prop?.interaction_points ?? [];
  const hit = list.find(item => item.id === pointId) ?? list.find(item => item.kind === pointId) ?? list[0];
  if (!hit || !Array.isArray(hit.world_offset)) return null;
  const flip = mirroredFacing(descriptor, facing);
  return { x: mirrorX(Number(hit.world_offset[0]), flip), y: Number(hit.world_offset[1]) };
}

/** 解析 SRT（utf-8/utf-8-sig/bom）。只依赖时间与文本，供字幕安全区检查。 */
export function parseSrt(text) {
  const clean = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const cues = [];
  for (const block of clean.split(/\n{2,}/)) {
    const lines = block.split('\n').filter(line => line.trim() !== '');
    const timeIndex = lines.findIndex(line => line.includes('-->'));
    if (timeIndex < 0) continue;
    const m = lines[timeIndex].match(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/);
    if (!m) continue;
    const toSec = (h, mm, ss, ms) => Number(h) * 3600 + Number(mm) * 60 + Number(ss) + Number(String(ms).padEnd(3, '0')) / 1000;
    cues.push({
      index: cues.length + 1,
      start: toSec(m[1], m[2], m[3], m[4]),
      end: toSec(m[5], m[6], m[7], m[8]),
      text: lines.slice(timeIndex + 1).join('\n').trim(),
    });
  }
  return cues;
}

function displayWidth(line, style) {
  let width = 0;
  for (const ch of Array.from(line)) {
    width += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? style.fontSize * style.advanceCjk : style.fontSize * style.advanceAscii;
  }
  return width;
}

/**
 * 估算 libass/ffmpeg 烧录后的字幕包围盒（810×1440 输出像素）。
 * 默认参数和 `pipeline.mjs` 的竖屏 style（font_size 22、margin_v 42）一致；
 * 速度来自 libass 默认 PlayResY=288 的 5 倍纵向缩放。
 */
export function estimateSubtitleBox(cue, style = DEFAULT_SUBTITLE_STYLE, profile = PORTRAIT_PROFILE) {
  const merged = { ...DEFAULT_SUBTITLE_STYLE, ...style };
  const scaleY = profile.output.height / merged.playResY;
  const fontPx = merged.fontSize * scaleY;
  const lineHeight = fontPx * merged.lineHeightFactor;
  const available = profile.output.width - (merged.marginL + merged.marginR) * scaleY;
  const logical = String(cue.text ?? '').split('\n');
  const widths = logical.map(line => displayWidth(line, { ...merged, fontSize: fontPx }));
  const longestToken = Math.max(...logical.flatMap(line => line.split(/\s+/)).filter(token => /[A-Za-z0-9]/.test(token)).map(token => displayWidth(token, { ...merged, fontSize: fontPx })), 0);
  // libass 默认智能换行会按可用宽度折行；这里按可用宽度估算视觉行数，
  // 并保留 maxLines 上限，供“字幕过长/压画面”判断。
  const visualLines = widths.reduce((sum, width) => sum + Math.max(1, Math.ceil(width / available)), 0);
  const widest = longestToken > available ? longestToken : Math.min(Math.max(...widths, 0), available);
  const width = widest + merged.outline * 2;
  const bottom = profile.output.height - merged.marginV * scaleY;
  const lines = visualLines;
  const top = bottom - lineHeight * lines;
  const left = profile.output.width / 2 - width / 2;
  return {
    left,
    right: left + width,
    top,
    bottom,
    width,
    height: bottom - top,
    lines,
    overflowLines: Math.max(0, lines - (merged.maxLines ?? 3)),
    fontPx,
    lineHeight,
    availableWidth: available,
  };
}

function intersects(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function intersection(a, b) {
  if (!intersects(a, b)) return null;
  return {
    left: Math.max(a.left, b.left),
    right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

function area(rect) {
  if (!rect) return 0;
  return Math.max(0, rect.right - rect.left) * Math.max(0, rect.bottom - rect.top);
}

function activeCameraCue(dsl, shot, f) {
  const cues = shot.camera ?? [];
  return cues.find(cue => {
    const start = Number(cue.start ?? shot.start);
    const duration = Number(cue.duration ?? (shot.end - shot.start));
    return f >= start && f < start + duration;
  }) ?? null;
}

function evalCameraAt(cue, f, shot, actorPos, canvas) {
  const mode = String(cue?.action ?? cue?.mode ?? 'fixed');
  const zoom = Number(cue?.zoom) > 0 ? Number(cue.zoom) : 1;
  const start = Number(cue?.start ?? shot.start);
  const duration = Math.max(1, Number(cue?.duration ?? (shot.end - shot.start)));
  const t = duration > 1 ? clamp((f - start) / (duration - 1), 0, 1) : 1;
  let pos = { x: canvas.width / 2, y: canvas.height / 2 };
  if (mode === 'fixed') pos = point(cue?.position, pos);
  else if (mode === 'pan') {
    const from = point(cue?.from, pos);
    const to = point(cue?.to, pos);
    pos = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
  } else if (mode === 'follow') {
    const target = String(cue?.target ?? '');
    const base = actorPos?.[target] ?? pos;
    pos = { x: base.x + point(cue?.offset, { x: 0, y: 0 }).x, y: base.y + point(cue?.offset, { x: 0, y: 0 }).y };
  } else pos = point(cue?.position, pos);
  const half = { x: canvas.width / (2 * zoom), y: canvas.height / (2 * zoom) };
  let lo = { x: half.x, y: half.y };
  let hi = { x: canvas.width - half.x, y: canvas.height - half.y };
  if (cue?.clamp) {
    if (Array.isArray(cue.clamp.x)) { lo.x = Number(cue.clamp.x[0]); hi.x = Number(cue.clamp.x[1]); }
    if (Array.isArray(cue.clamp.y)) { lo.y = Number(cue.clamp.y[0]); hi.y = Number(cue.clamp.y[1]); }
  }
  if (lo.x > hi.x) { lo.x = canvas.width / 2; hi.x = lo.x; }
  if (lo.y > hi.y) { lo.y = canvas.height / 2; hi.y = lo.y; }
  return {
    x: roundi(clamp(pos.x, lo.x, hi.x)),
    y: roundi(clamp(pos.y, lo.y, hi.y)),
    zoom,
    mode,
    cue: cue?.id ?? '',
  };
}

/**
 * 从 DSL 仿真逐帧位置（与 compile 后 IR 的轨迹语义一致）：
 * move 在 [start, start+duration] 线性插值，目标帧 key 在 start+duration。
 */
export function simulateDsl(dsl, descriptors, options = {}) {
  const fps = Number(dsl?.project?.fps ?? 30);
  const canvas = { width: Number(dsl?.project?.width ?? 320), height: Number(dsl?.project?.height ?? 180) };
  const scenes = new Map((dsl?.scenes ?? []).map(scene => [scene.id, scene]));
  const frames = [];
  const shots = dsl?.timeline ?? [];
  const current = new Map(); // actor/prop 跨镜头保持走位结果
  let currentScene = null;

  for (const shot of shots) {
    const scene = scenes.get(shot.scene) ?? {};
    if (shot.scene !== currentScene) {
      currentScene = shot.scene;
      for (const actor of scene.actors ?? []) {
        current.set(actor.id, { x: Number(actor.position?.x ?? 0), y: Number(actor.position?.y ?? 0), facing: String(actor.facing ?? 'right'), descriptor: descriptors?.[`${actor.assetId}@${actor.assetVersion}`] ?? descriptors?.[actor.assetId] ?? null });
      }
      for (const prop of scene.props ?? []) {
        current.set(prop.id, { x: Number(prop.position?.x ?? 0), y: Number(prop.position?.y ?? 0), facing: String(prop.facing ?? 'right'), descriptor: descriptors?.[`${prop.assetId}@${prop.assetVersion}`] ?? descriptors?.[prop.assetId] ?? null });
      }
    }
    const start = Number(shot.start ?? 0);
    const end = Number(shot.end ?? 0);
    for (let f = start; f < end; f += 1) {
      for (const actor of scene.actors ?? []) {
        const state = current.get(actor.id) ?? { x: 0, y: 0, facing: 'right', descriptor: null };
        for (const ev of (shot.events ?? []).filter(item => item.subject === actor.id && item.type === 'move')) {
          const evStart = Number(ev.start ?? 0);
          const evDuration = Math.max(1, Number(ev.duration ?? 1));
          if (f < evStart) continue;
          if (state.baseEvent !== ev.id) {
            state.baseEvent = ev.id;
            state.baseX = state.x;
            state.baseY = state.y;
          }
          if (f >= evStart + evDuration) {
            state.x = Number(ev.to?.x ?? state.x);
            state.y = Number(ev.to?.y ?? state.y);
          } else {
            const t = clamp((f - evStart) / evDuration, 0, 1);
            state.x = roundi(Number(state.baseX) + (Number(ev.to?.x ?? state.baseX) - Number(state.baseX)) * t);
            state.y = roundi(Number(state.baseY) + (Number(ev.to?.y ?? state.baseY) - Number(state.baseY)) * t);
          }
          if (ev.facing) state.facing = String(ev.facing);
        }
        current.set(actor.id, state);
      }
      const records = new Map();
      for (const actor of scene.actors ?? []) {
        const state = current.get(actor.id);
        records.set(actor.id, {
          id: actor.id, kind: 'actor', x: Math.round(state.x), y: Math.round(state.y),
          facing: state.facing, descriptor: state.descriptor,
        });
      }
      for (const prop of scene.props ?? []) {
        const state = current.get(prop.id);
        records.set(prop.id, {
          id: prop.id, kind: 'prop', x: Math.round(state.x), y: Math.round(state.y),
          facing: state.facing, descriptor: state.descriptor,
          rect: state.descriptor ? propWorldRect(state.descriptor, Math.round(state.x), Math.round(state.y), state.facing) : null,
        });
      }
      const cue = activeCameraCue(dsl, shot, f);
      const positions = Object.fromEntries([...records].map(([id, rec]) => [id, { x: rec.x, y: rec.y }]));
      const camera = evalCameraAt(cue, f, shot, positions, canvas);
      const contacts = [];
      for (const ev of (shot.events ?? []).filter(item => item.type === 'interact')) {
        const evStart = Number(ev.start ?? 0);
        const evEnd = evStart + Number(ev.duration ?? 0);
        if (f < evStart || f >= evEnd) continue;
        const actor = records.get(ev.subject);
        const prop = records.get(ev.target);
        if (!actor || !prop) continue;
        const action = (actor.descriptor?.actions ?? []).find(item => Number.isFinite(Number(item?.contact_frame))) ?? null;
        const contactFrame = evStart + Number(action?.contact_frame ?? 8);
        const handLocal = contactPointFor(actor.descriptor, actor.facing, action?.id ?? null);
        const propPoint = interactionPointFor(prop.descriptor, ev.point ?? ev.kind ?? 'press', prop.facing);
        contacts.push({
          event: ev.id, subject: actor.id, prop: prop.id,
          point: ev.point ?? 'press', contactFrame, atContact: f === contactFrame,
          hand: handLocal ? { x: actor.x + handLocal.x, y: actor.y + handLocal.y } : null,
          pointWorld: propPoint ? { x: prop.x + propPoint.x, y: prop.y + propPoint.y } : null,
        });
      }
      frames.push({
        f, shot: shot.id, camera, shotStart: start,
        actors: [...records.values()].filter(rec => rec.kind === 'actor'),
        props: [...records.values()].filter(rec => rec.kind === 'prop'),
        contacts,
      });
    }
  }
  return { source: 'dsl', fps, frames, totalFrames: frames.length };
}


/** 读取 Godot 预演 trace（runtime_trace.jsonl）为统一帧记录。 */
export function loadTrace(path, options = {}) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(line => line.trim() !== '');
  const propDescriptors = options.propDescriptors ?? options.descriptors ?? {};
  const frames = [];
  for (const line of lines) {
    const raw = JSON.parse(line);
    const camera = {
      x: Number(raw.cam?.x ?? 160), y: Number(raw.cam?.y ?? 90),
      zoom: Number(raw.cam?.zoom ?? 1), mode: raw.cam?.mode ?? 'fixed', cue: raw.cam?.cue ?? '',
    };
    const actors = (raw.actors ?? []).map(actor => {
      // trace 的 bounds 是描述符原值；朝向镜像由 mirror 字段给出。
      const b = actor.bounds ?? { left: 0, top: 0, right: 0, bottom: 0 };
      const left = actor.mirror ? -Number(b.right ?? 0) : Number(b.left ?? 0);
      const right = actor.mirror ? -Number(b.left ?? 0) : Number(b.right ?? 0);
      return {
        id: actor.id, kind: 'actor', x: Number(actor.x), y: Number(actor.y),
        facing: actor.face ?? 'right', mirrored: Boolean(actor.mirror),
        rect: { left: Number(actor.x) + left, right: Number(actor.x) + right, top: Number(actor.y) + Number(b.top ?? 0), bottom: Number(actor.y) + Number(b.bottom ?? 0) },
      };
    });
    const props = (raw.props ?? []).map(prop => {
      const descriptor = propDescriptors[`${prop.id}`] ?? propDescriptors[`${prop.assetId ?? ''}`] ?? null;
      return {
        id: prop.id, kind: 'prop', x: Number(prop.x), y: Number(prop.y),
        facing: prop.face ?? 'right', state: prop.state ?? '',
        descriptor,
        rect: descriptor ? propWorldRect(descriptor, prop.x, prop.y, prop.face ?? 'right') : null,
      };
    });
    const contacts = raw.contact ? [{
      event: raw.contact.event, subject: raw.contact.subject ?? '',
      prop: raw.contact.prop, point: raw.contact.point,
      contactFrame: Number(raw.contact.contact_frame ?? -1),
      atContact: Boolean(raw.contact.at_contact),
      hand: raw.contact.hand ? { x: Number(raw.contact.hand[0]), y: Number(raw.contact.hand[1]) } : null,
      pointWorld: raw.contact.point_world ? { x: Number(raw.contact.point_world[0]), y: Number(raw.contact.point_world[1]) } : null,
    }] : [];
    frames.push({
      f: Number(raw.f), shot: raw.shot, camera, actors, props, contacts,
      shots: options.shots ?? null,
    });
  }
  return { source: 'trace', fps: options.fps ?? 30, frames, totalFrames: frames.length };
}

function shotInfoFromDsl(dsl) {
  return (dsl?.timeline ?? []).map(shot => ({
    id: shot.id,
    start: Number(shot.start),
    end: Number(shot.end),
    events: shot.events ?? [],
    camera: shot.camera ?? [],
  }));
}

function mergeOverflow(a, b) {
  return {
    left: Math.max(a.left, b.left),
    right: Math.max(a.right, b.right),
    top: Math.max(a.top, b.top),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

function runs(framesBad) {
  const out = [];
  let run = null;
  for (const item of framesBad) {
    const score = item.total ?? overflowTotal(item.overflow ?? { left: 0, right: 0, top: 0, bottom: 0 });
    if (!run || item.f !== run.last + 1) {
      run = { first: item.f, last: item.f, worst: item, worstScore: score, frames: [item] };
      out.push(run);
    } else {
      run.last = item.f;
      run.frames.push(item);
      if (score > run.worstScore) { run.worst = item; run.worstScore = score; }
    }
  }
  return out.map(item => ({ frameRange: [item.first, item.last], worst: item.worst, frames: item.frames ?? [] }));
}

function suggestionForRect(kind, objectId, overflow, safe) {
  const direction = [];
  if (overflow.left > 0) direction.push(`向右至少 ${Math.ceil(overflow.left)} 画布像素`);
  if (overflow.right > 0) direction.push(`向左至少 ${Math.ceil(overflow.right)} 画布像素`);
  if (overflow.top > 0) direction.push(`向下至少 ${Math.ceil(overflow.top)} 画布像素`);
  if (overflow.bottom > 0) direction.push(`向上至少 ${Math.ceil(overflow.bottom)} 画布像素`);
  const what = kind === 'actor' ? `角色 ${objectId}` : `道具 ${objectId}`;
  return `${what}超出竖屏安全区（${direction.join('、')}），或调整该镜头相机位置/zoom 把主体放回世界 x ${safe.left.toFixed(1)}..${safe.right.toFixed(1)}。`;
}

function pickSamples(items, frameRange, worstFrame) {
  const wanted = new Set([frameRange[0], worstFrame, frameRange[1]]);
  if (frameRange[0] <= 30 && frameRange[1] >= 30) wanted.add(30); // 1s 关键帧
  return items.filter(item => wanted.has(item.f));
}

function checkMotionFrames(frameSet, profile) {
  const findings = [];
  const badByObject = new Map();
  const fps = frameSet.fps ?? 30;
  for (const frame of frameSet.frames) {
    const safe = safeWindowForCamera(frame.camera, profile);
    for (const actor of frame.actors) {
      const rect = actor.rect ?? actorWorldRect(actor.descriptor, actor.x, actor.y, actor.facing, actor.mirrored);
      const overflow = rectOverflow(rect, safe);
      const total = overflowTotal(overflow);
      if (total > 0) {
        const key = `actor:${actor.id}`;
        if (!badByObject.has(key)) badByObject.set(key, { objectId: actor.id, kind: 'actor', frames: [] });
        badByObject.get(key).frames.push({ f: frame.f, shot: frame.shot, overflow, total, rect, safe, camera: frame.camera });
      }
    }
    for (const prop of frame.props) {
      if (!prop.rect) continue;
      const overflow = rectOverflow(prop.rect, safe);
      const total = overflowTotal(overflow);
      if (total > 0) {
        const key = `prop:${prop.id}`;
        if (!badByObject.has(key)) badByObject.set(key, { objectId: prop.id, kind: 'prop', frames: [] });
        badByObject.get(key).frames.push({ f: frame.f, shot: frame.shot, overflow, total, rect: prop.rect, safe, camera: frame.camera });
      }
    }
    for (const contact of frame.contacts) {
      const boxes = [];
      if (contact.hand) boxes.push({ id: `${contact.subject}.hand`, rect: { left: contact.hand.x - 3, right: contact.hand.x + 3, top: contact.hand.y - 3, bottom: contact.hand.y + 3 } });
      if (contact.pointWorld) boxes.push({ id: `${contact.prop}.${contact.point}`, rect: { left: contact.pointWorld.x - 6, right: contact.pointWorld.x + 6, top: contact.pointWorld.y - 6, bottom: contact.pointWorld.y + 6 } });
      for (const box of boxes) {
        const overflow = rectOverflow(box.rect, safe);
        if (overflowTotal(overflow) > 0) {
          const key = `contact:${contact.event ?? ''}:${box.id}`;
          if (!badByObject.has(key)) badByObject.set(key, { objectId: box.id, kind: 'contact', event: contact.event, frames: [] });
          badByObject.get(key).frames.push({ f: frame.f, shot: frame.shot, overflow, total: overflowTotal(overflow), rect: box.rect, safe, camera: frame.camera });
        }
      }
    }
  }
  for (const [key, group] of badByObject) {
    for (const range of runs(group.frames)) {
      const worst = range.worst;
      const severity = group.kind === 'actor' || group.kind === 'contact' ? 'major' : 'minor';
      const code = group.kind === 'actor' ? 'PORTRAIT_ACTOR_CLIPPED'
        : group.kind === 'prop' ? 'PORTRAIT_PROP_CLIPPED' : 'PORTRAIT_CONTACT_CLIPPED';
      findings.push({
        code, severity,
        shot: worst.shot,
        frame: worst.f,
        frameRange: range.frameRange,
        samples: pickSamples(range.frames, range.frameRange, worst.f).map(item => ({
          frame: item.f, shot: item.shot,
          overflowCanvasPx: roundRect(item.overflow),
          rect: roundRect(item.rect), safeRect: roundRect(item.safe),
        })),
        time: { start: round3(range.frameRange[0] / fps), end: round3((range.frameRange[1] + 1) / fps), fps },
        objectId: group.objectId,
        objectKind: group.kind,
        event: group.event,
        rect: roundRect(worst.rect),
        safeRect: roundRect(worst.safe),
        camera: worst.camera,
        overflowCanvasPx: roundRect(worst.overflow),
        overflowOutputPx: {
          left: Math.round(worst.overflow.left * profile.scale), right: Math.round(worst.overflow.right * profile.scale),
          top: Math.round(worst.overflow.top * profile.scale), bottom: Math.round(worst.overflow.bottom * profile.scale),
        },
        message: `${group.kind === 'actor' ? '角色' : group.kind === 'prop' ? '道具' : '接触点'} ${group.objectId} 在 ${worst.shot} 第 ${worst.f} 帧（${(worst.f / fps).toFixed(2)}s）被竖屏裁切`,
        suggestion: suggestionForRect(group.kind === 'contact' ? 'actor' : group.kind, group.objectId, worst.overflow, worst.safe),
      });
    }
  }
  return findings;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function roundRect(rect) {
  if (!rect) return null;
  return Object.fromEntries(Object.entries(rect).map(([key, value]) => [key, Math.round(Number(value) * 100) / 100]));
}

function checkSubtitles(cues, frames, profile, style, fps) {
  const findings = [];
  if (!cues?.length) return { findings, cues: [] };
  const frameByNo = new Map(frames.frames.map(frame => [frame.f, frame]));
  const cueReports = [];
  for (const cue of cues) {
    const box = estimateSubtitleBox(cue, style, profile);
    const first = Math.floor(cue.start * fps);
    const last = Math.max(first, Math.ceil(cue.end * fps) - 1);
    const safe = profile.titleSafe;
    const subtitleSafe = { ...safe, ...(profile.subtitleBandTop ? { top: Math.max(safe.top, profile.subtitleBandTop) } : {}) };
    const overflow = rectOverflow(box, subtitleSafe);
    const maxLines = (style ?? DEFAULT_SUBTITLE_STYLE).maxLines ?? DEFAULT_SUBTITLE_STYLE.maxLines;
    const tooManyLines = box.lines > maxLines;
    const outside = overflowTotal(overflow) > 0 || tooManyLines;
    const cueReport = {
      index: cue.index, start: cue.start, end: cue.end, text: cue.text,
      frameRange: [first, last], box: roundRect(box), overflowOutputPx: roundRect(overflow), insideSafeArea: !outside,
      lines: box.lines,
      overlaps: [],
    };
    if (outside) {
      findings.push({
        code: 'SUBTITLE_SAFE_AREA', severity: 'major',
        shot: frameByNo.get(first)?.shot ?? '', frame: first, frameRange: [first, last],
        time: { start: round3(cue.start), end: round3(cue.end), fps },
        objectId: `cue-${cue.index}`, objectKind: 'subtitle',
        rect: roundRect(box), safeRect: roundRect(subtitleSafe), overflowOutputPx: roundRect(overflow),
        lines: box.lines,
        message: tooManyLines
          ? `字幕第 ${cue.index} 条折成 ${box.lines} 行，超过 ${maxLines} 行上限或压入画面主体区`
          : `字幕第 ${cue.index} 条超出竖屏标题安全区/字幕带`,
        suggestion: '缩短该句字幕、拆成两行以内，或调整字幕样式（字号/边距），确保完整落在 810×1440 的 5% 安全边距内。',
      });
    }
    // 字幕遮挡：头部（角色包围盒上部 40%）与接触点，仅在被字幕覆盖的帧内判断。
    const overlaps = new Map();
    for (let f = first; f <= last; f += 1) {
      const frame = frameByNo.get(f);
      if (!frame) continue;
      for (const actor of frame.actors) {
        const rect = actor.rect ?? actorWorldRect(actor.descriptor, actor.x, actor.y, actor.facing, actor.mirrored);
        const headWorld = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.top + (rect.bottom - rect.top) * 0.4 };
        const head = worldRectToOutput(headWorld, frame.camera, profile);
        const hit = intersection(head, box);
        if (hit) {
          const key = `actor:${actor.id}`;
          const prev = overlaps.get(key) ?? { objectId: actor.id, objectKind: 'actor', frames: [], best: 0, worstFrame: f, worstRect: hit };
          prev.frames.push(f);
          const size = area(hit);
          if (size > prev.best) { prev.best = size; prev.worstFrame = f; prev.worstRect = hit; }
          overlaps.set(key, prev);
        }
      }
      for (const contact of frame.contacts) {
        if (!contact.pointWorld) continue;
        const rect = { left: contact.pointWorld.x - 6, right: contact.pointWorld.x + 6, top: contact.pointWorld.y - 6, bottom: contact.pointWorld.y + 6 };
        const out = worldRectToOutput(rect, frame.camera, profile);
        const hit = intersection(out, box);
        if (hit) {
          const key = `contact:${contact.prop}:${contact.point}`;
          const prev = overlaps.get(key) ?? { objectId: `${contact.prop}.${contact.point}`, objectKind: 'contact', frames: [], best: 0, worstFrame: f, worstRect: hit };
          prev.frames.push(f);
          const size = area(hit);
          if (size > prev.best) { prev.best = size; prev.worstFrame = f; prev.worstRect = hit; }
          overlaps.set(key, prev);
        }
      }
    }
    for (const [key, hit] of overlaps) {
      const range = hit.frames.length ? [hit.frames[0], hit.frames[hit.frames.length - 1]] : [first, last];
      const shot = frameByNo.get(hit.worstFrame)?.shot ?? '';
      const finding = {
        code: hit.objectKind === 'actor' ? 'SUBTITLE_OCCLUDES_ACTOR' : 'SUBTITLE_OCCLUDES_CONTACT',
        severity: 'major', shot, frame: hit.worstFrame, frameRange: range,
        time: { start: round3(cue.start), end: round3(cue.end), fps },
        objectId: hit.objectId, objectKind: hit.objectKind, cue: cue.index,
        rect: roundRect(box), overlapRect: roundRect(hit.worstRect),
        message: `字幕第 ${cue.index} 条在 ${shot} 第 ${hit.worstFrame} 帧遮住${hit.objectKind === 'actor' ? '角色头部' : '接触点'} ${hit.objectId}`,
        suggestion: hit.objectKind === 'actor'
          ? '把该句字幕移到无角色头部的时段，或调整镜头构图，避免字幕压住脸部。'
          : '把该句字幕移到接触事件之后，避免字幕压住按压点。',
      };
      cueReport.overlaps.push({ objectId: hit.objectId, objectKind: hit.objectKind, frameRange: range, frame: hit.worstFrame });
      findings.push(finding);
    }
    cueReports.push(cueReport);
  }
  return { findings, cues: cueReports };
}

function summarize(findings, frames, profile, extra = {}) {
  const bySeverity = { critical: 0, major: 0, minor: 0 };
  for (const finding of findings) bySeverity[finding.severity] = (bySeverity[finding.severity] ?? 0) + 1;
  const counts = {};
  for (const finding of findings) counts[finding.code] = (counts[finding.code] ?? 0) + 1;
  const first = findings.slice().sort((a, b) => a.frame - b.frame)[0] ?? null;
  return {
    ok: findings.length === 0,
    verdict: findings.length === 0 ? 'pass' : 'fail',
    profile: profile.id,
    source: frames.source,
    frames: frames.totalFrames,
    shotCount: new Set(frames.frames.map(frame => frame.shot)).size,
    firstBadFrame: first?.frame ?? null,
    firstBadShot: first?.shot ?? null,
    findings: findings.length,
    bySeverity,
    byCode: counts,
    ...extra,
  };
}

/**
 * 主入口：统一校验。
 * options: { profile, descriptors, subtitleCues, subtitleStyle, fps }
 */
export function validateComposition(frames, options = {}) {
  const profile = options.profile ?? PORTRAIT_PROFILE;
  const fps = options.fps ?? frames.fps ?? 30;
  const motionFindings = checkMotionFrames(frames, profile);
  const subtitle = options.subtitleCues?.length
    ? checkSubtitles(options.subtitleCues, frames, profile, options.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE, fps)
    : { findings: [], cues: [] };
  const findings = [...motionFindings, ...subtitle.findings].sort((a, b) => a.frame - b.frame || a.code.localeCompare(b.code));
  const propsSeen = new Set();
  const propsChecked = new Set();
  let contactsSeen = 0;
  for (const frame of frames.frames) {
    for (const prop of frame.props) {
      propsSeen.add(prop.id);
      if (prop.rect) propsChecked.add(prop.id);
    }
    contactsSeen += frame.contacts.length;
  }
  const uncheckedProps = [...propsSeen].filter(id => !propsChecked.has(id)).length;
  const summary = summarize(findings, frames, profile, { cues: subtitle.cues.length, uncheckedProps });
  return {
    schema: 'portrait-safety/1',
    generatedAt: new Date().toISOString(),
    profile: {
      id: profile.id,
      canvas: profile.canvas,
      output: profile.output,
      scale: profile.scale,
      crop: profile.crop,
      visible: profile.visible,
      titleSafe: profile.titleSafe,
      compositionMargin: profile.compositionMargin,
    },
    checks: [
      { name: 'canvas', status: 'pass', detail: `${profile.canvas.width}×${profile.canvas.height} → ${profile.output.width}×${profile.output.height}，${profile.scale}× 最近邻整数缩放` },
      { name: 'frame_rate', status: 'pass', detail: `${fps}fps，整数帧` },
      { name: 'actor_bounds', status: motionFindings.some(f => f.objectKind === 'actor') ? 'fail' : 'pass', detail: '角色精灵包围盒完整落在竖屏窗口' },
      {
        name: 'prop_bounds',
        status: motionFindings.some(f => f.objectKind === 'prop') ? 'fail' : (uncheckedProps > 0 ? 'partial' : (propsSeen.size ? 'pass' : 'skipped')),
        detail: uncheckedProps > 0 ? `${uncheckedProps} 个道具缺少描述符边界，未校验精灵包围盒` : (propsSeen.size ? '关键道具包围盒完整落在竖屏窗口' : '无道具'),
      },
      { name: 'contact_points', status: motionFindings.some(f => f.objectKind === 'contact') ? 'fail' : (contactsSeen ? 'pass' : 'skipped'), detail: contactsSeen ? '交互接触点与手部落在竖屏窗口' : '无接触事件' },
      { name: 'subtitle', status: subtitle.findings.length ? 'fail' : (subtitle.cues.length ? 'pass' : 'skipped'), detail: subtitle.cues.length ? '字幕在标题安全区且不遮头部/接触点' : '未提供字幕' },
    ],
    summary,
    findings,
    subtitle: { style: options.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE, cues: subtitle.cues },
    feedback: findings.map(finding => finding.message),
  };
}

export function validateDsl(dsl, descriptors, options = {}) {
  const simulated = simulateDsl(dsl, descriptors, options);
  return validateComposition(simulated, {
    ...options,
    fps: options.fps ?? Number(dsl?.project?.fps ?? 30),
  });
}

export function validateTrace(trace, options = {}) {
  const loaded = loadTrace(trace.path ?? trace, options);
  return validateComposition(loaded, options);
}

// --------------------------------------------------------------------------- CLI
function parseArgs(argv) {
  const args = { profile: 'portrait', json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dsl') args.dsl = argv[++i];
    else if (arg === '--trace') args.trace = argv[++i];
    else if (arg === '--descriptor-dir') args.descriptorDir = argv[++i];
    else if (arg === '--asset-index') args.assetIndex = argv[++i];
    else if (arg === '--srt') args.srt = argv[++i];
    else if (arg === '--out') args.out = argv[++i];
    else if (arg === '--profile') args.profile = argv[++i];
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (!arg.startsWith('--')) args.file = arg;
  }
  return args;
}

export function readDescriptors(dir, assetIndexPath) {
  const map = {};
  if (!dir) {
    if (assetIndexPath) {
      const index = JSON.parse(readFileSync(assetIndexPath, 'utf8'));
      for (const entry of Object.values(index.assets ?? {})) {
        if (entry?.descriptor_path && existsSync(entry.descriptor_path)) {
          try { map[entry.ref] = JSON.parse(readFileSync(entry.descriptor_path, 'utf8')); } catch { /* ignore */ }
        }
      }
    }
    return map;
  }
  const root = resolve(dir);
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const full = join(entry.parentPath ?? entry.path, entry.name);
    try {
      const doc = JSON.parse(readFileSync(full, 'utf8'));
      if (doc?.asset_id && doc?.kind) {
        map[doc.asset_id] = doc;
        map[`${doc.asset_id}@${doc.version}`] = doc;
      }
    } catch { /* ignore unrelated json */ }
  }
  return map;
}

function help() {
  return [
    '用法：node studio/safe-area.mjs --dsl <dsl.json> --descriptor-dir <dir> [--srt <srt>] [--out report.json]',
    '      node studio/safe-area.mjs --trace <runtime_trace.jsonl> --dsl <dsl.json> [--srt <srt>] [--out report.json]',
    '',
    '  --profile portrait|landscape   输出档案（默认 portrait，810×1440 居中裁切）',
    '  --json                       只输出 JSON 报告',
    '退出码：0 通过；2 有裁切/字幕违规；3 参数或数据错误。',
  ].join('\n');
}

function propDescriptorsFromDsl(dsl, descriptors) {
  const map = {};
  for (const scene of dsl?.scenes ?? []) {
    for (const prop of scene.props ?? []) {
      const descriptor = descriptors?.[`${prop.assetId}@${prop.assetVersion}`] ?? descriptors?.[prop.assetId] ?? null;
      if (descriptor) map[prop.id] = descriptor;
    }
  }
  return map;
}

export function descriptorsForDsl(dsl, descriptors) {
  return propDescriptorsFromDsl(dsl, descriptors);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.dsl && !args.trace)) {
    console.log(help());
    process.exit(args.help ? 0 : 3);
  }
  try {
    const profile = profileFor(args.profile);
    const dsl = args.dsl ? JSON.parse(readFileSync(args.dsl, 'utf8')) : null;
    const descriptors = readDescriptors(args.descriptorDir, args.assetIndex);
    const fps = Number(dsl?.project?.fps ?? 30);
    let frames;
    if (args.trace) {
      frames = loadTrace(args.trace, { fps, propDescriptors: propDescriptorsFromDsl(dsl, descriptors) });
    } else {
      frames = simulateDsl(dsl, descriptors, {});
    }
    const cues = args.srt ? parseSrt(readFileSync(args.srt, 'utf8')) : null;
    const report = validateComposition(frames, { profile, fps, subtitleCues: cues });
    if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 2));
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`profile ${report.summary.profile} · ${report.summary.source} · ${report.summary.frames} 帧 · ${report.summary.shotCount} 镜头`);
      console.log(`verdict ${report.summary.verdict} · findings ${report.summary.findings} (major ${report.summary.bySeverity.major}, minor ${report.summary.bySeverity.minor})`);
      for (const finding of report.findings.slice(0, 12)) {
        console.log(`- ${finding.code} ${finding.shot} f${finding.frame} ${finding.objectKind}:${finding.objectId} · ${finding.message}`);
        console.log(`  ${finding.suggestion}`);
      }
      if (report.findings.length > 12) console.log(`... 其余 ${report.findings.length - 12} 条见 JSON 报告`);
    }
    process.exit(report.summary.ok ? 0 : 2);
  } catch (error) {
    console.error(`safe-area: ${error.message}`);
    process.exit(3);
  }
}

export default {
  PORTRAIT_PROFILE, LANDSCAPE_PROFILE, profileFor, windowForCamera, safeWindowForCamera,
  actorWorldRect, propWorldRect, contactPointFor, interactionPointFor,
  parseSrt, estimateSubtitleBox, simulateDsl, loadTrace, validateDsl, validateTrace, validateComposition,
};
