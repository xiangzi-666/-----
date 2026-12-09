# 评审证据根切换到 E 盘正式 runtime（已实际生效）

对象：`E:\AnimationLab\review-runtime\config\review.config.json`（T1-0 独占文件）

## 最终生效值

| 字段 | 变更前（C 盘历史） | 变更后（E 盘正式 runtime） |
|---|---|---|
| `mounts[1].windows_root` | `C:\Users\10839\Doubao\chats\2026-12-07\new-chat-3\video-service\data` | `E:\抖音流水线\.studio-runtime\video` |
| `staging.windows_dir` | `C:\...\video-service\data\videos\review-staging` | `E:\抖音流水线\.studio-runtime\video\videos\review-staging` |

`base_url`（`http://127.0.0.1:8102`）、`container_root`（`/data`、`/data/renders`）、`data_rel`、profiles 与策略均未改。完整统一 diff 见 `review-config.diff`；最初 C 盘版本副本见 `review.config.json.bak`（SHA256 `3784a506d163f81509817fc699e2bfd7f78aaefd27a939c520e58c056bfdd72b`）。

## 两步调整记录

1. 21:12 首次切换到 `E:\抖音流水线\.studio-runtime\review-evidence`（当时 `studio-video` 未发布宿主端口，无法实测映射）。
2. 00:12 T1-1 依 `compose-change-request.md` 实施 compose 变更后确认：`studio-video` 的 `/data` 实际挂载是 `E:\抖音流水线\.studio-runtime\video`。为使 pathmap 与真实容器挂载一致，将根修正为 `.studio-runtime\video`（仍是 E 盘正式 runtime，不含任何 C 盘路径）。`review-evidence` 空目录删除被沙箱安全删除机制拦截，保留为空目录、无副作用。

## 实际运行验证（2026-12-10 00:14–00:15 +0800）

- 生成受控异常样本：`python tests/make_fixtures.py`，6 个样本经 `studio-video` `/video/encode` 编码成功，manifest `data_root=E:\抖音流水线\.studio-runtime\video`（`review-fixture-build.txt`）。
- 真实 L1 评审：`python -m review_runtime review --input E:\抖音流水线\.studio-runtime\video\videos\review-fixtures\bad_black.mp4 --profile fixture-320x180-30fps --work-id t1-0-live-verify --with-evidence`，全链路 6 个 job succeeded；verdict `fail`（该样本本身注入 1.5s 黑场，属预期结果，用于验证链路而非验收成片）。
- **新证据落 E 盘**：`E:\抖音流水线\.studio-runtime\video\analysis\review\2127f7f0\`（quality-check.json、contact-sheets/evidence.jpg、keyframes/、full/*），报告在 `E:\AnimationLab\review-runtime\out\20261210T001514_...\`。sidecar `path_mapping.source.method=mount`，windows 路径全部指向 E 盘根。
- **C 盘零写入**：复核指纹 `c-drive-evidence-fingerprint.final.txt`，仍为 2973 个文件，路径集合与初始 diff 0 行。
- 输出：`review-live-run.txt`、命令见 `live-run-commands.txt`。

## 回滚

```powershell
Copy-Item -LiteralPath 'E:\AnimationLab\review-runtime\config\review.config.json.bak' `
  -Destination 'E:\AnimationLab\review-runtime\config\review.config.json' -Force
```

注意：回滚到 C 盘根仅适用于 legacy `video-service`（`/data` 指 C 盘）场景；当前正式链路为 `studio-video`（`/data` 指 E 盘 `.studio-runtime\video`），回滚会导致路径映射失配。本任务新增的 E 盘评审产物保留，不删除。
