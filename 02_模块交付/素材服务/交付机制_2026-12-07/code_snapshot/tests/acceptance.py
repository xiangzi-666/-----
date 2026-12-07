#!/usr/bin/env python3
"""asset-service 真实验收测试。

特点：
* 只通过 HTTP 调用服务，不 mock 任何生成逻辑；
* 需要 docker CLI（用于重启容器、在容器内造脏图、从 n8n 容器内访问服务）；
* 每项测试的真实结果写入 tests/report.json，缺依赖的项标 not_verified 而不是 passed。

用法：
    python tests/acceptance.py                 # 全量
    python tests/acceptance.py --skip-restart  # 跳过容器重启项
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = os.getenv("ASSET_BASE", "http://127.0.0.1:8101")
ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
CONTAINER = os.getenv("ASSET_CONTAINER", "asset-service")
REPORT = ROOT / "tests" / "report.json"
STAMP = time.strftime("%H%M%S")

results: list[dict] = []
_started = time.time()


# --------------------------------------------------------------------------- infra
def record(tid: str, name: str, status: str, detail: str, evidence=None) -> None:
    results.append({"id": tid, "name": name, "status": status,
                    "detail": detail, "evidence": evidence})
    mark = {"passed": "PASS", "failed": "FAIL", "not_verified": "N/A "}[status]
    print(f"[{mark}] {tid} {name} — {detail}", flush=True)


def api(method: str, path: str, body: dict | None = None, timeout: int = 240):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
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


def wait_job(job_id: str, timeout: int = 240) -> dict:
    deadline = time.time() + timeout
    last = {}
    while time.time() < deadline:
        _, job = api("GET", f"/jobs/{job_id}")
        last = job
        if job.get("status") in ("succeeded", "failed"):
            return job
        time.sleep(0.4)
    return last or {"status": "timeout", "job_id": job_id}


def submit(path: str, payload: dict, timeout: int = 240) -> dict:
    status, resp = api("POST", path, payload)
    if status >= 400:
        return {"status": f"http_{status}", "error": resp.get("error", resp)}
    return wait_job(resp["job_id"], timeout)


def docker(args: list[str], timeout: int = 120) -> tuple[int, str]:
    try:
        proc = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=timeout)
        return proc.returncode, (proc.stdout + proc.stderr).strip()
    except FileNotFoundError:
        return 127, "docker CLI not found"
    except subprocess.TimeoutExpired:
        return 124, "docker command timed out"


def host_file(rel: str) -> Path:
    return ASSETS / rel


# --------------------------------------------------------------------------- fixtures
FIXTURE_SCRIPT = r'''
import os
from PIL import Image, ImageDraw
import random

os.makedirs("/data/temp/inputs", exist_ok=True)

# 1) "AI 出图"风格的脏图：8x 放大 + 棋盘格背景 + 色噪（像素块被噪声破坏，无法精确取整）
src = Image.open("/data/assets/characters/hero_knight_@@STAMP@@/hero_knight_@@STAMP@@.png").convert("RGBA")
scale = 8
big = src.resize((int(src.width * scale), int(src.height * scale)), Image.NEAREST)
bg = Image.new("RGBA", big.size, (255, 255, 255, 255))
d = ImageDraw.Draw(bg)
sq = 8
for y in range(0, bg.height, sq):
    for x in range(0, bg.width, sq):
        if (x // sq + y // sq) % 2:
            d.rectangle([x, y, x + sq - 1, y + sq - 1], fill=(204, 204, 204, 255))
bg.alpha_composite(big)
rnd = random.Random(3)
px = bg.load()
for y in range(bg.height):
    for x in range(bg.width):
        r, g, b, a = px[x, y]
        if a:
            n = rnd.randint(-4, 4)
            px[x, y] = (max(0, min(255, r + n)), max(0, min(255, g + n)),
                        max(0, min(255, b + n)), a)
bg.save("/data/temp/inputs/messy_knight.png")

# 2) 4 帧横条（给 spritesheet / animation 用）
sheet = Image.open("/data/assets/characters/hero_knight_@@STAMP@@/hero_knight_@@STAMP@@_sheet.png").convert("RGBA")
strip = Image.new("RGBA", (32 * 4, 32), (0, 0, 0, 0))
for i in range(4):
    cell = sheet.crop((1 + (i % 2) * 33, 1 + (i // 2) * 33,
                       1 + (i % 2) * 33 + 32, 1 + (i // 2) * 33 + 32))
    strip.paste(cell, (i * 32, 0))
strip.save("/data/temp/inputs/knight_strip.png")
print("fixtures:", os.path.getsize("/data/temp/inputs/messy_knight.png"),
      os.path.getsize("/data/temp/inputs/knight_strip.png"))
'''

BUILD_SCRIPT = r'''
# 上游真实契约：脚本即作品源码，由 pixelstudio 逐像素绘制
from pixelstudio import Sprite, PALETTES, ramp

gem = ramp("#41a6f6", 4)
gold = ramp("#fee761", 3)
OUT = "#1a1c2c"
s = Sprite(16, 16, palette=gem + gold + [OUT, "#f4f4f4"])

s.polygon([(7, 1), (11, 5), (7, 13), (3, 5)], gem[2])
s.polygon([(7, 1), (11, 5), (7, 7), (3, 5)], gem[3])
s.line(3, 5, 11, 5, gem[1])
s.px(5, 4, "#f4f4f4")
s.px(6, 4, "#f4f4f4")
s.outline(OUT, where="outside")

s.save_png("loot_gem.png")
s.save_png("loot_gem@8x.png", scale=8)
s.save_spritesheet("loot_gem_sheet.png", layout="horizontal", padding=1)
s.stats()
'''


# --------------------------------------------------------------------------- tests
_fixtures: tuple[bool, str] | None = None


def ensure_fixtures() -> tuple[bool, str]:
    """在容器内用 Pillow 造两份真实测试输入：脏图 + 4 帧横条。"""
    global _fixtures
    if _fixtures is None:
        script = FIXTURE_SCRIPT.replace("@@STAMP@@", STAMP)
        rc, out = docker(["exec", CONTAINER, "python", "-c", script])
        _fixtures = (rc == 0, out)
    return _fixtures


def test_health() -> None:
    status, body = api("GET", "/health")
    ok = status == 200 and body.get("status") == "ok" and body.get("engine_ready") is True
    record("T01", "健康检查", "passed" if ok else "failed",
           f"HTTP {status}, status={body.get('status')}, engine={body.get('engine_ready')}",
           body)


def test_capabilities() -> None:
    status, body = api("GET", "/capabilities")
    versions = body.get("versions", {})
    engine = versions.get("pixel_art_studio", {})
    ok = (status == 200 and engine.get("version") == "1.0.0"
          and versions.get("pillow") and len(body.get("palettes", [])) >= 5
          and body.get("not_available"))
    record("T03", "能力与版本查询", "passed" if ok else "failed",
           f"python={versions.get('python')} pillow={versions.get('pillow')} "
           f"pixelstudio={engine.get('version')} palettes={len(body.get('palettes', []))}",
           {"endpoints": list(body.get("endpoints", {})), "not_available": body.get("not_available")})


def test_character() -> dict:
    job = submit("/assets/character", {
        "name": f"hero_knight_{STAMP}", "source": "template",
        "params": {"frames": 4, "hair": "#b13e53", "cloth": "#3b5dc9"},
        "scale": 8, "formats": ["png", "png_scaled", "sheet", "gif"],
    })
    if job.get("status") != "succeeded":
        record("T04", "角色资产制作（模板）", "failed", f"job={job.get('status')} {job.get('error')}")
        return job
    res = job["result"]
    outputs = {o["path"]: o for o in res["outputs"]}
    primary = res["asset"]["primary"]
    png_ok = primary in outputs and outputs[primary].get("width") == 32 \
        and outputs[primary].get("height") == 32
    gif = next((o for p, o in outputs.items() if p.endswith(".gif")), None)
    sheet_json = next((p for p in outputs if p.endswith("_sheet.json")), None)
    disk_ok = all(host_file(p).exists() for p in outputs)
    ok = png_ok and disk_ok and gif and gif.get("frames") == 4 and sheet_json
    record("T04", "角色资产制作（模板 4 帧 idle）", "passed" if ok else "failed",
           f"{res['asset']['dir']} 32x32×4帧, gif={gif.get('frames') if gif else None}帧, "
           f"文件{len(outputs)}个落盘={disk_ok}",
           {"job_id": job["job_id"], "outputs": sorted(outputs), "validation": res.get("validation")})
    return job


def test_scene() -> None:
    job = submit("/assets/scene", {
        "name": f"meadow_village_{STAMP}", "source": "template",
        "params": {"theme": "meadow", "trees": 2}, "scale": 4, "formats": ["png", "png_scaled"],
    })
    if job.get("status") != "succeeded":
        record("T05", "场景资产制作（模板）", "failed", f"job={job.get('status')} {job.get('error')}")
        return
    res = job["result"]
    outs = {o["path"]: o for o in res["outputs"]}
    primary = res["asset"]["primary"]
    ok = primary in outs and outs[primary].get("width") == 96 and outs[primary].get("height") == 64
    record("T05", "场景资产制作（96x64 草地背景）", "passed" if ok else "failed",
           f"{res['asset']['dir']} {outs.get(primary, {}).get('width')}x"
           f"{outs.get(primary, {}).get('height')}",
           {"job_id": job["job_id"], "outputs": sorted(outs)})


def test_props() -> None:
    ok_all, details = True, []
    for ptype in ("potion", "crate"):
        job = submit("/assets/prop", {
            "name": f"{ptype}_{STAMP}", "source": "template",
            "params": {"type": ptype}, "scale": 8,
        })
        if job.get("status") != "succeeded":
            ok_all = False
            details.append(f"{ptype}: {job.get('error')}")
            continue
        res = job["result"]
        outs = {o["path"]: o for o in res["outputs"]}
        primary = res["asset"]["primary"]
        o = outs.get(primary, {})
        good = o.get("width") == 16 and o.get("height") == 16 and o.get("has_transparency")
        ok_all &= bool(good)
        details.append(f"{ptype}:16x16 透明={o.get('has_transparency')}")
    record("T06", "道具资产制作（16x16 透明 PNG）", "passed" if ok_all else "failed",
           "; ".join(details))


def test_build_script() -> None:
    job = submit("/assets/character", {
        "name": f"loot_gem_{STAMP}", "source": "build_script",
        "build_script": BUILD_SCRIPT, "output_dir": f"props/loot_gem_{STAMP}",
        "formats": ["png", "png_scaled"], "scale": 8,
    })
    if job.get("status") != "succeeded":
        record("T07", "执行上传的像素脚本（上游真实契约）", "failed",
               f"job={job.get('status')} {job.get('error')}")
        return
    res = job["result"]
    outs = {o["path"]: o for o in res["outputs"]}
    ok = any(p.endswith("loot_gem.png") for p in outs) and \
        any(p.endswith("loot_gem_sheet.json") for p in outs) and \
        any(p.endswith("build.py") for p in outs)
    record("T07", "执行上传的像素脚本（上游真实契约）", "passed" if ok else "failed",
           f"脚本 {res.get('script', {}).get('duration_ms')}ms, 产出 {len(outs)} 文件, 保留 build.py={ok}",
           {"job_id": job["job_id"], "stdout": (res.get("script") or {}).get("stdout", "")[-600:]})


def test_source_image() -> None:
    ok_fx, out = ensure_fixtures()
    if not ok_fx:
        record("T08", "脏图清理（pixelpipe 流程）", "failed", f"fixture 生成失败: {out[-300:]}")
        return
    job = submit("/assets/character", {
        "name": f"clean_knight_{STAMP}", "source": "source_image",
        "source_image": "inputs/messy_knight.png",
        "clean": {"strip_checker": True, "scale": "auto", "max_colors": 16},
        "palette": "sweetie16", "scale": 8,
        "formats": ["png", "png_scaled", "sheet"],
    })
    if job.get("status") != "succeeded":
        record("T08", "脏图清理（pixelpipe 流程）", "failed",
               f"job={job.get('status')} {job.get('error')}")
        return
    res = job["result"]
    outs = {o["path"]: o for o in res["outputs"]}
    primary = res["asset"]["primary"]
    o = outs.get(primary, {})
    detected = res.get("canvas")
    ok = o.get("width") == 32 and o.get("height") == 32 and o.get("has_transparency") \
        and any(p.endswith("_before_after.png") for p in outs)
    record("T08", "脏图清理（8x 放大+棋盘底+色噪 → 恢复母版）", "passed" if ok else "failed",
           f"恢复 {o.get('width')}x{o.get('height')}（输入 4 倍尺寸脏图）, 透明={o.get('has_transparency')}, "
           f"色数={res.get('stats', {}).get('colors_used')}",
           {"job_id": job["job_id"], "outputs": sorted(outs)})


def test_spritesheet() -> None:
    ok_fx, out = ensure_fixtures()
    if not ok_fx:
        record("T09", "精灵图处理（切帧+重排+JSON）", "failed", f"fixture 生成失败: {out[-200:]}")
        return
    job = submit("/assets/spritesheet", {
        "name": f"knight_strip_{STAMP}", "input": "inputs/knight_strip.png",
        "frame_width": 32, "frame_height": 32, "layout": "horizontal",
        "padding": 1, "scale": 1, "duration_ms": 120,
    })
    if job.get("status") != "succeeded":
        record("T09", "精灵图处理（切帧+重排+JSON）", "failed",
               f"job={job.get('status')} {job.get('error')}")
        return
    res = job["result"]
    grid = res["grid"]
    outs = {o["path"]: o for o in res["outputs"]}
    sheet_json = next((p for p in outs if p.endswith("_sheet.json")), None)
    frames_in_json = None
    if sheet_json:
        frames_in_json = len(json.loads(host_file(sheet_json).read_text(encoding="utf-8"))["frames"])
    ok = grid["frames"] == 4 and frames_in_json == 4 and grid["cols"] == 4
    record("T09", "精灵图处理（4 帧横条 → 网格 sheet + Aseprite JSON）",
           "passed" if ok else "failed",
           f"{grid['cols']}x{grid['rows']} 网格, {grid['frames']} 帧, JSON {frames_in_json} 帧",
           {"job_id": job["job_id"], "outputs": sorted(outs)})


def test_animation() -> None:
    ok_fx, out = ensure_fixtures()
    if not ok_fx:
        record("T10", "动画资产（GIF+帧时长+tag）", "failed", f"fixture 生成失败: {out[-200:]}")
        return
    job = submit("/assets/animation", {
        "name": f"knight_walk_{STAMP}", "input": "inputs/knight_strip.png",
        "frame_width": 32, "frame_height": 32, "durations_ms": [120, 120, 160, 120],
        "tag": "walk", "gif_scale": 6, "fps": None,
    })
    if job.get("status") != "succeeded":
        record("T10", "动画资产（GIF+帧时长+tag）", "failed",
               f"job={job.get('status')} {job.get('error')}")
        return
    res = job["result"]
    outs = {o["path"]: o for o in res["outputs"]}
    gif = next((o for p, o in outs.items() if p.endswith(".gif")), None)
    ok = (gif and gif.get("frames") == 4 and res["durations_ms"] == [120, 120, 160, 120]
          and res["avg_fps"] > 0)
    record("T10", "动画资产（4 帧 GIF + 逐帧时长 120/120/160/120）",
           "passed" if ok else "failed",
           f"gif={gif.get('frames') if gif else None}帧, durations={res['durations_ms']}, "
           f"avg_fps={res['avg_fps']}",
           {"job_id": job["job_id"], "outputs": sorted(outs)})


def test_validate() -> None:
    base = f"characters/hero_knight_{STAMP}/hero_knight_{STAMP}"
    _, ok_body = api("POST", "/assets/validate", {
        "path": f"{base}.png",
        "expect": {"width": 32, "height": 32, "format": "PNG", "transparent": True, "max_colors": 24},
    })
    _, sheet_body = api("POST", "/assets/validate", {
        "path": f"{base}_sheet.png", "sheet_json": f"{base}_sheet.json",
        "expect": {"format": "PNG", "frame_width": 32, "frame_height": 32},
    })
    _, bad_body = api("POST", "/assets/validate", {
        "path": f"{base}.png", "expect": {"width": 999, "height": 32},
    })
    failed_ids = [c["id"] for c in bad_body.get("checks", []) if not c["passed"] and c["level"] == "error"]
    ok = (ok_body.get("verdict", {}).get("passed") is True
          and sheet_body.get("verdict", {}).get("passed") is True
          and bad_body.get("verdict", {}).get("passed") is False
          and "expect_size" in failed_ids)
    record("T11", "资产校验（尺寸/格式/透明/色数/JSON 一致性）", "passed" if ok else "failed",
           f"1x={ok_body.get('verdict')}, sheet+JSON={sheet_body.get('verdict')}, "
           f"错误尺寸被拦下={failed_ids}",
           {"checks_good": ok_body.get("checks"), "checks_sheet": sheet_body.get("checks"),
            "verdict_bad": bad_body.get("verdict")})


def test_upload() -> None:
    src = host_file(f"characters/hero_knight_{STAMP}/hero_knight_{STAMP}@8x.png")
    if not src.exists():
        record("T02", "图片上传（multipart → temp/uploads）", "failed", "T04 资产缺失，无法上传")
        return
    data = src.read_bytes()
    boundary = "----assetServiceBoundary"
    head = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; "
            f"filename=\"up_knight.png\"\r\nContent-Type: image/png\r\n\r\n").encode()
    body = head + data + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(BASE + "/assets/upload", data=body, method="POST",
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            up = json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        record("T02", "图片上传（multipart → temp/uploads）", "failed", f"HTTP {exc.code}: {exc.read()[:200]}")
        return
    path = up.get("path", "")
    disk_ok = (ROOT / "temp" / path).exists()
    job = submit("/assets/prop", {"name": f"uploaded_{STAMP}", "source": "source_image",
                                  "source_image": path, "clean": {"strip_checker": False,
                                                                  "scale": 8, "max_colors": 16},
                                  "palette": "sweetie16", "scale": 4})
    ok = path.startswith("uploads/") and disk_ok and job.get("status") == "succeeded"
    record("T02", "图片上传（multipart → temp/uploads → 直接作为输入）",
           "passed" if ok else "failed",
           f"{path} {up.get('size_bytes')}B, 落盘={disk_ok}, 复用为输入={job.get('status')}",
           {"upload": up, "job_id": job.get("job_id")})


def test_transform() -> None:
    job = submit("/assets/transform", {
        "name": f"crop_knight_{STAMP}",
        "input": f"characters/hero_knight_{STAMP}/hero_knight_{STAMP}.png",
        "crop": [4, 4, 24, 24], "scale": 2, "palette": "pico8",
    })
    if job.get("status") != "succeeded":
        record("T17", "缩放/裁切/调色板锁定", "failed", f"job={job.get('status')} {job.get('error')}")
        return
    res = job["result"]
    outs = {o["path"]: o for o in res["outputs"]}
    big = next((o for p, o in outs.items() if p.endswith("@2x.png")), None)
    ok = (res["output_size"] == [24, 24] and big and big.get("width") == 48
          and res.get("palette") == "pico8")
    record("T17", "缩放/裁切/调色板锁定（24x24 → @2x 48x48, pico8）",
           "passed" if ok else "failed",
           f"crop {res['crop']} → {res['output_size']}, @2x={big.get('width') if big else None}",
           {"job_id": job["job_id"], "validation": res.get("validation")})


def test_security() -> None:
    cases = []
    st, body = api("POST", "/assets/character", {
        "name": "evil", "output_dir": "../../pwned", "source": "template"})
    cases.append(("output_dir 路径穿越", st == 400 and body.get("error", {}).get("code") == "UNSAFE_PATH"))

    st, body = api("POST", "/assets/character", {
        "name": "evil2", "source": "source_image", "source_image": "../../../etc/passwd"})
    cases.append(("source_image 路径穿越", st == 400))

    st, body = api("POST", "/assets/character", {
        "name": "evil3", "source": "build_script",
        "build_script_path": "C:\\Windows\\win.ini"})
    cases.append(("绝对 Windows 路径", st in (400, 422)))

    st, body = api("GET", "/jobs/deadbeef0000")
    cases.append(("不存在的任务", st == 404))

    st, body = api("POST", "/assets/character", {"name": "bad name!", "source": "template"})
    cases.append(("非法资产名", st == 422))

    job = submit("/assets/prop", {"name": "badtype", "source": "template",
                                  "params": {"type": "nope"}})
    cases.append(("非法模板参数", job.get("status") == "failed"
                  and job.get("error", {}).get("code") == "INVALID_PARAM"))

    ok = all(v for _, v in cases)
    record("T12", "异常参数 / 路径穿越 / 非法输入", "passed" if ok else "failed",
           "; ".join(f"{n}={'OK' if v else 'FAIL'}" for n, v in cases))


def test_overwrite() -> None:
    name = f"hero_knight_{STAMP}"
    job = submit("/assets/character", {"name": name, "source": "template",
                                       "params": {"frames": 4}})
    conflict = job.get("status") == "failed" and job.get("error", {}).get("code") == "CONFLICT"
    job2 = submit("/assets/character", {"name": name, "source": "template",
                                        "params": {"frames": 4}, "overwrite": True})
    prev = (job2.get("result") or {}).get("promoted", {}).get("previous_version")
    ok = conflict and job2.get("status") == "succeeded" and bool(prev) and (ASSETS / prev).exists()
    record("T13", "覆盖保护与版本归档", "passed" if ok else "failed",
           f"未传 overwrite 被拒={conflict}, 旧版本归档={prev}",
           {"second_job": job2.get("job_id")})


def test_restart(last_job_id: str) -> None:
    rc, out = docker(["restart", CONTAINER], timeout=180)
    if rc != 0:
        record("T14", "容器重启后任务与资产持久化", "failed", f"restart 失败: {out[-200:]}")
        return
    healthy = False
    for _ in range(40):
        time.sleep(0.75)
        try:
            st, body = api("GET", "/health", timeout=5)
            if st == 200 and body.get("status") == "ok":
                healthy = True
                break
        except Exception:  # noqa: BLE001
            continue
    _, job = api("GET", f"/jobs/{last_job_id}")
    asset_ok = host_file(f"characters/hero_knight_{STAMP}/hero_knight_{STAMP}.png").exists()
    job_ok = job.get("status") == "succeeded"
    record("T14", "容器重启后任务与资产持久化", "passed" if (healthy and job_ok and asset_ok) else "failed",
           f"重启后 health={healthy}, 任务记录={job.get('status')}, 资产文件存在={asset_ok}")


def test_n8n_network() -> None:
    js = ("fetch('http://asset-service:8101/health')"
          ".then(r=>r.json()).then(j=>console.log(JSON.stringify({status:j.status,engine:j.engine_ready})))"
          ".catch(e=>{console.error(e.message);process.exit(1)})")
    rc, out = docker(["exec", "n8n", "node", "-e", js], timeout=60)
    ok = rc == 0 and '"status":"ok"' in out.replace(" ", "")
    record("T15", "从 n8n 容器所在网络访问服务", "passed" if ok else "failed",
           f"n8n -> http://asset-service:8101/health : {out[-200:]}")


def test_godot() -> None:
    project = Path(os.getenv("ASSET_PROJECT", r"E:\AnimationLab\projects\godot-asset-lab"))
    exchange = Path(os.getenv("ASSET_EXCHANGE", r"E:\AnimationLab\exchange"))
    if not (project / "project.godot").is_file():
        record("T16", "Godot 工程读取/替换验证", "not_verified",
               f"未找到 Godot 工程：{project}\\project.godot")
        return
    tool = ROOT / "tools" / "godot_delivery" / "godot_delivery.py"
    out = ROOT / "tests" / "_godot_verify.json"
    cp = subprocess.run([sys.executable, str(tool), "verify", "--project", str(project),
                         "--exchange", str(exchange), "--json-out", str(out)],
                        capture_output=True, text=True, encoding="utf-8", timeout=180)
    if cp.returncode != 0 or not out.is_file():
        record("T16", "Godot 工程读取/替换验证", "failed",
               f"导入器 verify 失败 rc={cp.returncode}: {(cp.stderr or cp.stdout)[-800:]}")
        return
    data = json.loads(out.read_text("utf-8"))
    reg = json.loads((project / "assets" / "delivered" / "registry.json").read_text("utf-8"))
    cats = sorted({a["category"] for a in reg["assets"].values()})
    ok = data.get("ok") is True and data.get("checked_versions", 0) > 0
    record("T16", "Godot 工程读取/替换验证", "passed" if ok else "failed",
           f"verify ok={data.get('ok')}，{data.get('checked_versions')} 个版本一致，"
           f"{len(reg['assets'])} 个资产，类别={cats}",
           {"verify": data, "project": str(project)})
    out.unlink(missing_ok=True)


# --------------------------------------------------------------------------- main
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--skip-restart", action="store_true")
    args = ap.parse_args()

    print(f"asset-service acceptance @ {BASE}\n", flush=True)
    test_health()
    test_capabilities()
    job = test_character()
    test_upload()
    test_scene()
    test_props()
    test_build_script()
    test_source_image()
    test_spritesheet()
    test_animation()
    test_transform()
    test_validate()
    test_security()
    test_overwrite()
    if not args.skip_restart and job.get("job_id"):
        test_restart(job["job_id"])
    test_n8n_network()
    test_godot()

    passed = sum(1 for r in results if r["status"] == "passed")
    failed = sum(1 for r in results if r["status"] == "failed")
    nv = sum(1 for r in results if r["status"] == "not_verified")
    summary = {"base": BASE, "ran_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
               "elapsed_s": round(time.time() - _started, 1),
               "passed": passed, "failed": failed, "not_verified": nv,
               "results": results}
    REPORT.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n== {passed} passed / {failed} failed / {nv} not_verified "
          f"({summary['elapsed_s']}s) -> {REPORT}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
