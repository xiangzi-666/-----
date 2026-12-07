"""Asset operations: template render, build-script run, generated-image cleanup,
spritesheet repack, animation build, validation."""
from __future__ import annotations

import json
import shutil
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from . import engine, templates
from .config import settings
from .errors import ApiError, BadRequest, Conflict, NotFound
from .exporting import export_sprite, sprite_stats
from .paths import PathSafetyError, resolve_under
from .runner import run_build_script

KIND_DIRS = {"character": "characters", "scene": "scenes", "prop": "props"}

DEFAULTS = {
    "character": {"formats": ["png", "png_scaled", "sheet", "gif"], "scale": 8},
    "scene": {"formats": ["png", "png_scaled"], "scale": 4},
    "prop": {"formats": ["png", "png_scaled"], "scale": 8},
}


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _log(job: dict[str, Any], line: str) -> None:
    job.setdefault("logs", []).append(line[:2000])
    print(f"[{job.get('job_id', '-')}] {line}", flush=True)


def _target_dir(kind: str, name: str, output_dir: str | None) -> tuple[str, Path]:
    rel = output_dir or f"{KIND_DIRS[kind]}/{name}"
    try:
        target = resolve_under(settings.asset_root, rel, label="output_dir")
    except PathSafetyError as exc:
        raise BadRequest(str(exc), "UNSAFE_PATH") from exc
    return rel.replace("\\", "/"), target


def _publish(staging: Path, target: Path, req: dict[str, Any], job: dict[str, Any]) -> dict[str, Any]:
    try:
        return engine.promote(staging, target, asset_root=settings.asset_root,
                              versions_dir=settings.versions_dir,
                              overwrite=bool(req.get("overwrite")), job_id=job["job_id"])
    except Conflict:
        raise
    except OSError as exc:
        raise ApiError(500, "PUBLISH_FAILED", f"写入资产目录失败：{exc}") from exc


def _files_in(directory: Path) -> list[Path]:
    return sorted(p for p in directory.rglob("*") if p.is_file())


def _png_files(directory: Path) -> list[Path]:
    return [p for p in _files_in(directory) if p.suffix.lower() == ".png"]


def _write_meta(kind: str, name: str, payload: dict[str, Any]) -> dict[str, Any]:
    return engine.write_metadata(kind, name, payload)


def _build_meta(kind: str, name: str, job: dict[str, Any], art: dict[str, Any],
                target_rel: str, files: list[dict[str, Any]]) -> dict[str, Any]:
    sheet = next((f["path"] for f in files if f["path"].endswith("_sheet.png")), None)
    sheet_json = next((f["path"] for f in files if f["path"].endswith("_sheet.json")), None)
    return {
        "schema": "asset-service/1",
        "name": name,
        "kind": kind,
        "generated_at": _now(),
        "job_id": job["job_id"],
        "asset_dir": target_rel,
        "art": {
            "origin": art.get("art_origin"),
            "template": art.get("template"),
            "canvas": art.get("canvas"),
            "frames": art.get("frames"),
            "durations_ms": art.get("durations_ms"),
            "tags": art.get("tags"),
            "palette": art.get("palette"),
            "stats": art.get("stats"),
            "params": art.get("params") or art.get("clean"),
        },
        "files": files,
        "godot": {
            "texture_filter": "nearest",
            "master_scale": "1x PNG 是资产本体；@Nx 只用于预览",
            "spritesheet_png": sheet,
            "spritesheet_json": sheet_json,
            "json_format": "Aseprite-compatible (frames[].frame/duration, meta.frameTags)",
            "suggested_fps": (round(1000 / art["durations_ms"][0], 2)
                              if art.get("durations_ms") else None),
        },
        "generator": {
            "service": "asset-service",
            "version": settings.version,
            "engine": engine.engine_info().get("pixel_art_studio"),
        },
    }


# --------------------------------------------------------------------------- art
def _cleanup_from_image(req: dict[str, Any], job: dict[str, Any]) -> tuple[Any, dict[str, Any]]:
    if not settings.allow_source_image:
        raise BadRequest("服务端已关闭 source_image 能力（ALLOW_SOURCE_IMAGE=0）", "CAPABILITY_DISABLED")
    try:
        src = engine.resolve_input(req["source_image"])
    except PathSafetyError as exc:
        raise BadRequest(str(exc), "UNSAFE_PATH") from exc

    clean = dict(req.get("clean") or {})
    palette = req.get("palette")
    if palette and engine.palette_colors(palette) is None:
        raise BadRequest(f"未知调色板 {palette!r}", "UNKNOWN_PALETTE")

    # 上游 from_png 会先去掉棋盘底再估计倍率，透明区域会把 run-length 拉长、把倍率猜大。
    # 这里先在原图上探测真实倍率，再强制块采样（对最近邻/双线性放大都更稳）。
    scale_arg = clean.get("scale", "auto")
    probe_scale = None
    if scale_arg == "auto":
        with engine.Image.open(src) as _im:
            probe = _im.convert("RGBA")
        s = engine.ps.detect_scale(probe)
        if s == 1:
            est = engine.ps.estimate_scale(probe)
            s = est if est > 1 else 1
        probe_scale = int(s)
        if probe_scale > 1:
            scale_arg = float(probe_scale)

    sp = engine.ps.Sprite.from_png(str(src), scale=scale_arg,
                                   strip_bg=bool(clean.get("strip_checker", False)))
    before = sp.composite(1).copy()
    before_colors = len(sp.used_colors())
    before_semi = sum(1 for *_x, a in before.getdata() if 0 < a < 255)
    sp._orig = before
    sp.clean(palette=palette,
             max_colors=None if palette else clean.get("max_colors", 24),
             dither=bool(clean.get("quantize_dither", False)),
             harden=bool(clean.get("harden_alpha", True)),
             despeckle_min=int(clean.get("despeckle", 2)),
             dedupe_tol=int(clean.get("dedupe", 10)),
             dehalo=bool(clean.get("dehalo", False)))
    after_colors = len(sp.used_colors())
    after_semi = sum(1 for *_x, a in sp.composite(1).getdata() if 0 < a < 255)
    info = {
        "art_origin": "upstream_pixelpipe_pipeline",
        "template": None,
        "source_image": str(src),
        "detected_scale": getattr(sp, "detected_scale", None),
        "probe_scale": probe_scale,
        "import_method": getattr(sp, "import_method", None),
        "clean": clean,
        "palette": palette,
        "before": {"colors": before_colors, "semi_alpha_px": before_semi},
        "after": {"colors": after_colors, "semi_alpha_px": after_semi},
        "canvas": [sp.w, sp.h],
        "frames": sp.n_frames,
        "durations_ms": [f.duration for f in sp.frames],
        "tags": dict(sp.tags),
    }
    return sp, info


def asset_job(kind: str, req: dict[str, Any], job: dict[str, Any]) -> dict[str, Any]:
    started = time.perf_counter()
    name = req["name"]
    source = req.get("source", "template")
    target_rel, target = _target_dir(kind, name, req.get("output_dir"))
    staging = engine.staging_for(job["job_id"])

    default = DEFAULTS[kind]
    export_opts = {
        "scale": int(req.get("scale") or default["scale"]),
        "formats": req.get("formats") or default["formats"],
        "layout": req.get("sheet_layout", "grid"),
        "padding": int(req.get("sheet_padding", 1)),
    }

    art: dict[str, Any]
    if source == "template":
        tpl_name = req.get("template") or kind
        _log(job, f"template={tpl_name} params={json.dumps(req.get('params') or {}, ensure_ascii=False)}")
        art = templates.get(tpl_name)(dict(req.get("params") or {}), staging, name, export_opts)
    elif source == "build_script":
        art = _run_script(req, staging, job, name, export_opts)
    elif source == "source_image":
        if not req.get("source_image"):
            raise BadRequest("source=source_image 时必须提供 source_image 路径", "MISSING_INPUT")
        sp, art = _cleanup_from_image(req, job)
        exported = export_sprite(sp, staging, name, scale=export_opts["scale"],
                                 formats=set(export_opts["formats"]),
                                 layout=export_opts["layout"], padding=export_opts["padding"])
        sp.before_after(str(staging / f"{name}_before_after.png"), scale=min(export_opts["scale"], 8))
        exported["files"].append(f"{name}_before_after.png")
        art["exported"] = exported["files"]
        art["warnings"] = exported["warnings"]
        art["stats"] = sprite_stats(sp)
    else:  # pragma: no cover - schema restricts this
        raise BadRequest(f"未知 source {source!r}", "INVALID_SOURCE")

    pngs = _png_files(staging)
    if not pngs:
        raise BadRequest("任务未产出 PNG 资产", "NO_OUTPUT")

    promoted = _publish(staging, target, req, job)
    _log(job, f"published -> {target_rel}")

    files = [engine.describe_file(p, settings.asset_root) for p in _files_in(target)]
    art.setdefault("art_origin", "self_implemented_template")
    param_echo = {"source": source, "template": art.get("template"),
                  "params": req.get("params") or {}, "clean": req.get("clean")}
    art["params"] = param_echo
    meta = _build_meta(kind, name, job, art, target_rel, files)
    if req.get("metadata"):
        meta["custom"] = req["metadata"]
    meta_written = _write_meta(kind, name, meta)

    checks = validate_image(target / f"{name}.png") if (target / f"{name}.png").exists() else []
    return {
        "asset": {
            "name": name,
            "kind": kind,
            "dir": target_rel,
            "primary": f"{target_rel}/{name}.png",
        },
        "art_origin": art.get("art_origin"),
        "template": art.get("template"),
        "canvas": art.get("canvas"),
        "frames": art.get("frames"),
        "durations_ms": art.get("durations_ms"),
        "tags": art.get("tags"),
        "palette": art.get("palette"),
        "stats": art.get("stats"),
        "warnings": art.get("warnings", []),
        "outputs": files,
        "metadata": meta_written,
        "promoted": promoted,
        "script": art.get("script"),
        "pipeline": art.get("pipeline"),
        "validation": checks,
        "duration_ms": int((time.perf_counter() - started) * 1000),
    }


def _run_script(req: dict[str, Any], staging: Path, job: dict[str, Any], name: str,
                export_opts: dict[str, Any]) -> dict[str, Any]:
    script = req.get("build_script")
    if not script and req.get("build_script_path"):
        try:
            p = engine.resolve_input(req["build_script_path"])
        except PathSafetyError as exc:
            raise BadRequest(str(exc), "UNSAFE_PATH") from exc
        if p.suffix.lower() != ".py":
            raise BadRequest("build_script_path 必须是 .py 文件", "INVALID_SCRIPT")
        script = p.read_text(encoding="utf-8")
    if not script:
        raise BadRequest("source=build_script 时必须提供 build_script 或 build_script_path", "MISSING_INPUT")

    work = staging
    _log(job, f"running build script ({len(script)} bytes)")
    run = run_build_script(script, work)
    (staging / "run.log").write_text(
        f"returncode={run['returncode']} timed_out={run['timed_out']}\n"
        f"--- stdout ---\n{run['stdout']}\n--- stderr ---\n{run['stderr']}\n",
        encoding="utf-8")
    if run["timed_out"]:
        raise ApiError(504, "JOB_TIMEOUT", f"脚本执行超时（>{settings.job_timeout_s}s）")
    if run["returncode"] != 0:
        raise ApiError(422, "SCRIPT_FAILED",
                       "像素脚本执行失败", {"returncode": run["returncode"],
                                            "stderr": run["stderr"][-4000:],
                                            "stdout": run["stdout"][-2000:]})
    if not _png_files(staging):
        raise ApiError(422, "SCRIPT_NO_PNG",
                       "脚本执行成功但没有输出 PNG（脚本需调用 save_png / save_spritesheet）",
                       {"stdout": run["stdout"][-2000:]})

    info = {"art_origin": "upstream_build_script", "template": None,
            "canvas": None, "frames": None, "durations_ms": None, "tags": None,
            "palette": None, "stats": None, "warnings": [],
            "script": {"bytes": run["script_bytes"], "duration_ms": run["duration_ms"],
                       "returncode": run["returncode"], "stdout": run["stdout"][-2000:]}}
    sheet_json = next(iter(sorted(staging.glob("*_sheet.json"))), None)
    if sheet_json:
        try:
            data = json.loads(sheet_json.read_text(encoding="utf-8"))
            info["frames"] = len(data.get("frames", []))
            info["durations_ms"] = [f.get("duration") for f in data.get("frames", [])][:32]
            info["tags"] = data.get("meta", {}).get("frameTags", [])
            size = data.get("meta", {}).get("size") or {}
            info["canvas"] = [size.get("w"), size.get("h")]
        except ValueError:
            pass
    if not info["canvas"]:
        first = _png_files(staging)[0]
        try:
            with engine.Image.open(first) as im:
                info["canvas"] = list(im.size)
        except Exception:  # noqa: BLE001
            info["canvas"] = None
    return info


# --------------------------------------------------------------------------- sheets
def _slice_sheet(path: Path, fw: int, fh: int, cols: int | None, rows: int | None,
                 frame_count: int | None = None) -> tuple[list[Any], int, int]:
    with engine.Image.open(path) as im:
        src = im.convert("RGBA")
    w, h = src.size
    c = cols or w // fw
    r = rows or h // fh
    if c < 1 or r < 1:
        raise BadRequest("帧尺寸大于图片尺寸", "INVALID_FRAME_SIZE")
    if c * fw > w or r * fh > h:
        raise BadRequest(f"帧网格越界：{c}x{r} 帧 @{fw}x{fh} 超出图片 {w}x{h}", "INVALID_FRAME_SIZE")
    frames = []
    for ry in range(r):
        for cx in range(c):
            frames.append(src.crop((cx * fw, ry * fh, cx * fw + fw, ry * fh + fh)).copy())
    if frame_count:
        frames = frames[:frame_count]
    return frames, c, r


def _sprite_from_frames(frames: list[Any], fw: int, fh: int) -> Any:
    sp = engine.ps.Sprite(fw, fh)
    sp.frames[0].cels["main"] = frames[0]
    for img in frames[1:]:
        sp.add_frame(copy=False)
        sp.frames[sp.current_frame - 1].cels["main"] = img
    return sp


def sheet_job(req: dict[str, Any], job: dict[str, Any]) -> dict[str, Any]:
    name = req["name"]
    try:
        src = engine.resolve_input(req["input"])
    except PathSafetyError as exc:
        raise BadRequest(str(exc), "UNSAFE_PATH") from exc
    target_rel, target = _target_dir("animation", name, req.get("output_dir") or f"spritesheets/{name}")
    staging = engine.staging_for(job["job_id"])

    frames, cols, rows = _slice_sheet(src, req["frame_width"], req["frame_height"],
                                      req.get("cols"), req.get("rows"), req.get("frame_count"))
    sp = _sprite_from_frames(frames, req["frame_width"], req["frame_height"])
    sp.set_duration(int(req.get("duration_ms", 100)), frames=list(range(1, sp.n_frames + 1)))
    sp.tag("loop", 1, sp.n_frames)

    sp.save_spritesheet(str(staging / f"{name}_sheet.png"), layout=req.get("layout", "horizontal"),
                        scale=int(req.get("scale", 1)), padding=int(req.get("padding", 0)))
    sp.save_png(str(staging / f"{name}_frames.png"), scale=1)
    if sp.n_frames > 1:
        sp.save_gif(str(staging / f"{name}.gif"), scale=min(int(req.get("scale", 1)) * 2, 8))
    sp.preview(str(staging / f"{name}_preview.png"), scale=4)

    promoted = _publish(staging, target, req, job)
    files = [engine.describe_file(p, settings.asset_root) for p in _files_in(target)]
    art = {
        "art_origin": "upstream_engine_repack",
        "canvas": [req["frame_width"], req["frame_height"]],
        "frames": sp.n_frames,
        "durations_ms": [f.duration for f in sp.frames],
        "tags": dict(sp.tags),
        "stats": sprite_stats(sp),
        "params": {"input": req["input"], "grid": [cols, rows]},
    }
    meta = _write_meta("spritesheet", name, _build_meta("spritesheet", name, job, art, target_rel, files))
    return {
        "asset": {"name": name, "kind": "spritesheet", "dir": target_rel,
                  "primary": f"{target_rel}/{name}_sheet.png"},
        "grid": {"cols": cols, "rows": rows, "frame_size": [req["frame_width"], req["frame_height"]],
                 "frames": sp.n_frames},
        "outputs": files,
        "metadata": meta,
        "promoted": promoted,
        "validation": validate_image(target / f"{name}_sheet.png"),
    }


def animation_job(req: dict[str, Any], job: dict[str, Any]) -> dict[str, Any]:
    name = req["name"]
    try:
        src = engine.resolve_input(req["input"])
    except PathSafetyError as exc:
        raise BadRequest(str(exc), "UNSAFE_PATH") from exc
    target_rel, target = _target_dir("animation", name, req.get("output_dir") or f"animations/{name}")
    staging = engine.staging_for(job["job_id"])

    frames, cols, rows = _slice_sheet(src, req["frame_width"], req["frame_height"],
                                      req.get("cols"), req.get("rows"), req.get("frame_count"))
    sp = _sprite_from_frames(frames, req["frame_width"], req["frame_height"])

    if req.get("fps"):
        frame_ms = int(round(1000 / float(req["fps"])))
        durations = [frame_ms] * sp.n_frames
    elif isinstance(req.get("durations_ms"), list):
        durations = [int(v) for v in req["durations_ms"]]
        if len(durations) < sp.n_frames:
            durations += [durations[-1]] * (sp.n_frames - len(durations))
    else:
        durations = [int(req.get("durations_ms") or 100)] * sp.n_frames
    for i, ms in enumerate(durations[: sp.n_frames], start=1):
        sp.set_duration(ms, frames=[i])
    tag = req.get("tag", "loop")
    sp.tag(tag, 1, sp.n_frames)

    gscale = int(req.get("gif_scale", 4))
    sp.save_gif(str(staging / f"{name}.gif"), scale=gscale, tag=tag, loop=int(req.get("loop", 0)))
    sp.save_spritesheet(str(staging / f"{name}_sheet.png"), layout="horizontal", padding=1)
    sp.preview(str(staging / f"{name}_preview.png"), scale=min(gscale, 8))
    sp.save_png(str(staging / f"{name}_frame1.png"))

    promoted = _publish(staging, target, req, job)
    files = [engine.describe_file(p, settings.asset_root) for p in _files_in(target)]
    art = {
        "art_origin": "upstream_engine_animation",
        "canvas": [req["frame_width"], req["frame_height"]],
        "frames": sp.n_frames,
        "durations_ms": durations[: sp.n_frames],
        "tags": dict(sp.tags),
        "stats": sprite_stats(sp),
        "params": {"input": req["input"], "grid": [cols, rows], "fps": req.get("fps")},
    }
    meta = _write_meta("animation", name, _build_meta("animation", name, job, art, target_rel, files))
    gif_info = next((f for f in files if f["path"].endswith(".gif")), None)
    return {
        "asset": {"name": name, "kind": "animation", "dir": target_rel,
                  "primary": f"{target_rel}/{name}.gif"},
        "grid": {"cols": cols, "rows": rows, "frames": sp.n_frames},
        "durations_ms": durations[: sp.n_frames],
        "avg_fps": round(1000 / (sum(durations[: sp.n_frames]) / sp.n_frames), 2),
        "gif": gif_info,
        "outputs": files,
        "metadata": meta,
        "promoted": promoted,
        "validation": validate_image(target / f"{name}_sheet.png"),
    }


# --------------------------------------------------------------------------- transform
def transform_job(req: dict[str, Any], job: dict[str, Any]) -> dict[str, Any]:
    name = req["name"]
    try:
        src = engine.resolve_input(req["input"])
    except PathSafetyError as exc:
        raise BadRequest(str(exc), "UNSAFE_PATH") from exc
    target_rel, target = _target_dir("transform", name, req.get("output_dir") or f"transforms/{name}")
    staging = engine.staging_for(job["job_id"])

    with engine.Image.open(src) as im:
        img = im.convert("RGBA")
    src_size = list(img.size)
    crop = req.get("crop")
    if crop:
        x, y, cw, ch = (int(v) for v in crop)
        if cw < 1 or ch < 1 or x < 0 or y < 0 or x + cw > img.width or y + ch > img.height:
            raise BadRequest(f"crop {crop} 越界（图片 {img.width}x{img.height}）", "INVALID_CROP")
        img = img.crop((x, y, x + cw, y + ch))

    sp = engine.ps.Sprite(img.width, img.height)
    sp.frames[0].cels["main"] = img
    if req.get("palette"):
        if engine.palette_colors(req["palette"]) is None:
            raise BadRequest(f"未知调色板 {req['palette']!r}", "UNKNOWN_PALETTE")
        sp.to_palette(req["palette"], dither=False)

    scale = int(req.get("scale", 1))
    sp.save_png(str(staging / f"{name}.png"))
    if scale > 1:
        sp.save_png(str(staging / f"{name}@{scale}x.png"), scale=scale)
    sp.save_spritesheet(str(staging / f"{name}_sheet.png"), layout="grid", padding=1)

    promoted = _publish(staging, target, req, job)
    files = [engine.describe_file(p, settings.asset_root) for p in _files_in(target)]
    art = {
        "art_origin": "self_implemented_transform",
        "canvas": [img.width, img.height],
        "frames": 1,
        "durations_ms": [sp.frames[0].duration],
        "tags": {},
        "stats": sprite_stats(sp),
        "params": {"input": req["input"], "crop": crop, "palette": req.get("palette"),
                   "source_size": src_size},
    }
    meta = _write_meta("transform", name, _build_meta("transform", name, job, art, target_rel, files))
    out = [engine.describe_file(p, settings.asset_root) for p in _files_in(target)]
    primary = next((o for o in out if o["path"].endswith(f"{name}.png")), None)
    return {
        "asset": {"name": name, "kind": "transform", "dir": target_rel,
                  "primary": f"{target_rel}/{name}.png"},
        "source_size": src_size,
        "output_size": [img.width, img.height],
        "crop": crop,
        "scale": scale,
        "palette": req.get("palette"),
        "outputs": files,
        "metadata": meta,
        "promoted": promoted,
        "validation": validate_image(target / f"{name}.png") if primary else [],
    }


# --------------------------------------------------------------------------- validation
def _add(checks: list[dict], cid: str, level: str, ok: bool, detail: str) -> None:
    checks.append({"id": cid, "level": level, "passed": bool(ok), "detail": detail})


def validate_image(path: Path) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    if not path.exists():
        _add(checks, "file_exists", "error", False, f"文件不存在：{path.name}")
        return checks
    size = path.stat().st_size
    _add(checks, "file_exists", "error", True, f"{path.name} ({size} bytes)")
    try:
        with engine.Image.open(path) as im:
            fmt, (w, h), mode = im.format, im.size, im.mode
            rgba = im.convert("RGBA")
    except Exception as exc:  # noqa: BLE001
        _add(checks, "readable", "error", False, f"无法解析图片：{exc}")
        return checks
    _add(checks, "format", "info", True, f"format={fmt}, mode={mode}")
    _add(checks, "dimensions", "info", w >= 1 and h >= 1, f"{w}x{h}")
    alpha = rgba.getchannel("A")
    lo, hi = alpha.getextrema()
    has_alpha = lo < 255
    _add(checks, "alpha_channel", "info", "A" in mode or has_alpha,
         "含 alpha 通道" if ("A" in mode or has_alpha) else "无 alpha 通道（RGB 图）")
    semi = sum(1 for *_x, a in rgba.getdata() if 0 < a < 255)
    _add(checks, "binary_alpha", "warning", semi == 0,
         "alpha 为二值" if semi == 0 else f"{semi} 个半透明像素（像素画通常应为二值 alpha）")
    colors = len({p for p in rgba.getdata() if p[3] > 0})
    _add(checks, "color_count", "info", colors > 0, f"{colors} 种不透明颜色")
    if engine.ps is not None:
        scale = engine.ps.detect_scale(rgba)
        _add(checks, "pixel_grid", "warning", scale == 1,
             "已是 1x 母版" if scale == 1 else f"检测到 {scale}x 整数放大，疑似展示图而非母版")
    bpp = size / max(1, w * h)
    _add(checks, "file_size", "warning", bpp <= 40,
         f"{bpp:.1f} bytes/px" + ("" if bpp <= 40 else "（偏大，可能不是索引化像素图）"))
    # 4-neighbour isolated pixels (classic pixel-art defect)
    px = rgba.load()
    iso = 0
    for y in range(0, h):
        for x in range(0, w):
            if px[x, y][3] > 0:
                if not any(0 <= x + dx < w and 0 <= y + dy < h and px[x + dx, y + dy][3] > 0
                           for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))):
                    iso += 1
    _add(checks, "isolated_pixels", "warning", iso == 0,
         "无孤立像素" if iso == 0 else f"{iso} 个孤立像素（噪声/毛刺）")
    return checks


def validate_request(req: dict[str, Any]) -> dict[str, Any]:
    try:
        path = engine.resolve_input(req["path"])
    except PathSafetyError as exc:
        raise BadRequest(str(exc), "UNSAFE_PATH") from exc
    checks = validate_image(path)
    expect = req.get("expect") or {}

    with engine.Image.open(path) as im:
        fmt, (w, h), mode = im.format, im.size, im.mode
        rgba = im.convert("RGBA")
    alpha = rgba.getchannel("A")
    lo, hi = alpha.getextrema()
    colors = len({p for p in rgba.getdata() if p[3] > 0})

    if expect.get("format") and expect["format"] != "ANY":
        _add(checks, "expect_format", "error", fmt == expect["format"],
             f"期望 {expect['format']}，实际 {fmt}")
    if expect.get("width") or expect.get("height"):
        ok = (expect.get("width") in (None, w)) and (expect.get("height") in (None, h))
        _add(checks, "expect_size", "error", ok,
             f"期望 {expect.get('width')}x{expect.get('height')}，实际 {w}x{h}")
    if expect.get("transparent") is not None:
        ok = (lo < 255) == bool(expect["transparent"])
        _add(checks, "expect_transparent", "error", ok,
             f"期望{'有' if expect['transparent'] else '无'}透明像素，实际{'有' if lo < 255 else '无'}")
    if expect.get("max_colors"):
        ok = colors <= int(expect["max_colors"])
        _add(checks, "expect_max_colors", "error", ok,
             f"期望 ≤{expect['max_colors']} 色，实际 {colors}")
    if expect.get("frame_width") and expect.get("frame_height"):
        fw, fh = int(expect["frame_width"]), int(expect["frame_height"])
        if req.get("sheet_json"):
            # padded sheets are legitimate: the JSON frame rects are authoritative
            _add(checks, "expect_frame_grid", "info", True,
                 f"图片 {w}x{h}，帧 {fw}x{fh}（提供 sheet_json，按 JSON 帧矩形校验，不要求整除）")
        else:
            ok = w % fw == 0 and h % fh == 0
            _add(checks, "expect_frame_grid", "error", ok,
                 f"{w}x{h} / {fw}x{fh} = {w // fw}x{h // fh} 帧"
                 if ok else f"{w}x{h} 不能被 {fw}x{fh} 整除")

    if req.get("sheet_json"):
        try:
            jp = engine.resolve_input(req["sheet_json"])
        except PathSafetyError as exc:
            raise BadRequest(str(exc), "UNSAFE_PATH") from exc
        try:
            data = json.loads(jp.read_text(encoding="utf-8"))
            frames = data.get("frames") or []
            meta_size = (data.get("meta") or {}).get("size") or {}
            ok_size = meta_size.get("w") in (None, w) and meta_size.get("h") in (None, h)
            _add(checks, "sheet_json_size", "error", ok_size,
                 f"JSON meta.size={meta_size}, 图片={w}x{h}")
            add_ok = all(0 <= f["frame"]["x"] and f["frame"]["x"] + f["frame"]["w"] <= w
                         and 0 <= f["frame"]["y"] and f["frame"]["y"] + f["frame"]["h"] <= h
                         for f in frames if "frame" in f)
            _add(checks, "sheet_json_bounds", "error", add_ok,
                 f"{len(frames)} 帧，坐标{'均在' if add_ok else '有越界'}")
            if expect.get("frame_width") and expect.get("frame_height"):
                fw, fh = int(expect["frame_width"]), int(expect["frame_height"])
                size_ok = all(f["frame"]["w"] == fw and f["frame"]["h"] == fh
                              for f in frames if "frame" in f)
                _add(checks, "sheet_json_frame_size", "error", size_ok,
                     f"JSON 帧尺寸{'均' if size_ok else '并非全部'}为 {fw}x{fh}")
            _add(checks, "sheet_json_frames", "info", len(frames) > 0, f"{len(frames)} 帧定义")
        except (OSError, ValueError) as exc:
            _add(checks, "sheet_json_readable", "error", False, f"JSON 无法解析：{exc}")

    errors = sum(1 for c in checks if c["level"] == "error" and not c["passed"])
    warnings = sum(1 for c in checks if c["level"] == "warning" and not c["passed"])
    return {
        "path": res_rel(path),
        "image": {"format": fmt, "size": [w, h], "mode": mode, "colors": colors,
                  "has_transparency": lo < 255},
        "checks": checks,
        "verdict": {"passed": errors == 0, "errors": errors, "warnings": warnings},
    }


def res_rel(path: Path) -> str:
    try:
        return path.relative_to(settings.asset_root).as_posix()
    except ValueError:
        try:
            return "temp/" + path.relative_to(settings.temp_root).as_posix()
        except ValueError:
            return str(path)
