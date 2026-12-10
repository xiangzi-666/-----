# 共享文件变更申请（T1-3 → 集成负责人）

## 1. 申请结论

T1-3 需要把调用级遥测接入现有流水线与服务端。所有改动已在新模块中实现，共享文件只做**最小接入**；请 T1-2（`studio/server.mjs`）与 T2-1/导演负责人（`apiExecutor.ts` 等）复核后再合并。**本轮未合并 main、未部署。**

## 2. Studio 共享文件

| 文件 | 归属 | 变更 | 风险 | 回滚 |
|---|---|---|---|---|
| `studio/server.mjs` | T1-2 | +61/−16：创建 `createObservability`；把 recorder 传给 pipeline；阶段调用带 `{attempt, executionId}`；direct/review 成功与失败都写阶段用量；`/internal/telemetry/calls`；公开 `/api/observability/*` | 中：路由插入位置在 `modelApi` 之前，需确认不遮挡 T1-4 路由；遥测写失败已 try/catch，不覆盖业务错误 | 见第 5 节 |
| `studio/pipeline.mjs` | T1-3/T2-4（本任务 owner 之一） | +124/−20：`chat` 第 4 参数、`usageDetail`、完整 token、超时读配置、错误分类、invalid_output、阶段 callId | 中：不传 `meta` 时保持旧返回值；T2-4 若改 `chat` 需保留该分支 | 删除新增分支，恢复旧返回 |
| `studio/directorClient.mjs` | 导演客户端 | +9：只读 `directorUsage(taskId,{limit})` | 低：新增导出，不改旧函数 | 删除新增导出 |

未改：`studio/db.mjs`、`studio/state.mjs`、`studio/models.mjs`、`studio/public/app.js`、`studio/businessState.mjs`、`studio/workflow.mjs`。

新增（非共享）：

```text
studio/observability/errors.mjs
studio/observability/store.mjs
studio/observability/diagnostics.mjs
studio/observability/index.mjs
studio/test/observability.test.mjs
studio/test/observability.e2e.test.mjs
```

## 3. 外部 Director 共享文件

| 文件 | 计划归属 | 变更 | 复核人 |
|---|---|---|---|
| `src/core/budget.ts` | T1-3 | 新增 `BudgetLedger`，保留旧导出 | 导演负责人 |
| `src/core/callTelemetry.ts` | T1-3 新增 | usage 归一、错误分类、callId/traceId | 导演负责人 |
| `src/core/executors/apiExecutor.ts` | **T2-1** | 请求前占槽、每次重试独立记录、errorCode | T2-1 负责人 |
| `src/review/reviewer.ts` | 导演 | 共享 ledger、失败也记账、callIndex | 导演负责人 |
| `src/core/modelRuntime.ts` | 导演 | `ModelCallRecord` 扩展、callId 幂等 | 导演负责人 |
| `src/core/taskManager.ts` | 导演 | ledger 生命周期、usage 回填、`getUsage` | 导演负责人 |
| `src/types.ts` | 导演 | 可选字段/错误码增补 | 导演负责人 |
| `src/http/app.ts` | 导演 | `GET /v1/tasks/:id/usage` | 导演负责人 |

T1-3 **没有**修改：`src/director/prompt.ts`、`src/director/schema.ts`、DSL/IR 契约、渲染/音频/发布实现、Godot 工程。

## 4. 兼容性声明

- 旧 `usage_log` 读取方继续可用；新字段为追加，旧行不迁移。
- 旧错误码保留；新码只用于新增记录与展示映射。
- `jobs` / `state_events` 结构与语义未变；`rev` 仍由 T1-2 控制。
- `pipeline.chat` 不传第 4 参数时返回值与旧版一致（T1-2 回归已证明）。
- director `GET /v1/tasks/:id/usage` 为新增只读路由，不改旧任务接口。

## 5. 回滚

Studio：

```powershell
cd E:\抖音流水线
git worktree remove .worktrees\T1-3 --force
git branch -D task/T1-3-observability
```

若已合并，按合并提交反向 `git revert`；新增表 `model_calls` / `telemetry_ingest_log` 可保留为空表（不影响旧逻辑），或：

```sql
DROP TABLE IF EXISTS model_calls;
DROP TABLE IF EXISTS telemetry_ingest_log;
```

导演：见 `director-agent-source.md` 第 5 节。

## 6. 待集成检查清单

- [ ] `server.mjs` 路由顺序：`/api/observability/*` 不被 `modelApi` 或静态资源遮挡。
- [ ] `pipeline.chat` 第 4 参数与 T2-4 的未来改动兼容。
- [ ] 外部 `apiExecutor.ts` 改动由 T2-1 复核，确认不改变创作行为。
- [ ] 生产库首次启动会自动建两张遥测表；确认备份与迁移窗口。
- [ ] 确认 `model_calls` 保留周期与磁盘增长（当前按现有 SQLite 备份策略）。
