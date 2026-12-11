# 配置 → 绑定 → 任务 → 快照 → 真实请求

证据来源：`studio/model-management.e2e.test.mjs`（隔离 studio 子进程 + 受控模型服务器，不调用付费 API）。

## 1. 拓扑

- 供应商 A：`http://127.0.0.1:<stub>/a/v1`，目录模型 `writer-model`（script_writer）、`reviewer-model`（reviewer）。
- 供应商 B：`http://127.0.0.1:<stub>/b/v1`，目录模型 `director-model`（director）。
- studio：随机端口、临时 runtime、`STUDIO_N8N` 指向受控 n8n stub；不触碰 8787 和生产库。
- 模型服务器记录每个请求的路径、`model`、完整 JSON body、system 消息，用于断言“到底打到了谁、带了什么参数”。

## 2. 操作链

1. `POST /api/providers` 创建 A/B；`POST /api/providers/:id/models/sync` 同步目录。
2. `PUT /api/models/:id` 设置角色与参数；`POST /api/models/:id/test` 全量探测。
3. `PUT /api/agent-bindings/director|reviewer|script_writer` 绑定。
4. `GET /api/model-readiness` 确认 director/reviewer ready，script_writer `configured_not_wired`。
5. `POST /api/jobs` 创建 production 任务；任务响应含 `models.director/reviewer` 摘要与 `configSnapshotId`。
6. `POST /internal/stages/direct`、`/internal/stages/review` 模拟 n8n 回调，实际执行 pipeline 的导演/复核阶段。
7. 修改全局模型参数后读取旧任务，确认快照不漂移；创建新任务确认拿到新参数。
8. 制造导演失败，修改参数后 `POST /api/jobs/:id/retry {latest:true}`，确认旧配置进入 `configHistory` 且新请求使用新参数。

## 3. 实际请求断言

| 断言 | 结果 |
| --- | --- |
| 导演请求路径 | `/b/v1/chat/completions` |
| 导演请求模型 | `director-model`（不是 reviewer/writer） |
| 导演请求参数 | `temperature=0.25`、`top_p=0.9`、`max_tokens=4096` |
| 导演 `reasoning_effort` | 未声明支持时不出现 |
| 复核请求路径 | `/a/v1/chat/completions` |
| 复核请求模型 | `reviewer-model` |
| 复核请求参数 | `temperature=0.2`、`max_tokens=1600` |
| 复核认证 | 供应商 A 设置测试密钥，实际请求头为 `Bearer sk-e2e-secret`；任务 JSON 不含明文密钥 |
| 未绑定 reviewer | production 建任务 409，错误明确指向复核/绑定，不静默使用旧 settings |
| 两个角色是否串路由 | 否，路径与模型均不同 |
| 任务快照 | director/reviewer 各自 `configSnapshotId` 不同，且不含 `sealed:`/`apiKey` |
| 旧任务漂移 | 修改全局参数后旧任务 `models.director.params.temperature` 仍为 0.25 |
| 新任务 | 新任务拿到 0.75 |
| `retry latest` | 旧配置 0.75 写入 `configHistory`（director/reviewer 两条），新配置 0.55 生效；重试请求实际发送 0.55、`max_tokens=1024` |
| 普通重试 | 不修改 `job.config`（由代码路径保证；本轮测试重点是 latest） |

## 4. 失败路径

- 无绑定：`resolveAgentConfig` 抛 `MODEL_BINDING_MISSING`，production 建任务 409，不再用旧 settings 静默兜底。
- 能力不足：导演缺 `tools/toolResult` 时绑定 409，错误列出缺口。
- 探测 stale：改模型名后绑定 409，必须重测。
- 供应商/模型停用：绑定状态 `disabled`，production 建任务 409。
- 导演返回非法 JSON：stage 失败，任务进入 failed，错误保留；不会把坏 DSL 写进成功产物。

## 5. 未覆盖

- 真实 n8n 调度链路（本轮用 `/internal/stages/*` 直接模拟回调；n8n 导出完整性另行校验）。
- 真实 Godot/视频服务（e2e 只跑到 direct/review，compile 之前即停止）。
- 生产 8787（未重启，未在生产上创建任务）。
