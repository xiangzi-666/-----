# AI 导演 DSL v0.1 — 协议说明

> 状态：v0.1（最小可执行协议） · 版本：0.1 · 文档语言：简体中文
> 定位：AI 导演将剧本转化为可执行的二维像素叙事动画方案，Godot 负责实际执行。

---

## 1. 设计原则

1. **最小可执行**：v0.1 只描述当前 Godot 工程与素材服务已经能执行的内容，不预先搭建庞大语言体系。
2. **机器可解析**：纯 JSON，配套 JSON Schema（`director-dsl-v0.1.schema.json`）与语义校验器（`validator/validate.py`）。
3. **稳定可扩展**：顶层带 `dsl` + `schemaVersion` 信封；新增能力通过提升 `schemaVersion` 演进，不破坏旧文档。
4. **诚实标注**：文档中能执行与仅用于创作（暂不渲染）的能力明确分开，见第 9 节。
5. **确定性**：时间、坐标、并行动作的语义都有唯一解释，渲染结果可复现。

---

## 2. 已核实的执行环境（v0.1 的能力边界）

以下事实来自对 `E:\AnimationLab` 现有工程的检查，DSL 不得越过这些能力设计指令。

| 项 | 实际能力 | 来源 |
|---|---|---|
| 引擎 | Godot 4.7.2（`tools/Godot/Godot_v4.7.2-stable_win64_console.exe`） | Render-Shot.ps1 |
| 画布 | 逻辑分辨率 320×180（16:9），整数缩放，窗口 640×360 | project.godot |
| 渲染 | `gl_compatibility`，最近邻过滤，`snap_2d_transforms_to_pixel=true`（像素级吸附） | project.godot |
| 帧率 | 固定 30 FPS，`--fixed-fps 30`，`--write-movie` 逐帧渲染 | timeline.gd / Render-Shot.ps1 |
| 世界 | Node2D 世界，`groundY=139`，场景左右界 8~312，障碍物为阻塞矩形 | godot-contact-lab/data/scene.json |
| 角色 | 脚底锚点 `foot_anchor`，朝向 left/right，动作集 `idle / walk / press_stand / reach_touch / press_crouch / press_overhead` | actors/*.json |
| 道具 | 底座锚点 `base_center`，`interaction_points`（id、kind=press/pull、world_offset、facing、state、trigger=on_contact、occluded） | props/*.json |
| 交互 | `resolver.gd` 按「朝向 face_target + 可达高度 aim_limits + 障碍物/边界/身体碰撞」解出站位 `stand_x` 与接触帧 `contact_frame` | resolver.gd |
| 镜头 | Camera2D，`position`(x,y) + 均匀 `zoom`，支持 pan / follow / close_up | timeline.gd |
| 资产引用 | 目录 `catalog.json` 以 `资产ID@版本` 为键映射到资源路径 | catalog.json |
| 音频/字幕 | **当前无渲染路径**（Godot 与 FFmpeg 桥仅处理画面帧） | n8n/server.mjs |

结论：v0.1 的可执行核心 = **场景静态布局 + 角色/道具的移动、交互、状态变化 + 镜头运动**。音频、旁白、音效、字幕在 v0.1 仅作「创作/时间轴标注」，校验通过但不渲染。

---

## 3. 全局约定

### 3.1 时间单位：整数帧（frame）

- 全文档使用**单一全局时间轴**，单位为**帧**，0 为项目起点。
- 所有 `start`、`end`、`duration` 均为**非负整数帧**。
- 换算：`1 秒 = fps 帧`。v0.1 固定 `fps = 30`。
- `duration = 0` 表示**瞬时事件**（该帧立即生效并持续到被下一事件改变）。
- 不支持小数帧、子帧采样；非 30 FPS 列入未确定项。

### 3.2 坐标单位：画布逻辑像素（px）

- 单位 = 画布逻辑像素（默认 320×180）。
- 原点在**左上角**，x 向右为正，y 向下为正（与 Godot 2D 一致）。
- 位置为**锚点**：角色锚点 = 脚底中心 `foot_anchor`；道具锚点 = 底座中心 `base_center`。
- 渲染开启像素吸附，坐标最终取整到像素（浮点仅作插值中间值）。
- v0.1 不支持垂直位移（跳跃/攀爬），角色/道具的 `y` 恒等于场景 `groundY`。

### 3.3 帧率处理

- `project.fps` 固定为 `30`；校验器拒绝其他值。
- 连续动作的插值规则：给定起点值 `a`、终点值 `b`、事件 `start`、`duration`，在帧 `f`（`start ≤ f < start+duration`）处：
  `t = (f - start) / duration`，线性插值 `a + (b - a) * t`，结果四舍五入到整数像素。
  （与现有 `timeline.gd` 的 `lerpf` + `roundi` 一致。）
- `easing` 在 v0.1 仅支持 `"linear"`；曲线缓动列入未确定项。

### 3.4 并行动作规则

- 同一镜头（shot）内的所有事件**默认并行**：帧窗口 `[start, start+duration)` 有重叠即同时发生。
- **确定性约束**：同一镜头内，**不允许两个事件以重叠的帧窗口作用于同一 `subject`**（否则同一主体同一时刻存在两个互相冲突的指令，无法确定执行顺序）。
- 不同 `subject` 的事件天然并行，无顺序要求。
- 瞬时事件（`duration=0`）作用于同一 `subject` 时，若 `start` 相同则按其在 `events` 数组中的先后顺序覆盖（后者生效）。

### 3.5 朝向（facing）

- 取值：`"left"` | `"right"`。
- 交互事件要求「面向目标」，由 `resolver.gd` 的 `face_target` 语义决定（`facing` 需匹配道具交互点的 `facing`，见第 6.3 节）。

### 3.6 资产 ID 与版本引用

- 每个角色/道具对象包含独立字段 `assetId` 与 `assetVersion`。
- 运行时按 `assetId@assetVersion` 拼接为素材服务 `catalog.json` 的键，例如 `"assetId": "fx_actor_A1", "assetVersion": "1.0.0"` → 键 `fx_actor_A1@1.0.0`。
- DSL 文档**不内嵌**资源路径；路径解析完全交给素材服务，避免导演层耦合文件系统。

---

## 4. 文档结构

```
director 文档
├─ dsl            "director-dsl"（固定）
├─ schemaVersion  "0.1"（固定）
├─ kind           "document" | "patch"
├─ project        项目与剧本信息
├─ scenes[]       场景定义（静态世界）
├─ timeline[]     镜头序列（时间轴与事件调度）
└─ base / replace 仅 patch 文档使用
```

### 4.1 信封

```json
{
  "dsl": "director-dsl",
  "schemaVersion": "0.1",
  "kind": "document",
  "project": { },
  "scenes": [ ],
  "timeline": [ ]
}
```

### 4.2 `project` — 项目及剧本信息

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 项目唯一标识 |
| `title` | string | 是 | 项目标题 |
| `fps` | 30 | 是 | 帧率（v0.1 仅 30） |
| `width` | int | 是 | 画布宽（默认 320） |
| `height` | int | 是 | 画布高（默认 180） |
| `script` | object | 否 | 剧本元信息（`title` / `summary` / `beats[]`），不参与渲染 |

---

## 5. 场景定义 `scenes`

一个场景 = 一个静态世界（角色、道具、障碍物的初始摆放）。多个镜头可复用同一场景（「不同镜头观察同一个世界」）。

```json
{
  "id": "station-night",
  "name": "车站·夜",
  "width": 320,
  "height": 180,
  "groundY": 139,
  "bounds": { "left": 8, "right": 312 },
  "backdrop": "#131b38",
  "actors": [ ],
  "props": [ ],
  "obstacles": [ ]
}
```

| 字段 | 说明 |
|---|---|
| `id` | 场景唯一标识，镜头 `scene` 字段引用它 |
| `groundY` | 地面高度（默认 139），角色/道具 `y` 恒等于它 |
| `bounds` | 角色可活动水平范围 `[left, right]`（默认 8~312） |
| `backdrop` | 背景底色 `#RRGGBB`，v0.1 仅作标注（当前世界为程序化绘制，未参数化） |
| `actors` / `props` / `obstacles` | 三类对象，见下 |

### 5.1 角色 `actors[]`

```json
{
  "id": "courier",
  "name": "信使",
  "assetId": "fx_actor_A1",
  "assetVersion": "1.0.0",
  "position": { "x": 72, "y": 139 },
  "facing": "right",
  "state": { "action": "idle" }
}
```

- `position`：脚底锚点世界坐标；`y` 必须等于 `groundY`。
- `state.action`：初始动作，取自素材服务的角色 `actions` 列表（如 `idle`、`walk`）。

### 5.2 道具 `props[]`

```json
{
  "id": "beacon",
  "name": "信标",
  "assetId": "fx_prop_P1",
  "assetVersion": "1.0.0",
  "position": { "x": 220, "y": 139 },
  "facing": "right",
  "state": { "signal": "off" }
}
```

- `position`：底座中心锚点；`y` 恒等于 `groundY`。
- `state.signal`：`"on"` / `"off"`；`state.color`：可选 `#RRGGBB`。

### 5.3 环境对象 `obstacles[]`

```json
{ "id": "crate", "rect": [206, 128, 228, 139], "blocking": true }
```

- `rect`：`[left, top, right, bottom]`，与世界坐标同单位。
- `blocking`：是否阻挡移动/交互（`resolver.gd` 据此判定 `BLOCKED_BY_OBSTACLE`）。
- v0.1 中障碍物**静态**；对障碍物的 `set_state`（如移除阻挡）已进 Schema，但执行器尚未实现，见第 9 节。

---

## 6. 时间轴与事件调度 `timeline`

`timeline` 是**有序镜头序列**。镜头之间按 `start` 升序且互不重叠；镜头内部的事件并行执行。

```json
{
  "id": "shot-01",
  "scene": "station-night",
  "start": 0,
  "end": 300,
  "intent": "建立场景，信使进场并点亮信标",
  "emotion": "平静",
  "camera": [ ],
  "events": [ ],
  "media": { "audio": [ ], "subtitle": [ ] }
}
```

| 字段 | 说明 |
|---|---|
| `scene` | 引用 `scenes[]` 中的场景 id |
| `start` / `end` | 绝对帧区间 `[start, end)`；镜头内所有 cue 必须完全落在其中 |
| `intent` | 镜头叙事目的（不渲染） |
| `emotion` | 情绪表达（不渲染） |
| `camera` | 镜头运动序列 |
| `events` | 角色/道具/环境事件序列 |
| `media` | 音频与字幕标注 |

### 6.0 状态连续性（不同镜头观察同一个世界）

同一场景被多个镜头引用时，**世界是持久的**：角色/道具的位置、朝向、状态在**连续引用同一 `scene` 的镜头之间向前延续**；镜头切换只改变观察方式（摄像机），不重置世界。

- 镜头切换到**新场景**时，该场景的对象从其在 `scenes[]` 中的初始布局开始。
- 镜头之间若存在时间空隙，对象保持最后状态（静止）。
- 因此跨镜头的连续动作可以自然拆分为多个镜头：前一镜头把角色走到位，后一镜头（同场景）直接在其位置继续交互。

### 6.1 事件通用字段

```json
{
  "id": "walk-to-beacon",
  "subject": "courier",
  "start": 45,
  "duration": 87,
  "type": "move",
  "to": { "x": 282, "y": 139 },
  "facing": "right",
  "when": { "after": ["intro-idle"] }
}
```

| 字段 | 说明 |
|---|---|
| `subject` | 作用对象 id（必须存在于该镜头 `scene` 中） |
| `start` / `duration` | 绝对帧与持续帧数；`duration=0` 为瞬时 |
| `type` | `move` \| `interact` \| `set_state` |
| `when` | 可选触发条件，见第 6.4 节 |

### 6.2 事件类型一：`move`（移动）

角色从当前位置走到 `to`，持续 `duration` 帧，按 3.3 节线性插值。

```json
{ "id": "w", "subject": "courier", "start": 45, "duration": 87,
  "type": "move", "to": { "x": 282, "y": 139 }, "facing": "right" }
```

- `to.y` 必须等于 `groundY`（无垂直位移）。
- `facing`：可选，移动时同时转向（等价于并发的瞬时 `set_state {facing}`）。
- `easing`：可选，v0.1 仅 `"linear"`。

### 6.3 事件类型二：`interact`（交互）

角色与道具交互。导演给出「谁 + 哪个道具 + 哪个交互点 + 交互类型」，具体动作由 `resolver.gd` 解出（自动选择可达动作并计算站位与接触帧）。

```json
{ "id": "press", "subject": "courier", "start": 132, "duration": 70,
  "type": "interact", "target": "beacon", "point": "button_R", "kind": "press" }
```

| 字段 | 说明 |
|---|---|
| `target` | 道具 id（必须在该镜头 `scene` 中） |
| `point` | 道具 `interaction_points[].id`（如 `button_R`） |
| `kind` | `press` \| `pull`，默认取交互点自身 `kind` |
| `pose` | 可选，显式指定动作 id（如 `press_stand`）；省略时由 resolver 按优先级自动选择 |

映射关系（与 `resolver.gd` 一一对应）：`point` 决定交互点世界坐标与**接近侧** `point.facing`（`left`=从道具左侧接近，`right`=从道具右侧接近）；`subject.facing` 是视觉朝向，应指向目标道具（即与 `point.facing` **相反**：站在左侧的角色面向右，交互左侧点）；`kind`（若给）必须匹配 `point.kind`；交互点 `occluded=true` 时不可交互；站位 `stand_x` 与接触帧 `contact_frame` 由 resolver 计算。

### 6.4 事件类型三：`set_state`（状态变化，瞬时）

改变对象的 `state` 字段。`duration` 固定为 0，瞬时生效并持续。

```json
{ "id": "light", "subject": "beacon", "start": 150, "duration": 0,
  "type": "set_state", "state": { "signal": "on", "color": "#ffbf73" } }
```

- 道具：`{ "signal": "on"|"off", "color": "#RRGGBB" }`
- 角色：`{ "action": "idle" }`（等价于切动作/姿态）
- 障碍物：`{ "blocking": false }`（v0.1 仅 Schema 支持，执行器未实现）

### 6.5 触发条件 `when`

`when` 为可选；缺省表示到 `start` 帧即无条件执行。

```json
"when": {
  "after": "intro-idle",
  "state": { "subject": "beacon", "field": "signal", "equals": "on" }
}
```

| 字段 | 说明 | v0.1 执行状态 |
|---|---|---|
| `after` | 字符串或数组，引用**同镜头内**先行事件 id；被引用事件结束后本事件才生效 | 可执行（纯顺序依赖） |
| `state` | 对象状态谓词：`subject` 的 `field` 等于 `equals` 时生效 | 仅创作标注（执行器未实现状态机） |

v0.1 的条件是**确定性脚本条件**，非交互式触发；交互式/运行时事件监听列入未确定项。

---

## 7. 镜头 `camera`

镜头 cue 的 `action` 四选一：`fixed` / `pan` / `follow` / `close_up`。同一镜头内 camera cue **不得重叠**（镜头是单一设备）。

```json
{ "id": "cam-a", "start": 0, "duration": 45, "action": "pan",
  "from": { "x": 160, "y": 90 }, "to": { "x": 178, "y": 90 } }
```

| action | 必填参数 | 语义 |
|---|---|---|
| `fixed` | `position` | 固定机位 |
| `pan` | `from`, `to` | 从 `from` 平移到 `to`（线性） |
| `follow` | `target` | 跟随 `target`（角色 id），可用 `offset` 偏移、`clamp` 限位 |
| `close_up` | `position`, `zoom` | 特写：固定到 `position` 并放大 `zoom` 倍 |

`zoom` 为均匀缩放（Godot `Camera2D.zoom = Vector2(z,z)`），v0.1 无摄像机旋转。

---

## 8. 媒体 `media`（旁白 / 音效 / 字幕）

`media` 位于镜头内，`start`/`duration` 为绝对帧。**v0.1 仅创作标注，不渲染**（当前无音频/字幕渲染路径）。

```json
"media": {
  "audio": [
    { "id": "nar-01", "start": 0, "duration": 80, "type": "narration",
      "src": "audio/narration_01.ogg", "text": "深夜的车站……", "volume": 1.0 }
  ],
  "subtitle": [
    { "id": "sub-01", "start": 0, "duration": 80, "text": "深夜，信使抵达车站。" }
  ]
}
```

- `audio.type`：`narration`（旁白）| `sfx`（音效）| `music`（音乐）。
- `audio.src`：素材服务中的音频资源引用；音频目录尚未建立，实际路径待素材服务补充。
- `subtitle.text`：字幕文本，与画面帧区间对齐。

---

## 9. 可执行 vs 仅创作（v0.1 状态矩阵）

| 能力 | 执行状态 |
|---|---|
| 场景静态布局（角色/道具/障碍物初始摆放） | ✅ 可执行 |
| 资产 `assetId@assetVersion` 引用与选择 | ✅ 可执行 |
| 角色移动 `move`（水平线性） | ✅ 可执行 |
| 角色—道具交互 `interact`（resolver 解站位/接触帧） | ✅ 可执行 |
| 状态变化 `set_state`（道具信号、角色动作、朝向） | ✅ 可执行 |
| 镜头 `fixed/pan/follow/close_up` | ✅ 可执行 |
| 多对象并行（不同 subject 帧窗口重叠） | ✅ 可执行 |
| 条件 `when.after`（事件顺序依赖） | ✅ 可执行 |
| 条件 `when.state`（状态谓词触发） | 🟡 仅创作（执行器未实现状态机） |
| 障碍物 `set_state`（移除/关闭阻挡） | 🟡 仅创作（执行器未实现动态障碍） |
| 音频 / 旁白 / 音效 / 字幕 | 🟡 仅创作（无渲染路径） |
| `backdrop` / 环境对象（灯光、天气、图层） | 🟡 仅标注（世界程序化绘制，未参数化） |
| 角色—角色交互（物理接触） | 🔴 未支持（resolver 仅角色—道具） |
| 垂直位移 / 跳跃 / 攀爬 | 🔴 未支持 |
| 曲线缓动 / 非 30 FPS / 小数帧 | 🔴 未支持 |

---

## 10. 局部修改与预演 `patch`

### 10.1 预演

镜头是**自包含的预演单元**：一个镜头内 `camera` + `events` + `media` 的帧全部落在 `[start, end)`，场景静态布局独立。预演某一镜头 = 取该镜头 + 其 `scene`，渲染 `[start, end)` 片段即可，无需全片。

### 10.2 局部修改（patch 文档）

`kind = "patch"` 的文档只携带**要替换的部分**，指向基础文档：

```json
{
  "dsl": "director-dsl",
  "schemaVersion": "0.1",
  "kind": "patch",
  "base": "examples/01-lantern-station-single-shot.json",
  "replace": {
    "scenes": [ { "id": "station-night", "actors": [ ], "props": [ ] } ],
    "timeline": [ { "id": "shot-01", "scene": "station-night", "start": 0, "end": 220, "camera": [ ], "events": [ ] } ]
  }
}
```

| 字段 | 说明 |
|---|---|
| `base` | 基础文档的相对路径 |
| `replace.project` | 可选，整体替换 project |
| `replace.scenes[]` | 按 `id` 替换同名场景 |
| `replace.timeline[]` | 按 `id` 替换同名镜头 |

语义：合并时按 `id` 匹配替换；未列出的部分保持基础文档不变。v0.1 的局部修改粒度 = **整个场景 / 整个镜头 / 整个 project**；更细粒度的字段级补丁（JSON Patch）列入未来扩展。

---

## 11. 未确定 / 暂缓内容

以下内容在 v0.1 **有意不定义**，留待后续版本（见 `EXTENSION.md`）：

1. 全局轨道（跨镜头连续动作）——当前事件必须落在单个镜头内。
2. 角色—角色交互的物理接触与站位解算。
3. 垂直位移、跳跃、攀爬、重力。
4. 曲线缓动（ease-in/out 等）与自定义插值。
5. 非 30 FPS、小数帧、子帧采样。
6. 状态机与交互式触发（`when.state` 的运行时求值）。
7. 动态环境：灯光、天气、图层、TileSet 世界。
8. 音频/字幕的实际渲染与素材服务音频目录。
9. 字段级局部修改（JSON Patch）。
10. 资产版本锁定策略与自动解析（当前由素材服务 `catalog.json` 决定）。
11. 摄像机旋转、倾斜、多机位混合、景深。
12. 渲染输出规格（分辨率、编码、时长）——当前由 `Render-Shot.ps1` 参数决定，未纳入 DSL。

---

## 12. 校验与测试

- **Schema 校验**：`director-dsl-v0.1.schema.json`（JSON Schema Draft 2020-12）。
- **语义校验**：`validator/validate.py`（纯 Python 标准库，无第三方依赖）。支持：
  - JSON 语法解析错误；
  - 信封 / 帧率 / 坐标 / 时间区间 / 引用一致性 / 并行动作重叠 / 镜头重叠 等语义检查；
  - 可选 `--catalog <路径>` 校验资产引用是否存在。
- **测试**：`tests/run_tests.py` 遍历 `examples/`、`tests/valid/`、`tests/invalid/` 并断言结果。

运行方式：

```powershell
python E:\AnimationLab\director-spec\validator\validate.py <文档.json>
python E:\AnimationLab\director-spec\tests\run_tests.py
```

---

## 13. 与现有系统的映射

| DSL 概念 | Godot / 素材服务落点 |
|---|---|
| `project.fps/width/height` | `project.godot` 视口与 `--fixed-fps 30` |
| `scene.groundY/bounds` | `data/scene.json` 的 `ground_y` / `scene_left` / `scene_right` |
| `scene.obstacles[].rect/blocking` | `data/scene.json` 的 `obstacles` |
| `actor.assetId@assetVersion` | `data/catalog.json` 的 `actor` 键 |
| `actor.position/facing` | 角色 `foot_anchor` 世界坐标 + `facing` |
| `actor.state.action` | 角色 `actions[]` |
| `prop.assetId@assetVersion` | `data/catalog.json` 的 `prop` 键 |
| `prop.state.signal/color` | 道具信号灯（`set_signal`） |
| `event.move` | `timeline.gd` 的 `lerpf` 水平位移 + `walk` |
| `event.interact` | `resolver.gd` 的 `resolve(actor, prop, point, side, {kind, action})` |
| `event.set_state` | 道具 `set_signal` / 角色 `set_pose` |
| `camera.*` | `Camera2D.position/zoom` + pan/follow/close_up |
