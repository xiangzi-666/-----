# T1-3 n8n 空转与任务停滞诊断测试

## 1. 判定输入（只读）

`diagnoseJob({ jobView, calls, now, thresholds, opsAvailable })` 只读：

- `state.job` / `technicalStatus` / `businessStatus` / `failureKind`
- `state.stages[]`（T1-2 数组格式）与 `state_events` 历史
- `links.execution{id}` / `links.opsTasks` / `links.directorTask`
- `model_calls` 的最近调用时间与 sent/blocked 计数
- Ops 只读快照（可用时）

不读生产库写权限，不触发任何 n8n API 变更；诊断结果 `readOnly:true`。

## 2. 判定表

| 场景 | verdict | 关键依据 |
|---|---|---|
| 业务 `done`/`approved` 且技术成功 | `succeeded` | 终态 + 阶段完成 |
| 业务失败 / 技术失败 | `failed` | `failureKind`/失败阶段；`failedStage` 可定位 |
| 已取消且无运行中阶段 | `cancelled` | 取消终态 |
| 已取消但仍有阶段在跑 | `cancelled_execution_still_running` | 取消 + 活动阶段 |
| 已派发、超过 grace 仍无业务启动 | `dispatched_not_started` | dispatch 时间 + 无阶段 |
| 等待人工审核 | `waiting_human_review` | `needs_review`/审核态；不判空转 |
| 等待导演 | `waiting_director` | 导演任务 running/queued |
| 等待外部服务 | `waiting_external` | 阶段 running + 外部调用中 |
| 正常运行但很久 | `long_running` | 有活动阶段且未超停滞阈值 |
| 无有效业务进展超过阈值 | `workflow_stalled` | 最后进展 > 15 分钟（可配置） |
| Ops 不可达 / 服务失联 | `service_unreachable` | Ops 健康失败且业务无进展 |
| 历史记录不足 | `insufficient_evidence` | 无 events/阶段/时间，confidence=low |

输出含：`lastProgressAt`、`sinceLastProgressMs`、`lastProgressSource`、`workflow.executionId/opsStatus/retryCount`、`director.status/failure/usage`、`model.calls/sentCalls/blockedCalls/lastCallAt`、`basis[]`、`suggestedAction`。

## 3. 自动化测试

`studio/test/observability.test.mjs` 第 5 项（通过）：

- 成功：`succeeded`
- 失败：`failed`，`failedStage` 有值
- 取消但执行仍在跑：`cancelled_execution_still_running`
- 已排队未启动：`dispatched_not_started`
- 等待人工：`waiting_human_review`（**不判空转**）
- 无进展：`workflow_stalled`，`basis` 含“15 分钟”
- 服务失联：`service_unreachable`
- 证据不足：`insufficient_evidence`，`confidence=low`
- 长时间但有外部等待：`waiting_external`（不因耗时长判失败）

这些用例使用受控 `jobView`/`now`，可复现、无生产副作用。

## 4. 生产只读扫描

工具：`evidence/2026-12-09-p1-3/tools/live-diagnostics.mjs`
方法：`VACUUM INTO` 生成临时副本，只读副本；结果 `live-diagnostics.json`。

- 22 个 jobs：`failed=21`、`cancelled=1`。
- 21 个失败中：16 个技术成功但业务 `final_artifact_missing`；5 个阶段失败（`direct`×2、`compile`×1、`quality`×2）。
- `failedStage` 可定位到具体阶段；`final_artifact_missing` 无阶段失败 → 输出“先查失败阶段错误与模型调用记录，再决定是否重跑”。
- 没有“仅因运行时间长”被判 failed 的任务；判定基于业务终态/失败种类。
- 该扫描只证明诊断算法能读真实库，不代表这些历史任务当时已有 `model_calls`：它们早于 T1-3，`calls=0` 是“无遥测”，不是“没调用”。

## 5. 未验证 / 限制

- 未在生产 n8n 上人为制造停滞、断网、取消后仍执行等故障（避免影响生产），这些由受控单测覆盖。
- 未新增自动取消/杀进程/无限重试；诊断只给 `suggestedAction`。
- Ops 不可达时依赖缓存/链接字段，可能降级为 `insufficient_evidence`，不猜测。
