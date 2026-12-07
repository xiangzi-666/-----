#!/usr/bin/env python3
"""Windows-side importer for asset-service delivery bundles.

The container never touches the Godot project.  It writes a verifiable bundle into
``<exchange>/outbox/<bundle_id>/``; this tool is the only writer on the project side.

Responsibilities
----------------
* re-validate every bundle independently (schema, ID rules, path safety, sha256,
  manifest self-hash, PNG/JSON structure) — never trust the producer;
* install atomically into ``res://assets/delivered/<category>/<name>/v<version>/``;
* keep old versions, never overwrite silently, block downgrades and version reuse;
* update ``registry.json`` + ``catalog.json`` (single source for the Godot loader);
* write a receipt back to ``<exchange>/inbox/`` and keep a journal so an interrupted
  install can be recovered.

Usage
-----
    python godot_delivery.py import  --project E:\\AnimationLab\\projects\\godot-asset-lab
    python godot_delivery.py verify  --project ...
    python godot_delivery.py list    --project ...
    python godot_delivery.py recover --project ...

No third-party dependencies (works with the stock Windows Python).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

SCHEMA_BUNDLE = "asset-delivery/1"
SCHEMA_REGISTRY = "godot-delivered-registry/1"
SCHEMA_CATALOG = "godot-asset-catalog/1"
SCHEMA_RECEIPT = "delivery-receipt/1"
SCHEMA_JOURNAL = "delivery-journal/1"

CATEGORIES = ("character", "action", "expression", "prop", "scene", "effect")
ASSET_ID_RE = re.compile(
    r"^(character|action|expression|prop|scene|effect)/([a-z0-9][a-z0-9_-]{0,63})$")
BUNDLE_RE = re.compile(r"^[a-f0-9]{12}$")
SEGMENT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$")
RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)),
            *(f"LPT{i}" for i in range(1, 10))}


class DeliveryError(Exception):
    def __init__(self, code: str, message: str, details: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.details is not None:
            out["details"] = self.details
        return out


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def stamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_json(path: Path) -> Any:
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def canonical_hash(body: dict[str, Any]) -> str:
    clone = {k: v for k, v in body.items() if k != "integrity"}
    payload = json.dumps(clone, ensure_ascii=False, sort_keys=True,
                         separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def png_info(path: Path) -> tuple[int, int]:
    with open(path, "rb") as fh:
        head = fh.read(33)
    if len(head) < 33 or head[:8] != b"\x89PNG\r\n\x1a\n" or head[12:16] != b"IHDR":
        raise DeliveryError("PNG_INVALID", f"不是合法 PNG（签名/IHDR）：{path.name}")
    w, h = struct.unpack(">II", head[16:24])
    if not (1 <= w <= 8192 and 1 <= h <= 8192):
        raise DeliveryError("PNG_INVALID", f"PNG 尺寸异常 {w}x{h}：{path.name}")
    with open(path, "rb") as fh:
        fh.seek(max(0, path.stat().st_size - 12))
        tail = fh.read(12)
    if b"IEND" not in tail:
        raise DeliveryError("PNG_TRUNCATED", f"PNG 缺少 IEND（文件被截断）：{path.name}")
    return w, h


def check_manifest_path(path: Any, category: str, name: str) -> list[str]:
    if not isinstance(path, str) or not path or "\x00" in path:
        raise DeliveryError("PATH_INVALID", f"非法路径：{path!r}")
    if path.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", path):
        raise DeliveryError("PATH_ABSOLUTE", f"禁止绝对路径：{path!r}")
    parts = path.replace("\\", "/").split("/")
    if len(parts) != 3:
        raise DeliveryError("PATH_DEPTH", f"路径必须为 <category>/<name>/<file>：{path!r}")
    if parts[0] != category or parts[1] != name:
        raise DeliveryError("PATH_MISMATCH", f"路径前缀与 asset_id 不一致：{path!r}")
    for seg in parts[1:]:
        if not SEGMENT_RE.match(seg) or seg in (".", ".."):
            raise DeliveryError("PATH_SEGMENT", f"非法路径段：{seg!r}")
        if seg.split(".")[0].upper() in RESERVED:
            raise DeliveryError("PATH_RESERVED", f"Windows 保留名：{seg!r}")
    return parts


def verify_bundle(bundle_dir: Path) -> dict[str, Any]:
    """Full independent verification. Returns a dict; raises DeliveryError on fatal shape."""
    errors: list[str] = []
    warnings: list[str] = []
    manifest_path = bundle_dir / "manifest.json"
    if not bundle_dir.is_dir():
        raise DeliveryError("BUNDLE_MISSING", f"bundle 目录不存在：{bundle_dir}")
    if not manifest_path.is_file():
        raise DeliveryError("MANIFEST_MISSING", "manifest.json 缺失（bundle 未提交完成）")
    try:
        manifest = read_json(manifest_path)
    except (OSError, ValueError) as exc:
        raise DeliveryError("MANIFEST_INVALID", f"manifest 无法解析：{exc}") from exc
    if not isinstance(manifest, dict):
        raise DeliveryError("MANIFEST_INVALID", "manifest 不是 JSON 对象")

    if manifest.get("schema") != SCHEMA_BUNDLE:
        errors.append(f"schema 不符：{manifest.get('schema')!r}")
    if manifest.get("bundle_id") != bundle_dir.name:
        errors.append(f"bundle_id 与目录名不一致：{manifest.get('bundle_id')!r} vs {bundle_dir.name}")
    if not BUNDLE_RE.match(manifest.get("bundle_id") or ""):
        errors.append("bundle_id 不是 12 位小写十六进制")

    asset = manifest.get("asset") or {}
    asset_id = asset.get("id")
    m = ASSET_ID_RE.match(asset_id or "")
    if not m:
        raise DeliveryError("ASSET_ID_INVALID", f"非法 asset_id：{asset_id!r}")
    category, name = m.group(1), m.group(2)
    if asset.get("category") != category:
        errors.append("asset.category 与 asset_id 不一致")
    version = asset.get("version")
    if not isinstance(version, int) or version < 1:
        raise DeliveryError("VERSION_INVALID", f"version 非法：{version!r}")

    integrity = manifest.get("integrity") or {}
    if integrity.get("manifest_sha256") != canonical_hash(manifest):
        errors.append("manifest 自校验失败（清单被篡改）")

    files = manifest.get("files")
    if not isinstance(files, list) or not files:
        raise DeliveryError("FILES_EMPTY", "manifest.files 为空")

    files_dir = bundle_dir / "files"
    seen: set[str] = set()
    seen_lower: set[str] = set()
    digest = hashlib.sha256()
    checked: list[dict[str, Any]] = []
    for item in files:
        path = item.get("path")
        parts = check_manifest_path(path, category, name)  # raises
        if path in seen:
            errors.append(f"重复路径：{path}")
            continue
        seen.add(path)
        if path.lower() in seen_lower:
            errors.append(f"大小写冲突路径：{path}")
        seen_lower.add(path.lower())
        src = files_dir.joinpath(*parts)
        if src.is_symlink():
            errors.append(f"拒绝符号链接：{path}")
            continue
        if not src.is_file():
            errors.append(f"文件缺失：{path}")
            continue
        size = src.stat().st_size
        if size != item.get("size_bytes"):
            errors.append(f"大小不符：{path} manifest={item.get('size_bytes')} 实际={size}")
            continue
        sha = sha256_file(src)
        if sha != item.get("sha256"):
            errors.append(f"sha256 不符：{path}")
            continue
        try:
            if src.suffix.lower() == ".png":
                png_info(src)
            elif src.suffix.lower() == ".json":
                read_json(src)
            elif src.suffix.lower() == ".gif":
                with open(src, "rb") as fh:
                    if fh.read(6) not in (b"GIF87a", b"GIF89a"):
                        errors.append(f"GIF 头非法：{path}")
        except (DeliveryError, ValueError, OSError) as exc:
            errors.append(f"文件结构损坏：{path}（{exc}）")
            continue
        rel = "/".join(parts[2:])
        digest.update(f"{rel}\x00{size}\x00{sha}\n".encode())
        checked.append({"path": path, "rel": rel, "size_bytes": size,
                        "sha256": sha, "role": item.get("role")})

    listed = {str(i.get("path")) for i in files}
    actual: set[str] = set()
    if files_dir.is_dir():
        for p in files_dir.rglob("*"):
            if p.is_file() or p.is_symlink():
                actual.add(p.relative_to(files_dir).as_posix())
    extra = sorted(actual - listed)
    if extra:
        errors.append(f"存在清单之外的文件：{extra[:5]}")

    content_hash = digest.hexdigest()
    if content_hash != manifest.get("content_hash"):
        errors.append("content_hash 与文件实际内容不一致")

    godot = manifest.get("godot") or {}
    expected_dir = f"res://assets/delivered/{category}/{name}/v{version}"
    if godot.get("res_dir") != expected_dir:
        warnings.append(f"godot.res_dir 与约定不一致：{godot.get('res_dir')!r}")
    for key in ("primary", "sheet_png", "sheet_json"):
        value = godot.get(key)
        if value and not str(value).startswith(expected_dir + "/"):
            errors.append(f"godot.{key} 越出资产目录：{value!r}")

    return {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "manifest": manifest,
        "asset_id": asset_id,
        "category": category,
        "name": name,
        "version": version,
        "content_hash": content_hash,
        "files": checked,
        "godot": godot,
        "bundle_dir": str(bundle_dir),
    }


def tree_hash(directory: Path) -> tuple[str, list[dict[str, Any]]]:
    """Hash of an installed version dir. Godot's own sidecars (``.import``/``.uid``)
    are not part of the asset and must not break re-verification."""
    entries = []
    for p in sorted(x for x in directory.rglob("*") if x.is_file()):
        if p.suffix.lower() in (".import", ".uid"):
            continue
        rel = p.relative_to(directory).as_posix()
        entries.append({"path": rel, "size_bytes": p.stat().st_size,
                        "sha256": sha256_file(p)})
    digest = hashlib.sha256()
    for e in entries:
        digest.update(f"{e['path']}\x00{e['size_bytes']}\x00{e['sha256']}\n".encode())
    return digest.hexdigest(), entries


class Project:
    """Filesystem layout + persisted registry/catalog of one Godot project."""

    def __init__(self, root: Path, exchange: Path) -> None:
        self.root = Path(root).resolve()
        if not (self.root / "project.godot").is_file():
            raise DeliveryError("PROJECT_INVALID", f"不是 Godot 工程（缺 project.godot）：{self.root}")
        self.exchange = Path(exchange).resolve()
        self.delivered = self.root / "assets" / "delivered"
        self.state_dir = self.delivered / ".state"
        self.staging_dir = self.delivered / ".staging"
        self.versions_dir = self.delivered / ".versions"
        self.registry_path = self.delivered / "registry.json"
        self.catalog_path = self.delivered / "catalog.json"
        self.journal_path = self.state_dir / "journal.json"
        for d in (self.delivered, self.state_dir, self.staging_dir, self.versions_dir):
            d.mkdir(parents=True, exist_ok=True)
        self.registry: dict[str, Any] = self._load_registry()

    def _load_registry(self) -> dict[str, Any]:
        if self.registry_path.is_file():
            try:
                data = read_json(self.registry_path)
                if isinstance(data, dict) and isinstance(data.get("assets"), dict):
                    return data
                raise ValueError("registry.assets missing")
            except (OSError, ValueError) as exc:
                backup = self.registry_path.with_name(f"registry.corrupt-{stamp()}.json")
                try:
                    shutil.copy2(self.registry_path, backup)
                except OSError:
                    pass
                print(f"[warn] registry 不可读（{exc}），已备份到 {backup.name}，从空注册表继续")
        return {"schema": SCHEMA_REGISTRY, "updated_at": None, "assets": {}}

    # ------------------------------------------------------------------ persistence
    def save_registry(self) -> None:
        self.registry["updated_at"] = now_iso()
        self.registry["schema"] = SCHEMA_REGISTRY
        atomic_write_json(self.registry_path, self.registry)
        self.write_catalog()

    def write_catalog(self) -> dict[str, Any]:
        assets: dict[str, Any] = {}
        for asset_id, rec in sorted(self.registry["assets"].items()):
            versions = rec.get("versions") or {}
            if not versions:
                continue
            current = max(int(v) for v in versions)
            out_versions = {}
            for v, info in sorted(versions.items(), key=lambda kv: int(kv[0])):
                out_versions[str(v)] = {
                    "version": int(v),
                    "dir": info["res_dir"],
                    "primary": info["primary"],
                    "sheet_png": info.get("sheet_png"),
                    "sheet_json": info.get("sheet_json"),
                    "frames": info.get("frames"),
                    "durations_ms": info.get("durations_ms"),
                    "suggested_fps": info.get("suggested_fps"),
                    "content_hash": info["content_hash"],
                    "bundle_id": info.get("bundle_id"),
                    "installed_at": info.get("installed_at"),
                    "files": info.get("files") or [],
                    "metadata": info.get("metadata") or {},
                }
            assets[asset_id] = {
                "category": rec["category"],
                "name": rec["name"],
                "display_name": rec.get("display_name") or rec["name"],
                "tags": rec.get("tags") or [],
                "current": current,
                "versions": out_versions,
            }
        catalog = {"schema": SCHEMA_CATALOG, "generated_at": now_iso(),
                   "project": self.root.name, "assets": assets}
        atomic_write_json(self.catalog_path, catalog)
        return catalog

    # ------------------------------------------------------------------ journal
    def write_journal(self, data: dict[str, Any]) -> None:
        data["schema"] = SCHEMA_JOURNAL
        data["updated_at"] = now_iso()
        atomic_write_json(self.journal_path, data)

    def clear_journal(self) -> None:
        try:
            self.journal_path.unlink()
        except FileNotFoundError:
            pass

    def recover(self) -> dict[str, Any]:
        """Roll back an interrupted install (target archived but not replaced)."""
        result = {"recovered": False, "detail": "no journal"}
        if not self.journal_path.exists():
            # remove orphan staging dirs (only those that look like bundle ids)
            for d in self.staging_dir.iterdir() if self.staging_dir.is_dir() else []:
                if d.is_dir() and BUNDLE_RE.match(d.name.split("-")[0]):
                    shutil.rmtree(d, ignore_errors=True)
            return result
        try:
            journal = read_json(self.journal_path)
        except (OSError, ValueError) as exc:
            self.clear_journal()
            return {"recovered": False, "detail": f"journal 不可读，已清除：{exc}"}

        target = self.root / journal["target"] if journal.get("target") else None
        backup = self.root / journal["backup"] if journal.get("backup") else None
        if target and not target.exists() and backup and backup.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(backup, target)
            result = {"recovered": True,
                      "detail": f"已从备份恢复 {backup.name} -> {target.name}"}
        elif target and target.exists():
            result = {"recovered": True, "detail": "目标已存在，清理日志"}
        for d in self.staging_dir.glob(f"{journal.get('bundle_id', '')}*"):
            shutil.rmtree(d, ignore_errors=True)
        self.clear_journal()
        return result


class Installer:
    def __init__(self, project: Project, log) -> None:
        self.p = project
        self.log = log

    # ------------------------------------------------------------------ helpers
    def target_dir(self, category: str, name: str, version: int) -> Path:
        return self.p.delivered / category / name / f"v{version}"

    def archive(self, target: Path, category: str, name: str, version: int) -> Path:
        dest = self.p.versions_dir / category / name / f"v{version}-{stamp()}"
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            dest = dest.with_name(dest.name + "-" + os.urandom(2).hex())
        os.replace(target, dest)
        return dest

    # ------------------------------------------------------------------ install
    def install(self, bundle: dict[str, Any], *, force_replace: bool = False,
                allow_downgrade: bool = False) -> dict[str, Any]:
        manifest = bundle["manifest"]
        asset_id = bundle["asset_id"]
        category, name, version = bundle["category"], bundle["name"], bundle["version"]
        target = self.target_dir(category, name, version)
        rec = self.p.registry["assets"].get(asset_id)
        current = max((int(v) for v in (rec or {}).get("versions", {})), default=0)

        existing_hash: str | None = None
        if target.exists():
            existing_hash, _ = tree_hash(target)
            # Re-running the installer on its own output must always be a no-op,
            # even when a newer version is already current.
            if existing_hash == bundle["content_hash"]:
                self._record(rec, asset_id, bundle, target, adopted=True)
                self.p.save_registry()
                return {"status": "already_installed", "asset_id": asset_id,
                        "version": version, "target": self._res(target)}

        if target.exists() and existing_hash != bundle["content_hash"]:
            if not force_replace:
                raise DeliveryError(
                    "VERSION_CONFLICT",
                    f"v{version} 已存在且内容不同；默认拒绝覆盖（加 --force-replace 会先把旧目录归档）",
                    {"asset_id": asset_id, "version": version,
                     "installed_hash": existing_hash,
                     "incoming_hash": bundle["content_hash"]})
        if version < current and not allow_downgrade:
            raise DeliveryError(
                "DOWNGRADE_BLOCKED",
                f"已安装更高版本 v{current}，拒绝安装 v{version}（如确需回滚请加 --allow-downgrade）",
                {"asset_id": asset_id, "installed": current, "incoming": version})

        backup: Path | None = None
        if target.exists():
            backup = self.archive(target, category, name, version)
            self.log(f"  archived old v{version} -> {backup.relative_to(self.p.root)}")
            self.p.write_journal({
                "op": "install", "bundle_id": manifest["bundle_id"], "asset_id": asset_id,
                "version": version, "target": self._rel(target),
                "backup": self._rel(backup), "phase": "archived"})
        else:
            self.p.write_journal({
                "op": "install", "bundle_id": manifest["bundle_id"], "asset_id": asset_id,
                "version": version, "target": self._rel(target),
                "backup": None, "phase": "prepared"})

        staging = self.p.staging_dir / manifest["bundle_id"]
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        try:
            for item in bundle["files"]:
                src = Path(bundle["bundle_dir"]) / "files" / Path(*item["path"].split("/"))
                dst = staging / item["rel"]
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
                if sha256_file(dst) != item["sha256"]:
                    raise DeliveryError("COPY_CORRUPTED", f"复制后校验失败：{item['path']}")
            staging_hash, _ = tree_hash(staging)
            if staging_hash != bundle["content_hash"]:
                raise DeliveryError("STAGING_HASH_MISMATCH", "暂存目录内容哈希不符")

            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(staging, target)
        except Exception:
            shutil.rmtree(staging, ignore_errors=True)
            if backup and backup.exists() and not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                os.replace(backup, target)
            self.p.clear_journal()
            raise

        self._record(rec, asset_id, bundle, target, adopted=False)
        self.p.save_registry()
        self.p.clear_journal()
        return {"status": "installed", "asset_id": asset_id, "version": version,
                "target": self._res(target), "archived": self._rel(backup) if backup else None}

    def _record(self, rec: dict[str, Any] | None, asset_id: str,
                bundle: dict[str, Any], target: Path, *, adopted: bool) -> None:
        category, name, version = bundle["category"], bundle["name"], bundle["version"]
        manifest = bundle["manifest"]
        godot = bundle["godot"]
        if rec is None:
            rec = {"category": category, "name": name,
                   "display_name": (manifest.get("asset") or {}).get("display_name") or name,
                   "tags": (manifest.get("asset") or {}).get("tags") or [],
                   "versions": {}}
            self.p.registry["assets"][asset_id] = rec
        _, entries = tree_hash(target)
        primary = godot.get("primary") or f"{godot.get('res_dir')}/{name}.png"
        previous = rec["versions"].get(str(version))
        if (previous and previous.get("bundle_id") == manifest["bundle_id"]
                and previous.get("content_hash") == bundle["content_hash"]):
            # Idempotent re-import: keep the original install timestamp and record.
            previous["last_seen_at"] = now_iso()
            return
        rec["versions"][str(version)] = {
            "res_dir": f"res://assets/delivered/{category}/{name}/v{version}",
            "primary": primary,
            "sheet_png": godot.get("sheet_png"),
            "sheet_json": godot.get("sheet_json"),
            "frames": godot.get("frames"),
            "durations_ms": godot.get("durations_ms"),
            "suggested_fps": godot.get("suggested_fps"),
            "content_hash": bundle["content_hash"],
            "bundle_id": manifest["bundle_id"],
            "installed_at": now_iso(),
            "adopted": adopted,
            "files": entries,
            "metadata": (manifest.get("asset") or {}).get("metadata") or {},
        }

    def _rel(self, path: Path) -> str:
        return path.relative_to(self.p.root).as_posix()

    def _res(self, path: Path) -> str:
        return "res://" + path.relative_to(self.p.root).as_posix()


def write_receipt(project: Project, bundle_id: str, receipt: dict[str, Any]) -> Path:
    receipt = {"schema": SCHEMA_RECEIPT, "bundle_id": bundle_id,
               "project": str(project.root), "at": now_iso(), **receipt}
    path = project.exchange / "inbox" / f"{bundle_id}.receipt.json"
    atomic_write_json(path, receipt)
    return path


def scan_outbox(exchange: Path) -> list[Path]:
    outbox = exchange / "outbox"
    if not outbox.is_dir():
        return []
    dirs = [p for p in outbox.iterdir() if p.is_dir() and BUNDLE_RE.match(p.name)]
    def key(p: Path) -> tuple[str, int]:
        try:
            m = read_json(p / "manifest.json")
            return (str(m.get("created_at") or ""), int((m.get("asset") or {}).get("version") or 0))
        except (OSError, ValueError):
            return ("", 0)
    return sorted(dirs, key=key)


def emit(args: argparse.Namespace, obj: dict[str, Any]) -> None:
    print(json.dumps(obj, ensure_ascii=True, indent=2))
    out = getattr(args, "json_out", None)
    if out:
        atomic_write_json(Path(out), obj)


def cmd_import(args: argparse.Namespace) -> int:
    project = Project(Path(args.project), Path(args.exchange))
    recovery = project.recover()
    if recovery.get("recovered"):
        print(f"[recover] {recovery['detail']}")
    installer = Installer(project, print)
    summary: dict[str, Any] = {"ok": True, "project": str(project.root),
                               "recovered": recovery, "results": [], "godot_import": None}
    for bundle_dir in scan_outbox(project.exchange):
        entry: dict[str, Any] = {"bundle_id": bundle_dir.name, "status": "rejected"}
        try:
            bundle = verify_bundle(bundle_dir)
            if not bundle["ok"]:
                raise DeliveryError("BUNDLE_INVALID", "bundle 校验失败",
                                    {"errors": bundle["errors"]})
            entry.update({"asset_id": bundle["asset_id"], "version": bundle["version"]})
            if args.dry_run:
                entry["status"] = "verified"
                print(f"[dry-run] {bundle['asset_id']} v{bundle['version']} OK")
            else:
                result = installer.install(bundle, force_replace=args.force_replace,
                                           allow_downgrade=args.allow_downgrade)
                entry.update(result)
                print(f"[{result['status']}] {bundle['asset_id']} v{bundle['version']} "
                      f"-> {result['target']}")
                write_receipt(project, bundle_dir.name, {
                    "status": result["status"], "asset_id": bundle["asset_id"],
                    "version": bundle["version"], "target": result["target"],
                    "content_hash": bundle["content_hash"],
                    "warnings": bundle["warnings"], "error": None})
        except DeliveryError as exc:
            entry.update({"status": "rejected", "error": exc.to_dict()})
            summary["ok"] = False
            print(f"[rejected] {bundle_dir.name}: {exc.code} {exc.message}")
            if not args.dry_run:
                write_receipt(project, bundle_dir.name, {
                    "status": "rejected", "asset_id": entry.get("asset_id"),
                    "version": entry.get("version"), "target": None,
                    "content_hash": None, "warnings": [], "error": exc.to_dict()})
            if args.quarantine:
                q = project.exchange / "quarantine" / bundle_dir.name
                q.parent.mkdir(parents=True, exist_ok=True)
                if q.exists():
                    q = q.with_name(q.name + "-" + os.urandom(2).hex())
                shutil.move(str(bundle_dir), str(q))
                entry["quarantined_to"] = str(q)
        except Exception as exc:  # noqa: BLE001 - one bad bundle must not stop the rest
            entry.update({"status": "rejected",
                          "error": {"code": "UNEXPECTED", "message": f"{type(exc).__name__}: {exc}"}})
            summary["ok"] = False
            print(f"[error] {bundle_dir.name}: {type(exc).__name__}: {exc}")
        summary["results"].append(entry)

    if not args.dry_run:
        catalog = project.write_catalog()
        summary["catalog_assets"] = len(catalog["assets"])
        if args.godot and summary["ok"]:
            summary["godot_import"] = run_godot_import(args.godot, project.root)
            if summary["godot_import"]["returncode"] != 0:
                summary["ok"] = False

    emit(args, summary)
    return 0 if summary["ok"] else 1

def run_godot_import(godot: str, project: Path) -> dict[str, Any]:
    cmd = [godot, "--headless", "--path", str(project), "--import"]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        tail = "\n".join((proc.stdout or proc.stderr or "").splitlines()[-20:])
        return {"command": cmd, "returncode": proc.returncode, "tail": tail}
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"command": cmd, "returncode": -1, "tail": f"{type(exc).__name__}: {exc}"}


def cmd_verify(args: argparse.Namespace) -> int:
    project = Project(Path(args.project), Path(args.exchange))
    errors: list[str] = []
    checked = 0
    for asset_id, rec in sorted(project.registry["assets"].items()):
        versions = rec.get("versions") or {}
        if not versions:
            errors.append(f"{asset_id}: 没有任何版本")
            continue
        for v, info in sorted(versions.items(), key=lambda kv: int(kv[0])):
            target = project.delivered / rec["category"] / rec["name"] / f"v{v}"
            if not target.is_dir():
                errors.append(f"{asset_id} v{v}: 目录缺失 {target}")
                continue
            actual_hash, actual_files = tree_hash(target)
            if actual_hash != info.get("content_hash"):
                errors.append(f"{asset_id} v{v}: 内容哈希不符")
                continue
            listed = {f["path"]: f["sha256"] for f in info.get("files") or []}
            actual = {f["path"]: f["sha256"] for f in actual_files}
            if listed != actual:
                errors.append(f"{asset_id} v{v}: 文件清单与注册表不一致")
            checked += 1
    if project.catalog_path.is_file():
        try:
            cat = read_json(project.catalog_path)
            if cat.get("schema") != SCHEMA_CATALOG:
                errors.append("catalog schema 不符")
            if set(cat.get("assets", {})) != set(project.registry["assets"]):
                errors.append("catalog 与 registry 的资产集合不一致")
        except (OSError, ValueError) as exc:
            errors.append(f"catalog 不可读：{exc}")
    else:
        errors.append("catalog.json 缺失")
    out = {"ok": not errors, "checked_versions": checked, "errors": errors,
           "project": str(project.root)}
    emit(args, out)
    return 0 if out["ok"] else 1


def cmd_list(args: argparse.Namespace) -> int:
    project = Project(Path(args.project), Path(args.exchange))
    rows = []
    for asset_id, rec in sorted(project.registry["assets"].items()):
        versions = sorted(int(v) for v in (rec.get("versions") or {}))
        rows.append({"asset_id": asset_id, "current": versions[-1] if versions else 0,
                     "versions": versions})
    pending = []
    for b in scan_outbox(project.exchange):
        try:
            m = read_json(b / "manifest.json")
            pending.append({"bundle_id": b.name,
                            "asset_id": (m.get("asset") or {}).get("id"),
                            "version": (m.get("asset") or {}).get("version")})
        except (OSError, ValueError):
            pending.append({"bundle_id": b.name, "broken": True})
    emit(args, {"project": str(project.root), "installed": rows,
                "pending_bundles": pending})
    return 0


def cmd_recover(args: argparse.Namespace) -> int:
    project = Project(Path(args.project), Path(args.exchange))
    out = project.recover()
    emit(args, out)
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=["import", "verify", "list", "recover"])
    p.add_argument("--project", required=True, help="Godot 工程根目录（含 project.godot）")
    p.add_argument("--exchange", default=r"E:\AnimationLab\exchange",
                   help="与容器共享的交换目录（默认 E:\\AnimationLab\\exchange）")
    p.add_argument("--godot", default="", help="Godot 可执行文件；提供则在安装后执行 --import")
    p.add_argument("--dry-run", action="store_true", help="只校验，不写工程")
    p.add_argument("--force-replace", action="store_true",
                   help="允许同一版本不同内容（旧目录先归档到 .versions）")
    p.add_argument("--allow-downgrade", action="store_true", help="允许安装低于当前版本的 bundle")
    p.add_argument("--quarantine", action="store_true", help="把被拒绝的 bundle 移到 quarantine/")
    p.add_argument("--json-out", default="", help="把命令结果写入指定 JSON 文件（自动化测试用）")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return {"import": cmd_import, "verify": cmd_verify,
                "list": cmd_list, "recover": cmd_recover}[args.command](args)
    except DeliveryError as exc:
        print(json.dumps({"ok": False, "error": exc.to_dict()}, ensure_ascii=True, indent=2))
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
