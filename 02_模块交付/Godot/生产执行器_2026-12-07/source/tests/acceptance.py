#!/usr/bin/env python3
"""验收脚本：对执行器做端到端检查，并把真实结果写成 TEST-REPORT.md。

覆盖：
  1. 同输入两次执行的确定性（帧数 / 像素 / PNG 字节 / 状态轨迹 / 场景快照）
  2. 多分辨率、多帧率、纯动画片段、1280x720 基准
  3. 异常输入的退出码与错误码
  4. PNG 序列经 FFmpeg 合成 MP4 并回读校验

用法：python tests/acceptance.py
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "tools" / "director_runtime.py"
TASKS = ROOT / "tasks"
OUT_ROOT = Path(r"E:\AnimationLab\renders\director-runtime-spike\acceptance")
REPORT = ROOT / "TEST-REPORT.md"

RENDER_CASES = [
    ("det-a", "demo_basic.json", ["--trace"]),
    ("det-b", "demo_basic.json", ["--trace"]),
    ("act-a", "demo_action.json", ["--trace"]),
    ("act-b", "demo_action.json", ["--trace"]),
    ("camera", "demo_camera.json", []),
    ("hd", "demo_hd.json", []),
    ("spawn", "demo_spawn.json", []),
]

ERROR_CASES = [
    ("bad_json.json", 3, "任务 JSON 解析失败"),
    ("missing_field.json", 4, "FIELD_MISSING"),
    ("unknown_op.json", 4, "OP_UNKNOWN"),
    ("unknown_field.json", 4, "UNKNOWN_FIELD"),
    ("node_not_found.json", 4, "NODE_NOT_FOUND"),
    ("frame_range.json", 4, "FRAME_RANGE"),
    ("fps_range.json", 4, "FIELD_RANGE"),
    ("scene_missing.json", 4, "SCENE_NOT_FOUND"),
    ("animation_missing.json", 4, "ANIMATION_NOT_FOUND"),
    ("camera_conflict.json", 4, "CAMERA_CONFLICT"),
    ("bad_vector.json", 4, "VEC3"),
    ("no_render.json", 4, "RENDER_MISSING"),
    ("spawn_duplicate.json", 4, "SPAWN_FAILED"),
]


def call(args: list[str], timeout: float = 900.0) -> dict:
    started = time.perf_counter()
    proc = subprocess.run(
        [sys.executable, str(CLI)] + args,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        cwd=str(ROOT),
        timeout=timeout,
    )
    elapsed = time.perf_counter() - started
    payload = None
    for line in proc.stdout.splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                payload = json.loads(line)
                break
            except json.JSONDecodeError:
                continue
    return {
        "code": proc.returncode,
        "json": payload,
        "stdout": proc.stdout,
        "stderr": proc.stderr,
        "seconds": round(elapsed, 3),
        "args": args,
    }


def audit_run(run_dir: Path, task_file: Path) -> dict:
    task = json.loads(task_file.read_text(encoding="utf-8"))
    render = task["render"]
    expected = render["frame_end"] - render["frame_start"] + 1
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    frames = manifest.get("frames") or []
    png_files = sorted((run_dir / "frames").glob("*.png"))
    listed = {record["file"] for record in frames}
    on_disk = {f"frames/{path.name}" for path in png_files}
    total_bytes = sum(path.stat().st_size for path in png_files)
    sizes_ok = all(
        (run_dir / record["file"]).is_file()
        and (run_dir / record["file"]).stat().st_size == record["bytes"]
        for record in frames
    )
    return {
        "expected": expected,
        "manifest_count": len(frames),
        "disk_count": len(png_files),
        "extra_files": sorted(on_disk - listed),
        "missing_files": sorted(listed - on_disk),
        "sizes_ok": sizes_ok,
        "total_bytes": total_bytes,
        "resolution": [manifest.get("width"), manifest.get("height")],
        "render": render,
    }


def compare_manifests(dir_a: Path, dir_b: Path) -> dict:
    left = json.loads((dir_a / "manifest.json").read_text(encoding="utf-8"))["frames"]
    right = json.loads((dir_b / "manifest.json").read_text(encoding="utf-8"))["frames"]
    count_equal = len(left) == len(right)
    pixel_equal = count_equal and all(a["pixel_sha256"] == b["pixel_sha256"] for a, b in zip(left, right))
    byte_equal = count_equal and all(a["sha256"] == b["sha256"] for a, b in zip(left, right))
    indices = [0, len(left) // 2, len(left) - 1] if left else []
    key_frames = [
        {
            "index": left[i]["index"],
            "same": left[i]["pixel_sha256"] == right[i]["pixel_sha256"],
            "pixel_sha256": left[i]["pixel_sha256"][:16],
        }
        for i in indices
    ]
    trace_equal = None
    trace_lines = 0
    trace_a = dir_a / "state_trace.jsonl"
    trace_b = dir_b / "state_trace.jsonl"
    if trace_a.is_file() and trace_b.is_file():
        lines_a = trace_a.read_text(encoding="utf-8").splitlines()
        lines_b = trace_b.read_text(encoding="utf-8").splitlines()
        trace_lines = min(len(lines_a), len(lines_b))
        trace_equal = lines_a == lines_b
    return {
        "count_equal": count_equal,
        "pixel_equal": pixel_equal,
        "byte_equal": byte_equal,
        "key_frames": key_frames,
        "trace_equal": trace_equal,
        "trace_lines": trace_lines,
        "frames": len(left),
    }


def compare_json_files(a: Path, b: Path) -> bool:
    if not (a.is_file() and b.is_file()):
        return False
    return a.read_text(encoding="utf-8") == b.read_text(encoding="utf-8")


def main() -> int:
    if OUT_ROOT.exists():
        shutil.rmtree(OUT_ROOT)
    OUT_ROOT.mkdir(parents=True, exist_ok=True)

    checks: list[dict] = []
    renders: dict[str, dict] = {}
    errors: list[dict] = []

    def check(name: str, ok: bool, detail: str) -> bool:
        checks.append({"name": name, "ok": bool(ok), "detail": detail})
        print(f"[{'PASS' if ok else 'FAIL'}] {name} — {detail}")
        return bool(ok)

    print("== 环境 ==")
    doctor = call(["doctor", "--json"]).get("json") or {}
    print(json.dumps(doctor, ensure_ascii=False, indent=2))

    print("\n== 渲染用例 ==")
    for name, task_name, extra in RENDER_CASES:
        out = OUT_ROOT / name
        result = call(["run", "--task", str(TASKS / task_name), "--out", str(out), "--json"] + extra)
        payload = result["json"] or {}
        renders[name] = payload
        ok = result["code"] == 0 and bool(payload.get("ok"))
        check(f"渲染 {name}", ok, f"exit={result['code']} frames={payload.get('frames')} {payload.get('resolution')} 用时 {result['seconds']}s")

    print("\n== 场景快照（inspect） ==")
    inspect_runs = {}
    for name in ["inspect-a", "inspect-b"]:
        out = OUT_ROOT / name
        result = call(["inspect", "--task", str(TASKS / "demo_basic.json"), "--out", str(out), "--json"])
        inspect_runs[name] = {"result": result, "out": out}
    scene_equal = compare_json_files(inspect_runs["inspect-a"]["out"] / "scene.json", inspect_runs["inspect-b"]["out"] / "scene.json")
    check("场景快照两次一致", scene_equal, "scene.json 文本完全相同" if scene_equal else "scene.json 不一致")
    check("inspect 退出码", all(item["result"]["code"] == 0 for item in inspect_runs.values()), "两次 inspect 均返回 0")

    print("\n== 输出完整性 ==")
    audits = {}
    for name, task_name, _ in RENDER_CASES:
        audit = audit_run(OUT_ROOT / name, TASKS / task_name)
        audits[name] = audit
        ok = (
            audit["manifest_count"] == audit["expected"]
            and audit["disk_count"] == audit["expected"]
            and not audit["missing_files"]
            and audit["sizes_ok"]
        )
        check(f"输出完整 {name}", ok, f"{audit['disk_count']}/{audit['expected']} 帧，{audit['total_bytes']} 字节，缺 {len(audit['missing_files'])}")

    spawn_scene_path = OUT_ROOT / "spawn" / "scene_spawn.json"
    if spawn_scene_path.is_file():
        spawn_scene = json.loads(spawn_scene_path.read_text(encoding="utf-8"))
        spawn_paths = [node["path"] for node in spawn_scene.get("nodes", [])]
        check(
            "spawn_object 进入场景",
            "Crate" in spawn_paths and "Ball" in spawn_paths,
            f"节点数 {len(spawn_paths)}，含 Crate/Ball",
        )
    else:
        check("spawn_object 进入场景", False, "缺少 scene_spawn.json")

    print("\n== 确定性 ==")
    comparisons = {}
    for label, first, second in [("demo_basic", "det-a", "det-b"), ("demo_action", "act-a", "act-b")]:
        comparison = compare_manifests(OUT_ROOT / first, OUT_ROOT / second)
        comparisons[label] = comparison
        check(f"帧数一致 {label}", comparison["count_equal"], f"{comparison['frames']} 帧")
        check(f"像素一致 {label}", comparison["pixel_equal"], "全部帧 pixel_sha256 相同" if comparison["pixel_equal"] else "存在差异")
        check(f"PNG 字节一致 {label}", comparison["byte_equal"], "全部帧 SHA256 相同" if comparison["byte_equal"] else "存在差异")
        check(f"状态轨迹一致 {label}", comparison["trace_equal"] is True, f"比对 {comparison['trace_lines']} 行")
        key_ok = all(item["same"] for item in comparison["key_frames"])
        check(f"关键帧一致 {label}", key_ok, ", ".join(f"{i['index']}:{'一致' if i['same'] else '不一致'}" for i in comparison["key_frames"]))

    print("\n== 异常输入 ==")
    for task_name, expected_code, expected_token in ERROR_CASES:
        out = OUT_ROOT / "errors" / task_name.replace(".json", "")
        result = call(["run", "--task", str(TASKS / "invalid" / task_name), "--out", str(out), "--json", "--force"])
        payload_text = json.dumps(result["json"] or {}, ensure_ascii=False)
        hit = expected_token in payload_text
        ok = result["code"] == expected_code and hit
        detail_parts = [f"exit={result['code']}(期望 {expected_code})"]
        payload = result["json"] or {}
        if payload.get("engine_error"):
            detail_parts.append(payload["engine_error"].get("code", ""))
        for item in (payload.get("validation_errors") or [])[:2]:
            detail_parts.append(f"{item.get('code')}@{item.get('path')}")
        for item in (payload.get("bind_errors") or [])[:2]:
            detail_parts.append(f"{item.get('code')}@{item.get('path')}")
        if not hit:
            detail_parts.append(f"未命中 {expected_token}")
        check(f"异常 {task_name}", ok, "；".join(detail_parts))
        errors.append({"case": task_name, "expected_code": expected_code, "actual_code": result["code"], "token": expected_token, "hit": hit, "ok": ok})

    print("\n== 边界行为 ==")
    partial_out = OUT_ROOT / "partial"
    partial = call(["run", "--task", str(TASKS / "partial_range.json"), "--out", str(partial_out), "--json"])
    partial_audit = audit_run(partial_out, TASKS / "partial_range.json")
    partial_manifest = json.loads((partial_out / "manifest.json").read_text(encoding="utf-8"))["frames"]
    first_index = partial_manifest[0]["index"] if partial_manifest else None
    check(
        "片段时间窗 100..129",
        partial["code"] == 0 and partial_audit["disk_count"] == 30 and first_index == 100,
        f"帧数 {partial_audit['disk_count']}，首帧 index={first_index}，文件 {partial_manifest[0]['file'] if partial_manifest else '?'}",
    )

    duplicate = call(["run", "--task", str(TASKS / "partial_range.json"), "--out", str(partial_out), "--json"])
    duplicate_text = json.dumps(duplicate["json"] or {}, ensure_ascii=False)
    check(
        "非空输出目录拒绝覆盖",
        duplicate["code"] == 2 and "非空" in duplicate_text,
        f"exit={duplicate['code']}",
    )

    headless_out = OUT_ROOT / "headless"
    headless_out.mkdir(parents=True, exist_ok=True)
    godot_bin = doctor.get("godot")
    headless_ok = False
    headless_detail = "未取得 Godot 路径"
    if godot_bin:
        proc = subprocess.run(
            [
                godot_bin, "--headless", "--path", str(ROOT), "--scene", "res://runtime/boot.tscn",
                "--log-file", str(headless_out / "godot.log"),
                "--", "--task", str(TASKS / "demo_basic.json"), "--out", str(headless_out),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=180,
        )
        headless_ok = proc.returncode == 5 and "HEADLESS_CANNOT_RENDER" in (proc.stdout + proc.stderr)
        headless_detail = f"exit={proc.returncode}，守卫命中={'HEADLESS_CANNOT_RENDER' in (proc.stdout + proc.stderr)}"
    check("headless 渲染被明确拒绝（不挂死）", headless_ok, headless_detail)

    timeout_out = OUT_ROOT / "timeout"
    timed = call(["run", "--task", str(TASKS / "demo_hd.json"), "--out", str(timeout_out), "--timeout", "0.4", "--json"])
    check("超时终止", timed["code"] == 7, f"exit={timed['code']}")

    print("\n== FFmpeg 合成 ==")
    encode = call(["encode", "--run", str(OUT_ROOT / "det-a"), "--json"])
    encode_payload = encode["json"] or {}
    probe = encode_payload.get("probe") or {}
    expected_frames = audits["det-a"]["expected"]
    frames_in_video = probe.get("nb_read_frames")
    ok = (
        encode["code"] == 0
        and frames_in_video is not None
        and int(frames_in_video) == expected_frames
        and probe.get("width") == audits["det-a"]["resolution"][0]
        and probe.get("height") == audits["det-a"]["resolution"][1]
    )
    check("PNG 序列合成 MP4", ok, f"codec={probe.get('codec')} {probe.get('width')}x{probe.get('height')} 帧={frames_in_video} rate={probe.get('r_frame_rate')}")

    print("\n== 汇总 ==")
    passed = sum(1 for item in checks if item["ok"])
    total = len(checks)
    print(f"{passed}/{total} 项通过")

    write_report(doctor, renders, audits, comparisons, errors, encode_payload, checks, passed, total)
    (OUT_ROOT / "acceptance.json").write_text(
        json.dumps({"checks": checks, "renders": renders, "audits": audits, "comparisons": comparisons,
                    "errors": errors, "encode": encode_payload, "doctor": doctor},
                   ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"报告已写入 {REPORT}")
    return 0 if passed == total else 1


def write_report(doctor, renders, audits, comparisons, errors, encode_payload, checks, passed, total) -> None:
    lines: list[str] = []
    add = lines.append

    add("# Godot 自动化执行器 — 测试报告")
    add("")
    add(f"- 生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    add(f"- 工程：`E:\\AnimationLab\\director-runtime-spike`")
    add(f"- 结论：**{passed}/{total} 项通过**")
    add("")

    add("## 1. 环境")
    add("")
    add("| 项 | 值 |")
    add("| --- | --- |")
    add(f"| Godot | `{doctor.get('godot_version', '?')}` |")
    add(f"| Python | {doctor.get('python', '?')} |")
    add(f"| FFmpeg | {doctor.get('ffmpeg_version', '?')} |")
    runtime = {}
    summary_path = OUT_ROOT / "det-a" / "summary.json"
    if summary_path.is_file():
        runtime = json.loads(summary_path.read_text(encoding="utf-8")).get("runtime", {})
    add(f"| 渲染设备 | {runtime.get('adapter', '?')} |")
    add(f"| 显示/渲染后端 | {runtime.get('display_driver', '?')} / Vulkan Forward+ |")
    add(f"| 操作系统 | {runtime.get('os', '?')} |")
    add("")

    add("## 2. 渲染用例")
    add("")
    add("| 用例 | 分辨率 | 帧率 | 帧数 | 执行耗时(s) | PNG 总计 | 结果 |")
    add("| --- | --- | --- | --- | ---: | ---: | --- |")
    for name in ["det-a", "det-b", "act-a", "act-b", "camera", "hd", "spawn"]:
        audit = audits[name]
        render = audit["render"]
        payload = renders.get(name) or {}
        add(f"| {name} | {render['width']}x{render['height']} | {render['fps']} | {audit['disk_count']} | "
            f"{payload.get('elapsed_seconds', '?')} | {audit['total_bytes']} B | {'通过' if payload.get('ok') else '失败'} |")
    add("")

    add("## 3. 确定性验收（同一输入执行两次）")
    add("")
    add("| 用例 | 帧数 | 帧数一致 | 像素一致 | PNG 字节一致 | 状态轨迹一致 | 关键帧 |")
    add("| --- | ---: | --- | --- | --- | --- | --- |")
    for label, comparison in comparisons.items():
        key_text = "/".join(f"{item['index']}{'✓' if item['same'] else '✗'}" for item in comparison["key_frames"])
        add(f"| {label} | {comparison['frames']} | {'是' if comparison['count_equal'] else '否'} | "
            f"{'是' if comparison['pixel_equal'] else '否'} | {'是' if comparison['byte_equal'] else '否'} | "
            f"{('是（' + str(comparison['trace_lines']) + ' 行）') if comparison['trace_equal'] else '否'} | {key_text} |")
    add("")
    add("判定口径：`pixel_sha256` 为 RGBA8 原始像素的 SHA256，`sha256` 为 PNG 文件字节的 SHA256。两者同时一致，说明不仅画面相同，编码结果也逐字节相同。")
    add("")

    add("## 4. 异常输入")
    add("")
    add("| 用例 | 期望退出码 | 实际退出码 | 期望错误标记 | 命中 |")
    add("| --- | ---: | ---: | --- | --- |")
    for item in errors:
        add(f"| {item['case']} | {item['expected_code']} | {item['actual_code']} | `{item['token']}` | {'是' if item['hit'] else '否'} |")
    add("")

    add("## 5. 边界行为")
    add("")
    add("| 场景 | 结果 | 说明 |")
    add("| --- | --- | --- |")
    for item in checks:
        if any(item["name"].startswith(prefix) for prefix in ("片段时间窗", "非空输出目录", "headless", "超时")):
            add(f"| {item['name']} | {'PASS' if item['ok'] else 'FAIL'} | {item['detail']} |")
    add("")

    add("## 6. FFmpeg 合成")
    add("")
    probe = encode_payload.get("probe") or {}
    add("| 项 | 值 |")
    add("| --- | --- |")
    add(f"| 输入 | 60 张 PNG（det-a） |")
    add(f"| 输出 | `{encode_payload.get('out', '?')}` |")
    add(f"| 编码 | {probe.get('codec', '?')} / {probe.get('pix_fmt', '?')} |")
    add(f"| 分辨率 | {probe.get('width')}x{probe.get('height')} |")
    add(f"| 帧数 | {probe.get('nb_read_frames')} |")
    add(f"| 帧率 | {probe.get('r_frame_rate')} |")
    add(f"| 文件大小 | {encode_payload.get('bytes')} B |")
    add("")

    add("## 7. 全部检查项")
    add("")
    add("| # | 检查 | 结果 | 说明 |")
    add("| ---: | --- | --- | --- |")
    for index, item in enumerate(checks, 1):
        add(f"| {index} | {item['name']} | {'PASS' if item['ok'] else 'FAIL'} | {item['detail']} |")
    add("")

    add("## 8. 已知限制")
    add("")
    add("- Headless 模式没有渲染设备：视口退化为 64x64 dummy，`frame_post_draw` 不会触发，无法产出 PNG。执行器在 headless + render 时会立即返回 `HEADLESS_CANNOT_RENDER`，不会挂死。")
    add("- `--disable-render-loop` 与 `frame_post_draw` 组合会挂起，本执行器不使用该参数。")
    add("- 渲染使用真实 GPU（Vulkan Forward+），窗口被移到屏幕外；同机同驱动下逐字节可复现，跨 GPU/驱动不保证像素完全一致。")
    add("- 单进程串行渲染；未做多实例并发与显存占用控制。")
    add("")

    REPORT.write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
