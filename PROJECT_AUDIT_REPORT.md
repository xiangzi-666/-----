# 抖音 AI 动画生产系统 · 全工程交付审计报告

- 审计对象：`E:\抖音流水线`（基线 v1.2、五模块交付快照、证据、运行数据副本）
- 审计时间：2026-12-07 19:45–20:40 CST
- 审计角色：技术总架构师（独立审计，不代表任何模块开发方）
- 审计边界：**只读**。未修改任何代码、配置、容器或 n8n 工作流；未安装依赖；未重启服务。
- 审计口径：不采信 README 或交付报告的“已完成”表述。每条结论必须落到源码、测试产物、运行接口或可复现数据上。

**一句话结论：项目不是“五个模块都没做完”，而是做成了三个互不相通的半成品世界——真实素材世界、导演语义世界、通用 3D 执行世界；评审仍停留在文档。三者之间缺的不是某个 bug，而是“技术导演/编译器 + 位图角色装配”这一整层。**

---

## 0. 结论摘要（A / B / C / D）

### A. 是否已经具备开始系统集成的条件？

**不具备。**

当前具备的是四条**单模块验收链**，不是可集成系统：

1. `asset-service → bundle → Windows importer → Godot catalog/loader`：**只到“能加载”，没到“能上镜”**。见 §3.1、§4.4。
2. `2D Godot 程序化渲染 → video-service 合成/QC → 29s 成片`：**能出片，但不消费素材服务、不消费导演 DSL**。见 §3.3。
3. `Codex → DirectorPlan`：**能写导演台本，但输出是散文式 JSON，不是可执行 IR**。见 §3.4。
4. `DSL → validator`：**能校验 DSL 文档，但没有编译器、没有执行器**。见 §3.2。

四个链各自成立，彼此之间没有一条能闭合。

### B. 如果不具备，最先需要修复什么？

**最先修的不是 n8n，也不是评审，而是“真实位图角色能在 2D Godot 里按动作上镜”这一条，以及为它服务的统一资产描述与执行契约。**

最小修复包（P0-A + P0-B）：

1. 冻结 `asset-descriptor/1`：`asset_id / version / kind / origin(foot_anchor) / bounds / rig / contact_points / actions(contact_frame, posture, requirements) / prop.interaction_points / scene.ground_y`。
2. 在 `godot-asset-lab` 里实现 `SpriteActor` / `Prop` 场景工厂：从 `assets/delivered/catalog.json` + descriptor 生成 `AnimatedSprite2D`，按 30fps 量化帧表，落脚锚点，挂接触点。
3. 生产第一套真正可用的角色资产：侧视 `idle / walk / press_stand` 三动作，而不是现在的正面 4 帧 idle。
4. 用一个手写 DSL 的单镜头（300 帧、320×180、30fps、1 角色 + 1 道具 + 132 帧按键）证明：编译 → 渲染 → 帧哈希一致。

只有这一步立住，DSL 编译器和导演 Agent 才有落点。

### C. 如果具备，第一条应该打通的端到端调用链是什么？

当前不具备，所以没有“现在就能打通”的链。修完 P0-A/P0-B 并补上 DSL 编译器后，第一条链先用手写 DSL 打通，不接 Codex：

```text
手写 DSL（1 场景 / 1 镜头 / 1 角色 / 1 道具 / 132 帧按键）
  → DSL 编译器（DSL v0.1 → production-ir/1 → 2D 场景任务）
  → 2D Godot 渲染 300 帧 PNG（320×180 / 30fps / 双跑 SHA256 一致）
  → video-service 编码 1 个 MP4（先无音轨、无字幕）
```

Codex 导演接入是第二条链：先把 `DirectorPlan` 结构化成可编译对象，再替换掉“手写 DSL”这一步。评审 L1 + 结构化反馈是第三条链（P0-05）。第一条链的价值是：**它先验证编译器、2D 执行器、video-service 三个真实接口**，而不是一开始就把五个模块和 n8n 全绑在一起。音轨、字幕、TTS、多镜头放到更后面。

### D. 哪些模块可以继续并行，哪些必须等待接口统一？

| 工作 | 现在能否并行 | 前置条件 |
|---|---|---|
| 评审 L1 运行时（读视频、黑帧/冻结/时长/帧数检查） | **可以** | 直接复用 `video-service /analysis/full`、`/quality/check`；先用 29s 成片做回归 |
| 导演 Agent 的知识库、提示词、日志、超时 | **可以** | 不改变 `DirectorPlan` 输出字段；字段一改，编译器返工 |
| video-service 回归、性能、路径适配 | **可以** | 只做兼容性，不新增语义 |
| 2D Godot 渲染 harness、双跑哈希 | **可以** | 用现有固定镜头先固化基线 |
| 真实角色/动作/道具内容生产 | **等 descriptor 冻结** | 否则新资产还要再改一遍 |
| DSL 编译器 | **等 IR + descriptor 冻结** | 否则编译目标不存在 |
| n8n 导演工作流 | **等导演服务契约冻结** | 端口、路径、鉴权、payload 全要改 |
| 评审 → 导演反馈回路 | **等评审报告映射 + 导演 review API 扩展** | 现在只能传一段 `notes` 字符串 |
| 跨模块 E2E | **等 I1–I3 完成** | 否则只是把 404 换成 500 |

**应停止投入的方向**：继续扩展 3D `director-runtime-spike` 作为“生产执行器”；继续扩展 18765 旧桥；继续在两个 2D 实验工程之间来回改；在评审里重写一套 FFmpeg/QC。

---

## 1. 审计口径与判定规则

### 1.1 证据等级

本报告用 E0–E4 标记证据强度，避免把“有文档”当成“有功能”。

| 等级 | 含义 |
|---|---|
| E0 | 只有设计文档/口头声明，无代码、无产物 |
| E1 | 有代码，但没有可执行测试或运行记录 |
| E2 | 单模块测试通过，有测试产物 |
| E3 | 单模块独立 E2E 通过，有真实输入输出 |
| E4 | 跨模块 E2E 通过，有可复现产物与哈希/报告 |

### 1.2 完成度刻度

| 区间 | 含义 |
|---|---|
| 90–100% | 生产可用，测试与集成证据齐全 |
| 70–89% | 模块核心完成，存在明确集成缺口 |
| 40–69% | 原型/部分实现，只能演示 |
| 10–39% | 骨架或单点能力 |
| 0–9% | 仅文档 |

完成度是**本审计的主观工程刻度**，不是开发方声明；同一模块会同时给“独立能力”和“目标链路可用度”两个分数，避免把“服务很完整”误判为“系统能跑”。

### 1.3 本次实际执行的只读检查

| 检查 | 方式 | 结果 |
|---|---|---|
| DSL 测试复跑 | `python -B E:\AnimationLab\director-spec\tests\run_tests.py` | **18/18 通过** |
| DSL 与三套 catalog 交叉验证 | `validate.py --catalog ...` | contact-lab 通过；delivered / legacy 各 3 条资产不存在 |
| 素材服务健康 | `GET http://127.0.0.1:8101/health` | 200，`status=ok`，`version=1.0.0` |
| 素材索引/交付包 | `GET http://127.0.0.1:8101/assets/index`、`/delivery/bundles` | `count=16` 资产；`count=20` 交付包；`/delivery/status` 为 exchange 状态（`mounted=true`） |
| 视频服务健康 | `GET http://127.0.0.1:8102/health` | 200，`status=ok`，`version=1.0.0` |
| 29s 成片 | `ffprobe` | 29.000s，960×540，30fps，h264+aac |
| n8n 执行库 | SQLite `mode=ro` 查询 | 6 工作流 / 12 执行 / 导演流 3 次 404（另有 1 次 12-06 fixture 成功，`preview_ref=fixture-preview`，非真实链） |
| PostgreSQL | `psql` 只读查询 | 0 张业务表 |
| 3D 执行器验收 | 读取 `acceptance.json` | 45/45 check `ok=true`；510 张 PNG（7 个 render） |
| 关键帧目视 | 读取 3D/2D 各一张 PNG | 3D 为胶囊/立方体；2D 为像素小人 |
| Godot 版本 | `Godot_v4.7.2... --version` | `4.7.2.stable.official.ed1daf0bf` |
| Codex 版本 | `codex.exe --version` | `codex-cli 0.173.0-alpha.4.1` |

未执行：完整重跑 asset-service 的 17/18 项、video-service 的 56/28 项、Codex 的 17 项与 4 次真实调用（这些已有产物，重跑会消耗大量 token 并可能产生新文件）；未启动 Godot 编辑器；未改动 n8n。

---

## 2. 项目目录结构与模块真实位置

### 2.1 项目目录树（三层以内）

```text
E:\抖音流水线\
├─ 00_总控\                         5 files
│  ├─ 总工程师审计报告_2026-12-07.md
│  ├─ 集成顺序与E2E测试方案_v0.md
│  ├─ 统一接口清单_v0.json
│  ├─ 素材交付补充说明_2026-12-07.md
│  └─ 项目数据索引.md
├─ 01_基线\                         1 file
│  └─ 抖音AI动画生产系统_合并方案_v1.2_2026-12-07.docx
├─ 02_模块交付\                     245 files
│  ├─ 素材服务\                     160 files
│  │  ├─ 交付机制_2026-12-07\       源码快照、bundle、测试报告、OpenAPI
│  │  ├─ godot_snapshot\            delivery\asset_library.gd、delivery_probe、catalog
│  │  └─ README_2026-12-07.md       17:27 旧版（已过时）
│  ├─ 视频服务\                     5 files（报告、日志、OpenAPI）
│  ├─ 导演DSL\                      23 files（schema、spec、validator、examples、tests）
│  ├─ Godot\                        48 files
│  │  ├─ 生产执行器_2026-12-07\     3D runtime 快照 + 验收
│  │  ├─ 接触兼容报告_2026-12-06.md
│  │  └─ 探针截图\
│  ├─ 评审系统\                     8 files（全部文档 + schema + 示例）
│  └─ n8n\                          1 file（6 条工作流导出）
├─ 03_证据\                         21 files
│  ├─ 成片\final-compose_29s.mp4
│  ├─ Godot执行器_2026-12-07\       acceptance_45项.json、det/act、关键帧
│  └─ 验收证据索引.md
├─ 04_数据位置\                     632 files（指针 + 小型只读快照）
├─ data\                            8,130 files / 267.6 MB（全量数据副本）
├─ README.md
└─ .git\                            单 commit：39a9fd5 "调试连通服务"
```

### 2.2 五个模块的实际位置

| # | 模块 | 项目内交付/证据 | **真实源码/运行位置** | 代码量（约） | 证据等级 |
|---|---|---|---|---|---|
| 1 | 素材服务与 Godot 集成 | `02_模块交付\素材服务\`、`交付机制_2026-12-07\` | `C:\Users\10839\Doubao\chats\2026-12-07\new-chat-2\asset-service`；Godot 侧 `E:\AnimationLab\projects\godot-asset-lab` | 8,553 行 Python / 44 文件 | E3（加载）/ E2（上镜） |
| 2 | AI 导演 DSL | `02_模块交付\导演DSL\` | `E:\AnimationLab\director-spec` | 747 行 Python / 2 文件 | E2 |
| 3 | Godot 自动执行与渲染引擎 | `02_模块交付\Godot\生产执行器_2026-12-07\` | 3D：`E:\AnimationLab\director-runtime-spike`；2D：`E:\AnimationLab\projects\godot-asset-lab`、`godot-engine-lab`、`godot-contact-lab` | 3D 2,619 行；2D 545 行 | 3D E3 / 2D E2 |
| 4 | Codex 导演 Agent | **项目内无源码交付目录**；仅 `data\director-agent\` 运行数据副本 | `E:\AnimationLab\director-agent` | 4,877 行 TypeScript / 32 文件 | E3（独立） |
| 5 | 独立评审系统 | `02_模块交付\评审系统\` | `E:\AnimationLab\review-spec` | **0 行可执行代码** | E0 |

> **完整性缺口 #1**：五模块中唯一没有项目内交付目录的是 Codex 导演 Agent。`02_模块交付\` 只有 `导演DSL / 评审系统 / 视频服务 / 素材服务 / Godot / n8n` 六个目录，没有 `Codex导演Agent`。它的源码只存在于 `E:\AnimationLab\director-agent`，项目内 `data\director-agent\` 只是 `data` + `workspace` 运行数据，不含 `src/`、`dist/`、`package.json`。

### 2.3 运行数据与项目副本是两套

`04_数据位置\大文件与运行数据指针.md`、`data\README.md` 明确：项目内 `data\` 是**副本/快照**，运行中的服务仍指向原件。

| 服务 | 当前指向 | 项目内副本 |
|---|---|---|
| asset-service | `C:\...\new-chat-2\asset-service\assets`、`temp`、`E:\AnimationLab\exchange` | `data\asset-service`、`data\exchange` |
| video-service | `C:\...\new-chat-3\video-service\data`、`E:\AnimationLab\renders` | `data\video-service\data`、`data\godot\renders` |
| Godot | `E:\AnimationLab\projects\godot-asset-lab`、`E:\AnimationLab\renders` | `data\godot\projects`、`data\godot\renders` |
| n8n | `D:\docker\n8n\database.sqlite` | 未复制（含凭据） |
| 导演 Agent | `E:\AnimationLab\director-agent\data`、`workspace` | `data\director-agent` |

**风险**：如果下一阶段直接在 `E:\抖音流水线\data` 上集成，而不改服务挂载，就会出现“代码读 A、服务写 B”的双写分叉。集成前必须先宣布唯一 live root；本审计建议继续以 `E:\AnimationLab` 为 live root，`E:\抖音流水线\data` 只做冷备。

### 2.4 重复工程、废弃版本、文档漂移

| 类型 | 对象 | 证据 | 判定 |
|---|---|---|---|
| 重复 2D 工程 | `godot-engine-lab` 与 `godot-asset-lab` | 两者 `timeline.gd`、`actor.gd`、`beacon.gd` 均存在且内容不同；`godot-engine-lab` 仅 9 文件 | 前者是 12-06 基线，后者是交付目标；**未宣布唯一 canonical** |
| 烟雾工程 | `engine-smoke-test` | 3 文件，12-05 | 可归档/删除 |
| 夹具工程 | `godot-contact-lab` | 9 角色 / 6 道具 / 4 动作 / 108 用例；仅 `lab/` 有 `resolver.gd` | 只能做测试夹具，**不是生产工程** |
| 3D 执行器 | `director-runtime-spike` | `boot.gd extends Node3D`；`task_spec.gd` 只接受 3D ops | 通用 3D harness，**不是本项目 2D 生产执行器** |
| 源码重复归档 | `code_snapshot\`（17 文件）与 `service_source_2026-12-07\`（124 文件） | 都在 `素材服务\交付机制_2026-12-07` | 同一代码两份归档，易混淆 |
| 文档漂移 | `素材服务\README_2026-12-07.md`（17:27）vs `交付机制\README_2026-12-07.md`（18:46） | 前者写“16/1、Godot 未实测”，后者写“17/0”；`README_最新.md` 只做指针 | 归档目录保留旧结论，读者极易误判 |
| OpenAPI 漂移 | `openapi_2026-12-07.json`（12 paths）vs `openapi_current_2026-12-07.json`（20 paths） | 同一目录两份 | 必须只保留 current，旧版移入 archive |
| 验收漂移 | `验收报告_2026-12-07.json`（16 passed / 1 not_verified）vs `acceptance_report_17cases...`（17/0） | 同目录 | 旧报告仍可被误读 |
| 根 README 时点 | 快照 18:37，执行器 19:14，Codex 19:25 | `README.md` 第 6 行 | 根 README 的“当前结论”已落后 1 小时 |

> **完整性缺口 #2**：项目只有一个 git commit（`39a9fd5`，19:43），没有分模块 tag、没有历史 diff。无法回答“这个模块 18:00 是什么状态、19:00 改了什么”。这不是功能问题，但会让集成期排障失去时间轴。

---

## 3. 五个模块逐项审计

### 3.1 模块一：素材服务与 Godot 集成

#### 结论

**素材服务本身是本项目工程质量最高的模块；但它与 Godot 的连接只到“加载器/探针”，没有进入渲染场景。作为“素材服务 + Godot 集成”模块，完成度约 60/100；作为目标 2D 链路的输入端，可用度约 30/100。**

#### 实际实现（代码级）

- 服务：`C:\Users\10839\Doubao\chats\2026-12-07\new-chat-2\asset-service`，8,553 行 Python，20 条 API：
  - 生成：`/assets/character|scene|prop|spritesheet|animation|transform|validate`
  - 入库：`/assets/upload|register|approve|index`
  - 交付：`/delivery/export|bundles|verify|status`
  - 任务：`/jobs`、`/jobs/{job_id}`
- 交付机制：`tools/godot_delivery/godot_delivery.py`
  - bundle manifest + 逐文件 SHA256
  - Windows 侧原子安装到 `res://assets/delivered/<category>/<name>/v<version>/`
  - catalog 原子更新、receipt、journal、幂等、版本冲突保护、损坏拒绝
- Godot 消费端：
  - `godot-asset-lab/project.godot` 注册 autoload：`AssetDelivery="*res://delivery/asset_library.gd"`
  - `asset_library.gd` 读取 `catalog.json`，构建 `Texture2D` / `SpriteFrames`，提供 `make_animated_sprite()`
  - `delivery_probe.gd` 做 headless 自检

#### 实测证据

| 证据 | 结果 | 路径 |
|---|---|---|
| 服务验收 17 项 | 17 passed / 0 failed / 0 not_verified，18:43:47 | `02_模块交付\素材服务\交付机制_2026-12-07\acceptance_report_17cases_2026-12-07.json` |
| 交付 E2E 18 项 | 18 passed / 0 failed / 0 not_verified，18:42:51 | `...\delivery_report_18cases_2026-12-07.json` |
| 替换/保留 | T10 `versions=[1,2]`、`catalog current=2`、v1 哈希不变 | 同上 T10 |
| 损坏拒绝 | T12 篡改 1 字节 → 服务与导入器双拒绝 → 恢复 `verify=true` | 同上 T12 |
| 版本冲突 | T14 `VERSION_CONFLICT`，v1 字节未变 | 同上 T14 |
| Godot 探针 | T15：Godot 4.7.2 导入，16 资产全部 `ok=true`，六类齐全 | 同上 T15 |
| 完整性校验 | T16 `checked_versions=20` | 同上 T16 |
| 回执/目录一致 | T18 `receipt=already_installed, assets=16` | 同上 T18 |
| 实时状态 | `/assets/index` 16 资产；`/delivery/bundles` 20 包；`/delivery/status` exchange `mounted=true` | 本次实测 |
| 实时健康 | `status=ok, version=1.0.0` | `GET :8101/health`（本次实测） |

#### 已实现 / 未实现 / 未验证

**已实现**

- 资产生成、清理、量化、上传、注册、审批、索引。
- 版本化目录与 content hash；v1/v2 并存；旧版本保留。
- bundle → 原子安装 → catalog → 校验 → 回执的完整闭环。
- Godot 4.7.2 的 headless 导入与六类资产加载。
- 安全边界：manifest 穿越、目录穿越、1 字节篡改、幂等安装。

**未实现**

- **`asset-descriptor/1`**：没有 `origin(foot_anchor)`、`bounds`、`rig`、`contact_points`、`actions(contact_frame/posture/requirements)`、`prop.interaction_points`、`scene.ground_y/obstacles`。这些字段在 `godot-contact-lab` 的夹具里有，但交付 catalog 里没有。
- **2D 场景工厂**：`asset_library.gd` 能造 `AnimatedSprite2D`，但没有代码把角色、道具、场景组装成一个可渲染的 `SpriteActor/Prop` 场景。
- **真实生产资产**：交付 catalog 16 个资产中，11 个是 character，其中 10 个是 `dlv_*` / `dlvdup_*` / `dlv_probe*` 测试产物；真正有意义的只有 `character/hero_knight`、`action/knight_walk`、`prop/potion_red`、`scene/meadow_village`、`effect/spark_burst`、`expression/hero_smile` 六个。
- **场景规格**：`scene/meadow_village` 是 96×64 单张静态图；DSL 世界是 320×180；没有 tiling、layers、parallax、collision。

**未验证**

- 位图角色在 320×180 场景中的实际渲染。T15 只证明“纹理能加载、帧数对”，不证明“角色能站在 groundY、能走、能按按钮”。
- 交付道具的交互点。`prop/potion_red` 没有 `interaction_points`；只有 contact-lab 夹具的 `fx_prop_P1..P6` 有。
- 30fps 下的动画时序：`character/hero_knight` 是 4×150ms=600ms，恰好 18 帧 @30fps，但它是正面 idle；`action/knight_walk` 是 120+120+160+120=520ms = 15.6 帧 @30fps，不是整数帧；catalog 对 action 的 `durations_ms`/`suggested_fps` 还是 `null`。

#### 关键代码证据

- `godot-asset-lab/timeline.gd` 第 49 行默认选择 `courier@1 / steady@1 / beacon@1`，第 56–57 行从 legacy `assets/catalog.json` `load()` 这些 `.tscn`（`res://assets/actors/courier.tscn`、`res://assets/motion/steady.json`、`res://assets/props/beacon.tscn`）。
- `godot-asset-lab/actor.gd` 用 `draw_rect()` 程序化绘制角色；`beacon.gd` 同样程序化绘制道具。**整条 2D 渲染链没有任何一张交付的 PNG 进入场景。**
- 全项目搜索 `AssetDelivery`：只出现在 `delivery/asset_library.gd` 自身和 `delivery/delivery_probe.gd`；`timeline.gd`、`main.tscn` 从未引用。
- `contact-lab` 的 `report.md` 明确写：**“位图（sprite sheet）资产管线 NOT TESTED；现工程与夹具均为程序化绘制，无贴图资产。”**（`E:\AnimationLab\renders\godot-asset-lab\validation-20261206-contact-compat\report.md` L24/L439；同目录 `verification.json` 的 `assetsAre` 也写 `procedurally drawn ... not sprite sheets`）
- 同一报告的 D-09：**“资产是程序化绘制脚本而非位图资产……无法对接 sprite sheet / 图集 / 骨骼工具链。”**

#### 完成度

| 维度 | 分数 | 理由 |
|---|---|---|
| 服务/交付工具 | 92 | 17/17、18/18、实时健康、原子安装、安全测试齐全 |
| Godot 加载层 | 90 | autoload + probe + 16 资产加载 |
| Godot 上镜/场景工厂 | 10 | 只有 loader，没有 actor/prop 装配，渲染仍程序化 |
| 素材内容 | 15 | 1 个可用角色 + 1 个正面“walk”+ 1 个道具 + 1 张 96×64 场景；10/11 角色是测试产物 |
| **模块综合** | **60** | 工具强，集成弱，内容不足 |
| **目标链路可用度** | **30** | 可作为“文件与目录”输入，不能作为“可上镜角色”输入 |

---

### 3.2 模块二：AI 导演 DSL

#### 结论

**DSL 是本项目设计质量最高的协议，但它是一份“没有执行者的合同”。规范、Schema、validator、示例、反例测试都成立（18/18），但没有编译器、没有执行器，且它的资产宇宙是 contact-lab 夹具，不是交付素材。完成度约 72/100；目标链路可用度约 10/100。**

#### 实际实现

- `E:\AnimationLab\director-spec\DSL_SPEC.md`：v0.1 规范，约 360 行。
- `director-dsl-v0.1.schema.json`：JSON Schema draft 2020-12，覆盖 `document/patch`、`project/scenes/timeline`、`camera/move/interact/set_state`、`when.after`。
- `validator/validate.py`：683 行手写语义校验器（全模块 747 行含 64 行测试），覆盖 id 唯一、引用存在、时间轴单调、事件越界、groundY、交互目标必须是 prop、`when.after` 无环、资产目录可选检查。
- `examples/`：4 个正向示例（单角色、双角色并行、camera、patch）。
- `tests/run_tests.py`：2 个正向 + 12 个反向 + 4 个示例 = 18 用例。

#### 实测证据

| 证据 | 结果 | 路径 |
|---|---|---|
| DSL 测试复跑 | **18/18 通过**（本次实际执行） | `E:\AnimationLab\director-spec\tests\run_tests.py` |
| 双角色并行 | 示例 02 通过（无 catalog 时） | `examples/02-two-actors-parallel.json` |
| 与 contact-lab catalog | 通过（资产引用全部存在） | `--catalog ...godot-contact-lab\data\catalog.json` |
| 与交付 catalog | **3 条 ERROR：`fx_actor_A2/A1`、`fx_prop_P2` 不存在** | `--catalog ...godot-asset-lab\assets\delivered\catalog.json` |
| 与 legacy catalog | **同样 3 条 ERROR** | `--catalog ...godot-asset-lab\assets\catalog.json` |
| Schema 是否被使用 | **没有**：validator 不 import jsonschema；本机 `python -c "import jsonschema"` 返回缺失；无任何测试调用 schema | 代码检查 |
| 画布约束 | validator 接受 640×360（本次构造临时文档实测通过），而 2D 引擎固定 320×180 | `validator/validate.py` + `project.godot` |

#### 能力核对（逐条回答任务书）

| 问题 | 结论 | 证据 |
|---|---|---|
| 是否有正式 JSON Schema？ | **有文件，但不是运行中的正式契约**。`$id`/draft 2020-12 齐全；没有任何运行时使用它 | `director-dsl-v0.1.schema.json`；`validate.py` 无 jsonschema |
| 是否能够验证输入？ | **能**，但只走手写 validator；资产检查是可选项 | 18/18；`--catalog` 可选 |
| 是否支持场景、角色、动作、镜头、时间轴？ | **支持**：scene/actor/prop；3 类事件（`move/interact/set_state`）；4 类 camera（`fixed/pan/follow/close_up`）；timeline/shots；`when.after` | `DSL_SPEC.md` §4–§10；schema `$defs.event` |
| 是否能够描述多角色并行交互？ | **能描述并行事件**；**不能描述角色-角色交互**（`interact` 的 target 只能是 prop） | `validate.py` 的 `interact-non-prop` 反例 |
| 是否与 Godot 执行器兼容？ | **不兼容**。没有编译器；2D `timeline.gd` 只读 4 个字段；3D executor 只吃 `director.runtime.test-task` 的 3D ops | 见 §4.2/§4.6 |

#### 已实现 / 未实现 / 未验证

**已实现**

- 规范、Schema、validator、正反例、18/18。
- 多角色并行、镜头、时间轴、`when.after`、patch 合并语义。
- 资产目录可选校验（catalog 格式为 `{actor: {"id@ver": path}, prop: {...}}`）。

**未实现**

- **DSL → 执行 IR 的编译器**（最关键的缺失）。
- **任何消费 DSL 的执行器**：2D `timeline.gd` 不是，3D `task_spec.gd` 也不是。
- Schema 的机器校验路径：环境没有 `jsonschema`，项目没有 `requirements`；Schema 与 validator 是两套手写真值，存在漂移风险。
- 角色-角色交互、深度排序/遮挡、图层、音频/字幕/转场。
- 资产语义：DSL 用 `state/pose/kind` 表达动作语义，但**不引用 `action/*` 资产**，也不表达接触帧、脚锚、交互点几何；这些全部依赖执行器隐式约定。

**未验证**

- DSL 在真实 320×180 工程中的执行。
- 与交付素材 catalog 的兼容（已实证失败）。
- Schema 自身是否合法（没有 meta-schema 校验记录）。

#### 关键矛盾

DSL_SPEC §2 把“执行环境已核实”指向 `godot-contact-lab` 的 `resolver.gd`、`data/actors/*.json`、`groundY=139`——**那是夹具工程，不是生产工程**。同一节又写“资产引用格式 `assetId@assetVersion`，catalog 由执行侧提供”。这把 DSL 锚定在了夹具宇宙：

- 夹具：`fx_actor_A1..A9@1.0.0`，9 角色 / 6 道具 / 4 动作，程序化绘制。
- 交付：`character/hero_knight@1`、`action/knight_walk@1`、`prop/potion_red@1`，位图，无动作/接触点。

两边不是“ID 命名不同”，而是**资产能力模型不同**：夹具角色有 `rig/contact_points/actions`，交付角色只有 4 帧正面 idle。DSL 的 `interact` 在交付资产上无点可按。

#### 完成度

| 维度 | 分数 | 理由 |
|---|---|---|
| 规范/Schema/validator | 85 | 结构完整、反例充分、18/18 |
| 与执行器兼容 | 0 | 无编译器、无消费者 |
| 与交付资产兼容 | 5 | 实证 3 条资产不存在 |
| **模块综合** | **72** | 作为“协议设计”优秀；作为“生产协议”未落地 |
| **目标链路可用度** | **10** | 只能校验手写文档 |

---

### 3.3 模块三：Godot 自动执行与渲染引擎

#### 结论

**这里有两个不同的东西，被同一个“生产执行器”名字混在一起：**

1. **`director-runtime-spike`**：一个工程质量很高的**通用 3D 执行器**，45/45 验收、确定性哈希、PNG/视频输出齐全；但它只吃 3D `director.runtime.test-task`，`boot.gd` 强制 `Node3D` 根，**不能加载 2D 像素工程，不能解析导演 DSL，不能消费交付位图**。
2. **`godot-asset-lab` + `timeline.gd`**：一个**固定镜头的 2D 演示**，能 320×180/30fps 输出 300 帧、双跑 300/300 一致；但镜头、走位、camera 全部硬编码，交互帧只在 90–140、信号帧只在“≥交互帧且 <200”的窄区间可调，**不是通用执行器**。29s 成片用的是同规格的 `godot-engine-lab` 300 帧，不是本工程的输出。

**作为“本项目的 2D 生产执行器”，模块完成度约 40/100；目标链路可用度约 10/100。** 3D 子项自身 82/100，但不能计入 2D 目标。

#### 实际实现

**3D 执行器（`E:\AnimationLab\director-runtime-spike`）**

- `tools/director_runtime.py`：外部 CLI，`run/encode/inspect`。
- `runtime/task_spec.gd`：6 类 op：`place_object / spawn_object / animate_object / control_camera / play_action / inspect_scene`；`spawn_object` 只支持 `box/sphere/capsule`；`position` 是 `Vector3`。
- `runtime/boot.gd`：`extends Node3D`；第 119 行 `packed.instantiate() as Node3D`；第 121 行若根不是 `Node3D` 直接 `SCENE_ROOT` 失败。
- 输出：PNG 序列 + manifest + `state_trace.jsonl` + MP4；双跑 det-a/act-a 哈希一致。
- 验收：45 项，510 张 PNG（7 个 render），`preview_det-a_640x360_60f_30fps.mp4`。

**2D 演示（`E:\AnimationLab\projects\godot-asset-lab`）**

- `project.godot`：320×180 viewport，640×360 window，`stretch/mode="viewport"`，`scale_mode="integer"`，nearest，30fps 由 `--write-movie` 固定。
- `timeline.gd`：`interaction_frame`/`signal_frame` 的默认值 132/150 可被 `shot.json` 覆盖，但交互帧被限制在 90–140、信号帧必须 ≥交互帧且 <200；`stop_x` 由 prop 位置推导（当前 shot 为 282）；走位段 45/202/261、离场 377、camera 160/178/295/118、zoom 2 硬编码；`shot.json` 只读 `interactionFrame/signalFrame/signalColor/assets` 四个字段。
- `actor.gd` / `beacon.gd`：`draw_rect()` 程序化绘制，不是位图。
- `Render-Shot.ps1`：固定 `--quit-after 300`，30fps，输出 300 帧。

#### 实测证据

| 证据 | 结果 | 路径 |
|---|---|---|
| 3D 验收 | **45/45** 项 `ok=true`；7 个 render；510 PNG | `03_证据\Godot执行器_2026-12-07\acceptance_45项.json` |
| 3D 确定性 | det-a/act-a 双跑；manifest 双哈希 + `state_trace.jsonl` | `03_证据\Godot执行器_2026-12-07\det-a\`、`act-a\` |
| 3D 成片 | 640×360，60 帧，30fps，56.4 KB | `03_证据\Godot执行器_2026-12-07\preview_det-a_640x360_60f_30fps.mp4` |
| 3D 画面 | 胶囊 + 立方体 + 球，灰色 3D 地面 | `关键帧\det-a_frame_00030.png`（本次目视） |
| 2D 基线 | 300 帧 PNG，320×180，30fps | `E:\AnimationLab\renders\godot-engine-lab\validation-20261206\baseline` |
| 2D 确定性 | **300/300 帧字节一致**；108/108 矩阵 PNG 一致 | `E:\AnimationLab\renders\godot-asset-lab\validation-20261206-contact-compat\verification.json → determinism` |
| 2D 成片 | 29.000s，960×540，30fps，h264+aac；源为 `godot-engine-lab` 300 帧 | `03_证据\成片\final-compose_29s.mp4`（本次 ffprobe） |
| 2D 画面 | 侧视像素小人 + 信标 + 夜景，320×180（asset-lab 同规格样例） | `renders\godot-asset-lab\validation-20261206\baseline\frame00000132.png`（本次目视） |
| 2D 工程能力 | D-01..D-09 全 FAIL：无接触点、无动作能力、空间硬编码、新资产要写代码、无版本校验、程序化绘制 | `02_模块交付\Godot\接触兼容报告_2026-12-06.md` |
| 夹具能力 | 108 组合 92 PASS / 16 合理 FAIL / 0 BLOCKED；但只在 contact-lab 夹具上 | 同上 |

#### 逐条回答任务书

| 问题 | 结论 | 证据 |
|---|---|---|
| 是否可以通过外部程序调用？ | **3D 可以**（`director_runtime.py run` 参数化）；**2D 只能固定启动**（`Render-Shot.ps1` 固定单 shot/300 帧），没有任务参数 API | `tools/director_runtime.py`；`Render-Shot.ps1` |
| 是否能够解析导演指令？ | **不能**。3D 吃 `director.runtime.test-task`；2D 吃 4 字段 `shot.json`；都不是 DSL | `task_spec.gd`；`shot.json` |
| 是否能够自动创建场景和对象？ | **3D 能**（box/sphere/capsule）；**2D 不能**（`main.tscn` 固定 actor+prop） | `task_spec.gd`；`main.tscn` |
| 是否能够执行动作和镜头调度？ | **3D 能**（transform keyframes + Camera3D）；**2D 只有一套写死的动作/镜头** | `task_spec.gd`；`timeline.gd` |
| 是否能够输出 PNG 序列和视频？ | **两者都能** | 3D acceptance；2D 300 帧（asset-lab）；29s 成片（engine-lab 300 帧） |
| 是否有重复执行和确定性测试？ | **3D 有 45/45 双跑**；**2D 有 300/300 双跑**，但只对固定镜头 | 3D `acceptance.json`；2D `verification.json` |

#### 已实现 / 未实现 / 未验证

**已实现**

- 3D 外部调用、任务校验、场景加载、对象创建、transform/相机、PNG/manifest/MP4、错误码、双跑确定性。
- 2D 固定镜头的 300 帧渲染、30fps、320×180、双跑一致、video-service 成片。

**未实现/错位**

- **2D 通用执行器**：没有事件调度器、没有 camera 曲线、没有多角色/多道具装配、没有外部 API。
- **DSL → 2D**：完全没有。
- **位图角色装配**：`AssetDelivery` 只被 probe 使用；`timeline.gd`/`actor.gd` 仍是程序化绘制。
- **3D 执行器加载 2D 工程**：`boot.gd` 强制 `Node3D`，直接失败。
- **无人值守渲染**：`--headless` 只有 64×64 空视口，不能出图；需要交互式桌面（见 `验收摘要_2026-12-07.md` §8.3、`截图探针记录_2026-12-07.md`）。

**未验证**

- DSL 驱动的 2D 渲染。
- 位图角色在真实场景中的落地。
- 多镜头拼接、转场、音画同步：29s 是 3 段同规格程序化镜头 + 转场/混音/字幕，不是多角色/多动作的生产级拼接。

#### 完成度

| 子项 | 分数 | 理由 |
|---|---|---|
| 3D 通用执行器（自身范围） | 82 | 45/45、双跑、PNG/视频、错误处理齐全 |
| 2D 固定镜头渲染 | 70 | 300 帧、30fps、确定性、成片 |
| 2D 通用执行/DSL | 10 | 硬编码、无外部 API、无位图 |
| **模块综合（按 2D 目标）** | **40** | 渲染底座可用，执行语义缺失 |
| **目标链路可用度** | **10** | 只能作为“固定 demo 渲染器” |

---

### 3.4 模块四：Codex 导演 Agent

#### 结论

**这是一个真实、完整、经过真实 Codex 调用验证的服务，不是骨架。但它是一个“导演台本生成器”，不是“可编排的生产节点”：输出是散文式 `DirectorPlan`，不是 DSL；预演是 simulated；默认执行器是 mock；资产目录指向 contact-lab 夹具；HTTP 契约与 n8n 完全对不上。完成度约 78/100；目标链路可用度约 15/100。**

#### 实际实现

- `E:\AnimationLab\director-agent`：4,877 行 TypeScript / 32 文件。
- HTTP 服务：`127.0.0.1:17861`，路由：
  - `GET /healthz`
  - `GET /v1/capabilities`
  - `POST /v1/tasks`
  - `GET /v1/tasks`、`GET /v1/tasks/:id`、`GET /v1/tasks/:id/events`、`GET /v1/tasks/:id/result`
  - `POST /v1/tasks/:id/cancel`
  - `POST /v1/tasks/:id/review`
- 任务管理：`queued / running / awaiting_review / succeeded / failed / cancelled`；队列上限、wall-clock 超时、no-progress 超时、token budget、取消、重启恢复、评审轮次（默认 2）。
- Codex 执行器：`src/core/executors/codexExecutor.ts`
  - 调用 `codex exec --json --output-schema`
  - 注入 MCP server（6 个工具）
  - `-c sandbox_mode="read-only"`、`-c approval_policy="on-request"`、`approvals_reviewer="auto_review"`；`--ignore-user-config`、`--output-schema`、`--output-last-message`
  - 进程树 kill、超时、stderr 截断、错误映射
- 工具：`production_read / knowledge_search / asset_search / write_artifact / godot_capture / dsl_validate`
- 资产目录：`config/director.config.json` 第 41 行指向 `E:\AnimationLab\projects\godot-contact-lab\data\catalog.json`（夹具）。
- Godot 桥：`enabled=false`、`dryRun=true`（第 44–47 行）。

#### 实测证据

| 证据 | 结果 | 路径 |
|---|---|---|
| 单元/集成测试 | **17/17 passed**（node:test） | `director-agent\docs\TEST_REPORT.md` |
| 真实 Codex 验证 | **4/4 PASS**：C1 CLI 存在/可执行/已认证；C2 无人值守 `codex exec` 返回预期 token；C3 端到端导演任务（结构化输出 + MCP + 产物落盘）；C4 评审意见驱动 resume 修改 | `docs\CODEX_VERIFICATION.md` |
| 最终任务 | `task-mxd6klnk-5ae89f`，`succeeded`，4 镜头 / 1 场景 / **11 次工具调用** / 727,739 tokens / 193,433 ms | `E:\AnimationLab\director-agent\data\tasks\task-mxd6klnk-5ae89f\result.json` |
| 工具审计 | 11 次 `tools.jsonl`；两次 `godot_capture` 均 `simulated` | 同任务目录 `tools.jsonl` |
| 真实 Codex CLI | `codex-cli 0.173.0-alpha.4.1` 存在 | 本次 `codex.exe --version` |
| 默认模式 | `defaultMode: "mock"` | `config/director.config.json` 第 11 行 |
| 资产落地 | 最终台本用 `fx_actor_A5@1.0.0`、`fx_prop_P3@1.0.0`（夹具 ID） | `workspace\...\script\director-script.json` 第 44/47 行 |
| 输出结构 | `characters`/`props` 是字符串数组；`durationSeconds` 是秒；无帧号、无 shot 起止 | `src/director/schema.ts` |

#### 逐条回答任务书

| 问题 | 结论 | 证据 |
|---|---|---|
| 是否真正调用 Codex？ | **是**。C2–C4 是真实 `codex exec`；C1 证明 CLI 可用且已认证；有 thread/token/时长 | `CODEX_VERIFICATION.md` |
| 是否能够自主分析剧本？ | **能**，输入 brief/script 文本；C3/C4 已验证中文任务；未验证完整多场景长剧本 | `src/director/prompt.ts` + C3/C4 |
| 是否能够调用外部工具？ | **能**，6 个 MCP 工具；但 `godot_capture` 当前 dry-run，`dsl_validate` 不传 catalog，`asset_search` 读夹具 | `src/tools/handlers.ts` |
| 是否具备任务管理、日志、超时和错误处理？ | **具备**：状态机、队列、超时、预算、取消、重启恢复、JSONL 日志、17 项测试 | `src/core/taskManager.ts`；`TEST_REPORT.md` |
| 是否能够观察预演结果并修改场景？ | **不能**。`godotCapture` 是真实 HTTP 客户端，但配置 `dryRun=true`、`enabled=false`，且项目中没有该 bridge 服务；验证运行全部 `simulated`。没有图像/视频读取工具，没有场景对象修改工具 | `handlers.ts` 第 218–258 行；`tools.jsonl` |
| 是否只是一个尚未完成的服务骨架？ | **不是骨架**；它是完整服务。但它是**孤岛**：输出不是可执行 IR，接口不是 n8n 契约 | 见 §4.3/§4.7 |

#### 已实现 / 未实现 / 未验证

**已实现**

- 真实 Codex CLI 调用、MCP 工具、结构化输出 schema、任务状态机、日志、超时、取消、重启恢复、评审轮次。
- 6 个工具的真实实现（其中 3 个有落地缺口）。
- 17/17 测试、4/4 真实 Codex 验证。

**未实现/错位**

- **输出不是 DSL**：`DirectorPlan` 是“创作台本”（title/logline/visualThesis/narrativeBeats/scenes/shots），不是 `director-dsl/0.1`。`characters`/`props` 是自由字符串，`shots[].durationSeconds` 是秒，无 `start/end` 帧、无 `assetId/assetVersion` 结构、无事件 `target/point`。
- **没有 `POST /director/v1/plan`、`/director/v1/preview`**。
- **没有观察预演**：`godot_capture` 的 bridge 不存在；无图像输入；评审只接收 `notes` 字符串。
- **默认 mock**：不显式传 `mode=codex` 时，任务是模拟的；这对 n8n/无人值守是陷阱。
- **资产夹具化**：`assetCatalogPath` 指向 contact-lab；`dsl_validate` 不传 `--catalog`；最终台本用夹具 ID。

**未验证**

- `DirectorPlan → DSL` 的可编译性（没有编译器）。
- 生成计划能否在 2D 工程渲染。
- 长剧本、多场景、多角色的稳定性。

#### 关键代码证据

- `src/director/schema.ts` 第 57–58 行：`scenes[].characters: string[]`、`props: string[]`；第 75 行：`shots[].durationSeconds`；没有 `startFrame/endFrame`。
- 最终台本第 44 行：`"fx_actor_A5@1.0.0 饰信使，使用 idle、walk、press_stand"`——**资产 ID、动作、角色名混在一个字符串里**，机器无法稳定解析。
- `handlers.ts` 第 296–299 行：`runDslValidator(payload.path)` 没有 `--catalog`，所以资产引用不会被检查。
- `handlers.ts` 第 225–232 行：`godotDryRun` 为真时直接返回 `{status:'simulated'}`，不启动引擎、不碰工程。
- `config/director.config.json`：`defaultMode=mock`、`assetCatalogPath=contact-lab`、`godotBridge.enabled=false`、`dryRun=true`。

#### 完成度

| 维度 | 分数 | 理由 |
|---|---|---|
| 服务/任务管理/Codex 调用 | 88 | 17/17、4/4、真实 CLI、完整状态机 |
| 输出可执行性 | 15 | 散文 JSON，无帧号/结构化资产/事件 |
| 与项目接口 | 10 | 端口/路径/鉴权/payload 全不匹配 |
| 预演观察 | 0 | simulated，无 bridge，无图像工具 |
| **模块综合** | **78** | 独立服务优秀，集成价值未释放 |
| **目标链路可用度** | **15** | 只能人工读台本 |

---

### 3.5 模块五：独立评审系统

#### 结论

**只有设计，没有运行时。8 个文件全部是 Markdown/JSON Schema/示例；没有一行 Python/TS/JS；没有 `review-runtime` 目录；没有模型；没有一次真实评审报告。完成度约 8/100；目标链路可用度 0。**

#### 实际实现

项目内 `02_模块交付\评审系统\`（8 文件，全部文档/JSON）：

- `00_评审系统总览_v1.0.md`
- `01_评审架构_v1.0.md`（第 3 行明确“状态：设计稿（未实现）”）
- `02_评审报告_schema_v1.0.json`（v1.0.0，含 `issues[].location.shot_id/time_start_ms/time_end_ms/frame_start/frame_end`）
- `02_评审报告_示例.json`
- `03_评审标准与锚点_v1.0.md`
- `04_导演基准题库_v1.0.md`
- `05_模型兼容性_v1.0.md`
- `06_测试与校准_v1.0.md`

原件 `E:\AnimationLab\review-spec`（8 文件）：

- `01-review-architecture.md`（第 3 行明确“状态：设计稿（未实现）”）
- `02-review-report.schema.json`（v1.0.0，含 `issues[].location.shot_id/time_start_ms/time_end_ms/frame_start/frame_end`）
- `02-review-report.example.json`
- `03-review-standards-and-anchors.md`
- `04-director-benchmark.md`
- `05-model-compatibility.md`
- `06-test-and-calibration.md`
- `README.md`

#### 实测证据

| 检查 | 结果 | 证据 |
|---|---|---|
| 是否有可执行代码 | **无**：0 个 `.py/.ts/.js` | `E:\AnimationLab\review-spec` 文件清单 |
| 是否有运行时目录 | **无**：`E:\AnimationLab\review-runtime` 不存在 | `Test-Path` 为 False |
| 是否能读预演视频 | **设计有**（ffprobe/FFmpeg/PySceneDetect），无代码 | `01-review-architecture.md` L1 |
| 是否有程序化检查 | **设计有**（黑帧/冻结/时长/分辨率/字幕安全区），无代码 | 同上 |
| 是否接多模态模型 | **设计有**（Qwen3-VL-8B Q4_K_M 压线可行、Qwen2.5-VL-7B Q4 可行；Omni 视频输入不可行），本机无 ollama/vLLM/Qwen 容器/模型目录 | `05-model-compatibility.md`；本次检查 |
| 是否能出带时间位置报告 | **Schema 支持**（`location.shot_id/time_start_ms/time_end_ms/frame_start/frame_end`），无运行时 | `02-review-report.schema.json` 第 187–195 行 |
| 是否能交给导演 Agent | **没有结构化通道**：报告 schema 不写回；导演 review API 只收 `notes: string`；DIR-03 返回 `not_connected` | `02-review-report.schema.json` 第 26 行；`taskManager.ts` 第 265–306 行；n8n DIR-03 |

#### 逐条回答任务书

| 问题 | 结论 |
|---|---|
| 是否能够读取预演视频？ | **设计能，运行时不能** |
| 是否具备程序化检查？ | **设计有清单，0 实现** |
| 是否真正接入多模态模型？ | **没有**；只有选型报告，无客户端、无模型、无推理记录 |
| 是否能生成带时间位置的评审报告？ | **Schema 能表达，但没有生成器** |
| 是否能将修改意见交给导演 Agent？ | **不能**；无 `request_id`/`preview_ref`，无结构化 issue→revision 映射，导演只收一段文本 |
| 是否只是尚未完成的服务骨架？ | **连骨架都不是**：没有服务、没有入口、没有测试；是设计稿 |

#### 设计层面的两个问题

1. **报告与导演流 ID 不闭环**：报告只有 `report_id/project_id/artifact_id`，没有 n8n 的 `work_id/request_id`、没有 `preview_ref`。即使运行时写出来，导演也无法把“这条意见”对应到“哪次任务、哪个预演”。
2. **L1 与 video-service 重复**：评审架构计划自带 ffprobe/FFmpeg/黑帧/冻结/场景检测；video-service 已有 `/quality/check`、`/analysis/full`、`/analysis/scenes`、`/analysis/keyframes`、`/analysis/contact-sheet`。如果不明确“只调用、不重写”，会出现第三套 QC 阈值。

#### 完成度

| 维度 | 分数 | 理由 |
|---|---|---|
| 设计/标准/Schema | 80 | 结构完整、九维锚点、模型选型认真 |
| 运行时 | 0 | 无代码、无模型、无报告 |
| 与导演反馈 | 0 | 无结构化契约 |
| **模块综合** | **8** | 设计稿不是交付 |
| **目标链路可用度** | **0** | 不能接入 |

---

## 4. 跨模块接口兼容性

### 4.1 六套协议总表

当前项目里同时存在六套“导演/执行/评审”数据模型，彼此不是字段差异，而是**语义模型差异**。

| # | 协议 | 生产者 | 消费者 | 顶层字段 | 镜头单位 | 资产引用 | 时间 | 坐标 |
|---|---|---|---|---|---|---|---|---|
| P1 | `godot-asset-catalog/1` | asset-service delivery | Godot loader | `schema, generated_at, project, assets` | 无 | `category/name` + int version | `durations_ms`（部分 null） | 无 |
| P2 | `director-dsl/0.1` | 人手/未来编译器 | validator（唯一） | `dsl, schemaVersion, kind, project, scenes, timeline` | `timeline[].id`，`start/end` 帧 | `assetId` + `assetVersion`（语义化） | 整数帧 @30 | 2D 像素，320×180，groundY=139 |
| P3 | `director.runtime.test-task/1` | 3D CLI | 3D executor | `format, version, label, scene, render, ops, note` | 无（op 序列） | 无 | `frame_start/frame_end` + fps | 3D `Vector3`，任意视口 |
| P4 | `DirectorPlan`（Codex） | director-agent | 人/未来编译器 | `title, logline, visualThesis, narrativeBeats, scenes, shots, soundPlan, toolUsage, risks, reviewResponse` | `shots[].id`，`durationSeconds` | `characters[]`/`props[]` **自由字符串** | 秒（float） | 散文描述 |
| P5 | n8n DIR-01 plan（`contract_version=dir-01-v0.1`） | n8n Code 节点 | 18765（不存在） | `version, shots` | `shots[].shot_id`，`duration_frames` | `asset_refs[]` 字符串 | 帧 + `fps` | `scene`/`camera` 自由对象 |
| P6 | `review-report/1.0.0` | review（未实现） | 人/未来导演 | `schema_version, report_id, project_id, artifact_id, artifact_type, gate, created_at, reviewer, inputs, technical, issues, aesthetic_scores, hard_fail, verdict` | `location.shot_id` | `artifact_id`（哈希） | `time_start_ms/time_end_ms` + `frame_start/frame_end` | 无 |

**结论：六套模型（含评审），没有一套是端到端贯通的。** “统一接口清单 v0” 里写的 `director_dsl` 契约（`dsl_version/work_id/request_id/shots[]`）**并不是实际 DSL v0.1**；它更像 n8n P5 + 一些愿望字段，不能当作已存在的统一协议。

### 4.2 JSON 字段逐项对照

| 语义 | DSL P2 | Codex P4 | n8n P5 | 评审 P6 | 冲突 |
|---|---|---|---|---|---|
| 作品 ID | `project.id` | 无 | `work_id` | `project_id` | 三套命名，Codex 缺 |
| 请求 ID | 无 | 无 | `request_id` | 无 | 评审/DSL 无法关联 |
| 镜头 ID | `timeline[].id` | `shots[].id` | `shot_id` | `location.shot_id` | 字段名/层级不同 |
| 时长 | `start/end`（帧） | `durationSeconds`（秒） | `duration_frames`（帧） | `time_start_ms/time_end_ms`（毫秒） | **帧/秒/毫秒三制** |
| 资产引用 | `assetId` + `assetVersion` | 散文 `"fx_actor_A5@1.0.0 饰..."` | `asset_refs[]` 字符串 | `artifact_id` 哈希 | 无法直接映射 |
| 角色 | `actors[].id` | `characters[]` 字符串 | 无（事件只有 action） | 无 | n8n 不能表达“谁做” |
| 动作 | `event.type` + `kind/pose` | `action` 散文 | `event.action` | 无 | Codex 不可编译 |
| 交互点 | `event.point` | 散文 `button_L` | 无 | 无 | n8n 丢失交互点 |
| 镜头 | `camera[].action/position/zoom` | `shotSize/angle/lensMm/movement` | `camera` 自由对象 | 无 | 2D 参数 vs 电影参数 |
| 场景 | `scene.id` | `sceneId` | `scene` 对象 | 无 | 结构不同 |
| 评审结论 | 无 | `reviewResponse` | `verdict` | `verdict.result` | 三套 |

**最致命的一条**：Codex 的 `characters`/`props` 是字符串数组。最终台本把“资产 ID + 角色名 + 动作列表”塞进一个字符串：

```json
"fx_actor_A5@1.0.0 饰信使，使用 idle、walk、press_stand"
```

这意味着 `DirectorPlan → DSL` **不可能做确定性编译**，只能再让一个 LLM 去解析散文。这是架构性缺陷，不是字段改名能解决的。

### 4.3 API 地址、端口、路径、鉴权

| 调用 | 目标 | 方法/路径 | 鉴权 | 实测/结论 |
|---|---|---|---|---|
| n8n 导演流 → 导演服务 | `host.docker.internal:18765` | `POST /director/v1/plan` | 复用旧桥凭据（`x-animation-key`） | **404 Not Found**（3 次，16:24/16:26/16:27） |
| n8n 导演流 → 预演 | `host.docker.internal:18765` | `POST /director/v1/preview` | 同上 | 不存在 |
| 导演 Agent 实际服务 | `127.0.0.1:17861` | `POST /v1/tasks` | `x-director-key` | 未启动；端口/路径/鉴权全不匹配 |
| 旧转码桥 | `127.0.0.1:18765` | `POST /jobs/png-to-mp4` | `x-animation-key` | 可运行，但**忽略请求体**，固定转同一张 smoke PNG，2 秒输出 |
| 素材服务 | `127.0.0.1:8101` | `GET /health` | — | 200，`ok` |
| 视频服务 | `127.0.0.1:8102` | `GET /health` | — | 200，`ok` |
| 评审 | 无 | DIR-03 | — | `not_connected` |
| n8n | `0.0.0.0:5678` | UI/API | 自带 | 运行中；无生产主链 |

> n8n 导演流在 2026-12-06 16:11 还有一次 `success`，但其 `preview_ref` 是 `fixture-preview`，runData 是手工 fixture，不是真实 Codex/渲染/评审链。不能把这次 success 当作生产链证据。

**三个硬冲突（附一个绑定说明）**：

1. **端口**：n8n 要 18765，导演 Agent 在 17861；18765 已被旧桥占用。
2. **路径**：n8n 要 `/director/v1/plan`、`/preview`；Agent 只有 `/v1/tasks`。
3. **鉴权**：旧桥 `x-animation-key`，Agent `x-director-key`；n8n 复用旧桥 credential。
4. **绑定不是阻断项**：旧桥与 Agent 都绑 `127.0.0.1`，n8n 能到达旧桥的 18765（404 说明连接已建立），所以 `host.docker.internal` 本身能通；真正的阻断是端口（17861 vs 18765）、路径和鉴权。上生产时再决定 Agent 是否改绑 `0.0.0.0` 或加端口代理。

**payload 也不匹配**：n8n 发 `{work_id, request_id, script, goal, audience, style, strategy_version, assets[], actions[], fps, max_frames, max_attempts?}`；Agent 收 `{brief, title?, mode?, maxReviewRounds?}`；n8n 期望 `{version, shots[]}`；Agent 返回任务对象 `{task_id, state, ...}`。即使把 404 改成 200，下一步也会因字段缺失失败。

### 4.4 文件路径

| 语义 | 生产位置 | 项目副本/其他 | 消费者 | 冲突 |
|---|---|---|---|---|
| 素材库 | `asset-service:/data/assets`（宿主 `C:\...\new-chat-2\asset-service\assets`） | `data\asset-service\assets` | asset-service | 容器路径 vs Windows 路径 |
| 交换区 | `E:\AnimationLab\exchange`（容器 `/exchange`） | `data\exchange` | importer / asset-service | 两套根 |
| Godot 工程 | `E:\AnimationLab\projects\godot-asset-lab` | `data\godot\projects\godot-asset-lab` | Godot / importer | 两套根 |
| 交付 catalog | `res://assets/delivered/catalog.json` | 同上 | AssetDelivery | 只在 Godot 内 |
| DSL catalog | `data/catalog.json`（相对 director-spec） | 实际用 `godot-contact-lab\data\catalog.json` | validator / agent | **夹具 vs 交付** |
| 渲染根 | `E:\AnimationLab\renders` | `data\godot\renders` | Godot / video-service | 宿主 vs 容器 `/data/renders` |
| 视频数据 | `C:\...\new-chat-3\video-service\data` | `data\video-service\data` | video-service | 两套根 |
| 导演工作区 | `E:\AnimationLab\director-agent\workspace` | `data\director-agent\workspace` | director-agent | 两套根 |

**视频服务的硬约束**：`video-service/app/main.py` 明确“No endpoint accepts a path outside the data root”；它只接受 `/data/...` 相对路径。n8n 传的 `E:\...` Windows 路径会被拒绝。评审如果直接把 `preview_ref` 传给 video-service，必须先做路径映射。

### 4.5 资产 ID 与版本规范

| 体系 | 格式 | 版本类型 | 示例 | 存在位置 |
|---|---|---|---|---|
| asset-service / delivered catalog | `category/name` | **整数** | `character/hero_knight@1` | `godot-asset-lab/assets/delivered/catalog.json` |
| Godot legacy catalog | `id@version` | 整数（字符串键） | `courier@1`、`beacon@1` | `godot-asset-lab/assets/catalog.json` |
| DSL / contact-lab | `assetId@assetVersion` | **语义化字符串** | `fx_actor_A5@1.0.0` | `godot-contact-lab/data/catalog.json` |
| Codex 台本 | 散文 | 混在字符串 | `fx_actor_A5@1.0.0 饰信使...` | `director-script.json` |
| n8n | 自由字符串 | 无约束 | `assets[]` | 工作流导出 |
| 评审 | `artifact_id` | SHA256 | `sha256:...` | review schema |

**实证结果（本次运行）**：

```text
DSL examples/02 + contact-lab catalog  → 通过
DSL examples/02 + delivered catalog    → 3 ERROR（fx_actor_A2/A1、fx_prop_P2 不存在）
DSL examples/02 + legacy catalog       → 3 ERROR（同上）
真实资产 ID character/hero_knight@1 + delivered catalog → 仍 ERROR
```

最后一条尤其说明问题：即使把 ID 改成 `character/hero_knight`，validator 也读不到，因为 delivered catalog 是 `{schema, generated_at, project, assets}`，validator 期待 `{actor: {...}, prop: {...}}`。**这不是命名约定冲突，是 catalog schema 冲突。**

### 4.6 时间、帧率、坐标、分辨率

| 项 | 值 | 来源 | 冲突 |
|---|---|---|---|
| DSL | 30fps，整数帧，320×180，groundY=139，脚底锚点 | `DSL_SPEC.md` / schema | 与资产/引擎不一致 |
| `character/hero_knight` | 4 帧 × 150ms = 600ms = **18 帧 @30fps** | delivered catalog | 非 30fps 原生；恰好 18 帧但动作是正面 idle |
| `action/knight_walk` | 4 帧 120+120+160+120 = **520ms = 15.6 帧 @30fps** | sheet JSON | 非整数帧；catalog `durations_ms=null` |
| `prop/potion_red` / `scene/meadow_village` | 1 帧 × 100ms = 3 帧 @30fps | delivered catalog | 静态，无时序 |
| 2D Godot | 320×180 viewport，640×360 window，30fps，nearest，integer scale | `project.godot` | 与 DSL 的画布一致；但 validator 不强制 320×180 |
| 3D executor | 任意 `render.width/height`，任意 fps，`Vector3`，Node3D | `task_spec.gd` | 与 2D 完全不同 |
| video-service | 29s 成片 960×540，30fps，h264+aac；输入路径 `/data` | `ffprobe` | 与 320×180 母版不同，需要明确上采样策略 |
| n8n | `fps` 参数 + `duration_frames`；`max_frames` 必填 | 工作流 Code | 与 300 帧/10s 不一致 |
| 评审 | `time_start_ms/time_end_ms` + `frame_start/frame_end` | review schema | 与 DSL 帧、Codex 秒混用 |

**具体后果**：

- 4 帧走路 520ms，在 30fps 下是 15.6 帧；如果按 15 帧播，动作快 4%；按 16 帧播，慢 2.5%；每循环累计漂移。
- `hero_knight` 600ms = 18 帧，恰好整数，但它是正面 idle，不是侧视走路；动作语义不对。
- 3D 执行器示例 det-a 输出 640×360/60 帧；2D 输出 320×180/300 帧；video 成片 960×540；三者没有统一的 render profile。

### 4.7 导演 Agent 调用的工具是否真实存在

| 工具 | 实现 | 是否真实 | 当前实际行为 | 缺口 |
|---|---|---|---|---|
| `production_read` | `handlers.ts` | 是 | 读 `runDir/input/{brief,script,review}` | 只读本轮输入，不读全局生产库 |
| `knowledge_search` | `handlers.ts` | 是 | 读 `knowledge/*.md`（6 篇） | 与 DIR-CORE/Postgres 知识是两套 |
| `asset_search` | `handlers.ts` | 是 | 读 contact-lab catalog，返回 9 角色/6 道具/4 动作 | **夹具目录，不是交付目录** |
| `write_artifact` | `handlers.ts` | 是 | 路径白名单写入 `plan/script/notes/preview` | 不能写任意 DSL 目录（但 `script/*.json` 可） |
| `dsl_validate` | `handlers.ts` | 是 | 调 `validate.py` | **不传 `--catalog`，资产引用不校验** |
| `godot_capture` | `handlers.ts` | 是（HTTP 客户端） | `enabled=false`/`dryRun=true` → `simulated` | **没有 bridge 服务；没有图像回读** |

**结论**：六个工具都“存在”，但只有 `knowledge_search`、`write_artifact`、`production_read` 是无条件真实生效（`production_read` 只读本轮 `input/`）；`asset_search` 真实但指向夹具；`dsl_validate` 真实但漏资产；`godot_capture` 是“真客户端 + 假后端”。这足以让 Codex 生成“看起来合理”的计划，但不足以让它验证计划能执行。

### 4.8 评审输出 → 导演 Agent 是否可理解

| 评审输出 | 导演入口 | 映射 | 结论 |
|---|---|---|---|
| `verdict.result`（pass/conditional_pass/fail） | `decision`（approve/revise/reject） | 需人工规则 | 无自动映射 |
| `issues[]`（含 location/severity/fix） | `notes: string` | 只能拼成一段文本 | 结构丢失 |
| `location.shot_id` / `time_start_ms/time_end_ms` | 无对应字段 | — | 无法定位到镜头/帧 |
| `report_id` / `request_id` | 无 | — | 无法关联任务 |
| `preview_ref` | 无 | — | 无法回链预演 |
| `hard_fail` | 无 | — | 导演不知道哪些是硬失败 |

**结论：不能理解，只能“人读”。** 评审 schema 明确写“不写回导演”；导演 review API 只接收 `notes` 字符串；n8n DIR-03 是 `not_connected`。三者没有任何一个是结构化反馈通道。

### 4.9 同一功能被多个模块重复实现

| 功能 | 实现 A | 实现 B | 实现 C | 建议 |
|---|---|---|---|---|
| FFmpeg 编码 | `video-service /video/encode` | `director-runtime-spike tools/director_runtime.py encode` | 旧桥 `18765 /jobs/png-to-mp4` | **统一走 video-service** |
| 技术质检 | `video-service /quality/check` | 评审 L1 计划（黑帧/冻结/时长） | — | 评审只调用，不重写 |
| 场景检测/关键帧 | `video-service /analysis/{scenes,keyframes,contact-sheet}` | 评审 L1 计划（PySceneDetect） | — | 复用 video-service |
| 时间轴编译 | n8n Code `校验镜头与编译时间轴` | 计划中的 `dsl-compiler` | — | 抽成独立编译器，n8n 只编排 |
| 渲染入口 | `Render-Shot.ps1`（2D） | `director_runtime.py`（3D） | `delivery_probe.gd`（加载探针） | 明确“生产渲染”唯一入口 |
| 任务状态 | asset-service JSON（`/data/temp/jobs`，128 条） | video-service SQLite（571 条） | director-agent JSON（tasks） | 加 `work_id/run_id` 关联，暂不强行合库 |
| 资产目录 | asset-service registry | delivered catalog | legacy catalog / contact-lab catalog | **以 delivered + descriptor 为唯一** |
| 知识库 | director-agent `knowledge/*.md` | DIR-CORE/未来 Postgres | — | 二选一，别双写 |
| 评审契约 | review schema | n8n DIR-03 | director review `notes` | 以 review schema 为准，补映射 |
| 2D 实验工程 | `godot-engine-lab` | `godot-asset-lab` | — | 保留 `godot-asset-lab`，另一个归档 |

### 4.10 冲突登记册

| ID | 级别 | 冲突 | 证据 | 影响 |
|---|---|---|---|---|
| X-01 | **P0** | 3D 执行器被当作 2D 生产执行器 | `boot.gd:1,119,121`；`task_spec.gd` 3D ops；关键帧为胶囊/立方体 | 任何“执行器已交付”的结论都不成立 |
| X-02 | **P0** | 没有 DSL 编译器 | `director-spec` 内只有 validator；`director-agent` 只有 `dsl_validate` 工具；无编译器/执行器消费 | DSL 无法进入引擎 |
| X-03 | **P0** | 资产宇宙分裂：夹具 vs 交付 | `fx_actor_A5@1.0.0` vs `character/hero_knight@1`；validator 3 ERROR | 上游计划无法落到真实素材 |
| X-04 | **P0** | 2D 引擎不渲染交付位图 | `actor.gd` `draw_rect`；`AssetDelivery` 只被 probe 引用 | 素材服务再强也不能上镜 |
| X-05 | **P0** | Codex 输出是散文，不是 IR | `characters: string[]`；`durationSeconds`；`"fx_actor_A5...饰..."` | 无法确定性编译 |
| X-06 | **P0** | 导演服务 API 与 n8n 不匹配 | 18765 vs 17861；`/director/v1/plan` vs `/v1/tasks`；`x-animation-key` vs `x-director-key` | 404/401/字段错 |
| X-07 | **P0** | 评审运行时不存在 | `review-spec` 0 代码；`review-runtime` 不存在 | 无独立审片 |
| X-08 | **P0** | 评审→导演无结构化反馈 | report 无 request_id；导演只收 notes | 反馈回路断 |
| X-09 | **P1** | 帧/秒/毫秒三制 | DSL 帧、Codex 秒、review ms | 时序漂移 |
| X-10 | **P1** | catalog schema 不兼容 | `{actor}` vs `{assets}` | 资产校验失效 |
| X-11 | **P1** | 四套任务存储 | asset JSON / video SQLite / director JSON / n8n SQLite | 无法统一追踪 |
| X-12 | **P1** | FFmpeg/QC 重复 | 3 套编码、2 套 QC | 阈值/行为分叉 |
| X-13 | **P1** | 路径根不统一 | `/data`、`/exchange`、`res://`、`E:\` | 容器/宿主互相读不到 |
| X-14 | **P1** | 项目 data 与 live 分叉 | `data\README.md` 明说服务未切 | 双写风险 |
| X-15 | **P1** | 无人值守渲染不可用 | headless 64×64 空视口 | n8n 定时任务会失败 |
| X-16 | **P1** | 生产资产不足 | 16 资产中 10 个测试角色；1 个真实角色 | 无法支撑 10–30s 多角色片 |
| X-17 | **P2** | 文档/验收/OpenAPI 旧版共存 | 17:27 README、12 paths OpenAPI、16/1 报告 | 误判 |
| X-18 | **P2** | 单 commit、无 CI | `git log` 1 条 | 无法追溯/回归 |
| X-19 | **P2** | n8n 无外部入口 | `executeWorkflowTrigger`，无 webhook | 导演流无人调用 |
| X-20 | **P2** | Postgres 0 业务表 | `psql` 查询 | 知识/决策中心无持久化 |

---

## 5. 模块之间的依赖关系

### 5.1 实际依赖图

```text
[asset-service :8101]
   │ bundle/manifest
   ▼
[godot_delivery.py] ──原子安装──▶ [godot-asset-lab/assets/delivered/catalog.json]
                                        │ autoload
                                        ▼
                               [AssetDelivery loader]
                                        │ 只被
                                        ▼
                               [delivery_probe.gd]  ✅ 加载通过
                                        ╳
                               timeline.gd / actor.gd 不用它（仍程序化绘制）

[director-spec DSL] ──▶ [validate.py] ✅ 18/18
        ╳ 没有编译器
        ╳ 没有执行器
[director-runtime-spike 3D] ──▶ [FFmpeg] ──▶ 3D MP4 ✅ 45/45
        ╳ 只能 Node3D / 3D ops，不能 2D / DSL / 位图

[Codex CLI] ──▶ [director-agent :17861] ──▶ DirectorPlan（散文）
                     │ asset_search → contact-lab 夹具
                     │ godot_capture → simulated
                     ╳ 没有 DSL 输出 / 没有 2D 引擎 / 没有评审

[review-spec] ──计划──▶ [video-service /analysis/full, /quality/check]
        ╳ 没有运行时

[n8n 导演流] ──POST :18765/director/v1/plan──▶ [旧桥] ──▶ 404
[n8n PNG 烟雾] ──POST :18765/jobs/png-to-mp4──▶ [旧桥] ──▶ 固定 2s MP4

[godot-engine-lab 2D 程序化] ──300 PNG/段──▶ [video-service :8102] ──▶ 29s MP4 ✅
```

### 5.2 依赖矩阵

| 从 → 到 | 依赖类型 | 状态 |
|---|---|---|
| asset-service → exchange → importer | 文件 | ✅ 18/18 |
| importer → Godot catalog | 文件 | ✅ |
| Godot catalog → AssetDelivery | autoload | ✅ |
| AssetDelivery → timeline/actor | 运行时 | ❌ 未接线 |
| DSL → validator | 子进程 | ✅ 18/18 |
| DSL → compiler | 不存在 | ❌ |
| compiler → 2D engine | 不存在 | ❌ |
| 2D engine-lab → video-service | PNG/文件 | ✅ 29s |
| Codex → director-agent | 子进程/MCP | ✅ 4/4 |
| director-agent → DSL | 不存在 | ❌ |
| director-agent → Godot bridge | HTTP dry-run | ⚠️ simulated |
| review → video-service | HTTP（计划） | ❌ 无代码 |
| review → director-agent | 无 | ❌ |
| n8n → director-agent | HTTP | ❌ 404/端口/路径/鉴权 |
| n8n → asset/video | HTTP | ⚠️ 可通，但无生产主链 |
| n8n → 旧桥 | HTTP | ✅ 仅烟雾 |

### 5.3 闭环断点

```text
剧本 ✅ → Codex ✅ → DirectorPlan ✅
   → 【断点 1：没有技术导演/编译器】→ DSL ✅
   → 【断点 2：没有 2D 位图执行器】→ PNG ✅（仅程序化固定镜头）
   → video-service ✅ → 29s ✅
   → 【断点 3：没有评审运行时】→ 评审报告 ❌
   → 【断点 4：没有结构化反馈】→ 导演修订 ❌
```

四个断点里，**断点 1 和 2 是同一个“中间层”**：把创作意图变成 2D 可执行场景。断点 3/4 是评审闭环。

---

## 6. 当前可集成性判定

### 6.1 可以直接集成（已验证）

| 链路 | 证据 | 可复用程度 |
|---|---|---|
| asset-service → bundle → importer → catalog → loader | 18/18、T15、实时 16 资产 | 高：可作为资产交付层 |
| 2D Godot 固定镜头（engine-lab 300 帧/段）→ video-service（3 场景 + 混音）→ 29s | 300 帧、56/28、ffprobe | 高：可作为渲染/后期底座 |
| video-service 独立调用 | 26 paths、56/28 | 高：可直接被 n8n/评审调用 |
| DSL → validator | 18/18 | 高：可作为协议校验层 |
| Codex → DirectorPlan | 4/4、17/17 | 中：可作为创作层，但输出需再加工 |
| 3D runtime 独立调用 | 45/45 | 中：可作为通用 3D 测试 harness，不是生产 |

### 6.2 有条件集成（需要适配层）

| 链路 | 条件 |
|---|---|
| n8n → asset/video | 可通；需要 `work_id/request_id`、路径映射、失败语义 |
| n8n → 导演 Agent | 需要端口/路径/鉴权/payload 适配，或写一个 adapter |
| 评审 → video-service | 需要路径映射（只接受 `/data` 相对路径）和 `quality-profile` |
| 导演 Agent → 3D runtime | 需要 `godot_capture` 的真实 bridge 和 3D task 编译；但与 2D 目标无关 |
| 导演 Agent → DSL | 需要把 `DirectorPlan` 结构化（`characters[]` 改成对象、加帧号） |

### 6.3 不可集成（当前）

| 链路 | 原因 |
|---|---|
| DSL → 2D Godot | 没有编译器、没有通用执行器 |
| 交付位图 → 2D 场景 | 没有 descriptor/scene factory；渲染仍程序化 |
| Codex → 2D Godot | 输出散文；无 DSL；无位图 |
| 评审 → 导演 | 无运行时；无结构化反馈 |
| n8n 导演流 → 任何真实服务 | 404 + 端口 + 鉴权 + payload 四重不匹配 |
| 3D executor → 2D 工程 | `boot.gd` 强制 Node3D，直接 SCENE_ROOT 失败 |

### 6.4 必须先修复的问题（P0）

| ID | 问题 | 证据 | 修复范围 | DoD |
|---|---|---|---|---|
| P0-01 | 没有“技术导演/编译器” | 全项目无 DSL 执行消费者；`DirectorPlan` 散文 | 新建 `dsl-compiler`：`production-ir/1` ↔ DSL v0.1；输入 DirectorPlan/DSL，输出 2D 场景任务 | 同一 DSL 编译两次字节一致；错误资产/动作/帧越界必须拒绝 |
| P0-02 | 2D 引擎不能渲染交付位图 | `actor.gd` 程序化；`AssetDelivery` 只被 probe 用；D-09 | `asset-descriptor/1` + `SpriteActor/Prop` 场景工厂 + 脚锚/接触点 | 1 个真实角色 + 1 个道具从 catalog 上镜；300 帧确定性 |
| P0-03 | 资产/协议/时间基不统一 | validator 3 ERROR；`{actor}` vs `{assets}`；帧/秒/ms | 冻结唯一资产 ID（`category/name@int`）+ 唯一时间基（30fps 整数帧）+ 唯一 IR | 所有模块引用同一 schema 路径；golden 样例通过 |
| P0-04 | 导演 Agent 不可编排 | 17861 vs 18765；`/v1/tasks` vs `/director/v1/plan`；mock 默认；夹具 catalog | 加 `/director/v1/{plan,preview}` 或 adapter；端口/鉴权；输出 DSL；切 delivered catalog | n8n 3 次 success；plan 通过 DSL schema；preview_ref 可被评审消费 |
| P0-05 | 评审运行时缺失 + 反馈不可机读 | `review-spec` 0 代码；DIR-03 `not_connected`；导演只收 notes | `review-runtime` L1（复用 video-service）+ L2（可选 VLM）+ report + feedback mapping | 好/坏样例各 1 份带 shot_id/frame 的报告；导演能按结构化 issue 修订 |
| P0-06 | 编排与退役 | 旧桥 18765 硬编码；n8n 无入口；3 套 FFmpeg/2 套 QC | n8n 生产主链；退役旧桥；统一 video-service；归档重复工程 | 3 次连续成功；无 404；旧桥下线；唯一 canonical 工程/数据根 |

### 6.5 下一阶段集成顺序（建议）

> 原则：**先契约、再位图、再编译、再导演、再评审、最后 n8n。** 不要把 n8n 放在最前面，否则只是把 404 换成 500。

#### I0 契约冻结 + 仓库止血（0.5–1 天）

- 产出：`contracts/asset-descriptor-1.schema.json`、`contracts/production-ir-1.schema.json`、`contracts/render-manifest-1.schema.json`、`contracts/quality-profile-pixel-animation-v1.json`。
- 宣布唯一 canonical：2D 工程 = `godot-asset-lab`；live data root = `E:\AnimationLab`；资产 ID = `category/name@int`；时间基 = 30fps 整数帧。
- 归档：`godot-engine-lab`、`engine-smoke-test`、旧 README/OpenAPI/验收报告。
- Gate G0：4 份 schema 有 `$id`/示例；`jsonschema` 可跑；所有人引用同一路径。

#### I1 位图角色垂直切片（3–5 天，P0-02）

- 先做 1 个真实角色（侧视 `idle/walk/press_stand`）+ 1 个道具（`button_L`）+ 1 张 320×180 场景。
- `SpriteActor` / `Prop` 场景工厂：descriptor → `AnimatedSprite2D` + foot anchor + contact points，30fps 量化帧表。
- 用 `delivery_probe` 之外的**真实场景**渲染 300 帧；截图必须证明是导入 PNG，不是 `draw_rect`。
- Gate G1：角色站上 groundY；走路脚不滑；132 帧手接触按钮误差 ≤1px；300 帧双跑哈希一致。

#### I2 DSL 编译器 + 2D 调度器（3–4 天，P0-01/P0-03）

- 编译器输入 `production-ir/1`（DSL v0.1 为语义底），输出 2D 场景任务：actor/prop 实例、事件帧、camera 曲线、时长。
- 2D 调度器替换 `timeline.gd` 的硬编码：通用 actor/prop 注册、事件队列、camera、signal、多角色。
- 反例：资产不存在、动作不存在、事件越界、`when.after` 成环、duration 不是整数帧，全部拒绝。
- Gate G2：同一 DSL 编译两次字节一致；300 帧事件帧 45/132/150 误差 0；双跑 300/300 PNG 哈希一致。

#### I3 导演 Agent 适配 + 首条含 Codex 的人工 E2E（2–3 天，P0-04）

- 把 `DirectorPlan` 结构化：`characters[]` → `{assetId, version, role, actions[]}`；`durationSeconds` → `durationFrames`；shots 加 `startFrame/endFrame`。
- 新增 `/director/v1/plan`、`/director/v1/preview`（或 adapter），端口/鉴权与 n8n 对齐；输出 DSL 并调用 `dsl-compiler`。
- `assetCatalogPath` 切到 delivered catalog；`dsl_validate` 传 `--catalog`。
- Gate G3：Codex plan → DSL 校验通过 → 2D 渲染 300 帧 → MP4；全链人工跑 1 次。

#### I4 评审 L1 运行时 + 反馈映射（2–3 天，P0-05）

- 新 `review-runtime`：只读 renders；L1 调 `video-service /quality/check` + `/analysis/full`，不重写 FFmpeg/QC。
- 报告补 `work_id/request_id/preview_ref/shot_id/frame`；`issues[]` 结构化。
- 导演 review API 扩展：接收 `issue_ids/decision/summary`，或加 adapter 把报告转成 `notes` + 结构化 `revision`。
- Gate G4：好片 pass；坏片（黑帧/缺道具/时长错）fail 且定位到 shot/frame；报告 schema 0 error。

#### I5 n8n 编排 + 退役旧桥（2 天，P0-06）

- 新建 `AnimationLab · 生产主链 v1`：只做 HTTP 编排、状态机、重试；不在 Code 节点写 DSL 语义。
- 每个请求带 `X-Request-Id`；asset/video/director 回显 `client_request_id`。
- 旧桥 18765 下线；n8n 导演流改 17861 或 adapter；删除重复 credential。
- Gate G5：3 次连续 10–30s 成片；无 404；每个 stage 有输入/输出/耗时/哈希。

#### I6 内容与增强（持续，P1）

- 资产扩容：多角色、多动作、多道具、320×180 场景/图层。
- 音频/TTS/字幕/转场；评审 L2；Postgres 知识库；A/B 实验。
- **在 I0–I5 绿之前，不引入新模型、新数据库、新服务。**

---

## 7. 技术债务与风险

### 7.1 技术债务清单

| 级别 | 债务 | 证据 | 影响 | 建议 |
|---|---|---|---|---|
| P0 | 中间层缺失（编译器 + 位图装配） | 见 §4.10 X-01..X-05 | 无闭环 | I1/I2 |
| P0 | 协议/资产/时间基三分裂 | §4.2/§4.5/§4.6 | 无法编译 | I0 |
| P0 | 导演 API 不匹配 | §4.3 | 404/401 | I3 |
| P0 | 评审无运行时/无反馈 | §3.5 | 无审片 | I4 |
| P1 | 资产库被测试产物污染 | 11 character 中 10 个 `dlv*`；catalog 仍收录 | 生产误用 | 清理/分目录 |
| P1 | 生产资产不足 | 1 真实角色、1 动作、1 道具、1 场景 | 无法拍多角色片 | 内容生产 |
| P1 | 无人值守渲染 | headless 64×64；需交互桌面 | 定时任务失败 | 虚拟显示/计划任务 |
| P1 | 三套 FFmpeg/两套 QC | 见 §4.9 | 阈值分叉 | 统一 video-service |
| P1 | 任务存储四分 | asset JSON/video SQLite/director JSON/n8n | 无法追踪 | 加 `work_id/run_id` |
| P1 | 数据副本/ live 分叉 | `data\README.md` | 双写 | 宣布 live root |
| P1 | 两个 2D 工程 | `godot-engine-lab`/`godot-asset-lab` | 改错工程 | 归档前者 |
| P1 | 文档/验收/OpenAPI 漂移 | 17:27 README、12 paths、16/1 | 误判 | 只留 current |
| P2 | 单 commit/无 CI | `git log` 1 条 | 无法回归 | 分模块 tag + 测试脚本 |
| P2 | n8n 无外部入口 | `executeWorkflowTrigger` | 无人调用 | I5 |
| P2 | Postgres 0 业务表 | `psql` | 无知识持久化 | 后置 |
| P2 | n8n 暴露 0.0.0.0:5678 | `docker ps` | 安全面 | 反代/认证/防火墙 |

### 7.2 重复开发的具体代价

1. **三套编码**：video-service 的 `/video/encode` 有完整参数、任务、日志、重试；`director_runtime.py encode` 只是 `subprocess ffmpeg`；旧桥固定 2 秒。三套对同一批 PNG 可能产出不同 fps/像素格式/音轨行为。
2. **两套 QC**：video-service `/quality/check` 已有黑帧/冻结/响度等阈值；评审 L1 计划再写一遍。若阈值不同，会出现“视频服务说 pass、评审说 fail”。
3. **两套时间轴编译**：n8n 的 30 行 JS 已经把 `shots/duration_frames/events` 编译成 `start_frame/end_frame`；计划中的 `dsl-compiler` 又要做一遍。两套语义一旦分叉，n8n 和本地编译结果不一致。
4. **两套知识（一套还是桩）**：director-agent 的 6 篇 Markdown vs n8n DIR-CORE 的 `director_rules` 接口；DIR-CORE 当前只返回 `interface_ready`、`persistence=not_connected`，Postgres 0 张业务表。Codex 读前者，n8n 读后者但读不到真实规则。
5. **三套评审契约**：review schema vs n8n DIR-03 vs 导演 `notes`。三套 ID/字段，无法自动流转。

### 7.3 文档可信度风险

本项目的 README/交付报告整体质量较高，但存在**时点漂移**和**术语过度复用**：

- “素材交付链已打通”容易被读成“素材能上镜”；实际只到 loader/probe。
- “生产执行器已交付 45/45”容易被读成“2D 生产执行器”；实际是 3D spike。
- “Godot 生产执行器”与“2D 固定镜头 demo”共用一个名字，导致后续审计/集成误判。
- 旧 README/OpenAPI/验收报告仍在同一目录，未隔离。

**建议**：在 `00_总控` 增加一份“术语表”，明确 `Renderer / Executor / Compiler / Delivery / Review` 各自指哪个工程；所有旧文档移到 `_archive/`，只保留 current。

### 7.4 内容/资产风险

- `character/hero_knight` 是正面 32×32、4 帧、150ms/帧的 idle；`action/knight_walk` 是正面 4 帧“抬腿”预览，不是侧视走路。**这两个资产不能组合成“侧视角色走路”。**
- 现有 29s 成片的角色是 `courier`（legacy `.tscn` 程序化绘制，侧视），不是交付位图。**用交付资产无法复现现有成片。**
- `scene/meadow_village` 是 96×64；DSL 世界是 320×180；需要缩放/拼接，当前无 tiling/layer。
- `prop/potion_red` 没有交互点；DSL 的 `interact` 无点可按。

这不是“再多画几张图”的问题，而是**美术方向/资产规格没有和 DSL 的动作语义对齐**。在 I1 之前，必须先定“侧视角色 + 三动作 + 脚锚 + 接触点”的资产模板。

### 7.5 运维/安全

- n8n `0.0.0.0:5678` 暴露；asset/video 仅 `127.0.0.1`；导演 Agent 若上线也仅 `127.0.0.1`。容器到宿主 127.0.0.1 的可达性已由旧桥证明，Agent 不需要为了“能连”改绑，但端口/代理策略仍未定。
- 旧桥占着 18765，n8n 导演流却把 18765 当导演服务；Agent 实际在 17861。端口规划未定，不是“两个服务抢同一端口”。
- asset-service `data/temp/jobs` 128 条任务 JSON 落在 temp 命名空间；如果未来清理 temp，会丢任务历史。
- 项目只有一个 commit，无 CI；任何“回归通过”都依赖人工记忆。

---

## 8. 最终结论 A / B / C / D

### A. 是否已经具备开始系统集成的条件？

**不具备。**

准确地说：**具备开始“P0 垂直切片”的条件，不具备开始“系统集成”的条件。** 因为系统集成的前提是接口已经存在且可对齐；当前六套协议、四套任务存储、三套编码、两套 QC、两个 2D 工程、一个 3D 错位执行器，任何一条“集成”都会立即撞上语义/路径/端口冲突。

### B. 如果不具备，最先需要修复什么？

**先修“中间层”，顺序是：**

1. **资产描述 + 位图角色装配**（P0-02）：先补侧视动作/交互点，再让真实 PNG 角色能在 320×180/30fps 的 2D 工程里站、走、按按钮。这是最小可验证单元。
2. **统一执行 IR + DSL 编译器**（P0-01/P0-03）：让手写 DSL 能编译成上述场景任务，双跑 300 帧一致。
3. **导演服务适配**（P0-04）：让 Codex 的计划能产出 DSL，而不是散文。
4. **评审 L1 + 结构化反馈**（P0-05）。
5. **n8n 编排 + 退役旧桥**（P0-06）。

如果只能做一件事：**做第 1 件**。因为第 1 件不做，第 2–5 件全是空中楼阁；第 1 件做完，至少能证明“素材服务不是文件仓库，而是能上镜的生产输入”。

### C. 如果具备，第一条应该打通的端到端调用链是什么？

当前不具备。最小链（手写 DSL）修完 P0-01/02/03 后可跑；Codex（P0-04）与评审/修订（P0-05）是后续增量：

```text
手写 DSL（1 场景 / 1 镜头 / 1 角色 / 1 道具 / 1 次 press）
 → DSL 编译器（DSL v0.1 → production-ir/1 → 2D 场景任务）
 → 2D Godot 渲染 300 帧 PNG（320×180 / 30fps / 双跑 SHA256 一致）
 → video-service 编码 1 个 MP4（先无音轨/字幕）
```

Codex 接入后，把第一行替换为 `brief → Codex → DirectorPlan → 编译器`；评审 L1 + 反馈闭环是 P0-05 的第三条链。**不要**第一步就上 n8n、TTS、字幕、多镜头、多角色。那会把“接口问题”和“内容问题”混在一起，无法定位。

### D. 哪些模块可以继续并行，哪些必须等待接口统一？

| 模块/工作 | 现在 | 理由 |
|---|---|---|
| 评审 L1 运行时 | **并行** | 只依赖 video-service，已有 29s 成片可测 |
| 导演 Agent 知识/提示词/日志 | **并行** | 不改输出 schema 即可 |
| video-service 回归/性能 | **并行** | 独立服务 |
| 2D 渲染 harness/确定性 | **并行** | 现有固定镜头可做基线 |
| 资产内容生产 | **等 descriptor** | 否则返工 |
| DSL 编译器 | **等 IR + descriptor** | 否则无编译目标 |
| n8n 导演流 | **等导演 API** | 否则 404/字段错 |
| 评审→导演回路 | **等报告映射 + review API** | 否则只能人工读 |
| 跨模块 E2E | **等 I1–I3** | 否则只是把 404 换 500 |
| 3D 执行器扩展 | **停止（作为生产）** | 不是 2D 目标；保留为 harness |
| 旧桥扩展 | **停止** | 由 video-service 取代 |

---

## 9. 附录

### 9.1 关键证据索引

| 主题 | 路径 |
|---|---|
| 基线 v1.2 | `01_基线\抖音AI动画生产系统_合并方案_v1.2_2026-12-07.docx` |
| 根 README | `README.md` |
| 旧审计（18:37） | `00_总控\总工程师审计报告_2026-12-07.md` |
| 统一接口清单 | `00_总控\统一接口清单_v0.json` |
| 集成顺序/E2E | `00_总控\集成顺序与E2E测试方案_v0.md` |
| 证据索引 | `03_证据\验收证据索引.md` |
| 素材服务验收 17 | `02_模块交付\素材服务\交付机制_2026-12-07\acceptance_report_17cases_2026-12-07.json` |
| 素材交付 E2E 18 | `02_模块交付\素材服务\交付机制_2026-12-07\delivery_report_18cases_2026-12-07.json` |
| 素材交付协议 | `02_模块交付\素材服务\交付机制_2026-12-07\DELIVERY_2026-12-07.md` |
| Godot loader | `02_模块交付\素材服务\交付机制_2026-12-07\godot_snapshot\delivery\asset_library.gd` |
| DSL 规范 | `02_模块交付\导演DSL\DSL_SPEC.md` |
| DSL Schema | `02_模块交付\导演DSL\director-dsl-v0.1.schema.json` |
| DSL validator | `02_模块交付\导演DSL\validator\validate.py` |
| DSL 测试 | `02_模块交付\导演DSL\tests\run_tests.py` |
| 3D 执行器验收 | `03_证据\Godot执行器_2026-12-07\acceptance_45项.json` |
| 3D 执行器摘要 | `02_模块交付\Godot\生产执行器_2026-12-07\验收摘要_2026-12-07.md` |
| 3D 执行器测试 | `02_模块交付\Godot\生产执行器_2026-12-07\TEST-REPORT.md` |
| 接触兼容报告 | `02_模块交付\Godot\接触兼容报告_2026-12-06.md` |
| 接触兼容数据 | `E:\AnimationLab\renders\godot-asset-lab\validation-20261206-contact-compat\verification.json` |
| Codex 验证 | `E:\AnimationLab\director-agent\docs\CODEX_VERIFICATION.md` |
| Codex 测试 | `E:\AnimationLab\director-agent\docs\TEST_REPORT.md` |
| Codex 最终任务 | `E:\AnimationLab\director-agent\data\tasks\task-mxd6klnk-5ae89f\result.json` |
| Codex 最终台本 | `E:\AnimationLab\director-agent\workspace\codex-verification\runs\task-mxd6klnk-5ae89f\script\director-script.json` |
| 导演配置 | `E:\AnimationLab\director-agent\config\director.config.json` |
| 导演 HTTP 路由 | `E:\AnimationLab\director-agent\src\http\app.ts` |
| 导演工具 | `E:\AnimationLab\director-agent\src\tools\handlers.ts` |
| 评审架构 | `02_模块交付\评审系统\01_评审架构_v1.0.md` |
| 评审 Schema | `02_模块交付\评审系统\02_评审报告_schema_v1.0.json` |
| 评审模型选型 | `E:\AnimationLab\review-spec\05-model-compatibility.md` |
| n8n 工作流 | `02_模块交付\n8n\工作流导出_2026-12-07.json` |
| n8n 执行记录 | `03_证据\n8n执行记录_2026-12-07.md` |
| 旧桥源码 | `E:\AnimationLab\n8n\server.mjs` |
| 29s 成片 | `03_证据\成片\final-compose_29s.mp4` |
| 2D 基线帧 | `E:\AnimationLab\renders\godot-asset-lab\validation-20261206\baseline` |
| 2D 工程设置 | `E:\AnimationLab\projects\godot-asset-lab\project.godot` |
| 2D 时间轴 | `E:\AnimationLab\projects\godot-asset-lab\timeline.gd` |
| 2D 角色绘制 | `E:\AnimationLab\projects\godot-asset-lab\actor.gd` |
| 数据副本说明 | `data\README.md`、`04_数据位置\大文件与运行数据指针.md` |

### 9.2 本次复跑命令（只读）

```powershell
# DSL
python -B E:\AnimationLab\director-spec\tests\run_tests.py
python -B E:\AnimationLab\director-spec\validator\validate.py `
  E:\AnimationLab\director-spec\examples\02-two-actors-parallel.json `
  --catalog E:\AnimationLab\projects\godot-contact-lab\data\catalog.json
python -B E:\AnimationLab\director-spec\validator\validate.py `
  E:\AnimationLab\director-spec\examples\02-two-actors-parallel.json `
  --catalog E:\AnimationLab\projects\godot-asset-lab\assets\delivered\catalog.json

# 服务
Invoke-WebRequest http://127.0.0.1:8101/health
Invoke-WebRequest http://127.0.0.1:8101/assets/index
Invoke-WebRequest http://127.0.0.1:8101/delivery/bundles?limit=100
Invoke-WebRequest http://127.0.0.1:8101/delivery/status
Invoke-WebRequest http://127.0.0.1:8102/health

# 成片
ffprobe -v error -show_entries format=duration,size:stream=codec_name,width,height,r_frame_rate `
  E:\抖音流水线\03_证据\成片\final-compose_29s.mp4

# n8n / Postgres（只读）
python -c "import sqlite3; ..."   # execution_entity / execution_data
docker exec pg-local psql -U postgres -d appdb -c "select ... pg_tables ..."
```

### 9.3 本次未执行 / 不能声称的事项

- 未重跑 asset-service 17 项、video-service 56+28 项、Codex 17 项/4 次调用；只读取其产物，不把“产物存在”升级为“本次复跑通过”。
- 未启动 Godot，未重新渲染 300 帧；2D 确定性引用 `verification.json` 的 300/300。
- 未验证 `review-runtime` 的任何准确率；它不存在。
- 未验证多模态模型；本机无 ollama/vLLM/Qwen 模型。
- 未验证 n8n 生产主链；它不存在，导演流 3 次 404。
- 未验证 `DirectorPlan → DSL` 编译；没有编译器。
- 未修改任何代码/配置/n8n；本报告是唯一写入。

### 9.4 审计后建议的第一份“可执行任务单”

如果要把 B 变成行动，第一张任务单建议这样写：

```text
任务：P0-02 位图角色上镜垂直切片
输入：character/hero_knight（或新做侧视角色）+ action/walk + prop/button_L（新做；potion_red 无 interaction_points）
输出：
  1. contracts/asset-descriptor-1.schema.json（含 origin/foot_anchor/actions/contact_points）
  2. godot-asset-lab/scenes/SpriteActor.tscn + SpriteActor.gd
  3. 1 个 320×180 / 300 帧 / 30fps 的镜头，角色从 x=72 走到 x=282，132 帧按键
  4. 300 帧 PNG + render_manifest.json + 双跑 SHA256
验收：
  - 角色脚底在 groundY=139，误差 0
  - 132 帧手与按钮接触误差 ≤1px
  - 双跑 300/300 PNG SHA256 一致
  - 截图证明是导入 PNG，不是 draw_rect
禁止：
  - 改 asset-service 生成器
  - 改 n8n
  - 改评审 schema
```

---

**审计结论落款：**

- **A：不具备系统集成条件。**
- **B：先修位图角色装配 + 统一资产描述/执行契约；再修 DSL 编译器；再修导演 API；评审与 n8n 后置。**
- **C：第一条链是“单镜头 300 帧、单角色、单道具、一次按键”的人工 E2E，不是 n8n 全自动。**
- **D：评审 L1、导演知识/日志、video-service 回归、2D 渲染 harness 可并行；资产内容、DSL 编译器、n8n、评审反馈必须等接口冻结。**

