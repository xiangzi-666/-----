# AI-3 调度适配器接口契约（ops API）

- 服务名：`ai3-n8n-orchestrator`
- 地址：`http://127.0.0.1:8788`（宿主进程，n8n 容器经 `host.docker.internal:8788` 访问）
- 时区：`Asia/Shanghai`（所有时间戳以 UTC ISO-8601 存储，展示与定时计算按东八区）
- 鉴权：除 `GET /health`、`GET /api/ops/health` 外，所有请求必须带请求头 `x-ops-key`（值取自 `06_n8n调度\data\ops.token`，禁止提交 Git）
- 数据：`06_n8n调度\data\ops.sqlite`；每次任务产物落盘 `06_n8n调度\data\tasks\<task_id>\*.json`，并在任务 `artifact_refs` 中登记 `name/path/bytes/sha256/at/stage`
- 通用错误体：`{ "error": "人类可读原因", "code": "MACHINE_CODE" }`

## 1. 健康与总览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 无需鉴权。返回 ops 版本、时区、studio/renderer/director/douyin 连通性、密钥文件存在性；`ready` 为启动门禁口径（studio 与 renderer 同时在线） |
| GET | `/internal/ops/overview` | 各工作流按状态的任务计数、计划列表、当前执行中的任务 |

## 2. 任务（统一任务记录）

| 方法 | 路径 | 请求体 | 说明 |
| --- | --- | --- | --- |
| GET | `/internal/ops/tasks?workflow_id=&status=&project_id=&schedule_id=&limit=` | - | 任务摘要列表 |
| POST | `/internal/ops/tasks` | `{workflow_id, project_id?, schedule_id?, trigger_type?, input?, parent_task_id?, idempotency_key?, idempotency_window?}` | 创建任务。命中幂等键返回既有任务（HTTP 200，`reused=true`），否则 202 新建 |
| POST | `/internal/ops/tasks/claim` | `{workflow_id}` | 认领最早的可执行任务（`queued` 或超 120 秒未更新的 `running`），置 `running` 并记 `claimed` 事件；无任务返回 `{task:null}` |
| GET | `/internal/ops/tasks/:id` | - | 任务全量记录 + 最近 50 条事件 |
| GET | `/internal/ops/tasks/:id/events` | - | 全部事件（`stage_start`、`stage_succeeded`、`gate_waiting`、`gate_approved`、`retry`、`cancel`、`reconciled` 等） |
| POST | `/internal/ops/tasks/:id/stages/:stage` | - | 执行单个阶段。要求前置阶段均为 `succeeded/skipped`，否则 409 `PRECONDITION`；同阶段已成功则直接 `reused=true` 返回，不再重复执行 |
| POST | `/internal/ops/tasks/:id/run` | `{from_stage?}` | 从指定阶段（或当前阶段）起顺序执行剩余阶段；带 `from_stage` 时把该阶段之后全部重置为 `pending` 并记 `run_from_stage` 事件 |
| POST | `/internal/ops/tasks/:id/confirm` | `{approve, by, notes}` | 仅 `waiting_approval` 可审批。通过后门禁阶段置 `succeeded`、落 `confirm.decision/by/notes/decided_at`、`resume=1`；拒绝则任务 `failed` 且 `error_code=HUMAN_REJECTED` |
| POST | `/internal/ops/tasks/:id/retry` | - | 仅 `failed/blocked/interrupted/pending/gate` 阶段可重置为 `pending`，任务回 `queued`、`retry_count+1`、`resume=1`；已 `succeeded` 的阶段原样保留 |
| POST | `/internal/ops/tasks/:id/cancel` | - | 置 `cancelled` + `USER_CANCELLED`，不可再执行 |
| POST | `/internal/ops/resume-all` | `{limit?}` | 恢复执行入口：处理所有 `resume=1` 的任务，续跑前按 `artifact_refs` 的 sha256 与文件实存核对，不符则仅重置该阶段 |

状态机：`queued → running → (succeeded | failed | blocked | waiting_approval | cancelled | interrupted)`；`waiting_approval` 经确认转 `queued(succeeded)`；`blocked` 表示外部条件阻断（授权、能力缺失、依赖不可用），与 `failed` 严格区分。

## 3. 定时计划

| 方法 | 路径 | 请求体 | 说明 |
| --- | --- | --- | --- |
| GET | `/internal/ops/schedules?workflow_id=` | - | 计划列表 |
| POST | `/internal/ops/schedules` | `{workflow_id, name, cron, input?, enabled?}` | 创建计划，5 段 cron，按 `Asia/Shanghai` 计算 `next_run_at` |
| PATCH | `/internal/ops/schedules/:id` | `{cron?, name?, input?, enabled?}` | 编辑计划并重算 `next_run_at` |
| DELETE | `/internal/ops/schedules/:id` | - | 删除计划（任务记录保留） |
| POST | `/internal/ops/schedules/:id/run` | - | 立即执行一次（`trigger_type=manual`，带 `schedule_id`） |
| POST | `/internal/ops/schedules/:id/pause` | - | 暂停（`enabled=false`，不删记录） |
| POST | `/internal/ops/schedules/:id/resume` | - | 恢复（`enabled=true` 并重算下次时间） |
| POST | `/internal/ops/schedules/claim` | `{workflow_id}` | 认领到期计划：到期未执行则按计划窗口建任务，幂等键 `工作流+计划+时间窗+input`，重复认领返回同一任务 |

## 4. n8n 侧约定

- 所有 URL 中含表达式的节点必须使用 `=` 前缀（如 `=http://host.docker.internal:8788/internal/ops/tasks/{{ $('创建选题任务').first().json.task.task_id }}/stages/collect`），否则 n8n 当普通字符串发送。
- 凭据：`AI3 OPS KEY`（`httpHeaderAuth`，头名 `x-ops-key`）、`AI3 STUDIO WORKER`（头名 `x-studio-key`）。工作流 JSON 只引用凭据 id，不写入明文密钥。
- studio 的 `/api/*` 仅允许本机宿主访问（容器访问 403），因此容器内只调用 `/internal/stages/<stage>`，studio 公开接口统一由 ops 在宿主代理。

## 5. 恢复与就绪

- 恢复工作流（`调度 · 恢复执行`，id `ZdGN4D3pgTJLd786`）每 1 分钟 `POST http://host.docker.internal:8788/internal/ops/resume-all`，请求体 `{limit:3}`，沿用 `AI3 OPS KEY` 凭据。
- ops 未运行时 n8n 节点报 `ECONNREFUSED 192.168.65.254:8788`，执行记为 error 并保留在执行历史；调度触发器继续按周期运行，ops 恢复后的下一次触发自动接续，无需改工作流或重启 n8n。
- 启动门禁用 `GET /health` 的 `ready`（studio + renderer）。`ready=true` 只说明宿主链路可执行阶段调用，不代表导演模型、TTS、抖音 CLI 等可选能力可用，这些按各自健康口径单独判定。
- 并行工作树调试：`OPS_PROJECT_ROOT=<运行实例根>` 可让工作树里的 ops 代码读写运行实例的数据目录（默认仍是本模块所属项目根）。
