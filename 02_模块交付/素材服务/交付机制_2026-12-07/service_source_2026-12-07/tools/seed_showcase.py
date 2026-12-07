#!/usr/bin/env python3
"""Seed the six asset categories into the registry and export their bundles.

Idempotent: existing assets are reused, approval is refreshed, export reuses the
existing bundle when the content hash has not changed.

    python tools/seed_showcase.py
    python tools/seed_showcase.py --base http://127.0.0.1:8101
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
SEED = Path(__file__).resolve().parent / "seed_showcase"

# asset_id -> (source_dir, display_name, tags, optional build script)
SHOWCASE = {
    "character/hero_knight": ("characters/hero_knight", "Hero Knight", ["chibi", "knight"], None),
    "action/knight_walk": ("animations/knight_walk_172714", "Knight Walk", ["walk", "4f"], None),
    "expression/hero_smile": ("expressions/hero_smile", "Hero Smile", ["smile", "2f"],
                              SEED / "hero_smile_build.py"),
    "prop/potion_red": ("props/potion_red", "Red Potion", ["potion", "item"], None),
    "scene/meadow_village": ("scenes/meadow_village", "Meadow Village", ["scene", "background"], None),
    "effect/spark_burst": ("effects/spark_burst", "Spark Burst", ["fx", "4f"],
                            SEED / "spark_burst_build.py"),
}


def api(base: str, method: str, path: str, body: dict | None = None, timeout: int = 180):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method,
                                 headers={"Content-Type": "application/json; charset=utf-8"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            return exc.code, json.loads(raw)
        except ValueError:
            return exc.code, {"raw": raw}


def submit_wait(base: str, path: str, payload: dict, timeout: int = 180) -> dict:
    status, resp = api(base, "POST", path + "?wait=120", payload, timeout=timeout + 30)
    if status >= 400:
        raise SystemExit(f"提交失败 {path}: HTTP {status} {resp}")
    if resp.get("status") == "succeeded":
        return resp
    # fall back to polling if the blocking wait timed out
    job_id = resp.get("job_id")
    for _ in range(timeout // 2):
        _, job = api(base, "GET", f"/jobs/{job_id}")
        if job.get("status") in ("succeeded", "failed"):
            return job
        time.sleep(2)
    raise SystemExit(f"任务超时：{job_id}")


def ensure_generated(base: str, asset_id: str, source_dir: str, script: Path) -> None:
    category, name = asset_id.split("/", 1)
    if (ASSETS / source_dir).is_dir():
        return
    code = script.read_text(encoding="utf-8")
    job = submit_wait(base, "/assets/character", {
        "name": name, "source": "build_script", "build_script": code,
        "output_dir": source_dir, "formats": ["png", "png_scaled", "sheet"],
        "metadata": {"category": category},
    })
    if job.get("status") != "succeeded":
        raise SystemExit(f"生成失败 {asset_id}: {json.dumps(job.get('error'), ensure_ascii=False)}")
    print(f"[generated] {asset_id}")


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--base", default=os.getenv("ASSET_BASE", "http://127.0.0.1:8101"))
    args = p.parse_args()
    base = args.base.rstrip("/")

    _, health = api(base, "GET", "/health")
    if health.get("status") != "ok":
        raise SystemExit(f"服务不健康：{health}")

    summary = []
    for asset_id, (source_dir, display, tags, script) in SHOWCASE.items():
        category, name = asset_id.split("/", 1)
        if script is not None:
            ensure_generated(base, asset_id, source_dir, script)
        status, reg = api(base, "POST", "/assets/register", {
            "asset_id": asset_id, "source_dir": source_dir,
            "display_name": display, "tags": tags,
        })
        if status >= 400:
            raise SystemExit(f"入库失败 {asset_id}: {reg}")
        status, _ = api(base, "POST", "/assets/approve", {
            "asset_id": asset_id, "reviewer": "seed_showcase",
            "note": "showcase asset for delivery verification",
        })
        if status >= 400:
            raise SystemExit(f"审核失败 {asset_id}")
        status, exp = api(base, "POST", "/delivery/export", {
            "asset_id": asset_id, "target_project": "godot-asset-lab",
        })
        if status >= 400:
            raise SystemExit(f"交付失败 {asset_id}: {exp}")
        summary.append({
            "asset_id": asset_id, "version": exp["asset"]["version"],
            "bundle_id": exp["bundle_id"], "reused": exp.get("reused", False),
            "primary": exp["godot"]["primary"], "frames": exp["godot"]["frames"],
        })
        print(f"[delivered] {asset_id} v{exp['asset']['version']} bundle={exp['bundle_id']} "
              f"reused={exp.get('reused', False)}")
    print(json.dumps({"ok": True, "count": len(summary), "assets": summary},
                     ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
