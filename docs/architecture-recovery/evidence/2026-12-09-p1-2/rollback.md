# T1-2 回滚方案

> 运行环境修复与业务状态重构分属独立提交，可单独 revert。没有破坏性数据库迁移。

## 1. 代码回滚

- 查看提交：`git -C E:\抖音流水线\.worktrees\T1-2 log --oneline`。
- 仅回滚运行环境：`git revert <infra-commit>`（`stack.ps1`、`Start-Daemon.ps1`、`stack/test/run-negative.ps1`、`host/*`）。
- 仅回滚业务状态：`git revert <feat-commit> <test-commit> <docs-commit>`；`studio/state.mjs`、`studio/businessState.mjs`、`studio/test/` 为新增文件，删除后即回到旧读法。
- 整体回到基线：`git checkout a5cf464d395e26b8f4405da91312faea1769afe7`（新分支操作，不强推、不重写历史）。

## 2. 读模型回退（不改代码）

设置环境变量 `STUDIO_STATE_MODEL=legacy` 并重启 Studio：

- `/api/state/meta` 返回 `enabled:false`；
- 其余 `/api/state/*` 返回 503；
- 旧 `/api/jobs`、`/api/projects` 正常工作。

E2E 已验证 503 + 旧 `/api/jobs` 200（`e2e-result.json`）。

## 3. 数据回滚

本轮没有删除表/列、没有删除历史任务/版本/证据、没有批量重写 JSON。正常代码回滚不需要恢复数据库。

如未来结构迁移失败：

1. 停止 Studio（确认 8787 无监听）。
2. 备份当前 `studio.sqlite*`、`ops.sqlite*`。
3. 用 `E:\抖音流水线\.studio-runtime\backups\t1-2-data-20261210-030145` 覆盖：
   - `studio.sqlite` + `studio.sqlite-wal` + `studio.sqlite-shm`
   - `ops.sqlite` + `ops.sqlite-wal` + `ops.sqlite-shm`
4. 启动 Studio，执行 `PRAGMA integrity_check` 与计数核对（Studio 22 jobs、Ops 25 tasks）。

备份 SHA256：Studio `224936DC...44EF2B`、Ops `AFAD498D...E56B4BB`；完整性 `ok`。

## 4. 登录自启回滚

- 若已执行 `install-stack-autostart.ps1 -Apply` 后失败：
  `pwsh -File E:\抖音流水线\host\rollback-autostart.ps1 -TaskName DouyinStudio-HostServices -BackupXml <备份目录>\task.xml`
- 本轮备份：`E:\抖音流水线\.studio-runtime\backups\autostart-20261210-025845\task.xml`（含 `Autostart.ps1`、`manifest.json`）。
- 回滚后核对任务动作、工作目录、用户、登录延迟 `PT1M30S`，并确认 `LastTaskResult=0`。
- 本轮**未修改**计划任务，所以正常情况无需此步。

## 5. 不做什么

- 不强制推送、不重写历史、不删除旧分支。
- 不自动合并 main、不切换正式生产版本。
- 不删除主工作区未提交文件（R2 已盘点保留）。
