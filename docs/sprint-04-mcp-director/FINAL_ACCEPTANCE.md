# Sprint 4.1 终验报告 — 统一 MCP 工具服务与豆包导演 Agent 接入

日期：2026-12-11
开发分支：`task/sprint-04-mcp-director`
基线：`495f5f1e7ba35534cff4d18e1294c681046b9555`（豆包 CLI 开发成果）
独立 worktree：`E:\抖音流水线\.worktrees\sprint-04-mcp-director`
外部服务仓库：`E:\AnimationLab\director-agent`（分支 `fix/d02-dir03-eng02`）

## 0. 一句话结论

**统一业务工具层与 MCP 服务侧已真实跑通并逐字段对齐真实引擎数据；导演角色已从「只认 OpenAI tools」改为双执行策略判定。但本轮核心路径「豆包 CLI 模型经 MCP 调用业务工具」被 CLI 自身的 MCP 宿主阻断：`session/new` 阶段 helper 报 `HELPER_UNAVAILABLE`，MCP 子进程从未被启动。因此涉及 CLI 真实创作决策、真实预演、工作台端到端验收的部分本轮未完成，不宣布完成。**

不伪造：本轮**没有**产生任何 `tools/call` 由豆包模型发起的记录，报告不声称有。

## 1. 实际 CLI 版本与已核实的接入事实

| 项目 | 实际结果 | 核实方式 |
| --- | --- | --- |
| CLI 版本 | `doubao 2.39.2` | `doubao --version` |
| 登录状态 | 已登录（账号已通过验证） | `doubao auth status` |
| 顶层是否有 `mcp` 子命令 | **没有**：`invalid_arguments: 无法识别参数 mcp` | `doubao mcp --help` |
| `-p` 非交互模式是否有 MCP 参数 | **没有**：`--help` 全文无 `--mcp-*` | `doubao --help` |
| 官方 MCP 入口 | **仅 ACP 会话参数**：`doubao acp serve` + `session/new.mcpServers` | `acpClient.ts` 实跑 + bundle 内 zod schema |
| 支持的传输 | 只支持 `stdio`；http/sse 被显式拒绝：`Only stdio MCP servers are supported.` | 实跑 `session/new` |
| `mcpServers` 三种 schema | `http{name,url,headers}` / `sse{name,url,headers}` / `stdio{name,command,args[],env[{name,value}]}` | CLI bundle `entry-cli-router/main.js` 内 zod 定义 |
| ACP 协议帧 | 逐行 JSON-RPC 2.0（stdio），`initialize` 需 `clientInfo.name` | 实跑 |
| ACP 模型/强度 | `--model <id> --effort <level>`，会话内可 `session/set_model` | `doubao acp --help` + bundle |
| ACP 权限模式枚举 | `default / auto / plan / bypass_permissions`（与 `-p` 的 `ask_*` 不同） | `doubao acp --help` |
| 权限回调 | 支持 `session/request_permission`，客户端可返回 `cancelled` 拒绝 | 客户端已实现；本轮未跑到该阶段（握手先失败） |

**MCP 接入命令与配置方式**（唯一可行形态）：

```
doubao acp serve --model <模型ID> --effort <low|medium|high|xhigh|max> --permission-mode default -C <任务目录>
→ initialize
→ session/new { cwd, mcpServers: [ { name, command, args, env:[{name,value}] } ] }
→ session/prompt { sessionId, prompt:[{type:"text",text}] }
```

## 2. 阻断问题（真实、可复现）

**现象**：`session/new` 携带 stdio MCP 服务器时返回

```json
{"code":-32603,"message":"Internal error: MCP server startup failed.",
 "data":{"reason":"mcp_server_start_failed","servers":[{"name":"…","state":"FAILED","errorCode":"HELPER_UNAVAILABLE"}]}}
```

**定位过程与证据**（`verify/mcp-handshake-probe.mjs`，证据 `evidence/mcp-handshake.json`）：

1. ACP `initialize` 成功，`agentInfo = {name:"doubao", version:"2.39.2"}`，其中 **`mcpCapabilities: {}`（空对象）**。
2. http 传输被拒：`Only stdio MCP servers are supported.`
3. stdio 传输进入 native helper 层后失败。CLI 原生日志（`%LOCALAPPDATA%\doubao_cli\logs\native\doubao-20261211.log`）给出真实原因：

```
[MCP_DIAGNOSTIC] {"helper_code":"CONNECT_FAILED",
 "message":"STDIO MCP initialize failed: discover and legacy initialize both failed",
 "steps":[{"category":"MCP_PROTOCOL","durationMs":223,"program":"node.exe",
           "retryable":false,"stage":"MCP_INITIALIZE","transport":"STDIO"}],
 "terminal_stage":"MCP_INITIALIZE"}
[MCP_STATE] snapshot … state=FAILED transport=STDIO tool_count=0 error_code=HELPER_UNAVAILABLE
```

4. **决定性证据**：把 MCP 服务换成一个「一启动就写日志」的抓包服务（`verify/mcp-spy-server.mjs`），4 次尝试后该日志文件**始终不存在** → CLI 侧根本没把 MCP 子进程拉起来，失败发生在 helper 内部，与本系统服务实现无关。
5. 排除项：更换 cwd 到 CLI 安装目录、改用工作目录内的 node 副本、切 `bypass_permissions`、先 `--service-start` 拉起共享服务（helper 进程确实出现）——**均无变化**。用极简 3 行 MCP 服务（只回 `initialize`）也同样失败。
6. 自己手工用管道喂同样的 `initialize` 给服务，返回完全合法的 MCP 响应（见 `evidence/mcp-tool-call.json`），证明服务端协议实现没问题。

**结论**：豆包 CLI 2.39.2 当前构建在本机 **不可用 MCP**：
- `-p` 无入口；
- http/sse 被明确拒绝；
- stdio 在 native helper 的 `MCP_INITIALIZE` 阶段必然失败，且失败早于子进程启动。

按任务书要求：**记录实际证据，不伪造工具调用成功**。

## 3. 本轮真实交付

### 3.1 统一业务工具层（真实通过）

复用 Director Agent 既有 `src/tools/*`（同一份 `TOOL_DEFINITIONS` 同时供给 OpenAI function calling 与 MCP `tools/list`，未重复实现）：
- 新增真实工具 **`get_engine_capabilities`**：直接读 `E:\AnimationLab\engine\engine-capabilities.json`（`engine-capabilities/2`），按 `verified / limited / unverified / unsupported` 返回状态计数、证据与限制，支持 `status`、`query`、`summaryOnly`。
- **删除了原 `engine_constraints` 里写死的画布/坐标/障碍物演示数据**，改为同一份真实清单的顶层视图（旧名保留为兼容别名，实现只有一份）。

协议级验收（`verify/mcp-tool-call.mjs` → `evidence/mcp-tool-call.json`）：

```json
{"serviceStarted":true,"toolsDiscovered":true,"realEngineData":true,"unauthorizedToolDenied":true}
```

- 画布与状态计数与能力文件**逐字段一致**：`verified 17 / limited 3 / unverified 0 / unsupported 0`；`verified` 查询返回 17 个 id，与文件一致。
- 未授权工具被拒：`build_dsl` → `{"error":{"code":"tool_denied","message":"Tool \"build_dsl\" is not allowed for this task."}}`。
- 工具调用预算按任务目录累计（`tools.jsonl`），实测超出即拒——这是行为正确，验收脚本因此每次用独立任务目录。

### 3.2 ACP 客户端（真实可用，已验证到 session/new）

新增 `E:\AnimationLab\director-agent\src\core\acpClient.ts`：
- 固定可执行文件 + argv 启动，**不经 shell、不拼提示词**；
- 逐行 JSON-RPC 2.0，请求超时、进程退出、写失败都有明确错误码；
- 反向请求处理：`session/request_permission` 由策略函数裁决（默认拒绝）、`fs/*` 与 `terminal/*` 一律拒绝（本系统不授予 CLI 原生文件/终端能力）；
- `killTree()` 用 `taskkill /T /F` 回收整棵进程树，避免 MCP 子进程变孤儿。

### 3.3 导演执行策略与模型绑定（受控测试通过）

改动（Studio 仓库）：
- `studio/modelCapability.mjs`：新增 `mcpClient / mcpTools / mcpToolCall` 能力项，**不进入** `PROBE_SET`（不能被通用 chat 探测伪造，只能由一次真实 MCP 握手写入 `probe.items`）；`ROLE_PROFILES.director` 增加两条策略：
  - `native-tools`：`text + tools + toolResult`（现有行为，不变）
  - `mcp-agent`：`text + mcpClient + mcpTools + mcpToolCall`
- `capabilityMatrix` 输出逐策略缺口与 `satisfiedStrategy`；`readyForRole` = 任一策略满足 **且** 探测未失效。
- `studio/models.mjs`：绑定 PUT 改为策略感知；**没有**删除任何校验，**没有**把 `tools` 强制置 true；绑定成功时把 `executionStrategy` 冻结进 `agent_bindings` 与 `lastVerification`，解绑置空；409 文案逐条列出「每条策略各缺什么」，不再把「没有 tools」误报成模型不可用。

测试（`studio/model-mcp-strategy.test.mjs`，7 项全通过）：

| 用例 | 结论 |
| --- | --- |
| MCP 能力项已登记且不进通用探测集合 | 通过 |
| 导演登记两条策略且要求各自独立 | 通过 |
| 只有文本能力 → 两条策略都不过，逐条列缺口 | 通过 |
| 原生 tools+toolResult → 命中 `native-tools` | 通过 |
| MCP 三项实测通过但无 tools → 命中 `mcp-agent` | 通过 |
| 只声明 MCP、无实测 → 仍未验证、不允许绑定 | 通过 |
| 探测过期 → 两条策略都不放行 | 通过 |

回归：`model-capability.test.mjs` + `model-management.test.mjs` 28 项、合并 35 项全通过；Director Agent 自身 41 项测试全通过（含把「工具数量写死 13」改成「等于策略允许集合」，新增只读工具不再让测试失效）。

## 4. 验收标准对照（严格区分）

| # | 标准 | 状态 | 说明 |
| --- | --- | --- | --- |
| 1 | MCP 服务真实运行 | **真实通过** | stdio 服务实跑，`initialize` 返回 `animationlab-director-tools` |
| 2 | 豆包 CLI 真实发现并调用系统工具 | **未验证（被 CLI 阻断）** | `session/new` 在 helper 层失败，子进程未启动 |
| 3 | 工具返回真实资产及引擎数据 | **真实通过（服务侧）** | 引擎能力逐字段对齐；资产工具未在本轮纳入验收脚本 |
| 4 | 豆包模型可通过能力检测绑定导演 | **未验证** | 机制已实现；MCP 能力无法取证，因此按设计仍是「未验证」，不允许绑定 |
| 5 | 工作台自由选择模型与推理强度 | 沿用 Sprint-4 已交付能力 | 本轮未改 UI |
| 6 | 导演模型完成实际创作决策 | **未实现（依赖 2）** | — |
| 7 | 导演方案符合业务契约 | 未变 | 沿用现有契约与校验 |
| 8 | 真实方案校验通过 | 未在本轮重跑 | 依赖 6 |
| 9 | 真实 Godot 预演成功 | 未在本轮执行 | 依赖 6；未用旧视频/测试图案冒充 |
| 10 | 方案可进入正式生产 | 未验证 | 依赖 6~9 |
| 11 | 工具调用受任务权限与预算约束 | **真实通过** | `tool_denied` 与预算超限均有实测证据 |
| 12 | 原生 API 模型与人工生产路径正常 | **回归通过** | 模型管理与能力测试 35 项全通过 |
| 13 | 不伪造积分/Token/模型能力 | **满足** | 能力未取证即未验证；未产生任何模型调用费用 |
| 14 | 用户可查看实际执行与失败情况 | 部分 | 失败原因已结构化落盘（`evidence/mcp-handshake.json`）；工作台侧展示未接 |

**实际积分调用次数：0。** 本轮所有 CLI 交互都停在 `session/new`，没有发起 `session/prompt`，没有产生模型推理。
**倍率获取：仍未知**（Sprint-4 结论不变，本轮未再尝试；无官方接口，不做推算）。

## 5. 尚未完成 / 明确不做

- CLI 侧 MCP 真实调用（被 CLI 阻断，非本项目缺陷）。
- `mcpAgent` 执行器（`mode=mcp`）：因执行路径无法验证，**本轮不写**，避免交付一段跑不通、只能靠模拟器自证的代码。
- 工作台的「执行策略 / MCP 调用记录 / 预演进度」界面。
- Docker 容器 ↔ 宿主机 ↔ MCP 的正式部署与健康检查。
- 真实 Godot 预演与正式生产验收。

按任务书「无法安全部署时，保留正式 MVP 环境不变，并明确记录阻断问题」处理：**正式 Studio 环境未做任何部署变更**。

## 6. 复现方式

```powershell
# 1) 工具服务协议级验收（不消耗积分）
node docs\sprint-04-mcp-director\verify\mcp-tool-call.mjs

# 2) CLI MCP 握手取证（不消耗积分，失败即止）
node docs\sprint-04-mcp-director\verify\mcp-handshake-probe.mjs

# 3) 策略绑定测试
cd studio; node --test model-mcp-strategy.test.mjs
```

## 7. Git 提交

- 主仓库 `task/sprint-04-mcp-director`：
  - `8fe2e6a6ab5c4d1e38119a273183b97136b4a369` — 导演双执行策略 + 验收取证（本报告主体）
  - 报告 SHA 回填提交见该分支 tip（`git ls-remote --heads origin task/sprint-04-mcp-director` 与本地 `git rev-parse HEAD` 一致）
- 外部 Director Agent：`a1047ae909b437da348fc5612dbc7d8c92875b5e`（分支 `fix/d02-dir03-eng02`，未推送，按要求单独提交并记录）
- 远端核对：`git ls-remote --heads origin task/sprint-04-mcp-director` 返回 `8fe2e6a6ab5c4d1e38119a273183b97136b4a369`，与本地一致；未合并 main、未强推、未重写历史。

修改文件清单：

Studio 仓库
- `studio/modelCapability.mjs`
- `studio/models.mjs`
- `studio/model-mcp-strategy.test.mjs`（新增）
- `docs/sprint-04-mcp-director/**`（新增：本报告、两个验收脚本、两份证据）

Director Agent 仓库
- `src/tools/definitions.ts`、`src/tools/handlers.ts`、`src/tools/policy.ts`、`src/types.ts`
- `src/config.ts`（新增 `protocol.engineCapabilitiesPath`、`mcpAgent` 配置块、`mode` 增加 `mcp`）
- `src/core/acpClient.ts`（新增）
- `src/test/mcp.test.ts`（断言改为「等于策略允许集合」）

---

## 2026-12-11 补充：CLI 侧阻断已定位并被绕开

本节只作结论修正，原始记录保持原样不改写。

- `HELPER_UNAVAILABLE` 的根因已定位为 **Node 运行时在 helper 子进程环境里启动即崩溃**
  （`ncrypto::CSPRNG` 断言），不是 MCP 协议不支持、也不是 `env`/参数未投递。
- 同一 `session/new` 链路改用 **Python stdio MCP 服务**后一次通过，并产出了由豆包模型真实发起的
  `tools/call` 记录（`get_engine_capabilities` 返回真实 `engine-capabilities.json`）。
- 因此「MCP 子进程从未被启动」的表述对 Node 服务成立、对 Python 服务不成立；
  导演接入应走 ACP + Python stdio MCP，详见
  `CLI_CAPABILITY_VERIFICATION_2026-12-11.md` 与 `evidence/cli-capability/acp-mcp-tool-call.json`。
