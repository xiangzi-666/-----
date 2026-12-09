# T1-0 历史运行态与备份收敛 — 执行摘要

- 执行时间：2026-12-09 21:08–21:16 +0800
- 统一基点：`81f76b83a89a24cc7ffc84591ee1083f369f8c3b`（见 `base-sha.txt`）
- 分支：`task/T1-0-runtime-cleanup`；工作树：`E:\抖音流水线\.worktrees\T1-0`
  - 说明：任务文本的 `E:\抖音流水线.worktrees\T1-0` 按 `tasks.json` / 15 号开工卡统一为仓库内 `.worktrees/T1-0`，与已存在的 T1-1 工作树布局一致。
- 未合并 main，未改 `compose.yaml` / `stack.ps1` / `stack/**` / `studio/**` / 导演与契约源码 / 计划文档 / C 盘证据。

## 完成事项

1. C 盘历史证据只读盘点：2973 个文件、686 个目录；初始与收尾路径集合完全一致（0 新增 / 0 删除 / 0 移动）。原始指纹见 `c-drive-evidence-fingerprint.before.txt` / `.after.txt`，说明见 `c-drive-evidence-index.md`。
2. 评审证据根已切换至 E 盘正式 runtime `E:\抖音流水线\.studio-runtime\video`（与 `studio-video` 容器 `/data` 挂载一致）：配置改前留 `.bak`，diff、离线与真实运行验证见 `review-root-switch.md`、`review-config.diff`、`review-config-effective.txt`、`review-live-run.txt`。未重启任何服务。
3. 外部六仓全部建立非 E 盘备份（`D:\T1-0-backup-20261209\*.bundle`），并全部从 bundle 恢复到独立临时目录 `D:\T1-0-restore-drill-20261209\*`；六个仓的 `p0-20261209` commit 与 tree 均一致，`git fsck` 全部通过。见 `six-repos-backup.md`、`six-repos-backup-restore.txt`。
4. 8787 历史任务只读盘点：SQLite `jobs` 表 20 条（succeeded 16 / failed 3 / cancelled 1），创建时间 2026-12-07T19:15:56.113Z～2026-12-09T08:11:46.788Z；`.studio-runtime/jobs` 目录 64 个。未迁移、未删除、未修改。见 `legacy-jobs-inventory.md`。
5. 重复服务只读盘点：legacy `video-service`、容器 `studio-video`、8790 的拓扑/挂载/端口/调用方/证据格式对比见 `legacy-video-service.md`、`8790-stop.md`；`compose.yaml` 变更仅提交申请 `compose-change-request.md`。
6. 回归：`node --test` 85/85、`python studio/test_portrait_geometry.py` 6/6、`validate-tasks.mjs` 与 `--strict-docs` 均 0 error。见 `node-regression.tap`、`python-regression.txt`、`validate-tasks.txt`。

## 补充完成事项（22:01–22:04，Docker 恢复后）

7. **`startup-table-ready` 握手完成**：静态四项全部满足；在 T1-1 worktree 实际执行 `stack.ps1 up`（Windows PowerShell 5.1），legacy `video-service` 的 `StartedAt` 前后均为 `2026-12-09T13:24:22.205851295Z`。`up` 进程最终退出码 1，原因是 `review-runner-8791` WMI 启动失败（ReturnValue=8），发生在 up 路径之后，与 legacy 未被重启无关，属 T1-1 后续项。见 `handshake-check.md`、`handshake-dynamic-check.txt`。
8. **停机已执行且可回滚**：22:03:11 执行 `docker stop video-service`（Exited 143）与 `docker update --restart=no studio-integ-20261209; docker stop studio-integ-20261209`（Exited 137）。容器、镜像、挂载与数据库全部保留，停机前后 inspect 已脱敏留证。见 `stop-execution.txt`、`*-pre-stop-inspect.redacted.json`、`*-post-stop-inspect.redacted.json`。
9. **8787 实时验收通过**：停机后 `/api/health/layers` 返回 `ready=true`、`blockedServices=[]`、5 层服务 ready；8790 与宿主 8102 均不再监听。停机前两库 job 均为终态（8787 20 条、8790 24 条，nonterminal=[]）。C 盘最终路径集合仍为 2973 条、差异 0（`c-drive-evidence-fingerprint.final.txt`）。

## 补充完成事项（2026-12-10 00:12–00:16，环境再次恢复后）

10. **T1-1 已实施 compose 变更申请**：`studio-video` 发布宿主 `127.0.0.1:8102`（compose.yaml 现含注释引用本任务申请文件）；legacy `video-service` 保持 `Exited (143)` 未被重启。
11. **评审根修正并完成真实写盘验证**：确认 `studio-video` 的 `/data` 挂载为 `E:\抖音流水线\.studio-runtime\video` 后，将评审根由初设的 `review-evidence` 修正为该目录（仍在 E 盘、无 C 盘路径）；随后用受控异常样本跑通真实 L1 评审（6 job 全部 succeeded），新证据落在 `E:\抖音流水线\.studio-runtime\video\analysis\review\2127f7f0\`，sidecar 路径映射 method=mount、全部指向 E 盘；C 盘指纹复核仍为 2973 条、diff 0。见 `review-root-switch.md`、`review-live-run.txt`、`live-run-commands.txt`。
12. **8790 状态变化（T1-1 并行动作，非 T1-0 操作）**：T1-0 于 22:03 停用后，T1-1 在 22:16 将其作为 `legacy-validation-instance` 重新启动（`/app` 改挂主仓 `studio` 只读，restart=no 保持；T1-1 证据 `handshake-dynamic.json` 将其列为 `managed=false, group=legacy-validation-instance` 且 StartedAt 前后一致）。T1-0 未再次停机，避免与 T1-1 的串行窗口冲突；停机证据与本说明并存，最终归属由集成负责人裁决。

## 未完成 / 阻塞事项

1. **8790 最终状态需集成裁决**：T1-0 的任务卡验收为“已停且 restart=no 并留 inspect”（已达成并留证）；T1-1 随后按其验证流程将其作为 validation instance 重启。两者不矛盾但状态互斥，需在 T1-1 完成验证后由其按计划再次停用或由集成负责人确认保留口径；T1-0 不再单方面操作共享容器。
2. **T1-1 的 `stack.ps1 up` 曾退出码 1**：`review-runner-8791` WMI 失败；00:12 复测时 8791 已在监听（200），T1-1 侧问题已由其自行恢复，T1-0 未介入。
3. GitHub 网络在 21:11 曾短暂不可用，21:17 恢复；两次提交均已推送并核对远端 HEAD。未合并 main、未改计划。

## 环境实际变化

- 修改 `E:\AnimationLab\review-runtime\config\review.config.json` 两个路径字段（最终指向 `E:\抖音流水线\.studio-runtime\video`，保留 C 盘版 `.bak`）。
- E 盘正式 runtime 新增评审产物：`review-fixtures/`（6 个受控样本）、`videos/review-fixtures/*.mp4`、`analysis/review/2127f7f0/` 及 `E:\AnimationLab\review-runtime\out\` 下的报告；全部为本次验证新增，不覆盖历史数据。
- 新建 D 盘备份与恢复演练目录；**停止但不删除** `video-service`（仍 Exited 143）；`studio-integ-20261209` 由 T1-1 于 22:16 作为 validation instance 重启（restart=no）。
- 空目录 `E:\抖音流水线\.studio-runtime\review-evidence` 删除被沙箱安全删除机制拦截，保留为空、无副作用。
- C 盘证据文件数/路径未变；`state/jobs.db-shm` 的 mtime 因只读 SQLite 连接发生一次元数据变化（32768 字节不变），详见 `c-drive-evidence-index.md`。

## 回滚

见 `rollback-plan.md`；核心为恢复 `review.config.json.bak`、按原命令启动保留的容器，不删除历史数据。
