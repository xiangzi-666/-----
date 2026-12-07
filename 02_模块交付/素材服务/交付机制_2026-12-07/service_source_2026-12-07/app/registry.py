"""Asset identity registry — the single source of truth for asset IDs, categories,
versions, content hashes and approval state.

The registry lives on the shared asset volume (``assets/.registry/assets.json``) so the
Windows side can audit it without asking the container.  Every write is atomic
(tmp file + os.replace).  Versions are *delivery* versions: a version number is only
assigned when a distinct content hash is published as a delivery bundle.  Generation
history is kept separately by the existing ``assets/.versions`` archive.

Naming rules (enforced here, re-checked by the Windows importer):
  * asset_id      = ``<category>/<name>``
  * category      ∈ character | action | expression | prop | scene | effect
  * name          = ``[a-z0-9][a-z0-9_-]{0,63}``  (lowercase only — Windows paths are
                    case-insensitive, mixed case would create collisions)
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable

from .config import settings
from .errors import ApiError, BadRequest, Conflict, NotFound
from .paths import PathSafetyError, resolve_under

CATEGORIES: tuple[str, ...] = (
    "character", "action", "expression", "prop", "scene", "effect",
)

# category -> default storage directory under ASSET_ROOT
CATEGORY_DIRS: dict[str, str] = {
    "character": "characters",
    "action": "animations",
    "expression": "expressions",
    "prop": "props",
    "scene": "scenes",
    "effect": "effects",
}

NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
ASSET_ID_RE = re.compile(
    r"^(character|action|expression|prop|scene|effect)/([a-z0-9][a-z0-9_-]{0,63})$"
)

_SCHEMA = "asset-registry/1"


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def parse_asset_id(asset_id: str) -> tuple[str, str]:
    m = ASSET_ID_RE.match((asset_id or "").strip())
    if not m:
        raise BadRequest(
            "asset_id 必须形如 <category>/<name>，category ∈ "
            f"{', '.join(CATEGORIES)}，name 只允许小写字母/数字/下划线/短横线",
            "INVALID_ASSET_ID", {"asset_id": asset_id})
    return m.group(1), m.group(2)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def collect_files(directory: Path) -> list[Path]:
    """All regular files of an asset dir, deterministic order; skips temp/junk."""
    out: list[Path] = []
    for p in sorted(directory.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(directory).as_posix()
        if rel.endswith((".tmp", ".gitkeep", ".log")) or rel.startswith("."):
            continue
        out.append(p)
    return out


def tree_hash(directory: Path, files: Iterable[Path] | None = None) -> tuple[str, list[dict[str, Any]]]:
    """Deterministic hash over (relative path, size, sha256) of every file."""
    root = Path(directory)
    items = list(files) if files is not None else collect_files(root)
    entries: list[dict[str, Any]] = []
    for p in sorted(items, key=lambda x: x.relative_to(root).as_posix()):
        entries.append({
            "path": p.relative_to(root).as_posix(),
            "size_bytes": p.stat().st_size,
            "sha256": sha256_file(p),
        })
    digest = hashlib.sha256()
    for e in entries:
        digest.update(f"{e['path']}\x00{e['size_bytes']}\x00{e['sha256']}\n".encode("utf-8"))
    return digest.hexdigest(), entries


class AssetRegistry:
    def __init__(self) -> None:
        self.root = Path(settings.asset_root)
        self.path = self.root / ".registry" / "assets.json"
        self.lock = threading.RLock()
        self._data: dict[str, Any] = {"schema": _SCHEMA, "updated_at": None, "assets": {}}
        self._load()

    # ------------------------------------------------------------------ storage
    def _load(self) -> None:
        if not self.path.exists():
            return
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or not isinstance(data.get("assets"), dict):
                raise ValueError("registry root must be an object with an 'assets' map")
        except (OSError, ValueError) as exc:
            # Never silently lose an unreadable registry: keep the bytes for forensics.
            stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
            try:
                self.path.replace(self.path.with_name(f"assets.corrupt-{stamp}.json"))
            except OSError:
                pass
            print(f"[registry] unreadable registry ({exc}); started a fresh one", flush=True)
            return
        data.setdefault("schema", _SCHEMA)
        self._data = data

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._data["updated_at"] = now_iso()
        tmp = self.path.with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(self._data, fh, ensure_ascii=False, indent=2)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, self.path)

    # ------------------------------------------------------------------ queries
    def get_raw(self, asset_id: str) -> dict[str, Any] | None:
        return self._data["assets"].get(asset_id)

    def get(self, asset_id: str) -> dict[str, Any]:
        parse_asset_id(asset_id)
        with self.lock:
            rec = self.get_raw(asset_id)
            if rec is None:
                raise NotFound(f"资产未入库：{asset_id}", {"asset_id": asset_id})
            return self._view(rec)

    def list(self, category: str | None = None) -> list[dict[str, Any]]:
        with self.lock:
            out = []
            for rec in self._data["assets"].values():
                if category and rec["category"] != category:
                    continue
                out.append(self._view(rec))
            out.sort(key=lambda r: r["id"])
            return out

    def _view(self, rec: dict[str, Any]) -> dict[str, Any]:
        """A read-only view with hashes computed now (never cached stale values)."""
        src = self.root / rec["source_dir"]
        current_hash: str | None = None
        changed = True
        if src.is_dir():
            try:
                current_hash, _ = tree_hash(src)
                changed = current_hash != rec.get("content_hash")
            except OSError:
                current_hash = None
        approved_hash = (rec.get("approved") or {}).get("hash")
        approved = bool(approved_hash) and approved_hash == current_hash
        next_version = int(rec.get("current_version") or 0)
        if changed:
            next_version += 1
        return {
            "id": rec["id"],
            "category": rec["category"],
            "name": rec["name"],
            "source_dir": rec["source_dir"],
            "display_name": rec.get("display_name") or rec["name"],
            "tags": rec.get("tags") or [],
            "status": "approved" if approved else "draft",
            "approved": rec.get("approved"),
            "current_version": int(rec.get("current_version") or 0),
            "delivered_hash": rec.get("content_hash"),
            "current_hash": current_hash,
            "changed_since_delivery": changed,
            "next_version": next_version,
            "versions": rec.get("versions") or [],
            "created_at": rec.get("created_at"),
            "updated_at": rec.get("updated_at"),
        }

    def find_by_hash(self, content_hash: str) -> list[dict[str, Any]]:
        out = []
        for rec in self._data["assets"].values():
            if rec.get("content_hash") == content_hash:
                out.append({"id": rec["id"], "version": rec.get("current_version")})
                continue
            for v in rec.get("versions") or []:
                if v.get("content_hash") == content_hash:
                    out.append({"id": rec["id"], "version": v.get("version")})
                    break
        return out

    def find_file_duplicates(self, entries: list[dict[str, Any]],
                             exclude_asset: str) -> list[dict[str, Any]]:
        """Same file bytes delivered under a different asset id (not merely same name)."""
        by_sha: dict[str, list[tuple[str, int, str]]] = {}
        for rec in reversed(list(self._data["assets"].values())):
            if rec["id"] == exclude_asset:
                continue
            for v in rec.get("versions") or []:
                for f in v.get("files") or []:
                    by_sha.setdefault(f["sha256"], []).append(
                        (rec["id"], int(v["version"]), f["path"]))
        out = []
        for e in entries:
            sha = e.get("sha256")
            matches = by_sha.get(sha) or []
            if not matches:
                continue
            others = [{"asset_id": oid, "version": over, "path": opath}
                      for oid, over, opath in matches[:10]]
            out.append({"path": e.get("path"), "sha256": sha,
                        "other_asset": others[0]["asset_id"],
                        "other_version": others[0]["version"],
                        "other_path": others[0]["path"],
                        "others": others})
        return out[:40]

    # ------------------------------------------------------------------ mutations
    def register(self, asset_id: str, *, source_dir: str | None = None,
                 display_name: str | None = None, tags: list[str] | None = None,
                 metadata: dict[str, Any] | None = None) -> dict[str, Any]:
        category, name = parse_asset_id(asset_id)
        rel = (source_dir or f"{CATEGORY_DIRS[category]}/{name}").replace("\\", "/").strip("/")
        if not rel:
            raise BadRequest("source_dir 不能为空", "INVALID_SOURCE_DIR")
        if rel.split("/")[0] in (".versions", ".registry", "metadata"):
            raise BadRequest("source_dir 不能指向系统目录", "INVALID_SOURCE_DIR",
                             {"source_dir": rel})
        try:
            src = resolve_under(self.root, rel, label="source_dir")
        except PathSafetyError as exc:
            raise BadRequest(str(exc), "UNSAFE_PATH", {"source_dir": rel}) from exc
        if not src.is_dir():
            raise BadRequest(f"source_dir 不存在：{rel}", "SOURCE_DIR_NOT_FOUND",
                             {"source_dir": rel, "container_path": str(src)})
        files = collect_files(src)
        if not any(p.suffix.lower() == ".png" for p in files):
            raise BadRequest("资产目录里没有 PNG（Godot 主资源必须是 PNG）",
                             "NO_PNG_IN_SOURCE", {"source_dir": rel})

        with self.lock:
            rec = self._data["assets"].get(asset_id)
            if rec is None:
                rec = {
                    "id": asset_id,
                    "category": category,
                    "name": name,
                    "source_dir": rel,
                    "display_name": display_name or name,
                    "tags": tags or [],
                    "metadata": metadata or {},
                    "approved": None,
                    "current_version": 0,
                    "content_hash": None,
                    "versions": [],
                    "created_at": now_iso(),
                    "updated_at": now_iso(),
                }
                self._data["assets"][asset_id] = rec
                created = True
            else:
                if rec["source_dir"] != rel:
                    raise Conflict(
                        "该 asset_id 已绑定到另一个 source_dir，拒绝悄悄改绑；"
                        "请换一个 asset_id 或先人工迁移",
                        {"asset_id": asset_id, "registered": rec["source_dir"],
                         "requested": rel})
                created = False
                if display_name:
                    rec["display_name"] = display_name
                if tags is not None:
                    rec["tags"] = tags
                if metadata is not None:
                    rec["metadata"] = metadata
            rec["updated_at"] = now_iso()
            self._save()
            return {**self._view(rec), "created": created}

    def approve(self, asset_id: str, reviewer: str, note: str | None = None) -> dict[str, Any]:
        parse_asset_id(asset_id)
        with self.lock:
            rec = self.get_raw(asset_id)
            if rec is None:
                raise NotFound(f"资产未入库：{asset_id}", {"asset_id": asset_id})
            src = self.root / rec["source_dir"]
            if not src.is_dir():
                raise Conflict("资产目录已不存在，无法审核", {"asset_id": asset_id,
                                                              "source_dir": rec["source_dir"]})
            content_hash, entries = tree_hash(src)
            rec["approved"] = {
                "hash": content_hash,
                "by": reviewer,
                "at": now_iso(),
                "note": note or "",
                "file_count": len(entries),
            }
            rec["updated_at"] = now_iso()
            self._save()
            return self._view(rec)

    def prepare_delivery(self, asset_id: str) -> dict[str, Any]:
        """Compute current content and decide the delivery version — no write.

        Caller must hold ``self.lock`` from this call until ``record_delivery`` so two
        concurrent exports cannot both claim the same next version.
        """
        parse_asset_id(asset_id)
        rec = self.get_raw(asset_id)
        if rec is None:
            raise NotFound(f"资产未入库：{asset_id}", {"asset_id": asset_id})
        src = self.root / rec["source_dir"]
        if not src.is_dir():
            raise Conflict("资产目录已不存在", {"asset_id": asset_id,
                                               "source_dir": rec["source_dir"]})
        files = collect_files(src)
        if not files:
            raise Conflict("资产目录为空", {"asset_id": asset_id})
        content_hash, entries = tree_hash(src, files)

        approved_hash = (rec.get("approved") or {}).get("hash")
        if settings.delivery_require_approval and approved_hash != content_hash:
            raise ApiError(
                409, "NOT_APPROVED",
                "当前内容尚未审核通过（内容一旦变化，旧审核自动失效）",
                {"asset_id": asset_id, "current_hash": content_hash,
                 "approved_hash": approved_hash,
                 "action": f"POST /assets/approve {{\"asset_id\": \"{asset_id}\", \"reviewer\": \"...\"}}"})

        # Re-using the exact bytes of an already delivered version is a duplicate,
        # not a new version (this also makes rollback re-delivery safe).
        for v in rec.get("versions") or []:
            if v.get("content_hash") == content_hash:
                return {"record": rec, "source": src, "files": files, "entries": entries,
                        "content_hash": content_hash, "version": int(v["version"]),
                        "reused": True, "duplicate": True}

        version = int(rec.get("current_version") or 0) + 1
        return {"record": rec, "source": src, "files": files, "entries": entries,
                "content_hash": content_hash, "version": version,
                "reused": False, "duplicate": False}

    def record_delivery(self, asset_id: str, *, version: int, content_hash: str,
                        bundle_id: str, file_count: int, job_id: str | None = None,
                        files: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        with self.lock:
            rec = self.get_raw(asset_id)
            if rec is None:
                raise NotFound(f"资产未入库：{asset_id}", {"asset_id": asset_id})
            if rec.get("content_hash") == content_hash and rec.get("current_version"):
                return self._view(rec)
            # Re-exporting an older version's bytes must not append a duplicate version
            # and must never move current_version backwards.
            for v in rec.get("versions") or []:
                if v.get("content_hash") == content_hash:
                    return self._view(rec)
            rec.setdefault("versions", []).append({
                "version": version,
                "content_hash": content_hash,
                "bundle_id": bundle_id,
                "file_count": file_count,
                "job_id": job_id,
                "files": files or [],
                "created_at": now_iso(),
            })
            rec["current_version"] = version
            rec["content_hash"] = content_hash
            rec["updated_at"] = now_iso()
            self._save()
            return self._view(rec)


registry = AssetRegistry()
