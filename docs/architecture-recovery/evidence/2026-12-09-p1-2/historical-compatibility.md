# T1-2 历史数据兼容、备份与回滚

> 结论：本轮没有执行任何破坏性迁移。生产库只读盘点 22 个任务、6 个项目、8 个剧本版本、6 个方案版本；前后计数完全一致（`live-state-diff.json`）。兼容读测试用生产库副本启动真实服务，4/4 PASS（`legacy-read.json`）。

## 1. 生产数据盘点（只读）

| 项 | 数量 |
|---|---|
| projects | 6 |
| script_versions | 8 |
| plan_versions | 6 |
| jobs | 22 |
| Ops tasks | 25 |
| Director tasks | 35 |

真实问题（`live-state-before.json`）：

- **14 个任务无 `projectId`**：`0dbf74cf-32b8-47ca-a838-f31d4b7cd645` 等；读模型统一标 `projectId=null` + `JOB_PROJECT_UNLINKED`，不挂到任何项目。
- **2 个方案各被 2 个任务引用**：`25bfd12b-...`（`77145e32...` / `ea607f3a...`）、`41edf344-...`（`e902af04...` / `71aed8b2...`）。读模型保留一对多，不强行合并。
- **3 个方案的 `productionId` 不是 jobId**：`aa79fab5...` 与 `ba6628d4...` 等于 projectId；`eb514e4a...` 为 `qa-independent-20261208`；均报 `PLAN_PRODUCTION_ID_NOT_JOB`。
- **15 个成功任务没有任何评审记录**：读模型为 `done` + `JOB_REVIEW_MISSING`，不显示 `approved`。
- **1 个取消任务仍有成功阶段**：`7fe18100...` 的 `direct=succeeded`；读模型 `cancelled` + `JOB_PARTIAL_AFTER_CANCEL`，产物保留。
- **132 个阶段无 `attempt`、22 个任务无 `rev`**：读模型返回 `null` / `rev=0`，首次写入补齐，不伪造历史。
- **Director 35 个任务**：仅 3 个方案能通过 `directorTaskId` 关联；35 个 `productionId` 均无法反查 Studio job；读模型不按项目猜。
- **一致性报告冲突 48 条**（历史数据只读，未修改）。

样本链路（真实数据）：项目 `2ff1f6b8-8ffb-4b5c-8ad0-a048bccc6703` → 剧本 `155af4fe...` → 方案 `ba6628d4-3409-40b3-9c22-65894859d923`（v2 approved）→ 任务 `55b059ca-1329-4bb1-b988-a1bbb4d7cc53` → Ops W4 `13ec0bd1...` / W5 `9215d38c...`。读模型按 `job_id` / `plan_version_id` / `director_task_id` 三路强关联，显示 `needs_review`（人工未终审），不误报 `approved`。

## 2. 兼容策略

- **只读适配，不改历史 JSON/SQLite 记录**：`state.mjs` 对缺失字段给 `null/0` 并生成冲突；旧 `/api/jobs`、`/api/projects` 逻辑不变。
- **增量字段**：`jobs/projects/script_versions/plan_versions` 新增 `rev` 列；旧记录默认 0。
- **新增事件表**：`state_events` 只追加；旧库自动 `CREATE TABLE IF NOT EXISTS`，不重写旧数据。
- **阶段 attempt**：新写入带 `attempt`；旧阶段无值时读模型返回 `null`，报 `JOB_STAGE_ATTEMPT_MISSING`。
- **读模型开关**：`STUDIO_STATE_MODEL=legacy` 时 `/api/state/*` 除 meta 外 503，旧接口可用；E2E 已断言 503 + 旧接口 200。
- **历史无法恢复关联**：统一标 `unlinked/unknown`，不按项目名、时间或相似 ID 猜测。

## 3. 备份与完整性

- 备份目录：`E:\抖音流水线\.studio-runtime\backups\t1-2-data-20261210-030145`
- 内容：`studio.sqlite` + WAL/SHM、`ops.sqlite` + WAL/SHM、`asset-index.json`、`manifest.json`
- 备份时 Studio 未监听 8787（停机文件级复制）；`PRAGMA integrity_check`：Studio `ok`、Ops `ok`
- 计数：Studio `jobs=22`；Ops `tasks=25`（WAL 一并复制后才拿到完整的 25 条）
- SHA256（主库文件）：Studio `224936DC...44EF2B`、Ops `AFAD498D...E56B4BB`
- 说明：这是**备份**，不是迁移；生产库未被本任务写入。

## 4. 回滚

1. 代码回滚：`git revert` 对应 T1-2 提交，或切回 `a5cf464`；`state.mjs`/`businessState.mjs` 为新增文件，删除即回到旧读法。
2. 读模型回退：设置 `STUDIO_STATE_MODEL=legacy` 并重启 Studio；旧 `/api/jobs` 仍可用。
3. 数据回滚：如未来迁移失败，停止 Studio 后用上述备份覆盖 `studio.sqlite*` 与 `ops.sqlite*`；覆盖前再备份当前库。
4. 本轮没有执行数据库结构删除、历史记录删除或批量 JSON 重写，因此正常回滚不需要恢复数据。

## 5. 兼容读测试结果（真实执行）

命令：`node studio/test/legacy.read.mjs --out docs/architecture-recovery/evidence/2026-12-09-p1-2`

- 4/4 PASS，`legacy-read.json`：历史任务 `0dbf74cf...` 的 `projectId=null`、`versionId=null`、状态 `needs_review`，冲突含 `JOB_PROJECT_UNLINKED`；历史方案 `eb514e4a...` 报 `PLAN_PRODUCTION_ID_NOT_JOB`、`PLAN_VERSION_PARENT_GAP`；旧接口与新读模型均为 `projects=6/jobs=22`；一致性报告 `projects=6/scripts=8/plans=6/jobs=22/conflicts=48`。
- 测试用生产库与产物副本，生产目录只读；脚本内 `DatabaseSync(..., {readOnly:true})`，不写回生产 runtime。
