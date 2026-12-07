#!/usr/bin/env python3
"""director_runtime.py — Godot 自动化执行器的外部入口。

用法（在本目录下）：
    python tools/director_runtime.py run --task tasks/demo_basic.json
    python tools/director_runtime.py run --task tasks/demo_basic.json --out <dir> --trace
    python tools/director_runtime.py inspect --task tasks/demo_basic.json --out <dir>
    python tools/director_runtime.py encode --run <dir> --out <dir>/preview.mp4
    python tools/director_runtime.py verify --a <dir1> --b <dir2>
    python tools/director_runtime.py doctor

退出码：
    0  成功
    2  参数/用法错误
    3  任务文件不存在或 JSON 读不了
    4  任务校验失败（由 Godot 侧返回）
    5  Godot 运行期失败
    6  输出校验失败（帧缺失、尺寸不符、确定性比对不一致）
    7  超时
    8  Godot 可执行文件启动失败
    9  FFmpeg 合成/探测失败
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SCRIPT_DIR.parent

DEFAULT_GODOT = Path(r"E:\AnimationLab\tools\Godot\Godot_v4.7.2-stable_win64_console.exe")
DEFAULT_FFMPEG_DIR = Path(r"E:\AnimationLab\tools\FFmpeg\ffmpeg-9.1-full_build-shared\bin")
DEFAULT_RENDER_ROOT = Path(r"E:\AnimationLab\renders\director-runtime-spike")
BOOT_SCENE = "res://runtime/boot.tscn"

EXIT_OK = 0
EXIT_USAGE = 2
EXIT_TASK_UNREADABLE = 3
EXIT_TASK_INVALID = 4
EXIT_RUNTIME = 5
EXIT_OUTPUT = 6
EXIT_TIMEOUT = 7
EXIT_ENGINE_LAUNCH = 8
EXIT_FFMPEG = 9

MAX_TIMEOUT = 6 * 60 * 60


class ExecutorError(Exception):
    def __init__(self, code: int, message: str, detail: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail or {}


# --------------------------------------------------------------------------- #
# 路径与进程工具
# --------------------------------------------------------------------------- #

def resolve_godot() -> Path:
    env = os.environ.get("GODOT_BIN")
    candidates = [Path(env)] if env else []
    candidates.append(DEFAULT_GODOT)
    for candidate in candidates:
        if candidate and candidate.is_file():
            return candidate
    raise ExecutorError(
        EXIT_ENGINE_LAUNCH,
        "找不到 Godot 可执行文件；请设置 GODOT_BIN 或确认默认路径存在",
        {"tried": [str(p) for p in candidates]},
    )


def resolve_ffmpeg(name: str) -> Path:
    env = os.environ.get("FFMPEG_BIN")
    if env:
        found = Path(env)
        if found.is_file():
            return found
    candidate = DEFAULT_FFMPEG_DIR / f"{name}.exe"
    if candidate.is_file():
        return candidate
    on_path = shutil.which(name)
    if on_path:
        return Path(on_path)
    raise ExecutorError(EXIT_FFMPEG, f"找不到 {name}（可用 FFMPEG_BIN 指定目录）")


def safe_label(text: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", text).strip("._-")
    return cleaned[:48] or "task"


def now_stamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S")


def read_task(path: Path) -> dict:
    if not path.is_file():
        raise ExecutorError(EXIT_TASK_UNREADABLE, f"任务文件不存在: {path}")
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ExecutorError(EXIT_TASK_UNREADABLE, f"任务文件读取失败: {path} ({exc})") from exc
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ExecutorError(
            EXIT_TASK_UNREADABLE,
            f"任务 JSON 解析失败: 第 {exc.lineno} 行第 {exc.colno} 列 {exc.msg}",
        ) from exc
    if not isinstance(data, dict):
        raise ExecutorError(EXIT_TASK_UNREADABLE, "任务文件顶层必须是 JSON 对象")
    return data


def resolve_project(value: str | None) -> Path:
    """目标 Godot 工程。必须自带本执行器的 runtime/ 脚本。"""
    project = Path(value).expanduser().resolve() if value else PROJECT_DIR
    if not (project / "project.godot").is_file():
        raise ExecutorError(EXIT_USAGE, f"不是 Godot 工程目录（缺 project.godot）: {project}")
    if not (project / "runtime" / "boot.tscn").is_file():
        raise ExecutorError(
            EXIT_USAGE,
            f"目标工程缺少执行器脚本: {project / 'runtime' / 'boot.tscn'}",
            {"hint": "把本工程的 runtime/ 目录复制到目标工程即可；目前默认使用 director-runtime-spike 自身"},
        )
    return project


def prepare_out_dir(out: Path, force: bool) -> Path:
    if out.exists():
        if not out.is_dir():
            raise ExecutorError(EXIT_USAGE, f"--out 已存在且不是目录: {out}")
        if any(out.iterdir()) and not force:
            raise ExecutorError(
                EXIT_USAGE,
                f"输出目录非空，拒绝覆盖: {out}（换一个 --out，或显式加 --force）",
            )
    else:
        out.mkdir(parents=True, exist_ok=True)
    return out


def kill_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                capture_output=True,
                check=False,
            )
        else:
            proc.kill()
    except OSError:
        proc.kill()


def _pump(stream, sink: list[str]) -> None:
    try:
        for line in stream:
            sink.append(line.rstrip("\r\n"))
    finally:
        try:
            stream.close()
        except OSError:
            pass


# --------------------------------------------------------------------------- #
# Godot 调用
# --------------------------------------------------------------------------- #

def engine_command(
    godot: Path,
    project_dir: Path,
    task_path: Path,
    out_dir: Path,
    mode: str,
    trace: bool,
    tag: str,
    resolution: tuple[int, int],
    frames_hint: int,
) -> list[str]:
    # 迭代上限是防呆：脚本加载失败时 Godot 不会自己退出，靠它兜底而不是干等超时。
    quit_after = max(600, frames_hint * 3 + 600)
    cmd = [
        str(godot),
        "--path", str(project_dir),
        "--scene", BOOT_SCENE,
        "--rendering-driver", "vulkan",
        "--resolution", f"{resolution[0]}x{resolution[1]}",
        "--position", "-6000,-6000",
        "--disable-vsync",
        "--fixed-fps", "30",
        "--quit-after", str(quit_after),
        "--log-file", str(out_dir / "godot.log"),
        "--",
        "--task", str(task_path),
        "--out", str(out_dir),
        "--mode", mode,
        "--engine-tag", tag,
    ]
    if trace:
        cmd.append("--trace")
    return cmd


def call_engine(
    project_dir: Path,
    task_path: Path,
    out_dir: Path,
    mode: str,
    trace: bool,
    timeout: float,
    tag: str,
) -> dict:
    godot = resolve_godot()
    task = read_task(task_path)
    render = task.get("render") if isinstance(task.get("render"), dict) else {}
    width = render.get("width", 640)
    height = render.get("height", 360)
    if not isinstance(width, int) or not isinstance(height, int):
        width, height = 640, 360
    resolution = (max(16, min(width, 7680)), max(16, min(height, 7680)))
    start = render.get("frame_start", 0)
    end = render.get("frame_end", 0)
    frames_hint = (end - start + 1) if isinstance(start, int) and isinstance(end, int) and end >= start else 1

    cmd = engine_command(godot, project_dir, task_path, out_dir, mode, trace, tag, resolution, frames_hint)
    stdout_lines: list[str] = []
    stderr_lines: list[str] = []
    started = time.perf_counter()

    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(project_dir),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            stdin=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=creationflags,
        )
    except OSError as exc:
        raise ExecutorError(EXIT_ENGINE_LAUNCH, f"Godot 启动失败: {exc}", {"command": cmd}) from exc

    threads = [
        threading.Thread(target=_pump, args=(proc.stdout, stdout_lines), daemon=True),
        threading.Thread(target=_pump, args=(proc.stderr, stderr_lines), daemon=True),
    ]
    for thread in threads:
        thread.start()

    timed_out = False
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        kill_tree(proc)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            pass
    for thread in threads:
        thread.join(timeout=5)

    elapsed = time.perf_counter() - started
    (out_dir / "stdout.log").write_text("\n".join(stdout_lines) + "\n", encoding="utf-8")
    (out_dir / "stderr.log").write_text("\n".join(stderr_lines) + "\n", encoding="utf-8")

    summary = None
    for line in stdout_lines:
        if line.startswith("RUNTIME_SUMMARY "):
            try:
                summary = json.loads(line[len("RUNTIME_SUMMARY "):])
            except json.JSONDecodeError:
                summary = None
    if summary is None:
        summary_path = out_dir / "summary.json"
        if summary_path.is_file():
            try:
                summary = json.loads(summary_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                summary = None

    return {
        "command": cmd,
        "exit_code": proc.returncode,
        "timed_out": timed_out,
        "elapsed_seconds": round(elapsed, 3),
        "stdout": stdout_lines,
        "stderr": stderr_lines,
        "summary": summary,
    }


def validate_render(out_dir: Path, summary: dict, want_trace: bool) -> dict:
    problems: list[str] = []
    render = summary.get("render") or {}
    expected = None
    if isinstance(render, dict) and isinstance(render.get("frame_start"), int) and isinstance(render.get("frame_end"), int):
        expected = render["frame_end"] - render["frame_start"] + 1

    manifest_path = out_dir / "manifest.json"
    manifest = None
    if not manifest_path.is_file():
        problems.append("缺少 manifest.json")
    else:
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            problems.append(f"manifest.json 解析失败: {exc}")

    frames_checked = 0
    missing: list[int] = []
    size_mismatch: list[int] = []
    if manifest and isinstance(manifest.get("frames"), list):
        if expected is not None and len(manifest["frames"]) != expected:
            problems.append(f"清单帧数 {len(manifest['frames'])} != 期望 {expected}")
        for record in manifest["frames"]:
            path = out_dir / record["file"]
            frames_checked += 1
            if not path.is_file():
                missing.append(record.get("index"))
                continue
            if path.stat().st_size != record.get("bytes"):
                size_mismatch.append(record.get("index"))
    else:
        problems.append("缺少帧清单内容")

    if missing:
        problems.append(f"缺失 {len(missing)} 个帧文件（前 10: {missing[:10]}）")
    if size_mismatch:
        problems.append(f"{len(size_mismatch)} 个帧文件大小与清单不符（前 10: {size_mismatch[:10]}）")

    if summary.get("frames_written") != expected and expected is not None:
        problems.append(f"summary.frames_written={summary.get('frames_written')} != 期望 {expected}")

    resolution = summary.get("resolution")
    if isinstance(resolution, list) and len(resolution) == 2 and isinstance(render, dict):
        if resolution[0] != render.get("width") or resolution[1] != render.get("height"):
            problems.append(f"输出分辨率 {resolution} 与任务 {render.get('width')}x{render.get('height')} 不符")

    errors_log = out_dir / "errors.log"
    if errors_log.is_file() and errors_log.stat().st_size > 0:
        problems.append("errors.log 非空")

    trace_ok = (out_dir / "state_trace.jsonl").is_file()
    if want_trace and not trace_ok:
        problems.append("要求 --trace 但缺少 state_trace.jsonl")

    return {
        "ok": not problems,
        "problems": problems,
        "frames_checked": frames_checked,
        "expected_frames": expected,
        "manifest": "manifest.json" if manifest else None,
        "trace_present": trace_ok,
    }


def write_executor_report(out_dir: Path, payload: dict) -> None:
    path = out_dir / "executor.json"
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


# --------------------------------------------------------------------------- #
# 子命令
# --------------------------------------------------------------------------- #

def cmd_run(args, mode: str) -> int:
    task_path = Path(args.task).expanduser().resolve()
    task = read_task(task_path)
    label = safe_label(str(task.get("label", "task")))
    project_dir = resolve_project(getattr(args, "project", None))

    if args.out:
        out_dir = Path(args.out).expanduser().resolve()
    else:
        out_dir = DEFAULT_RENDER_ROOT / label / f"run-{now_stamp()}"
    prepare_out_dir(out_dir, args.force)

    result = call_engine(
        project_dir=project_dir,
        task_path=task_path,
        out_dir=out_dir,
        mode=mode,
        trace=args.trace,
        timeout=args.timeout,
        tag=args.tag,
    )

    summary = result["summary"] or {}
    validation = {"ok": False, "problems": ["没有拿到运行摘要"]}
    if result["timed_out"]:
        problems = [f"Godot 超过 {args.timeout:g}s 未退出，已强制结束"]
    elif result["exit_code"] != 0:
        problems = [f"Godot 退出码 {result['exit_code']}"]
        error = summary.get("error") if isinstance(summary.get("error"), dict) else None
        if error:
            problems.append(f"{error.get('code')}: {error.get('message')}")
        validation = {"ok": False, "problems": problems}
    elif mode == "render":
        validation = validate_render(out_dir, summary, args.trace)
    else:
        scene_json = out_dir / "scene.json"
        problems = [] if scene_json.is_file() else ["inspect 模式未生成 scene.json"]
        validation = {"ok": not problems, "problems": problems, "scene_json": scene_json.is_file()}

    report = {
        "command": "run" if mode == "render" else "inspect",
        "task": str(task_path),
        "label": label,
        "project": str(project_dir),
        "out": str(out_dir),
        "ok": bool(summary.get("ok")) and validation["ok"] and not result["timed_out"],
        "exit_code": result["exit_code"],
        "elapsed_seconds": result["elapsed_seconds"],
        "frames": summary.get("frames_written"),
        "resolution": summary.get("resolution"),
        "fps": summary.get("fps"),
        "validation": validation,
        "engine_error": summary.get("error"),
        "validation_errors": summary.get("validation_errors") or [],
        "bind_errors": summary.get("bind_errors") or [],
        "engine_command": result["command"],
        "godot_log": str(out_dir / "godot.log"),
        "runtime_log": str(out_dir / "runtime.log"),
    }
    write_executor_report(out_dir, report)

    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    else:
        print(f"[{report['command']}] {label} -> {out_dir}")
        if report["ok"]:
            print(f"  成功：{report['frames']} 帧，{report['resolution']} @ {report['fps']}fps，耗时 {report['elapsed_seconds']}s")
        else:
            print(f"  失败：Godot 退出码 {result['exit_code']}，耗时 {report['elapsed_seconds']}s")
            for problem in validation["problems"]:
                print(f"  - {problem}")
            if summary.get("error"):
                print(f"  - {summary['error'].get('code')}: {summary['error'].get('message')}")
            for item in report["validation_errors"][:5]:
                print(f"  - {item.get('code')} @ {item.get('path')}: {item.get('message')}")
            for item in report["bind_errors"][:5]:
                print(f"  - {item.get('code')} @ {item.get('path')}: {item.get('message')}")

    if report["ok"]:
        return EXIT_OK
    if result["timed_out"]:
        return EXIT_TIMEOUT
    if result["exit_code"] in (EXIT_USAGE, EXIT_TASK_UNREADABLE, EXIT_TASK_INVALID, EXIT_RUNTIME, EXIT_OUTPUT):
        return int(result["exit_code"])
    if result["exit_code"] == 0:
        return EXIT_OUTPUT
    return EXIT_RUNTIME


def cmd_encode(args) -> int:
    run_dir = Path(args.run).expanduser().resolve()
    manifest_path = run_dir / "manifest.json"
    if not manifest_path.is_file():
        raise ExecutorError(EXIT_USAGE, f"找不到 manifest.json: {manifest_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    frames = manifest.get("frames") or []
    if not frames:
        raise ExecutorError(EXIT_OUTPUT, "清单里没有帧")

    first = Path(frames[0]["file"]).name
    match = re.match(r"^(.*?)(\d+)\.png$", first)
    if not match:
        raise ExecutorError(EXIT_OUTPUT, f"无法从文件名推导序号: {first}")
    prefix, digits = match.group(1), match.group(2)
    start_number = int(digits)
    pattern = f"{prefix}%0{len(digits)}d.png"

    fps = args.fps or manifest.get("fps")
    if not fps:
        summary_path = run_dir / "summary.json"
        if summary_path.is_file():
            summary = json.loads(summary_path.read_text(encoding="utf-8"))
            fps = summary.get("fps")
    if not fps:
        raise ExecutorError(EXIT_USAGE, "无法确定帧率，请显式传 --fps")

    out_file = Path(args.out).expanduser().resolve() if args.out else run_dir / "preview.mp4"
    out_file.parent.mkdir(parents=True, exist_ok=True)

    ffmpeg = resolve_ffmpeg("ffmpeg")
    cmd = [
        str(ffmpeg),
        "-y", "-hide_banner", "-loglevel", "error",
        "-framerate", str(fps),
        "-start_number", str(start_number),
        "-i", str(run_dir / "frames" / pattern),
        "-frames:v", str(len(frames)),
        "-c:v", "libx264",
        "-preset", args.preset,
        "-crf", str(args.crf),
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        str(out_file),
    ]
    started = time.perf_counter()
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False)
    elapsed = time.perf_counter() - started
    if proc.returncode != 0:
        raise ExecutorError(
            EXIT_FFMPEG,
            "FFmpeg 合成失败",
            {"stderr": (proc.stderr or "").strip()[-2000:], "command": cmd},
        )

    probe = probe_video(out_file)
    frames_in_video = probe.get("nb_read_frames") or probe.get("nb_frames")
    problems = []
    if frames_in_video is not None and int(frames_in_video) != len(frames):
        problems.append(f"视频帧数 {frames_in_video} != PNG 帧数 {len(frames)}")
    if probe.get("width") not in (None, manifest.get("width")):
        problems.append(f"视频宽度 {probe.get('width')} != {manifest.get('width')}")
    if probe.get("height") not in (None, manifest.get("height")):
        problems.append(f"视频高度 {probe.get('height')} != {manifest.get('height')}")

    report = {
        "command": "encode",
        "run": str(run_dir),
        "out": str(out_file),
        "ok": not problems,
        "problems": problems,
        "fps": float(fps),
        "png_frames": len(frames),
        "elapsed_seconds": round(elapsed, 3),
        "ffmpeg_command": cmd,
        "probe": probe,
        "bytes": out_file.stat().st_size,
    }
    (run_dir / "encode.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    else:
        print(f"[encode] {out_file}")
        print(f"  PNG {len(frames)} 帧 @ {fps}fps -> 视频 {probe.get('width')}x{probe.get('height')}，{frames_in_video} 帧，{report['bytes']} 字节，耗时 {report['elapsed_seconds']}s")
        for problem in problems:
            print(f"  - {problem}")
    return EXIT_OK if report["ok"] else EXIT_OUTPUT


def probe_video(path: Path) -> dict:
    ffprobe = resolve_ffmpeg("ffprobe")
    cmd = [
        str(ffprobe), "-v", "error",
        "-select_streams", "v:0",
        "-count_frames",
        "-show_entries", "stream=width,height,nb_frames,nb_read_frames,r_frame_rate,duration,codec_name,pix_fmt",
        "-of", "json",
        str(path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False)
    if proc.returncode != 0:
        raise ExecutorError(EXIT_FFMPEG, "ffprobe 探测失败", {"stderr": proc.stderr})
    data = json.loads(proc.stdout or "{}")
    streams = data.get("streams") or [{}]
    stream = streams[0]
    return {
        "codec": stream.get("codec_name"),
        "width": stream.get("width"),
        "height": stream.get("height"),
        "pix_fmt": stream.get("pix_fmt"),
        "nb_frames": stream.get("nb_frames"),
        "nb_read_frames": stream.get("nb_read_frames"),
        "r_frame_rate": stream.get("r_frame_rate"),
        "duration": stream.get("duration"),
    }


def cmd_verify(args) -> int:
    dir_a = Path(args.a).expanduser().resolve()
    dir_b = Path(args.b).expanduser().resolve()
    manifest_a = load_manifest(dir_a)
    manifest_b = load_manifest(dir_b)

    problems: list[str] = []
    frames_a = manifest_a.get("frames") or []
    frames_b = manifest_b.get("frames") or []
    if len(frames_a) != len(frames_b):
        problems.append(f"帧数不一致: A={len(frames_a)} B={len(frames_b)}")

    pixel_mismatch: list[int] = []
    byte_mismatch: list[int] = []
    for left, right in zip(frames_a, frames_b):
        if left.get("index") != right.get("index"):
            problems.append(f"帧序号错位: {left.get('index')} vs {right.get('index')}")
            break
        if left.get("pixel_sha256") != right.get("pixel_sha256"):
            pixel_mismatch.append(left.get("index"))
        if left.get("sha256") != right.get("sha256"):
            byte_mismatch.append(left.get("index"))

    if pixel_mismatch:
        problems.append(f"{len(pixel_mismatch)} 帧像素不一致（前 10: {pixel_mismatch[:10]}）")
    if byte_mismatch:
        problems.append(f"{len(byte_mismatch)} 帧 PNG 字节不一致（前 10: {byte_mismatch[:10]}）")

    trace_result = compare_traces(dir_a, dir_b)
    if trace_result["compared"] and trace_result["mismatch_lines"]:
        problems.append(f"状态轨迹有 {len(trace_result['mismatch_lines'])} 行不一致")

    key_frames = []
    if args.key_frames:
        for token in args.key_frames.split(","):
            token = token.strip()
            if not token:
                continue
            index = int(token)
            key_frames.append(check_key_frame(frames_a, frames_b, index))

    report = {
        "command": "verify",
        "a": str(dir_a),
        "b": str(dir_b),
        "ok": not problems,
        "problems": problems,
        "frames": len(frames_a),
        "pixel_mismatch": pixel_mismatch,
        "byte_mismatch": byte_mismatch,
        "trace": trace_result,
        "key_frames": key_frames,
        "resolution": [manifest_a.get("width"), manifest_a.get("height")],
    }
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    else:
        print(f"[verify] A={dir_a}")
        print(f"         B={dir_b}")
        print(f"  帧数 {len(frames_a)} vs {len(frames_b)}；像素不一致 {len(pixel_mismatch)}；字节不一致 {len(byte_mismatch)}")
        if trace_result["compared"]:
            print(f"  状态轨迹比对 {trace_result['lines']} 行，不一致 {len(trace_result['mismatch_lines'])} 行")
        for item in key_frames:
            print(f"  关键帧 {item['index']}: {'一致' if item['same'] else '不一致'}")
        for problem in problems:
            print(f"  - {problem}")
    return EXIT_OK if report["ok"] else EXIT_OUTPUT


def load_manifest(directory: Path) -> dict:
    path = directory / "manifest.json"
    if not path.is_file():
        raise ExecutorError(EXIT_USAGE, f"目录里没有 manifest.json: {directory}")
    return json.loads(path.read_text(encoding="utf-8"))


def compare_traces(dir_a: Path, dir_b: Path) -> dict:
    path_a = dir_a / "state_trace.jsonl"
    path_b = dir_b / "state_trace.jsonl"
    if not (path_a.is_file() and path_b.is_file()):
        return {"compared": False, "lines": 0, "mismatch_lines": []}
    lines_a = path_a.read_text(encoding="utf-8").splitlines()
    lines_b = path_b.read_text(encoding="utf-8").splitlines()
    mismatch = []
    for index, (left, right) in enumerate(zip(lines_a, lines_b)):
        if left != right:
            mismatch.append(index)
    if len(lines_a) != len(lines_b):
        mismatch.append(max(len(lines_a), len(lines_b)) - 1)
    return {"compared": True, "lines": min(len(lines_a), len(lines_b)), "mismatch_lines": mismatch}


def check_key_frame(frames_a: list, frames_b: list, index: int) -> dict:
    left = next((f for f in frames_a if f.get("index") == index), None)
    right = next((f for f in frames_b if f.get("index") == index), None)
    if left is None or right is None:
        return {"index": index, "same": False, "reason": "帧不存在"}
    return {
        "index": index,
        "same": left.get("pixel_sha256") == right.get("pixel_sha256") and left.get("sha256") == right.get("sha256"),
        "pixel_sha256": left.get("pixel_sha256"),
    }


def cmd_doctor(args) -> int:
    info: dict = {
        "project": str(PROJECT_DIR),
        "render_root": str(DEFAULT_RENDER_ROOT),
        "python": sys.version.split()[0],
    }
    try:
        godot = resolve_godot()
        result = subprocess.run([str(godot), "--version"], capture_output=True, text=True, timeout=60)
        info["godot"] = str(godot)
        info["godot_version"] = (result.stdout or "").strip().splitlines()[-1] if result.stdout else ""
    except (ExecutorError, subprocess.SubprocessError) as exc:
        info["godot_error"] = str(exc)
    try:
        ffmpeg = resolve_ffmpeg("ffmpeg")
        result = subprocess.run([str(ffmpeg), "-version"], capture_output=True, text=True, timeout=60)
        first = (result.stdout or "").strip().splitlines()
        info["ffmpeg"] = str(ffmpeg)
        info["ffmpeg_version"] = first[0] if first else ""
    except (ExecutorError, subprocess.SubprocessError) as exc:
        info["ffmpeg_error"] = str(exc)
    info["gpu_hint"] = "运行一次 run 后见 summary.json 的 runtime.adapter"
    if args.json:
        print(json.dumps(info, ensure_ascii=False))
    else:
        for key, value in info.items():
            print(f"{key:16} {value}")
    return EXIT_OK


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="director_runtime",
        description="通过命令行驱动 Godot 执行场景并输出 PNG 序列",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    def add_common_run_flags(target: argparse.ArgumentParser) -> None:
        target.add_argument("--task", required=True, help="任务 JSON 路径")
        target.add_argument("--project", help="目标 Godot 工程目录（默认本工程；需自带 runtime/ 脚本）")
        target.add_argument("--out", help="输出目录（默认落在 E:\\AnimationLab\\renders\\director-runtime-spike 下）")
        target.add_argument("--trace", action="store_true", help="额外输出 state_trace.jsonl 逐帧状态")
        target.add_argument("--timeout", type=float, default=300.0, help="Godot 超时秒数（默认 300）")
        target.add_argument("--force", action="store_true", help="允许写入非空输出目录")
        target.add_argument("--tag", default="", help="写进摘要的执行标签")
        target.add_argument("--json", action="store_true", help="只输出机器可读 JSON")

    run = sub.add_parser("run", help="执行任务并渲染 PNG 序列")
    add_common_run_flags(run)
    run.set_defaults(func=lambda a: cmd_run(a, "render"))

    inspect = sub.add_parser("inspect", help="只盘点场景结构，不渲染")
    add_common_run_flags(inspect)
    inspect.set_defaults(func=lambda a: cmd_run(a, "inspect"))

    encode = sub.add_parser("encode", help="用 FFmpeg 把 PNG 序列合成 MP4")
    encode.add_argument("--run", required=True, help="包含 manifest.json 与 frames/ 的运行目录")
    encode.add_argument("--out", help="输出 mp4 路径（默认 <run>/preview.mp4）")
    encode.add_argument("--fps", type=float, help="覆盖帧率（默认取 manifest/summary）")
    encode.add_argument("--crf", type=int, default=18, help="x264 CRF（默认 18）")
    encode.add_argument("--preset", default="medium", help="x264 preset（默认 medium）")
    encode.add_argument("--json", action="store_true")
    encode.set_defaults(func=cmd_encode)

    verify = sub.add_parser("verify", help="比对两次执行的帧与状态轨迹")
    verify.add_argument("--a", required=True)
    verify.add_argument("--b", required=True)
    verify.add_argument("--key-frames", default="", help="额外核对的关键帧，例如 0,29,59")
    verify.add_argument("--json", action="store_true")
    verify.set_defaults(func=cmd_verify)

    doctor = sub.add_parser("doctor", help="打印执行环境信息")
    doctor.add_argument("--json", action="store_true")
    doctor.set_defaults(func=cmd_doctor)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except ExecutorError as exc:
        payload = {"command": getattr(args, "command", ""), "ok": False, "error": exc.message, "code": exc.code}
        payload.update(exc.detail)
        if getattr(args, "json", False):
            print(json.dumps(payload, ensure_ascii=False))
        else:
            print(f"[error {exc.code}] {exc.message}", file=sys.stderr)
            for key, value in exc.detail.items():
                print(f"  {key}: {value}", file=sys.stderr)
        return exc.code


if __name__ == "__main__":
    sys.exit(main())
