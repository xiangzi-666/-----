// Studio 原生紧凑型「自然语言 → 镜头级 JSON 补丁」翻译器。
//
// 设计原则：
// - 只把目标镜头、紧邻前后镜头摘要、场景/绑定摘要、可用可执行资产列表和引擎硬约束
//   放进提示词，严格控制上下文体积（远低于 4k tokens），防止上下文溢出。
// - 只请求紧凑 JSON 补丁，maxTokens=1200，防止长输出截断。
// - 严格校验 JSON 与字段白名单；若首轮输出截断或格式错误，最多执行 1 次紧凑修复重试。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSealer, fail } from '../db.mjs';
import { resolveAgentConfig } from '../models.mjs';
import { chat } from '../pipeline.mjs';
import {
  isDirectorPlanRecord,
  shotsFromDirectorPlan,
  NON_EXECUTABLE_ASSET_KINDS,
} from '../planSupport.mjs';

export const ALLOWED_REWORK_FIELDS = [
  'durationFrames',
  'move',
  'pacing',
  'camera',
  'propState',
  'action',
  'assetReplace',
];

const UNSUPPORTED_ACTIONS = new Set([
  'fly',
  'teleport',
  'set_state_facing',
  'facing',
  'jump_cut',
  'dissolve',
  'fade',
]);

const ALLOWED_EVENT_TYPES = new Set(['move', 'interact', 'set_state']);
const MAX_PROMPT_CHARS = 7500;
const TRANSLATOR_MAX_TOKENS = 1200;

function clip(text, limit) {
  const s = String(text ?? '').trim();
  return s.length > limit ? `${s.slice(0, limit - 1)}…` : s;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function summarizeNeighbor(shot) {
  if (!shot) return null;
  return {
    shotId: shot.id,
    durationFrames: shot.durationFrames,
    scene: shot.scene ?? null,
    cameraAction: shot.camera?.[0]?.action ?? shot.movement ?? 'fixed',
    description: clip(shot.description ?? shot.intent ?? '', 100),
    action: clip(shot.action ?? '', 80),
  };
}

function extractAvailableAssets(assetIndex, limit = 24) {
  if (!assetIndex || typeof assetIndex !== 'object') return [];
  const rawList = Array.isArray(assetIndex.assets)
    ? assetIndex.assets
    : Array.isArray(assetIndex)
      ? assetIndex
      : Object.values(assetIndex.assets ?? assetIndex);
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const ref = String(item.ref ?? (item.asset_id && item.version ? `${item.asset_id}@${item.version}` : item.id ?? '')).trim();
    if (!ref) continue;
    const kind = String(item.kind ?? ref.split('/')[0] ?? '').trim();
    if (NON_EXECUTABLE_ASSET_KINDS.has(kind)) continue;
    if (item.descriptorOnly === true || item.producible === false) continue;
    if (item.quarantined === true) continue;
    if (item.production_eligible === false) continue;
    const status = item.descriptor_status ?? item.status ?? item.approvalStatus ?? (item.approved === true ? 'approved' : null);
    if (status && !['approved', 'ready'].includes(status)) continue;
    out.push({
      ref,
      kind,
      name: clip(item.display_name ?? item.name ?? item.asset_id ?? ref, 40),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 构造紧凑的镜头上下文与提示词（只含目标镜头、相邻镜头摘要、资产与引擎约束）。
 */
export function buildShotReworkContext({ plan, shotId, instruction, assetIndex = null }) {
  const isDirector = isDirectorPlanRecord(plan);
  let shots;
  let fps = 30;
  let bindings = {};
  if (isDirector) {
    fps = Number(plan.timeline?.fps) || 30;
    shots = shotsFromDirectorPlan(plan);
    const sceneMap = plan.binding?.scene_map ?? {};
    const charMap = plan.binding?.character_map ?? {};
    const propMap = plan.binding?.prop_map ?? {};
    bindings = {
      scenes: Object.entries(sceneMap).map(([key, v]) => ({ key, sceneRef: v?.scene_ref ?? null })),
      characters: Object.entries(charMap).map(([key, c]) => ({
        key,
        instanceId: c?.instance_id ?? null,
        assetRef: c?.asset_ref ?? null,
        action: c?.action ?? null,
        facing: c?.facing ?? null,
        position: c?.position ?? null,
      })),
      props: Object.entries(propMap).map(([key, p]) => ({
        key,
        instanceId: p?.instance_id ?? null,
        assetRef: p?.asset_ref ?? null,
        state: p?.state ?? null,
      })),
    };
  } else {
    const dsl = plan?.dsl ?? plan;
    fps = Number(dsl?.project?.fps) || 30;
    shots = (dsl?.timeline ?? []).map((s, index) => ({
      id: s.id,
      index,
      scene: s.scene ?? null,
      startFrame: s.start,
      endFrame: s.end,
      durationFrames: s.end - s.start,
      description: s.intent ?? '',
      action: '',
      shotSize: s.camera?.[0]?.action === 'close_up' ? 'close-up' : 'medium',
      movement: s.camera?.[0]?.action ?? 'fixed',
      camera: s.camera ?? [],
      events: s.events ?? [],
    }));
    bindings = {
      scenes: (dsl?.scenes ?? []).map(sc => ({
        id: sc.id,
        name: sc.name ?? null,
        bounds: sc.bounds ?? null,
        groundY: sc.groundY ?? null,
      })),
      actors: (dsl?.actors ?? []).map(a => ({ id: a.id, asset: a.asset ?? a.ref ?? null })),
      props: (dsl?.props ?? []).map(p => ({ id: p.id, asset: p.asset ?? p.ref ?? null })),
    };
  }

  const idx = shots.findIndex(item => item.id === shotId);
  if (idx < 0) {
    const error = fail(404, `方案里没有镜头 ${shotId}`);
    error.code = 'REWORK_SHOT_NOT_FOUND';
    throw error;
  }

  const target = shots[idx];
  const prev = idx > 0 ? summarizeNeighbor(shots[idx - 1]) : null;
  const next = idx + 1 < shots.length ? summarizeNeighbor(shots[idx + 1]) : null;
  const availableAssets = extractAvailableAssets(assetIndex, 24);

  const targetShot = {
    shotId: target.id,
    index: target.index,
    fps,
    startFrame: target.startFrame,
    endFrame: target.endFrame,
    durationFrames: target.durationFrames,
    scene: target.scene ?? null,
    shotSize: target.shotSize ?? 'medium',
    movement: target.movement ?? 'fixed',
    description: clip(target.description ?? target.intent ?? '', 180),
    action: clip(target.action ?? '', 120),
    camera: (target.camera ?? []).slice(0, 2),
    events: (target.events ?? []).slice(0, 12),
  };

  const constraints = {
    planFormat: isDirector ? 'director-plan/1' : 'director-dsl/0.1',
    cameraActions: isDirector ? ['fixed', 'close_up'] : ['fixed', 'pan', 'follow', 'close_up'],
    closeUpZoom: isDirector ? [1, 2] : '0<zoom<=8',
    eventTypes: ['move', 'interact', 'set_state'],
    actorFacingSetState: false,
    eventFrameCoordinate: isDirector ? 'relative_to_shot(0..durationFrames)' : `absolute(${target.startFrame}..${target.endFrame})`,
    unsupported: ['teleport', 'fly', 'set_state.facing', 'jump_cut', 'dissolve', 'fade', 'effect/*', 'expression/*'],
    allowedChangeKeys: ALLOWED_REWORK_FIELDS,
  };

  return {
    isDirector,
    fps,
    targetShot,
    neighbors: { prev, next },
    bindings,
    availableAssets,
    constraints,
    instruction: clip(instruction, 800),
  };
}

export function buildShotReworkMessages(context) {
  const system = [
    '你是动画审片局部返工补丁生成器。',
    '只针对 targetShot 输出唯一一个紧凑 JSON 对象（禁止输出 Markdown 围栏以外的任何解释文字）。',
    'JSON Schema:',
    '{"targetShotId":"<shotId>","changes":{"durationFrames"?:int,"camera"?:{"action":"fixed"|"close_up","position":{"x":int,"y":int},"zoom"?:1|2},"move"?:{"eventId"?:string,"to":{"x":int,"y":int},"durationFrames"?:int,"facing"?:"left"|"right"},"pacing"?:{"eventId":string,"durationFrames":int},"propState"?:{"prop"?:string,"state":string},"action"?:{"characterKey"?:string,"actorAction"?:string,"type"?:"move"|"interact"|"set_state","subject"?:string,"startFrame"?:int,"durationFrames"?:int,"to"?:{"x":int,"y":int},"target"?:string,"point"?:string,"state"?:object,"facing"?:"left"|"right"},"assetReplace"?:{"fromRef":string,"toRef":string}},"audioChanges"?:{"lines"?:string[],"subtitlePolicy"?:string},"rationale":string}',
    '硬约束：1) 仅修改 changes 中需要变动的字段，至少包含 1 个有效字段；2) actorFacingSetState=false，严禁在 set_state 中写入 facing；3) director-plan/1 相机仅支持 fixed 或 close_up(zoom 1 或 2)，事件 startFrame 为镜头内相对帧；4) 不得捏造不存在的资产 ref。',
  ].join('\n');

  const payload = {
    targetShot: context.targetShot,
    neighbors: context.neighbors,
    bindings: context.bindings,
    availableAssets: context.availableAssets,
    constraints: context.constraints,
    instruction: context.instruction,
  };

  let userJson = JSON.stringify(payload);
  if (system.length + userJson.length > MAX_PROMPT_CHARS && payload.availableAssets.length > 8) {
    payload.availableAssets = payload.availableAssets.slice(0, 8);
    userJson = JSON.stringify(payload);
  }
  if (system.length + userJson.length > MAX_PROMPT_CHARS) {
    payload.bindings = {
      scenes: payload.bindings.scenes?.slice(0, 2) ?? [],
      characters: payload.bindings.characters?.slice(0, 4) ?? payload.bindings.actors?.slice(0, 4) ?? [],
      props: payload.bindings.props?.slice(0, 4) ?? [],
    };
    userJson = JSON.stringify(payload);
  }

  return [
    { role: 'system', content: system },
    { role: 'user', content: userJson },
  ];
}

function buildRepairMessages(rawText, errorMessage, shotId) {
  return [
    {
      role: 'system',
      content: '修复下面截断或格式错误的 JSON 补丁。只输出一个合法的 JSON 对象，不要附加任何解释或 Markdown。',
    },
    {
      role: 'user',
      content: JSON.stringify({
        targetShotId: shotId,
        error: clip(errorMessage, 200),
        brokenOutput: clip(rawText, 1200),
        requiredSchema: '{targetShotId, changes:{durationFrames?,camera?,move?,pacing?,propState?,action?,assetReplace?}, rationale}',
      }),
    },
  ];
}

export function extractJsonObject(rawText) {
  const stripped = String(rawText ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!stripped) throw new Error('模型返回空内容');
  try {
    return JSON.parse(stripped);
  } catch {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(stripped.slice(start, end + 1));
    }
    throw new Error('输出不是完整 JSON 对象');
  }
}

export function validatePatchPayload(rawPatch, { shotId, isDirector }) {
  if (!isPlainObject(rawPatch)) {
    throw new Error('补丁顶层必须是 JSON 对象');
  }
  const patchShotId = rawPatch.targetShotId ? String(rawPatch.targetShotId).trim() : shotId;
  if (patchShotId !== shotId) {
    throw new Error(`补丁 targetShotId (${patchShotId}) 与目标镜头 (${shotId}) 不一致`);
  }
  if (!isPlainObject(rawPatch.changes)) {
    throw new Error('补丁缺少 changes 对象');
  }
  const unknownKeys = Object.keys(rawPatch.changes).filter(k => !ALLOWED_REWORK_FIELDS.includes(k));
  if (unknownKeys.length) {
    throw new Error(`changes 包含不受支持字段：${unknownKeys.join(', ')}`);
  }
  const cleanChanges = {};
  for (const [k, v] of Object.entries(rawPatch.changes)) {
    if (v !== undefined && v !== null) cleanChanges[k] = v;
  }
  if (!Object.keys(cleanChanges).length) {
    throw new Error('changes 至少需要包含一个修改字段');
  }
  if (cleanChanges.camera !== undefined) {
    if (!isPlainObject(cleanChanges.camera)) throw new Error('changes.camera 必须是对象');
    const camAction = String(cleanChanges.camera.action ?? '').trim();
    if (isDirector && camAction && !['fixed', 'close_up'].includes(camAction)) {
      throw new Error(`director-plan/1 不支持相机动作 ${camAction}`);
    }
  }
  if (cleanChanges.action !== undefined) {
    if (!isPlainObject(cleanChanges.action)) throw new Error('changes.action 必须是对象');
    const actType = String(cleanChanges.action.type ?? cleanChanges.action.action ?? '').trim();
    if (actType && !cleanChanges.action.characterKey && !cleanChanges.action.actorAction) {
      if (UNSUPPORTED_ACTIONS.has(actType) || !ALLOWED_EVENT_TYPES.has(actType)) {
        throw new Error(`引擎不支持动作 ${actType}`);
      }
      if (actType === 'set_state' && isPlainObject(cleanChanges.action.state) && 'facing' in cleanChanges.action.state) {
        throw new Error('actorFacingSetState=false，禁止 set_state 修改 facing');
      }
    }
  }
  const audioChanges = isPlainObject(rawPatch.audioChanges) && Object.keys(rawPatch.audioChanges).length
    ? rawPatch.audioChanges
    : null;

  return {
    targetShotId: shotId,
    changes: cleanChanges,
    audioChanges,
    rationale: clip(rawPatch.rationale ?? '', 400),
  };
}

function loadSealerFromRuntime(runtime, providedSealer) {
  if (providedSealer) return providedSealer;
  if (!runtime) return null;
  try {
    const hex = readFileSync(join(runtime, 'settings.key'), 'utf8').trim();
    if (!hex) return null;
    return createSealer(Buffer.from(hex, 'hex'));
  } catch {
    return null;
  }
}

function withBoundedTokens(config) {
  const params = { ...(config.params ?? {}), maxTokens: TRANSLATOR_MAX_TOKENS };
  if (params.temperature === undefined || params.temperature > 0.4) params.temperature = 0.2;
  const body = { ...(config.body ?? {}), max_tokens: TRANSLATOR_MAX_TOKENS };
  return {
    ...config,
    params,
    body,
    maxOutputTokens: TRANSLATOR_MAX_TOKENS,
  };
}

/**
 * 解析用于局部返工翻译的模型配置：优先绑定且就绪的 director，若未绑定/未就绪则回退到 reviewer，
 * 最后尝试 job.config 上冻结的配置快照。
 */
export function resolveTranslatorModel({ db, runtime, sealer = null, job = null, modelOverride = null } = {}) {
  const activeSealer = loadSealerFromRuntime(runtime, sealer);
  let primaryError = null;
  if (db && activeSealer) {
    for (const role of ['director', 'reviewer']) {
      try {
        const override = role === 'director' ? modelOverride : null;
        const bound = resolveAgentConfig(db, activeSealer, role, override, { requireReady: true });
        return { role, config: withBoundedTokens(bound) };
      } catch (err) {
        if (!primaryError) primaryError = err;
      }
    }
  }
  for (const role of ['director', 'reviewer']) {
    const frozen = job?.config?.[role];
    if (frozen?.url && frozen?.model) {
      const openedKey = frozen.key && activeSealer
        ? (() => { try { return activeSealer.open(frozen.key); } catch { return frozen.key; } })()
        : (frozen.key ?? '');
      return {
        role,
        config: withBoundedTokens({ ...frozen, key: openedKey }),
      };
    }
  }
  if (primaryError) throw primaryError;
  const err = fail(409, '请先在系统设置绑定并探测 director 或 reviewer 模型后再使用自然语言镜头返工');
  err.code = 'NL_REWORK_MODEL_UNAVAILABLE';
  throw err;
}

/**
 * 将自然语言返工意见翻译为紧凑、经校验的镜头局部修改补丁。
 */
export async function translateShotRework({
  db,
  runtime,
  sealer = null,
  job = null,
  plan,
  shotId,
  instruction,
  assetIndex = null,
  modelOverride = null,
  chatFn = null,
  callModel = null,
  signal = null,
} = {}) {
  const cleanInstruction = String(instruction ?? '').trim();
  if (cleanInstruction.length < 2) {
    const err = fail(400, '自然语言返工指令至少需要 2 个字符');
    err.code = 'INSTRUCTION_REQUIRED';
    throw err;
  }
  const context = buildShotReworkContext({ plan, shotId, instruction: cleanInstruction, assetIndex });
  const messages = buildShotReworkMessages(context);
  const promptChars = messages.reduce((sum, m) => sum + String(m.content ?? '').length, 0);

  const invoker = chatFn ?? callModel ?? null;
  let resolvedModel = null;
  if (!invoker) {
    resolvedModel = resolveTranslatorModel({ db, runtime, sealer, job, modelOverride });
  } else if (db) {
    try {
      resolvedModel = resolveTranslatorModel({ db, runtime, sealer, job, modelOverride });
    } catch {
      resolvedModel = { role: 'injected', config: withBoundedTokens({ url: 'injected://local', model: 'injected-model' }) };
    }
  } else {
    resolvedModel = { role: 'injected', config: withBoundedTokens({ url: 'injected://local', model: 'injected-model' }) };
  }

  const runChat = async (msgs) => {
    if (invoker) {
      const res = await invoker({
        config: resolvedModel.config,
        messages: msgs,
        maxTokens: TRANSLATOR_MAX_TOKENS,
        signal,
        role: resolvedModel.role,
        shotId,
      });
      return typeof res === 'string' ? res : String(res?.text ?? res?.content ?? '');
    }
    const res = await chat(resolvedModel.config, msgs, signal, {
      job,
      stage: 'rework_translate',
      agentRole: resolvedModel.role,
    });
    return String(res?.text ?? '');
  };

  let rawOutput = '';
  let retried = false;
  let lastError = null;
  try {
    rawOutput = await runChat(messages);
    const parsed = extractJsonObject(rawOutput);
    const patch = validatePatchPayload(parsed, { shotId, isDirector: context.isDirector });
    return {
      ...patch,
      retried: false,
      promptChars,
      modelUsed: {
        role: resolvedModel.role,
        model: resolvedModel.config.model ?? null,
        maxTokens: TRANSLATOR_MAX_TOKENS,
      },
    };
  } catch (firstError) {
    if (firstError?.status && firstError.status !== 422) throw firstError;
    lastError = firstError;
    retried = true;
  }

  // 最多 1 次紧凑修复重试（处理 JSON 截断或字段轻微偏差）
  try {
    const repairMsgs = buildRepairMessages(rawOutput, lastError?.message ?? 'JSON 格式错误', shotId);
    const repairedOutput = await runChat(repairMsgs);
    const parsed = extractJsonObject(repairedOutput);
    const patch = validatePatchPayload(parsed, { shotId, isDirector: context.isDirector });
    return {
      ...patch,
      retried: true,
      promptChars,
      modelUsed: {
        role: resolvedModel.role,
        model: resolvedModel.config.model ?? null,
        maxTokens: TRANSLATOR_MAX_TOKENS,
      },
    };
  } catch (retryError) {
    const err = fail(422, `模型未能生成合法的镜头局部修改补丁：${retryError.message}`);
    err.code = 'NL_REWORK_PARSE_FAILED';
    err.detail = { firstError: lastError?.message ?? null, retryError: retryError.message, retried };
    throw err;
  }
}
