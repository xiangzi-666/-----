# T1-2 统一状态语义与迁移

> 状态不是单个 `status` 字段：项目、版本、方案、任务、阶段、评审、发布各自独立。实现位置 `studio/businessState.mjs`（纯函数，无 I/O）。

## 1. 七类状态

| 维度 | 取值 | 权威 |
|---|---|---|
| 项目 | `empty/scripted/directing/plan_review/approved/producing/needs_review/approved_release/attention/archived` | `projects` + 派生 |
| 创作版本 | `script/directing/plan_review/approved/producing/needs_review/approved_release/rework/partial/cancelled/rejected` | `plan_versions.status` + 任务派生 |
| 导演方案 | `draft/submitted/approved/revised` | `plan_versions.status` |
| 任务 | `queued/running/needs_review/done/approved/failed/partial/cancelled/rejected` | `jobs.status` + 评审/产物派生 |
| 阶段 | `pending/running/succeeded/failed/skipped/cancelled/interrupted` | `jobs.stages` |
| 技术评审 | `pending/pass/fail` | `job.review` / `quality.json` / `review-l1.json` |
| 艺术评审 | `blocked/pending/pass/fail` | `job.review.semantic` / 评审能力 |
| 人工评审 | `pending/approved/rejected` | Ops W5 `confirm.decision` 优先 |
| 发布 | `approved_release`（版本/项目派生） | 人工通过后的版本状态 |

## 2. 方案状态迁移

```
draft      -> submitted | approved | revised
submitted  -> approved | revised
approved   -> revised
revised    -> submitted | approved
```

- 同状态写入视为合法（幂等更新）。
- `approved -> draft/submitted` 被 `assertPlanTransition` 拒绝，返回 409 `ILLEGAL_PLAN_TRANSITION`；防止已确认方案被静默降级。
- 返工必须创建新版本（新 `planId`，`parentId` 指向父版本），不能覆盖已保存方案；同一 `(projectId, directorTaskId)` 提交不同 DSL 返回 409。

## 3. 任务状态派生（优先级从高到低）

1. `jobs.status=cancelled` → 业务 `cancelled`；若已有成功阶段，附 `JOB_PARTIAL_AFTER_CANCEL` 提示，产物保留。
2. `queued` → `queued`；`running` → `running`。
3. `interrupted` → 有成功阶段 `partial`，否则 `failed`。
4. `failed` → 有成功阶段 `partial`，否则 `failed`（`failureKind=stage_failed`）。
5. `succeeded`：
   - 应有成片但 `final.mp4` 不存在 → `failed`（`final_artifact_missing`）；
   - 技术评审 `fail` → `failed`（`technical_review_failed`），技术成功不能掩盖评审失败；
   - 人工 `approved` → `approved`；
   - 人工 `rejected` → `rejected`；
   - 有任何评审记录但人工未决 → `needs_review`；
   - 无任何评审记录 → `done` + `JOB_REVIEW_MISSING` 冲突。
6. 技术通过、艺术 `fail` 且尚未人工通过 → `failed`（`art_review_failed`）。
7. 未知 `jobs.status` → `failed` + `JOB_STATUS_UNKNOWN`。

**关键口径**：`jobs.status=succeeded` 只是执行器的技术状态，不等于业务通过；`done` 也不等于 `approved`。

## 4. 版本状态派生

- `plan_versions.status=revised` → `rework`；`approved` 且无任务 → `approved`；其他（draft/submitted）→ `plan_review`。
- `approved` 且有关联任务时，按任务业务状态聚合：有 `queued/running` → `producing`；有 `needs_review/done` → `needs_review`；有 `approved` → `approved_release`；有 `rejected` → `rejected`；有 `cancelled` → `cancelled`；有 `failed/partial` → `partial`。
- 父子版本不合并状态：父版本保持自身状态，子版本独立计算；`PLAN_PARENT_MISSING` / `PLAN_VERSION_PARENT_GAP` 显式报冲突。

## 5. 项目状态派生

- `archived` 优先 → `archived`。
- 无剧本 → `empty`；有剧本无方案且导演任务运行中 → `directing`，否则 `scripted`。
- 有方案后，按任务：`queued/running` → `producing`；`needs_review` → `needs_review`；`approved` → `approved_release`；有失败/部分/驳回/取消 → `attention`（同时保留 `alerts`，不让告警覆盖生产状态）。
- 无任务时按最新方案：`approved` → `approved`；`revised` → `plan_review`；其他 → `plan_review`。

## 6. 十二个必须表达的场景

| # | 场景 | 表达 |
|---|---|---|
| 1 | 项目存在，未生成剧本 | 项目 `empty`，`nextAction=create_script` |
| 2 | 剧本完成，导演创作中 | 项目 `directing`（Director 任务 running/queued/awaiting_review） |
| 3 | 导演失败，项目/剧本仍可用 | 项目保持 `scripted`/`directing` 可重试；不把项目标成 failed |
| 4 | 导演方案待确认 | 版本 `plan_review`，`nextAction=confirm_plan` |
| 5 | 方案已确认，生产未开始 | 版本 `approved`，`nextAction=start_production` |
| 6 | 画面已生成，配音失败 | 任务 `partial`/`failed`（看成功阶段），保留已生成产物 |
| 7 | 生产失败，已有产物保留 | 任务 `partial`；`succeededStages` 与 artifact 列表可追溯 |
| 8 | 技术通过，艺术未执行 | 技术 `pass`，艺术 `blocked`，人工 `pending`，任务 `needs_review` |
| 9 | 技术+艺术完成，等人工 | 任务 `needs_review`，审片队列可见 |
| 10 | 返工产生新版本，父版本仍在 | 新 `planId` + `parentId`，父版本不改写；版本 `rework` |
| 11 | 任务取消/重试/恢复 | 取消保留成功阶段；重试 `attempt+1`、`statusHistory` + 事件；重启 `interrupted` |
| 12 | 旧任务失败，新版本成功 | 旧任务保留 `failed/partial`；新任务/新版本独立，不覆盖历史 |

## 7. 阶段与恢复

- 阶段顺序 `direct → review → compile → render → voice → compose → quality`；`firstUnfinishedStage()` 给出恢复点。
- 同一阶段重复完成：若同 `executionId` 且已成功 → `reused:true`，`attempt` 不增加。
- 同一任务重试：旧阶段记录进 `attempts[]`，新执行为 `attempt+1`；`statusHistory` 与 `state_events` 双历史。
- 取消后的迟到回调：直接 409 丢弃，并写 `job.stage.discarded_late`；不产生 succeeded。
- 服务重启：启动时把 `queued/running` 标 `interrupted`（`SERVICE_RESTART`）；读入口 `reapStalled()` 对超时任务用 CAS 标 `interrupted`（`STALE_EXECUTION`），不在 `loadJob()` 里裸写。
