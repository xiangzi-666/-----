# AI-6 交付清单与集成状态

日期：2026-12-08（CST）

## 1. 所有权与并行纪律

- 仓库只有一个 worktree：`E:\抖音流水线`，当前分支 `main`。
- 未创建独立分支/worktree：六个 AI 共用同一工作目录，切换分支会破坏其他 AI 的未提交工作。按纪律采用**隔离目录**：所有新增文件都在 `02_模块交付/抖音CLI接入/`。
- 未修改任何共享文件：工作台正式前端、n8n 工作流、导演 Agent、Godot、视频服务、Docker Compose、数据库结构、公共 API 契约、项目数据模型均未改动。
- `git status` 中还有 `design/audit/*.png` 等未跟踪文件，属于 AI-1，非本模块产物。
- 本模块 `.gitignore` 排除 `runtime/data/*`（含服务令牌、任务记录、登录二维码状态）与 `runtime/publish/*`，避免提交敏感凭据和成片。

## 2. 修改/新增文件清单

源码：

- `service/cli.mjs`：固定命令白名单、参数数组、安全子进程、超时、限流、JSON 解析、脱敏日志。
- `service/store.mjs`：JSON 持久化与服务令牌生成。
- `service/capabilities.mjs`：真实能力矩阵数据源。
- `service/material.mjs`：条目归一化、去重、标准化素材包。
- `service/server.mjs`：HTTP 接口、鉴权、路由、任务/定时/发布预览。
- `tests/smoke.mjs`：11 项冒烟测试。

文档：

- `README.md`、`INSTALL_REPORT.md`、`CAPABILITY_MATRIX.md`、`OPENAPI.md`、`N8N.md`、`SECURITY.md`、`EVIDENCE_INDEX.md`、`TODO.md`、本文件。

运行产物与证据：

- `_installer/install.ps1`：官方安装脚本副本。
- `runtime/bin/`：官方 CLI 二进制与安装回执。
- `runtime/skills/douyin-open-cli/`：官方 Skill 与参考文档。
- `runtime/config/`：自定义配置目录。
- `runtime/data/`：服务令牌、CLI 日志、任务记录、二维码状态（不提交）。
- `runtime/publish/`：发布预检允许目录（不提交）。
- `evidence/`：安装、帮助、dry-run、扫码、连通性、测试证据。

## 3. 验证状态分类

| 项目 | 状态 | 证据 |
| --- | --- | --- |
| 官方 CLI 安装到 E 盘 | 已实际验证 | `evidence/install_2026-12-08.log`、`runtime/bin/.douyin-open-cli-install` |
| 官方 Skill 可读 | 已实际验证 | `runtime/skills/douyin-open-cli/SKILL.md` 与 `evidence/help_*.txt` |
| 版本 1.0.12 / 无新版 | 已实际验证 | `evidence/self_update_check_2026-12-08.json` |
| 命令白名单与参数校验 | 已实际验证 | `evidence/smoke_2026-12-08.json` 11/11 |
| dry-run 请求结构 | 已实际验证 | `evidence/dryrun_*_2026-12-08.json` |
| 授权状态接口（登录前后） | 已实际验证 | `evidence/auth_status_before_login_2026-12-08.json`、`service_auth_status_after_login_2026-12-08.json` |
| 扫码二维码发放 | 已实际验证（pending） | `evidence/auth_login_begin_2026-12-08.json`、`qr_login_2026-12-08.png` |
| 用户扫码授权成功 | 已实际验证 | `evidence/auth_login_complete_success_2026-12-08.json`：`status=success`、`logged_in=true`、`missing_scopes=[]` |
| 真实账号信息 | 部分实现：仅脱敏 `open_id` 与授权元数据，CLI 无 profile 命令 | `evidence/service_auth_status_after_login_2026-12-08.json` |
| 真实抖音内容检索 | 已验证「本人作品/收藏」检索；全网关键词搜索仍不支持（CLI 无命令） | `evidence/real_video_list_2026-12-08.json`、`real_favorites_2026-12-08.json` |
| 真实作品详情/口播文本 | 已实际验证：`video text` 返回真实 `high_quality_text`；仅本人作品可用 | `evidence/real_video_text_7687230434200361124_2026-12-08.json`、`real_video_text_error_others_2026-12-08.json` |
| 真实标准化素材包（CLI 来源） | 已实际验证：1 条命中「快递」的条目，含口播与互动数据 | `evidence/real_material_pack_2026-12-08.json` |
| 作品数据回收 | 已实际验证：从 `StatisticsInfo` 回收点赞/评论/分享/收藏 | `evidence/real_metrics_7687230434200361124_2026-12-08.json` |
| n8n/Docker → 宿主机服务 | 已实际验证 | `evidence/docker_connectivity_2026-12-08.txt` |
| 工作台 → 宿主机服务 | 已实际验证（容器侧 HTTP 可达，UI 未改） | 同上 |
| 发布预检 | 已实际验证（路径越权拦截） | `evidence/smoke_2026-12-08.json` |
| 实际投稿 | 未实现：官方 CLI 不支持，且未经用户确认不得发布 | `POST .../publish/confirm` 固定 501 |
| 评论读取 | 未实现：官方 CLI 无评论命令 | 固定 501 |
| Windows Service 注册 | 未实施：以宿主机 node 进程运行，可由任务计划程序托管 | 无 |

## 4. 依赖其他 AI 的接口需求

- **AI-1（前端）**：按 `OPENAPI.md` 实现「连接状态 / 扫码二维码 / 参考作品浏览 / 素材包预览 / 定时任务配置 / 发布预览」。前端只拿业务 JSON，后端代理携带 `X-Douyin-Service-Token`，不要下载令牌到浏览器。
- **AI-3（n8n）**：按 `N8N.md` 使用 `host.docker.internal:8120`；授权状态检查失败时终止并通知；素材包任务不要并发重复提交；定时流程禁止自动发布。
- **AI-5（QA）**：可复用 `tests/smoke.mjs`；真实业务验收需先完成用户扫码授权。
- **AI-4（Docker/Godot/TTS/视频）**：无需为本模块新增容器或挂载 CLI；发布预检目录约定见 `OPENAPI.md`。

## 5. 是否具备集成条件

- **接口层：具备。** 服务已在 `127.0.0.1:8120` 运行，容器侧可达，接口契约与错误码稳定。
- **业务层：已具备验收条件。** 用户扫码授权成功，真实作品列表、作品文本、收藏作品、CLI 来源素材包与作品数据回收均已取得证据。全网关键词搜索仍因官方 CLI 无命令而不具备。
- **发布层：不具备。** 官方 CLI 1.0.12 无上传/发布命令，本模块保持 501，不接入非官方工具。

## 6. 风险与阻断

- 沙箱程序黑名单拦截 `WMIC.exe`，CLI 设备采集被拦截；本次扫码授权仍成功，未绕过、未改策略。若后续刷新失败需评估该程序策略。详见 `INSTALL_REPORT.md` 与 `SECURITY.md`。
- Windows 登录态存于注册表/DPAPI，不在 E 盘；未启用未加密的 `DOUYIN_OPEN_CLI_AUTH_DIR`。
- 二维码图片是短期授权信息，已在 E 盘证据目录留存；仅本机查看，不要外传。

## 7. Git 管理

- 分支：`ai6/douyin-cli`
- 独立 worktree：`E:\抖音流水线\.worktrees\ai6-douyin-cli`
- 首提交：`ea030f4 feat(douyin-cli): add official CLI integration and douyin-service`（67 文件，4936 行）
- 主工作目录仍停留在 `main`，未切换、未合并；主目录中的 `02_模块交付/抖音CLI接入/` 是运行副本与实时数据，Git 来源以本 worktree 为准。
- 未提交内容：官方 CLI 二进制（`runtime/bin/*.exe`）、服务令牌与任务记录（`runtime/data/*`）、发布预检目录（`runtime/publish/*`）。
- 未执行任何 merge、rebase 或对其他 AI 分支的写操作。
