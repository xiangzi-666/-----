# 安全与授权管理说明

## 1. 凭据与服务令牌

- CLI 登录态由官方客户端管理：Windows 使用注册表与 DPAPI。本模块不读取、不导出、不备份 token/私钥。
- 官方 `DOUYIN_OPEN_CLI_AUTH_DIR` 会用未加密文件保存凭据，本模块**不启用**，避免凭据落入 E 盘仓库或共享目录。
- douyin-service 首次启动生成 `runtime/data/service.token`（32 字节随机十六进制，权限 `0600`）。它只用于本机服务鉴权，不是抖音凭据。
- 所有业务请求要求 `X-Douyin-Service-Token`。前端不得持有该令牌；工作台后端/n8n 从安全配置读取。
- 服务端递归移除响应中 `token/cookie/secret/credential/private_key/authorization` 类字段；`open_id` 只返回 `1234***abcd` 形式。
- 日志 `runtime/data/cli.log` 只记录命令名、耗时、错误码、LogID 与脱敏参数名，不记录 stdout 原文。

## 2. 子进程安全

- `spawn(CLI_PATH, args, { shell:false })`，参数以数组传递，不拼接 Shell 字符串。
- 命令白名单见 `service/cli.mjs` 的 `SPECS`：版本、更新检查、授权状态、扫码登录开始/完成、退出、作品列表、作品文本、作品解析、收藏列表。
- 用户输入只能作为白名单参数值，并经过整数范围、时间单位、字符串长度、枚举校验。`--debug-unsafe` 从未开放；`--debug` 也未开放。
- 每个命令有独立超时：只读业务 60 秒，扫码流程 90 秒，版本检查 30 秒。超时终止子进程并返回 `REQUEST_TIMEOUT`。
- 本地限流默认 2 秒最小间隔、120 次/小时/命令，通过 `DOUYIN_CLI_MIN_INTERVAL_MS` 和 `DOUYIN_CLI_MAX_CALLS_PER_HOUR` 调整。该限流是保守叠加，不替代平台频控。

## 3. 二维码与授权

- `auth/login/begin` 返回二维码后，服务把路径写入 `runtime/data/current-login.json`；二维码图片只通过 `GET /auth/qr.png` 提供，仍需服务令牌。
- 二维码属于短期授权信息，只展示给发起登录的用户，不上传外部服务、不公开传播。
- 用户确认前，任何接口都不能宣称登录成功；`status=pending` 就是未完成。
- `auth/login/complete` 按 `retry_after_seconds` 串行调用，不并发轮询、不在 pending 时重复请码。
- 只有 `status=success` 且 `auth status` 的 `logged_in=true` 才算授权成功。

## 4. 授权过期与重新登录

素材任务执行前会自动调用 `auth status`：

- `logged_in=false` → `AUTH_REQUIRED`，任务失败，业务命令不执行。
- `missing_scopes` 与任务所需 scope 交集非空 → `SCOPE_INSUFFICIENT`。
- `token_expired=true` 但 scope 足够 → 允许业务命令按官方机制尝试续期；续期失败返回 `AUTH_REFRESH_FAILED`。

处理流程：通知用户 → 用户显式调用登录接口 → 展示新二维码 → 用户扫码确认 → complete 检查成功 → 重跑任务。服务不会自动 `logout`，也不会自动 `--force` 重发授权。

## 5. 退出登录

```http
POST /api/douyin/v1/auth/logout
X-Douyin-Service-Token: <token>
Content-Type: application/json

{"confirm": true}
```

缺少 `confirm:true` 返回 `400 CONFIRM_REQUIRED`。退出会删除本地登录态与 pending 流程，是可逆性差的副作用操作，不作为排障手段。

## 6. 升级机制

Windows 不支持 CLI 的 `self update`。升级必须重新运行官方安装脚本，并沿用同一套自定义目录：

```powershell
$installer = "https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/install.ps1"
$local = "E:\抖音流水线\02_模块交付\抖音CLI接入\_installer\install.ps1"
Invoke-WebRequest -UseBasicParsing $installer -OutFile $local
$root = "E:\抖音流水线\02_模块交付\抖音CLI接入\runtime"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $local `
  -BinDir "$root\bin" -SkillsDir "$root\skills" -ConfigDir "$root\config" -Force -AddToPath
```

升级后执行：

```powershell
& "$root\bin\douyin-open-cli.exe" --version
& "$root\bin\douyin-open-cli.exe" self update --check
```

`-Force` 只替换安装器管理的二进制和 Skill，不覆盖用户自行维护的同名 Skill。校验失败不得绕过。

## 7. 发布与内容合规

- 当前 CLI 不支持上传/发布；`publish/confirm` 固定 501，不执行任何投稿。
- 发布预览只接受 `runtime/publish` 目录内文件，计算 SHA-256 并记录是否勾选 AI 生成内容标识。
- 定时流程强制 `auto_publish=false`：只检索、策划、制作，不投稿、不评论、不私信。
- 不刷量、不刷评、不批量骚扰、不复制他人文案/音频/画面/视频素材。
- 发布结果不明确时先核对平台记录，不重复投稿。

## 8. 本环境的已知限制

`auth login --begin` 时，CLI 设备采集调用 `WMIC.exe` 被 CodeBuddy 沙箱程序黑名单拦截。按安全要求未尝试绕过、未修改系统策略、未通过其他 shell 启动该程序。若授权流程因此持续失败，需要由用户在允许的终端环境完成扫码，或由管理员在安全中心评估该程序策略。

## 9. 目录与仓库卫生

- 二进制、Skill、配置、日志、任务记录、发布预检目录都在 E 盘。
- `runtime/data/service.token`、`current-login.json`、任务记录包含本机运行数据，不应提交到公共仓库。
- 官方 Skill 的 `.douyin-open-cli-managed` 标记用于安装器识别，不要手动删除或修改。
