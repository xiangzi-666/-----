# 共享后端接入补丁清单

Sprint 2 不覆盖 `studio/public/app.js`、`studio/public/index.html`、`studio/public/style.css`。审片台通过独立 `/review/` 页面和 iframe 挂载器接入；共享后端只做以下最小接入。

## Studio

| 文件 | 改动 | 为什么必须放在共享层 |
| --- | --- | --- |
| `studio/server.mjs` | 实例化 `createReviewDesk`；新增 `/api/review/*` 与 `/review/` 静态路由；`opsToken()` 支持 `STUDIO_OPS_TOKEN_FILE`；`createJob` 在任务落库时固化 `job.rework` 与 `job.voiceParent` | 审片路由、任务创建和 Ops 鉴权都在 server 边界 |
| `studio/projects.mjs` | `normalizeRework()`；`POST /api/plans` 持久化 `rework`；`plan.created` 事件附带返工目标 | 子方案必须作为正式 `plan_versions` 记录存在，不能只存审片模块 |
| `studio/state.mjs` | `planSummary` 增加返工摘要；版本视图增加子方案返工派生项；事件契约增加审片/返工事件 | Studio 状态模型是版本树和任务状态的唯一读模型 |
| `studio/pipeline.mjs` | voice 阶段优先使用 `job.voiceParent ?? job.parent` | 返工子任务要复用父任务已生成的逐句配音，但父任务不能改写 |
| `studio/renderer.mjs` | 端口支持 `STUDIO_RENDER_PORT` | 隔离验收需要避免占用生产 18767 |
| `studio/server.mjs` 的 `createJob` | 返工任务落库时校验父任务同项目，并写入父任务/父成片/父配音身份 | 避免 start 后流水线已进入 voice 再补写导致竞态 |

## Ops W5

| 文件 | 改动 | 为什么必须改 |
| --- | --- | --- |
| `06_n8n调度/orchestrator/workflows.mjs` | 技术门同时接受 `quality.json` 与 `quality-review.json`；以 `verdict.technical_pass` + 非空 blocking 判定 | Studio 现行质量阶段写 `quality-review.json`，旧门只找 `quality.json` 会误杀真实成片 |
| `06_n8n调度/orchestrator/clients.mjs` | `agentAvailable()` 要求 `enabled && ready` | 未绑定模型时 `enabled` 仍可能为 true；必须在 AI 评审阶段显式 skip，而不是 404 打失败 |

这两个 Ops 改动是 worktree 内的接入补丁，不改变 Ops W5 的人工 `confirm.decision` 唯一权威，也不改生产库。

## 未触碰

- `studio/public/app.js`
- `studio/public/index.html`
- `studio/public/style.css`
- 正式生产库 `E:\抖音流水线\.studio-runtime\studio.sqlite`
- 生产 Ops 库 `06_n8n调度\data\ops.sqlite`

## 验证

- `studio/test/review.rework.unit.mjs` 覆盖返工纯函数。
- `studio/test/state.consistency.e2e.mjs` 覆盖严格 job_id、旧 W5 失效、跨项目拒绝、重试隔离。
- 真实《最后一封信》验收见 `03_证据/sprint-02-review/验收报告.md`。
