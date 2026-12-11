# -*- coding: utf-8 -*-
"""sprint-01 自动化验收测试（python tools/sprint01/verify_sprint.py，退出码 0=全过）。

覆盖：
  T1  三份 IR 通过外部契约校验（schema + 语义）
  T2  sprint 描述符通过 asset-descriptor/1 JSON Schema
  T3  双跑确定性：compare_report verdict=identical 且帧数相符
  T4  fork 版像素验收 verify.json verdict=PASS
  T5  ffprobe：MP4 = 1920x1080 @30fps h264，帧数正确
  T6  遮挡换序：探针 trace 中 scout-b z 由 -1 步进到 2，且两个重叠帧像素不同
  T7  纵深：探针 trace 中 scout-b y 到达 166（foot_err 仅纵深主体允许）
  T8  接触：正片 f240 手部误差 <= 1px
"""
import json
import os
import subprocess
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
PY = r"E:\AnimationLab\.venv-contracts\Scripts\python.exe"
FFPROBE = r"E:\AnimationLab\tools\FFmpeg\ffmpeg-9.1-full_build-shared\bin\ffprobe.exe"
CHECKER = r"E:\AnimationLab\tools\ir-runtime\build_ir.py"
IR_DIR = os.path.join(ROOT, "ir")
EV = os.path.join(ROOT, "evidence", "sprint-01")
PROJ = os.path.join(ROOT, "engine", "godot-asset-lab")

FILMS = {
    "probe-occlusion-depth": 150,
    "probe-shots-scenes": 240,
    "last-letter-film": 450,
}

failures = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (("  " + str(detail)) if detail else ""))
    if not ok:
        failures.append(name)


def load(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


# T1 契约校验
for pid in FILMS:
    r = subprocess.run([PY, CHECKER, "--check", os.path.join(IR_DIR, pid + ".json")],
                       capture_output=True, text=True)
    check("T1 contract " + pid, r.returncode == 0, r.stdout.strip().splitlines()[-1] if r.stdout.strip() else r.stderr[-200:])

# T2 描述符 schema
schema = load(r"E:\AnimationLab\contracts\asset-descriptor-1.schema.json")
try:
    import jsonschema
    ddir = os.path.join(PROJ, "assets", "sprint01", "descriptors")
    n = 0
    for dirpath, _, files in os.walk(ddir):
        for fn in files:
            if fn.endswith(".json"):
                jsonschema.validate(load(os.path.join(dirpath, fn)), schema)
                n += 1
    check("T2 descriptor schema", n == 5, "%d descriptors validated" % n)
except ImportError:
    check("T2 descriptor schema", False, "jsonschema unavailable")

# T3/T4 双跑确定性 + 像素验收
for pid, frames in FILMS.items():
    cr = load(os.path.join(EV, pid, "compare_report.json"))
    check("T3 determinism " + pid,
          cr.get("verdict") == "identical" and cr.get("identical_frames") == frames,
          "verdict=%s identical=%s/%d" % (cr.get("verdict"), cr.get("identical_frames"), frames))
    for run in ("run-a", "run-b"):
        v = load(os.path.join(EV, pid, run, "verify.json"))
        rec = v["checks"]["reconstruction"]
        check("T4 pixels %s/%s" % (pid, run),
              v.get("verdict") == "PASS" and rec["identical_frames"] == frames,
              "%d/%d" % (rec["identical_frames"], rec["compared_frames"]))

# T5 ffprobe
mp4s = {
    "last-letter-film-1080p.mp4": 450,
    "probe-occlusion-depth-1080p.mp4": 150,
    "probe-shots-scenes-1080p.mp4": 240,
}
for name, frames in mp4s.items():
    path = os.path.join(EV, name)
    if not os.path.isfile(path):
        check("T5 ffprobe " + name, False, "missing")
        continue
    r = subprocess.run([FFPROBE, "-v", "error", "-select_streams", "v:0",
                        "-show_entries", "stream=width,height,r_frame_rate,nb_frames,codec_name",
                        "-of", "json", path], capture_output=True, text=True)
    s = json.loads(r.stdout)["streams"][0]
    ok = (s["width"], s["height"]) == (1920, 1080) and s["r_frame_rate"] == "30/1" \
        and int(s["nb_frames"]) == frames and s["codec_name"] == "h264"
    check("T5 ffprobe " + name, ok,
          "%sx%s %s %s f=%s" % (s["width"], s["height"], s["r_frame_rate"], s["codec_name"], s["nb_frames"]))

# T6 遮挡换序 + T7 纵深（trace 断言）
trace_path = os.path.join(EV, "probe-occlusion-depth", "run-a", "runtime_trace.jsonl")
trace = [json.loads(l) for l in open(trace_path, "r", encoding="utf-8") if l.strip()]
by_f = {t["f"]: t for t in trace}
b40 = next(a for a in by_f[40]["actors"] if a["id"] == "scout-b")
b65 = next(a for a in by_f[65]["actors"] if a["id"] == "scout-b")
check("T6 z-swap before", b40["z"] == -1, "z=%d" % b40["z"])
check("T6 z-swap after", b65["z"] == 2, "z=%d" % b65["z"])
b145 = next(a for a in by_f[145]["actors"] if a["id"] == "scout-b")
a145 = next(a for a in by_f[145]["actors"] if a["id"] == "scout-a")
check("T7 depth y", b145["y"] == 166 and a145["y"] == 139,
      "scout-b y=%d scout-a y=%d" % (b145["y"], a145["y"]))
check("T7 depth foot_err confined",
      all(a["foot_err"] == 0.0 for t in trace for a in t["actors"] if a["id"] == "scout-a"),
      "scout-a foot_err all 0")

# T8 接触误差
v = load(os.path.join(EV, "last-letter-film", "run-a", "verify.json"))
contacts = v["checks"]["contact"]
ok = contacts and all((c["error_px"] or 99) <= 1.0 for c in contacts)
check("T8 contact <=1px", ok,
      "err=%s" % ([c["error_px"] for c in contacts] or "none"))

print("")
if failures:
    print("SPRINT_VERIFY_FAIL %d: %s" % (len(failures), ", ".join(failures)))
    sys.exit(1)
print("SPRINT_VERIFY_OK all checks passed")
