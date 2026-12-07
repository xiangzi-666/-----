# 项目数据总库

- 项目：抖音流水线
- 建立时间：2026-12-07 19:32 CST
- 原则：**项目内保存全量数据副本**；原件保留，运行中的服务暂不改挂载。
- 总账：`MANIFEST.json`
- 复制日志：`_logs/copy-*.log`

## 1. 目录

| 项目内路径 | 内容 | 文件数 | 字节数 |
|---|---|---|---|
| `asset-service/assets` | 素材库完整副本 | 305 | 909,039 |
| `asset-service/temp` | 素材服务临时区快照（易变） | 180 | 838,250 |
| `video-service/data` | 视频服务完整数据：videos/audio/subtitles/analysis/state/renders/temp | 516 | 182,228,706 |
| `godot/renders` | `E:\AnimationLab\renders` 全部渲染帧与清单 | 6,530 | 94,375,004 |
| `godot/projects/godot-asset-lab` | Godot 交付目标工程副本 | 309 | 813,794 |
| `exchange` | 资产交换区完整副本（outbox/inbox） | 139 | 579,491 |
| `director-agent/data` | Codex 导演 Agent 任务数据、报告、审计 | 53 | 393,422 |
| `director-agent/workspace` | 导演 Agent 运行工作空间、台本、执行记录 | 86 | 407,633 |

合计：**8,118 文件 / 280,545,339 字节（约 267.5 MiB）**。

`data` 顶层另含本说明、`MANIFEST.json`、`_excluded\` 与 `_logs\` 等 12 个管理文件（21,640 B），不计入上述 8 个数据根。

## 2. 完整性

- 八个数据根目录均与源目录逐项对比：**文件数一致、总字节数一致、逐文件 SHA256 一致**。
- 哈希校验报告：`_logs/hash-verify-2026-12-07.json`（8,118 文件全部匹配，无缺失、无多余、无哈希不一致；每个根的目录树 SHA256 也一致）。
- `video-service/data/state/jobs.db`：SQLite `PRAGMA integrity_check = ok`，`jobs` 表 571 条记录。
- 复制使用 `robocopy /S /E /COPY:DAT /DCOPY:DAT /R:1 /W:1 /XJ /NDL /NFL /NP`，保留文件时间。
- 每个根的 robocopy 日志在 `_logs/`。

## 3. 没有复制的内容

| 内容 | 原位置 | 原因 |
|---|---|---|
| 工具链（Godot/FFmpeg，约 441.81 MB） | `E:\AnimationLab\tools` | 是二进制工具，不是业务数据；复制会让项目膨胀且版本易混淆 |
| n8n SQLite / 凭据（约 8.13 MB） | `D:\docker\n8n` | 含凭据密文；按项目规则不把运行数据库当普通快照复制 |
| PostgreSQL 命名卷 `pg-local` | Docker volume | 当前无业务表；不复制卷 |
| 服务源码 / Docker 镜像 | `new-chat-2`、`new-chat-3` | 模块源码已有交付快照；`data` 只收运行数据 |

n8n 工作流 JSON 已在 `02_模块交付\n8n\工作流导出_2026-12-07.json`，不需要复制运行库。

## 4. 服务是否已改用项目数据

**没有。** 当前仍是“项目内全量副本 + 原件继续服务”的状态：

| 服务 | 当前挂载 |
|---|---|
| asset-service | `C:\...\new-chat-2\asset-service\assets`、`temp`、`E:\AnimationLab\exchange` |
| video-service | `DATA_HOST=./data`（`C:\...\new-chat-3\video-service\data`）、`RENDERS_HOST=E:/AnimationLab/renders` |
| n8n | `D:\docker\n8n` |
| Godot | `E:\AnimationLab\projects\godot-asset-lab`、`E:\AnimationLab\renders` |

原因：这些目录正被 Docker / Godot 使用，直接改挂载需要停服务、改 compose/.env、迁移、启动、回归。不能只改路径就宣称完成。

## 5. 如果要切换到项目数据

按以下顺序做，任一步失败就回滚：

1. 停 asset-service、video-service、n8n（按依赖顺序）；确认没有运行中的视频任务。
2. 备份当前 compose/.env 与 `data` 副本。
3. 修改：
   - asset-service：`./assets`、`./temp` → `E:/抖音流水线/data/asset-service/...`；`EXCHANGE_DIR` → `E:/抖音流水线/data/exchange`
   - video-service：`DATA_HOST=E:/抖音流水线/data/video-service/data`；`RENDERS_HOST=E:/抖音流水线/data/godot/renders`
   - Godot：工程与 renders 指向 `data/godot/...`
   - n8n：先做 SQLite 备份，再决定是否迁移（建议保留独立数据目录，不放进项目快照）
4. 启动服务，检查 `/health`；跑 asset 17 项、delivery 18 项、video 28 项验收。
5. 重跑 E2E-00 / E2E-02 / E2E-05，确认哈希、路径、权限不变。
6. 验证通过后，把本文件第 4 节改为“已切换”，并记录回滚点。

## 6. 使用规则

- 本目录是**项目内数据副本**，可用于评审、交接、离线检查；不是当前服务的热数据目录。
- 不要把项目副本回写到运行目录；两边会分叉。
- `asset-service/temp` 是易变临时区，只代表 2026-12-07 19:32 的快照。
- `director-agent/data` 与 `workspace` 是独立导演 Agent 的真实运行记录，包含 Codex 验证任务与最终台本；它尚未接入项目 n8n 的 `/director/v1/plan` 主链。
- 大文件已收进项目，后续同步请用 `robocopy` 并更新 `MANIFEST.json` 与本节统计。
