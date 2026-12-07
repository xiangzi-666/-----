"""Adapter around the vendored Pixel Art Studio engine + output bookkeeping."""
from __future__ import annotations

import hashlib
import json
import shutil
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

from .config import settings
from .errors import Conflict
from .paths import PathSafetyError, rel_to_root, resolve_under

# --- make the vendored engine importable -----------------------------------
_SCRIPTS = settings.engine_scripts
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

try:  # pragma: no cover - import failure is reported by /capabilities and startup check
    import pixelstudio as ps  # type: ignore
    from PIL import Image, __version__ as PIL_VERSION  # type: ignore
    _ENGINE_ERROR = None
except Exception as exc:  # noqa: BLE001
    ps = None  # type: ignore
    Image = None  # type: ignore
    PIL_VERSION = "unknown"
    _ENGINE_ERROR = f"{type(exc).__name__}: {exc}"

try:  # LPC layout adapter is optional (only humanoid sheets need it)
    import lpc as lpc_mod  # type: ignore
except Exception:  # noqa: BLE001
    lpc_mod = None


def engine_ready() -> bool:
    return ps is not None


def engine_error() -> str | None:
    return _ENGINE_ERROR


def engine_info() -> dict[str, Any]:
    import fastapi
    import uvicorn

    return {
        "python": sys.version.split()[0],
        "fastapi": fastapi.__version__,
        "uvicorn": uvicorn.__version__,
        "pillow": PIL_VERSION,
        "pixel_art_studio": {
            "version": getattr(ps, "__version__", "unknown") if ps else "unavailable",
            "root": str(settings.vendor_root),
            "license": "MIT",
            "engine_module": "pixelstudio.py",
            "lpc_adapter": lpc_mod is not None,
            "import_error": _ENGINE_ERROR,
        },
    }


def palette_names() -> list[str]:
    return sorted(ps.PALETTES) if ps else []


def palette_colors(name: str) -> list[str] | None:
    if not ps or name not in ps.PALETTES:
        return None
    return [ps.rgba2hex(ps.hex2rgba(c)) for c in ps.PALETTES[name]]


# --------------------------------------------------------------------------- outputs
def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def describe_file(path: Path, asset_root: Path) -> dict[str, Any]:
    info: dict[str, Any] = {
        "path": rel_to_root(asset_root, path),
        "container_path": str(path),
        "size_bytes": path.stat().st_size,
        "sha256": _sha256(path),
    }
    suffix = path.suffix.lower()
    info["kind"] = {
        ".png": "png", ".gif": "gif", ".json": "json", ".py": "script",
        ".md": "markdown", ".txt": "text",
    }.get(suffix, suffix.lstrip(".") or "file")
    if suffix in (".png", ".gif") and Image is not None:
        try:
            with Image.open(path) as im:
                info["format"] = im.format
                info["width"], info["height"] = im.size
                info["mode"] = im.mode
                if im.format == "GIF":
                    info["frames"] = getattr(im, "n_frames", 1)
                elif im.format == "PNG":
                    info["has_transparency"] = (
                        "A" in im.getbands()
                        and im.convert("RGBA").getextrema()[3][0] < 255
                    )
        except Exception as exc:  # noqa: BLE001
            info["image_error"] = f"{type(exc).__name__}: {exc}"
    return info


def promote(staging: Path, target: Path, *, asset_root: Path, versions_dir: Path,
            overwrite: bool, job_id: str) -> dict[str, Any]:
    """Move a finished staging dir into the asset tree, never silently clobbering."""
    files = [p for p in staging.rglob("*") if p.is_file()]
    if not files:
        raise Conflict("任务没有产生任何文件", {"staging": str(staging)})

    previous_version = None
    if target.exists():
        existing = [p for p in target.rglob("*") if p.is_file()]
        if existing and not overwrite:
            raise Conflict(
                "目标目录已存在资产，拒绝覆盖；如确需更新请传 overwrite=true（旧版本会归档到 .versions/）",
                {"target": rel_to_root(asset_root, target), "files": len(existing)},
            )
        if existing:
            stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
            backup = versions_dir / rel_to_root(asset_root, target) / f"{stamp}-{job_id}"
            backup.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(target), str(backup))
            previous_version = rel_to_root(asset_root, backup)
        else:
            shutil.rmtree(target, ignore_errors=True)

    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(staging), str(target))
    return {
        "target": rel_to_root(asset_root, target),
        "previous_version": previous_version,
        "file_count": len(files),
    }


def write_metadata(kind: str, name: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Write assets/metadata/<kind>/<name>.json (single source of truth for the Godot side)."""
    target = resolve_under(settings.metadata_dir, f"{kind}/{name}.json", label="metadata path")
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".json.tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
    tmp.replace(target)
    return {"path": rel_to_root(settings.asset_root, target), "container_path": str(target)}


def resolve_input(request_path: str) -> Path:
    """Resolve a client-supplied input path against assets first, then temp."""
    errors: list[str] = []
    for root in (settings.asset_root, settings.temp_root):
        try:
            p = resolve_under(root, request_path, label="input path")
        except PathSafetyError as exc:
            raise
        if p.exists() and p.is_file():
            return p
        errors.append(str(p))
    raise PathSafetyError(f"输入文件不存在：{request_path}（尝试过 {errors}）")


def staging_for(job_id: str) -> Path:
    path = settings.staging_dir / job_id
    if path.exists():
        shutil.rmtree(path, ignore_errors=True)
    path.mkdir(parents=True, exist_ok=True)
    return path


__all__ = [
    "ps", "lpc_mod", "Image", "engine_ready", "engine_error", "engine_info",
    "palette_names", "palette_colors", "describe_file", "promote",
    "write_metadata", "resolve_input", "staging_for",
]
