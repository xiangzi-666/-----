"""Path safety: every client-supplied path must stay inside its declared root.

Rules enforced here (all of them were exercised by the acceptance tests):
  * no absolute paths, no drive letters, no UNC, no leading slash/backslash
  * no '..' segment (also after backslash normalisation)
  * no NUL / control characters
  * the *resolved* path (symlinks followed) must still sit under the root
"""
from __future__ import annotations

import re
from pathlib import Path

_DRIVE_RE = re.compile(r"^[A-Za-z]:")


class PathSafetyError(ValueError):
    """Raised when a requested path would escape its root."""


def _clean_rel(rel: str) -> Path:
    if not isinstance(rel, str) or not rel.strip():
        raise PathSafetyError("path must be a non-empty relative string")
    if "\x00" in rel:
        raise PathSafetyError("path contains a NUL byte")
    s = rel.replace("\\", "/").strip()
    if _DRIVE_RE.match(s):
        raise PathSafetyError("absolute Windows paths are not allowed")
    if s.startswith("/") or s.startswith("//"):
        raise PathSafetyError("absolute paths are not allowed")
    parts = [p for p in s.split("/") if p not in ("", ".")]
    if not parts:
        raise PathSafetyError("path resolves to nothing")
    for p in parts:
        if p == "..":
            raise PathSafetyError("parent traversal ('..') is not allowed")
        if any(ord(ch) < 32 for ch in p):
            raise PathSafetyError("path contains control characters")
    return Path(*parts)


def resolve_under(root: Path | str, rel: str, *, label: str = "path") -> Path:
    """Resolve `rel` under `root`, refusing anything that escapes it."""
    root_p = Path(root).resolve()
    target = (root_p / _clean_rel(rel))
    # resolve() follows existing symlinks; a symlink pointing outside must be rejected
    resolved = target.resolve()
    if resolved != root_p and root_p not in resolved.parents:
        raise PathSafetyError(f"{label} escapes its root: {rel!r}")
    return resolved


def rel_to_root(root: Path | str, path: Path | str) -> str:
    root_p = Path(root).resolve()
    p = Path(path).resolve()
    try:
        return p.relative_to(root_p).as_posix()
    except ValueError as exc:  # pragma: no cover - defensive
        raise PathSafetyError(f"{p} is not inside {root_p}") from exc


def safe_filename(name: str, *, allowed_ext: tuple[str, ...] | None = None) -> str:
    """Validate a single file name (no separators, no traversal)."""
    if not name or "/" in name or "\\" in name or name in (".", ".."):
        raise PathSafetyError("invalid file name")
    if any(ord(ch) < 32 for ch in name):
        raise PathSafetyError("invalid file name")
    if allowed_ext is not None and not name.lower().endswith(allowed_ext):
        raise PathSafetyError(f"file name must end with one of {allowed_ext}")
    return name
