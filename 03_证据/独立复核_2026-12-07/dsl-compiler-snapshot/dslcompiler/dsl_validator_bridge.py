# -*- coding: utf-8 -*-
"""原 DSL validator 的进程内复用。

不复制、不改写 director-spec/validator/validate.py —— 用 importlib 按路径加载原文件，
把 asset-index/1 里的扁平表（actor/prop/scene/...）当作它的 catalog 传进去。
这样"资产引用必须存在于素材目录"这条规则仍然由原 validator 执行，
编译器只是在它之上追加描述符级与几何级检查。
"""

from __future__ import annotations

import copy
import importlib.util
import os
import sys
from typing import Any, Dict, List, Optional, Tuple

from .errors import ErrorCollector

_MODULE_CACHE: Dict[str, Any] = {}


def load_validator_module(path: str) -> Any:
    path = os.path.abspath(path)
    if path in _MODULE_CACHE:
        return _MODULE_CACHE[path]
    spec = importlib.util.spec_from_file_location("director_spec_validate", path)
    if spec is None or spec.loader is None:
        raise ImportError("无法加载 DSL validator: %s" % path)
    module = importlib.util.module_from_spec(spec)
    sys.modules.setdefault("director_spec_validate", module)
    spec.loader.exec_module(module)
    _MODULE_CACHE[path] = module
    return module


def run_validator(doc: Dict[str, Any], source: str, catalog: Dict[str, Any],
                  validator_path: str, ec: ErrorCollector) -> Tuple[List[str], List[str]]:
    """跑原 validator，返回 (errors, warnings) 原始字符串列表。

    validator 会往实体上写 `__kind__` 标记，因此传入深拷贝，绝不污染待编译文档。
    """
    if not os.path.isfile(validator_path):
        ec.add("VALIDATOR_MISSING", "原 DSL validator 不存在: %s" % validator_path,
               validator_path, hint="检查 director-spec/validator/validate.py 是否被移动。")
        return [], []
    try:
        module = load_validator_module(validator_path)
    except Exception as exc:  # noqa: BLE001 - 明确把加载失败变成编译错误
        ec.add("VALIDATOR_MISSING", "原 DSL validator 加载失败: %s" % exc, validator_path)
        return [], []
    validator = module.Validator(catalog or {})
    validator.validate_document(copy.deepcopy(doc), source=source)
    return list(validator.errors), list(validator.warnings)


def split_message(raw: str) -> Tuple[str, str]:
    """把 '[ERROR] $.timeline[0]: xxx' 拆成 (locator, message)。"""
    text = raw.strip()
    for prefix in ("[ERROR] ", "[WARN] "):
        if text.startswith(prefix):
            text = text[len(prefix):]
            break
    if ": " in text:
        loc, msg = text.split(": ", 1)
        return loc, msg
    return "", text
