#!/usr/bin/env python3
"""End-to-end delivery test: asset-service (Docker) -> exchange (Windows) -> Godot 4.7.2.

Real HTTP, real bind mount, real Godot binary. No mocks, no skipped core checks.
Every result is written to tests/delivery_report.json.

    python tests/delivery_e2e.py
    python tests/delivery_e2e.py --godot "E:\\AnimationLab\\tools\\Godot\\Godot_v4.7.2-stable_win64.exe"
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXCHANGE = Path(os.getenv("EXCHANGE_DIR", r"E:\AnimationLab\exchange"))
PROJECT = Path(os.getenv("GODOT_PROJECT", r"E:\AnimationLab\projects\godot-asset-lab"))
GODOT = os.getenv("GODOT_BIN", r"E:\AnimationLab\tools\Godot\Godot_v4.7.2-stable_win64.exe")
TOOL = ROOT / "tools" / "godot_delivery" / "godot_delivery.py"
BASE = os.getenv("ASSET_BASE", "http://127.0.0.1:8101")
REPORT = ROOT / "tests" / "delivery_report.json"
STAMP = time.strftime("%H%M%S")

results: list[dict] = []
state: dict = {}
_started = time.time()


class TestFailure(AssertionError):
    pass


def record(tid: str, name: str, status: str, detail: str, evidence=None) -> None:
    results.append({"id": tid, "name": name, "status": status,
                    "detail": detail, "evidence": evidence})
    mark = {"passed": "PASS", "failed": "FAIL", "not_verified": "N/A "}[status]
    print(f"[{mark}] {tid} {name} — {detail}", flush=True)


def require(cond, message: str) -> None:
    if not cond:
        raise TestFailure(message)


def api(method: str, path: str, body: dict | None = None, timeout: int = 300):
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
    except urllib.error.URLError as exc:
        raise TestFailure(f"服务不可达 {BASE}: {exc}") from exc


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def png_size(path: Path) -> tuple[int, int]:
    with open(path, "rb") as fh:
        head = fh.read(33)
    require(head[:8] == b"\x89PNG\r\n\x1a\n", f"不是 PNG：{path}")
    w, h = struct.unpack(">II", head[16:24])
    return w, h


def canonical_hash(body: dict) -> str:
    clone = {k: v for k, v in body.items() if k != "integrity"}
    payload = json.dumps(clone, ensure_ascii=False, sort_keys=True,
                         separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def run_tool(command: str, *extra: str, timeout: int = 600) -> tuple[int, dict, str]:
    out_file = ROOT / "tests" / f".tmp_{command}_{STAMP}.json"
    if out_file.exists():
        out_file.unlink()
    cmd = [sys.executable, str(TOOL), command,
           "--project", str(PROJECT), "--exchange", str(EXCHANGE),
           "--json-out", str(out_file), *extra]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                          errors="replace", timeout=timeout)
    data = {}
    if out_file.exists():
        data = json.loads(out_file.read_text(encoding="utf-8"))
        out_file.unlink()
    return proc.returncode, data, (proc.stdout or "") + (proc.stderr or "")


def run_godot(*args: str, timeout: int = 300) -> tuple[int, str]:
    proc = subprocess.run([GODOT, "--headless", *args], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=timeout)
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def export(asset_id: str) -> dict:
    status, body = api("POST", "/delivery/export",
                       {"asset_id": asset_id, "target_project": "godot-asset-lab"})
    require(status == 200, f"export {asset_id} HTTP {status}: {body}")
    return body


def approve(asset_id: str, reviewer: str = "e2e") -> dict:
    status, body = api("POST", "/assets/approve",
                       {"asset_id": asset_id, "reviewer": reviewer, "note": "e2e test"})
    require(status == 200, f"approve {asset_id} HTTP {status}: {body}")
    return body


def index_entry(asset_id: str) -> dict:
    status, body = api("GET", "/assets/index")
    require(status == 200, f"/assets/index HTTP {status}")
    for row in body.get("assets", []):
        if row.get("id") == asset_id:
            return row
    raise TestFailure(f"注册表里没有 {asset_id}")


def manifest(bundle_id: str, verify: bool = False) -> dict:
    q = "?verify=1" if verify else ""
    status, body = api("GET", f"/delivery/bundles/{bundle_id}{q}")
    require(status == 200, f"manifest {bundle_id} HTTP {status}: {body}")
    return body


def craft_bundle(source_id: str, new_id: str, mutate) -> Path:
    src = EXCHANGE / "outbox" / source_id
    dst = EXCHANGE / "outbox" / new_id
    require(src.is_dir(), f"源 bundle 不存在：{source_id}")
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst)
    mf = dst / "manifest.json"
    m = json.loads(mf.read_text(encoding="utf-8"))
    m["bundle_id"] = new_id
    mutate(m)
    m["integrity"] = {"algorithm": "sha256", "manifest_sha256": canonical_hash(m)}
    mf.write_text(json.dumps(m, ensure_ascii=False, indent=2), encoding="utf-8")
    return dst


def cleanup_bundle(bundle_id: str) -> None:
    p = EXCHANGE / "outbox" / bundle_id
    if p.exists():
        shutil.rmtree(p)
    for receipt in (EXCHANGE / "inbox").glob(f"{bundle_id}.receipt.json"):
        receipt.unlink()


# --------------------------------------------------------------------------- tests
def t01_health_exchange() -> None:
    status, health = api("GET", "/health")
    require(status == 200, f"health HTTP {status}")
    require(health.get("status") == "ok", f"服务状态 {health.get('status')}")
    require(health.get("exchange_writable") is True, "exchange_writable=false")
    probe = EXCHANGE / ".e2e_probe"
    proc = subprocess.run([
        "docker", "exec", "asset-service", "sh", "-c",
        f"printf 'docker->windows:{health['version']}' > /exchange/.e2e_probe"],
        capture_output=True, text=True, timeout=60)
    require(proc.returncode == 0, f"docker exec 写交换目录失败：{proc.stderr}")
    require(probe.is_file(), "Windows 侧看不到容器写入的探针文件")
    text = probe.read_text(encoding="utf-8")
    probe.unlink()
    require(text.startswith("docker->windows"), f"探针内容异常：{text!r}")
    record("T01", "Docker 可写共享目录 / Windows 可读", "passed",
           f"health ok, exchange_writable=true, 探针={text}", {"version": health["version"]})


def t02_generate() -> None:
    name = f"dlv_{STAMP}"
    payload = {"name": name, "source": "template", "params": {"frames": 4}, "scale": 8}
    status, resp = api("POST", "/assets/character?wait=120", payload, timeout=180)
    require(status < 400 and resp.get("status") == "succeeded",
            f"生成失败 HTTP {status}: {resp.get('error')}")
    primary = ROOT / "assets" / "characters" / name / f"{name}.png"
    require(primary.is_file(), f"主文件不存在：{primary}")
    w, h = png_size(primary)
    require((w, h) == (32, 32), f"画布 {w}x{h} != 32x32")
    state["A"] = name
    state["A_id"] = f"character/{name}"
    record("T02", "生成新角色资产（模板 32x32×4 帧）", "passed",
           f"{name}.png {w}x{h}", {"job_id": resp.get("job_id")})


def t03_register() -> None:
    asset_id = state["A_id"]
    status, body = api("POST", "/assets/register",
                       {"asset_id": asset_id, "display_name": "E2E Knight",
                        "tags": ["e2e", "knight"]})
    require(status == 200, f"register HTTP {status}: {body}")
    require(body["id"] == asset_id, "asset_id 回显不一致")
    require(body["status"] == "draft", f"初始状态应为 draft，实际 {body['status']}")
    require(body["current_version"] == 0, "初始版本应为 0")
    require(re.fullmatch(r"[a-f0-9]{64}", body["current_hash"] or "") is not None,
            "current_hash 不是 sha256")
    record("T03", "资产入库：统一 ID/类别/版本/哈希", "passed",
           f"{asset_id} status=draft v0 hash={body['current_hash'][:12]}…")


def t04_approval_gate() -> None:
    status, body = api("POST", "/delivery/export", {"asset_id": state["A_id"]})
    require(status == 409, f"未审核导出应 409，实际 {status}")
    require(body.get("error", {}).get("code") == "NOT_APPROVED", f"错误码 {body}")
    record("T04", "审核门禁：未审核内容拒绝交付", "passed",
           "HTTP 409 NOT_APPROVED", {"error": body.get("error")})


def t05_export_v1() -> None:
    aid = state["A_id"]
    approved = approve(aid)
    require(approved["status"] == "approved", "审核后状态不是 approved")
    exp = export(aid)
    require(exp["asset"]["version"] == 1, f"首版应为 v1，实际 {exp['asset']['version']}")
    require(re.fullmatch(r"[a-f0-9]{12}", exp["bundle_id"]) is not None, "bundle_id 格式错误")
    require(exp["reused"] is False, "首次导出不应是 reused")
    m = manifest(exp["bundle_id"], verify=True)
    require(m["verify"]["ok"] is True, f"bundle 校验失败：{m['verify'].get('checks')}")
    am = m["manifest"]["asset"]
    require(am["id"] == aid and am["version"] == 1 and am["category"] == "character",
            f"manifest 资产字段错误：{am.get('id')}/{am.get('version')}")
    require(all(len(f["sha256"]) == 64 for f in m["manifest"]["files"]), "文件缺 sha256")
    state["A_v1"] = exp["bundle_id"]
    state["A_v1_hash"] = exp["content_hash"]
    record("T05", "审核通过 + 导出 v1 + manifest 自校验", "passed",
           f"bundle={exp['bundle_id']} files={exp['file_count']} hash={exp['content_hash'][:12]}…")


def t06_windows_read() -> None:
    bid = state["A_v1"]
    m = manifest(bid)["manifest"]
    bundle_dir = EXCHANGE / "outbox" / bid
    mismatches = []
    for f in m["files"]:
        p = bundle_dir / "files" / Path(*f["path"].split("/"))
        if not p.is_file() or sha256_file(p) != f["sha256"]:
            mismatches.append(f["path"])
    require(not mismatches, f"Windows 侧文件缺失或哈希不符：{mismatches}")
    primary = next(f for f in m["files"] if f["role"] == "primary")
    w, h = png_size(bundle_dir / "files" / Path(*primary["path"].split("/")))
    require(m["content_hash"] == state["A_v1_hash"], "manifest content_hash 不一致")
    record("T06", "Windows 读取容器产物（逐文件 sha256 + PNG 解码）", "passed",
           f"{len(m['files'])} 文件全部一致；primary {w}x{h}", {"bundle": str(bundle_dir)})


def t07_duplicate_export() -> None:
    before = index_entry(state["A_id"])
    exp = export(state["A_id"])
    require(exp["reused"] is True and exp["bundle_id"] == state["A_v1"],
            f"同内容重导出应复用 bundle，实际 reused={exp.get('reused')} id={exp['bundle_id']}")
    after = index_entry(state["A_id"])
    require(after["current_version"] == before["current_version"] == 1,
            f"版本被错误推进：{before['current_version']} -> {after['current_version']}")
    record("T07", "重复内容检测 / 幂等导出", "passed",
           f"reused=true, bundle 未变，version 仍为 1")


def t08_replace_v2() -> None:
    name = state["A"]
    payload = {"name": name, "source": "template",
               "params": {"frames": 4, "cloth": "#41a6f6"}, "scale": 8, "overwrite": True}
    status, resp = api("POST", "/assets/character?wait=120", payload, timeout=180)
    require(status < 400 and resp.get("status") == "succeeded",
            f"覆盖生成失败：{resp.get('error')}")
    row = index_entry(state["A_id"])
    require(row["changed_since_delivery"] is True, "内容变化未反映在注册表")
    require(row["status"] == "draft", "内容变化后审批应自动失效（draft）")
    require(row["next_version"] == 2, f"下一版本应为 2，实际 {row['next_version']}")
    status, body = api("POST", "/delivery/export", {"asset_id": state["A_id"]})
    require(status == 409 and body["error"]["code"] == "NOT_APPROVED",
            "内容变化后导出未要求重新审核")
    approve(state["A_id"], "e2e-second-review")
    exp = export(state["A_id"])
    require(exp["asset"]["version"] == 2, f"应为 v2，实际 {exp['asset']['version']}")
    require(exp["content_hash"] != state["A_v1_hash"], "v2 内容哈希与 v1 相同")
    archive = ROOT / "assets" / ".versions" / "characters" / name
    require(archive.is_dir() and any(archive.iterdir()), f"旧版本未归档：{archive}")
    state["A_v2"] = exp["bundle_id"]
    state["A_v2_hash"] = exp["content_hash"]
    record("T08", "替换已有资产：审批失效 → 重新审核 → v2", "passed",
           f"v1={state['A_v1']} v2={exp['bundle_id']}，旧版本已归档 .versions/")


def t09_file_duplicate() -> None:
    name = f"dlvdup_{STAMP}"
    payload = {"name": name, "source": "template", "params": {"frames": 4}, "scale": 8}
    status, resp = api("POST", "/assets/character?wait=120", payload, timeout=180)
    require(status < 400 and resp.get("status") == "succeeded", "重复样本生成失败")
    aid = f"character/{name}"
    status, _ = api("POST", "/assets/register", {"asset_id": aid})
    require(status == 200, "重复样本入库失败")
    approve(aid, "e2e-dup")
    exp = export(aid)
    files = exp["duplicates"]["files"]
    require(files, f"未识别跨资产重复文件：{exp['duplicates']}")
    def hits_a(f):
        return f["other_asset"] == state["A_id"] or any(
            o["asset_id"] == state["A_id"] for o in f.get("others") or [])
    require(any(hits_a(f) for f in files),
            f"重复文件未指向 {state['A_id']}：{files[:2]}")
    state["B_id"] = aid
    state["B_bundle"] = exp["bundle_id"]
    record("T09", "跨资产重复文件识别（文件名不同但字节相同）", "passed",
           f"{len(files)} 个重复文件，来源示例 {files[0]['other_asset']}",
           {"sample": files[:3]})


def t10_install_versions() -> None:
    before = sha256_file(PROJECT / "assets" / "actors" / "courier.tscn")
    rc, data, out = run_tool("import")
    require(rc == 0 and data.get("ok") is True, f"导入失败 rc={rc}\n{out[-1500:]}")
    reg = json.loads((PROJECT / "assets" / "delivered" / "registry.json").read_text("utf-8"))
    rec = reg["assets"].get(state["A_id"])
    require(rec is not None, "工程注册表缺少 A 资产")
    require(sorted(int(v) for v in rec["versions"]) == [1, 2], f"版本集错误：{rec['versions'].keys()}")
    v1 = PROJECT / "assets" / "delivered" / "character" / state["A"] / "v1"
    v2 = PROJECT / "assets" / "delivered" / "character" / state["A"] / "v2"
    require(v1.is_dir() and v2.is_dir(), "v1/v2 目录未同时保留")
    cat = json.loads((PROJECT / "assets" / "delivered" / "catalog.json").read_text("utf-8"))
    rec_cat = cat["assets"][state["A_id"]]
    require(rec_cat["current"] == 2, f"catalog current={rec_cat['current']} != 2")
    require(rec_cat["versions"]["1"]["content_hash"] == state["A_v1_hash"],
            "v1 内容哈希被改动（原始版本未保留）")
    require(sha256_file(PROJECT / "assets" / "actors" / "courier.tscn") == before,
            "工程原有 courier.tscn 被修改")
    state["installed_v1_hash"] = state["A_v1_hash"]
    record("T10", "导入器安装 v1+v2，旧版本保留，工程原文件未动", "passed",
           f"registry versions=[1,2], catalog current=2, v1 哈希保持")


def t11_idempotent_install() -> None:
    reg_before = json.loads((PROJECT / "assets" / "delivered" / "registry.json").read_text("utf-8"))
    installed_before = reg_before["assets"][state["A_id"]]["versions"]["2"]["installed_at"]
    rc, data, out = run_tool("import")
    require(rc == 0 and data.get("ok") is True, f"重复导入失败：{out[-1000:]}")
    statuses = {r.get("asset_id"): r.get("status") for r in data.get("results", [])}
    require(statuses.get(state["A_id"]) == "already_installed",
            f"应识别已安装，实际 {statuses.get(state['A_id'])}")
    reg_after = json.loads((PROJECT / "assets" / "delivered" / "registry.json").read_text("utf-8"))
    installed_after = reg_after["assets"][state["A_id"]]["versions"]["2"]["installed_at"]
    require(installed_before == installed_after, "重复导入不应重写安装记录")
    record("T11", "重复安装幂等（不重写、不复制、不报错）", "passed",
           "status=already_installed, installed_at 未变化")


def t12_corruption() -> None:
    bid = state["A_v2"]
    bundle = EXCHANGE / "outbox" / bid
    m = json.loads((bundle / "manifest.json").read_text("utf-8"))
    primary = next(f for f in m["files"] if f["role"] == "primary")
    target = bundle / "files" / Path(*primary["path"].split("/"))
    original = target.read_bytes()
    broken = bytearray(original)
    broken[len(broken) // 2] ^= 0xFF
    target.write_bytes(bytes(broken))
    try:
        status, v = api("POST", "/delivery/verify", {"bundle_id": bid})
        require(status == 200 and v["ok"] is False, "服务端未识别被篡改的文件")
        failed = [c for c in v["checks"] if c["level"] == "error" and not c["passed"]]
        require(any("sha256" in c["detail"] for c in failed), f"错误类型不符：{failed[:3]}")
        rc, data, out = run_tool("import", "--dry-run")
        require(data.get("ok") is False, "导入器未拒绝损坏 bundle")
        rejected = [r for r in data.get("results", []) if r["bundle_id"] == bid]
        require(rejected and rejected[0]["status"] == "rejected", f"导入器结果异常：{rejected}")
    finally:
        target.write_bytes(original)
    status, v2 = api("POST", "/delivery/verify", {"bundle_id": bid})
    require(v2["ok"] is True, "恢复后仍校验失败")
    record("T12", "文件损坏识别（篡改 1 字节 → 服务与导入器双拒绝 → 恢复）", "passed",
           "sha256 不符被捕获；恢复后 verify=true")


def t13_path_traversal() -> None:
    fake = "deadbeef0001"
    craft_bundle(state["A_v1"], fake, lambda m: m["files"][0].__setitem__(
        "path", f"character/{state['A']}/../../evil.png"))
    try:
        rc, data, out = run_tool("import")
        require(rc == 1, f"恶意 bundle 未被拒绝：rc={rc}")
        row = next((r for r in data.get("results", []) if r["bundle_id"] == fake), None)
        require(row is not None and row["status"] == "rejected", f"结果：{row}")
        code = (row.get("error") or {}).get("code")
        require(code in ("PATH_DEPTH", "PATH_MISMATCH", "BUNDLE_INVALID", "PATH_SEGMENT"),
                f"错误码未体现路径问题：{code}")
        require(not (PROJECT / "assets" / "delivered" / "evil.png").exists(),
                "路径穿越写到了工程目录")
        require(not (EXCHANGE / "evil.png").exists(), "路径穿越写到了交换目录")
    finally:
        cleanup_bundle(fake)
    status, body = api("POST", "/assets/register",
                       {"asset_id": "character/../evil", "source_dir": "characters"})
    require(status == 422, f"非法 asset_id 应 422，实际 {status}: {body}")
    status, body = api("POST", "/assets/register",
                       {"asset_id": "character/safe_name", "source_dir": "../../Windows"})
    require(status == 400 and body["error"]["code"] == "UNSAFE_PATH",
            f"越界 source_dir 应 400 UNSAFE_PATH，实际 {status}: {body}")
    record("T13", "异常路径识别（manifest 穿越 + API 目录穿越）", "passed",
           "导入器拒绝 PATH_DEPTH；API 分别 422/400 UNSAFE_PATH")


def t14_version_conflict() -> None:
    fake = "deadbeef0002"

    def mutate(m):
        m["asset"]["version"] = 1
        for k in ("res_dir", "primary", "sheet_png", "sheet_json"):
            if m["godot"].get(k):
                m["godot"][k] = m["godot"][k].replace("/v2", "/v1")

    craft_bundle(state["A_v2"], fake, mutate)
    v1_primary = PROJECT / "assets" / "delivered" / "character" / state["A"] / "v1" / f"{state['A']}.png"
    before = sha256_file(v1_primary)
    try:
        rc, data, out = run_tool("import")
        row = next((r for r in data.get("results", []) if r["bundle_id"] == fake), None)
        require(row is not None and row["status"] == "rejected", f"版本冲突未拒绝：{row}")
        require((row.get("error") or {}).get("code") == "VERSION_CONFLICT",
                f"错误码：{row.get('error')}")
    finally:
        cleanup_bundle(fake)
    require(sha256_file(v1_primary) == before, "v1 文件被冲突安装覆盖")
    record("T14", "版本冲突保护（同版本不同内容拒绝覆盖）", "passed",
           "VERSION_CONFLICT，v1 字节未变")


def t15_godot_probe() -> None:
    rc, data, out = run_tool("import", "--godot", GODOT)
    require(rc == 0 and data.get("ok") is True, f"导入+Godot import 失败：{out[-1500:]}")
    gi = data.get("godot_import") or {}
    require(gi.get("returncode") == 0, f"Godot --import 退出码 {gi.get('returncode')}")
    rc2, out2 = run_godot("--path", str(PROJECT), "res://delivery/delivery_probe.tscn")
    m = re.search(r"DELIVERY_PROBE (\{.*\})", out2)
    require(m is not None, f"探针无输出：{out2[-1500:]}")
    probe = json.loads(m.group(1))
    require(rc2 == 0 and probe.get("ok") is True, f"探针失败：{probe.get('errors')}")
    by_id = {a["id"]: a for a in probe["assets"]}
    a = by_id.get(state["A_id"])
    require(a is not None and a["version"] == 2 and a["frames"] == 4,
            f"Godot 读到的 A 资产不正确：{a}")
    cats = {i.split("/")[0] for i in by_id}
    require({"character", "action", "expression", "prop", "scene", "effect"} <= cats,
            f"六类资产未全部被 Godot 加载：{sorted(cats)}")
    record("T15", "Godot 4.7.2 导入并加载全部六类资产", "passed",
           f"{len(by_id)} 个资产，A=v2/4帧，类别={sorted(cats)}",
           {"probe": probe})


def t16_installed_verify() -> None:
    rc, data, out = run_tool("verify")
    require(rc == 0 and data.get("ok") is True, f"工程内校验失败：{data.get('errors')}")
    record("T16", "安装后完整性校验（忽略 Godot .import 侧车）", "passed",
           f"checked_versions={data.get('checked_versions')}")


def t17_original_preserved() -> None:
    v1 = PROJECT / "assets" / "delivered" / "character" / state["A"] / "v1"
    digest = hashlib.sha256()
    for p in sorted(x for x in v1.rglob("*")
                    if x.is_file() and x.suffix.lower() not in (".import", ".uid")):
        rel = p.relative_to(v1).as_posix()
        digest.update(f"{rel}\x00{p.stat().st_size}\x00{sha256_file(p)}\n".encode())
    require(digest.hexdigest() == state["installed_v1_hash"], "v1 安装目录内容已变化")
    src = ROOT / "assets" / "characters" / state["A"] / f"{state['A']}.png"
    require(src.is_file(), "服务端源资产丢失")
    record("T17", "原始资产保留（服务端源 + 工程 v1 均未覆盖）", "passed",
           "v1 tree hash 未变，源 PNG 存在")


def t18_receipts_catalog() -> None:
    receipt = EXCHANGE / "inbox" / f"{state['A_v2']}.receipt.json"
    require(receipt.is_file(), f"缺少回执：{receipt}")
    data = json.loads(receipt.read_text("utf-8"))
    require(data.get("status") in ("installed", "already_installed"), f"回执状态：{data.get('status')}")
    require(data.get("asset_id") == state["A_id"] and data.get("version") == 2,
            "回执资产信息不符")
    cat = json.loads((PROJECT / "assets" / "delivered" / "catalog.json").read_text("utf-8"))
    reg = json.loads((PROJECT / "assets" / "delivered" / "registry.json").read_text("utf-8"))
    require(set(cat["assets"]) == set(reg["assets"]), "catalog 与 registry 资产集合不一致")
    record("T18", "交付回执 + catalog/registry 一致性", "passed",
           f"receipt={data['status']}, assets={len(cat['assets'])}")


TESTS = [
    ("T01", "Docker→Windows 交换目录", t01_health_exchange, []),
    ("T02", "生成新资产", t02_generate, []),
    ("T03", "资产入库", t03_register, ["A"]),
    ("T04", "审核门禁", t04_approval_gate, ["A_id"]),
    ("T05", "导出 v1", t05_export_v1, ["A_id"]),
    ("T06", "Windows 读取", t06_windows_read, ["A_v1"]),
    ("T07", "重复导出去重", t07_duplicate_export, ["A_v1"]),
    ("T08", "替换为 v2", t08_replace_v2, ["A"]),
    ("T09", "跨资产重复文件", t09_file_duplicate, ["A_id"]),
    ("T10", "安装 v1+v2", t10_install_versions, ["A_v2"]),
    ("T11", "重复安装幂等", t11_idempotent_install, ["A_id"]),
    ("T12", "文件损坏识别", t12_corruption, ["A_v2"]),
    ("T13", "异常路径识别", t13_path_traversal, ["A_v1"]),
    ("T14", "版本冲突保护", t14_version_conflict, ["A_v2"]),
    ("T15", "Godot 导入与加载", t15_godot_probe, ["A_id"]),
    ("T16", "安装后校验", t16_installed_verify, []),
    ("T17", "原始资产保留", t17_original_preserved, ["installed_v1_hash"]),
    ("T18", "回执与目录一致性", t18_receipts_catalog, ["A_v2"]),
]


def main() -> int:
    global GODOT
    ap = argparse.ArgumentParser()
    ap.add_argument("--godot", default=GODOT)
    args = ap.parse_args()
    GODOT = args.godot

    environment = {
        "service": BASE,
        "exchange": str(EXCHANGE),
        "project": str(PROJECT),
        "godot": GODOT,
        "stamp": STAMP,
        "python": sys.version.split()[0],
    }
    try:
        proc = subprocess.run([GODOT, "--version"], capture_output=True, text=True, timeout=30)
        environment["godot_version"] = (proc.stdout or proc.stderr).strip().splitlines()[0]
    except OSError as exc:
        environment["godot_version"] = f"unavailable: {exc}"

    for tid, name, fn, requires in TESTS:
        missing = [k for k in requires if k not in state]
        if missing:
            record(tid, name, "not_verified", f"依赖上一个用例的结果缺失：{missing}")
            continue
        try:
            fn()
        except TestFailure as exc:
            record(tid, name, "failed", str(exc))
        except Exception as exc:  # noqa: BLE001 - record and keep going
            record(tid, name, "failed", f"{type(exc).__name__}: {exc}")

    passed = sum(1 for r in results if r["status"] == "passed")
    failed = sum(1 for r in results if r["status"] == "failed")
    nv = sum(1 for r in results if r["status"] == "not_verified")
    report = {
        "schema": "delivery-e2e-report/1",
        "started_at": datetime.fromtimestamp(_started).astimezone().isoformat(timespec="seconds"),
        "duration_s": round(time.time() - _started, 1),
        "environment": environment,
        "summary": {"passed": passed, "failed": failed, "not_verified": nv,
                    "total": len(results)},
        "results": results,
    }
    REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n{'='*70}\n{passed} passed / {failed} failed / {nv} not_verified "
          f"({report['duration_s']}s) -> {REPORT}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
