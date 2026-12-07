# -*- coding: utf-8 -*-
"""命令行入口。

    python -m dslcompiler compile      --dsl <v0.1.json> --index <asset-index.json> --out <ir.json>
    python -m dslcompiler compile-plan --plan <plan.json> --binding <binding.json> --index ... --out ...
    python -m dslcompiler validate     --ir <ir.json> [--dsl <v0.1.json>]
    python -m dslcompiler index        --catalog <catalog.json> --descriptor-dir <dir> --out <index.json>

退出码：0 成功；1 拒编（语义/结构错误）；2 用法或 IO 错误；3 产出未通过正式契约校验。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any, Dict, List, Optional

from . import config
from .contract_check import ContractToolsUnavailable, load_schemas, load_tools, validate_ir
from .errors import CompileError, Rejected
from .jsonio import InputError, load_json
from .pipeline import (CompileResult, Options, compile_dsl_file, compile_plan_file,
                       write_result)

EXIT_OK = 0
EXIT_REJECTED = 1
EXIT_USAGE = 2
EXIT_CONTRACT = 3


def _add_common(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--index", default=str(config.DEFAULT_INDEX),
                        help="asset-index/1（默认 %(default)s）")
    parser.add_argument("--contracts", default=str(config.CONTRACTS_DIR), help="契约目录")
    parser.add_argument("--validator", default=str(config.DSL_VALIDATOR), help="原 DSL validator 路径")
    parser.add_argument("--godot-binary", default=str(config.DEFAULT_GODOT_BINARY))
    parser.add_argument("--godot-project", default=str(config.DEFAULT_GODOT_PROJECT))
    parser.add_argument("--render-root", default=None, help="帧输出根目录（默认 E:\\AnimationLab\\renders\\<id>\\frames）")
    parser.add_argument("--no-contract-validation", action="store_true",
                        help="跳过正式契约校验（仅调试用；正式测试不得使用）")
    parser.add_argument("--report", default=None, help="把编译报告写成 JSON")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="dslcompiler", description="director-dsl v0.1 → production-ir/1")
    sub = parser.add_subparsers(dest="command", required=True)

    p_dsl = sub.add_parser("compile", help="编译 DSL v0.1 文档")
    p_dsl.add_argument("--dsl", required=True)
    p_dsl.add_argument("--out", required=True)
    p_dsl.add_argument("--scene-bind", action="append", default=[],
                       metavar="DSL_SCENE_ID=scene/name@ver",
                       help="DSL 场景 id → 场景资产（可重复；缺省时按同名唯一匹配）")
    _add_common(p_dsl)

    p_plan = sub.add_parser("compile-plan", help="编译 DirectorPlan + 显式 binding")
    p_plan.add_argument("--plan", required=True)
    p_plan.add_argument("--binding", required=True)
    p_plan.add_argument("--out", required=True)
    p_plan.add_argument("--project-id", default=None)
    _add_common(p_plan)

    p_val = sub.add_parser("validate", help="校验已有 IR")
    p_val.add_argument("--ir", required=True)
    p_val.add_argument("--dsl", default=None, help="可选：同时做 DSL 投影校验")
    p_val.add_argument("--contracts", default=str(config.CONTRACTS_DIR))

    p_idx = sub.add_parser("index", help="用官方 project_catalog.py 投影资产索引")
    p_idx.add_argument("--catalog", required=True)
    p_idx.add_argument("--descriptor-dir", action="append", required=True)
    p_idx.add_argument("--delivered-root", default=None)
    p_idx.add_argument("--out", required=True)

    return parser


def _options(args: argparse.Namespace) -> Options:
    return Options(
        godot_binary=args.godot_binary,
        godot_project=args.godot_project,
        render_root=args.render_root,
        contract_validation=not args.no_contract_validation,
        contracts_dir=args.contracts,
        validator_path=args.validator,
    )


def _parse_binds(pairs: List[str]) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for raw in pairs:
        if "=" not in raw:
            raise InputError("USAGE", "--scene-bind 需要 DSL_SCENE_ID=scene/name@ver，收到 %r" % raw)
        key, value = raw.split("=", 1)
        out[key.strip()] = value.strip()
    return out


def _print_result(result: CompileResult, out_path: Optional[str]) -> None:
    if not result.ok:
        print("REJECTED", file=sys.stderr)
        for err in result.errors:
            print("  " + err.render(), file=sys.stderr)
        return
    stats = result.stats
    print("OK  %s" % out_path)
    print("    sha256      : %s" % result.sha256)
    print("    project     : %s" % stats.get("project_id"))
    print("    frames      : %s（%d 镜头 / %d 事件 / %d 轨道 / %d 同步点）"
          % (stats.get("frame_count"), stats.get("shot_count"), stats.get("event_count"),
             stats.get("track_count"), stats.get("sync_count")))
    print("    assets      : %s" % ", ".join(stats.get("assets") or []))
    for c in stats.get("contacts") or []:
        print("    contact     : %s @%d  stand_x=%d  point_world=%r"
              % (c["event"], c["contact_frame"], c["stand_x"],
                 (c["point_world"]["x"], c["point_world"]["y"])))
    idx = result.index_info or {}
    counts = idx.get("counts") or {}
    if counts:
        print("    index       : usable=%s pending_descriptor=%s（未引用 pending 不阻断）"
              % (counts.get("usable"), counts.get("pending_descriptor")))
    if result.warnings:
        print("    warnings    : %d" % len(result.warnings))
        for w in result.warnings:
            print("      - [%s] %s" % (w["code"], w["message"]))
    contract = result.contract
    if contract is not None:
        if contract.get("skipped"):
            print("    contract    : SKIPPED（%s）" % contract["skipped"])
        else:
            basis = contract.get("projection_basis")
            suffix = " (projection=%s)" % basis if basis else ""
            print("    contract    : production-ir/1 schema+semantic+projection = PASS%s"
                  % suffix)


def _write_report(path: Optional[str], result: CompileResult, out_path: Optional[str],
                  extra: Optional[Dict[str, Any]] = None) -> None:
    if not path:
        return
    doc: Dict[str, Any] = {
        "command": "compile",
        "output": out_path,
        "result": result.to_dict(),
    }
    if extra:
        doc.update(extra)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(doc, ensure_ascii=False, indent=2) + "\n")


def cmd_compile(args: argparse.Namespace) -> int:
    binds = _parse_binds(args.scene_bind)
    result = compile_dsl_file(args.dsl, args.index, binds, _options(args))
    if result.ok:
        digest = write_result(result, args.out)
        if digest != result.sha256:
            print("内部错误：写入字节与内存字节不一致", file=sys.stderr)
            return EXIT_CONTRACT
    _print_result(result, args.out)
    _write_report(args.report, result, args.out, {"dsl": os.path.abspath(args.dsl)})
    if not result.ok:
        return EXIT_CONTRACT if any(e.code.startswith("CONTRACT_") for e in result.errors) else EXIT_REJECTED
    return EXIT_OK


def cmd_compile_plan(args: argparse.Namespace) -> int:
    result = compile_plan_file(args.plan, args.binding, args.index, args.project_id, _options(args))
    if result.ok:
        digest = write_result(result, args.out)
        if digest != result.sha256:
            print("内部错误：写入字节与内存字节不一致", file=sys.stderr)
            return EXIT_CONTRACT
    _print_result(result, args.out)
    _write_report(args.report, result, args.out,
                  {"plan": os.path.abspath(args.plan), "binding": os.path.abspath(args.binding)})
    if not result.ok:
        return EXIT_CONTRACT if any(e.code.startswith("CONTRACT_") for e in result.errors) else EXIT_REJECTED
    return EXIT_OK


def cmd_validate(args: argparse.Namespace) -> int:
    try:
        ir = load_json(args.ir)
        dsl = load_json(args.dsl) if args.dsl else None
    except InputError as exc:
        print("[%s] %s" % (exc.code, exc.message), file=sys.stderr)
        return EXIT_USAGE
    report = validate_ir(ir, os.path.abspath(args.ir), args.contracts, dsl)
    if report.get("skipped"):
        print("SKIPPED: %s" % report["skipped"], file=sys.stderr)
        return EXIT_CONTRACT
    if report["ok"]:
        print("PASS  production-ir/1 schema+semantic%s"
              % ("+projection" if dsl is not None else ""))
        return EXIT_OK
    print("FAIL", file=sys.stderr)
    for msg in report["schema_errors"]:
        print("  schema: %s" % msg, file=sys.stderr)
    for msg in report["semantic_errors"]:
        print("  semantic: %s" % msg, file=sys.stderr)
    for msg in report["projection_errors"]:
        print("  projection: %s" % msg, file=sys.stderr)
    return EXIT_CONTRACT


def cmd_index(args: argparse.Namespace) -> int:
    """直接调用官方投影工具，避免第二份索引逻辑。"""
    tool = os.path.join(args.contracts if hasattr(args, "contracts") else str(config.CONTRACTS_DIR),
                        "tools", "project_catalog.py")
    if not os.path.isfile(tool):
        print("找不到 %s" % tool, file=sys.stderr)
        return EXIT_USAGE
    import importlib.util
    spec = importlib.util.spec_from_file_location("project_catalog", tool)
    module = importlib.util.module_from_spec(spec)      # type: ignore[arg-type]
    spec.loader.exec_module(module)                     # type: ignore[union-attr]
    argv = ["project_catalog.py", "--catalog", args.catalog, "--out", args.out]
    for d in args.descriptor_dir:
        argv += ["--descriptor-dir", d]
    if args.delivered_root:
        argv += ["--delivered-root", args.delivered_root]
    code = module.main(argv)
    print("index written: %s" % args.out)
    return EXIT_OK if code in (0, None) else int(code)


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "compile":
            return cmd_compile(args)
        if args.command == "compile-plan":
            return cmd_compile_plan(args)
        if args.command == "validate":
            return cmd_validate(args)
        if args.command == "index":
            return cmd_index(args)
    except Rejected as exc:
        for err in exc.errors:
            print("  " + err.render(), file=sys.stderr)
        return EXIT_REJECTED
    except InputError as exc:
        print("[%s] %s" % (exc.code, exc.message), file=sys.stderr)
        return EXIT_USAGE
    except ContractToolsUnavailable as exc:
        print("契约校验不可用: %s" % exc, file=sys.stderr)
        return EXIT_CONTRACT
    parser.error("未知命令")
    return EXIT_USAGE
