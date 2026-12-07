# -*- coding: utf-8 -*-
"""IR 发射层：Show + Resolution → production-ir/1 文档。

只做"装箱"：不在这里做任何语义判断，也不在这里算帧。
字段顺序固定（见 _shot / _event），保证同一输入两次编译字节一致。
"""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Sequence

from . import config
from .asset_index import KIND_ORDER
from .model import CameraCue, Event, Instance, Scene, Show
from .resolve import Resolution


def _point(pt: Sequence[int]) -> Dict[str, int]:
    return {"x": int(pt[0]), "y": int(pt[1])}


def _asset_sort_key(asset: Any) -> tuple:
    try:
        order = KIND_ORDER.index(asset.kind)
    except ValueError:
        order = len(KIND_ORDER)
    return (order, asset.ref)


def build_ir(show: Show, resolution: Resolution, warnings: List[Dict[str, Any]],
             godot_binary: str, godot_project: str, render_root: str) -> Dict[str, Any]:
    assets = _collect_assets(show)
    doc: Dict[str, Any] = {}
    doc["ir"] = config.IR_SCHEMA_ID
    doc["ir_version"] = 1
    doc["project"] = {
        "id": show.project_id,
        "title": show.title,
        "fps": show.fps,
        "canvas": {"width": show.width, "height": show.height},
        "frame_count": show.frame_count,
        "duration_ms": int(round(show.frame_count * 1000.0 / show.fps)),
    }
    doc["provenance"] = {
        "source_kind": show.source_kind,
        "source": {"path": show.source_path, "sha256": show.source_sha256},
        "compiler": {"name": config.COMPILER_NAME, "version": config.COMPILER_VERSION},
        "warnings": warnings,
    }
    doc["assets"] = [_asset_use(a) for a in assets]
    doc["scenes"] = [_scene(sc) for sc in show.scenes]
    doc["shots"] = [_shot(shot, resolution) for shot in show.shots]
    doc["timeline"] = {
        "shot_order": [shot.id for shot in show.shots],
        "total_frames": show.frame_count,
    }
    doc["sync"] = resolution.sync
    doc["render"] = {
        "renderer": "godot-2d",
        "engine": {
            "name": "godot",
            "version": "4.7.2",
            "binary": godot_binary,
            "project_path": godot_project,
        },
        "spec": {
            "width": show.width,
            "height": show.height,
            "fps": show.fps,
            "frame_range": {"start": 0, "end": show.frame_count},
            "pixel_format": "RGBA8",
            "texture_filter": "nearest",
            "scale_mode": "integer",
        },
        "output": {
            "root": render_root,
            "format": "png",
            "pattern": "frame%08d.png",
        },
        "determinism": {"double_run": True, "compare": "sha256"},
        "quality_profile": "quality-profile-pixel-animation-v1",
    }
    return doc


def _collect_assets(show: Show) -> List[Any]:
    seen: Dict[str, Any] = {}
    for scene in show.scenes:
        seen[scene.asset.ref] = scene.asset
        for inst in scene.instances():
            seen[inst.asset.ref] = inst.asset
    return sorted(seen.values(), key=_asset_sort_key)


def _asset_use(asset: Any) -> Dict[str, Any]:
    use: Dict[str, Any] = {
        "ref": asset.ref,
        "kind": asset.kind,
        "version": asset.version,
        "descriptor": {"path": asset.descriptor_path, "sha256": asset.descriptor_sha256},
    }
    # prop/scene 没有 actions[].clip，交付图集由 asset-index/1 登记。
    # production-ir/1 的 assets[].clip 是 Godot 执行器读取位图的唯一入口。
    if asset.kind in ("prop", "scene"):
        row = asset.index_row or {}
        use["clip"] = {
            "sheet_png": str(row.get("sheet_png", "")),
            "sheet_json": str(row.get("sheet_json", "")),
        }
    return use


def _scene(scene: Scene) -> Dict[str, Any]:
    return {
        "id": scene.id,
        "stage": {"width": scene.stage[0], "height": scene.stage[1]},
        "ground_y": scene.ground_y,
        "walk_bounds": {"left": scene.walk_bounds["left"], "right": scene.walk_bounds["right"]},
        "obstacles": [
            {"id": o.id, "rect": [int(v) for v in o.rect], "blocking": bool(o.blocking)}
            for o in scene.obstacles
        ],
        "backdrop": {"color": scene.backdrop, "asset_ref": scene.asset.ref},
        "actors": [_actor(i) for i in scene.actors],
        "props": [_prop(i) for i in scene.props],
    }


def _actor(inst: Instance) -> Dict[str, Any]:
    foot = (inst.descriptor.get("foot_anchor") or [0, 0])
    return {
        "id": inst.id,
        "asset_ref": inst.asset.ref,
        "position": {"x": inst.position[0], "y": inst.position[1]},
        "facing": inst.facing,
        "initial_action": inst.initial_action,
        "z_index": 1,  # 角色必须在道具之上，接触帧手部像素才不会被按钮遮住
        "foot_anchor": {"x": int(foot[0]), "y": int(foot[1])},
    }


def _prop(inst: Instance) -> Dict[str, Any]:
    return {
        "id": inst.id,
        "asset_ref": inst.asset.ref,
        "position": {"x": inst.position[0], "y": inst.position[1]},
        "facing": inst.facing,
        "initial_state": inst.initial_state,
        "z_index": 0,
    }


def _shot(shot: Any, resolution: Resolution) -> Dict[str, Any]:
    out: Dict[str, Any] = {
        "id": shot.id,
        "scene_id": shot.scene_id,
        "start_frame": shot.start,
        "end_frame": shot.end,
    }
    if shot.intent:
        out["intent"] = shot.intent
    out["camera"] = {"cues": [_cue(c) for c in shot.cues]}
    out["events"] = [_event(ev) for ev in shot.events]
    out["tracks"] = resolution.tracks.get(shot.id, [])
    return out


def _cue(cue: CameraCue) -> Dict[str, Any]:
    out: Dict[str, Any] = {
        "id": cue.id,
        "start_frame": cue.start,
        "duration_frames": cue.duration,
        "mode": cue.mode,
    }
    if cue.mode == "fixed":
        out["position"] = _point(cue.position)          # type: ignore[arg-type]
    elif cue.mode == "pan":
        out["from"] = _point(cue.pfrom)                 # type: ignore[arg-type]
        out["to"] = _point(cue.pto)                     # type: ignore[arg-type]
    elif cue.mode == "follow":
        out["target"] = cue.target
        if cue.offset is not None:
            out["offset"] = _point(cue.offset)
        if cue.clamp:
            out["clamp"] = {k: [int(v[0]), int(v[1])] for k, v in sorted(cue.clamp.items())}
    elif cue.mode == "close_up":
        out["position"] = _point(cue.position)          # type: ignore[arg-type]
    out["zoom"] = cue.zoom
    return out


def _event(ev: Event) -> Dict[str, Any]:
    out: Dict[str, Any] = {
        "id": ev.id,
        "kind": ev.kind,
        "subject": ev.subject,
        "start_frame": ev.start,
        "duration_frames": ev.duration,
        "end_frame": ev.start + ev.duration,
        "source_ref": ev.source_ref,
    }
    if ev.kind == "move":
        out["from"] = _point(ev.from_pt)                # type: ignore[arg-type]
        out["to"] = _point(ev.to)                       # type: ignore[arg-type]
        if ev.facing:
            out["facing"] = ev.facing
    elif ev.kind == "interact":
        out["interact"] = {
            "prop": ev.target,
            "point": ev.point,
            "action_id": ev.action_id,
            "contact_frame": ev.contact,
            "stand_x": ev.stand_x,
            "point_world": _point(ev.point_world),      # type: ignore[arg-type]
        }
    elif ev.kind == "set_state":
        fields = [{"field": k, "value": v} for k, v in (ev.state or {}).items()]
        out["state"] = {"fields": fields}
    return out
