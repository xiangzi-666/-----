# T1-3 真实调用统计测试

## 1. 环境与边界

- 模型服务：本地受控 OpenAI 兼容 HTTP 服务（`127.0.0.1` 随机端口），**不计费**；请求真实经过 `fetch`，不是把阶段手工记成一次调用。
- Studio：真实 `studio/server.mjs` + 真实 `studio/pipeline.mjs`；`STUDIO_TEST_PIPELINE=fake` 仅用于 T1-2 回归，本测试未使用 fake pipeline 统计模型调用。
- 导演：真实编译后的 `apiExecutor` / `reviewer` / `taskManager`，本地 mock 端点。
- 不调用任何收费 API，不消耗真实模型额度。

## 2. Studio 单元测试

命令：

```powershell
& "C:\Program Files\nodejs\node.exe" --test studio/test/observability.test.mjs
```

结果：**9/9 通过**。

覆盖与断言：

| 用例 | 断言 |
|---|---|
| 完整 usage | 1 次真实请求 → `model_calls` 恰好 1 行；input=12/output=3/total=15，`usageSource=provider`；`projectId/versionId/executionId/directorTaskId/stage/attempt/agentRole` 均正确 |
| 无 usage | 1 次请求 → 1 行，三个 token 字段均 `null`，`usageSource=unknown`；不写 0 |
| 部分 usage | `total_tokens=15` 其它缺失 → `provider_partial`，input/output 为 `null` |
| 429 | 1 行 `status=error`、`errorCode=MODEL_RATE_LIMIT`、`httpStatus=429` |
| 超时 | `config.params.timeoutMs=80`，慢响应 400ms → 1 行 `status=timeout`、`MODEL_TIMEOUT` |
| 取消 | 预中止 signal → 1 行 `status=cancelled`、`TASK_CANCELLED`；不与超时混淆 |
| 空响应 | HTTP 200 + 空 content → 1 行 `status=invalid_output`、`MODEL_RESPONSE_INVALID` |
| 重复遥测 | 同 `callId` 二次导入 → `duplicates=[callId]`、`rejected=[]`、表内仍 1 行 |
| 角色/模型分别统计 | `summary(groupBy=role/model)` 产生独立分组，tokens 只加已知值 |

失败请求、超时、取消、无效输出在聚合中分别计入 `failedCalls/timeoutCalls/cancelledCalls/invalidOutputCalls`；`tokensComplete=false`。

## 3. Studio 端到端测试

命令：

```powershell
& "C:\Program Files\nodejs\node.exe" --test studio/test/observability.e2e.test.mjs
```

结果：**1/1 通过**（约 1.0s）。

场景：

- 两个项目 A/B 并行 `direct`：各自 1 条调用，`projectId`、`modelId`、`providerModelName` 不串。
- 同项目两个创作版本 A/A2：`versionId` 分别为 `planA` / `planA2`。
- A 的 `review`：无 usage → `totalTokens=null`、`usageSource=unknown`；工作台 totals 仍只把已知 120 计入，`tokensComplete=false`。
- 429 失败任务：`jobs.errorCode=MODEL_RATE_LIMIT`，`stages.review.errorCode=MODEL_RATE_LIMIT`，调用记录 attempt=1 `status=error`，`usage_log` 有该阶段失败行（`calls=1`）。
- 同一任务 `retry` 后第二次 review：两条记录并存（attempt 1 error、attempt 2 ok，7 tokens），阶段 `attempt=2`、`calls=2`。
- 迟到遥测（attempt=99）与重复上报：只追加调用，`jobs.status/rev` 不变；重复 `callId` 进 `duplicates`。
- 重启 Studio：`/api/observability/jobs/:id` 仍返回 ≥3 条历史调用（含迟到记录）。
- 汇总：按项目、按模型分组均可读。

## 4. 导演侧真实调用统计

命令与日志：`director-tests.log`（23 个新增测试全部通过）。

- `telemetry.test.ts`：全量/缺失/部分 usage；429/401/超时/网络/上下文/无效 JSON 分类；记录字段完整；同 `callId` 重放不重复；`blocked` 不计入 sent。
- `executorTelemetry.test.ts`：本地 mock OpenAI，真实请求计数：
  - 单次成功 → mock 收到 1 次，`usage.jsonl` 1 行；
  - 无 usage → 1 行 unknown；
  - 429 → 1 行 `model_rate_limited` + `MODEL_RATE_LIMIT`；
  - 超时 → 1 行 `model_timeout` + `MODEL_TIMEOUT`；
  - flaky 重试 → 2 行，`retryOf` 形成链；
  - 取消 → `cancelled`，不是 timeout。

## 5. 未验证 / 限制

- 未对真实收费供应商做压测；真实 token 计费一致性只验证“按供应商原值记录”，不做价格换算。
- 历史 `usage.jsonl` 的旧行没有 `callId`，无法为每次历史调用补出稳定 `callId`；本报告不编造。
- 历史 Studio 任务早于 `state_events`，`model_calls` 为空；标记 `unavailable`，不把“没有记录”解释为“没有调用”。
