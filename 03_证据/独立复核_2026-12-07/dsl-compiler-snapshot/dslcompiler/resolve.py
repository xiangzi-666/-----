# -*- coding: utf-8 -*-
"""解算层：when 依赖 → 帧窗口 → 几何/接触 → 轨道 → 同步点。

这是编译器的核心，也是唯一决定"帧号"的地方：
    - `when.after` 只推迟起始帧（取 max(原 start, 依赖 end)），从不提前；
    - 接触帧 = interact.start + 描述符动作的 contact_frame（**不是** DSL 里另写一个数）；
    - 站位 = point_world.x - contact_point.x，必须与角色当前脚底 x 相等，否则拒编。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from . import config
from .dsl_frontend import resolve_prop_state
from .errors import ErrorCollector, WarningSink
from .geometry import (arm_length, bbox_desc, contact_point_for, facing_mirrored,
                       int_round, overlaps, prop_body_rect, reach_distance,
                       rect_from_list)
from .model import Event, Instance, Scene, Shot, Show, SubjectState
from .tracks import Track


@dataclass
class Resolution:
    tracks: Dict[str, List[Dict[str, Any]]] = field(default_factory=dict)
    sync: List[Dict[str, Any]] = field(default_factory=list)
    contacts: Dict[str, int] = field(default_factory=dict)   # event id -> contact frame
    # when.after 真正改动了帧位的事件：(shot_id, event_id, raw_start, resolved_start)
    rescheduled: List[Dict[str, Any]] = field(default_factory=list)


def _loc(ev: Event) -> str:
    return ev.source_ref or ("event:%s" % ev.id)


# --------------------------------------------------------------------------
# 入口
# --------------------------------------------------------------------------
def run(show: Show, ec: ErrorCollector, warnings: WarningSink) -> Optional[Resolution]:
    seen_ids: Dict[str, str] = {}
    for shot in show.shots:
        if shot.id in seen_ids:
            ec.add("SHOT_ID_DUPLICATE", "镜头 id %r 重复" % shot.id, "shot:%s" % shot.id)
        seen_ids[shot.id] = shot.scene_id

    resolution = Resolution()
    for shot in show.shots:
        _resolve_when(shot, ec, warnings, resolution)
    if ec.has("WHEN_CYCLE") or ec.has("WHEN_UNRESOLVED"):
        return None

    for shot in show.shots:
        _check_windows(shot, ec)
    if len(ec):
        return None

    world: Dict[Tuple[str, str], SubjectState] = {}
    for shot in show.shots:
        scene = show.scene(shot.scene_id)
        if scene is None:
            ec.add("SHOT_SCENE_MISSING", "镜头 %r 的场景 %r 不存在" % (shot.id, shot.scene_id), "shot:%s" % shot.id)
            continue
        tracks = _compile_shot(show, shot, scene, world, resolution, ec, warnings)
        resolution.tracks[shot.id] = [t.to_dict() for t in tracks]

    if len(ec):
        return None

    resolution.sync = _build_sync(show, resolution, ec)
    return resolution


# --------------------------------------------------------------------------
# when.after：拓扑序 + 环检测
# --------------------------------------------------------------------------
def _resolve_when(shot: Shot, ec: ErrorCollector, warnings: WarningSink,
                  resolution: Resolution) -> None:
    by_id: Dict[str, Event] = {}
    for ev in shot.events:
        if ev.id in by_id:
            ec.add("EVENT_ID_DUPLICATE", "镜头 %r 内事件 id %r 重复" % (shot.id, ev.id), _loc(ev))
            continue
        by_id[ev.id] = ev

    state: Dict[str, int] = {}

    def visit(ev: Event, path: List[str]) -> None:
        s = state.get(ev.id)
        if s == 1:
            return
        if s == 0:
            idx = path.index(ev.id) if ev.id in path else 0
            cycle = path[idx:] + [ev.id]
            ec.add("WHEN_CYCLE",
                   "when.after 形成循环依赖，无法确定执行顺序: %s" % " → ".join(cycle), _loc(ev))
            return
        state[ev.id] = 0
        path.append(ev.id)
        deps: List[Event] = []
        for ref in ev.when_after:
            dep = by_id.get(ref)
            if dep is None:
                ec.add("WHEN_UNRESOLVED",
                       "事件 %r 的 when.after 引用了本镜头不存在的事件 %r" % (ev.id, ref), _loc(ev))
                continue
            visit(dep, path)
            deps.append(dep)
        path.pop()
        starts = [ev.raw_start]
        for dep in deps:
            if state.get(dep.id) == 1:
                starts.append(dep.start + dep.duration)
        resolved = max(starts)
        if resolved != ev.raw_start:
            resolution.rescheduled.append({"shot": shot.id, "event": ev.id,
                                           "raw": ev.raw_start, "resolved": resolved})
            warnings.add("WHEN_RESOLVED",
                         "事件 %r 的 start %d 被 when.after 推迟到 %d（依赖 %s 尚未结束）"
                         % (ev.id, ev.raw_start, resolved, ", ".join(dep.id for dep in deps)),
                         _loc(ev))
        ev.start = resolved
        state[ev.id] = 1

    for ev in shot.events:
        visit(ev, [])


# --------------------------------------------------------------------------
# 帧窗口
# --------------------------------------------------------------------------
def _check_windows(shot: Shot, ec: ErrorCollector) -> None:
    for ev in shot.events:
        if ev.start < shot.start or ev.start + ev.duration > shot.end:
            ec.add("TIMELINE_OUT_OF_BOUNDS",
                   "事件 %r 的区间 [%d,%d) 超出镜头 %r 的 [%d,%d)"
                   % (ev.id, ev.start, ev.start + ev.duration, shot.id, shot.start, shot.end), _loc(ev))
    cues = sorted(shot.cues, key=lambda c: (c.start, c.id))
    seen: Dict[str, str] = {}
    prev: Optional[Any] = None
    for cue in cues:
        if cue.id in seen:
            ec.add("CAMERA_INVALID", "镜头 %r 内 cue id %r 重复" % (shot.id, cue.id),
                   "%s.camera[%s]" % (shot.id, cue.id))
        seen[cue.id] = cue.id
        if cue.start < shot.start or cue.start + cue.duration > shot.end:
            ec.add("TIMELINE_OUT_OF_BOUNDS",
                   "镜头 cue %r 的区间 [%d,%d) 超出镜头 [%d,%d)"
                   % (cue.id, cue.start, cue.start + cue.duration, shot.start, shot.end),
                   "%s.camera[%s]" % (shot.id, cue.id))
        if prev is not None and cue.start < prev.start + prev.duration:
            ec.add("CAMERA_OVERLAP",
                   "镜头 %r 内 cue %r [%d,%d) 与 %r [%d,%d) 重叠"
                   % (shot.id, prev.id, prev.start, prev.start + prev.duration,
                      cue.id, cue.start, cue.start + cue.duration),
                   "%s.camera[%s]" % (shot.id, cue.id))
        prev = cue


# --------------------------------------------------------------------------
# 单镜头编译
# --------------------------------------------------------------------------
def _layout_state(inst: Instance) -> SubjectState:
    if inst.kind == "actor":
        return SubjectState(x=inst.position[0], facing=inst.facing, action=inst.initial_action)
    return SubjectState(x=inst.position[0], facing=inst.facing, state=inst.initial_state)


def _differs(st: SubjectState, inst: Instance) -> bool:
    base = _layout_state(inst)
    return (st.x != base.x or st.facing != base.facing
            or st.action != base.action or st.state != base.state)


def _compile_shot(show: Show, shot: Shot, scene: Scene,
                  world: Dict[Tuple[str, str], SubjectState], resolution: Resolution,
                  ec: ErrorCollector, warnings: WarningSink) -> List[Track]:
    tracks: List[Track] = []
    track_by_id: Dict[str, Track] = {}
    last_move_end: Dict[str, int] = {}
    # move 被拒的角色：落点不再可信，后续依赖几何的事件跳过，避免二次错误淹没根因
    unreliable: Dict[str, bool] = {}

    for inst in scene.instances():
        key = (scene.id, inst.id)
        if key not in world:
            world[key] = _layout_state(inst)
        st = world[key]
        has_events = any(ev.subject == inst.id for ev in shot.events)
        if not has_events and not _differs(st, inst):
            continue
        track = Track(inst.id, inst.kind)
        if inst.kind == "actor":
            track.channel("motion.x").put(shot.start, st.x, "hold", explicit=False)
            track.channel("motion.y").put(shot.start, scene.ground_y, "hold", explicit=False)
            track.channel("action").put(shot.start, st.action, "step", explicit=False)
            track.channel("facing").put(shot.start, st.facing, "step", explicit=False)
        else:
            track.channel("state.signal").put(shot.start, st.state, "step", explicit=False)
        tracks.append(track)
        track_by_id[inst.id] = track

    for ev in sorted(shot.events, key=lambda e: (e.start, e.index)):
        inst = scene.instance(ev.subject)
        if inst is None:
            if any(o.id == ev.subject for o in scene.obstacles):
                ec.add("STATE_FIELD_UNSUPPORTED",
                       "事件 %r 的 subject=%r 是障碍物：production-ir/1 没有 obstacleInstance，"
                       "v0.1 executor 也未实现动态障碍" % (ev.id, ev.subject), _loc(ev))
            else:
                ec.add("SUBJECT_MISSING",
                       "事件 %r 的 subject=%r 不在场景 %r 中" % (ev.id, ev.subject, scene.id), _loc(ev))
            continue

        track = track_by_id.get(inst.id)
        if track is None:                        # 保险：理论上上面已建
            track = Track(inst.id, inst.kind)
            tracks.append(track)
            track_by_id[inst.id] = track

        st = world[(scene.id, inst.id)]

        if not _eval_when_state(ev, scene, world, ec, warnings):
            continue

        if ev.kind == "move":
            before = len(ec)
            if last_move_end.get(inst.id) == ev.start:
                ec.add("ADJACENT_MOVE_UNSUPPORTED",
                       "move %r 紧接同角色上一个 move 结束帧 %d 开始：motion.x 的同一个 key 既要 hold"
                       "（前一段落点）又要 linear（后一段起点），production-ir/1 无法同时满足"
                       % (ev.id, ev.start), _loc(ev),
                       hint="中间至少留 1 帧（或合并成一次 move）。这是 v1 IR 的插值 key 限制，不是 DSL 限制。")
            _compile_move(ev, inst, scene, st, track, ec)
            if len(ec) > before:
                unreliable[inst.id] = True
            elif ev.from_pt is not None and ev.to is not None:
                last_move_end[inst.id] = ev.start + ev.duration
        elif ev.kind == "interact":
            if unreliable.get(inst.id):
                continue
            _compile_interact(ev, inst, scene, st, track, resolution, ec, warnings)
        else:
            _compile_set_state(ev, inst, scene, st, track, ec, warnings)

    return tracks


def _eval_when_state(ev: Event, scene: Scene, world: Dict[Tuple[str, str], SubjectState],
                     ec: ErrorCollector, warnings: WarningSink) -> bool:
    """when.state 在当前时刻求值：真则折叠为无条件，假则拒编（v0.1 不做运行时分支）。"""
    pred = ev.when_state
    if not pred:
        return True
    subject = pred.get("subject")
    field_name = pred.get("field")
    expected = pred.get("equals")
    st = world.get((scene.id, subject or ""))
    if st is None:
        ec.add("STATE_PREDICATE_UNSUPPORTED",
               "when.state 的 subject=%r 不是本场景实例" % (subject,), _loc(ev))
        return False
    if field_name == "action":
        actual = st.action
    elif field_name == "state":
        actual = st.state
    else:
        ec.add("STATE_PREDICATE_UNSUPPORTED",
               "when.state 只支持 field=action/state，当前 %r（v0.1 executor 无状态机）" % (field_name,),
               _loc(ev))
        return False
    if actual != expected:
        ec.add("STATE_PREDICATE_UNSUPPORTED",
               "when.state 在编译期不成立（%s.%s = %r，要求 %r）；v0.1 不支持条件分支"
               % (subject, field_name, actual, expected), _loc(ev),
               hint="把事件拆成无条件序列，或改 when.after。")
        return False
    warnings.add("WHEN_RESOLVED",
                 "when.state(%s.%s == %r) 在编译期恒成立，已折叠为无条件执行"
                 % (subject, field_name, expected), _loc(ev))
    return True


# --------------------------------------------------------------------------
# move
# --------------------------------------------------------------------------
def _compile_move(ev: Event, inst: Instance, scene: Scene, st: SubjectState,
                  track: Track, ec: ErrorCollector) -> None:
    if inst.kind != "actor":
        ec.add("SUBJECT_KIND_MISMATCH",
               "move 的 subject %r 是道具：位移只对角色实例成立" % inst.id, _loc(ev))
        return
    desc = inst.descriptor
    action_ids = [a.get("id") for a in desc.get("actions") or []]
    if "walk" not in action_ids:
        ec.add("ACTION_MISSING",
               "角色 %r 的描述符 actions %s 中没有 walk，无法编译 move" % (inst.id, action_ids),
               _loc(ev), hint="walk 必须来自 descriptor.actions，不能只存在于 registry 主图集。")
        return
    ground = scene.ground_y
    to_x, to_y = ev.to  # type: ignore[misc]
    if to_y != ground:
        ec.add("MOVE_GROUND_MISMATCH",
               "move %r 的 to.y=%d 不在地面 ground_y=%d 上" % (ev.id, to_y, ground), _loc(ev))
        return
    wb = scene.walk_bounds
    if not (wb["left"] <= to_x <= wb["right"]):
        ec.add("PATH_BLOCKED",
               "move %r 的目标 x=%d 超出 walk_bounds [%d,%d]"
               % (ev.id, to_x, wb["left"], wb["right"]), _loc(ev))
        return

    from_x = st.x
    box = _swept(desc, from_x, to_x, ground)
    for obs in scene.obstacles:
        if obs.blocking and overlaps(box, rect_from_list(obs.rect)):
            ec.add("PATH_BLOCKED",
                   "move %r 的扫掠包围盒 [%d,%d,%d,%d]（角色 bounds 并集）与障碍物 %r %r 重叠；"
                   "直线位移无法绕行，请拆分 move 或改走位"
                   % (ev.id, box[0], box[1], box[2], box[3], obs.id, obs.rect), _loc(ev))
            return

    if ev.facing is not None:
        if ev.facing not in ("left", "right"):
            ec.add("FACING_UNSUPPORTED", "move %r 的 facing=%r 非法" % (ev.id, ev.facing), _loc(ev))
            return
        if ev.facing != (desc.get("facing") or {}).get("default", "right") \
                and not (desc.get("facing") or {}).get("mirror"):
            ec.add("FACING_UNSUPPORTED",
                   "角色 %r 的 mirror=false，无法输出朝向 %r" % (inst.id, ev.facing), _loc(ev))
            return

    ev.from_pt = (from_x, ground)
    ev.action_id = "walk"
    turned = ev.facing is not None and ev.facing != st.facing
    st.x = to_x
    if ev.facing is not None:
        st.facing = ev.facing

    track.channel("motion.x").put(ev.start, from_x, "linear")
    track.channel("motion.x").put(ev.start + ev.duration, to_x, "hold")
    track.channel("action").put(ev.start, "walk", "step")
    tail = (desc.get("default_action") or "idle")
    track.channel("action").put(ev.start + ev.duration, tail, "step", explicit=False)
    if turned:
        track.channel("facing").put(ev.start, ev.facing, "step")


def _swept(desc: Dict[str, Any], x1: int, x2: int, y: int) -> Tuple[int, int, int, int]:
    a = bbox_desc(desc, x1, y)
    b = bbox_desc(desc, x2, y)
    return (min(a[0], b[0]), a[1], max(a[2], b[2]), a[3])


# --------------------------------------------------------------------------
# interact
# --------------------------------------------------------------------------
def _compile_interact(ev: Event, inst: Instance, scene: Scene, st: SubjectState,
                      track: Track, resolution: Resolution,
                      ec: ErrorCollector, warnings: WarningSink) -> None:
    if inst.kind != "actor":
        ec.add("SUBJECT_KIND_MISMATCH",
               "interact 的 subject %r 是道具：交互的执行者必须是角色" % inst.id, _loc(ev))
        return
    prop = scene.instance(ev.target or "")
    if prop is None:
        ec.add("SUBJECT_MISSING",
               "interact %r 的 target=%r 不在场景 %r 中" % (ev.id, ev.target, scene.id), _loc(ev))
        return
    if prop.kind != "prop":
        ec.add("SUBJECT_KIND_MISMATCH",
               "interact %r 的 target=%r 是角色，不是道具" % (ev.id, ev.target), _loc(ev))
        return

    pdesc = prop.descriptor
    block = pdesc.get("prop") or {}
    points = {p.get("id"): p for p in block.get("interaction_points") or [] if isinstance(p, dict)}
    types = block.get("interaction_types") or []
    if not points or not types:
        ec.add("PROP_INTERACTION_INCAPABLE",
               "道具 %r 没有 interaction_points / interaction_types，不具备交互能力"
               % (prop.asset.ref), _loc(ev))
        return
    if ev.point not in points:
        ec.add("INTERACTION_POINT_MISSING",
               "道具 %r 没有交互点 %r（现有: %s）" % (prop.asset.ref, ev.point, sorted(points)), _loc(ev))
        return
    pt = points[ev.point]
    if ev.itype not in types:
        ec.add("INTERACTION_UNSUPPORTED",
               "道具 %r 声明支持的交互类型是 %s，不支持 %r"
               % (prop.asset.ref, types, ev.itype), _loc(ev))
        return
    if pt.get("kind") != ev.itype:
        ec.add("INTERACTION_KIND_MISMATCH",
               "交互点 %r 的 kind=%r 与事件声明的 %r 不一致" % (ev.point, pt.get("kind"), ev.itype), _loc(ev))
        return
    if pt.get("occluded"):
        ec.add("INTERACTION_POINT_OCCLUDED",
               "交互点 %r 被标记为 occluded，不可作为主动接触目标" % ev.point, _loc(ev))
        return

    action_id = _resolve_action(ev, inst, pt, ec, warnings)
    if action_id is None:
        return
    desc = inst.descriptor
    action = next((a for a in desc.get("actions") or [] if a.get("id") == action_id), None)

    required_facing = "right" if pt.get("facing") == "left" else "left"
    if st.facing != required_facing:
        ec.add("CONTACT_FACING_CONFLICT",
               "交互点 %r 的朝向是 %r（角色须站在道具%s侧），角色此刻朝 %r；"
               "手会向反方向伸展，接触点不可达"
               % (ev.point, pt.get("facing"), "左" if pt.get("facing") == "left" else "右", st.facing),
               _loc(ev), hint="在 move 末尾写 facing，或用 set_state 先转身。")
        return

    cp = contact_point_for(desc, action_id, required_facing)
    if cp is None:
        ec.add("ACTOR_INTERACTION_INCAPABLE",
               "角色 %r 的 contact_points 没有 hand:%s，无法解算接触点" % (inst.id, action_id), _loc(ev))
        return

    prop_mirrored = facing_mirrored(pdesc, prop.facing)
    off = pt.get("world_offset") or [0, 0]
    off_x = -int(off[0]) if prop_mirrored else int(off[0])
    point_world = (prop.position[0] + off_x, prop.position[1] + int(off[1]))
    stand_x = int_round(point_world[0] - cp[0])
    if stand_x != point_world[0] - cp[0]:
        warnings.add("PIXEL_ROUNDED",
                     "stand_x 由 %d - %d 解出为非整数，取整为 %d" % (point_world[0], cp[0], stand_x),
                     _loc(ev))

    wb = scene.walk_bounds
    if not (wb["left"] <= stand_x <= wb["right"]):
        ec.add("CONTACT_UNREACHABLE",
               "解算站位 x=%d 超出 walk_bounds [%d,%d]" % (stand_x, wb["left"], wb["right"]), _loc(ev))
        return

    if stand_x != st.x:
        ec.add("CONTACT_STAND_MISMATCH",
               "交互开始时角色脚底 x=%d，但接触点要求站在 x=%d（point_world %d - contact_point.x %d）；"
               "请把上一个 move 的 to.x 改成 %d"
               % (st.x, stand_x, point_world[0], cp[0], stand_x), _loc(ev))
        return

    box = bbox_desc(desc, stand_x, scene.ground_y)
    for obs in scene.obstacles:
        if obs.blocking and overlaps(box, rect_from_list(obs.rect)):
            ec.add("CONTACT_UNREACHABLE",
                   "解算站位 x=%d 的包围盒 [%d,%d,%d,%d] 与障碍物 %r %r 重叠，站不进去"
                   % (stand_x, box[0], box[1], box[2], box[3], obs.id, obs.rect), _loc(ev))
            return

    on_left = stand_x < prop.position[0]
    if on_left != (pt.get("facing") == "left"):
        ec.add("CONTACT_SIDE_CONFLICT",
               "解算站位 x=%d 在道具 x=%d 的%s侧，但交互点 %r 要求从%s侧靠近"
               % (stand_x, prop.position[0], "左" if on_left else "右", ev.point,
                  "左" if pt.get("facing") == "left" else "右"), _loc(ev))
        return

    body = prop_body_rect(prop)
    if body[0] <= stand_x <= body[2] and body[1] <= scene.ground_y <= body[3]:
        ec.add("CONTACT_UNREACHABLE",
               "解算站位 x=%d 落在道具实体 %r 内部（脚底不能站在道具上）" % (stand_x, list(body)), _loc(ev))
        return

    dist = reach_distance(desc, cp, required_facing)
    limit = arm_length(desc)
    if dist is not None and limit is not None and dist > limit + 0.75:
        ec.add("CONTACT_UNREACHABLE",
               "肩到接触点距离 %.2fpx 超过 arm_length=%.2fpx，手够不到" % (dist, limit), _loc(ev))
        return

    contact_off = action.get("contact_frame") if action else None
    if not isinstance(contact_off, int):
        ec.add("ACTOR_INTERACTION_INCAPABLE",
               "动作 %r 没有 contact_frame，不能作为交互动作" % action_id, _loc(ev))
        return
    contact = ev.start + contact_off
    if contact >= ev.start + ev.duration:
        ec.add("CONTACT_OUTSIDE_EVENT",
               "接触帧 %d（start %d + contact_frame %d）不在事件区间 [%d,%d) 内，接触永远不会发生"
               % (contact, ev.start, contact_off, ev.start, ev.start + ev.duration), _loc(ev),
               hint="把 duration 加到至少 %d。" % (contact_off + 1))
        return

    ev.action_id = action_id
    ev.contact = contact
    ev.stand_x = stand_x
    ev.point_world = point_world
    ev.contact_point = cp
    ev.resolved_note = ("contact_frame = interact.start(%d) + %s.contact_frame(%d) = %d；"
                        "stand_x = point_world(%d) - contact_point.x(%d) = %d"
                        % (ev.start, action_id, contact_off, contact, point_world[0], cp[0], stand_x))
    resolution.contacts[ev.id] = contact

    st.action = action_id
    track.channel("action").put(ev.start, action_id, "step")
    tail = (action or {}).get("end_state") or desc.get("default_action") or "idle"
    track.channel("action").put(ev.start + ev.duration, tail, "step", explicit=False)


def _resolve_action(ev: Event, inst: Instance, pt: Dict[str, Any],
                    ec: ErrorCollector, warnings: WarningSink) -> Optional[str]:
    desc = inst.descriptor
    actions = [a for a in desc.get("actions") or [] if isinstance(a, dict)]
    by_id = {a.get("id"): a for a in actions}
    cps = desc.get("contact_points") or {}

    if ev.pose:
        act = by_id.get(ev.pose)
        if act is None:
            ec.add("ACTION_MISSING",
                   "interact %r 的 pose=%r 不在角色 %r 的 actions %s 中"
                   % (ev.id, ev.pose, inst.id, sorted(by_id)), _loc(ev))
            return None
        if act.get("contact_frame") is None:
            ec.add("ACTOR_INTERACTION_INCAPABLE",
                   "动作 %r 的 contact_frame=null，不是可交互动作" % ev.pose, _loc(ev))
            return None
        if "hand:%s" % ev.pose not in cps:
            ec.add("ACTOR_INTERACTION_INCAPABLE",
                   "角色 %r 的 contact_points 缺少 hand:%s" % (inst.id, ev.pose), _loc(ev))
            return None
        req = act.get("requirements") or {}
        need = req.get("min_arm_length")
        have = arm_length(desc)
        if isinstance(need, (int, float)) and isinstance(have, (int, float)) and need > have:
            ec.add("ACTOR_INTERACTION_INCAPABLE",
                   "动作 %r 要求 min_arm_length=%r，角色 arm_length=%r"
                   % (ev.pose, need, have), _loc(ev))
            return None
        return ev.pose

    candidates: List[Dict[str, Any]] = []
    for act in actions:
        if act.get("contact_frame") is None:
            continue
        if "hand:%s" % act.get("id") not in cps:
            continue
        req = act.get("requirements") or {}
        need = req.get("min_arm_length")
        have = arm_length(desc)
        if isinstance(need, (int, float)) and isinstance(have, (int, float)) and need > have:
            continue
        candidates.append(act)
    if not candidates:
        ec.add("ACTOR_INTERACTION_INCAPABLE",
               "角色 %r 没有任何满足接触点/手臂约束的交互动作" % inst.id, _loc(ev),
               hint="在描述符里补 contact_frame + contact_points['hand:<action>']。")
        return None

    def rank(act: Dict[str, Any]) -> Tuple[float, int, str]:
        req = act.get("requirements") or {}
        return (float(req.get("min_arm_length") or 0), int(act.get("contact_frame") or 0),
                str(act.get("id")))

    picked = sorted(candidates, key=rank)[0]
    warnings.add("PROSE_RESOLVED",
                 "interact %r 未指定 pose，resolver 按 (min_arm_length, contact_frame, id) 选定 %r"
                 % (ev.id, picked.get("id")), _loc(ev))
    return str(picked.get("id"))


# --------------------------------------------------------------------------
# set_state
# --------------------------------------------------------------------------
def _compile_set_state(ev: Event, inst: Instance, scene: Scene, st: SubjectState,
                       track: Track, ec: ErrorCollector, warnings: WarningSink) -> None:
    assert ev.state is not None
    if inst.kind == "actor":
        action_ids = [a.get("id") for a in inst.descriptor.get("actions") or []]
        for field_name, value in ev.state.items():
            if field_name == "action":
                if value not in action_ids:
                    ec.add("ACTION_MISSING",
                           "set_state %r 的 action=%r 不在角色 %r 的 actions %s 中"
                           % (ev.id, value, inst.id, action_ids), _loc(ev))
                    continue
                st.action = value
                track.channel("action").put(ev.start, value, "step")
            elif field_name == "facing":
                if value not in ("left", "right"):
                    ec.add("FACING_UNSUPPORTED",
                           "set_state %r 的 facing=%r 非法" % (ev.id, value), _loc(ev))
                    continue
                block = inst.descriptor.get("facing") or {}
                if value != block.get("default", "right") and not block.get("mirror"):
                    ec.add("FACING_UNSUPPORTED",
                           "角色 %r 的 mirror=false，无法输出朝向 %r" % (inst.id, value), _loc(ev))
                    continue
                if value != st.facing:
                    track.channel("facing").put(ev.start, value, "step")
                st.facing = value
            else:
                ec.add("STATE_FIELD_UNSUPPORTED",
                       "角色 state 只支持 action/facing，不支持字段 %r" % field_name, _loc(ev))
        return

    # prop：IR 的 state.fields 取值域 = 描述符 states[].id（不是 DSL 的 on/off 字面量）
    resolved_fields: Dict[str, Any] = {}
    for field_name, value in ev.state.items():
        if field_name != "signal":
            ec.add("STATE_FIELD_UNSUPPORTED",
                   "道具 state 只支持 signal；%r 未在描述符声明（color 由 states[].tint 决定）"
                   % field_name, _loc(ev))
            continue
        resolved = resolve_prop_state(inst.descriptor, value, _loc(ev), ec, warnings)
        if resolved is None:
            continue
        st.state = resolved
        resolved_fields[field_name] = resolved
        track.channel("state.signal").put(ev.start, resolved, "step")
    if resolved_fields and resolved_fields != ev.state:
        ev.state = resolved_fields


# --------------------------------------------------------------------------
# 同步点
# --------------------------------------------------------------------------
def _build_sync(show: Show, resolution: Resolution, ec: ErrorCollector) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    seen: Dict[str, int] = {}

    def add(item: Dict[str, Any]) -> None:
        if item["id"] in seen:
            ec.add("SYNC_DUPLICATE", "同步点 id %r 重复" % item["id"], item["id"])
            return
        seen[item["id"]] = item["frame"]
        items.append(item)

    for shot in show.shots:
        if shot.start > 0:
            add({"id": "sync-cut-%s" % shot.id, "frame": shot.start, "kind": "cut",
                 "subjects": ["camera"], "note": "镜头 %r 的硬切入口" % shot.id})
        for ev in shot.events:
            if ev.kind == "interact" and ev.contact is not None:
                add({"id": "sync-contact-%s" % ev.id, "frame": ev.contact, "kind": "contact",
                     "subjects": [ev.subject, ev.target],
                     "note": ev.resolved_note or "contact"})
            elif ev.kind == "set_state":
                subjects = [ev.subject]
                fields = ", ".join("%s=%r" % (k, v) for k, v in (ev.state or {}).items())
                add({"id": "sync-state-%s" % ev.id, "frame": ev.start, "kind": "state",
                     "subjects": subjects,
                     "note": "set_state %s @%s" % (fields, shot.id)})

    if len(items) > config.MAX_SYNC_ITEMS:
        ec.add("SYNC_OVERFLOW",
               "同步点 %d 条超过 production-ir/1 上限 %d" % (len(items), config.MAX_SYNC_ITEMS), "sync")
        return []

    items.sort(key=lambda it: (it["frame"], it["id"]))
    return items
