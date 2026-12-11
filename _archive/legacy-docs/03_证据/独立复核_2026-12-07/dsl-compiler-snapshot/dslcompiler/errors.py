# -*- coding: utf-8 -*-
"""编译器错误码与错误收集器。

设计原则：
    1. 每一个拒编理由都有稳定的 code（大写+下划线），供测试断言与上层编排判断。
    2. 错误信息必须带 locator（DSL/IR/描述符中的位置），不接受只有一句话的报错。
    3. 一次编译尽量收集全部错误，而不是遇到第一个就停 —— 但阶段之间仍然短路：
       DSL 结构不合法时不再继续解算几何（否则会产出二次错误淹没真实原因）。

错误码与验收项的对应关系见 docs/ERROR_CODES.md（同 README 附录）。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional


@dataclass
class CompileError:
    """一条编译错误。"""

    code: str
    message: str
    path: Optional[str] = None
    hint: Optional[str] = None
    data: Optional[Dict[str, Any]] = None

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {"code": self.code, "message": self.message}
        if self.path:
            out["path"] = self.path
        if self.hint:
            out["hint"] = self.hint
        if self.data:
            out["data"] = self.data
        return out

    def render(self) -> str:
        loc = (" @ %s" % self.path) if self.path else ""
        hint = ("\n      hint: %s" % self.hint) if self.hint else ""
        return "[%s]%s %s%s" % (self.code, loc, self.message, hint)


class Rejected(Exception):
    """编译被拒。携带全部错误，message 保持一句话便于 CLI 打印。"""

    def __init__(self, errors: List[CompileError]):
        self.errors = list(errors)
        head = self.errors[0].render() if self.errors else "unknown rejection"
        more = ("（另有 %d 条）" % (len(self.errors) - 1)) if len(self.errors) > 1 else ""
        super().__init__(head + more)

    def codes(self) -> List[str]:
        return [e.code for e in self.errors]

    def to_dict(self) -> Dict[str, Any]:
        return {"rejected": True, "errors": [e.to_dict() for e in self.errors]}


class ErrorCollector:
    """累积错误，供一个阶段结束时统一抛出。"""

    def __init__(self) -> None:
        self.errors: List[CompileError] = []

    def add(self, code: str, message: str, path: Optional[str] = None,
            hint: Optional[str] = None, data: Optional[Dict[str, Any]] = None) -> None:
        self.errors.append(CompileError(code=code, message=message, path=path, hint=hint, data=data))

    def has(self, code: Optional[str] = None) -> bool:
        if code is None:
            return bool(self.errors)
        return any(e.code == code for e in self.errors)

    def raise_if_any(self) -> None:
        if self.errors:
            raise Rejected(self.errors)

    def __len__(self) -> int:
        return len(self.errors)


@dataclass
class Warning:
    """编译警告。code 必须落在 production-ir/1 的 provenance.warnings.code 枚举内。"""

    code: str
    message: str
    path: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {"code": self.code, "message": self.message}
        if self.path:
            out["path"] = self.path
        return out


@dataclass
class WarningSink:
    """去重且保序地收集警告（同 code+message+path 只留一条）。"""

    items: List[Warning] = field(default_factory=list)
    _seen: set = field(default_factory=set)

    def add(self, code: str, message: str, path: Optional[str] = None) -> None:
        key = (code, message, path)
        if key in self._seen:
            return
        self._seen.add(key)
        self.items.append(Warning(code=code, message=message, path=path))

    def to_list(self) -> List[Dict[str, Any]]:
        return [w.to_dict() for w in self.items]
