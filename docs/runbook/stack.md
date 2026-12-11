# stack.ps1 运维手册（T1-1 + 2026-12-10 集成收口）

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

`stack-versions.mjs` 会核对 `compose_file` 与代码根 `compose.yaml` 内容一致（`official_compose_matches_git`）。本机改了 compose 但没有提交，doctor 直接 FAIL——8102 端口映射当初就是这样漏掉的。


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
| studio-video（容器内） | 8102 | production | 是 |
| studio-video（宿主回环发布） | 127.0.0.1:8102 | production | 是（评审运行器入口） |
| asset-service | 8101 | external-dependency | 否 |
| legacy video-service | 8102（宿主，已停用） | legacy-external | 否 |
| studio | 8787 | production | 是 |
| studio-portrait | 8110（容器网内） | production-dependency | 是 |
| review-runner-8791 | 8791 | production | 是 |
| 8790 验证实例 | 8790（已停用） | legacy-validation-instance | 否 |
| studio-renderer | 18767 | production | 是 |
| director | 17861 | production | 是 |
| model | 18080 | production | 是 |
| ops | 8788 | production | 是 |
| n8n | 5678 | external-dependency | 否 |
| studio-tts | 5000（容器网内） | profile-voice | 是 |

### 4.1 视频服务 8102 契约

- 正式 `studio-video` 在宿主**回环** `127.0.0.1:8102` 发布，供宿主评审运行器（`review-runtime`，`base_url=http://127.0.0.1:8102`）访问；不对外网发布。
- 容器内部调用固定 `http://studio-video:8102`（studio 的 `STUDIO_VIDEO`），不经过宿主端口。
- legacy `video-service` 保持 `exited` + `restart=no`；它一旦 running 就会抢占 8102，`stack-health.mjs` 的 `legacy:video-service` 与 `stack-versions.mjs` 的 `legacy_video_service_stopped` 会 FAIL。
- 校验三件套：`docker port douyin-studio-studio-video-1 8102/tcp` = `127.0.0.1:8102`、`curl http://127.0.0.1:8102/health` 返回 `service=video-service`、`curl http://127.0.0.1:8102/health` 的 `data_root=/data` 指向 `E:\抖音流水线\.studio-runtime\video`。
- 评审配置的可恢复模板与应用脚本见 `deploy/review-runtime/README.md`（`tools/deploy/Apply-ReviewRuntimeConfig.ps1 -Check`）。


## 5. 停止进程的身份校验

停止 host 进程前必须读取 `ports.json` 声明的 PID 文件，并用 `Win32_Process.CommandLine` 校验 `identity_contains`（例如 `orchestrator/server.mjs`、`studio/renderer.mjs`）。身份不匹配时标记为 `stale`，不结束进程。禁止只凭 PID 强杀。

比较前两侧都要归一化：路径分隔符统一成 `\`、大小写不敏感（Windows 路径大小写不敏感）。`executable` 同时匹配命令行与 `Win32_Process.ExecutablePath`，否则 `E:/AnimationLab/...` 这类正斜杠声明会与命令行的反斜杠实际值不匹配，被误判为 `stale`。

`identity_contains` 里如果写了 `working_directory`（工作目录），命令行里往往**不会**出现（服务以相对参数启动，例如 director 是 `node.exe dist/server.js`）。这类条目自动降级为「该 PID 必须持有 `ports.json` 声明的端口」的所有权校验。

进程已不存在（`process-missing`）视为已停止，不告警；只读进程已消失不算身份不匹配。

## 5.1 down/restart 的退出码契约（2026-12-10 收口）

`down` 不再"报错也输出完成"：

- `docker compose stop` 非零 → `down` 退出码 1。
- 宿主进程 `Stop-Process` 抛错，或 8 秒内未退出 → 退出码 1。
- PID 文件过期（进程已不存在）但目标端口仍在监听 → 退出码 1（端口被占用即视为未停止）。
- PID 身份不匹配且目标端口仍被占用 → 退出码 1；身份不匹配但端口已释放 → 记为 stale、不算失败。
- 停止后逐项核对：受管容器不得 `running`，受管宿主端口不得仍在监听；任一命中 → 退出码 1。
- `--include-external` 时，`docker stop` 非零或 inspect 状态不是 `exited` → 退出码 1，且不得输出"外部依赖已停止"。
- 只有全部通过才输出 `down 完成` 并 exit 0。
- `restart` 同样校验：compose restart 非零、容器重启后不是 running、宿主进程停止失败、停止后端口仍占用，任一命中 → 退出码 1。

**生产任务保护**：`down` / `restart` 执行前调用 `GET /api/jobs`（`x-studio-request: 1`），发现 `queued`/`running` 的 studio 任务就拒绝执行并 exit 1；确认要强制停止时才加 `--force`。

`voice` profile 语义不变：只有 `down --profile voice` 才把 `studio-tts` 纳入停止范围，其它未指定服务不会被误停。


## 6. doctor 检查项

`stack.ps1 doctor` 汇总以下检查器：

- `docs/architecture-recovery/verify/validate-tasks.mjs`（普通与 `--strict-docs`）
- `06_n8n调度/verify/verify-startup-table.mjs`
- `06_n8n调度/verify/stack-health.mjs --json`（进程/容器/宿主 8102 端口归属 三层）
- `06_n8n调度/verify/stack-versions.mjs --json`
- `06_n8n调度/verify/verify-workflow-export.mjs --json`

`stack-health.mjs` 的端口层有三项必需检查：`port:studio-video-host`（`docker port` 必须是 `127.0.0.1:8102`）、`host.studio-video`（宿主 `/health` 返回 `service=video-service`）、`legacy:video-service`（必须不是 running）。

`stack-versions.mjs` 额外核对：`studio-video` 发布端口、legacy `exited` + `restart=no`、8790 `exited` + `restart=no`、`studio-video` 的 `/data` 挂载、`official_compose_matches_git`（运行 compose 与 Git 代码根一致）。


版本锁定来自 `stack/versions.json`：宿主 Node `24.16.0`（绝对路径 `C:\Program Files\nodejs\node.exe`）、容器 Node `26.13.0`、n8n `3.4.4` + digest `sha256:239af82b...119d19`、Python `3.13.16`（`E:/AnimationLab/.venv-contracts/Scripts/python.exe`）。doctor 核对实际运行值，不把 JSON 声明当验证结果。

错误注入环境变量：`T1_INJECT_HOST_NODE_VERSION`、`T1_INJECT_CONTAINER_NODE_VERSION`、`T1_INJECT_N8N_VERSION`、`T1_INJECT_N8N_DIGEST`、`T1_INJECT_PYTHON_VERSION`、`T1_INJECT_WORKFLOW_COUNT`。注入后对应检查必须 FAIL。

## 7. 故障注入与恢复

共享环境的启停/故障注入必须串行。执行前确认没有正式生产任务，并保存原始 PID/容器状态。

```powershell
# 8791 缺失（注入：按 PID 停止；恢复：up --only）
Stop-Process -Id (Get-Content E:\抖音流水线\.studio-runtime\review-runner\runner.pid -Raw).Trim() -Force
pwsh -File .\stack.ps1 doctor --json
# 预期：health failed = process:review-runner-8791 / container:host.review-runner-8791；versions failures = review_runner_runtime
pwsh -File .\stack.ps1 up --only review-runner-8791

# 8788 缺失（注入：按 PID 停止；恢复：up --only）
Stop-Process -Id (Get-Content E:\抖音流水线\06_n8n调度\data\ops.pid -Raw).Trim() -Force
pwsh -File .\stack.ps1 doctor --json
# 预期：health failed = process:ops / container:host.ops
pwsh -File .\stack.ps1 up --only ops

# TTS 缺失（容器层）
docker stop douyin-studio-studio-tts-1
pwsh -File .\stack.ps1 doctor --json
# 默认 WARN：warned = container:studio-tts，doctor 仍 exit 0
& 'C:\Program Files\nodejs\node.exe' .\06_n8n调度\verify\stack-health.mjs --json --require-tts
# 预期：failed = container:studio-tts，exit 1
docker start douyin-studio-studio-tts-1   # 模型加载约 60-90 秒后 /health 才恢复 200
```

注入完成后执行 `pwsh -File .\stack.ps1 up` 恢复正常状态，并再次 `doctor`。

健康探测对**超时类**错误重试一次并放宽阈值（宿主 6s / 容器内 4.5s），因为 TTS 停机会让 studio 变慢、`ops /health` 被拖到阈值边缘；连接被拒（进程确实没了）仍立即判定，不重试。

## 7.1 宿主进程启动链路排障

`stack.ps1 up` 启动宿主进程走 `Start-Daemon.ps1`：生成 launcher 脚本 → WMI `Win32_Process.Create` 拉起 shell → launcher 再 `Start-Process` 起 node。三个已知坑：

- **WMI 不能执行 App Execution Alias**：`Get-Command pwsh.exe` 可能只解析到 `C:\Users\<user>\AppData\Local\Microsoft\WindowsApps\pwsh.exe`（0 字节占位符），WMI 创建会返回 `ReturnValue=8`。`Resolve-LauncherExe` 会跳过 0 字节别名，改用真实可执行文件（优先真 `pwsh.exe`，否则系统 `powershell.exe`）。
- **launcher 脚本必须写 UTF-8 with BOM**：Windows PowerShell 5.1 把无 BOM 的 UTF-8 按 ANSI 解码，`E:\抖音流水线\...` 这类中文路径会乱码，`Set-Location` 随即失败。
- **不能用残留的 `$LASTEXITCODE` 判定 `.ps1` 调用成功**：同进程调用脚本不会把它置 0（未跑过外部命令时是 `$null`，而 `$null -ne 0` 为真）。`Start-HostProcess` 改为捕获异常并校验 PID。

launcher 自身的异常写入 `E:\抖音流水线\.studio-runtime\launchers\<name>.launcher.err.log`。

### 7.1.1 launcher 不保存明文密钥（2026-12-10 收口）

`Start-Daemon.ps1` 的环境变量分两类：

- `-Environment`：普通值（端口、路径、绑定地址），照旧写进 launcher。
- `-EnvironmentRefs`：密钥引用，只允许 `envfile:<path>#<KEY>` 或 `keyfile:<path>` 两种形式。

生成的 launcher 里只有引用本身，真实值由 launcher 在进程启动瞬间从 `studio/.env`、`.studio-runtime/director.key` 读取。写盘后 `Start-Daemon` 会把被引用密钥的真实值做一次包含自检：只要 launcher 文本里出现明文，就删除 launcher 并抛错，不再"带病启动"。

因此 `.studio-runtime/launchers/*.ps1` 可以安全地留作排障证据；发现旧的明文 launcher 直接删除即可（下次 `up` 会按新格式重建）。

## 7.2 负向测试（受控环境，不碰生产）

```powershell
# down/up/restart 的失败语义（docker 替身 + 临时 ports.json）
pwsh -File stack\test\run-negative.ps1 -OutFile E:\抖音流水线\.studio-runtime\test\p1-wave1-negative\result.json

# launcher 不含明文密钥（一次性测试密钥 + 真实进程 env 注入）
pwsh -File stack\test\run-launcher-secret.ps1 -OutFile E:\抖音流水线\.studio-runtime\test\p1-wave1-launcher\result.json
```

两个脚本都用 `STACK_TEST_PORTS_FILE` / `STACK_TEST_DOCKER` 钩子，只在测试子进程内生效；生产运行不设置这些变量，行为不变。测试覆盖：docker stop 非零、PID 文件过期、PID 指向错误进程、目标端口仍被占用、启动依赖失败、外部依赖停止失败、restart 失败，以及 launcher 明文自查（envfile / keyfile 两种引用）。


旧 shim（`Start-Stack.ps1`）只做参数翻译，必须**以 native 方式**调用 `stack.ps1`（`& pwsh -NoProfile -File $stack @forward`）：PowerShell 的数组 splatting 对 `.ps1` 脚本不会展开成独立位置参数。另外 `$forward` 必须用数组字面量直接赋值，`$forward = if (...) { @('up') }` 会因 if 输出走管道而摊平成字符串，后续 `+=` 变成字符串拼接。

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

## 10. 环境状态与已知差异

- Docker Desktop 与 PowerShell 7 已恢复可用（`pwsh` 走 WindowsApps 别名；真实 shell 由 `Start-Daemon.ps1` 的 `Resolve-LauncherExe` 挑选）。2026-12-10 的完整 down/up、故障注入、doctor 均已真实跑通。
- 官方 `E:/抖音流水线/studio/.env` 需包含 `REVIEW_RUNNER_TOKEN`；该键已从既有 P0 备份恢复原值（未打印、未轮换），本任务不读取、不打印、不轮换其值。缺失时 8791 启动会直接失败。
- `stack.ps1 down` 默认只停托管对象：host 进程（ops、director、model、review-runner-8791、studio-renderer）与 `studio`/`studio-video`/`studio-portrait` 容器。`studio-tts` 属 `voice` profile，外部依赖（`n8n`/`asset-service`/`pg`）与 legacy（`video-service`、8790 验证实例）一律不动，需 `--include-external` 才会停外部依赖。
- legacy `video-service`（宿主 8102）在 `ports.json` 里 `managed=false`，已 `exited` + `restart=no`；宿主 8102 现在属于正式 `studio-video`。它一旦 running 会让 `legacy:video-service` / `legacy_video_service_stopped` FAIL，这是有意的防回归断言。
- 8790 验证实例 `studio-integ-20261209` 已在 2026-12-10 集成收口时停用（`exited` + `restart=no`），容器保留可回滚，但不进入任何正式启动表。
- 生产任务未结束时 `down` 会拒绝执行（exit 1）；确认后加 `--force`。

## 11. 回滚

只回滚本任务新增或修改的文件，见 `docs/architecture-recovery/evidence/2026-12-09-p1-1/startup-table-ready.md` §6。禁止递归删除共享目录、删除 C 盘证据、删除 worktree/分支/提交、`git reset --hard` 或强制推送。
