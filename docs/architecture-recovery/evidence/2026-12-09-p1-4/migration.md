# 旧配置兼容与迁移

## 1. 识别来源（只读）

`modelMigrationApi('GET', '/api/model-migration/report')` 只读扫描：

- `settings` 表中的 `director` / `reviewer` 节点配置（`url/model/key` 或等价字段）；
- 进程环境变量中的 director/reviewer 旧配置（含 Base URL、模型名、密钥变量）；
- 任务库中的历史任务数量、缺少完整模型快照的任务；
- 未绑定角色、绑定到停用模型的角色、供应商/模型/绑定库存。

报告字段包括 `legacySources[]`（来源、角色、Base URL、模型名、凭据是否配置、可映射性、完整性问题）、`legacySettingsStillPresent`、`jobsWithoutSnapshot[]`、`rolesWithoutBinding[]`、`bindingsWithDisabled[]`、`inventory`、`rules`。

## 2. 迁移规则

- 默认 **dry-run**：只返回 `plan`，不写库。
- 只有 `{dryRun:false, apply:true}` 才应用；`applyBindings` 控制是否给未绑定角色建绑定。
- 供应商复用：按归一化 Base URL + 协议匹配；不存在才创建。
- 模型复用：按 `providerId + providerModelName + role` 匹配；不存在才创建，`source='legacy-migration'`。
- **已有绑定绝不覆盖**；只为未绑定角色创建绑定，并标 `needsProbe`，迁移后仍需能力探测才能执行。
- settings 不删除、不改写；历史任务不重建、不改模型名；旧 API/旧入口保留。
- 密钥只从进程环境变量读取并加密入库；报告只显示“是否配置”，不返回值。

## 3. 幂等性

自动化测试覆盖：

1. 首次 apply 创建 1 个供应商、1 个模型、1 个绑定；
2. 第二次 apply `createdProviders/createdModels/bindingsCreated` 全部为 0；
3. settings 仍存在；
4. 已有绑定不被覆盖；
5. dry-run 不写库。

## 4. 生产库只读报告

`migration-report-production.json`（只读打开 `E:\抖音流水线\.studio-runtime\studio.sqlite`，未写库）：

- 供应商 1、模型 1、绑定 1、任务 22；
- 旧 settings 来源 0（生产 `settings` 表为空）；
- 缺完整快照任务 2；
- 未绑定角色：`reviewer, script_writer, asset_generator, video_reviewer, optimizer, voice_tts`；
- 绑定到停用模型：0。

结论：生产 studio 库没有可自动迁移的 settings 旧配置；当前 director 绑定是旧探测 schema，需要重测；reviewer 未绑定。**未在生产库执行 apply，未重启 8787。**

## 5. 外部导演服务配置

生产环境真正的旧模型配置位于外部 `E:\AnimationLab\director-agent\config\director.config.json`（`executor.api.baseUrl=http://127.0.0.1:18080/v1`、`model=qwen3-4b-instruct`、`temperature=0.25`、`topP=0.9`、`maxTokens=4096`、`timeoutMs=300000`、`retries=1`；reviewer 同 base/model、`maxTokens=1600`、`timeoutMs=180000`）。

该文件不属于 studio 库，也不在本工作树内；本轮**没有自动导入**，避免 studio 与导演 Agent 双写同一配置。切换顺序应为：

1. 在模型页重测 director 模型（新 schema）；
2. 绑定 reviewer 并完成 text 能力探测；
3. 用 production 任务验证快照与请求；
4. 确认后再由导演 Agent 负责人决定是否把外部配置改为读取 studio 下发的 `modelConfig`。

## 6. 回退

- 迁移只新增记录，不删除旧 settings/旧任务；回退代码不会破坏旧入口。
- 若迁移产生的供应商/模型不需要，可软归档；被绑定引用时先解绑。
- 生产未执行迁移，因此当前生产状态没有被本轮改变。
