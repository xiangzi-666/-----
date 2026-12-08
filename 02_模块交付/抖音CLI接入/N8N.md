# n8n 接入说明

## 连通性

n8n 容器（容器名 `n8n`）已实测可通过 `host.docker.internal:8120` 访问宿主机 douyin-service：

```bash
docker exec -e TOKEN="$(cat 'E:/抖音流水线/02_模块交付/抖音CLI接入/runtime/data/service.token')" n8n \
  sh -c 'wget -qO- --header="x-douyin-service-token: $TOKEN" http://host.docker.internal:8120/api/douyin/v1/auth/status'
```

证据：`evidence/docker_connectivity_2026-12-08.txt`。

n8n 通过普通 HTTP Request 节点调用即可，不需要在容器内安装 CLI，也不需要挂载官方二进制。

## 固定配置

| 项 | 值 |
| --- | --- |
| Base URL | `http://host.docker.internal:8120` |
| Header | `X-Douyin-Service-Token: <runtime/data/service.token>` |
| 认证检查 | `GET /api/douyin/v1/auth/status` |
| 素材包（推荐） | `POST /api/douyin/v1/research/material-pack` |
| 素材包 webhook 别名 | `POST /webhook/douyin-material-pack` |
| 任务记录 | `GET /api/douyin/v1/jobs` |
| 作品数据回收 | `GET /api/douyin/v1/works/{item_id}/metrics` |
| 定时触发 | `POST /api/douyin/v1/tasks/{id}/run` |

令牌建议存为 n8n credential 或环境变量，不要写进节点注释或工作流导出文件。

## 推荐工作流（手动与定时共用）

1. **Schedule Trigger / Manual Trigger** → 同一个 Set 节点准备参数。
2. **HTTP Request：授权状态**
   `GET /api/douyin/v1/auth/status`
   - 若 `data.logged_in != true`：走通知分支，发送「授权过期，请重新扫码」，**终止本轮**，不调用业务接口。
   - 若 `data.missing_scopes` 与所需 scope 有交集：同样终止并通知。
3. **HTTP Request：生成素材包**
   `POST /api/douyin/v1/research/material-pack`
   ```json
   {
     "source": "own",
     "keywords": ["灯笼", "元宵"],
     "limit": 10,
     "time_range": { "start": 1700000000000, "end": 1796706587000 }
   }
   ```
   时间单位：`source=own` 为毫秒；`source=favorites` 为微秒。
4. **IF：任务结果**
   - `data.status == "succeeded"`：继续。
   - `data.status == "failed"`：读取 `data.error.code`。
     - `AUTH_REQUIRED` / `SCOPE_INSUFFICIENT`：通知重新授权。
     - `LOCAL_RATE_LIMIT`：按 `retry_after_seconds` 等待后重试一次。
     - `REQUEST_TIMEOUT` / `REQUEST_CANCELED` / `INVALID_CLI_JSON`：服务内部已重试 3 次；仍失败则记录并告警，不无限重试。
5. **Set：提取素材包**
   取 `data.result.pack`，字段见 `OPENAPI.md`。
6. **提交后续创作流程**
   把 `pack_id` 与选中的 `item_id` 列表交给现有导演/n8n 创作链。本模块不修改该链。
7. **记录**
   保存 `job_id`、`pack_id`、查询时间、数据来源、去重数量。

> 注意：当前官方 CLI 没有内容关键词搜索命令。第 3 步的「检索主题」是对本人作品/收藏作品或调用方传入的真实参考条目做本地关键词过滤。不要把这一步标成「全网搜索抖音」。

## 定时任务配置

可直接调用服务配置任务，也可在 n8n 自己用 Schedule Trigger。服务侧任务接口用于统一去重和记录：

```http
POST http://host.docker.internal:8120/api/douyin/v1/tasks
X-Douyin-Service-Token: <token>
Content-Type: application/json
```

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

触发：

```http
POST http://host.docker.internal:8120/api/douyin/v1/tasks/{task_id}/run
```

`auto_publish` 在服务侧强制为 `false`。定时触发默认只做检索、策划和制作，不投稿、不评论、不发消息。

## 去重与频控

- 服务按 `source + keywords + time_range + limit + reference_items` 生成指纹；10 分钟内相同任务返回已有 `job_id` 并带 `duplicate:true`。
- 素材包内部按 `item_id`（缺失时用标题+发布时间哈希）去重。
- 服务对每个 CLI 命令默认 2 秒最小间隔、120 次/小时上限；超限返回 `429 LOCAL_RATE_LIMIT` 和 `retry_after_seconds`。
- n8n 不要并发调用同一素材任务；收到 429 后按 `retry_after_seconds` 退避。

## 授权过期通知

服务在素材任务开始前检查 `auth status`。未登录或缺权限时：

```json
{
  "ok": true,
  "data": {
    "status": "failed",
    "error": {
      "code": "AUTH_REQUIRED",
      "notification": "授权已过期或缺少权限，需要重新扫码；本轮未执行任何业务检索。"
    }
  }
}
```

n8n 应把 `error.notification` 作为用户提示发送，不要继续调用业务接口。

## 失败重试策略

| 错误 | 处理 |
| --- | --- |
| `LOCAL_RATE_LIMIT` | 按 `retry_after_seconds` 等待，最多重试 1 次 |
| `REQUEST_TIMEOUT` / `REQUEST_CANCELED` / `INVALID_CLI_JSON` | 服务内已重试 3 次；n8n 不再重试，记录告警 |
| `AUTH_REQUIRED` / `SCOPE_INSUFFICIENT` | 不重试，通知扫码 |
| `UNSUPPORTED_CAPABILITY` | 不重试，修正流程设计 |

## 明确禁止

- 不调用任何非官方抖音接口或第三方 CLI。
- 不绕过平台频控、身份验证或授权限制。
- 不在定时流程中自动发布、评论、私信。
- 不在 n8n 工作流导出文件中写入服务令牌或 CLI 凭据。
