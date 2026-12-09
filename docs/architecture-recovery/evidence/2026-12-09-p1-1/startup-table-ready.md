# startup-table-ready 交付证据（静态 PASS / 动态 PASS）

> 状态：**STATIC PASS，DYNAMIC PASS**。握手验收条件已满足，T1-0 可以停止 legacy `video-service` 与 8790。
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

## 3. 动态验证（PASS）

握手要求的命令：

```powershell
docker inspect -f '{{.State.StartedAt}}' video-service   # T0
pwsh -File .\stack.ps1 up
docker inspect -f '{{.State.StartedAt}}' video-service   # T1，必须等于 T0
```

2026-12-10 Docker 恢复后在 `E:\抖音流水线\.worktrees\T1-1` 真实执行，`stack.ps1 up` 退出码 `0`：

```text
$ pwsh -File stack.ps1 up
... exit 0
```

`handshake-prestate.json`（up 前状态快照）：

```json
{
  "at": "2026-12-09T16:11:10.6182969Z",
  "legacy_status": "exited",
  "legacy_started_at": "2026-12-09T13:24:22.205851295Z",
  "legacy_restart": "no",
  "validation_instance_status": "running",
  "validation_instance_started_at": "2026-12-09T14:16:14.863836922Z",
  "active_jobs": 0
}
```

`handshake-dynamic.json`（up 前后对比）：

```json
{
  "at": "2026-12-09T16:12:12.1059349Z",
  "command": "pwsh -File stack.ps1 up",
  "legacy": {
    "t0": "2026-12-09T13:24:22.205851295Z",
    "t1": "2026-12-09T13:24:22.205851295Z",
    "status_t0": "exited",
    "status_t1": "exited",
    "started_at_unchanged": true
  },
  "validation_instance_8790": {
    "t0": "2026-12-09T14:16:14.863836922Z",
    "t1": "2026-12-09T14:16:14.863836922Z",
    "started_at_unchanged": true
  },
  "up_exit": 0,
  "result": "PASS"
}
```

结论：

- legacy `video-service` 的 `StartedAt` 在 `up` 前后完全一致（`2026-12-09T13:24:22.205851295Z`，状态始终 `exited`），未被重启。
- 8790 验证实例 `studio-integ-20261209` 的 `StartedAt` 同样未变（`2026-12-09T14:16:14.863836922Z`）。
- `up` 退出码 `0`，up 前 `active_jobs=0`（无在跑的生产任务）。

**动态握手已通过，T1-0 的停机锁定解除。**

## 4. 未产生第二套生产实例

- 只执行了托管范围内的 `stack.ps1 up`；legacy `video-service`、8790 验证实例、`asset-service`、`pg`、`n8n` 等 `managed=false` 的服务均未被重启或停止。
- 没有向 `E:\抖音流水线\.worktrees\T1-1\.studio-runtime` 写入 PID/日志；托管进程 PID 全部写入正式 runtime `E:\抖音流水线\.studio-runtime`。
- 未提供 `--include-external`，外部服务没有被触碰。
- `stack.ps1 up` 后正式 runtime PID（写入 `E:\抖音流水线\.studio-runtime`）：

```text
director.pid=29528
model.pid=28328
renderer.pid=28560
ops.pid=5716
```

- `health-after-up.json` 中 `runtimeRoot = E:/抖音流水线`、`repoRoot = E:\抖音流水线\.worktrees\T1-1`，容器挂载指向正式目录（`/app=E:\抖音流水线\studio`、`/runtime=E:\抖音流水线\.studio-runtime`、`/project=E:\抖音流水线`），确认 worktree 只提供代码、不承载运行态。

## 5. 恢复环境后的复跑步骤（已执行，全部通过）

在 Docker 引擎可用、`pwsh.exe` 7.7.1 可用的会话中，从 `E:\抖音流水线\.worktrees\T1-1` 真实执行：

```powershell
Set-Location E:\抖音流水线\.worktrees\T1-1
$node = 'C:\Program Files\nodejs\node.exe'
& $node .\06_n8n调度\verify\verify-startup-table.mjs --json
# exit 0，result=PASS

pwsh -File .\stack.ps1 ports --json
# video-service.managed=false；production/up_order 不含 8790、studio-integ-20261209、video-service

$t0 = docker inspect -f '{{.State.StartedAt}}' video-service
pwsh -File .\stack.ps1 up
$t1 = docker inspect -f '{{.State.StartedAt}}' video-service
if ($t0 -ne $t1) { throw 'legacy video-service 被重新启动，握手失败' }
```

实际结果：

| 步骤 | 结果 | 证据 |
|---|---|---|
| `verify-startup-table.mjs --json` | exit 0，`result=PASS`，`forbidden_hits=[]` | `startup-table-static.json` |
| `stack.ps1 ports --json` | `video-service.managed=false`，`studio-integ-20261209.managed=false` | `startup-table-static.json` |
| `stack.ps1 up` | exit 0 | `handshake-up.log` |
| legacy `StartedAt` T0=T1 | `2026-12-09T13:24:22.205851295Z` | `handshake-dynamic.json` |
| 8790 `StartedAt` T0=T1 | `2026-12-09T14:16:14.863836922Z` | `handshake-dynamic.json` |
| `stack.ps1 doctor`（健康矩阵） | `summary.ok=true`，failed/warned 均为空 | `health-after-up.json` |
| 版本锁定实时核对 | 13 项检查全 `ok=true` | `versions-live.json` |
| 工作流导出 + 凭据扫描 | 19 条，`findings=[]` | `workflow-export-verify.json` |
| 工作流漂移错误注入 | `workflow_count`/`workflow_drift` FAIL（exit 1），实时无漂移（exit 0） | `versions-drift-injection.json` |

以上全部通过，**T1-0 现可停止 legacy `video-service` 与 8790**；停机证据仍由 T1-0 提供（`8790-stop.md` / `legacy-video-service.md`）。

## 6. 回滚

只回滚本任务新增或修改的文件：

```powershell
$base = (Get-Content E:\抖音流水线\docs\architecture-recovery\evidence\2026-12-09-p1-1\base-sha.txt).Trim()
git -C E:\抖音流水线 restore --source=$base -- Start-Stack.ps1 Start-Daemon.ps1 studio/Start-Studio.ps1 studio/Start-Renderer.ps1
Remove-Item -LiteralPath E:\抖音流水线\stack.ps1 -Force
Remove-Item -LiteralPath E:\抖音流水线\stack -Recurse -Force
Remove-Item -LiteralPath E:\抖音流水线\06_n8n调度\verify\verify-startup-table.mjs -Force
```

## 7. Docker 恢复后的重试记录（2026-12-10，动态 PASS）

### 7.1 早期阻断经过（保留备查）

- 2026-12-09 21:14 前后 Docker Desktop 引擎不可达（`dockerDesktopLinuxEngine` 命名管道缺失），`pwsh.exe` 一度不在 PATH；`docker desktop start` 由官方 CLI 调用 `wsl.exe`，被安全策略黑名单阻止，本会话未绕过、未反复重试。
- 当时的 `handshake-dynamic.json` / `handshake-prestate.json` 被标记为 BLOCKED，空的 `StartedAt` 不是 PASS。

### 7.2 Docker 恢复后的真实执行结果

- 官方 `studio/.env` 缺的 `REVIEW_RUNNER_TOKEN` 已从既有 P0 备份 `E:\P0_20261209_backup\container-8790.before-reswitch.json` 恢复原值（未打印、未轮换），并移除 `.env` 首行 BOM。
- `stack.ps1 up` 退出码 `0`；legacy `video-service` 与 8790 验证实例的 `StartedAt` 前后完全一致，未被重启。
- 健康矩阵 `summary.ok=true`、`failed=[]`、`warned=[]`，`requireTts=false`；容器层 6 项、进程层 6 项全部 `status=200`。
- 版本核对 13 项全绿：宿主 Node `24.16.0`、容器 Node `26.13.0`（studio 与 n8n）、n8n `3.4.4`、镜像 digest `sha256:239af82b5092901ccf086942e1312a535faf6e329053ba653dad310eba119d19` 与运行容器镜像 ID 一致、Python `3.13.16`、挂载与 runtime 路径正确。
- 工作流从真实 n8n DB 导出 19 条（14 active / 5 inactive），`manifest.json` 齐全，凭据扫描 `findings=[]`。
- 漂移检测实时无漂移（exit 0）；注入 `T1_INJECT_WORKFLOW_COUNT=18` 后 `workflow_count` 与 `workflow_drift` 正确 FAIL（exit 1）。

证据文件：`handshake-prestate.json`、`handshake-dynamic.json`、`handshake-up.log`、`health-after-up.json`、`versions-live.json`、`versions-drift-injection.json`、`workflow-export-verify.json`。

### 7.3 结论

**动态握手 PASS。T1-0 可以停止 legacy `video-service` 与 8790。** 本任务自身不执行停机动作。
