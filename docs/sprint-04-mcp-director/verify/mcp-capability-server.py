"""最小 MCP stdio 服务，仅用于豆包 CLI 能力取证。

特点：
- 不依赖任何第三方包（只用标准库），便于在受限环境里复现；
- 日志路径由 DBV_LOG 指定、默认写到同目录 server.log，便于区分
  "子进程没被拉起" 与 "拉起了但握手失败"；
- 工具 get_engine_capabilities 返回仓库里真实存在的 engine-capabilities.json，
  避免用编造数据冒充工具结果。
"""
import json
import os
import sys
from datetime import datetime

LOG = os.environ.get("DBV_LOG") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "server.log")
CAPS = os.environ.get("DBV_CAPS") or os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "engine-capabilities.json"
)

TOOLS = [{
    "name": "get_engine_capabilities",
    "description": "Return the real engine capability contract (canvas, walk speed, actions, camera).",
    "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
}]


def log(line):
    try:
        with open(LOG, "a", encoding="utf-8") as handle:
            handle.write(f"{datetime.now().isoformat()} {line}\n")
    except OSError:
        pass


def capabilities():
    with open(CAPS, "r", encoding="utf-8") as handle:
        raw = json.load(handle)
    return {
        "schema": raw.get("schema"),
        "contractVersion": raw.get("contractVersion"),
        "status": raw.get("status"),
        "canvas": raw.get("canvas"),
        "walkSpeedPxPerFrame": raw.get("walkSpeedPxPerFrame"),
        "eventTypes": raw.get("eventTypes"),
        "cameraActions": raw.get("cameraActions"),
        "interactionKinds": raw.get("interactionKinds"),
        "source": "engine-capabilities.json (read at call time)",
    }


def send(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    log("SEND " + json.dumps(payload, ensure_ascii=False)[:400])


def main():
    log(f"spawned pid={os.getpid()}")
    log(f"cwd={os.getcwd()}")
    log(f"argv={sys.argv[1:]}")
    log(f"env.DB V_WITNESS={os.environ.get('DBV_WITNESS', '<unset>')}")
    log("ready")

    for line in sys.stdin:
        line = line.strip()
        if not line.startswith("{"):
            continue
        log("FRAME " + line[:400])
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        if message.get("id") is None:
            log("NOTIFY " + str(message.get("method")))
            continue

        method = message.get("method")
        mid = message.get("id")

        if method == "initialize":
            params = message.get("params") or {}
            send({"jsonrpc": "2.0", "id": mid, "result": {
                "protocolVersion": params.get("protocolVersion", "2024-11-05"),
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "doubao-capability-probe", "version": "1.0.0"},
            }})
        elif method == "tools/list":
            send({"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}})
        elif method == "tools/call":
            name = (message.get("params") or {}).get("name")
            if name != "get_engine_capabilities":
                send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"unknown tool {name}"}})
                continue
            try:
                body = capabilities()
            except Exception as error:  # noqa: BLE001 - 取证服务，返回错误即可
                body = {"error": f"{type(error).__name__}: {error}"}
            send({"jsonrpc": "2.0", "id": mid, "result": {
                "content": [{"type": "text", "text": json.dumps(body, ensure_ascii=False)}],
                "isError": False,
            }})
        elif method == "ping":
            send({"jsonrpc": "2.0", "id": mid, "result": {}})
        else:
            # CLI 会先发 server/discover 探测；返回 -32601 会回退到标准 initialize
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}})

    log("stdin closed")


if __name__ == "__main__":
    main()
