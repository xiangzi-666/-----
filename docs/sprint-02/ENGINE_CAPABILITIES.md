# Sprint-2 统一引擎能力契约

> 权威文件：`engine-capabilities.json`（schema `engine-capabilities/2`，字段同时兼容导演框架 `engine-capabilities/0`）
> 部署副本：`E:/AnimationLab/engine/engine-capabilities.json`（导演服务启动时读取）
> 生成日期：2026-12-10

## 1. 为什么改

Sprint-1 的两份清单不一致：

- 引擎 `engine-capabilities.json`（v1）声称 `camera.close_up.zoom=[2,3,4]`，但全片与探针的 IR 只出现 `zoom=1/2`；导演方报告 `zoom=3` 有 103 帧逐像素不一致。
- 导演 `engine-capabilities.draft.json`（v0 draft）把大量字段标成未确认，导致运行期 `CAPABILITY_UNCONFIRMED` 警告与保守降级。
- `E:/AnimationLab/engine/engine-capabilities.json` 根本不存在，导演只能走 baseline。
- Studio 运行副本 `E:/抖音流水线/.studio-runtime/asset-index.json` 还是 19 件旧索引，新资产全被判 `descriptor_only`。

Sprint-2 的做法：**以可复现证据为准，降级过度声明，补上缺失的权威文件，并统一两个消费方**。

## 2. 状态口径

| 状态 | 含义 |
| --- | --- |
| `verified` | 有真实 Godot 渲染 + 逐像素重建/双跑 SHA256 identical 证据 |
| `limited` | 可表达，但有明确限制（必须有条件使用） |
| `unverified` | 引擎可能支持，但本轮没有证据；不得当成已授权能力 |
| `unsupported` | 当前不可用，禁止写进剧本 |

## 3. 关键裁决

| 能力 | v1 旧口径 | v2 权威口径 | 依据 |
| --- | --- | --- | --- |
| `camera.close_up` | zoom `[2,3,4]` verified | zoom `[1,2]` verified，`[3,4]` unverified | 全片/探针只出现 1/2；zoom=3 有 103 帧不一致报告 |
| `canvas` 放大 | `[2,3,4,6]` | 只验证 `×6` 到 1920×1080 | 本轮 450/450、270/270 都是 ×6；2/3/4 未做像素验收 |
| `characterActions` | 未列 | `[]`（空=以资产描述符为权威） | 避免把未交付动作误放行；动作合法性由 descriptor.actions 决定 |
| `walkSpeedPxPerFrame` | 未确认 | `1` | 450 帧正片逐帧脚点误差 0 |
| `propStateFields` | `["signal"]` | `["signal","state"]` | 引擎 IR 已有 `state.state`；本轮信件 `idle→in_hand` 43px 可见变化 |
| `prop.hand-mount-static` | 无 | `limited` | 本轮新增：静态抬手高度，`mount=hand`，0..48px；不做挂接 |
| `prop.interact-event` | 只列 `pilot_scout.press_stand` | 增加 `postman_eli.deliver` | 院落版接触误差 0.542px；修表铺 0.0px |
| `actorFacingSetState` | false | false（保持） | 无证据支持，禁止写 |
| `headless-render` | 无 | unsupported | 必须窗口渲染，headless 崩溃 |

## 4. 导演侧兼容字段

导演 `capabilities.ts` 只读以下顶层字段：`canvas`、`walkSpeedPxPerFrame`、`eventTypes`、`cameraActions`、`interactionKinds`、`characterActions`、`actorStateFields`、`propStateFields`、`actorFacingSetState`、`unsupported`、`draftFields`。

v2 文件全部保留，并且：

- `status: "confirmed"` → 不再报 `CAPABILITY_UNCONFIRMED`（除资产自身缺动作，如 grandma_mira 无 walk）。
- `draftFields: []` → 不再对已确认字段发 draft 警告。
- `unsupported` 增加 `headless-render`、`prop-handheld-attachment`、`canvas-other-resolution` 等显式禁项。

## 5. 资产目录

- catalog 28 件；`production_usable=12`（character 3 / prop 4 / scene 3 / effect 1 / expression 1）。
- 九件 Sprint-1 新资产（postman_eli、grandma_mira、letter_env、signpost_wood、wood_crate、sparkle_ring、surprise_pop、courtyard_day、room_warm）已登记 catalog 并重建索引。
- 已知不一致：交付目录是 `v1`，文件哈希等于资产服务 registry 的 `v2` bundle（`422e06b8dad7`）。本轮只记录、未改资产本体；替换资产时必须重新跑 `sync-delivered-catalog.mjs --apply`。

## 6. 验证入口

- 证据：`evidence/sprint-02/last-letter-final/`（450/450 帧一致，接触误差 0.542px，信件 43px 状态变化）、`evidence/sprint-02/rainy-watchshop-final/`（330/330 帧一致，接触误差 0.0px，旋钮 200px 状态变化）。
- 历史证据：`last-letter-v1/`、`rainy-watchshop-v1/`。
- 复跑：`Invoke-IRRender.ps1 -IrPath <ir.json> -RunRoot <dir>`（双跑 + 逐像素 + manifest 校验）。
- 能力文件改动后：同步到 `E:/AnimationLab/engine/engine-capabilities.json`，重启导演服务；否则导演仍读旧文件。
