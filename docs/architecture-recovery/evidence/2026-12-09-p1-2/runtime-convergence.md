# T1-2 运行环境遗留收口（R1/R2/R3）

> 状态：R1 **WAITING_APPROVAL**（正式生产根尚未切到 `stack.ps1`，未修改计划任务）；R2 **已盘点、未清理**；R3 **已吸收并测试通过**。三项与业务状态代码分开提交，可独立回滚。

## R1 Windows 登录自启收敛

### 已交付

- `host/stack-autostart.ps1`：唯一入口薄封装，只调用 `<正式根>\stack.ps1 up`，不维护第二套服务清单。
  - 拒绝 `.worktrees` 根（退出码 4 `REFUSED root-is-worktree`）。
  - 正式根缺少 `stack.ps1` 时退出码 3（`BLOCKED official-root-not-switched`）。
  - 单实例互斥 `Local\DouyinStudioStackAutostart`，重复登录/手动触发直接 SKIP。
  - Docker 未就绪时最多 6 次、每次间隔 15 秒；不是无限循环。
  - 日志写 `%LOCALAPPDATA%\DouyinStudio\logs\autostart.log`；稳定 pwsh 优先 `%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe`。
- `host/install-stack-autostart.ps1`：默认 dry-run，先导出计划任务 XML + `Autostart.ps1` + `manifest.json`；`-Apply` 才改任务，保留原登录触发器与延迟。
- `host/rollback-autostart.ps1`：按备份 XML 恢复任务。
- 旧管理器 `host/HostServices.ps1`、`services.json`、`Register-HostAutostart.ps1` **不删除**；主工作区原样保留，见 R2。

### 真实验证

| 场景 | 命令 | 结果 |
|---|---|---|
| 正式根 dry-run | `stack-autostart.ps1 -Root E:\抖音流水线 -DryRun` | exit 3，`BLOCKED official-root-not-switched` |
| worktree 拒绝 | `-Root E:\抖音流水线\.worktrees\T1-2 -DryRun` | exit 4，`REFUSED root-is-worktree` |
| 安装器正式根 | `install-stack-autostart.ps1 -Root E:\抖音流水线` | exit 3，未产生备份、未改任务 |
| 假根正路径 | `install-stack-autostart.ps1 -Root E:\t1-2-autostart-ok` | exit 0，备份 XML+manifest，PLAN action 指向稳定 `WindowsApps\pwsh.exe` |

### 备份（真实创建，只读导出）

`E:\抖音流水线\.studio-runtime\backups\autostart-20261210-025845`

- `task.xml`：现有 `DouyinStudio-HostServices` 完整定义
- `Autostart.ps1`：旧入口副本
- `manifest.json`：旧动作、工作目录、用户、登录延迟 `PT1M30S`、状态 `WAITING_APPROVAL`

### 当前计划任务（未修改）

- 名称 `DouyinStudio-HostServices`，状态 `Ready`，`LastTaskResult=0`
- 动作仍为 `cmd.exe /c ""...WindowsApps\pwsh.exe" ... -File "E:\抖音流水线\host\Autostart.ps1""`
- 工作目录 `E:\抖音流水线\host`，用户 `10839`，登录延迟 `PT1M30S`

### 为何不 apply

`E:\抖音流水线` **没有** `stack.ps1`（T1-1 尚未切换正式生产根）。若现在把任务指向 `<正式根>\host\stack-autostart.ps1`，该脚本会在登录时直接 exit 3，等于自启失效。因此保持原任务，只交付迁移/回滚脚本与备份；切换需人工确认“正式根已有 stack.ps1”。

**人工确认后的步骤**：确认正式根 `stack.ps1 up` 可用 → 运行 `install-stack-autostart.ps1 -Root E:\抖音流水线 -Apply` → 检查动作/触发器 → 注销/登录各测一次 → 失败用 `rollback-autostart.ps1 -BackupXml <上述 task.xml>`。

## R2 主工作区未提交成果

完整逐项分类见 `main-worktree-inventory.md`。结论：

- 8 个 tracked 修改已导出 `main-worktree.patch`（25627 字节，敏感词扫描无命中）；主工作区未清理、未回滚。
- `compose.yaml` 工作区内容与统一基点 `a5cf464` 一致（T1-1 已合并），不是新成果。
- `Start-Stack.ps1`、`README.md`、`运行与恢复说明.md` 是旧 Host Service Manager 路径，已被 T1-1 `stack.ps1` 取代；不吸收。
- `studio/Start-Studio.ps1` 主工作区版本**落后**于统一基点（少了 `ForceRecreate`、worker key 写法更旧）；不得反向覆盖。
- `Start-Daemon.ps1` 的 PID 指纹与陈旧 pid 清理已**部分吸收**；WMI cmd 包装未吸收。
- `启动调度适配器.ps1`、`studio/Start-Renderer.ps1` 的指纹预检与 R3 统一规则重复；保留在原文件，未合并。
- 未跟踪的 6 份报告、`docs/.../2026-09-hosting/`、旧 `host/` 管理器全部保留，不删除、不提交（可能含内部路径/日志）。

## R3 PID 身份校验

### 吸收逻辑

- `stack.ps1` 的 `Test-PidIdentity` 读取 `<pid>.json` sidecar，校验：
  - `pid` 与 pid 文件一致；
  - `created_at` 与进程创建时间差 ≤5 秒（超过判 `pid-reuse:start-time`）；
  - 进程映像名与 `command_line` 包含入口参数；
  - 不匹配返回 `pid-reuse:pid-mismatch` / `identity-mismatch`，`down` 拒绝结束该 PID。
- `Start-Daemon.ps1` 启动前删除旧 pid/pid.json；轮询用 CIM 校验映像+首个参数；成功后写 `{name,pid,image,created_at,command_line,launcher,recorded_by}` 四元指纹。
- 写入方唯一在 `Start-Daemon.ps1`，读取方唯一在 `stack.ps1`；`stack.ps1` 不再写第二份指纹。
- 主工作区 `启动调度适配器.ps1` / `Start-Renderer.ps1` 的旧预检保留但不合并，避免同一规则三处实现；统一启动路径由 `stack.ps1` → `Start-Daemon.ps1` 覆盖。

### 负向测试（真实执行）

`pwsh -File stack/test/run-negative.ps1`：**11/11 PASS**（`stack-negative.json`）

- `down-pid-reuse-fingerprint`：pid 文件指向复用 PID，sidecar `created_at` 不符 → exit 1，拒绝停止。
- `down-pid-reuse-no-kill`：被复用 PID 未被结束。
- `down-wrong-pid-identity` / `down-wrong-pid-no-kill`：同名/错误身份不结束。
- `down-stale-pid-port-busy`：陈旧 pid + 端口占用 → exit 1。
- `up-dependency-fail`、`down-docker-stop-nonzero`、`down-external-stop-fail`、`restart-fail-nonzero`、`down-port-still-busy` 保持 11 项不退化。

`stack/test/run-launcher-secret.ps1`：**8/8 PASS**，launcher 不落明文 envfile/keyfile 密钥。
