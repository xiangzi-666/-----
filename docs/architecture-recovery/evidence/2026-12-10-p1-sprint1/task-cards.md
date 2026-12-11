# 任务卡与依赖（Sprint 1）

## 集成基点

| 项 | 值 |
|---|---|
| 统一基线 | `f02b980`（`integ/p1-state-ready-20261210`，测试 148/148 前身已通过状态修复） |
| 集成分支 | `integ/sprint-01-foundation` |
| 集成工作树 | `E:\抖音流水线\.worktrees\sprint-01-foundation` |
| 正式运行库 | `E:\抖音流水线\.studio-runtime\studio.sqlite`（22 个任务，本轮未写入） |

## 任务卡

### T1-3 全链路可观测性与回放诊断

- 分支 / 提交：`task/T1-3` @ `63ec4b5`（工作树 `.worktrees\T1-3`，未打扰）
- 交付：`model_calls` / `stage_usage` / `state_events` 写入，`/api/observability/*` 读模型，导演 Agent 回传调用遥测。
- 状态：**已合并**（`290cf28`）。合并时无冲突。
- 验收口径：每次模型调用有 `callId`、耗时、token、来源；阶段用量只从调用明细聚合；诊断能区分 failed / waiting_human_review / succeeded。

### T1-4 统一模型管理与能力探测

- 分支 / 提交：`task/T1-4` @ `0aa0b45`（工作树 `.worktrees\T1-4`，未打扰）
- 交付：供应商/模型/角色绑定、能力实测（role/full）、迁移导入、配置快照、前端管理页。
- 状态：**已合并**（`358d63c`），`pipeline.mjs`、`server.mjs` 有冲突，已手工解。
- 验收口径：未绑定角色或能力未实测时，真实生产预检拒绝（409）；fake/import 模式不拒绝；`/api/usage` 不把未知 token 当 0。

### T1-5 统一 AI 执行适配层（本轮新增）

- 分支 / 提交：`integ/sprint-01-foundation` @ `12cf32c`
- 交付：`studio/execution/`（契约、注册表、HTTP 原语、7 个适配器）、`pipeline.chat()` 改薄封装、`GET /api/execution/adapters`、供应商 `adapterId`/`adapterConfig`、前端适配器卡片与动态表单。
- 状态：**已完成**，测试 `execution.test.mjs` 8 项 + 真实 llama.cpp 取证。
- 验收口径：业务层不再拼 HTTP；能力不足时在执行层拒绝且不发请求；未安装适配器不可选、也不伪造成功；一次调用只产生一条调用遥测。

### T1-6 需求基线与验收口径更新（本轮新增，文档类）

- 交付：`requirements-baseline.md`、`acceptance.md`、本文件。
- 状态：**已完成**（文档），代码侧 16:9 上采样、舞台平面字段列为 Backlog。

### 外部依赖：导演 Agent

- 仓库：`E:\AnimationLab\director-agent`；验收提交 `e880c84`（`task/sprint-01-director-core`）。
- 验证方式：独立工作树 `E:\AnimationLab\.verify\e880c84`，`npm ci` + `npm run build` + `npm test`。
- 结论：构建成功，**64/64 测试通过**；`check:static` 因 K8 受保护文件基线过期失败（主副本同样失败，非本提交引入）。

## 依赖关系

```
f02b980 (集成基线)
├── T1-3 63ec4b5  可观测性 ──┐
├── T1-4 0aa0b45  模型管理 ──┤
│                           ├── 290cf28 (merge T1-3)
│                           ├── 358d63c (merge T1-4，解冲突)
│                           ├── a6a2dff (chore: 忽略 runtime，移除误提交)
│                           └── 12cf32c (feat: 执行适配层)
└── 导演 Agent e880c84 ── 调用遥测契约（被 T1-3 消费）
```

- T1-5 依赖 T1-3（遥测注入）与 T1-4（供应商/角色解析），必须在两者合并后做。
- T1-6 依赖 T1-3/T1-4 的测试结果与真实请求取证，故排在最后。
- 导演 Agent 是外部仓库，不随本分支提交；只以提交号 + 测试日志作为验收证据。

## 工作树清单（本轮结束时）

| 路径 | 分支 | 用途 | 处置 |
|---|---|---|---|
| `E:\抖音流水线` | `integ/p1-state-ready-20261210` | 主工作区 | 未改动 |
| `.worktrees\T1-3` | `task/T1-3` | 他人工作树 | 只读引用，不修改 |
| `.worktrees\T1-4` | `task/T1-4` | 他人工作树 | 只读引用，不修改 |
| `.worktrees\sprint-01-foundation` | `integ/sprint-01-foundation` | 本轮集成 | 保留，供验收与后续开发 |
| `E:\AnimationLab\.verify\e880c84` | detached | 外部仓库验证 | 可清理（未清理） |
