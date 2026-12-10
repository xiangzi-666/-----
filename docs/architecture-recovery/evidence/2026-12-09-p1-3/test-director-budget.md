# T1-3 导演预算测试

## 1. 被测对象

- 源码：`E:\AnimationLab\director-agent-t1-3`（外部仓任务 worktree）
- 提交：`e880c849e713598332b6c8988636c44e8e6e3539`
- 模块：`src/core/budget.ts`（`BudgetLedger`）、`src/core/executors/apiExecutor.ts`、`src/review/reviewer.ts`、`src/core/taskManager.ts`
- 构建：`npm run build` 通过（`build_exit=0`）
- 全量：**64/64 通过**，新增 23 个（`budget` 9、`telemetry` 7、`executorTelemetry` 7）

命令：

```powershell
cd E:\AnimationLab\director-agent-t1-3
& "C:\Program Files\nodejs\npm.cmd" run build
$files = Get-ChildItem dist\test -Filter *.test.js | ForEach-Object FullName
& "C:\Program Files\nodejs\node.exe" --test @files
```

日志：`director-tests.log`（含 build、64 项测试与 `test_exit=0`）。

## 2. 预算账本用例

| 用例 | 断言 |
|---|---|
| 24 次发送，第 25 次拦截 | 前 24 次 `ok:true`；第 25 次 `ok:false`、`reason=budget_model_calls_exceeded`；`modelCalls=24/max=24/remaining=0`；`lastCallId=call-24`；`blockedReason` 已记录 |
| 并发预留不超限 | `maxModelCalls=5`，`Promise.all` 同时发起 12 次 → 5 成功、7 拒绝、`snapshot.modelCalls=5` |
| 重试占槽 | `max=3`，连续 3 次成功，第 4 次拒绝；`sentModelCalls=3` |
| 续跑 seed | 已有 4 次、input 100/output 50 的任务，`max=5`：第 5 次允许、第 6 次拒绝；已知 token=150，不重置 |
| 未知 usage 不变 0 | 一次无 usage 的结算：`knownTotalTokens=0`、`tokenUnknownCalls=1`、`tokensComplete=false`、`remainingTokens=null` |
| 仅 total usage | 一次只给 `totalTokens=120` 的结算：`knownTotalTokens=120`、`tokenKnownCalls=1`、`tokensComplete=true`，不再按 input/output 缺失误记 0 |
| 单边 usage | 只给 `inputTokens=70`：`knownTotalTokens=70`、`tokenUnknownCalls=0`、`tokensComplete=false`（明确是下限，不冒充完整） |
| token 超限 | 已有 1000 + 一次 200 → `overBy=200`；下一次 `budget_tokens_exceeded` |
| 时间预算 | 预算耗尽后下一次请求在发送前 `budget_wallclock_exceeded` |

关键：`reserveModelCall()` 是同步的，在 `fetch` 之前调用；并发请求不会一起穿过检查。

## 3. 执行器真实请求用例

`executorTelemetry.test.ts` 使用本地 mock OpenAI，统计 mock 实际收到的 HTTP 请求数与 `usage.jsonl` 行数：

| 用例 | 真实请求 | 记录 | 结论 |
|---|---|---|---|
| 单次成功 | 1 | 1 | 成功 usage 入库 |
| 无 usage | 1 | 1 | unknown，不写 0 |
| 429 | 1 | 1 | `model_rate_limited` + `MODEL_RATE_LIMIT`，可重试 |
| 超时 | 1 | 1 | `model_timeout` + `MODEL_TIMEOUT` |
| flaky 重试 | 2 | 2 | 第二次 `retryOf` 指向第一次，`attemptIndex` 递增 |
| 取消 | 1 | 1 | `cancelled`，不是 timeout |
| **24 次预算** | **24** | **25（24 sent + 1 blocked）** | 第 25 次请求**未离开执行器**；`usage.modelCalls=24`、`blockedModelCalls=1`、`lastCallId=第 24 条`、`totalTokens=2640`（24×110）、`budgetState.blockedReason=budget_model_calls_exceeded`；失败任务仍回填真实 usage |

## 4. 历史案例对照

`task-mxfo158a-ba2ba0`（`director-historical-case.json`）：

- 实际 `usage.jsonl` 24 行，全部 `status=ok`；input 421156 / output 7467 / total 428623；latency 合计 270575ms。
- `task.json` 的 `usage` 全为 0，`failure=budget_model_calls_exceeded`。
- 事件：24 次 `model.call`、29 次 `tool.called`、1 次 `context.compacted`、1 次 `plan.compile_failed`。

改造后同一路径：

- 失败 catch 先 `readUsageTotals(usage.jsonl)` 回填 `task.usage`，再写 `task.budgetState`，最后 `failTask`；
- `getUsage` 返回 `sentCalls=24`、`knownTotalTokens=428623`、`tokensComplete=true`、`lastCallId`；
- 预算拦截会额外留下 `sent:false` 的 blocked 行，**不**计入 24 次。

本轮未重跑历史任务（禁止写生产数据），只验证同一算法在受控用例上的输出；历史原始日志的 24 次数字来自只读取证。

## 5. 未做 / 限制

- 24 只是历史案例的测试配置；生产预算值未改，也不因追踪抬高。
- 未修改导演提示词、创作算法、DSL 设计。
- 未对真实收费模型跑 24 次；使用本地 mock，避免消耗额度。
