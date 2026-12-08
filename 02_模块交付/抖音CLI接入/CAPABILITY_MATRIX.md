# douyin-open-cli 1.0.12 实际能力矩阵

依据：已安装版本的 `-h` / `help` 输出、官方 Skill `SKILL.md` 与 `references/*.md`、`--dry-run` 实测，以及授权后的真实业务调用。未根据宣传材料推断任何命令。

根帮助的真实命令只有：`auth`、`user`、`video`、`self`、`help`。

## 1. 可用能力

| 能力 | 真实命令 | 参数 | 返回结构（实际/文档） | 授权要求 | 频率限制 | 错误处理 |
| --- | --- | --- | --- | --- | --- | --- |
| CLI 版本 | `douyin-open-cli --version` | 无 | 纯文本 `douyin-open-cli version 1.0.12` | 无 | 本地 2 秒/次，120 次/小时 | 启动失败/超时 → `CLI_SPAWN_FAILED` / `REQUEST_TIMEOUT` |
| 版本检查 | `self update --check` | `--check` | `data.current_version`、`latest_version`、`update_available`、`updated` | 无 | 同上 | 业务 `ok=false` 保留错误与 LogID |
| 授权状态 | `auth status` | `--output json` | `data.logged_in`、`credential_status`、`open_id`、`expires_at`、`token_expired`、`missing_scopes`、`reauthorization_required`、`required_scopes`、`requested_scopes`、`scope_verification` | 无，不联网续期 | 同上 | 区分凭据缺失、过期、scope 不足、元数据缺失 |
| 扫码授权 | `auth login --begin` / `--complete` | `--begin`、`--complete`、`--force`、`--key-dir`、`--output` | `data.status=pending|success`、`qr_image_path`、`expires_at`、`retry_after_seconds`、`interval_seconds`、`verification_url` | 用户扫码 | 按 `retry_after_seconds` 串行；二维码有效期由服务端给出 | `AUTH_DEVICE_UNAVAILABLE`、`REQUEST_TIMEOUT`、pending 未完成 |
| 退出登录 | `auth logout` | `--output json` | `ok` / `data` | 当前本地登录态 | 本地 2 秒/次 | 需用户明确意图，不作为排障手段 |
| 本人作品列表 | `video list` | `--count 1-30`、`--min-time ms`、`--max-time ms`、`--extra`、`--data` | 服务端原始 JSON；字段以真实响应为准。快捷请求：`POST /dy_open_api/v1/doubao/video/publish_list/`，body `Count/MinTime/MaxTime/Extra` | `user.video.list.info` | 时间 `[MinTime, MaxTime)` ms；Count 1-30；Cursor 可作下次 MaxTime；本地 2 秒/120 次每小时 | `AUTH_REQUIRED`、`AUTH_REFRESH_FAILED`、`REQUEST_TIMEOUT`、`REQUEST_CANCELED` |
| 作品文本/口播 | `video text`（`video parse` 同接口） | `--video-id 正整数` 或 `--data {"item_id":"..."}` | `data.high_quality_text`；接口 `POST /dy_open_api/v1/search/video/high_quality_text/`。真实响应中部分作品为空字符串 | `user.video.engagement.records` | 本地 2 秒/次；同一 item_id 不自动重试 | `item_id not available`；他人作品返回 `err_no=28001007 只能查自己的视频`，不重试 |
| 收藏作品 | `user favorites` | `--count 1-30`、`--min-time us`、`--max-time us`、`--extra`、`--data` | 服务端原始 JSON；`POST /dy_open_api/v1/doubao/video/collect_list/` | `user.video.engagement.records` | 时间微秒，Count 1-30；本地 2 秒/120 次每小时 | 空列表不代表未登录；按真实错误与 LogID 解释 |
| 本地预览 | 上述只读命令加 `--dry-run` | `--dry-run` | `data.method/url/query/body/headers/scope/submitted=false` | 无，不发送请求 | 本地 2 秒/次 | 只证明本地参数合法，不证明服务端接受 |

## 2. 不存在或不可用的能力

| 需求 | 实际情况 | 服务行为 |
| --- | --- | --- |
| 抖音内容关键词搜索 | 无 `search` 命令；`video text` URL 中的 `/search/` 是文本接口，不是内容搜索 | `GET .../research/search` → `501 UNSUPPORTED_CAPABILITY` |
| 账号资料（昵称/头像/粉丝） | 无 profile 命令；`auth status` 只有本地 `open_id` 与授权元数据 | 不虚构账号资料；仅返回脱敏 `open_id_masked` |
| 按作品 ID 获取完整详情 | 只有 `video text` 返回 `high_quality_text`；没有 detail 命令 | 标题/描述/时间等仅从列表响应实际字段提取，缺失为 null |
| 评论读取 | 无 comment 命令 | `GET .../comments` → 501 |
| 作品数据与互动数据 | 无独立 metrics 命令，但真实列表响应含 `ItemInfo.StatisticsInfo`：`DiggCountI64`、`CommentCountI64`、`ShareCountI64`、`CollectCount` | 服务提取为 `digg_count/comment_count/share_count/collect_count`；`play_count` 未见则 null |
| 视频上传与发布 | 无 upload/publish 命令；`--yes` 是通用写操作开关，但当前版本没有对应写命令 | `POST .../publish/confirm` → 501，不执行任何投稿 |
| 发布结果查询 | 没有发布命令，自然没有发布结果查询命令 | `GET .../publish/records` 只返回本地记录，当前为空；不伪造平台状态 |
| Windows 自升级 | 官方明确 Windows 暂不支持 `self update` | 用 `install.ps1 -Force` 同目录参数重装 |

## 3. 参数与返回细节

### `video list`

- `--min-time` / `--max-time` 单位是**毫秒**，范围 `[MinTime, MaxTime)`。
- `Count` 范围 1-30；过滤后可能少于 Count，不代表未登录。
- `--type image` 尚未确认支持，服务未开放该参数。
- 服务通过 `extractItems()` 兼容 `data.list / data.items / data.aweme_list / data.video_list / data.results / data.data.list` 等真实结构；字段缺失时留空，不补造。

### `video text` / `video parse`

- 两者调用同一个接口，不是离线解析，也不是下载视频。
- `item_id` 只能来自用户或真实查询结果；服务仅接受 1 到 2^63-1 的正整数字符串。
- 若上游结果已含 `high_quality_text`，素材包直接复用，不重复请求。

### `user favorites`

- 时间单位是**微秒**，与 `video list` 的毫秒不同；服务按 source 自动选择单位。
- 收藏不等于点赞；不默认抓取全部收藏。

## 4. 错误码与处理

| 错误码 | 来源 | 处理 |
| --- | --- | --- |
| `AUTH_REQUIRED` / `AUTH_REFRESH_FAILED` | 官方 Skill | 停止本轮业务调用，通知重新扫码；不自动重登、不盲目重试 |
| `AUTH_DEVICE_UNAVAILABLE` | 官方 Skill | 设备身份采集失败；等待恢复或由用户显式 `--force` 重新授权 |
| `REQUEST_TIMEOUT` / `REQUEST_CANCELED` | 官方 Skill | 读取 `error.details`；只读命令有限重试，写命令先核对平台记录 |
| `WRITE_OUTCOME_UNKNOWN` | 官方 Skill | 不自动重发写入，先核对平台记录 |
| `item_id not available` | 官方接口 | 保留 LogID，不对同一 ID 自动重复请求 |
| `API_ERROR / err_no=28001007` | 真实调用验证 | `video text` 只能查自己的作品；他人作品不重试，把错误与 LogID 返回调用方 |
| `LOCAL_RATE_LIMIT` | douyin-service | 返回 `retry_after_seconds`，调用方退避，不并发绕开 |
| `CLI_EXIT_*` / `INVALID_CLI_JSON` | douyin-service | 保留日志与脱敏输出；非零退出但 stdout 有 JSON 时按结构化 `API_ERROR` 处理 |
| `UNSUPPORTED_CAPABILITY` | douyin-service | 501；明确说明官方 CLI 不支持，不调用非官方工具 |

## 5. dry-run 实测证据

| 命令 | dry-run 输出要点 |
| --- | --- |
| `video list --count 1 --dry-run` | `POST https://open.douyin.com/dy_open_api/v1/doubao/video/publish_list/`，body `{"MaxTime":1796706587161,"Count":1}`，`scope=user.video.list.info`，`submitted=false` |
| `video text --video-id 123 --dry-run` | `POST https://open.douyin.com/dy_open_api/v1/search/video/high_quality_text/`，body `{"item_id":"123"}`，`scope=user.video.engagement.records`，`submitted=false` |
| `user favorites --count 1 --dry-run` | `POST https://open.douyin.com/dy_open_api/v1/doubao/video/collect_list/`，body `{"Count":1,"MaxTime":1796706588460870}`，`scope=user.video.engagement.records`，`submitted=false` |

原始文件：`evidence/dryrun_*_2026-12-08.json`。

## 6. 授权后真实调用验证

| 项目 | 真实结果 |
| --- | --- |
| 扫码授权 | `status=success`，`logged_in=true`，`missing_scopes=[]` |
| `video list --count 10` | 返回 `ItemIds`/`AwemeList`，含 `ItemInfo.BaseInfo`、`ShareInfo.Url`、`StatisticsInfo`；LogID `20261208131946E3468D2586B38DF1DF82` |
| `video text --video-id 7687230434200361124` | `high_quality_text="重邮里面为什么老是有人偷快递？真的是什么都偷。"`，LogID `2026120813210614B422D8D7C027EE54DA` |
| `video text --video-id 7711691233659211018`（收藏作品） | `err_no=28001007 只能查自己的视频`，不重试 |
| `user favorites --count 10` | 返回 `Items` 数组，结构与 `AwemeList` 类似 |
| 素材包 | `pack_id=6cfecd0a-1677-403f-92fe-cd4e258e3551`，1 条命中「快递」的条目，含口播文本与点赞/评论/分享/收藏数据 |

真实响应文件：`evidence/real_video_list_2026-12-08.json`、`real_video_text_*_2026-12-08.json`、`real_favorites_2026-12-08.json`、`real_material_pack_2026-12-08.json`。

> 精度注意：CLI 将大于 2^53 的作品 ID 作为 JSON 数字输出会丢精度（例如 `Id=7687230434200361000`）。服务优先从 `ShareInfo.Url` 提取精确 ID `7687230434200361124`，并在 `provenance.item_id_source` 标注来源。

## 7. 与外部「9 模块 37 命令」说法的差异

2026-12-08 13:33 CST 复核：官方版本接口仍为 `1.0.12`，本地二进制也是 `1.0.12`。实际帮助与 Skill 索引只有 4 个业务分组、9 个可用命令路径（`auth login/status/logout`、`video list/text/parse`、`user favorites`、`self update`、`help`）。直接请求 `search`、`comment`、`history`、`avatar`、`high-code-avatar`、`video upload/publish/get` 均返回 `INVALID_ARGUMENT: unknown command`。

因此外部资料所述的站内搜索、上传投稿、评论互动、观看历史、AI 分身和自建 Agent 分身等能力，**在当前官方发行版 1.0.12 中不存在**，不是部署方式、PATH 或授权范围导致的缺失。若后续官方发布包含这些命令的版本，需重新读取新版 `help` 与 Skill 后再更新本矩阵；在此之前不按宣传资料推断。复核记录：`evidence/external_claims_recheck_2026-12-08.txt`。
