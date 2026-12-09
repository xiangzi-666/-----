# T1-5 / P1-5 浏览器走查证据

- 任务：T1-5 工作台产品设计与可交互原型
- 分支：`task/T1-5-workbench-ux`
- 工作树：`E:\抖音流水线\.worktrees\T1-5`
- 统一基点：`81f76b83a89a24cc7ffc84591ee1083f369f8c3b`（见 worktree 根 `base-sha.txt`）
- 证据时间：2026-12-09 22:52 +08:00
- 环境：Windows / Chrome 158.0.8127.108 / Node v24.16.0 / 1200×900 headless Chrome
- 原型入口：`http://127.0.0.1:8795/`（零依赖 `serve.mjs`）

## 1. 证据边界

**只读/原型，不碰生产数据。**

- 对现有 `http://127.0.0.1:8787` 只做页面打开、文本读取和截图；没有提交表单、没有触发生产、没有改数据库。
- 原型不调用生产 API、不登录真实账号、不写生产库；数据只存在浏览器 `localStorage`。
- 没有修改 `studio/**`、`compose.yaml`、`stack.ps1`、`stack/**`、director-agent、公共契约、生产数据库、架构任务计划。
- 现有 8787 的 `/api/health` 在本次会话中只读记录：asset / video / portrait / tts 为 ready，render 为 unreachable。该状态与原型验收无关，也不能被解释为生产链路已通过。

## 2. 现有 8787 工作台的只读走查

页面文本记录：`existing-walkthrough-pages.json`。

| 截图 | 页面 | 观察到的体验差距 |
|---|---|---|
| `screenshots/existing-01-projects.png` | 项目管理 | 白色后台风；大标题与表单占据首屏；项目卡片把“剧本/方案/成片/任务”全部平铺；用户先看到管理数据，不是作品 |
| `screenshots/existing-02-director.png` | 导演工作台 | 9:16 播放器被 DSL、帧数、机位、来源 agent 技术卡片包围；分镜描述含 x 坐标、帧数；侧栏同时有 W2 表单与直连导演，技术入口抢创作注意力 |
| `screenshots/existing-03-review.png` | 审片工作台 | 左侧任务列表大量“未关联项目”；生产任务与项目上下文断裂；审片以任务 ID 为主，难以确认“我在审哪部片” |
| `screenshots/existing-04-runs.png` | 任务中心 | 状态筛选 + 项目下拉 + 任务列表；失败/中断、任务详情与作品版本割裂；缺少项目/版本/镜头/任务四层定位 |

这些差距是重新设计工作台的直接依据；原型没有复制它们。

## 3. 原型五条流程的证据

驱动脚本：`tools/run-flows.mjs`（零依赖 CDP）。清理 localStorage 后实际点击，输出 `flow-run.json`。

最终运行结果：

- 30 个截图步骤；
- `errors: []`；
- 覆盖 A 新建、B 导演、C 镜头返工与对比、D 生产/审片/发布、E 部分完成/任务托盘/取消/恢复/失败/重试；
- 无浏览器控制台运行时异常。

### 流程 A：新建作品与剧本

| 步骤 | 操作 | 截图 |
|---|---|---|
| A-1 | 打开“新建作品”侧栏，输入《雾港来信（走查）》，保持 18 秒 / 9:16 / 风格方向 | `flow-a-01-new-work.png` |
| A-2 | 建立剧本工作区；查看四类台词、字幕策略、4 必出 / 0 可选 / 1 不出、AI 编剧建议 | `flow-a-02-script.png` |

### 流程 B：AI 导演

| 步骤 | 操作 | 截图 |
|---|---|---|
| B-1 | 提交导演；等待态：九阶段、10%、四张 9:16 骨架分镜、可离开提示 | `flow-b-01-director-running.png` |
| B-2 | 导演完成；分镜板 4 镜、可执行性自检、角色/场景/资产、风险 | `flow-b-02-director-ready.png` |
| B-3 | 确认方案，版本进入“方案已确认” | `flow-b-03-plan-confirmed.png` |

### 流程 C：预演与镜头级返工

| 步骤 | 操作 | 截图 |
|---|---|---|
| C-1 | 创作台选中镜头 03，播放头跳到镜头起点；镜头属性、台词、事件可见 | `flow-c-01-select-shot.png` |
| C-2 | 输入自然语言返工意见；范围预览：目标镜头、时长变化、提前入画、后续镜头偏移 | `flow-c-02-scope-preview.png` |
| C-3 | 提交返工；六阶段运行，父版本保留 | `flow-c-03-rework-running.png` |
| C-4 | 自动进入镜头级对比；修改前/后，子版本 3.2 秒，总时长约 16.7–16.8 秒 | `flow-c-04-compare.png` |
| C-5 | 保留子版本；父版本摘要保留、检查器回到导演笔记 | `flow-c-05-accepted.png` |

### 流程 D：正式生产与人工审片

| 步骤 | 操作 | 截图 |
|---|---|---|
| D-1 | 打开生产确认；说明本轮影响、仍可返回预演 | `flow-d-01-production-confirm.png` |
| D-2 | 正式生产运行；七阶段、进度、取消 | `flow-d-02-production-running.png` |
| D-3 | 完成：技术通过 / 艺术未执行 / 待你确认；504 帧、16.8 秒、技术指标 | `flow-d-03-production-ready.png` |
| D-4 | 审片页；技术/艺术/人工三态；时间轴 | `flow-d-04-review.png` |
| D-4b | 点击时间轴定位到 00:09.2，播放器画面与时间码同步 | `flow-d-04b-at-timepoint.png` |
| D-5 | 在 00:09.2 添加“艺术 / 建议”意见；右侧出现时间点意见 | `flow-d-05-review-comment.png` |
| D-6 | 人工通过并要求发布；版本变为已通过 | `flow-d-06-approved.png` |
| D-7 | 发布确认：发布检查、人工确认、抖音 CLI 设计预留、未接入 | `flow-d-07-release.png` |

### 流程 E：空态、部分完成、取消、恢复、失败、重试

| 步骤 | 操作 | 截图 |
|---|---|---|
| E-0 | 打开《纸鸢》导演页：只有剧本、无预置方案；解释原因与“提交 AI 导演/打开剧本” | `flow-e-00-empty.png` |
| E-1 | 切《拾光者的房间》：部分完成，画面 408 帧已有、配音失败；只重跑配音 | `flow-e-01-partial.png` |
| E-2 | 打开任务托盘：跨项目进行中 / 3 项待处理 / 最近完成 | `flow-e-02-task-drawer.png` |
| E-3 | 部分完成任务详情：已保留画面、失败阶段、下一步 | `flow-e-03-partial-detail.png` |
| E-4 | 重跑配音运行中，五阶段 | `flow-e-04-voice-running.png` |
| E-5 | 取消配音任务：断点与保留产物说明、从断点继续 | `flow-e-05-cancelled.png` |
| E-6 | 从断点继续 | `flow-e-06-resumed.png` |
| E-7 | 恢复完成；成片可审 | `flow-e-07-recovered.png` |
| E-8 | 镜头 02 失败：缺少“接住”动作，影响仅目标镜头，父版本保留；三种下一步 | `flow-e-08-failed.png` |
| E-9 | “改为放在桌上重试”运行中 | `flow-e-09-retry-running.png` |
| E-10 | 重试完成，产物写入当前版本，版本树出现新版本 | `flow-e-10-retried.png` |

## 4. 状态矩阵证据

详见 `docs/design/05_状态矩阵.md`。截图对应：

| 状态 | 截图 |
|---|---|
| loading | `flow-b-01-director-running.png` |
| empty | `flow-e-00-empty.png` |
| error | `flow-e-08-failed.png` |
| partial | `flow-e-01-partial.png`、`flow-e-03-partial-detail.png` |
| long-running | `flow-b-01-director-running.png`、`flow-c-03-rework-running.png`、`flow-d-02-production-running.png` |
| cancelled | `flow-e-05-cancelled.png`、`flow-e-06-resumed.png` |

补充：`flow-b-01` 的骨架屏只用于真实等待；`flow-e-00` 为空态，不是加载失败；`flow-e-08` 的技术错误码在折叠的“技术详情”里，主文案是“缺少接住动作”。

## 5. 全局页面证据

由 `tools/capture-global.mjs` 在 1200×900 下截取：

| 截图 | 页面 | 设计状态 |
|---|---|---|
| `global-library.png` | 作品库 | 3 项目 + 新建卡片；3 待处理；多项目独立任务 |
| `global-assets.png` | 素材库 | 6 类资产、动作/层数/标签、缺口 |
| `global-schedule.png` | 计划与自动制作 | 定时策划、夜间自动制作、人工发布确认；预留 |
| `global-evolution.png` | 能力进化 | A/B 实验、人工批准、回滚；预留 |
| `global-models.png` | 模型与角色 | 编剧/导演/评审/配音；供应商与可用性；未真实绑定 |
| `global-diagnostics.png` | 运行诊断 | 服务可达性、四层失败定位；只读 |

另有 `proto-check.png`（首屏检查）、`check-rework.png`（返工单点验证）。

## 6. 复现方式

```powershell
cd "E:\抖音流水线\.worktrees\T1-5\prototypes\workbench-20261209"
node serve.mjs 8795
# 另一个终端
cd "E:\抖音流水线\.worktrees\T1-5\docs\architecture-recovery\evidence\2026-12-09-p1-5\tools"
node run-flows.mjs
```

注意：

- 运行脚本会清空原型 localStorage，再重放五条流程；不会碰 8787。
- `run-flows.mjs` 启动 Chrome headless，并自动关闭页面/进程；最长约 1 分钟。
- 如果 8795 未启动，先启动 `serve.mjs`。
- Chrome 路径在 `cdp.mjs` 中为 `C:\Program Files\Google\Chrome\Application\chrome.exe`，其他机器需调整。

## 7. 文件索引

| 文件 | 用途 |
|---|---|
| `flow-run.json` | 30 步截图路径、时间戳、0 异常 |
| `existing-walkthrough-pages.json` | 8787 四个页面的文本快照 |
| `task-validation.json` | `validate-tasks.mjs --json` 输出 |
| `screenshots/` | 现有工作台 4 张、五流程 30 张、全局 6 张、检查图 |
| `tools/cdp.mjs` | 零依赖 CDP 驱动 |
| `tools/run-flows.mjs` | 五流程走查 |
| `tools/capture-global.mjs` | 全局页截图 |
| `tools/capture-empty.mjs` | 空态截图（旧脚本，最终空态由 run-flows 重跑覆盖） |
| `tools/lint-modules.mjs` | ES module 语法检查（需 `NODE_OPTIONS=--experimental-vm-modules`） |
| `tools/sim-engine.mjs` | 无浏览器返工引擎单测 |

## 8. 未解决与限制

- 三方签字未完成；AI 走查不能代替产品/前端/导演签字。
- 原型没有真实 Godot 渲染、真实配音/音效、真实抖音 CLI、真实模型绑定、真实调度器。
- 现有多标签并发写为最后写入优先，未做服务端冲突合并。
- 现有 8787 的 render 服务当前 unreachable，未做任何修复；属于生产环境状态，不纳入本原型验收。
- 详细的未解决问题与接口依赖见 `docs/design/08_未来模块位置与接口依赖.md` 和 `open-issues.md`。
