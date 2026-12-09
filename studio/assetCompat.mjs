/**
 * 资产替换回归校验（AST-01）。
 *
 * 只回答「这个已审核资产能不能原位替换、锚点时序会不会错、哪些画面不该变」，
 * 不做渲染：像素级「未受影响画面」需要 renderer/Godot 实跑，属于联调项。
 * 输入一律来自真实索引与 asset-descriptor/1，不内置任何资产信息。
 */

const REF = /^(character|prop|scene|action|effect|expression)\/[A-Za-z0-9_]+@[1-9][0-9]*$/;
const KIND_OF_REF = ref => String(ref ?? '').split('/')[0];

function check(id, ok, expected, actual, note = null) {
  return { id, ok: Boolean(ok), expected, actual, note };
}

function sceneOf(dsl, sceneId) {
  const scene = (dsl?.scenes ?? []).find(item => item.id === sceneId);
  if (!scene) throw new Error(`DSL 里没有场景 ${sceneId}`);
  return scene;
}

function timelineOf(dsl) {
  return Array.isArray(dsl?.timeline) ? dsl.timeline : [];
}

function shotWindow(shot) {
  return [Number(shot.start ?? 0), Number(shot.end ?? 0)];
}

/** 与某个主体相关的时间轴条目：事件 subject 命中，或该镜头里的道具/角色。 */
function entriesTouching(dsl, sceneId, subjectId) {
  return timelineOf(dsl).flatMap(shot => (shot.events ?? [])
    .filter(event => event.subject === subjectId || event.target === subjectId)
    .map(event => ({ shot: shot.id, window: shotWindow(shot), event })));
}

function unaffectedShots(dsl, sceneId, subjectId) {
  return timelineOf(dsl).filter(shot => {
    if (shot.scene !== sceneId) return true;
    return !(shot.events ?? []).some(event => event.subject === subjectId || event.target === subjectId);
  }).map(shot => ({ id: shot.id, window: shotWindow(shot), events: (shot.events ?? []).length }));
}

/**
 * @param {object} input
 * @param {object} input.dsl            已确认的导演 DSL（真实生产用的那份）
 * @param {object} input.entry          索引条目（production_eligible / descriptor_status / content_hash）
 * @param {object} input.descriptor     asset-descriptor/1 原文
 * @param {object} input.slot           { type: 'character'|'action'|'prop', sceneId, subjectId, actionId?, point? }
 * @param {string} input.ref            替换后的资产引用 category/name@版本
 */
export function checkReplacement({ dsl, entry, descriptor, slot, ref }) {
  const checks = [];
  const scene = sceneOf(dsl, slot.sceneId);
  const kind = KIND_OF_REF(ref);
  const approved = descriptor?.status === 'approved';
  const eligible = Boolean(entry?.production_eligible) && !entry?.quarantined;

  checks.push(check('ref-format', REF.test(ref), 'category/name@int', ref));
  checks.push(check('index-entry', Boolean(entry), '索引里存在该引用', entry ? 'found' : 'missing'));
  checks.push(check('production-eligible', eligible, 'production_eligible 且未隔离',
    entry ? `eligible=${entry.production_eligible} quarantined=${entry.quarantined} reason=${entry.production_block_reason ?? '-'}` : '-'));
  checks.push(check('descriptor-schema', descriptor?.schema === 'asset-descriptor/1', 'asset-descriptor/1', descriptor?.schema ?? 'missing'));
  checks.push(check('descriptor-approved', approved, 'status=approved', descriptor?.status ?? 'missing', approved ? null : '未审核资产不能进正式生产'));
  checks.push(check('kind-match', descriptor?.kind === kind, kind, descriptor?.kind ?? 'missing'));
  checks.push(check('pixels-per-unit', descriptor?.canvas?.pixels_per_unit === 1, 1, descriptor?.canvas?.pixels_per_unit ?? null));
  checks.push(check('anchor', Boolean(descriptor?.origin?.anchor), 'origin.anchor', descriptor?.origin?.anchor ?? null));

  const impact = { changed: [], untouched: unaffectedShots(dsl, slot.sceneId, slot.subjectId) };

  if (slot.type === 'character' || slot.type === 'action') {
    const actions = Array.isArray(descriptor?.actions) ? descriptor.actions : [];
    checks.push(check('actions-present', actions.length > 0, '≥1 个 action', actions.length));
    const interactions = entriesTouching(dsl, slot.sceneId, slot.subjectId).filter(item => item.event.type === 'interact');
    const contactActions = actions.filter(action => action.contact_frame != null);
    checks.push(check('contact-action', interactions.length ? contactActions.length > 0 : true,
      interactions.length ? '需要带 contact_frame 的动作' : '无交互事件，不要求',
      contactActions.map(action => `${action.id}@${action.contact_frame}`).join('、') || '无'));

    for (const item of interactions) {
      impact.changed.push({ shot: item.shot, event: item.event.id, window: item.window });
      const action = contactActions[0];
      if (!action) continue;
      const [start, end] = item.window;
      const contactAt = Number(item.event.start ?? start) + Number(action.contact_frame);
      checks.push(check(`contact-window-${item.event.id}`, contactAt >= start && contactAt < end,
        `接触帧落在 [${start},${end})`, contactAt, '锚点时序：事件起点 + contact_frame'));

      // 关联状态切换（例如按钮 signal=on）必须发生在接触之后
      const signals = timelineOf(dsl).flatMap(shot => (shot.events ?? []).filter(event => event.type === 'set_state' && event.target === item.event.target));
      for (const signal of signals) {
        const delta = Number(signal.start ?? 0) - contactAt;
        checks.push(check(`signal-after-contact-${signal.id}`, delta >= 0, '状态切换 ≥ 接触帧', delta, `${delta} 帧（0 表示同一帧触发）`));
      }
    }

    const bounds = descriptor?.bounds;
    const actor = (scene.actors ?? []).find(item => item.id === slot.subjectId);
    const x = Number(actor?.position?.x ?? 0);
    const y = Number(actor?.position?.y ?? 0);
    if (bounds && actor) {
      checks.push(check('bounds-inside-scene',
        x + Number(bounds.left) >= 0 && x + Number(bounds.right) <= Number(scene.width)
        && y + Number(bounds.top) >= 0 && y + Number(bounds.bottom) <= Number(scene.height),
        `x∈[0,${scene.width}] y∈[0,${scene.height}]`,
        `x:${x + bounds.left}..${x + bounds.right} y:${y + bounds.top}..${y + bounds.bottom}`,
        '镜头内不完整即视为构图不合格'));
      checks.push(check('facing-supported', (descriptor?.facing?.supported ?? []).includes(actor.facing),
        descriptor?.facing?.supported?.join('|') ?? '-', actor.facing));
    }
  }

  if (slot.type === 'prop') {
    const points = descriptor?.prop?.interaction_points ?? [];
    const wanted = slot.point ?? 'press';
    const point = points.find(item => item.id === wanted || item.kind === wanted);
    checks.push(check('interaction-point', Boolean(point), `交互点 ${wanted}`, points.map(item => `${item.id}/${item.kind}`).join('、') || '无'));
    const states = (descriptor?.prop?.states ?? []).map(state => (typeof state === 'string' ? state : state?.id));
    const pressPoint = points.find(item => item.id === wanted || item.kind === wanted);
    const requiredState = pressPoint?.state ?? null;
    checks.push(check('state-present', requiredState ? states.includes(requiredState) : true,
      requiredState ? `states 含 ${requiredState}` : '无状态要求', states.join('、') || '无'));
    checks.push(check('prop-anchor', Boolean(descriptor?.origin?.anchor), 'base_center / foot_anchor', descriptor?.origin?.anchor ?? null));
    impact.changed = entriesTouching(dsl, slot.sceneId, slot.subjectId).map(item => ({ shot: item.shot, event: item.event.id, window: item.window }));
  }

  const ok = checks.every(item => item.ok);
  return {
    ok,
    ref,
    slot,
    checks,
    issues: checks.filter(item => !item.ok).map(item => `${item.id}: 期望 ${item.expected}，实际 ${item.actual}${item.note ? `（${item.note}）` : ''}`),
    impact,
    note: '像素级「未受影响画面」需 renderer/Godot 实跑对比；本校验只证明时间轴与锚点/状态时序未被破坏。',
  };
}
