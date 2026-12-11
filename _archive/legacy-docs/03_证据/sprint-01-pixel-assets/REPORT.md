# Sprint 01 — 可复用像素资产库扩充与标准化 · 交付报告

- 任务分支：`task/sprint-01-pixel-assets`（本 worktree：`.worktrees/sprint-01-assets`）
- 基线：`f02b9807deef5796e175c07e20f3164089588ff3`
- 外部仓库：`E:\AnimationLab\assets`（独立同名分支，本地提交，未配置推送远端）
- 完成时间：2026-12-10
- 共同测试剧本：《最后一封信》室外院落段，540 帧 / 18 秒 @30fps

## 0. 结论（先看这 5 条）

1. **本轮新增 9 件可复用资产**（2 角色 / 2 场景 / 3 道具 / 1 表情 / 1 特效），全部有真实文件、全部经 `register → approve → export → import` 安装进 Godot 工程，全部带 `asset-descriptor/1` 描述符（契约 schema 0 错，未改公共契约）。
2. **《最后一封信》室外段已在 Godot 4.7.2 真实渲染**：540 帧双跑逐帧 SHA256 一致（确定性），像素级验收 PASS——脚底 trace 误差 0.0、接触帧（f310）手套实测 (223.95,123.02) vs 目标 (224,123)、信件 `idle→in_hand→read` 状态变化逐像素确认、render-manifest/1 双跑校验通过。
3. **资产可复用性成立**：两个角色、两个场景、三个道具均不绑定剧本语义（邮差/等待者/院子/居室/信/箱/路牌），描述符与导演方案解耦，检索走 Asset Service `/assets/index`（本轮后 registry 19 → 28）。
4. **全部资产为项目自绘原创**：pixelstudio 逐像素绘制（build_script 通道，非模板、非 AI 出图、非第三方素材），许可信息写入每份描述符 provenance.notes。
5. **未做越界改动**：不重写 Asset Service、不改导演核心、不改公共契约、不删现有资产；`expression/effect` 两类经 prop 构建通道生产后按 `expression/…`、`effect/…` ID 登记（构建通道限制已在描述符 notes 中登记），引擎对这两类的实例化播放尚未接入（IR 契约已允许，播放接入进 Backlog，**不宣称已可用**）。

## 1. 存量盘点（进入本轮前的资产现状）

| 类别 | 现状 | 判定 |
|---|---|---|
| 角色 | `character/pilot_scout@1`（I1 试点，32x32，idle/walk/press_stand） | 已能被引擎使用 |
| 道具 | `prop/button_l@1`（I1 试点） | 已能被引擎使用 |
| 场景 | `scene/platform_dusk@1`（I1 试点，320x180） | 已能被引擎使用 |
| 动画帧 | `projects/godot-asset-lab/assets/delivered` 180 个文件（含 knight/dlvdup 等遗留） | 存在但未正确登记（16 件 `pending_descriptor`，I1 盘点结论原样保留，本轮不动） |
| 描述符 | `E:\AnimationLab\assets\descriptors` 仅 3 份试点 | 缺口 9 → 12（本轮补齐 9 份新增，遗留 16 件维持原状） |
| 检索 | Asset Service `GET /assets/index`（registry asset-registry/1） | 可用，本轮验证 19 → 28 |
| 表情/特效 | 描述符契约支持 `expression/effect` kind，但服务 build 端点仅开放 character/scene/prop | 缺失 → 本轮补齐资产本体；引擎播放接入 Backlog |
| 许可 | 试点 3 件为自绘原创 | 明确；本轮 9 件同标准 |

**优先修复而非重复制作**：本轮未动任何存量资产与遗留 16 件，全部新增走既有 I1 流水线（build_script → 服务 → 交付 → 描述符 → 引擎验证）。

## 2. 新增资产清单（9 件）

| 资产 ID | 类型 | 名称 | 规格 | 动作/状态 | bundle |
|---|---|---|---|---|---|
| `character/postman_eli@1` | 角色 | 邮差伊莱 | 32x32，锚点 (16,31)，30fps | idle 32f / walk 24f / deliver 22f（contact_frame=10，持信） | 422e06b8dad7 |
| `character/grandma_mira@1` | 角色 | 米拉奶奶 | 32x32，锚点 (16,31)，30fps | idle 32f / wait 32f（眺望）/ react 20f（惊喜） | b019fdc639c5 |
| `scene/courtyard_day@1` | 场景 | 院落白天（室外） | 320x180（16:9），ground_y=139 | 4 obstacles，walk_bounds 8..288 | 1b9c8f7a4102 |
| `scene/room_warm@1` | 场景 | 温暖居室（室内） | 320x180（16:9），ground_y=139 | 2 obstacles，walk_bounds 46..266 | c740c20bbac3 |
| `prop/letter_env@1` | 道具 | 信件 | 14x10，base_center (7,8) | states: idle/in_hand/read（tint） | ab60460fbc07 |
| `prop/wood_crate@1` | 道具 | 木箱 | 22x18，base_center (11,16) | states: idle/loaded；solid | a63a9f28d360 |
| `prop/signpost_wood@1` | 道具 | 木质路牌 | 24x30，base_center (12,28) | states: idle；solid，可镜像 | 56f511d3e9f4 |
| `expression/surprise_pop@1` | 表情 | 惊讶气泡 | 12x16，base_center (6,15) | loop 16f（2 姿势浮动） | 243d5a08fc46 |
| `effect/sparkle_ring@1` | 特效 | 信件微光 | 18x18，center (9,9) | loop 16f（4 姿势闪烁） | 05aeb4fb95fd |

### 2.1 质量规格统一性（实测数据支撑）

- **统一角色比例**：两角色同为 32x32 画布、身高约 29px、头高约 9px、脚底锚点行 31；与 I1 试点 pilot_scout 同规格。
- **统一像素密度**：全部 `pixels_per_unit=1`，交付母版 1x，预览用整数倍放大（@8x/@2x），最近邻缩放由引擎 `TEXTURE_FILTER_NEAREST` 保证。
- **清晰边缘 / 无半透明**：服务端 `/assets/validate` 逐文件校验 `binary_alpha=true`（alpha 二值）、无半透明杂边。
- **透明背景正确**：全部 PNG RGBA、背景 alpha=0。
- **动画帧尺寸一致**：实测每张 sheet 全部帧 == 画布尺寸（测量工具 `measure_sprint01.py`，`asset_evidence/sprint_measure.json`）。
- **锚点稳定**：两角色全部 30 帧动作实测最低不透明行 == 31 == 锚点行（首轮构建发现邮差靴底差 1px，重建修复后复测通过；测量记录在 `sprint_measure.json`）。
- **动作时长为 30fps 整数帧**：`sum(frame_durations_frames) == frames` 逐条成立。
- **风格统一**：9 件共享同一低饱和调色板族与深轮廓色 `#141225`，无风格拼接。

## 3. 《最后一封信》共同剧本验证（引擎真实验证）

- spec：`builds/the-last-letter.spec.json` → `build_ir.py` 三重校验 PASS（schema + 官方语义 + 附加几何检查）→ IR：`builds/the-last-letter-540f.json`。
- 剧情：米拉奶奶在院中眺望等待 → 邮差从左侧入场（真实位移 30→214）→ 弯腰递信（f310 接触）→ 信件 idle→in_hand→read → 奶奶惊喜反应 → 广角收尾。
- 渲染：Godot 4.7.2 headless Movie Maker，320x180@30fps，540 帧。
- 验收（`engine_evidence/verify.json` + `ir-render-summary-*.json`）：
  - 双跑 540/540 帧逐帧 SHA256 一致（determinism=identical）；
  - 脚底 trace 误差 max 0.0（角色沿 ground_y=139 行走）；
  - 接触帧 f310：手套像素实测 (223.95, 123.02) vs 目标 (224,123)，err=0.051；
  - 道具状态变化：f310 idle→in_hand（100px 变化）、f330 in_hand→read（288px 变化）；
  - render-manifest/1 两 run 均通过正式契约校验；
  - 关键帧拼版 `engine_evidence/contact_sheet.png`（10 帧全程）+ 接触特写 8x `contact_closeup_f310.png`。
- 镜头切换：fixed → follow → close_up → fixed 四段 cue 全部按 IR 求值，无黑屏/空洞。

室内场景（room_warm）已通过：服务端校验、实测地面行/无透明区、描述符一致性检查、`@2x` 预览人工目检；其室内剧本拍摄属后续 Sprint（本轮验收项为"可加载"，见 §4 第 7 条）。

## 4. 真实验收清单（11 条逐条对照）

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 所有新资产具有真实文件 | ✅ 9 件，delivered 共 76 文件 | `projects/godot-asset-lab/assets/delivered/{character,scene,prop,expression,effect}/…/v1` |
| 2 | 资源引用可解析 | ✅ 描述符 clip 路径全部存在；IR `_descriptor_for` sha256 校验通过 | 一致性检查（canvas/clip/帧数/时长/锚点全过） |
| 3 | Asset Service 可以检索 | ✅ `GET /assets/index` count 19→28，9 件全部 approved | `asset_evidence/asset-index-sprint01.json` |
| 4 | 描述与实际内容一致 | ✅ schema 0 错 + 尺寸/帧数/锚点实测一致 | `asset_evidence/sprint_measure.json` |
| 5 | 两个角色能被独立加载 | ✅ mailer / mira 独立 asset_ref 独立实例 | IR `assets[]` + 渲染 f0 帧 |
| 6 | 动作能够真实播放 | ✅ idle/walk/deliver/wait/react 全部在引擎逐帧播放 | trace + contact_sheet（f60/f180 walk，f309-318 deliver，f310-330 react/wait） |
| 7 | 室内、室外场景可加载 | ✅ courtyard_day 引擎渲染 540 帧；room_warm 同规格安装+校验+实测 | verify.json + qc 预览 |
| 8 | 道具能够被实际放置 | ✅ 信（箱顶）/木箱/路牌三个实例按 IR 坐标放置，遮挡 z 序正确 | contact_sheet f296/f310 |
| 9 | 替换资产不需要修改导演核心代码 | ✅ 全程只新增资产文件与描述符，未改导演/引擎代码；selection→IR 全部数据驱动 | 本轮 git diff（外部仓库仅新增描述符） |
| 10 | 来源和许可证明确 | ✅ 自绘原创 + provenance.notes 声明，非第三方素材 | 9 份描述符 provenance |
| 11 | 至少一份真实引擎预览/加载证据 | ✅ 540 帧 PNG 序列 + 双跑比对 + manifest + trace + 关键帧 | `engine_evidence/` |

## 5. 与引擎能力对齐说明（如实声明）

- 引擎已验证能力（本轮依赖）：单图场景 + backdrop、地面活动线、z_index 遮挡、侧视角色镜像转面（facing.mirror）、30fps 整数帧动作、道具 set_state（tint/offset 视觉）、四段相机 cue。
- **转面（turn）未做成独立动画**：引擎已验证的转面机制是 `facing.mirror`，本轮两角色均声明 `mirror=true` 并按此验证；不声明不存在的 turn 动画。
- **expression/effect 引擎播放未接入**：IR 契约 `assets[].kind` 已允许 expression/effect，但 `ir_runtime` 仅实例化 character/prop/scene。本轮这两类提供真实文件 + 合规描述符 + GIF 预览 + 服务端校验，**不宣称引擎内播放已可用**；接入属 Backlog。
- **多图层场景**：引擎 stage 实际为单图 + z 排序，本轮场景前/中/后景在同一张 320x180 内纵深布局，未虚构"图层文件"。

## 6. 代码与工具（可复现入口）

| 文件 | 作用 |
|---|---|
| `builds/build_postman_eli.py` 等 9 个 | 逐像素绘制源码（服务端执行的 build_script，随 bundle 存档） |
| `builds/sprint_deliver.py` | submit → register → approve → export 一条龙（asset-service HTTP） |
| `builds/measure_sprint01.py` | 只读交付 PNG/JSON 的独立测量（锚点行/帧一致性/地面行/alpha） |
| `builds/import_bundles.sh` | outbox bundle → Godot 工程 delivered 安装器 |
| `builds/the-last-letter.spec.json` | 剧本 spec（IR 作者工具输入） |
| `builds/the-last-letter-540f.json` | 构建产物 IR（production-ir/1） |

运行环境：asset-service 容器（127.0.0.1:8101，pixelstudio 引擎）、`E:\AnimationLab\.venv-contracts`（build_ir / 验收）、Godot 4.7.2。全程本地工具链，无 Codex、无付费 API、无本地大模型推理。

## 7. Backlog（本轮不做，后续排队）

1. 表情/特效在 ir_runtime 的实例化播放（kind=expression/effect 的节点行为）。
2. 遗留 16 件未登记资产的描述符迁移（维持 I1 盘点原状）。
3. 《最后一封信》室内段与跨场景镜头切换。
4. 角色增加 turn 独立动画帧（若导演侧确认镜像转面不够用）。
5. 场景多图层拆分（前/中/后景独立 PNG + 引擎图层支持）。
6. 资产库规模化（更多角色/场景变体），待首部作品完整链路跑通后按需扩充。

## 8. 提交与推送

- 主仓：`task/sprint-01-pixel-assets` 分支（本 worktree），含代码 + 证据 + 本报告。
- 外部 assets 仓库：`task/sprint-01-pixel-assets` 分支，9 份新描述符提交（本地提交，未配置远端，不上传私有资源）。
