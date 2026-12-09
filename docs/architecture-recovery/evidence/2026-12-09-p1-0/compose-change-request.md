# compose.yaml 变更申请（仅申请，T1-0 未实施）

收件人：T1-1（`compose.yaml` 唯一负责人）。本任务未编辑 `compose.yaml` / `stack.ps1` / `stack/**`。

## 原因

- `review-runtime` 运行在宿主，`review.config.json` 的 `base_url=http://127.0.0.1:8102` 指向 legacy `video-service`（宿主 8102）。
- 握手完成后 T1-0 将停止 legacy；届时宿主 `127.0.0.1:8102` 无监听，评审会失败。
- 正式 `studio-video` 使用同一 `video-service:1.0.0` 镜像、已具备 `/health` 与全套产物，但只在 `n8n-net` 内暴露 8102，宿主无法访问。

## 期望 diff（由 T1-1 评估并实施）

```yaml
  studio-video:
    image: video-service:1.0.0
    pull_policy: never
    restart: unless-stopped
+   ports:
+     - "127.0.0.1:8102:8102"
    volumes:
      - ./.studio-runtime/video:/data
      - ./.studio-runtime/renders:/data/renders:ro
```

实施顺序约束：必须在 `startup-table-ready` 握手完成、legacy `video-service` 停止后再发布该端口，否则宿主 8102 冲突。若 T1-1 选择其他等效方案（例如 review runner 改为容器网络内调用），以 T1-1 的启动表为准，本申请不强制。

## 验收方法

1. `docker ps` 显示 `studio-video` 发布 `127.0.0.1:8102`，`curl http://127.0.0.1:8102/health` 返回 200。
2. 8787 `/api/health/layers` 仍 `ready=true`、`blockedServices=[]`。
3. 评审任务能写入 `E:\抖音流水线\.studio-runtime\review-evidence`，C 盘新增 0 条证据。
4. `stack.ps1 up` 不重启 legacy，8790 仍不在启动表。

## 回滚

移除上述 `ports` 段并由 T1-1 重启 compose；恢复 legacy 时先确认 8102 已释放，再执行 `docker start video-service`。不删除容器、镜像、runtime 数据与历史证据。
