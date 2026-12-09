# `startup-table-ready` 握手核验 — COMPLETE（2026-12-09 22:03 +0800）

定义来源：`docs/architecture-recovery/tasks.json` handshakes[0]，15 号开工卡 §3.1.1。T1-1 是 producer，T1-0 是 consumer。握手完成后才允许停止 legacy `video-service` 与 8790。

## 时间线

- 21:14:40：T1-1 静态文件尚未提交（`handshake-recheck.txt`）。
- 21:15:45：T1-1 提交并推送 `4e9849d6d969889e9456a92b2bb863384c041061 feat(T1-1): deliver static startup table handshake`；T1-1 证据自述 STATIC PASS / DYNAMIC BLOCKED。
- 21:17：T1-0 只读复跑静态校验 PASS（`handshake-static-rerun.json`），保持 WAITING_HANDSHAKE。
- 22:01–22:03：Docker 与 PowerShell 恢复，T1-0 在 T1-1 worktree 完成动态验证（`handshake-dynamic-check.txt`、`stop-commands.txt`）。

## 四项验收

| 验收项 | 结果 | 证据 |
|---|---|---|
| `stack/ports.json` 中 `video-service.managed=false` | PASS | `handshake-static-rerun.json` |
| `production_services` / `up_order` 不含 8790、`studio-integ-20261209`、`video-service` | PASS（仅 7 项正式服务） | `handshake-static-rerun.json` |
| `verify-startup-table.mjs --json` 退出码 0、`result=PASS` | PASS | `handshake-static-rerun.json`；T1-1 提交 `4e9849d…` 已核对 |
| `stack.ps1 up` 前后 `docker inspect -f '{{.State.StartedAt}}' video-service` 不变 | PASS：T0 = T1 = `2026-12-09T13:24:22.205851295Z` | `handshake-dynamic-check.txt` |

动态执行细节：先在 Git Bash 中调用 pwsh 7 失败（解析脚本时 OOM，容器未受影响，`up` 未执行）；改用原生 PowerShell 7 时 `Start-Studio.ps1:40` 因 PowerShell 7 的 `StandardOutputEncoding` 限制中断，仍未进入 up 路径；最终使用 Windows PowerShell 5.1（`powershell -NoProfile -ExecutionPolicy Bypass -File stack.ps1 up`）成功执行 up 路径，启动 8787/renderer 等正式服务，但随后 `review-runner-8791` 因 WMI `ReturnValue=8` 创建失败，`up` 退出码 1。握手关心的 legacy `StartedAt` 在 up 前后完全相同，因此握手条件满足；8791 问题属 T1-1 后续项，T1-0 未修改其脚本。

## 前置确认与结论

- 停机前只读查询：8787 DB 20 条、8790 DB 24 条，均无非终态 job（`running/pending/queued/processing` 为 0），确认无用户生产任务在跑。
- 结论：**握手完成**，T1-0 已按计划执行两项停机；容器/镜像/数据均保留，见 `stop-execution.txt`、`8790-stop.md`、`legacy-video-service.md`。
