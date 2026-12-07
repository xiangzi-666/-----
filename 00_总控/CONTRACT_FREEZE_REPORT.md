# 抖音 AI 动画生产系统 · I0 统一技术契约冻结报告

- 阶段：I0（契约冻结）
- 日期：2026-12-07
- 真实工程根：`E:\AnimationLab`
- 契约目录：`E:\AnimationLab\contracts`
- 审计依据：`E:\抖音流水线\PROJECT_AUDIT_REPORT.md`
- 判定：**G0 契约门通过**（18/18 用例、5 个 Schema 元校验通过、DSL 0.1 正向编译样例通过）

---

## 0. 结论先说

1. **四份契约已冻结为可执行文件，不是文档约定。** 每份都有 Draft 2020-12 元校验、有效/无效示例、以及 JSON Schema 表达不了的跨字段语义校验（帧算术、引用完整性、哈希复算、描述符与 IR 对账）。
2. **三处根冲突已被结构性解决，而不是改名绕过。** 资产目录与 DSL validator 的不兼容，用一个投影适配器解决，并且用**未改一行的原 `validate.py`** 跑通了正向样例；整数版本与语义化版本的冲突，判定整数为唯一真值、semver 只允许留在 `provenance.legacy_ref`；帧/秒/毫秒三制，判定整数帧为唯一时间真值，秒与毫秒只作边界换算并强制留下量化警告。
3. **两个必须承认的现状没有被掩盖。** 交付目录 16 个资产，**16/16 没有 asset-descriptor sidecar**，所以今天任何 DSL/IR 都无法引用它们——契约解决了"怎么描述"，没解决"有没有描述"，后者是 I1 的内容工作。Codex 的 DirectorPlan 是散文，**不能单独编译**，必须配一份显式 binding；报告给出了逐字段映射和拒编规则，而不是让编译器猜。
4. **G0 是契约门，不是渲染门。** 2D 渲染器仍在 `draw_rect`、headless 仍可能出 64×64 空视口（审计 X-04 / X-15），这些不在本轮修复范围，本轮只保证"接口长什么样、谁写谁读、什么算合法"。

---

## 1. 冻结的基线（唯一值，不接受第二种）

| 项 | 冻结值 | 证据/落点 |
|---|---|---|
| 唯一 2D Godot 工程 | `E:\AnimationLab\projects\godot-asset-lab` | `project.godot`：`viewport_width=320`、`viewport_height=180`、`stretch/mode="viewport"`、`scale_mode="integer"`、`default_texture_filter=0`（nearest）、`snap_2d_transforms_to_pixel=true` |
| 唯一 live data root | `E:\AnimationLab` | 契约内所有绝对路径都在此根下 |
| 冷备份 | `E:\抖音流水线\data` | 只读冷备，**不是**运行数据根；本轮不迁移、不双写 |
| 资产 ID | `category/name@int` | `asset-descriptor/1` 的 `assetId` + `version`；`production-ir/1` 的 `asset_ref` 正则 |
| 时间基准 | 30fps，整数帧，区间 `[start, end)` | IR 与 manifest 均只接受整数帧；质量档 `frame_rate.time_base=integer_frame` |
| 画布基准 | 320×180（16:9），最近邻，整数倍缩放 | IR `render.spec` 与场景 `stage` 为 `const`；质量档 `canvas` |
| Godot | 4.7.2 | IR `render.engine.version` 与 manifest `engine.version` 为 `const` |
| 帧文件 | `frame%08d.png`，RGBA8 | Godot `--write-movie` 实测产出 `frame00000132.png`（8 位） |
| 交付编码 | h264 / yuv420p / 30fps / 整数倍放大（默认 3×=960×540） | 质量档 `encoding` + `QC-OUT-*` |

### 1.1 契约流（谁产出、谁消费）

```text
asset-service ──(asset-descriptor/1)──┐
                                      ▼
DSL 0.1 ─┐                     dsl-compiler (I2) ──(production-ir/1)──▶ godot-asset-lab
DirectorPlan + binding ─┘                                                     │
                                                                              ▼
                                                                    (render-manifest/1)
                                                                              │
                                        video-service ──▶ outputs[] ───────────┤
                                                                              ▼
                                        quality-profile ──▶ quality-report/1 ──▶ review / n8n
```

---

## 2. 四份正式契约（唯一引用路径）

| 契约 | 绝对路径（唯一） | `$id` | sha256 | 版本/状态 |
|---|---|---|---|---|
| `asset-descriptor/1` | `E:\AnimationLab\contracts\asset-descriptor-1.schema.json` | `https://animationlab.local/schemas/asset-descriptor-1.schema.json` | `594ed31c1241bff0533d32c3894e32b2cddecd514d01a21d10459d8e1a8a32e8` | 1.0.0 / frozen |
| `production-ir/1` | `E:\AnimationLab\contracts\production-ir-1.schema.json` | `https://animationlab.local/schemas/production-ir-1.schema.json` | `a7e68ba8fdb0cc551b360317460b7a9b1fb331ee3027a007e575ba20b7c84ec7` | 1.0.0 / frozen |
| `render-manifest/1` | `E:\AnimationLab\contracts\render-manifest-1.schema.json` | `https://animationlab.local/schemas/render-manifest-1.schema.json` | `07193e8cbd1ef6f801a15005f42dfd4c9efffb60361385e6629dc9a07581ffd7` | 1.0.0 / frozen |
| `quality-profile-pixel-animation-v1` | `E:\AnimationLab\contracts\quality-profile-pixel-animation-v1.json` | `https://animationlab.local/schemas/quality-profile-pixel-animation-v1.json` | `f290832da9e4e4779253c128ea367716c216613c33321f2f2ed026bd8b56254e` | 1.0.0 / frozen |
| 元校验器（非契约） | `E:\AnimationLab\contracts\_meta\quality-standard-1.schema.json` | `.../_meta/quality-standard-1.schema.json` | `cb979e519e869b58fef060b53c2bfe2d06a37b4bd26aba888f847953539c1eef` | 1.0.0 / frozen |

登记文件：`E:\AnimationLab\contracts\contract-registry.json`（含写入方/读取方/阶段，供机器读取）。
说明文档：`E:\AnimationLab\contracts\README.md`。

### 2.1 各模块未来只能引用这一条路径

| 模块 | 唯一契约 | 用法 | 启用阶段 |
|---|---|---|---|
| 素材服务 asset-service | `E:\AnimationLab\contracts\asset-descriptor-1.schema.json` | 新增交付时写 sidecar（不改生成器） | I1 回填 / I3 自动写 |
| Godot 资产加载器 | 同上 | 读 `actions` / `contact_points` / `bounds` / `foot_anchor` | I3 |
| DSL 编译器 | 同上 + `...\production-ir-1.schema.json` | 读描述符、写 IR | I2 |
| Godot 渲染器 | `...\production-ir-1.schema.json` | 唯一渲染输入，不再理解创作语义 | I3 |
| Godot 渲染器 | `...\render-manifest-1.schema.json` | 写帧、状态、帧根哈希 | I3 |
| 视频服务 | 同上 + `...\quality-profile-pixel-animation-v1.json` | 回填 `outputs[]`、取编码参数 | I3 |
| 评审服务 | `...\quality-profile-pixel-animation-v1.json` + `...\render-manifest-1.schema.json` | 产出 `quality-report/1`、读渲染证据 | I4 |
| n8n | `...\render-manifest-1.schema.json`（`status.state`）+ `...\production-ir-1.schema.json`（`timeline`） | 门禁与编排，不写契约文件 | I4 |
| Codex 导演 Agent | 不直接引用 | 只输出 DirectorPlan；由编译器 + binding 适配（见 §4.4） | I2 |
| `E:\抖音流水线\data` | 不引用 | 冷备，不参与运行 | — |

---

## 3. 冲突裁决（逐条对应审计登记册）

| 审计 ID | 冲突 | 裁决 | 为什么不是"改名" |
|---|---|---|---|
| **X-10 / X-03** | delivered catalog 是 `{assets:{...versions}}`，DSL validator 只认 `{actor:{key:path}, prop:{...}}` | 新增**投影适配器** `contracts/tools/project_catalog.py`：保留版本树，派生扁平表；索引根级直接放 `actor/prop/scene/action` 表，validator 无需改 | 两侧结构都保留，靠“派生视图”桥接；改名只能二选一，会丢掉版本树或丢掉 validator |
| **X-03** | `fx_actor_A5@1.0.0` vs `character/hero_knight@1` | 唯一 ID = `category/name@int`；语义化版本只允许出现在 `provenance.legacy_ref`；迁移只允许 `X.0.0 → X`，`1.2.0` 这类必须重新发版，不许截断 | 整数是交付序号，semver 是兼容性承诺，语义不同；截断 `1.2.0→1` 会把两个不同资产合并 |
| **X-09** | DSL 帧、Codex 秒、评审毫秒 | 整数帧为唯一真值；秒→帧 `floor(s*30+0.5)`；毫秒→帧 `floor(ms*0.03+0.5)`；帧→毫秒 `floor(f*1000/30+0.5)` 仅供显示；累计量必须累加**帧**而非秒 | 三种单位若各自保留真值，必然漂移；只保留一种并强制告警才是收敛 |
| **X-12 / X-13** | 3 套编码、2 套 QC、Godot 与 video-service 规格不一致 | 规格冻结进 `production-ir.render.spec` 与质量档；manifest 承载 `pattern/input_fps/canvas/scale_mode` 证据；新增 `frames.service_dir` 解决 video-service 只收数据根内相对路径的问题 | 不是统一参数值那么简单：文件名位宽、输入帧率默认值、路径根三者任一错都会静默产出错片 |
| **X-05** | Codex DirectorPlan 是散文（`characters: string[]`、`durationSeconds`、`action` 散文） | DirectorPlan **不能单独编译**；必须配 `plan-binding`（6 张显式映射 + `unbound[]`），未登记即拒编 `PROSE_UNBOUND` | 散文到坐标/事件没有任何确定性算法；硬编“关键词猜意图”就是把不可复现塞进管线 |
| 新增 C-06 | 现有 DSL 样例 `01-lantern-station-single-shot.json` 场景宽 400，project 宽 320，validator 却放行 | IR 强制 `stage == canvas == 320×180`，不等即 `STAGE_MISMATCH`；该样例需重写为 320 舞台或标为 legacy 非生产样例 | 400 宽舞台在 320 画布上必然裁切或缩放，二者都会改变构图，不能默认放行 |
| 新增 C-07 | DSL 道具 `state:{signal,color}` vs 描述符 `states[].tint` | 颜色默认来自描述符 `tint`；逐镜覆盖只允许写进已声明的 `state.fields`，不得凭空造字段 | 逐镜颜色和资产状态色是两种来源，混用会导致同一资产两种颜色真值 |
| 新增 C-08 | 评审报告用毫秒与 `artifact_id`，与帧/任务 ID 对不上 | 评审时间字段标注 `derived_from_frame`；报告必须带 `render_task_id` + `ir_sha256` 才能回指（I4 落地） | 毫秒无法无损回推帧号；没有任务 ID 的评审无法进入门禁 |
| **X-14** | 项目 `data` 与 live 分叉 | 契约只承认 `E:\AnimationLab`；`E:\抖音流水线\data` 只读；本轮不迁移、不双写 | 迁移属于运行数据操作，I0 明确不做 |
| **X-16** | 16 资产里 10 个测试角色、1 个真实角色 | 量化现状：**16/16 缺 descriptor**；契约给出 sidecar 形状与校验，I1 负责补齐 | 契约不能凭空造接触点；伪造 `contact_points` 比缺失更危险 |

### 3.1 G0 明确**不**修复的项（避免过度宣称）

`X-01`（3D 执行器错位）、`X-02`（无编译器）、`X-04`（2D 引擎不渲染位图）、`X-06`（导演 API 端口/路径/鉴权）、`X-07`（评审运行时不存在）、`X-08`（评审回传结构化反馈）、`X-11`（四套任务存储）、`X-15`（headless 空视口）、`X-17..X-20`（文档/CI/入口/持久化）。

这些属于 I2–I4 的工程实现，本轮只把它们的**输入输出形状**钉死。

---

## 4. 字段映射表

> 约定：**原样** = 值不变、语义不变；**断言** = 必须等于冻结值，否则拒编；**派生** = 编译器计算后必写；**丢弃** = 不进入 IR，但源文档哈希仍在 `provenance.source.sha256` 里可追溯；**需 binding** = 无法从源文档确定，必须显式登记。

### 4.1 DSL v0.1 → production-ir/1

| # | DSL v0.1 字段 | IR 字段 | 规则 |
|---|---|---|---|
| 1 | `dsl` / `schemaVersion` / `kind` | `ir` / `ir_version` / `provenance.source_kind` | 常量映射：`director-dsl`+`0.1`+`document` → `production-ir/1`+`1`+`dsl-0.1` |
| 2 | `project.id` | `project.id` | 原样 |
| 3 | `project.title` | `project.title` | 原样 |
| 4 | `project.fps` | `project.fps` | 断言 30；否则 `FPS_MISMATCH` |
| 5 | `project.width` / `height` | `project.canvas` | 断言 320×180；不做缩放/裁切，否则 `CANVAS_MISMATCH` |
| 6 | `project.script.{title,summary,beats}` | — | 丢弃（创作元数据，无执行语义） |
| 7 | `scenes[].id` | `scenes[].id` | 原样 |
| 8 | `scenes[].name` | — | 丢弃（显示名） |
| 9 | `scenes[].width` / `height` | `scenes[].stage` | 断言 320×180；否则 `STAGE_MISMATCH` |
| 10 | `scenes[].groundY` | `scenes[].ground_y` | 原样（0..179） |
| 11 | `scenes[].bounds.{left,right}` | `walk_bounds.{left,right}` | 原样 |
| 12 | `scenes[].backdrop` | `backdrop.color` 或 `backdrop.asset_ref` | `#RRGGBB` → color；资源引用 → asset_ref，且必须解析为 `scene/*` 资产 |
| 13 | `scenes[].actors[].id` | 实例 `id` | 原样；同一场景内 actor+prop 实例 id 必须唯一 |
| 14 | `scenes[].actors[].assetId` + `assetVersion` | `assets[].ref` + `version` | `ref = assetId@int(assetVersion)`；`assetVersion` 必须是规范十进制串（`^[1-9][0-9]*$`） |
| 15 | `scenes[].actors[].position` | `position` | 原样；`y` 必须等于 `groundY`，否则 `GROUND_MISMATCH` |
| 16 | `scenes[].actors[].facing` | `facing` | 原样 |
| 17 | `scenes[].actors[].state.action` | `initial_action` | 必须存在于描述符 `actions[]` |
| 18 | `scenes[].props[].state.{signal}` | `initial_state` | v0.1 道具状态只有 `signal`，取其值作为初始状态 id；必须是描述符 `states[].id` |
| 19 | `scenes[].obstacles[]` | `obstacles[]` | 原样；`rect` 顺序 `[left,top,right,bottom]` |
| 20 | `timeline[].{id,scene,start,end}` | `shots[].{id,scene_id,start_frame,end_frame}` | 原样；v0.1 的 `end` 本来就是排他上界，语义一致（这是少数允许直接对应的字段） |
| 21 | `timeline[].intent` | `shots[].intent` | 原样 |
| 22 | `timeline[].emotion` | — | 丢弃（无可执行语义） |
| 23 | `camera[].{id,start,duration,action}` | `camera.cues[].{id,start_frame,duration_frames,mode}` | `pan/follow/close_up/fixed` 一一对应 |
| 24 | `camera[].{from,to}`（pan） | `cues[].{from,to}` | 原样；`zoom` 缺省填 1 |
| 25 | `camera[].{target,offset,clamp}`（follow） | `cues[].{target,offset,clamp}` | 原样；`target` 必须是本场景 actor 实例 id |
| 26 | `camera[].{position,zoom}`（close_up） | `cues[].{position,zoom}` | 原样；`zoom` 必填 |
| 27 | `camera[].position`（fixed） | `cues[].position` | 原样 |
| 28 | `events[].{id,subject,start,duration}` | `events[].{id,subject,start_frame,duration_frames}` | 原样；`end_frame` 派生 |
| 29 | `events[].type="move"` | `kind="move"` | `to`→`to`；`from` = 该主体上一事件终点（首个取实例 `position`）；`to.y` 必须等于 `ground_y` |
| 30 | `events[].type="interact"` | `kind="interact"` | `target`→`interact.prop`；`point`→`interact.point`；`kind`(press/pull) 必须与描述符交互点 `kind` 一致；`pose`→`action_id`（缺省由 resolver 在满足 `requirements` 的动作中选） |
| 31 | —（解算） | `interact.{contact_frame,stand_x,point_world}` | 派生：`contact_frame = start_frame + action.contact_frame`；`point_world = prop.position + point.world_offset`（朝左镜像 x 取反）；`stand_x = point_world.x − contact_point.x`；误差 >1px 拒编 |
| 32 | `events[].type="set_state"` | `kind="set_state"` | `state{k:v}` → `state.fields[{field,value}]`；`duration_frames` 强制 0 |
| 33 | `events[].facing` | `facing` | 原样；同时写入 `facing` 通道 |
| 34 | `events[].easing` | `tracks[].interp` | v0.1 只允许 `linear`，映射为 `linear`；区间保持值为 `hold`，离散切换为 `step` |
| 35 | `events[].when.after` | —（编译期解析） | 同镜头先行事件 id（可数组）；`start_frame = max(原 start, 所有被引用事件 end_frame)`；被推迟时写 `WHEN_RESOLVED` 警告 |
| 36 | `events[].when.state` | —（编译期判定） | v0.1 执行器**没有状态机**（DSL_SPEC §6.5 标注“仅创作”）；静态恒真可折叠为无条件并写 `WHEN_RESOLVED`，否则拒编 `STATE_PREDICATE_UNSUPPORTED`，不允许静默丢弃 |
| 37 | —（派生） | `events[].end_frame` | `start_frame + duration_frames`，必须落盘并强制校验 |
| 38 | —（派生） | `sync[]` | 每个 `interact.contact_frame` 生成一条 `contact` 同步点；同帧 `set_state` 生成 `state` 同步点 |
| 39 | —（派生） | `tracks[]` | 逐主体逐通道投影：`motion.x`、`motion.y`、`action`、`facing`、`state.<field>`；move 起止必须有 key 且值等于事件起止 |
| 40 | `timeline[].media.audio[]` / `subtitle[]` | `shots[].media` | 原样保留为不透明对象；v1 渲染器忽略，不解释 |
| 41 | `base` / `replace`（补丁文档） | —（编译前合并） | 先合并再编译，IR 只产出合并结果；写 `PATCH_MERGED` 警告 |
| 42 | —（IR 独有） | `kind="action"` | 无 v0.1 来源；只允许 binding 或手工 IR 产生，用于“原地循环某动作而不位移” |

### 4.2 资产：delivered catalog → asset-descriptor/1

| # | catalog 字段 | descriptor 字段 | 规则 |
|---|---|---|---|
| 1 | `assets["category/name"].category` + `.name` | `asset_id` | 拼接为 `category/name`；必须与 `kind` 前缀一致 |
| 2 | `.current`（整数） | `version` | 原样；catalog 的 `versions` 键是字符串，必须转 int 后比对 |
| 3 | `.versions[str(current)]` | （选定版本） | 只描述 current；历史版本各自一份 descriptor |
| 4 | `.display_name` / `.tags` | `display_name` / `tags` | 原样 |
| 5 | `.versions[].dir` | （包目录） | 原样，用于定位图集 |
| 6 | `.versions[].sheet_png` / `.sheet_json` | `actions[].clip.sheet_png` / `.sheet_json` | 原样（已是 `res://`） |
| 7 | `.versions[].frames` | `actions[].clip.frame_count` | 原样；同时必须等于 `len(frame_durations_frames)` |
| 8 | `.versions[].durations_ms` | `actions[].clip.frame_durations_frames` | **不是复制**：按 30fps 量化成整数帧数组，和必须等于 `actions[].frames`；不等则 `CLIP_RETIMED` |
| 9 | `.versions[].primary` | — | 单帧预览，不进 descriptor（descriptor 描述动作而非单图） |
| 10 | `.content_hash` / `bundle_id` / `installed_at` / `files[]` | — | 留在 catalog；需要时由 catalog 提供溯源 |
| 11 | —（缺失） | `origin` / `foot_anchor` / `bounds` | **必须实测或作者标注**；catalog 没有几何信息，不能推算 |
| 12 | —（缺失） | `rig` / `contact_points` | **必须作者提供**；位图角色可 `rig:null`，但交互动作必须有接触点 |
| 13 | —（缺失） | `actions[]`（除 idle/walk 外的交互动作） | 必须生产；`frames` 为整数帧，`contact_frame < frames` |
| 14 | —（缺失） | `scene.{stage,ground_y,walk_bounds,obstacles}` | 必须作者提供；`stage` 固定 320×180 |
| 15 | `category` | `kind` | 一一对应：character/prop/scene/action/effect/expression |

**当前实测**：`project_catalog.py` 对 16 个交付资产运行结果为 `catalog_assets=16, usable=0, pending_descriptor=16, descriptor_only=0`。这不是工具失败，是资产层真实缺口。

### 4.3 渲染规格统一：Godot ↔ manifest ↔ video-service

| 维度 | Godot 4.7.2 现状 | video-service 默认 | 冻结值 | 处置 |
|---|---|---|---|---|
| 母版分辨率 | viewport 320×180（window override 640×360 仅预览） | `canvas` 可空、任意 | **320×180** | IR `render.spec` 与 manifest `resolution` 必填；质量档 `QC-RES-*` |
| 帧率 | `--fixed-fps 30` | `EncodeRequest.input_fps` 默认 **12** | **30** | 编码必须显式传 `input_fps=30`，不许吃默认 |
| 帧文件名 | `frame%08d.png`（实测 `frame00000132.png`） | `EncodeRequest.pattern` 默认 **`frame%04d.png`** | **`frame%08d.png`** | manifest `frames.pattern` 为 `const`；语义校验逐帧比对文件名 |
| 缩放 | `stretch/mode=viewport`、`scale_mode=integer` | `scale_mode=nearest`、`integer_scale=true` | 最近邻、整数倍 | 质量档 `canvas.scale_mode/texture_filter` |
| 交付尺寸 | — | 由 `canvas` 决定 | 960×540（3×），允许 2/3/4/6× | `QC-OUT-001` 校验 `width == 320×scale_factor` |
| 像素格式 | PNG RGBA8 | `pix_fmt` 可选 | yuv420p | `QC-OUT-003` |
| 编码 | — | libx264 / crf 20 / preset medium | h264 / crf 18–20 / medium | 质量档 `encoding` |
| 时长核对 | `--quit-after 300` | `QualityRequest.expect_duration`（秒） | `total_frames/30` 秒 | `QC-OUT-002` 允许 ±1 帧 |
| 路径根 | `E:\AnimationLab\renders\...` | 只接受数据根内相对路径 | 双写：`frames.dir`（绝对）+ `frames.service_dir`（相对） | 避免把 `E:\` 直接传给服务被拒 |
| 确定性 | — | 无 | 双跑 + 帧根哈希一致 | `QC-DET-001` |

> 这三个默认值（`frame%04d`、`input_fps=12`、`canvas` 为空）就是审计里"编码规格不统一"的具体形态：任何一个被默认值带走，都会产出**看起来成功、实际掉帧或找不到帧**的成片。

### 4.4 DirectorPlan → production-ir/1（必须配 binding）

DirectorPlan 的实测结构（`director-agent/src/director/schema.ts`）：`scenes[].characters: string[]`、`shots[].{shotSize,angle,lensMm,movement,durationSeconds,action,transition}` 全是散文/自由字符串，**没有资产 ID、没有坐标、没有离散事件、没有接触点**。因此：

| # | DirectorPlan 字段 | IR 字段 | 规则 |
|---|---|---|---|
| 1 | `title` | `project.title` | 原样 |
| 2 | `logline` / `visualThesis` / `narrativeBeats` | — | 丢弃（不可执行；哈希仍在 `provenance.source`） |
| 3 | `scenes[].id` | `scenes[].id` | **需 binding**：`scene_map[id]` → 场景描述符；未登记 `PROSE_UNBOUND` |
| 4 | `scenes[].name` / `dramaticPurpose` | — | 丢弃 |
| 5 | `scenes[].staging` | `actors[].position` | **需 binding**；禁止从散文猜坐标 |
| 6 | `scenes[].characters[]`（字符串） | `actors[].{asset_ref,position,facing}` | **需 binding**：`character_map[str]` |
| 7 | `scenes[].props[]`（字符串） | `props[].{asset_ref,position,initial_state}` | **需 binding**：`prop_map[str]` |
| 8 | `shots[].id` | `shots[].id` | 原样 |
| 9 | `shots[].sceneId` | `shots[].scene_id` | 必须已 bind |
| 10 | `shots[].durationSeconds` | `start_frame` / `duration_frames` | 派生：`f = floor(s*30+0.5)`，最小 1；`start` = 累加**帧**；写 `SECONDS_QUANTIZED`（含误差 ms） |
| 11 | `shots[].shotSize` | `camera.cues[].zoom` | **需 binding**：`camera_map[shot]`；wide/medium/close 不是自动换算（2D 像素机位没有镜头语言） |
| 12 | `shots[].angle` | — | 丢弃（2D 正交无视角） |
| 13 | `shots[].lensMm` | — | 丢弃（2D 无焦距；保留会造出假参数） |
| 14 | `shots[].movement`（散文） | `camera.cues[]` | **需 binding**：`camera_map[shot]`；禁止关键词猜测 |
| 15 | `shots[].transition` | 镜头边界 | 仅 `cut` 可编译；其他 `TRANSITION_UNSUPPORTED` |
| 16 | `shots[].action`（散文） | `events[]` | **需 binding**：`event_map[shot]`；这是硬门槛 |
| 17 | `shots[].description` / `cameraMotivation` | — | 丢弃 |
| 18 | `soundPlan` | `shots[].media.audio` | 不透明保留，不执行 |
| 19 | `toolUsage` / `risks` / `reviewResponse` | — | 丢弃（审查元数据） |

`plan-binding` 最小结构（适配层私有，不进四契约清单；I2 若需持久化再升级为第 5 契约）：

```json
{
  "binding": "plan-binding/1",
  "scene_map":     { "<plan scene id>": {"scene_ref": "scene/xxx@1", "ground_y": 139} },
  "character_map": { "<plan string>":    {"asset_ref": "character/xxx@1", "position": {"x":72,"y":139}, "facing":"right"} },
  "prop_map":      { "<plan string>":    {"asset_ref": "prop/xxx@1", "position": {"x":220,"y":139}, "initial_state":"off"} },
  "camera_map":    { "<shot id>":        [{"mode":"pan","start":0,"duration_frames":45,"from":{"x":160,"y":90},"to":{"x":178,"y":90}}] },
  "event_map":     { "<shot id>":        [{"kind":"move","subject":"courier","start_frame":45,"duration_frames":87,"to":{"x":180,"y":139}}] },
  "unbound":       []
}
```

规则：`unbound` 非空即拒编；binding 里出现的每个 key 必须在 DirectorPlan 中存在（拼写错误不得静默忽略）。

### 4.5 n8n 现有 payload → production-ir/1

n8n 的 Code 节点（工作流 `AnimationLab · 像素动画导演 v0.1`）已经在用整数帧，并自行编译了 `timeline`：

| n8n 字段 | IR 字段 | 规则 |
|---|---|---|
| `shots[].shot_id` | `shots[].id` | 原样 |
| `shots[].intent` | `shots[].intent` | 原样 |
| `shots[].scene` | `shots[].scene_id` | 需先 bind 到场景 |
| `shots[].camera` | `camera.cues` | n8n 只校验存在，不校验结构；编译期仍需按 IR 规则补全 `mode/start_frame/duration_frames` |
| `shots[].duration_frames` | `end_frame - start_frame` | 原样 |
| `shots[].asset_refs[]` | `assets[]` | 必须能在索引中解析；否则 `ASSET_MISSING` |
| `shots[].events[].frame` | `start_frame` | **相对本镜头**，必须 `+ shot.start_frame` 转绝对；这是最容易错的一处 |
| `shots[].events[].action` | `action_id` | 动作时长取描述符 `actions[].frames`（可派生，不是猜） |
| `timeline[].{shot_id,start_frame,end_exclusive}` | `shots[].{id,start_frame,end_frame}` + `timeline.shot_order` | 语义完全一致，允许直接对应（`end_exclusive`→`end_frame` 是唯一允许的纯改名） |
| `work_id` / `request_id` | `provenance` 之外的编排元数据 | IR 不承载；落在 manifest 的 `work_id/request_id` |

**已知缺口**：n8n 的 `events[]` 只有 `{action, frame}`，没有 target/point，无法表达 `interact`。I0 不改 n8n；迁移方案要求 I4 增补两个可选字段，缺省时编译器只接受非交互动作（`move`/`action`），遇 `interact` 直接拒编。

### 4.6 时间基换算（唯一公式）

```text
秒 → 帧：  f = floor(s * 30 + 0.5)，且 f >= 1
毫秒 → 帧： f = floor(ms * 30 / 1000 + 0.5)
帧 → 毫秒： ms = floor(f * 1000 / 30 + 0.5)      // 仅派生显示
帧 → 秒：  s = f / 30                            // 精确有理数
```

| 帧 | 毫秒（派生） | 秒（精确） |
|---|---|---|
| 1 | 33 | 0.0333… |
| 15 | 500 | 0.5 |
| 45 | 1500 | 1.5 |
| 87 | 2900 | 2.9 |
| 132 | 4400 | 4.4 |
| 156 | 5200 | 5.2 |
| 300 | 10000 | 10.0 |

- 累计只累加帧：`start[i+1] = start[i] + frames[i]`，**不是** `round(sum(seconds)*30)`。
- DirectorPlan 每秒误差 ≤ 0.5 帧；n 个镜头累计漂移上界 `0.5n` 帧，必须在 IR `provenance.warnings` 里逐条记录 `SECONDS_QUANTIZED`。
- 评审毫秒 → 帧：`f = floor(ms*0.03+0.5)`；**帧 → 毫秒 → 帧**可精确还原，**毫秒 → 帧 → 毫秒**最坏丢 0.5 帧（≈16.7 ms）。所以评审侧只允许“毫秒仅作输入、帧为真值”，报告里必须同时带 `frame` 与 `derived_from_frame`。

---

## 5. 迁移方案

### 5.1 分期与改动面

| 阶段 | 谁 | 改什么 | 验收 |
|---|---|---|---|
| **I1 资产** | 美术 + 素材服务侧 | 为 16 个资产补 `asset-descriptor/1` sidecar（几何、锚点、动作、接触点）；角色至少 idle/walk + 1 个交互动作；`frame_durations_frames` 用整数帧 | `project_catalog.py --strict` 的 `pending_descriptor=0`；每份 descriptor 通过 `validate_contracts.py` |
| **I2 编译器** | DSL 编译器 | 新增 `dsl→ir` 与 `plan+binding→ir`；实现 §4.1/4.4 全部规则与拒编码；输出 IR 并用本仓 schema 自检 | 用 `source-dsl-01-station-press.json` 产出 `valid-single-shot-300f.json` 等价 IR；负例逐条命中拒编码 |
| **I3 渲染** | Godot | IR 驱动的精灵装配（替换 `draw_rect`）；按 `render.spec` 固定 320×180/30fps；产出 `render-manifest/1`（逐帧哈希 + 帧根 + 双跑） | 一次 300 帧渲染 manifest 通过 `QC-RENDER` 全部检查 |
| **I3 编码** | video-service | 显式传 `pattern=frame%08d.png`、`input_fps=30`、`canvas=960×540`、`scale_mode=nearest`、`integer_scale=true`；回填 `outputs[]` | `QC-OUT-*` 全绿；时长误差 ≤1 帧 |
| **I4 评审/编排** | review + n8n | 产出 `quality-report/1`；报告带 `render_task_id` + `ir_sha256`；n8n 事件增补 `target`/`point` 可选字段（缺失时只允许非交互） | delivery gate 的 L1 证据齐全，verdict 不再可能是 `not_run` |

### 5.2 兼容与弃用

**保留兼容**

- 旧 DSL 文档仍按 `director-dsl-v0.1.schema.json` 合法；`assetId` 允许含 `/`（schema 只要求非空字符串），所以改成 `category/name` **不需要改 DSL Schema**。
- 旧 `fx_actor_A5@1.0.0` 只允许通过显式别名表迁移到 `character/fx_actor_A5@1`，且写 `SEMVER_ALIASED` 警告。
- n8n 的 `timeline.end_exclusive` 与 IR 的 `end_frame` 语义一致，可直接对应。

**弃用（Deprecated，I2 起逐步禁止）**

| 弃用项 | 替代 |
|---|---|
| `assetVersion: "1.0.0"` | `"1"`（整数版本的十进制串） |
| 图集 `durations_ms` 作为渲染时序 | `clip.frame_durations_frames` |
| DSL `scene.width/height ≠ 320×180` | 统一 320×180 舞台；宽景用机位而非加宽场景 |
| `state.color` 逐镜覆盖 | 描述符 `prop.states[].tint`；需要覆盖时写已声明字段 |
| video-service 默认 `frame%04d` / `input_fps=12` | 显式 `frame%08d` / `30` |
| 直接传 `E:\` 绝对路径给 video-service | `frames.service_dir` 相对路径 |
| DirectorPlan 散文直编 | `plan-binding` 显式登记 |

### 5.3 禁止事项（与任务约束逐条对应）

- 不修改素材服务生成器：只新增 sidecar 写入路径，不改 bundle/安装逻辑。
- 不修改 Godot 生产工程：本轮只定义 IR/manifest；渲染器改造属 I3。
- 不修改 Codex Agent 输出结构：DirectorPlan schema 原样，适配放在编译器侧。
- 不修改 n8n：缺口写进迁移方案，I4 才动。
- 不删除旧工程：`godot-contact-lab`、`director-runtime-spike` 保留。
- 不迁移运行数据：`E:\抖音流水线\data` 保持冷备。
- 不安装全局依赖：验证环境是 `E:\AnimationLab\.venv-contracts`，只装 `jsonschema==4.26.0`。

### 5.4 回滚

契约文件是纯新增，不覆盖任何既有 schema。回滚 = 删除 `E:\AnimationLab\contracts` 与 `.venv-contracts`，既有工程不受影响；`contract-registry.json` 的 sha256 可用于确认是否被改动。

---

## 6. 验证证据

### 6.1 环境

| 项 | 值 |
|---|---|
| 解释器 | `E:\AnimationLab\.venv-contracts\Scripts\python.exe`（Python 3.13.16） |
| 依赖 | `jsonschema 4.26.0`（项目内 venv，未动全局） |
| 校验器 | `E:\AnimationLab\contracts\tools\validate_contracts.py`（55 KB） |
| 用例清单 | `E:\AnimationLab\contracts\tests\cases.json`（18 条） |
| 机器可读报告 | `E:\AnimationLab\contracts\validation\VALIDATION_REPORT.json` |

### 6.2 命令与结果

```powershell
& 'E:\AnimationLab\contracts\tools\validate.ps1' -WriteRegistry
```

```text
[meta] asset-descriptor-1.schema.json                 OK
[meta] production-ir-1.schema.json                    OK
[meta] render-manifest-1.schema.json                  OK
[meta] quality-profile-pixel-animation-v1.json        OK
[meta] _meta/quality-standard-1.schema.json           OK
[case] AD-001..AD-007  asset-descriptor    7/7 OK   (4 有效 / 3 无效)
[case] IR-001..IR-004  production-ir       4/4 OK   (1 有效 / 3 无效)
[case] RM-001..RM-003  render-manifest     3/3 OK   (1 有效 / 2 无效)
[case] QP-001..QP-004  quality-profile/standard 4/4 OK   (2 有效 / 2 无效)
[dsl ] projection OK
[qc  ] valid manifest -> pass (blockers=0)
[qc  ] invalid manifest -> fail (blockers=3)
[G0  ] pass  cases 18/18  failures=0
```

关键点：无效用例不是"随便报错"，而是**在指定层、因指定原因**被拒：

| 用例 | 期望层 | 实际拒绝理由 |
|---|---|---|
| AD-005 semver 版本 | schema | `'1.0.0' is not of type 'integer'` |
| AD-006 缺脚锚 | schema | `'foot_anchor' is a required property` |
| AD-007 接触帧越界 | semantic | `contact_frame=40 超出 [0,36)` |
| IR-002 end_frame 不符 | semantic | `end_frame 133 != start+duration 132` |
| IR-003 同主体重叠 | semantic | `事件帧窗口重叠: 'walk-in' 与 'walk-overlap'` |
| IR-004 semver 引用 | schema | `'character/sample_runner@1.0.0' does not match ...` |
| RM-002 帧数不符 | semantic | `frames.count 299 != total_frames 300` |
| RM-003 坏哈希 | schema | `'NOT-A-SHA256' does not match '^[0-9a-f]{64}$'` |
| QP-003 verdict 越界 | schema | `'unknown' is not one of ['pass','fail','not_run']` |
| QP-004 标准 24fps | schema | `30 was expected / allow_vfr: False was expected` |

### 6.3 冲突 C-01 的实证（未改一行的原 validator）

```powershell
# 用投影索引 → 通过
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' `
  'E:\AnimationLab\director-spec\validator\validate.py' `
  'E:\AnimationLab\contracts\examples\production-ir\source-dsl-01-station-press.json' `
  --catalog 'E:\AnimationLab\contracts\validation\asset-index.with-examples.json'
# → OK  (exit 0)

# 用真实交付索引（无 descriptor）→ 拒绝
& '...\validate.py' '...\source-dsl-01-station-press.json' `
  --catalog 'E:\AnimationLab\contracts\validation\asset-index.live.json'
# → 资产引用 'character/sample_runner@1' 在素材服务目录 'actor' 中不存在  (exit 1)
```

`validate.py` 的 `_check_catalog` 只读 `catalog["actor"]` / `catalog["prop"]`，所以索引把扁平表放在根级、把版本树放在 `assets` 里，两边都不用改。这是"投影"，不是"改名"。

### 6.4 目录投影实测

```powershell
& '...\project_catalog.py' --out '...\asset-index.live.json' --no-timestamp
# counts: {'catalog_assets': 16, 'usable': 0, 'pending_descriptor': 16, 'descriptor_only': 0}

& '...\project_catalog.py' --descriptor-file ... --include-descriptor-only --out '...\asset-index.with-examples.json'
# counts: {'catalog_assets': 16, 'usable': 0, 'pending_descriptor': 16, 'descriptor_only': 3}
# dsl_catalog[actor]=1  dsl_catalog[prop]=1  dsl_catalog[scene]=1
```

交付目录构成（实测）：`character 11`、`prop 1`、`scene 1`、`action 1`、`effect 1`、`expression 1`。

### 6.5 契约哈希

以 `contract-registry.json` 为准；最近一次全量校验写入时间 `2026-12-07T21:13:28+08:00`，其 `contracts[].sha256` 即本报告 §2 表格中的五个哈希（校验后未再改动任何 Schema）。

---

## 7. 残余风险（不掩盖）

1. **资产侧空心**：16/16 无 descriptor。契约能拒编，但不能让片子出现角色。I1 是硬前置。
2. **渲染器未接 IR**：`actor.gd` 仍 `draw_rect`（X-04）。IR 合法 ≠ 能出画面；I3 必须替换装配层。
3. **headless 视口**：审计记录 headless 下可能出现 64×64 空视口（X-15）。IR/manifest 只能记录规格，不能强制引擎；I3 需在渲染脚本里断言输出尺寸。
4. **示例帧哈希是合成的**：`examples/render-manifest/*` 的逐帧 sha256 由确定性函数生成，用于验证"哈希可复算/可对账"的机制，**不是真实渲染产物**。真实 manifest 必须由 I3 渲染器写出。
5. **DirectorPlan 的 binding 质量**：契约能强制"必须显式"，不能保证映射得好看。binding 仍需人工/LLM 审阅。
6. **L2 画面完整性未执行**：`QC-PIC-*` 委托 video-service `/quality/check`，本轮的 quality report 中 `picture_integrity.checked=false`、`passed=null`，且 delivery gate 在缺证据时只能是 `not_run`。
7. **video-service 任务存储独立**（X-11）：manifest 的 `render_task_id` 与视频服务 job_id 尚未合一，I4 需加映射。
8. **路径双根风险**（X-14）：契约只承认 live root，但只要仍有人从 `E:\抖音流水线\data` 启动服务，风险就还在；需要运维层加只读保护。

---

## 8. G0 验收清单

| 验收项 | 结果 | 证据 |
|---|---|---|
| 四份 Schema 均通过 JSON Schema Draft 2020-12 校验 | **通过** | 5 个文件 `check_schema` OK（四契约 + 元校验器） |
| 每份 Schema 至少一个有效示例与一个无效示例 | **通过** | AD 4/3、IR 1/3、RM 1/3、QP 2/2（含 1 份标准本体反例） |
| 使用项目独立环境完成自动化验证 | **通过** | `E:\AnimationLab\.venv-contracts`（Python 3.13.16 + jsonschema 4.26.0），一键脚本 `validate.ps1` |
| 明确所有模块未来应引用的唯一契约路径 | **通过** | §2.1 表 + `contract-registry.json` 的 `consumers[]` |
| 输出字段映射表和迁移方案 | **通过** | §4（6 张映射表）+ §5（分期/兼容/弃用/回滚） |
| 解决 5 项指定冲突 | **通过** | §3（含 C-01 双向实证、C-04 三个具体默认值缺陷） |
| 不改生成器/Godot 生产工程/Codex 输出/n8n，不删旧工程，不迁数据，不装全局依赖 | **通过** | 仅新增 `contracts/` 与 `.venv-contracts/`；未写任何既有工程文件 |
| 交付 `E:\AnimationLab\contracts` | **通过** | 4 契约 + 注册表 + README + 20 个示例 + 3 个工具 + `_meta` + `validation` |
| 交付 `E:\抖音流水线\00_总控\CONTRACT_FREEZE_REPORT.md` | **通过** | 本文件 |

**结论：I0 全部验收通过，G0 契约门完成。**

下一步不是继续写文档，而是按 §5.1 进 I1/I2：补 16 份 descriptor，写 `dsl→ir` 编译器，用 `source-dsl-01-station-press.json` 作为第一条回归基线。
