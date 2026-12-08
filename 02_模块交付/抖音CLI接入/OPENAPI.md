# 工作台接入契约（提交 AI-1）

Base URL（工作台后端从容器内访问）：`http://host.docker.internal:8120`
Base URL（宿主机访问）：`http://127.0.0.1:8120`

所有业务请求必须带：

```http
X-Douyin-Service-Token: <服务端生成，读取 runtime/data/service.token>
Content-Type: application/json
```

`GET /health` 不需要令牌。**令牌只在工作台后端/n8n 配置中保存，不下发前端、不写浏览器代码、不进日志。**

统一响应：

```json
{ "ok": true, "data": { } }
{ "ok": false, "error": { "code": "...", "message": "...", "retry_after_seconds": 1 } }
```

## 1. 抖音账号连接与授权状态

`GET /api/douyin/v1/auth/status`

```json
{
  "ok": true,
  "data": {
    "logged_in": true,
    "credential_status": null,
    "open_id_masked": "_000***Kh8o",
    "expires_at": "2026-12-08T19:19:34.2538992+08:00",
    "token_expired": null,
    "missing_scopes": [],
    "reauthorization_required": null,
    "required_scopes": ["user_info", "user.video.engagement.records", "user.video.list.info"],
    "checked_at": "2026-12-08T05:19:37.093Z",
    "source": "douyin-open-cli"
  }
}
```

UI 建议：连接按钮、状态徽标、「未授权 / 已连接 / 授权过期 / 权限不足 / 需重新授权」。不展示 `scope` 明细给普通用户，只展示引导文案。

## 2. 扫码登录及重新授权

- `POST /api/douyin/v1/auth/login/begin`，空 JSON `{}`。
  返回 `data.status=pending` 时展示二维码；`status=success` 表示复用已有登录态，不需扫码。
- 二维码图片：`GET /api/douyin/v1/auth/qr.png`，同样需要令牌头。工作台后端取图后以 `image/png` 转发给前端，或转换成 blob URL。不要要求浏览器在 `<img src>` 中直接带令牌头。
- `POST /api/douyin/v1/auth/login/complete`，空 JSON `{}`。若 `data.status=pending`，按 `retry_after_seconds` 串行重试；只有 `status=success` 且随后 `auth/status` 的 `logged_in=true` 才算成功。
- 退出：`POST /api/douyin/v1/auth/logout`，请求体 `{"confirm": true}`。

二维码 `expires_at` 来自本次响应，不自行猜测有效期。二维码只展示给发起登录的用户，不上传到外部服务。

## 3. 内容搜索与参考作品浏览

**当前官方 CLI 没有内容关键词搜索命令。** 不要在工作台做「全网搜索抖音」的假入口。

可提供的真实浏览入口：

- `POST /api/douyin/v1/videos/list`
  ```json
  { "count": 10, "min_time": 0, "max_time": 1796706587000 }
  ```
  时间单位毫秒；返回 `data` 为 CLI 原始响应，`normalized_items` 为归一化条目数组。
- `POST /api/douyin/v1/favorites`
  ```json
  { "count": 10, "min_time": 0, "max_time": 1796706587000000 }
  ```
  时间单位微秒。
- `POST /api/douyin/v1/videos/text`
  ```json
  { "video_id": "7687230434200361124" }
  ```
  返回 `data.high_quality_text`。真实调用确认：**只能查自己的作品**；他人作品会返回 `err_no=28001007 只能查自己的视频`。部分作品该字段为空字符串，素材包会保留 null，不用描述冒充口播。

UI 建议：标题改为「本人作品 / 收藏参考」，检索框只用于本地过滤已取得条目；如需全网参考，由调用方通过 `source=provided` 传入真实条目，并标注来源。

## 4. 选题素材包预览

`POST /api/douyin/v1/research/material-pack`

```json
{
  "source": "own",
  "keywords": ["灯笼", "元宵"],
  "limit": 10,
  "time_range": { "start": 1700000000000, "end": 1796706587000 }
}
```

`source` 可选 `own`（本人作品）、`favorites`（收藏作品）、`provided`（调用方传入真实参考条目）。`provided` 时需要：

```json
{ "source": "provided", "keywords": ["原创"], "reference_items": [{ "item_id": "9001", "desc": "参考标题", "high_quality_text": "参考文本" }] }
```

返回 `data` 为任务记录，成功后 `data.result.pack` 是标准化素材包：

```json
{
  "schema_version": "douyin-material-pack/v1",
  "pack_id": "uuid",
  "generated_at": "2026-12-08T...",
  "query": { "keyword": "灯笼 / 元宵", "source": "own", "time_range": { "start": "0", "end": "...", "unit": "ms" }, "count_limit": 10, "queried_at": "..." },
  "items": [{
    "item_id": "7687230434200361124",
    "item_id_numeric_field": "7687230434200361000",
    "title": "重邮里面为什么老是有人偷快递啊？真的是啥都偷",
    "description": "重邮里面为什么老是有人偷快递啊？真的是啥都偷",
    "source_url": "https://www.iesdouyin.com/share/note/7687230434200361124/?...",
    "publish_time": "2026-09-19T13:00:11.000Z",
    "publish_time_raw": "1789822811",
    "transcript": "重邮里面为什么老是有人偷快递？真的是什么都偷。",
    "metrics": { "play_count": null, "digg_count": 15, "comment_count": 4, "share_count": 6, "collect_count": 0 },
    "data_availability": { "transcript": "video_text", "metrics": "cli_response", "source_url": "cli_response" },
    "provenance": { "source": "douyin-open-cli", "command": "video list", "queried_at": "...", "scope": "user.video.list.info", "item_id_source": "share_url_exact", "transcript_command": "video text" },
    "usage_notice": "仅作为原创选题参考；不得复制原作者文案、音频、画面或视频素材。"
  }],
  "dedupe": { "key": "item_id or sha256(title|publish_time_raw)", "removed_count": 0 },
  "summary": { "item_count": 1, "with_transcript": 1, "with_metrics": 1, "with_source_url": 1 },
  "limitations": ["当前 CLI 1.0.12 没有内容关键词搜索命令；...", "作品列表实际返回 StatisticsInfo...", "CLI 把大于 2^53 的作品 ID 作为 JSON 数字输出会丢精度...", "video text 仅允许查询自己的作品..."],
  "creation_rules": { "original_only": true, "allowed_use": "reference_only", "no_copy_of_title_desc_transcript_video": true, "ai_generated_content_label_required_if_published": true, "warnings": [] }
}
```

相同参数在 10 分钟内重复提交会返回同一 `job_id` 并带 `duplicate:true`，防止重复进入创作流程。

## 5. 手动发起创作

工作台从素材包中选择条目后，应将 `pack_id` + 选中的 `item_id` 列表传给既有创作链（导演 Agent / n8n），**不要**把 CLI 参数传给前端或让前端调用 CLI。本模块不修改导演 Agent 与 n8n 工作流；调用点由 AI-1/总控按统一接口清单对接。

## 6. 定时创作任务配置

- `POST /api/douyin/v1/tasks`
  ```json
  {
    "name": "每日灯笼选题",
    "cron": "0 30 8 * *",
    "enabled": true,
    "source": "own",
    "keywords": ["灯笼"],
    "limit": 10,
    "time_range": { "start": 0, "end": 1796706587000 }
  }
  ```
  返回任务对象，`auto_publish` 强制为 `false`。
- `GET /api/douyin/v1/tasks` 查看任务。
- `POST /api/douyin/v1/tasks/{id}/run` 手动或定时触发同一套素材包流程，返回 `{ task, job }`。

前端只展示 cron 的可视化配置（每天/每周/时间），不展示 CLI 命令行参数。

## 7. 待发布作品列表

当前 CLI 无发布能力，因此没有平台侧「待发布」列表。`GET /api/douyin/v1/publish/records` 返回本地发布记录数组，当前为空。工作台可展示来自项目/成片服务自己的待发布队列，但不得标注为「已同步抖音」。

## 8. 发布前确认

`POST /api/douyin/v1/publish/preview`

```json
{
  "video_path": "E:\\抖音流水线\\02_模块交付\\抖音CLI接入\\runtime\\publish\\demo.mp4",
  "project_id": "项目ID",
  "title": "标题",
  "ai_generated_content_label": true
}
```

`video_path` 必须位于 `runtime/publish` 目录内，否则返回 `PATH_OUT_OF_SCOPE`。返回预览对象含 `sha256`、`size_bytes`、`checklist`、`publish_supported:false`、`dry_run_only:true`。

`POST /api/douyin/v1/publish/confirm` 当前固定返回：

```json
{ "ok": false, "error": { "code": "UNSUPPORTED_CAPABILITY", "message": "当前官方 CLI 不支持视频上传/发布，未执行任何投稿" } }
```

即使 `confirm:true` 也不执行投稿。UI 应明确显示「当前官方 CLI 不支持自动发布，请通过抖音官方渠道人工发布并回填记录」。

## 9. 发布记录与作品数据

- `GET /api/douyin/v1/publish/records`：本地发布记录（当前为空）。
- `GET /api/douyin/v1/works/{item_id}/metrics`：从本人作品列表的 `StatisticsInfo` 回收 `digg_count / comment_count / share_count / collect_count`；`play_count` 未返回时为 null。作品不在已授权账号列表中返回 404。
  ```json
  { "ok": true, "data": { "item_id": "7687230434200361124", "metrics": { "play_count": null, "digg_count": 15, "comment_count": 4, "share_count": 6, "collect_count": 0 }, "source": "video list / ItemInfo.StatisticsInfo", "log_id": "...", "queried_at": "..." } }
  ```
- `GET /api/douyin/v1/comments`：固定 501，官方 CLI 无评论命令。

不得用搜索/文本接口伪造评论或播放量。

## 错误码速查

| 状态 | code | 含义 |
| --- | --- | --- |
| 401 | `UNAUTHORIZED` | 缺少服务令牌 |
| 400 | `INVALID_PARAM` / `BODY_TOO_LARGE` / `PATH_OUT_OF_SCOPE` | 请求不合法 |
| 401 | `AUTH_REQUIRED` / `SCOPE_INSUFFICIENT` | 需要重新扫码授权 |
| 429 | `LOCAL_RATE_LIMIT` | 本地限流，按 `retry_after_seconds` 退避 |
| 501 | `UNSUPPORTED_CAPABILITY` | 官方 CLI 不具备该能力 |
| 502/504 | `REQUEST_TIMEOUT` / `CLI_EXIT_*` / `INVALID_CLI_JSON` | CLI 执行或输出异常 |
