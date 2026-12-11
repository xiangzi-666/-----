# -*- coding: utf-8 -*-
"""资产索引（asset-index/1）与 asset-descriptor/1 的加载、解析与校验。

本模块只读：
    - 不写素材服务、不写 catalog、不投影索引（投影由 contracts/tools/project_catalog.py 负责）。

三件事：
    1. `AssetIndex.load()` 读入 asset-index/1（含 dsl_catalog 扁平表，可直接喂给原 validator）；
    2. `AssetIndex.resolve()` 把一个 DSL 引用 `assetId + assetVersion` 变成
       (ref, 描述符文档, 描述符路径, sha256)，并把所有"资产不存在/版本非法/无描述符/未审批"
       变成稳定错误码；
    3. `check_character_descriptor` / `check_prop_descriptor` / `check_scene_descriptor`
       只校验编译器真正依赖的字段（动作表、接触点、交互点、场景布局），
       契约层完整校验交给 contracts/tools/validate_contracts.py（见 contract_check.py）。
"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from .errors import ErrorCollector
from .jsonio import load_json, sha256_file

ASSET_ID_RE = re.compile(r"^(character|prop|scene|action|effect|expression)/([A-Za-z0-9_]+)$")
VERSION_RE = re.compile(r"^[1-9][0-9]*$")
SEMVER_RE = re.compile(r"^[0-9]+\.[0-9]+(\.[0-9]+)?$")

DSL_TABLES = ("actor", "prop", "scene", "action", "effect", "expression")
KIND_ORDER = ("character", "prop", "action", "effect", "expression", "scene")


@dataclass
class ResolvedAsset:
    ref: str
    asset_id: str
    kind: str
    version: int
    descriptor: Dict[str, Any]
    descriptor_path: str
    descriptor_sha256: str
    index_row: Dict[str, Any]


class AssetIndex:
    """asset-index/1 的只读视图。"""

    def __init__(self, path: str, doc: Dict[str, Any]):
        self.path = os.path.abspath(path)
        self.doc = doc
        self.assets: Dict[str, Dict[str, Any]] = dict(doc.get("assets") or {})
        self.counts: Dict[str, Any] = dict(doc.get("counts") or {})
        self.dsl_catalog: Dict[str, Dict[str, str]] = {
            table: dict(doc.get(table) or {}) for table in DSL_TABLES
        }
        self._by_asset_id: Dict[str, List[Dict[str, Any]]] = {}
        for ref, row in self.assets.items():
            asset_id = row.get("asset_id")
            if isinstance(asset_id, str):
                self._by_asset_id.setdefault(asset_id, []).append(row)
        self._descriptor_cache: Dict[str, Tuple[Dict[str, Any], str]] = {}

    # ---------------- 载入 ----------------

    @classmethod
    def load(cls, path: str, ec: ErrorCollector) -> "AssetIndex":
        if not os.path.isfile(path):
            ec.add("INDEX_MISSING", "资产索引文件不存在: %s" % path, path,
                   hint="用 contracts/tools/project_catalog.py 生成 asset-index/1；"
                        "或执行 `python -m dslcompiler index --catalog ... --descriptor-dir ... --out ...`")
            return cls(path, {})
        doc = load_json(path)
        schema = doc.get("schema")
        if schema != "asset-index/1":
            ec.add("INDEX_INVALID", "资产索引 schema=%r，期望 'asset-index/1'" % (schema,), path,
                   hint="旧版 catalog（godot-asset-catalog/1）不能直接当索引；先投影一次。")
            return cls(path, {})
        if not isinstance(doc.get("assets"), dict):
            ec.add("INDEX_INVALID", "资产索引缺少 assets 对象", path)
        return cls(path, doc)

    # ---------------- 查询 ----------------

    def pending_refs(self) -> List[str]:
        return sorted(self._by_asset_id_flat().keys() - self.assets.keys())

    def _by_asset_id_flat(self) -> Dict[str, Dict[str, Any]]:
        flat: Dict[str, Dict[str, Any]] = {}
        for asset_id, rows in self._by_asset_id.items():
            for row in rows:
                flat[row.get("ref", asset_id)] = row
        return flat

    def find(self, ref: str) -> Optional[Dict[str, Any]]:
        return self.assets.get(ref)

    def find_scene_asset_by_name(self, name: str) -> List[str]:
        """按资产名精确匹配 scene/*；不做模糊匹配、不做别名。"""
        hits = []
        for ref, row in self.assets.items():
            if row.get("kind") != "scene":
                continue
            asset_id = row.get("asset_id", "")
            m = ASSET_ID_RE.match(asset_id)
            if m and m.group(2) == name:
                hits.append(ref)
        return sorted(hits)

    def descriptor_usage(self) -> Dict[str, Any]:
        """索引自身的健康度摘要（只用于 CLI 输出，不进 IR）。"""
        return {
            "index": self.path,
            "counts": self.counts,
            "pending": sorted(
                row.get("ref") for row in self.assets.values() if row.get("descriptor_missing")
            ),
        }

    # ---------------- 解析 ----------------

    def resolve(self, asset_id: Any, version_raw: Any, expect_kind: str,
                ec: ErrorCollector, path: str) -> Optional[ResolvedAsset]:
        """把一个 DSL 资产引用解析成 ResolvedAsset；失败时写 ec 并返回 None。"""
        if not isinstance(asset_id, str) or not asset_id:
            ec.add("ASSET_ID_INVALID", "assetId 必须是非空字符串，当前 %r" % (asset_id,), path)
            return None
        m = ASSET_ID_RE.match(asset_id)
        if not m:
            ec.add("ASSET_ID_INVALID",
                   "assetId %r 不符合 category/name 字面量（允许的 category: character/prop/scene/action/effect/expression）"
                   % asset_id, path, hint="例如 character/pilot_scout、prop/button_l。")
            return None
        if m.group(1) != expect_kind:
            ec.add("ASSET_ID_INVALID",
                   "assetId %r 的 category 是 %r，但此处必须是 %r（角色位放角色、道具位放道具）"
                   % (asset_id, m.group(1), expect_kind), path)
            return None

        if not isinstance(version_raw, str):
            ec.add("ASSET_VERSION_INVALID",
                   "assetVersion 必须是整数的十进制字符串，当前类型 %s（DSL 要求字符串，便于与目录键一致）"
                   % type(version_raw).__name__, path)
            return None
        if SEMVER_RE.match(version_raw) and "." in version_raw:
            ec.add("ASSET_VERSION_INVALID",
                   "assetVersion %r 是语义化版本，不允许：唯一版本标识是整数交付序号" % version_raw,
                   path, hint="改为 \"1\"；语义化版本只允许留在 descriptor 的 provenance.legacy_ref。")
            return None
        if not VERSION_RE.match(version_raw):
            ec.add("ASSET_VERSION_INVALID",
                   "assetVersion %r 不是规范十进制整数串（正则 ^[1-9][0-9]*$）" % version_raw, path)
            return None

        version = int(version_raw)
        ref = "%s@%d" % (asset_id, version)
        row = self.assets.get(ref)
        if row is None:
            available = sorted(
                (r.get("version") for r in self._by_asset_id.get(asset_id, [])),
                key=lambda v: (v is None, v),
            )
            if available:
                ec.add("ASSET_VERSION_UNAVAILABLE",
                       "资产 %r 存在，但没有版本 %d（索引中可用版本: %s）"
                       % (asset_id, version, ", ".join(str(v) for v in available)),
                       path, hint="索引只投影 current 版本的描述符；非 current 版本需先重新交付/投影。")
            else:
                ec.add("ASSET_MISSING",
                       "资产 %r 在资产索引中不存在（引用 %r）" % (asset_id, ref), path,
                       hint="检查拼写与 category；索引由 project_catalog.py 从 delivered catalog + descriptors 投影。")
            return None

        if row.get("descriptor_missing"):
            ec.add("ASSET_DESCRIPTOR_MISSING",
                   "资产 %r 没有 asset-descriptor/1 sidecar，因此不可被 production-ir 引用" % ref, path,
                   hint="存量资产（16 个）全部处于该状态；请在 E:\\AnimationLab\\assets\\descriptors 下补描述符后重新投影索引。")
            return None

        desc_path = row.get("descriptor_path")
        if not desc_path or not os.path.isfile(desc_path):
            ec.add("ASSET_DESCRIPTOR_MISSING",
                   "索引登记的描述符文件不存在: %r" % (desc_path,), path)
            return None

        try:
            desc, digest = self._load_descriptor(desc_path)
        except ValueError as exc:
            ec.add("ASSET_DESCRIPTOR_INVALID", "描述符不是合法 JSON: %s" % exc, desc_path)
            return None

        if desc.get("schema") != "asset-descriptor/1":
            ec.add("ASSET_DESCRIPTOR_INVALID",
                   "描述符 schema=%r，期望 'asset-descriptor/1'" % (desc.get("schema"),), desc_path)
            return None
        if desc.get("asset_id") != asset_id:
            ec.add("ASSET_DESCRIPTOR_MISMATCH",
                   "描述符 asset_id=%r 与引用 %r 不一致" % (desc.get("asset_id"), asset_id), desc_path)
            return None
        if desc.get("version") != version:
            ec.add("ASSET_DESCRIPTOR_MISMATCH",
                   "描述符 version=%r 与引用版本 %d 不一致" % (desc.get("version"), version), desc_path)
            return None
        if desc.get("kind") != expect_kind:
            ec.add("ASSET_DESCRIPTOR_MISMATCH",
                   "描述符 kind=%r 与引用类别 %r 不一致" % (desc.get("kind"), expect_kind), desc_path)
            return None
        if desc.get("status") != "approved":
            ec.add("ASSET_NOT_APPROVED",
                   "描述符 status=%r：只有 approved 资产可进入 production-ir" % (desc.get("status"),),
                   desc_path)
            return None
        row_hash = row.get("descriptor_sha256")
        if row_hash and row_hash != digest:
            ec.add("ASSET_DESCRIPTOR_HASH_MISMATCH",
                   "描述符文件 sha256 与索引登记值不一致（索引过期或文件被改）", desc_path,
                   hint="重新运行 project_catalog.py 生成索引。")
            return None
        if expect_kind in ("prop", "scene"):
            missing = [key for key in ("sheet_png", "sheet_json")
                       if not isinstance(row.get(key), str) or not row.get(key)]
            if missing:
                ec.add("ASSET_CLIP_MISSING",
                       "资产 %r 的 asset-index/1 缺少交付图集字段 %s；production-ir/1 的 assets[].clip 无从取值"
                       % (ref, ", ".join(missing)), path,
                       hint="重新运行 project_catalog.py 投影已交付的图集；不允许手工补 IR。")
                return None

        return ResolvedAsset(
            ref=ref,
            asset_id=asset_id,
            kind=expect_kind,
            version=version,
            descriptor=desc,
            descriptor_path=os.path.abspath(desc_path),
            descriptor_sha256=digest,
            index_row=row,
        )

    def _load_descriptor(self, path: str) -> Tuple[Dict[str, Any], str]:
        cached = self._descriptor_cache.get(path)
        if cached is not None:
            return cached
        doc = load_json(path)
        digest = sha256_file(path)
        self._descriptor_cache[path] = (doc, digest)
        return doc, digest

    def descriptor_hash(self, path: str) -> str:
        return sha256_file(path)


# --------------------------------------------------------------------------
# 描述符结构校验（只校验编译器依赖的字段）
# --------------------------------------------------------------------------
def check_character_descriptor(desc: Dict[str, Any], path: str, ec: ErrorCollector) -> None:
    asset_id = desc.get("asset_id")
    origin = desc.get("origin") or {}
    foot = desc.get("foot_anchor")
    if not (isinstance(foot, list) and len(foot) == 2):
        ec.add("ASSET_DESCRIPTOR_INVALID", "角色描述符缺少 foot_anchor [x, y]", path)
    elif origin.get("local") != foot:
        ec.add("ASSET_DESCRIPTOR_INVALID",
               "foot_anchor %r 与 origin.local %r 不相等（契约要求二者一致）"
               % (foot, origin.get("local")), path)
    if desc.get("rig") is None:
        ec.add("ASSET_DESCRIPTOR_INVALID",
               "角色 %r 的 rig 为 null：没有肢体模型就无法校验可达性与接触点" % asset_id, path,
               hint="limb_v1 需要 shoulder/arm_length/hand_size/posture_drop。")
    actions = desc.get("actions") or []
    if not isinstance(actions, list) or not actions:
        ec.add("ASSET_DESCRIPTOR_INVALID", "角色 %r 没有 actions[]" % asset_id, path)
        return
    seen = set()
    for i, act in enumerate(actions):
        ap = "%s#actions[%d]" % (path, i)
        aid = act.get("id")
        if not isinstance(aid, str) or not aid:
            ec.add("ASSET_DESCRIPTOR_INVALID", "动作缺少 id", ap)
            continue
        if aid in seen:
            ec.add("ASSET_DESCRIPTOR_INVALID", "动作 id %r 重复" % aid, ap)
        seen.add(aid)
        frames = act.get("frames")
        clip = act.get("clip") or {}
        durs = clip.get("frame_durations_frames")
        if not isinstance(frames, int) or frames < 1:
            ec.add("ASSET_DESCRIPTOR_INVALID", "动作 %r 的 frames 必须是 >=1 的整数" % aid, ap)
        elif isinstance(durs, list):
            total = sum(d for d in durs if isinstance(d, int))
            if total != frames:
                ec.add("ASSET_DESCRIPTOR_INVALID",
                       "动作 %r 的 frames=%d 与 frame_durations_frames 之和 %d 不相等"
                       % (aid, frames, total), ap)
            if isinstance(clip.get("frame_count"), int) and clip["frame_count"] != len(durs):
                ec.add("ASSET_DESCRIPTOR_INVALID",
                       "动作 %r 的 clip.frame_count=%d 与 frame_durations_frames 长度 %d 不相等"
                       % (aid, clip["frame_count"], len(durs)), ap)
        cf = act.get("contact_frame")
        if cf is not None:
            if not isinstance(cf, int) or cf < 0:
                ec.add("ASSET_DESCRIPTOR_INVALID", "动作 %r 的 contact_frame 必须是 >=0 的整数或 null" % aid, ap)
            elif isinstance(frames, int) and cf >= frames:
                ec.add("ASSET_DESCRIPTOR_INVALID",
                       "动作 %r 的 contact_frame=%d 超出 [0,%d)" % (aid, cf, frames), ap)
        if clip.get("mode") == "sheet":
            for key in ("sheet_png", "sheet_json"):
                if not isinstance(clip.get(key), str) or not clip.get(key):
                    ec.add("ASSET_DESCRIPTOR_INVALID", "动作 %r 缺少 clip.%s" % (aid, key), ap)
    default_action = desc.get("default_action")
    if default_action not in seen:
        ec.add("ASSET_DESCRIPTOR_INVALID",
               "default_action %r 不在 actions %s 中" % (default_action, sorted(seen)), path)
    cps = desc.get("contact_points")
    if not isinstance(cps, dict):
        ec.add("ASSET_DESCRIPTOR_INVALID", "角色 %r 缺少 contact_points 对象" % asset_id, path)


def check_prop_descriptor(desc: Dict[str, Any], path: str, ec: ErrorCollector) -> None:
    asset_id = desc.get("asset_id")
    prop = desc.get("prop")
    if not isinstance(prop, dict):
        ec.add("ASSET_DESCRIPTOR_INVALID", "道具 %r 缺少 prop 块" % asset_id, path)
        return
    points = prop.get("interaction_points")
    if not isinstance(points, list):
        ec.add("ASSET_DESCRIPTOR_INVALID", "道具 %r 的 prop.interaction_points 必须是数组" % asset_id, path)
        points = []
    seen = set()
    for i, pt in enumerate(points):
        pp = "%s#prop.interaction_points[%d]" % (path, i)
        pid = pt.get("id")
        if not isinstance(pid, str) or not pid:
            ec.add("ASSET_DESCRIPTOR_INVALID", "交互点缺少 id", pp)
            continue
        if pid in seen:
            ec.add("ASSET_DESCRIPTOR_INVALID", "交互点 id %r 重复" % pid, pp)
        seen.add(pid)
        if pt.get("kind") not in ("press", "pull"):
            ec.add("ASSET_DESCRIPTOR_INVALID", "交互点 %r 的 kind 必须是 press/pull" % pid, pp)
        off = pt.get("world_offset")
        if not (isinstance(off, list) and len(off) == 2 and all(isinstance(v, int) for v in off)):
            ec.add("ASSET_DESCRIPTOR_INVALID", "交互点 %r 的 world_offset 必须是两个整数 [x, y]" % pid, pp)
    states = prop.get("states")
    if not isinstance(states, list) or not states:
        ec.add("PROP_STATE_MISSING",
               "道具 %r 没有 states[]：production-ir 的 propInstance.initial_state 无从取值" % asset_id, path)
    else:
        sids = [s.get("id") for s in states if isinstance(s, dict)]
        if len(set(sids)) != len(sids):
            ec.add("ASSET_DESCRIPTOR_INVALID", "道具 %r 的 states[].id 重复" % asset_id, path)
    types = prop.get("interaction_types")
    if types is not None and not isinstance(types, list):
        ec.add("ASSET_DESCRIPTOR_INVALID", "道具 %r 的 interaction_types 必须是数组" % asset_id, path)


def check_scene_descriptor(desc: Dict[str, Any], path: str, ec: ErrorCollector) -> None:
    asset_id = desc.get("asset_id")
    scene = desc.get("scene")
    if not isinstance(scene, dict):
        ec.add("ASSET_DESCRIPTOR_INVALID", "场景 %r 缺少 scene 块" % asset_id, path)
        return
    stage = scene.get("stage") or {}
    if stage.get("width") != 320 or stage.get("height") != 180:
        ec.add("STAGE_MISMATCH",
               "场景 %r 的 stage=%rx%r，合同要求 320x180" % (asset_id, stage.get("width"), stage.get("height")),
               path)
    gy = scene.get("ground_y")
    if not isinstance(gy, int) or not (0 <= gy <= 179):
        ec.add("ASSET_DESCRIPTOR_INVALID", "场景 %r 的 ground_y 必须是 0..179 的整数" % asset_id, path)
    wb = scene.get("walk_bounds") or {}
    if not (isinstance(wb.get("left"), int) and isinstance(wb.get("right"), int)
            and 0 <= wb["left"] < wb["right"] <= 320):
        ec.add("ASSET_DESCRIPTOR_INVALID", "场景 %r 的 walk_bounds 非法" % asset_id, path)
    obs = scene.get("obstacles")
    if not isinstance(obs, list):
        ec.add("ASSET_DESCRIPTOR_INVALID", "场景 %r 的 obstacles 必须是数组" % asset_id, path)
        return
    seen = set()
    for i, o in enumerate(obs):
        op = "%s#scene.obstacles[%d]" % (path, i)
        oid = o.get("id")
        if not isinstance(oid, str) or not oid:
            ec.add("ASSET_DESCRIPTOR_INVALID", "障碍物缺少 id", op)
            continue
        if oid in seen:
            ec.add("ASSET_DESCRIPTOR_INVALID", "障碍物 id %r 重复" % oid, op)
        seen.add(oid)
        rect = o.get("rect")
        if not (isinstance(rect, list) and len(rect) == 4 and all(isinstance(v, int) for v in rect)):
            ec.add("ASSET_DESCRIPTOR_INVALID", "障碍物 %r 的 rect 必须是 4 个整数" % oid, op)
        elif rect[0] >= rect[2] or rect[1] >= rect[3]:
            ec.add("ASSET_DESCRIPTOR_INVALID", "障碍物 %r 的 rect 必须满足 left<right 且 top<bottom" % oid, op)


def check_descriptor(kind: str, desc: Dict[str, Any], path: str, ec: ErrorCollector) -> None:
    if kind == "character":
        check_character_descriptor(desc, path, ec)
    elif kind == "prop":
        check_prop_descriptor(desc, path, ec)
    elif kind == "scene":
        check_scene_descriptor(desc, path, ec)
    else:
        ec.add("ASSET_DESCRIPTOR_INVALID", "编译器不支持 kind=%r 的资产进入实例层" % kind, path)
