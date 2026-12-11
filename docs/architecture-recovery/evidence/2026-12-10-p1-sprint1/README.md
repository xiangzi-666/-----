# Sprint 1 · 工程集成与统一 AI 执行适配（2026-12-10）

本轮身份：高级后端工程师兼集成负责人。范围：把 T1-3（全链路可观测性）、T1-4（统一模型管理/能力探测/角色绑定）合并成一条可验收的 Sprint 1 基线，并补上统一 AI 执行适配层、修掉三处已知缺陷、更新需求基线与任务卡。

## 结论

- 集成分支 `integ/sprint-01-foundation` 已从统一基点 `f02b980` 建出，合并 T1-3 `63ec4b5`、T1-4 `0aa0b45`，冲突已解，全量测试 **148/148 通过**。
- 外部导演 Agent 在 `e880c84` 下可重复构建，测试 **64/64 通过**；`check:static` 的 K8「受保护文件基线」失败，属仓库基线过期，已入 Backlog。
- 统一执行适配层已落地：业务阶段只发 `ExecutionRequest`；`openai-compatible`、`llama-cpp`、`custom-endpoint` 可用，`codex`、`antigravity`、`豆包 CLI` 明确 `not_installed`，`agent-cli` 骨架 `unavailable`。
- 真实本地 llama.cpp 请求成功（qwen3-4b-instruct，40 tokens，564 ms），走的是 `llama-cpp` 适配器而不是旧直连。
- 正式库已备份并做恢复演练：studio 22 个任务、ops 26 个任务，`quick_check=ok`，副本可独立打开。

## 不能验证的项（如实记录）

- **端到端出片**：`17900`（渲染/合成）与 `8790`（旧视频服务）当前未启动，无法从新任务跑完整片。本轮只验证到读模型、诊断、模型执行与前端入口。
- **界面逐页截图**：只截了模型与 Agent 管理页的执行适配器区；新任务、审片、任务中心页未逐页取证。
- **未真实接入的适配器**：Codex / Antigravity / 豆包 CLI 本轮只登记语义与配置边界，未安装、未调用，也不伪造连接成功。

## 证据索引

| 文件 | 内容 |
|---|---|
| `requirements-baseline.md` | 本轮需求基线补充（16:9 横屏主用、抖音为发布渠道、二维像素、舞台式、竖屏可选） |
| `task-cards.md` | 任务卡、分支/工作树、依赖关系、验收口径 |
| `integration-report.md` | 合并过程、冲突处理、缺陷修复、测试与风险 |
| `acceptance.md` | 最小验收清单逐项结果 |
| `backlog.md` | 未完成项与建议排期 |
| `studio-tests.txt` | Studio 全量 148 项测试日志 |
| `director-build.txt` / `director-test.txt` / `director-static-check.txt` | 导演 Agent 在 `e880c84` 的构建、64 项测试、静态检查 |
| `smoke-readonly.json` | 生产库副本上的只读冒烟（读模型 / 诊断 / 适配器 / 用量） |
| `local-llama/result.json` | 真实 llama.cpp 请求结果（含 usage） |
| `diagnostics-production-runtime.json` / `diagnostics-isolated-runtime-before-fix.json` | 历史诊断「成片丢失」误判的前后对比 |
| `production-db-backup-manifest.json` | 正式库备份与恢复演练清单（含 sha256） |
| `screenshots/models-execution-adapters.png`、`ui-models-adapters.txt` | 模型页执行适配器区渲染结果 |

## 复现方式

```powershell
# 1. Studio 全量测试
cd E:\抖音流水线\.worktrees\sprint-01-foundation\studio
node --test

# 2. 真实本地 llama.cpp（需 127.0.0.1:18080 在线）
cd E:\抖音流水线\.worktrees\sprint-01-foundation
node docs\architecture-recovery\evidence\2026-12-10-p1-sprint1\tools\acceptance-local-llama.mjs

# 3. 只读冒烟（先以生产库副本启动新服务，端口 18994）
$env:PORT=18994; $env:STUDIO_BIND='127.0.0.1'; $env:STUDIO_RUNTIME='<runtime 副本>'; $env:STUDIO_PROJECT='E:\抖音流水线'
cd studio; node server.mjs
node docs\architecture-recovery\evidence\2026-12-10-p1-sprint1\tools\smoke-readonly.mjs

# 4. 正式库备份（只读源库，VACUUM INTO 到 .studio-runtime\backups）
$env:STUDIO_RUNTIME='E:\抖音流水线\.studio-runtime'
node docs\architecture-recovery\evidence\2026-12-10-p1-sprint1\tools\backup-production-db.mjs
```

> 冒烟与截图都要复制 `settings.key`，否则已封存的供应商密钥无法解密，模型页会显示 `Unsupported state or unable to authenticate data`。这是运行时密钥伴生文件，不是代码缺陷。
