# I1 存量资产盘点（16 个交付资产 · 只读审计）

- 审计对象：`E:\AnimationLab\projects\godot-asset-lab\assets\delivered\` 下 catalog 登记的 **16 个资产 / 20 个版本目录**
- 契约基准：`E:\AnimationLab\contracts\asset-descriptor-1.schema.json`（asset-descriptor/1，2026-12-07 冻结）
- 审计方式：只读。逐文件读 PNG 像素、逐帧读 Aseprite JSON、逐 bundle 读交付 manifest
- 结论时间：2026-12-07

## 0. 结论（先看这 6 条）

1. **16 个资产里，可直接进入生产的：0 个。** 机器索引 `contracts\validation\asset-index.live.json` 的 `counts` 就是 `usable=0 / pending_descriptor=16`。
2. **10 个是交付链路的测试残留**（`dlv_184057/184136/184207/184251` 各 2 版、`dlv_probe1/2`、`dlvdup_184057/184136/184207/184251`）。项目自己的清理清单 `DELIVERY_2026-12-07.md` 第 14 节点名要删的就是这两种前缀。
3. **19 个图集文件只有 7 个不同哈希**，其中 14 个文件压在同 2 张图上；10 个 `character/*/v1` 图集逐帧像素**完全相同**，4 个 `v2` 只是把布料色从深蓝改成亮蓝。
4. **`action/knight_walk` 不是走路。** 它的 4 帧像素与角色 idle 图集逐帧一致（`f0=f2`），只有 120/120/160/120 的重定时和 `walk` 标签；`character.py` 的 `bob` 默认值 `[0,-1,0,1]` 解释了全部帧差。
5. **0 个资产有 `asset-descriptor/1`。** 全 `E:\AnimationLab` 只有 1 个文件命中 `*descriptor*.json`，就是 schema 本身；契约指定的 sidecar 根 `E:\AnimationLab\assets\descriptors\` 至今不存在。
6. **0 个资产有交互动作、接触点、脚底锚点声明、朝向声明。** 全项目唯一带 `contact_points` 的是 `godot-contact-lab` 的 19 个 `test_fixture`，以及契约示例 `valid-character-bitmap-template.json` / `valid-character-migrated-fixture.json`。这些都不是交付资产。

## 1. 审计口径

### 1.1 "16" 的边界

catalog 有 16 个 `asset_id`，磁盘有 20 个版本目录：`dlv_184057`、`dlv_184136`、`dlv_184207`、`dlv_184251` 各有 `v1`+`v2`，其余 12 个只有 `v1`。本文所有 16 行清单以 **current 版本**为准，`v1/v2` 差异单独列在 §3.2。

### 1.2 三套 catalog 不要混

| 文件 | 用途 | 是否本次盘点对象 |
|---|---|---|
| `projects\godot-asset-lab\assets\delivered\catalog.json` | 交付安装区，16 个资产 / 20 版本，直接喂 Godot `AssetDelivery` | **是** |
| `projects\godot-asset-lab\assets\catalog.json` | 早期分镜用扁平表（`actor/courier@1`、`prop/beacon@1`、`walk/steady@1`），指向 `.tscn` 与 `motion/*.json` | 否 |
| `projects\godot-contact-lab\data\catalog.json` | 9 actor + 6 prop + 4 action 的程序化夹具，全部 `test_fixture: true` | 否（但它是"有接触点"的唯一来源） |

### 1.3 `test_fixture` 怎么判

`delivered\catalog.json` 里**没有** `test_fixture` 字段（`Select-String "fixture"` 零命中）。这个字段只存在于：

- `godot-contact-lab\data\**`：19 个夹具文件，逐个 `"test_fixture": true`；
- `director-agent\src\tools\handlers.ts:213`：asset-search 读 `data.test_fixture === true`，并在 `note` 里提示"夹具不是交付美术"。

所以本次不用字段判定，改用**交付链事实判定**：读 20 个 bundle 的 `manifest.asset.approved`。

| 审批人 | 审批备注 | 资产数 | 性质 |
|---|---|---|---|
| `e2e` / `e2e-second-review` / `e2e-dup` / `dup-test` | `e2e test` | 14 个版本 / 10 个资产 | 测试残留 |
| `delivery-test` | `首次交付验证` | 1（hero_knight） | 交付验证 |
| `seed_showcase` | `showcase asset for delivery verification` | 5 | 展示验证 |

**16 个资产，没有一个的 provenance 是生产美术产出。** 这条是后面所有 A/E 判定的根。

### 1.4 只读边界

本次只执行：`Get-ChildItem` / `Get-Content` / `Get-FileHash` / `[System.Drawing.Bitmap]` 像素读取 / `ConvertFrom-Json`。
未修改资产、未改 catalog、未改 Schema、未安装模型、未调用 Codex。唯一写入是本文件。

## 2. 全量清单（16 行）

画布列为母版 PNG 尺寸（括号内为图集 PNG 尺寸）。"唯一帧"是逐帧 RGBA 去重后的真实姿势数。角色类还要再降一档：唯一帧之间只差整体垂直偏移，**真实站立姿势仍然只有 1 个**。

| # | 资产 ID@版本 | 类别 | 画布 | 声明帧 | 唯一帧 | durations_ms | 图集标签 | 视角 | 脚底锚点 | 交互/接触点 | 判定 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `action/knight_walk@1` | action | 32×32 (133×34) | 4 | 3 | 120,120,160,120 | `walk[0-3]` | 正面 | 无 | 无 / 无 | **D** |
| 2 | `character/dlv_184057@2` | character | 32×32 (67×67) | 4 | 3 | 150,150,150,150 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 3 | `character/dlv_184136@2` | character | 32×32 (67×67) | 4 | 3 | 150×4 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 4 | `character/dlv_184207@2` | character | 32×32 (67×67) | 4 | 3 | 150×4 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 5 | `character/dlv_184251@2` | character | 32×32 (67×67) | 4 | 3 | 150×4 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 6 | `character/dlv_probe1@1` | character | 32×32 (67×67) | 4 | 3 | 150×4 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 7 | `character/dlv_probe2@1` | character | 32×32 (67×67) | 4 | 3 | 150×4 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 8 | `character/dlvdup_184057@1` | character | 32×32 (67×67) | 4 | 3 | 150×4 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 9 | `character/dlvdup_184136@1` | character | 32×32 (67×67) | 4 | 3 | 150×4 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 10 | `character/dlvdup_184207@1` | character | 32×32 (67×67) | 4 | 3 | 150×4 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 11 | `character/dlvdup_184251@1` | character | 32×32 (67×67) | 4 | 3 | 150×4 | `idle[0-3]` | 正面 | 无 | 无 / 无 | **E** |
| 12 | `character/hero_knight@1` | character | 32×32 (67×67) | 4 | **2** | 150×4 | `idle[0-3]` | 正面 | 无（可推导 15,31） | 无 / 无 | **D** |
| 13 | `effect/spark_burst@1` | effect | 16×16 (69×18) | 4 | 4 | 90×4 | `burst[0-3]` | n/a | n/a | 无 / 无 | **D** |
| 14 | `expression/hero_smile@1` | expression | 32×32 (67×34) | 2 | 2 | 160×2 | `smile[0-1]` | 正面头像 | n/a | 无 / 无 | **D** |
| 15 | `prop/potion_red@1` | prop | 16×16 (18×18) | 1 | 1 | 100 | 无 tag | n/a | 可推导 (7,15) | 无 / 无 | **B** |
| 16 | `scene/meadow_village@1` | scene | 96×64（无图集） | 1 | 1 | 100 | 无 tag | n/a | n/a | n/a / n/a | **B** |

统计：A=0，B=2，C=0，D=4，E=10。

## 3. 文件证据

### 3.1 每个版本目录的实际路径

根目录统一为 `E:\AnimationLab\projects\godot-asset-lab\assets\delivered\`（下表用 `..\` 省略该前缀）。下表把 20 个版本目录全部列出，v1/v2 都在。

| 资产 | 母版 primary | 图集 PNG | 图集 JSON | 图集字节 |
|---|---|---|---|---|
| `action/knight_walk@1` | `..\action\knight_walk\v1\knight_walk_172714_frame1.png` | `..\action\knight_walk\v1\knight_walk_172714_sheet.png` | `..\action\knight_walk\v1\knight_walk_172714_sheet.json` | 1,036 |
| `character/dlv_184057@1` | `..\character\dlv_184057\v1\dlv_184057.png` | `..\character\dlv_184057\v1\dlv_184057_sheet.png` | `..\character\dlv_184057\v1\dlv_184057_sheet.json` | 1,091 |
| `character/dlv_184057@2` | `..\character\dlv_184057\v2\dlv_184057.png` | `..\character\dlv_184057\v2\dlv_184057_sheet.png` | `..\character\dlv_184057\v2\dlv_184057_sheet.json` | 1,091 |
| `character/dlv_184136@1` | `..\character\dlv_184136\v1\dlv_184136.png` | `..\character\dlv_184136\v1\dlv_184136_sheet.png` | `..\character\dlv_184136\v1\dlv_184136_sheet.json` | 1,091 |
| `character/dlv_184136@2` | `..\character\dlv_184136\v2\dlv_184136.png` | `..\character\dlv_184136\v2\dlv_184136_sheet.png` | `..\character\dlv_184136\v2\dlv_184136_sheet.json` | 1,091 |
| `character/dlv_184207@1` | `..\character\dlv_184207\v1\dlv_184207.png` | `..\character\dlv_184207\v1\dlv_184207_sheet.png` | `..\character\dlv_184207\v1\dlv_184207_sheet.json` | 1,091 |
| `character/dlv_184207@2` | `..\character\dlv_184207\v2\dlv_184207.png` | `..\character\dlv_184207\v2\dlv_184207_sheet.png` | `..\character\dlv_184207\v2\dlv_184207_sheet.json` | 1,091 |
| `character/dlv_184251@1` | `..\character\dlv_184251\v1\dlv_184251.png` | `..\character\dlv_184251\v1\dlv_184251_sheet.png` | `..\character\dlv_184251\v1\dlv_184251_sheet.json` | 1,091 |
| `character/dlv_184251@2` | `..\character\dlv_184251\v2\dlv_184251.png` | `..\character\dlv_184251\v2\dlv_184251_sheet.png` | `..\character\dlv_184251\v2\dlv_184251_sheet.json` | 1,091 |
| `character/dlv_probe1@1` | `..\character\dlv_probe1\v1\dlv_probe1.png` | `..\character\dlv_probe1\v1\dlv_probe1_sheet.png` | `..\character\dlv_probe1\v1\dlv_probe1_sheet.json` | 1,091 |
| `character/dlv_probe2@1` | `..\character\dlv_probe2\v1\dlv_probe2.png` | `..\character\dlv_probe2\v1\dlv_probe2_sheet.png` | `..\character\dlv_probe2\v1\dlv_probe2_sheet.json` | 1,091 |
| `character/dlvdup_184057@1` | `..\character\dlvdup_184057\v1\dlvdup_184057.png` | `..\character\dlvdup_184057\v1\dlvdup_184057_sheet.png` | `..\character\dlvdup_184057\v1\dlvdup_184057_sheet.json` | 1,091 |
| `character/dlvdup_184136@1` | `..\character\dlvdup_184136\v1\dlvdup_184136.png` | `..\character\dlvdup_184136\v1\dlvdup_184136_sheet.png` | `..\character\dlvdup_184136\v1\dlvdup_184136_sheet.json` | 1,091 |
| `character/dlvdup_184207@1` | `..\character\dlvdup_184207\v1\dlvdup_184207.png` | `..\character\dlvdup_184207\v1\dlvdup_184207_sheet.png` | `..\character\dlvdup_184207\v1\dlvdup_184207_sheet.json` | 1,091 |
| `character/dlvdup_184251@1` | `..\character\dlvdup_184251\v1\dlvdup_184251.png` | `..\character\dlvdup_184251\v1\dlvdup_184251_sheet.png` | `..\character\dlvdup_184251\v1\dlvdup_184251_sheet.json` | 1,091 |
| `character/hero_knight@1` | `..\character\hero_knight\v1\hero_knight.png` | `..\character\hero_knight\v1\hero_knight_sheet.png` | `..\character\hero_knight\v1\hero_knight_sheet.json` | 1,070 |
| `effect/spark_burst@1` | `..\effect\spark_burst\v1\spark_burst.png` | `..\effect\spark_burst\v1\spark_burst_sheet.png` | `..\effect\spark_burst\v1\spark_burst_sheet.json` | 186 |
| `expression/hero_smile@1` | `..\expression\hero_smile\v1\hero_smile.png` | `..\expression\hero_smile\v1\hero_smile_sheet.png` | `..\expression\hero_smile\v1\hero_smile_sheet.json` | 474 |
| `prop/potion_red@1` | `..\prop\potion_red\v1\potion_red.png` | `..\prop\potion_red\v1\potion_red_sheet.png` | `..\prop\potion_red\v1\potion_red_sheet.json` | 308 |
| `scene/meadow_village@1` | `..\scene\meadow_village\v1\meadow_village.png` | 无（`sheet_png=null`） | 无（`sheet_json=null`） | — |

存在性核对：20/20 母版 PNG、19/19 图集 PNG、19/19 图集 JSON（`scene` 无图集）全部存在，无 0 字节文件，唯一 `@4x` 只有 `meadow_village@4x.png` 一个（预览用，不当母版）。全部 57 个 `.png` 旁都有 Godot `.import`，`texture_filter=nearest`。

`effect/spark_burst` 和 `expression/hero_smile` 目录下另有 `build.py`（generator 源），是这两个资产"手工搭出来"的证据，不是资产本身。

### 3.2 v1 / v2 差异（4 个资产）

| 项 | v1 | v2 |
|---|---|---|
| 图集 SHA256 前 16 位 | `5277B2DE6A12A9D7`（10 个文件共用） | `AC924281199897B3`（4 个文件共用） |
| 生成参数 `params.cloth` | 无 | `#41a6f6` |
| 调色板主蓝 | `#0e0f79 / #263aa2 / #5178cb / #95c2f4` | `#0c3894 / #256bb7 / #52a8da / #97e8fd` |
| 用色数 | 17 | 18 |
| 帧数 / 像素数 / 包围盒 | 4 / 488-498 / (1,4)-(28,31) | 完全一致 |
| `registry.adopted` | `dlv_184207`、`dlv_184251` 为 **false** | 同上，仍为 **false** |

结论：**v2 只是布料换色，几何与动作零变化**。这不是"迭代"，是同一模板的第二个色板。

### 3.3 图集哈希分组（19 个文件 → 7 个哈希）

| SHA256(16) | 数量 | 成员 |
|---|---|---|
| `5277B2DE6A12A9D7` | 10 | 4×`dlv_*` **v1** + 2×`dlv_probe*` + 4×`dlvdup_*` |
| `AC924281199897B3` | 4 | 4×`dlv_*` **v2** |
| `6731162D2B5C9B56` | 1 | `action/knight_walk`（布局 133×34，帧像素同上表 v1） |
| `CEE7A679D4F389E3` | 1 | `character/hero_knight` |
| `5F841A8BF0D403F2` | 1 | `effect/spark_burst` |
| `668AE681C04DEAE9` | 1 | `expression/hero_smile` |
| `292E8DE8A9430680` | 1 | `prop/potion_red` |

`knight_walk` 与 10 个 v1 角色图集**逐帧 RGBA 完全相同**（帧内哈希 `138FBD35F7B5` / `11C2378CCB4D` / `AF5FD45365D3` 三组一一对应），只是水平排布 + 重定时。

## 4. 逐项判定

### 4.1 E 类 · 10 个测试残留（不可进生产）

`character/dlv_184057@2`、`dlv_184136@2`、`dlv_184207@2`、`dlv_184251@2`、`dlv_probe1@1`、`dlv_probe2@1`、`dlvdup_184057@1`、`dlvdup_184136@1`、`dlvdup_184207@1`、`dlvdup_184251@1`

**证据**

- 14 个 bundle 的审批人是 `e2e` / `e2e-second-review` / `e2e-dup` / `dup-test`，备注全是 `e2e test`；
- `DELIVERY_2026-12-07.md` §14 明确列出 `dlv_*` / `dlvdup_*` 为待删测试数据，要求删后重建 catalog；
- `素材交付补充说明_2026-12-07.md` 第 6 条原文："测试残留 10 个 `dlv_*`/`dlvdup_*` 资产与 20 个 bundle，清理见 `DELIVERY_2026-12-07.md` 第 14 节"；
- 10 个 v1 图集是**同一个文件**，4 个 v2 也是同一个文件。

**缺失字段**：角色 14 个必填字段只具备 `asset_id`/`version`/`kind` 三个，缺 11 个（`schema`、`status`、`canvas`、`origin`、`bounds`、`facing`、`foot_anchor`、`rig`、`contact_points`、`actions`、`default_action`）。

**重做建议**：不重做，直接按 §14 清理。它们是管线证明，不是美术资产，补 descriptor 只会把测试污染带进正式索引。

### 4.2 B 类 · 补描述符后可用（2 个）

#### B-1 `prop/potion_red@1` — Red Potion

- 文件：`E:\AnimationLab\projects\godot-asset-lab\assets\delivered\prop\potion_red\v1\potion_red_sheet.png` / `.json`
- 事实：16×16 母版，单帧，100ms，8 色，内容包围盒 `(1,0)-(13,15)`（着墨 139 px），上下贴边、左侧空 1 px、右侧空 2 px
- 溯源：`approved.by=seed_showcase`，六类展示资产之一，`adopted=true`
- 可用性：**可用（静态道具）**。轮廓干净、色板收敛（红/深红/灰/木塞），在 320×180 舞台上作为拾取物/摆放物尺寸合理
- 缺失字段：10 个必填缺 7 个（`schema`、`status`、`canvas`、`origin`、`bounds`、`facing`、`prop`）。可直接推导：`canvas 16×16`、`origin.base_center=[7,15]`、`bounds={left:-6,top:-15,right:6,bottom:0}`
- 注意：契约 `prop.interaction_points[].kind` 只有 `press`/`pull`，**没有 pickup/grab**。药水要"被拿起"必须先扩契约，否则只能做非交互摆放物（`interaction_points: []` + `body.solid:false`）
- 判定：**补 descriptor 可用**，不要重画

#### B-2 `scene/meadow_village@1` — Meadow Village

- 文件：`E:\AnimationLab\projects\godot-asset-lab\assets\delivered\scene\meadow_village\v1\meadow_village.png`（96×64）、`meadow_village@4x.png`（384×256）
- 事实：单帧静态背景，13 色，无图集（`sheet_png=null`），@4x 仅预览
- 可用性：**有条件可用**。它是唯一有完整构图的场景（天空/山/草地/土路/树），但 96×64 对 320×180 舞台是 3.33×/2.81× 非整数放大：`stretch` 会糊边、`1x` 只能当小尺寸视差层、`tile` 会重复接缝
- 缺失字段：10 个必填缺 7 个（`schema`、`status`、`canvas`、`origin`、`bounds`、`facing`、`scene`）。`scene` 块需要 `ground_y`、`walk_bounds`、`obstacles` 三个目前无数据来源的字段，必须人工定标。像素实测可给初值：土路带占 `y=47..55`，`y=56` 起是草地，故 96×64 原图里 `ground_y≈56`（放大到 180 高约等于 157），`walk_bounds` 可先取 `left=8, right=88`
- 判定：**补 descriptor 可作占位背景**；要当正式满屏底图需重绘到 320×180 或 160×90(@2x)

### 4.3 D 类 · 需要重新制作（4 个）

#### D-1 `character/hero_knight@1` — Hero Knight

- 文件：`E:\AnimationLab\projects\godot-asset-lab\assets\delivered\character\hero_knight\v1\hero_knight_sheet.png` / `.json`
- 事实：32×32 母版，声明 4 帧、**唯一帧 2 个**（`f0=f1=f3`，只有 `f2` 是 1 px 上浮）；内容包围盒 `(1,4)-(28,31)`，脚踏最后一行 `y=31`，双脚占 `x=11..20`，质心 `x=15.15`
- 视角：**正面（front）**。双眼对称、鼻子居中、盾在左、剑在右，没有侧向轮廓
- 与契约冲突：`facing.default` 只允许 `left`/`right`，`supported` 也只允许这两值。正面图无法诚实声明朝向；`mirror:true` 镜像后仍是正面，得到的是错误朝向而不是反向
- 与其他角色关系：与 10 个 v1 图集**不是同一文件**（`CEE7A679…`），是唯一独立配色（发色 `#b13e53`、布料 `#3b5dc9`）的角色；`adopted=true`
- 缺失字段：14 必填缺 11（同上）
- 重做建议：**要保留就必须重画为侧视 32×48**，并按契约模板补 `idle 18f / walk 16f / press_stand 36f`。可先用它做"面对面"静态镜头的美术参考，但不能进 `production-ir`
- 判定：**D（重做）**，同时它是 §8 里最合适的**重制基线**

#### D-2 `action/knight_walk@1` — Knight Walk

- 文件：`...\action\knight_walk\v1\knight_walk_172714_sheet.png` / `.json`
- 事实：4 帧，`walk[0-3]`，`120/120/160/120 ms`，图集 133×34（水平排布）
- **致命问题**：4 帧像素与角色 idle 图集逐帧完全相同（`f0=f2`），帧差只来自 `bob`。`app\templates\character.py` 的默认参数 `"bob": [0,-1,0,1]` + 注释"planted feet first (never bobs)" 就是全部动画内容——脚不动，上半身整体上下 1-2 px
- 结论：**这不是行走循环**，没有腿部交替、没有重心前倾、没有手臂摆动。`walk` 标签与内容不符
- 缺失字段：10 必填缺 7（`schema`、`status`、`canvas`、`origin`、`bounds`、`facing`、`actions`）
- 另注：catalog 里该资产 `durations_ms: null`、`suggested_fps: null`、`metadata: {}`，与图集 JSON 的 120/120/160/120 不一致（见 §6.5）
- 重做建议：整条重画。走路至少 8 帧（推荐 12-16 帧）侧视，接触帧落地、重心起伏 1-2 px 但脚必须交替。可参考 `vendor\pixel-art-studio\examples\knight-walkcycle.py`（6 格 walk sheet 清洗 + 对齐脚底 + 共用调色板）的既有做法
- 判定：**D**

#### D-3 `effect/spark_burst@1` — Spark Burst

- 文件：`...\effect\spark_burst\v1\spark_burst_sheet.png` / `.json`（+ `build.py`）
- 事实：4 帧，`burst[0-3]`，90ms/帧，16×16；每帧着墨 1 → 9 → 17 → 29 px，1 → 3 色
- `build.py` 内容：一个"十字 + 中心块"按半径 0/1/3/5 逐帧放大。本质是 4 个同心十字
- 可用性：**不可用作正式特效**。29 px 的十字在 320×180 满屏下几乎不可见，没有粒子、没有衰减、没有色阶过渡
- 缺失字段：10 必填缺 7（`schema`、`status`、`canvas`、`origin`、`bounds`、`facing`、`actions`）
- 重做建议：重画为 32×32 或 48×48 的 6-8 帧爆发（闪光核 → 放射条 → 余烬），或在 Godot 侧用粒子/着色器程序化生成，别用位图十字
- 判定：**D**

#### D-4 `expression/hero_smile@1` — Hero Smile

- 文件：`...\expression\hero_smile\v1\hero_smile_sheet.png` / `.json`（+ `build.py`）
- 事实：2 帧，`smile[0-1]`，160ms/帧，32×32；内容 `(6,3)-(25,25)`，366 px，5-6 色
- **语义错误**：`build.py` 的 `draw(blink)` 第一帧睁眼、第二帧闭眼，帧差只有 36 px（`samePosColorChange=18`）。这是**眨眼（blink）**，不是微笑；`smile` 标签名与内容不符
- **结构错误**：它是**一整颗头**（头发+脸+嘴），不是可叠加在角色脸上的表情层。直接盖到 `hero_knight` 上会出现"两个头"
- 缺失字段：10 必填缺 7（`schema`、`status`、`canvas`、`origin`、`bounds`、`facing`、`actions`）
- 重做建议：两条路选一：(a) 做真正的表情**贴片**（只含眉/眼/嘴，20×12 以内，且必须与角色头部像素网格对齐）；(b) 做"特写插入镜头"的独立表情头像，但要改 `kind` 语义并补锚点。无论哪条，`blink` 应改名 `blink` 而不是 `smile`
- 判定：**D**

## 5. 分类汇总

| 类 | 定义 | 数量 | 资产 |
|---|---|---|---|
| **A** 可直接进生产 | 有 descriptor、视角/朝向合规、有 walk 与交互动作、接触点可算 | **0** | — |
| **B** 补描述符后可用 | 美术本体合格，只缺 sidecar | **2** | `prop/potion_red@1`、`scene/meadow_village@1`（后者限占位） |
| **C** 需要补充动作 | 视角/画布合格，只缺动作条目，补帧即可 | **0** | — |
| **D** 需要重新制作 | 视角错、帧数不足、内容与语义不符、质量不达标 | **4** | `character/hero_knight@1`、`action/knight_walk@1`、`effect/spark_burst@1`、`expression/hero_smile@1` |
| **E** 仅供测试使用 | provenance 证明是 e2e/重复导出/探针产物 | **10** | 4×`dlv_*`@2、`dlv_probe1/2`、4×`dlvdup_*` |

**为什么 C 是 0**：C 的前提是"补帧即可"。但 11 个角色资产（外加 `knight_walk`）都是**正面单姿势**，要补 walk 必须重画腿部与侧向轮廓，已经不是补帧；`knight_walk` 本身就是那条"假 walk"。所以没有一个资产落在"只差动作"这一格。

**为什么 A 是 0**：A 的前置是 descriptor 存在。`asset-index.live.json` 的 `descriptor_dirs` 是空数组，`pending_descriptor` 16 条，`usable` 0。

## 6. 关键发现（每条都有文件证据）

### 6.1 14 个版本目录只有 2 个角色造型（v1 深蓝 / v2 亮蓝）

`app\templates\character.py`：`frames` 默认 4，`bob` 默认 `[0,-1,0,1]`，`sprite.tag("idle", 1, frames, "forward")`。
像素侧验证：
- 10 个 v1 图集逐帧只有 3 个哈希值（`138FBD35F7B5`/`11C2378CCB4D`/`AF5FD45365D3`），且 `f0≡f2`（因为 bob 数组第 0、2 位都是 0）；
- 4 个 v2 图集同理，是另一组 3 个哈希（`73EC6FBB4918`/`E8406D5D702C`/`849ECCBC0890`）；
- 两组之间的唯一差别是布料配色，像素数与包围盒逐个相同。

**"4 帧动画"实际是 1 个姿势 + 3 次垂直偏移，其中 2 帧完全重复。**

### 6.2 `hero_knight` 的 4 帧只有 2 个唯一帧

`f0=f1=f3`（哈希 `EEE19F212E50`），`f2` 哈希 `1726AFA85604`。
它的帧差模式等价于 `bob=[0,0,-1,0]`（1/4 帧上浮 1 px），但 metadata 的 `params` 只记了 `frames/hair/cloth`，没记 `bob`——即这个参数**不可追溯**。它比 `dlv_*` 更"静止"。

### 6.3 `knight_walk` 的 walk 是重定时的 idle

帧内 RGBA 哈希与 10 个 v1 角色图集逐帧相同；只有 `duration` 从 `150×4` 改成 `120/120/160/120`，`tag` 从 `idle` 改名 `walk`。
**改标签不等于做动画。**

### 6.4 `hero_smile` 的 smile 是 blink

`build.py`：`draw(False)` = 睁眼，`draw(True)` = 闭眼；两帧只差 18 个位置的像素颜色（眼睛）。
`meta.frameTags.name = "smile"` 与生成逻辑矛盾。

### 6.5 catalog 的 `durations_ms` 有 3 个与该图集 JSON 不一致

| 资产 | catalog `durations_ms` | 图集 JSON `duration` |
|---|---|---|
| `action/knight_walk@1` | `null` | `120,120,160,120` |
| `effect/spark_burst@1` | `null` | `90,90,90,90` |
| `expression/hero_smile@1` | `null` | `160,160` |

这三个资产的 bundle 里 `asset.metadata` 是空对象，导出端写出的 `godot.durations_ms` 就是 `null`；importer 只是原样抄进 catalog（`godot_delivery.py` L345-347 `info.get("durations_ms")`）。
**风险**：如果下游按 catalog 读时长，会得到"无时长"，而图集 JSON 里有值。descriptor 必须只信 `clip.frame_durations_frames`（契约原文："图集里的毫秒 duration 仅为素材元数据，不参与渲染"），这条正好把问题绕开，但 catalog 字段本身该修。

### 6.6 150ms 与 30fps 整数帧不兼容

契约唯一换算公式：`毫秒→帧 floor(ms*0.03+0.5)`。

| 毫秒 | 计算 | 整数帧 | 影响的资产 |
|---|---|---|---|
| 150 | 4.5 + 0.5 | **5** | 11 个角色（4 帧 → 20 帧 idle） |
| 120 | 3.6 + 0.5 | 4 | `knight_walk` 的 f0/f1/f3 三帧 |
| 160 | 4.8 + 0.5 | **5** | `knight_walk` 的 f2、`hero_smile` 两帧 |
| 90 | 2.7 + 0.5 | 3 | `spark_burst` |
| 100 | 3.0 + 0.5 | 3 | `potion_red`、`meadow_village` |

**所有存量素材的时长都不是 30fps 整数帧的整数倍。** 迁移必须重算并留 `MS_QUANTIZED` 警告，不能把 150 直接当 4.5 帧。

### 6.7 当前 Godot 工程没有消费这些资产

- `projects\godot-asset-lab\main.tscn` 只挂了 `timeline.gd` / `world.gd`；
- `actor.gd` 的角色是 `_draw()` 里用 `draw_rect` 手画的方块人（L42 `block(-7,-16+lift,13,11,"3d92a0")`），不是 PNG；它已经是**侧视带腿部错位**（L25-29 `draw_legs()` + `stride`、L34-37 手臂 `reach`），和 32×32 正面 PNG 不是一套造型语言；
- `shot.json` 引用的是 `courier@1` / `steady@1` / `beacon@1`（`.tscn` 程序化资产）；
- 唯一加载交付资产的是 `delivery\delivery_probe.gd`（探针，`--asset` 参数逐个 `get_texture` 报 ok）。

**"16 个资产全 ok"是加载探针结论，不是生产使用结论。**

### 6.8 契约要求的 descriptor 根目录不存在

`contracts\README.md` 第六节规定路径：`E:\AnimationLab\assets\descriptors\<category>\<name>@<version>.json`。
实际 `E:\AnimationLab\assets\` 子项数 = **0**。没有任何 descriptor 被写过。

## 7. descriptor 批量迁移计划

### 7.1 不变量

1. 只迁**值得保留**的资产；E 类 10 个不写 descriptor（否则等于把测试残留升格）。
2. descriptor 只写 `clip.frame_durations_frames`，不把图集 ms 当时间真值。
3. `sum(frame_durations_frames) == actions[].frames`，`fps` 恒为 30。
4. 每个交互动作必须有 `contact_frame < frames` 且 `contact_points["hand:<action_id>"]` 存在。
5. `facing.default` 只能是 `left|right`；正面美术不允许"谎报"通过。

### 7.2 阶段

| 阶段 | 动作 | 产出 | 验收 |
|---|---|---|---|
| **P0 口径冻结** | 确认 16 ID/20 版本；确认 A/B/C/D/E 判定；确认"角色必须侧视 32×48" | 本文件 | 评审通过 |
| **P1 清场** | 按 `DELIVERY §14` 删 10 个 `dlv_*`/`dlvdup_*`（含服务端源目录、工程交付目录、outbox bundle），重跑 importer 重建 catalog | catalog 16 → 6 | `catalog.assets` 计数 = 6；`project_catalog.py` 无 e2e 残留 |
| **P2 两个 B 类先落地** | 写 `prop/potion_red@1`、`scene/meadow_village@1` 的 descriptor（`status: draft`） | 2 个 sidecar | schema 校验通过；`pending_descriptor` 6 → 4 |
| **P3 四个 D 类重制** | 先出美术（侧视 32×48 角色 / 真 walk / 真特效 / 表情贴片），交付为新版本 `v2`，再写 descriptor | 新 PNG+JSON+sidecar | `usable` 2 → 6；渲染一镜能出帧 |
| **P4 全量收口** | `asset-index` 重生成，`--strict`，`usable` 目标 = 保留资产数 | `asset-index.live.json` | `pending_descriptor = 0`，`duplicate_descriptors = 0` |

P2 可以先做、不用等 P1 删完：两个 B 类资产与 e2e 资产无依赖。

### 7.3 字段映射（图集 → descriptor）

| descriptor 字段 | 来源 | 说明 |
|---|---|---|
| `canvas.width/height` | `meta.size` 反推单帧尺寸（67×67 → 32×32） | 不能用图集整图尺寸 |
| `origin.local` / `foot_anchor` | 像素测量：内容最底行 + 双脚水平中心 | 角色实测 `[15,31]`；道具 `base_center` 实测 `[7,15]` |
| `bounds` | 内容包围盒 − 锚点 | 角色 `{-14,-28,13,0}`；药水 `{-6,-15,6,0}` |
| `facing` | 人工判定视角 | 正面资产**不得**填 `left/right` |
| `rig` | 人工定（`limb_v1`）或 `null` | 位图为 `null` 时必须逐动作给接触点 |
| `actions[].id` | `meta.frameTags[].name` | `idle` / `walk` / `burst` / `smile`（后者建议改名 `blink`） |
| `actions[].clip.frame_count` | `frames.length` | 角色 4、`hero_smile` 2、`spark_burst` 4（`prop`/`scene` 无 actions） |
| `actions[].clip.frame_durations_frames` | 图集 `duration` 换算 | 见 §6.6 表；必须整数且和 `frames` 相等 |
| `actions[].clip.sheet_png/json` | catalog 的 `sheet_png/sheet_json` | 必须是 `res://assets/delivered/...` |
| `actions[].contact_frame` | 人工标定（交互动作） | 非交互必须 `null` |
| `actions[].posture` | 人工 | `stand/crouch/overhead/none` |
| `contact_points` | 人工标定 | 键名 `hand:<action_id>` |
| `provenance.source` / `legacy_ref` | bundle manifest 的 `asset.id` + `version` | 迁移必须能追溯旧语义版本 |

### 7.4 路径与命名

```
E:\AnimationLab\assets\descriptors\<category>\<name>@<version>.json
例：E:\AnimationLab\assets\descriptors\prop\potion_red@1.json
    E:\AnimationLab\assets\descriptors\scene\meadow_village@1.json
```

目录当前不存在，P2 第一次写入时创建（本次不建）。

### 7.5 保留资产的 actions 规划

| 资产 | actions | frames | 来源换算 |
|---|---|---|---|
| `prop/potion_red@1` | 无（单帧道具） | — | `prop.body` + 空 `interaction_points` |
| `scene/meadow_village@1` | 无 | — | `scene.ground_y` 人工定标 |
| `character/*`（重制后） | `idle` | 18 | 模板 `[5,5,4,4]` |
| 同上 | `walk` | 16 | 模板 `[4,4,4,4]` |
| 同上 | `press_stand` | 36 | 模板 `[9,9,9,9]`，`contact_frame=24` |
| `action/*`（重制后） | `walk` | ≥8 | 逐帧 3-5 帧，`loop:true` |
| `effect/*`（重制后） | `burst` | 12-24 | 逐帧 2-3 帧，`loop:false` |

注意：模板的 `idle 18 帧` 是**时间轴长度**，不是姿势数。现有 4 张唯一姿势图就算铺满 18 帧，仍然是"4 姿势循环"。**帧数扩容不等于动画质量**，重制时要按 12-18 个真实姿势画。

### 7.6 验收命令

```powershell
# 1) 契约自身校验（不动资产）
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\contracts\tools\validate_contracts.py --write-registry

# 2) 重建索引，带 descriptor 目录；有 pending 就非 0 退出
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\contracts\tools\project_catalog.py `
  --catalog E:\AnimationLab\projects\godot-asset-lab\assets\delivered\catalog.json `
  --descriptor-dir E:\AnimationLab\assets\descriptors `
  --out E:\AnimationLab\contracts\validation\asset-index.live.json `
  --strict
```

通过标准：`counts.usable == 保留资产数`、`pending_descriptor == 0`、`duplicate_descriptors == 0`。

## 8. 最适合成为第一套正式角色和道具

### 8.1 角色：现在没有，必须新做；基线选 `hero_knight`

**没有一个现有资产可以当正式角色。** 三个硬条件全部不满足：侧视、walk、接触点。

而且契约模板自己就写着：`display_name = "I1 侧视角色模板（尚未生产）"`、`source = "contract template for I1 vertical slice; not a produced asset"`，注释里还说明 `clip.sheet_*` 指向的位置"当前磁盘上不存在"。
**换句话说：I1 的正式角色从来没有生产过，现有 16 个资产里没有任何一个是它的产出。**

如果必须指定一个"继承对象"，选 `character/hero_knight@1`：

- 16 个里唯一独立图集（`CEE7A679…`），不是 14 份拷贝之一；
- 命名不是 e2e 前缀，`approved.by=delivery-test`，`adopted=true`；
- 造型完整（红发、蓝甲、盾+剑），在 32×32 里五官与装备都可读；
- 项目清理规则把它列在"六类展示资产"里保留，删不得。

它的问题是结构性的、不是修图能救的：**正面视角 + 2 个唯一帧**。所以它是"重制基线"，不是"可用角色"。

**重制规格（直接照契约模板 `valid-character-bitmap-template.json`）**

| 字段 | 值 |
|---|---|
| `canvas` | 32×48 |
| `origin.anchor` / `local` | `foot_anchor` / `[16,47]` |
| `foot_anchor` | `[16,47]` |
| `bounds` | `{left:-9, top:-40, right:9, bottom:0}` |
| `facing` | `default:right`，`supported:[left,right]`，`mirror:true` |
| `rig` | `limb_v1`（`shoulder`、`arm_length`、`hand_size`、`posture_drop`）或 `null`+逐动作接触点 |
| `actions` | `idle 18f` / `walk 16f` / `press_stand 36f` |
| `default_action` | `idle` |
| 视角 | **严格侧视**（朝右基准，朝左由镜像派生） |

32×32 的现有母版高度不够：`bounds.top=-28` 只到 28 px，模板要 40 px。**画布必须从 32×32 提到 32×48。**

### 8.2 道具：`potion_red` 是最合适的第一个正式道具

理由：单帧无动画包袱、16×16 尺寸在舞台合理、8 色收敛、轮廓干净、`adopted=true`、`seed_showcase` 之一。

落地只需要一份 descriptor：

```
asset_id: prop/potion_red
version: 1
kind: prop
status: draft → approved
canvas: 16×16
origin: base_center [7,15]
bounds: {-6,-15,6,0}
facing: right / [left,right] / mirror:true
rig: null
prop.body: {left:-6, right:6, top:-15, bottom:0, solid:false}
prop.interaction_points: []
```

要让它"可交互"（被拾取），先决条件是**扩契约**：`interactionPoint.kind` 当前枚举只有 `press`/`pull`，没有 `pickup`。这是 `/1` 契约的破坏性变更，按 `README §八` 应新开 `/2` 或走登记迁移窗口，不能就地加枚举。

### 8.3 第一套组合建议

| 角色 | 道具 | 场景 | 状态 |
|---|---|---|---|
| 无（重制 `hero_knight` → 32×48 侧视） | `potion_red`（补 descriptor） | `meadow_village`（占位） | 角色=待制作，道具=可先行，场景=占位 |

最短路径：**先用 `potion_red` + `meadow_village` 跑通"一个有 descriptor 的非角色资产进渲染"，角色等重制。** 这样 I1 的产出不是零，也不会把测试资产洗成正式资产。

## 9. 只读声明与证据索引

### 9.1 本次未做的事

- 未修改 `delivered\catalog.json`、`registry.json`、任何 PNG/JSON；
- 未修改 `contracts\asset-descriptor-1.schema.json` 及任何契约；
- 未创建 `E:\AnimationLab\assets\descriptors\`；
- 未安装模型、未调用 Codex、未消耗额度；
- 未删除任何资产（清理方案只写进 §7.2 P1）。

### 9.2 证据文件

| 结论 | 证据文件 | 关键位置 |
|---|---|---|
| 16 资产 / 20 版本 | `projects\godot-asset-lab\assets\delivered\catalog.json` | `assets` 16 个键；`versions` 共 20 个 |
| usable=0 / pending=16 | `contracts\validation\asset-index.live.json` | `counts` |
| descriptor 缺失 | 同上 | `descriptor_dirs: []`、`notes` |
| e2e 溯源 | `exchange\outbox\*\manifest.json` | `asset.approved.by/note` |
| 10 个测试残留 | `02_模块交付\素材服务\交付机制_2026-12-07\DELIVERY_2026-12-07.md` | §14 |
| "10 个 dlv_*/dlvdup_*" | `00_总控\素材交付补充说明_2026-12-07.md` | 第 6 条 |
| bob 模板 | `...\service_source_2026-12-07\app\templates\character.py` | L51-57、L118-126 |
| knight_walk 像素相同 | 逐帧 RGBA 哈希（§3.3） | `138FBD35…` 等 3 组 |
| hero_smile 是 blink | `...\delivered\expression\hero_smile\v1\build.py` | `draw(blink)` |
| 工程未消费资产 | `projects\godot-asset-lab\actor.gd`、`main.tscn`、`shot.json` | `_draw()` 全程序化 |
| 30fps 换算公式 | `contracts\README.md` | §二.2 |
| descriptor 存放路径 | `contracts\README.md` | §六 第 1 条 |
| 角色重制规格 | `contracts\examples\asset-descriptor\valid-character-bitmap-template.json` | 全文 |
| 交互点只有 press/pull | `contracts\asset-descriptor-1.schema.json` | `$defs.interactionPoint.kind` |

### 9.3 复现方式（只读，可直接跑）

任取一个图集，逐帧算 RGBA 哈希与内容包围盒：

```powershell
Add-Type -AssemblyName System.Drawing
$root = "E:\AnimationLab\projects\godot-asset-lab\assets\delivered"
$json = "$root\character\dlv_184057\v1\dlv_184057_sheet.json"
$j = Get-Content -LiteralPath $json -Raw | ConvertFrom-Json
$bmp = [System.Drawing.Bitmap]::new((Join-Path (Split-Path $json) $j.meta.image))
foreach ($f in $j.frames) {
  $sb = New-Object System.Text.StringBuilder; $n = 0
  for ($y = 0; $y -lt $f.frame.h; $y++) {
    for ($x = 0; $x -lt $f.frame.w; $x++) {
      $p = $bmp.GetPixel($f.frame.x + $x, $f.frame.y + $y)
      [void]$sb.Append(("{0:X2}{1:X2}{2:X2}{3:X2}" -f $p.R, $p.G, $p.B, $p.A))
      if ($p.A -gt 0) { $n++ }
    }
  }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $h = [System.BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($sb.ToString()))).Replace('-','').Substring(0,12)
  $sha.Dispose()
  "f{0}: pixels={1} hash={2}" -f $j.frames.IndexOf($f), $n, $h
}
$bmp.Dispose()
```

预期输出（v1）：`138FBD35F7B5` / `11C2378CCB4D` / `138FBD35F7B5` / `AF5FD45365D3`，四帧着墨 488 / 498 / 488 / 478 px。
