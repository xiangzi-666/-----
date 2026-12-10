# 测试与验收结果

运行环境：Windows，Node `C:\Program Files\nodejs\node.exe` v24.16.0（系统默认 node v20 无 `node:sqlite`，未使用）；Python 3.13.13；PowerShell 5.1。

## 1. 本轮新增模型管理测试

命令：

```powershell
Set-Location 'E:\抖音流水线\.worktrees\T1-4'
& 'C:\Program Files\nodejs\node.exe' --test --test-reporter=spec studio/model-management.test.mjs studio/model-management.e2e.test.mjs
```

结果：**12 项通过，0 失败**（11 项单元/集成 + 1 项端到端）。覆盖：

- 供应商：本地无密钥、重复配置 409、编辑保留旧密钥、停用、软归档、密钥不出现在响应；
- 连接检测：成功、401、超时、非法 JSON、连接拒绝，状态持久化；
- 端点拼接：`/v1`、`/chat/completions`、`/models` 不重复；
- 目录同步：OpenAI `data[]`、llama `models[]`、空列表、非法结构、重复同步不重复创建、同名跨供应商独立、未知上下文不伪造；
- 能力：text/tools/toolResult/structured 协议/vision 红蓝/图片不支持/429/超时/stale；
- 绑定：三角色隔离、不存在、角色不匹配、能力不足、停用模型、停用供应商、无绑定明确报错、覆盖不存在不回退；
- 参数与快照：白名单、reasoningEffort 未声明不发送、快照不含密钥；
- 迁移：dry-run、首次 apply、二次幂等、settings 保留、已有绑定不覆盖；
- 端到端：两供应商三角色、实际请求路径/模型/参数、旧任务不漂移、新任务新配置、`retry latest` 历史留痕。

原始输出：`test-results/model-tests.log`。

## 2. Node 全量回归

```powershell
& 'C:\Program Files\nodejs\node.exe' --test --test-reporter=spec studio/*.test.mjs
```

结果：**81 项通过，0 失败**，耗时约 11.1s。包含既有安全区、资源元数据、音频、合成、方案生产、模型能力等测试，以及本轮 12 项。

原始输出：`test-results/full-node-tests.log`。

## 3. Python 回归

```powershell
Set-Location 'E:\抖音流水线\.worktrees\T1-4\studio'
python test_portrait_geometry.py
```

结果：**6 项通过（OK）**。Python unittest 将进度写到 stderr，PowerShell 会显示为红色，但退出码 0。

原始输出：`test-results/python-tests.txt`。

## 4. 任务卡/严格文档

```powershell
& 'C:\Program Files\nodejs\node.exe' docs/architecture-recovery/verify/validate-tasks.mjs --strict-docs
```

结果：`任务 26 / 门禁 2 / 共享文件 45 / 握手 1 / 豁免 2（基线 e9e8000）`，**通过（0 error）**。

原始输出：`test-results/strict-docs.txt`。

## 5. n8n 工作流导出完整性

```powershell
& 'C:\Program Files\nodejs\node.exe' 06_n8n调度/verify/verify-workflow-export.mjs
```

结果：`PASS`，导出 19 个，期望 19，`findings=[]`，`failures=[]`。

原始输出：`test-results/n8n-export.json`。

## 6. T1-2 状态一致性

隔离 smoke `GET /api/state/consistency`：`ok=true`，`conflicts=0`；`ops-readable` 为 warn（测试 runtime 没有 ops.sqlite，非本轮代码问题）。

原始输出：`test-results/state-consistency.json`。

## 7. 真实能力探测

隔离 smoke + 本地 llama.cpp `qwen3-4b-instruct`，`real-probe.json`：

- 6 supported：text/tools/toolResult/structuredOutput(json_schema)/jsonPrompt/streaming；
- 2 unsupported：imageInput/videoInput（HTTP 500 not supported）；
- 2 unknown：image/multimodal；
- 0 error；`readyForRole=true`。

## 8. 浏览器验收

`tools/ui-acceptance.mjs`（Chrome CDP，无 Playwright/Puppeteer）：

- 新增供应商 → 测试连接（连接正常 · 1 个模型）→ 同步目录（新增 1）→ 探测全部能力（实测支持）→ 改角色为 reviewer → 保存 → 绑定 reviewer → 保存 → 刷新 → 绑定仍为 `ui-model`；
- `ui-acceptance.json`：`ok=true`，`consoleErrors=[]`；
- 截图 `screenshots/01-provider-added.png` 至 `06-refreshed.png`。

## 9. 历史任务兼容（生产库副本，不写生产）

复制生产 `studio.sqlite` + final videos 到 `E:\t1-4-history\runtime`，用新代码在 8898 启动：

- `/api/jobs` 返回 22 个历史任务，`models.director` 在 22/22 中可见（含 `providerModelName`、`configSnapshotId`）；
- 任务详情不包含 `sealed:`/`apiKey`；
- `migration-report` 仍显示 2 个任务缺 reviewer 快照（历史事实，不回填）。
- 该副本的 `/api/state/consistency` 仍报告 74 条历史数据问题：2 个已批准任务不可发布、2 个取消任务仍有部分阶段、14 个任务无 projectId、22 个历史阶段无 attempt、13 个任务缺评审、5 个任务无 ops 关联、方案 DSL/版本树历史问题等。这些是生产历史数据条件，**不是本轮引入的模型绑定冲突**。隔离 smoke 空库的 consistency 为 `ok=true, conflicts=0`，见第 6 节。

原始输出：`test-results/history-jobs.json`。

## 10. 未执行

- 生产 8787 重启/生产库迁移/生产任务创建；
- 真实 n8n 端到端投递（只验证导出完整性 + 直接回调 stage）；
- Godot 渲染、视频服务、成片合成（本轮 e2e 只到 review）。
