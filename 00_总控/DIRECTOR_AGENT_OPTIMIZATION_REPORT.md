# Codex 导演 Agent 非破坏性优化报告

- 工程目录：`E:\AnimationLab\director-agent`
- 审计依据：`E:\抖音流水线\PROJECT_AUDIT_REPORT.md`
- 执行日期：2026-12-07
- 执行方式：完全由本次执行 AI 阅读源码、改写提示词与知识库、编写离线脚本完成

> ## 额度声明
>
> **本次任务 Codex 调用次数：0。Codex 额度消耗：0。**
>
> 未执行 `npm run verify:codex`，未调用 `codex` CLI 或任何 Codex API，未启动会触发 Codex 的导演任务，未通过 MCP 间接触发 Codex，未执行真实 E2E。
> 唯一一次进程级验证使用 `mock` 执行器（`npm test`、`npm run demo:mock`），结果全部标记为 `simulated`。

---

## 0. 一页结论

| 目标 | 结果 | 证据 |
|---|---|---|
| 导演知识库优化 | 6 篇 → 12 篇，覆盖要求的 8 个主题 | `knowledge/00`–`11`，K1/K2/K3 全通过 |
| 导演 Prompt 重构 | 三层分离 + 十步流程 + 工作台 + 受控词表 | `src/director/prompt.ts`、`AGENTS.md`，K4 通过 |
| 提示词体积 | 同一 brief 从 **49,902 B → 18,786 B（−62.4%）** | `archive/pre-optimization/rendered-prompt.txt` vs `reports/rendered-prompt.sample.txt` |
| 案例规范 | 规范 + 模板 + JSON Schema + 7 条案例 | `cases/README.md`、`case-record.schema.json`，K6 通过 |
| 日志与稳定性 | 执行类别判定、预算事件、失败富化、超时对齐、离线诊断脚本 | `src/core/provenance.ts`、`src/scripts/diagnose-task.ts`，27 项测试通过 |
| 自动化静态检查 | 8 项检查，全部通过 | `tools/static-check/check.mjs`，`reports/static-check.json` |
| 现有系统保护 | schema / 路由 / 鉴权 / DSL / catalog / n8n 哈希未变 | K8，`protected-manifest.json` |

**没有改变的东西**：`DirectorPlan` Schema、HTTP 路由、鉴权方式、`director-dsl v0.1`、资产 catalog、Godot 工程、n8n 工作流。

---

## 1. 任务边界

### 1.1 允许并已实施

- 改写 `knowledge/` 知识库与 `AGENTS.md` 工作规范。
- 重写 `src/director/prompt.ts`（提示词构造）。
- 新增只读的辅助模块（摘要、契约检查、轻量 schema 校验、执行类别）。
- 在既有事件流中追加字段（`data` 为自由对象，不改变对外结构）。
- 补充离线测试与静态检查脚本。
- 新增案例规范、模板、样例。

### 1.2 严格未改（K8 哈希基线）

| 文件 | 说明 |
|---|---|
| `src/director/schema.ts` | `DirectorPlan` JSON Schema |
| `src/types.ts` | 对外数据结构 |
| `src/http/app.ts` | 路由与 `X-API-Key` 鉴权 |
| `src/tools/gateway.ts` / `policy.ts` / `definitions.ts` | 工具契约、白名单、预算 |
| `../projects/godot-contact-lab/data/catalog.json` | 资产 catalog |
| `../n8n/workflow.json` | n8n 工作流 |
| `../director-spec/`（23 个文件） | DSL 规范、schema、validator、examples、tests |

基线文件：`tools/static-check/protected-manifest.json`。
`K8` 会同时检查"文件哈希"和"目录内文件增删"，因此往 `director-spec` 里加文件也会被抓到。

### 1.3 判定口径

本报告严格区分四态，全文一致：

- **已实际完成**：文件已落盘、可打开检查。
- **已通过离线测试**：不依赖模型的脚本/测试通过。
- **尚未验证**：有实现，但没有证据。
- **需真实 Codex 验证**：只能由真实模型任务回答。

---

## 2. 已实际完成

### 2.1 知识库：6 篇 → 12 篇

原有 6 篇保留编号与文件名（避免破坏 `knowledge_search` 的既有引用），内容重写并扩容；新增 6 篇 + 1 篇索引。

| 文档 | 角色 | 状态 | 字节（旧 → 新） |
|---|---|---|---|
| `00-knowledge-map.md` | 索引、三层模型、十二条硬规则、术语表 | 新增 | 0 → 6,466 |
| `01-visual-storytelling.md` | 叙事意图层；新增受众/平台分析 | 重写 | 3,598 → 6,524 |
| `02-staging-and-blocking.md` | 二维舞台调度；修正"纵深"错误建议 | 重写 | 3,477 → 8,134 |
| `03-character-performance.md` | 表演与动作；绑定 6 个可执行动作 | 重写 | 3,737 → 6,714 |
| `04-camera-language.md` | 镜头语言；受控词表与 mm 映射 | 重写 | 3,563 → 6,453 |
| `05-review-rubric.md` | 评审标准；新增硬性失败码 HF-01…HF-10 | 重写 | 3,913 → 6,006 |
| `06-execution-boundaries.md` | 能力边界；新增字段映射与字符串语法 | 重写 | 4,160 → 8,282 |
| `07-scene-space.md` | 场景空间组织（地标/通道/画外） | 新增 | 0 → 5,830 |
| `08-narrative-rhythm.md` | 叙事节奏（时长分配/呼吸/抖音节奏） | 新增 | 0 → 5,240 |
| `09-visual-events.md` | 视觉事件设计（五要素/因果链/可见性） | 新增 | 0 → 5,928 |
| `10-multi-character.md` | 多角色交互（关系轴/视线网/无接触替代） | 新增 | 0 → 5,828 |
| `11-pixel-animation-craft.md` | 像素表现特点（1px 语法/剪影/色板） | 新增 | 0 → 5,495 |

合计：22,448 B → 76,900 B（3.4 倍），但**提示词只注入约 2KB 的索引**，正文靠 `knowledge_search` 按需取。

#### 要求主题 → 覆盖位置

| 要求主题 | 主要文档 | 关键新增内容 |
|---|---|---|
| 二维舞台调度 | `02` | 舞台剧/皮影戏语法；修正"一前一后"（本引擎无角色纵深）；出入画 |
| 角色表演与动作设计 | `03` | 6 个动作的表演含义；动作—高度匹配；30FPS 帧表 |
| 镜头语言 | `04` | 受控词表；mm 与景别一致性；low-angle 在 2D 下的可执行条件 |
| 场景空间组织 | `07` | 空间三要素（边界/地标/通道）；场景卡；画外空间 |
| 叙事节奏 | `08` | 段落占比；镜头长度分布；长短交替；抖音 3 秒钩子 |
| 视觉事件设计 | `09` | 事件五要素；因果链；可见性四问；事件密度 |
| 多角色交互 | `10` | 人数预算；关系轴；反应链；无物理接触的替代方案 |
| 像素动画表现特点 | `11` | 1px 叙事精度；剪影优先；滑步/悬空/同明度事故 |

#### 三处实质性纠错（原知识库会误导执行）

1. **"一前一后"制造层次**：本引擎所有角色脚底同在 `groundY=139`，无角色纵深。已改为错位 + 遮挡 + 明度差，并在 `02` §1 明写物理事实。
2. **"三人用纵深，不要横排"**：同样不可执行。已改为"两近一远 + 第三人只做反应"。
3. **`close_up` 当作推镜**：DSL 的 `close_up` 是固定位置 + 均匀 zoom，不是光学变焦。已在 `04`/`06` 区分。

### 2.2 导演 Prompt 重构

`src/director/prompt.ts` 从"拼接所有材料"改为"分层契约"。渲染后的固定章节：

```
本次任务（taskId / production / brief / 评审）
工作规范（AGENTS.md：身份 / 三层模型 / 十步流程 / 工作台 / 质量门槛 / 工具纪律 / 失败处理）
知识库索引（12 行摘要 + 十二条硬规则）
能力包（4 张判断卡索引）
工具表（6 个工具 + 使用约束）
输出契约（字段—层映射 / 受控词表 / 资产语法 / action 语法 / 帧秒换算 / 10 条输出规则）
硬约束（✅ 可执行 / 🟡 仅标注 / 🔴 不支持）
提交前自检（12 项）
诚实规则
```

**三层模型如何落到不变 Schema 上**（这是本次的核心设计）：

| 层 | 落点 |
|---|---|
| 叙事意图 | `logline`、`visualThesis` 前半、`narrativeBeats[]`、`scenes[].dramaticPurpose` |
| 视觉设计 | `visualThesis` 后半、`scenes[].staging`、`shots[].description`、`cameraMotivation` |
| 技术执行 | `scenes[].characters/props`、`shots[].movement`、`durationSeconds`、`risks`、`toolUsage` |

不新增字段、不改必填项，只规定"每个字段必须承载哪一层"。

**十步创作流程**（写进 `AGENTS.md` §3，每步都有产出与落点）：
理解故事目标 → 分析受众 → 识别叙事重点 → 设计场景 → 安排走位 → 设计动作 → 规划镜头 → 规划事件与时间轴 → 匹配检查 → 结构化输出。

**工作台强制化**：最终 JSON 之前必须写 `plan/director-workbench.md`，固定十节（含"三层分离表"与"匹配检查表"）。它不是 DSL、不是交付物，但是评审与排障的唯一过程证据。

**受控词表**（Schema 只约束"是字符串"，这里约束"哪些字符串"）：

- `shotSize`：`wide` / `medium-wide` / `medium` / `close-up` / `extreme-close-up`
- `angle`：`eye-level` / `low-angle` / `high-angle` / `overhead`
- `movement`：`fixed` / `pan` / `follow` / `close_up`（与 DSL cue 完全一致）
- `transition`：`cut` 可执行，其余仅标注
- `lensMm` 与景别绑定区间（24–35 / 35–45 / 45–60 / 75–100 / 100–135）

**资产字符串语法**（在不改 Schema 的前提下让字符串可解析）：

```
角色：<assetId>@<version> | role=<角色名> | actions=<动作1,动作2>
道具：<assetId>@<version> | role=<道具名> | points=<交互点id>:<kind>:<facing>
```

**体积变化**（同一 brief，apples-to-apples）：

| | 旧 | 新 | 变化 |
|---|---|---|---|
| 渲染提示词 | 49,902 B | 18,786 B | **−62.4%** |
| 静态材料构成 | AGENTS 7,694 + 能力包 14,065 + 知识库 22,448 | AGENTS 6,000 + 判断卡索引 + 知识索引 + 12 条硬规则 | 知识库正文不再注入 |

### 2.3 能力包（Skills）瘦身

4 个 `skills/*/SKILL.md` 从"全文方法"改为"判断卡"（何时使用 / 三问 / 速查表 / 反模式 / 指向知识库全文），每个 ≤ 90 行。

理由：旧版能力包与知识库内容大量重复，模型会读到两套略有冲突的说法。现在**知识库是唯一权威**，能力包只负责"什么时候想起它"。

### 2.4 案例记录规范与离线样例

新增：

- `cases/README.md`：记录规范（两类案例、证据等级 E0–E3、必填字段、七段正文、命名、写作禁令、生命周期）。
- `cases/CASE_TEMPLATE.md`：可复制的填写模板。
- `cases/case-record.schema.json`：机器可读元数据 Schema。

证据等级是本规范的核心，直接对应"不得把 mock 标成真实"：

| 等级 | 含义 | 能否声称"看到画面" |
|---|---|---|
| E0 | 真实 Codex + 真实渲染 + 人看片 | 可以 |
| E1 | 真实 Codex，未渲染 | 不可以 |
| E2 | mock / dry-run | 不可以 |
| E3 | 人工推演 / 教学 | 不可以 |

样例（7 条）：

| 案例 | 类型 | 证据 | 说明 |
|---|---|---|---|
| `success/001` 灯灭之前 | 教学 | E3 | 补元数据，正文未动 |
| `success/002` 让位 | 教学 | E3 | 同上 |
| `success/003` 雨夜信标 | **真实产物复盘** | **E1** | 来自 `task-mxd6klnk-5ae89f`，明确写"未渲染" |
| `failure/001` 拥挤的站台 | 教学 | E3 | 补元数据 |
| `failure/002` 无动机推镜 | 教学 | E3 | 补元数据 |
| `failure/003` 资产字符串不可解析 | **真实产物复盘** | **E1** | 同一任务的契约层失败 |
| `failure/004` 72 万 tokens | **真实产物复盘** | **E1** | 同一任务的成本结构失败 |

`schemaVersion: 0` 用于历史教学案例，只要求元数据；`1` 要求完整七段正文。

### 2.5 日志与稳定性

| 改进 | 实现 | 不改变 API 的原因 |
|---|---|---|
| 执行类别判定 | `src/core/provenance.ts`，输出 `real / simulated / test` + `modelCalled` + `preview` | 写入 `provenance.json` 与事件 `data`，不动 `TaskRecord`/`ResultRecord` |
| 预算可追溯 | 每次执行发 `task.budget` 事件（墙钟/tokens/工具数/成本） | 事件 `data` 为自由对象 |
| 失败可定位 | `task.failed` 事件补齐 `failedPhase / retryable / executor / attempt` | 同上 |
| 超时对齐 | MCP `tool_timeout_sec` 由 `budget.toolTimeoutMs` 推导（45s），`startup_timeout_sec` 由 `probeTimeoutMs` 推导 | 这是执行器内部参数，不是对外契约 |
| 提示词可见 | 发 `executor.prompt` 事件（字节数、知识文档数、硬规则数） | 新增事件类型，旧消费方可忽略 |
| 方案契约提示 | `plan.conventions` 事件 + `warnings[]` 提示，**不做拒绝** | 不改变"合法即通过"的判定 |
| 离线诊断 | `npm run diagnose -- <taskId>`：时间线、工具表、失败解释、执行类别、产物存在性 | 只读，不进 HTTP 路由 |

`provenance.json` 实测输出（mock 任务，已清理临时目录）：

```json
{
  "executionClass": "simulated",
  "executor": "mock",
  "simulated": true,
  "modelCalled": false,
  "preview": "disabled",
  "reasons": ["执行器为 mock，未调用任何模型。", "Godot 桥未启用：预演请求只会返回 simulated。"]
}
```

`diagnose` 对真实任务（`task-mxd6klnk-5ae89f`）的输出已验证，能直接看出：首次工具调用耗时 15.3s、Codex 退出码 0、评审在 1.9s 后要求修改。

### 2.6 自动化静态检查

`tools/static-check/check.mjs`（纯 Node，无新增依赖），8 项检查：

| 编号 | 检查 | 结果 |
|---|---|---|
| K1 | 知识库 12 篇齐全、命名规范 | PASS |
| K2 | H1 / 层 / 用途 / 自检 / H2 数量 | PASS |
| K3 | 交叉引用与 00 索引完整 | PASS |
| K4 | 提示词关键章节 + 体积 ≤ 32KB（实测 18,495 B） | PASS |
| K5 | Schema + 4 个 fixture（1 正 3 负）+ 约定检查 | PASS |
| K6 | 7 条案例的元数据、证据等级、章节完整性 | PASS |
| K7 | 能力包仍是判断卡（≤90 行且指向知识库） | PASS |
| K8 | 受保护文件/目录哈希 | PASS |

`K4` 的体积上限是"防回归"：知识库一旦又被整库注入，测试立刻失败。

---

## 3. 完整变更清单

### 3.1 新增文件（18）

| 路径 | 用途 |
|---|---|
| `knowledge/00-knowledge-map.md` | 索引、三层模型、十二条硬规则、术语表 |
| `knowledge/07-scene-space.md` | 场景空间组织 |
| `knowledge/08-narrative-rhythm.md` | 叙事节奏 |
| `knowledge/09-visual-events.md` | 视觉事件设计 |
| `knowledge/10-multi-character.md` | 多角色交互 |
| `knowledge/11-pixel-animation-craft.md` | 像素表现特点 |
| `src/director/knowledgeDigest.ts` | 知识库索引/硬规则/能力包摘要读取 |
| `src/director/planContract.ts` | 受控词表与资产语法检查（只警告，不拒绝） |
| `src/director/schemaLite.ts` | 轻量 JSON Schema 校验（无 ajv 依赖） |
| `src/core/provenance.ts` | 执行类别判定与 `provenance.json` |
| `src/scripts/diagnose-task.ts` | 离线任务诊断 |
| `src/test/prompt.test.ts` | 提示词契约测试 |
| `src/test/contract.test.ts` | Schema / fixture / 约定测试 |
| `src/test/provenance.test.ts` | 执行类别测试 |
| `tools/static-check/`：`check.mjs` + `README.md` + `protected-manifest.json`（3 个文件） | 静态检查与保护基线 |
| `tools/measure-prompt.mjs` | 提示词体积测量 |

（上表 16 行含 18 个文件：静态检查一行含 3 个。）

### 3.2 新增测试数据与案例

| 路径 | 用途 |
|---|---|
| `test-fixtures/plans/valid-mvp.json` | 黄金样例（12 秒 4 镜，约定全合规） |
| `test-fixtures/plans/invalid-missing-reviewresponse.json` | 缺字段负例 |
| `test-fixtures/plans/invalid-out-of-range.json` | 数值越界负例 |
| `test-fixtures/plans/conventions-violations.json` | Schema 合法但违反项目约定 |
| `cases/README.md` / `CASE_TEMPLATE.md` / `case-record.schema.json` | 记录规范 |
| `cases/success/003-signal-before-dawn-real-codex.md` | 真实产物成功复盘（E1） |
| `cases/failure/003-unparseable-asset-strings.md` | 真实产物契约失败（E1） |
| `cases/failure/004-prompt-bloat-token-burn.md` | 成本结构失败（E1） |

### 3.3 修改文件

| 路径 | 改动 |
|---|---|
| `AGENTS.md` | 重写为运行时工作规范：三层模型、十步流程、工作台、质量门槛、工具纪律、失败处理（7,694 → 6,000 B） |
| `src/director/prompt.ts` | 重写提示词构造；新增输出契约、硬约束、自检、诚实规则；不再整库注入 |
| `src/core/taskManager.ts` | `task.budget` 事件、执行类别落盘、失败事件富化、成功事件补墙钟与时镜数 |
| `src/core/executors/codexExecutor.ts` | 提示词统计事件、MCP 超时由配置推导、方案约定警告 |
| `src/tools/handlers.ts` | `knowledge_search` 改为章节级检索；`asset_search` 增加 `assetId/assetVersion/testFixture/occluded` |
| `package.json` | 新增 `diagnose`、`check:static` 脚本 |
| `knowledge/01`–`06` | 重写扩容（内容见 §2.1） |
| `skills/README.md` + 4 个 `SKILL.md` | 全文改判断卡 |
| `cases/success/001,002`、`cases/failure/001,002` | **仅**在 H1 后插入 `json case-meta` 元数据块，正文一字未改 |

### 3.4 归档（回滚用）

`archive/pre-optimization/`（13 个文件）：

- `AGENTS.md`
- `knowledge/01`–`06`（原始 6 篇）
- `skills/README.md` + 4 个 `SKILL.md`
- `rendered-prompt.txt`（旧提示词完整快照，49,902 B）

来源说明：本工程无 Git，原始文件在改写时被覆盖；上述原始内容从 `workspace/codex-verification/runs/task-mxd5lw8t-35b415/logs/prompt.txt` 中**逐字提取**（旧版提示词把 AGENTS.md、能力包、知识库原文件完整内联），仅裁掉首尾空行。

**这是本次任务的一处流程缺陷**：没有在改写前先做文件级备份。归档是事后从运行快照恢复的，内容完整，但严格来说不是事前备份。建议后续任何改动前先 `git init`。

### 3.5 体积变化总表

| 项 | 旧 | 新 | 说明 |
|---|---|---|---|
| 知识库正文 | 22,448 B / 6 篇 | 76,900 B / 12 篇 | 内容扩容 |
| 注入提示词的知识内容 | 22,448 B（全文） | ≈2 KB（索引 + 12 条硬规则） | 改为检索 |
| 能力包注入 | 14,065 B（全文） | ≈0.8 KB（索引） | 改为判断卡 |
| AGENTS.md | 7,694 B | 6,000 B | 去掉与输出契约重复的部分 |
| **渲染提示词总计** | **49,902 B** | **18,786 B** | **−62.4%** |

---

## 4. 测试与验证

### 4.1 实际执行的命令

```powershell
cd E:\AnimationLab\director-agent
npm run build                 # tsc，无错误
npm test                      # node --test dist/test/*.test.js
node tools/static-check/check.mjs
node tools/measure-prompt.mjs --out reports/rendered-prompt.sample.txt
node dist/scripts/diagnose-task.js task-mxd6klnk-5ae89f
# 临时目录中跑 mock demo，验证 provenance + diagnose，随后删除临时目录
```

### 4.2 结果

| 项 | 结果 |
|---|---|
| TypeScript 编译 | 通过（strict + noUncheckedIndexedAccess） |
| 单元/集成测试 | **27 / 27 通过**（原 17 项全部保留通过，新增 10 项） |
| 静态检查 | **8 / 8 通过**，0 warning，0 fail |
| 提示词体积 | 18,495 B（静态检查口径）/ 18,786 B（归档 brief 口径） |
| 诊断脚本 | 真实任务与 mock 任务两种路径均正常 |
| Codex 调用 | 0 |

### 4.3 新增测试覆盖了什么

| 测试 | 覆盖 |
|---|---|
| `prompt.test.ts` | 提示词含九大章节、含资产语法示例、无未替换占位符、体积 < 32KB；知识库 12 篇 / 硬规则 12 条 / 能力包 4 个；修改提示词含四段结构 |
| `contract.test.ts` | 黄金 fixture 通过 Schema 与约定检查；缺字段/越界负例被拒；词表违规能被约定检查捕获（movement / shotSize / transition / sceneId / 角色引用 / 道具引用） |
| `provenance.test.ts` | `real / simulated / test` 三分类；mock 任务落盘 `provenance.json` 且事件流含 `execution.classified` 与 `task.budget` |

### 4.4 没覆盖什么

- 没有验证"Codex 会不会遵守新提示词"。
- 没有验证"新知识库是否提升创作质量"。
- 没有验证"提示词变小是否真的降低 token 消耗"（只能等真实任务）。
- 没有真实渲染任何一帧，因此所有画面判断仍停留在方案层。

---

## 5. 四态区分

### 5.1 已实际完成（文件已落盘）

1. 12 篇知识库文档与索引。
2. `AGENTS.md` 工作规范重写。
3. `src/director/prompt.ts` 重写（三层模型、十步流程、受控词表、资产语法、帧秒规则）。
4. 4 个能力包改为判断卡。
5. 案例规范、模板、Schema、7 条案例（含 3 条真实产物复盘）。
6. `provenance.json` + 执行类别事件 + 预算事件 + 失败富化。
7. MCP 超时参数与配置对齐。
8. `diagnose-task` 离线诊断脚本。
9. `tools/static-check`（8 项检查）+ 保护基线。
10. `archive/pre-optimization/` 回滚归档。

### 5.2 已通过离线测试

1. TypeScript 严格模式编译通过。
2. 27 项测试全绿（含原 17 项回归）。
3. 8 项静态检查全绿。
4. Schema + 4 个 fixture 的正负例行为符合预期。
5. 词表/语法违规能被 `checkPlanConventions` 捕获。
6. mock 任务能正确写出 `provenance.json` 与 `execution.classified` 事件。
7. 提示词体积稳定在 18–19KB，低于 32KB 预算。
8. 受保护文件哈希与基线一致。

### 5.3 尚未验证（有实现、无证据）

1. **真实 token 降幅**：提示词小了 62.4%，但工具往返次数是否同步下降未知；工作台 artifact 还会增加输出 tokens。净收益可能小于 62.4%。
2. **新知识库的创作增益**：没有任何真实导演任务用过这 12 篇文档。
3. **受控词表的遵守率**：模型是否真的只写 `fixed/pan/follow/close_up`，未验证。
4. **资产字符串语法的遵守率**：同上。
5. **工作台是否被认真填写**：可能出现"占位式工作台"。
6. **`plan.conventions` 警告数量**：不知道真实任务会触发多少条，可能过多导致噪声。
7. **日志轮转**：`data/logs/service.jsonl` 仍会无限增长（本次未改，避免引入新的运维行为）。
8. **`costUsd`**：未配置 pricing，成本仍只能看 tokens。

### 5.4 需要未来真实 Codex 调用才能验证

以下项目**必须**用真实 Codex 任务回答；本次按约束**全部跳过并记录在案**：

| 编号 | 待验证项 | 建议验证方式 | 通过标准 |
|---|---|---|---|
| V1 | 新提示词能否产出合法 `DirectorPlan` | 跑 1 条 12 秒任务（codex 模式） | 首次输出即通过 schema，无需重试 |
| V2 | 受控词表遵守率 | 同 V1，看 `warnings[]` | 词表类警告为 0 |
| V3 | 资产语法遵守率 | 同 V1 | `characters/props` 全部可被 `parseCharacterRef` 解析 |
| V4 | 三层分离是否落到字段 | 人工读工作台 §10 与 `visualThesis` | 三层可区分，无混写 |
| V5 | token 实际消耗 | 对比 `task.usage.totalTokens` | 相对 727,739 明显下降（目标 < 50%） |
| V6 | 工具调用次数 | 对比 `usage.toolCalls` | 从 11 降到 5–7 |
| V7 | 画面可读性 | Godot 真实渲染 + 人看片 | 主体可辨、接触可见、无穿模 |
| V8 | 修改轮质量 | 触发一次 revise | `reviewResponse` 四段齐全、改动可追踪 |

> 这些验证**不得**用 mock 结果替代。`simulated=true` 的产物在任何报告里都不能写成"已验证"。

---

## 6. 发现与风险

### 6.1 需要纠正审计报告的一处表述

审计报告 §3.4（`PROJECT_AUDIT_REPORT.md:465`）称任务管理具备"wall-clock 超时、**no-progress 超时**、token budget"。

现场核对：`src/core/taskManager.ts` 中只有一处 `setTimeout`（第 455 行，wall-clock 计时器），**不存在 no-progress / 停滞检测**。

影响：如果 Codex 子进程或 MCP 工具挂死但仍有心跳，任务只能等墙钟预算（默认 20 分钟）耗尽。这是一个真实缺口，但补它需要新增配置与看门狗逻辑，超出"非破坏性优化"范围，本次**只记录不实现**。

### 6.2 本次修改自带的风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| 提示词更"硬" | 受控词表 + 十步流程可能压缩创作自由度 | 知识库仍强调"判断优先"；约定违规只警告不拒绝 |
| 工作台增加输出 | 每任务多写 1–2KB Markdown，可能抵消部分 token 收益 | 明确工作台"允许粗糙、不允许空"；不进入交付物 |
| 约定警告噪声 | 旧习惯写法会触发警告 | 只进 `warnings[]`，不影响任务状态 |
| 归档为事后恢复 | 原始文件曾被覆盖 | `archive/pre-optimization/` 已逐字恢复；建议后续先建版本控制 |

### 6.3 既有缺口（本次未改，不阻塞）

1. **资产 catalog 是实验夹具**：`catalog.json` 中资产带 `test_fixture: true`，正式生产前必须替换。本次已让 `asset_search` 返回 `testFixture` 并在 `note` 中警示，导演会在 `risks` 里声明。
2. **`dsl_validate` 不校验资产**：validator 调用未传 `--catalog`，资产正确性只能靠 `asset_search` 自查。已在 `06` §8 写明。
3. **无日志轮转**：`service.jsonl` 无上限。
4. **`costUsd` 为空**：未配置 pricing。
5. **`attempts` 语义**：它同时计"失败重试"和"评审重跑"，与 `maxAttempts` 并列时容易误读。已在 `diagnose` 输出中加注说明，未改字段。
6. **预演恒为 dry-run**：默认配置下 `godot_capture` 只返回 `simulated`，画面从未被真实验证。

### 6.4 建议的下一步（不在本次范围）

1. 先 `git init`，把当前状态作为首个提交，再继续迭代。
2. 按 V1–V8 跑一次真实 Codex 验证（消耗额度，需你确认）。
3. 补 no-progress 看门狗（需要新配置项与超时策略）。
4. 替换 `test_fixture` 资产，并给 `dsl_validate` 传 `--catalog`。
5. 配置 pricing，让 `costUsd` 可核算。

---

## 7. 回滚方式

```powershell
$root = "E:\AnimationLab\director-agent"
$backup = Join-Path $root "archive\pre-optimization"
Copy-Item (Join-Path $backup "AGENTS.md") (Join-Path $root "AGENTS.md") -Force
Copy-Item (Join-Path $backup "knowledge\*.md") (Join-Path $root "knowledge\") -Force
Copy-Item (Join-Path $backup "skills\*") (Join-Path $root "skills\") -Recurse -Force
npm run build
```

注意：

- 回滚只恢复"知识/提示词/能力包"三类文本；`prompt.ts` 的源码不在归档内（它是新写的，不回滚也能与新知识库共存，但会失去三层模型与受控词表）。
- 若要完全回到旧行为，需要同时回滚 `src/director/prompt.ts`、`taskManager.ts`、`codexExecutor.ts`、`handlers.ts`——这些没有归档。
- 新增的 6 篇知识文档与静态检查脚本可以保留，它们不参与旧提示词。

---

## 附录 A：知识库覆盖矩阵

| 要求主题 | 02 | 03 | 04 | 07 | 08 | 09 | 10 | 11 |
|---|---|---|---|---|---|---|---|---|
| 二维舞台调度 | ● | | ○ | ○ | | | ○ | |
| 角色表演与动作 | ○ | ● | | | ○ | | ○ | ○ |
| 镜头语言 | | ○ | ● | ○ | ○ | | | ○ |
| 场景空间组织 | ○ | | ○ | ● | | | ○ | |
| 叙事节奏 | | | ○ | | ● | ○ | | |
| 视觉事件设计 | | ○ | | ○ | ○ | ● | ○ | |
| 多角色交互 | ● | ○ | | ○ | | | ● | ○ |
| 像素动画表现 | ○ | ○ | ○ | | | | ○ | ● |

● 主责　○ 相关

## 附录 B：复现命令

```powershell
cd E:\AnimationLab\director-agent

# 1. 编译
npm run build

# 2. 离线测试（全部为 mock / MCP，不触发 Codex）
npm test

# 3. 静态检查（知识库 / 提示词 / Schema / 案例 / 保护基线）
npm run check:static

# 4. 提示词体积与样张
node tools/measure-prompt.mjs --out reports/rendered-prompt.sample.txt

# 5. 任务诊断（只读）
npm run diagnose -- task-mxd6klnk-5ae89f

# 6. mock 演示（会写本地 data/，可用 DIRECTOR_DATA_DIR 指向临时目录）
npm run demo:mock
```

## 附录 C：证据索引

| 证据 | 路径 |
|---|---|
| 静态检查报告 | `E:\AnimationLab\director-agent\reports\static-check.json` |
| 新提示词样张 | `E:\AnimationLab\director-agent\reports\rendered-prompt.sample.txt` |
| 旧提示词快照 | `E:\AnimationLab\director-agent\archive\pre-optimization\rendered-prompt.txt` |
| 保护基线 | `E:\AnimationLab\director-agent\tools\static-check\protected-manifest.json` |
| 真实任务数据 | `E:\AnimationLab\director-agent\data\tasks\task-mxd6klnk-5ae89f\` |
| 真实任务产物 | `E:\AnimationLab\director-agent\data\tasks\task-mxd6klnk-5ae89f\result.json` |
| 案例规范 | `E:\AnimationLab\director-agent\cases\README.md` |
