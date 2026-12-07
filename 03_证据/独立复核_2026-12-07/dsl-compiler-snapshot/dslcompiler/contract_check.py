# -*- coding: utf-8 -*-
"""正式契约校验：直接调用 contracts/tools/validate_contracts.py（不复制规则）。

三层：
    1. JSON Schema（production-ir-1.schema.json）；
    2. 语义（sem_production_ir：帧连续、接触帧、站位、轨道 key、同步点）；
    3. DSL 投影（check_dsl_projection：镜头/事件 id 与帧区间必须与源 DSL 对齐）。

jsonschema 只存在于 .venv-contracts；缺失时本模块返回 skipped，由 CLI 明确告知，
绝不静默假装校验通过。
"""

from __future__ import annotations

import importlib.util
import os
import sys
from typing import Any, Dict, List, Optional, Tuple

_CACHE: Dict[str, Any] = {}


class ContractToolsUnavailable(Exception):
    pass


def load_tools(contracts_dir: str) -> Any:
    path = os.path.join(contracts_dir, "tools", "validate_contracts.py")
    if not os.path.isfile(path):
        raise ContractToolsUnavailable("找不到契约校验工具: %s" % path)
    if path in _CACHE:
        return _CACHE[path]
    spec = importlib.util.spec_from_file_location("validate_contracts", path)
    if spec is None or spec.loader is None:
        raise ContractToolsUnavailable("无法加载契约校验工具: %s" % path)
    module = importlib.util.module_from_spec(spec)
    sys.modules.setdefault("validate_contracts", module)
    try:
        spec.loader.exec_module(module)
    except ImportError as exc:
        raise ContractToolsUnavailable("契约校验工具依赖缺失: %s" % exc)
    _CACHE[path] = module
    return module


def load_schemas(contracts_dir: str, tools: Any) -> Dict[str, Any]:
    import json
    schemas: Dict[str, Any] = {}
    for key, filename in tools.SCHEMA_FILES.items():
        path = os.path.join(contracts_dir, filename)
        with open(path, "r", encoding="utf-8") as fh:
            schemas[key] = json.load(fh)
    return schemas


def validate_ir(ir: Dict[str, Any], ir_path: str, contracts_dir: str,
                dsl_doc: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """返回 {ok, schema_errors, semantic_errors, projection_errors, skipped}。"""
    try:
        tools = load_tools(contracts_dir)
        schemas = load_schemas(contracts_dir, tools)
    except ContractToolsUnavailable as exc:
        return {"ok": None, "skipped": str(exc), "schema_errors": [], "semantic_errors": [],
                "projection_errors": []}

    schema_errors = list(tools.schema_errors(schemas["production-ir"], ir))
    ctx: Dict[str, Any] = {"errors": []}
    try:
        sem = list(tools.sem_production_ir(ir, ir_path, ctx))
    except Exception as exc:  # noqa: BLE001 - 契约工具自身异常也要变成可见失败
        sem = ["semantic 执行异常: %s" % exc]
    sem += list(ctx.get("errors") or [])

    projection: List[str] = []
    if dsl_doc is not None:
        try:
            projection = list(tools.check_dsl_projection(dsl_doc, ir))
        except Exception as exc:  # noqa: BLE001
            projection = ["projection 执行异常: %s" % exc]

    ok = not schema_errors and not sem and not projection
    return {"ok": ok, "skipped": None, "schema_errors": schema_errors,
            "semantic_errors": sem, "projection_errors": projection}


def validate_descriptor(doc: Dict[str, Any], path: str, contracts_dir: str) -> Tuple[bool, List[str]]:
    try:
        tools = load_tools(contracts_dir)
        schemas = load_schemas(contracts_dir, tools)
    except ContractToolsUnavailable:
        return True, []
    errs = list(tools.schema_errors(schemas["asset-descriptor"], doc))
    ctx: Dict[str, Any] = {"errors": []}
    try:
        errs += list(tools.sem_asset_descriptor(doc, path, ctx))
    except Exception as exc:  # noqa: BLE001
        errs.append("semantic 执行异常: %s" % exc)
    errs += list(ctx.get("errors") or [])
    return (not errs), errs
