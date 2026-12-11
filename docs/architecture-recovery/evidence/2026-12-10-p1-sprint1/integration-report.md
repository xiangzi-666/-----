# Sprint 1 集成报告

日期：2026-12-10 ｜ 集成负责人：后端 / 集成 ｜ 分支：`integ/sprint-01-foundation`

## 1. 实现摘要

**合并**：以 `f02b980` 为统一基点，先后并入 T1-3 `63ec4b5` 与 T1-4 `0aa0b45`。T1-3 干净合并（`290cf28`）；T1-4 在 `pipeline.mjs`、`server.mjs` 冲突，按“单一 chat 实现 + 双能力并存”解决（`358d63c`）。

**冲突处理原则与结果**

| 冲突点 | 处理 | 理由 |
|---|---|---|
| `pipeline.chat` 两套实现 | 保留 T1-3 的调用遥测包装，吸收 T1-4 的 `params`/`timeoutMs` 透传；新增 `modelTimeoutMs()`、`chatBody()` | 两边的能力都要，且只能有一个请求出口 |
| 阶段 usage 构造 | 唯一口径改为 `observability.buildStageUsage`（来自 `model_calls` 聚合），删掉内联汇总与 `recordUsage` 调用 | 否则 `usage_log` 与调用明细重复累计 |
| 路由挂载 | 同时保留 `observability.handleRequest` 与 `modelMigrationApi` | 二者路径不重叠，删任意一个都会丢功能 |

**新增统一执行适配层**（`studio/execution/`）

- `contracts.mjs`：`studio.execution.v1` 报文、模型/智能体能力枚举、`capabilityProfile()`、`missingCapabilities()`、`usageDetail()`（未知 token 为 `null` 而非 0）。
- `registry.mjs`：`defineAdapter` / `createAdapterRegistry`，状态 `available | not_installed | unavailable`；声称 available 却没有执行实现会自动降级。
- `adapters/openaiCompatible.mjs`：真实请求（`response_format`、`tools`、温度、`max_tokens`、Bearer、超时/取消、usage、单条调用遥测、空内容判 `invalid_output`）。
- `adapters/agentCli.mjs`：智能体任务契约与校验（指令、工作目录、超时、argv 必需；拒绝含空格整串命令、shell 元字符、越界目录、明文密钥）。
- `index.mjs`：注册 7 个适配器 —— `openai-compatible`、`llama-cpp`、`custom-endpoint` 可用；`codex`、`antigravity`、`doubao-cli` 明确 `not_installed`；`agent-cli` 为骨架 `unavailable`。能力不足时抛 `EXECUTION_CAPABILITY_UNSUPPORTED` 且**不发请求**。
- 接入面：`pipeline.chat()` 退化为薄封装；`server.mjs` 注入执行层并暴露 `GET /api/execution/adapters[/:id]`；`models.mjs` 接受并校验 `adapterId`/`adapterConfig`；前端新增适配器卡片与动态配置字段表单。

## 2. 修复的缺陷（均为真实复现，不是“顺手重构”）

1. **遥测关联越权**：`syncDirector` 直接采信 URL 里的 `jobId/planId/projectId`，可跨项目覆盖调用归属。改为强标识校验 + 逐调用“只补空不覆盖”，冲突调用整条拒绝并计数。
2. **usage 重复口径**：阶段汇总与 `usage_log` 双写。改为单一聚合源；`/api/usage` 不再把未知 token 当 0。
3. **历史诊断误判成片丢失**：诊断脚本用空临时 runtime 读产物，22 个任务中 21 个被判 failed。改为从脚本位置回推仓库根、默认生产 runtime、支持 `STUDIO_DB` 独立指定；同批任务变为 2 succeeded / 14 waiting_human_review / 5 failed / 1 cancelled。
4. **生产预检过严**：T1-4 的 `requireReady` 让 fake pipeline 与人工导入也被 409。收窄为 `needsModel = !fakePipeline && mode !== 'import'`。
5. **同步遥测 `.catch` 崩溃**：同步实现没有 `.catch`，`pipeline.invalidOutput` 触发 422；改为 `await Promise.resolve(...)` 包裹。
6. **测试指向旧代码**：`model-management.e2e.test.mjs` 写死 T1-4 工作树 `cwd`，实际测到旧代码并 404；改为 `import.meta.dirname`。

## 3. 测试与运行结果

| 项 | 结果 | 证据 |
|---|---|---|
| Studio 全量测试 | **148 / 148 通过**（约 135 s） | `studio-tests.txt` |
| 执行层单测 | 8 / 8 | 同上 |
| 遥测归属单测 | 3 / 3 | 同上 |
| 用量口径单测 | 12 / 12（文件内） | 同上 |
| 真实本地 llama.cpp | 成功：`{"ok":true,"n":3}`，30/10/40 tokens，564 ms，来源 provider | `local-llama/result.json` |
| 只读冒烟（生产库副本） | `/api/state/meta` 200、`/api/execution/adapters` 200（7 个）、`/api/usage` 200、`/api/jobs` 22 条 | `smoke-readonly.json` |
| UI 渲染 | 模型页渲染出 37 行适配器文本，7 个适配器与状态正确 | `ui-models-adapters.txt`、`screenshots/models-execution-adapters.png` |
| 导演 Agent `e880c84` | 构建成功，**64 / 64 测试通过** | `director-build.txt`、`director-test.txt` |
| 导演静态检查 | **失败 1 项**（K8 受保护文件基线过期），主副本同样失败 | `director-static-check.txt` |
| 正式库备份 | studio 299008 B（sha256 `fae401aa…`）、ops 225280 B（`b754da61…`），`quick_check=ok`，副本可独立打开 | `production-db-backup-manifest.json` |

**实际运行版本**：Node（本机 7.6.4 的 pwsh 环境，Node 版本见 `studio-tests.txt` 首行）；Studio 新代码端口 18994 验证后关闭；生产 8787 / 导演 17861 / llama.cpp 18080 / ops 8788 未重启。

## 4. Git

```
f02b980  集成基点（integ/p1-state-ready-20261210）
290cf28  merge(T1-3 63ec4b5)
358d63c  merge(T1-4 0aa0b45)
a6a2dff  chore: 忽略 studio/.studio-runtime，移除误提交的 72 个临时文件
12cf32c  feat: 统一 AI 执行适配层
<本轮文档与用量口径提交>  见 git log
```

外部仓库：`E:\AnimationLab\director-agent` @ `e880c84`（分支 `task/sprint-01-director-core`，非其 HEAD `c425499`）。

## 5. 未解决问题及影响

1. **端到端出片无法验证**：17900 / 8790 离线。影响：本轮不能证明新任务能跑完整片，只能证明到模型执行与诊断层。
2. **导演 `check:static` K8 失败**：仓库受保护文件基线未更新，非本次提交引入，但会阻塞“静态检查全绿”的门禁表述。
3. **横屏只到 320×180 基础档**：`LANDSCAPE_PROFILE` scale=1，未做 1920×1080 上采样；需求口径已定 16:9 主用，实现补齐列入 Backlog。
4. **舞台式构图无 DSL 字段**：当前只有相机与接触点，景层/舞台平面尚未建模，属后续任务。
5. **Agent 类适配器均未实现执行**：Codex / Antigravity / 豆包 CLI 只登记契约，属预期，不是缺陷。

## 6. 风险提示

- 生产库虽已备份，但集成分支尚未部署到 8787；部署需单独窗口，避免与其它 AI 的验证冲突。
- `/api/usage` 现在会返回 `totalTokens=null`，任何依赖数字的前端/脚本需按 `tokensStatus` 分支处理。
- 集成分支体积较大（含证据与截图），推送前已确认未包含 runtime 数据库与密钥。
