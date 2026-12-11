# T1-2 统一读模型 API 契约（v1，供 T1-3/T1-4 冻结）

> Base URL 同 Studio：`http://127.0.0.1:8787`。除 `/api/state/meta` 外，所有 `/api/state/*` 在 `STUDIO_STATE_MODEL=legacy` 时返回 503。旧 `/api/jobs`、`/api/projects` 不变。

## 1. 端点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/state/meta` | schema、权威表、事件契约、ID 语义；legacy 下仍 200，`enabled:false` |
| GET | `/api/state/projects` | 项目摘要列表，含状态、版本数、任务数 |
| GET | `/api/state/projects/:projectId` | 单项目：scripts/versions/jobs/directorTasks/ops/conflicts |
| GET | `/api/state/versions/:planId` | 单版本：version/shots/reviews/reworkRequests/artifacts/directorTask/ops/conflicts |
| GET | `/api/state/jobs/:jobId` | 单任务：refs/state/artifacts/links/history/conflicts |
| GET | `/api/state/reviews?status=pending\|all` | 审片队列；默认只返回人工 `pending` |
| GET | `/api/state/consistency` | 全库一致性报告：counts/checks/conflicts |
| GET | `/api/state/events?jobId=&projectId=&planId=&type=&stage=&limit=` | 追加事件查询，默认 100 条 |

可选查询 `reconcileDirector=1`：对带 `directorTaskId` 的视图强制向 Director HTTP 复核；不传时优先读本地任务目录，目录不可用才 HTTP。Director/Ops 不可用不会让接口失败，只标 `unknown/available:false`。

## 2. 通用响应外壳

```json
{
  "schemaVersion": "state-read-model/1",
  "model": "v1",
  "generatedAt": "2026-12-10T03:00:00.000Z"
}
```

### Job 视图关键字段

- `refs`: `projectId / scriptVersionId / versionId / planId / directorTaskId / project / script`
- `state.job`: 九态业务状态；`state.technicalStatus`: 原始 `jobs.status`；`failureKind`、`resumeFrom`、`projectStatus`
- `state.review`: `techStatus/techAuthority/techDetail`、`artStatus/artAuthority`、`humanStatus/humanAuthority/humanNotes/humanAt`、`overall/blocking/verdict`
- `state.stages[]`: `stage/status/attempt/executionId/started/ended/durationSeconds/errorCode/resultKeys`
- `state.succeededStages[]`、`state.nextStage`
- `artifacts.items[]`: `kind/name/group/path/exists/bytes/mtime`；`artifacts.final`
- `links.directorTask`、`links.opsTasks`、`links.opsStrongCount/opsWeakCount`、`links.execution`
- `history[]`: `state_events` 最近 60 条
- `conflicts[]`: `{code,severity,message,refs}`

### Version / Project 视图关键字段

- Version: `refs`、`version`（`planId/versionId/projectId/versionNo/status/planStatus/parent/children/siblingCount/isLatest`）、`shots[]`（`shotId/index/startFrame/endFrame/durationFrames/durationSeconds/binding='derived-from-dsl'/productionArtifacts=[]`）、`jobs[]`、`reviews[]`、`reworkRequests[]`、`artifacts`、`directorTask`、`ops`、`conflicts`。
- Project: `project`、`state`（`status/alerts/nextAction`）、`scripts[]`、`versions[]`、`jobs[]`、`directorTasks[]`、`ops`、`conflicts`。

## 3. 错误契约

统一 JSON：

```json
{ "error": "人类可读原因", "code": "STATE_CONFLICT", "currentRev": 3, "expectedRev": 2 }
```

- 409 `STATE_CONFLICT`：`rev` 条件更新失败，带 `currentRev`，调用方必须重新读取再提交。
- 409 `ILLEGAL_PLAN_TRANSITION`：方案状态回退/非法迁移。
- 409 幂等冲突：同一导演任务不同 DSL；同一幂等键跨项目；显式 jobId 跨项目。
- 503：读模型 legacy 回退；Ops/Director 不可用时**不**返回 503（读模型降级为 unknown）。
- 404：项目/版本/任务不存在。

## 4. 兼容与回退

- `STUDIO_STATE_MODEL=legacy`：`/api/state/meta` 返回 `enabled:false`；其余 `/api/state/*` 503，提示改用旧接口。旧 `/api/jobs`、`/api/projects` 仍走原逻辑，E2E 已断言。
- 旧任务没有 `rev` 时读模型给 `rev=0`，首次写入增量补齐；旧阶段没有 `attempt` 时返回 `null` 并报 `JOB_STAGE_ATTEMPT_MISSING`，不虚构。
- 历史 `productionId` 不是 jobId 时只报冲突，不作为关联。

## 5. 为 T1-3 冻结的事件契约

表 `state_events`，字段：

`id, at, type, project_id, version_id, plan_id, job_id, execution_id, stage, attempt, status, error_code, actor, detail`

事件类型：`project.created/script.created/plan.created/plan.reused/plan.status.changed/job.created/job.dispatched/job.stage.started/job.stage.succeeded/job.stage.failed/job.stage.reused/job.stage.discarded_late/job.cancelled/job.retry.requested/job.interrupted/review.recorded`。

T1-3 可直接按 `projectId/versionId/planId/jobId/executionId/stage/attempt` 聚合调用、token、耗时和失败阶段；`detail` 为 JSON，上限 20KB。**本轮不实现完整埋点/用量统计**。

## 6. 为 T1-4 冻结的边界

- 模型配置仍由 `studio/models.mjs`、`studio/modelCapability.mjs` 管理；T1-2 不改模型管理。
- 任务通过 `job.config[agentKey]` 保存创建时的模型绑定快照；读模型只读展示，不回写。
- T1-4 可修改 `studio/models.mjs`、`studio/modelCapability.mjs` 与 `studio/server.mjs` 中模型配置路由；`businessState.mjs`/`state.mjs` 的状态字段、ID 语义、错误码不得改。
- 已开始的历史任务不得因模型绑定变更被重算；新任务用新绑定，旧任务保留 `config` 快照。
- 正式工作台（T1-5）只能消费 `/api/state/*`，不得把原型 `localStorage`/Canvas 预演当生产数据源；镜头级产物标记 `productionArtifacts:[]`，P3 前不冻结 DSL/IR/引擎契约。
