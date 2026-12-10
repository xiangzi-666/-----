# T1-3 交付摘要与任务状态

## 1. 结论

调用级可观测性、导演预算账本、跨服务关联、n8n 停滞只读诊断与工作台 API 已实现并测试；历史缺口已用只读证据固定。**未合并 main、未部署、未改生产库、未改导演创作策略。**

## 2. 状态矩阵

| 工作项 | 状态 | 证据 |
|---|---|---|
| 现有缺口审查 | 已完成 | `gap-review.md`、`live-diagnostics.json`、`director-historical-case.json` |
| 真实调用级记录（Studio） | 已完成 | `implementation.md`、`call-record-contract.md`、`test-real-calls.md` |
| 导演预算与调用链 | 已完成，待导演/T2-1 复核共享文件 | `test-director-budget.md`、`director-tests.log`、外部提交 `e880c84` |
| 流水线跨服务关联 | 已完成 | `test-pipeline-correlation.md`、`observability.e2e.test.mjs` |
| n8n 空转/停滞诊断 | 已完成（只读） | `test-n8n-diagnostics.md` |
| 工作台可观测性接口 | 已完成，待 T1-2 集成 | `implementation.md` 第 2 节 |
| 自动化与全量回归 | 已完成 | `regression.md`、`stack-test.log`、`state-e2e.log` |
| 外部仓提交 | 已提交，**无法推送（无 remote）** | `director-agent-source.md`、bundle SHA256 |
| 主仓提交/推送 | 见 `final-check.txt` | `base-sha.txt` |
| 公共任务计划状态 | **未改**，交集成负责人 | `tasks.json` 未改 |

## 3. 核心数字

- Studio Node：14 文件 / **115 pass**；Python **6/6**；T1-2 state e2e **14/14**。
- 导演：**64/64 pass**（新增 23）。
- `task-mxfo158a-ba2ba0`：24 次真实调用、**428623 tokens**、270575ms；旧 `task.usage=0`。
- 预算测试：24 次发送、第 25 次拦截；mock 只收到 24 次；25 条记录 = 24 sent + 1 blocked；`totalTokens=2640`。
- 生产只读扫描：22 jobs，`failed=21`、`cancelled=1`；16 个为技术成功但业务 `final_artifact_missing`。
- 旧 `usage_log`：15 行 / 8 jobs，15 行零 token、0 行有 stage/attempt/callIds。

## 4. 证据索引

| 文件 | 内容 |
|---|---|
| `base-sha.txt` | 主仓/外部仓基点、分支、worktree |
| `gap-review.md` | 十项缺口与历史案例 |
| `implementation.md` | 实现说明、权威边界、API |
| `call-record-contract.md` | 调用记录字段、token 语义、幂等 |
| `error-taxonomy.md` | 错误码、旧码映射、判定顺序 |
| `test-real-calls.md` | 真实/受控调用统计测试 |
| `test-director-budget.md` | 24 次预算、并发、续跑、历史对照 |
| `test-pipeline-correlation.md` | 并行项目/版本/attempt/迟到/重启 |
| `test-n8n-diagnostics.md` | 诊断判定与生产只读扫描 |
| `regression.md` | 全量回归命令与结果 |
| `director-agent-source.md` | 外部仓提交、bundle、恢复/回滚 |
| `shared-file-changes.md` | 共享文件申请与集成清单 |
| `rollback.md` | 回滚步骤 |
| `final-check.txt` | 本地/远端 HEAD、tree SHA 最终核对 |

原始日志/JSON：`studio-node-tests.log`、`studio-python-tests.log`、`state-e2e.log`、`stack-test.log`、`director-tests.log`、`tasks-validation.json`、`workflow-export-verify.json`、`live-diagnostics.json`、`director-historical-case.json`。

## 5. 明确未完成 / 待集成

1. `studio/server.mjs` 属 T1-2 共享文件，需 T1-2 负责人复核后合并；本轮未合并 main。
2. 外部 `apiExecutor.ts` 属 T2-1 文件，需 T2-1/导演负责人复核；本轮只做最小埋点，不改创作行为。
3. 导演仓无 remote，代码已提交但**不能 push**；已提供 bundle 与 SHA256，恢复方式见 `director-agent-source.md`。
4. `tasks.json` 的 T1-3 完成状态不由本任务修改，交统一集成负责人。
5. 未开发监控前端；API 已可供 T1-5/工作台消费。
6. 历史任务缺 `state_events`/原始响应，相关明细标记 `unavailable`，未编造。
