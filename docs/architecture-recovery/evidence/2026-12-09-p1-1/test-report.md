# T1-1 测试报告（2026-12-09 基线 / 2026-12-10 动态复跑）

> 结论：**代码、静态验证、动态握手、版本锁定、工作流纳管均已真实执行通过。** 仍需完成串行故障注入与 `down` 回归，以及 T1-0 提供的 legacy/8790 停机证据，之后才可最终签字。
> 动态阻断（Docker 引擎不可达 / `wsl.exe` 被安全策略拦截）已于 2026-12-10 解除，未绕过安全策略，未伪造任何运行结果。

## 1. 已通过（实际执行）

| 项目 | 命令 / 证据 | 结果 |
|---|---|---|
| 基点/worktree | `git rev-parse HEAD` = `81f76b8...`；分支 `task/T1-1-stack-manager`；`base-sha.txt` | PASS |
| 启动表静态握手 | `node 06_n8n调度/verify/verify-startup-table.mjs --json` | PASS，`video_service_managed=false`，`forbidden_hits=[]` |
| 端口表 | `pwsh -File stack.ps1 ports --json` | PASS，`runtime_root=E:/抖音流水线`，legacy 均 `managed:false` |
| **动态握手（legacy 不被重启）** | `pwsh -File stack.ps1 up` 前后 `docker inspect video-service` | PASS，T0=T1=`2026-12-09T13:24:22.205851295Z`，`up_exit=0` |
| **动态握手（8790 不被重启）** | `docker inspect studio-integ-20261209` | PASS，T0=T1=`2026-12-09T14:16:14.863836922Z` |
| **整栈 up 后健康矩阵** | `stack.ps1 doctor` → `health-after-up.json` | PASS，`summary.ok=true`，failed/warned 为空，12 项探测全部 200 |
| PowerShell 语法 | `[System.Management.Automation.Language.Parser]::ParseFile` 对 5 个脚本 | PASS |
| Node 语法 | `node --check` 对 5 个 Node 脚本 | PASS |
| shim 无实现代码 | `grep -E 'docker\|Start-Daemon\|Invoke-WebRequest' Start-Stack.ps1` | NONE，见 `shim-and-health-source.txt` |
| 健康引擎唯一数据源 | `stack-health.mjs` 从 `stack/ports.json` 读取 | PASS（源代码证据） |
| 任务计划校验 | `validate-tasks.mjs`、`--strict-docs` | PASS，0 error |
| 任务计划单测 | `node --test validate-tasks.test.mjs` | PASS，20/20 |
| Node 回归 | `node --test` 12 个测试文件 | PASS，105/105（含 20 个计划校验单测） |
| Python 回归 | `python -m unittest -v test_portrait_geometry` | PASS，6/6 |
| 统一 test 命令 | `pwsh -File stack.ps1 test` | PASS，node_exit=0，python_exit=0 |
| **宿主版本** | `stack-versions.mjs --json` → `versions-live.json` | PASS，宿主 Node `24.16.0`、Python `3.13.16` |
| **容器 Node / n8n 版本 / 镜像 digest** | `versions-live.json` | PASS，容器 Node `26.13.0`（studio+n8n）、n8n `3.4.4`、digest 与运行容器镜像 ID 一致 |
| **挂载与 runtime 路径** | `versions-live.json` `studio_mounts` / `review_runner_runtime` | PASS，全部指向 `E:/抖音流水线` |
| **工作流导出 + manifest + 凭据扫描** | `export-workflows.mjs` → `workflow-export-verify.json` | PASS，19 条（14 active / 5 inactive），`findings=[]` |
| **工作流漂移检测** | `stack-versions.mjs` 实时 | PASS，无漂移（exit 0） |
| **漂移错误注入** | `T1_INJECT_WORKFLOW_COUNT=18` | PASS，`workflow_count`/`workflow_drift` 正确 FAIL（exit 1），见 `versions-drift-injection.json` |
| **宿主 Node 版本错误注入** | `T1_INJECT_HOST_NODE_VERSION=99.99.99` | PASS，`host_node_version` 正确 FAIL |
| 凭据扫描自测 | `credential-scan-selftest.json` | 允许 id/name 引用与 value/data 业务字段；阻断 password/token/JWT |
| 无第二套 runtime | worktree `.studio-runtime` 不存在；PID 写入正式 runtime | PASS（见 startup-table-ready.md §4） |
| 无第二套服务管理器 | 唯一入口 `stack.ps1`，旧脚本仅 shim | PASS（见 shim-and-health-source.txt） |

## 2. 验收结论

| 验收项 | 状态 | 证据 |
|---|---|---|
| `down` 后无残留端口/进程 | PASS | `down-final.log`、`down-poststate.json`；托管端口 8787/8788/8791/18080/17861/18767 全部释放 |
| `down` 不误伤外部与 legacy | PASS | `down-prestate.json` vs `down-poststate.json`：仅 3 个托管容器 running→exited，`n8n`/`asset-service`/`pg-local`/`studio-tts`/legacy/8790 的 `StartedAt` 全部未变 |
| `up` 冷启动全链路 | PASS | `up-final.log`，exit 0，健康矩阵全绿；5 个宿主进程全部真实拉起 |
| 8791 缺失检测 | PASS | `health-missing-8791.json`：failed=`process:review-runner-8791`,`container:host.review-runner-8791`；`versions-missing-8791.json`：failures=`review_runner_runtime` |
| TTS 5000 缺失检测 | PASS | `health-missing-tts.json`（默认 WARN、exit 0）、`health-missing-tts-required.json`（`--require-tts` FAIL、exit 1） |
| 8788 ops 缺失检测 | PASS | `health-missing-ops.json`：failed=`process:ops`,`container:host.ops`，ECONNREFUSED 立即判定 |
| 容器 Node / n8n 版本 / 镜像 digest 实测 | PASS | `versions-live.json` 13 项全 `ok=true` |
| 6 项版本错误注入 | PASS | `versions-injection-*.json`：宿主 Node、容器 Node（2 容器）、n8n 版本、镜像 digest、Python、工作流计数全部正确 FAIL |
| 19 条工作流导出、manifest、凭据扫描 | PASS | `workflow-export-verify.json`：count=19，`findings=[]` |
| 工作流真实漂移检测 | PASS | 实时无漂移（exit 0）；`versions-drift-injection.json` 注入后 FAIL（exit 1） |
| W4 真实 webhook | 调度 PASS / 业务 FAIL | `w4-webhook.json`：execution `3536`（`DouyinStudioV1`/`webhook`/已绑定 job），studio job 在 `direct` 阶段失败「导演没有返回有效 DSL」 |
| 旧启动脚本兼容性实测 | PASS | `Start-Stack.ps1` 三条路径实测：`-CheckOnly`（只读端口表）、`-SkipModel -SkipDirector`、`-WithVoice`，均 exit 0 且不扰动运行中进程 |
| 最终 doctor | PASS | `doctor-final.json`：6 个检查器全 PASS，exit 0 |
| legacy 8102 / 8790 停用验收 | 等待 T1-0 | 握手已 PASS、解锁条件满足；停机动作与证据属 T1-0，本任务未停任何 legacy 容器 |

## 3. 实际运行证据索引

- `startup-table-ready.md`、`startup-table-static.json`：静态握手
- `handshake-prestate.json`、`handshake-dynamic.json`、`handshake-up.log`：动态握手（PASS）
- `health-after-up.json`：整栈 up 后健康矩阵
- `status.json`、`shim-and-health-source.txt`：只读状态与唯一实现证据
- `node-tests.txt`、`python-tests.txt`、`stack-test.txt`：回归测试
- `validate-tasks*.txt/.json`：任务计划与 strict-docs
- `versions-baseline.json`、`versions-live.json`、`versions-injection.json`、`versions-drift-injection.json`、`version-inventory.md`：版本锁定与错误注入
- `credential-scan-selftest.json`、`workflow-export-baseline.json`、`workflow-export-verify.json`、`06_n8n调度/workflows/export/2026-12-09/`：凭据扫描与工作流纳管
- `down-prestate.json`、`down-poststate.json`、`down-run.log`、`down-final.log`：down 前后容器/端口状态对比
- `up-final.log`、`up-recovery.log`、`health-final.json`、`doctor-final.json`：恢复与最终全链路
- `health-missing-8791.json`、`health-missing-tts.json`、`health-missing-tts-required.json`、`health-missing-ops.json`、`versions-missing-8791.json`：三项故障注入
- `versions-injection-T1_INJECT_*.json`：6 项版本/漂移错误注入
- `w4-webhook.json`：W4 真实 webhook 结果
- `base-sha.txt`：统一开发基点

## 4. 剩余事项

1. 引用 T1-0 的 `8790-stop.md` 与 legacy `video-service` 停用证据，完成最终签字（T1-1 侧验收项已全部通过）。
2. W4 的业务侧失败（`direct` 阶段「导演没有返回有效 DSL」）属 P2/P3 导演算法范畴，已如实记录，不在 T1-1 范围内修改。

## 5. 回滚

只回滚本任务新增/修改文件；不得递归删除共享目录、删除 C 盘证据、删除 worktree/分支/提交，不得 `git reset --hard` 或强制推送。具体命令见 `startup-table-ready.md` §6 与 `docs/runbook/stack.md` §11。

## 6. 验收过程中发现并修复的缺陷

本轮真实验收暴露了 5 个此前被静态检查掩盖的缺陷，均已修复并复验：

| 缺陷 | 现象 | 修复位置 |
|---|---|---|
| 身份校验路径/大小写不归一 | `down` 把 director、model 误判为 `stale` 而不停止，17861/18080 端口残留 | `stack.ps1` `ConvertTo-ComparableIdentityText` / `Test-PortOwnedBy` / `Test-PidIdentity` |
| 工作目录形态的 `identity_contains` 无法匹配 | director 命令行只有 `dist/server.js`，`E:\AnimationLab\director-agent` 永不出现 | 降级为「该 PID 持有声明端口」的所有权校验 |
| WMI 不能执行 App Execution Alias | `Start-Daemon.ps1` 抛 `WMI 进程创建失败（ReturnValue=8）`，宿主进程起不来 | `Start-Daemon.ps1` `Resolve-LauncherExe` 跳过 0 字节别名 |
| launcher 脚本无 BOM | 5.1 按 ANSI 解码，中文路径乱码致 `Set-Location` 失败，且 15 秒静默超时 | `Start-Daemon.ps1` 改写 UTF-8 with BOM，并新增 `*.launcher.err.log` |
| 残留 `$LASTEXITCODE` 误判 | `up` 实际成功却抛「后台启动失败」；shim 参数被摊平成字符串 | `stack.ps1` `Start-HostProcess` 改捕获异常 + 校验 PID；`Start-Stack.ps1` 改 native 调用 + 数组字面量赋值 |

另修复健康探测的级联抖动：TTS 停机时 `ops /health` 被拖到 4.0s 阈值边缘导致误报，现对超时类错误重试一次并放宽阈值，连接被拒仍立即判定。

## 7. Docker 恢复后的重试结果（2026-12-10，动态 PASS）

Docker 引擎与 `pwsh.exe`（7.7.1）恢复后，在 `E:\抖音流水线\.worktrees\T1-1` 真实执行了全部补验：

- `stack.ps1 up` 退出码 `0`，健康矩阵 `summary.ok=true`；legacy `video-service` 与 8790 实例的 `StartedAt` 前后不变，`handshake-dynamic.json` 判定 `result=PASS`。
- 版本核对 13 项全绿（`versions-live.json`），漂移检测实时无漂移，注入 `T1_INJECT_WORKFLOW_COUNT=18` 后正确 FAIL（`versions-drift-injection.json`）。
- 工作流从真实 n8n DB 导出 19 条并生成 `manifest.json`，凭据扫描 `findings=[]`（`workflow-export-verify.json`）。
- W4 真实 webhook 复跑（`w4-webhook.json`）：调度链路真实打通（n8n execution `3536`，`workflowId=DouyinStudioV1`，`mode=webhook`，已绑定 studio job `05a46270-1e71-4937-ad81-bbf13bfd2312`）；**业务结果未通过**——studio job 在 `direct` 阶段失败，报错「导演没有返回有效 DSL」。该失败属于 P2/P3 导演算法范畴，T1-1 不修改导演/业务状态代码，故如实记录为调度 PASS / 业务 FAIL，不做掩盖。
- 早期 Docker 掉线与 `wsl.exe` 安全策略拦截的经过保留在 `startup-table-ready.md` §7.1。
