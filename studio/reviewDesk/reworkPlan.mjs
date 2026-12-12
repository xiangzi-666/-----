// 镜头级返工：把“人工确认的结构化修改”落成新的 DSL 与可审计的影响报告。
//
// 设计口径（与 sprint-1 Director Agent 的局部 revise 一致）：
// - 只改目标镜头；后移镜头的 start/end、事件起点、相机起点按帧差整体平移；
// - 其它镜头的“内容”（去掉绝对时间后的镜头体）必须逐字节不变；
// - 父方案/父成片永不改写，子方案通过 Studio plan_versions.parentId 派生；
// - 只接受引擎真实支持的能力；不认识的字段一律拒绝，不做静默忽略。
import { createHash } from 'node:crypto';
import { shotsFromDirectorPlan, validateDirectorPlan, NON_EXECUTABLE_ASSET_KINDS } from '../planSupport.mjs';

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

const UNSUPPORTED_ENGINE_ACTIONS = new Set(['fly', 'teleport', 'set_state_facing', 'facing', 'jump_cut', 'dissolve', 'fade']);

function applyAction(shot, change, scene, capabilities, changes) {
  const eventId = change.eventId ? String(change.eventId).trim() : null;
  const actionType = String(change.type ?? change.action ?? '').trim();
  if (!actionType) throw reworkError(400, 'REWORK_ACTION_INVALID', '缺少动作类型 type/action');
  if (UNSUPPORTED_ENGINE_ACTIONS.has(actionType) || !EVENT_TYPES.has(actionType)) {
    throw reworkError(422, 'ENGINE_ACTION_UNSUPPORTED',
      `引擎不支持动作「${actionType}」，仅支持 ${[...EVENT_TYPES].join(' / ')}`);
  }
  if (actionType === 'set_state' && change.state && typeof change.state === 'object' && 'facing' in change.state) {
    throw reworkError(422, 'ENGINE_ACTION_UNSUPPORTED', '引擎能力契约禁止 set_state 修改 facing（actorFacingSetState=false）');
  }
  if (eventId) {
    const existing = eventOf(shot, eventId);
    if (existing) {
      const before = clone(existing);
      existing.type = actionType;
      if (change.durationFrames !== undefined) {
        if (!isInt(change.durationFrames) || change.durationFrames < 0) {
          throw reworkError(400, 'REWORK_EVENT_DURATION', `事件 ${existing.id} 的 durationFrames 非法`);
        }
        existing.duration = change.durationFrames;
      }
      if (change.startFrame !== undefined) {
        if (!isInt(change.startFrame) || change.startFrame < shot.start) {
          throw reworkError(422, 'EVENT_OUT_OF_SHOT', `事件 ${existing.id} 起点超出镜头 ${shot.id}`);
        }
        existing.start = change.startFrame;
      }
      if (existing.start + existing.duration > shot.end) {
        throw reworkError(422, 'EVENT_OUT_OF_SHOT', `事件 ${existing.id} 修改后越出镜头 ${shot.id}`);
      }
      if (change.to) existing.to = point(change.to, `事件 ${existing.id} 的 to`);
      if (change.state && typeof change.state === 'object') existing.state = { ...(existing.state ?? {}), ...change.state };
      if (change.point) existing.point = String(change.point);
      if (change.facing) existing.facing = String(change.facing);
      if (canonical(before) === canonical(existing)) return false;
      changes.push({ field: 'action', eventId: existing.id, from: before, to: clone(existing) });
      return true;
    }
  }
  // 新增动作事件到目标镜头
  const newId = eventId || `${shot.id}-act-${(shot.events?.length ?? 0) + 1}`;
  const start = isInt(change.startFrame) ? change.startFrame : shot.start;
  const duration = isInt(change.durationFrames) ? change.durationFrames : Math.min(24, Math.max(1, shot.end - start));
  if (start < shot.start || start + duration > shot.end) {
    throw reworkError(422, 'EVENT_OUT_OF_SHOT', `新增事件 ${newId} 不在镜头 ${shot.id} [${shot.start},${shot.end}] 内`);
  }
  const ev = { id: newId, type: actionType, subject: String(change.subject ?? ''), start, duration };
  if (!ev.subject) throw reworkError(400, 'REWORK_SUBJECT_REQUIRED', `新增事件 ${newId} 缺少 subject`);
  if (actionType === 'move') {
    ev.to = point(change.to, `事件 ${newId} 的 to`);
    if (scene?.bounds && (ev.to.x < scene.bounds.left || ev.to.x > scene.bounds.right)) {
      throw reworkError(422, 'REWORK_TARGET_OUT_OF_SCENE', `事件 ${newId} 目标 x=${ev.to.x} 超出场景`);
    }
    if (change.facing) ev.facing = String(change.facing);
  } else if (actionType === 'interact') {
    if (!change.target) throw reworkError(400, 'REWORK_TARGET_REQUIRED', `interact 事件 ${newId} 缺少 target`);
    ev.target = String(change.target);
    if (change.point) ev.point = String(change.point);
  } else if (actionType === 'set_state') {
    if (!change.state || typeof change.state !== 'object') throw reworkError(400, 'REWORK_STATE_INVALID', `set_state 事件 ${newId} 缺少 state`);
    ev.state = change.state;
  }
  shot.events = [...(shot.events ?? []), ev];
  changes.push({ field: 'action', eventId: newId, from: null, to: clone(ev) });
  return true;
}

function applyAssetReplace(dsl, change, assetIndex, changes) {
  const fromRef = String(change.fromRef ?? '').trim();
  const toRef = String(change.toRef ?? '').trim();
  if (!fromRef || !toRef) throw reworkError(400, 'REWORK_ASSET_REQUIRED', 'assetReplace 需要 fromRef 与 toRef');
  if (fromRef === toRef) return false;
  if (assetIndex && typeof assetIndex === 'object') {
    const items = Array.isArray(assetIndex.assets) ? assetIndex.assets : Array.isArray(assetIndex) ? assetIndex : Object.values(assetIndex);
    const found = items.find(item => item?.ref === toRef || item?.id === toRef);
    if (!found) throw reworkError(422, 'ASSET_NOT_IN_INDEX', `替换资产「${toRef}」不在资产索引中`);
    const status = found.status ?? found.approvalStatus ?? (found.approved === true ? 'approved' : null);
    if (status && status !== 'approved' && status !== 'ready') {
      throw reworkError(422, 'ASSET_NOT_APPROVED', `资产「${toRef}」状态为 ${status}，未获生产批准`);
    }
    if (found.descriptorOnly === true || found.producible === false) {
      throw reworkError(422, 'ASSET_NOT_PRODUCIBLE', `资产「${toRef}」仅为描述符，不可用于生产`);
    }
  }
  let replaced = 0;
  for (const bucket of ['actors', 'props', 'scenes']) {
    for (const item of dsl[bucket] ?? []) {
      if (item.asset === fromRef || item.ref === fromRef || item.assetRef === fromRef) {
        if ('asset' in item) item.asset = toRef;
        if ('ref' in item) item.ref = toRef;
        if ('assetRef' in item) item.assetRef = toRef;
        replaced += 1;
      }
    }
  }
  if (!replaced && Array.isArray(dsl.assets)) {
    const idx = dsl.assets.indexOf(fromRef);
    if (idx >= 0) { dsl.assets[idx] = toRef; replaced += 1; }
  }
  if (!replaced) throw reworkError(404, 'REWORK_ASSET_NOT_FOUND', `方案中未找到资产引用「${fromRef}」`);
  changes.push({ field: 'assetReplace', from: fromRef, to: toRef, count: replaced });
  return true;
}

export function planShotRework(dsl, input = {}) {
  const shotId = typeof input.shotId === 'string' ? input.shotId.trim() : '';
  if (!shotId) throw reworkError(400, 'REWORK_SHOT_REQUIRED', '缺少目标镜头 shotId');
  const changesInput = input.changes && typeof input.changes === 'object' ? input.changes : {};
  const allowed = new Set(['durationFrames', 'move', 'pacing', 'camera', 'propState', 'action', 'assetReplace']);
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
  if (changesInput.action && typeof changesInput.action === 'object') {
    applyAction(shot, changesInput.action, scene, input.capabilities ?? null, changes);
  }
  if (changesInput.assetReplace && typeof changesInput.assetReplace === 'object') {
    applyAssetReplace(next, changesInput.assetReplace, input.assetIndex ?? null, changes);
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

function directorShotContent(shot) {
  return {
    id: shot.id,
    scene: shot.scene,
    durationFrames: shot.durationFrames,
    camera: (shot.camera ?? []).map(({ start, ...rest }) => rest),
    events: (shot.events ?? []).map(({ start_frame, startFrame, ...rest }) => rest),
  };
}

export function directorShotHashes(record) {
  const exact = {};
  const content = {};
  for (const shot of shotsFromDirectorPlan(record)) {
    exact[shot.id] = sha256(shot);
    content[shot.id] = sha256(directorShotContent(shot));
  }
  return { exact, content };
}

/**
 * 面向 director-plan/1 的镜头级结构化返工：
 * 不改写父方案，只修改目标镜头（及之后镜头的时间位移），并生成与 DSL 同口径的影响审计报告。
 */
export function planDirectorShotRework(planRecord, input = {}) {
  const shotId = typeof input.shotId === 'string' ? input.shotId.trim() : '';
  if (!shotId) throw reworkError(400, 'REWORK_SHOT_REQUIRED', '缺少目标镜头 shotId');
  const changesInput = input.changes && typeof input.changes === 'object' ? input.changes : {};
  const allowed = new Set(['durationFrames', 'move', 'pacing', 'camera', 'propState', 'action', 'assetReplace']);
  const unknown = Object.keys(changesInput).filter(key => !allowed.has(key));
  if (unknown.length) {
    throw reworkError(400, 'ENGINE_UNSUPPORTED_CHANGE',
      `Engine 不支持这些返工字段：${unknown.join('、')}。只允许 ${[...allowed].join(' / ')}`);
  }

  const nextPlan = clone(planRecord.plan);
  const nextBinding = clone(planRecord.binding);
  const nextTimeline = clone(planRecord.timeline);
  const beforeHashes = directorShotHashes(planRecord);
  const beforeFrames = Number(nextTimeline.totalFrames ?? 0);
  const fps = Number(nextTimeline.fps) || 30;
  const index = (nextTimeline.shots ?? []).findIndex(item => item.shotId === shotId);
  if (index < 0) throw reworkError(404, 'REWORK_SHOT_NOT_FOUND', `方案里没有镜头 ${shotId}`);

  const tlShot = nextTimeline.shots[index];
  const pShot = (nextPlan.shots ?? []).find(item => item.id === shotId) ?? null;
  const events = nextBinding.event_map?.[shotId] ?? (nextBinding.event_map[shotId] = []);
  const cues = nextBinding.camera_map?.[shotId] ?? (nextBinding.camera_map[shotId] = []);
  const changes = [];
  let delta = 0;

  if (changesInput.durationFrames !== undefined) {
    const dur = changesInput.durationFrames;
    if (!isInt(dur) || dur < 1) throw reworkError(400, 'REWORK_DURATION_INVALID', 'durationFrames 必须是正整数');
    const oldDur = tlShot.durationFrames;
    if (dur !== oldDur) {
      const overflow = events.find(ev => Number(ev.start_frame ?? 0) + Number(ev.duration_frames ?? 0) > dur);
      if (overflow) {
        throw reworkError(422, 'REWORK_EVENTS_OVERFLOW', `缩短到 ${dur} 帧后事件 ${overflow.id} 会超出镜头范围`);
      }
      delta = dur - oldDur;
      tlShot.durationFrames = dur;
      tlShot.endFrame = tlShot.startFrame + dur;
      if (pShot) pShot.durationSeconds = Number((dur / fps).toFixed(6));
      if (cues.length) {
        const last = cues.at(-1);
        if (delta > 0 && last.start + last.duration === oldDur) last.duration += delta;
        nextBinding.camera_map[shotId] = cues
          .filter(cue => cue.start < dur)
          .map(cue => (cue.start + cue.duration > dur ? { ...cue, duration: dur - cue.start } : cue));
      }
      let cursor = tlShot.endFrame;
      for (const later of nextTimeline.shots.slice(index + 1)) {
        const laterDur = Number(later.durationFrames ?? (Number(later.endFrame ?? 0) - Number(later.startFrame ?? 0)));
        later.startFrame = cursor;
        later.durationFrames = laterDur;
        later.endFrame = cursor + laterDur;
        cursor = later.endFrame;
      }
      nextTimeline.totalFrames = nextTimeline.shots.at(-1)?.endFrame ?? 0;
      changes.push({ field: 'durationFrames', from: oldDur, to: dur });
    }
  }

  if (changesInput.camera && typeof changesInput.camera === 'object') {
    const cam = changesInput.camera;
    const action = String(cam.action ?? cues[0]?.action ?? 'fixed');
    if (!['fixed', 'close_up'].includes(action)) {
      throw reworkError(422, 'CAMERA_ACTION_UNSUPPORTED', `plan 模式像素渲染仅验证 fixed / close_up（收到 ${action}）`);
    }
    const before = clone(cues);
    const nextPos = cam.position ? point(cam.position, '相机 position') : (cues[0]?.position ?? { x: 160, y: 90 });
    const zoom = action === 'close_up' ? Number(cam.zoom ?? cues[0]?.zoom ?? 2) : 1;
    if (action === 'close_up' && ![1, 2].includes(zoom)) {
      throw reworkError(422, 'CAMERA_ZOOM_UNVERIFIED', `close_up zoom=${zoom} 仅支持 1 或 2`);
    }
    nextBinding.camera_map[shotId] = [{
      id: cues[0]?.id ?? `cam-${shotId}`,
      start: 0,
      duration: tlShot.durationFrames,
      action,
      position: nextPos,
      ...(action === 'close_up' ? { zoom } : {}),
    }];
    if (pShot) {
      pShot.movement = action;
      pShot.shotSize = action === 'close_up' ? 'close-up' : 'medium';
    }
    if (canonical(before) !== canonical(nextBinding.camera_map[shotId])) {
      changes.push({ field: 'camera', from: before, to: clone(nextBinding.camera_map[shotId]) });
    }
  }

  if (changesInput.move && typeof changesInput.move === 'object') {
    const moveChange = changesInput.move;
    const ev = events.find(item => item.type === 'move' && (!moveChange.eventId || item.id === moveChange.eventId));
    if (!ev) throw reworkError(404, 'REWORK_MOVE_NOT_FOUND', `镜头 ${shotId} 没有可改移动事件`);
    const before = clone(ev);
    if (moveChange.to) ev.to = point(moveChange.to, `事件 ${ev.id} 的 to`);
    if (moveChange.durationFrames !== undefined) {
      if (!isInt(moveChange.durationFrames) || moveChange.durationFrames < 1) throw reworkError(400, 'REWORK_DURATION_INVALID', 'move durationFrames 非法');
      ev.duration_frames = moveChange.durationFrames;
    }
    if (moveChange.facing) ev.facing = String(moveChange.facing);
    if (canonical(before) !== canonical(ev)) changes.push({ field: 'move', eventId: ev.id, from: before, to: clone(ev) });
  }

  if (changesInput.pacing && typeof changesInput.pacing === 'object') {
    const pacingChange = changesInput.pacing;
    const ev = events.find(item => ['move', 'interact'].includes(item.type) && (!pacingChange.eventId || item.id === pacingChange.eventId));
    if (!ev) throw reworkError(404, 'REWORK_EVENT_NOT_FOUND', `镜头 ${shotId} 里没有可调时长的动作事件`);
    if (!isInt(pacingChange.durationFrames) || pacingChange.durationFrames < 1) {
      throw reworkError(400, 'REWORK_EVENT_DURATION', `事件 ${ev.id} 的 durationFrames 必须是正整数`);
    }
    if (Number(ev.start_frame ?? 0) + pacingChange.durationFrames > tlShot.durationFrames) {
      throw reworkError(422, 'EVENT_OUT_OF_SHOT', `事件 ${ev.id} 修改后会越出镜头 ${shotId}`);
    }
    const prevDur = Number(ev.duration_frames ?? 0);
    if (prevDur !== pacingChange.durationFrames) {
      ev.duration_frames = pacingChange.durationFrames;
      changes.push({ field: 'eventDuration', eventId: ev.id, from: prevDur, to: pacingChange.durationFrames });
    }
  }

  if (changesInput.propState && typeof changesInput.propState === 'object') {
    const propKey = String(changesInput.propState.prop ?? changesInput.propState.key ?? '').trim();
    const state = String(changesInput.propState.state ?? '').trim();
    const targetEntry = propKey ? nextBinding.prop_map?.[propKey] : Object.values(nextBinding.prop_map ?? {})[0];
    if (!targetEntry || !state) throw reworkError(404, 'REWORK_PROP_NOT_FOUND', '找不到目标道具绑定或状态为空');
    const prev = targetEntry.state;
    targetEntry.state = state;
    if (prev !== state) changes.push({ field: 'propState', target: targetEntry.instance_id, from: prev, to: state });
  }

  if (changesInput.action && typeof changesInput.action === 'object') {
    const act = changesInput.action;
    const actionType = String(act.type ?? act.action ?? '').trim();
    if (UNSUPPORTED_ENGINE_ACTIONS.has(actionType)) {
      throw reworkError(422, 'ENGINE_ACTION_UNSUPPORTED', `引擎不支持动作「${actionType}」`);
    }
    if (act.characterKey || act.actorAction) {
      const key = String(act.characterKey ?? Object.keys(nextBinding.character_map ?? {})[0] ?? '');
      const ch = nextBinding.character_map?.[key];
      if (!ch) throw reworkError(404, 'REWORK_CHARACTER_NOT_FOUND', `找不到角色 ${key}`);
      const prev = ch.action;
      ch.action = String(act.actorAction ?? act.action ?? prev).trim();
      if (prev !== ch.action) changes.push({ field: 'action', character: key, from: prev, to: ch.action });
    } else if (EVENT_TYPES.has(actionType)) {
      if (actionType === 'set_state' && act.state && typeof act.state === 'object' && 'facing' in act.state) {
        throw reworkError(422, 'ENGINE_ACTION_UNSUPPORTED', '引擎契约禁止 set_state 修改 facing');
      }
      const newId = String(act.eventId ?? `${shotId}-act-${events.length + 1}`);
      const ev = {
        id: newId,
        type: actionType,
        subject: String(act.subject ?? Object.values(nextBinding.character_map ?? {})[0]?.instance_id ?? ''),
        start_frame: isInt(act.startFrame) ? act.startFrame : 0,
        duration_frames: isInt(act.durationFrames) ? act.durationFrames : Math.min(24, tlShot.durationFrames),
        ...(act.to ? { to: point(act.to, `事件 ${newId} 的 to`) } : {}),
        ...(act.target ? { target: String(act.target) } : {}),
        ...(act.point ? { point: String(act.point) } : {}),
        ...(act.state ? { state: act.state } : {}),
        ...(act.facing ? { facing: String(act.facing) } : {}),
      };
      events.push(ev);
      if (Array.isArray(tlShot.events) && !tlShot.events.includes(newId)) tlShot.events.push(newId);
      changes.push({ field: 'action', eventId: newId, from: null, to: clone(ev) });
    } else if (actionType) {
      throw reworkError(422, 'ENGINE_ACTION_UNSUPPORTED', `引擎不支持动作「${actionType}」`);
    }
  }

  if (changesInput.assetReplace && typeof changesInput.assetReplace === 'object') {
    const fromRef = String(changesInput.assetReplace.fromRef ?? '').trim();
    const toRef = String(changesInput.assetReplace.toRef ?? '').trim();
    if (!fromRef || !toRef) throw reworkError(400, 'REWORK_ASSET_REQUIRED', 'assetReplace 需要 fromRef 与 toRef');
    if (NON_EXECUTABLE_ASSET_KINDS.has(toRef.split('/')[0])) {
      throw reworkError(422, 'ASSET_KIND_NOT_EXECUTABLE', `资产「${toRef}」属于尚未支持播放执行的类型`);
    }
    if (input.assetIndex && typeof input.assetIndex === 'object') {
      const items = Array.isArray(input.assetIndex.assets)
        ? input.assetIndex.assets
        : Array.isArray(input.assetIndex)
          ? input.assetIndex
          : Object.values(input.assetIndex.assets ?? input.assetIndex ?? {});
      const found = items.find(item => item?.ref === toRef || item?.id === toRef || `${item?.asset_id}@${item?.version}` === toRef);
      if (!found) throw reworkError(422, 'ASSET_NOT_IN_INDEX', `替换资产「${toRef}」不在资产索引中`);
      const status = found.descriptor_status ?? found.status ?? found.approvalStatus ?? (found.approved === true ? 'approved' : null);
      const notApproved = found.production_eligible === false
        || found.descriptorOnly === true
        || found.producible === false
        || found.quarantined === true
        || (status && !['approved', 'ready'].includes(status));
      if (notApproved) {
        throw reworkError(422, 'ASSET_NOT_APPROVED', `资产「${toRef}」未获生产批准`);
      }
    }
    let replaced = 0;
    for (const entry of Object.values(nextBinding.scene_map ?? {})) {
      if (entry.scene_ref === fromRef) { entry.scene_ref = toRef; replaced += 1; }
    }
    for (const entry of Object.values(nextBinding.character_map ?? {})) {
      if (entry.asset_ref === fromRef) { entry.asset_ref = toRef; replaced += 1; }
    }
    for (const entry of Object.values(nextBinding.prop_map ?? {})) {
      if (entry.asset_ref === fromRef) { entry.asset_ref = toRef; replaced += 1; }
    }
    if (!replaced) throw reworkError(404, 'REWORK_ASSET_NOT_FOUND', `方案中未找到资产引用「${fromRef}」`);
    changes.push({ field: 'assetReplace', from: fromRef, to: toRef, count: replaced });
  }

  if (!changes.length) throw reworkError(400, 'REWORK_NO_CHANGE', '没有产生任何实际修改，未创建子版本');

  const check = validateDirectorPlan({
    plan: nextPlan, binding: nextBinding, timeline: nextTimeline,
    assetIndex: input.assetIndex ?? null, capabilities: input.capabilities ?? null,
  });
  if (check.status === 'blocked') {
    const errMsg = check.findings.filter(f => f.severity === 'error').map(f => f.message).join('；');
    throw reworkError(422, check.findings[0]?.code ?? 'REWORK_PLAN_INVALID', errMsg || '返工后方案校验失败');
  }

  const nextRecord = { plan: nextPlan, binding: nextBinding, timeline: nextTimeline };
  const afterHashes = directorShotHashes(nextRecord);
  const changedShots = [];
  const shiftedShots = [];
  for (const s of shotsFromDirectorPlan(planRecord)) {
    const afterShot = shotsFromDirectorPlan(nextRecord).find(x => x.id === s.id);
    if (canonical(s) === canonical(afterShot)) continue;
    changedShots.push(s.id);
    if (s.id !== shotId && beforeHashes.content[s.id] === afterHashes.content[s.id]) shiftedShots.push(s.id);
  }
  const otherShotsUnchanged = shotsFromDirectorPlan(planRecord).every(s =>
    s.id === shotId || beforeHashes.content[s.id] === afterHashes.content[s.id]);
  const afterFrames = Number(nextTimeline.totalFrames ?? 0);
  const frameDelta = afterFrames - beforeFrames;
  const report = {
    schema: REWORK_SCHEMA,
    algorithm: 'director-plan-rework@1',
    generatedAt: new Date().toISOString(),
    targetShotId: shotId,
    targetShotIndex: index,
    instruction: typeof input.instruction === 'string' ? input.instruction.slice(0, 1000) : '',
    requestedBy: input.requestedBy ?? null,
    changes,
    warnings: check.findings.filter(f => f.severity !== 'error'),
    frameDelta,
    framesBefore: beforeFrames,
    framesAfter: afterFrames,
    durationBefore: Number((beforeFrames / fps).toFixed(3)),
    durationAfter: Number((afterFrames / fps).toFixed(3)),
    changedShots,
    shiftedShots,
    otherShotsUnchanged,
    parentUntouched: true,
    shotHashes: { before: beforeHashes.exact, after: afterHashes.exact, contentBefore: beforeHashes.content, contentAfter: afterHashes.content },
    impact: {
      targetShot: shotId,
      laterShots: nextTimeline.shots.slice(index + 1).map(item => item.shotId),
      fullRender: true,
      renderReason: 'Engine 只支持整片编译/渲染，不做单镜头文件级复用',
      voiceReuse: '台词未修改，配音按句复用',
      subtitleRegenerate: true,
    },
  };
  return { plan: nextPlan, binding: nextBinding, timeline: nextTimeline, validation: { status: check.status, counts: check.counts }, findings: check.findings, report };
}
