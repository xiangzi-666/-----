# 8787 历史任务只读盘点

时间：2026-12-09 21:13 +0800。数据源：`E:\抖音流水线\.studio-runtime\studio.sqlite`（以 `mode=ro` 只读 URI 打开）与 `.studio-runtime/jobs` 目录。未通过写接口、未迁移、未删除、未修改任何任务。

## 数量与状态

- `jobs` 表：20 条；状态分布 `succeeded` 16、`failed` 3、`cancelled` 1。
- 创建时间范围：`2026-12-07T19:15:56.113Z` ～ `2026-12-09T08:11:46.788Z`（UTC）。
- 更新时间范围：`2026-12-07T19:20:25.579Z` ～ `2026-12-09T08:12:17.886Z`（UTC）。
- `.studio-runtime/jobs` 目录：64 个任务产物目录（含早期产物，数量与 DB 记录不同源，不做合并或清理）。
- 任务字段集合：`id, record.status, record.created, record.updated, stages, execution, review, dispatch, input, config, notes, parent, error`。

原始输出：`jobs-inventory-raw.txt`、`jobs-inventory-analysis.json`。

## 对比与结论

- 与 P0 文档一致：19 条历史任务 + P0 pilot 任务 = 20 条 DB 记录；P0 文档称“8787 历史 19 条任务未迁移”，本次只读复核未发现任何迁移写入。
- C 盘 legacy video-service 的 `state/jobs.db` 另有 948 条历史记录（只读查询），与 8787 正式 DB 完全独立，本任务未合并。
- 8787 实时健康未能在本次复核中验证：Docker API 不可用、8787 端口无监听；P0 时点快照 `health-8787.json` 为 `ready=true`、`blockedServices=[]`。共享环境恢复后需复测，不把当前不可用归因为 T1-0。

## 处置

保持历史任务完整，不迁移、不作为验收样本、不删目录。
