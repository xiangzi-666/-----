# -*- coding: utf-8 -*-
"""DirectorPlan + 显式 binding 前端。

规则（对应 I0 §4.4）：
    - DirectorPlan 里的 `action` / `description` / `staging` 是散文，编译器**不解析**；
      一个镜头能不能编译，取决于 binding 是否为它给出 events/camera。
    - 没有 binding 的散文执行指令 = 无法编译 → PROSE_UNBOUND 拒编（这是验收项之一）。
    - 时间：镜头起始帧由 durationSeconds 累加得到（round(秒*30)），不读散文里的"第 N 帧"。

binding 结构（plan-binding/1，适配层私有，不新增公开契约）：

    {
      "schema": "plan-binding/1",
      "scene_map":     {"S1": {"scene_ref": "scene/platform_dusk@1"}},
      "character_map": {"<plan characters 原字符串>": {"instance_id": "...", "asset_ref": "...",
                                                       "position": {"x": 90, "y": 139},
                                                       "facing": "right", "action": "idle"}},
      "prop_map":      {"<plan props 原字符串>":      {"instance_id": "...", "asset_ref": "...",
                                                       "position": {"x": 126, "y": 139},
                                                       "facing": "right", "state": "idle"}},
      "camera_map":    {"S01": [ <dsl 形态的 camera cue> ]},
      "event_map":     {"S01": [ <dsl 形态 + start_frame/duration_frames 的 event> ]},
      "transition_map":{"S01": "cut"},
      "unbound":       []
    }
"""

from __future__ import annotations

import hashlib
import os
import re
from typing import Any, Dict, List, Optional, Tuple

from . import config
from .asset_index import AssetIndex, check_descriptor
from .dsl_frontend import (INSTANCE_ID_RE, _build_cue, _build_event, check_facing,
                           prop_state_ids, resolve_prop_state)
from .errors import ErrorCollector, WarningSink
from .geometry import bbox_desc, overlaps, rect_from_list
from .jsonio import load_json, read_bytes, sha256_bytes
from .model import Instance, Obstacle, Scene, Shot, Show

PLAN_REQUIRED = ("title", "logline", "visualThesis", "narrativeBeats", "scenes", "shots",
                 "soundPlan", "toolUsage", "risks", "reviewResponse")
SUPPORTED_TRANSITIONS = ("cut",)


def _first_str(value: Any) -> str:
    return value if isinstance(value, str) else ""


def build_show(plan: Dict[str, Any], binding: Dict[str, Any], plan_path: str,
               binding_path: str, index: AssetIndex, project_id: Optional[str],
               ec: ErrorCollector, warnings: WarningSink) -> Optional[Show]:
    missing = [k for k in PLAN_REQUIRED if k not in plan]
    if missing:
        ec.add("PLAN_INVALID", "DirectorPlan 缺少必填字段 %s" % missing, plan_path)
        return None
    if binding.get("schema") not in (None, "plan-binding/1"):
        ec.add("BINDING_INVALID",
               "binding schema=%r，期望 'plan-binding/1'" % (binding.get("schema"),), binding_path)
        return None

    for item in binding.get("unbound") or []:
        ec.add("PROSE_UNBOUND", "binding 声明未绑定项: %r" % (item,), binding_path,
               hint="先把该散文指令绑定成结构化事件，再编译。")
    if binding.get("unbound"):
        return None

    scene_map = binding.get("scene_map") or {}
    character_map = binding.get("character_map") or {}
    prop_map = binding.get("prop_map") or {}
    camera_map = binding.get("camera_map") or {}
    event_map = binding.get("event_map") or {}
    transition_map = binding.get("transition_map") or {}

    plan_scenes = [s for s in plan.get("scenes") or [] if isinstance(s, dict)]
    plan_shots = [s for s in plan.get("shots") or [] if isinstance(s, dict)]
    scene_ids = {s.get("id") for s in plan_scenes}
    shot_ids = {s.get("id") for s in plan_shots}
    character_keys = {c for s in plan_scenes for c in (s.get("characters") or [])}
    prop_keys = {p for s in plan_scenes for p in (s.get("props") or [])}

    for key in sorted(scene_map):
        if key not in scene_ids:
            ec.add("BINDING_UNKNOWN_KEY",
                   "scene_map 的键 %r 不是 plan.scenes[].id（现有 %s）" % (key, sorted(scene_ids)),
                   binding_path)
    for key in sorted(character_map):
        if key not in character_keys:
            ec.add("BINDING_UNKNOWN_KEY",
                   "character_map 的键 %r 没有出现在任何 plan.scenes[].characters[] 中" % (key,),
                   binding_path)
    for key in sorted(prop_map):
        if key not in prop_keys:
            ec.add("BINDING_UNKNOWN_KEY",
                   "prop_map 的键 %r 没有出现在任何 plan.scenes[].props[] 中" % (key,), binding_path)
    for key in sorted(list(camera_map) + list(event_map) + list(transition_map)):
        if key not in shot_ids:
            ec.add("BINDING_UNKNOWN_KEY", "键 %r 不是 plan.shots[].id（现有 %s）" % (key, sorted(shot_ids)),
                   binding_path)

    scenes: List[Scene] = []
    scene_by_id: Dict[str, Scene] = {}
    for i, ps in enumerate(plan_scenes):
        sp = "plan:scenes[%d]" % i
        sid = ps.get("id")
        if sid not in scene_map:
            ec.add("PROSE_UNBOUND",
                   "场景 %r 没有 scene_map 绑定：staging=%r 无法确定场景资产" % (sid, ps.get("staging")),
                   sp, hint="binding.scene_map 里加 {%r: {scene_ref: scene/<name>@<ver>}}" % sid)
            continue
        entry = scene_map[sid]
        ref = entry.get("scene_ref")
        if not isinstance(ref, str) or "@" not in ref:
            ec.add("BINDING_INVALID", "scene_map[%r].scene_ref 必须是 'scene/<name>@<ver>'" % sid, binding_path)
            continue
        asset_id, version = ref.rsplit("@", 1)
        asset = index.resolve(asset_id, version, "scene", ec, binding_path)
        if asset is None:
            continue
        check_descriptor("scene", asset.descriptor, asset.descriptor_path, ec)
        block = asset.descriptor.get("scene") or {}
        stage = block.get("stage") or {}
        wb = block.get("walk_bounds") or {}
        scene = Scene(
            id=sid, name=ps.get("name") or sid, asset=asset,
            ground_y=int(block.get("ground_y", 139)),
            stage=(int(stage.get("width", 320)), int(stage.get("height", 180))),
            walk_bounds={"left": int(wb.get("left", 0)), "right": int(wb.get("right", 319))},
            obstacles=[Obstacle(id=o.get("id"), rect=list(o.get("rect") or []),
                                blocking=bool(o.get("blocking")))
                       for o in block.get("obstacles") or []],
            backdrop=str((block.get("backdrop") or {}).get("color") or "#000000"),
            source_ref=sid,
        )
        if entry.get("ground_y") is not None and entry["ground_y"] != scene.ground_y:
            ec.add("GROUND_MISMATCH",
                   "binding.scene_map[%r].ground_y=%r 与场景资产 ground_y=%r 不一致"
                   % (sid, entry["ground_y"], scene.ground_y), binding_path)
            continue

        seen: Dict[str, str] = {}
        for key in ps.get("characters") or []:
            inst = _build_character(key, character_map, scene, index, ec, warnings, binding_path)
            if inst is None:
                continue
            if inst.id in seen:
                ec.add("DUPLICATE_INSTANCE", "实例 id %r 重复（plan 字符 %r）" % (inst.id, key), binding_path)
                continue
            seen[inst.id] = key
            scene.actors.append(inst)
        for key in ps.get("props") or []:
            inst = _build_prop(key, prop_map, scene, index, ec, warnings, binding_path)
            if inst is None:
                continue
            if inst.id in seen:
                ec.add("DUPLICATE_INSTANCE", "实例 id %r 重复（plan 字符 %r）" % (inst.id, key), binding_path)
                continue
            seen[inst.id] = key
            scene.props.append(inst)
        scenes.append(scene)
        scene_by_id[sid] = scene

    if not scenes or len(ec):
        return None

    shots: List[Shot] = []
    cursor = 0
    for i, ps in enumerate(plan_shots):
        sp = "plan:shots[%d]" % i
        sid = ps.get("id")
        scene_id = ps.get("sceneId")
        if scene_id not in scene_by_id:
            ec.add("SHOT_SCENE_MISSING", "镜头 %r 的 sceneId=%r 未绑定场景" % (sid, scene_id), sp)
            continue
        seconds = ps.get("durationSeconds")
        if not isinstance(seconds, (int, float)) or seconds <= 0:
            ec.add("PLAN_INVALID", "镜头 %r 的 durationSeconds 非法: %r" % (sid, seconds), sp)
            continue
        duration = max(1, int(round(seconds * config.FPS)))
        if abs(duration / float(config.FPS) - float(seconds)) > 0.0005:
            warnings.add("SECONDS_QUANTIZED",
                         "镜头 %r 的 durationSeconds=%s 量化为 %d 帧（%s 秒）"
                         % (sid, seconds, duration, ("%.4f" % (duration / float(config.FPS))).rstrip("0").rstrip(".")),
                         sp)

        trans = transition_map.get(sid, "cut")
        if trans not in SUPPORTED_TRANSITIONS:
            ec.add("TRANSITION_UNSUPPORTED",
                   "镜头 %r 的转场 %r 无法表达：production-ir/1 没有 transition 字段，只支持硬切"
                   % (sid, trans), sp)

        if sid not in event_map:
            ec.add("PROSE_UNBOUND",
                   "镜头 %r 的 action 没有绑定事件：%r" % (sid, ps.get("action")),
                   sp + ".action", hint="binding.event_map[%r] 必须是结构化事件数组（可为空数组）。" % sid)
            continue
        if sid not in camera_map:
            ec.add("PROSE_UNBOUND",
                   "镜头 %r 的 movement/description 没有绑定机位：%r"
                   % (sid, ps.get("movement")), sp + ".movement",
                   hint="binding.camera_map[%r] 必须是结构化 cue 数组（可为空数组）。" % sid)
            continue

        shot = Shot(id=sid, scene_id=scene_id, start=cursor, end=cursor + duration,
                    intent=ps.get("description"))
        for j, raw_cue in enumerate(camera_map.get(sid) or []):
            cue = _build_cue(raw_cue, "plan:shots[%d].camera[%d]" % (i, j), ec)
            if cue is not None:
                cue.start += cursor
                shot.cues.append(cue)
        for j, raw_ev in enumerate(event_map.get(sid) or []):
            raw = _normalize_event(raw_ev)
            ev = _build_event(raw, "plan:shots[%d].events[%d]" % (i, j), j, ec, prefix="")
            if ev is not None:
                ev.start += cursor
                ev.raw_start += cursor
                shot.events.append(ev)
        shots.append(shot)
        cursor += duration

    if not shots or len(ec):
        return None

    pid = project_id or ("plan-" + hashlib.sha1(str(plan.get("title")).encode("utf-8")).hexdigest()[:10])
    show = Show(
        project_id=pid,
        title=str(plan.get("title")),
        fps=config.FPS,
        width=config.CANVAS[0],
        height=config.CANVAS[1],
        frame_count=shots[-1].end,
        source_kind="director-plan+binding",
        source_path=os.path.abspath(plan_path),
        source_sha256=sha256_bytes(read_bytes(plan_path)),
        scenes=scenes,
        shots=shots,
        binding_path=os.path.abspath(binding_path),
        binding_sha256=sha256_bytes(read_bytes(binding_path)),
    )
    show.notes["scene_assets"] = {sc.id: sc.asset.ref for sc in scenes}
    show.notes["plan_title"] = plan.get("title")
    show.notes["binding"] = {"path": show.binding_path, "sha256": show.binding_sha256}
    warnings.add("PROSE_RESOLVED",
                 "DirectorPlan 的散文未被解析：执行语义全部来自 binding（sha256=%s），"
                 "镜头帧区间由 durationSeconds 累加得到" % show.binding_sha256,
                 os.path.abspath(binding_path))
    return show


def _normalize_event(raw: Any) -> Dict[str, Any]:
    """把 plan-binding 事件（start_frame/duration_frames）归一成 DSL 事件形态。"""
    if not isinstance(raw, dict):
        return {"id": None, "type": None, "subject": None, "start": None, "duration": None}
    out = dict(raw)
    if "start" not in out and "start_frame" in out:
        out["start"] = out["start_frame"]
    if "duration" not in out and "duration_frames" in out:
        out["duration"] = out["duration_frames"]
    return out


def _instance_id_for(key: str, entry: Dict[str, Any], asset_ref: str,
                     ec: ErrorCollector, path: str) -> Optional[str]:
    explicit = entry.get("instance_id")
    if explicit is not None:
        if not isinstance(explicit, str) or not INSTANCE_ID_RE.match(explicit):
            ec.add("INSTANCE_ID_INVALID",
                   "instance_id %r 必须是 [A-Za-z][A-Za-z0-9_]*" % (explicit,), path)
            return None
        return explicit
    name = asset_ref.split("@", 1)[0].split("/", 1)[-1]
    if not INSTANCE_ID_RE.match(name):
        ec.add("INSTANCE_ID_INVALID",
               "从 asset_ref 推导的实例 id %r 非法，请在 binding 里写 instance_id" % name, path)
        return None
    return name


def _build_character(key: str, mapping: Dict[str, Any], scene: Scene, index: AssetIndex,
                     ec: ErrorCollector, warnings: WarningSink, bpath: str) -> Optional[Instance]:
    entry = mapping.get(key)
    if not isinstance(entry, dict):
        ec.add("PROSE_UNBOUND",
               "plan 角色 %r 没有 character_map 绑定：无法确定资产/站位/朝向" % key, bpath)
        return None
    ref = entry.get("asset_ref")
    if not isinstance(ref, str) or "@" not in ref:
        ec.add("BINDING_INVALID", "character_map[%r].asset_ref 必须是 'character/<name>@<ver>'" % key, bpath)
        return None
    asset_id, version = ref.rsplit("@", 1)
    asset = index.resolve(asset_id, version, "character", ec, bpath)
    if asset is None:
        return None
    check_descriptor("character", asset.descriptor, asset.descriptor_path, ec)
    desc = asset.descriptor
    iid = _instance_id_for(key, entry, asset.ref, ec, bpath)
    if iid is None:
        return None

    pos = entry.get("position") or {}
    x = pos.get("x")
    y = pos.get("y", scene.ground_y)
    if not isinstance(x, int) or not isinstance(y, int):
        ec.add("INSTANCE_POSITION_INVALID", "character_map[%r].position 必须是整数 {x,y}" % key, bpath)
        return None
    if y != scene.ground_y:
        ec.add("ACTOR_GROUND_MISMATCH",
               "角色 %r 的 y=%d 不在场景地面 %d 上" % (iid, y, scene.ground_y), bpath)
        return None
    if not (scene.walk_bounds["left"] <= x <= scene.walk_bounds["right"]):
        ec.add("ACTOR_OUT_OF_BOUNDS",
               "角色 %r 的 x=%d 超出 walk_bounds [%d,%d]"
               % (iid, x, scene.walk_bounds["left"], scene.walk_bounds["right"]), bpath)
        return None
    box = bbox_desc(desc, x, y)
    for obs in scene.obstacles:
        if obs.blocking and overlaps(box, rect_from_list(obs.rect)):
            ec.add("ACTOR_POSITION_BLOCKED",
                   "角色 %r 初始站位 x=%d 的包围盒与障碍物 %r 重叠" % (iid, x, obs.id), bpath)
            return None

    facing = entry.get("facing") or (desc.get("facing") or {}).get("default", "right")
    if not check_facing(desc, facing, bpath, ec):
        return None
    action_ids = [a.get("id") for a in desc.get("actions") or []]
    action = entry.get("action") or desc.get("default_action")
    if action not in action_ids:
        ec.add("ACTION_MISSING",
               "角色 %r 的初始动作 %r 不在描述符 actions %s 中" % (iid, action, action_ids), bpath)
        return None
    return Instance(id=iid, kind="actor", asset=asset, position=(x, y),
                    facing=facing, initial_action=action)


def _build_prop(key: str, mapping: Dict[str, Any], scene: Scene, index: AssetIndex,
                ec: ErrorCollector, warnings: WarningSink, bpath: str) -> Optional[Instance]:
    entry = mapping.get(key)
    if not isinstance(entry, dict):
        ec.add("PROSE_UNBOUND",
               "plan 道具 %r 没有 prop_map 绑定：无法确定资产/站位/初始状态" % key, bpath)
        return None
    ref = entry.get("asset_ref")
    if not isinstance(ref, str) or "@" not in ref:
        ec.add("BINDING_INVALID", "prop_map[%r].asset_ref 必须是 'prop/<name>@<ver>'" % key, bpath)
        return None
    asset_id, version = ref.rsplit("@", 1)
    asset = index.resolve(asset_id, version, "prop", ec, bpath)
    if asset is None:
        return None
    check_descriptor("prop", asset.descriptor, asset.descriptor_path, ec)
    desc = asset.descriptor
    iid = _instance_id_for(key, entry, asset.ref, ec, bpath)
    if iid is None:
        return None

    pos = entry.get("position") or {}
    x = pos.get("x")
    y = pos.get("y", scene.ground_y)
    if not isinstance(x, int) or not isinstance(y, int):
        ec.add("INSTANCE_POSITION_INVALID", "prop_map[%r].position 必须是整数 {x,y}" % key, bpath)
        return None
    if y != scene.ground_y:
        ec.add("PROP_GROUND_MISMATCH", "道具 %r 的 y=%d 不在场景地面 %d 上" % (iid, y, scene.ground_y), bpath)
        return None

    facing = entry.get("facing") or (desc.get("facing") or {}).get("default", "right")
    if not check_facing(desc, facing, bpath, ec):
        return None

    sids = prop_state_ids(desc)
    if not sids:
        ec.add("PROP_STATE_MISSING", "道具 %r 没有 states[]" % iid, bpath)
        return None
    raw_state = entry.get("state")
    if raw_state is None:
        initial = sids[0]
        warnings.add("PROSE_RESOLVED", "道具 %r 未声明 state，取 states[0].id=%r" % (iid, initial), bpath)
    else:
        initial = resolve_prop_state(desc, raw_state, bpath, ec, warnings)
    if initial is None:
        return None
    return Instance(id=iid, kind="prop", asset=asset, position=(x, y),
                    facing=facing, initial_state=initial)
