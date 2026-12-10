# T1-3 错误分类契约（`studio.observability.v1`）

错误码是**增量**契约：新代码用细分码，旧代码（`STAGE_FAILED`、`HTTP_429`、`N8N_DISPATCH_FAILED`、`STALE_EXECUTION` 等）保持可用，原码保留在 `legacyCode`。

## 1. 分类表

| 错误码 | family | 可重试 | 含义 | 典型来源 |
|---|---|---|---|---|
| `MODEL_TIMEOUT` | model | 是 | 模型请求超时 | fetch 超时 / AbortSignal.timeout |
| `MODEL_RATE_LIMIT` | model | 是 | 429 限流 | 供应商 HTTP 429 |
| `MODEL_AUTH_FAILED` | model | 否 | 401/403 鉴权 | 供应商 HTTP 401/403 |
| `MODEL_NETWORK_ERROR` | model | 是 | 连接/DNS/重置 | ECONNREFUSED/ENOTFOUND/fetch failed |
| `MODEL_CONTEXT_LIMIT` | model | 否 | 上下文超限 | 400 + context length |
| `MODEL_BUDGET_EXCEEDED` | model | 否 | 导演预算拦截 | 未发送的 `blocked` 记录 |
| `MODEL_RESPONSE_INVALID` | model | 否 | 响应不可解析/空内容/非 JSON | JSON.parse、empty content |
| `MODEL_SERVER_ERROR` | model | 是 | 模型端点 5xx | 供应商 HTTP 5xx |
| `MODEL_UNAVAILABLE` | model | 否 | 端点不可用 | DNS/连接长期失败 |
| `DIRECTOR_DSL_INVALID` | director | 是 | 导演未返回有效 DSL | DSL 缺失/结构不合法 |
| `DIRECTOR_TASK_FAILED` | director | 是 | 导演任务失败 | 导演任务终态 failed |
| `SERVICE_UNAVAILABLE` | service | 是 | 下游服务不可用 | Ops/渲染/视频服务 5xx/连接失败 |
| `STAGE_TIMEOUT` | stage | 是 | 阶段整体超时 | 阶段级 watchdog |
| `WORKFLOW_STALLED` | workflow | 否 | 工作流无业务进展 | 诊断结论 |
| `TASK_CANCELLED` | task | 否 | 任务已取消 | 用户取消/控制器中止 |
| `STAGE_FAILED` | stage | 是 | 未细分阶段失败 | 兼容旧码 |

## 2. 旧码映射（保留原码）

| 旧码 | 新码 |
|---|---|
| `LATE_AFTER_TERMINAL` | `TASK_CANCELLED` |
| `N8N_DISPATCH_FAILED` | `SERVICE_UNAVAILABLE` |
| `SERVICE_RESTART` | `SERVICE_UNAVAILABLE` |
| `DIRECTOR_UNREACHABLE` | `SERVICE_UNAVAILABLE` |
| `DIRECTOR_TIMEOUT` | `MODEL_TIMEOUT` |
| `DIRECTOR_HTTP_401/403` | `MODEL_AUTH_FAILED` |
| `DIRECTOR_HTTP_429` | `MODEL_RATE_LIMIT` |
| `DIRECTOR_HTTP_500/502/503/504` | `SERVICE_UNAVAILABLE` |
| `STALE_EXECUTION` / `STALE_DISPATCH` / `JOB_CANCELLED` | 原样保留，归 `UNCLASSIFIED`/task，不强行改写 |

映射只影响“展示与统计”，`jobs.errorCode` / `state_events.error_code` 中的原始值不被回写。

## 3. 判定顺序

1. 若 `code` 已属于分类表 → 直接返回。
2. 否则按旧码映射。
3. 否则按 HTTP 状态：401/403 → 鉴权；429 → 限流；5xx → 模型端 5xx（`kind=model`）或服务不可用。
4. 否则按消息模式：上下文 → 超时 → 限流 → 鉴权 → 预算 → DSL → 网络 → JSON → 服务不可用。
5. 仍无法归类 → 保留原码（无原码则 `STAGE_FAILED`），`UNCLASSIFIED` 只用于展示层兜底。

## 4. 导演侧对应

导演 `FailureCode` 增加：`model_timeout`、`model_rate_limited`、`model_auth_failed`、`model_network_error`、`model_context_limit`、`model_response_invalid`、`model_server_error`、`model_unavailable`。

API 返回的 `failure.code` 仍是导演原生码（snake_case）；Studio 导入时由 `classifyObservabilityError` 映射为展示码，不改变导演调用方契约。

## 5. 语义约束

- **模型失败 ≠ 导演策略失败**：模型超时/限流/鉴权记 `MODEL_*`；导演多次修复仍 DSL 无效记 `DIRECTOR_DSL_INVALID`；预算拦截记 `MODEL_BUDGET_EXCEEDED` 且 `sent=false`。
- **取消 ≠ 超时**：先判断调用方 `signal.aborted`；取消记 `TASK_CANCELLED`，即使底层抛出的是 abort/timeout 文本。
- **迟到失败不覆盖新批次**：业务层已有 `STALE_DISPATCH` 丢弃逻辑；遥测只记录“这次请求发生过”。
- 不允许把失败统一写成 `未知异常`；无法分类时至少保留原始 `legacyCode` 与 `errorMessage`。
