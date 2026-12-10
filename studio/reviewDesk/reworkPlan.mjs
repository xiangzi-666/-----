// 镜头级返工：把“人工确认的结构化修改”落成新的 DSL 与可审计的影响报告。
//
// 设计口径（与 sprint-1 Director Agent 的局部 revise 一致）：
// - 只改目标镜头；后移镜头的 start/end、事件起点、相机起点按帧差整体平移；
// - 其它镜头的“内容”（去掉绝对时间后的镜头体）必须逐字节不变；
// - 父方案/父成片永不改写，子方案通过 Studio plan_versions.parentId 派生；
// - 只接受引擎真实支持的能力；不认识的字段一律拒绝，不做静默忽略。
import { createHash } from 'node:crypto';

export const REWORK_SCHEMA = 'studio.rework/1';
export const REWORK_ALGORITHM = 'director-sprint1-retime@1';

const CAMERA_ACTIONS = new Set(['fixed', 'pan', 'follow', 'close_up']);
const EVENT_TYPES = new Set(['move', 'interact', 'set_state']);

function reworkError(status, code, message, detail = null) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  if (detail) error.detail = detail;
  return error;
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function sha256(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex');
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isInt(value) {
  return Number.isInteger(value);
}

function point(value, label) {
  if (!value || typeof value !== 'object' || !isInt(value.x) || !isInt(value.y)) {
    throw reworkError(400, 'REWORK_INVALID_POINT', `${label} 必须是整数 {x,y}`);
  }
  return { x: value.x, y: value.y };
}

function sceneOf(dsl, shot) {
  return (dsl.scenes ?? []).find(scene => scene.id === shot.scene) ?? null;
}

function shotContent(shot) {
  const copy = clone(shot);
  delete copy.start;
  delete copy.end;
  for (const cue of copy.camera ?? []) delete cue.start;
  for (const event of copy.events ?? []) delete event.start;
  return copy;
}

function exactShot(shot) {
  return clone(shot);
}

export function shotHashes(dsl) {
  const exact = {};
  const content = {};
  for (const shot of dsl.timeline ?? []) {
    exact[shot.id] = sha256(exactShot(shot));
    content[shot.id] = sha256(shotContent(shot));
  }
  return { exact, content };
}

function cameraCue(shot, id) {
  return (shot.camera ?? []).find(cue => cue.id === id) ?? null;
}

function eventOf(shot, id) {
  return (shot.events ?? []).find(event => event.id === id) ?? null;
}

/** DSL 结构校验：只覆盖本轮返工会破坏的边界，编译细节仍由 dslcompiler 兜底。 */
export function validateTimeline(dsl) {
  if (!dsl || typeof dsl !== 'object') throw reworkError(400, 'DSL_INVALID', '方案缺少 DSL');
  const fps = dsl.project?.fps;
  if (!isInt(fps) || fps < 1 || fps > 60) throw reworkError(422, 'DSL_FPS_INVALID', 'DSL project.fps 非法');
  const timeline = dsl.timeline;
  if (!Array.isArray(timeline) || !timeline.length) throw reworkError(422, 'DSL_TIMELINE_EMPTY', 'DSL 时间轴为空');
  const sceneIds = new Set((dsl.scenes ?? []).map(scene => scene.id));
  const shotIds = new Set();
  let expected = 0;
  for (const shot of timeline) {
    if (!shot?.id || shotIds.has(shot.id)) throw reworkError(422, 'DSL_SHOT_ID', '镜头 id 缺失或重复');
    shotIds.add(shot.id);
    if (shot.scene && sceneIds.size && !sceneIds.has(shot.scene)) {
      throw reworkError(422, 'DSL_SCENE_MISSING', `镜头 ${shot.id} 引用了不存在的场景 ${shot.scene}`);
    }
    if (!isInt(shot.start) || !isInt(shot.end) || shot.start < 0 || shot.end <= shot.start) {
      throw reworkError(422, 'DSL_SHOT_RANGE', `镜头 ${shot.id} 的 start/end 非法`);
    }
    if (shot.start !== expected) throw reworkError(422, 'DSL_TIMELINE_GAP', `镜头 ${shot.id} 起点 ${shot.start} 与上一镜结束 ${expected} 不连续`);
    expected = shot.end;
    const eventIds = new Set();
    for (const event of shot.events ?? []) {
      if (!event?.id || eventIds.has(event.id)) throw reworkError(422, 'DSL_EVENT_ID', `镜头 ${shot.id} 的事件 id 缺失或重复`);
      eventIds.add(event.id);
      if (!EVENT_TYPES.has(event.type)) throw reworkError(422, 'DSL_EVENT_TYPE', `事件 ${event.id} 类型 ${event.type} 不受支持`);
      if (!isInt(event.start) || !isInt(event.duration) || event.duration < 0 || event.start < shot.start || event.start + event.duration > shot.end) {
        throw reworkError(422, 'DSL_EVENT_RANGE', `事件 ${event.id} 不在镜头 ${shot.id} 的 [${shot.start},${shot.end}] 内`);
      }
    }
    const cueIds = new Set();
    for (const cue of shot.camera ?? []) {
      if (!cue?.id || cueIds.has(cue.id)) throw reworkError(422, 'DSL_CAMERA_ID', `镜头 ${shot.id} 的相机 cue id 缺失或重复`);
      cueIds.add(cue.id);
      if (!['fixed', 'pan', 'follow', 'close_up'].includes(cue.action)) throw reworkError(422, 'DSL_CAMERA_ACTION', `相机 ${cue.id} 的 action 非法`);
      if (!isInt(cue.start) || !isInt(cue.duration) || cue.duration < 1 || cue.start < shot.start || cue.start + cue.duration > shot.end) {
        throw reworkError(422, 'DSL_CAMERA_RANGE', `相机 ${cue.id} 不在镜头 ${shot.id} 的范围内`);
      }
    }
  }
  if (expected > fps * 600) throw reworkError(422, 'DSL_TOO_LONG', `时间轴 ${expected} 帧超过 600 秒上限`);
  return { fps, frames: expected };
}

function applyDuration(shot, durationFrames, dsl, changes, warnings) {
  if (!isInt(durationFrames) || durationFrames < 1) throw reworkError(400, 'REWORK_DURATION_INVALID', 'durationFrames 必须是正整数');
  const oldDuration = shot.end - shot.start;
  if (durationFrames === oldDuration) return false;
  const newEnd = shot.start + durationFrames;
  const delta = durationFrames - oldDuration;
  const overflow = (shot.events ?? []).filter(event => event.start + event.duration > newEnd);
  if (overflow.length) {
    throw reworkError(422, 'EVENT_OUT_OF_SHOT',
      `缩短到 ${durationFrames} 帧后事件 ${overflow[0].id} 会越出镜头，请先调整事件时长`,
      { events: overflow.map(event => ({ id: event.id, end: event.start + event.duration })), newEnd });
  }
  const adjustedCues = [];
  // 加长镜头时，原本覆盖到镜头末尾的最后一根 cue 必须同步加长，否则末尾会变成无相机定义的定格。
  const lastCue = (shot.camera ?? []).at(-1);
  if (delta > 0 && lastCue && lastCue.start + lastCue.duration === shot.end) {
    lastCue.duration += delta;
    adjustedCues.push({ id: lastCue.id, change: 'extended', duration: lastCue.duration });
  }
  shot.camera = (shot.camera ?? []).filter(cue => {
    if (cue.start >= newEnd) {
      adjustedCues.push({ id: cue.id, change: 'dropped', reason: '镜头缩短后 cue 起点落在镜头外' });
      return false;
    }
    if (cue.start + cue.duration > newEnd) {
      cue.duration = newEnd - cue.start;
      adjustedCues.push({ id: cue.id, change: 'clamped', duration: cue.duration });
    }
    return true;
  });
  if (!shot.camera.length) throw reworkError(422, 'CAMERA_REQUIRED', '缩短后目标镜头没有相机 cue，Engine 无法构图');
  changes.push({ field: 'durationFrames', from: oldDuration, to: durationFrames });
  if (adjustedCues.length) warnings.push({ code: 'CAMERA_CUES_ADJUSTED', shotId: shot.id, cues: adjustedCues });
  shot.end = newEnd;
  return delta;
}

function applyMove(shot, change, scene, changes) {
  const event = eventOf(shot, change.eventId);
  if (!event) throw reworkError(404, 'REWORK_EVENT_NOT_FOUND', `镜头 ${shot.id} 里没有事件 ${change.eventId}`);
  if (event.type !== 'move') throw reworkError(422, 'REWORK_EVENT_NOT_MOVE', `事件 ${event.id} 不是 move，不能改位置`);
  const to = point(change.to, `事件 ${event.id} 的 to`);
  const bounds = scene?.bounds;
  if (bounds && (to.x < bounds.left || to.x > bounds.right)) {
    throw reworkError(422, 'REWORK_TARGET_OUT_OF_SCENE',
      `事件 ${event.id} 的目标 x=${to.x} 超出场景 [${bounds.left},${bounds.right}]`);
  }
  if (dslHeight(scene) && (to.y < 0 || to.y > dslHeight(scene))) {
    throw reworkError(422, 'REWORK_TARGET_OUT_OF_SCENE', `事件 ${event.id} 的目标 y=${to.y} 超出画布`);
  }
  let duration = event.duration;
  if (change.durationFrames !== undefined) {
    if (!isInt(change.durationFrames) || change.durationFrames < 1) {
      throw reworkError(400, 'REWORK_EVENT_DURATION', `事件 ${event.id} 的 durationFrames 必须是正整数`);
    }
    duration = change.durationFrames;
  }
  if (event.start + duration > shot.end) {
    throw reworkError(422, 'EVENT_OUT_OF_SHOT', `事件 ${event.id} 修改后会越出镜头 ${shot.id}`);
  }
  const before = { to: event.to ?? null, duration: event.duration };
  if (canonical(event.to ?? null) === canonical(to) && duration === event.duration) return false;
  event.to = to;
  event.duration = duration;
  changes.push({ field: 'move', eventId: event.id, from: before, to: { to, duration } });
  return true;
}

function dslHeight(scene) {
  return scene?.height ?? null;
}

function applyPacing(shot, change, changes) {
  const event = eventOf(shot, change.eventId);
  if (!event) throw reworkError(404, 'REWORK_EVENT_NOT_FOUND', `镜头 ${shot.id} 里没有事件 ${change.eventId}`);
  if (!['move', 'interact'].includes(event.type)) {
    throw reworkError(422, 'REWORK_EVENT_NOT_TIMED', `事件 ${event.id} 不是有时长的动作`);
  }
  if (!isInt(change.durationFrames) || change.durationFrames < 1) {
    throw reworkError(400, 'REWORK_EVENT_DURATION', `事件 ${event.id} 的 durationFrames 必须是正整数`);
  }
  if (event.start + change.durationFrames > shot.end) {
    throw reworkError(422, 'EVENT_OUT_OF_SHOT', `事件 ${event.id} 修改后会越出镜头 ${shot.id}`);
  }
  if (event.duration === change.durationFrames) return false;
  const before = event.duration;
  event.duration = change.durationFrames;
  changes.push({ field: 'eventDuration', eventId: event.id, from: before, to: change.durationFrames });
  return true;
}

function applyCamera(shot, change, scene, changes) {
  const cueList = shot.camera ?? [];
  if (cueList.length !== 1) {
    throw reworkError(422, 'CAMERA_CUE_AMBIGUOUS', `镜头 ${shot.id} 有 ${cueList.length} 个相机 cue，无法安全地做单点修改`);
  }
  const cue = cueList[0];
  const action = change.action;
  if (!action || !CAMERA_ACTIONS.has(action)) {
    throw reworkError(400, 'REWORK_CAMERA_INVALID', `相机 action 只支持 fixed / pan / follow / close_up，收到 ${action ?? '(空)'}`);
  }
  const before = clone(cue);
  cue.action = action;
  if (action === 'fixed') {
    cue.position = point(change.position ?? cue.position, `相机 ${cue.id} 的 position`);
    delete cue.from; delete cue.to; delete cue.target; delete cue.offset;
    cue.zoom = 1;
  } else if (action === 'pan') {
    cue.from = point(change.from ?? cue.from, `相机 ${cue.id} 的 from`);
    cue.to = point(change.to ?? cue.to, `相机 ${cue.id} 的 to`);
    delete cue.position; delete cue.target; delete cue.offset;
    cue.zoom = 1;
  } else if (action === 'close_up') {
    cue.position = point(change.position ?? cue.position, `相机 ${cue.id} 的 position`);
    const zoom = Number(change.zoom ?? cue.zoom ?? 2);
    if (!Number.isFinite(zoom) || zoom <= 0 || zoom > 8) {
      throw reworkError(400, 'REWORK_CAMERA_ZOOM', `close_up 相机 ${cue.id} 的 zoom 必须在 (0,8]`);
    }
    cue.zoom = zoom;
    delete cue.from; delete cue.to; delete cue.target; delete cue.offset;
  } else {
    const target = change.target ?? cue.target;
    if (typeof target !== 'string' || !target) throw reworkError(400, 'REWORK_CAMERA_INVALID', `follow 相机 ${cue.id} 需要 target`);
    cue.target = target;
    cue.offset = point(change.offset ?? cue.offset ?? { x: 0, y: 0 }, `相机 ${cue.id} 的 offset`);
    delete cue.position; delete cue.from; delete cue.to;
    cue.zoom = 1;
  }
  if (scene?.bounds) {
    for (const key of ['position', 'from', 'to']) {
      if (!cue[key]) continue;
      if (cue[key].x < scene.bounds.left || cue[key].x > scene.bounds.right) {
        throw reworkError(422, 'REWORK_CAMERA_OUT_OF_SCENE', `相机 ${cue.id} 的 ${key}.x 超出场景`);
      }
    }
  }
  if (canonical(before) === canonical(cue)) return false;
  changes.push({ field: 'camera', eventId: cue.id, from: before, to: clone(cue) });
  return true;
}

function applyPropState(shot, change, changes) {
  const event = eventOf(shot, change.eventId);
  if (!event) throw reworkError(404, 'REWORK_EVENT_NOT_FOUND', `镜头 ${shot.id} 里没有事件 ${change.eventId}`);
  if (event.type !== 'set_state') throw reworkError(422, 'REWORK_EVENT_NOT_STATE', `事件 ${event.id} 不是 set_state`);
  if (!change.state || typeof change.state !== 'object' || Array.isArray(change.state)) {
    throw reworkError(400, 'REWORK_STATE_INVALID', `事件 ${event.id} 的 state 必须是对象`);
  }
  for (const value of Object.values(change.state)) {
    if (!['string', 'number', 'boolean'].includes(typeof value)) {
      throw reworkError(400, 'REWORK_STATE_INVALID', `事件 ${event.id} 的 state 只接受标量值`);
    }
  }
  const before = clone(event.state ?? {});
  event.state = { ...(event.state ?? {}), ...change.state };
  if (canonical(before) === canonical(event.state)) return false;
  changes.push({ field: 'propState', eventId: event.id, from: before, to: clone(event.state) });
  return true;
}

/**
 * 生成镜头级返工子方案。
 * @param {object} dsl 父方案 DSL
 * @param {{shotId:string, changes:object, instruction?:string, requestedBy?:string}} input
 * @returns {{dsl:object, report:object}}
 */
export function planShotRework(dsl, input = {}) {
  const shotId = typeof input.shotId === 'string' ? input.shotId.trim() : '';
  if (!shotId) throw reworkError(400, 'REWORK_SHOT_REQUIRED', '缺少目标镜头 shotId');
  const changesInput = input.changes && typeof input.changes === 'object' ? input.changes : {};
  const allowed = new Set(['durationFrames', 'move', 'pacing', 'camera', 'propState']);
  const unknown = Object.keys(changesInput).filter(key => !allowed.has(key));
  if (unknown.length) {
    throw reworkError(400, 'ENGINE_UNSUPPORTED_CHANGE',
      `Engine 不支持这些返工字段：${unknown.join('、')}。只允许 ${[...allowed].join(' / ')}`);
  }
  const baseline = validateTimeline(clone(dsl));
  const beforeHashes = shotHashes(dsl);
  const next = clone(dsl);
  const index = next.timeline.findIndex(shot => shot.id === shotId);
  if (index < 0) throw reworkError(404, 'REWORK_SHOT_NOT_FOUND', `方案里没有镜头 ${shotId}`);
  const shot = next.timeline[index];
  const scene = sceneOf(next, shot);
  const changes = [];
  const warnings = [];

  let delta = 0;
  if (changesInput.durationFrames !== undefined) {
    delta = applyDuration(shot, changesInput.durationFrames, next, changes, warnings) || 0;
  }
  if (changesInput.move && typeof changesInput.move === 'object') {
    applyMove(shot, changesInput.move, scene, changes);
  }
  if (changesInput.pacing && typeof changesInput.pacing === 'object') {
    applyPacing(shot, changesInput.pacing, changes);
  }
  if (changesInput.camera && typeof changesInput.camera === 'object') {
    applyCamera(shot, changesInput.camera, scene, changes);
  }
  if (changesInput.propState && typeof changesInput.propState === 'object') {
    applyPropState(shot, changesInput.propState, changes);
  }
  if (!changes.length) {
    throw reworkError(400, 'REWORK_NO_CHANGE', '没有产生任何实际修改，未创建子版本');
  }
  if (delta !== 0) {
    for (const later of next.timeline.slice(index + 1)) {
      later.start += delta;
      later.end += delta;
      for (const event of later.events ?? []) event.start += delta;
      for (const cue of later.camera ?? []) cue.start += delta;
    }
  }

  const after = validateTimeline(next);
  const afterHashes = shotHashes(next);
  const changedShots = [];
  const shiftedShots = [];
  for (const beforeShot of dsl.timeline) {
    const afterShot = next.timeline.find(item => item.id === beforeShot.id);
    if (canonical(beforeShot) === canonical(afterShot)) continue;
    changedShots.push(beforeShot.id);
    // 目标镜头永远是“被改”的镜头；即使只改时长、镜头体内容哈希未变，也不能算“仅顺延”。
    if (beforeShot.id !== shotId && beforeHashes.content[beforeShot.id] === afterHashes.content[beforeShot.id]) {
      shiftedShots.push(beforeShot.id);
    }
  }
  const otherShotsUnchanged = dsl.timeline.every(beforeShot =>
    beforeShot.id === shotId || beforeHashes.content[beforeShot.id] === afterHashes.content[beforeShot.id]);
  const laterShots = next.timeline.slice(index + 1).map(item => item.id);
  const frameDelta = after.frames - baseline.frames;
  const fps = after.fps;
  const report = {
    schema: REWORK_SCHEMA,
    algorithm: REWORK_ALGORITHM,
    generatedAt: new Date().toISOString(),
    engine: { name: 'AnimationLab dslcompiler/IR', same_capability_source: 'director-agent@54d660e:src/director/frames.ts#retimeShot' },
    targetShotId: shotId,
    targetShotIndex: index,
    instruction: typeof input.instruction === 'string' ? input.instruction.slice(0, 1000) : '',
    requestedBy: input.requestedBy ?? null,
    changes,
    warnings,
    frameDelta,
    framesBefore: baseline.frames,
    framesAfter: after.frames,
    durationBefore: Number((baseline.frames / fps).toFixed(3)),
    durationAfter: Number((after.frames / fps).toFixed(3)),
    changedShots,
    shiftedShots,
    otherShotsUnchanged,
    parentUntouched: true,
    shotHashes: { before: beforeHashes.exact, after: afterHashes.exact, contentBefore: beforeHashes.content, contentAfter: afterHashes.content },
    impact: {
      targetShot: shotId,
      laterShots,
      fullRender: true,
      renderReason: 'Engine 只支持整片编译/渲染，不做单镜头文件级复用',
      voiceReuse: '台词未修改，配音按句复用',
      subtitleRegenerate: true,
      invalidated: ['compile', 'render', 'voice-mix', 'subtitle', 'compose', 'quality', 'technical-review', 'human-review'],
      reused: ['script', 'scenes', 'actors', 'props', 'audio-library', 'unchanged-shot-content'],
    },
    evidence: {
      schema: 'studio.rework-report/1',
      shotContentStable: otherShotsUnchanged,
      laterShotsShiftedBy: frameDelta,
      targetEvents: (next.timeline[index].events ?? []).length,
      targetCues: (next.timeline[index].camera ?? []).length,
    },
  };
  return { dsl: next, report };
}

export { shotContent };
