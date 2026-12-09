# startup-table-ready 中间交付证据（静态通过 / 动态待复跑）

> 状态：**STATIC PASS，DYNAMIC BLOCKED**。本节点尚未满足握手验收条件；T1-0 在动态检查通过前不得停止 legacy `video-service` 或 8790。
> 工作目录：`E:\抖音流水线\.worktrees\T1-1`（分支 `task/T1-1-stack-manager`，基点 `81f76b83a89a24cc7ffc84591ee1083f369f8c3b`）。

## 1. 基点与隔离

```powershell
git -C E:\抖音流水线\.worktrees\T1-1 rev-parse --abbrev-ref HEAD
git -C E:\抖音流水线\.worktrees\T1-1 rev-parse HEAD
git -C E:\抖音流水线\.worktrees\T1-1 cat-file -e 81f76b83a89a24cc7ffc84591ee1083f369f8c3b^{commit}
```

实际输出：

```text
task/T1-1-stack-manager
81f76b83a89a24cc7ffc84591ee1083f369f8c3b
(exit 0)
```

`base-sha.txt` 已写入本证据目录，内容：

```text
81f76b83a89a24cc7ffc84591ee1083f369f8c3b
```

代码根与正式 runtime 根已分离：

- 代码根：`E:/抖音流水线/.worktrees/T1-1`
- `stack/ports.json.runtime_root`：`E:/抖音流水线`
- 官方 compose：`E:/抖音流水线/compose.yaml`
- 检查 `E:\抖音流水线\.worktrees\T1-1\.studio-runtime`：`WORKTREE_RUNTIME_ABSENT`

结论：`stack.ps1 ports --json` 从 worktree 执行后没有创建第二套 runtime，也没有把 worktree 路径写进服务挂载。

## 2. 静态启动表验证（PASS）

命令：

```powershell
Set-Location E:\抖音流水线\.worktrees\T1-1
& 'C:\Program Files\nodejs\node.exe' .\06_n8n调度\verify\verify-startup-table.mjs --json --out .\docs\architecture-recovery\evidence\2026-12-09-p1-1\startup-table-static.json
```

退出码：`0`。`startup-table-static.json` 关键字段：

```json
{
  "result": "PASS",
  "video_service_managed": false,
  "forbidden_hits": [],
  "production_services": ["studio-video", "studio", "studio-renderer", "review-runner-8791", "model", "director", "ops"],
  "up_order": ["studio-video", "studio", "studio-renderer", "review-runner-8791", "model", "director", "ops"],
  "failures": []
}
```

验证脚本检查了 `stack.ps1` 的 `# BEGIN UP PATH` / `# END UP PATH` 区间，以及间接启动脚本 `Start-Stack.ps1`、`Start-Daemon.ps1`、`studio/Start-Studio.ps1`、`studio/Start-Renderer.ps1`、`06_n8n调度/启动调度适配器.ps1`。`studio/Start-Studio.ps1` 的依赖列表已移除 legacy `video-service`，仅保留 `asset-service` 与 `n8n` 作为外部依赖；`up` 路径不再包含 legacy 或 8790 标记。

`stack.ps1 ports --json` 实际输出确认：`video-service.managed=false`、`studio-integ-20261209.managed=false`，且 `production_services`/`up_order` 不含 `video-service`、`studio-integ-20261209`、`8790`。

## 3. 动态验证（BLOCKED，未完成握手）

握手要求的命令：

```powershell
docker inspect -f '{{.State.StartedAt}}' video-service   # T0
pwsh -File .\stack.ps1 up
docker inspect -f '{{.State.StartedAt}}' video-service   # T1，必须等于 T0
```

本次会话实测阻断：

```text
docker : failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine; check if the path is correct
 and if the daemon is running: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.
```

```text
pwsh.exe NOT FOUND
```

进一步核对：Docker 上下文 `desktop-linux` 指向 `npipe:////./pipe/dockerDesktopLinuxEngine`，但命名管道不存在；`wsl.exe` 被执行策略列入黑名单，无法用它启动 Docker Desktop 后端。因此本次没有执行 `stack.ps1 up`，也没有取得 legacy `StartedAt` 的 T0/T1 值。

**由于缺少动态证据，本节点不能判定为完成，T1-0 的停机动作保持锁定。**

## 4. 未产生第二套生产实例

- 没有执行 `docker compose up`、`docker start`、`docker stop` 或任何服务停机/重启。
- 没有向 `E:\抖音流水线\.worktrees\T1-1\.studio-runtime` 写入 PID/日志。
- 未提供 `--include-external`，外部服务没有被触碰。
- 正式 runtime PID 在本次操作前后保持一致：

```text
director.pid=29320
model.pid=15680
renderer.pid=27788
ops.pid=10136
```

## 5. 恢复环境后的复跑步骤（T1-0 必须执行）

在 Docker 引擎可用且安装 PowerShell 7 后，从 `E:\抖音流水线\.worktrees\T1-1` 执行：

```powershell
Set-Location E:\抖音流水线\.worktrees\T1-1
$node = 'C:\Program Files\nodejs\node.exe'
& $node .\06_n8n调度\verify\verify-startup-table.mjs --json
# 期望 exit 0 且 result=PASS

pwsh -File .\stack.ps1 ports --json
# 期望 video-service.managed=false；production/up_order 不含 8790、studio-integ-20261209、video-service

$t0 = docker inspect -f '{{.State.StartedAt}}' video-service
pwsh -File .\stack.ps1 up
$t1 = docker inspect -f '{{.State.StartedAt}}' video-service
if ($t0 -ne $t1) { throw 'legacy video-service 被重新启动，握手失败' }
```

只有以上全部通过，并把 T0/T1 实际值写入本目录后，T1-0 才能停止 legacy 与 8790。

## 6. 回滚

只回滚本任务新增或修改的文件：

```powershell
$base = (Get-Content E:\抖音流水线\docs\architecture-recovery\evidence\2026-12-09-p1-1\base-sha.txt).Trim()
git -C E:\抖音流水线 restore --source=$base -- Start-Stack.ps1 Start-Daemon.ps1 studio/Start-Studio.ps1 studio/Start-Renderer.ps1
Remove-Item -LiteralPath E:\抖音流水线\stack.ps1 -Force
Remove-Item -LiteralPath E:\抖音流水线\stack -Recurse -Force
Remove-Item -LiteralPath E:\抖音流水线\06_n8n调度\verify\verify-startup-table.mjs -Force
```

## 7. 2026-12-09 21:14 后重试记录（仍 BLOCKED）

用户反馈 Docker 已恢复后实测：

- `docker info` 曾返回 ServerVersion `29.10.1`；`pwsh.exe` 可用，版本 `7.7.1`。
- 当时容器 `video-service`、`studio-integ-20261209` 均为 running，且 T1-0 的 `8790-stop.md` / `legacy-video-service.md` 明确标注 **WAITING_HANDSHAKE，未执行停机**。
- 官方 `studio/.env` 缺 `REVIEW_RUNNER_TOKEN`；已从既有 P0 备份 `container-8790.before-reswitch.json` 恢复同名原值（未打印、未轮换），并移除 `.env` 首行 BOM。
- 再次尝试采集 T0 并执行 `pwsh -File stack.ps1 up` 时，Docker Desktop 引擎再次掉线，`docker inspect` 与 `stack.ps1 up` 均失败：`npipe:////./pipe/dockerDesktopLinuxEngine` 不存在。`up` 退出码 1。
- `docker desktop start` 由官方 CLI 发起后调用 `wsl.exe`，被当前安全策略黑名单阻止；本会话未绕过该策略，未再次重试。

因此 `handshake-dynamic.json` 与 `handshake-prestate.json` 已标记为 **BLOCKED**，其中空的 `StartedAt` 值不是 PASS。**T1-0 仍不得停止 legacy 或 8790。** 需在 Docker Desktop 持续运行、且 `pwsh.exe` 可用的会话中重新执行 §5 的复跑步骤。
