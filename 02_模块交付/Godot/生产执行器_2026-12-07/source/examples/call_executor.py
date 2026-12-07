#!/usr/bin/env python3
"""外部程序调用示例：把一份任务交给执行器，读回结构化结果。

演示三件事：
  1. 用子进程调用执行器（和 n8n / 导演 Agent 的调用方式一致）
  2. 读取 executor.json / summary.json 做后续决策
  3. 调 FFmpeg 合成预览视频

运行：
    python examples/call_executor.py
    python examples/call_executor.py --task tasks/demo_camera.json --no-encode
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "tools" / "director_runtime.py"
DEFAULT_OUT = Path(r"E:\AnimationLab\renders\director-runtime-spike\example-call")


def call(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(CLI)] + args,
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--task", default="tasks/demo_basic.json")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--no-encode", action="store_true")
    args = parser.parse_args()

    task_path = (ROOT / args.task).resolve()
    if not task_path.is_file():
        print(f"任务不存在: {task_path}", file=sys.stderr)
        return 3

    print(f"1) 提交任务: {task_path.name}")
    result = call(["run", "--task", str(task_path), "--out", args.out, "--json", "--force"])
    payload = json.loads(result.stdout.strip().splitlines()[-1]) if result.stdout.strip() else {}

    if result.returncode != 0:
        print(f"   失败，退出码 {result.returncode}")
        for problem in (payload.get("validation") or {}).get("problems", []):
            print(f"   - {problem}")
        return result.returncode

    print(f"   成功：{payload['frames']} 帧，{payload['resolution']}，耗时 {payload['elapsed_seconds']}s")

    print("2) 读取摘要")
    summary = json.loads((Path(args.out) / "summary.json").read_text(encoding="utf-8"))
    print(f"   引擎：{summary['runtime']['godot']} / {summary['runtime']['adapter']}")
    print(f"   帧区间：{summary['frame_start']}..{summary['frame_end']} @ {summary['fps']}fps")
    manifest = json.loads((Path(args.out) / "manifest.json").read_text(encoding="utf-8"))
    first, last = manifest["frames"][0], manifest["frames"][-1]
    print(f"   首帧：{first['file']} ({first['bytes']} 字节, {first['sha256'][:16]}…)")
    print(f"   末帧：{last['file']} ({last['bytes']} 字节, {last['sha256'][:16]}…)")

    if args.no_encode:
        return 0

    print("3) 合成预览视频")
    encoded = call(["encode", "--run", args.out, "--json"])
    if encoded.returncode != 0:
        print(f"   FFmpeg 失败，退出码 {encoded.returncode}", file=sys.stderr)
        return encoded.returncode
    info = json.loads(encoded.stdout.strip().splitlines()[-1])
    probe = info["probe"]
    print(f"   {info['out']}  {probe['width']}x{probe['height']}  {probe['nb_read_frames']} 帧  {info['bytes']} 字节")
    return 0


if __name__ == "__main__":
    sys.exit(main())
