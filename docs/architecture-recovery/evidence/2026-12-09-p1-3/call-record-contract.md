# T1-3 模型调用记录契约（`studio.observability.v1`）

本契约同时被 Studio `model_calls`、导演 `usage.jsonl`、`GET /v1/tasks/:id/usage` 与 `POST /internal/telemetry/calls` 使用。字段命名以 Studio 读模型为准；导演原生记录在导入时映射到同名字段。

## 1. 调用标识

| 字段 | 必填 | 含义 | 说明 |
|---|---|---|---|
| `callId` | 是 | 单次真实模型调用唯一标识 | 主键；重放同 `callId` 不重复计数 |
| `traceId` | 否 | 跨服务追踪 | 有导演任务时 `director:<taskId>`，否则 `job:<jobId>` |
| `parentCallId` | 否 | 父调用 | 为后续多步/子代理预留 |
| `retryOf` | 否 | 本次是哪个 `callId` 的重试 | 每次重试都是一次真实请求 |
| `callIndex` | 否 | 本次调用在任务内的序号 | 导演侧使用；blocked 使用下一个序号 |
| `attemptIndex` | 否 | 同一逻辑操作的尝试序号 | 从 1 开始 |

## 2. 业务身份

| 字段 | 含义 |
|---|---|
| `projectId` | 项目 |
| `versionId` / `planId` | 创作版本（方案版本）；当前两者同值，保留两个名字兼容 |
| `jobId` | Studio 业务任务 |
| `directorTaskId` | Director Agent 任务 |
| `executionId` | n8n execution 标识（可空） |
| `dispatch` | Studio 派发批次 |
| `stage` | `direct` / `review` / `voice` / `director.plan` / `director.review` 等 |
| `attempt` | 业务阶段 attempt |
| `agentRole` | `director` / `reviewer` / `voice` 等业务角色 |

## 3. 模型身份（与 T1-4 共享）

| 字段 | 含义 |
|---|---|
| `providerId` | 本系统供应商配置 ID |
| `modelId` | 本系统模型配置 ID |
| `providerModelName` | 实际发给供应商的模型名 |
| `configSnapshotId` | 任务开始时冻结的模型配置快照 hash（`job.config.<role>.snapshot.hash`） |

历史记录保留当时写入的 `modelId/providerId/providerModelName`，**不得**用当前绑定重新解释历史。

## 4. 时间与结果

| 字段 | 含义 |
|---|---|
| `startedAt` / `endedAt` | ISO 时间；`durationMs` 由两者差或供应商延迟计算 |
| `status` | `ok` / `error` / `timeout` / `cancelled` / `blocked` / `invalid_output` |
| `sent` | 是否真正发出 HTTP 请求；`blocked` 必须为 `false` |
| `httpStatus` | 上游 HTTP 状态（可空） |
| `errorCode` | 结构化错误码，见 `error-taxonomy.md` |
| `errorMessage` | 截断后的错误文本；不得包含密钥 |
| `retryable` | 供应商/分类给出的可重试性；未知为 `null` |
| `finishReason` / `toolCalls` / `truncated` | 供应商返回的完成原因/工具调用数/是否截断 |

## 5. Token 与来源

| 字段 | 含义 |
|---|---|
| `inputTokens` | 输入 token |
| `outputTokens` | 输出 token |
| `totalTokens` | 总 token；供应商没给且输入输出不全时为 `null` |
| `cachedInputTokens` | 缓存命中输入 token（供应商支持时） |
| `reasoningTokens` | 推理 token（供应商支持时） |
| `usageSource` | `provider` / `provider_partial` / `unknown` / `estimated` |

硬规则：

1. 供应商返回什么就记什么，不重算、不补齐。
2. 缺失 token 记 `null`，**绝不记 0**。
3. 部分字段缺失 → `provider_partial`，不得声称完整。
4. 估算必须标 `estimated` 并写 `detail.estimatedInputTokens` 等来源；当前实现未使用估算。
5. 聚合时：`knownTotalTokens` 只加有值字段；存在任一未知调用时 `tokensComplete=false`、`remainingTokens=null`。
6. 零调用阶段：`totalTokens=null`、`tokensComplete=null`，不把“没调用”说成“完整”。

## 6. 幂等与重放

- Studio：`INSERT ... ON CONFLICT(id) DO NOTHING`；重复 `callId` 返回在 `duplicates`，不进 `accepted`，不计费、不计数。
- 导演：`appendModelCall` 以 `callId` 去重；启动时扫描已有 `usage.jsonl` 恢复去重集合。
- 迟到遥测：允许补录调用明细，但**不修改** `jobs` / `state_events` / `usage_log` 的业务结论。
- 跨项目记录必须带强 `jobId/planId`；禁止只凭 `projectId` 推断归属。

## 7. 导入接口

`POST /internal/telemetry/calls`（`x-studio-key`）

```json
{ "source": "director.sync", "calls": [ { "callId": "call-...", "jobId": "...", "planId": "...", "stage": "director.plan", "attempt": 1, "agentRole": "director", "status": "ok", "sent": true, "inputTokens": 100, "outputTokens": 20, "totalTokens": 120, "usageSource": "provider" } ] }
```

响应：

```json
{ "accepted": ["call-..."], "duplicates": [], "rejected": [], "warnings": [], "schemaVersion": "studio.observability.v1" }
```

`rejected` 仅表示“未入库”；已入库但存在非致命字段问题进 `warnings`。

## 8. 敏感字段

导入白名单化；`apiKey`、`authorization`、`x-studio-key`、`x-director-key`、`token`、`secret`、`password`、`access_key` 一律丢弃，`raw` 也经过同样的递归清洗。测试断言存储内容不含密钥。

## 9. 存储与保留

- 表：`model_calls`（主键 `id = callId`），索引覆盖 job/plan/project/director/stage/status/trace。
- 追加式：不做业务状态 UPDATE；`invalid_output` 是唯一允许的“结果修订”（把 HTTP 成功的调用标为输出不可用），由原调用方按 `callId` 标记。
- 数据与业务同库（SQLite），随现有备份策略保留；本轮不引入外部时序库。
