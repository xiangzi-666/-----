# T1-3 可观测性实现说明

- 任务：T1-3 全链路可观测性、模型调用追踪与故障诊断
- 分支：`task/T1-3-observability`
- 主仓 worktree：`E:\抖音流水线\.worktrees\T1-3`
- 统一开发基点：`f02b9807deef5796e175c07e20f3164089588ff3`（见 `base-sha.txt`）
- 外部导演仓 worktree：`E:\AnimationLab\director-agent-t1-3`，任务提交 `e880c849e713598332b6c8988636c44e8e6e3539`
- 状态：代码、测试、证据已完成；`studio/server.mjs` 属于 T1-2 共享文件，**待集成负责人**复核后并入。

## 1. 权威边界

| 数据 | 权威 | 用途 |
|---|---|---|
| `jobs` / `plan_versions` / `state_events` | T1-2（SQLite 业务状态） | 任务状态、阶段状态、事件；**唯一业务权威** |
| `model_calls` | T1-3（同一 SQLite 的追加式遥测表） | 一次真实模型请求一行；只读投影，不改业务 |
| `telemetry_ingest_log` | T1-3 | 每次遥测导入的 accepted/duplicates/rejected 计数 |
| `usage_log` | T1-4 兼容台账 | 按 `stage + attempt` 汇总的兼容视图，由同一批 `model_calls` 派生 |

- 遥测不会写 `jobs`、`plan_versions`、`state_events`，也不会用遥测反推任务成功/失败。
- `usage_log` 的 `id = usage:<jobId>:<stage>:<attempt>`，重复写入是幂等覆盖，不会与 `model_calls` 形成重复累计：前者是阶段汇总，后者是调用明细。
- 历史 `usage_log` 行保留原样；新行增加 `stage/attempt/callIds/usageSource/tokenKnownCalls/unknownTokenCalls/tokensComplete`。

## 2. 调用级记录（Studio 侧）

新增 `studio/observability/`：

- `errors.mjs`：错误分类表、`classifyObservabilityError`、旧错误码保留。
- `store.mjs`：`model_calls` / `telemetry_ingest_log` 建表、白名单化、幂等导入、查询、聚合、分组。
- `diagnostics.mjs`：只读任务诊断（成功/失败/取消/排队/等待人工/等待导演/长任务/停滞/服务失联/证据不足）。
- `index.mjs`：服务门面（`beginCall`、阶段用量、`jobDetail`、`syncDirector`、HTTP 路由）。

`studio/pipeline.mjs`：

- `usageDetail(payload.usage)` 只读取供应商真实字段：`prompt_tokens`/`input_tokens`、`completion_tokens`/`output_tokens`、`total_tokens`、`cached_tokens`、`reasoning_tokens`。
- `chat(config, messages, signal, meta)` 的第四个参数可选；不传时返回值与旧契约完全一致。
- 传 `meta` 时，每次真实 HTTP 请求写入一条 `model_calls`：
  - `jobId/projectId/versionId/planId/directorTaskId/executionId/dispatch/stage/attempt/agentRole/providerId/modelId/providerModelName/configSnapshotId`
  - `callId/traceId/status/sent/httpStatus/errorCode/errorMessage/retryable/startedAt/endedAt/durationMs`
  - `inputTokens/outputTokens/totalTokens/cachedInputTokens/reasoningTokens/usageSource`
- 超时从 `config.params.timeoutMs` 读取（默认仍为 150000ms），不再硬编码忽略模型配置。
- `direct`/`review` 在 JSON 无法解析或 DSL 无效时，把该次调用标为 `invalid_output` + `DIRECTOR_DSL_INVALID`/`MODEL_RESPONSE_INVALID`，而不是只报阶段失败。

`studio/server.mjs`（最小接入）：

- 创建 `observability`，并把 recorder 传给 `createPipeline`。
- `pipeline[name](job, signal, { attempt, executionId })`：阶段 attempt 与 execution 进入调用记录。
- `direct`/`review`/`voice` 成功与失败都写阶段用量：
  - `calls/modelCalls` 来自真实 `sent` 调用数，`blockedCalls` 单独计数；
  - 无 `usage` 的调用 `totalTokens=null`，阶段标 `tokensComplete=false`；
  - 失败路径也写 `usage_log`，并附 `errorCode`，不再只在成功时记账。
- 新增路由：
  - `POST /internal/telemetry/calls`（沿用 `x-studio-key`）
  - `GET /api/observability/meta`
  - `GET /api/observability/calls`
  - `GET /api/observability/call?callId=`
  - `GET /api/observability/summary`
  - `GET /api/observability/jobs/:id`（`?syncDirector=1` 可拉取导演用量；`stages[].attempts[]` 给出每次 attempt 的状态/起止/调用/token/错误）
  - `GET /api/observability/stages/:id`
  - `GET /api/observability/diagnose/:id`
  - `POST /api/observability/sync/director/:directorTaskId?jobId=&planId=`

`studio/directorClient.mjs`：新增只读 `directorUsage(taskId, {limit})`，读取 `/v1/tasks/:id/usage`。

## 3. 导演侧（外部仓）

新增 `src/core/callTelemetry.ts`：

- `normalizeUsage`：完整→`provider`，部分→`provider_partial`，全缺→`unknown`；未知 token 保持 `null`。
- `classifyModelError`：超时/429/401/403/上下文/网络/5xx/不可用/取消/无效响应。
- `summarizeCalls`：sent/blocked/ok/error/timeout/cancelled 与已知/未知 token。
- `newCallId`、`traceIdFor`。

`src/core/budget.ts` 新增 `BudgetLedger`：

- `reserveModelCall()` 在发请求前同步占槽；`maxModelCalls`、token、wall-clock 三类拦截。
- 被拦截返回 `ok:false`，调用方写 `sent:false/status:blocked` 记录，不增加 sent 计数。
- `settleModelCall` 累加真实 usage；未知 usage 增加 `tokenUnknownCalls`，`remainingTokens=null`。
- 支持从 `task.usage` 续跑 seed，不重置预算。

接入点：

- `apiExecutor.ts`：每次 fetch 前占槽；重试每次独立占槽并写 `retryOf`；成功/HTTP 错/网络错/超时/取消分别记录；`callPurpose` 标记 initial/revision/tool_loop/truncation_retry/dsl_repair/contract_repair/context_compaction/budget_block。
- `reviewer.ts`：复核使用同一 ledger；失败也记录；`callIndex` 使用 ledger 实际序号。
- `taskManager.ts`：每次 run 建立 ledger 并 seed；成功/失败都从 `usage.jsonl` 回填 `task.usage` 与 `task.budgetState`；新增只读 `getUsage`。
- `http/app.ts`：`GET /v1/tasks/:id/usage?limit=`。

## 4. 诊断判定

`diagnoseJob` 只读 `state_events + 阶段时间戳 + Ops 记录 + 导演链接 + 调用记录`，输出：

- `verdict`：`succeeded/failed/cancelled/cancelled_execution_still_running/interrupted/queued/dispatched_not_started/waiting_human_review/waiting_director/waiting_external/long_running/workflow_stalled/service_unreachable/insufficient_evidence`
- `currentStage/lastSucceededStage/failedStage/waitingOn`
- `lastProgressAt/sinceLastProgressMs/lastProgressSource`
- `workflow{executionId,opsTaskId,opsWorkflowId,opsStatus,opsStage,retryCount,opsAvailable}`
- `director{taskId,status,phase,failure,usage}`
- `model{calls,sentCalls,blockedCalls,lastCallAt,lastCallId}`
- `basis[]`、`suggestedAction`、`confidence`、`readOnly:true`

判定原则：运行时间长 ≠ 失败；有明确人工等待 ≠ 空转；缺少 `state_events` 的历史任务输出 `insufficient_evidence`，不编造结论。

## 5. 明确未做

- 不开发监控前端；只提供工作台可消费的 API。
- 不新增 Kafka/Prometheus/Grafana/Redis。
- 不自动取消、不自动杀进程、不做无限自动重试。
- 未改导演提示词、DSL 设计、创作算法；未提高模型预算。
- 历史 `state_events` 为空的任务，无法还原当时每次调用的 `callId`；证据中标记 `unavailable`，不补造。
