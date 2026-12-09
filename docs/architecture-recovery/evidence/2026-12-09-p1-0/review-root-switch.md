# 评审证据根切换到 E 盘正式 runtime

对象：`E:\AnimationLab\review-runtime\config\review.config.json`

## 变更

| 字段 | 变更前 | 变更后 |
|---|---|---|
| `mounts[1].windows_root` | `C:\Users\10839\Doubao\chats\2026-12-07\new-chat-3\video-service\data` | `E:\抖音流水线\.studio-runtime\review-evidence` |
| `staging.windows_dir` | `C:\...\video-service\data\videos\review-staging` | `E:\抖音流水线\.studio-runtime\review-evidence\videos\review-staging` |

`base_url`（`http://127.0.0.1:8102`）、`container_root`、`data_rel`、profiles 与策略均未改。完整统一 diff 见 `review-config.diff`；改前文件副本见 `review.config.json.bak`（SHA256 `3784a506d163f81509817fc699e2bfd7f78aaefd27a939c520e58c056bfdd72b`）。

## 验证

- 备份：改前后 SHA256 相同（备份动作本身不改动源）；改后文件 SHA256 `0a18090b2ca9d9d1dc0333fe044fa4b46202486a800722df9840e7cc5eb15f3b`。
- 目标目录已创建：`E:\抖音流水线\.studio-runtime\review-evidence\videos\review-staging`。
- 离线生效验证（不重启服务）：`python -m review_runtime config` 输出见 `review-config-effective.txt`，其中 `staging` 与 `mounts[1].windows_root` 均为 E 盘新根，且配置中已无 C:\Users\10839\Doubao 路径。
- **真实运行验证未完成**：21:10–21:15 Docker 守护进程不可用、8791 review runner 无监听；按计划需与 T1-1 协调服务重启窗口后再跑一条真实评审任务，确认新证据实际落 E 盘。本项状态：WAITING_SHARED_ENV。

## 回滚

```powershell
Copy-Item -LiteralPath 'E:\AnimationLab\review-runtime\config\review.config.json.bak' `
  -Destination 'E:\AnimationLab\review-runtime\config\review.config.json' -Force
```

不删除 `E:\抖音流水线\.studio-runtime\review-evidence`（空目录保留无害）。
