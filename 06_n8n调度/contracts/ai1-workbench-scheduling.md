# AI-1 工作台调度操作需求（AI-3 提供给前端/UI 的接口说明）

- 提供方：AI-3 调度适配器（`http://127.0.0.1:8788`）
- 使用方：AI-1 工作台（Studio V1 前端）。工作台**不进入 n8n 编辑器**，只调用下列 ops 接口。
- 鉴权：工作台与 ops 同机，仍需带 `x-ops-key`。禁止把密钥写进前端静态资源；建议由本地伴生服务（studio server）代理并注入请求头。

## 三种生产模式对工作台的操作映射

| 模式 | 工作台入口 | 调用 |
| --- | --- | --- |
| A 手动创作 | 「新建作品」输入主题或剧本 → 启动 W1/W2 | `POST /internal/ops/tasks {workflow_id:"W1"|"W2", trigger_type:"manual", input:{...}}`，随后 `POST /internal/ops/tasks/:id/run` |
| B 定时策划 | 「策划计划」配置关键词/时间范围/数量/内容类型 | `POST /internal/ops/schedules {workflow_id:"W0", cron, input}`；到点由 n8n 触发 W0，产出候选项目，工作台展示待确认选题 |
| C 定时自动制作 | 同 B + 授权自动制作 | W0 产出项目后由人工或策略启动 W1→W2→W4；默认在 W5 `human_gate` 暂停。跳过确认必须由用户在设置页显式勾选，并写审计字段 |

## 必需页面能力（最小集）

1. **任务列表/看板**：`GET /internal/ops/tasks?workflow_id=&status=`；按 `workflow_id + status + current_stage` 分组；显示 `error_code`、`warnings`、`retry_count`。
2. **任务详情**：`GET /internal/ops/tasks/:id`（含 `stages`、`artifact_refs`、`events`）；产物可直接读 `artifact_refs[].path`。
3. **审批操作**：「通过 / 驳回 + 意见」→ `POST /internal/ops/tasks/:id/confirm {approve,by,notes}`。W2 通过会置方案 `approved` 并**自动创建 W4 生产任务**；W5 通过会归档意见；W7 通过只做预检与记录（CLI 无投稿能力）。
4. **重试/续跑**：`POST /internal/ops/tasks/:id/retry`；只重跑未成功阶段，成功后由恢复流程 `resume-all` 续跑。
5. **取消**：`POST /internal/ops/tasks/:id/cancel`。
6. **从指定阶段启动**：`POST /internal/ops/tasks/:id/run {from_stage:"render"}`（W4 支持从渲染/配音/合成等阶段重跑）。
7. **计划管理**：`GET/POST /internal/ops/schedules`、`PATCH /internal/ops/schedules/:id`、`POST .../pause|resume|run`、`DELETE`；列表需显示 `cron`、`next_run_at`（东八区）、`last_run_at`。
8. **总览**：`GET /internal/ops/overview` 供首页统计卡片。
9. **健康**：`GET /health`（无需密钥）用于顶部状态灯：studio / renderer / douyin-service 三个依赖的连通状态。

## 状态文案约定（前端不要自造状态）

- `waiting_approval` → 「待人工确认」，必须显示 `confirm.prompt` 与 `confirm.stage`。
- `blocked` → 「外部条件阻断」，显示 `error_code`（如 `AUTH_REQUIRED` / `UNSUPPORTED_CAPABILITY`），按钮只提供「重试」和「查看原因」，不显示「继续」。
- `interrupted` → 「服务重启中断」，显示「从断点继续」。
- 阶段 `skipped` → 灰显并展示 `code`（如 `MODEL_NOT_CONFIGURED`、`NO_NEW_MATERIAL`），不得显示为成功执行。

## 不提供的操作

- 不允许前端直接调用 n8n API 或 `/internal/stages/*`（含 worker key 的内部接口）。
- 不允许前端修改 `tasks` 表、`artifact_refs` 或直接写 DB。
