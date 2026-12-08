# AI-6 抖音 CLI 平台接入模块

本模块只负责官方 `douyin-open-cli` 安装、真实能力核查、宿主机接入服务与接口契约。不修改工作台正式前端、n8n 工作流、导演 Agent、Godot 或视频合成服务。

## 当前结论

- 官方 CLI `1.0.12` 已通过官方 `install.ps1` 安装到 E 盘；官方 Skill 同步安装。
- Windows 宿主机服务 `douyin-service` 监听 `127.0.0.1:8120`，Docker 内的 n8n 和工作台容器均已验证可访问。
- 用户已完成扫码授权：`logged_in=true`，`missing_scopes=[]`，票据有效期到 `2026-12-08 19:19:34 +08:00`。
- 真实能力边界：**没有内容搜索、完整作品详情、评论、上传/发布命令**；这些能力返回 `501`。互动数据实际存在于作品列表的 `StatisticsInfo`，已提取点赞/评论/分享/收藏。
- 真实业务调用已完成：本人作品列表、作品文本、收藏作品、CLI 来源标准化素材包均已取得并归档。

## 目录

| 路径 | 用途 |
| --- | --- |
| `runtime/bin/douyin-open-cli.exe` | 官方 CLI 二进制 |
| `runtime/skills/douyin-open-cli/` | 官方 Skill 与子命令参考 |
| `runtime/config/` | 官方支持的自定义配置目录（渠道标记等） |
| `runtime/data/` | 服务日志、任务/记录 JSON、服务令牌 |
| `runtime/publish/` | 发布预检唯一允许的视频目录 |
| `service/` | douyin-service 源码 |
| `tests/smoke.mjs` | 无需授权的 11 项冒烟测试 |
| `evidence/` | 安装、帮助、dry-run、测试与调用证据 |
| `_installer/install.ps1` | 已下载的官方安装脚本副本 |
| `DELIVERY.md` / `EVIDENCE_INDEX.md` / `TODO.md` | 交付清单、证据索引、未完成事项 |

## 启动

```powershell
cd "E:\抖音流水线\02_模块交付\抖音CLI接入\service"
node server.mjs
```

服务令牌在首次启动时生成于 `runtime/data/service.token`。所有业务接口都要求请求头：

```text
X-Douyin-Service-Token: <runtime/data/service.token 的内容>
```

`GET /health` 不需要令牌，供 Docker healthcheck 使用。

## 主要接口

| 用途 | 方法 路径 |
| --- | --- |
| 健康检查 | `GET /health` |
| CLI 版本与身份 | `GET /api/douyin/v1/cli/version` |
| 能力矩阵 | `GET /api/douyin/v1/capabilities` |
| 授权状态 | `GET /api/douyin/v1/auth/status` |
| 发起扫码 | `POST /api/douyin/v1/auth/login/begin` |
| 二维码图片 | `GET /api/douyin/v1/auth/qr.png` |
| 检查扫码结果 | `POST /api/douyin/v1/auth/login/complete` |
| 退出登录 | `POST /api/douyin/v1/auth/logout` |
| 本人作品列表 | `POST /api/douyin/v1/videos/list` |
| 作品文本 | `POST /api/douyin/v1/videos/text` |
| 收藏作品 | `POST /api/douyin/v1/favorites` |
| 生成素材包 | `POST /api/douyin/v1/research/material-pack` |
| 任务记录 | `GET /api/douyin/v1/jobs` |
| 定时任务配置/触发 | `GET|POST /api/douyin/v1/tasks`、`POST /api/douyin/v1/tasks/:id/run` |
| 发布预览 | `POST /api/douyin/v1/publish/preview` |
| 发布确认 | `POST /api/douyin/v1/publish/confirm`（当前固定 501） |
| 发布记录 | `GET /api/douyin/v1/publish/records` |

详细契约见 `OPENAPI.md`，n8n 接入见 `N8N.md`。

## 安全边界

- 子进程调用使用参数数组、`shell:false`、固定命令白名单和超时；不拼接 Shell 字符串。
- 用户输入只作为经过类型/范围校验的参数值进入白名单命令。
- 返回数据递归移除 `token/cookie/secret/credential/private_key/authorization` 类字段；`open_id` 脱敏。
- 不记录、`--debug-unsafe` 禁用；日志只记命令名、耗时、错误码与 LogID。
- 本地限流默认 2 秒/次、120 次/小时/命令，不绕过平台频控。
- 未授权、缺 scope、限流、网络异常均返回结构化错误和 `retry_after_seconds`。
- 发布、评论、完整作品详情等 CLI 不具备的能力一律 501；不使用任何非官方接口。

## 验证

```powershell
node "E:\抖音流水线\02_模块交付\抖音CLI接入\tests\smoke.mjs"
```

最近一次：11/11 通过，证据 `evidence/smoke_2026-12-08.json`。

Docker 侧连通性已用容器内 `wget` 验证，详见 `evidence/docker_connectivity_2026-12-08.txt`。

真实业务证据：`evidence/real_video_list_2026-12-08.json`、`real_video_text_7687230434200361124_2026-12-08.json`、`real_favorites_2026-12-08.json`、`real_material_pack_2026-12-08.json`。
