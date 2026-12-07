"""Structured API errors — every failure carries a stable machine code for n8n branching."""
from __future__ import annotations

from typing import Any


class ApiError(Exception):
    def __init__(self, status_code: int, code: str, message: str, details: Any = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.details is not None:
            out["details"] = self.details
        return out


class NotFound(ApiError):
    def __init__(self, what: str, details: Any = None) -> None:
        super().__init__(404, "NOT_FOUND", what, details)


class Conflict(ApiError):
    def __init__(self, message: str, details: Any = None) -> None:
        super().__init__(409, "CONFLICT", message, details)


class BadRequest(ApiError):
    def __init__(self, message: str, code: str = "BAD_REQUEST", details: Any = None) -> None:
        super().__init__(400, code, message, details)


class Disabled(ApiError):
    def __init__(self, capability: str) -> None:
        super().__init__(403, "CAPABILITY_DISABLED",
                         f"{capability} 已被服务端关闭（见 ALLOW_* 环境变量）")
