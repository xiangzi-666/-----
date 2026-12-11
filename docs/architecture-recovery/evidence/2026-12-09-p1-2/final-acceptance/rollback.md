# 回滚方案（T1-2 正式切换）

## 代码回滚

1. 确认无 queued/running 生产任务：`stack.ps1 status --json`，`GET /api/jobs` 无 queued/running。
2. 停止当前栈：`pwsh -NoProfile -ExecutionPolicy Bypass -File E:\抖音流水线\stack.ps1 down`。
3. 切回旧正式分支：

```powershell
cd E:\抖音流水线
git switch integ/arch-docs-e9-20261209   # 1a1c0d21d3ea707eb27689ec2caa1a22652847b5
```

4. 旧分支没有统一的 `stack.ps1`，按旧 `Start-Stack.ps1` / 旧 `Start-Daemon.ps1` 启动；启动前把旧自启 XML 恢复到 `DouyinStudio-HostServices`。
5. 若只需回滚本次状态修复、不回到旧分支，可 checkout `7eae3b9` 之前的候选提交并重启 Studio/Ops；数据库新增的 `rev` 列向后兼容，不需要删列。

## 数据回滚

切换前快照：`E:\抖音流水线-backups\deploy-20261210-124957\database\`；切换后快照：`...\database-after-switch\`。

```powershell
# 先停服务，保留当前库为 .bak，再恢复
Copy-Item E:\抖音流水线\.studio-runtime\studio.sqlite E:\抖音流水线\.studio-runtime\studio.sqlite.bak-<stamp>
Copy-Item E:\抖音流水线-backups\deploy-20261210-124957\database\studio.sqlite E:\抖音流水线\.studio-runtime\studio.sqlite
Copy-Item E:\抖音流水线-backups\deploy-20261210-124957\database\ops.sqlite E:\抖音流水线\06_n8n调度\data\ops.sqlite
```

`studio.sqlite` 旧快照没有 `rev` 列，旧代码可读；新代码启动时会自动迁移。恢复后必须重新运行 `legacy.read` 和 `/api/state/consistency`，确认 22/6/6/8 条历史记录和 Ops 26 任务。

## 自启回滚

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File E:\抖音流水线\host\rollback-autostart.ps1 `
  -BackupXml E:\抖音流水线\.studio-runtime\backups\autostart-20261210-125516\task.xml `
  -TaskName DouyinStudio-HostServices
```

已在副本任务名 `DouyinStudio-HostServices-RollbackVerify2` 验证：恢复动作 `cmd.exe /c ... host\Autostart.ps1`，随后删除验证任务。备份 XML 必须保持 UTF-16LE，不能改成 UTF-8。

## 读模型降级

`STUDIO_STATE_MODEL=legacy` 时 `/api/state/*` 除 meta 外返回 503，旧 `/api/jobs`、`/api/projects` 保持可用；`state.e2e` 已覆盖。Studio 容器仍挂载正式根与 `.studio-runtime`，评审证据继续写 E 盘 runtime。

## 未验证项

未执行完整“停生产 → 旧分支 → 旧库 → 旧自启 → 再切回”的生产级回滚演练；以上命令和组件分别验证过，不能宣称全链路演练通过。
