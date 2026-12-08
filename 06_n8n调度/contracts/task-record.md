# 统一任务记录契约（Task Record v1）

适用范围：W0–W8 全部工作流、三种生产模式（手动 / 定时策划 / 定时自动制作）、手动与定时触发、事件链（W5→W6、W8→W6、W2→W4）。

## 字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `task_id` | uuid | 任务唯一编号 |
| `project_id` | uuid/null | 关联 studio 项目；W0 `create_project` 成功后自动带上 |
| `workflow_id` | `W0`…`W8` | 所属工作流 |
| `trigger_type` | `manual`/`schedule`/`event` | 触发方式；`event` 用于上游工作流的链式创建 |
| `schedule_id` | uuid/null | 定时触发时对应的计划 |
| `status` | 见状态机 | 任务级状态 |
| `current_stage` | string/null | 当前阶段；完成时为 null |
| `started_at` / `finished_at` | ISO-8601 | 首次开始 / 结束时间 |
| `retry_count` | int | 重试与「从指定阶段启动」次数 |
| `error_code` | string/null | 机器可读原因：`AUTH_REQUIRED`、`UNSUPPORTED_CAPABILITY`、`MODEL_NOT_CONFIGURED`(阶段级)、`STAGE_ERROR`、`PRECONDITION`、`HUMAN_REJECTED`、`USER_CANCELLED`、`ORCHESTRATOR_RESTART` 等 |
| `artifact_refs` | array | `{stage, name, path, bytes, sha256, at}`，用于证据与恢复核对 |
| `parent_task_id` | uuid/null | 链式任务来源（W2→W4、W5→W6、W8→W6） |
| `confirm` | object | 门禁记录：`stage/prompt/requested_at/decision/by/notes/decided_at` |
| `warnings` | array | 非阻断提示，如 `AUTH_NOT_REQUIRED` |
| `input` | object | 触发输入快照（关键词、时间范围、数量、DSL、job_id 等） |
| `stages` | object | 每阶段 `status/code/message/started/ended/data/artifacts` |

## 状态机

```
queued ──claim/run──> running ──┬─> succeeded
                               ├─> failed            （阶段异常，可 retry）
                               ├─> blocked           （外部条件阻断，解除后 retry）
                               ├─> waiting_approval  （人工门禁）
                               └─> interrupted       （适配器/容器重启，已完成阶段保留）
waiting_approval ──confirm(approve)──> queued/succeeded
任何未结束状态 ──cancel──> cancelled
```

阶段级状态：`pending / running / succeeded / skipped / gate / failed / blocked / interrupted`。

## 幂等

- 键：请求显式 `idempotency_key`，否则 `sha256(workflow_id + schedule_id + 时间窗 + project_id + input)`；`tasks.idempotency_key` 唯一索引。
- 计划触发的时间窗取「计划到期分钟」，同一计划同一分钟重复 claim 只产生一个任务。
- 链式副作用的幂等键：W2 审批 `W2->W4:<W2 task_id>`、W8 移交 `W8-handoff:<W8 task_id>`。
- 采集去重：`collected_items.item_key`（item_id + 文案 sha256）唯一，历史出现过即判重。
- 无新增素材时 W0 `create_project` 记 `skipped / NO_NEW_MATERIAL`，不创建项目，避免重复生产。

## 恢复

1. 进程启动即 `reconcile()`：`running/pending` 阶段置 `interrupted`，已完成阶段与产物原样保留；`waiting_approval` 门禁保持等待，不算中断。
2. `retry` 只把非成功阶段置 `pending`，`succeeded/skipped` 一律不重跑。
3. `resume-all` 续跑前按 `artifact_refs.sha256` 与文件实存核对，缺失或哈希不符时只重置该阶段。

## 时区

全部定时计算与展示使用 `Asia/Shanghai`；数据库存 UTC ISO 字符串，`next_run_at` 按东八区 generation。
