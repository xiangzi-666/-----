# AI-3 交付报告：n8n 工作流与调度适配（抖音 AI 动画生产系统）

- 日期：2026-12-08
- 范围：n8n 工作流、调度适配（W0–W8 接线、三种模式、统一任务调度、恢复机制）
- 目录：`E:\抖音流水线\06_n8n调度`
- 未修改他模块文件：`studio/server.mjs`、`studio` 数据库、`compose.yaml`、AI-2/AI-4/AI-5/AI-6 代码与产物均未改动

## 1. 架构与落点

```
工作台(AI-1) ─┐                        ┌─ studio /api/*（宿主机 127.0.0.1:8787）
              │                        ├─ renderer /compile /render（18767）
n8n(容器) ────┼─ HTTP ─> ops(8788) ────┼─ douyin-service（8120，AI-6）
              │   x-ops-key            └─ 本机产物目录 data\tasks\<task_id>\
计划/事件触发 ─┘                         └─ studio /internal/stages/*（容器直连，x-studio-key）
```

- **ops（调度适配器）**：宿主机 Node 进程，端口 8788，独立 SQLite（`data\ops.sqlite`），时区 `Asia/Shanghai`。承担统一任务记录、阶段状态机、门禁、幂等、计划 claim、重试、恢复、产物登记。
- **n8n**：9 条工作流（W0–W8 + 恢复执行），全部 `active=true`；容器内只调 ops，不直接碰 studio 公开接口（`/api/*` 有本机校验，容器访问 403）。
- **凭证隔离**：n8n 内 `AI3 OPS KEY`、`AI3 STUDIO WORKER` 两个 `httpHeaderAuth`；工作流 JSON 只引用凭据 id，明文密钥只在 `data\`（已 gitignore）。

## 2. 交付文件清单

| 文件 | 说明 |
| --- | --- |
| `orchestrator\config.mjs` | 端口/时区/密钥文件读取、opsToken |
| `orchestrator\db.mjs` | tasks / schedules / events / collected_items，cron 解析 |
| `orchestrator\clients.mjs` | studio / stage / renderer / douyin / agentRun / sha256 封装 |
| `orchestrator\workflows.mjs` | W0–W8 阶段定义与全部 handlers、门禁定义、幂等副作用 |
| `orchestrator\server.mjs` | HTTP 路由、阶段引擎、审批、重试、取消、claim、resume-all、reconcile、health |
| `build-workflows.mjs` | 生成并推送 9 条工作流（`--push`） |
| `workflows\*.json` | 生成态定义 + 从 n8n 导出的含真实 id/凭据引用版本 |
| `contracts\ops-api.md` | ops 接口契约 |
| `contracts\task-record.md` | 统一任务记录契约 |
| `contracts\ai2-agent-run-change-request.md` | 向 AI-2 申请的 Agent 入口（未实现，附降级策略） |
| `contracts\ai1-workbench-scheduling.md` | 工作台需要的调度操作与状态文案 |
| `tests\fixtures\w2-manual-dsl.json` | 人工导演 DSL（300 帧，联测用） |
| `tests\schedule-crud.mjs`、`tests\recovery-w4.mjs`、`tests\hash-recovery.mjs`、`tests\confirm_and_resume.mjs`、`tests\export-evidence.mjs` | 可复跑的验证脚本 |
| `evidence\E2E执行记录.md`、`evidence\恢复测试记录.md`、`evidence\schedule-crud.json/.log`、`evidence\hash-recovery*.log`、`evidence\ops-state.json`、`evidence\n8n-executions.json`、`evidence\n8n-workflows.json` | 实际执行证据 |
| `启动调度适配器.ps1` | 启动脚本（后台日志 `data\ops.out.log` / `data\ops.err.log`） |

## 3. 验收项状态（六级分类，严格区分）

### 已实际验证

| 验收项 | 证据 |
| --- | --- |
| W0 手动触发 | 任务 `a92a08ac`，六阶段全成功，项目 `6d340799…` |
| W0 定时触发 + CLI 数据采集 | n8n `Schedule Trigger` 到点执行（execution 90/…，`mode=trigger`），任务 `ac6d352b` 真实拉取本人作品+收藏 10 条，项目 `aaf1942f…` |
| 重复触发不重复生产 | 任务 `b876a09e`：去重命中 10 条，`create_project=skipped/NO_NEW_MATERIAL` |
| W1 剧本创作 | 任务 `34286fbc`，剧本版本 v1 `277036e2…` |
| W2 导演创作 | 任务 `91692678`：资产查询 3 件、方案复核、IR 真实编译、Godot 预演 300 帧 `hash=63d521fa…`、人工门禁 |
| W2 审批 → 自动进 W4 | 审批后方案 `25bfd12b…` 置 `approved`，自动创建 W4 任务 `a74be97f` |
| W4 动画生产（七阶段） | studio job `77145e32…`，direct→review→compile→render→voice→compose→quality，成片 166,875 B / 320×180 / 10s / AAC，质检 `pass` |
| W5 作品评审 | 任务 `57ac7129`：tech_gate 通过、ai_review 跳过、人工门禁、意见回写、返工判断 |
| W6 导演优化（独立） | 任务 `0174ab14`、`165bad59`（W8 事件链）、`4b04791a`，产出策略建议并落 `data\knowledge\strategy-2026-12-08.json` |
| W7 发布前置链路 | 任务 `2a55e473`：资料准备、平台预检真实返回、人工确认、CLI 501 阻断、发布记录 `published=false` |
| W8 作品数据回收 | 任务 `9401e296`：授权已完成，真实回收 10 条作品开放字段，归档并移交 W6 |
| 计划 CRUD / 立即执行 / 暂停恢复 | `evidence\schedule-crud.json`：创建/改名/暂停/恢复/立即执行/删除全部 200-202 |
| 幂等 | 同 `idempotency_key` 二次创建返回同一 `task_id`（`reused=true`） |
| 取消 | `928b6fb4` 取消成功；取消后再执行 409 `CANCELLED` |
| 重启后任务状态恢复 | W4 生产中途杀进程 → `interrupted` + `prepare` 保留 → retry 续跑成功（`0dd11cbd`） |
| 门禁在重启后保持等待 | W7 `2a55e473` 二次重启仍 `waiting_approval` |
| 产物哈希核对 | W1 篡改 `script.json` → `artifact_mismatch` → 只重置受影响阶段（`7b417258`） |
| 从指定阶段启动 | W4 `{"from_stage":"monitor"}` 仅重跑 monitor，未重派生产 |

### 部分实现

| 项 | 现状 |
| --- | --- |
| W0 选题策划的"AI"部分 | 规则打分（`provenance=rules-v1`）并明确标注；`agentAvailable('script_writer')` 命中才会走 AI，本机未绑定 |
| W2 方案生成 | 人工导入 DSL（`source=human_import`）；AI 导演不可用 |
| W5 AI 内容评审 | 阶段 `skipped/MODEL_NOT_CONFIGURED`，只有人工审片 |
| W8 数据字段 | 只取 CLI 实际返回字段；`play_count` 为 `null` 时如实保留，不补造 |
| W6 策略建议 | 规则生成（`source=rules-v1`），独立工作流，不直接改生产流 |

### 代码已实现但未验证

- n8n 容器重启后由计划 claim 自动接续（未做停机实测）。
- renderer 渲染失败、CosyVoice/TTS 不可用、视频合成失败后的 retry 语义（为避免影响 AI-4 联调，未主动停机）。
- 模型超时 / 限流降级（AI-2 无模型可测）。
- W7 `publish_cli` 的成功分支（官方 CLI 无投稿命令，逻辑不可达，当前只验证 501 分支）。

### 模拟实现

- 无。未使用任何占位节点、假数据或伪造产物。

### 未实现

- **W3 素材生产**：未创建工作流，接口预留 —— `POST /internal/ops/tasks {workflow_id:"W3"}` 返回 409 `WORKFLOW_RESERVED`，不创建占位任务。
- **"跳过指定人工确认节点"的自动化授权开关**：契约里约定了语义，工作台/策略侧未实现（需要 AI-1 与用户显式授权流程）。

### 外部条件阻断

| 阻断 | 影响 |
| --- | --- |
| AI-6 CLI 1.0.12 无关键词搜索、完整详情、评论、指标独立查询、上传/发布 | W0 只能采本人作品+收藏；W7 投稿 501；W8 只能用已开放字段 |
| AI-2 未提供 `/internal/agents/run`，providers/models 为空、绑定全 disabled | W0 选题、W1 AI 剧本、W2 AI 导演、W5 AI 评审无法真实执行 |
| W7 发布需人工在官方渠道完成 | 工作流只能预检+记录，发布动作本身不可自动化 |

## 4. 三种生产模式落地情况

| 模式 | 状态 | 说明 |
| --- | --- | --- |
| A 手动创作 | 已实际验证 | 工作台/调用方建 W1 或 W2 任务并 `run`，W2 审批后自动进 W4 |
| B 定时策划 | 已实际验证 | 计划 `2f850d57`（每日 09:00，`Asia/Shanghai`）触发 W0，产出候选项目；当前会**新建项目**而非停在"建议"，与"等待人工确认"的差异已记录在第 6 节 |
| C 定时自动制作 | 部分实现 | W0→W1/W2→W4 的链路具备，但"W0 项目自动进入 W1"的策略调度未实现；默认停在 W5 `human_gate` 已生效 |

## 5. 已修复缺陷（联调中实际暴露）

1. `POST` body 未拼接分片 → 所有 POST 解析失败。
2. 路由正则把 `stages/xxx` 整体当 action → 阶段接口 405。
3. n8n HTTP 节点表达式未加 `=` 前缀 → URL 原样发送。
4. `workflows.mjs` 漏引 `sha256` → normalize 阶段报错。
5. `build-workflows.mjs` 的 `description ?? ''` 非法字面量、outDir 误用。
6. `reconcile()` 把 `waiting_approval` 误判为 `interrupted`（本次修复）。
7. 哈希核对读 `stage.artifacts`（应为 `task.artifact_refs`），导致篡改检测失效（本次修复）。
8. 重置阶段后未清理旧 `artifact_refs`（本次修复）。
9. W7 阻断分支不落发布记录（本次修复，`publish-record.json` + `records.jsonl`）。
10. 定时重复采集无新素材时 W0 报失败（本次改为 `skipped/NO_NEW_MATERIAL`）。

## 6. 风险与偏差（需项目层面确认）

- **B 模式语义**：当前 W0 会直接创建候选项目（`POST /api/projects`）。如果产品要求"只出建议、人工确认后才建项目"，需要 AI-1/AI-4 明确 `create_project` 是否允许自动落库；AI-3 未擅自改成"仅建议"。
- **W0 采集来源**：CLI 无搜索，`source` 非 manual 时固定为「本人作品+收藏」，关键词/时间范围/数量只作用于这两类数据；关键词不参与服务端检索，只体现在选题打分（需产品确认可接受）。
- **发布目录写入**：W7 把成片复制到 `02_模块交付\抖音CLI接入\runtime\publish\<job>.mp4`，这是 AI-6 的预检白名单目录；只新增文件，没有覆盖既有文件。若 AI-6 要求独占该目录，需要改为其提供的入列接口。
- **GPU 资源**：本次共触发 2 次真实 300 帧渲染（W2 预演 + 两次 W4 生产），均已串行执行，未并发。

## 7. 对其它 AI 的依赖（接口需求）

| 依赖方 | 需求 | 影响 |
| --- | --- | --- |
| AI-2 | `POST /internal/agents/run`（见 `contracts\ai2-agent-run-change-request.md`）与 `agent_bindings` 启用 | 解锁 W0 选题 AI、W1 AI 剧本、W2 AI 导演、W5 AI 评审 |
| AI-4 | W3 素材生产服务契约（资产入列/状态查询） | 解锁 W3；当前接口预留并拒绝建任务 |
| AI-4 | 渲染/TTS 故障时的服务级错误码（如 `RENDER_FAILED`、`TTS_UNAVAILABLE`） | 让 ops 能把失败精确归类为可重试/不可重试 |
| AI-6 | 若未来开放发布能力，需要 `publish/confirm` 的真实契约 | W7 才能从"阻断+记录"变成真发布 |
| AI-1 | 按 `contracts\ai1-workbench-scheduling.md` 接入任务看板/审批/计划管理 | 用户不必进 n8n |

## 8. 集成条件判断

- **W0 / W1 / W2 / W4 / W5 / W6 / W8：具备集成条件**（真实服务、真实产物、状态与恢复已验证）。
- **W7：具备"预检+人工发布+记录"集成条件，不具备自动投稿条件**（CLI 能力缺失，属外部阻断）。
- **W3：不具备**（未实现，接口预留）。

## 9. 安全与数据保护

- 未提交任何 API Key / Token / Cookie；`data\n8n.api.key`、`data\ops.token`、`.studio-runtime\worker.key` 均不进入 Git（`.gitignore` 覆盖 `data/`、`evidence/*`、`*.log`）。
- 未覆盖历史任务与旧版本：重试只新增产物与版本（W1 重跑新增 v2/v3，不覆盖 v1）；未删除他 AI 产物；W7 只新增 publish 目录文件。
- 测试数据使用独立任务号与独立目录 `data\tasks\<task_id>\`。
