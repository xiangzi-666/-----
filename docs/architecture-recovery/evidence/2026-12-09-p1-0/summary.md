# T1-0 历史运行态与备份收敛 — 执行摘要

- 执行时间：2026-12-09 21:08–21:16 +0800
- 统一基点：`81f76b83a89a24cc7ffc84591ee1083f369f8c3b`（见 `base-sha.txt`）
- 分支：`task/T1-0-runtime-cleanup`；工作树：`E:\抖音流水线\.worktrees\T1-0`
  - 说明：任务文本的 `E:\抖音流水线.worktrees\T1-0` 按 `tasks.json` / 15 号开工卡统一为仓库内 `.worktrees/T1-0`，与已存在的 T1-1 工作树布局一致。
- 未合并 main，未改 `compose.yaml` / `stack.ps1` / `stack/**` / `studio/**` / 导演与契约源码 / 计划文档 / C 盘证据。

## 完成事项

1. C 盘历史证据只读盘点：2973 个文件、686 个目录；初始与收尾路径集合完全一致（0 新增 / 0 删除 / 0 移动）。原始指纹见 `c-drive-evidence-fingerprint.before.txt` / `.after.txt`，说明见 `c-drive-evidence-index.md`。
2. 评审证据根已切换至 `E:\抖音流水线\.studio-runtime\review-evidence`：配置改前留 `.bak`，diff 与离线生效验证见 `review-root-switch.md`、`review-config.diff`、`review-config-effective.txt`。未重启任何服务。
3. 外部六仓全部建立非 E 盘备份（`D:\T1-0-backup-20261209\*.bundle`），并全部从 bundle 恢复到独立临时目录 `D:\T1-0-restore-drill-20261209\*`；六个仓的 `p0-20261209` commit 与 tree 均一致，`git fsck` 全部通过。见 `six-repos-backup.md`、`six-repos-backup-restore.txt`。
4. 8787 历史任务只读盘点：SQLite `jobs` 表 20 条（succeeded 16 / failed 3 / cancelled 1），创建时间 2026-12-07T19:15:56.113Z～2026-12-09T08:11:46.788Z；`.studio-runtime/jobs` 目录 64 个。未迁移、未删除、未修改。见 `legacy-jobs-inventory.md`。
5. 重复服务只读盘点：legacy `video-service`、容器 `studio-video`、8790 的拓扑/挂载/端口/调用方/证据格式对比见 `legacy-video-service.md`、`8790-stop.md`；`compose.yaml` 变更仅提交申请 `compose-change-request.md`。
6. 回归：`node --test` 85/85、`python studio/test_portrait_geometry.py` 6/6、`validate-tasks.mjs` 与 `--strict-docs` 均 0 error。见 `node-regression.tap`、`python-regression.txt`、`validate-tasks.txt`。

## 补充完成事项（22:01–22:04，Docker 恢复后）

7. **`startup-table-ready` 握手完成**：静态四项全部满足；在 T1-1 worktree 实际执行 `stack.ps1 up`（Windows PowerShell 5.1），legacy `video-service` 的 `StartedAt` 前后均为 `2026-12-09T13:24:22.205851295Z`。`up` 进程最终退出码 1，原因是 `review-runner-8791` WMI 启动失败（ReturnValue=8），发生在 up 路径之后，与 legacy 未被重启无关，属 T1-1 后续项。见 `handshake-check.md`、`handshake-dynamic-check.txt`。
8. **停机已执行且可回滚**：22:03:11 执行 `docker stop video-service`（Exited 143）与 `docker update --restart=no studio-integ-20261209; docker stop studio-integ-20261209`（Exited 137）。容器、镜像、挂载与数据库全部保留，停机前后 inspect 已脱敏留证。见 `stop-execution.txt`、`*-pre-stop-inspect.redacted.json`、`*-post-stop-inspect.redacted.json`。
9. **8787 实时验收通过**：停机后 `/api/health/layers` 返回 `ready=true`、`blockedServices=[]`、5 层服务 ready；8790 与宿主 8102 均不再监听。停机前两库 job 均为终态（8787 20 条、8790 24 条，nonterminal=[]）。C 盘最终路径集合仍为 2973 条、差异 0（`c-drive-evidence-fingerprint.final.txt`）。

## 未完成 / 阻塞事项

1. **评审根真实写盘验证未完成**：`review-runtime` 仍以 `http://127.0.0.1:8102` 为 `base_url`，legacy 停止后该宿主端口无监听；且 8791 review runner 未启动（WMI 失败）。需 T1-1 实施 `compose-change-request.md` 或等效方案后，协同跑一次真实评审任务，确认新证据落 E 盘。本任务已完成配置切换与离线生效验证，未重启服务。
2. **T1-1 的 `stack.ps1 up` 退出码 1**：`review-runner-8791` 启动失败（ReturnValue=8），非 T1-0 文件边界内问题，T1-0 未修改其脚本；已原样记录供 T1-1 接手。
3. **GitHub 网络曾短暂不可用**：21:11 `ls-remote` 报 443 连接失败；21:17 恢复。T1-0 提交已推送并核对远端 HEAD；未合并 main、未改计划。

## 环境实际变化

- 修改 `E:\AnimationLab\review-runtime\config\review.config.json` 两个路径字段（保留 `.bak`）。
- 新建空目录 `E:\抖音流水线\.studio-runtime\review-evidence\videos\review-staging`，尚未写入新证据。
- 新建 D 盘备份与恢复演练目录；**停止但不删除** `video-service` 与 `studio-integ-20261209` 容器，镜像与全部历史数据保留。
- C 盘证据文件数/路径未变；`state/jobs.db-shm` 的 mtime 因只读 SQLite 连接发生一次元数据变化（32768 字节不变），详见 `c-drive-evidence-index.md`。

## 回滚

见 `rollback-plan.md`；核心为恢复 `review.config.json.bak`、按原命令启动保留的容器，不删除历史数据。
