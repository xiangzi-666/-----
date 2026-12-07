"""Parametric scene / background template (self-implemented on top of pixelstudio).

Three depth bands per pixel-art convention: sky (dithered gradient) / mid hills /
playfield. 96x64 default, no outline (backgrounds must not fight the sprites).
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from ..engine import ps
from ..errors import BadRequest
from ..exporting import export_sprite, sprite_stats

THEMES: dict[str, dict[str, Any]] = {
    "meadow": {
        "sky": ["#3b5dc9", "#41a6f6", "#73eff7", "#c8f5ff"],
        "far": "#257179", "mid": "#2b7a5b", "near": "#38b764", "near_hi": "#a7f070",
        "ground": "#38b764", "ground_dark": "#257179", "dirt": "#b86f50", "dirt_dark": "#733e39",
        "accent": "#ffec27", "cloud": "#f4f4f4", "cloud_sh": "#c0cbdc",
    },
    "desert": {
        "sky": ["#ef7d57", "#ffcd75", "#ffe9a8", "#fff1e8"],
        "far": "#b86f50", "mid": "#d77643", "near": "#ead4aa", "near_hi": "#fee761",
        "ground": "#ead4aa", "ground_dark": "#d77643", "dirt": "#b86f50", "dirt_dark": "#733e39",
        "accent": "#e43b44", "cloud": "#fff1e8", "cloud_sh": "#e4a672",
    },
    "night": {
        "sky": ["#181425", "#262b44", "#3a4466", "#5a6988"],
        "far": "#262b44", "mid": "#193c3e", "near": "#265c42", "near_hi": "#3e8948",
        "ground": "#265c42", "ground_dark": "#193c3e", "dirt": "#3e2731", "dirt_dark": "#181425",
        "accent": "#fee761", "cloud": "#8b9bb4", "cloud_sh": "#5a6988",
    },
}

DOC = {
    "name": "scene",
    "canvas": "96x64 (可改 width/height，最小 48x32)",
    "params": {
        "theme": "meadow | desert | night",
        "width": "画布宽，默认 96",
        "height": "画布高，默认 64",
        "trees": "树木数量，默认 2",
        "seed": "细节噪声种子（同种子出图完全一致）",
    },
    "outputs": ["png", "png_scaled"],
}


def build(params: dict[str, Any], out_dir: Path, name: str, export: dict[str, Any]) -> dict[str, Any]:
    theme_name = params.get("theme", "meadow")
    if theme_name not in THEMES:
        raise BadRequest(f"未知 theme {theme_name!r}，可选：{sorted(THEMES)}", "INVALID_PARAM")
    theme = THEMES[theme_name]

    w = max(48, min(int(params.get("width", 96)), 320))
    h = max(32, min(int(params.get("height", 64)), 240))
    seed = int(params.get("seed", 7))
    tree_count = max(0, min(int(params.get("trees", 2)), 6))

    palette = list(dict.fromkeys(
        theme["sky"] + [theme[k] for k in ("far", "mid", "near", "near_hi", "ground",
                                           "ground_dark", "dirt", "dirt_dark", "accent",
                                           "cloud", "cloud_sh")]
        + ["#1a1c2c", "#f4f4f4", "#b13e53", "#733e39", "#94b0c2"]
    ))
    sprite = ps.Sprite(w, h, palette=palette)

    horizon = int(h * 0.62)
    sky_bottom = horizon - 6

    # ---- sky: vertical dithered gradient
    sprite.gradient_dither(0, 0, w - 1, sky_bottom, theme["sky"], axis="v")
    if theme_name == "night":
        sprite.noise(0, 0, w - 1, sky_bottom - 8, "#f4f4f4", density=0.006, seed=seed)
        sprite.circle(int(w * 0.78), int(h * 0.16), 5, "#fee761", fill=True)
        sprite.circle(int(w * 0.78) + 2, int(h * 0.16) - 1, 4, theme["sky"][1], fill=True)
    else:
        sun_x, sun_y = int(w * 0.76), int(h * 0.18)
        sprite.circle(sun_x, sun_y, 7, theme["accent"], fill=True)
        sprite.circle(sun_x, sun_y, 5, "#fff1e8", fill=True)

    # ---- clouds (flat with a 1px shadow row — reads clean at 1x)
    def cloud(x: int, y: int, size: int) -> None:
        sprite.ellipse(x, y, x + size, y + 4, theme["cloud"])
        sprite.ellipse(x + size // 3, y - 3, x + size - 3, y + 3, theme["cloud"])
        sprite.rect(x + 1, y + 5, x + size - 1, y + 5, theme["cloud_sh"])

    cloud(int(w * 0.08), int(h * 0.18), 16)
    cloud(int(w * 0.36), int(h * 0.08), 13)
    cloud(int(w * 0.62), int(h * 0.26), 11)

    # ---- far hills
    far = [(0, horizon - 2), (int(w * 0.12), horizon - 12), (int(w * 0.26), horizon - 3),
           (int(w * 0.42), horizon - 14), (int(w * 0.58), horizon - 4),
           (int(w * 0.74), horizon - 13), (int(w * 0.9), horizon - 2), (w - 1, horizon)]
    sprite.polygon([(x, y) for x, y in far] + [(w - 1, horizon + 4), (0, horizon + 4)], theme["far"])

    # ---- playfield ground
    sprite.rect(0, horizon, w - 1, h - 1, theme["ground"])
    sprite.dither(0, horizon, w - 1, horizon + 2, theme["ground"], theme["ground_dark"], mix=0.5)
    sprite.dither(0, horizon + 3, w - 1, h - 1, theme["ground"], theme["near_hi"], mix=0.12)

    # ---- path
    px0 = int(w * 0.12)
    sprite.ellipse(px0, horizon + 8, px0 + int(w * 0.45), horizon + 16, theme["dirt"])
    sprite.dither(px0, horizon + 8, px0 + int(w * 0.45), horizon + 16,
                  theme["dirt"], theme["dirt_dark"], mix=0.18)
    for i in range(4):
        sprite.px(px0 + 4 + i * 9, horizon + 11 + (i % 2), "#f4f4f4")

    # ---- trees
    def tree(cx: int, base: int, scale: int = 1) -> None:
        sprite.rect(cx - 1, base - 6 * scale, cx + 1, base, "#733e39")
        sprite.circle(cx, base - 9 * scale, 6 * scale, theme["mid"], fill=True)
        sprite.circle(cx - 2 * scale, base - 11 * scale, 3 * scale, theme["near"], fill=True)
        sprite.circle(cx + 2 * scale, base - 9 * scale, 2 * scale, theme["ground_dark"], fill=True)
        sprite.px(cx - 3 * scale, base - 12 * scale, theme["near_hi"])
        sprite.px(cx - 2 * scale, base - 12 * scale, theme["near_hi"])

    tree_xs = [int(w * 0.86), int(w * 0.04) + 6, int(w * 0.5)][:tree_count]
    for i, tx in enumerate(tree_xs):
        tree(max(8, min(w - 8, tx)), h - 4 - (i % 2) * 3, 1)

    # ---- grass tufts + flowers
    sprite.noise(0, horizon + 4, w - 1, h - 1, theme["near_hi"], density=0.05, seed=seed)
    sprite.noise(0, horizon + 4, w - 1, h - 1, theme["ground_dark"], density=0.04, seed=seed + 3)
    for i, fx in enumerate((int(w * 0.22), int(w * 0.66), int(w * 0.78))):
        fy = horizon + 6 + i * 3
        sprite.px(fx, fy, theme["accent"])
        sprite.px(fx + 1, fy, "#f4f4f4")

    exported = export_sprite(sprite, out_dir, name,
                             scale=int(export.get("scale", 8)),
                             formats=set(export.get("formats") or ["png"]),
                             layout=export.get("layout", "grid"),
                             padding=int(export.get("padding", 1)))
    stats = sprite_stats(sprite)
    return {
        "art_origin": "self_implemented_template",
        "template": "scene",
        "canvas": [w, h],
        "theme": theme_name,
        "frames": 1,
        "durations_ms": stats["durations_ms"],
        "tags": {},
        "palette": palette,
        "params": dict(params),
        "exported": exported["files"],
        "warnings": exported["warnings"] + ["场景模板输出静态背景；视差分层需在 Godot 内用多张图实现"],
        "stats": stats,
    }
