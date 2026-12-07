"""Parametric prop template (self-implemented on top of pixelstudio). 16x16 icons."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from ..engine import ps
from ..errors import BadRequest
from ..exporting import export_sprite, sprite_stats

OUT = "#1a1c2c"
WHITE = "#f4f4f4"

TYPES = ("potion", "crate", "coin", "chest", "key", "sword")

DOC = {
    "name": "prop",
    "canvas": "16x16 (fixed)",
    "params": {
        "type": "potion | crate | coin | chest | key | sword",
        "liquid": "#hex 药水液体色（potion）",
        "wood": "#hex 木料色（crate/chest）",
        "metal": "#hex 金属色（coin/chest/key/sword）",
        "accent": "#hex 点缀色",
    },
    "outputs": ["png", "png_scaled"],
}


def _uniq(colors: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for c in colors:
        h = ps.rgba2hex(ps.hex2rgba(c))
        if h not in seen:
            seen.add(h)
            out.append(h)
    return out


def build(params: dict[str, Any], out_dir: Path, name: str, export: dict[str, Any]) -> dict[str, Any]:
    size = int(params.get("size", 16))
    if size != 16:
        raise BadRequest("prop 模板目前只支持 16x16 画布", "UNSUPPORTED_CANVAS")
    ptype = params.get("type", "potion")
    if ptype not in TYPES:
        raise BadRequest(f"未知道具类型 {ptype!r}，可选：{list(TYPES)}", "INVALID_PARAM")

    liquid_r = ps.ramp(params.get("liquid", "#e43b44"), 3)
    wood_r = ps.ramp(params.get("wood", "#b86f50"), 3)
    metal_r = ps.ramp(params.get("metal", "#fee761"), 3)
    accent = params.get("accent", "#73eff7")
    glass_r = ps.ramp("#c8f5ff", 3)

    palette = _uniq(liquid_r + wood_r + metal_r + glass_r + [accent, WHITE, OUT, "#5f574f"])
    s = ps.Sprite(16, 16, palette=palette)

    if ptype == "potion":
        s.rect(7, 1, 8, 2, wood_r[1])                       # cork
        s.rect(7, 3, 8, 6, glass_r[1])                      # neck
        s.circle(7, 9, 5, glass_r[0], fill=True)            # glass body
        s.circle(7, 10, 4, liquid_r[1], fill=True)          # liquid
        s.circle(7, 12, 3, liquid_r[0], fill=True)          # deep liquid
        s.rect(5, 7, 5, 9, glass_r[2])                      # neck highlight
        s.px(4, 7, WHITE)
        s.px(4, 8, WHITE)
        s.rect(7, 4, 8, 5, glass_r[2])
    elif ptype == "crate":
        s.rect(2, 3, 13, 13, wood_r[1])
        s.rect(2, 3, 13, 4, wood_r[2])                      # lit lid edge
        s.rect(2, 12, 13, 13, wood_r[0])                    # bottom shadow
        s.line(2, 7, 13, 7, wood_r[0])
        s.line(2, 10, 13, 10, wood_r[0])
        s.line(3, 11, 12, 5, wood_r[0])                     # diagonal brace
        for nx, ny in ((3, 4), (12, 4), (3, 12), (12, 12)):
            s.px(nx, ny, "#5f574f")
        s.rect(2, 3, 2, 13, wood_r[2])
    elif ptype == "coin":
        s.circle(7, 8, 6, metal_r[0], fill=True)
        s.circle(7, 8, 4, metal_r[2], fill=True)
        s.circle(7, 8, 4, metal_r[1], fill=False)
        s.px(5, 6, WHITE)
        s.px(6, 6, WHITE)
        s.px(5, 7, WHITE)
        s.px(9, 11, metal_r[0])
    elif ptype == "chest":
        s.rect(2, 7, 13, 13, wood_r[1])
        s.ellipse(2, 3, 13, 10, wood_r[1])
        s.rect(2, 3, 13, 6, wood_r[2])
        s.rect(2, 7, 13, 7, wood_r[0])
        s.rect(7, 6, 8, 10, metal_r[1])                     # lock plate
        s.px(7, 8, OUT)
        s.px(8, 8, OUT)
        s.rect(2, 12, 13, 13, wood_r[0])
        for nx in (3, 12):
            s.rect(nx, 4, nx, 12, metal_r[0])
    elif ptype == "key":
        s.circle(5, 5, 2, metal_r[1], fill=False)
        s.circle(5, 5, 2, metal_r[2], fill=False)
        s.rect(7, 5, 12, 6, metal_r[1])
        s.rect(11, 7, 12, 8, metal_r[1])
        s.rect(9, 7, 9, 8, metal_r[1])
        s.px(4, 4, WHITE)
    else:  # sword
        s.rect(7, 1, 8, 9, metal_r[2])
        s.rect(7, 1, 7, 9, WHITE)
        s.px(7, 0, metal_r[2])
        s.rect(5, 10, 10, 11, metal_r[0])
        s.rect(7, 12, 8, 13, wood_r[1])
        s.px(7, 14, metal_r[0])
        s.px(8, 14, metal_r[0])

    s.outline(OUT, where="outside")

    exported = export_sprite(s, out_dir, name,
                             scale=int(export.get("scale", 8)),
                             formats=set(export.get("formats") or ["png"]),
                             layout=export.get("layout", "grid"),
                             padding=int(export.get("padding", 1)))
    stats = sprite_stats(s)
    return {
        "art_origin": "self_implemented_template",
        "template": "prop",
        "prop_type": ptype,
        "canvas": [16, 16],
        "frames": 1,
        "durations_ms": stats["durations_ms"],
        "tags": {},
        "palette": palette,
        "params": dict(params),
        "exported": exported["files"],
        "warnings": exported["warnings"],
        "stats": stats,
    }
