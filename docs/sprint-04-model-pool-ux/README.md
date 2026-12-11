# Sprint 4.3 · 模型管理与业务模型选择体验优化

> 分支：`feat/sprint-4.3-model-pool-ux`（基于 `develop`）
> 日期：2026-12-11
> 范围：只改模型管理与相关配置交互；导演执行器、审片流程、数据库表结构均未重构。

## 1. 四层配置结构

| 层 | 存什么 | 谁维护 | 在哪改 |
| --- | --- | --- | --- |
| 供应商 | 地址、密钥/登录态、协议、连接状态 | 管理员 | 供应商管理 |
| 全局模型池 | 供应商同步进来的真实模型（名称、能力声明、探测结论、推理档位） | 同步产生，人工只能改显示名/参数 | 模型目录 |
| 角色默认配置 | 角色 → 模型引用 + 推理强度 + 预算 | 管理员 | 角色配置 |
| 任务级覆盖 | 本次任务的模型/推理强度 | 使用者 | 导演、创作工作区（AI 规划） |

- **模型不属于角色**：`models.role` 保留为兼容字段，不再参与绑定校验；同一模型可同时被多个角色引用，不复制模型记录。
- 角色只保存「引用 + 参数」，模型池是唯一事实来源；目录刷新后所有选择器立即看到新模型。
- 没有新增第二套模型数据库：仍使用 `providers / models / agent_bindings / usage_log`。

## 2. 交互流程

```
模型与系统设置
├─ 供应商管理   连接豆包 CLI / 新增兼容端点 → 测试连接 → 同步模型目录
├─ 模型目录     搜索 · 供应商筛选 · 状态筛选 · 检测能力 · 模型设置（高级项折叠）
├─ 角色配置     选模型（统一选择器）→ 选推理强度 → 保存 → 待验证则一键检测
├─ 调用统计     调用次数 / token / 费用（未知就显示未知）
└─ 高级设置     执行适配器 · 旧配置迁移 · 豆包桥接细节 · 能力矩阵明细
```

### 2.1 供应商管理
- 一屏只放连接信息：名称、协议、地址、密钥尾号、连接状态、模型数。
- 连接豆包 CLI 一次自动同步 18 个模型；「刷新模型目录」只重拉目录，不删除模型、不动绑定。
- 密钥只显示尾号，接口只回 `keyLast4` 与 `configured`；浏览器拿不到明文。

### 2.2 模型目录（全局模型池）
- 每行显示：显示名、供应商、真实模型 ID、可用状态、能力提示、被哪些角色引用、推理档位。
- 搜索 / 供应商 / 状态三个筛选在前端即时过滤，不触发整页刷新。
- 「检测能力」按模型类型选择最小成本路径（见 2.4）；「模型设置」折叠在行内，主界面不再铺参数表。

### 2.3 角色配置
- 统一模型选择器：搜索、按供应商分组、可用状态、能力提示、推理强度随模型动态出现。
- 保存后局部刷新卡片与顶部统计，不 `location.reload()`。
- 未验证模型允许保存为**待验证**：卡片显示「待验证」+ 缺口原因 + 「一键检测」；执行门禁仍在后端，未验证不会被当成可执行。
- 未接通执行链路的角色明确标注「执行链路未接通」，配置可存但不会显示为可执行。
- 推理强度只列模型真实声明的档位（豆包目录 `efforts`）；未声明就显示「该模型不提供推理强度」，不会把 effort 发出去。

### 2.4 能力检测与积分
| 场景 | 行为 | 真实调用 |
| --- | --- | --- |
| 豆包 CLI + 导演（MCP 策略） | 一次 ACP 会话，按模型声明的 `efforts` 传档位 | 1 次会话 |
| 豆包 CLI + 其他角色 | 只发 1 次最短文本请求 | 1 次请求 |
| OpenAI 兼容 / 本地 llama.cpp | 按该角色必需能力探测（`scope: role` + `agentKey`） | 按项数，不跑无关能力 |

- 不批量探测、不在后台静默探测：只有点「检测能力 / 一键检测」才发起真实调用，按钮文案与结果提示都写明「按账号积分计费」。
- 检测通过后 `bindingStatus` 立即变可用，不需要重新选择或再次保存。

### 2.5 业务页面的任务级覆盖
- 导演页：默认「跟随全局默认（模型 · 档位）」，可临时指定模型与推理强度；「恢复全局默认」一键还原。
- 创作工作区 AI 规划：同一组件，只有 `planningMode=ai` 且显式选择模型时才下发覆盖。
- 页面「实际执行参数」来自 `GET /api/model-config/preview`，与后端 `resolveAgentConfig` 同一套逻辑：
  - 例：`实际执行：DeepSeek V4.1 Flash · 豆包 CLI（账号积分） · 策略 MCP Agent 执行 · 推理强度 低 · MCP 会话：推理强度按会话参数下发`
  - 未验证模型会直接显示「待验证 + 缺口」，提交时被 409 挡下并给出明确原因。
- 临时覆盖只影响本次任务：角色绑定不变，历史任务快照不变；任务卡展示「执行模型 · 推理强度 · 快照 ID」。

## 3. 后端改动

| 文件 | 改动 |
| --- | --- |
| `studio/modelCapability.mjs` | `capabilityMatrix(model, provider, { role })` 支持按调用方角色计算；`role: null` 为模型池视角；新增 `effortLevelsOf()` |
| `studio/models.mjs` | 新增 `GET /api/model-pool`、`POST /api/model-pool/sync`、`GET /api/model-config/preview`；绑定允许保存为待验证；移除角色不匹配阻断；任务级覆盖支持 `{ modelId, reasoningEffort }`；快照记录 `reasoningEffort / effortSource` |
| `studio/server.mjs` | `modelApi` 透传查询串（预览接口需要 `agentKey/modelId/reasoningEffort`） |
| `studio/public/js/components/modelPicker.js` | 新增统一选择器组件 |
| `studio/public/js/views/models.js` | 四区 + 高级设置重写，局部刷新 |
| `studio/public/js/views/director.js` | 任务级选模 + 参数预览 + 任务卡展示执行模型/快照；修复未定义的 `refresh()` |
| `studio/public/js/views/workbench.js` | AI 规划复用选择器并下发覆盖 |
| `studio/public/js/ui.js` | 按钮异步失败统一转成可见提示，避免静默 unhandled rejection |

## 4. 验收（真实浏览器 + 真实接口）

| # | 验收项 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1 | 四个区块 + 高级设置，术语收敛 | 通过：5 个 tab，供应商 19 个模型、7 个角色各就各位 | `ui/01-providers.png`、`ui/02-pool.png`、`ui/03-roles.png` |
| 2 | 供应商：连接、测试、同步、启停/归档，例外面可读 | 通过：豆包「连接正常 · 18 个模型」；本地 llama.cpp 显示未检测；密钥只显示尾号 | `ui/01-providers.png` + `ui-stage1.json`（`leaksKey=false`） |
| 3 | 模型目录来自真实目录，可搜索/筛选，无「未接入」模型混入 | 通过：19 个模型，搜索 `Flash` 命中 4 个 | `ui/02-pool.png` + `ui-stage1.json`（`rows=19, filtered=4`） |
| 4 | 同一模型可绑多个角色，不复制模型记录 | 通过：复核与导演同时引用 DeepSeek V4.1 Flash；保存后「复核 已保存并可用」 | `ui/06-shared-model-two-roles.png` + 单测 `Sprint 4.3 任务级覆盖…` |
| 5 | 推理强度随模型动态出现 | 通过：Flash 显示 低/中/高/很高/最大；`qwen3-4b-instruct` 显示「该模型不提供推理强度」且不显示下拉 | `ui/05-picker-selected.png`、`ui/07-effort-unsupported.png`、`ui-stage2.json` |
| 6 | 未验证可存为待验证；一键检测成本可控、不静默 | 通过：GLM 5.4 保存为「待验证」并列出缺口；点「一键检测」只发 1 次文本请求，约 5.5s 后自动变「可用」，无需重新保存 | `ui/09-saved-pending.png`、`ui/10-after-verify.png`、`ui-stage2.json` |
| 7 | 业务页面复用选择器；临时覆盖只影响当前任务 | 通过：导演默认「跟随全局默认（DeepSeek V4.1 Flash · 最大）」，临时改为「Flash · 低」后真实任务以 `params.effort=low` 执行；绑定仍是「最大」 | `ui/13/14/16/19`、`ui-stage3.json`、`ui-stage4.json` |
| 8 | 页面参数与实际执行一致 | 通过：预览快照 `b991c0bc…` 与任务 `modelConfig.configSnapshotId`、任务卡快照一致；任务已完成（模型调用 1 次、工具 14 次、耗时 131s、6053 tokens） | `logs/ui-stage4.json`、`ui/19-director-task-finished.png` |
| 9 | 历史任务保留原始快照 | 通过：Sprint 4.2 任务仍显示原快照 `53ceb604`，新任务为 `b991c0bc`，互不影响 | `ui/17-director-task-card.png`、`ui/19-…png` |
| 10 | 保存后局部刷新、不整页重载；未接通项不伪装可用 | 通过：`noFullReload=true`；5 个未接通角色均显示「执行链路未接通」，适配器中 Codex/Antigravity/通用 CLI 显示「未安装/不可用」 | `ui-stage2.json`、`ui/12-advanced.png` |

补充证据：
- 未验证模型提交导演任务被 409 拦截：`ui/15-director-blocked.png`（`MODEL_CAPABILITY_UNVERIFIED`，未产生调用）。
- 模型目录刷新后选择器同步：两处业务页面与模型页都读 `GET /api/model-pool`，刷新后 `models=19` 一致（`ui/18-workbench-picker.png`）。
- 回归：`node --test studio/*.test.mjs` → 112 通过 / 0 失败。

## 5. 已知边界

1. **导演服务侧快照**：任务返回的 `modelSnapshot` 由导演服务冻结，其 `params` 已包含 `effort`；Studio 自己的 `freezeModelSnapshot` 额外写入 `reasoningEffort / effortSource` 并有单测，两处语义一致但字段名不同。
2. **未接通角色**：编剧、资产、配音、视频评审等只是配置位就绪，执行链路仍是「未接通」；本轮不做执行器接线。
3. **调用统计**：台账里存在 `calls=0` 的历史行（工具/事件记账），页面按真实值展示，不合并、不补造 token；未知 token/费用保持「未知」。
4. **积分余额/倍率**：豆包 CLI 未提供倍率与余额查询，界面不做推算，统一显示「未知」。
