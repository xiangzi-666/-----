# T1-2 总览与验收结论

> 生成时间：2026-12-10（Asia/Shanghai）。分支 `task/T1-2-state-authority`，基点 `a5cf464d395e26b8f4405da91312faea1769afe7`。
> 结论：**核心业务状态/读模型/一致性测试完成**；**R1 实际切换 WAITING_APPROVAL**；**R2 只盘点未清理**；**R3 已吸收并测试通过**。未执行真实原创动画生产，受控执行器结论已明确标注。

## 1. 之前存在的业务状态冲突

- 22 个 Studio 任务中 14 个无 `projectId`，历史任务无法归属项目，旧接口只能显示孤立任务。
- 3 个方案的 `productionId` 被当成任务/生产 ID 使用：2 个等于 `projectId`，1 个为 `qa-independent-20261208`，与 Studio jobId 无关系。
- 15 个 `succeeded` 任务没有任何评审记录，却被旧逻辑显示为“完成”。
- 1 个取消任务仍保留 `direct=succeeded`，旧逻辑没有“取消但部分成功”的表达。
- 132 个阶段没有 `attempt`、22 个任务没有 `rev`，重试/并发写入无法区分历史与当前。
- Ops 25 条任务、Director 35 个任务与 Studio 仅 3 个方案可通过 `directorTaskId` 关联；存在多套“任务状态”但无对账。
- 读入口会在 `loadJob()` 里裸写 `reapStalled`，读操作可能覆盖并发写入。

## 2. 现在每类数据由谁写、谁读

| 数据 | 写入方 | 读取方 |
|---|---|---|
| 项目/剧本/方案/任务/阶段/技术评审 | Studio（`projects.mjs`/`server.mjs`，rev CAS + 事件） | Studio `/api/state/*`、旧 `/api/*` |
| 人工终审 | Ops W5 `confirm.decision`（唯一写入点；当前不镜像 Studio） | Studio 读模型按 `job_id` 强关联只读映射 |
| 工作流执行记录 | Ops | Studio 只读，不提供最终业务状态 |
| 导演创作过程 | Director | Studio 只读观察，按 `directorTaskId` 关联 |
| 产物 | 生产执行器写文件 | Studio 只 `stat` 存在性；不代表审核通过 |
| 业务事件 | Studio `appendEvent` | `/api/state/events`、任务历史 |

完整表见 `state-authority.md`。

## 3. 本轮实际实现

1. 新增 `studio/businessState.mjs`：任务/版本/项目九态/十态、评审三轴、镜头投影、冲突扫描纯函数。
2. 新增 `studio/state.mjs`：统一读模型 v1，按强 ID 关联 Ops/Director/产物，输出 `refs/state/artifacts/links/history/conflicts`。
3. `studio/db.mjs`：`rev` 增量列、`saveVersioned` CAS、`state_events` 追加表。
4. `studio/projects.mjs`：方案状态机、`(projectId,directorTaskId)` 幂等、409 冲突、事件。
5. `studio/server.mjs`：任务幂等键项目作用域、阶段 `attempt`/重复回调 reused/迟到丢弃、retry 历史、启动恢复、`reapStalled` CAS、状态路由、legacy 开关、错误响应带 `code/currentRev`。
6. `studio/test/*`：15 项状态单测、14 项真实 HTTP 集成、4 项生产库兼容读、受控 fake pipeline。
7. `stack.ps1` / `Start-Daemon.ps1` / `stack/test/run-negative.ps1`：PID 四元指纹、陈旧 pid 清理、11 项负向测试。
8. `host/stack-autostart.ps1` / `install-stack-autostart.ps1` / `rollback-autostart.ps1`：登录自启薄封装、迁移、回滚；未 apply。

## 4. 关联正确性

- 项目 `2ff1f6b8...` → 剧本 `155af4fe...` → 方案 `ba6628d4...` → 任务 `55b059ca...` → Ops W4/W5：读模型 `needs_review`（人工未终审），不误报 `approved`。
- 历史无项目任务 `0dbf74cf...`：`projectId=null`、`versionId=null`、`needs_review`，冲突 `JOB_PROJECT_UNLINKED`。
- 历史 `productionId=qa-independent-20261208` 方案：报 `PLAN_PRODUCTION_ID_NOT_JOB`，不当 jobId。
- 两项目隔离、跨项目幂等 409、同项目多任务/多版本不串联：E2E 14/14 PASS。

## 5. 测试结果（真实执行）

| 测试 | 结果 | 证据 |
|---|---|---|
| Node 全量回归（含 15 项状态单测） | **120/120 PASS** | `regression-tests.txt` |
| Python 6 项 | **6/6 PASS** | `regression-tests.txt` |
| 任务计划 + strict-docs | **0 error** | `regression-tests.txt` |
| n8n 导出 19 条 | **PASS，count=19，findings=[]** | `n8n-workflow-export.json` |
| 真实 HTTP 集成（fake pipeline） | **14/14 PASS** | `e2e-result.json`、`consistency-tests.json`、`concurrency-tests.json` |
| 生产库兼容读 | **4/4 PASS** | `legacy-read.json` |
| 统一运行管理器负向 | **11/11 PASS** | `stack-negative.json` |
| launcher 密钥 | **8/8 PASS** | `regression-tests.txt` |
| 生产库盘点前后 | 计数完全一致（22 jobs/6 projects/6 plans/8 scripts） | `live-state-diff.json` |
| 备份完整性 | Studio `ok`、Ops `ok`（22/25 行） | 备份 `manifest.json` |

**边界**：E2E 使用 `STUDIO_TEST_PIPELINE=fake` 的受控执行器，验证的是真实 HTTP + SQLite 状态机，不是真实动画生产；W4 导演 DSL 失败仍按 `failed/partial` 记录，不显示成功。真实原创动画生产本轮未执行。

## 6. Windows 自启

- 新入口已交付、dry-run 通过：正式根 exit 3、worktree exit 4、假根正路径 exit 0。
- 现有任务 `DouyinStudio-HostServices` **未修改**，仍指向旧 `host\Autostart.ps1`；备份在 `.studio-runtime\backups\autostart-20261210-025845`。
- **WAITING_APPROVAL**：`E:\抖音流水线` 没有 `stack.ps1`，正式根未切到统一启动器。切换步骤见 `runtime-convergence.md`。

## 7. 待人工确认 / 未解决

- **WAITING_APPROVAL**：正式根切 `stack.ps1` 后，执行 `install-stack-autostart.ps1 -Apply`；本轮不 apply、不注销/登录测试。
- **未执行**：真实原创动画生产（W4 导演 DSL 仍可能失败）；本轮只保证失败可记录、可归属、可恢复。
- **设计限制**：Ops W5 人工结论尚未镜像到 Studio；读模型报 `REVIEW_HUMAN_NOT_MIRRORED`，后续需要 W5→Studio 单向镜像或明确接受只读映射。
- **R2 未清理**：主工作区 8 个 tracked 修改、6 份报告、旧 `host/` 全部保留；旧管理器是否归档由 T1-1/后续决定。
- **镜头级产物/返工**：P3 才实现，当前 `productionArtifacts:[]`，不伪造。
- **未推送前**：Git 提交/推送见 `git-verification.json`；推送后需核对远端 HEAD、Tree、main 未变。

## 8. T1-3 / T1-4 前置条件

- T1-3：`state_events` 字段与 16 类事件已冻结，`executionId/stage/attempt/errorCode` 可直接聚合；无需新建第二套事件表。**具备**（埋点/统计本身未实现）。
- T1-4：模型配置边界、任务 `config` 快照、读模型只读约束已写入 `api-contract.md`；**具备**（模型管理重构未做）。
- T1-5：`/api/state/*` 可提供项目→版本→镜头→任务四层真实数据；镜头产物仍为 P3 占位，**UI 不应显示为已完成**。
