# `startup-table-ready` 握手核验 — WAITING_HANDSHAKE（STATIC PASS / DYNAMIC BLOCKED）

定义来源：`docs/architecture-recovery/tasks.json` handshakes[0]，15 号开工卡 §3.1.1。T1-1 是 producer，T1-0 是 consumer；未完成前禁止 `docker stop video-service`、`docker stop studio-integ-20261209`、标记 8790 停用。

## 时间线

- 21:14:40：T1-1 的 `ports.json`、验证脚本存在但未提交，无 `startup-table-ready.md`（`handshake-recheck.txt`）。
- 21:15:45：T1-1 提交并推送 `4e9849d6d969889e9456a92b2bb863384c041061 feat(T1-1): deliver static startup table handshake`；远端 `origin/task/T1-1-stack-manager` 已可解析到同一 SHA（`handshake-final.txt`）。
- 21:17：已读取 T1-1 的 `startup-table-ready.md`，其自述状态为 **STATIC PASS，DYNAMIC BLOCKED**，明确要求 T1-0 在动态检查前不得停机。

## 逐项核验（21:17 +0800）

| 验收项 | 状态 | 证据 |
|---|---|---|
| 中间证据 `startup-table-ready.md` 真实存在并提交 | 通过（提交 `4e9849d…`） | `handshake-final.txt`、T1-1 证据原文 |
| `stack/ports.json` 中 `video-service.managed=false` | 通过 | `handshake-static-rerun.json` |
| `production_services` 与 `up_order` 不含 8790 / `studio-integ-20261209` / `video-service` | 通过，仅 7 项正式服务 | `handshake-static-rerun.json` |
| `verify-startup-table.mjs --json` 退出码 0 且 `result=PASS` | 通过（在 T1-1 worktree 只读复跑已提交脚本） | `handshake-static-rerun.json` |
| `stack.ps1 up` 前后 legacy `StartedAt` 不变 | **未通过 / 未执行** | Docker API 仍不可用；T1-1 证据亦记录 `DYNAMIC BLOCKED`、`pwsh.exe NOT FOUND` |
| 提交号真实存在且可远端解析 | 通过 | `handshake-final.txt`：`ls-remote` 返回 `4e9849d…` |

## 结论

静态条件全部满足，但握手验收包含动态 `stack.ps1 up` 前后对比；T1-1 自身声明动态阻断，T1-0 实测 Docker 仍不可用。因此 **握手未完成**，T1-0 三项停机操作保持 `WAITING_HANDSHAKE`；未伪造通过，未删除或停止任何容器/镜像/数据。

## 后续解锁步骤（需 T1-1 交接共享环境后由 T1-0 执行）

```powershell
Set-Location 'E:\抖音流水线\.worktrees\T1-1'
& 'C:\Program Files\nodejs\node.exe' .\06_n8n调度\verify\verify-startup-table.mjs --json
$t0 = docker inspect -f '{{.State.StartedAt}}' video-service
pwsh -File .\stack.ps1 up
$t1 = docker inspect -f '{{.State.StartedAt}}' video-service
if ($t0 -ne $t1) { throw 'legacy video-service 被重新启动，握手失败' }
```

动态通过后，再确认无用户生产任务，执行 `8790-stop.md` 与 `legacy-video-service.md` 中的停机命令并补 `docker inspect` 脱敏证据。
