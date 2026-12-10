# T1-3 现有可观测性缺口审查

审查对象：统一基点 `f02b980` 的 Studio 与外部导演仓 `c425499`；证据来自源码与生产库只读副本。

## 1. 十项缺口结论

| # | 问题 | 结论 | 源码/证据 |
|---|---|---|---|
| 1 | 只能统计总调用次数，无法查看单次调用 | **存在**。旧 `usage_log` 只有 `calls` 计数，无 `callId/stage/attempt`；15 行历史全部 `calls=1`，0 行有 `stage/attempt/callIds` | `studio/models.mjs:recordUsage`、`live-diagnostics.json` |
| 2 | 模型异常是否记为真实错误 | **部分存在**。阶段失败会写 `error`，但导演失败路径不回填 usage；历史 `jobs.errorCode` 为 `null`，无法区分超时/429/网络 | `server.mjs` 旧失败分支、`c9a1289f`/`05a46270` 取证 |
| 3 | 一个阶段被误计为一次模型调用 | **存在**。成功路径手工 `calls:1`；import/pilot 未调模型的任务也记 `calls:1` | 旧 `server.mjs` 阶段 usage 组装 |
| 4 | token 缺失被记为 0 | **存在**。旧 `recordUsage` 缺省 0；历史 15/15 行 `totalTokens=0`，包括实际有 428623 token 的导演任务 | `studio/models.mjs`、`director-historical-case.json` |
| 5 | 无法关联 project/version/job/directorTask | **存在**。有 `projectId/jobId`，但无 `version/plan/directorTask/execution`；导演任务只能靠任务目录猜 | 旧 `usage_log` schema |
| 6 | n8n 重试造成重复统计 | **存在风险**。阶段 `attempt` 未进 usage，重试只能覆盖同一 job 汇总 | 旧 `server.mjs` |
| 7 | 超时/429/网络/解析失败不可区分 | **存在**。`chat` 只取 `total_tokens`，错误统一抛文本；无错误分类 | 旧 `studio/pipeline.mjs:chat` |
| 8 | 预算耗尽无法还原创作过程 | **存在**。`task-mxfo158a` 24 次真实调用、428623 tokens，但 `task.usage` 全 0；只留下 `budget_model_calls_exceeded` | `director-historical-case.json` |
| 9 | 工作流持续执行但业务无进展 | **无法判断**。无最后进展时间/执行号/阶段等待原因的聚合诊断 | 旧 state 读模型 |
| 10 | 失败阶段无法定位、错误被覆盖 | **部分存在**。阶段失败可看到名称，但重试覆盖、错误码缺失、遥测写失败可能盖住业务错误 | 旧 `server.mjs` catch |

## 2. 历史案例

### `task-mxfo158a-ba2ba0`（导演预算耗尽）

- `task.json`：`state=failed`、`failure=budget_model_calls_exceeded`、`usage` 全 0。
- `usage.jsonl`：**24 行，全部 `status=ok`**；input 421156 / output 7467 / total 428623；latency 合计 270575ms。
- 事件：24 次 `model.call`、29 次 `tool.called`、1 次 `context.compacted`、1 次 `plan.compile_failed`。
- 结论：真实调用发生了 24 次，但任务记录说 0 token；预算耗尽前最后一次实际调用可从 usage 第 24 行定位。属于“失败路径未回填 usage”，不是“没有调用”。

### Studio 两个 direct 失败任务

- `c9a1289f-1b91-44a9-baff-f07cebb3fb6c`、`05a46270-1e71-4937-ad81-bbf13bfd2312`：direct 失败“导演没有返回有效 DSL”，历史 `errorCode=null`、无 attempt/模型/token 记录。
- 任务目录仅 `asset-index.json`，原始模型响应 **unavailable**；因此不给出“调用了几次/多少 token”的结论。

### W4 已调度但 direct 未返回有效 DSL

- 与上两类同源：调度成功、业务 direct 失败；旧记录无法区分“模型未返回”“返回了无效 DSL”“请求超时”。
- 本轮通过 `DIRECTOR_DSL_INVALID` / `MODEL_RESPONSE_INVALID` / `MODEL_TIMEOUT` 区分，并对无效输出标记当次调用。

## 3. 历史数据可用性

- 生产 Studio 库 22 jobs；`state_events` 历史为空 → 无法还原历史 attempt/execution 时间线。
- `usage_log` 15 行 / 8 jobs，全部零 token、无 stage/attempt/callIds。
- 导演历史 usage 可用（`usage.jsonl`），但无 `callId`；本轮不补造历史 callId。
- 明确标记：历史原始响应、历史每次调用耗时明细为 `unavailable`。

## 4. 对应修复

见 `implementation.md` 与 `call-record-contract.md`：调用级表、token 未知语义、错误分类、预算账本、阶段 attempt、诊断、工作台 API。历史行不迁移、不回填，避免伪造。
