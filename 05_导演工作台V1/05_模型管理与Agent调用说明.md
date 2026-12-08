# 统一模型管理与 Agent 调用说明

## 1. 模型解析顺序（每个 Agent、每次任务）

1. 任务级覆盖 `input.modelOverrides[agentKey]`（本次任务生效，不改默认绑定）；
2. Agent 默认绑定 `agent_bindings[agentKey].modelId`；
3. 模型条目 → 供应商条目（baseUrl、密封密钥、协议）；
4. 参数合并：模型条目 `params` ← 任务预算允许的默认值；缺失参数用协议默认（temperature 0.7、topP 1.0、maxTokens 2048、timeoutMs 30000、retries 1）；
5. 统一绑定与模型均未配置时，回退旧 `/api/settings` 单节点配置（仅 director/reviewer/voice），界面标注「旧版配置」；两者均无则该阶段返回「模型未配置」，不使用内置 fixture 冒充真实模型输出。

## 2. 供应商生命周期

| 操作 | 规则 |
|---|---|
| 新建 | 名称、kind、protocol、baseUrl 必填；语言模型 `protocol=openai-compatible`；key 可留空（本地无密钥的兼容端点） |
| 编辑 | 密钥省略保留原值；`clearKey` 清除；启停只影响该供应商下所有模型条目可用性 |
| 删除 | 存在启用 / 停用模型条目引用时拒绝；无引用方可删除 |
| 连接测试 | 语言模型：`GET {baseUrl}/models` 探测端点可达性；可选指定 `modelName` 时发一条最小 `/chat/completions`（maxTokens 1）验证对话可用性与工具字段支持情况 |
| 模型列表拉取 | 可选；`/models` 缺失、超时或非 OpenAI 结构时返回空列表与说明，模型名始终支持手工录入 |

## 3. 能力标记与探测口径

| 能力 | 标记来源 | 说明 |
|---|---|---|
| text | 手工标记 + 对话探测成功 | 基础文本对话 |
| image | 手工标记 | 模型消息可携带图片；第一阶段无使用场景 |
| multimodal | 手工标记 | 图文混合输入 |
| tools | 手工标记 + 探测请求携带最小 tools 参数且返回可解析 | 导演 Agent 工具循环依赖此能力；未标记 `tools` 的模型不得绑定为 `director` |
| structuredOutput | 手工标记 | JSON Schema / 结构化输出支持；导演方案契约校验在 Agent 侧兜底，不依赖模型自带模式 |

探测结果写入模型 `probe{ok, latencyMs, detail, testedAt}`；探测失败不删除模型，只标记不可用并在绑定选择时提示。

## 4. Agent 清单与第一阶段实现状态

| Agent 键 | 职责 | 第一阶段 | 执行入口 |
|---|---|---|---|
| `director` | 导演 Agent：知识检索、资产查询、方案起草、工具调用、DSL 校验与预演请求 | 实现（API 执行器 + 现有工具网关） | director-agent 17861，`api` 执行器 |
| `reviewer` | 导演方案复核 Agent：输出 `{pass, notes}` 与复核轮次记录 | 实现（复用流水线 review 阶段 + 统一模型配置） | studio pipeline review；后续可迁入 director-agent 复核执行器 |
| `script_writer` | 剧本创作 Agent | 预留接口，不提供生产入口 | — |
| `asset_generator` | 素材生成 Agent | 预留接口；第一阶段素材全部来自现有 asset-service 目录 | — |
| `video_reviewer` | 视频内容评审 Agent | 预留接口；第一阶段质检为确定性技术质检（时长、帧率、哈希、音画完整） | — |
| `optimizer` | 导演优化 Agent（基于评审记录沉淀知识 / 参数） | 预留接口；独立工作流，不挂接日常生产 | — |
| `voice_tts` | 配音（CosyVoice） | 复用现有逐句 TTS 与哈希缓存 | studio pipeline voice |

## 5. director-agent API 执行器（新增 `apiExecutor`）

### 5.1 输入

执行器从任务上下文读取后端下发的 `modelConfig`（baseUrl、modelName、params、解析后的密钥由后端注入执行器环境，不进任务记录明文）。

### 5.2 工具调用循环

1. 组装系统提示（复用现有 `director/prompt.ts`）+ 任务 brief / script / 复核意见；
2. 消息列表携带白名单工具的 OpenAI function 定义（由 `TOOL_DEFINITIONS` 的 name/description/inputSchema 转换）；
3. 调用 `/chat/completions`，`tools` 参数按模型 `capabilities.tools` 决定是否携带；
4. 收到 `tool_calls` → 经 `ToolInvoker.call` 执行 → 结果回填消息 → 继续循环；
5. 循环上限受预算 `maxToolCalls`、`maxTokens`、`maxWallClockMs`、`maxCostUsd` 约束；超限按现有失败码中止；
6. 最终文本经现有方案契约与 schema 校验解析为 `DirectorPlan`；校验失败进入失败记录，不输出未校验方案；
7. `ExecutionResult.simulated = false`；mock 执行器产物保持 `simulated: true`。

### 5.3 用量与审计

- 每次模型调用记录：调用次数、input/output/total tokens、耗时、状态、错误；汇总到任务 `usage`，并由后端写入 `usage_log`。
- 每次工具调用记录工具名、用途、结果摘要，进入方案版本 `toolUsage` 与任务事件流。
- 产物（plan JSON/MD、脚本、笔记、预演报告）落任务工作区，路径登记到方案版本记录。

### 5.4 保留执行器

- `codex`：代码与配置保留，第一阶段不调用、不设为默认；若后续启用，须在供应商 / 执行器配置中显式选择。
- `mock`：仅本地开发自检；任何 mock 产物在工作台标注「模拟结果，非生产」。

## 6. 预算控制口径

| 预算项 | 超限行为 |
|---|---|
| `maxTokens` | 停止后续模型调用；当前阶段标记失败，失败码 `budget_tokens_exceeded` |
| `maxCalls`（工具调用 / 模型调用次数） | 同上，`budget_tool_calls_exceeded` |
| `maxCostUsd` | 供应商未返回计费数据时不估算；设置上限后在累计可计费金额触顶时中止，`budget_cost_exceeded` |
| `maxWallClockMs` | 超时中止，`timeout` |

预算按任务实例独立计算；默认预算保守（低 tokens、低工具次数），避免无凭据开发环境产生意外消耗。

## 7. 安全与合规要求

1. API Key 仅存密封字段；前端响应、日志文件、Git 提交、验收报告、数据库导出快照中不得出现明文。
2. 模型请求只发往配置的 `baseUrl`；禁止代码内硬编码第三方端点。
3. 不购买、不接入付费模型；免费 / 本地模型优先；缺真实凭据时，模型联测章节在交付报告中标注未完成。
4. Agent 工具写操作限定任务工作区；路径穿越、越权读写在工具网关层拒绝并记录事件。
5. 旧版 settings 密钥迁移到新供应商条目后，旧条目可由管理员清除；迁移过程保留兼容读取直到确认无回退依赖。
