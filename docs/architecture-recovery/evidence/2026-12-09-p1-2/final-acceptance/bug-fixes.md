# T1-2 最终修复摘要

本轮在 `task/T1-2-state-authority` 上完成 BUG-01～BUG-05 的代码修复、故障注入、正式根切换、Windows 登录自启迁移和正式验收。所有生产结论均来自 2026-12-10 实际运行的接口/数据库/进程，不由旧报告继承。

## BUG-01 人工审核跨任务污染

修复位置：
- `studio/state.mjs`：`normalizeFinal()`、`humanReviewFromOps()`、`reviewView()`。
- `studio/server.mjs`：阶段成片身份、`retryJob()`、成片历史归档。
- `studio/test/state.unit.mjs`、`studio/test/state.consistency.e2e.mjs`。

关键规则：
1. `input.job_id` 是人工终审的强绑定键；有 `job_id` 时不再按 `planId` 退化匹配。
2. 只有 `plan_version_id` 的历史 W5 只作为 `unbound` 历史证据，不批准任何新成片。
3. W5 的 `project_id`/`plan_version_id` 与当前任务不一致时拒绝；W5 声明 sha256 时必须等于当前成片 sha256；审核时间不得早于成片 `capturedAt`/mtime。
4. 成片身份由 `finalArtifact` 的 `path/bytes/mtime/sha256/capturedAt/batch/attempt/executionId` 共同承载；读模型 final artifact 带 sha256。
5. 重试时旧成片复制到 `video/history/<jobId>-batch<n>-<sha12>.mp4`，旧 `review` 进入 `reviewHistory`，旧成片身份进入 `artifactHistory`；`job.batch` 递增，旧人工结论不继承。

测试覆盖：同方案 A/B 两任务仅 A 批准；plan-only 不批准；sha 不一致；审核时间过期；跨项目 W5；同 job 重试后旧 W5 失效且历史保留；技术/艺术/人工冲突和成片缺失阻断发布。

## BUG-02 历史版本发布状态污染

修复位置：
- `studio/businessState.mjs`：`projectStatusView()`、`versionStatusView()`、`effectiveActiveVersionId()`。
- `studio/state.mjs`：项目读模型的 `activeVersionId/latestVersionId/activeVersionSource/activeJobId/activeJobIds/historyAlerts/releasableArtifacts`。
- `studio/projects.mjs`：`GET/POST/PUT /api/projects/:id/active-version`，事务写项目状态与 `project.active_version.changed`。

关键规则：
1. 项目主状态只聚合 active version 的 jobs；显式 `project.activeVersionId` 优先，否则 `versionNo` 最新版本兜底并标 `latest_version_fallback`。
2. 历史版本成功/失败只进入 `historyAlerts`，不能把发布资格传给当前版本。
3. `releasableArtifacts` 精确到 `projectId + versionId + jobId + finalArtifact`，不按方案整体继承。
4. 同版本多任务分别判断；当前失败任务不删除历史成功产物。
5. 新方案创建不会自动抢走已有显式 active version。

测试覆盖：V1 通过/V2 draft、V1 通过/V2 producing、V1 通过/V2 failed、V1 failed/V2 approved、同版本多任务、切回 V1、V2 历史失败告警；项目与版本状态一致。

## BUG-03 状态与事件原子性

修复位置：
- `studio/db.mjs`：`transaction(db, fn)`、`appendEvent()`、`armEventWriteFailure()`。
- `studio/server.mjs`、`studio/projects.mjs`：关键 `store/commitJob + appendEvent` 全部收进短事务。
- `studio/test/state.unit.mjs`、`studio/test/state.consistency.e2e.mjs`。

实现：
1. `BEGIN IMMEDIATE`，嵌套事务加入外层，只允许同步回调，外层统一 `COMMIT/ROLLBACK`；不跨网络、模型或渲染异步任务。
2. 覆盖项目/剧本/方案创建与状态、active-version、任务创建/派发、阶段开始/成功/失败、取消、重试、审片意见、启动恢复、`reapStalled`。
3. 阶段成功时 `recordUsage` 与任务状态/事件同事务提交。
4. 事件 `detail` 超长时写合法 JSON `{truncated,originalChars,preview}`，不产生半截 JSON。
5. `armEventWriteFailure()` 仅在 fake pipeline 或 `STUDIO_TEST_HOOKS=1` 时开放 `/internal/test/fail-next-event`；生产不开放。
6. 外部文件产物不宣称与 SQLite 原子：通过成片 sha256、批次、`artifactHistory` 和恢复对账处理。

测试覆盖：事件写入失败→任务创建/状态/事件全回滚；阶段成功事件失败→无虚假 succeeded；CAS 失败→无事件；截断 JSON 可解析；嵌套事务外层回滚。HTTP 集成使用隔离 SQLite + fake pipeline。

## BUG-04 方案 jobId 关联校验

修复位置：
- `studio/projects.mjs`：`validatePlanJobLink()`、`planConflicts()`、`PUT /api/plans/:id`。
- `studio/test/state.unit.mjs`、`studio/test/state.consistency.e2e.mjs`。

错误码：
`PLAN_JOB_NOT_FOUND`、`PLAN_JOB_UNLINKED`、`PLAN_JOB_PROJECT_MISMATCH`、`PLAN_JOB_VERSION_MISMATCH`、`PLAN_JOB_SCRIPT_MISMATCH`、`PLAN_JOB_DIRECTOR_MISMATCH`。

规则：
1. 任务必须存在；同项目；`input.planVersionId` 与当前方案一致；剧本/导演任务不得冲突。
2. 历史无项目任务不能通过修改 jobId 自动归属。
3. `jobId:null` 清除关联保持兼容。
4. 历史错误关联只在读模型 `planConflicts` 报冲突，不回写。
5. `POST /api/plans` 新方案带非空 `jobId` 现在拒绝，要求先建方案再显式 `PUT` 关联（已记入 API 契约变更）。

测试覆盖：不存在任务（`PLAN_JOB_NOT_FOUND`）、同项目不同版本、跨项目、孤立任务（`PLAN_JOB_UNLINKED`）、导演 ID 冲突、正确关联、清除关联。

## BUG-05 发布门禁与迟到回调

修复位置：
- `studio/businessState.mjs`：`reviewView()` 的 `releaseEligible` 与 blockers。
- `studio/server.mjs`：`stage()` 幂等判定、`retryJob()` 批次切换。
- `studio/test/state.unit.mjs`、`studio/test/state.e2e.mjs`、`studio/test/state.consistency.e2e.mjs`。

发布资格同时要求：
1. 技术评审 pass。
2. 艺术评审非 fail。
3. 人工 `ops.w5.confirm` 且 `bound`。
4. 当前 final 存在且身份一致。

阻断码：`REVIEW_RELEASE_TECH_NOT_PASS`、`REVIEW_RELEASE_ART_FAILED`、`REVIEW_RELEASE_HUMAN_NOT_APPROVED`、`REVIEW_RELEASE_HUMAN_AUTHORITY_NOT_OPS`、`REVIEW_RELEASE_HUMAN_UNBOUND`、`REVIEW_RELEASE_ARTIFACT_MISSING`。人工通过遇技术/艺术失败、成片缺失或身份漂移时为 `needs_review`/`failed`，并报 `JOB_APPROVED_NOT_RELEASABLE` / `REVIEW_HUMAN_APPROVED_NOT_RELEASABLE`。

幂等顺序：先校验 dispatch、`executionId`、任务状态，再判断阶段是否已成功。旧 dispatch/旧 executionId 回调 409 丢弃；重试后新 executionId 重放已完成阶段可 `retry_reuse`，旧 dispatch 仍拒绝；取消后的迟到回调不覆盖取消。

## 运行环境补充修复

`studio/state.mjs` 的 Ops 读取增加回退：Studio 容器跨 Windows bind mount 读取 WAL 模式的 `ops.sqlite` 会报 `disk I/O error`，因此优先只读 SQLite，失败时用本机 Ops `/internal/ops/tasks`（读取 `06_n8n调度/data/ops.token`）获取同一任务摘要；`06_n8n调度/orchestrator/server.mjs` 的摘要只暴露 `job_id/plan_version_id/project_id/director_task_id`，保持严格 W5 绑定。两条路径都不写 Ops 库。该回退已使正式一致性检查的 `ops-readable` 从 warn 变为 pass。

## 正式验收结论

- 生产读模型：6 项目、22 任务、2 个可发布产物；16 succeeded / 5 failed / 1 cancelled，无 queued/running。
- 正式一致性：`ok=false`，57 conflicts，唯一 error 为历史方案 `PLAN_DSL_INVALID`；其余为历史未关联/缺审计字段 warn/info，只读展示，不回写。
- 真实 W5 样本 `55b059ca-...`：`humanEvidence.bound=true`、`releaseEligible=true`，项目 `approved_release`，`releasableArtifacts=1`。
- 正式 11 端口全部健康；8790/8795 无监听；`studio-integ` 与旧 `video-service` 容器 exited。
