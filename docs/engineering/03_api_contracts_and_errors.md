# 03. API 契约、CAS 并发控制与错误码规范

> 适用范围：`studio` 对外 HTTP API（`/api/*`）与内部回调接口（`/internal/*`）。所有既有端点、请求/响应字段保持向后兼容。

---

## 1. 请求协议与安全边界

1. **回环与同源约束**：外部请求 `Host` 仅允许 `localhost` 或 `127.0.0.1`（含端口）；若存在 `Origin` 头，必须与 `http://<Host>` 严格一致，否则返回 `403`。
2. **制作台请求头**：所有非 `GET` / `HEAD` 请求（含 `POST`、`PUT`、`PATCH`、`DELETE`）必须携带 `x-studio-request: 1`，缺失返回 `403`。
3. **内部执行鉴权**：`/internal/*` 端点要求请求头 `x-studio-key` 与 `.studio-runtime/worker.key` 恒定时间比对一致，失败返回 `401`。
4. **请求体上限**：一般 API JSON 对象上限 `12 MiB`（`server.mjs`）；`/internal/*` 默认 `64 KiB`；拆解包 ZIP 解压上限 `80` 文件且解压总大小不超过 `25 MiB`。

---

## 2. 统一错误体与 CAS `rev` 语义

### 2.1 标准错误响应格式

`server.mjs` 全局异常处理器将错误统一序列化为 `application/json`：

```json
{
  "error": "可读的中文错误说明",
  "code": "MACHINE_READABLE_ERROR_CODE",
  "currentRev": 3,
  "expectedRev": 2
}
```

- `error`：面向用户与日志的错误摘要（自动脱敏密钥为 `[密钥已隐藏]`，最大 4200 字符）。
- `code`：稳定错误码（可选，业务冲突与新契约接口必须显式设置）。
- `currentRev` / `expectedRev`：仅在 `409 STATE_CONFLICT` 时返回，用于前端提示刷新或合并。

### 2.2 乐观锁（CAS `rev`）规范

受版本保护的四张表为 `jobs`、`projects`、`script_versions`、`plan_versions`：

- 新建记录通过 `insertVersioned()` 初始化 `rev = 0`；
- 更新记录必须调用 `saveVersioned(db, table, id, record, expectedRev)`：
  - 若记录不存在，返回 `404`；
  - 若传入 `expectedRev` 与当前库内 `rev` 不一致，或并发 `UPDATE ... WHERE id=? AND rev=?` 影响行数 `!== 1`，立即抛出 `409 STATE_CONFLICT`（携带 `currentRev` / `expectedRev`）。
- 状态写入与 `appendEvent(db, ...)` 审计事件必须位于同一 `transaction(db, fn)` 同步事务中，保证状态与事件同成同败。

---

## 3. 核心与新增 REST 端点契约索引

| 领域 | 方法与路径 | 说明 |
|---|---|---|
| 健康与设置 | `GET /api/health`、`GET /api/health/layers` | 探测 `asset` / `video` / `render` / `portrait` / `tts` 及分层网络状态 |
| 模型与绑定 | `GET /api/model-pool`、`POST /api/models/:id/test`、`PUT /api/agent-bindings/:role` | 供应商、模型能力矩阵、`optimizer`/`video_reviewer` 绑定提示（`recommendedCapabilities` / `bindingHint`） |
| 项目与方案 | `GET/POST /api/projects`、`POST /api/projects/:id/scripts`、`POST /api/plans/manual` | 项目、剧本、手动方案与版本管理 |
| 导演规划 | `POST /api/plans/generate`、`POST /api/plans/story` | 将预算裁剪后的知识段落防重拼入 `directorInput.brief` 并保留 `knowledgeHints`；`story` 额外返回 `assetWarnings` 与 `matchedAssets.fallbackUsed` |
| 资产与缺口 | `GET/POST /api/resources`、`POST /api/resources/custom*` | 生产索引、自定义 `asset-descriptor/1` 校验与注册 |
| 资产生产闭环 | `POST /api/resources/gap-analysis` | 识别故事/剧本已有可复用与缺失待补齐资产（`reusable` / `missing` / `fallbackPreview`） |
| 资产生产闭环 | `POST /api/resources/generate`、`POST /api/resources/generate-batch` | 对接 `asset-service:8101` 生产像素资产、执行 `/assets/validate` 质检与自动重试 |
| 资产生产闭环 | `GET /api/resources/generated`、`GET /api/resources/generated/:id/preview` | 查询已生成记录；支持 `?variant=scaled\|primary\|sheet\|gif` 流式预览 |
| 资产生产闭环 | `POST /api/resources/generated/:id/approve`、`POST /api/resources/generated/:id/export` | 审批入库 `.studio-runtime/custom-assets/`，及触发 `asset-service` register/approve/export/verify |
| 知识与拆解包 | `GET/POST /api/knowledge/references*`、`POST /api/knowledge/references/import-pack*` | 参考拆解与 Gemini 20 文件包单/批量/本地导入 |
| 拆解包重洗 | `POST /api/knowledge/references/:id/reparse`、`POST /api/knowledge/references/batch-reparse` | 按新解析器重洗已归档拆解包，并同步修正关联 `knowledge_cases` / `knowledge_rules` |
| 知识进化 | `GET/POST /api/knowledge/cases*`、`rules*`、`retrieve`、`experiments*`、`optimize` | 案例、规则启用/回滚、按需检索与 A/B 优化 |
| 任务与清理 | `GET /api/jobs`（`?projectId=` / `?unlinked=1`）、`POST /api/jobs` | `?unlinked=1` 在 SQL `WHERE` 阶段直接过滤无 `projectId` 历史任务 |
| 任务批量清理 | `POST /api/jobs/batch-delete`、`POST /api/jobs/cleanup-unlinked` | 批量删除非运行中任务；`cleanup-unlinked` 支持 `{ includeSucceeded, dryRun }` 清理孤立任务 |
| 审片与读模型 | `GET /api/review/queue`、`/api/review/jobs/:id/*`、`/api/state/*` | 审片队列、批注、裁决、镜头返工、导出与事件流 |

---

## 4. 错误码目录

| HTTP | 错误码 (`code`) | 所属域 | 触发条件与处理建议 |
|---|---|---|---|
| 409 | `STATE_CONFLICT` | `db` | 乐观锁版本冲突，读取 `currentRev` 刷新后再提交 |
| 500 | `EVENT_WRITE_FAILED` | `db` | 审计事件写入失败（含测试注入），整笔事务已回滚 |
| 409 | `ILLEGAL_PLAN_TRANSITION` | `businessState` | 非法方案状态流转（如已定稿方案非法回退） |
| 400 | `SCRIPT_REQUIRED` | `resources` | `gap-analysis` 缺少 `script` 或超出 `1..20000` 字 |
| 400 | `INVALID_GENERATED_ID` | `resources` | `/api/resources/generated/:id/*` 路径 ID 不满足 `^[a-zA-Z0-9_-]{1,64}$` |
| 504 | `ASSET_JOB_TIMEOUT` | `assetGenerator` | `asset-service` 异步 `JobView` 轮询超时 |
| 503 | `ASSET_SERVICE_ROOT_UNCONFIGURED` | `assetGenerator` | 未找到可用 `STUDIO_ASSET_SERVICE_ROOT` 目录，需配置挂载或环境变量 |
| 409 | `ASSET_INDEX_PROTECTED` | `resources` | 内置生产索引条目禁止参考登记或物理删除（需走归档 `?soft=1`） |
| 400 | `INVALID_ASSET_DESCRIPTOR` | `resourceMeta` | 不符合 `asset-descriptor/1` 规范或引擎硬约束 |
| 400/413 | `INVALID_SPRITE` / `INVALID_SPRITE_FORMAT` / `SPRITE_REQUIRED` / `SPRITE_TOO_LARGE` | `resourceMeta` | 精灵图为空、非 PNG/WebP、批准入库缺精灵图或超过 8 MiB |
| 409 | `NO_EXECUTABLE_SCENE` / `NO_EXECUTABLE_CHARACTER` | `storyOrchestrator` | 生产资产库无可用场景/角色，需先补齐并审批入库 |
| 502 | `AI_PLAN_FAILED` | `plans` / `storyOrchestrator` | `ai` 模式下模型未真实产出方案（拒绝确定性兜底冒充 AI 创作） |
| 400/413 | `INVALID_ZIP` / `EMPTY_ZIP` / `ZIP_TOO_MANY_FILES` / `ZIP_TOO_LARGE` / `ZIP_UNSUPPORTED_METHOD` | `knowledgePack` | ZIP 格式损坏、空包、超过 80 文件 / 25 MiB 或非 Store/Deflate 算法 |
| 400 | `NOT_A_KNOWLEDGE_PACK` | `opsKnowledge` / `knowledgePack` | 对 `manual_notes` 或 `model_dissection` 等非拆解包记录调用 `reparse` |
| 404 | `REFERENCE_NOT_FOUND` / `PACK_FILE_NOT_FOUND` / `PACK_FILE_MISSING` | `knowledgePack` | 拆解记录或归档原文件不存在 |
| 400 | `NO_CANDIDATES` | `knowledgePack` | 拆解记录缺少 `18_knowledge_candidates.json` 候选条目 |
| 409 | `MODEL_BINDING_MISSING` / `MODEL_BINDING_DISABLED` / `MODEL_CAPABILITY_UNVERIFIED` / `MODEL_UNAVAILABLE` | `models` | 角色未绑定模型、已停用、目录已下架或关键能力未实测通过 |
| 409 | `KNOWLEDGE_MODEL_NOT_READY` | `knowledge` | `optimizer` 与回退角色均无就绪模型 |
| 400/409 | `PLAN_JOB_NOT_FOUND` / `PLAN_JOB_UNLINKED` / `PLAN_JOB_*_MISMATCH` | `projects` | 方案引用了不存在、无 `projectId` 或跨项目/版本不一致的任务 |
