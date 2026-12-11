# T1-2 最终验收摘要（2026-12-10）

## 结论

T1-2 的 BUG-01～BUG-05 已实际修复，新增单测、HTTP 集成、故障注入、历史兼容和运行管理回归均通过；正式根已从旧基线 `integ/arch-docs-e9-20261209` 切换到候选 `integ/p1-state-ready-20261210`，正式服务和 Windows 登录自启已完成迁移与手动触发验证。真实注销/登录场景未测试，历史库仍有一个真实 `PLAN_DSL_INVALID` error，不能宣称“生产历史零错误”。

正式根当前 HEAD：`a45adf5c95a71a043f027293936c8aa31692ae9b`（证据提交）。运行时状态代码在 `7eae3b98fe3765e7cfe0c70624cd1749364aa212` 加载，Studio/Ops 最近一次重启加载的是 `6df029c`；`a45adf5` 只新增验收证据与任务状态，不改变运行时逻辑。

## 基线、备份与切换

- 原正式根：`integ/arch-docs-e9-20261209` @ `1a1c0d21d3ea707eb27689ec2caa1a22652847b5`；8 个 tracked 修改和未跟踪报告已完整保存。
- 原 main：`e9e8000ee7e77bb019ffaba46ca1de44c4828a64`；P1 基点：`a5cf464d395e26b8f4405da91312faea1769afe7`。二者均为候选祖先。
- 主工作区未提交修改已提交到本地备份分支 `backup/main-worktree-20261210` @ `e23139e9cb5a3bc9494f5cb5ab944d24d037d6b6`；补丁和未跟踪文件另存。
- 备份根：`E:\抖音流水线-backups\deploy-20261210-124957`。包含：
  - 22 任务/6 项目/6 方案/8 剧本的 Studio SQLite `VACUUM INTO` 快照；
  - Ops SQLite 26 任务快照；
  - 18GB `.studio-runtime` 全量副本（99629 个文件，模型 54969 个文件）；
  - 主工作区补丁、未跟踪报告/旧 host 管理器、compose 与配置备份；
  - 迁移后数据库快照；`integrity_check=ok`。
- 备份 SHA 清单见 `backup-manifest.json`；不包含任何密钥明文。
- 正式切换前确认无 queued/running 生产任务；切换后 22 任务计数不变。
- 旧 `.studio-runtime` 的 Studio DB 仍是迁移前结构（直接只读报 `no such column: rev`）；正式启动时由 `openDatabase` 迁移补 `rev`。切换前后 22/6/6/8 条记录的 `record` 哈希完全一致，见 `history-integrity.json`。

## 正式服务与挂载

- 唯一服务管理入口：`E:\抖音流水线\stack.ps1`；`Start-Stack.ps1`、`Start-Daemon.ps1` 仅为兼容 shim。
- Studio 容器 `douyin-studio-studio-1`：镜像 `docker.n8n.io/n8nio/n8n`，compose 工作目录 `E:\抖音流水线`，挂载正式根到 `/project`、`.studio-runtime` 到 `/runtime`、`studio` 到 `/app`；监听 8787。
- Video 容器 `douyin-studio-studio-video-1`：`video-service:1.0.0`，8102；Portrait `douyin-studio-studio-portrait-1`：8110 容器网络；TTS `douyin-studio-studio-tts-1`：5000 容器网络。
- 宿主进程：Ops 8788、Review Runner 8791、Director 17861、llama-server 18080、Godot Renderer 18767；PID 与命令行见 `host-processes.json`。
- 11 端口健康全部 200：8787、8788、8791、17861、18080、18767、8101、8102、8110、5000、5678。详见 `port-health.json`。
- 8790、8795 均无监听；`studio-integ` 与旧 `video-service` 容器为 exited，未复活。
- `stack.ps1 doctor` exit 0，6 项检查全通过；`doctor.json`。
- `stack.ps1 test`：Node 105/105、Python 6/6；`stack-test.log`。

### Ops 读取回退

Studio 容器通过 Windows bind mount 读取 WAL 模式 `ops.sqlite` 会报 `disk I/O error`；这不是数据库损坏。正式读模型改为：优先只读 SQLite，失败时通过 `http://127.0.0.1:8788/internal/ops/tasks`（读取本机 `06_n8n调度/data/ops.token`）取同一任务摘要。Ops 摘要只暴露 `job_id/plan_version_id/project_id/director_task_id`。正式一致性 `ops-readable` 已 pass（26 个任务）；数据库直读仍显示该跨容器限制，作为已知环境约束记录。

## Windows 登录自启

- 计划任务 `DouyinStudio-HostServices` 已迁移为：
  - `Execute`: `C:\Users\10839\AppData\Local\Microsoft\WindowsApps\pwsh.exe`
  - `Arguments`: `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "E:\抖音流水线\host\stack-autostart.ps1" -Root "E:\抖音流水线"`
  - 触发器：用户 `XIANGZI\10839` 登录，延迟 `PT1M30S`；状态 Ready。
- 迁移前 XML、旧 `Autostart.ps1` 和 manifest 在 `.studio-runtime\backups\autostart-20261210-125516`；XML 已按 UTF-16LE 修正，回滚脚本在副本任务名上验证可恢复旧动作。
- `host\stack-autostart.ps1 -DryRun` 通过；`Start-ScheduledTask` 手动触发 `LastTaskResult=0`；未启动重复服务。
- **未执行真实注销/重新登录测试**；`autostart-task.json` 明确记录 `actual_logoff_login_tested=false`。
- 旧 `HostServices.ps1`、`Autostart.ps1`、`services.json`、旧 logs 已归档到 `.studio-runtime\legacy-host-manager-20261210`，不再有第二套活动管理器。

## 测试结果

| 范围 | 结果 |
|---|---|
| `state.unit` | 25/25 pass |
| `state.e2e`（fake pipeline，独立 SQLite） | 14/14 pass，`ok:true` |
| `state.consistency.e2e`（fake pipeline，独立 SQLite） | 17/17 pass，`ok:true` |
| `legacy.read`（生产库副本） | 4/4 pass，`ok:true` |
| `stack.ps1 test` Node | 105/105 pass |
| `stack.ps1 test` Python | 6/6 pass |
| `stack/test/run-negative.ps1` | 11/11 pass |
| `stack/test/run-launcher-secret.ps1` | 8/8 pass |
| n8n 工作流 | 19 条，failures `[]` |
| `stack.ps1 doctor` | exit 0，6/6 |
| `validate-tasks --strict-docs` | 通过，0 error |

HTTP 集成和一致性测试均明确使用 fake pipeline；不是真实动画生产验收。真实生产只做了只读查询和健康检查，没有人为触发新的生产任务。

## 生产只读状态

- Studio：22 jobs = 16 succeeded / 5 failed / 1 cancelled / 0 queued / 0 running；6 projects、6 plans、8 scripts。
- 项目状态：1 approved_release、1 needs_review、1 plan_review、2 scripted、1 empty；可发布产物 2 个。
- 真实 W5 样本 `55b059ca-1329-4bb1-b988-a1bbb4d7cc53`：`bound=true`、`releaseEligible=true`、项目 `approved_release`、`releasableArtifacts=1`。见 `job-55b059ca.json`、`project-pixel-postman.json`。
- 待审队列 14 条，主要是历史无项目/未绑定任务；没有因历史成功自动批准当前任务。
- 一致性：`ok=false`，57 conflicts；唯一 error 为历史方案 `PLAN_DSL_INVALID`（1 条），其余为 `JOB_PROJECT_UNLINKED` 14、`REVIEW_HUMAN_NOT_MIRRORED` 4、`OPS_LINK_MISSING` 5、`PLAN_PRODUCTION_ID_NOT_JOB` 3、`PLAN_VERSION_PARENT_GAP` 2 等 warn/info。历史错误只读展示，不回写、不删除。

## 回滚

- 代码：候选分支与旧分支 SHA 均保留；本地备份分支 `backup/main-worktree-20261210`；未 force push、未重写历史。
- 数据：切换前/后 `VACUUM INTO` 快照在备份根；恢复前先停服务，按 `database` 快照替换并启动旧代码。
- 自启：`host/rollback-autostart.ps1` 用备份 XML 重建旧任务；已在副本任务名 `DouyinStudio-HostServices-RollbackVerify2` 验证动作恢复，随后删除测试任务。
- 读模型降级：`STUDIO_STATE_MODEL=legacy` 时 `/api/state/*` 503、旧 `/api/jobs` 可用，已由 `state.e2e` 覆盖。
- 未做完整生产“切回旧分支+旧库”演练；不宣称已验证全链路回滚。

## 未验证、阻断与待确认

1. 真实注销/登录自启未测试；只验证计划任务动作和手动触发。
2. 历史 `PLAN_DSL_INVALID` 仍在只读一致性中报 error；按任务边界不修复历史库、不回写。
3. 4 条 `REVIEW_HUMAN_NOT_MIRRORED` 警告：Ops W5 已批准但 Studio 任务未镜像评审对象；真实 W5 仍按 Ops 权威绑定，不伪造 Studio 评审记录。历史无项目/未绑定任务保持待审。
4. Ops SQLite 跨 Windows bind mount 直读仍失败，正式依赖本机 Ops HTTP 回退；这是运行环境约束。
5. 完整生产回滚演练未执行，只验证自启 XML、读模型降级和备份完整性。
6. `POST /api/plans` 带非空 `jobId` 现在拒绝，调用方需先建方案再 `PUT` 关联；属于契约变化。
7. 外部文件产物与 SQLite 不具天然原子性；以 sha256/批次/历史归档和恢复对账为准。
8. `git push` 与远端 SHA 核对在证据提交后执行；本文件提交前尚未推送。

## 14 问回答

1. 五项是否全部修复：是，BUG-01～05 均有代码、测试、正式只读验证。
2. 人工审核是否严格绑定真实成片：是，严格 job_id + 成片 sha256/批次/时间；plan-only 仅 unbound 历史证据。
3. 当前版本与历史发布版本是否隔离：是，activeVersionId 聚合，历史只进 historyAlerts，发布资格精确到 job/成片。
4. 状态更新与事件是否原子：是，关键路径 SQLite 短事务；文件产物不冒充原子。
5. 能否拦截跨项目/跨方案错误关联：是，稳定错误码；历史错配只读报冲突。
6. 测试数：Node 165 项（25 单测 + 14 HTTP + 17 一致性 + 4 历史兼容 + 105 全量）、Python 6；HTTP 集成 31；负向 11；密钥 8。
7. 正式生产目录运行的完整 Git SHA：`a45adf5c95a71a043f027293936c8aa31692ae9b`（运行时状态代码 `7eae3b98fe3765e7cfe0c70624cd1749364aa212`，Studio/Ops 加载提交 `6df029c`）。
8. Windows 登录自启是否实际迁移：计划任务动作/触发器/XML 已迁移并手动触发成功；真实登录未测试。
9. 是否仍有两套独立服务管理器：否；唯一入口 `stack.ps1`，旧 HostServices 已归档。
10. 历史数据是否完整：22/6/6/8 记录哈希切换前后一致，Ops 26 任务；历史错误只读保留。
11. T1-2 是否具备最终验收条件：业务、集成、正式部署、自启迁移均具备；真实登录和完整回滚演练作为未验证项列明。
12. T1-3/T1-4 是否可基于同一提交启动：可以，`state_events` 字段和模型快照接口保持；本轮未提前开发。
13. 最终分支/集成分支/链接：`task/T1-2-state-authority`、`integ/p1-state-ready-20261210`、`https://github.com/xiangzi-666/-----`（推送后以远端 SHA 为准）。
14. 未验证/阻断/待人工确认：见上节 1～8。
