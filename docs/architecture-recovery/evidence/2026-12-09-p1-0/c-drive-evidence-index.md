# C 盘历史评审证据盘点（只读）

路径：`C:\Users\10839\Doubao\chats\2026-12-07\new-chat-3\video-service\data`

## 指纹与结论

| 项 | 初始（21:11） | 中间（21:16） | 最终（22:04） | 结论 |
|---|---|---|---|---|
| 普通文件数 | 2973 | 2973 | 2973 | 无新增、无删除 |
| 目录数 | 686 | — | — | 未移动、未删 |
| 相对路径集合 | 2973 条 | 2973 条 | 2973 条 | 两次 `diff` 均为 0 行 |
| 最新 mtime（初始） | `state/jobs.db-shm` 2026-12-09T20:59:49.5985262000 | — | — | 记录值 |
| 内容/大小变化 | — | 仅 `state/jobs.db-shm` mtime 更新为 2026-12-09T21:13:59.3589301000 | 与中间态一致 | 大小仍 32768 字节；因只读 SQLite 连接触发的共享内存文件元数据变化，非新增/移动/重写 |

最终指纹：`c-drive-evidence-fingerprint.final.txt`（2973 条，与 before 的路径集合 diff 为 0 行）。停机操作未触碰 C 盘。

原始逐文件指纹（时间戳、mtime、字节数、相对路径）：`c-drive-evidence-fingerprint.before.txt`、`c-drive-evidence-fingerprint.after.txt`。

顶层目录：`analysis`、`audio`、`references`、`renders`、`state`、`subtitles`、`temp`、`videos`。L1 评审原始产物在 `analysis/review/<id>/`，包含 `quality-check.json` 与 `contact-sheets/`、`full/`、`keyframes/`、`scenes/`；状态库为 `state/jobs.db`（948 条历史 job，只读查询）。

## 历史引用

- `docs/architecture-recovery/11_P0_正式基线收敛验收_2026-12-09.md:131`：评审 L1 的 video-service 分析与 contact sheet 由独立 C 盘实例生成，`review-evidence.json` 的 EV-007～EV-029 仍指向 C 盘绝对路径。
- `docs/architecture-recovery/13_架构计划修订_2026-12-09.md:57,156,159`：保留 C 盘证据，旧 EV 路径视为历史引用，不做批量改写。
- `docs/architecture-recovery/08_并行开发任务与AI分工.md:126`：本盘点项要求。
- 正式 runtime 的 `review-evidence.json` 中同样存在 EV-001～EV-032 条目（示例 job `97b266f6-...`），其中 EV-007～EV-029 属历史 C 盘引用范围；本任务不改写这些引用。

## 处置

保留原位置、只读。新评审证据写入 E 盘正式 runtime，配置切换见 `review-root-switch.md`。本任务新增证据 0 条在 C 盘。
