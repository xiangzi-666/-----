"""Delivery layer — turn a registered asset into a verifiable bundle in the
Windows/Docker exchange directory (``/exchange/outbox``).

Design constraints (see docs/DELIVERY.md):
  * the Godot project is NEVER mounted into this container;
  * a bundle only becomes visible when its directory rename into ``outbox`` succeeds,
    so a crash leaves at most a directory under ``.staging`` (never a half bundle);
  * every file carries size + sha256, the manifest carries a self hash, and the whole
    bundle carries a deterministic content hash that the Windows importer recomputes;
  * bundle paths are built from validated IDs, never from client-supplied paths, and
    are re-validated on read.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import struct
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from .config import settings
from .errors import ApiError, BadRequest, Conflict, NotFound
from .registry import (CATEGORIES, collect_files, now_iso, parse_asset_id, registry,
                       sha256_file, tree_hash)

SCHEMA = "asset-delivery/1"
BUNDLE_RE = re.compile(r"^[a-f0-9]{12}$")
FILE_PATH_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$")

ROLE_BY_SUFFIX = (
    ("_sheet.png", "spritesheet_png"),
    ("_sheet.json", "spritesheet_json"),
    ("_preview.png", "preview"),
    ("_before_after.png", "preview"),
    ("_silhouette.png", "preview"),
    ("_palette.png", "preview"),
    ("_frames.png", "preview"),
    ("_frame1.png", "preview"),
)
PREVIEW_MARKERS = ("@",)


def _json_bytes(obj: Any) -> bytes:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":")).encode("utf-8")


def manifest_self_hash(body: dict[str, Any]) -> str:
    clone = {k: v for k, v in body.items() if k != "integrity"}
    return hashlib.sha256(_json_bytes(clone)).hexdigest()


def png_size(path: Path) -> tuple[int, int] | None:
    """Read PNG IHDR without decoding the pixels (works on host and in container)."""
    try:
        with open(path, "rb") as fh:
            head = fh.read(33)
    except OSError:
        return None
    if len(head) < 33 or head[:8] != b"\x89PNG\r\n\x1a\n" or head[12:16] != b"IHDR":
        return None
    w, h = struct.unpack(">II", head[16:24])
    return int(w), int(h)


def _classify(name: str, filename: str) -> str:
    if filename == f"{name}.png":
        return "primary"
    for suffix, role in ROLE_BY_SUFFIX:
        if filename.endswith(suffix):
            return role
    if filename.endswith(".png") and any(m in filename for m in PREVIEW_MARKERS):
        return "preview_scaled"
    if filename.endswith(".gif"):
        return "preview_animation"
    if filename.endswith(".py"):
        return "source_script"
    if filename.endswith(".json"):
        return "data"
    return "other"


def _safe_manifest_path(path: str) -> list[str]:
    """Manifest paths are always exactly <category>/<name>/<filename>."""
    if not isinstance(path, str) or "\x00" in path:
        raise ValueError("path is not a string")
    if path.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", path):
        raise ValueError("absolute path")
    parts = path.replace("\\", "/").split("/")
    if len(parts) != 3 or any(p in ("", ".", "..") for p in parts):
        raise ValueError(f"path must have exactly 3 segments: {path!r}")
    if parts[0] not in CATEGORIES:
        raise ValueError(f"unknown category in path: {parts[0]!r}")
    for seg in parts[1:]:
        if not FILE_PATH_RE.match(seg):
            raise ValueError(f"unsafe path segment: {seg!r}")
    return parts


def _read_asset_metadata(entry: dict[str, Any]) -> dict[str, Any] | None:
    """Best-effort read of the existing per-asset metadata JSON (assets/metadata/...)."""
    kind_dir = {"characters": "character", "scenes": "scene", "props": "prop",
                "animations": "animation", "spritesheets": "spritesheet",
                "transforms": "transform"}.get(entry["source_dir"].split("/")[0])
    if not kind_dir:
        return None
    p = settings.metadata_dir / kind_dir / f"{entry['name']}.json"
    if not p.exists():
        return None
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _verify_gate(entry: dict[str, Any], content_hash: str, approved_hash: str | None) -> None:
    if settings.delivery_require_approval and approved_hash != content_hash:
        raise ApiError(
            409, "NOT_APPROVED",
            "当前内容尚未审核通过（内容一旦变化，旧审核自动失效）",
            {"asset_id": entry["id"], "current_hash": content_hash,
             "approved_hash": approved_hash,
             "action": f"POST /assets/approve {{\"asset_id\": \"{entry['id']}\", \"reviewer\": \"...\"}}"})


def _check_exchange() -> None:
    if not settings.ensure_exchange():
        raise ApiError(503, "EXCHANGE_UNAVAILABLE",
                       f"交换目录不可写：{settings.exchange_root}。"
                       "检查 docker-compose 的 /exchange bind mount 与 Windows 侧目录权限。",
                       {"exchange_root": str(settings.exchange_root)})


def cleanup_staging(max_age_hours: int = 24) -> int:
    """Remove abandoned staging dirs (crash leftovers). Never touches outbox."""
    root = settings.exchange_staging
    if not root.is_dir():
        return 0
    cutoff = datetime.now().timestamp() - max_age_hours * 3600
    removed = 0
    for p in root.iterdir():
        try:
            if p.is_dir() and p.stat().st_mtime < cutoff:
                shutil.rmtree(p, ignore_errors=True)
                removed += 1
        except OSError:
            continue
    return removed


def _bundle_id(asset_id: str, version: int, content_hash: str) -> str:
    return hashlib.sha256(f"{asset_id}@{version}\n{content_hash}".encode()).hexdigest()[:12]


def _write_file(dst: Path, data: bytes) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    with open(dst, "wb") as fh:
        fh.write(data)
        fh.flush()
        os.fsync(fh.fileno())


def _copy_file(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    with open(src, "rb") as fin, open(dst, "wb") as fout:
        shutil.copyfileobj(fin, fout, 1 << 20)
        fout.flush()
        os.fsync(fout.fileno())
    shutil.copystat(src, dst)


def _duplicates(content_hash: str, asset_id: str,
                entries: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "assets": [d for d in registry.find_by_hash(content_hash) if d["id"] != asset_id],
        "files": registry.find_file_duplicates(entries, asset_id),
    }


def export_bundle(asset_id: str, *, note: str | None = None,
                  target_project: str | None = None) -> dict[str, Any]:
    _check_exchange()
    cleanup_staging()

    with registry.lock:
        plan = registry.prepare_delivery(asset_id)
        entry = plan["record"]
        # prepare_delivery already enforces approval; keep the explicit gate for clarity
        approved = (entry.get("approved") or {}).get("hash")
        _verify_gate(entry, plan["content_hash"], approved)

        version = int(plan["version"])
        content_hash = plan["content_hash"]
        bundle_id = _bundle_id(asset_id, version, content_hash)
        outbox = settings.exchange_outbox
        final_dir = outbox / bundle_id

        if final_dir.exists():
            existing = verify_bundle(bundle_id, raise_on_missing=False)
            if existing.get("ok") and existing.get("asset_id") == asset_id \
                    and existing.get("version") == version \
                    and existing.get("content_hash") == content_hash:
                return {
                    "asset": {"id": asset_id, "version": version},
                    "bundle_id": bundle_id,
                    "reused": True,
                    "duplicate": True,
                    "manifest": str(final_dir / "manifest.json"),
                    "godot": existing.get("godot"),
                }
            raise Conflict(
                "同内容的 bundle 目录已存在但校验不通过，拒绝覆盖；请人工检查或清理",
                {"bundle_id": bundle_id, "path": str(final_dir),
                 "verify": existing.get("checks", [])[:8]})

        staging = settings.exchange_staging / f"{bundle_id}-{uuid.uuid4().hex[:6]}"
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        staging.mkdir(parents=True, exist_ok=False)

        files_meta: list[dict[str, Any]] = []
        for src in plan["files"]:
            rel = src.relative_to(plan["source"]).as_posix()
            manifest_path = f"{entry['category']}/{entry['name']}/{rel}"
            try:
                _safe_manifest_path(manifest_path)
            except ValueError as exc:  # pragma: no cover - defensive
                raise Conflict("源文件名不满足交付命名规则", {"file": rel, "reason": str(exc)})
            dst = staging / "files" / manifest_path
            _copy_file(src, dst)
            item = {
                "path": manifest_path,
                "size_bytes": dst.stat().st_size,
                "sha256": sha256_file(dst),
                "role": _classify(entry["name"], rel),
            }
            if rel.lower().endswith(".png"):
                size = png_size(dst)
                if not size:
                    raise Conflict("PNG 无法解析（IHDR 损坏）", {"file": rel})
                item["width"], item["height"] = size
            files_meta.append(item)

        # content hash is recomputed from the *staged* bytes: this is what the importer
        # will see. Paths are normalised to asset-relative form (strip category/name)
        # so the hash equals the registry's tree_hash(source_dir).
        digest = hashlib.sha256()
        for f in sorted(files_meta, key=lambda x: x["path"]):
            rel = "/".join(f["path"].split("/")[2:])
            digest.update(f"{rel}\x00{f['size_bytes']}\x00{f['sha256']}\n".encode())
        staged_hash = digest.hexdigest()
        if staged_hash != content_hash:  # pragma: no cover - concurrent modification
            raise Conflict("导出过程中源文件被修改，请重试", {"asset_id": asset_id})

        primary = next((f for f in files_meta if f["role"] == "primary"), None)
        if primary is None:
            primary = next((f for f in files_meta if f["path"].lower().endswith(".png")), None)
        if primary is None:
            raise Conflict("资产没有 PNG 主资源", {"asset_id": asset_id})
        sheet_png = next((f for f in files_meta if f["role"] == "spritesheet_png"), None)
        sheet_json = next((f for f in files_meta if f["role"] == "spritesheet_json"), None)

        metadata = _read_asset_metadata(entry) or {}
        art = metadata.get("art") or {}
        canvas = art.get("canvas") or ([primary.get("width"), primary.get("height")]
                                       if primary.get("width") else None)
        durations = art.get("durations_ms") or []
        frames = art.get("frames")
        if frames is None and sheet_json is not None:
            try:
                sj = json.loads((staging / "files" / sheet_json["path"]).read_text("utf-8"))
                frames = len(sj.get("frames") or [])
            except (OSError, ValueError):
                frames = None
        avg_ms = round(sum(durations) / len(durations), 3) if durations else None

        res_dir = f"res://assets/delivered/{entry['category']}/{entry['name']}/v{version}"
        godot = {
            "res_dir": res_dir,
            "primary": f"{res_dir}/{Path(primary['path']).name}",
            "sheet_png": f"{res_dir}/{Path(sheet_png['path']).name}" if sheet_png else None,
            "sheet_json": f"{res_dir}/{Path(sheet_json['path']).name}" if sheet_json else None,
            "frames": frames,
            "durations_ms": durations or None,
            "canvas": canvas,
            "suggested_fps": (round(1000 / avg_ms, 2) if avg_ms else None),
            "texture_filter": "nearest",
            "import_note": "1x PNG 是母版；@Nx 仅预览。Godot 用 Nearest，整数缩放。",
        }

        duplicated = _duplicates(staged_hash, asset_id, files_meta)
        body: dict[str, Any] = {
            "schema": SCHEMA,
            "bundle_id": bundle_id,
            "created_at": now_iso(),
            "asset": {
                "id": asset_id,
                "category": entry["category"],
                "name": entry["name"],
                "display_name": entry.get("display_name") or entry["name"],
                "version": version,
                "tags": entry.get("tags") or [],
                "approved": entry.get("approved"),
                "metadata": metadata,
                "custom_metadata": entry.get("metadata") or {},
            },
            "source": {
                "dir": entry["source_dir"],
                "job_id": (entry.get("versions") or [{}])[-1].get("job_id")
                if not plan["reused"] else None,
                "art_origin": art.get("origin"),
            },
            "files": files_meta,
            "content_hash": staged_hash,
            "godot": godot,
            "target_project": target_project,
            "note": note or "",
            "duplicates": duplicated,
        }
        body["integrity"] = {"algorithm": "sha256", "manifest_sha256": manifest_self_hash(body)}
        _write_file(staging / "manifest.json",
                    json.dumps(body, ensure_ascii=False, indent=2).encode("utf-8"))

        outbox.mkdir(parents=True, exist_ok=True)
        try:
            os.replace(staging, final_dir)
        except OSError as exc:
            shutil.rmtree(staging, ignore_errors=True)
            raise ApiError(500, "BUNDLE_COMMIT_FAILED",
                           f"bundle 提交失败（未产生半成品）：{exc}",
                           {"bundle_id": bundle_id}) from exc
        _fsync_dir(outbox)

        view = registry.record_delivery(
            asset_id, version=version, content_hash=staged_hash, bundle_id=bundle_id,
            file_count=len(files_meta),
            job_id=(entry.get("versions") or [{}])[-1].get("job_id") if not plan["reused"] else None,
            files=[{"path": "/".join(f["path"].split("/")[2:]),
                    "size_bytes": f["size_bytes"], "sha256": f["sha256"]}
                   for f in files_meta])

        return {
            "asset": {"id": asset_id, "version": version,
                      "current_version": view["current_version"]},
            "bundle_id": bundle_id,
            "reused": False,
            "duplicate": bool(duplicated["assets"] or duplicated["files"]),
            "duplicates": duplicated,
            "content_hash": staged_hash,
            "file_count": len(files_meta),
            "manifest": str(final_dir / "manifest.json"),
            "godot": godot,
            "approved_by": (entry.get("approved") or {}).get("by"),
        }


def _fsync_dir(path: Path) -> None:
    """Best-effort directory fsync; bind mounts may not support it."""
    try:
        fd = os.open(path, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass


def verify_bundle(bundle_id: str, *, raise_on_missing: bool = True) -> dict[str, Any]:
    if not BUNDLE_RE.match(bundle_id or ""):
        raise BadRequest("bundle_id 必须是 12 位小写十六进制", "INVALID_BUNDLE_ID")
    bundle_dir = settings.exchange_outbox / bundle_id
    if not bundle_dir.is_dir():
        if raise_on_missing:
            raise NotFound(f"bundle 不存在：{bundle_id}", {"bundle_id": bundle_id})
        return {"ok": False, "bundle_id": bundle_id,
                "checks": [{"id": "bundle_exists", "level": "error", "passed": False,
                            "detail": "bundle 目录不存在"}]}

    checks: list[dict[str, Any]] = []

    def add(cid: str, level: str, ok: bool, detail: str) -> None:
        checks.append({"id": cid, "level": level, "passed": bool(ok), "detail": detail})

    manifest_path = bundle_dir / "manifest.json"
    if not manifest_path.is_file():
        add("manifest_exists", "error", False, "manifest.json 缺失（bundle 未提交完成）")
        return {"ok": False, "bundle_id": bundle_id, "checks": checks}
    add("manifest_exists", "error", True, "manifest.json 存在")
    try:
        body = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        add("manifest_json", "error", False, f"manifest 无法解析：{exc}")
        return {"ok": False, "bundle_id": bundle_id, "checks": checks}
    add("manifest_json", "error", True, "manifest 可解析")

    ok = True
    if not isinstance(body, dict):
        add("manifest_shape", "error", False, "manifest 不是对象")
        return {"ok": False, "bundle_id": bundle_id, "checks": checks}
    add("schema", "error", body.get("schema") == SCHEMA,
        f"schema={body.get('schema')!r}")
    ok &= body.get("schema") == SCHEMA
    add("bundle_id", "error", body.get("bundle_id") == bundle_id,
        f"manifest={body.get('bundle_id')!r} dir={bundle_id}")
    ok &= body.get("bundle_id") == bundle_id

    asset = body.get("asset") or {}
    asset_id = asset.get("id")
    try:
        cat, name = parse_asset_id(asset_id or "")
        add("asset_id", "error", True, f"{cat}/{name}")
    except ApiError as exc:
        add("asset_id", "error", False, exc.message)
        cat = name = None
        ok = False
    version = asset.get("version")
    add("version", "error", isinstance(version, int) and version >= 1, f"version={version!r}")
    ok &= isinstance(version, int) and version >= 1

    integrity = body.get("integrity") or {}
    recomputed = manifest_self_hash(body)
    add("manifest_self_hash", "error",
        integrity.get("manifest_sha256") == recomputed,
        f"recorded={integrity.get('manifest_sha256')} recomputed={recomputed}")
    ok &= integrity.get("manifest_sha256") == recomputed

    files = body.get("files")
    if not isinstance(files, list) or not files:
        add("files_present", "error", False, "files 为空")
        return {"ok": False, "bundle_id": bundle_id, "checks": checks, "asset_id": asset_id}
    add("files_present", "error", True, f"{len(files)} 个文件")

    seen: set[str] = set()
    digest = hashlib.sha256()
    files_dir = bundle_dir / "files"
    for f in sorted(files, key=lambda x: str(x.get("path"))):
        path = f.get("path")
        try:
            parts = _safe_manifest_path(path)
        except ValueError as exc:
            add(f"path:{path}", "error", False, f"非法路径：{exc}")
            ok = False
            continue
        if cat and name and (parts[0] != cat or parts[1] != name):
            add(f"path:{path}", "error", False, "路径前缀与 asset_id 不一致")
            ok = False
            continue
        if path in seen:
            add(f"path:{path}", "error", False, "路径重复")
            ok = False
            continue
        seen.add(path)
        target = files_dir / Path(*parts)
        if target.is_symlink():
            add(f"file:{path}", "error", False, "拒绝符号链接")
            ok = False
            continue
        if not target.is_file():
            add(f"file:{path}", "error", False, "文件缺失")
            ok = False
            continue
        size = target.stat().st_size
        if size != f.get("size_bytes"):
            add(f"file:{path}", "error", False,
                f"大小不符：manifest={f.get('size_bytes')} 实际={size}")
            ok = False
            continue
        sha = sha256_file(target)
        if sha != f.get("sha256"):
            add(f"file:{path}", "error", False, "sha256 不符（文件损坏或被替换）")
            ok = False
            continue
        rel = "/".join(parts[2:])
        digest.update(f"{rel}\x00{size}\x00{sha}\n".encode())
        add(f"file:{path}", "error", True, f"{size} bytes sha256={sha[:12]}…")

    listed = {str(f.get("path")) for f in files}
    actual = set()
    if files_dir.is_dir():
        for p in files_dir.rglob("*"):
            if p.is_file():
                actual.add(p.relative_to(files_dir).as_posix())
    extra = actual - listed
    add("no_unlisted_files", "error", not extra,
        "没有清单之外的文件" if not extra else f"发现未列出的文件：{sorted(extra)[:5]}")
    ok &= not extra

    content_hash = digest.hexdigest()
    add("content_hash", "error", content_hash == body.get("content_hash"),
        f"manifest={body.get('content_hash')} recomputed={content_hash}")
    ok &= content_hash == body.get("content_hash")

    add("godot_paths", "info", bool((body.get("godot") or {}).get("primary")),
        f"primary={(body.get('godot') or {}).get('primary')}")

    return {
        "ok": bool(ok),
        "bundle_id": bundle_id,
        "asset_id": asset_id,
        "version": version,
        "content_hash": content_hash,
        "file_count": len(files),
        "godot": body.get("godot"),
        "checks": checks,
    }


def list_bundles(limit: int = 50) -> list[dict[str, Any]]:
    out = settings.exchange_outbox
    if not out.is_dir():
        return []
    rows = []
    for p in out.iterdir():
        if not p.is_dir() or not BUNDLE_RE.match(p.name):
            continue
        mf = p / "manifest.json"
        row: dict[str, Any] = {"bundle_id": p.name, "dir": str(p),
                               "manifest_mtime": None, "asset_id": None,
                               "version": None, "file_count": None, "size_bytes": 0}
        try:
            row["manifest_mtime"] = datetime.fromtimestamp(
                mf.stat().st_mtime).astimezone().isoformat(timespec="seconds")
            body = json.loads(mf.read_text(encoding="utf-8"))
            row["asset_id"] = (body.get("asset") or {}).get("id")
            row["version"] = (body.get("asset") or {}).get("version")
            row["file_count"] = len(body.get("files") or [])
            row["size_bytes"] = sum(int(f.get("size_bytes") or 0)
                                    for f in body.get("files") or [])
        except (OSError, ValueError):
            row["broken"] = True
        rows.append(row)
    rows.sort(key=lambda r: r.get("manifest_mtime") or "", reverse=True)
    return rows[:limit]


def exchange_status() -> dict[str, Any]:
    mounted = settings.exchange_root.is_dir()
    writable = settings.ensure_exchange() if mounted else False
    bundles = list_bundles(limit=200)
    return {
        "exchange_root": str(settings.exchange_root),
        "mounted": mounted,
        "writable": writable,
        "outbox": str(settings.exchange_outbox),
        "inbox": str(settings.exchange_inbox),
        "bundle_count": len(bundles),
        "latest": bundles[:5],
        "require_approval": settings.delivery_require_approval,
    }
