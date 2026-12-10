# T1-3 流水线关联测试

## 1. 关联键

| 层 | 字段 | 来源 |
|---|---|---|
| 业务任务 | `jobId` | Studio `jobs.id` |
| 创作版本 | `versionId` / `planId` | `jobs.record.versionId` / 激活方案 |
| 项目 | `projectId` | `jobs.record.projectId` |
| 导演任务 | `directorTaskId` | `job.config.directorTaskId` / T1-2 `links.directorTask` |
| 工作流执行 | `executionId` | `state_events.payload.executionId` / `links.execution.id` |
| 派发批次 | `dispatch` | 派发/重试批次 |
| 阶段尝试 | `stage` + `attempt` | 阶段事件 / pipeline 调用参数 |
| 模型调用 | `callId` | 每次真实请求 |
| Ops 任务 | `opsTaskId` / `opsWorkflowId` | T1-1 Ops 只读链接 |

禁止仅凭 `projectId` 推断归属；`syncDirector` 缺 `jobId`/`planId` 时返回 `400 STRONG_ID_REQUIRED`（有单测）。

## 2. 端到端用例

测试：`studio/test/observability.e2e.test.mjs`（1 个场景，含多任务；通过）。

| 验证项 | 实际断言 |
|---|---|
| 两项目并行 direct | A、B 各 1 条调用；`projectId`、`modelId`、`providerModelName` 各自正确，不串项目 |
| 同项目不同创作版本 | A/planA 与 A2/planA2 的 `versionId` 不同，调用不混淆 |
| 模型调用关联阶段 | A direct 调用 `stage=direct`、`attempt=1`、`agentRole=director` |
| 多次 attempt | review 第一次 429 失败（attempt 1），第二次成功（attempt 2）；两条记录并存，阶段 `calls=2`、`attempt=2`；`stages[].attempts[]` 同时保留 attempt 1 failed / attempt 2 succeeded |
| 失败阶段可查询 | `jobs/:id` 的 `stages[review].errorCode=MODEL_RATE_LIMIT`；`jobs.errorCode` 同为该码；`usage_log` 失败行 `status=failed` |
| 迟到遥测 | attempt=99 的记录可入库，但 `job.status`、`rev` 前后完全不变 |
| 重复遥测 | 同 `callId` 再上报 → `duplicates`，表内行数不变 |
| 重启后可读 | 停掉 Studio 再启动，`/api/observability/jobs/:id` 仍返回 ≥3 条历史调用（含迟到记录） |
| 聚合隔离 | `summary?groupBy=project` 中 A 项目的 `sentCalls≥2`；`groupBy=model` 出现 A director 模型 |
| 诊断不误判 | 重试成功后 `verdict≠failed`，`failedStage=null`（旧失败不再算当前失败） |

## 3. 取消 / 超时 / 失败区分

- `pipeline.chat` 先判断 `signal.aborted`：取消 → `status=cancelled` + `TASK_CANCELLED`。
- `AbortSignal.timeout`/超时错误 → `status=timeout` + `MODEL_TIMEOUT`。
- 上游 429/401/403/5xx → 对应 `MODEL_RATE_LIMIT`/`MODEL_AUTH_FAILED`/`MODEL_SERVER_ERROR`。
- 200 但空内容/非 JSON → `invalid_output` + `MODEL_RESPONSE_INVALID`；DSL 结构不合法 → `DIRECTOR_DSL_INVALID`。
- 阶段业务失败码写入 `jobs.errorCode` 与 `stages.<stage>.errorCode`；遥测写失败不会覆盖业务错误（try/catch 包裹，业务错误优先）。

## 4. 产物保留

- 失败任务已成功的阶段仍保留在 `state.stages` 与 `state_events`；诊断输出 `lastSucceededStage` 与 `resumeFrom`。
- 模型调用明细独立于阶段产物，失败/取消后仍可查。
- 历史两个 direct 失败任务（`c9a1289f...`、`05a46270...`）目录只有 `asset-index.json`，没有原始模型响应 → 相关原始响应标记 `unavailable`，不伪造。

## 5. 限制

- 历史任务没有 `state_events`，无法还原当时的 `attempt/executionId` 与每次调用；`live-diagnostics.json` 中这些任务为 `insufficient_evidence` 或仅按现有 job 记录判定。
- 未改 n8n 工作流本身；跨服务关联依赖现有 `executionId` 透传。
