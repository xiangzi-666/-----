"""Export helpers shared by templates and import pipelines."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from . import engine
from .errors import BadRequest


def export_sprite(
    sprite: Any,
    out_dir: Path,
    name: str,
    *,
    scale: int = 8,
    formats: set[str] | None = None,
    layout: str = "grid",
    padding: int = 1,
) -> dict[str, Any]:
    """Write the requested formats. The 1x PNG master is ALWAYS written (it is the asset)."""
    fmts = set(formats or {"png"})
    files: list[str] = []
    warnings: list[str] = []

    if scale < 1:
        raise BadRequest("scale 必须是 >=1 的整数（像素画只能整数放大）", "INVALID_SCALE")

    sprite.save_png(str(out_dir / f"{name}.png"))
    files.append(f"{name}.png")

    if "png_scaled" in fmts:
        sprite.save_png(str(out_dir / f"{name}@{scale}x.png"), scale=scale)
        files.append(f"{name}@{scale}x.png")

    if "sheet" in fmts:
        sprite.save_spritesheet(str(out_dir / f"{name}_sheet.png"), layout=layout,
                                scale=1, padding=padding)
        files += [f"{name}_sheet.png", f"{name}_sheet.json"]

    if "gif" in fmts:
        if sprite.n_frames > 1:
            gscale = max(1, min(scale, 8))
            sprite.save_gif(str(out_dir / f"{name}.gif"), scale=gscale)
            files.append(f"{name}.gif")
        else:
            warnings.append("单帧资产未生成 GIF（没有动画可播）")

    if "project" in fmts:
        sprite.save_project(str(out_dir / f"{name}.pxproj.json"))
        files.append(f"{name}.pxproj.json")

    if "silhouette" in fmts:
        sprite.save_silhouette(str(out_dir / f"{name}_silhouette.png"), scale=max(1, min(scale, 8)))
        files.append(f"{name}_silhouette.png")

    if "swatch" in fmts:
        sprite.save_swatch(str(out_dir / f"{name}_palette.png"))
        files.append(f"{name}_palette.png")

    if "preview" in fmts:
        sprite.preview(str(out_dir / f"{name}_preview.png"), scale=max(1, min(scale, 8)))
        files.append(f"{name}_preview.png")

    return {"files": files, "warnings": warnings}


def sprite_stats(sprite: Any) -> dict[str, Any]:
    info = sprite.stats(print_=False)
    return {
        "size": list(info["size"]),
        "frames": info["frames"],
        "layers": info["layers"],
        "durations_ms": info["durations"],
        "tags": info["tags"],
        "colors_used": info["colors_used"],
        "palette_size": info["palette_size"],
        "semi_alpha_px": info["semi_alpha_px"],
        "near_duplicate_colors": info["near_duplicate_colors"],
        "top_colors": info["top_colors"][:12],
    }
