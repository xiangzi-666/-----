# 抖音 AI 动画生产系统 — 问题清单与改造 TODO

> 对照目标：[PROJECT_VISION.md](PROJECT_VISION.md) · 当前前端技术栈决策：**Vite + Vue 3 + TypeScript**  
> 生成日期：2026-12-11 · 当前基线分支：`feat/sprint-4.3-model-pool-ux`（`943c757`）

---

## Phase 0：本地文件与仓库大扫除（立即执行）

> 目标：在不动运行中容器数据（`studio.sqlite`、`models/`、`uploads/`、`*.key`）和活跃服务引用目录的前提下，清除 2GB+ 冗余工作树、临时垃圾和杂乱根目录文档，为 Vite + Vue 3 重建腾出干净空间。

- [x] **P0-1 清理 33 个残留 Git Worktree（`.worktrees/`，约 2.12 GB / 131k 文件）**：已完成 Git worktree 注销与文件清理（`git worktree list` 仅剩主工作区），其中 `sprint-03-mvp` 仅剩一个被系统句柄占用的空目录 `.worktrees/sprint-03-mvp`（可关闭占用窗口后删除，且已被 `.gitignore` 忽略）。
- [x] **P0-2 安全清理已合并本地分支**：已完成，通过 `git branch -d` 安全清理 33 个已合并本地分支，保留 `main`、`develop`、当前分支及所有未合并分支（12 个）。
- [x] **P0-3 补全 `.gitignore` 防漏防泄密**：已完成，已忽略 `/.worktrees/`、`/data/`、`/studio/.env`、`/debug.log`、`/.screenshots/`、`/_inbox/`、`/*.log`、`/studio/web/node_modules/`、`/studio/web/dist/`。
- [x] **P0-4 删除根目录明确临时垃圾与重复/历史副本**：已完成，清除 `debug.log`、`survey-list-jobs.ps1`、`.screenshots/`、`.tmp-browser/`、`.tmp-runtime/`、重复的 `_inbox/`，以及未挂载的 2026-12-07 历史数据备份副本 `data/`（267.6 MB / 8,130 文件）。
- [x] **P0-5 迁移代码中仍在引用的旧证据/文档夹具**：已完成，将 `dsl.json` 与 `last-letter.director-input.json` 迁入 `studio/samples/`，同步更新 `studio/pipeline.mjs`、`studio/samples/platform-confirmation.mjs` 与 `studio/sprint3.plan.integration.test.mjs`。
- [x] **P0-6 归档根目录过程文档与旧验收目录**：已完成，将 `00_总控`、`01_基线`、`03_证据`、`04_数据位置`、`05_导演工作台V1`、`07_独立验收_2026-12-08`、`prototypes`、`修复验证记录_阶段2.md`、`evidence/` 以及 `docs/` 下的历史 `sprint-*` / `memory-governance` 报告统一移入 `_archive/legacy-docs/`；`docs/` 仅保留当前有效的 `architecture-recovery/`、`design/`、`runbook/`。
- [x] **P0-7 深度清理 `.studio-runtime/` 临时产物与孤儿渲染帧**：已完成，共清除 41 项临时目录/截图/旧备份/源码包/旧验证日志，清空 `video/temp`（195 MB）与 `video/analysis`（122 MB），删除 `backups/`（55 MB）及 29 个未关联数据库任务的孤儿 `renders/` 目录；完整保留 `models/`（17.1 GB）、`studio.sqlite*`、`cosyvoice/`、`uploads/`、`jobs/`、有效 `video/`、`exports/`、`asset-index.json`、`*.key`、`*.pid*` 等核心运行数据。
- [ ] **暂保留目录说明（Phase 3 受安全边界约束暂不迁移）**：
  - `06_n8n调度/`：被 `studio/opsBridge.mjs`、`studio/routes/*.mjs`、`studio/state.mjs`、`studio/reviewDesk/ops.mjs`、`compose.yaml`、`stack.ps1` 直接引用（含 `ops.sqlite` 与 `ops.token`）。
  - `02_模块交付/`：被 `06_n8n调度/orchestrator/config.mjs` 与 `workflows.mjs` 直接引用。
  - `拆解素材/`：含用户研究素材包 `video_1_pixel_animation_research_pack.zip` 与拆解笔记。

---

## Phase 1：Vite + Vue 3 前端重建 & 后端刚需能力补全

> 目标：解决用户吐槽最痛的 5 个日常使用问题，跑通「输入故事/剧本 → AI 自动拆镜规划 → 分镜检查/调整 → 出片 → 原生暗色审片」顺滑闭环。

### 1.1 后端刚需接口补齐与 Bug 修复
- [x] **P1-1 补全项目管理 CRUD（`studio/projects.mjs`）**：
  - 实现 `PUT / PATCH /api/projects/:id`（修改名称、创作简介、`archived` 归档/取消归档）。
  - 实现 `DELETE /api/projects/:id`（支持删除项目及关联草稿/或归档保护校验，清理对应记录）。
- [x] **P1-2 补全资产统一管理与修复假保存 Bug（`studio/server.mjs` & `studio/resourceMeta.mjs`）**：
  - 实现 `DELETE /api/resources/:id`（删除参考文件，并同步清理 `uploads/` 文件与索引记录）。
  - 修复生产资产编辑/归档“假保存”Bug：`server.mjs` 编辑资产写入 SQLite `resources`，但 `resourceMeta.mjs` 的 `assetCatalog()` 不读 SQLite 覆盖字段（名称、备注、归档状态），刷新即还原。
  - 打通网页上传素材 → 补充元数据/审核注册为可用资产的流程，减少工程化阻断噪声。
- [x] **P1-3 提供「剧本 / 故事一键进流水线」编排入口**：
  - 新增后端一键入口接口 `POST /api/plans/story`（`studio/storyOrchestrator.mjs`，自动匹配可用可执行资产 + 提取台词限幅 `<= 24x250` + 调用导演规划），允许用户直接粘贴一段故事或完整剧本，自动完成建项目、存剧本、匹配默认场景/角色资产并生成可审分镜方案，不再强迫填写 `cast`、`groundY`、`JSON` 数组。
- [x] **P1-4 收敛冲突配置与角色真实状态**：
  - 废弃或收口 `settings.js` 中与 `/api/model-pool` + `/api/agent-bindings` 冲突的旧版 `director / reviewer / voice` URL+密钥表单（后端 `/api/settings` 已标 `deprecated` 并保留 `voice` 兼容）。
  - 接口与界面明确区分已接通角色（`director`、`reviewer`，`roleCategory: 'live'`）与尚未接通扩展角色（`script_writer`、`asset_generator`、`video_reviewer`、`optimizer`、`voice_tts`，`roleCategory: 'extended'`）。

### 1.2 Vite + Vue 3 + TypeScript 新前端工程（`studio/web/` → `studio/public/`）
- [x] **P1-5 搭建 `studio/web/` 前端工程并接入后端静态路由**：
  - 初始化 Vite + Vue 3 + TypeScript + Vue Router + Pinia + Naive UI 桌面暗色 UI 组件库（Modal / Drawer / Popconfirm / Tabs / DataTable / Toast）。
  - 配置 `vite.config.ts` 本地 `/api` 代理至 `http://127.0.0.1:8787`，构建产物输出到 `studio/public/`；在 `studio/server.mjs` 添加 SPA History 路由回退，同步更新 `studio/test/public-syntax.test.mjs`。
- [x] **P1-6 重构信息架构为 4 大主区（解决“不知道管什么”）**：
  1. **项目中心**：卡片网格 + 搜索/状态筛选/归档切换 + **「新建作品 / 贴故事自动创建」弹窗** + 重命名/归档/删除确认框。
  2. **单项目三步制作台**：顶部清晰步骤条串联主线：
     - `① 故事与剧本`（剧本编辑器 + 版本列表 + 一键 AI 规划启动）
     - `② 分镜与预演`（16:9 舞台 + 底部交互式时间轴 + 右侧选中镜头属性抽屉/面板，点击镜头/保存修改局部更新不丢位置）
     - `③ 成片与审片`（后台任务进度静默轮询 + 成片播放 + 批注与返工）
  3. **统一资产库**：筛选栏 + 卡片网格 + **侧滑抽屉（Drawer）查看详情/编辑/归档/删除**（解决详情放页面最底部），支持一键上传与分类管理，“不可执行/工程哈希”收敛进高级信息折叠区。
  4. **系统设置**：整合模型供应商/目录/角色绑定/调用统计与服务健康，隐藏工程诊断细节（读模型、适配器、Git 导出）到「高级诊断」Tab。
- [x] **P1-7 彻底消灭整页刷新、路由重绘与割裂样式**：
  - 清除原有 8 处 `location.reload()`、修复路由更新触发全屏销毁重建的问题、取消任务页每 4 秒重刷清输入框行为。
  - 用 Vue 3 原生暗色组件重写审片台，移除 `#f5f6f4` 刺眼白色 `iframe`（`studio/public/review/`）及重复的项目/任务选择器。

---

## Phase 2：对齐 `PROJECT_VISION.md` 核心创作闭环

> 目标：实现愿景 §4、§6.3、§7、§8 中用户最核心的导演与评审体验。

- [x] **P2-1 方案生成后自动触发 Godot 预演帧**：确认方案前即可在工作台直接观看真实预演画面，不再盯着纯文字和帧号“盲审”。
  - 验证备注：已完成 `studio/previewQueue.mjs` 串行预演队列、`POST /api/plans/:id/preview`、`GET /api/preview/:jobId/manifest` & `/frame/:index` 与 `StepStoryboard.vue` 预览帧条；单元与 HTTP 集成测试通过（宿主 `18767` 实机 Godot 渲染器在当前会话离线，相关实机探测用例自动跳过，待宿主渲染器启动后补充实机帧验证）。
- [x] **P2-2 打通自然语言镜头级局部返工（解决 `README` 已知失败项）**：
  - 修复导演局部返工时的上下文超限、DSL 帧重基错位与 JSON 截断问题。
  - 实现真正的「选镜头提自然语言意见 → 生成子版本 + 前后差异对比 + 保留未改镜头」，并逐步推进镜头级增量渲染以替代整片重渲。
  - 验证备注：已完成 `studio/reviewDesk/nlRework.mjs`、`studio/reviewDesk/reworkPlan.mjs`、`studio/reviewDesk/index.mjs` 与 `ShotReworkPanel.vue` / `VersionCompareModal.vue`；紧凑上下文、JSON 修复重试与多版本差异对比均通过单元与集成验证（`phase2-rework.test.mjs` 全部通过；增量局部渲染将在后续配合引擎能力推进）。
- [x] **P2-3 配音与节奏交互优化（Vision §7）**：
  - 实跑并稳定 CosyVoice 本地配音服务链路，补齐角色音色试听/绑定、BGM 与音效轨道。
  - 改善台词时长超出镜头时的硬中断逻辑（`studio/pipeline.mjs`），提供自动延长镜头或时间轴交互微调提示。
  - 验证备注：已完成 `POST /api/audio/preview`、`/api/audio/library`、`POST /api/plans/:id/check-audio` & `extend-for-audio`、`TIMELINE_OVERFLOW` 结构化溢出建议与 `AudioVoicePanel.vue`；`phase2-audio.test.mjs` 单元与 HTTP 集成测试通过（`studio-tts:5000` / 实机 `8787` 在当前会话离线，实机 CosyVoice 探测用例跳过）。
- [x] **P2-4 接通多模态艺术评审与本地离线终审（Vision §8）**：
  - 接通 `video_reviewer` 多模态 L2/L3 评审链路并基于真实样片标定九维评分阈值。
  - 解除人工终审与成片导出对外部 `Ops W5 (8788)` 的强耦合，支持本地工作台离线可靠终审与导出。
  - 验证备注：已完成 `video_reviewer` 接入（`roleCategory: 'live'`）、`probeModel()` 能力探测、`studio.reviewDesk.local` 离线终审与 SHA256 绑定导出、`ReviewDesk.vue` 九维评分展示；单元与 HTTP 集成测试通过（全量 `studio/*.test.mjs` 138 pass / 0 fail / 2 skipped，子目录套件 83/83 pass，`studio/web` 构建 0 错误；基于真实样片的九维评分阈值标定待实机多模态模型与样片跑通后完成）。

---

## Phase 3：引擎表现力、知识进化、抖音闭环与架构收敛

> 目标：拉高作品表现上限，落地愿景第三条工作流，消除本地碎片化与硬编码。

- [ ] **P3-1 提升 Godot 舞台演绎能力与资产供给（Vision §3 / §7）**：
  - [ ] 引擎底层能力扩展（面部表情、粒子/特效、手持道具跟手、角色接触、非硬切转场、原地转身、headless 渲染）：**外部受阻** — 需改动仓库外 `E:/AnimationLab`（Godot GDScript / `dsl-compiler`）并做双跑逐帧像素验收；工作台已接入 `GET /api/engine/capabilities` 诚实展示 `unsupported`/`limited` 边界。
  - [x] 本地资产供给与 `asset_generator` 审核注册：`studio/resourceMeta.mjs` 新增 `asset-descriptor/1` 校验、`.studio-runtime/custom-assets/catalog.json` 并发安全登记与 `loadAssetIndex` 合并、`asset_generator` 草案生成接入，以及 `AssetsView.vue` 自建描述符弹窗与能力边界面板（已通过单测与 HTTP 集成验证）。
- [x] **P3-2 落地「参考视频拆解 → 知识沉淀 → 进化」第三条工作流（Vision §5.3 / §9）**：
  - 已完成 `studio/knowledge.mjs` + SQLite 增量四表 + `/api/knowledge/*` + 按需检索注入 `storyOrchestrator.mjs`/`plans` + `optimizer` 接线 + A/B 对照与规则回滚 + `KnowledgeView.vue`（已通过验证；真实多模态视频拆解依赖已绑定的视觉模型）。
- [x] **P3-3 工作台集成抖音选题、定时与运营反馈（Vision §10）**：
  - 已完成 `studio/opsBridge.mjs` + SQLite 增量三表 + `/api/ops/w0|schedules|w7|w8` + `/api/douyin/status` + `OperationsView.vue`（已通过离线降级与 mock Ops `8788` 集成验证，缺失指标严格保留 `null`；平台硬限制：`douyin-open-cli 1.0.12` 无 `upload/publish/search` 命令返回 `501 UNSUPPORTED_CAPABILITY`，且本轮会话中 Ops `8788` / Douyin `8120` 离线）。
- [ ] **P3-4 本地服务收敛与仓库目录最终规范化（Vision §11）**：
  - [x] 模块化拆分与路径参数化：`studio/server.mjs` 拆分为 `studio/routes/*.mjs`（6 模块），`studio/models.mjs` 拆分为 `studio/models/*.mjs`（5 模块）并保持门面向后兼容；`studio/renderer.mjs` 完成 `ANIMATION_LAB` / `STUDIO_DSL_COMPILER` / `STUDIO_PYTHON` / `STUDIO_RENDER_HARNESS` / `STUDIO_ASSET_INDEX` 环境变量参数化。
  - [ ] 进程/库合并、`06_n8n调度` & `02_模块交付` 目录迁移与历史 `n8n` JWT 轮换：**未执行（受安全边界约束）** — 上述目录被 `compose.yaml`、`stack.ps1`、`ops`（8788）与 `n8n`（5678）直接引用，且本轮 `n8n` 容器离线，不能擅自迁移或轮换密钥。

---

## Phase 4：全栈部署、删除闭环、布局防跳动与 Gemini 拆解归档系统

> 目标：完整部署全部服务栈，彻底修复删除断点与页面切换布局跳动，并落地外部 Gemini 视频拆解研究包（20 文件）的归档分类与导演规则一键优化闭环。

- [x] **P4-1 全链路实体删除与内置索引软归档闭环**：
  - 自定义资产物理删除（`studio/resourceMeta.mjs` `deleteCustomAsset` + `DELETE /api/resources/:id`）；内置索引资产保留无 `?soft=1` 的 `409 ASSET_INDEX_PROTECTED` 保护并支持 `?soft=1` 软移出活跃库与恢复（`AssetsView.vue` / `stores/assets.ts`）。
  - 新增剧本版本 `DELETE /api/projects/:id/scripts/:scriptId`、方案版本 `DELETE /api/plans/:id`（删除活跃版本时自动回退 `activeVersionId`）、终态任务 `DELETE /api/jobs/:id`（运行/排队中拦截 `409`）与运营台账 `DELETE /api/ops/w0|w7|w8/:id`，工作台（`WorkbenchView.vue` / `StepScript.vue` / `StepProduction.vue` / `OperationsView.vue`）均补齐 `NPopconfirm` 删除操作。
- [x] **P4-2 视口锁定与固定顶栏不跳动布局（全视图统一）**：
  - `App.vue` 改用 `100vh x 100vw` `overflow: hidden` 固定顶栏与左侧导航，移除 `wide` 路由切宽跳动。
  - `style.css` 统一 `.page-shell` / `.page-shell-wide`、`.fixed-page-header`、`.fixed-page-scroll`（`overflow-y: scroll; scrollbar-gutter: stable`）、`.fixed-spin` 与 `.fixed-tabs`；应用至 `ProjectsView.vue`、`AssetsView.vue`、`WorkbenchView.vue`、`ReviewView.vue`、`KnowledgeView.vue`、`OperationsView.vue`、`SettingsView.vue`。
- [x] **P4-3 Gemini 视频拆解归档分类与导演优化工作流**：
  - 新增 `studio/knowledgePack.mjs`（零依赖 ZIP 解压、7 大归档分类 / 4 档状态 / 7 大模块维度、20 文件落盘与防路径穿越读取、18号文件候选知识批量晋升激活为导演规则并写入案例库）。
  - `KnowledgeView.vue` 升级「拆解归档库」筛选与评级、支持 `.zip/.md/.json`/文本导入弹窗及 840px 详情抽屉（分类/状态/评级编辑 + 导演候选批量激活 + 20 模块文件浏览器 + 14 维创作指纹与反例对比）。
- [x] **P4-4 全栈批量操作闭环（多包导入 / 目录扫描 / 跨包优化导演 / 多选资产与规则管理）**：
  - 后端扩展 `importGeminiPackBatch`、`importLocalPacksDir`、`batchUpdateReferences`、`batchDeleteReferences`、`batchPromoteCandidates`（兼容 9 个实机 ZIP 包的多变体 manifest/fingerprint/candidate Schema，修复跨包 `[KN_001]` 前缀冲突导致漏晋升的问题），并接入 `POST /api/knowledge/references/import-pack-batch | import-local | batch-update | batch-delete | batch-promote`。
  - 前端 `KnowledgeView.vue` 支持一次多选多个 `.zip` 分片批量上传（自动 SHA256/文件名去重）、一键「扫描导入 拆解素材/ 目录」、拆解归档库/案例库/规则库多选批量分类/状态/激活/跨包晋升导演规则/删除；`AssetsView.vue` 与 `stores/assets.ts` 支持参考资产多文件批量上传、批量删除/软归档移出及批量恢复。
  - 验证备注：`npm --prefix studio/web run build`（`vue-tsc --noEmit && vite build`）0 错误通过；全量回归 `node --experimental-vm-modules --test studio/*.test.mjs studio/test/public-syntax.test.mjs` **161/161 通过**；`douyin-studio-studio-1` 已重启并验证 `stack-health.mjs --require-tts` 全绿，实机 `http://127.0.0.1:8787` 已通过 `import-local` 批量导入 `拆解素材/` 全部 9 个拆解研究包（8 个新增入库 + 1 个去重跳过，0 失败）。

---

## Phase 5：导演规则真注入、拆解包重洗、缺啥补啥资产闭环与全栈工程化解耦

> 目标：打通规则真正进入导演 Prompt、清洗拆解包脏数据、落地 `studio` ↔ `asset_generator` ↔ `asset-service:8101`「缺啥补啥」像素生成与交付闭环，并完成前后端模块化拆解与工程规范门禁体系。

- [x] **P5-1 导演知识注入真实链路修复与实机 AI 验证**：
  - `studio/storyOrchestrator.mjs` 与 `studio/routes/plans.mjs` 在保留 `directorInput.knowledgeHints` 的同时，同步将按预算裁剪的激活规则段落防重复拼入 `directorInput.brief`（`【导演知识注入】`），并更新 `studio/directorClient.mjs` 适配 `17861` 的 `/v1/tasks` 契约回退。
  - 实机验证：向 `17861`（绑定 `person-deepseek-v4-1-flash-261017` `mode=mcp`）发起真实 AI 故事规划（`task-mxk6koia-470cc9` / `task-mxk6grvk-0aa6eb`），`task.brief` 完整承载 `【导演知识注入】` 与检索规则；`task-mxk6grvk-0aa6eb` 完成 18 次 MCP 工具调用与 Godot 双跑预演，达到 `state: succeeded` / `planState: previewed`（产出 5 镜头 DSL，耗时 `350,810 ms`）。备注：真实 MCP + Godot 预演全程耗时近 6 分钟，直接调同步 `POST /api/plans/story` 在宿主/Docker 代理下约 71s 会触发长连接断开，生产建议使用异步导演任务 + `/api/plans/from-director` 导入，或搭配 `planningMode: deterministic` 做快速草稿预演。
- [x] **P5-2 Gemini 拆解包解析修复（`studio/knowledge/packParser.mjs`）与实机 9 包重洗**：
  - 拆解 `knowledgePack.mjs`（829 → 225 行）为 `studio/knowledge/packParser.mjs` 与 `studio/knowledge/packBatch.mjs`；彻底修复 `video_identifier` 对象导致 `[object Object]` 标题、通用标题误抓、`inferArchiveCategory` 命中反例字段误判 `comedy_sketch`、`genre` 硬编码 `'像素喜剧短片'` 与 `safeReuse` 提取为 0 等问题，并新增「重新解析 / 重洗已归档拆解包」接口与前端按钮。
  - 实机 9 个归档包重洗验证：`0` 个 `[object Object]`、`0` 个误抓通用标题、`comedy_sketch` 1 / `knowledge_explainer` 2 / `story_drama` 6、全部 9 包 `safeReuse` 为 4–6 条，61 条激活规则题材按分类自动修正（`抒情音乐动画` 42、`科普知识动画` 10、`喜剧吐槽短剧` 6、`情感剧情短片` 3）。
- [x] **P5-3「缺啥补啥」像素资产生成闭环（`studio/assetGenerator.mjs` + `asset-service:8101`）**：
  - 新增 `studio/assetGenerator.mjs` 与 `POST /api/resources/gap-analysis`、生成/校验/预览/入库/交付导出路由（`compose.yaml` 挂载 `/asset-service-assets` 与 `/exchange`）；打通 `template` / AI 生成 `build_script`（`import pixelstudio`） / `source_image` 三模式真实像素出图、`/assets/validate` 报错回传重试、预览确认后写入 Studio 自定义资产库及导出 Godot 交付包（`/delivery/export`）。
  - 前端新增 `AssetGapPanel.vue`（集成于 `StepScript.vue`）与 `AssetGenerateModal.vue`（集成于 `AssetsView.vue`），支持剧本缺口分析（复用 vs 缺失清单）与单个/批量 AI 补齐。
- [x] **P5-4 历史无归属旧任务批量清理与角色绑定引导优化**：
  - `routes/jobs.mjs`、`ReviewView.vue` 补齐 `JOB_PROJECT_UNLINKED` 历史无归属旧任务批量清理入口（实机已清理早期 21 条遗留噪音任务）；`SettingsRolesTab.vue` / `KnowledgeView.vue` 明确展示 `optimizer` 与 `video_reviewer` 模型能力绑定要求与就绪引导。
- [x] **P5-5 工程规范文档体系、模块解耦、前端拆包与统一门禁**：
  - 新增 `docs/engineering/` 6 份核心工程规范文档：`01_backend_architecture.md`、`02_frontend_architecture.md`、`03_api_contracts_and_errors.md`、`04_asset_production_and_godot_delivery.md`、`05_knowledge_and_pack_schema.md`、`06_testing_and_release_gate.md`。
  - 前端拆包与组件解耦：`router/index.ts` 全面启用路由懒加载 + `vite.config.ts` 配置 `manualChunks`，原 **1.19 MB** 单 JS 包拆分为 `21.7 KB` 入口 + `naive-ui` / `vue-vendor` / 按需页面 chunk；`api/client.ts`（1,785 → 6 行 barrel 重导出 `http.ts` / `projects.ts` / `assets.ts` / `knowledge.ts` / `ops.ts` / `settings.ts`），`KnowledgeView.vue`（2,562 → 872 行）、`AssetsView.vue`（1,293 → 507 行）、`SettingsView.vue`（1,587 → 274 行）、`OperationsView.vue`（1,117 → 245 行）；后端提取公共工具 `studio/shared/utils.mjs`。
  - 统一工程门禁：[package.json](package.json) 与 [studio/scripts/gate.mjs](studio/scripts/gate.mjs) 串联 `node --check`（120 个 `.mjs`）、`vue-tsc + vite build`、`node --experimental-vm-modules --test`（**178/178 通过**，含新增 `phase5-asset-gap-loop.test.mjs`、`phase5-director-knowledge-pack.test.mjs`、`phase5-unlinked-cleanup-and-contracts.test.mjs`）及 `stack-health.mjs --require-tts` 全绿通过。
