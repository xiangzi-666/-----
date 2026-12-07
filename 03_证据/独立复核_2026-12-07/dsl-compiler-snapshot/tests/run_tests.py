#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""I2 编译器测试运行器。

用法（必须用带 jsonschema 的 venv 解释器）：

    cd E:\\AnimationLab\\dsl-compiler
    & 'E:\\AnimationLab\\.venv-contracts\\Scripts\\python.exe' tests\\run_tests.py

覆盖四组证据：
  1. 确定性：同一输入两次编译（同进程 + 两次独立子进程）字节一致；
  2. 拒编：tests/cases.json 里的 19 个 DSL 负例 + 4 个 DirectorPlan 用例；
  3. 契约：每个成功用例都跑 schema + semantic + projection 三层校验；
  4. CLI：compile / validate 子命令的退出码与落盘。

退出码：0 全过；1 有 FAIL。
"""
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from dslcompiler import pipeline  # noqa: E402
from dslcompiler.jsonio import dumps, sha256_bytes  # noqa: E402

INDEX = os.path.join(ROOT, "build", "asset-index.i2.json")
CASE_DIR = os.path.join(ROOT, "build", "cases")
OUT_DIR = os.path.join(ROOT, "build", "out")
REPORT = os.path.join(ROOT, "build", "test-report.json")
PYTHON = sys.executable

TOKEN = re.compile(r"([^.\[\]]+)|\[(\d+)\]")


# ---------------------------------------------------------------- path ops
def parse_tokens(path):
    tokens = []
    for m in TOKEN.finditer(path):
        if m.group(1) is not None:
            tokens.append(m.group(1))
        else:
            tokens.append(int(m.group(2)))
    return tokens


def _walk(doc, tokens):
    node = doc
    for tok in tokens:
        node = node[tok]
    return node


def set_path(doc, path, value):
    tokens = parse_tokens(path)
    parent = _walk(doc, tokens[:-1])
    parent[tokens[-1]] = value


def append_path(doc, path, value):
    tokens = parse_tokens(path)
    target = _walk(doc, tokens)
    if not isinstance(target, list):
        raise AssertionError("%s 不是数组" % path)
    target.append(value)


def materialize(base_path, ops, out_path):
    with open(base_path, "r", encoding="utf-8") as fh:
        doc = json.load(fh)
    for op in ops:
        if op[0] == "set":
            set_path(doc, op[1], op[2])
        elif op[0] == "append":
            append_path(doc, op[1], op[2])
        else:
            raise AssertionError("未知操作 %r" % (op[0],))
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "wb") as fh:
        fh.write(dumps(doc).encode("utf-8"))
    return out_path


# ---------------------------------------------------------------- helpers
def resolve(path):
    return path if os.path.isabs(path) else os.path.join(ROOT, path)


def error_codes(result):
    return [e.code for e in result.errors]


def warning_codes(result):
    return [w.get("code") for w in result.warnings]


def check_expect(result, expect):
    """返回 (ok, notes)。"""
    notes = []
    ok = True
    want_ok = bool(expect.get("ok"))
    if result.ok != want_ok:
        ok = False
        notes.append("ok=%s 期望 %s" % (result.ok, want_ok))
    codes = error_codes(result)
    for code in expect.get("codes", []):
        if code not in codes:
            ok = False
            notes.append("缺少错误码 %s（实际 %s）" % (code, codes))
    for code in expect.get("not_codes", []):
        if code in codes:
            ok = False
            notes.append("出现不应有的错误码 %s" % code)
    for code in expect.get("warnings", []):
        if code not in warning_codes(result):
            ok = False
            notes.append("缺少警告 %s（实际 %s）" % (code, warning_codes(result)))
    needle = expect.get("message_contains")
    if needle:
        blob = "\n".join("%s %s" % (e.code, e.message) for e in result.errors)
        if needle not in blob:
            ok = False
            notes.append("错误消息里没有 %r" % needle)
    if result.ok:
        contract = result.contract or {}
        if not contract.get("ok"):
            ok = False
            notes.append("契约校验未通过：schema=%s semantic=%s projection=%s" % (
                contract.get("schema_errors"), contract.get("semantic_errors"),
                contract.get("projection_errors")))
        if contract.get("skipped"):
            ok = False
            notes.append("契约校验被跳过（缺 jsonschema？）")
    return ok, notes


def run_cli(args, expect_code):
    proc = subprocess.run([PYTHON, "-m", "dslcompiler"] + args, cwd=ROOT,
                          capture_output=True, text=True, encoding="utf-8")
    out = (proc.stdout or "") + (proc.stderr or "")
    return proc.returncode == expect_code, proc.returncode, out


# ---------------------------------------------------------------- cases
def run_dsl_case(case):
    base = resolve(case["base"])
    case_path = os.path.join(CASE_DIR, case["id"] + ".json")
    materialize(base, case.get("ops", []), case_path)
    binds = case.get("scene_binds")
    result = pipeline.compile_dsl_file(case_path, INDEX, scene_binds=binds)
    ok, notes = check_expect(result, case["expect"])
    return {
        "group": "dsl",
        "id": case["id"],
        "desc": case["desc"],
        "ok": ok,
        "notes": notes,
        "exit_ok": result.ok,
        "error_codes": error_codes(result),
        "warning_codes": warning_codes(result),
        "errors": [{"code": e.code, "path": e.path, "message": e.message} for e in result.errors],
        "sha256": result.sha256,
        "stats": result.stats,
        "case_file": os.path.relpath(case_path, ROOT),
    }


def run_plan_case(case):
    plan_path = resolve(case["plan"])
    binding_path = resolve(case["binding"])
    ops = case.get("binding_ops") or []
    if ops:
        binding_path = materialize(binding_path, ops,
                                   os.path.join(CASE_DIR, case["id"] + ".binding.json"))
    result = pipeline.compile_plan_file(plan_path, binding_path, INDEX)
    ok, notes = check_expect(result, case["expect"])
    return {
        "group": "plan",
        "id": case["id"],
        "desc": case["desc"],
        "ok": ok,
        "notes": notes,
        "exit_ok": result.ok,
        "error_codes": error_codes(result),
        "warning_codes": warning_codes(result),
        "errors": [{"code": e.code, "path": e.path, "message": e.message} for e in result.errors],
        "sha256": result.sha256,
        "stats": result.stats,
        "case_file": os.path.relpath(binding_path, ROOT),
    }


# ---------------------------------------------------------------- determinism
def determinism_checks():
    checks = []
    dsl = os.path.join(ROOT, "examples", "300f-press", "dsl.json")
    a = os.path.join(OUT_DIR, "det-a.json")
    b = os.path.join(OUT_DIR, "det-b.json")

    # 1) 同一进程内两次编译
    r1 = pipeline.compile_dsl_file(dsl, INDEX)
    r2 = pipeline.compile_dsl_file(dsl, INDEX)
    same_inproc = r1.ok and r2.ok and r1.text == r2.text
    checks.append({
        "id": "determinism-in-process",
        "ok": bool(same_inproc),
        "notes": [] if same_inproc else ["同进程两次编译文本不同"],
        "sha256": r1.sha256, "sha256_b": r2.sha256,
    })

    # 2) 两次独立子进程 + 落盘字节
    ok1, code1, out1 = run_cli(["compile", "--dsl", dsl, "--index", INDEX, "--out", a], 0)
    ok2, code2, out2 = run_cli(["compile", "--dsl", dsl, "--index", INDEX, "--out", b], 0)
    bytes_equal = False
    sha_a = sha_b = None
    if ok1 and ok2 and os.path.exists(a) and os.path.exists(b):
        data_a = open(a, "rb").read()
        data_b = open(b, "rb").read()
        sha_a = sha256_bytes(data_a)
        sha_b = sha256_bytes(data_b)
        bytes_equal = data_a == data_b
    checks.append({
        "id": "determinism-two-processes",
        "ok": bool(ok1 and ok2 and bytes_equal),
        "notes": [] if (ok1 and ok2 and bytes_equal) else [
            "exit=(%s,%s) bytes_equal=%s" % (code1, code2, bytes_equal)],
        "sha256": sha_a, "sha256_b": sha_b,
        "artifact": os.path.relpath(a, ROOT),
    })

    # 3) 主样例落盘 → 再用 validate 子命令读回来校验
    main_out = os.path.join(OUT_DIR, "pilot-press.ir.json")
    ok3, code3, out3 = run_cli(["compile", "--dsl", dsl, "--index", INDEX, "--out", main_out], 0)
    ok4, code4, out4 = run_cli(["validate", "--ir", main_out, "--dsl", dsl], 0)
    checks.append({
        "id": "cli-compile-then-validate",
        "ok": bool(ok3 and ok4),
        "notes": [] if (ok3 and ok4) else ["compile exit=%s validate exit=%s" % (code3, code4)],
        "sha256": sha_a, "artifact": os.path.relpath(main_out, ROOT),
    })

    # 4) 拒编时 CLI 退出码必须为 1，且不得写出文件
    bad = os.path.join(CASE_DIR, "asset-missing.json")
    if os.path.exists(bad):
        rejected_out = os.path.join(OUT_DIR, "should-not-exist.json")
        if os.path.exists(rejected_out):
            os.remove(rejected_out)
        ok5, code5, out5 = run_cli(["compile", "--dsl", bad, "--index", INDEX, "--out", rejected_out], 1)
        no_file = not os.path.exists(rejected_out)
        checks.append({
            "id": "cli-reject-exit-1",
            "ok": bool(ok5 and no_file),
            "notes": [] if (ok5 and no_file) else [
                "exit=%s (期望 1) 写出文件=%s" % (code5, os.path.exists(rejected_out))],
        })
    return checks


# ---------------------------------------------------------------- main
def main():
    if not os.path.exists(INDEX):
        print("缺少索引 %s，先运行：" % INDEX)
        print("  python E:\\AnimationLab\\contracts\\tools\\project_catalog.py "
              "--catalog E:\\AnimationLab\\projects\\godot-asset-lab\\assets\\delivered\\catalog.json "
              "--descriptor-dir E:\\AnimationLab\\assets\\descriptors --out %s --no-timestamp" % INDEX)
        return 2

    os.makedirs(CASE_DIR, exist_ok=True)
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(os.path.join(HERE, "cases.json"), "r", encoding="utf-8") as fh:
        spec = json.load(fh)

    checks = determinism_checks()
    results = []
    for case in spec.get("dsl_cases", []):
        results.append(run_dsl_case(case))
    for case in spec.get("plan_cases", []):
        results.append(run_plan_case(case))

    rows = checks + results
    failed = [r for r in rows if not r["ok"]]

    print("=" * 78)
    print("I2 dsl-compiler 测试  (%d 项)" % len(rows))
    print("=" * 78)
    for r in rows:
        mark = "PASS" if r["ok"] else "FAIL"
        codes = ",".join(r.get("error_codes") or [])
        print("%-4s %-28s %s%s" % (mark, r["id"], r.get("desc", ""),
                                   ("  <- " + codes) if codes else ""))
        for note in r.get("notes", []):
            print("       ! %s" % note)

    ok_main = [r for r in rows if r["id"] == "determinism-two-processes"]
    payload = {
        "total": len(rows),
        "passed": len(rows) - len(failed),
        "failed": len(failed),
        "python": sys.executable,
        "index": os.path.relpath(INDEX, ROOT),
        "main_sha256": ok_main[0]["sha256"] if ok_main else None,
        "checks": checks,
        "cases": results,
    }
    with open(REPORT, "w", encoding="utf-8") as fh:
        fh.write(dumps(payload))
    print("-" * 78)
    print("PASS %d / FAIL %d   report=%s" % (len(rows) - len(failed), len(failed),
                                             os.path.relpath(REPORT, ROOT)))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
