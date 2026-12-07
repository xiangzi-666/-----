"""Parametric chibi character (self-implemented template on top of pixelstudio).

Canvas is 32x32 by design (professionally the sweet spot for chibi sprites); the
build refuses other sizes instead of silently stretching pixels.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from ..engine import ps
from ..errors import BadRequest
from ..exporting import export_sprite, sprite_stats

OUT = "#1a1c2c"
WHITE = "#f4f4f4"

DOC = {
    "name": "character",
    "canvas": "32x32 (fixed)",
    "params": {
        "frames": "idle 帧数，默认 4",
        "skin": "#hex 皮肤基色",
        "hair": "#hex 头发基色",
        "cloth": "#hex 衣服基色",
        "metal": "#hex 金属（护甲/护盾/靴）基色",
        "accent": "#hex 点缀色（扣子、宝石）",
        "bob": "[int] 逐帧垂直位移，默认 [0,0,-1,0]",
        "idle_ms": "单帧时长毫秒，默认 150",
    },
    "outputs": ["png", "png_scaled", "sheet+json", "gif"],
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
    size = int(params.get("size", 32))
    if size != 32:
        raise BadRequest("character 模板目前只支持 32x32 画布（不做非整数拉伸）", "UNSUPPORTED_CANVAS")

    frames = max(1, min(int(params.get("frames", 4)), 12))
    idle_ms = int(params.get("idle_ms", 150))
    bobs = params.get("bob") or [0, -1, 0, 1]
    if not isinstance(bobs, list) or not all(isinstance(b, int) for b in bobs):
        raise BadRequest("bob 必须是整数数组", "INVALID_PARAM")
    if not bobs:
        bobs = [0]

    skin_r = ps.ramp(params.get("skin", "#ffcd75"), 3)
    hair_r = ps.ramp(params.get("hair", "#b13e53"), 3)
    cloth_r = ps.ramp(params.get("cloth", "#3b5dc9"), 4)
    metal_r = ps.ramp(params.get("metal", "#94b0c2"), 3)
    leather_r = ps.ramp(params.get("leather", "#8f563b"), 3)
    accent = params.get("accent", "#ffec27")

    palette = _uniq(skin_r + hair_r + cloth_r + metal_r + leather_r + [accent, WHITE, OUT])
    sprite = ps.Sprite(32, 32, palette=palette)

    def draw(s: Any, dy: int = 0) -> None:
        # planted feet first (never bobs)
        s.rect(12, 25, 14, 29, cloth_r[0])
        s.rect(17, 25, 19, 29, cloth_r[0])
        s.rect(11, 29, 14, 30, leather_r[1])
        s.rect(17, 29, 20, 30, leather_r[1])
        # torso + cel shading (light from top-left)
        s.rect(11, 18 + dy, 20, 24 + dy, cloth_r[2])
        s.rect(18, 18 + dy, 20, 24 + dy, cloth_r[1])
        s.rect(12, 18 + dy, 13, 21 + dy, cloth_r[3])
        # belt + buckle
        s.rect(11, 23 + dy, 20, 24 + dy, leather_r[0])
        s.rect(15, 23 + dy, 16, 24 + dy, accent)
        # arms
        s.rect(9, 19 + dy, 10, 23 + dy, cloth_r[1])
        s.rect(21, 19 + dy, 22, 23 + dy, cloth_r[0])
        # hands
        s.rect(9, 23 + dy, 10, 24 + dy, skin_r[1])
        s.rect(21, 23 + dy, 22, 24 + dy, skin_r[0])
        # neck
        s.rect(14, 17 + dy, 17, 18 + dy, skin_r[0])
        # head: face, then hair cap so the silhouette reads as a big chibi skull
        s.ellipse(10, 5 + dy, 21, 17 + dy, skin_r[2])
        s.ellipse(10, 5 + dy, 21, 16 + dy, hair_r[1])
        s.ellipse(11, 10 + dy, 20, 17 + dy, skin_r[2])
        # bangs + a 3px highlight (a full-row highlight reads as a headband)
        s.rect(12, 9 + dy, 19, 10 + dy, hair_r[1])
        s.px(13, 8 + dy, hair_r[2])
        s.px(14, 8 + dy, hair_r[2])
        s.px(13, 7 + dy, hair_r[2])
        # side locks break the perfect ellipse
        s.rect(9, 10 + dy, 10, 15 + dy, hair_r[0])
        s.rect(21, 9 + dy, 22, 13 + dy, hair_r[1])
        # eyes (2x2 with 1px glint), mouth
        for ex in (13, 17):
            s.rect(ex, 13 + dy, ex + 1, 14 + dy, OUT)
            s.px(ex, 13 + dy, WHITE)
        s.rect(15, 16 + dy, 16, 16 + dy, skin_r[0])
        # shield (held in front of the left hand)
        s.ellipse(2, 18 + dy, 9, 26 + dy, metal_r[0])
        s.ellipse(3, 19 + dy, 8, 25 + dy, metal_r[1])
        s.rect(5, 21 + dy, 6, 22 + dy, metal_r[2])
        # sword
        s.rect(24, 10 + dy, 24, 21 + dy, metal_r[2])
        s.rect(25, 12 + dy, 25, 21 + dy, metal_r[0])
        s.px(24, 9 + dy, metal_r[2])
        s.rect(22, 21 + dy, 27, 22 + dy, metal_r[0])
        s.rect(24, 23 + dy, 25, 24 + dy, leather_r[0])

    for i in range(frames):
        if i > 0:
            sprite.add_frame(copy=False)
        sprite.frame(i + 1)
        draw(sprite, bobs[i % len(bobs)])
        sprite.outline(OUT, where="outside")

    sprite.set_duration(idle_ms, frames=list(range(1, frames + 1)))
    sprite.tag("idle", 1, frames, "forward")

    exported = export_sprite(sprite, out_dir, name,
                             scale=int(export.get("scale", 8)),
                             formats=set(export.get("formats") or ["png"]),
                             layout=export.get("layout", "grid"),
                             padding=int(export.get("padding", 1)))
    stats = sprite_stats(sprite)
    return {
        "art_origin": "self_implemented_template",
        "template": "character",
        "canvas": [32, 32],
        "frames": frames,
        "durations_ms": stats["durations_ms"],
        "tags": stats["tags"],
        "palette": palette,
        "params": {k: v for k, v in params.items()},
        "exported": exported["files"],
        "warnings": exported["warnings"],
        "stats": stats,
    }
