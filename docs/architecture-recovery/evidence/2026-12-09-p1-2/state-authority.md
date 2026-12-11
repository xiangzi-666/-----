# T1-2 业务状态权威与实体映射

> 结论：Studio SQLite 是项目、剧本、创作版本（方案）、任务、阶段、技术评审和产物索引的唯一权威；Ops 只读提供工作流执行记录与人工终审结论；Director 只读提供创作过程状态；文件系统只证明产物存在，不证明通过。代码位置：`studio/db.mjs`、`studio/projects.mjs`、`studio/server.mjs`、`studio/businessState.mjs`、`studio/state.mjs`。

## 1. 实体与现有存储的映射

| 业务实体 | 实际承载 | 权威/写入方 | 说明 |
|---|---|---|---|
| Project | `projects` 表 | Studio `projects.mjs`，`POST/PUT /api/projects` | 现有表，未新建 |
| Script | `script_versions` 表 | Studio，`POST /api/projects/:id/scripts` | 版本号与 `parentId` 保留 |
| Creative Version | `plan_versions` 表 | Studio，`POST/PUT /api/plans` | **`versionId === planId`**，不引入第二套版本表 |
| Director Plan | `plan_versions.dsl` | Director 生成，Studio 保存 | Director 任务只作创作过程观察源；导入后 DSL 以 Studio 记录为准 |
| Shot | 从 `plan_versions.dsl.timeline` 只读派生 | Studio 读模型 `shotView()` | 当前无镜头表；镜头级产物标 `P3 未实现`，不伪造 |
| Job | `jobs` 表 | Studio，`POST /api/jobs` | `input.planVersionId` 才是任务→版本关联；`productionId` 不是 jobId |
| Stage Execution | `jobs.stages` + `state_events` | Studio 内部阶段回调 | 阶段含 `attempt` / `attempts[]`；事件表为 T1-3 契约预留 |
| Artifact | `.studio-runtime/jobs/<jobId>/...` 文件 | 生产执行器写入；读模型只 `stat` | 文件存在不等于评审通过 |
| Review | `jobs.review`、`quality.json`、`review-l1.json`、`review-human.json`、Ops W5 `confirm.decision` | 技术：Studio 质量阶段；人工：**Ops W5 唯一写入点** | 多源冲突显式诊断，不静默覆盖 |
| Rework Request | 方案 `parentId` + Director task `rework` + Ops 评审备注 | Studio 新版本 / Director / Ops | 当前没有独立返工表；不伪造镜头级返工上下文（P3） |

现有表已经能承载业务语义，本轮没有为“架构整齐”新增十张表；唯一新增的持久化结构是 `state_events`（追加事件）和四张主表的 `rev` 增量列。

## 2. 每类数据的权威、写入入口与读取方式

| 数据 | 唯一权威 | 合法写入入口 | 其他服务读取 | 冲突/恢复 |
|---|---|---|---|---|
| 项目/剧本/方案 | Studio SQLite | `studio/projects.mjs`：`POST/PUT /api/projects`、`/api/plans`；方案状态必须过 `assertPlanTransition` | `/api/state/projects`、`/api/state/versions/:planId`；旧 `/api/projects` | `rev` CAS；非法迁移 409 `ILLEGAL_PLAN_TRANSITION`；重复导演任务 409 |
| 任务/阶段 | Studio SQLite | `POST /api/jobs`、`/internal/stages/:stage`、`/api/jobs/:id/retry|cancel` | `/api/state/jobs/:jobId`；旧 `/api/jobs/:id` | 任务 `rev` CAS；阶段 `attempt`；迟到回调丢弃 |
| 技术评审 | Studio `job.review`（质量阶段） | 质量阶段回调写 `job.review`；文件 `quality.json` 只作证据 | `reviewView()` 按 `studio.job.review > quality.json > review-l1.json` 读取 | 与文件结论不一致 → `REVIEW_TECH_DIVERGENCE` |
| 艺术评审 | Studio `job.review.semantic` | 评审能力可用时写入；无视觉能力显式 `blocked` | `reviewView()`；`artAuthority` 标明来源 | 不把“未执行”写成“通过” |
| 人工终审 | **Ops W5 `confirm.decision`** | `POST /api/ops/tasks/:id/confirm`（现有实现只写 Ops） | 读模型按强 ID 关联 W5，映射 `approved/rejected` | Studio 未镜像 → `REVIEW_HUMAN_NOT_MIRRORED`；两边不一致 → `REVIEW_HUMAN_DIVERGENCE` |
| 工作流执行记录 | Ops SQLite | Ops 自己写；Studio 不写 | `readOps()` 只读打开 `ops.sqlite` | Ops 不可用标 `available:false`，不伪造 |
| 导演创作过程 | Director task | Director 自己写；Studio 不写 | 读模型按 `directorTaskId` 只读查询，可选 HTTP `/api/director/tasks/:id` | 不可用标 `not_checked/unknown` |
| 产物 | 文件系统 | 生产执行器写；Studio 不复制文件 | `artifactsFor()` 只读 `stat` | 成片缺失 → `JOB_FINAL_ARTIFACT_MISSING`，任务判 `failed` |
| 业务事件 | Studio `state_events` | `appendEvent()` 追加，不更新/删除 | `/api/state/events`、`jobView.history` | 只追加，天然保留历史 |

## 3. ID 语义（禁止混用）

- `projectId`：项目 ID，必须是 `projects.id`，且任务/方案/剧本必须同项目。
- `scriptVersionId`：剧本版本 ID，必须是 `script_versions.id`。
- `planId` / `versionId`：方案版本 ID，必须是 `plan_versions.id`；读模型里二者恒等。
- `jobId`：Studio 任务 ID，必须是 `jobs.id`。
- `directorTaskId`：Director 任务 ID，不是 jobId；同一项目内 `(projectId, directorTaskId)` 唯一。
- `productionId`：**导演侧生产工作区 ID（历史字段）**，不是 jobId，也不作为任务关联键；读模型对“不是 jobId”的值显式报 `PLAN_PRODUCTION_ID_NOT_JOB`。
- `executionId`：n8n 执行 ID，只作执行追踪，不参与业务关联。

真实反例（生产库，只读）：方案 `eb514e4a-dc33-461e-b04c-350a1343bf72` 的 `productionId=qa-independent-20261208`，不是任何 Studio jobId；读模型输出 `PLAN_PRODUCTION_ID_NOT_JOB` 与 `PLAN_VERSION_PARENT_GAP`，不把它挂到任务。

## 4. 读取优先级与冲突诊断

- 技术：`job.review.technical_pass` > `quality.json` > `review-l1.json` > `pending`。
- 艺术：`job.review.semantic` > 评审能力判断（无视觉能力 = `blocked`）> `pending`。
- 人工：Ops W5 `confirm.decision` > `job.review.humanStatus` > `review-human.json.decision` > `pending`。
- 关联：强 ID 优先（`job_id` / `plan_version_id` / `director_task_id`）；弱关联（仅 `projectId`）只进入 `weak` 列表，绝不自动挂接。
- 冲突代码：`JOB_PROJECT_UNLINKED`、`JOB_PLAN_UNKNOWN`、`JOB_PLAN_PROJECT_MISMATCH`、`JOB_DIRECTOR_TASK_MISMATCH`、`PLAN_PRODUCTION_ID_NOT_JOB`、`REVIEW_TECH_DIVERGENCE`、`REVIEW_HUMAN_DIVERGENCE`、`JOB_FINAL_ARTIFACT_MISSING` 等，完整列表见 `state.mjs` / `businessState.mjs`。

## 5. 为什么不是双权威

- Ops 不保存作品最终业务状态；它只保存工作流任务与 W5 人工门。读模型从不把 Ops `succeeded` 直接当成作品 `approved`。
- Director 不保存作品最终状态；它的任务状态是过程观察值，方案导入 Studio 后以 `plan_versions` 为准。
- n8n 只提供执行记录；`executionId` 不参与业务关联。
- 文件系统只提供产物存在性；通过与否必须由技术/人工评审记录决定。
- 这套划分有真实源码依据：`readOps()` 只读打开 Ops；`humanReviewFromOps()` 只读 W5；`directorLink()` 只读 Director；`artifactsFor()` 只 `stat` 文件；所有写入都经过 `saveVersioned()` / `appendEvent()`。
