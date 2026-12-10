# 审片台（Sprint 2）

人工审片、技术评审镜像、时间点批注、镜头级返工、父子版本与人工手动导出的业务模块。它不新建第二套审核数据库，也不接管 AI 3 的公共前端。

## 权威边界

| 数据 | 权威 | 本模块的行为 |
| --- | --- | --- |
| 项目 / 剧本 / 方案 / 版本 / 任务 / 阶段 / 技术评审 | `studio.sqlite` | 只读或经现有 `projectApi`、`state`、`commitJob` 写入 |
| 人工终审结论 | Ops W5 `confirm.decision` | 通过 `ops.mjs` 创建/复用 W5，并只在确认落库后镜像到 `job.review` |
| 成片身份 | `video/videos/<jobId>.mp4` 实时 SHA256 | 批注、决定、返工依据、导出都绑定该 SHA |
| 版本关系 | `plan_versions.parentId` | 返工只新增子版本，父方案/父成片不改写 |
| 镜头 | `plan_versions.dsl.timeline` | 由 DSL 派生，不单独维护镜头表 |
| 审片批注与决定索引 | `jobs.reviewDesk` + `state_events` | 是审片读模型，不作为人工结论第二写入点 |

关键约束：

1. 人工通过必须同时满足：技术 `pass`、艺术非 `fail`、当前成片 SHA 与批注/审核批次一致、无未解决 blocker（或显式确认）。
2. 新批次不能继承旧人工结论。`job.batch`、`artifact.sha256`、`artifact_sha256`、Ops `input.artifact_sha256` 任一不一致即拒绝导出。
3. 艺术评审未执行时显示 `blocked / 未执行`，绝不显示为“通过”。
4. 发布门禁只允许人工手动导出，不自动发布；导出文件复制后再次核对审核 SHA。
5. 引擎当前只支持整片编译/渲染。返工报告明确写 `fullRender: true`，不宣称单镜头文件级复用；未受影响镜头只保证内容哈希不变。

## 目录

- `reworkPlan.mjs`：纯函数镜头级返工。支持 `durationFrames`、`move`、`pacing`、`camera`、`propState`，拒绝未知字段、越界事件/走位/相机和不连续时间轴。
- `ops.mjs`：Ops W5 适配器。兼容 Ops 真实列式 `tasks` schema；任务摘要同时接受 `task_id` 与 `id`；只有 `enabled && ready` 的模型绑定才可参与 W5 AI 评审。
- `index.mjs`：`createReviewDesk({ db, runtime, project, state, readJob, commitJob, startJob, projectApi })`，实现队列、审片台读模型、批注、决定、返工、生产、对比、导出。
- `studio/public/review/`：独立审片 UI（`index.html` / `review.css` / `review.js`）与 iframe 挂载器 `mount.js`。
- `studio/test/review.rework.unit.mjs`：返工纯函数单测。
- `studio/test/last-letter-fixture.mjs`：从《最后一封信》真实 `plan.json` + `binding.json` 构造可编译 DSL。

## HTTP 接口

所有写接口需要 Studio 现有的 `x-studio-request: 1` 本机请求头；内部 runner 阶段接口使用 `x-studio-key`，不属于审片台。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/review/meta` | 能力与权威说明 |
| GET | `/api/review/queue?projectId=&limit=` | 待审/已审队列；只返回有真实 final 的任务 |
| GET | `/api/review/jobs/:id` | 审片台读模型：技术四态、艺术、人工、发布门禁、镜头、批注、决定、版本树、Ops 任务 |
| POST | `/api/review/jobs/:id/annotations` | 时间点或镜头批注，绑定 final SHA + batch |
| POST | `/api/review/jobs/:id/annotations/:aid/resolve` | 标记批注已解决 |
| POST | `/api/review/jobs/:id/decision` | `approved` / `rejected`；通过会创建/复用并确认 Ops W5 |
| POST | `/api/review/jobs/:id/rework` | 人工结构化返工或导演 revise（`mode=director/auto`） |
| POST | `/api/review/jobs/:id/export` | 审核后手动导出，写回执 |
| GET | `/api/review/versions/:id/compare` | 父子版本镜头级对比 |
| POST | `/api/review/plans/:id/produce` | 已确认子方案开始返工生产 |
| POST | `/api/review/director/import` | 导入导演子任务为子方案 |
| GET | `/api/review/exports/:id/file` | 下载导出文件 |

## 返工输入

```json
{
  "shotId": "S02",
  "changes": { "durationFrames": 140 },
  "instruction": "第二镜头多停 13 帧",
  "author": "human.reviewer"
}
```

```json
{
  "shotId": "S01",
  "changes": { "move": { "eventId": "S01-move-courier", "to": { "x": 170, "y": 139 } } },
  "instruction": "邮差落点右移，靠近等待者"
}
```

相机只支持 `fixed / pan / follow / close_up`；`close_up` 的 `zoom` 必须在 `(0,8]`。缩短镜头若会使事件越界，直接拒绝，不生成半截方案。加长镜头时，原本覆盖到镜头末尾的最后一根相机 cue 会同步加长，避免末尾出现无相机定义的定格。

同 `parentPlanId + shotId + changes + instruction` 的请求会复用已有子版本，不重复创建。

## 已知边界 / 后续

- 艺术评审：本地无视觉模型，统一 `blocked`；`AI 艺术评审未执行` 与 `技术通过`、`人工认可`、`发布资格` 分开展示。多模态适配入口保留，但本轮不伪造评分。
- 渲染：当前只做整片重渲，尚未做单镜头缓存；报告与界面均明确说明。后续优化不得改变本轮的父子版本和审核身份约束。
- Ops 改动：worktree 中 W5 技术门兼容 `quality.json` / `quality-review.json`，并要求 `technical_pass`；AI 评审要求绑定 `ready`。这是接入真实 Studio 质量阶段所需的最小修正。
- 历史审核：只按时间推断的旧审核保留为历史证据，不作为新批次批准依据。

## 测试

```powershell
cd studio
node --test test/*.test.mjs test/review.rework.unit.mjs test/state.unit.mjs
```

端到端验收证据见 `03_证据/sprint-02-review/`。
