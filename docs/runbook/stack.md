# stack.ps1 运维手册（T1-1）

## 1. 唯一入口与边界

- 唯一整栈入口：`stack.ps1`。
- 兼容 shim：`Start-Stack.ps1` 只翻译旧参数，不含服务管理实现。
- 唯一后台启动原语：`Start-Daemon.ps1`。
- 唯一健康探测引擎：`06_n8n调度/verify/stack-health.mjs`。
- 唯一版本/摘要/漂移检查器：`06_n8n调度/verify/stack-versions.mjs`。
- 唯一数据源：`stack/ports.json`（端口、URL、容器、PID、日志、启动顺序）、`stack/versions.json`（版本锁定）。

代码根（`stack.ps1` 所在工作树）与正式 runtime 根分离：

```text
code_root      = <当前 worktree>
runtime_root   = E:/抖音流水线
runtime_dir    = E:/抖音流水线/.studio-runtime
compose_file   = E:/抖音流水线/compose.yaml
```

禁止用 worktree 路径替换服务挂载；从 worktree 运行测试或脚本时，PID/日志/数据仍落在正式 runtime。

## 2. 命令

```powershell
Set-Location E:\抖音流水线\.worktrees\T1-1

pwsh -File .\stack.ps1 up
pwsh -File .\stack.ps1 down
pwsh -File .\stack.ps1 restart ops
pwsh -File .\stack.ps1 status --json
pwsh -File .\stack.ps1 doctor --json
pwsh -File .\stack.ps1 logs ops
pwsh -File .\stack.ps1 logs ops -f
pwsh -File .\stack.ps1 ports --check
pwsh -File .\stack.ps1 test
```

`up` 选项：`--profile voice`、`--only <svc,...>`、`--skip-model`、`--skip-director`、`--skip-containers`、`--force-recreate`。
旧参数兼容：`Start-Stack.ps1 -CheckOnly/-WithVoice/-SkipModel/-SkipDirector/-SkipContainers` 会翻译为对应 `stack.ps1` 参数。

## 3. 生产启动顺序与范围

`stack/ports.json.production_services` 与 `up_order`：

1. `studio-video`
2. `studio`（内含 `studio-portrait` 前置）
3. `studio-renderer`
4. `review-runner-8791`
5. `model`
6. `director`
7. `ops`

`--profile voice` 额外启动 `studio-tts`；TTS 默认 WARN，带 `--require-tts` 才升级为 FAIL。

明确不进入生产启动顺序：

- `video-service`（legacy 8102，`managed:false`，由 T1-0 停用）
- `studio-integ-20261209` / 8790（验证实例，`managed:false`）
- `n8n` / `asset-service` / `pg`（外部依赖，默认不停止）

`down` 只停止受管 host 进程与 compose 生产服务；只有显式 `--include-external` 才停止外部依赖，legacy 永远不受 `stack.ps1` 启停。

## 4. 端口表

| 服务 | 端口 | 范围 | 受管 |
|---|---:|---|---|
| studio-video | 8102（容器网内） | production | 是 |
| asset-service | 8101 | external-dependency | 否 |
| legacy video-service | 8102（宿主） | legacy-external | 否 |
| studio | 8787 | production | 是 |
| studio-portrait | 8110（容器网内） | production-dependency | 是 |
| review-runner-8791 | 8791 | production | 是 |
| 8790 验证实例 | 8790 | legacy-validation-instance | 否 |
| studio-renderer | 18767 | production | 是 |
| director | 17861 | production | 是 |
| model | 18080 | production | 是 |
| ops | 8788 | production | 是 |
| n8n | 5678 | external-dependency | 否 |
| studio-tts | 5000（容器网内） | profile-voice | 是 |

宿主 8102 属于 legacy，不再作为正式视频服务健康项；正式视频服务只从容器网络探测 `http://studio-video:8102/health`。

## 5. 停止进程的身份校验

停止 host 进程前必须读取 `ports.json` 声明的 PID 文件，并用 `Win32_Process.CommandLine` 校验 `identity_contains`（例如 `orchestrator/server.mjs`、`studio/renderer.mjs`）。身份不匹配时标记为 `stale`，不结束进程。禁止只凭 PID 强杀。

## 6. doctor 检查项

`stack.ps1 doctor` 汇总以下检查器：

- `docs/architecture-recovery/verify/validate-tasks.mjs`（普通与 `--strict-docs`）
- `06_n8n调度/verify/verify-startup-table.mjs`
- `06_n8n调度/verify/stack-health.mjs --json`
- `06_n8n调度/verify/stack-versions.mjs --json`
- `06_n8n调度/verify/verify-workflow-export.mjs --json`

版本锁定来自 `stack/versions.json`：宿主 Node `24.16.0`（绝对路径 `C:\Program Files\nodejs\node.exe`）、容器 Node `26.13.0`、n8n `3.4.4` + digest `sha256:239af82b...119d19`、Python `3.13.16`（`E:/AnimationLab/.venv-contracts/Scripts/python.exe`）。doctor 核对实际运行值，不把 JSON 声明当验证结果。

错误注入环境变量：`T1_INJECT_HOST_NODE_VERSION`、`T1_INJECT_CONTAINER_NODE_VERSION`、`T1_INJECT_N8N_VERSION`、`T1_INJECT_N8N_DIGEST`、`T1_INJECT_PYTHON_VERSION`、`T1_INJECT_WORKFLOW_COUNT`。注入后对应检查必须 FAIL。

## 7. 故障注入与恢复

共享环境的启停/故障注入必须串行。执行前确认没有正式生产任务，并保存原始 PID/容器状态。

```powershell
# 8791 缺失
stack.ps1 down --only review-runner-8791   # 或按 PID 身份校验后停止
pwsh -File .\stack.ps1 doctor
# 预期：process:review-runner-8791 / container:host.review-runner:8791 失败

# 8788 缺失
stack.ps1 restart ops   # 恢复用；缺失注入时按 PID 身份停止 ops
pwsh -File .\stack.ps1 doctor
# 预期：process:ops 失败

# TTS 缺失
pwsh -File .\stack.ps1 doctor
# 默认 WARN；pwsh -File .\stack.ps1 up --profile voice 时应变成必需项
```

注入完成后执行 `pwsh -File .\stack.ps1 up` 恢复正常状态，并再次 `doctor`。

## 8. n8n 工作流

```powershell
& 'C:\Program Files\nodejs\node.exe' .\06_n8n调度\export-workflows.mjs --date 2026-12-09
& 'C:\Program Files\nodejs\node.exe' .\06_n8n调度\verify\verify-workflow-export.mjs --json
```

导出清单：`06_n8n调度/workflows/export/2026-12-09/manifest.json`，计划基线 19 条（含 active/inactive）。每条记录 `id/name/active/updatedAt/file/sha256/source/n8n_version`。凭据只允许 `id/name` 引用；扫描器只阻断真实密码/Cookie/Token/JWT/PEM 值，允许合法的 `value/data` 业务字段。

本轮不做用户已豁免的 JWT 轮换、泄露历史清理与重写。

## 9. W4 真实 webhook

触发入口必须是：

```text
POST http://127.0.0.1:5678/webhook/douyin-studio-v1
```

请求体至少 `{ "id": "<studio job id>", "dispatch": { ... } }`。`onReceived` 的 HTTP 200 只是接收成功，必须继续查 n8n execution（`workflowId=DouyinStudioV1`、`mode=webhook`、execution id、状态）与 studio job 七阶段，最后核验 `final.mp4` 的 ffprobe 或明确失败阶段/错误码。禁止直接调用 studio 内部 API 冒充。

## 10. 当前会话已知环境阻断

- Docker Desktop 引擎不可达：`npipe:////./pipe/dockerDesktopLinuxEngine` 不存在；`wsl.exe` 被安全策略列入黑名单，无法启动 WSL 后端。所有容器相关 doctor/导出/W4 检查当前会 FAIL，属于环境阻断，不是版本漂移结论。
- `pwsh.exe` 不在 PATH；`Start-Daemon.ps1` 与组件脚本已加入 Windows PowerShell 回退，但任务卡要求的 `pwsh -File stack.ps1` 复跑仍需在恢复 PowerShell 7 后执行。
- 官方 `E:/抖音流水线/studio/.env` 当前只列出 `DIRECTOR_API_TOKEN`，未列出 `REVIEW_RUNNER_TOKEN`；备份容器配置中出现过该键，但本任务不读取、不打印、不轮换其值。恢复前 8791 启动会因缺少 token 失败；这是运行时配置差异，需由环境负责人确认后处理。

## 11. 回滚

只回滚本任务新增或修改的文件，见 `docs/architecture-recovery/evidence/2026-12-09-p1-1/startup-table-ready.md` §6。禁止递归删除共享目录、删除 C 盘证据、删除 worktree/分支/提交、`git reset --hard` 或强制推送。
