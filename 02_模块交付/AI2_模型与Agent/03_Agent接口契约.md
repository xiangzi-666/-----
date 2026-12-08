# Agent 接口契约（AI-2 / director-agent v0.1）

服务：`http://127.0.0.1:17861`，鉴权头 `x-director-key`（本地 key 文件 `config/local-keys.json`）。
本契约只描述 AI-2 自有模块，不改动 studio/n8n/Godot/Docker/抖音 CLI 的既有接口。

## 1. 任务接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/health` | 存活 |
| GET | `/v1/capabilities` | 执行器/工具/限制/复核配置 |
| POST | `/v1/tasks` | 提交任务，202 返回 task |
| GET | `/v1/tasks/:id` | 任务状态、usage、planState、版本 |
| GET | `/v1/tasks/:id/events?since=&limit=` | 事件流 |
| GET | `/v1/tasks/:id/result` | 结构化结果（plan/dsl/preview/review） |
| POST | `/v1/tasks/:id/cancel` | 取消排队/运行/待评审任务 |
| POST | `/v1/tasks/:id/review` | 人工评审 `approve/revise/reject` |
| POST | `/v1/tasks/:id/rework` | 自然语言返工，生成新任务/新版本 |
| GET | `/v1/productions/:id/plan-versions` | 版本索引 |

## 2. 提交任务 Body

```json
{
  "title": "黄昏检修平台的信号",
  "brief": "创作要求或剧本",
  "script": "可选剧本",
  "productionId": "ai2-e2e-20261208",
  "mode": "api",
  "modelConfig": {
    "providerId": "local-llamacpp",
    "modelId": "qwen3-4b-instruct",
    "baseUrl": "http://127.0.0.1:18080/v1",
    "modelName": "qwen3-4b-instruct",
    "capabilities": { "text": true, "tools": true, "toolResult": true, "structuredOutput": true, "streaming": true },
    "params": { "temperature": 0.25, "topP": 0.9, "maxTokens": 4096, "timeoutMs": 300000, "retries": 1 }
  },
  "reviewRequired": true,
  "budget": { "maxModelCalls": 24, "maxToolCalls": 40, "maxWallClockMs": 1800000 }
}
```

- `modelConfig` 为空时回退 `config/director.config.json` 的默认模型。
- `modelConfig` 可覆盖任务模型，但提交时即冻结为快照，运行中修改全局配置不生效。
- `mode`：`api`（真实模型，生产默认）、`codex`（可选执行器）、`mock`（仅框架验证，不用于生产）。

## 3. 任务状态与方案状态分离

任务状态：`queued → running → awaiting_review → succeeded / failed / cancelled`。

方案状态 `planState`：

- `none`：未产出 DSL
- `generated`：已生成 DSL，未校验
- `validated`：官方 validator 通过，未编译/预演
- `previewed`：真实预演成功
- `preview_failed`：编译成功但真实预演失败

三者独立：任务失败不等于方案没有生成；任务成功也不等于预演成功（v6 两者均成功）。

## 4. 结果结构（节选）

```json
{
  "taskId": "...",
  "plan": { "title": "...", "shots": [ { "id": "shot-01", "durationSeconds": 3, "...": "..." } ] },
  "artifacts": {
    "planMd": ".../plan/visual-plan.md",
    "scriptMd": ".../script/director-script.md",
    "executionRecord": ".../execution/record.json"
  },
  "dsl": { "path": "plan/dsl.json", "valid": true, "frames": 450, "assetRefs": ["character/pilot_scout@1", "prop/button_l@1", "scene/platform_dusk@1"] },
  "preview": { "available": true, "simulated": false, "frames": 450, "hash": "dedfe91c…", "manifest": ".../render-manifest.json" }
}
```

## 5. 工具契约（13 个）

| 工具 | 类型 | 输入 | 输出要点 |
|---|---|---|---|
| production_read | 只读 | `file: brief/script/review/previous-plan` | 原文 |
| knowledge_search | 只读 | `query, limit` | 知识库/案例命中 |
| asset_search | 只读 | `query, kind` | 实验资产目录 |
| asset_query | 只读 | `query, kind` | 真实 production asset index（只返回 production_eligible） |
| engine_constraints | 只读 | — | 30fps、320×180、groundY、bounds、obstacles |
| dsl_contract | 只读 | — | build_dsl 参数契约与校验顺序 |
| build_dsl | 写入方案 | `title, sceneName, actorX, propX, shots[]` | 确定性拼装 DSL，绑定真实资产；输出 `path/summary.timeline/summary.adjustments` |
| dsl_validate | 只读 | `path` | 调官方 validator，可带 asset-index 导出的 `--catalog` |
| compile_ir | 只读 | `dslPath` | 真实 dsl-compiler 编译 IR；失败返回 PATH_BLOCKED 等错误 |
| godot_preview | 只读 | `jobId?` | 真实 Godot 双跑渲染；返回 frames/hash/directory/manifest |
| read_preview | 只读 | `jobId?` | 读取 manifest、关键帧、镜头帧区间 |
| write_artifact | 写入工作区 | `path, content, mode` | 只允许 plan/script/notes/preview 下 md/json/txt |
| godot_capture | 只读 | `shotId, dslPath, note` | dry-run 桥，明确 simulated，不用于生产证据 |

运行时阶段约束（防止小模型空转）：

- `dsl_validate` 通过后禁止重复 `build_dsl`（返回 `dsl_already_validated`）。
- `compile_ir` 失败会重新开放修订，并要求 `build_dsl → dsl_validate → compile_ir`。
- 编译成功但模型直接输出方案时，运行时自动补一次真实 `godot_preview`，把 manifest 回填后再收尾。
- 已编译成功时，最终方案镜头时长按真实 DSL 时间轴同步。

## 6. 返工契约

`POST /v1/tasks/:id/rework`

```json
{ "instruction": "第二个镜头慢一点，角色按下按钮之后停顿一秒，再切换镜头。", "title": "…v6" }
```

- 新任务继承父任务 `productionId/brief/script/modelSnapshot`，`parentTaskId` 指向父任务，**不覆盖父任务/父版本**。
- `input/previous-plan.json` 注入模型上下文。
- 版本文件：`workspace/<production>/plan-versions/vN.json`，字段含 `version/taskId/parentTaskId/instruction/modelSnapshot/plan/dsl/preview/aiReview/hash`。
- 已实现确定性返工词表：`第X个镜头慢一点`（×1.5 时长）、`停顿一秒`（交互镜头 holdFrames=30）。

## 7. 复核契约

- 复核 Agent 与创作 Agent 独立：独立 system prompt、温度 0.2、`config.executor.reviewer` 配置、独立 `agentKey=reviewer` 台账。
- 输出 `review/ai-review.json`：`{status, pass, score, summary, notes[], shotNotes[], usage}`。
- 复核结论先于人工评审写入结果；`reviewRequired=true` 时任务停在 `awaiting_review`，由人工 approve/revise/reject。
- 复核不自动改生产规则或知识库。

## 8. 数据与兼容

- 沿用现有任务存储、SQLite/文件台账与代码结构，未新增数据库、未改表结构、未改 Godot/渲染器/TTS/video-service。
- 对外只新增 AI-2 自有 HTTP 路由；studio 侧仅增量字段（见 07 申请）。
