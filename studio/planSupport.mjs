/**
 * Sprint-3 新版导演方案（director-plan/1 + plan-binding/1 + director-timeline/1）共享支撑。
 *
 * 职责：
 * - 统一识别与规范化 director-plan/1 方案记录（兼容历史 director-dsl/0.1）；
 * - 规范化哈希 planBundleSha256({ plan, binding, timeline })，防止已确认方案被静默改写；
 * - 确定性校验（帧连续性、相机能力边界、事件范围、资产可执行性，明确阻断不可执行的 effect/expression）；
 * - 镜头视图投影、父子版本 diff；
 * - 人工结构化建方案（不需手写 JSON、不调用 LLM）与局部编辑（生成新子版本，不改父版本）。
 */
import { createHash } from 'node:crypto';

export const DIRECTOR_PLAN_FORMAT = 'director-plan/1';
export const LEGACY_DSL_FORMAT = 'director-dsl/0.1';

/** 引擎当前可真实播放渲染的资产类型；effect / expression 尚未实现运行时播放。 */
export const EXECUTABLE_ASSET_KINDS = new Set(['character', 'prop', 'scene']);
export const NON_EXECUTABLE_ASSET_KINDS = new Set(['effect', 'expression']);

const VERIFIED_CAMERA_ACTIONS = new Set(['fixed', 'close_up']);
const VERIFIED_CLOSE_UP_ZOOMS = new Set([1, 2]);
const ALLOWED_EVENT_TYPES = new Set(['move', 'interact', 'set_state']);

export function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]));
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(sortKeys(value));
}

export function canonicalSha256(value) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function isDirectorPlanRecord(record) {
  if (!record || typeof record !== 'object') return false;
  if (record.planFormat === DIRECTOR_PLAN_FORMAT) return true;
  return Boolean(record.binding && record.timeline && Array.isArray(record.plan?.shots));
}

export function planBundleSha256({ plan, binding, timeline }) {
  return canonicalSha256({ plan: plan ?? null, binding: binding ?? null, timeline: timeline ?? null });
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function normalizeVoiceMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [speaker, cfg] of Object.entries(raw)) {
    const key = String(speaker ?? '').trim().slice(0, 80);
    if (!key || !cfg || typeof cfg !== 'object') continue;
    const entry = {};
    if (typeof cfg.presetId === 'string' && cfg.presetId.trim()) entry.presetId = cfg.presetId.trim().slice(0, 80);
    if (typeof cfg.instruction === 'string') entry.instruction = cfg.instruction.trim().slice(0, 250);
    if (cfg.speed !== undefined && Number.isFinite(Number(cfg.speed))) {
      entry.speed = Math.max(0.7, Math.min(1.4, Number(Number(cfg.speed).toFixed(3))));
    }
    if (typeof cfg.voiceSampleId === 'string' && cfg.voiceSampleId.trim()) {
      entry.voiceSampleId = cfg.voiceSampleId.trim().slice(0, 64);
    }
    if (Object.keys(entry).length) out[key] = entry;
  }
  return Object.keys(out).length ? out : null;
}

export function normalizeSoundDesign(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  if (raw.bgm !== undefined) out.bgm = Boolean(raw.bgm);
  if (raw.ambience !== undefined) out.ambience = Boolean(raw.ambience);
  if (typeof raw.bgmAsset === 'string' && raw.bgmAsset.trim()) out.bgmAsset = raw.bgmAsset.trim().slice(0, 200);
  else if (raw.bgmAsset === null) out.bgmAsset = null;
  if (typeof raw.ambienceAsset === 'string' && raw.ambienceAsset.trim()) out.ambienceAsset = raw.ambienceAsset.trim().slice(0, 200);
  else if (raw.ambienceAsset === null) out.ambienceAsset = null;
  if (raw.sfxOverrides && typeof raw.sfxOverrides === 'object' && !Array.isArray(raw.sfxOverrides)) {
    out.sfxOverrides = Object.fromEntries(
      Object.entries(raw.sfxOverrides)
        .filter(([k, v]) => typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim())
        .map(([k, v]) => [k.trim().slice(0, 120), v.trim().slice(0, 200)]),
    );
  }
  for (const volKey of ['voiceVolume', 'bgmVolume', 'ambienceVolume', 'sfxVolume']) {
    if (raw[volKey] !== undefined && raw[volKey] !== null && Number.isFinite(Number(raw[volKey]))) {
      out[volKey] = Math.max(0, Math.min(2, Number(Number(raw[volKey]).toFixed(3))));
    }
  }
  if (raw.voiceFirst !== undefined) out.voiceFirst = Boolean(raw.voiceFirst);
  if (raw.stepSeconds !== undefined && Number.isFinite(Number(raw.stepSeconds)) && Number(raw.stepSeconds) > 0) {
    out.stepSeconds = Number(raw.stepSeconds);
  }
  return Object.keys(out).length ? out : null;
}

export function normalizeDialogueConfig(raw, existing = null) {
  if (!raw || typeof raw !== 'object') return existing ? deepClone(existing) : null;
  const base = existing ? deepClone(existing) : { lines: [], starts: [], lineAnchors: [], voice: '请以自然的普通话叙述。' };
  if (Array.isArray(raw.lines)) {
    base.lines = raw.lines
      .map(item => (item && typeof item === 'object'
        ? { ...item, text: String(item.text ?? '').trim() }
        : String(item ?? '').trim()))
      .filter(item => (typeof item === 'string' ? item.length > 0 : (item.text.length > 0 || item.kind === 'designed_pause')));
  } else if (!Array.isArray(base.lines)) {
    base.lines = [];
  }
  if (Array.isArray(raw.starts)) {
    base.starts = raw.starts.slice(0, base.lines.length)
      .map(v => (v === '' || v === null || v === undefined ? undefined : Number(v)))
      .filter(v => v === undefined || (Number.isFinite(v) && v >= 0));
  }
  if (Array.isArray(raw.lineAnchors)) {
    base.lineAnchors = raw.lineAnchors.slice(0, base.lines.length)
      .map(v => (v === null || v === '' ? null : String(v)));
  }
  if (typeof raw.voice === 'string') {
    base.voice = raw.voice.trim().slice(0, 140) || '请以自然的普通话叙述。';
  }
  if (raw.voiceMap !== undefined) {
    base.voiceMap = normalizeVoiceMap(raw.voiceMap);
  }
  if (raw.voiceSample !== undefined) {
    if (!raw.voiceSample) {
      base.voiceSample = null;
    } else if (typeof raw.voiceSample === 'string') {
      base.voiceSample = raw.voiceSample.trim().slice(0, 64) || null;
    } else if (typeof raw.voiceSample === 'object' && raw.voiceSample.id) {
      base.voiceSample = {
        id: String(raw.voiceSample.id).trim().slice(0, 64),
        ...(raw.voiceSample.name ? { name: String(raw.voiceSample.name).slice(0, 150) } : {}),
        ...(raw.voiceSample.sha256 ? { sha256: String(raw.voiceSample.sha256).slice(0, 64) } : {}),
      };
    }
  }
  if (raw.subtitlePolicy !== undefined) {
    if (typeof raw.subtitlePolicy === 'string' && ['full', 'dialogue_only', 'intent_only', 'off'].includes(raw.subtitlePolicy)) {
      base.subtitlePolicy = raw.subtitlePolicy;
    } else if (raw.subtitlePolicy === null || raw.subtitlePolicy === '') {
      base.subtitlePolicy = null;
    }
  }
  return base;
}

/** 从 director-plan/1 提取统一镜头列表（供 state.mjs、workbench.js、reviewDesk 共用）。 */
export function shotsFromDirectorPlan(record) {
  const plan = record?.plan ?? {};
  const binding = record?.binding ?? {};
  const timeline = record?.timeline ?? {};
  const fps = Number(timeline.fps) || 30;
  const planShots = Array.isArray(plan.shots) ? plan.shots : [];
  const tlShots = Array.isArray(timeline.shots) ? timeline.shots : [];
  const byId = new Map(planShots.map(shot => [shot.id, shot]));

  if (tlShots.length) {
    return tlShots.map((tl, index) => {
      const id = String(tl.shotId ?? tl.id ?? `S${String(index + 1).padStart(2, '0')}`);
      const info = byId.get(id) ?? {};
      const start = Number(tl.startFrame ?? tl.start ?? 0);
      const durationFrames = Number(tl.durationFrames ?? ((Number(tl.endFrame ?? tl.end ?? start) - start) || 0));
      const end = Number(tl.endFrame ?? tl.end ?? (start + durationFrames));
      const events = Array.isArray(binding.event_map?.[id]) ? binding.event_map[id] : [];
      const camera = Array.isArray(binding.camera_map?.[id]) ? binding.camera_map[id] : [];
      return {
        shotId: id,
        id,
        index,
        scene: info.sceneId ?? Object.keys(binding.scene_map ?? {})[0] ?? 'SC1',
        startFrame: start,
        endFrame: end,
        durationFrames: Math.max(0, end - start),
        start,
        end,
        startSeconds: Number((start / fps).toFixed(3)),
        endSeconds: Number((end / fps).toFixed(3)),
        durationSeconds: Number(((end - start) / fps).toFixed(3)),
        description: info.description ?? '',
        action: info.action ?? '',
        shotSize: info.shotSize ?? 'medium',
        angle: info.angle ?? 'eye-level',
        lensMm: info.lensMm ?? 50,
        movement: info.movement ?? camera[0]?.action ?? 'fixed',
        cameraMotivation: info.cameraMotivation ?? '',
        transition: info.transition ?? binding.transition_map?.[id] ?? 'cut',
        intent: info.description ?? info.action ?? '',
        events,
        camera,
      };
    });
  }

  let cursor = 0;
  return planShots.map((info, index) => {
    const id = String(info.id ?? `S${String(index + 1).padStart(2, '0')}`);
    const durationFrames = Math.max(1, Math.round((Number(info.durationSeconds) || 3) * fps));
    const start = cursor;
    const end = cursor + durationFrames;
    cursor = end;
    const events = Array.isArray(binding.event_map?.[id]) ? binding.event_map[id] : [];
    const camera = Array.isArray(binding.camera_map?.[id]) ? binding.camera_map[id] : [];
    return {
      shotId: id,
      id,
      index,
      scene: info.sceneId ?? Object.keys(binding.scene_map ?? {})[0] ?? 'SC1',
      startFrame: start,
      endFrame: end,
      durationFrames,
      start,
      end,
      startSeconds: Number((start / fps).toFixed(3)),
      endSeconds: Number((end / fps).toFixed(3)),
      durationSeconds: Number((durationFrames / fps).toFixed(3)),
      description: info.description ?? '',
      action: info.action ?? '',
      shotSize: info.shotSize ?? 'medium',
      angle: info.angle ?? 'eye-level',
      lensMm: info.lensMm ?? 50,
      movement: info.movement ?? camera[0]?.action ?? 'fixed',
      cameraMotivation: info.cameraMotivation ?? '',
      transition: info.transition ?? binding.transition_map?.[id] ?? 'cut',
      intent: info.description ?? info.action ?? '',
      events,
      camera,
    };
  });
}

/** 对比两个 director-plan/1 版本的镜头差异。 */
export function diffDirectorPlans(parentRecord, childRecord) {
  const before = shotsFromDirectorPlan(parentRecord);
  const after = shotsFromDirectorPlan(childRecord);
  const beforeMap = new Map(before.map(shot => [shot.id, shot]));
  const afterMap = new Map(after.map(shot => [shot.id, shot]));
  const added = [...afterMap.keys()].filter(id => !beforeMap.has(id));
  const removed = [...beforeMap.keys()].filter(id => !afterMap.has(id));
  const changed = [...afterMap.keys()].filter(id => {
    if (!beforeMap.has(id)) return false;
    return canonicalJson(beforeMap.get(id)) !== canonicalJson(afterMap.get(id));
  });
  return { added, removed, changed, note: '当前引擎执行整片重渲染；未受影响镜头保持内容一致。' };
}

/**
 * 确定性校验 director-plan/1（plan + binding + timeline）。
 * 用于工作台保存前校验、人工编辑校验及确认前检查。
 */
export function validateDirectorPlan({ plan, binding, timeline, assetIndex = null, capabilities = null, geometry = null } = {}) {
  const findings = [];
  const add = (severity, code, message, scope = {}) => findings.push({ severity, code, message, scope });

  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.shots) || !plan.shots.length) {
    add('error', 'PLAN_SHOTS_EMPTY', '导演方案缺少 shots（至少需要 1 个镜头）', { stage: 'plan', field: 'shots' });
  }
  if (!binding || typeof binding !== 'object' || binding.schema !== 'plan-binding/1') {
    add('error', 'BINDING_INVALID', '缺少合法的 plan-binding/1 绑定对象', { stage: 'binding' });
  }
  if (!timeline || typeof timeline !== 'object' || !Array.isArray(timeline.shots) || !timeline.shots.length) {
    add('error', 'TIMELINE_INVALID', '缺少合法的 director-timeline/1 时间轴对象', { stage: 'timeline' });
  }

  const fps = Number(timeline?.fps ?? 30);
  if (fps !== 30) {
    add('error', 'FPS_UNSUPPORTED', `帧率必须为 30fps，收到 ${fps}`, { stage: 'timeline', field: 'fps' });
  }

  const indexAssets = assetIndex?.assets && typeof assetIndex.assets === 'object' ? Object.values(assetIndex.assets) : [];
  const byRef = new Map();
  for (const item of indexAssets) {
    const ref = item.ref ?? `${item.asset_id ?? ''}@${item.version ?? ''}`;
    if (ref) byRef.set(ref, item);
    if (item.asset_id) byRef.set(item.asset_id, item);
  }

  const checkAssetRef = (ref, expectedKind, label, scope) => {
    if (!ref || typeof ref !== 'string') {
      add('error', 'ASSET_REF_MISSING', `${label} 缺少资产引用`, scope);
      return;
    }
    const kind = ref.split('/')[0];
    if (NON_EXECUTABLE_ASSET_KINDS.has(kind)) {
      add('error', 'ASSET_KIND_NOT_EXECUTABLE',
        `${label} 引用了 ${ref}（${kind} 类资产当前引擎未支持播放执行，禁止进入生产方案）`, scope);
      return;
    }
    if (expectedKind && kind !== expectedKind) {
      add('error', 'ASSET_KIND_MISMATCH', `${label} 预期 ${expectedKind} 资产，实际为 ${ref}`, scope);
    }
    if (indexAssets.length) {
      const entry = byRef.get(ref) ?? byRef.get(ref.replace(/@\d+$/, ''));
      if (!entry) {
        add('error', 'ASSET_NOT_FOUND', `${label} 引用的资产 ${ref} 不在资产索引中`, scope);
      } else if (!entry.production_eligible || entry.descriptor_status !== 'approved' || entry.quarantined) {
        add('error', 'ASSET_NOT_PRODUCTION_USABLE', `${label} 引用的资产 ${ref} 未通过可生产审核`, scope);
      }
    }
  };

  if (binding && typeof binding === 'object') {
    const scenes = Object.entries(binding.scene_map ?? {});
    if (!scenes.length) {
      add('error', 'SCENE_UNBOUND', 'binding.scene_map 为空，必须绑定至少一个场景资产', { stage: 'binding', field: 'scene_map' });
    }
    for (const [sceneId, entry] of scenes) {
      checkAssetRef(entry?.scene_ref, 'scene', `场景 ${sceneId}`, { stage: 'binding', sceneId });
    }
    const characters = Object.entries(binding.character_map ?? {});
    if (!characters.length) {
      add('error', 'CHARACTER_UNBOUND', 'binding.character_map 为空，至少需要一个角色绑定', { stage: 'binding', field: 'character_map' });
    }
    for (const [name, entry] of characters) {
      checkAssetRef(entry?.asset_ref, 'character', `角色 ${name}`, { stage: 'binding', character: name });
    }
    for (const [name, entry] of Object.entries(binding.prop_map ?? {})) {
      checkAssetRef(entry?.asset_ref, 'prop', `道具 ${name}`, { stage: 'binding', prop: name });
      if (entry?.mount && !['ground', 'hand'].includes(entry.mount)) {
        add('error', 'PROP_MOUNT_UNSUPPORTED', `道具 ${name} 的 mount=${entry.mount} 不受支持（仅 ground / hand）`, { stage: 'binding', prop: name });
      }
    }
  }

  // 场景几何校验：站位必须落在 walk_bounds 内，且不能与 blocking 障碍物矩形重叠。
  // 这两条与引擎编译期 ACTOR_POSITION_BLOCKED / 越界拒绝同口径，避免工作台显示「校验通过」
  // 而真实编译才失败的假绿灯（默认人工方案曾在 courtyard_day x=72 撞 tree_trunk）。
  if (geometry?.scenes && binding && typeof binding === 'object') {
    for (const [sceneId, entry] of Object.entries(binding.scene_map ?? {})) {
      const geo = geometry.scenes[entry?.scene_ref];
      if (!geo) continue;
      for (const [name, ch] of Object.entries(binding.character_map ?? {})) {
        const pos = ch?.position;
        if (!pos || !Number.isFinite(Number(pos.x))) continue;
        const groundY = Number(geo.groundY ?? pos.y);
        if (Number(pos.y) !== groundY) continue;
        const bounds = geometry.characters?.[ch.asset_ref] ?? {};
        const box = {
          x0: Number(pos.x) + Number(bounds.left ?? -9),
          x1: Number(pos.x) + Number(bounds.right ?? 5),
          y0: Number(pos.y) + Number(bounds.top ?? -29),
          y1: Number(pos.y),
        };
        const walk = geo.walkBounds;
        if (walk && (box.x0 < Number(walk.left) || box.x1 > Number(walk.right))) {
          add('error', 'ACTOR_OUT_OF_WALK_BOUNDS',
            `场景 ${sceneId} 角色 ${name} 站位 x=${pos.x} 超出可行走范围 ${walk.left}..${walk.right}`,
            { stage: 'binding', sceneId, character: name });
        }
        for (const ob of geo.obstacles ?? []) {
          if (ob?.blocking === false || !Array.isArray(ob?.rect)) continue;
          const [rx0, ry0, rx1, ry1] = ob.rect.map(Number);
          if (box.x0 <= rx1 && box.x1 >= rx0 && box.y0 <= ry1 && box.y1 >= ry0) {
            add('error', 'ACTOR_POSITION_BLOCKED',
              `场景 ${sceneId} 角色 ${name} 初始站位 x=${pos.x} 与障碍物 '${ob.id}' 重叠（引擎编译期会拒绝）`,
              { stage: 'binding', sceneId, character: name, obstacle: ob.id });
          }
        }
        // move 事件的具体动作校验放在场景循环外（event_map 以镜头为键）。
      }
    }
    // move 必须由角色描述符里真实存在的 walk 动作驱动；只在 registry 主图集里有 walk 不算。
    const byInstance = new Map(Object.entries(binding.character_map ?? {})
      .map(([name, ch]) => [ch?.instance_id, { name, ch }]));
    for (const events of Object.values(binding.event_map ?? {})) {
      for (const ev of Array.isArray(events) ? events : []) {
        if (ev?.type !== 'move') continue;
        const hit = byInstance.get(String(ev.subject ?? ''));
        if (!hit) continue;
        const actions = geometry.characters?.[hit.ch.asset_ref]?.actions;
        if (Array.isArray(actions) && !actions.includes('walk')) {
          add('error', 'MOVE_ACTION_UNSUPPORTED',
            `角色 ${hit.name}（${hit.ch.asset_ref}）的描述符动作只有 [${actions.join(', ')}]，没有 walk，无法执行 move 事件`,
            { stage: 'binding', character: hit.name, actions });
        }
      }
    }
  }

  const allowedCameraActions = new Set(capabilities?.cameraActions ?? [...VERIFIED_CAMERA_ACTIONS]);
  const tlShots = Array.isArray(timeline?.shots) ? timeline.shots : [];
  let cursor = 0;
  for (const tl of tlShots) {
    const shotId = String(tl.shotId ?? tl.id ?? '');
    const start = Number(tl.startFrame);
    const dur = Number(tl.durationFrames);
    const end = Number(tl.endFrame ?? (start + dur));
    if (!shotId) {
      add('error', 'SHOT_ID_MISSING', '时间轴镜头缺少 shotId', { stage: 'timeline' });
      continue;
    }
    if (!Number.isInteger(start) || !Number.isInteger(dur) || dur < 1 || end !== start + dur) {
      add('error', 'SHOT_RANGE_INVALID', `镜头 ${shotId} 的帧区间 [${start}, ${end}] / 时长 ${dur} 非法`, { stage: 'timeline', shotId });
    } else if (start !== cursor) {
      add('error', 'TIMELINE_GAP', `镜头 ${shotId} 起始帧 ${start} 与上一镜结束帧 ${cursor} 不连续`, { stage: 'timeline', shotId });
    }
    cursor = Number.isInteger(end) ? end : cursor;

    const events = binding?.event_map?.[shotId];
    if (!Array.isArray(events)) {
      add('error', 'BINDING_UNBOUND', `镜头 ${shotId} 缺少 binding.event_map 绑定`, { stage: 'binding', shotId });
    } else {
      for (const ev of events) {
        if (!ALLOWED_EVENT_TYPES.has(ev.type)) {
          add('error', 'EVENT_TYPE_UNSUPPORTED', `镜头 ${shotId} 事件 ${ev.id} 类型 ${ev.type} 不受支持`, { stage: 'binding', shotId, eventId: ev.id });
        }
        const evStart = Number(ev.start_frame ?? ev.startFrame);
        const evDur = Number(ev.duration_frames ?? ev.durationFrames);
        if (!Number.isInteger(evStart) || !Number.isInteger(evDur) || evStart < 0 || evDur < 0 || evStart + evDur > dur) {
          add('error', 'EVENT_OUT_OF_SHOT', `镜头 ${shotId} 事件 ${ev.id} [${evStart}+${evDur}] 超出镜头时长 ${dur} 帧`, { stage: 'binding', shotId, eventId: ev.id });
        }
      }
    }

    const cues = binding?.camera_map?.[shotId];
    if (!Array.isArray(cues) || !cues.length) {
      add('error', 'CAMERA_MISSING', `镜头 ${shotId} 缺少相机配置`, { stage: 'binding', shotId });
    } else {
      for (const cue of cues) {
        const action = cue.action;
        if (!allowedCameraActions.has(action) && !VERIFIED_CAMERA_ACTIONS.has(action)) {
          add('error', 'CAMERA_ACTION_UNSUPPORTED', `镜头 ${shotId} 相机动作 ${action} 未通过引擎能力校验`, { stage: 'binding', shotId });
        }
        if (action === 'close_up' && cue.zoom != null && !VERIFIED_CLOSE_UP_ZOOMS.has(Number(cue.zoom))) {
          add('error', 'CAMERA_ZOOM_UNVERIFIED', `镜头 ${shotId} close_up zoom=${cue.zoom} 未通过像素验证（仅支持 1 或 2）`, { stage: 'binding', shotId });
        }
        const cStart = Number(cue.start ?? 0);
        const cDur = Number(cue.duration ?? 0);
        if (!Number.isInteger(cStart) || !Number.isInteger(cDur) || cStart < 0 || cDur < 1 || cStart + cDur > dur) {
          add('error', 'CAMERA_OUT_OF_SHOT', `镜头 ${shotId} 相机 cue ${cue.id} [${cStart}+${cDur}] 超出镜头时长 ${dur} 帧`, { stage: 'binding', shotId });
        }
      }
    }
    const transition = binding?.transition_map?.[shotId];
    if (transition && transition !== 'cut') {
      add('error', 'TRANSITION_UNSUPPORTED', `镜头 ${shotId} 转场 ${transition} 不受支持（当前仅支持 cut）`, { stage: 'binding', shotId });
    }
  }

  if (timeline && Number.isInteger(timeline.totalFrames) && timeline.totalFrames !== cursor) {
    add('error', 'TIMELINE_TOTAL_MISMATCH', `timeline.totalFrames (${timeline.totalFrames}) 与镜头总帧数 (${cursor}) 不一致`, { stage: 'timeline' });
  }
  if (cursor > fps * 600) {
    add('error', 'TIMELINE_TOO_LONG', `总时长 ${cursor} 帧超过 600 秒上限`, { stage: 'timeline' });
  }

  const counts = {
    info: findings.filter(item => item.severity === 'info').length,
    warning: findings.filter(item => item.severity === 'warning').length,
    error: findings.filter(item => item.severity === 'error').length,
  };
  const status = counts.error > 0 ? 'blocked' : counts.warning > 0 ? 'warning' : 'pass';
  return { status, counts, findings, totalFrames: cursor, fps };
}

/**
 * 实例 ID 必须是 ASCII 标识符（编译器硬校验 [A-Za-z][A-Za-z0-9_]*）。
 * 人工方案里角色/道具名允许中文（那是展示名），因此显式 id 合法就沿用，
 * 否则按角色名里的 ASCII 片段生成，再退化到 actor1/prop1，避免「主角」这类
 * 中文展示名直接把 compile 阶段打成 INSTANCE_ID_INVALID。
 */
function normalizeInstanceId(candidate, role, prefix, index) {
  const explicit = String(candidate ?? '').trim();
  if (/^[A-Za-z][A-Za-z0-9_]*$/.test(explicit)) return explicit;
  const ascii = String(role ?? '').replace(/[^A-Za-z0-9_]/g, '');
  if (/^[A-Za-z]/.test(ascii)) return ascii;
  return `${prefix}${index + 1}`;
}

/**
 * 人工结构化创建 director-plan/1（无需模型、无需手写 JSON）。
 * 产出可直接通过 dslcompiler compile-plan 与 Godot 1920x1080 渲染。
 */
export function buildManualDirectorPlan({
  title = '手动像素动画方案',
  brief = '',
  script = '',
  sceneRef = 'scene/courtyard_day@1',
  sceneName = '默认场景',
  groundY = 139,
  characters = [],
  props = [],
  shots = [],
  dialogue = null,
  soundDesign = null,
} = {}) {  const fps = 30;
  const charList = characters.length ? characters : [{
    id: 'actor_1',
    role: '主角',
    assetRef: 'character/postman_eli@1',
    x: 160,
    y: groundY,
    facing: 'right',
    action: 'idle',
  }];
  const propList = Array.isArray(props) ? props : [];
  const shotList = shots.length ? shots : [
    { id: 'S01', durationSeconds: 4, description: '角色入场站定', action: '站立观察', cameraAction: 'fixed', zoom: 1, moveToX: 140 },
    { id: 'S02', durationSeconds: 4, description: '角色特写停顿', action: '保持姿态', cameraAction: 'close_up', zoom: 2 },
  ];

  const character_map = {};
  const characterEntries = charList.map((ch, index) => {
    const role = String(ch.role ?? ch.name ?? ch.id ?? '主角').trim();
    const instance_id = normalizeInstanceId(ch.id, role, 'actor', index);
    character_map[role] = {
      instance_id,
      asset_ref: String(ch.assetRef ?? ch.asset_ref ?? 'character/postman_eli@1').trim(),
      position: { x: Math.round(Number(ch.x ?? 160)), y: Math.round(Number(ch.y ?? groundY)) },
      facing: ch.facing === 'left' ? 'left' : 'right',
      action: String(ch.action ?? 'idle').trim() || 'idle',
    };
    return { role, instance_id };
  });
  const prop_map = {};
  const propEntries = propList.map((pr, index) => {
    if (!pr?.assetRef && !pr?.asset_ref) return null;
    const role = String(pr.role ?? pr.name ?? pr.id ?? '道具').trim();
    const instance_id = normalizeInstanceId(pr.id, role, 'prop', index);
    prop_map[role] = {
      instance_id,
      asset_ref: String(pr.assetRef ?? pr.asset_ref).trim(),
      position: { x: Math.round(Number(pr.x ?? 180)), y: Math.round(Number(pr.y ?? groundY)) },
      facing: pr.facing === 'left' ? 'left' : 'right',
      state: String(pr.state ?? 'idle').trim() || 'idle',
      ...(pr.mount === 'hand' ? { mount: 'hand' } : {}),
    };
    return { role, instance_id };
  }).filter(Boolean);

  const primaryActor = Object.values(character_map)[0];
  let cursor = 0;
  let currentX = primaryActor.position.x;
  const planShots = [];
  const tlShots = [];
  const event_map = {};
  const camera_map = {};
  const transition_map = {};

  shotList.forEach((rawShot, index) => {
    const id = String(rawShot.id ?? `S${String(index + 1).padStart(2, '0')}`).trim();
    const durationFrames = Math.max(30, Math.round((Number(rawShot.durationFrames) || (Number(rawShot.durationSeconds) || 4) * fps)));
    const startFrame = cursor;
    const endFrame = cursor + durationFrames;
    cursor = endFrame;
    const camAction = rawShot.cameraAction === 'close_up' ? 'close_up' : 'fixed';
    const zoom = camAction === 'close_up' ? (Number(rawShot.zoom) === 1 ? 1 : 2) : 1;
    const camX = Math.max(40, Math.min(280, Math.round(Number(rawShot.cameraX ?? (camAction === 'close_up' ? currentX : 160)))));
    const camY = Math.max(30, Math.min(150, Math.round(Number(rawShot.cameraY ?? 90))));

    const events = [];
    if (rawShot.moveToX != null && Number.isFinite(Number(rawShot.moveToX))) {
      const targetX = Math.max(24, Math.min(296, Math.round(Number(rawShot.moveToX))));
      const dist = Math.abs(targetX - currentX);
      if (dist > 0) {
        const moveDur = Math.max(10, Math.min(durationFrames - 10, dist));
        events.push({
          id: `${id}-move-${primaryActor.instance_id}`,
          type: 'move',
          subject: primaryActor.instance_id,
          start_frame: 6,
          duration_frames: moveDur,
          to: { x: targetX, y: primaryActor.position.y },
          facing: targetX >= currentX ? 'right' : 'left',
        });
        currentX = targetX;
      }
    }
    if (Array.isArray(rawShot.events)) {
      for (const ev of rawShot.events) events.push(ev);
    }

    planShots.push({
      id,
      sceneId: 'SC1',
      shotSize: camAction === 'close_up' ? 'close-up' : 'medium',
      angle: 'eye-level',
      lensMm: camAction === 'close_up' ? 85 : 50,
      movement: camAction,
      durationSeconds: Number((durationFrames / fps).toFixed(6)),
      description: String(rawShot.description ?? `镜头 ${index + 1}`),
      action: String(rawShot.action ?? (events.length ? '移动与调度' : '保持姿态')),
      cameraMotivation: camAction === 'close_up' ? '人工配置特写机位' : '人工配置固定机位',
      transition: '硬切',
    });
    tlShots.push({
      shotId: id,
      startFrame,
      endFrame,
      durationFrames,
      events: events.map(ev => ev.id),
    });
    event_map[id] = events;
    camera_map[id] = [{
      id: `cam-${id}`,
      start: 0,
      duration: durationFrames,
      action: camAction,
      position: { x: camX, y: camY },
      ...(camAction === 'close_up' ? { zoom } : {}),
    }];
    transition_map[id] = 'cut';
  });

  const plan = {
    title: String(title || '手动像素动画方案').trim(),
    logline: String(brief || title || '人工创建的像素动画方案').trim(),
    visualThesis: '人工配置横屏 320×180（×6 输出 1920×1080）舞台调度方案。',
    narrativeBeats: planShots.map((shot, i) => ({
      id: `B${String(i + 1).padStart(2, '0')}`,
      purpose: '人工分镜',
      tension: 5,
      description: shot.description,
    })),
    scenes: [{
      id: 'SC1',
      name: sceneName,
      dramaticPurpose: '人工搭建的舞台场景',
      staging: `${sceneRef}：groundY=${groundY}`,
      characters: Object.keys(character_map),
      props: Object.keys(prop_map),
    }],
    shots: planShots,
    soundPlan: ['按人工台词与锚点在 voice 阶段配音并混音'],
    toolUsage: [],
    risks: [],
    reviewResponse: '人工在工作台直接构建的 director-plan/1 方案（未调用 AI 模型）。',
  };

  const binding = {
    schema: 'plan-binding/1',
    scene_map: { SC1: { scene_ref: sceneRef } },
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

  const directorInput = {
    schema: 'director-input/1',
    title: plan.title,
    brief: plan.logline,
    script: String(script || planShots.map((s, i) => `镜头${i + 1}：${s.description}`).join('\n')),
    cast: charList.map(ch => ({
      id: String(ch.id ?? ch.role),
      role: String(ch.role ?? ch.id),
      kind: 'character',
      requiresActions: [String(ch.action ?? 'idle')],
      aliases: [],
    })),
    props: propList.filter(p => p?.assetRef || p?.asset_ref).map(pr => ({
      id: String(pr.id ?? pr.role),
      role: String(pr.role ?? pr.id),
      kind: 'prop',
      aliases: [],
    })),
    locations: [{ key: 'SC1', name: sceneName, space: 'outdoor', features: [] }],
    durationTargetSeconds: { min: Math.max(4, Math.floor(cursor / fps)), max: Math.max(6, Math.ceil(cursor / fps) + 2) },
    production: true,
    adjustments: [],
  };

  const normalizedDialogue = dialogue ? normalizeDialogueConfig(dialogue) : null;
  const normalizedSoundDesign = soundDesign ? normalizeSoundDesign(soundDesign) : null;

  return {
    plan, binding, timeline, directorInput,
    dialogue: normalizedDialogue,
    soundDesign: normalizedSoundDesign,
  };
}

function applyShotDurationEdit(timeline, plan, binding, fps, shotId, durationFrames, applied) {
  const dur = Math.round(Number(durationFrames));
  if (!Number.isInteger(dur) || dur < 15) {
    const err = new Error('镜头时长必须为至少 15 帧的正整数');
    err.status = 400;
    throw err;
  }
  const idx = timeline.shots.findIndex(s => s.shotId === shotId);
  if (idx < 0) {
    const err = new Error(`找不到镜头 ${shotId}`);
    err.status = 404;
    throw err;
  }
  const oldDur = timeline.shots[idx].durationFrames;
  const events = binding.event_map?.[shotId] ?? [];
  const overflow = events.find(ev => Number(ev.start_frame ?? 0) + Number(ev.duration_frames ?? 0) > dur);
  if (overflow) {
    const err = new Error(`缩短到 ${dur} 帧后事件 ${overflow.id} 会越出镜头范围`);
    err.status = 422;
    throw err;
  }
  const delta = dur - oldDur;
  timeline.shots[idx].durationFrames = dur;
  timeline.shots[idx].endFrame = timeline.shots[idx].startFrame + dur;
  for (let i = idx + 1; i < timeline.shots.length; i++) {
    timeline.shots[i].startFrame += delta;
    timeline.shots[i].endFrame += delta;
  }
  timeline.totalFrames = timeline.shots.at(-1)?.endFrame ?? 0;
  const pShot = plan.shots.find(s => s.id === shotId);
  if (pShot) pShot.durationSeconds = Number((dur / fps).toFixed(6));
  const cues = binding.camera_map?.[shotId] ?? [];
  if (cues.length) {
    const last = cues.at(-1);
    if (delta > 0 && last.start + last.duration === oldDur) last.duration += delta;
    binding.camera_map[shotId] = cues
      .filter(cue => cue.start < dur)
      .map(cue => (cue.start + cue.duration > dur ? { ...cue, duration: dur - cue.start } : cue));
  }
  applied.push(`镜头 ${shotId} 时长 ${oldDur}→${dur} 帧`);
}

/**
 * 对 director-plan/1 应用结构化人工编辑，返回新的 { plan, binding, timeline, dialogue, soundDesign, summary }。
 * 不修改传入的 record（父版本不可变）。
 */
export function applyManualPlanEdits(record, edits = {}) {
  if (!isDirectorPlanRecord(record)) {
    const err = new Error('仅支持对 director-plan/1 方案应用此编辑接口');
    err.status = 400;
    throw err;
  }
  const plan = deepClone(record.plan);
  const binding = deepClone(record.binding);
  const timeline = deepClone(record.timeline);
  let dialogue = deepClone(record.dialogue ?? { lines: [], starts: [], lineAnchors: [], voice: '请以自然的普通话叙述。' });
  let soundDesign = record.soundDesign ? deepClone(record.soundDesign) : null;
  const fps = Number(timeline.fps) || 30;
  const applied = [];

  // 1. 镜头时长调整（重算连续帧区间与相机 cue）
  if (Array.isArray(edits.shotExtensions) && edits.shotExtensions.length) {
    for (const ext of edits.shotExtensions) {
      if (ext?.shotId && ext.durationFrames !== undefined) {
        applyShotDurationEdit(timeline, plan, binding, fps, ext.shotId, ext.durationFrames, applied);
      }
    }
  } else if (edits.shotId && edits.durationFrames !== undefined) {
    applyShotDurationEdit(timeline, plan, binding, fps, edits.shotId, edits.durationFrames, applied);
  }

  // 2. 相机参数调整（仅允许 verified: fixed / close_up + zoom 1|2）
  if (edits.shotId && edits.camera && typeof edits.camera === 'object') {
    const cues = binding.camera_map?.[edits.shotId] ?? [];
    const tlShot = timeline.shots.find(s => s.shotId === edits.shotId);
    if (!tlShot) {
      const err = new Error(`找不到镜头 ${edits.shotId}`);
      err.status = 404;
      throw err;
    }
    const action = edits.camera.action === 'close_up' ? 'close_up' : 'fixed';
    const zoom = action === 'close_up' ? Number(edits.camera.zoom ?? 2) : 1;
    if (action === 'close_up' && !VERIFIED_CLOSE_UP_ZOOMS.has(zoom)) {
      const err = new Error(`close_up zoom=${zoom} 未通过像素验证，仅允许 1 或 2`);
      err.status = 400;
      throw err;
    }
    const pos = edits.camera.position && Number.isFinite(Number(edits.camera.position.x)) && Number.isFinite(Number(edits.camera.position.y))
      ? { x: Math.round(Number(edits.camera.position.x)), y: Math.round(Number(edits.camera.position.y)) }
      : (cues[0]?.position ?? { x: 160, y: 90 });
    binding.camera_map[edits.shotId] = [{
      id: cues[0]?.id ?? `cam-${edits.shotId}`,
      start: 0,
      duration: tlShot.durationFrames,
      action,
      position: pos,
      ...(action === 'close_up' ? { zoom } : {}),
    }];
    const pShot = plan.shots.find(s => s.id === edits.shotId);
    if (pShot) {
      pShot.movement = action;
      pShot.shotSize = action === 'close_up' ? 'close-up' : 'medium';
    }
    applied.push(`镜头 ${edits.shotId} 相机改为 ${action}${action === 'close_up' ? ` (zoom=${zoom})` : ''}`);
  }

  // 3. 角色动作 / 初始朝向调整
  if (edits.character && typeof edits.character === 'object' && edits.character.key) {
    const entry = binding.character_map?.[edits.character.key];
    if (!entry) {
      const err = new Error(`找不到角色绑定 ${edits.character.key}`);
      err.status = 404;
      throw err;
    }
    if (edits.character.action) entry.action = String(edits.character.action).trim();
    if (edits.character.facing && ['left', 'right'].includes(edits.character.facing)) entry.facing = edits.character.facing;
    if (edits.character.assetRef) entry.asset_ref = String(edits.character.assetRef).trim();
    applied.push(`更新角色 ${edits.character.key}（${entry.asset_ref} / ${entry.action}）`);
  }

  // 4. 资产绑定替换（scene / character / prop）
  if (edits.assetBinding && typeof edits.assetBinding === 'object') {
    const { kind, key, assetRef } = edits.assetBinding;
    const ref = String(assetRef ?? '').trim();
    if (!ref) {
      const err = new Error('缺少新资产引用 assetRef');
      err.status = 400;
      throw err;
    }
    if (NON_EXECUTABLE_ASSET_KINDS.has(ref.split('/')[0])) {
      const err = new Error(`资产 ${ref} 属于尚未支持引擎播放的类别，不能绑定进生产方案`);
      err.status = 422;
      throw err;
    }
    if (kind === 'scene' && binding.scene_map?.[key]) {
      binding.scene_map[key].scene_ref = ref;
      applied.push(`场景 ${key} 资产改为 ${ref}`);
    } else if (kind === 'character' && binding.character_map?.[key]) {
      binding.character_map[key].asset_ref = ref;
      applied.push(`角色 ${key} 资产改为 ${ref}`);
    } else if (kind === 'prop' && binding.prop_map?.[key]) {
      binding.prop_map[key].asset_ref = ref;
      applied.push(`道具 ${key} 资产改为 ${ref}`);
    } else {
      const err = new Error(`找不到要替换的资产绑定 ${kind}:${key}`);
      err.status = 404;
      throw err;
    }
  }

  // 5. 移动事件目标位置调整
  if (edits.shotId && edits.moveEvent && typeof edits.moveEvent === 'object') {
    const events = binding.event_map?.[edits.shotId] ?? [];
    const ev = events.find(item => item.id === edits.moveEvent.eventId && item.type === 'move');
    if (!ev) {
      const err = new Error(`镜头 ${edits.shotId} 中找不到移动事件 ${edits.moveEvent.eventId}`);
      err.status = 404;
      throw err;
    }
    if (edits.moveEvent.to && Number.isFinite(Number(edits.moveEvent.to.x)) && Number.isFinite(Number(edits.moveEvent.to.y))) {
      ev.to = { x: Math.round(Number(edits.moveEvent.to.x)), y: Math.round(Number(edits.moveEvent.to.y)) };
      applied.push(`移动事件 ${ev.id} 落点改为 (${ev.to.x}, ${ev.to.y})`);
    }
    if (edits.moveEvent.durationFrames !== undefined) {
      const d = Math.round(Number(edits.moveEvent.durationFrames));
      if (d >= 1) ev.duration_frames = d;
    }
  }

  // 6. 台词、时间轴锚点、角色音色与配音说明调整
  if (edits.dialogue && typeof edits.dialogue === 'object') {
    dialogue = normalizeDialogueConfig(edits.dialogue, dialogue);
    applied.push(`更新台词与音色配置（${dialogue.lines.length} 句）`);
  }

  // 7. 背景音乐 / 环境音 / 音效覆盖 / 混音音量调整
  if (edits.soundDesign && typeof edits.soundDesign === 'object') {
    soundDesign = normalizeSoundDesign({ ...(soundDesign ?? {}), ...edits.soundDesign });
    applied.push('更新音轨与混音配置');
  }

  if (!applied.length) {
    const err = new Error('没有提供任何有效修改项');
    err.status = 400;
    throw err;
  }

  return { plan, binding, timeline, dialogue, soundDesign, summary: applied.join('；') };
}
