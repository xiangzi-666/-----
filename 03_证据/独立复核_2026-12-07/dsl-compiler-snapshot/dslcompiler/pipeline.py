# -*- coding: utf-8 -*-
"""编译流水线：CLI 与测试共用同一入口。

顺序固定，任何一步有错就停止并返回结构化结果（不抛异常给调用方：
测试需要拿到 errors 列表做断言）。
"""

from __future__ import annotations

import copy
import os
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from . import config
from .asset_index import AssetIndex
from .contract_check import validate_ir
from .dsl_frontend import build_show as build_dsl_show, load_source
from .emit import build_ir
from .errors import CompileError, ErrorCollector, Rejected, WarningSink
from .jsonio import InputError, dumps, load_json, sha256_bytes
from .model import Show
from .plan_frontend import build_show as build_plan_show
from .resolve import run as resolve_show


@dataclass
class Options:
    godot_binary: str = str(config.DEFAULT_GODOT_BINARY)
    godot_project: str = str(config.DEFAULT_GODOT_PROJECT)
    render_root: Optional[str] = None
    contract_validation: bool = True
    contracts_dir: str = str(config.CONTRACTS_DIR)
    validator_path: str = str(config.DSL_VALIDATOR)


@dataclass
class CompileResult:
    ok: bool
    ir: Optional[Dict[str, Any]] = None
    text: Optional[str] = None
    sha256: Optional[str] = None
    errors: List[CompileError] = field(default_factory=list)
    warnings: List[Dict[str, Any]] = field(default_factory=list)
    contract: Optional[Dict[str, Any]] = None
    stats: Dict[str, Any] = field(default_factory=dict)
    index_info: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "ok": self.ok,
            "sha256": self.sha256,
            "errors": [e.to_dict() for e in self.errors],
            "error_codes": [e.code for e in self.errors],
            "warnings": self.warnings,
            "contract": self.contract,
            "stats": self.stats,
            "index": self.index_info,
        }


class _Abort(Exception):
    pass


def _finish_reject(ec: ErrorCollector, warnings: WarningSink, stats: Dict[str, Any],
                   index: Optional[AssetIndex]) -> CompileResult:
    return CompileResult(ok=False, errors=list(ec.errors), warnings=warnings.to_list(),
                         stats=stats, index_info=index.descriptor_usage() if index else {})


def _stats_from_ir(ir: Dict[str, Any]) -> Dict[str, Any]:
    shots = ir.get("shots") or []
    contacts = []
    for shot in shots:
        for ev in shot.get("events") or []:
            if ev.get("kind") == "interact":
                contacts.append({"event": ev["id"], "contact_frame": ev["interact"]["contact_frame"],
                                 "stand_x": ev["interact"]["stand_x"],
                                 "point_world": ev["interact"]["point_world"]})
    return {
        "project_id": (ir.get("project") or {}).get("id"),
        "frame_count": (ir.get("project") or {}).get("frame_count"),
        "shot_count": len(shots),
        "event_count": sum(len(s.get("events") or []) for s in shots),
        "track_count": sum(len(s.get("tracks") or []) for s in shots),
        "sync_count": len(ir.get("sync") or []),
        "assets": [a.get("ref") for a in ir.get("assets") or []],
        "contacts": contacts,
    }


def _common_index(index_path: str, ec: ErrorCollector) -> AssetIndex:
    return AssetIndex.load(index_path, ec)


# --------------------------------------------------------------------------
# DSL 入口
# --------------------------------------------------------------------------
def compile_dsl_file(dsl_path: str, index_path: str, scene_binds: Optional[Dict[str, str]] = None,
                     options: Optional[Options] = None) -> CompileResult:
    options = options or Options()
    ec = ErrorCollector()
    warnings = WarningSink()
    stats: Dict[str, Any] = {"source_kind": "dsl-0.1", "source": os.path.abspath(dsl_path)}

    index = _common_index(index_path, ec)
    if len(ec):
        return _finish_reject(ec, warnings, stats, index)

    doc, source = load_source(dsl_path, index, ec, warnings)
    if doc is None or len(ec):
        return _finish_reject(ec, warnings, stats, index)

    show = build_dsl_show(doc, source, index, scene_binds or {}, options.validator_path, ec, warnings)
    if show is None or len(ec):
        return _finish_reject(ec, warnings, stats, index)

    return _compile_show(show, doc, options, index, ec, warnings, stats)


# --------------------------------------------------------------------------
# DirectorPlan + binding 入口
# --------------------------------------------------------------------------
def compile_plan_file(plan_path: str, binding_path: str, index_path: str,
                      project_id: Optional[str] = None,
                      options: Optional[Options] = None) -> CompileResult:
    options = options or Options()
    ec = ErrorCollector()
    warnings = WarningSink()
    stats: Dict[str, Any] = {"source_kind": "director-plan+binding",
                             "source": os.path.abspath(plan_path),
                             "binding": os.path.abspath(binding_path)}
    index = _common_index(index_path, ec)
    if len(ec):
        return _finish_reject(ec, warnings, stats, index)

    try:
        plan = load_json(plan_path)
        binding = load_json(binding_path)
    except InputError as exc:
        ec.add(exc.code, exc.message, exc.path)
        return _finish_reject(ec, warnings, stats, index)

    show = build_plan_show(plan, binding, plan_path, binding_path, index, project_id, ec, warnings)
    if show is None or len(ec):
        return _finish_reject(ec, warnings, stats, index)
    return _compile_show(show, None, options, index, ec, warnings, stats)


# --------------------------------------------------------------------------
# 共用：解算 → 发射 → 契约校验
# --------------------------------------------------------------------------
def _compile_show(show: Show, dsl_doc: Optional[Dict[str, Any]], options: Options,
                  index: AssetIndex, ec: ErrorCollector, warnings: WarningSink,
                  stats: Dict[str, Any]) -> CompileResult:
    resolution = resolve_show(show, ec, warnings)
    if resolution is None or len(ec):
        return _finish_reject(ec, warnings, stats, index)

    ir = _rebuild_ir(show, resolution, options, warnings)
    contract: Optional[Dict[str, Any]] = None
    if options.contract_validation:
        contract = validate_ir(ir, "<compiled>", options.contracts_dir, dsl_doc)
        if (contract.get("ok") is False and contract.get("projection_errors")
                and dsl_doc is not None and resolution.rescheduled):
            contract, ir, _ = _projection_policy(contract, ir, dsl_doc, resolution, show,
                                                 options, warnings)

    text = dumps(ir)
    result = CompileResult(ok=True, ir=ir, text=text,
                           sha256=sha256_bytes(text.encode("utf-8")),
                           warnings=_finalize_warnings(warnings),
                           stats=_stats_from_ir(ir), index_info=index.descriptor_usage())

    if contract is not None:
        result.contract = contract
        if contract.get("skipped"):
            result.ok = False
            result.errors.append(CompileError(
                "CONTRACT_UNAVAILABLE",
                "契约校验被跳过（%s）：拒绝在未通过正式契约校验的情况下宣称成功"
                % contract.get("skipped"),
                hint="请用带 jsonschema 的解释器运行：E:\\AnimationLab\\.venv-contracts\\Scripts\\python.exe"))
        elif contract.get("ok") is False:
            result.ok = False
            for msg in contract.get("schema_errors") or []:
                result.errors.append(CompileError("CONTRACT_SCHEMA", msg))
            for msg in contract.get("semantic_errors") or []:
                result.errors.append(CompileError("CONTRACT_SEMANTIC", msg))
            for msg in contract.get("projection_errors") or []:
                result.errors.append(CompileError("CONTRACT_PROJECTION", msg))
    return result


def _finalize_warnings(warnings: WarningSink) -> List[Dict[str, Any]]:
    """把警告路径从 jsonschema 的 `$.x` 改成 `dsl:x` 并截断到上限。"""
    out: List[Dict[str, Any]] = []
    for item in warnings.to_list():
        path = item.get("path") or ""
        if path.startswith("$."):
            item["path"] = "dsl:" + path[2:]
        elif path == "$":
            item["path"] = "dsl"
        out.append(item)
    if len(out) > config.MAX_WARNINGS:
        out = out[: config.MAX_WARNINGS]
    return out


def _resolved_dsl_view(dsl_doc: Dict[str, Any], resolution: Resolution) -> Dict[str, Any]:
    """把 when.after 解算后的 start 写回 DSL 副本，作为“解算后视图”。

    仅用于契约投影：`check_dsl_projection` 逐事件比对 start，而 DSL 的 when.after
    按规范会把事件推迟到依赖结束（DSL_SPEC 6.5），IR 只能携带推迟后的绝对帧。
    """
    view = copy.deepcopy(dsl_doc)
    moved = {(r["shot"], r["event"]): r["resolved"] for r in resolution.rescheduled}
    for shot in view.get("timeline") or []:
        for ev in shot.get("events") or []:
            key = (shot.get("id"), ev.get("id"))
            if key in moved:
                ev["start"] = moved[key]
    return view


def _projection_policy(contract: Dict[str, Any], ir: Dict[str, Any], dsl_doc: Dict[str, Any],
                       resolution: Resolution, show: Show, options: Options,
                       warnings: WarningSink) -> Tuple[Dict[str, Any], Dict[str, Any], bool]:
    """处理 when.after 改帧与契约投影的冲突。

    投影层要求 IR 事件的 start_frame 等于源 DSL 的 start；但 when.after 的语义就是
    “被引用事件结束后才生效”，两者在 v0.1 契约里不可能同时满足。策略：
        - 先按原始 DSL 投影；
        - 只有当换用“解算后视图”后三层校验整体通过时，才接受该视图，并要求同一份
          视图下没有其它投影差异；同时写入 WHEN_RESOLVED 警告，
          contract.projection_basis 标记为 resolved-dsl-view，原始差异全部保留在
          projection_raw_errors 里供审计；
        - 其它任何投影差异照旧视为失败。
    这一取舍登记在 I2_COMPILER_REPORT.md 的“契约缺口”一节。
    """
    view = _resolved_dsl_view(dsl_doc, resolution)
    alt = validate_ir(ir, "<compiled>", options.contracts_dir, view)
    if alt.get("ok") is not True:
        return contract, ir, False

    detail = ", ".join("%s/%s %d→%d" % (r["shot"], r["event"], r["raw"], r["resolved"])
                       for r in resolution.rescheduled)
    warnings.add("WHEN_RESOLVED",
                 "源 DSL 有 %d 个事件被 when.after 改帧（%s）：IR 只记录解算后的绝对帧，"
                 "契约投影改按解算后视图校验" % (len(resolution.rescheduled), detail))
    new_ir = _rebuild_ir(show, resolution, options, warnings)
    final = validate_ir(new_ir, "<compiled>", options.contracts_dir, view)
    merged = {
        "ok": final.get("ok"),
        "skipped": final.get("skipped"),
        "schema_errors": final.get("schema_errors") or [],
        "semantic_errors": final.get("semantic_errors") or [],
        "projection_errors": final.get("projection_errors") or [],
        "projection_basis": "resolved-dsl-view",
        "projection_raw_errors": contract.get("projection_errors") or [],
    }
    return merged, new_ir, True


def _rebuild_ir(show: Show, resolution: Resolution, options: Options,
                warnings: WarningSink) -> Dict[str, Any]:
    render_root = options.render_root or config.default_render_root(show.project_id)
    return build_ir(show, resolution, _finalize_warnings(warnings), options.godot_binary,
                    options.godot_project, render_root)


def write_result(result: CompileResult, out_path: str) -> str:
    """只在成功时落盘，返回写入文件的 sha256。"""
    if not result.ok or result.text is None:
        raise Rejected(result.errors or [CompileError("INTERNAL", "没有可写出的 IR")])
    parent = os.path.dirname(os.path.abspath(out_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    data = result.text.encode("utf-8")
    with open(out_path, "wb") as fh:
        fh.write(data)
    return sha256_bytes(data)
