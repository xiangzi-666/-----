"""Runtime configuration — everything comes from environment variables (see .env.example)."""
from __future__ import annotations

import os
from pathlib import Path

APP_VERSION = "1.0.0"


def _int(name: str, default: int, lo: int | None = None, hi: int | None = None) -> int:
    raw = os.getenv(name)
    try:
        val = int(raw) if raw not in (None, "") else default
    except ValueError:
        val = default
    if lo is not None:
        val = max(lo, val)
    if hi is not None:
        val = min(hi, val)
    return val


def _bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or raw == "":
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


class Settings:
    def __init__(self) -> None:
        self.version = APP_VERSION
        self.asset_root = Path(os.getenv("ASSET_ROOT", "/data/assets"))
        self.temp_root = Path(os.getenv("TEMP_ROOT", "/data/temp"))
        self.vendor_root = Path(os.getenv("PIXEL_ART_STUDIO_ROOT", "/opt/pixel-art-studio"))

        self.job_workers = _int("JOB_WORKERS", 2, 1, 8)
        self.job_timeout_s = _int("JOB_TIMEOUT_S", 180, 5, 1800)
        self.max_upload_mb = _int("MAX_UPLOAD_MB", 32, 1, 512)
        self.max_script_kb = _int("MAX_SCRIPT_KB", 256, 4, 4096)

        self.allow_build_script = _bool("ALLOW_BUILD_SCRIPT", True)
        self.allow_source_image = _bool("ALLOW_SOURCE_IMAGE", True)

        self.log_level = os.getenv("LOG_LEVEL", "info")
        self.godot_project_root = os.getenv("GODOT_PROJECT_ROOT", "").strip()

        # Delivery: the only directory shared with Windows for asset hand-off.
        # Never the Godot project itself — see docs/DELIVERY.md.
        self.exchange_root = Path(os.getenv("EXCHANGE_ROOT", "/exchange"))
        self.delivery_require_approval = _bool("DELIVERY_REQUIRE_APPROVAL", True)
        self.delivery_max_file_mb = _int("DELIVERY_MAX_FILE_MB", 64, 1, 1024)

    # derived locations -----------------------------------------------------
    @property
    def jobs_dir(self) -> Path:
        return self.temp_root / "jobs"

    @property
    def staging_dir(self) -> Path:
        return self.temp_root / "staging"

    @property
    def upload_dir(self) -> Path:
        return self.temp_root / "uploads"

    @property
    def versions_dir(self) -> Path:
        return self.asset_root / ".versions"

    @property
    def metadata_dir(self) -> Path:
        return self.asset_root / "metadata"

    @property
    def engine_scripts(self) -> Path:
        return self.vendor_root / "scripts"

    def ensure_dirs(self) -> None:
        for p in (self.asset_root, self.temp_root, self.jobs_dir, self.staging_dir,
                  self.upload_dir, self.metadata_dir):
            p.mkdir(parents=True, exist_ok=True)

    # exchange helpers ------------------------------------------------------
    @property
    def exchange_outbox(self) -> Path:
        return self.exchange_root / "outbox"

    @property
    def exchange_inbox(self) -> Path:
        return self.exchange_root / "inbox"

    @property
    def exchange_staging(self) -> Path:
        return self.exchange_root / ".staging"

    def ensure_exchange(self) -> bool:
        """Create exchange subdirs; returns False when the volume is not mounted/writable."""
        try:
            for p in (self.exchange_outbox, self.exchange_inbox, self.exchange_staging):
                p.mkdir(parents=True, exist_ok=True)
            probe = self.exchange_root / ".write_probe"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink()
            return True
        except OSError:
            return False


settings = Settings()
