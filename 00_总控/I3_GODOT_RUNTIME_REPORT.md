# I3 报告：production-ir/1 → Godot 2D 场景 → PNG 序列

- 报告时间：2026-12-07（Asia/Shanghai）
- 执行环境：Windows / Godot 4.7.2.stable.official.ed1daf0bf（gl_compatibility，窗口渲染）
- 正式工程：`E:\AnimationLab\projects\godot-asset-lab`
- 正式契约：`E:\AnimationLab\contracts`（只读，未改动）
- 证据包：`E:\抖音流水线\00_总控\I3_GODOT_RUNTIME_EVIDENCE\`

---

## 0. 结论

**I3 已实现并通过全部硬性验收。**

`production-ir/1` 现在可以被一个通用运行时直接消费：IR → 资产装配 → 整数帧时间轴 → 相机 → `frame%08d.png`。
角色与道具**全部是交付 PNG 的 Sprite2D 位图**，I3 运行时（`runtime\*.gd`）中 `draw_rect(` 出现 0 次
（旧固定镜头基线里 `actor.gd` / `world.gd` 的程序化方块**原样保留**作为回归用例，IR 路径完全不引用它们）；
更强的证据是，用"交付 PNG + descriptor 锚点 + trace 几何"在 Python 里**逐像素重建**每一帧，300 帧与 Godot 输出**完全 0 差异**。

三条测试 IR 全部 PASS：

| IR | 帧数 | 双跑一致性 | 接触帧 | 接触误差 | 脚底误差 | 空白帧 | 契约校验 |
|---|---|---|---|---|---|---|---|
| `pilot-scout-main-300f` | 300 | **300/300 identical** | 132 | **0.354 px** | **0** | 0 | PASS |
| `pilot-scout-alt-240f` | 240 | **240/240 identical** | 100 | **0.354 px** | **0** | 0 | PASS |
| `pilot-scout-mirror-90f` | 90 | **90/90 identical** | — | — | **0** | 0 | PASS |

旧固定镜头基线未被破坏：回归 `300/300 identical`，聚合哈希 `c191387f0313a8d2…` 与历史两份基线**逐字节相同**。

---

## 1. 验收逐条对账

第一条 300 帧动画（`pilot-scout-main-300f`）的 8 项必含要素：

| # | 要求 | 实测 | 结论 |
|---|---|---|---|
| 1 | 真实像素角色出现 | 32×32 交付位图，逐帧重建 0 差异 | ✅ |
| 2 | 播放 idle | 轨道 `action=idle` @0–45、160–300 | ✅ |
| 3 | 播放 walk 并移动 | walk @45–124，`motion.x` 130→179（49 px） | ✅ |
| 4 | 脚底与地面正确对齐 | 最低不透明行 = 139 = `ground_y`，误差 **0 px**（145 帧 1:1 校验） | ✅ |
| 5 | 播放 press_stand | press_stand @124–160（8 帧，时长 [2,3,3,2,4,4,4,4]） | ✅ |
| 6 | 全局第 132 帧手与按钮接触 | 接触帧 132，pose_key=3 / pose_tick=8，实测 [190.25,124.25] vs [190,124] → **0.354 px** | ✅ |
| 7 | 道具可见状态变化 | 131→132 按钮区 **800 px 变化**，最大通道差 **225**，tint `ffffff→c2cbe0`，dy `0→1` | ✅ |
| 8 | 回到 idle | @160 写回 `action=idle`，160–300 保持 | ✅ |

方法学要求：

| 要求 | 实测 |
|---|---|
| 脚底误差 0 | `max_trace_foot_error=0.0`；像素校验 139=139 |
| 第 132 帧接触 ≤1 px | **0.354 px** |
| 双跑 300/300 SHA256 一致 | 300/300，根哈希 `dcb33233…`（两跑相同） |
| 真实 render-manifest/1 | 6 份全部 `schema_errors=0 semantic_errors=0` |
| 关键帧截图 | 见 §9 与证据包 `keyframes\` |
| 无空白帧 | `blank_or_flat_frames=[]`，最少 45 种颜色 |
| 不通过 draw_rect 模拟角色 | I3 运行时 `runtime\*.gd` 中 `draw_rect(` 0 处；角色/道具全是交付 PNG；重建比对全等（旧基线脚本的 draw_rect 属回归用例，未改动） |
| 第二条不同位置/时机/朝向的 IR | `pilot-scout-alt-240f`（x=120/按钮 x=170/接触 100）；`pilot-scout-mirror-90f`（朝左镜像+反向行走） |

---

## 2. 架构

### 2.1 数据流

```
production-ir/1 (JSON)
   │  ir_model.gd      解析 + 结构校验 + 轨道索引 + 相机求值
   ▼
装配（每镜头一次）
   │  stage.gd         backdrop + 场景位图 + 障碍/边界
   │  sprite_actor.gd  角色（多动作 / 整数帧 / 脚底锚点 / 镜像 / 手部像素）
   │  sprite_prop.gd   道具（状态 / 交互点 / 烘焙着色）
   ▼
逐帧（f = 0..N-1）
   │  motion / action / facing / prop.state → 节点属性
   │  camera → 视口变换
   ▼
MovieWriter (--write-movie frame.png --fixed-fps 30) → frame%08d.png
   │  同时写 runtime_trace.jsonl（每帧几何+状态）
   ▼
离线验收：verify_frames.py（重建比对）、Invoke-IRRender.ps1（双跑+manifest）
```

### 2.2 新增文件（`E:\AnimationLab\projects\godot-asset-lab\runtime\`）

| 文件 | 行 | 职责 |
|---|---|---|
| `asset_loader.gd` | 99 | 读 descriptor/PNG；`Image.load_from_file` + `get_region` 切帧 → `ImageTexture`；统一 `TEXTURE_FILTER_NEAREST` |
| `ir_model.gd` | 298 | IR 解析、结构校验、track 按 subject/channel 建索引、`eval_keys`、`cue_at`、`eval_camera` |
| `sprite_actor.gd` | 179 | 角色：动作切换、整数帧时长、脚底锚点、`flip_h` 镜像、手部锚点（像素精确 + 契约规则双算） |
| `sprite_prop.gd` | 206 | 道具：状态机、交互点世界坐标、CPU 侧整数烘焙着色 + 下沉、z 序 |
| `stage.gd` | 52 | 背景色兜底 + 场景位图、`check_actor` 活动边界/障碍校验 |
| `ir_runtime.gd` | 376 | 装配、逐帧执行、相机、trace、`IR_RUNTIME_SUMMARY` |
| `main_ir.tscn` | 4 | IR 运行入口场景 |
| `state_visuals.json` | 18 | 道具状态"表现映射"（契约允许的 tint/offset），与美术资产解耦 |

### 2.3 工具（`E:\AnimationLab\tools\ir-runtime\`）

| 文件 | 行 | 职责 |
|---|---|---|
| `build_ir.py` | 412 | spec → IR；由 events 派生 tracks；内置 jsonschema + 官方 `sem_production_ir` + 附加校验 |
| `verify_frames.py` | 425 | 清单/空白帧、**逐像素重建比对**、脚底、接触、道具状态、draw_rect 扫描 |
| `validate_manifest.py` | 48 | `render-manifest-1.schema.json` + `sem_render_manifest` |
| `Invoke-IRRender.ps1` | 348 | 双跑渲染、帧清单+根哈希、像素验收、三层比对、生成并校验 manifest |
| `make_keyframes.py` / `make_press_compare.py` | 153 | 关键帧拼版 / 按压前后 8× 对照 |

### 2.4 三个关键取舍

**① 不走 Godot 导入系统。** 交付 PNG 目录没有 `.import`，`load("res://….png")` 直接失败。改用
`Image.load_from_file(ProjectSettings.globalize_path(path))` + `Image.get_region(rect)` 逐帧切片 + `ImageTexture.create_from_image`。
代价是失去导入缓存/压缩纹理，收益是**像素原样进 GPU、不受重采样影响**，这正是像素动画要的。

**② 道具着色放 CPU 做整数烘焙。** 最初用 `sprite.modulate` 做 pressed 着色，GPU 混合产生 ±1/255 的舍入偏差，
导致 132–299 共 168 帧重建比对失败（无法用任何整数规则复现）。改为 `Image.duplicate()` 后逐像素
`floori(float(v*t + 127)/255.0)` 生成同尺寸着色副本、`modulate` 保持 WHITE，300/300 立刻全等。
这是本次唯一一次推翻已实现方案。

**③ 帧号一律全局绝对帧。** tracks / events / camera cues 都用镜头内的绝对帧号（契约 `sem_production_ir` 要求
track key 落在 `[start_frame, end_frame]`）。`ir_model.gd` 内置一份兜底：若某镜头所有 key 都小于 `start_frame`，
按镜头相对帧平移并告警 `IR_FRAME_ORIGIN_SHIFTED`——不静默猜测。

---

## 3. 资产装配

### 3.1 锚点与坐标

全部按 descriptor 的 `origin.local` / `foot_anchor` 计算，**没有对任何角色写死偏移**：

- 角色 `origin.local = [16,31]`（32×32 画布），`position.y` 即 `ground_y=139`，`Sprite2D.offset = -origin`，
  于是精灵第 31 行（脚踏实地那一行）落在 y=139。
- 道具 `origin.local = [8,23]`（16×24），`position.y=139` 使底座落在同一地面线。
- 手部世界坐标 = `actor.position + (foot_anchor.x + cp.x, foot_anchor.y + cp.y)`，
  `contact_points["hand:press_stand"] = [11,-15]` → 角色站在 x=179 时手在 (190,124)。

### 3.2 整数帧时长

动作时长直接吃 descriptor 的 `clip.frame_durations_frames`，累计成 tick 边界后**用帧号查表**，不做浮点插值：

| 动作 | 帧数 | 每帧持续 | 累计 tick | 说明 |
|---|---|---|---|---|
| idle | 4 | 8,8,8,8 | 0,8,16,24,32 | loop |
| walk | 6 | 4,4,4,4,4,4 | 0,4,8,12,16,20,24 | loop |
| press_stand | 8 | 2,3,3,2,4,4,4,4 | 0,2,5,8,10,14,18,22,26 | 非 loop，`contact_frame=8` |

所以第 132 帧 = interact.start(124) + 8，t=8 正落在累计边界上，取 key=3（0 基，即第 4 张图）的起始帧。

### 3.3 镜像

`facing` 与 descriptor 的 `facing.default` 不一致且 `mirror=true` 时置 `flip_h`。
手部锚点同步镜像：`x' = -cp.x`，保证镜像后手仍落在同一世界点（IR-C 用同一套代码朝左走，未改一行运行时）。

### 3.4 接触点判定（双算）

`hand_local()` 给**像素精确**的手心（帧图像里手套色块的质心），`hand_local_contract()` 给**契约规则**的手心
（`foot_anchor + contact_points`）。两者都写进 trace；IR 校验用契约值，像素测量用实际值，
本次两者在接触帧上**完全一致**（dist=0.0），像素反算 0.354 px 的余量来自手套 3×3 色块的质心取整。

### 3.5 场景、障碍、活动边界

`stage.gd` 铺 `backdrop.color`（`#151433`）于一块 4096 边长的 ColorRect 上——只为相机平移/特写时不露舞台外空洞，
**不参与任何角色/道具绘制**；其上叠加 `platform_dusk` 位图。`check_actor()` 每帧按
`walk_bounds`（x 8–306）与 `obstacles`（crate / panel_box / lamp_post）校验，越界写入 `bound_violations`。
三条 IR 实测 `bound_violations=[]`、`camera_clamped_frames=[]`。

---

## 4. IR 执行

### 4.1 事件是唯一真相，轨道是事件的投影

`build_ir.py` 先写 events（`move` / `interact` / `set_state`），再由事件派生 tracks
（`motion.x`、`motion.y`、`action`、`facing`、`state.state` 的关键帧），两者不会漂移。
运行时**只读 tracks**，事件仅用于校验接触/同步。

`pilot-scout-main` 的 4 个事件：

| 事件 | 类型 | 主体 | 起 | 续 | 止 | 备注 |
|---|---|---|---|---|---|---|
| `walk-in` | move | scout | 45 | 79 | 124 | 130,139 → 179,139 |
| `press-button` | interact | scout | 124 | 36 | 160 | contact_frame=132，stand_x=179，point_world=(190,124) |
| `button-pressed` | set_state | button | 132 | 0 | 132 | state=pressed（与接触同帧，构成多对象并行） |
| `settle-idle` | set_state | scout | 160 | 0 | 160 | action=idle |

### 4.2 相机四模式

| 模式 | 语义 | 求值 |
|---|---|---|
| `fixed` | 固定机位 | `position` + `zoom` |
| `pan` | 平移 | `from → to` 按 `(f-start)/(duration-1)` 归一，末帧正好到达 `to` |
| `follow` | 跟随 | `target.position + offset`，逐帧重算 |
| `close_up` | 特写 | `position` + `zoom` |

未给 `clamp` 时默认把可见区夹进舞台（`x∈[160/z, 320-160/z]`，y 同理），避免平移到舞台外露白。

主 IR 的 5 段机位把四种模式全用上：

```
0–45    fixed  (160,90)  z1     全景交代
45–124  follow scout     z2     跟拍行走
124–160 close_up(190,124) z2    按压特写
160–200 pan    (190,124)→(160,90) z2   拉回
200–300 fixed  (160,90)  z1     收尾全景
```

### 4.3 位移与动作同步

`walk-in` 与 `walk` 动作同时起于 45、止于 124：位移线性、动作按整数 tick 循环，
`motion.x=130+49*(f-45)/(124-45)` 与 sprite 帧号各自独立求值，不靠"走一步挪一格"的对齐技巧。
契约要求 move 终止 key 的 interp 必须是 hold/step 而下一段 move 起点必须是 linear，同一帧无法兼具，
因此 builder 强制**两段 move 之间至少留 1 帧间隔**。

---

## 5. 三条测试 IR

| | A 主验收 | B 变体 | C 镜像 |
|---|---|---|---|
| IR | `ir\pilot-scout-main.json` | `ir\pilot-scout-alt.json` | `ir\pilot-scout-mirror.json` |
| 帧数 | 300 | 240 | 90 |
| 角色起点 | (130,139) 朝右 | (120,139) 朝右 | (215,139) **朝左** |
| 按钮位置 | (190,139) | **(170,139)** | (160,139) 不交互 |
| 站立点 stand_x | 179 | **159** | 走到 185（反向） |
| 接触帧 | 132 | **100** | — |
| idle/walk/press | 0/45/124/160 | 0/32/92/128 | 0/20/60 |
| 机位顺序 | fixed→follow→close→**pan**→fixed | **pan**→follow→close→fixed | fixed |
| IR sha256 | `96b54d5a9c4901a3…` | `e740494ce61a064b…` | `5b7f054f7fa022c0…` |
| 双跑根哈希 | `dcb332336f4a2e08…` | `cf2550cb3ce83ffe…` | `7acb4dab01e06fd6…` |
| 判定 | PASS 300/300 | PASS 240/240 | PASS 90/90 |

B 与 A 的**位置、时机、机位顺序全不同**；C 换朝向与行走方向。
三条 IR 全部由同一套 `build_ir.py` + 同一套运行时产出，运行时代码里**没有任何角色名/坐标/场景名的分支**——
这一点由 B、C 只需改 spec 即成立来证明。

编译器尚未交付，三条 IR 均按契约 `production-ir/1` 手工构造，并同时通过：
jsonschema（0 错）、官方 `sem_production_ir`（0 错）、附加语义校验（0 错，如 move 不首尾相接、interact 的 stand_x 与 point_world 一致性）。

---

## 6. 确定性与验证方法

### 6.1 逐像素重建：为什么它比"看起来对"强

`verify_frames.py` 不信任 Godot 的输出，而是**独立重建**每一帧：
只用「交付 PNG 字节 + descriptor 锚点 + trace 里的整数几何 + 相机参数」在 PIL 里合成，
再与 Godot 渲染的 `frame%08d.png` 逐像素比对。

这条链一旦有任何一环错——用了别的图、锚点偏 1 px、帧号错位、相机插值错——都会立刻炸成非零差异。
300 帧全 0 差异，等于**同时**证明了：资产是真位图、锚点精确、整数帧时长正确、相机求值正确、没有 draw_rect 冒充。

### 6.2 双跑

每份 IR 跑两次（run-a / run-b），各自生成帧清单与 SHA256 根哈希，逐帧比对：

| IR | identical | 根哈希（两跑相同） |
|---|---|---|
| main | 300 / 300 | `dcb332336f4a2e089669fe98e9bf1277492d75b1fedd774e7bac2686cf276845` |
| alt | 240 / 240 | `cf2550cb3ce83ffe6fc5376230c598d157e55cc619862862b82a8d8472b16e6e` |
| mirror | 90 / 90 | `7acb4dab01e06fd629300d8381eac5dae7e43fbcc95a9dc33c66849e2a2a62ef` |

### 6.3 manifest 用正式契约校验

**没有新建任何平行 manifest 协议。** 6 份 `render-manifest.json` 全部用
`contracts\render-manifest-1.schema.json` + `contracts\tools\validate_contracts.py::sem_render_manifest` 校验：

```
MANIFEST_VALIDATE PASS schema_errors=0 semantic_errors=0   ×6
```

manifest 内 `frames.files[]` 逐帧列 path/sha256，`frames_sha256_root` 为聚合根，
`determinism.runs/identical` 记录双跑结论，`ir.sha256` 绑定输入 IR。

### 6.4 旧固定镜头基线回归

旧方案（`main.tscn` + `timeline.gd`/`actor.gd`/`world.gd` + `shot.json`）原样保留，作为回归用例：

```
Invoke-RenderHarness.ps1 -RenderMode windowed -SkipHeadlessProbe -RunLabel i3-regression-final
→ RESULT: PASS — 300/300 frames identical across two runs
→ aggregate frames_sha256 = c191387f0313a8d221eb170cbab833b8512f4c447f9d53069196b2d550ca2d0b
```

这个聚合哈希与改动前的 `baseline-v1-20261207-205822`、`baseline-v2-20261207-210143` **完全相同**，
且 10 个受保护文件的 SHA256 与备份时记录的基线哈希逐一比对**全部 UNCHANGED**：

```
project.godot  main.tscn  timeline.gd  actor.gd  world.gd  shot.json
production-ir-1.schema.json  asset-descriptor-1.schema.json  render-manifest-1.schema.json  contract-registry.json
```

---

## 7. 已知缺口与限制（诚实清单）

**① `prop/button_l@1` 没有 pressed 第二套图。**
交付资产只有一张 16×24 静态 PNG。pressed 状态用契约允许的表现方式实现：同一张图 CPU 烘焙 tint `#c2cbe0`
（乘算变暗）+ 下沉 1 px，声明在 `runtime\state_visuals.json`，**未新增任何美术帧，也未伪造"第二套图已生成"**。
实测该状态改变在像素上可见（按钮框内 800 px 变化，最大通道差 225）。
若后续美术交付真正的 pressed 帧，需要 descriptor 为 `states[]` 给出各自 clip 并扩展 `sprite_prop.gd` 的取图逻辑；
当前实现只支持"单图集 + tint/offset 表达"，这条扩展路径**本次未实现、也未验证**，如实记录为待办。

**② 官方 `sem_production_ir` 的 interact 校验不支持朝左角色。**
它用未镜像的 `stand_x + contact_points[0]` 去比 `point_world`，朝左时会差约 23 px 而误报。
这是校验器的缺口，**契约不得修改**，因此 IR-C 只做朝左镜像 + 反向行走（不接 interact），
朝左按压留给编译器侧或校验器后续修复。运行时本身是支持镜像接触的（`hand_local` 已按 `flip_h` 取反）。

**③ 全程窗口渲染。** 本机 headless 已实测崩溃，按要求不再重复消耗资源验证已知失败模式。
渲染命令固定带 `--position 6000,6000` 把窗口移出可视区，`--fixed-fps 30 --disable-vsync --quit-after N` 保证帧数确定。

**④ MovieWriter 会额外写 `frame.wav`（空音轨）。** 属于 Godot 的副产物，`Invoke-IRRender.ps1` 渲染后自动删除，帧目录只留 `frame%08d.png`。

**⑤ 背景兜底用 ColorRect。** 舞台外那层纯色底是 ColorRect 节点（防平移空洞），**角色与道具 100% 是 Sprite2D 位图**；
`draw_rect(` 在 I3 运行时脚本中出现 0 次。工程里仍能搜到 draw_rect 的是**旧固定镜头基线**（`actor.gd` 15 行、`world.gd` 4 行、
`beacon.gd`、`assets\props\terminal.gd`）——那是按要求保留、不得改动的回归用例，IR 路径不加载这些脚本，重建比对全等也反证了 IR 成像里没有任何程序化几何。

---

## 8. 复现方式

```powershell
# 1) spec → IR（含三重校验）
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\tools\ir-runtime\build_ir.py `
  --spec E:\AnimationLab\tools\ir-runtime\specs\pilot-scout-main.spec.json `
  --out  E:\AnimationLab\ir\pilot-scout-main.json

# 2) 双跑渲染 + 像素验收 + manifest 生成与校验
pwsh -NoProfile -File E:\AnimationLab\tools\ir-runtime\Invoke-IRRender.ps1 `
  -IrPath E:\AnimationLab\ir\pilot-scout-main.json

# 3) 关键帧截图
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\tools\ir-runtime\make_keyframes.py `
  --ir E:\AnimationLab\ir\pilot-scout-main.json `
  --frames E:\AnimationLab\renders\i3-ir\pilot-scout-main-300f\run-a\frames `
  --out E:\AnimationLab\renders\i3-ir\pilot-scout-main-300f\run-a\keyframes `
  --frame-list 0,45,80,124,131,132,133,159,180,299 --contact-frame 132

# 4) 旧基线回归
pwsh -NoProfile -File E:\AnimationLab\tools\render-harness\Invoke-RenderHarness.ps1 `
  -RenderMode windowed -SkipHeadlessProbe -RunLabel i3-regression-final
```

单次 300 帧渲染约 2.5 s（RTX 4060 Laptop / OpenGL 3.3 Compatibility），双跑 + 验收 + 校验全流程约 15 s。

---

## 9. 产物索引

### 9.1 渲染产物（`E:\AnimationLab\renders\i3-ir\`）

| 路径 | 内容 |
|---|---|
| `pilot-scout-main-300f\run-a\frames\` | 300 张 `frame%08d.png`（320×180） |
| `pilot-scout-main-300f\run-a\runtime_trace.jsonl` | 每帧几何/动作/相机/接触 trace |
| `pilot-scout-main-300f\run-a\render-manifest.json` | render-manifest/1（含 300 条帧哈希） |
| `pilot-scout-main-300f\run-a\verify.json` | 验收明细（重建/脚底/接触/道具/空白帧） |
| `pilot-scout-main-300f\compare_report.json` | 双跑逐帧比对报告 |
| `pilot-scout-main-300f\run-a\keyframes\` | 关键帧截图（拼版 + 单帧 2× + 接触特写 8×） |
| `pilot-scout-alt-240f\`、`pilot-scout-mirror-90f\` | 同上结构 |

### 9.2 证据包（`E:\抖音流水线\00_总控\I3_GODOT_RUNTIME_EVIDENCE\`）

```
frames\pilot-scout-main-300f\     300 张实际 PNG（run-a 全序列）
keyframes\                        主 IR 拼版/单帧/接触特写/按压前后对照
keyframes\alt-240f\               变体 IR 关键帧
keyframes\mirror-90f\             镜像 IR 关键帧
manifests\                        6 份 render-manifest + 3 份 compare_report + 3 份 summary
verify\                           6 份 verify.json
logs\                             各跑 godot.log（含 IR_RUNTIME_SUMMARY）+ 主 IR 全量 trace
ir\                               3 份 IR + 3 份 spec
regression\                       旧基线回归 compare_report + manifest
```

### 9.3 关键帧

主 IR 全流程拼版（10 帧，2× 放大，标注每帧机位与动作 tick）：

![主 IR 关键帧拼版](I3_GODOT_RUNTIME_EVIDENCE/keyframes/contact_sheet.png)

接触帧 8× 特写（十字标为 `point_world=(190,124)`）：

![第132帧接触特写](I3_GODOT_RUNTIME_EVIDENCE/keyframes/contact_closeup_f132.png)

按钮状态对照（f000 idle 全景 / f131 手逼近 / f160 手已离开但按钮保持 pressed）：

![按钮状态对照](I3_GODOT_RUNTIME_EVIDENCE/keyframes/button_state_idle_vs_pressed.png)

变体 IR（不同位置/时机）与镜像 IR：

![变体 IR 关键帧拼版](I3_GODOT_RUNTIME_EVIDENCE/keyframes/alt-240f/contact_sheet.png)

![镜像 IR 关键帧拼版](I3_GODOT_RUNTIME_EVIDENCE/keyframes/mirror-90f/contact_sheet.png)

---

## 10. 约束遵守

| 约束 | 状态 |
|---|---|
| 改动前建立快照/备份 | 非 git 仓库 → 完整文件级备份 `backups\godot-asset-lab-pre-i3-20261207-220809`（216 文件 + `_BASELINE_HASHES.json`） |
| 保留旧固定镜头作回归、不破坏基线 | 旧场景/脚本零改动，回归 300/300，聚合哈希与历史基线逐字节相同 |
| 不改正式契约 | `contracts\*` 4 个文件 SHA256 全部 UNCHANGED |
| 不改 DSL 编译器 / n8n / 导演 Agent / 素材生成器 | 未触碰（全部新增文件位于 `runtime\` 与 `tools\ir-runtime\`） |
| 不调用 Codex | 未调用 |
| 不新建平行 manifest 协议 | 使用 `render-manifest-1.schema.json`，未新增协议文件 |
| 不伪造第二套 pressed 图片 | 明确记录缺口，用契约允许的 tint/offset 表达 |
| headless 不重复试 | 全程 windowed |

---

*报告结束。所有数字均取自 `verify.json` / `render-manifest.json` / `compare_report.json` 实际文件，未做估算。*
