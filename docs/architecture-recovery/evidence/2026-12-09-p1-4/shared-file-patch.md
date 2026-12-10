# 共享文件接入补丁说明（请集成负责人裁定）

## 冲突事实

`docs/architecture-recovery/tasks.json` 的 T1-4 卡：

- `files`: `studio/models.mjs`, `studio/server.mjs`, `studio/public/app.js`
- `forbidden_files`: `studio/pipeline.mjs`, `studio/audio.mjs`, `director-agent/`, `contracts/`
- `acceptance`: 导演/复核/编剧各自绑定；能力探测；旧配置只读迁移；server 变更走 T1-2

本轮用户指令第 15 节把 `studio/pipeline.mjs` 列为共享文件，并允许“最小兼容补丁 + 独立提交 + 集成说明”，同时明确不修改 `audio.mjs`、`director-agent/`、`contracts/`。

实际只改了 `pipeline.mjs` 的 `chat()`，功能范围两项：

1. 请求体从 `{ model, messages, stream:false }` 改为 `{ model, messages, stream:false, ...(config.body ?? {}) }`，让模型层解析出的白名单参数（temperature/top_p/max_tokens/reasoning_effort）真正到达供应商；
2. `timeout` 从固定 150000 改为 `Number(config.timeoutMs ?? 0) || 150000`。

没有改 `audio.mjs`、`director-agent/`、`contracts/`；没有改 n8n 工作流。

## 为什么必须改

`server.mjs` 的 `liveModelConfig()` 已经把 `body/params/timeoutMs` 放进任务配置，`pipeline.chat()` 若不透传，端到端请求永远只有 model/messages，T1-4 的“参数实际传递”无法成立。e2e 测试已断言请求体参数真实到达。

## 风险

- T1-3 也在改 `pipeline.mjs`（遥测/调用追踪），可能冲突；`chat()` 这一小段是独立 hunk，建议集成时保留 T1-3 的遥测包装，再叠加本补丁。
- `server.mjs` 是 T1-2 的共享接入点；本轮新增 migration 路由、`clean`、`liveModelConfig`、preflight、retry latest、usage/export，属于 T1-4 需求，但应与 T1-2 的 state/API 变更一起复核。
- 若集成负责人判定 `pipeline.mjs` 不可改，替代方案是让 `server.mjs` 在调用 `chat()` 前把参数拼进 `messages`（不可行，参数不是文本），或在 `pipeline` 增加可选包装函数（仍需改文件）。因此没有零改动替代；建议接受该最小补丁。

## 可回退方式

只回退 `studio/pipeline.mjs` 的该 hunk：`chat()` 恢复固定 body/timeout；模型绑定、探测、快照、UI 均不受影响，但请求参数透传验收会失败。完整回退见 `rollback.md`。
