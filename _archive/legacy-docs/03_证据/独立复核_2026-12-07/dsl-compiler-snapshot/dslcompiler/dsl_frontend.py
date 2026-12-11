# -*- coding: utf-8 -*-
"""Director DSL v0.1 前端：DSL 文档 → Show。

顺序（每一步失败都会短路，避免二次错误淹没真实原因）：
    1. 读文件 / 合并 patch；
    2. 跑原 validator（资产引用必须存在于索引目录表）；
    3. 解析 project（320x180@30 硬约束）；
    4. 解析 scene：绑定场景资产 → 加载描述符 → 校验 DSL 场景与资产一致 → 建实例；
    5. 解析 timeline：镜头帧区间、cues、events（原样保留 when，未解算）。
"""

from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional, Tuple

from . import config
from .asset_index import AssetIndex, check_descriptor
from .dsl_validator_bridge import run_validator, split_message
from .errors import ErrorCollector, WarningSink
from .geometry import bbox_desc, overlaps, rect_from_list
from .jsonio import InputError, load_json, read_bytes, sha256_bytes
from .model import CameraCue, Event, Instance, Obstacle, Scene, Shot, Show

INSTANCE_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")

# DSL v0.1 的 prop.state.signal 只有 on/off（JSON Schema enum），
# 而描述符的 states[].id 是语义 id（button_l: idle/pressed）。
# 两者之间的桥是一张**封闭别名表**：不做自然语言推断，只做固定枚举到固定 id 的映射，
# 命中后写 PROSE_RESOLVED 警告留痕；表里没有的组合一律 STATE_UNMAPPED 拒编。
SIGNAL_STATE_ALIASES = {
    "off": ("off", "idle", "released", "inactive", "unpressed", "dark"),
    "on": ("on", "pressed", "active", "lit", "bright"),
}


# --------------------------------------------------------------------------
# 载入 + patch 合并
# --------------------------------------------------------------------------
def load_source(path: str, index: AssetIndex, ec: ErrorCollector,
                warnings: WarningSink) -> Tuple[Optional[Dict[str, Any]], str]:
    """返回 (待编译文档, 用于 provenance 的源文件路径)。patch 会先合并成 document。"""
    try:
        doc = load_json(path)
    except InputError as exc:
        ec.add(exc.code, exc.message, exc.path or path)
        return None, path

    if doc.get("kind") == "document":
        return doc, os.path.abspath(path)
    if doc.get("kind") != "patch":
        ec.add("DSL_INVALID", "kind 必须是 'document' 或 'patch'，当前 %r" % (doc.get("kind"),), path)
        return None, path

    base_ref = doc.get("base")
    if not isinstance(base_ref, str) or not base_ref:
        ec.add("DSL_INVALID", "patch 缺少 base 路径", path)
        return None, path
    candidates = [base_ref, os.path.join(os.path.dirname(os.path.abspath(path)), base_ref)]
    base_path = next((c for c in candidates if os.path.isfile(c)), None)
    if base_path is None:
        ec.add("PATCH_BASE_MISSING", "patch 的 base 文档找不到: %r" % base_ref, path)
        return None, path
    try:
        base_doc = load_json(base_path)
    except InputError as exc:
        ec.add(exc.code, exc.message, exc.path or base_path)
        return None, path
    if base_doc.get("kind") != "document":
        ec.add("PATCH_BASE_INVALID", "patch 的 base 必须是 kind=document 的文档", base_path)
        return None, path

    replace = doc.get("replace")
    if not isinstance(replace, dict):
        ec.add("DSL_INVALID", "patch.replace 必须是对象", path)
        return None, path
    extra = sorted(set(replace) - {"project", "scenes", "timeline"})
    if extra:
        ec.add("DSL_INVALID", "patch 只支持替换 project/scenes/timeline，多出 %s" % extra, path)

    merged: Dict[str, Any] = {
        "dsl": base_doc.get("dsl"),
        "schemaVersion": base_doc.get("schemaVersion"),
        "kind": "document",
        "project": replace.get("project", base_doc.get("project")),
        "scenes": _merge_by_id(base_doc.get("scenes") or [], replace.get("scenes") or []),
        "timeline": _merge_by_id(base_doc.get("timeline") or [], replace.get("timeline") or []),
    }
    warnings.add("PATCH_MERGED",
                 "已合并 patch：base=%s，替换 project=%s scenes=%d timeline=%d"
                 % (os.path.basename(base_path), "project" in replace,
                    len(replace.get("scenes") or []), len(replace.get("timeline") or [])),
                 os.path.abspath(path))
    return merged, os.path.abspath(path)


def _merge_by_id(base_items: List[Any], replace_items: List[Any]) -> List[Any]:
    """按 id 覆盖合并，保持 base 顺序，新的追加在后（与原 validator 的 _merge_scenes 一致）。"""
    merged: List[Any] = []
    index: Dict[str, int] = {}
    for item in base_items:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            index[item["id"]] = len(merged)
        merged.append(item)
    for item in replace_items:
        if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"] in index:
            merged[index[item["id"]]] = item
        else:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                index[item["id"]] = len(merged)
            merged.append(item)
    return merged


# --------------------------------------------------------------------------
# 场景资产绑定
# --------------------------------------------------------------------------
def resolve_scene_asset(dsl_scene_id: str, index: AssetIndex, scene_binds: Dict[str, str],
                        ec: ErrorCollector, path: str) -> Optional[Any]:
    """DSL v0.1 的 scene 没有资产字段，因此场景资产只能来自显式绑定或"同名唯一"约定。"""
    bound = scene_binds.get(dsl_scene_id)
    if bound:
        if "@" not in bound:
            ec.add("SCENE_ASSET_UNBOUND", "--scene-bind %s=%r 缺少 @版本" % (dsl_scene_id, bound), path)
            return None
        asset_id, version = bound.rsplit("@", 1)
        return index.resolve(asset_id, version, "scene", ec, path)

    hits = index.find_scene_asset_by_name(dsl_scene_id)
    if len(hits) == 1:
        asset_id, version = hits[0].rsplit("@", 1)
        return index.resolve(asset_id, version, "scene", ec, path)
    if not hits:
        ec.add("SCENE_ASSET_UNBOUND",
               "DSL 场景 %r 没有绑定场景资产：scene 对象没有资产字段，且索引里没有同名 scene/*" % dsl_scene_id,
               path, hint="传 --scene-bind %s=scene/<name>@<ver>，或把 DSL 场景 id 写成资产名。" % dsl_scene_id)
        return None
    ec.add("SCENE_ASSET_UNBOUND",
           "DSL 场景 %r 匹配到多个场景资产 %s，必须显式绑定" % (dsl_scene_id, hits), path,
           hint="传 --scene-bind %s=<ref>。" % dsl_scene_id)
    return None


# --------------------------------------------------------------------------
# 状态解析
# --------------------------------------------------------------------------
def prop_state_ids(desc: Dict[str, Any]) -> List[str]:
    states = (desc.get("prop") or {}).get("states") or []
    return [s.get("id") for s in states if isinstance(s, dict) and isinstance(s.get("id"), str)]


def resolve_prop_state(desc: Dict[str, Any], raw: Any, path: str,
                       ec: ErrorCollector, warnings: WarningSink) -> Optional[str]:
    sids = prop_state_ids(desc)
    if not sids:
        ec.add("PROP_STATE_MISSING", "道具 %r 没有可用状态" % desc.get("asset_id"), path)
        return None
    if not isinstance(raw, str) or not raw:
        ec.add("STATE_UNMAPPED", "道具状态值必须是非空字符串，当前 %r" % (raw,), path)
        return None
    if raw in sids:
        return raw
    for alias in SIGNAL_STATE_ALIASES.get(raw, ()):
        if alias in sids:
            warnings.add("PROSE_RESOLVED",
                         "道具状态 signal=%r → states[].id=%r（封闭别名表，非自然语言推断）"
                         % (raw, alias), path)
            return alias
    ec.add("STATE_UNMAPPED",
           "道具 %r 的 states 是 %s，没有 %r，别名表也无法映射" % (desc.get("asset_id"), sids, raw),
           path, hint="DSL v0.1 的 prop.state.signal 只有 on/off；若资产状态语义不同，需在别名表登记或改资产。")
    return None


def check_facing(desc: Dict[str, Any], facing: str, path: str, ec: ErrorCollector) -> bool:
    block = desc.get("facing") or {}
    supported = block.get("supported") or ["right", "left"]
    if facing not in supported:
        ec.add("FACING_UNSUPPORTED",
               "朝向 %r 不在描述符 facing.supported %s 中" % (facing, supported), path)
        return False
    if facing != block.get("default", "right") and not block.get("mirror"):
        ec.add("FACING_UNSUPPORTED",
               "资产 %r 声明 mirror=false，无法输出朝向 %r" % (desc.get("asset_id"), facing), path)
        return False
    return True


# --------------------------------------------------------------------------
# 资产预检（先于原 validator：资产是否存在决定后续一切）
# --------------------------------------------------------------------------
def preflight_assets(doc: Dict[str, Any], index: AssetIndex, scene_binds: Dict[str, str],
                     ec: ErrorCollector) -> None:
    """只做"引用 → 描述符"的解析，把资产级错误码提前到结构校验之前。

    结构不合法时（scenes 不是数组等）静默跳过，交给原 validator 报。
    """
    scenes = doc.get("scenes")
    if not isinstance(scenes, list):
        return
    for i, raw in enumerate(scenes):
        if not isinstance(raw, dict):
            continue
        sid = raw.get("id")
        sp = "$.scenes[%d]" % i
        if isinstance(sid, str) and sid and sid not in ("—", "——"):
            resolve_scene_asset(sid, index, scene_binds, ec, sp)
        for j, actor in enumerate(raw.get("actors") or []):
            if not isinstance(actor, dict):
                continue
            index.resolve(actor.get("assetId"), actor.get("assetVersion"), "character",
                          ec, "%s.actors[%d]" % (sp, j))
        for j, prop in enumerate(raw.get("props") or []):
            if not isinstance(prop, dict):
                continue
            index.resolve(prop.get("assetId"), prop.get("assetVersion"), "prop",
                          ec, "%s.props[%d]" % (sp, j))


# --------------------------------------------------------------------------
# 主构建
# --------------------------------------------------------------------------
def build_show(doc: Dict[str, Any], doc_path: str, index: AssetIndex,
               scene_binds: Dict[str, str], validator_path: str,
               ec: ErrorCollector, warnings: WarningSink) -> Optional[Show]:
    # --- 0. 资产预检 ---
    preflight_assets(doc, index, scene_binds, ec)
    if len(ec):
        return None

    # --- 1. 原 validator（结构 + 资产引用存在性） ---
    raw_errors, raw_warnings = run_validator(doc, doc_path, index.dsl_catalog, validator_path, ec)
    for raw in raw_errors:
        loc, msg = split_message(raw)
        ec.add("DSL_INVALID", msg, "%s%s" % (doc_path, ("::" + loc) if loc else ""))
    if raw_errors:
        return None

    # --- 2. project ---
    project = doc.get("project") or {}
    project_id = project.get("id")
    title = project.get("title")
    fps = project.get("fps")
    width = project.get("width")
    height = project.get("height")
    if fps != config.FPS:
        ec.add("FPS_MISMATCH", "project.fps=%r，production-ir/1 固定 %d" % (fps, config.FPS), "$.project.fps")
    if (width, height) != config.CANVAS:
        ec.add("STAGE_MISMATCH",
               "project 画布 %rx%r，production-ir/1 固定 %dx%d"
               % (width, height, config.CANVAS[0], config.CANVAS[1]), "$.project")

    # --- 3. scenes ---
    scenes: List[Scene] = []
    scene_by_id: Dict[str, Scene] = {}
    for i, raw_scene in enumerate(doc.get("scenes") or []):
        spath = "$.scenes[%d]" % i
        sid = raw_scene.get("id")
        if not isinstance(sid, str) or not sid:
            ec.add("DSL_INVALID", "场景缺少 id", spath)
            continue
        if sid in scene_by_id:
            ec.add("DUPLICATE_SCENE", "场景 id %r 重复" % sid, spath)
            continue
        scene = _build_scene(raw_scene, spath, index, scene_binds, ec, warnings)
        if scene is not None:
            scenes.append(scene)
            scene_by_id[sid] = scene
    if not scenes:
        ec.add("DSL_INVALID", "至少需要一个可编译的场景", "$.scenes")
        return None

    # --- 4. timeline ---
    shots: List[Shot] = []
    cursor = 0
    raw_shots = doc.get("timeline") or []
    for i, raw_shot in enumerate(raw_shots):
        tp = "$.timeline[%d]" % i
        # 占位镜头（尚未写）不参与编译：DSL §4.2 允许一个待写占位镜头留在末尾。
        if raw_shot.get("sceneId") == "——" or raw_shot.get("sceneId") == "—":
            if i != len(raw_shots) - 1:
                ec.add("DSL_INVALID", "占位镜头只能出现在 timeline 末尾", tp)
            else:
                warnings.add("PROSE_RESOLVED", "跳过末尾占位镜头 %r（未写）" % raw_shot.get("id"), tp)
            continue
        shot = _build_shot(raw_shot, tp, cursor, scene_by_id, ec)
        if shot is None:
            continue
        if shot.start != cursor:
            ec.add("TIMELINE_GAP",
                   "镜头 %r 起始帧 %d 与上一镜头结束帧 %d 不连续" % (shot.id, shot.start, cursor), tp)
        shots.append(shot)
        cursor = shot.end
    if not shots:
        ec.add("DSL_INVALID", "timeline 没有任何可编译镜头", "$.timeline")
        return None

    frame_count = shots[-1].end
    show = Show(
        project_id=project_id,
        title=title,
        fps=int(fps) if isinstance(fps, int) else config.FPS,
        width=int(width) if isinstance(width, int) else config.CANVAS[0],
        height=int(height) if isinstance(height, int) else config.CANVAS[1],
        frame_count=frame_count,
        source_kind="dsl-0.1",
        source_path=os.path.abspath(doc_path),
        source_sha256=sha256_bytes(read_bytes(doc_path)),
        scenes=scenes,
        shots=shots,
    )
    show.notes["scene_assets"] = {sc.id: sc.asset.ref for sc in scenes}
    show.notes["validator_warnings"] = raw_warnings
    return show


def _build_scene(raw: Dict[str, Any], spath: str, index: AssetIndex,
                 scene_binds: Dict[str, str], ec: ErrorCollector,
                 warnings: WarningSink) -> Optional[Scene]:
    sid = raw["id"]
    asset = resolve_scene_asset(sid, index, scene_binds, ec, spath)
    if asset is None:
        return None
    check_descriptor("scene", asset.descriptor, asset.descriptor_path, ec)
    desc = asset.descriptor
    scene_block = desc.get("scene") or {}
    stage = scene_block.get("stage") or {}

    ground = raw.get("groundY")
    scene_ok = True
    if ground is not None and ground != scene_block.get("ground_y"):
        ec.add("GROUND_MISMATCH",
               "DSL groundY=%r 与场景资产 %r 的 ground_y=%r 不一致（改 DSL，或改绑场景）"
               % (ground, asset.ref, scene_block.get("ground_y")), spath + ".groundY")
        scene_ok = False

    dsl_w, dsl_h = raw.get("width"), raw.get("height")
    if dsl_w is not None and dsl_w != stage.get("width"):
        ec.add("STAGE_MISMATCH",
               "DSL 画布宽 %r 与场景资产 %r 不一致" % (dsl_w, stage.get("width")), spath + ".width")
        scene_ok = False
    if dsl_h is not None and dsl_h != stage.get("height"):
        ec.add("STAGE_MISMATCH",
               "DSL 画布高 %r 与场景资产 %r 不一致" % (dsl_h, stage.get("height")), spath + ".height")
        scene_ok = False

    wb = raw.get("bounds")
    dwb = scene_block.get("walk_bounds") or {}
    if wb is not None and (wb.get("left"), wb.get("right")) != (dwb.get("left"), dwb.get("right")):
        ec.add("WALK_BOUNDS_MISMATCH",
               "DSL bounds=%r 与场景资产 walk_bounds=%r 不一致（可行走区间必须来自资产）"
               % (wb, dwb), spath + ".bounds")
        scene_ok = False

    dsl_obs = raw.get("obstacles")
    asset_obs = scene_block.get("obstacles") or []
    if dsl_obs is not None:
        dsl_map = {o.get("id"): o for o in dsl_obs if isinstance(o, dict)}
        asset_map = {o.get("id"): o for o in asset_obs if isinstance(o, dict)}
        if set(dsl_map) != set(asset_map):
            ec.add("OBSTACLE_MISMATCH",
                   "DSL 障碍物 id %s 与场景资产 %s 不一致"
                   % (sorted(dsl_map), sorted(asset_map)), spath + ".obstacles")
            scene_ok = False
        else:
            for oid in sorted(asset_map):
                a = dsl_map[oid]
                b = asset_map[oid]
                if rect_from_list(a.get("rect") or [0, 0, 0, 0]) != rect_from_list(b.get("rect") or [0, 0, 0, 0]) \
                        or bool(a.get("blocking")) != bool(b.get("blocking")):
                    ec.add("OBSTACLE_MISMATCH",
                           "障碍物 %r 的 rect/blocking 与场景资产不一致（DSL %r vs 资产 %r）"
                           % (oid, a.get("rect"), b.get("rect")), spath + ".obstacles")
                    scene_ok = False

    backdrop = raw.get("backdrop")
    asset_backdrop = (scene_block.get("backdrop") or {}).get("color")
    if asset_backdrop and backdrop and str(backdrop).lower() != str(asset_backdrop).lower():
        ec.add("BACKDROP_MISMATCH",
               "DSL backdrop=%r 与场景资产底色 %r 不一致" % (backdrop, asset_backdrop),
               spath + ".backdrop", hint="DSL backdrop 只是标注；不一致说明可能绑错了场景。")
        scene_ok = False
    final_backdrop = asset_backdrop or backdrop or "#000000"

    obstacles = [Obstacle(id=o.get("id"), rect=list(o.get("rect") or []),
                          blocking=bool(o.get("blocking")))
                 for o in asset_obs]
    scene = Scene(
        id=sid, name=raw.get("name") or sid, asset=asset,
        ground_y=int(scene_block.get("ground_y", 139)),
        stage=(int(stage.get("width", 320)), int(stage.get("height", 180))),
        walk_bounds={"left": int(dwb.get("left", 0)), "right": int(dwb.get("right", 319))},
        obstacles=obstacles, backdrop=str(final_backdrop), source_ref=sid,
    )
    if not scene_ok:
        return None

    # --- 实例 ---
    seen_ids: Dict[str, str] = {}
    for i, raw_actor in enumerate(raw.get("actors") or []):
        ap = "%s.actors[%d]" % (spath, i)
        inst = _build_actor(raw_actor, ap, scene, index, ec, warnings)
        if inst is None:
            continue
        if inst.id in seen_ids:
            ec.add("DUPLICATE_INSTANCE", "实例 id %r 在同一场景重复" % inst.id, ap)
            continue
        seen_ids[inst.id] = "actor"
        scene.actors.append(inst)

    for i, raw_prop in enumerate(raw.get("props") or []):
        pp = "%s.props[%d]" % (spath, i)
        inst = _build_prop(raw_prop, pp, scene, index, ec, warnings)
        if inst is None:
            continue
        if inst.id in seen_ids:
            ec.add("DUPLICATE_INSTANCE", "实例 id %r 在同一场景重复" % inst.id, pp)
            continue
        seen_ids[inst.id] = "prop"
        scene.props.append(inst)

    return scene


def _instance_id(raw: Dict[str, Any], path: str, ec: ErrorCollector) -> Optional[str]:
    iid = raw.get("id")
    if not isinstance(iid, str) or not iid:
        ec.add("INSTANCE_ID_INVALID", "实例缺少 id", path)
        return None
    if not INSTANCE_ID_RE.match(iid):
        ec.add("INSTANCE_ID_INVALID",
               "实例 id %r 必须是 [A-Za-z][A-Za-z0-9_]*" % iid, path)
        return None
    return iid


def _build_actor(raw: Dict[str, Any], path: str, scene: Scene, index: AssetIndex,
                 ec: ErrorCollector, warnings: WarningSink) -> Optional[Instance]:
    iid = _instance_id(raw, path, ec)
    if iid is None:
        return None
    asset = index.resolve(raw.get("assetId"), raw.get("assetVersion"), "character", ec, path)
    if asset is None:
        return None
    check_descriptor("character", asset.descriptor, asset.descriptor_path, ec)
    desc = asset.descriptor

    pos = raw.get("position") or {}
    x, y = pos.get("x"), pos.get("y")
    if not isinstance(x, int) or not isinstance(y, int):
        ec.add("INSTANCE_POSITION_INVALID", "角色 position 必须是整数 {x,y}", path + ".position")
        return None
    if y != scene.ground_y:
        ec.add("ACTOR_GROUND_MISMATCH",
               "角色 %r 的 y=%d 不在场景地面 ground_y=%d 上" % (iid, y, scene.ground_y),
               path + ".position.y")
        return None
    if not (scene.walk_bounds["left"] <= x <= scene.walk_bounds["right"]):
        ec.add("ACTOR_OUT_OF_BOUNDS",
               "角色 %r 的 x=%d 超出 walk_bounds [%d,%d]"
               % (iid, x, scene.walk_bounds["left"], scene.walk_bounds["right"]),
               path + ".position.x")
        return None
    box = bbox_desc(desc, x, y)
    for obs in scene.obstacles:
        if obs.blocking and overlaps(box, rect_from_list(obs.rect)):
            ec.add("ACTOR_POSITION_BLOCKED",
                   "角色 %r 初始站位 x=%d 的包围盒 [%d,%d,%d,%d] 与障碍物 %r %r 重叠"
                   % (iid, x, box[0], box[1], box[2], box[3], obs.id, obs.rect), path + ".position")
            break

    facing = raw.get("facing") or (desc.get("facing") or {}).get("default", "right")
    if not check_facing(desc, facing, path + ".facing", ec):
        return None

    state = raw.get("state") or {}
    action_ids = [a.get("id") for a in desc.get("actions") or []]
    action = state.get("action") or desc.get("default_action")
    if action not in action_ids:
        ec.add("ACTION_MISSING",
               "角色 %r 的初始动作 %r 不在描述符 actions %s 中" % (iid, action, action_ids),
               path + ".state.action", hint="动作只能来自 descriptor.actions，不得沿用 registry 主图集的名字。")
        return None
    extra = sorted(set(state) - {"action", "facing"})
    if extra:
        ec.add("STATE_FIELD_UNSUPPORTED", "角色 state 不支持字段 %s" % extra, path + ".state")
    if "facing" in state and state["facing"] != facing:
        ec.add("FACING_CONFLICT", "state.facing 与 actor.facing 冲突", path)

    return Instance(id=iid, kind="actor", asset=asset, position=(x, y), facing=facing,
                    initial_action=action)


def _build_prop(raw: Dict[str, Any], path: str, scene: Scene, index: AssetIndex,
                ec: ErrorCollector, warnings: WarningSink) -> Optional[Instance]:
    iid = _instance_id(raw, path, ec)
    if iid is None:
        return None
    asset = index.resolve(raw.get("assetId"), raw.get("assetVersion"), "prop", ec, path)
    if asset is None:
        return None
    check_descriptor("prop", asset.descriptor, asset.descriptor_path, ec)
    desc = asset.descriptor

    pos = raw.get("position") or {}
    x, y = pos.get("x"), pos.get("y")
    if not isinstance(x, int) or not isinstance(y, int):
        ec.add("INSTANCE_POSITION_INVALID", "道具 position 必须是整数 {x,y}", path + ".position")
        return None
    if y != scene.ground_y:
        ec.add("PROP_GROUND_MISMATCH",
               "道具 %r 的 y=%d 不在场景地面 ground_y=%d 上" % (iid, y, scene.ground_y),
               path + ".position.y")
        return None
    if not (0 <= x <= config.CANVAS[0]):
        ec.add("INSTANCE_POSITION_INVALID", "道具 %r 的 x=%d 超出画布" % (iid, x), path + ".position.x")
        return None

    facing = raw.get("facing") or (desc.get("facing") or {}).get("default", "right")
    if not check_facing(desc, facing, path + ".facing", ec):
        return None

    state = raw.get("state") or {}
    raw_state = state.get("signal")
    if raw_state is None:
        sids = prop_state_ids(desc)
        if not sids:
            ec.add("PROP_STATE_MISSING", "道具 %r 没有 states[]，无法确定 initial_state" % iid, path)
            return None
        initial = sids[0]
        warnings.add("PROSE_RESOLVED",
                     "道具 %r 未声明 state.signal，取描述符 states[0].id=%r" % (iid, initial), path)
    else:
        initial = resolve_prop_state(desc, raw_state, path + ".state.signal", ec, warnings)
    if initial is None:
        return None
    extra = sorted(set(state) - {"signal", "color"})
    if extra:
        ec.add("STATE_FIELD_UNSUPPORTED", "道具 state 不支持字段 %s" % extra, path + ".state")
    if state.get("color") is not None:
        ec.add("STATE_FIELD_UNSUPPORTED",
               "道具 state.color 不允许：颜色必须来自描述符 states[].tint（C-07 禁止逐镜覆盖未声明字段）",
               path + ".state.color")

    return Instance(id=iid, kind="prop", asset=asset, position=(x, y), facing=facing,
                    initial_state=initial)


def _build_shot(raw: Dict[str, Any], path: str, cursor: int,
                scene_by_id: Dict[str, Scene], ec: ErrorCollector) -> Optional[Shot]:
    sid = raw.get("id")
    scene_id = raw.get("scene")
    if scene_id not in scene_by_id:
        ec.add("SHOT_SCENE_MISSING", "镜头 %r 的 scene=%r 不存在" % (sid, scene_id), path + ".scene")
        return None
    start, end = raw.get("start"), raw.get("end")
    if not isinstance(start, int) or not isinstance(end, int) or end <= start:
        ec.add("TIMELINE_OUT_OF_BOUNDS", "镜头 %r 的 start/end 非法: %r..%r" % (sid, start, end),
               path + ".start")
        return None

    shot = Shot(id=sid, scene_id=scene_id, start=start, end=end,
                intent=raw.get("intent"))

    for i, raw_cue in enumerate(raw.get("camera") or []):
        cp = "%s.camera[%d]" % (path, i)
        cue = _build_cue(raw_cue, cp, ec)
        if cue is not None:
            shot.cues.append(cue)
    for i, raw_ev in enumerate(raw.get("events") or []):
        ep = "%s.events[%d]" % (path, i)
        ev = _build_event(raw_ev, ep, i, ec)
        if ev is not None:
            shot.events.append(ev)
    return shot


def _build_cue(raw: Dict[str, Any], path: str, ec: ErrorCollector) -> Optional[CameraCue]:
    cid = raw.get("id")
    start, duration = raw.get("start"), raw.get("duration")
    mode = raw.get("action")
    if mode not in ("fixed", "pan", "follow", "close_up"):
        ec.add("CAMERA_UNSUPPORTED", "镜头 cue %r 的 action=%r 不受支持" % (cid, mode), path)
        return None
    if not isinstance(start, int) or not isinstance(duration, int) or duration < 1:
        ec.add("CAMERA_INVALID", "镜头 cue %r 的 start/duration 非法" % cid, path)
        return None

    def point(value: Any, where: str) -> Optional[Tuple[int, int]]:
        if not isinstance(value, dict) or not isinstance(value.get("x"), int) \
                or not isinstance(value.get("y"), int):
            ec.add("CAMERA_INVALID", "镜头 cue %r 的 %s 必须是整数 {x,y}" % (cid, where), path)
            return None
        return (value["x"], value["y"])

    cue = CameraCue(id=cid, start=start, duration=duration, mode=mode)
    zoom = raw.get("zoom", 1)
    cue.zoom = zoom if isinstance(zoom, (int, float)) and zoom > 0 else 1
    if mode == "fixed":
        cue.position = point(raw.get("position"), "position")
    elif mode == "pan":
        cue.pfrom = point(raw.get("from"), "from")
        cue.pto = point(raw.get("to"), "to")
    elif mode == "follow":
        cue.target = raw.get("target")
        off = raw.get("offset") or {"x": 0, "y": 0}
        cue.offset = point(off, "offset")
        clamp_block = raw.get("clamp")
        if isinstance(clamp_block, dict):
            clamp: Dict[str, List[int]] = {}
            for axis in ("x", "y"):
                pair = clamp_block.get(axis)
                if isinstance(pair, list) and len(pair) == 2 and all(isinstance(v, (int, float)) for v in pair):
                    lo, hi = int(pair[0]), int(pair[1])
                    if lo > hi:
                        ec.add("CAMERA_INVALID",
                               "镜头 cue %r 的 clamp.%s 下限大于上限 %r" % (cid, axis, pair), path)
                    clamp[axis] = [lo, hi]
            if clamp:
                cue.clamp = clamp
    elif mode == "close_up":
        cue.position = point(raw.get("position"), "position")
    return cue


def _build_event(raw: Dict[str, Any], path: str, index: int, ec: ErrorCollector,
                 prefix: str = "dsl:") -> Optional[Event]:
    eid = raw.get("id")
    kind = raw.get("type")
    subject = raw.get("subject")
    start, duration = raw.get("start"), raw.get("duration")
    if kind not in ("move", "interact", "set_state"):
        ec.add("EVENT_UNSUPPORTED", "事件 %r 的 type=%r 不受支持" % (eid, kind), path)
        return None
    if not isinstance(subject, str) or not subject:
        ec.add("SUBJECT_MISSING", "事件 %r 缺少 subject" % eid, path)
        return None
    if not isinstance(start, int) or start < 0:
        ec.add("TIMELINE_OUT_OF_BOUNDS", "事件 %r 的 start 非法" % eid, path)
        return None
    if not isinstance(duration, int) or duration < 0:
        ec.add("TIMELINE_OUT_OF_BOUNDS", "事件 %r 的 duration 非法" % eid, path)
        return None

    when = raw.get("when") or {}
    after = when.get("after") or []
    if isinstance(after, str):
        after = [after]
    if not isinstance(after, list) or any(not isinstance(x, str) for x in after):
        ec.add("WHEN_INVALID", "事件 %r 的 when.after 必须是字符串或字符串数组" % eid, path)
        after = []
    when_state = when.get("state")
    if when_state is not None:
        if not (isinstance(when_state, dict) and isinstance(when_state.get("subject"), str)
                and isinstance(when_state.get("field"), str)):
            ec.add("WHEN_INVALID", "事件 %r 的 when.state 必须含 subject/field/equals" % eid, path)
            when_state = None

    ref = path.lstrip("$.")
    ev = Event(id=eid, kind=kind, subject=subject, start=start, duration=duration,
               index=index, raw_start=start, when_after=list(after),
               when_state=when_state, source_ref=(prefix + ref) if prefix else ref)

    if kind == "move":
        to = raw.get("to") or {}
        if not isinstance(to.get("x"), int) or not isinstance(to.get("y"), int):
            ec.add("EVENT_INVALID", "move %r 的 to 必须是整数 {x,y}" % eid, path)
            return None
        if duration < 1:
            ec.add("EVENT_INVALID", "move %r 的 duration 必须 >=1" % eid, path)
            return None
        ev.to = (to["x"], to["y"])
        ev.facing = raw.get("facing")
    elif kind == "interact":
        if duration < 1:
            ec.add("EVENT_INVALID", "interact %r 的 duration 必须 >=1" % eid, path)
            return None
        ev.target = raw.get("target")
        ev.point = raw.get("point")
        ev.itype = raw.get("kind")
        ev.pose = raw.get("pose")
        if not isinstance(ev.target, str) or not ev.target:
            ec.add("SUBJECT_MISSING", "interact %r 缺少 target" % eid, path)
            return None
        if ev.itype not in ("press", "pull"):
            ec.add("INTERACTION_UNSUPPORTED",
                   "interact %r 的 kind=%r 不受支持（v0.1 只支持 press/pull）" % (eid, ev.itype), path)
            return None
    else:
        state = raw.get("state")
        if not isinstance(state, dict) or not state:
            ec.add("EVENT_INVALID", "set_state %r 缺少 state 对象" % eid, path)
            return None
        if duration != 0:
            ec.add("EVENT_INVALID", "set_state %r 的 duration 必须为 0" % eid, path)
            return None
        ev.state = state
    return ev
