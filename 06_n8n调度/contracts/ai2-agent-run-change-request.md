# 接口变更申请：AI-2 提供 Agent 调用入口（供 AI-3 工作流使用）

> **2026-12-08 集成更新（状态：已被替代）**：本申请不再执行。W2 已改接独立导演服务 `POST /v1/tasks`（异步任务 + `GET /v1/tasks/:id/result` + 工作区 `plan/dsl.json`），模型绑定通过工作台 `POST /internal/agents/director-config` 下发。保留本文作为历史决策记录，不再要求 AI-2 实现 `/internal/agents/run`。

- 申请人：AI-3（n8n 调度）
- 接收方：AI-2（模型管理 / Agent / 导演执行器）
- 类型：**新增内部接口申请**（不属于已冻结契约，AI-3 不修改 studio 代码与数据库）
- 当前状态：**未实现 / 外部条件阻断**，AI-3 侧已按可降级路径运行

## 现状（实测）

- `GET /api/providers` → `[]`，`GET /api/models` → `[]`，`GET /api/agent-bindings` → 全部 `enabled=false`。
- 无 `/internal/agents/run` 入口，宿主 17861 director-agent 未启动。
- 因此 W0 选题策划、W1 AI 剧本、W2 AI 导演、W5 AI 内容评审只能走规则/人工路径，并在产物中标注 `provenance=rules-v1` 或阶段 `skipped/MODEL_NOT_CONFIGURED`，**没有伪造任何 AI 产出**。

## 申请内容

`POST http://127.0.0.1:8787/internal/agents/run`（studio 内部接口，x-studio-key 鉴权）

请求：
```json
{
  "agent": "planner | script_writer | director | video_reviewer",
  "task": "自然语言任务说明",
  "input": { "…": "上游阶段产物" },
  "response_format": { "type": "object", "schema": {} },
  "trace": { "task_id": "AI-3 任务号", "workflow_id": "W0/W1/W2/W5", "stage": "ideate/script_input/director_plan/ai_review" }
}
```

响应：
```json
{
  "ok": true,
  "model": "实际模型标识",
  "provider": "供应商标识",
  "binding_snapshot": { "agent": "planner", "model": "...", "temperature": 0.x, "version": "..." },
  "output": { "…": "按 response_format 的结构化结果" },
  "usage": { "prompt_tokens": 0, "completion_tokens": 0, "latency_ms": 0 },
  "provenance": "ai-2"
}
```

错误码约定：`MODEL_NOT_CONFIGURED`(404/409)、`AGENT_DISABLED`(409)、`RATE_LIMITED`(429)、`UPSTREAM_TIMEOUT`(504)。

## AI-3 侧的调用方式（已实现，等待接口）

- `orchestrator/clients.mjs` 的 `agentAvailable(agent)`：读 studio `agent_bindings`，只有绑定启用才尝试调用；否则返回不可用，流程降级并明确标注，不把规则结果当 AI 结果。
- `agentRun(agent, payload, format)`：当前指向上述申请路径；接口缺失时抛 `MODEL_NOT_CONFIGURED`，调用方一律 catch 并记录降级原因。
- W0 `ideate`：命中则 `planner=ai-2 + model`，失败回退 `rules-v1` 并写明原因。
- W1 `script_input`：优先人工剧本；AI 生成不可用时要求人工提供，不编造剧情。
- W2 `director_plan`：AI 不可用时走人工导入 DSL（`source=human_import`）。
- W5 `ai_review`：不可用时阶段 `skipped/MODEL_NOT_CONFIGURED` 并继续人工审片。

## 验收建议

1. 绑定 `planner` → 运行 W0 定时任务，产物 `planner.provenance=ai-2` 且带 `model`。
2. 绑定 `video_reviewer` → W5 `ai_review` 变 `succeeded` 并产出结构化评审意见。
3. 模型超时/限流 → AI-3 任务不失败，按 `UPSTREAM_TIMEOUT` 降级重试，`tasks.retry_count` 递增。
