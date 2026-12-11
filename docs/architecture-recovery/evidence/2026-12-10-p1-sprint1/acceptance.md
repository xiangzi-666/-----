# 最小验收清单（Sprint 1）

对照任务书第 7 节逐条给出事实与证据。**未执行或受阻的项不写“通过”。**

| # | 验收项 | 结论 | 证据 |
|---|---|---|---|
| 1 | 原有关键状态一致性测试通过 | 通过 | `studio-tests.txt`：`node --test` 148/148；含 `state.e2e.mjs`、`state.consistency.e2e.mjs` |
| 2 | 模型配置保存后真实进入请求 | 通过 | `model-management.e2e.test.mjs` 覆盖供应商→模型→角色绑定→`/test` 探测→建任务；`local-llama/result.json` 用 `llama-cpp` 适配器真实请求成功 |
| 3 | 模型参数与遥测同时生效 | 通过 | `execution.test.mjs`（temperature/max_tokens 进入请求体 + 单条调用遥测）；`observability.e2e.test.mjs` 断言调用行与阶段用量 |
| 4 | 模型调用次数与实际请求次数一致 | 通过 | 阶段用量改由 `observability.buildStageUsage` 唯一聚合，`model-management.test.mjs`「用量口径」用例；`usage_log` 不再重复累计 |
| 5 | 未知 token 不被统计为零 | 通过 | `models.mjs` 的 `/api/usage` 聚合：存在未知行时 `totalTokens=null`、`unknownTokenRows` 计数、`tokensStatus='partial'`；前端文案同步；单测覆盖 |
| 6 | 跨项目遥测关联被拒绝 | 通过 | `syncDirector` 新增 `verifyDirectorRefs()`：任务不存在 404、plan/project 不一致 409、未链接 409、弱标识 400、同方案多任务 409 AMBIGUOUS_PLAN；`observability-binding.test.mjs` 3 项 |
| 7 | 外部导演新版本可构建 | 通过 | `director-build.txt`（`e880c84`，`npm ci` + `npm run build`）、`director-test.txt`（64/64） |
| 8 | 本地模型连接与必要角色配置正常 | 通过（限烟雾） | `local-llama/result.json`：qwen3-4b-instruct @ 127.0.0.1:18080，30/10/40 tokens，564 ms，`usageSource=provider` |
| 9 | 无云端 API 时可用人工输入走完测试流程 | 通过 | `STUDIO_TEST_PIPELINE=fake` 与 `mode=import` 路径不要求模型绑定；`state.e2e.mjs` 覆盖；真实生产仍强制绑定（预检收窄为 `needsModel = !fakePipeline && mode !== 'import'`） |
| 10 | 不损坏历史数据 | 通过 | 备份 manifest：studio 22 任务 / 6 方案 / 6 项目 / 8 剧本 / 15 条 usage；ops 26 任务 / 262 事件；两库 `quick_check=ok`；冒烟读到的仍是 22 条，未写入 |
| 11 | 无密钥泄露 | 通过（有边界） | 适配器 `describe()` 的密钥字段 `default=null`；证据目录 25 个文本/JSON 文件扫描无 `sk-*`/`Bearer *`/`ghp_*` 命中；HTTP 错误信息脱敏。**边界**：服务端会把密钥解密后放请求头，进程内存中必然短暂存在明文，这是功能所需 |
| 12 | 原有服务能够启动 | 通过 | 生产 8787、导演 17861、llama.cpp 18080、ops 8788 全程在线未重启；新代码在 18994 以生产库副本启动并响应 `/api/state/meta`、`/api/execution/adapters`、`/api/usage`、`/api/jobs` |

## 明确未验收（环境受阻）

| 项 | 原因 | 影响 |
|---|---|---|
| 真实新任务完整产出视频 | `17900` 渲染/合成、`8790` 旧视频服务离线 | 只能证明到「读模型 + 诊断 + 模型执行 + 前端入口」，不能声称端到端出片 |
| silent / normal / portrait 三种预览与字幕安全区 | 同上，依赖渲染服务 | 画幅切换的运行时表现未取证 |
| 界面五条关键流程逐页走查 | 仅截了模型页执行适配器区 | 新任务、审片、任务中心未逐页截图 |

## 补充说明

- 历史诊断误判的修复单独取证：同一批 22 个任务，空 runtime 下 21 failed / 1 cancelled；指向生产 runtime 后 2 succeeded / 14 waiting_human_review / 5 failed / 1 cancelled。说明旧脚本把“看不到视频文件”误判成“成片丢失”。
- 测试实例一律用生产库**副本** + 独立 runtime，避免写脏正式库；`settings.key` 必须一并复制，否则已封存密钥无法解密。
