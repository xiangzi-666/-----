# 豆包 CLI 工具调用能力专项验证（2026-12-11）

本轮只验证技术可行性，不重构导演系统、不改造模型管理、不提取账号凭据。
所有结论均来自本机真实执行，证据在同目录 `evidence/cli-capability/`。

## 0. 一句话结论

CLI `2.39.2` 没有面向用户的 MCP 管理命令，也不提供 OpenAI 兼容接口；但它通过
`doubao acp serve` 的 `session/new.mcpServers` **完整支持外部自定义 stdio MCP 工具**：
工具发现、模型自主选择、结构化调用、真实结果回传、按结果继续推理，全部实测通过。

上一轮的 `HELPER_UNAVAILABLE` **不是协议不支持**，而是 Node 运行时在该 helper 的子进程
环境里启动即崩溃（`ncrypto::CSPRNG` 断言）。换成 Python 服务后同一条链路一次通过。

## 1. 结论速览

| 能力项 | 结论 | 依据 |
| --- | --- | --- |
| 普通交互模式 MCP | **明确不支持** | `doubao mcp` 报参数错误；官方命令清单无 `/mcp`；无本地 MCP 配置文件 |
| 非交互模式 `-p` MCP | **明确不支持** | `--mcp-config` 被解析器拒绝；oneshot 请求体无 MCP 字段 |
| ACP 模式 MCP（stdio） | **真实通过** | `acp-mcp-tool-call.json` |
| ACP 模式 MCP（http / sse） | **明确不支持** | `acp-mcp-transport-matrix.json` |
| OpenAI 原生 Function Calling 入口 | **明确不支持** | 二进制无 `openai` / `chat/completions` / `tool_choice` 面 |
| 外部工具定义 + 结果回传（等价能力） | **真实通过**（经 MCP） | `acp-mcp-tool-call.json` |
| 结构化工具调用输出 | **真实通过**（ACP 事件流） | `session/update` 的 `tool_call*` |
| 结构化文本输出 | **真实通过** | `oneshot-stream-json.jsonl` |
| 多轮会话 / 上下文恢复 | **真实通过**（`--export` 实拍） | `oneshot-export.json` |
| 指定模型 / 推理强度 | **真实通过** | `session/new.configOptions`、`model list` |
| `-p` 输出里的 `tool_calls` 数组 | **尚未验证**（结构存在，未实拍） | 为省额度只做了纯文本任务 |

## 2. 关键发现：MCP 的入口在 ACP，不在 CLI 配置

CLI 自身**没有**任何 MCP 全局配置：没有 `mcp` 子命令、没有 `mcp.json`、没有设置项。
MCP 服务是**会话级**的，由 ACP 客户端在 `session/new` 时注入。

从发行包 JS 反查到的真实入参结构：

```
session/new {
  cwd, additionalDirectories,
  mcpServers: [
    { name, command, args: [], env: [{ name, value }] },        // stdio（实测可用）
    { name, type: "http", url, headers: [{ name, value }] },     // 原生层拒绝
    { name, type: "sse",  url, headers: [{ name, value }] }      // 原生层拒绝
  ]
}
```

工具进入模型时的命名为 `mcp__acp_<scope哈希>__<工具名>`，调用前还有一步"搜索相关工具"。
调用过程走 `session/request_permission` 审批，客户端必须应答，否则会话挂住。

## 3. 上一轮 `HELPER_UNAVAILABLE` 根因（已定位）

排查顺序与实测结果：

1. helper 到底有没有拉起子进程？
   用 `cmd.exe /c echo started > marker.txt` 当"MCP 服务"，标记文件**被写出** → 拉起成功。
2. 那为什么 Node 服务连一行日志都没写？
   用 `cmd.exe /c node.exe srv.mjs > out 2> err` 把子进程输出抢出来，拿到真实崩溃：

   ```
   node::InitializeOncePerProcessInternal ... Assertion failed: ncrypto::CSPRNG(nullptr, 0)
   ```

   Node 在加载脚本**之前**就崩了，所以脚本第一行日志也写不出来。
3. 是 Node 版本问题吗？
   系统 Node 24.16.0 和随包 Node 22.23.2 **都崩**，同一 exe 在普通终端里直接跑都正常。
4. 是协议问题吗？
   换 Python 最小 MCP 服务，同一个 helper、同一个 `session/new`，**一次握手成功**。

结论：这是本机 helper 子进程环境对 Node 运行时 CSPRNG 初始化的限制，与 MCP 协议、
`env` 投递、参数传递都无关。

**同时修正上一轮的两个误判：**

- 上一轮认为 `session/new` 不接受 MCP 配置 → 实际接受，stdio 可跑通。
- 上一轮 spy 日志未生成，被当作"env 未投递"的旁证 → 实际 `env: [{name,value}]` **能正常投递**，
  实测 `DBV_WITNESS=probe-1` 出现在子进程环境里；日志缺失纯粹是 Node 崩溃。

## 4. 普通交互模式

- `doubao mcp --help` → `invalid_arguments: 无法识别参数 mcp`。
- 官方帮助中心的交互命令清单为 `/new /resume /exit /logout /model /permissions /skills /status /help`，**没有 `/mcp`**。
- `%LOCALAPPDATA%\doubao_cli` 下没有任何 MCP 配置文件（只有 shell_selection、prefs、登录库等）。
- 与桌面端**不共享本地 MCP 配置**：桌面端 `User Data\Default` 下只有 `connector_runtime`，
  没有 `mcp.json`。两端共享的是**账号级 connector manifest**（CLI 日志里能看到
  `[CONNECTOR_RUNTIME] manifest connector reconciled ... has_mcp=1`），不是本地文件。

结论：**明确不支持**。用户无法在交互界面里加一个本地 MCP 服务。

注意不要和 npm 上的另一条发行线混淆：`doubao-cli@0.23.4`（headless HTTP / macOS desktop 后端）
才是文档里带 `doubao mcp register` 的那条线；本机装的是 `@bytedance/doubao-cli`（2.39.2，最新 2.40.2），
是另一条产品线。

## 5. 非交互模式 `-p`

- `doubao -p "ping" --mcp-config <file>` → `invalid_arguments: 无法识别参数 --mcp-config`。
- 二进制里确实存在 `--mcp-config` / `--mcp-config-merge` 字符串，但同时写着
  "**仅开发构建支持 `--mcp-config-merge`**"，发行版解析器不放行。
- oneshot 请求体（JS 侧组包）只有 `cwd / output_format / piped_input / terminal / workspace / verbose`，
  **没有 mcp_servers 字段**，所以 `-p` 没有任何注入外部工具的通道。

结论：MCP **明确不支持**。`-p` 只能用 CLI 内置工具（文件、命令、检索等）。

顺带确认的能力（真实通过）：

- `--output-format text|json|stream-json` 可用，`--json` 等价 json。
- `stream-json` 实拍四类事件：`system/init`、`stream_event`（`content_block_delta`）、
  `assistant`、`result`；`result` 带 `session_id`、`message_id`、`log_id`、`tool_calls_truncated`。
- `--export <session-id>` 能把该轮问答导成 `[{query,response}]`，说明会话确实落库、可恢复。

## 6. ACP 模式

`doubao acp serve` 的 `initialize` 返回 `mcpCapabilities: {}`（空对象，不声明具体传输能力），
但 `session/new` 实际接受 stdio MCP 配置。

实测链路（`evidence/cli-capability/acp-mcp-tool-call.json`）：

1. `session/new` 返回 `sessionId`，`ok: true`；
2. 服务端子进程被拉起，收到 `server/discover` 探测（rmcp 3.2.0，protocol 2026-07-28），
   回 `-32601` 后回退标准 `initialize`（2025-11-25）成功；
3. `tools/list` → 发现 `get_engine_capabilities`；
4. 模型自主决定调用，`tools/call` 入参 `{}`；
5. `session/request_permission` 弹出审批（title `dbv-engine / get_engine_capabilities`），
   客户端 `allow_once` 后执行；
6. 服务端返回**真实** `engine-capabilities.json`（canvas 320×180 / fps 30 / walkSpeed 1）；
7. `tool_call_update.completed.rawOutput` 带回原始 MCP content，模型据结果继续作答，`stopReason: end_turn`。

http / sse：`Invalid params: Only stdio MCP servers are supported.` → **明确不支持**。

## 7. OpenAI 原生 Function Calling

- CLI 表面无 `--base-url` / `--api-key` / `tools` 一类参数；二进制里 `openai`、`chat/completions`、
  `tool_choice`、`tool_calls`（作为请求字段）均为 0 命中；`completions` 的命中全是 Win32 API 名
  （`GetQueuedCompletionStatus`），`base_url` 的命中只与沙箱环境包和日志服务有关。
- 模型侧**确实**是原生工具调用：返回结构化 `toolCallId / name / arguments`，并消费真实结果继续推理。
- 但这个能力只能由 CLI 自己注入（内置工具或上面的 MCP），外部程序**无法**按 OpenAI `tools` 数组
  把工具定义塞进去。

关于上一轮"适配器主动拒绝 tools"：那是适配器的行为，不是 CLI 的能力边界。CLI 既没有接受
`tools` 的入口，也就谈不上拒绝——它根本不暴露这一层。

结论：**明确不支持**原生 OpenAI 兼容入口；等价能力经 MCP **真实通过**。

## 8. 结构化输出能力

| 通道 | 形态 | 结论 |
| --- | --- | --- |
| `-p --output-format json` | 单条 result JSON，含 `result`、`session_id`、`tool_calls`、`permission_denials` | 真实通过（结构确认） |
| `-p --output-format stream-json` | 逐行 JSON 事件流 | 真实通过（已实拍） |
| ACP `session/update` | `tool_call` / `tool_call_update`，含 `toolCallId`、`title`、`kind`、`rawInput`、`rawOutput`、`status` | 真实通过（已实拍） |
| OpenAI `tool_calls` | — | 明确不支持 |

## 9. 自动化接入可行性

| 方式 | 可程序化 | 可带外部工具 | 适用 |
| --- | --- | --- | --- |
| 交互 TUI | 否 | 否 | 人工调试 |
| `doubao -p` | 是 | 否 | 批量文本任务、无需外部工具 |
| `doubao acp serve` | 是 | **是（stdio MCP）** | 导演系统主通道 |
| HTTP / OpenAI 兼容 | 否 | 否 | 不存在 |

## 10. 推荐的导演接入方案

**方案 A（推荐，已验证）：ACP 常驻 + Python stdio MCP 工具服务。**

- 传输：`spawn doubao acp serve --permission-mode default -C <workspace>`，NDJSON JSON-RPC。
- 工具：导演侧把 `get_engine_capabilities`、DSL 编译、素材查询等做成**Python 标准库**实现的
  stdio MCP 服务，在 `session/new.mcpServers` 里声明。
- 审批：实现 `session/request_permission` 应答（只放行白名单工具，其余 reject）；
  不要用 `bypass_permissions` 绕过。
- 每次任务一个 session，结束 `session/close`；会话 ID 落库，便于 `--export` 复核。

**不要用 Node 写 MCP 服务**（本机 helper 下必崩，见第 3 节）；若必须用 Node，
先在本机用同样探针复测，或改成"Python 启动器 + Node 子进程"的可控封装——本轮未验证后者。

**方案 B（备选）：`-p` + 文本协议。** 适合不需要外部工具的环节（选题、文案、分镜描述），
成本低、无并发握手开销，但工具必须由 CLI 内置能力承担。

**不建议**：自己写一个假 OpenAI 接口的桥接层。本轮明确确认 CLI 没有该入口，
桥接层只会把"不支持"伪装成"支持"，正是上一轮踩坑的来源。

## 11. 风险与未验证项

- **`-p` 的 `tool_calls` 实拍未做**：schema 存在（`tool_calls` / `tool_calls_truncated` /
  `permission_denials`），但本轮只跑了纯文本任务，标"尚未验证"。
- **SSE 未单独测**：与 http 共用 URL 校验分支，返回同一句错误；如需彻底确认可单跑一次。
- **Node 崩溃与本机环境相关**：换机器、换杀软/EDR、升级 CLI 到 2.40.2 后都需复测。
- **ACP 依赖登录态**：账号失效后需重新 `doubao login` 并重连。
- **`args` 里不要塞引号**：实测 `args: ["/c", "\"C:\\Program Files\\...\\node.exe\" ..."]` 这种
  带引号的参数会被 Windows 命令行转义破坏；含空格的普通参数（如 `"a b"`）投递正常。

## 12. 证据清单与复现

`evidence/cli-capability/`

| 文件 | 内容 |
| --- | --- |
| `acp-mcp-tool-call.json` | 完整 ACP 会话：session/new、审批、工具调用、rawOutput、服务端帧日志 |
| `acp-mcp-transport-matrix.json` | stdio 通过 / http·sse 拒绝 / 子命令与隐藏参数报错 / env 与含空格参数投递 |
| `node-csprng-crash.txt` | Node 在 helper 下启动崩溃的原始栈 |
| `oneshot-stream-json.jsonl` | `-p --output-format stream-json` 四类事件实拍 |
| `oneshot-export.json` | `--export` 会话历史导出 |
| `cli-surface.txt` | version、`--help`/`acp --help`、`doubao mcp`、`--mcp-config` 的真实输出 |

复现（不消耗积分，只有 `--call` 那步会用一次模型）：

```powershell
# 1) 准备测试目录（纯英文短路径），放入 server.json 与探针服务
$env:DBV_BASE = 'C:\dbv'
node docs/sprint-04-mcp-director/verify/acp-capability-probe.mjs
node docs/sprint-04-mcp-director/verify/acp-capability-probe.mjs --call
```

## 13. 与上一轮的差异修正

| 上一轮结论 | 本轮实测 |
| --- | --- |
| `session/new` 不接受 MCP，握手阻断 | 接受；stdio 服务可握手、可列工具、可调用 |
| spy 未生成日志 → env/参数可能没投递 | `env` 正常投递；spy 未生成是 Node 崩溃，与投递无关 |
| 可能"CLI 整体不支持 MCP" | 支持，但只在 ACP 会话内；CLI 自身无 MCP 管理面 |
| 需要"绕过权限审批或禁用沙箱"才能修 | 不需要：保持 `default` 审批 + 客户端正常应答即可跑通 |
