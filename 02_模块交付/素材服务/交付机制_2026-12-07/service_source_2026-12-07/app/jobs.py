"""Async job registry.

* jobs run on a bounded thread pool (JOB_WORKERS)
* every state change is persisted to <TEMP_ROOT>/jobs/<id>.json, so /jobs/{id} still
  answers after a container restart (interrupted jobs are reported as failed, never
  as succeeded)
"""
from __future__ import annotations

import json
import os
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from .errors import ApiError


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


_TERMINAL = ("succeeded", "failed")


class JobStore:
    def __init__(self, jobs_dir: Path, workers: int, timeout_s: int) -> None:
        self.jobs_dir = Path(jobs_dir)
        self.timeout_s = timeout_s
        self._jobs: dict[str, dict[str, Any]] = {}
        self._events: dict[str, threading.Event] = {}
        self._lock = threading.RLock()
        self._pool = ThreadPoolExecutor(max_workers=max(1, workers), thread_name_prefix="asset-job")
        self.jobs_dir.mkdir(parents=True, exist_ok=True)
        self._load()

    # ---------------------------------------------------------------- storage
    def _path(self, job_id: str) -> Path:
        return self.jobs_dir / f"{job_id}.json"

    def _persist(self, job: dict[str, Any]) -> None:
        path = self._path(job["job_id"])
        tmp = path.with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(job, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, path)

    def _load(self) -> None:
        for p in sorted(self.jobs_dir.glob("*.json")):
            try:
                with open(p, "r", encoding="utf-8") as fh:
                    job = json.load(fh)
            except (OSError, ValueError):
                continue
            if job.get("status") in ("queued", "running"):
                job["status"] = "failed"
                job["finished_at"] = now_iso()
                job["error"] = {
                    "code": "INTERRUPTED_BY_RESTART",
                    "message": "容器重启时该任务尚未完成，已标记为失败；请重新提交",
                    "details": None,
                }
                self._persist(job)
            self._jobs[job["job_id"]] = job
            self._events.setdefault(job["job_id"], threading.Event()).set()

    # ---------------------------------------------------------------- queries
    def get(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return json.loads(json.dumps(job)) if job else None

    def list(self, limit: int = 20, status: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            jobs = list(self._jobs.values())
        jobs.sort(key=lambda j: j.get("created_at", ""), reverse=True)
        if status:
            jobs = [j for j in jobs if j.get("status") == status]
        return [json.loads(json.dumps(j)) for j in jobs[:limit]]

    def counts(self) -> dict[str, int]:
        with self._lock:
            out = {"queued": 0, "running": 0, "succeeded": 0, "failed": 0}
            for j in self._jobs.values():
                st = j.get("status")
                if st in out:
                    out[st] += 1
            return out

    # ---------------------------------------------------------------- lifecycle
    def create(self, kind: str, request: dict[str, Any]) -> dict[str, Any]:
        job_id = uuid.uuid4().hex[:12]
        job = {
            "job_id": job_id,
            "kind": kind,
            "status": "queued",
            "created_at": now_iso(),
            "started_at": None,
            "finished_at": None,
            "duration_ms": None,
            "request": request,
            "result": None,
            "error": None,
            "logs": [],
        }
        with self._lock:
            self._jobs[job_id] = job
            self._events.setdefault(job_id, threading.Event())
            self._persist(job)
        return json.loads(json.dumps(job))

    def submit(self, job_id: str, fn: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
        """Run `fn(job)` on the pool; `fn` returns the result dict or raises."""
        self._pool.submit(self._run, job_id, fn)

    def _log(self, job: dict[str, Any], line: str) -> None:
        job["logs"].append(line[:2000])
        if len(job["logs"]) > 200:
            del job["logs"][:-200]

    def _run(self, job_id: str, fn: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            job["status"] = "running"
            job["started_at"] = now_iso()
            started = time.perf_counter()
            self._persist(job)
        try:
            result = fn(job)
            with self._lock:
                job["status"] = "succeeded"
                job["result"] = result
                self._log(job, "job finished OK")
        except ApiError as exc:
            with self._lock:
                job["status"] = "failed"
                job["error"] = exc.to_dict()
                self._log(job, f"job failed: {exc.code}: {exc.message}")
        except Exception as exc:  # noqa: BLE001 - job errors must never crash the worker
            with self._lock:
                job["status"] = "failed"
                job["error"] = {
                    "code": "INTERNAL_ERROR",
                    "message": f"{type(exc).__name__}: {exc}",
                    "details": traceback.format_exc(limit=4),
                }
                self._log(job, f"job crashed: {type(exc).__name__}: {exc}")
        finally:
            with self._lock:
                job["finished_at"] = now_iso()
                job["duration_ms"] = int((time.perf_counter() - started) * 1000)
                self._persist(job)
            ev = self._events.get(job_id)
            if ev:
                ev.set()

    def wait(self, job_id: str, timeout: float) -> dict[str, Any] | None:
        ev = self._events.setdefault(job_id, threading.Event())
        ev.wait(max(0.0, timeout))
        return self.get(job_id)

    def is_terminal(self, job_id: str) -> bool:
        job = self.get(job_id)
        return bool(job and job.get("status") in _TERMINAL)
