# 01. 后端目录与分层架构规范

> 适用范围：`studio/` 后端服务（端口 `8787`，Node.js ESM + 内置 `node:sqlite`，后端根目录零第三方运行期 npm 依赖）。

---

## 1. 设计目标与运行边界

`studio` 作为创作工作台与生产编排控制面，承担项目/剧本/方案管理、模型池与角色能力治理、资产目录与 AI 补齐、知识进化、任务调度与审片台账职责。

- **运行环境**：宿主 Node `24.16.0` / 容器 `douyin-studio-studio-1`（挂载 `./studio:/app:ro`、`./.studio-runtime:/runtime`、`./:/project`、`E:/AnimationLab/assets:/assets:ro`、`/asset-service-assets:ro`、`/exchange:ro`）。
- **外部协同边界**：`06_n8n调度/` 与 `02_模块交付/` 被 `compose.yaml`、`stack.ps1`、`ops` 与 n8n 硬引用，不得擅自迁移；工作台通过 HTTP 契约与 `director-agent:17861`、`asset-service:8101`、`studio-video:8102`、`studio-portrait:8110`、`studio-tts:5000`、`ops:8788`、`n8n:5678` 协作。

---

## 2. 分层结构与模块目录

```text
studio/
├── server.mjs                  # 装配层：环境/密钥/SQLite 初始化、ctx 注入、统一鉴权与错误封套
├── routes/                     # 路由层：仅处理 HTTP 解析、参数校验与响应分发
│   ├── admin.mjs               # /internal/*、/api/health*、/api/settings*、/api/state/*、/api/models*、/api/git*、SPA
│   ├── audio.mjs               # /api/audio/*、/api/plans/:id/audio-*
│   ├── jobs.mjs                # /api/jobs*（含 ?unlinked=1 / batch-delete / cleanup-unlinked）、/api/review/*
│   ├── opsKnowledge.mjs        # /api/ops/*、/api/douyin/*、/api/knowledge/*（含 reparse / batch-reparse）
│   ├── plans.mjs               # /api/plans*（manual / generate / story / preview）
│   └── resources.mjs           # /api/resources*（gap-analysis / generate / generated/:id/* / custom*）
├── shared/                     # 公共基础设施与纯函数工具层
│   └── utils.mjs               # coded, cleanText, normalizeTags, nullableFiniteNumber, sortDescByTime,
│                               # parseJsonObjectFromText, injectKnowledgeIntoBrief
├── db.mjs                      # SQLite 持久化原语、WAL、VERSIONED_TABLES、saveVersioned CAS、transaction、appendEvent
├── knowledge/                  # 知识包解析与批处理子模块
│   ├── packParser.mjs          # ZIP 解压、多变体 manifest/profile/fingerprint/safeReuse 解析、分类与 genre 推断
│   └── packBatch.mjs           # 批量导入、单包/批量 reparse 及关联 case/rule 同步修复
├── knowledgePack.mjs           # 向后兼容外观（Facade）：透出原全部导出签名
├── knowledge.mjs               # 参考分析、案例、规则、实验、检索与优化建议
├── resourceMeta.mjs            # asset-index/1 + custom-assets 适配器、asset-descriptor/1 校验与注册
├── assetGenerator.mjs          # 故事资产缺口分析 + 对接 asset-service:8101 的生成/质检/重试/入库/导出闭环
├── storyOrchestrator.mjs       # 一键故事入流编排（剧本→缺口/资产匹配→知识注入 brief→导演规划→校验落库）
├── planSupport.mjs             # director-plan/1 构建、手动编辑与静态校验
├── projects.mjs                # 项目、剧本版本、方案版本、validatePlanJobLink、diffPlans
├── businessState.mjs           # 方案状态机（assertPlanTransition）
├── directorClient.mjs          # director-agent:17861 客户端与结果回读
├── models/ & modelCapability.mjs & modelMigration.mjs  # 模型池、多策略能力矩阵、角色绑定与提示
├── execution/                  # 执行适配器注册与路由（openaiCompatible / doubaoCli / agentCli）
├── observability/              # 模型调用台账、用量与诊断错误聚合
├── review/ & reviewDesk/       # L1/L2 审片与人工审片台、镜头级返工
├── pipeline.mjs & previewQueue.mjs & state.mjs & opsBridge.mjs
└── scripts/gate.mjs            # 工程统一门禁脚本
```

---

## 3. 依赖方向与解耦红线

1. **单向依赖**：
   `server.mjs` → `routes/*.mjs` → 领域模块（`storyOrchestrator.mjs` / `assetGenerator.mjs` / `knowledge.mjs` / `knowledgePack.mjs` / `projects.mjs` / `models/*`）→ 基础层（`db.mjs` / `shared/utils.mjs`）。
2. **禁止逆向与横向耦合**：
   - `routes/*.mjs` 之间不得互相 `import`，跨路由复用能力必须下沉至领域模块或 helper；
   - `shared/utils.mjs` 与 `db.mjs` 保持无业务依赖，不得反向 `import` 领域模块；
   - 领域模块不直接操作 `http.IncomingMessage` / `http.ServerResponse`。
3. **向后兼容外观原则（Facade Rule）**：
   - `knowledgePack.mjs` 拆出 `knowledge/packParser.mjs` 与 `knowledge/packBatch.mjs` 后，必须继续重导出全部既有公开函数与常量（如 `extractZipEntries`、`importGeminiPack`、`importGeminiPackBatch`、`importLocalPacksDir`、`promotePackCandidates` 等），保证老单测与路由调用 100% 兼容；
   - `assetGenerator.mjs` 保持独立于 `resourceMeta.mjs`，仅通过 `assetCatalog`、`validateAssetDescriptor`、`registerCustomAsset` 等公开接口协作，不侵入索引解析实现。
4. **路由匹配顺序硬约束**：
   - 静态路由与聚合动作路由**必须**置于动态 `:id` 或前缀通配路由之前：
     - `resources.mjs`：`gap-analysis`、`generate`、`generate-batch`、`generated`、`generated/:id/*`、`custom/*` 必须在 `path.startsWith('/api/resources/')` 之前；
     - `opsKnowledge.mjs`：`references/batch-reparse` 与 `references/:id/reparse` 必须在 `refMatch`（`/^\/api\/knowledge\/references\/([^/]+)$/`）之前；
     - `jobs.mjs`：`jobs/batch-delete` 与 `jobs/cleanup-unlinked` 必须在 `jobMatch` 之前。

---

## 4. 持久化、事务与安全边界

- **SQLite 存储约定**：业务表采用 `id TEXT PRIMARY KEY, record TEXT NOT NULL`，`VERSIONED_TABLES`（`jobs`、`projects`、`script_versions`、`plan_versions`）附带 `rev INTEGER NOT NULL DEFAULT 0`。任何版本化表更新必须经 `saveVersioned()`（`WHERE id=? AND rev=?`）完成，禁止绕过 `rev` 直接覆盖。
- **同步事务**：`transaction(db, fn)` 使用 `BEGIN IMMEDIATE`，仅允许包裹同步 SQLite 读写与 `appendEvent(db, ...)`，严禁在事务回调内执行网络 I/O、模型调用或返回 Promise。
- **密钥与敏感文件**：`worker.key`、`settings.key` 由运行时生成并存放于 `.studio-runtime/`（AES-256-GCM 密封供应商密钥）。严禁修改或向 Git 提交 `.env`、`*.key`、`studio.sqlite*`、`.studio-runtime/` 与 `拆解素材/` 原始 ZIP。
