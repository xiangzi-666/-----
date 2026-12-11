# Sprint 4 — 豆包 CLI 执行适配器与动态模型目录（交付说明）

分支：`task/sprint-04-doubao-cli`　工作树：`E:\抖音流水线\.worktrees\sprint-04-doubao-cli`
基线：`integ/sprint-03-mvp` @ `6fb8c2b`（已从 `origin/main` 取回 `PROJECT_VISION.md`，未覆盖 main 其他改动）
本机实测：豆包 CLI `2.39.2`（原生入口 `%LOCALAPPDATA%\doubao_cli\app\current\doubao.exe`），已登录，目录 18 个模型。

## 一句话结论

豆包 CLI 现在是一个**真实可用的模型来源**：模型目录完全来自 `doubao model list --json`，执行通过宿主桥接以「固定可执行文件 + argv 数组」调用 `-p`，业务侧（复核角色）已跑通真实链路；**倍率与积分余额 CLI 没有提供任何查询接口，界面与台账一律显示“未知”，没有推算、没有编造**。

## 交付内容

| 模块 | 文件 | 作用 |
| --- | --- | --- |
| CLI 发现与调用 | `studio/doubao/cliClient.mjs` | 定位原生 CLI、版本/登录状态、`model list --json`、超时杀进程树、官方错误码归类 |
| 目录归一化 | `studio/doubao/catalog.mjs` | 稳定模型 ID（`doubao-cli:<cli-id>`）、未知字段标 null、指纹与差异、脱敏样本 |
| 宿主桥接 | `studio/doubao/bridge.mjs` | 仅回环 8793 的固定接口：status / catalog / models / run / chat-completions / cancel；令牌鉴权、并发排队、独立工作目录 |
| Studio 客户端 | `studio/doubao/client.mjs` | 容器 → 宿主桥接的 HTTP 客户端，错误码 → 中文原因 |
| 模型语义适配器 | `studio/execution/adapters/doubaoCli.mjs` | 统一执行层适配器：messages → prompt、强度透传、tools 前置拒绝、JSON 形状校验、usage 保持 unknown |
| 智能体语义适配器 | `studio/execution/adapters/doubaoCliAgent.mjs` | 有副作用任务：限目录、回收产物、事件序列（与模型语义严格分开登记） |
| 模型管理接入 | `studio/models.mjs` | `doubao-cli` 协议、连接/刷新/状态接口、目录同步（下架只标记）、Base URL 与密钥托管 |
| 工作台界面 | `studio/public/js/views/models.js` | 豆包 CLI 供应来源卡片、目录搜索/系列筛选/排序、倍率与积分“未知”、禁改地址与密钥 |
| 运行时注册 | `stack/ports.json` | 新增 `doubao-bridge` 宿主服务（8793），up/down 顺序与端口表一致 |
| 启停脚本 | `studio/doubao/start-bridge.ps1`、`stop-bridge.ps1` | 不依赖 stack 也能单独拉起/停止桥接 |
| 单测 | `studio/test/doubao-cli.test.mjs` | 6 个用例，含“第二个模型独立路由”“下架只标记不删除” |
| 校验脚本 | `docs/sprint-04-doubao-cli/verify/*.mjs` | 真实链路校验、UI 截图 |

## 关键设计决定（含与任务书的偏差）

1. **倍率不可得，不做假**：CLI 的 `model list --json` 只返回 `id / name / is_default / efforts / default_effort`；`--help` 里没有余额、倍率、用量接口。因此 `multiplier`、`credits`、上下文长度、最大输出全部 `null` 并标注 `not_exposed_by_cli`，界面显示“未知（CLI 未提供）”。任务书要求“从真实接口读取倍率”，当前 CLI 版本无法满足——这是**能力缺口，不是实现遗漏**。
2. **容器不执行宿主 CLI**：Studio 跑在 Docker 里，桥接在本机回环 8793，容器通过 `DOUBAO_BRIDGE_URL=http://host.docker.internal:8793` 访问；令牌只放在 `.studio-runtime/doubao.key`（0600），由 studio 启动时密封进供应商记录，UI 不允许手工改地址或清密钥。
3. **不把 CLI 当无副作用文本模型**：`-p` 本质是智能体。模型语义适配器固定 `--permission-mode ask_risky` + 每次独立临时工作目录；带 `tools` 的请求在**执行前**直接失败（`DOUBAO_CLI_TOOLS_UNSUPPORTED`），不静默丢参数。
4. **导演角色不硬塞**：导演链路需要 OpenAI `tool_calls`，CLI 不提供，所以豆包模型绑到导演角色会被能力门槛拦下并给出原因；**复核（reviewer）只需要 text**，是当前唯一真实跑通的业务角色（导演任务的复核阶段同样走这条 HTTP 契约）。
5. **同步不删记录**：目录里消失的模型标记 `available=false` + `unavailableSince`，绑定保留；执行时返回 409 `MODEL_UNAVAILABLE`，要求人工重新选择，绝不自动换模型。

## 已验证（真实调用）

- 真实链路：`reviewer` → `豆包 2.1 Lite (seed-lite-7b)` → `--effort low` → 返回严格 JSON 复核结论（`verdict=revise, score=62`），耗时 8.25 s。
- 台账核对：`requestedModel=seed-lite-7b`、`effort=low`、`permissionMode=ask_risky`、`toolCalls=0`、`confirmedModel=null`。
- 目录同步：18 个模型，指纹 `e1464674e23c7d84fe9e9a7c`。
- 单测：`node --test` 56/56 通过（含既有执行层、可观测性、状态机用例）。

证据目录：`docs/sprint-04-doubao-cli/evidence/`（截图、脱敏目录、脱敏台账、测试输出、校验 JSON）。

## 本轮没有做（明确不做，不假装完成）

- 没有重启或改动正式运行时（`E:\抖音流水线\.studio-runtime`、8787 studio、17861 导演服务、`.studio-runtime/doubao.key` 均未创建/修改）。
- 没有把豆包模型用于导演主创作阶段（能力不满足 tools 协议）。
- 没有把 `doubao-bridge` 合入正式启动表；只在分支的 `stack/ports.json` 注册，合入后才生效。
- 没有做流式输出、图片/视频输入、原生 `response_format`（CLI 未声明，适配器明确拒绝而不是降级猜测）。
