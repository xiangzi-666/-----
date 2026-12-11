# Sprint 3 — `plan` 模式接口与业务标识交接（给 AI 2：音频 / 审片 / 返工 / 导出）

> 分支：`integ/sprint-03-mvp` · 日期：2026-12-10

## 1. 创作版本记录（`plan_versions`）新增 `director-plan/1` 形状

工作台正式创作链路已切换为 `director-plan/1`，保留历史 `director-dsl/0.1` 兼容。

```json
{
  "id": "<planVersionId>",
  "projectId": "<projectId>",
  "scriptVersionId": "<scriptVersionId|null>",
  "versionNo": 1,
  "parentId": "<parentPlanVersionId|null>",
  "status": "draft | submitted | approved | revised",
  "planFormat": "director-plan/1",
  "planOrigin": "manual | deterministic | ai | import",
  "source": "manual | deterministic | agent | import",
  "directorRunId": "<runId|null>",
  "directorTaskId": "<taskId|null>",
  "directorInput": { "schema": "director-input/1", "...": "..." },
  "plan": { "title": "...", "shots": [{ "id": "S01", "durationSeconds": 6.5 }] },
  "binding": { "schema": "plan-binding/1", "scene_map": {}, "character_map": {}, "prop_map": {}, "event_map": {}, "camera_map": {}, "transition_map": {} },
  "timeline": { "schema": "director-timeline/1", "fps": 30, "totalFrames": 450, "shots": [{ "shotId": "S01", "startFrame": 0, "endFrame": 195, "durationFrames": 195 }] },
  "validation": { "status": "pass | warning | blocked", "counts": { "info": 0, "warning": 0, "error": 0 } },
  "findings": [],
  "dialogue": { "lines": [], "starts": [], "lineAnchors": [], "voice": "..." },
  "planSha256": "<canonical sha256 of {plan,binding,timeline}>",
  "dsl": null,
  "dslSha256": null,
  "rework": null
}
```

## 2. 已确认方案生产提交（`POST /api/jobs`）

工作台确认方案（`PUT /api/plans/:id` → `approved`）后，提交生产任务不再使用 `mode: 'import'`，而是：

```json
{
  "id": "<jobId>",
  "mode": "plan",
  "projectId": "<projectId>",
  "scriptVersionId": "<scriptVersionId>",
  "planVersionId": "<planVersionId>",
  "outputLayout": "native",
  "script": "第1句\n第2句\n第3句",
  "starts": [0, 6.2, 10.4],
  "lineAnchors": ["S01-move-courier", "S02-interact-letter", "S03"],
  "voice": "请用温和、克制的成年男声，语速偏慢，句间留半拍。"
}
```

- Studio `createJob` 自动校验 `planVersionId` 已确认且归属 `projectId`，将已确认的 `{ plan, binding, timeline, validation, findings, planSha256 }` 冻结写入 `job.input` 并标记 `confirmedPlan: true`。
- `direct` 阶段看到 `confirmedPlan: true` 时，直接核验 `planSha256` 并落盘 `plan.json` / `binding.json` / `timeline.json`，**不会静默重新调用 `/v1/plans` 覆盖用户已确认方案**。
- 业务标识全链路贯通：`projectId` / `scriptVersionId` / `planVersionId` / `directorRunId` / `jobId` / `executionId`。

## 3. 审片与返工对接要点

- 读取镜头列表请兼容 `plan.planFormat === 'director-plan/1'`（优先读 `plan.timeline.shots` + `plan.binding.event_map` + `plan.binding.camera_map`，可使用共享函数 `studio/planSupport.mjs#shotsFromDirectorPlan`）。
- 返工 `POST /api/review/plans/:id/produce` 对 `director-plan/1` 子方案应使用 `mode: 'plan'` + `planVersionId: plan.id`（自动走已确认方案执行路径与 `compile-plan` 1920×1080 渲染），保留 `voiceParentJobId` 复用未改台词配音。
- 作业文件下载白名单已放行 `plan.json`、`binding.json`、`timeline.json`、`director-validation.json`、`director-findings.json`、`export-receipt.json`。
