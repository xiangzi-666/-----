# T1-1 测试报告（2026-12-09）

> 结论：**代码与静态验证完成；真实整栈验收被环境阻断，不能判定 T1-1 最终完成。**
> 阻断源：Docker Desktop 引擎不可达（`dockerDesktopLinuxEngine` 命名管道缺失）、`wsl.exe` 被安全策略黑名单阻止、`pwsh.exe` 不在 PATH。未擅自绕过安全策略，未伪造运行结果。

## 1. 已通过（实际执行）

| 项目 | 命令 / 证据 | 结果 |
|---|---|---|
| 基点/worktree | `git rev-parse HEAD` = `81f76b8...`；分支 `task/T1-1-stack-manager`；`base-sha.txt` | PASS |
| 启动表静态握手 | `node 06_n8n调度/verify/verify-startup-table.mjs --json` | PASS，`video_service_managed=false`，`forbidden_hits=[]` |
| 端口表 | `powershell -File stack.ps1 ports --json` | PASS，`runtime_root=E:/抖音流水线`，legacy 均 `managed:false` |
| 运行状态读取 | `powershell -File stack.ps1 status --json` | PASS（退出 0）；容器状态显示 `unavailable`（引擎不可达） |
| PowerShell 语法 | `[System.Management.Automation.Language.Parser]::ParseFile` 对 5 个脚本 | PASS |
| Node 语法 | `node --check` 对 5 个 Node 脚本 | PASS |
| shim 无实现代码 | `grep -E 'docker\|Start-Daemon\|Invoke-WebRequest' Start-Stack.ps1` | NONE，见 `shim-and-health-source.txt` |
| 健康引擎唯一数据源 | `stack-health.mjs` 从 `stack/ports.json` 读取 | PASS（源代码证据） |
| 任务计划校验 | `validate-tasks.mjs`、`--strict-docs` | PASS，0 error |
| 任务计划单测 | `node --test validate-tasks.test.mjs` | PASS，20/20 |
| Node 回归 | `node --test` 12 个测试文件 | PASS，105/105（含 20 个计划校验单测） |
| Python 回归 | `python -m unittest -v test_portrait_geometry` | PASS，6/6 |
| 统一 test 命令 | `powershell -File stack.ps1 test` | PASS，node_exit=0，python_exit=0 |
| 宿主版本 | `stack-versions.mjs --json` | `host_node_version` 与 `python_version` PASS |
| 版本错误注入 | `T1_INJECT_HOST_NODE_VERSION=99.99.99` | `host_node_version` FAIL，能正确报错 |
| 凭据扫描自测 | `credential-scan-selftest.json` | 允许 id/name 引用与 value/data 业务字段；阻断 password/token/JWT |
| 无第二套 runtime | worktree `.studio-runtime` 不存在；PID 前后一致 | PASS（见 startup-table-ready.md） |
| 无第二套服务管理器 | 唯一入口 `stack.ps1`，旧脚本仅 shim | PASS（见 shim-and-health-source.txt） |

## 2. 未完成 / 被阻断（不得签字通过）

| 验收项 | 状态 | 原因 |
|---|---|---|
| `startup-table-ready` 动态 `StartedAt` 对比 | BLOCKED | Docker 引擎不可达，`docker inspect video-service` 失败；`pwsh.exe` 缺失 |
| 冷启动 `stack.ps1 up` → doctor 全绿 | BLOCKED | 同上 |
| `down` 后无残留端口/进程 | BLOCKED | 需要串行独占窗口与 Docker；未执行停机 |
| 8791 缺失检测 | 部分完成 | 8791 已纳入 `ports.json` 与健康/版本检查；实时故障注入未执行 |
| TTS 5000 缺失检测 | 部分完成 | 已定义 WARN/require-tts 语义；实时故障注入未执行 |
| 8788 ops 缺失检测 | 部分完成 | 已有 PID 身份校验与端口定义；实时故障注入未执行 |
| 容器 Node / n8n 版本 / 镜像 digest 实测 | BLOCKED | Docker 引擎不可达 |
| 19 条工作流导出、manifest、tag | BLOCKED | 需要 `docker exec n8n`；当前 `verify-workflow-export` 报缺少 manifest（预期失败） |
| 工作流真实漂移检测 | BLOCKED | 依赖导出与 n8n DB |
| W4 真实 webhook 全流程 | BLOCKED | 依赖 8787/5678 与 n8n DB；脚本已实现但未运行 |
| legacy 8102 / 8790 停用验收 | BLOCKED | 必须等待 T1-0 的真实停用证据；本任务未停任何容器 |
| 旧启动脚本兼容性实测 | 部分完成 | shim 参数翻译已实现并通过源码检查；未做真实运行等价复跑 |
| Node 24.16.0 / 容器 26.13.0 全部 doctor 校验 | 部分完成 | 宿主 PASS，容器 BLOCKED |
| 8791 token 存在性 | 配置差异 | 官方 `.env` 未列 `REVIEW_RUNNER_TOKEN`；备份中出现但不读取/不打印 |

## 3. 实际运行证据索引

- `startup-table-ready.md`、`startup-table-static.json`：静态握手与阻断说明
- `status.json`、`shim-and-health-source.txt`：只读状态与唯一实现证据
- `node-tests.txt`、`python-tests.txt`、`stack-test.txt`：回归测试
- `validate-tasks*.txt/.json`：任务计划与 strict-docs
- `versions-baseline.json`、`versions-injection.json`、`version-inventory.md`：版本锁定与错误注入
- `credential-scan-selftest.json`、`workflow-export-baseline.json`：凭据扫描与导出缺口
- `base-sha.txt`：统一开发基点

## 4. 恢复后必须执行的补验

1. 恢复 Docker Desktop 与 PowerShell 7；确认 `wsl.exe` 不再被安全策略阻止。
2. 在 `E:\抖音流水线\.worktrees\T1-1` 复跑 `verify-startup-table.mjs --json` 与 `stack.ps1 up` 前后 `docker inspect video-service` 的 `StartedAt`；通过后才通知 T1-0 停 legacy/8790。
3. `pwsh -File stack.ps1 up` → `pwsh -File stack.ps1 doctor --json`，确认全绿。
4. 串行故障注入：8791、TTS 5000、8788；每次记录 doctor 输出并恢复服务。
5. `node 06_n8n调度/export-workflows.mjs` 导出 19 条工作流，运行 `verify-workflow-export.mjs`，打 tag `n8n-workflows-2026-12-09`。
6. `pwsh -File stack.ps1 doctor --webhook` 或 `node 06_n8n调度/verify/verify-w4.mjs` 采集真实 n8n execution → studio job → 七阶段 → 成片/失败码证据。
7. 引用 T1-0 的 `8790-stop.md` 与 legacy 停用证据，完成最终签字。

## 5. 回滚

只回滚本任务新增/修改文件；不得递归删除共享目录、删除 C 盘证据、删除 worktree/分支/提交，不得 `git reset --hard` 或强制推送。具体命令见 `startup-table-ready.md` §6 与 `docs/runbook/stack.md` §11。

## 6. Docker 恢复后的重试结果（2026-12-09 21:14+）

Docker 曾短暂恢复（`docker info` = 29.10.1），`pwsh.exe` 也可用（7.7.1）。T1-0 证据显示 legacy/8790 仍未停机（WAITING_HANDSHAKE）。已补齐 `REVIEW_RUNNER_TOKEN` 配置（从 P0 既有备份恢复原值，未打印/未轮换）。但在采集 T0 与执行 `stack.ps1 up` 时 Docker Desktop 再次掉线，`up` 退出码 1，`StartedAt` 未取得；`docker desktop start` 又被安全策略拦截的 `wsl.exe` 阻断。故 `handshake-dynamic.json` 标记为 BLOCKED，动态握手仍未通过。
