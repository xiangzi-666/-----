# 02. 前端目录、拆包与状态/组件规范

> 适用范围：`studio/web/`（Vue 3.5 + TypeScript + Pinia + Vue Router 4 + Naive UI + Vite 6），构建产物输出至 `studio/public/`。

---

## 1. 目录结构规范

```text
studio/web/src/
├── main.ts                 # 应用挂载、Pinia / Router 初始化
├── App.vue                 # 顶层布局、导航与全局轮询生命周期
├── style.css               # 全局深色视觉样式（禁止使用旧浅白底色 #f5f6f4）
├── router/
│   └── index.ts            # 路由表（全量视图懒加载）与文档标题同步
├── api/                    # 按业务域拆分的 HTTP 客户端与类型定义
│   ├── http.ts             # apiRequest 基础封装（x-studio-request: 1、统一错误解析）
│   ├── projects.ts         # 项目、剧本、方案、导演故事编排与音频预检接口
│   ├── assets.ts           # 资源列表、自定义描述符、缺口分析与 AI 生成补齐接口
│   ├── knowledge.ts        # 参考拆解、重洗（reparse）、案例、规则、实验与优化接口
│   ├── ops.ts              # 任务、未归属清理、审片队列、运营 W0/W7/W8 与抖音状态接口
│   ├── settings.ts         # 健康检查、供应商、模型池、角色绑定与能力提示接口
│   └── client.ts           # 向后兼容 Barrel：统一重导出全部域模块接口与类型
├── stores/                 # Pinia 全局与跨页状态
│   ├── app.ts              # 健康轮询(15s)、活跃任务轮询(8s)、当前项目/方案/镜头上下文
│   ├── projects.ts         # 项目列表与当前项目详情
│   ├── assets.ts           # 生产资产与参考资产目录
│   ├── settings.ts         # 模型池、角色绑定与设置状态
│   └── workbench.ts        # 三步制作台工作流状态
├── views/                  # 路由页面（仅负责布局骨架、Store 协调与事件编排）
│   ├── ProjectsView.vue
│   ├── WorkbenchView.vue
│   ├── ReviewView.vue
│   ├── AssetsView.vue
│   ├── KnowledgeView.vue
│   ├── OperationsView.vue
│   └── SettingsView.vue
└── components/             # 按领域子目录沉淀的业务组件
    ├── ModelPicker.vue     # 跨页面复用组件
    ├── workbench/          # StepScript / AssetGapPanel / StepStoryboard / StepProduction / StagePlayer / ShotInspector / MultiTrackTimeline / AudioVoicePanel
    ├── review/             # ReviewDesk / ShotReworkPanel / VersionCompareModal
    ├── assets/             # AssetUploadModal / AssetCustomDescriptorModal / AssetGenerateModal / AssetDetailDrawer
    ├── knowledge/          # KnowledgePackImportModal / KnowledgeRefDrawer / KnowledgeManualModals / KnowledgeCasesTab / KnowledgeRulesTab / KnowledgeExperimentsTab
    ├── settings/           # SettingsProvidersTab / SettingsModelsTab / SettingsRolesTab / SettingsDiagnosticsTab
    └── operations/         # OpsTopicLeadsTab / OpsSchedulesTab / OpsPublishTab / OpsMetricsTab
```

---

## 2. 路由懒加载与 Vite 拆包规范

### 2.1 路由懒加载（`router/index.ts`）

所有视图页面必须采用动态 `import()` 懒加载，禁止顶层静态全量引入视图组件：

```ts
component: () => import('../views/KnowledgeView.vue')
```

- 根路径 `/` 重定向至 `/projects`；兜底通配 `/:pathMatch(.*)*` 重定向至 `/projects`。
- 页面切换不整页刷新，**禁止**在源码或构建产物中出现 `location.reload`。

### 2.2 构建拆包策略（`vite.config.ts`）

为消除原 1.19 MB 单体 JS 包并避免 Rollup 循环 chunk 警告，`build.rollupOptions.output.manualChunks` 遵循以下分组规则：

1. **`vue-vendor`**：`vue`、`vue-router`、`pinia` 等核心运行时；
2. **`naive-ui`**：`naive-ui` 及其内部强关联运行时依赖（`vueuc`、`vooks`、`seemly`、`evtd`、`css-render`），同组打包防止跨 chunk 环引用；
3. **视图与重型组件**：通过路由动态 `import()` 自动分裂为独立页面 chunk，首屏仅加载入口与当前视图所需代码。

构建后必须通过 `studio/test/public-syntax.test.mjs` 对 `studio/public/assets/*.js` 执行 `vm.SourceTextModule` 解析校验。

---

## 3. API 域拆分与向后兼容契约

- **单一请求通道**：所有后端请求统一经过 `api/http.ts` 的 `apiRequest()`，自动附带 `x-studio-request: 1` 与 JSON 序列化/错误提取；Vue 组件与 Store 不得直接散落裸 `fetch('/api/...')`。
- **分域治理与 Barrel 兼容**：新增接口按所属领域写入 `api/projects.ts`、`api/assets.ts`、`api/knowledge.ts`、`api/ops.ts` 或 `api/settings.ts`，并同步在 `api/client.ts` 重导出，保证既有 `import { ... } from '../api/client'` 100% 兼容。
- **二进制流直链**：图片预览（`/api/thumbnails/...`、`/api/resources/generated/:id/preview`）、音视频流与导出下载由后端提供 `GET` 流式端点，前端直接绑定 URL。

---

## 4. 状态管理与胖视图拆分规则

1. **四层上下文原则**：全局仅由 `stores/app.ts` 持有当前选中的 `projectId / planId / planStatus / shotLabel`，跨视图跳转保持上下文一致。
2. **视图瘦身阈值**：`views/*.vue` 定位为页面编排壳；当单视图承载多个 Tab、复杂抽屉或独立创建/生成弹窗（通常超过 ~500 行）时，必须按 `<domain>` 拆入 `components/<domain>/`：
   - 弹窗与抽屉通过 `show` (`v-model:show`) + 显式事件（如 `@saved`、`@created`、`@reparsed`、`@approved`）与父视图通信，避免深层隐式状态耦合；
   - Tab 子组件接收清晰的只读数据或自行触发域内刷新回调，并保持局部反馈（加载态、错误提示、空态）自包含。
3. **数据删除后的视图安全性**：执行批量清理或删除操作（如 `ReviewView.vue` 清理 `JOB_PROJECT_UNLINKED` 历史任务）后，若当前 `selectedJobId` 位于 `deletedIds` 内，必须先将 `selectedJobId` 置空再重新加载队列，防止对已删记录发起详情请求触发 404。
