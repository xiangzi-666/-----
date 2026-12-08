# 证据索引

所有证据位于 `E:\抖音流水线\02_模块交付\抖音CLI接入\evidence\`。

| 文件 | 证明内容 |
| --- | --- |
| `install_2026-12-08.log` | 官方 `install.ps1` 实际执行成功，版本 1.0.12，二进制与 Skill 安装到 E 盘，用户级 PATH 更新 |
| `auth_status_before_login_2026-12-08.json` | 扫码前 CLI 真实状态：`credential_status=missing`、`logged_in=false`、所需 scope 列表 |
| `self_update_check_2026-12-08.json` | `current_version=1.0.12`、`latest_version=1.0.12`、`update_available=false` |
| `help_root_2026-12-08.txt` | 根命令真实集合：`auth / user / video / self / help` |
| `help_auth_-h_2026-12-08.txt`、`help_help_*.txt` | 各子命令真实参数；无 search/upload/publish/comment 命令 |
| `dryrun_video_list_2026-12-08.json` | `video list` 真实请求方法、URL、body、scope、`submitted=false` |
| `dryrun_video_text_2026-12-08.json` | `video text` 真实请求方法、URL、body、scope、`submitted=false` |
| `dryrun_user_favorites_2026-12-08.json` | `user favorites` 真实请求方法、URL、body、scope、`submitted=false` |
| `auth_login_begin_2026-12-08.json` | 扫码流程真实返回：`status=pending`、`qr_image_path`、`expires_at`、`retry_after_seconds`、`verification_url`；同时记录 WMIC 被沙箱拦截 |
| `qr_login_2026-12-08.png` / `qr_login_current.png` | 本次发放并通过结果视图展示的二维码图片副本 |
| `auth_login_complete_check2_2026-12-08.json` | 早期的 pending 检查记录 |
| `auth_login_complete_success_2026-12-08.json` | 用户扫码确认后 `status=success`、`logged_in=true`、`open_id_masked`、`expires_at`、`missing_scopes=[]` |
| `service_auth_status_after_login_2026-12-08.json` | 授权后服务接口返回脱敏登录态 |
| `real_video_list_2026-12-08.json` | 真实本人作品列表：`ItemIds`/`AwemeList`/`ItemInfo.BaseInfo`/`ShareInfo.Url`/`StatisticsInfo` |
| `real_video_text_7687230434200361124_2026-12-08.json` | 真实口播文本：`high_quality_text="重邮里面为什么老是有人偷快递？真的是什么都偷。"` |
| `real_video_text_error_others_2026-12-08.json` | 他人作品调用 `video text` 返回结构化 `API_ERROR / err_no=28001007`，不重试 |
| `real_favorites_2026-12-08.json` | 真实收藏作品列表：`Items` 数组 |
| `real_material_pack_2026-12-08.json` | CLI 来源标准化素材包：`pack_id=6cfecd0a-...`，1 条命中「快递」的条目，含口播与互动数据 |
| `real_metrics_7687230434200361124_2026-12-08.json` | 作品数据回收接口真实返回：点赞 15 / 评论 4 / 分享 6 / 收藏 0 / 播放量 null |
| `smoke_2026-12-08.json` | 11/11 冒烟测试通过：鉴权、能力矩阵、脱敏、白名单、dry-run、素材包、去重、501、路径越权 |
| `docker_connectivity_2026-12-08.txt` | n8n 容器与工作台容器均可通过 `host.docker.internal:8120` 访问宿主机服务 |
| `service_cli_version_2026-12-08.json` | 服务接口返回 CLI 版本、路径、配置目录、发布能力状态 |
| `service_auth_status_2026-12-08.json` | 服务接口返回脱敏授权状态，无 token/cookie 字段 |
| `external_claims_recheck_2026-12-08.txt` | 复核外部「9 模块 37 命令」说法：官方版本仍为 1.0.12，实际命令树只有 auth/user/video/self/help；search/comment/history/avatar/high-code-avatar/video upload/publish/get 均不存在 |

## 未产生的证据

- 发布预检完整示例（已有路径越权拦截证据，未放真实视频）。
- 实际投稿证据：官方 CLI 1.0.12 不支持上传/发布，保持 501。
