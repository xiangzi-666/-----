# 官方 CLI 安装与运行报告

日期：2026-12-08（CST）

## 1. 来源与完整性

- 官方指南：`https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/douyin-open-cli-installation-guide.md`
- 官方安装脚本：`https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/install.ps1`
- 发行目录：`https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/`
- 版本接口：`https://open.douyin.com/api/douyin/v1/cli/version/` → `latest_version = 1.0.12`
- 架构：Windows amd64（x64）
- 安装包：`douyin-open-cli-1.0.12-windows-amd64.zip`
- 官方 `SHA256SUMS-1.0.12` 中该包哈希：`4b591df97558135e681aa449396fe9a629fae6fb9c3b1d02972c873ac85ce77b`
- 本地下载的安装脚本 SHA256：`5A9C8A177129D4130B8DFB22B8522EC5A4AAA29E63ED704A22E7AFBE966F620D`
- 安装后可执行文件 SHA256：`9966f2c4e3ad347a84383c18e7009e090385babce2144546cdafd7846aa8f22c`

安装脚本自身实现了：版本接口取值、版本格式校验、从同一 CDN 下载 `SHA256SUMS-<version>`、唯一条目匹配、ZIP 哈希校验、ZIP 内仅允许白名单路径（可执行文件与 `skills/douyin-open-cli/**.md`）、事务式替换已有受管文件。

> 注意：安装包与校验清单来自同一 CDN。校验能证明传输过程中未被篡改，不能独立证明 CDN 本身可信；本次仅使用官方指南给出的域名与 HTTPS，未引入镜像或第三方工具。

## 2. 安装方式

按官方指南使用 Windows 原生 `install.ps1`，未修改系统执行策略，未安装 Node 依赖，未使用任何非官方抖音接口工具。

```powershell
$installer = "E:\抖音流水线\02_模块交付\抖音CLI接入\_installer\install.ps1"
$root = "E:\抖音流水线\02_模块交付\抖音CLI接入\runtime"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer `
  -BinDir "$root\bin" `
  -SkillsDir "$root\skills" `
  -ConfigDir "$root\config" `
  -AddToPath
```

`-ExecutionPolicy Bypass` 仅作用于该进程，未修改组织或系统策略。`-AddToPath` 只追加当前用户 PATH，不修改系统 PATH；新终端或 Agent 重启后可直接使用 `douyin-open-cli`。

安装输出证据：`evidence/install_2026-12-08.log`。

## 3. 安装结果

| 项目 | 路径 |
| --- | --- |
| 二进制 | `E:\抖音流水线\02_模块交付\抖音CLI接入\runtime\bin\douyin-open-cli.exe` |
| 安装回执 | `...\runtime\bin\.douyin-open-cli-install` |
| Skill 根 | `...\runtime\skills\douyin-open-cli\SKILL.md` |
| 子命令参考 | `...\runtime\skills\douyin-open-cli\references\{cli,auth,user}.md`、`references\video\read.md` |
| 自定义配置目录 | `...\runtime\config` |
| 运行数据 | `...\runtime\data` |

`douyin-open-cli --version` → `douyin-open-cli version 1.0.12`。
`douyin-open-cli self update --check` → `current_version=1.0.12`、`latest_version=1.0.12`、`update_available=false`。

帮助输出已归档：`evidence/help_*.txt`。根命令实际只有 `auth / user / video / self / help`。

## 4. E 盘存放与官方限制

二进制、Skill、配置标记、服务日志、任务记录、发布预检目录均在 E 盘。官方认证说明明确：Windows 登录态由注册表与 DPAPI 管理，不在 `ConfigDir` 内。官方提供 `DOUYIN_OPEN_CLI_AUTH_DIR` 可改为私有文件目录，但其中含未加密凭据，故本模块**未启用**，避免把凭据落到仓库/共享目录。

## 5. 授权流程

1. `POST /api/douyin/v1/auth/login/begin` 调用官方 `auth login --begin`。
2. 返回 `status=pending` 时，通过 `GET /api/douyin/v1/auth/qr.png` 展示本次二维码；服务端不公开二维码，不传播给第三方。
3. 用户用抖音 App 扫码并在 App 内确认。
4. 用户确认后调用 `POST /api/douyin/v1/auth/login/complete`，按 `retry_after_seconds` 串行检查，不并发轮询。
5. 只有 `status=success` 且 `auth status` 显示 `logged_in=true` 才认定授权成功。

本次实际执行：`auth login --begin` 返回 `pending`，`qr_image_path=C:\Users\10839\AppData\Local\Temp\douyin-login-373981155.png`，已复制到 E 盘 `evidence/qr_login_2026-12-08.png` 并通过结果视图展示。用户扫码确认后，`auth login --complete` 返回 `status=success`，`auth status` 显示 `logged_in=true`、`missing_scopes=[]`，票据有效期 `2026-12-08T19:19:34+08:00`。证据：`evidence/auth_login_complete_success_2026-12-08.json`、`service_auth_status_after_login_2026-12-08.json`。

## 6. 环境限制（真实记录）

`auth login --begin` 执行时，CLI 的设备身份采集调用了 `WMIC.exe`，被当前 CodeBuddy 沙箱程序黑名单拦截：

```text
PROGRAM BLOCKED BY SECURITY POLICY - The sandbox prevented a program on the configured Program Blacklist from starting:
  - WMIC.exe (C:\WINDOWS\System32\wbem\WMIC.exe)
```

该命令仍返回了二维码和 `pending` 状态，且用户扫码后 `complete` 成功，说明本次授权未因该拦截阻断。按安全要求，未尝试绕过、未修改安全策略、未改由其他 shell 启动 WMIC。若后续授权或刷新持续因设备信息采集失败，需由用户在允许的终端环境中完成扫码，或由管理员在安全中心评估该程序策略。

## 7. 升级、过期与退出

- **升级**：Windows 不支持 CLI 的 `self update`。重新下载官方 `install.ps1` 后带同一组 `-BinDir -SkillsDir -ConfigDir` 加 `-Force` 执行；不得绕过校验。命令见 `SECURITY.md`。
- **授权过期**：服务在素材任务前检查 `auth status`；`logged_in=false` 或缺少必要 scope 时，任务失败并返回 `AUTH_REQUIRED` / `SCOPE_INSUFFICIENT` 通知，不执行业务检索、不自动重登。
- **重新登录**：用户显式调用 `auth/login/begin`；必要时由 CLI `--force` 重新发码，服务不擅自调用。
- **退出登录**：`POST /api/douyin/v1/auth/logout` 必须带 `confirm:true`，调用官方 `auth logout` 删除本地登录态与 pending 流程。

## 8. 调用链验证

| 验证项 | 结果 |
| --- | --- |
| Windows 宿主机 CLI 版本查询 | 通过 |
| Windows 宿主机服务调用 CLI | 通过（`/health` 中 `cli.status=ok`） |
| Docker 内 n8n 容器 → 宿主机服务 | 通过（`wget` 取得授权状态 JSON） |
| Docker 内工作台容器 → 宿主机服务 | 通过（`wget` 取得能力矩阵 JSON） |
| Docker 容器内直接执行宿主机 CLI 二进制 | 未采用；架构上容器内不挂载该 exe，统一走宿主机服务桥接 |
| Windows 服务管理器（Windows Service）注册 | 未创建服务；以宿主机 node 进程方式运行，可由任务计划程序托管 |
