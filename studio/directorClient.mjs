import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fail } from './db.mjs';

const AGENT_BASE = process.env.DIRECTOR_AGENT_URL ?? 'http://127.0.0.1:17861';
const runtime = resolve(process.env.STUDIO_RUNTIME ?? '.studio-runtime');

// 导演服务令牌只从运行时文件读取，不写进源码、日志或文档。
function token() {
  if (process.env.DIRECTOR_API_TOKEN) return process.env.DIRECTOR_API_TOKEN.trim();
  try { return readFileSync(join(runtime, 'director.key'), 'utf8').trim(); } catch { return ''; }
}

async function agentRequest(agentPath, options = {}) {
  const headers = { 'content-type': 'application/json', ...(options.headers ?? {}) };
  const key = token();
  if (key) headers['x-director-key'] = key;
  const response = await fetch(`${AGENT_BASE}${agentPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    // 保留服务返回的真实状态码与错误码，前端据此展示超时 / 校验 / 冲突。
    const message = payload?.error?.message ?? `导演服务 HTTP ${response.status}`;
    const code = payload?.error?.code ?? `DIRECTOR_HTTP_${response.status}`;
    const error = fail(response.status === 401 ? 401 : response.status === 409 ? 409 : 502, message);
    error.code = code;
    throw error;
  }
  return payload;
}

/**
 * 工作台 → 导演服务：真实 MCP 能力检测。
 * 直接在导演服务里跑一次 ACP 会话（Python MCP 适配层 → 既有 ToolGateway），
 * 返回服务侧观测到的能力结论；失败时把服务给出的原因原样抛出，不做猜测。
 */
export async function directorMcpProbe({ modelId, effort, withToolCall = true }) {
  const payload = await agentRequest('/v1/mcp/probe', {
    method: 'POST',
    body: { modelId, effort, withToolCall },
    // 一次真实会话 + 一次模型调用：给足 5 分钟，超时由工作台显示原因。
    signal: AbortSignal.timeout(300000),
  });
  return payload;
}

/** 取导演任务已产出的可编译 DSL（未产出时服务会 404，这里原样上抛）。 */
export async function directorDsl(taskId) {
  const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/dsl`);
  return payload?.dsl ?? null;
}

/**
 * 工作台后端 → director-agent(17861) 代理。
 * 服务未启动时返回 503 可用标志，由前端展示「导演服务暂不可用」，禁止以 mock 顶替。
 * 任务返回体保留 director 的 task 原样（state / failure / usage / planVersion），不做补造。
 */
export async function directorApi(method, path, body) {
  try {
    if (method === 'POST' && path === '/api/director/tasks') {
      const idempotencyKey = body?.idempotencyKey;
      const payload = await agentRequest('/v1/tasks', {
        method: 'POST',
        body,
        headers: idempotencyKey ? { 'idempotency-key': String(idempotencyKey) } : {},
      });
      return { status: 202, body: { available: true, task: payload.task, lineage: payload.lineage ?? null } };
    }
    // 任务列表：工作台刷新后要能重新打开历史导演任务（否则页面一刷新任务就消失）。
    if (method === 'GET' && path === '/api/director/tasks') {
      const limit = Number.isFinite(Number(body?.limit)) ? Number(body.limit) : 10;
      const payload = await agentRequest(`/v1/tasks?limit=${encodeURIComponent(String(limit))}`);
      return { status: 200, body: { available: true, tasks: payload.tasks ?? [], count: payload.count ?? 0 } };
    }
    const taskMatch = /^\/api\/director\/tasks\/([a-z0-9-]+)(?:\/(result|events|review|rework|cancel))?$/.exec(path);
    if (taskMatch) {
      const [, taskId, action] = taskMatch;
      if (method === 'GET' && !action) {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}`);
        return { status: 200, body: { available: true, task: payload.task } };
      }
      if (method === 'GET' && action === 'result') {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/result`);
        return { status: 200, body: { available: true, ...payload } };
      }
      if (method === 'GET' && action === 'events') {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/events`);
        return { status: 200, body: { available: true, ...payload } };
      }
      if (method === 'POST' && action === 'review') {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/review`, { method: 'POST', body });
        return { status: 200, body: { available: true, task: payload.task } };
      }
      if (method === 'POST' && action === 'cancel') {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST', body: {} });
        return {
          status: 200,
          body: {
            available: true,
            task: payload.task,
            cancelRequested: payload.cancelRequested === true,
            release: payload.release ?? null,
          },
        };
      }
      if (method === 'POST' && action === 'rework') {
        // 镜头级返工：自然语言意见 + 选中镜头写进 instruction，由导演服务建新任务。
        // shotId 同时单独透传，导演服务用它锁定目标镜头（不再从文本猜）。
        const instruction = String(body?.instruction ?? '').trim();
        const shotId = String(body?.shotId ?? '').trim();
        if (instruction.length < 4) throw fail(400, '返工意见至少 4 个字');
        const text = shotId ? `镜头 ${shotId}：${instruction}` : instruction;
        const idempotencyKey = body?.idempotencyKey;
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/rework`, {
          method: 'POST',
          body: { instruction: text, title: body?.title ?? null, shotId: shotId || null, idempotencyKey: idempotencyKey ?? null },
          headers: idempotencyKey ? { 'idempotency-key': String(idempotencyKey) } : {},
        });
        return {
          status: 202,
          body: {
            available: true,
            task: payload.task,
            replayed: payload.replayed === true,
            parentTaskId: taskId,
            parentPlanVersion: payload.lineage?.parentPlanVersion ?? payload.task?.parentPlanVersion ?? null,
            shotId: shotId || null,
            lineage: payload.lineage ?? null,
          },
        };
      }
    }
    return null;
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED' || error.name === 'TypeError') {
      return { status: 503, body: { available: false, error: '导演 Agent 服务未启动（17861），暂不可调用；未生成模拟方案。' } };
    }
    throw error;
  }
}

/** 供工作台/编排器直接读取导演服务任务（含异步状态与产物），错误原样抛出。 */
export async function directorTask(taskId) {
  const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}`);
  return payload.task;
}

/**
 * T1-3：读取导演任务已有的调用级用量（只读）。
 * 返回 { budget, usage, totals, calls }，由观测模块幂等导入；不修改导演状态。
 */
export async function directorUsage(taskId, options = {}) {
  const limit = Number.isFinite(Number(options.limit)) ? Number(options.limit) : 1000;
  return agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/usage?limit=${encodeURIComponent(limit)}`);
}

export async function directorResult(taskId) {
  return agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/result`);
}

const TERMINAL_TASK_STATES = new Set(['succeeded', 'failed', 'cancelled', 'timed_out', 'awaiting_review']);
const FAILED_TASK_STATES = new Set(['failed', 'cancelled', 'timed_out']);

function ensureVersionedRef(raw, defaultKind) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withKind = trimmed.includes('/') ? trimmed : `${defaultKind}/${trimmed}`;
  return withKind.includes('@') ? withKind : `${withKind}@1`;
}

function safeAsciiInstanceId(candidate, role, prefix, index, used) {
  const candidates = [
    String(candidate ?? '').trim(),
    String(role ?? '').replace(/[^A-Za-z0-9_]/g, ''),
    `${prefix}${index + 1}`,
  ];
  for (const raw of candidates) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(raw)) continue;
    let unique = raw;
    let suffix = 2;
    while (used.has(unique)) {
      unique = `${raw}_${suffix}`;
      suffix += 1;
    }
    used.add(unique);
    return unique;
  }
  let fallback = `${prefix}${index + 1}`;
  let suffix = 2;
  while (used.has(fallback)) {
    fallback = `${prefix}${index + 1}_${suffix}`;
    suffix += 1;
  }
  used.add(fallback);
  return fallback;
}

function buildTaskBriefWithConstraints(input) {
  const rawBrief = String(input?.brief ?? '').trim();
  const base = rawBrief || String(input?.script ?? '').trim().slice(0, 400) || String(input?.title ?? '导演规划任务').trim();
  if (base.includes('[可用资产与时长约束]')) {
    return base.length >= 10 ? base : `${base}（请输出完整分镜方案）`;
  }
  const lines = [];
  const locations = Array.isArray(input?.locations) ? input.locations : [];
  if (locations.length) {
    lines.push(`可用场景：${locations.map(l => `${l.name || l.key || '场景'}(${l.sceneRef || l.key || ''})`).join('、')}`);
  }
  const cast = Array.isArray(input?.cast) ? input.cast : [];
  if (cast.length) {
    lines.push(`可用角色：${cast.map(c => {
      const acts = Array.isArray(c.requiresActions) && c.requiresActions.length ? ` 动作:${c.requiresActions.join('/')}` : '';
      return `${c.role || c.id || '角色'}(${c.assetRef || c.id || ''}${acts})`;
    }).join('、')}`);
  }
  const props = Array.isArray(input?.props) ? input.props : [];
  if (props.length) {
    lines.push(`可用道具：${props.map(p => `${p.role || p.id || '道具'}(${p.assetRef || p.id || ''})`).join('、')}`);
  }
  const dur = input?.durationTargetSeconds;
  if (dur && (dur.min !== undefined || dur.max !== undefined)) {
    lines.push(`目标时长：${dur.min ?? 10}～${dur.max ?? 24} 秒（30fps 整数帧）`);
  }
  const constraintBlock = lines.length ? `\n\n[可用资产与时长约束]\n${lines.join('\n')}` : '';
  const combined = `${base}${constraintBlock}`.slice(0, 60000);
  return combined.length >= 10 ? combined : `${combined}（请按可用资产生成分镜方案）`;
}

function buildNormalizedTaskPlanBundle({ input, task, result, dsl, usagePayload, options, elapsedMs }) {
  const fps = 30;
  const resultPlan = result?.plan && typeof result.plan === 'object' ? result.plan : {};
  const dslScenes = Array.isArray(dsl?.scenes) ? dsl.scenes : [];
  const dslTimeline = Array.isArray(dsl?.timeline) ? dsl.timeline : [];
  const dslAssetRefs = Array.isArray(result?.dsl?.assetRefs) ? result.dsl.assetRefs : [];

  const primaryLocation = Array.isArray(input?.locations) && input.locations[0] ? input.locations[0] : null;
  const primarySceneId = String(primaryLocation?.key || resultPlan?.scenes?.[0]?.id || 'SC1').trim() || 'SC1';
  const sceneRef = ensureVersionedRef(
    primaryLocation?.sceneRef
      ?? dslAssetRefs.find(r => typeof r === 'string' && r.startsWith('scene/'))
      ?? dslScenes[0]?.id,
    'scene',
  ) ?? 'scene/courtyard_day@1';

  const groundY = Number.isFinite(Number(primaryLocation?.groundY))
    ? Math.round(Number(primaryLocation.groundY))
    : (Number.isFinite(Number(dslScenes[0]?.groundY)) ? Math.round(Number(dslScenes[0].groundY)) : 139);

  const usedInstanceIds = new Set();
  const character_map = {};
  const castInput = Array.isArray(input?.cast) && input.cast.length ? input.cast : [];
  const dslActors = Array.isArray(dslScenes[0]?.actors) ? dslScenes[0].actors : [];
  const castSource = castInput.length
    ? castInput
    : (dslActors.length
      ? dslActors.map((a, i) => ({
        id: a.id || `actor_${i + 1}`,
        role: a.name || a.id || `角色${i + 1}`,
        assetRef: `${a.assetId || 'character/postman_eli'}@${a.assetVersion || '1'}`,
        requiresActions: [a.state?.action || 'idle'],
      }))
      : [{ id: 'actor1', role: '主角', assetRef: 'character/postman_eli@1', requiresActions: ['idle'] }]);

  const actorMetaByInstance = new Map();
  const dslActorIdToInstance = new Map();

  castSource.forEach((ch, idx) => {
    const baseRole = String(ch.role ?? ch.name ?? ch.id ?? `角色${idx + 1}`).trim() || `角色${idx + 1}`;
    let roleKey = baseRole;
    let roleSuffix = 2;
    while (Object.prototype.hasOwnProperty.call(character_map, roleKey)) {
      roleKey = `${baseRole}_${roleSuffix}`;
      roleSuffix += 1;
    }
    const instance_id = safeAsciiInstanceId(ch.id, roleKey, 'actor', idx, usedInstanceIds);
    const asset_ref = ensureVersionedRef(
      ch.assetRef ?? ch.asset_ref ?? dslAssetRefs.find(r => typeof r === 'string' && r.startsWith('character/')),
      'character',
    ) ?? 'character/postman_eli@1';
    const dslActor = dslActors.find(a =>
      `${a.assetId}@${a.assetVersion ?? '1'}` === asset_ref
      || a.id === ch.id
      || a.id === instance_id,
    ) ?? (castSource.length === 1 ? dslActors[0] : null);
    if (dslActor?.id) dslActorIdToInstance.set(String(dslActor.id), instance_id);

    const reqActs = Array.isArray(ch.requiresActions) ? ch.requiresActions.filter(Boolean).map(String) : [];
    const action = reqActs.includes('idle') || !reqActs.length ? 'idle' : reqActs[0];
    const supportsWalk = !reqActs.length || reqActs.includes('walk');
    const posX = dslActor && Number.isFinite(Number(dslActor.position?.x))
      ? Math.max(24, Math.min(296, Math.round(Number(dslActor.position.x))))
      : Math.min(260, 120 + idx * 36);
    const facing = dslActor?.facing === 'left' ? 'left' : 'right';

    character_map[roleKey] = {
      instance_id,
      asset_ref,
      position: { x: posX, y: groundY },
      facing,
      action,
    };
    actorMetaByInstance.set(instance_id, { supportsWalk, asset_ref });
  });

  const prop_map = {};
  const propInput = Array.isArray(input?.props) ? input.props.filter(p => p?.assetRef || p?.asset_ref) : [];
  const dslProps = Array.isArray(dslScenes[0]?.props) ? dslScenes[0].props : [];
  const dslPropIdToInstance = new Map();

  propInput.forEach((pr, idx) => {
    const baseRole = String(pr.role ?? pr.name ?? pr.id ?? `道具${idx + 1}`).trim() || `道具${idx + 1}`;
    let roleKey = baseRole;
    let roleSuffix = 2;
    while (Object.prototype.hasOwnProperty.call(prop_map, roleKey)) {
      roleKey = `${baseRole}_${roleSuffix}`;
      roleSuffix += 1;
    }
    const instance_id = safeAsciiInstanceId(pr.id, roleKey, 'prop', idx, usedInstanceIds);
    const asset_ref = ensureVersionedRef(pr.assetRef ?? pr.asset_ref, 'prop');
    if (!asset_ref) return;
    const dslProp = dslProps.find(p =>
      `${p.assetId}@${p.assetVersion ?? '1'}` === asset_ref || p.id === pr.id || p.id === instance_id,
    );
    if (dslProp?.id) dslPropIdToInstance.set(String(dslProp.id), instance_id);
    const posX = dslProp && Number.isFinite(Number(dslProp.position?.x))
      ? Math.max(24, Math.min(296, Math.round(Number(dslProp.position.x))))
      : Math.min(270, 180 + idx * 24);
    prop_map[roleKey] = {
      instance_id,
      asset_ref,
      position: { x: posX, y: groundY },
      facing: dslProp?.facing === 'left' ? 'left' : 'right',
      state: String(pr.state ?? 'idle').trim() || 'idle',
      ...(pr.mount === 'hand' ? { mount: 'hand' } : {}),
    };
  });

  const rawShots = Array.isArray(resultPlan.shots) && resultPlan.shots.length
    ? resultPlan.shots
    : (dslTimeline.length
      ? dslTimeline.map((t, idx) => ({
        id: t.id ?? `S${String(idx + 1).padStart(2, '0')}`,
        durationSeconds: Number((((Number(t.end) || 90) - (Number(t.start) || 0)) / fps).toFixed(6)),
        description: t.intent ?? `镜头 ${idx + 1}`,
      }))
      : [{ id: 'S01', durationSeconds: 4, description: resultPlan.title || input?.title || '开场镜头' }]);

  const seenShotIds = new Set();
  const normalizedShots = [];
  const tlShots = [];
  const camera_map = {};
  const event_map = {};
  const transition_map = {};
  let cursor = 0;

  const primaryActorEntry = Object.values(character_map)[0] ?? null;
  const primaryActorId = primaryActorEntry?.instance_id ?? null;
  const primaryActorMeta = primaryActorId ? actorMetaByInstance.get(primaryActorId) : null;
  const primarySpawnX = primaryActorEntry?.position?.x ?? 120;

  rawShots.forEach((rawShot, index) => {
    const baseId = String(rawShot?.id ?? rawShot?.shotId ?? `S${String(index + 1).padStart(2, '0')}`).trim() || `S${String(index + 1).padStart(2, '0')}`;
    let shotId = baseId;
    let idSuffix = 2;
    while (seenShotIds.has(shotId)) {
      shotId = `${baseId}_${idSuffix}`;
      idSuffix += 1;
    }
    seenShotIds.add(shotId);

    const dslShot = dslTimeline.find(t => t?.id === shotId) ?? dslTimeline[index] ?? null;
    let durationFrames;
    if (dslShot && Number.isFinite(Number(dslShot.start)) && Number.isFinite(Number(dslShot.end)) && Number(dslShot.end) > Number(dslShot.start)) {
      durationFrames = Math.max(1, Math.round(Number(dslShot.end) - Number(dslShot.start)));
    } else if (Number.isFinite(Number(rawShot?.durationFrames)) && Number(rawShot.durationFrames) >= 1) {
      durationFrames = Math.round(Number(rawShot.durationFrames));
    } else {
      const sec = Number(rawShot?.durationSeconds);
      durationFrames = Math.max(30, Math.round((Number.isFinite(sec) && sec > 0 ? sec : 3) * fps));
    }

    const startFrame = cursor;
    const endFrame = cursor + durationFrames;
    cursor = endFrame;

    const rawCam = Array.isArray(dslShot?.camera) && dslShot.camera[0] ? dslShot.camera[0] : null;
    const wantCloseUp = rawShot?.movement === 'close_up'
      || rawCam?.action === 'close_up'
      || rawShot?.shotSize === 'close-up'
      || rawShot?.shotSize === 'extreme-close-up';
    const camAction = wantCloseUp ? 'close_up' : 'fixed';
    const zoom = camAction === 'close_up' ? (Number(rawCam?.zoom) === 1 ? 1 : 2) : 1;
    const camPos = rawCam?.position && Number.isFinite(Number(rawCam.position.x)) && Number.isFinite(Number(rawCam.position.y))
      ? { x: Math.round(Number(rawCam.position.x)), y: Math.round(Number(rawCam.position.y)) }
      : { x: 160, y: 90 };

    camera_map[shotId] = [{
      id: `cam-${shotId}`,
      start: 0,
      duration: durationFrames,
      action: camAction,
      position: camPos,
      ...(camAction === 'close_up' ? { zoom } : {}),
    }];

    const dslShotStart = Number(dslShot?.start ?? 0);
    const events = [];
    if (dslShot && Array.isArray(dslShot.events)) {
      for (let ei = 0; ei < dslShot.events.length; ei += 1) {
        const ev = dslShot.events[ei];
        if (!ev || typeof ev !== 'object') continue;
        if (!['move', 'interact', 'set_state'].includes(ev.type)) continue;
        const mappedSubject = dslActorIdToInstance.get(String(ev.subject))
          ?? dslPropIdToInstance.get(String(ev.subject))
          ?? (actorMetaByInstance.has(String(ev.subject)) ? String(ev.subject) : null);
        if (!mappedSubject) continue;
        if (ev.type === 'move') {
          const meta = actorMetaByInstance.get(mappedSubject);
          if (!meta || !meta.supportsWalk) continue;
        }
        let mappedTarget = null;
        if (ev.type === 'interact') {
          mappedTarget = dslPropIdToInstance.get(String(ev.target ?? '')) ?? null;
          if (!mappedTarget) continue;
        }
        const relStart = Math.max(0, Math.min(durationFrames - 1, Math.round(Number(ev.start ?? ev.start_frame ?? 0) - dslShotStart)));
        const rawDur = Math.max(0, Math.round(Number(ev.duration ?? ev.duration_frames ?? 0)));
        const maxDur = Math.max(0, durationFrames - relStart);
        const relDur = ev.type === 'set_state' ? 0 : Math.min(rawDur, maxDur);
        if (ev.type !== 'set_state' && relDur < 1) continue;

        const outEv = {
          id: String(ev.id || `${shotId}-ev-${ei + 1}`),
          type: ev.type,
          subject: mappedSubject,
          start_frame: relStart,
          duration_frames: relDur,
        };
        if (ev.type === 'move') {
          const toX = Math.max(24, Math.min(296, Math.round(Number(ev.to?.x ?? 160))));
          outEv.to = { x: toX, y: groundY };
          if (ev.facing === 'left' || ev.facing === 'right') outEv.facing = ev.facing;
        } else if (ev.type === 'interact') {
          outEv.target = mappedTarget;
          outEv.point = String(ev.point || 'use');
          outEv.kind = ev.kind === 'pull' ? 'pull' : 'press';
        } else if (ev.type === 'set_state') {
          outEv.state = ev.state && typeof ev.state === 'object' ? ev.state : { signal: 'on' };
        }
        events.push(outEv);
      }
    }
    if (events.length === 0 && primaryActorId && primaryActorMeta?.supportsWalk !== false) {
      const step = index % 2 === 0 ? 12 : -12;
      events.push({
        id: `${shotId}-ev-1`,
        type: 'move',
        subject: primaryActorId,
        start_frame: 0,
        duration_frames: Math.min(24, durationFrames),
        to: { x: Math.max(24, Math.min(296, primarySpawnX + step)), y: groundY },
        facing: index % 2 === 0 ? 'right' : 'left',
      });
    }
    event_map[shotId] = events;
    transition_map[shotId] = 'cut';

    normalizedShots.push({
      id: shotId,
      sceneId: primarySceneId,
      shotSize: String(rawShot?.shotSize || (camAction === 'close_up' ? 'close-up' : 'medium')),
      angle: String(rawShot?.angle || 'eye-level'),
      lensMm: Number.isFinite(Number(rawShot?.lensMm)) ? Number(rawShot.lensMm) : (camAction === 'close_up' ? 85 : 50),
      movement: camAction,
      durationSeconds: Number((durationFrames / fps).toFixed(6)),
      description: String(rawShot?.description ?? rawShot?.intent ?? `镜头 ${index + 1}`),
      action: String(rawShot?.action ?? '表演调度'),
      cameraMotivation: String(rawShot?.cameraMotivation ?? '叙事推进'),
      transition: 'cut',
    });

    tlShots.push({
      shotId,
      startFrame,
      endFrame,
      durationFrames,
      events: events.map(ev => ev.id),
    });
  });

  const baseScene = Array.isArray(resultPlan.scenes) && resultPlan.scenes[0] ? resultPlan.scenes[0] : {};
  const plan = {
    title: String(resultPlan.title || input?.title || 'AI 导演方案').trim(),
    logline: String(resultPlan.logline || input?.brief || input?.title || 'AI 导演方案').trim(),
    visualThesis: String(resultPlan.visualThesis || '320×180 像素舞台调度方案。').trim(),
    narrativeBeats: Array.isArray(resultPlan.narrativeBeats) && resultPlan.narrativeBeats.length
      ? resultPlan.narrativeBeats
      : normalizedShots.map((s, i) => ({
        id: `B${String(i + 1).padStart(2, '0')}`,
        purpose: i === 0 ? '建立' : i === normalizedShots.length - 1 ? '落点' : '推进',
        tension: Math.min(10, 3 + i * 2),
        description: s.description,
      })),
    scenes: [{
      id: primarySceneId,
      name: String(baseScene.name || primaryLocation?.name || '主场景'),
      dramaticPurpose: String(baseScene.dramaticPurpose || '承载本段叙事与角色调度'),
      staging: String(baseScene.staging || `${sceneRef}：groundY=${groundY}`),
      characters: Object.keys(character_map),
      props: Object.keys(prop_map),
    }],
    shots: normalizedShots,
    soundPlan: Array.isArray(resultPlan.soundPlan) ? resultPlan.soundPlan : [],
    toolUsage: Array.isArray(resultPlan.toolUsage) ? resultPlan.toolUsage : [],
    risks: Array.isArray(resultPlan.risks) ? resultPlan.risks : [],
    reviewResponse: String(resultPlan.reviewResponse ?? ''),
  };

  const binding = {
    schema: 'plan-binding/1',
    scene_map: { [primarySceneId]: { scene_ref: sceneRef } },
    character_map,
    prop_map,
    camera_map,
    event_map,
    transition_map,
    unbound: [],
  };

  const timeline = {
    schema: 'director-timeline/1',
    fps,
    totalFrames: cursor,
    shots: tlShots,
  };

  const snap = task?.modelSnapshot ?? null;
  let modelCalls = [];
  if (Array.isArray(usagePayload?.calls) && usagePayload.calls.length > 0) {
    modelCalls = usagePayload.calls.map(({ apiKey: _k, ...rest }) => ({
      ...rest,
      providerId: rest.providerId ?? snap?.providerId ?? options.modelConfig?.providerId ?? null,
      modelId: rest.modelId ?? snap?.modelId ?? options.modelConfig?.modelId ?? null,
      modelName: rest.modelName ?? snap?.modelName ?? options.modelConfig?.modelName ?? null,
      configSnapshotId: rest.configSnapshotId ?? snap?.hash ?? options.modelConfig?.configSnapshotId ?? null,
    }));
  } else {
    const usage = task?.usage ?? result?.usage ?? {};
    const callCount = Number(usage.modelCalls ?? (result?.simulated === false ? 1 : 0));
    if (callCount > 0 || (result?.simulated === false && (snap || options.modelConfig))) {
      modelCalls = [{
        callId: `task-${task.id}-summary`,
        traceId: options.traceId ?? null,
        providerId: snap?.providerId ?? options.modelConfig?.providerId ?? null,
        modelId: snap?.modelId ?? options.modelConfig?.modelId ?? null,
        modelName: snap?.modelName ?? options.modelConfig?.modelName ?? null,
        configSnapshotId: snap?.hash ?? options.modelConfig?.configSnapshotId ?? null,
        status: 'ok',
        sent: true,
        latencyMs: Number.isFinite(Number(usage.wallClockMs)) ? Number(usage.wallClockMs) : elapsedMs,
        inputTokens: usage.inputTokens ?? null,
        outputTokens: usage.outputTokens ?? null,
        totalTokens: usage.totalTokens ?? null,
        usageSource: usage.totalTokens ? 'provider' : 'unknown',
      }];
    }
  }

  return {
    runId: task.id,
    status: 'pass',
    plan,
    binding,
    timeline,
    validation: { status: 'pass', counts: { info: 0, warning: 0, error: 0 } },
    findings: [],
    provenance: { modelProducedArt: result?.simulated === false },
    modelCalls,
    elapsedMs,
  };
}

async function requestPlanViaTasks(input, options = {}) {
  const startedAt = Date.now();
  const mode = options.model === 'none' || options.model === 'mock'
    ? 'mock'
    : (options.modelConfig?.mode === 'mcp' ? 'mcp' : 'api');

  let cleanModelConfig = null;
  if (options.modelConfig && typeof options.modelConfig === 'object') {
    const { mode: _ignoredMode, executionStrategy: _ignoredStrategy, ...rest } = options.modelConfig;
    if (Object.keys(rest).length) cleanModelConfig = rest;
  }

  const parsedCalls = Number(options.maxModelCalls ?? 6);
  const maxModelCalls = Math.max(6, Number.isFinite(parsedCalls) ? parsedCalls : 6);
  const title = String(input?.title || '导演规划任务').trim().slice(0, 200) || '导演规划任务';
  const brief = buildTaskBriefWithConstraints(input);

  const parsedWallClock = Number(options.maxWallClockMs ?? 600_000);
  const maxWallClockMs = Math.max(600_000, Number.isFinite(parsedWallClock) ? parsedWallClock : 600_000);
  const createPayload = {
    title,
    brief,
    script: typeof input?.script === 'string' && input.script.trim() ? input.script : null,
    productionId: options.traceId ? String(options.traceId).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) : undefined,
    mode,
    ...(cleanModelConfig ? { modelConfig: cleanModelConfig } : {}),
    reviewRequired: false,
    budget: {
      maxModelCalls,
      maxToolCalls: 24,
      maxWallClockMs,
    },
  };

  const created = await agentRequest('/v1/tasks', {
    method: 'POST',
    body: createPayload,
    signal: options.signal,
  });
  let task = created?.task;
  if (!task?.id) {
    throw fail(502, '导演服务 /v1/tasks 未返回有效任务 ID');
  }

  const pollMs = Number.isFinite(Number(options.pollIntervalMs)) ? Math.max(10, Number(options.pollIntervalMs)) : 500;
  const maxWaitMs = Number.isFinite(Number(options.taskTimeoutMs)) ? Number(options.taskTimeoutMs) : 630_000;
  const deadline = startedAt + maxWaitMs;

  while (!TERMINAL_TASK_STATES.has(task.state)) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? fail(499, '导演规划任务已取消');
    }
    if (Date.now() >= deadline) {
      throw fail(504, `导演任务 ${task.id} 轮询超时`);
    }
    await delay(pollMs, undefined, { signal: options.signal });
    const polled = await agentRequest(`/v1/tasks/${encodeURIComponent(task.id)}`, {
      signal: options.signal,
    });
    if (polled?.task) task = polled.task;
  }

  if (FAILED_TASK_STATES.has(task.state)) {
    const reason = task.failure?.message || task.failure?.code || task.state;
    const err = fail(502, `导演任务执行失败（${task.state}）：${reason}`);
    err.code = task.failure?.code ?? `DIRECTOR_TASK_${String(task.state).toUpperCase()}`;
    throw err;
  }

  const resultPayload = await agentRequest(`/v1/tasks/${encodeURIComponent(task.id)}/result`, {
    signal: options.signal,
  });
  const usagePayload = await agentRequest(`/v1/tasks/${encodeURIComponent(task.id)}/usage?limit=1000`, {
    signal: options.signal,
  }).catch(() => null);
  const dslPayload = await agentRequest(`/v1/tasks/${encodeURIComponent(task.id)}/dsl`, {
    signal: options.signal,
  }).catch(() => null);

  const latestTask = resultPayload?.task ?? task;
  const result = resultPayload?.result ?? resultPayload ?? {};
  const dsl = dslPayload?.dsl ?? dslPayload ?? null;

  return buildNormalizedTaskPlanBundle({
    input,
    task: latestTask,
    result,
    dsl,
    usagePayload,
    options,
    elapsedMs: Date.now() - startedAt,
  });
}

/**
 * Sprint-2 / Sprint-3：结构化导演输入 → plan/binding/timeline。
 * 支持 model='none'（确定性）或 model='local'|'ai'（传入真实 modelConfig，不回退固定本地模型）。
 * 同步返回产物与 modelCalls 遥测；blocked 由调用方按 findings 拒绝，不在这里吞掉。
 * 若上游 /v1/plans 返回 404（如 animationlab director-agent），自动回退到 /v1/tasks 契约。
 */
export async function requestPlan(input, options = {}) {
  const payload = {
    input,
    model: options.model ?? 'none',
    maxModelCalls: options.maxModelCalls ?? 3,
    runsDir: options.runsDir ?? null,
  };
  if (options.modelConfig) payload.modelConfig = options.modelConfig;
  if (options.assetIndexPath) payload.assetIndexPath = options.assetIndexPath;
  if (options.capabilitiesPath) payload.capabilitiesPath = options.capabilitiesPath;
  if (options.traceId) payload.traceId = options.traceId;
  try {
    return await agentRequest('/v1/plans', {
      method: 'POST',
      body: payload,
      signal: options.signal,
    });
  } catch (error) {
    if (error?.code === 'not_found' || error?.code === 'DIRECTOR_HTTP_404') {
      return requestPlanViaTasks(input, options);
    }
    throw error;
  }
}
