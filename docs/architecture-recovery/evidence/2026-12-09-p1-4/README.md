# T1-4 统一模型管理、能力探测与业务角色绑定

- 工作树：`E:\抖音流水线\.worktrees\T1-4`
- 分支：`task/T1-4-model-management`
- 基点：`f02b9807deef5796e175c07e20f3164089588ff3`（见 `base-sha.txt`）
- 完成时间：2026-12-10（Asia/Shanghai）
- 生产服务：8787 未重启；生产库未执行迁移/探测写入；本文件中的真实探测与 UI 验收均使用隔离 smoke 实例（8899）和测试供应商。

## 这轮做了什么

1. **供应商管理**：供应商 CRUD、连接检测分类（成功/鉴权失败/超时/DNS/拒绝/非法响应）、软归档、重复配置 409、密钥只写不读、编辑留空保留旧密钥。
2. **模型目录同步**：兼容 OpenAI `data[]`、llama.cpp / Ollama `models[]`、裸数组；读取 `meta.n_ctx`、`context_length` 等已知上下文；未知不伪造；重复同步幂等；同名模型跨供应商独立；模型软归档。
3. **四态能力探测**：`supported / unsupported / unknown / error`；区分“接口明确拒绝”“未验证”“429/超时/5xx/响应非法”；结构化输出区分 `json_schema`、`json_object`、提示词 JSON；工具调用验证原生 `tool_calls` 并回填工具结果；视觉用红/蓝双图验证“是否真的看图”；流式验证 SSE 块。
4. **角色绑定**：导演、复核、编剧等 7 个角色独立绑定；绑定写 `required/optional/params/budget/configVersion/lastVerification`；能力不足、探测失效、模型/供应商停用、角色不匹配都明确 409/400，不静默换模型。
5. **任务配置快照**：创建任务时冻结供应商、模型、实际模型名、Base URL、参数、能力、探测摘要、预算、配置版本、快照 ID/哈希；`clean(job)` 只暴露摘要和快照，不暴露密钥；普通重试保留旧配置，`retry latest` 把旧配置写入 `configHistory` 后用最新绑定。
6. **旧配置兼容**：只读识别 `settings` 的 director/reviewer 与进程环境变量；`apply` 默认 dry-run，显式 `{dryRun:false, apply:true}` 才写库；按归一化 Base URL/协议复用供应商、按 provider+模型名+角色复用模型；已有绑定绝不覆盖；settings 不删除。
7. **模型管理界面**：新增 `apiRequest` 支持 GET/POST/PUT/DELETE；模型页展示 readiness、供应商连接状态、目录模型、能力矩阵、逐项探测、绑定、迁移演练/二次确认、调用台账；任务详情展示当次模型快照与参数摘要；能力声明改为三态（未声明/支持/不支持），避免保存参数时把未知能力误写成不支持。

## 代码位置

- `studio/modelCapability.mjs`：四态、角色契约、探测指纹、参数白名单、能力矩阵。
- `studio/models.mjs`：供应商/模型/目录同步/探测/绑定/readiness/台账。
- `studio/modelMigration.mjs`：旧配置报告与幂等迁移（新文件）。
- `studio/server.mjs`：共享接入（任务 preflight、`clean`、`liveModelConfig`、retry latest、usage、export、migration 路由）。
- `studio/pipeline.mjs`：仅 `chat()` 白名单参数与超时透传的最小共享补丁（见 `shared-file-patch.md`）。
- `studio/public/app.js`：模型页、设置页只读说明、任务详情快照。
- `studio/model-management.test.mjs`、`studio/model-management.e2e.test.mjs`：本轮新增自动化测试。
- `studio/model-capability.test.mjs`：既有测试按新四态契约更新断言。

## 验收结果（摘要）

- Node 全量：**81 项通过，0 失败**（含本轮 12 项模型管理测试）。
- 真实 llama.cpp `qwen3-4b-instruct` 全量探测：**6 项 supported、2 项 unsupported、2 项 unknown、0 error**；`tools/toolResult` 原生通过，结构化协议为 `json_schema`，图片/视频被 HTTP 500 明确拒绝。
- 隔离端到端：两个供应商、三个角色；导演请求实际到达 `director-model`，复核请求实际到达 `reviewer-model`，参数 `temperature/top_p/max_tokens` 实际出现在请求体；旧任务快照不随全局参数变化；`retry latest` 保留旧配置历史。
- 浏览器验收：新增供应商→测试连接→同步→按角色探测→绑定→保存→刷新复核，**通过，0 控制台错误**；截图与 `screenshots/ui-acceptance.json`。
- Python `test_portrait_geometry.py`：6 项通过；`validate-tasks --strict-docs`：0 error；n8n 导出完整性：19/19 PASS；T1-2 状态一致性：`ok=true`（测试环境 ops 不存在为 warn）。

## 明确未做/限制

- **未重启生产 8787，未写生产库**。生产库现有 director 绑定是旧探测 schema，新代码会判 stale；reviewer 从未绑定；生产上创建新 production 任务会 409，直到在 UI 重新探测 director 并绑定 reviewer。这是有意的明确报错。
- 生产 `settings` 为空，`migration-report-production.json` 的旧 settings 来源为 0；真正的旧模型配置在外部 `E:\AnimationLab\director-agent`，不属于 studio 库，未自动导入。需由该服务负责人确认后再迁移，避免两个服务互相覆盖。
- `usage_log` 新增 `providerModelName/configSnapshotId/callId` 是给 T1-3 调用追踪消费的字段；本轮不建立第二套统计口径。
- `pipeline.mjs` 在任务卡 `forbidden_files` 中，但本轮用户指令第 15 节把 pipeline 列为共享文件并允许多个最小兼容补丁；实际只改 `chat()` 的参数透传和超时，需集成负责人裁定。
- 供应商删除/模型删除是软归档；被模型/绑定引用时 409。供应商 DELETE 的绑定检查在“有模型”检查之后，通常先命中“有模型”，语义上仍阻止删除，但绑定级错误不是第一优先级。
- 模型目录同步不删除供应商未返回的模型，不覆盖人工填写的名称/角色/参数；`missing` 只报告未返回项。

## 证据索引

| 文件 | 内容 |
| --- | --- |
| `inventory-before.json` | 改造前生产库只读盘点 |
| `migration-report-production.json` | 生产库只读迁移报告（未写库） |
| `real-probe.json` | 真实 llama.cpp 全量探测原始结果 |
| `test-results/model-tests.log` | 本轮 12 项模型管理测试 |
| `test-results/full-node-tests.log` | Node 全量 81 项 |
| `test-results/python-tests.txt` | Python 6 项 |
| `test-results/strict-docs.txt` | 任务卡/严格文档校验 |
| `test-results/n8n-export.json` | n8n 19 个工作流完整性 |
| `test-results/state-consistency.json` | 隔离 smoke 的 T1-2 一致性 |
| `screenshots/01..06.png` | 浏览器验收全流程 |
| `screenshots/ui-acceptance.json` | 浏览器验收机器结果 |
| `data-contracts.md` | 供应商/模型/绑定/快照字段契约 |
| `capability-probe.md` | 四态与探测方法、真实结果 |
| `migration.md` | 旧配置报告/迁移/幂等/限制 |
| `request-path.md` | 配置→绑定→任务→快照→真实请求证据 |
| `tests.md` | 测试命令与结果 |
| `shared-file-patch.md` | 共享文件冲突与补丁范围 |
| `rollback.md` | 回滚步骤与边界 |
