# Sprint 4.2 最终验收报告

- 完成时间：2026-12-11（Asia/Shanghai）
- 执行环境：Windows 本机（机械革命极光 Pro 2023 / 32GB），正式工作台 `http://127.0.0.1:8787`
- 本轮结论：**代码版本统一、豆包 CLI 模型可真实承担导演任务、工作台可用、既有动画生产链保持正常**

---

## 1. 分支核查（实测，不按名字判断）

`git fetch --prune` + `git merge-base` / `rev-list --count develop..origin/<b>` 实测，GitHub 远端共 **31 个分支**。

Sprint 主线是严格祖先链，本轮不重复合并：

```
integ/sprint-01-foundation (642b30f)
  → integ/sprint-02-production (bc7622c)
  → integ/sprint-03-mvp (6fb8c2b)
  → task/sprint-04-doubao-cli (495f5f1)
  → task/sprint-04-mcp-director (831ab7c)   ← 本轮集成基线
```

### 1.1 本轮合入 develop 的独有成果

| 分支 | SHA | 内容 | 处理 |
| --- | --- | --- | --- |
| origin/main | e413a17 | `PROJECT_VISION.md` + owner intent | `--no-ff` 合入（带入 main 独有文档） |
| docs/memgov-20261211 | aa902a3 | 内存/显存治理报告 + 只读采集工具 | `--no-ff` 合入（纯文档+只读脚本） |
| ai6/douyin-cli | f0c4af7 | 抖音官方 CLI 接入验收证据、runtime/bin 登记 | `--no-ff` 合入（+44 文件 / +2043 行，零删除，已核对无冲突） |

### 1.2 未合并的分支及原因（保留，不删远端）

| 分支 | SHA | 独有提交 | 不合并原因 |
| --- | --- | --- | --- |
| ai2/model-agent | 8017edd | 4 | 旧模型探测快照文档，已被 sprint-02/03 与本轮 MCP 能力实测取代 |
| ai1/frontend-design | 6e0e429 | 2 | 早期界面设计草案（png/md），旧原型 |
| task/mem-governance-20261211 | 93e40bb | 2 | MEM-P1/P2 运行时资源租约（`stack/resmgr.mjs` 等 6 文件 1681 行），属**未本轮验证的系统优化**，按要求不擅自应用 |
| ai5/qa-evidence | 32e4cc6 | 1 | 历史 QA 证据文档，已被后续验收文档覆盖 |
| qa/independent-acceptance-20261208 | 4c647e8 | 1 | 上一轮独立验收证据 |
| ai4/runtime-env | e18a5e0 | 1 | 622 个旧渲染证据二进制，体量大且被新证据替代 |

以下本地分支不在远端列表，同样只做标记不改动：`task/sprint-02-audio`(9002bc8，已由 8fe2e6a 并入主线)、`task/sprint-02-review-rework`(a954265，旧导出 mp4 证据)、`backup/main-worktree-20261210`(e23139e)。

归档标记（annotated tag，**不删除任何分支**）：`archive/ai1-frontend-design`、`archive/ai2-model-agent`、`archive/ai4-runtime-env`、`archive/ai5-qa-evidence`、`archive/task-mem-governance-20261211`、`archive/task-sprint-02-audio`、`archive/task-sprint-02-review-rework`、`archive/backup-main-worktree-20261210`、`archive/sprint-4.1-tip`。

### 1.3 "当前正式运行版本"的核查结论

部署前主工作树停在游离 HEAD `aa902a3`（docs 分支，基于 sprint-02）并带大量未提交修改。实测：`git diff origin/integ/sprint-03-mvp -- studio renderer.mjs` 无 tracked 差异，未跟踪条目中"仅本地存在"的文件数为 **0**（同名文件批量 hash 比对出现的差异均由 CRLF/LF 造成）。→ 该工作树内容等价于 sprint-03，**无独有成果丢失风险**，可以安全切换。

---

## 2. 最终版本状态

| 仓库 | 分支 | 提交 SHA | 备注 |
| --- | --- | --- | --- |
| 主仓库 `E:\抖音流水线` | **main** | `7442900` → 最终 `sprint-4.2-release` 标签指向的 tip | 已推 origin |
| 主仓库 | **develop** | `97d16f9` | 已推 origin（统一集成基线） |
| external: director-agent | fix/d02-dir03-eng02 | `6c3a026`（本轮 MCP 实现 `d3bd998`→`8a19ef7`→`2bf0adc`→`6c3a026`） | **无 git remote**，本地提交 + bundle |
| external: dsl-compiler | integ/sprint-02-production | `d097ddc` | 无 remote |
| external: contracts | integ/sprint-02-production | `5e73b9b` | 契约版本 2.0.0 |
| external: assets | task/sprint-01-pixel-assets | `ef5421e` | 无 remote |
| external: review-runtime | main | `a24540f` | 无 remote |
| external: director-agent-t1-3 | task/T1-3-observability | `e880c84` | 不参与本轮运行 |

- 可恢复 bundle：`E:\豆包工作区\sprint-4.2-evidence\bundles\*.bundle`（含主仓库 84.9MB）
- 标签：`sprint-4.2-release`（最终部署 tip）、`sprint-4.2-stable`（首轮合并点 7442900）、`rollback/pre-sprint-4.2`（=831ab7cd）、`archive/*`
- 未使用 `git push --force`，未重写历史，未删除任何远端分支

---

## 3. 豆包 MCP 导演：真实执行证据

链路（已定稿，不再做可行性研究）：

```
Director Agent → 豆包 ACP(stdio) → Python stdio MCP 适配层 → 既有 Node ToolGateway（复用原工具实现）
```

关键实现（全部为新增文件，未重写既有执行器）：

| 文件 | 作用 |
| --- | --- |
| `director-agent/src/core/executors/mcpExecutor.ts` | 策略 B 执行器：spawn `doubao acp serve --model … --effort … --permission-mode default -C <runDir>`，session/new 注册本任务 MCP 服务，收集 session/update、工具事件、方案 JSON，走既有 planNormalize/planContract，DSL 存在时自动触发一次真实 Godot 预演 |
| `src/core/mcpProbe.ts` + `POST /v1/mcp/probe` | 一次真实会话换四项结论（mcpClient / mcpTools / mcpToolCall / text），全部来自服务侧观测计数 |
| `src/core/mcpBridge.ts` | 任务级一次性令牌 + 任务目录文件信箱 IPC（15ms 轮询），服务侧二次白名单校验 + 调用预算 |
| `tools/mcp-bridge-server.py` | 只做 MCP/JSON-RPC：initialize、`server/discover` 回 -32601 触发 rmcp 回退、ping、tools/list、tools/call、错误与超时；stdout 只写协议帧 |
| `src/core/mcpRuntime.ts` | CLI 定位、MCP 服务声明、权限裁决、工具事件归一 |

两个实测卡点（已固化，勿重试）：① Python 侧必须绕开系统代理，否则 `[SSL] unknown error`；② CLI helper 子进程**没有 winsock**（`WinError 10106`），回环 TCP 不可用，故工具桥改用文件信箱 IPC。CLI 只给 initialize 约 440–450ms 窗口，Python 冷启动需 <200ms。

### 3.1 能力探测（真实会话）

- 模型：`person-deepseek-v4-1-flash-261017`（DeepSeek V4.1 Flash），**推理强度 low**
- 结果：`ok=true`，耗时 8.2s，`mcpClient/mcpTools/mcpToolCall/text` 四项全部为 true
- 来源可核：工具返回真实引擎能力（canvas 320×180 / fps 30 / groundY 139，来自 `engine-capabilities.json`，schema `engine-capabilities/2`）
- 探针会话目录：`director-agent\data\probes\probe-c4394f20`（另有 `probe-a022af78` 为修复前 500 的那次、`probe-35ccebb0` 为界面点击未取回结果的那次）
- 能力记录只写进**该模型**，不复制给目录中其它 17 个模型

### 3.2 真实导演任务（一次真实模型任务，未用 mock/预写方案）

- 任务：`task-mxiyfjhs-de4e31`，`mode=mcp`，工作台「导演」页发起
- 用量：**模型调用 1 次、工具调用 13 次、耗时 154s、input 4161 / output 631 tokens**；预算上限 maxModelCalls 24 / maxToolCalls 40
- 模型自主完成的工具序列（节选）：`get_engine_capabilities` → `asset_search` → `asset_query` → `build_dsl` → `godot_preview` → `read_preview` → `write_artifact`
- 权限拦截（真实发生）：模型尝试 **Bash** 与另一次原生能力调用，被权限裁决拒绝（事件 `mcp.permission_denied`，任务 warnings 记 "有 2 次工具调用被权限策略拒绝"）
- 产出：方案《雨夜站台》1 场景 / 5 镜头；可编译 DSL `valid=true`、405 帧；**真实 Godot 预演 405 帧**，hash `f5a59f3c…`，目录 `.studio-runtime/renders/317463cd-…/attempt-1796991782973/run-a/frames`
- AI 复核：`needs_revision`（scorer = 本机 qwen3-4b-instruct，62 分），issue 集中在"缺女性角色/花束/车辆资产、无天气与灯光明暗、镜头语法受限" —— 属真实内容缺口，未被系统掩盖
- 诊断日志：任务工作目录 `acp-events.json`(48KB)、`execution/record.json`(42KB) 保留原始协议帧

### 3.3 从导演方案到成片

- 方案入库：`POST /api/plans/from-director` → 创作版本 v7（plan `d30e10a2-6792-41d2-b3cd-12ec80ac693c`，项目"站台信号灯·最终验收短剧本"）
- 人工确认：工作台「确认方案」→ `status=approved`，设为本项目激活版本
- 提交制作：job `20d0d34d-6609-46d2-94b4-7d8f624273ab`，**七个阶段（导演/独立复核/编译/渲染/配音/合成/质检）全部 succeeded**
- 成片：`.studio-runtime/video/videos/20d0d34d-….mp4`，308,730 字节，sha256 `11f75f82…`，h264+aac，**时长 13.5s**
- 音频：`.studio-runtime/video/audio/20d0d34d-…-mix.wav`，2,592,078 字节
- 字幕：`.studio-runtime/video/subtitles/20d0d34d-….srt` 为 0 字节 —— 该导演方案 dialogue 为 0 句，**无台词即无字幕**（非链路故障）；同一批次的 v5 人工结构化任务界面显示"字幕 2 句 / 音轨 2 路"，字幕链路可用
- 界面播放：`/api/jobs/<id>/files/final.mp4` 可播放，阶段条 100%，业务状态 `待审片`

---

## 4. 工作台接入（复用现有界面，未重构）

用户实际操作路径已全部走通：

项目 → 模型与 Agent 管理（连接豆包 CLI → 同步目录 18 个模型）→ 选择模型与推理强度 → **MCP 能力检测** → 绑定导演 → 导演页发起任务 → 看事件流/工具调用 → 看方案与预演 → 方案入库 → 人工确认 → 提交制作。

- 绑定结果：`ready=true`，`activeStrategy=mcp-agent`，`effort=low`，模型 DeepSeek V4.1 Flash；`bindingStatus` 改为**策略优先**，CLI 模型不再因缺原生 tools 被误判不可用
- 导演任务页显示：模型来源、实际请求模型、推理强度、执行策略、阶段、工具调用摘要、复核问题、预演帧数、方案、取消入口；原始协议日志只落在任务目录，不进主界面
- 未接入业务链路的角色（编剧/资产生成/视频评审/优化）继续明确显示 `configured_not_wired`

### 4.1 本轮修复的阻断缺陷（都是在真实操作里暴露的）

| # | 缺陷 | 影响 | 处理 |
| --- | --- | --- | --- |
| 1 | `studio/public/js/views/director.js` 括号不配对 + 重复导入 | **整个工作台白屏**（只剩导航） | 修复 + 新增 `test/public-syntax.test.mjs` 用 V8 ESM 解析器做前端语法门禁 |
| 2 | `mergeMcpProbeItems` 对 `probeItemsOf()`（返回 Map）直接 `.filter()` | MCP 能力检测 500，模型无法绑定 | 修复 + 3 条单测（无历史探测/保留非 MCP 条目/失败不伪造 supported） |
| 3 | 工作台未代理 `GET /api/director/tasks/:id`、`events`、`result`、`cancel` | 发起任务后页面 404 | 统一走 `directorApi` 透传，不补造状态 |
| 4 | 导演页按 `result.plan` 取，实际是 `result.result.plan` | 方案/预演/复核全空 | 按 `{task,result}` 解包 |
| 5 | 容器内豆包桥接地址默认 `127.0.0.1:8793` | 容器里恒不可达 | compose 增 `DOUBAO_BRIDGE_URL=host.docker.internal:8793`，令牌仍只从 `/runtime/doubao.key` 读 |
| 6 | `POST /v1/tasks` 模式白名单缺 `mcp` | 真实任务被 400 拒绝 | 补 `mcp` |
| 7 | 导演任务返回体带 `modelConfig.apiKey` | 凭据回传浏览器 | 工作台统一脱敏（`apiKey=null` + `apiKeyRedacted`） |
| 8 | 入库时把导演服务 `productionId` 写成 studio 方案字段 | 一致性检查持续告警"历史字段混用" | 置空，只保留 `directorTaskId` 关联 |
| 9 | 导演页刷新后任务消失 | 无法回看已完成方案 | 新增 `GET /api/director/tasks` 列表并回填最近 8 条 |
| 10 | `stack/ports.json` 的 director 指向 `AnimationLab\production\director-agent`（sprint-02 旧副本，无 MCP） | 用 stack.ps1 启停会拉起旧服务 | 改为 `E:\AnimationLab\director-agent`，`up --only director` 验证通过 |

---

## 5. 权限与运行控制

- 保留 `--permission-mode default`，逐次审批；**没有**无条件 `allow_once`
- 只放行"本任务 MCP 服务 + 执行器白名单"内的工具；服务侧再做一次白名单与调用预算校验（不只依赖客户端）
- 实测拒绝项：原生 Bash、其它非本任务 MCP 工具（2 次），事件流留痕
- 预算：maxModelCalls 24 / maxToolCalls 40 / 预演 1 次（自动）/ maxWallClock 1800s；豆包导演并发默认 1
- 积分说明：CLI 不返回 token 与积分明细，系统**不推算单价、不伪造余额**；本轮以"会话次数/工具次数/预演次数"计量

### 5.1 真实付费调用统计（诚实口径）

| 内容 | 次数 | 结果 |
| --- | --- | --- |
| MCP 能力探测会话 | 3 | 1 次成功（8.2s，四项全通过）／1 次服务端 500（修复前 Map 缺陷）／1 次界面点击未取回响应体 |
| 真实导演任务 | 1 | 成功，1 次模型调用 + 13 次工具调用 |
| 合计真实会话 | **4** | 全部有目录或日志留痕；v5/v7 制作任务不调用模型（`directorModel:'none'`），不消耗积分 |

---

## 6. 回归测试

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 工作台（含新增 2 个测试文件） | `node --experimental-vm-modules --test <21 个测试文件>` | **143 通过 / 0 失败** |
| Director Agent | `node --test dist/test/*.test.js` | **47 通过 / 0 失败**（含 6 条权限策略用例） |
| 前端模块语法 | `test/public-syntax.test.mjs`（V8 ESM 解析 public/js 全量） | 通过（本轮新增门禁） |

历史上已通过的 e2e（`state.e2e`、`observability.e2e`、`last-letter.e2e`、`sprint3-rework-e2e`）本轮未重跑；本轮改为**真实业务验收**覆盖同等链路（真模型→真 DSL→真预演→真制作→真成片），并在第 3.3 节给出实际产物哈希。

---

## 7. 正式部署与健康检查

- 部署形态：studio 以容器运行，`./studio:/app:ro` 为 bind mount，因此部署 = 主工作树切到 main + 重启容器（无需重建镜像）
- 主工作树：分支 **main**，HEAD 与 `origin/main` 一致；`.studio-runtime`、`data`、`studio/.env`（真实密钥，未跟踪）全部保留
- 容器：`douyin-studio-studio-1` healthy，`/api/health` 五项（asset / video / render / portrait / tts）**全部 ready**
- 宿主服务（同一套 stack.ps1 定义内）：`director`(17861, healthz ok, PID 18744)、`doubao-bridge`(8793, 桥接可达, PID 19540)、`studio-renderer`(18767)、`review-runner`(8791)、`ops`(8788)、`model`(18080)
- `stack.ps1 up --only director` 输出"结论：全部必需项通过"
- 部署前备份：`E:\豆包工作区\sprint-4.2-backup-20261211-200916\`（studio.sqlite 及 wal/shm、settings.key、director.key、worker.key、ops.token、asset-index.json、director.config.json、main 仓库全量 bundle 90MB）

### 7.1 回滚方式

```powershell
# 1) 代码回滚到 Sprint 4.2 之前
cd E:\抖音流水线
git checkout -f rollback/pre-sprint-4.2      # = 831ab7cd
# 2) 恢复数据（容器停掉后覆盖）
docker stop douyin-studio-studio-1
Copy-Item E:\豆包工作区\sprint-4.2-backup-20261211-200916\runtime\studio.sqlite* E:\抖音流水线\.studio-runtime\ -Force
# 3) 重启
docker start douyin-studio-studio-1
pwsh -File stack.ps1 up --only director
```

---

## 8. 尚未完成 / 用户仍需操作

1. **常驻进程**：豆包桥接（8793）与导演服务（17861）是宿主进程，重启电脑后需执行 `pwsh -File stack.ps1 up`（两者已在 `stack/ports.json` 内，`up` 会一并拉起）。
2. **CLI 登录态**：由 `doubao` CLI 自行维护，登录过期需用户在终端执行一次 `doubao` 登录；系统不读取、不保存账号凭据。
3. **积分**：真实调用按账号积分计费，界面不展示余额（CLI 无该接口）。倍率仍为"未知"，如需精确倍率请在模型页手工填写（人工值不会被目录同步覆盖）。
4. **AI 复核模型**：当前 reviewer 仍绑定本机 qwen3-4b（探测已过期），复核意见质量一般；建议在模型页为其重新探测或用豆包 CLI 模型替换。
5. **导演方案的资产缺口**：本轮方案被 AI 复核判为 needs_revision（缺女性角色/花束/车辆/天气灯光资产），这是**内容侧缺口**而非链路故障；补齐资产后重跑即可提高评分。
6. **未做**：Codex 适配、Antigravity 适配、抖音自动发布、视频拆解自动学习、`task/mem-governance-20261211` 的运行时资源租约 —— 均在本轮范围之外或未验证。

---

## 9. 验收结论分级

| 项目 | 判定 | 依据 |
| --- | --- | --- |
| 分支整合与 develop 基线 | **真实通过** | 31 个远端分支逐一实测独有提交；合入 3 个、按原因保留 6 类 |
| 模型目录同步与选择 | **真实通过** | CLI 2.39.2，18 个模型入目录，DeepSeek V4.1 Flash 可选并设为导演 |
| MCP 能力检测 | **真实通过** | 真实会话 8.2s，四项能力服务侧取证 |
| 模型绑定（策略/强度） | **真实通过** | `ready=true`、`mcp-agent`、`effort=low`，界面可改可存 |
| 真实导演任务（工具自主调用） | **真实通过** | 1 次模型调用 / 13 次工具调用 / 真实预演 405 帧 |
| 权限边界 | **真实通过** | 2 次原生能力调用被拒并留痕 |
| 方案入库 → 人工确认 → 制作 → 成片 | **真实通过** | 7 阶段全成功，13.5s 成片 + 音轨 + 技术门禁 |
| 字幕 | **受控验证通过** | 导演方案 0 台词→SRT 空；同批 v5 任务产出 2 句字幕 |
| 浏览器界面验收 | **真实通过（脚本驱动真实 Chrome 点击）** | 界面截图 01–22 存 `E:\豆包工作区\sprint-4.2-evidence\ui\`；本轮环境无 GUI 接管工具，故用 Playwright 驱动本机 Chrome 完成真实点击与截图，未使用 mock 接口 |
| develop/main 推送 | **真实通过** | origin/main `7442900`、origin/develop `00d5623`（后续 report/stack 修复提交在最终 tip） |
| 外部仓库推送 | **不适用** | 6 个外部仓库均无 git remote，按约定保留本地提交 + bundle，未虚构推送成功 |
| 历史 e2e 重跑 | **未验证** | 本轮未重跑 sprint-3 e2e 脚本，以真实业务验收替代 |

证据目录：`E:\豆包工作区\sprint-4.2-evidence\ui\`（界面截图、事件/结果 JSON、任务号）、`...\bundles\`（各仓库 bundle）、`E:\AnimationLab\director-agent\data\tasks\task-mxiyfjhs-de4e31\`（acp 事件与执行记录）。
