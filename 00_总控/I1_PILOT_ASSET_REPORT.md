# I1 试点：第一套可执行像素动画资产（asset-descriptor/1）

- 范围：**1 个侧视角色 + 1 个按钮道具 + 1 个场景**，共 3 件试点资产。**存量 16 个资产一个都没动，也不宣称它们完成迁移。**
- 契约基准：`E:\AnimationLab\contracts\asset-descriptor-1.schema.json`（只读，未修改）
- 正式工程：`E:\AnimationLab\projects\godot-asset-lab`
- 产出位置：`res://assets/delivered/{character,prop,scene}/.../v1`
- 结论时间：2026-12-07 21:48 CST
- 复现入口：`E:\AnimationLab\tools\i1-pilot\local\`（`measure.py` / `validate_pilot.py` / `compose.py` / `preview.py` / `deliver.py`）

## 0. 结论（先看这 6 条）

1. **三件资产全部由素材服务的 `build_script` 通道产出**（pixelstudio 逐像素绘制，非模板、非 AI 出图），已走完 `register → approve → export → import`；`godot_delivery.py verify` 对整个工程 23 个已安装版本返回 `ok`、`errors: []`。
2. **角色是真侧视、真多帧**：idle 4 key / walk 6 key / press_stand 8 key，图集 128×32、192×32、256×32；18 张帧全部踩在锚点行 `y=31`，无空帧。
3. **三动作时长全部落成 30fps 整数帧**：32 / 24 / 26 时间轴帧，`sum(frame_durations_frames) == frames` 逐条成立；图集里的毫秒只是同一时间的另一种写法（267ms↔8 帧、133ms↔4 帧、67ms↔2 帧、100ms↔3 帧）。
4. **`press_stand` 有真实手点**：手套 9 个像素，bbox `[26,15,28,17]`，质心 **(27.0, 16.0)** → 锚点相对 **(11, -15)**；`contact_frame = 8`，正落在第 4 张关键帧（姿势 index 3），该帧毫秒 67 与整数帧 2 对得上。
5. **三份描述符 schema 0 错、语义 0 错**。同时用同一份 `validate_contracts.py` 跑既有套件，仍是 **18/18、G0 pass**（`tests/cases.json` 未改，见 §5.2 的方法说明）。
6. **`project_catalog.py` 投影：`catalog_assets 19 / usable 3 / pending_descriptor 16`。** 可用的就是这 3 件试点，剩下 16 个仍 `descriptor_missing`；`--strict` 按预期以 1 退出并打印 `STRICT: 16 assets pending descriptor`。

> 与 `I1_ASSET_INVENTORY.md` 的关系：那份盘点（21:37）的结论是 `usable=0 / 0 个资产有 descriptor`。本试点只把其中 **0 → 3** 这一格改掉，其余 16 个的判定原样有效。

## 1. 范围与红线

| 项 | 做 / 不做 | 证据 |
|---|---|---|
| 试点 3 件资产 | 做 | §3、§4 |
| 批量处理 16 个存量资产 | **不做** | 16 个 ref 仍在 `pending_descriptor` |
| 修改 `asset-descriptor-1.schema.json` | **不做** | 契约套件 18/18 未受影响 |
| 修改素材服务生成器 | **不做** | 只调用 `/assets/*`、`/delivery/export` |
| 修改 catalog 既有结构 | **不做** | `catalog_assets` 16 → 19，仍是 catalog 自己的 key/版本结构，没有加字段 |
| 覆盖原始资产 | **不做** | 全部为新 `asset_id`，磁盘上无同名旧版本 |
| 用 `E:\抖音流水线\data` 当运行目录 | **不做** | 运行目录是 `E:\AnimationLab`，`data\` 一个字节没写 |
| 调用 Codex | **不做** | 全程本地 python + 素材服务 HTTP |

## 2. 实际生成的文件

### 2.1 交付资产（3 个 bundle，27 文件 / 110,576 B）

| 目录 | 文件 | 字节 | 说明 |
|---|---|---:|---|
| `character\pilot_scout\v1` | `pilot_scout_idle_sheet.png` | 961 | 主图集 128×32（4 帧） |
| | `pilot_scout_idle_sheet.json` | 1,490 | Aseprite 风格图集元数据 |
| | `pilot_scout_walk_sheet.png` | 1,519 | 主图集 192×32（6 帧） |
| | `pilot_scout_walk_sheet.json` | 2,084 | 同上 |
| | `pilot_scout_press_stand_sheet.png` | 1,405 | 主图集 256×32（8 帧） |
| | `pilot_scout_press_stand_sheet.json` | 2,690 | 同上 |
| | `pilot_scout.png` | 617 | 单帧主图（registry `primary`） |
| | `pilot_scout@8x.png` | 1,591 | 8 倍整数放大 QC 图 |
| | `pilot_scout_idle.gif` / `_walk.gif` / `_press_stand.gif` | 10,953 / 16,199 / 19,416 | 动图预览（QC 用，不是契约资产） |
| | `qc_idle_preview.png` / `qc_walk_preview.png` / `qc_press_stand_preview.png` | 4,229 / 5,913 / 6,791 | 单动作 QC 条 |
| | `build.py` | 10,881 | **生成脚本原文**（服务存进产物目录，可重跑） |
| | `gen_measure.json` | 1,983 | 生成时自测记录（帧数/毫秒/逐帧 bbox） |
| `prop\button_l\v1` | `button_l.png` | 358 | 单帧主图 16×24 |
| | `button_l_sheet.png` / `.json` | 358 / 601 | 单帧图集 |
| | `button_l@8x.png` | 858 | 8 倍放大 QC 图 |
| | `qc_button_l_preview.png` | 1,261 | QC 条 |
| | `build.py` | 2,927 | 生成脚本原文 |
| `scene\platform_dusk\v1` | `platform_dusk.png` | 3,296 | 320×180 主图 |
| | `platform_dusk_sheet.png` / `.json` | 3,296 / 613 | 单帧图集 |
| | `platform_dusk@2x.png` | 4,867 | 2 倍放大 |
| | `build.py` | 7,419 | 生成脚本原文 |

三条 bundle：`character/pilot_scout` → `1aebb20d2f1b`、`prop/button_l` → `9720e56f55ad`、`scene/platform_dusk` → `95febe7fb30e`，均 `installed_at 2026-12-07T21:42:16+08:00`。

### 2.2 描述符（新建，契约指定的 sidecar 根）

| 文件 | 字节 | SHA256（前 16） |
|---|---:|---|
| `E:\AnimationLab\assets\descriptors\character\pilot_scout@1.json` | 3,835 | `F61CC894F4A75368` |
| `E:\AnimationLab\assets\descriptors\prop\button_l@1.json` | 1,775 | `14A0C9010FD2FBA5` |
| `E:\AnimationLab\assets\descriptors\scene\platform_dusk@1.json` | 1,738 | `151BDF4A98584CB7` |

该目录此前不存在（盘点报告第 5 条「契约指定的 sidecar 根至今不存在」），本次是首次建立。

### 2.3 工具与证据（`E:\AnimationLab\tools\i1-pilot\`）

| 文件 | 作用 |
|---|---|
| `char\build.py`、`prop\build.py`、`scene\build.py` | 三件资产的绘制源码（本地开发副本，已随 bundle 交付） |
| `local\deliver.py` | submit / register / approve / export / import 一条龙 |
| `local\measure.py` → `local\pilot_measure.json` | **只读交付 PNG/JSON** 的独立测量（不读生成脚本常量） |
| `local\validate_pilot.py` → `local\pilot_validation.json` | 复用契约校验函数 + 13 项附加检查 |
| `local\compose.py` | 按描述符锚点把三件资产合成一张舞台图，肉眼验收 |
| `local\preview.py` → `00_总控\I1_pilot_assets\` | 本报告用的预览图 |
| `local\asset-index.pilot.json` | `project_catalog.py` 的投影输出（未覆盖项目既有 `asset-index.live.json`） |

## 3. 动作与帧数

角色 `character/pilot_scout@1`，画布 32×32，锚点 `(16,31)`，默认朝向 right（可镜像）。

| 动作 | key 帧 | 每帧整数帧 | 合计 | 图集毫秒 | 唯一帧 | loop | contact_frame | 图集 |
|---|---:|---|---:|---|---:|---|---:|---|
| `idle` | 4 | 8,8,8,8 | **32** | 267,267,267,266 = 1067 | 3 | true | null | 128×32 |
| `walk` | 6 | 4,4,4,4,4,4 | **24** | 133,133,134,133,133,134 = 800 | 6 | true | null | 192×32 |
| `press_stand` | 8 | 2,3,3,2,4,4,4,4 | **26** | 67,100,100,67,133,133,133,133 = 866 | 6 | false | **8** | 256×32 |

- **唯一帧**是按 RGBA 逐帧去重后的真实姿势数。`idle` 4 帧 3 姿势（第 4 帧回到第 1 帧，闭环）；`press_stand` 8 帧 6 姿势（第 4、5 帧与第 3 帧同像素 = 接触后的按住，第 8 帧回到 idle 首帧）。**这是有意的定格，不是拿一张图冒充动画**：`walk` 6/6 全不同；`press_stand` 的帧 1→2→3 是三段不同的手臂位移（右界 24→28→30），帧 6→7 是两段收回。
- `press_stand` 的 26 个 tick 怎么分（`contact_frame=8` 落在哪）：

| 关键帧 | tick 区间 | 帧数 | 帧 bbox 右界 | 画面 |
|---:|---|---:|---:|---|
| 0 | 0–1 | 2 | 22 | 站立起始（= idle 第 0 帧） |
| 1 | 2–4 | 3 | 24 | 抬臂 |
| 2 | 5–7 | 3 | 28 | 伸臂 |
| **3** | **8–9** | **2** | **30** | **触到按钮；`contact_frame=8` 就是这一帧的第一个 tick** |
| 4 / 5 | 10–17 | 4+4 | 30 / 30 | 按住不放（两帧像素完全相同，共 8 tick 的定格） |
| 6 | 18–21 | 4 | 28 | 收臂 |
| 7 | 22–25 | 4 | 22 | 回到 idle 首帧 |

（右界为 PIL 开区间右端，即最后一列像素 x = 右界−1；手套自身 bbox 为 `[26,15,28,17]`，最右像素 x=28。）

- 也就是说 `press_stand` 的节奏是「8 tick 伸出去 → 10 tick 按住（含接触那 2 tick）→ 8 tick 收回来」，中点停在接触姿势上。**这 8 tick 的定格是有意的「按住」，不是丢帧**；但也确实没有「指尖把帽顶压下 1–2 px」的第二套图（见 §7-7）。

## 4. 几何测量结果

全部由 `measure.py` 直接读交付 PNG 的像素得出，`pilot_measure.json` 是原始输出。唯一借用的先验是**色号表**（用生成脚本的调色板把像素归类成「地面/帽顶/袖/手套/货箱/灯柱/配电箱」），但每个数字都是对像素坐标求 bbox 或质心得到的，没有任何一个坐标是从脚本常量抄来的。

### 4.1 角色

| 项 | 实测 | 判定 |
|---|---|---|
| 画布 | 32×32，18 帧全部 32×32（`trimmed:false`） | 与描述符 `canvas` 一致 |
| 全图不透明并集 | PIL bbox `[9,0,30,32)` → x9..29 / y0..31 | — |
| 脚底锚点 | `(16,31)`；18 帧的最低不透明行**全为 31** | 脚真的踩在锚点行上 |
| `bounds`（锚点相对） | left −7、top −31、right +13、bottom 0 | 由并集反算：9−16、0−31、29−16、31−31 |
| 脚底接触带 | 站立帧底行不透明像素 x=10..19（走姿 9..22） | 锚点 x=16 **落在支撑带内**，站位合法 |
| 肩关节 | `(17,13)`，实测颜色 `#24413f`（袖色），邻格 `#59967d` | 不是拍的脑袋想出来的点 |
| 手臂最大伸展 | 肩→手套质心 = 7.28 / 6.40 / 8.54 / **10.44** / 10.44 / 10.44 / 8.94 / 7.28 px | 3 帧同为 10.44（触到后手臂锁死）→ `arm_length: 11` |
| 手（手套） | bbox `[26,15,28,17]`，9 px，质心 **(27.0,16.0)** | 锚点相对 **(11,−15)** |
| 道具侧对齐 | 手 y 相对锚点 −15 = 地面 139 − 15 = **124** | 与按钮 press 点同高 |

### 4.2 按钮道具 `prop/button_l@1`

| 项 | 实测 |
|---|---|
| 画布 | 16×24，单体像素 |
| 不透明范围 | x1..15、y6..23（PIL bbox `[1,6,16,24)`） |
| 底座 | 最低不透明行 23；该行横向 1..15，中心 **8.0** → `base_center (8,23)` |
| 帽体 / 帽顶面 | 帽体 bbox `[5,7,11,10)`（x5..10 / y7..9，26 px，含 1 px 暗边）；顶面 3 个色阶共 **15 px**，x6..10 / y7..9，**质心 (8.0, 8.0)**（两个坐标都是整数，不是四舍五入凑的） |
| press 点 | 画布 (8,8) → 锚点相对 **(0,−15)**；离地 139−23+8 = **124 px** |
| `bounds` | left −7 / top −17 / right +7 / bottom 0（= 1−8 / 6−23 / 15−8 / 23−23） |

### 4.3 场景 `scene/platform_dusk@1`

| 项 | 实测 | 说明 |
|---|---|---|
| 舞台 | 320×180 | `canvas` 与 `scene.stage` 一致 |
| `ground_y` | **139** | 扫描交付 PNG：第一行地面色占比 >60% 的扫描行 |
| 地面/背景 | 9 段天空渐变 + 抖动棋盘 + 星点 + 三层远山折线 + 台沿黄黑警示条 + 面板接缝/铆钉 | 不是空白背景 |
| 地标 | 左侧护栏 + 配电箱、中部货箱、右侧信号灯柱（灯头 + 竖向光锥 + 地面光斑） | — |
| `obstacles.crate` | rect `[56,121,82,139]`（27×19，513 px 色簇） | 实测 bbox，非设计常量 |
| `obstacles.panel_box` | rect `[24,109,44,139]`（21×31，649 px） | 同上 |
| `obstacles.lamp_post` | rect `[239,46,255,139]`（17×94，545 px） | 同上 |
| `walk_bounds` | 8..306 | **策略值**（由角色 bounds 反推）：`left = 0 + 7 + 1 = 8`，最左像素落在 x=1 留 1 px 余量；`right = 319 − 13 = 306`，最右像素正好贴到 319 |
| `backdrop.color` | `#151433` | 取天空最上一段的实测色 |

### 4.4 一致性 + 接触解算（`sheet_consistency` 12/12 全 true）

| 检查 | 结果 |
|---|---|
| `sheet_width == n × frame_w`（3 个动作） | true（128=4×32、192=6×32、256=8×32） |
| 帧矩形严格平铺（`x_i == i × 32`） | true |
| 无空帧（逐帧 bbox 非空） | true |
| 图集毫秒 ↔ 整数帧 | true（1067/800/866 ms vs 32/24/26 帧，误差 < 40 ms） |
| 图集毫秒 ↔ `frame_durations_frames` | true（逐帧一一对应，见 §3） |

**接触解算**（`pilot_validation.json` 的 `contact solve`）：

```
按钮底座放在 x=126 → press 世界点 (126+0, 139-15) = (126,124)
角色脚底放在 x=115 → 手世界点 (115+11, 139-15) = (126,124)   ← 完全重合
肩(相对锚点 1,-18) → 手(11,-15)：距离 10.44 ≤ arm_length 11
contact_frame=8 ∈ [0,26)
```

`compose.py` 用这组数值把三件资产叠在同一张 320×180 舞台上（见 §6 第 4、5 张图），肉眼可见手套压在按钮帽顶面上。

## 5. 描述符与校验

### 5.1 三份描述符的关键字段

| 字段 | character/pilot_scout@1 | prop/button_l@1 | scene/platform_dusk@1 |
|---|---|---|---|
| `kind` / `status` | character / approved | prop / approved | scene / approved |
| `canvas` | 32×32 | 16×24 | 320×180 |
| `origin.anchor` / `local` | foot_anchor / [16,31] | base_center / [8,23] | top_left / [0,0] |
| `foot_anchor` | [16,31]（= origin.local） | —（非角色不填） | — |
| `bounds` | −7 / −31 / +13 / 0 | −7 / −17 / +7 / 0 | 0 / 0 / 319 / 179 |
| `facing` | right，supported left+right，mirror true | right，mirror true | right，mirror false |
| `rig` | limb_v1：shoulder[17,13]、arm_length 11、arm_thickness 2、hand_size 3 | null | null |
| `contact_points` | `hand:press_stand = [11,−15]` | — | — |
| 专用块 | `actions` ×3、`default_action: idle` | `prop.interaction_points`（press）、`body`、`interaction_types:["press"]`、`states: idle/pressed` | `scene.stage/ground_y/walk_bounds/obstacles/backdrop` |
| `provenance.notes` | 写明 32×32 与 32×48 模板的差异、bounds 由并集反算、`posture_drop` 是骨架常量 | 写明 `button_l` 小写原因与质心实测 | 写明 ground_y 与 obstacles 全部为实测 bbox |

### 5.2 校验方法与结果

`validate_contracts.py` 的入口只遍历 `contracts\tests\cases.json` 里的固定用例，**不会自动发现新描述符**。所以本试点用两层：

1. **原样跑既有套件**（证明没把契约改坏）：`python contracts\tools\validate_contracts.py --root E:\AnimationLab\contracts --check-files` → `18/18、failures=0、G0 pass`。
2. **对自有三份文件跑同一套函数**：`validate_pilot.py` 直接 `import validate_contracts`，调用它的 `schema_errors(schemas["asset-descriptor"], doc)` 与 `sem_asset_descriptor(doc, path, ctx)`——没有复制规则、没改 `cases.json`、没碰 schema。

> 副作用声明：跑官方套件会按它自己的设计重写 `contracts\examples\quality-profile\` 下 3 个示例报告。比对结果**只有 `created_at` 变了**（21:45:52），`13/13、blockers 0、verdict pass` 与之前一致；`contracts\validation\VALIDATION_REPORT.json` 因为传了 `--out`，没被覆盖。

| 对象 | schema 错误 | 语义错误 | 判定 |
|---|---:|---:|---|
| `character/pilot_scout@1` | 0 | 0 | **pass** |
| `prop/button_l@1` | 0 | 0 | **pass** |
| `scene/platform_dusk@1` | 0 | 0 | **pass** |

附加 13 项（合同本身不查、但试点必须验）：

| 检查 | 结果 |
|---|---|
| 3 个动作 × `sheet_png` 存在 | OK |
| 3 个动作 × `sheet_json` 存在 | OK |
| `frame_count == json.frames 长度` × 3 | OK（4/6/8） |
| `sum(frame_durations_frames) == frames` × 3 | OK（32/24/26） |
| 接触解算（角色手 = 道具 press 点，且不超臂长、contact_frame 在范围内） | OK |

### 5.3 catalog 投影

```
project_catalog.py --catalog ...\delivered\catalog.json \
                   --descriptor-dir E:\AnimationLab\assets\descriptors \
                   --out tools\i1-pilot\local\asset-index.pilot.json --no-timestamp

counts: catalog_assets=19  usable=3  pending_descriptor=16  descriptor_only=0  duplicate_descriptors=0
dsl_catalog[actor]=1  dsl_catalog[prop]=1  dsl_catalog[scene]=1
```

| ref | `descriptor_missing` | `descriptor_status` | `interactive_capable` |
|---|---|---|---|
| `character/pilot_scout@1` | false | approved | **true** |
| `prop/button_l@1` | false | approved | false（见 §7-3） |
| `scene/platform_dusk@1` | false | approved | false |

`--strict` 行为：`STRICT: 16 assets pending descriptor` → 退出码 1（**预期**，因为 16 个存量资产还没写描述符；试点验收不该加 `--strict`）。

README §6-4 的原话是「`pending_descriptor` 必须为空，才算该资产可被 DSL/IR 引用」。本轮这句话**只对试点 3 件成立**：它们自己已经不出现在 `pending_descriptor` 里；全项目的 16 条 pending 属于存量资产，不在本次范围内。

Godot 侧：`godot_delivery.py verify --project E:\AnimationLab\projects\godot-asset-lab` → `{"ok": true, "checked_versions": 23, "errors": []}`。

## 6. 资产预览

**① 角色三套图集（按 4/4/3 倍整数放大，最近邻）**

| idle 4 keys | walk 6 keys | press_stand 8 keys |
|---|---|---|
| 32 时间轴帧、闭环 | 24 时间轴帧、6 姿势全不同 | 26 时间轴帧、第 4 张关键帧触到按钮 |

![角色图集](I1_pilot_assets/01_character_sheets.png)

**② 按钮道具 16×24（12 倍放大）** — 帽顶面质心即 press 点，离地 15 px

![按钮](I1_pilot_assets/02_button_l@12x.png)

**③ 场景 320×180（2 倍放大）** — ground_y=139，地面/背景/地标齐全

![场景](I1_pilot_assets/03_scene@2x.png)

**④ 三件合成（按描述符锚点摆放，2 倍放大）** — 角色脚底 115、按钮底座 126，手套落在帽顶上

![合成](I1_pilot_assets/04_composite_stage@2x.png)

**⑤ 接触像素特写（12 倍）** — 品红框 = 实测接触质心 (126,124)

![接触](I1_pilot_assets/05_contact_closeup.png)

## 7. 尚未解决的问题

1. **`prop/button_L` 只能叫 `prop/button_l`。** 素材服务注册表的 `ASSET_ID_PATTERN` 是 `^(character|action|expression|prop|scene|effect)/[a-z0-9][a-z0-9_-]{0,63}$`（全小写），大写 `L` 直接 422；而契约 schema 的 `asset_id` 正则允许大写。这是**服务比契约更严**的真实不一致，本次按服务侧落地，契约侧未改动。要统一得先决定改哪一边。
2. **`rig.posture_drop` 是作者声明的骨架常量，不是像素测量值。** `stand 0 / crouch 4 / overhead −3` 是 limb_v1 的站-蹲-举三段基准，画面上没有蹲姿和举姿的动作可供反测。已在 `provenance.notes` 写明，避免被当成测量数据引用。
3. **catalog 的 `interactive_capable` 对道具恒为 false。** 它只看 `contact_points` + `actions[].contact_frame`（角色的概念），而按钮的 press 点在 `prop.interaction_points` 里。索引因此分不出「可按的按钮」和「一块石头」。要修得给 catalog 加判定分支——本轮受「不改 catalog 既有结构」约束，没动。
4. **registry 每个版本只记一张 `sheet_png`。** 角色的 `registry.sheet_png` 指向 idle 图集，walk / press_stand 只存在于描述符的 `actions[].clip` 里。下游若只读 registry 会看到一个「4 帧的角色」。消费端必须以描述符为准（`actions` 数组），这是契约的设计，但容易被误用。
5. **朝向只画了右向。** `facing.mirror: true` 交给引擎镜像；左向没有独立绘制的帧，镜像时高光/阴影方向会跟着反（像素画常见取舍，未做左右两套）。
6. **walk 是原地循环（`root_motion: false`、`in_place: true`）。** 位移必须由移动层给，描述符没有位移曲线；6 帧里脚的前后伸展跨度 x9..23（15 px），步幅信息只能靠引擎自己定。
7. **按钮没有「按下」状态的图。** `states: idle/pressed` 只是声明，没有第二张 PNG（cap 下沉 1–2 px 的版本）。目前按下靠接触帧 + 引擎换色/挤压缩放表达。
8. **场景是单层平面。** 无视差分层、`backdrop` 是纯色 `#151433` 而非 `asset_ref`；`obstacles` 是三个手工量出的矩形，不含斜坡/台阶。

## 8. 复现步骤

```powershell
# 0) 素材服务（Docker，已在跑）
#    GET http://127.0.0.1:8101/health

# 1) 生成（build_script 通道，产物落在服务 staging）
python E:\AnimationLab\tools\i1-pilot\local\deliver.py --kind character --name pilot_scout `
  --script E:\AnimationLab\tools\i1-pilot\char\build.py
#   --kind 只认 character|prop|scene 等类别；--name 必须与脚本输出的 <name>.png 完全一致（小写）

# 1b) 注册 + 审批 + 导出（--register 收 asset_id，--source-dir 收 assets 相对目录）
python E:\AnimationLab\tools\i1-pilot\local\deliver.py `
  --register character/pilot_scout --source-dir characters/pilot_scout `
  --approve character/pilot_scout --reviewer i1-pilot --note "I1 pilot" `
  --export --project E:\AnimationLab\projects\godot-asset-lab
#   prop 用 props/button_l + prop/button_l；scene 用 scenes/platform_dusk + scene/platform_dusk
#   顺序不能反：未 register 就 approve 会 404

# 2) 导入 Godot 工程（deliver.py 内部已调，可单独复跑）
python <asset-service>\tools\godot_delivery\godot_delivery.py import `
  --project E:\AnimationLab\projects\godot-asset-lab

# 3) 独立测量（只读交付 PNG/JSON）
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\tools\i1-pilot\local\measure.py

# 4) 描述符校验（契约函数 + 13 项附加）
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\tools\i1-pilot\local\validate_pilot.py

# 5) 目录投影
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\contracts\tools\project_catalog.py `
  --catalog E:\AnimationLab\projects\godot-asset-lab\assets\delivered\catalog.json `
  --descriptor-dir E:\AnimationLab\assets\descriptors `
  --out E:\AnimationLab\tools\i1-pilot\local\asset-index.pilot.json --no-timestamp

# 6) 预览
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\tools\i1-pilot\local\compose.py
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\tools\i1-pilot\local\preview.py
```

---

**一句话**：试点 3 件（侧视角色 3 动作 18 key、可按按钮、320×180 舞台）已按 `asset-descriptor/1` 落地并通过校验与目录投影；**16 个存量资产仍未迁移**，下一步该决定的是 §7-1（ID 大小写）与 §7-3（catalog 判不了可按道具）这两条契约层问题，而不是继续批量产图。
