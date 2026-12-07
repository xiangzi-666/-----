# -*- coding: utf-8 -*-
"""确定性 JSON 读写工具。

字节一致（同一输入两次编译 sha256 相同）的三条硬约束：
    1. 只写 `ensure_ascii=False, indent=2`，不写时间戳、不写随机数、不写主机名；
    2. 换行固定 LF（newline="\\n"），文件末尾恰好一个换行；
    3. 字典键顺序 = 构造顺序（Python 3.7+ 保证），所以所有 dict 都必须按固定顺序构造，
       绝不能用 set 迭代或 `dict(**some_set)` 决定顺序。
"""

from __future__ import annotations

import hashlib
import json
import os
from typing import Any, Dict, Optional


class InputError(Exception):
    """输入文件不可读 / 不是合法 JSON。"""

    def __init__(self, code: str, message: str, path: Optional[str] = None):
        self.code = code
        self.message = message
        self.path = path
        super().__init__(message)


def read_bytes(path: str) -> bytes:
    try:
        with open(path, "rb") as fh:
            return fh.read()
    except OSError as exc:
        raise InputError("IO_ERROR", "无法读取文件: %s" % exc, path)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_json(path: str) -> Dict[str, Any]:
    raw = read_bytes(path)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise InputError("IO_ERROR", "文件不是 UTF-8 编码: %s" % exc, path)
    try:
        doc = json.loads(text)
    except ValueError as exc:
        raise InputError("JSON_SYNTAX", "JSON 语法错误: %s" % exc, path)
    if not isinstance(doc, dict):
        raise InputError("JSON_SYNTAX", "文档根必须是 JSON 对象", path)
    return doc


def dumps(doc: Any) -> str:
    """规范化序列化：唯一的写盘格式。"""
    return json.dumps(doc, ensure_ascii=False, indent=2) + "\n"


def write_json(path: str, doc: Any) -> str:
    """写文件并返回写入字节的 sha256。目录不存在则创建。"""
    text = dumps(doc)
    data = text.encode("utf-8")
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(data)
    return sha256_bytes(data)


def rel_or_abs(path: str) -> str:
    return os.path.abspath(path)
