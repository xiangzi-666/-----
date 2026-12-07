# -*- coding: utf-8 -*-
"""像素几何：包围盒、扫掠、重叠、手臂可达。

坐标约定（与 asset-descriptor/1 一致）：
    - 世界 320x180，原点左上，y 向下；
    - 角色锚点 = 脚底 sprite 中心 (x, ground_y)，bounds 相对锚点；
    - 矩形一律写 [left, top, right, bottom]，两端都是**闭区间像素**（与 I1 测量口径一致：
      crate [56,121,82,139] 即 27x19=513 像素）。因此"贴边"算重叠，站位要留 1px 余量。
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

Rect = Tuple[int, int, int, int]


def rect_from_list(values: List[int]) -> Rect:
    return (int(values[0]), int(values[1]), int(values[2]), int(values[3]))


def bbox_desc(desc: Dict[str, Any], x: int, y: int) -> Rect:
    b = desc.get("bounds") or {}
    return (
        x + int(b.get("left", 0)),
        y + int(b.get("top", 0)),
        x + int(b.get("right", 0)),
        y + int(b.get("bottom", 0)),
    )


def bbox_at(instance: Any, x: int, y: int) -> Rect:
    return bbox_desc(instance.descriptor, x, y)


def swept_bbox(instance: Any, x1: int, x2: int, y: int) -> Rect:
    a = bbox_at(instance, x1, y)
    b = bbox_at(instance, x2, y)
    return (min(a[0], b[0]), a[1], max(a[2], b[2]), a[3])


def overlaps(a: Rect, b: Rect) -> bool:
    """闭区间重叠：a.right == b.left 视为重叠（像素被两者同时占用）。"""
    return not (a[2] < b[0] or b[2] < a[0] or a[3] < b[1] or b[3] < a[1])


def rect_str(r: Rect) -> str:
    return "[%d,%d,%d,%d]" % r


def prop_body_rect(prop: Any) -> Rect:
    body = (prop.descriptor.get("prop") or {}).get("body") or {}
    px, py = prop.position
    return (
        px + int(body.get("left", 0)),
        py + int(body.get("top", 0)),
        px + int(body.get("right", 0)),
        py + int(body.get("bottom", 0)),
    )


def mirror_point(pt: Tuple[int, int], mirrored: bool) -> Tuple[int, int]:
    return (-pt[0], pt[1]) if mirrored else (pt[0], pt[1])


def facing_mirrored(desc: Dict[str, Any], facing: str) -> bool:
    """实例朝向是否需要水平镜像（描述符 facing.default + mirror 决定）。"""
    facing_block = desc.get("facing") or {}
    default = facing_block.get("default", "right")
    return bool(facing_block.get("mirror")) and facing != default


def contact_point_for(desc: Dict[str, Any], action_id: str,
                      facing: str) -> Optional[Tuple[int, int]]:
    cps = desc.get("contact_points") or {}
    raw = cps.get("hand:%s" % action_id)
    if not (isinstance(raw, list) and len(raw) == 2):
        return None
    return mirror_point((int(raw[0]), int(raw[1])), facing_mirrored(desc, facing))


def shoulder_for(desc: Dict[str, Any], facing: str) -> Optional[Tuple[int, int]]:
    rig = desc.get("rig") or {}
    should = rig.get("shoulder")
    origin = (desc.get("origin") or {}).get("local") or [16, 31]
    if not (isinstance(should, list) and len(should) == 2):
        return None
    rel = (int(should[0]) - int(origin[0]), int(should[1]) - int(origin[1]))
    return mirror_point(rel, facing_mirrored(desc, facing))


def reach_distance(desc: Dict[str, Any], contact: Tuple[int, int],
                   facing: str) -> Optional[float]:
    shoulder = shoulder_for(desc, facing)
    if shoulder is None:
        return None
    return math.hypot(contact[0] - shoulder[0], contact[1] - shoulder[1])


def arm_length(desc: Dict[str, Any]) -> Optional[float]:
    rig = desc.get("rig") or {}
    value = rig.get("arm_length")
    return float(value) if isinstance(value, (int, float)) else None


def int_round(value: float) -> int:
    """四舍五入（远离零），供非整数站位回落到像素。"""
    return int(math.floor(value + 0.5)) if value >= 0 else int(math.ceil(value - 0.5))


def clamp(value: int, lo: int, hi: int) -> int:
    return max(lo, min(hi, value))


def union_rect(a: Rect, b: Rect) -> Rect:
    return (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))
