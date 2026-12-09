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

## 未完成 / 阻塞事项

1. **`startup-table-ready` 握手未完成 → WAITING_HANDSHAKE（STATIC PASS / DYNAMIC BLOCKED）**。T1-1 于 21:15:45 提交并推送 `4e9849d6d969889e9456a92b2bb863384c041061`；静态复跑 PASS（`managed=false`、生产表/up_order 不含禁用项、脚本退出码 0），但其自身证据声明动态 `stack.ps1 up` 前后 `StartedAt` 对比未执行（Docker 不可用、`pwsh.exe NOT FOUND`）。因此不得执行 legacy / 8790 停机。见 `handshake-check.md`、`handshake-static-rerun.json`、`handshake-final.txt`。
2. **共享运行环境不可用**：21:10–21:17 多次探测 Docker API 均失败（npipe 不存在），8787 / 8790 / 8102 均无监听。按任务约束不自行启动 Docker 或重启服务，等待 T1-1 明确交接。因此 8787 `ready=true` 的实时验收、评审根切换后的真实跑数验证、停机后验证均待补。P0 时点健康快照为 ready=true，见 `container-snapshots-summary.txt` 与 P0 证据引用。
3. **GitHub 网络曾短暂不可用**：21:11 `ls-remote` 报 443 连接失败；21:17 恢复，`origin/task/T1-1-stack-manager` 可解析。T1-0 的提交与推送结果以最终交付段落为准；不得因此合并 main 或改写计划。

## 环境实际变化

- 仅修改 `E:\AnimationLab\review-runtime\config\review.config.json` 的两个路径字段（保留 `.bak`）。
- 新建空目录 `E:\抖音流水线\.studio-runtime\review-evidence\videos\review-staging`，尚未写入新证据。
- 新建 D 盘备份与恢复演练目录；未删除任何容器、镜像、数据库或历史数据。
- C 盘证据文件内容/路径未变；`state/jobs.db-shm` 的 mtime 因只读 SQLite 连接发生一次元数据变化（32768 字节不变），详见 `c-drive-evidence-index.md`。

## 回滚

见 `rollback-plan.md`；核心为恢复 `review.config.json.bak`、按原命令启动保留的容器，不删除历史数据。
