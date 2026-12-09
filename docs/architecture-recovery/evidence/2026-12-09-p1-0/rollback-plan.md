# T1-0 回滚方案

本任务已按握手结果停止两个容器，但未删除任何容器/镜像/数据。以下按 `tasks.json.rollback` 与本任务实际变更列出可执行回滚。

## 1. 评审配置

```powershell
Copy-Item -LiteralPath 'E:\AnimationLab\review-runtime\config\review.config.json.bak' `
  -Destination 'E:\AnimationLab\review-runtime\config\review.config.json' -Force
```

## 2. 本任务新增 Git 文件

`tools/backup/` 下新增文件数为 0（见 `backup-files.txt`）。证据目录文件为交付物，不因回滚删除；如需撤销提交，仅回退本任务提交，不碰其他分支。

## 3. 容器（22:03 已实际停机；以下为可执行回滚）

```powershell
docker start video-service
docker update --restart=unless-stopped studio-integ-20261209
docker start studio-integ-20261209
```

停机实况：`video-service` 原重启策略 `unless-stopped`、状态 `exited (143)`；`studio-integ-20261209` 原策略 `no`、状态 `exited (137)`，执行 `docker stop` 前已显式 `docker update --restart=no`。两容器 Id、镜像、挂载与数据均未变化。回滚前确认 8102/8790 端口无冲突；若 T1-1 已发布 `studio-video` 到 8102，须先协调释放端口。

## 4. 禁止项

- 不递归删除 `docs/`、`06_n8n调度/` 等共享目录；
- 不删除 C 盘历史证据、不移动 `p0-20261209` 标签；
- 不删除容器、镜像、`E:\验收_2026-12-09\runtime`、`.studio-runtime`；
- 不做 `git reset --hard`、`git clean -fd` 或强制推送。
