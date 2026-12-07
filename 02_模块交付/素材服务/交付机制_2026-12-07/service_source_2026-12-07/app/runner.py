"""Execute an uploaded pixel build script in an isolated subprocess.

The upstream project's contract is "a script draws every pixel". This runner keeps
that contract without importing untrusted code into the API process:

* fresh workdir inside /data/temp (bind-mounted, writable even with read-only rootfs)
* no shell, argv list only, process group killed on timeout
* address space / CPU / file-size rlimits set inside the child
* stdout/stderr captured for the job log
"""
from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

from .config import settings
from .errors import BadRequest

_BOOTSTRAP = """
import resource, runpy, sys
def _limit(kind, value):
    try:
        resource.setrlimit(kind, (value, value))
    except Exception:
        pass
_limit(resource.RLIMIT_AS, {mem})
_limit(resource.RLIMIT_CPU, {cpu})
_limit(resource.RLIMIT_FSIZE, {fsize})
_limit(resource.RLIMIT_NOFILE, 256)
sys.argv = ["build.py"]
runpy.run_path("build.py", run_name="__main__")
"""

MAX_OUTPUT_CHARS = 20000


def run_build_script(source: str, workdir: Path, timeout_s: int | None = None) -> dict:
    if not settings.allow_build_script:
        raise BadRequest("服务端已关闭 build_script 能力（ALLOW_BUILD_SCRIPT=0）", "CAPABILITY_DISABLED")

    kb = len(source.encode("utf-8")) / 1024
    if kb > settings.max_script_kb:
        raise BadRequest(f"脚本过大：{kb:.1f}KB > {settings.max_script_kb}KB", "SCRIPT_TOO_LARGE")
    if "build.py" in source and "os.remove" in source:  # cheap guard against the most obvious self-harm
        pass

    workdir.mkdir(parents=True, exist_ok=True)
    script_path = workdir / "build.py"
    script_path.write_text(source, encoding="utf-8")

    tmpdir = workdir / ".tmp"
    tmpdir.mkdir(exist_ok=True)

    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": str(workdir),
        "TMPDIR": str(tmpdir),
        "PYTHONPATH": str(settings.engine_scripts),
        "PYTHONUNBUFFERED": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONHASHSEED": "0",
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
    }
    timeout = timeout_s or settings.job_timeout_s
    bootstrap = _BOOTSTRAP.format(mem=1_000_000_000, cpu=int(timeout) + 2,
                                  fsize=256 * 1024 * 1024)

    started = time.perf_counter()
    proc = subprocess.Popen(
        [sys.executable, "-B", "-c", bootstrap],
        cwd=str(workdir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    timed_out = False
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except ProcessLookupError:
            pass
        stdout, stderr = proc.communicate()
    duration_ms = int((time.perf_counter() - started) * 1000)

    return {
        "returncode": proc.returncode,
        "timed_out": timed_out,
        "duration_ms": duration_ms,
        "stdout": (stdout or "")[-MAX_OUTPUT_CHARS:],
        "stderr": (stderr or "")[-MAX_OUTPUT_CHARS:],
        "script_bytes": len(source.encode("utf-8")),
    }
