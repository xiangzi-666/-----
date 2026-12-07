# I2 导演 DSL 编译器报告

- 工程：`E:\AnimationLab\dsl-compiler`（独立工程，只读引用 `E:\AnimationLab\contracts`、`director-spec`、`assets\descriptors`）
- 编译器版本：`dsl-compiler 1.0.0`
- 输入：`director-dsl v0.1`（`schemaVersion:"0.1"`） / `DirectorPlan + plan-binding/1`
- 输出：`production-ir/1`
- 解释器：`E:\AnimationLab\.venv-contracts\Scripts\python.exe`（唯一装了 `jsonschema` 的解释器）
- 结论：**8 类必测拒编全部有实机证据；主样例 300 帧编译通过三层契约校验；两次独立进程编译字节完全一致**（`sha256=a37d39408fab66820ad7e6ae9ce5bf7145fe0d3df38d442249dbfa97b1f4a353`）
- 测试：`30 / 30 PASS`（`build\test-report.json`）

---

## 1. 交付物

| 类别 | 位置 | 说明 |
|---|---|---|
| 编译器代码 | `dsl-compiler\dslcompiler\`（17 个模块，3197 行） | 见 §4 架构 |
| CLI | `python -m dslcompiler {compile,compile-plan,validate,index}` | 见 `README.md` |
| 主测试 DSL | `dsl-compiler\examples\300f-press\dsl.json` | 300 帧手写：走向按钮 → 停 → 伸手 → 按下 → 道具改状态 → 回位 idle |
| 主样例 IR | `dsl-compiler\build\out\pilot-press.ir.json` | 12451 bytes，三层契约 PASS |
| DirectorPlan 正向样例 | `examples\plan\plan.json` + `binding.json` | 2 镜头 165 帧，全绑定 |
| 测试运行器 | `tests\run_tests.py` + `tests\cases.json` | 30 项，负例用 JSON 路径操作从正例派生 |
| 测试报告 | `build\test-report.json` | 机器可读的逐项证据 |
| 错误码表 | `docs\ERROR_CODES.md` | 78 个 code 的归属与含义 |
| 资产索引 | `build\asset-index.i2.json` | 官方 `project_catalog.py` 投影，`production` 视图 `sha256=dc2c9ca7…` |
| 本报告 | `E:\抖音流水线\00_总控\I2_COMPILER_REPORT.md` | — |

未改动（按分工限制）：Godot 工程、`contracts\`、素材服务、导演 Agent、n8n、评审系统；未调用 Codex。

模块与规模：

```
asset_index.py 358   dsl_frontend.py 628   resolve.py 581        plan_frontend.py 349
pipeline.py 238      cli.py 225            emit.py 186           model.py 143
contract_check.py 86 errors.py 84          geometry.py 81        tracks.py 73
jsonio.py 62         dsl_validator_bridge.py 55   config.py 39   __init__.py 4  __main__.py 5
tests/run_tests.py 304
```

---

## 2. 契约研读结论（实现依据）

冻结件只读复核后，以下事实直接决定了实现，全部有源码位置可回溯：

1. **三层校验**：`contracts\tools\validate_contracts.py` 的 `schema_errors`、`sem_production_ir`、`check_dsl_projection`。编译器不复制任何规则，`contract_check.py` 用 `importlib` 直接加载这份工具。
2. **IR 根结构**：`ir`(=`"production-ir/1"`)、`ir_version`(=`1`)、`project`/`provenance`/`assets`/`scenes`/`shots`/`timeline`/`sync`/`render`。
3. **`interactResolved` 只允许 6 个字段**：`prop`、`point`、`action_id`、`contact_frame`、`stand_x`、`point_world`。
4. **`check_dsl_projection` 逐事件比对**：镜头 `start/end` ↔ `start_frame/end_frame`，事件**按顺序** `zip` 比对 `id` 与 `start`，cue 比对 `start/duration`。因此 IR 事件顺序必须与 DSL 一致，`start` 是**绝对帧**。
5. **`sem_production_ir` 交叉校验接触几何**：`stand_x + contact_point.x == point_world.x`（±1）、`point_world == prop.position + world_offset`（±1）、`contact_frame == start + action.contact_frame`。这三条是编译器几何解算的硬约束。
6. **DSL 真实字段名**：镜头用 `scene/start/end`，事件类型字段是 `type`、交互类型字段是 `kind`，cue 的 `action` 是字符串枚举且 `position/from/to/target/offset/clamp/zoom` 都在 cue 顶层。
7. **DSL `prop.state.signal` 的 schema 枚举只有 `["on","off"]`**（`$defs/prop/properties/state/properties/signal`），而 `button_l` 的 `states[].id` 是 `idle/pressed` —— 这是本次唯一必须做词汇桥接的地方（见 §8.1）。
8. **原 validator 必须复用**：`dsl_validator_bridge.py` 按路径加载 `director-spec\validator\validate.py`，传入**深拷贝**（它会给实体注入 `__kind__`），把 `[ERROR] $.x: msg` 拆成 locator + message。结构错误的权威判据始终在它手里。

三个 pilot 资产的实测值（编译器据此解算，不写死）：

| 资产 | 关键字段 |
|---|---|
| `character/pilot_scout@1` | canvas 32×32，origin `[16,31]`，bounds `{-7,-31,13,0}`，`rig.shoulder=[17,13]`、`arm_length=11`，`contact_points=[hand:press_stand=[11,-15]]`，actions：`idle`(32f,loop)、`walk`(24f,loop)、`press_stand`(26f,非 loop，**contact_frame=8**，`facing.mode=face_target`) |
| `prop/button_l@1` | canvas 16×24，origin `[8,23]`，`interaction_points=[{id:"press",kind:"press",world_offset:[0,-15],facing:"left",state:"pressed",trigger:"on_contact"}]`，`body={-7..7,-17..0,solid:true}`，`interaction_types:["press"]`，`states:[idle,pressed]` |
| `scene/platform_dusk@1` | stage 320×180，ground_y 139，walk_bounds `[8,306]`，obstacles：`crate[56,121,82,139]`、`panel_box[24,109,44,139]`、`lamp_post[239,46,255,139]`（均 blocking） |

资产索引（官方工具投影，未手改）：

```
catalog_assets 19 / usable 3 / pending_descriptor 16 / naming_violations 0
production.refs = character/pilot_scout@1, prop/button_l@1, scene/platform_dusk@1
```

`pending_descriptor` 的 16 个存量资产里 10 个在隔离区（quarantined）、6 个仅审计可见。
编译器只在 `assets`（19 条）里查引用，命中没有描述符的行就以 `ASSET_DESCRIPTOR_MISSING` 拒编——
**它们不会被当作正式输入，也不会阻断三个合法资产的编译**（无引用即不参与）。

---

## 3. 主样例：300 帧按压场景

`examples\300f-press\dsl.json`，project `pilot-platform-press`，单镜头 `S01` 0..300。

| 帧 | 事件 / 机位 | 说明 |
|---|---|---|
| 0–45 | `cam-open` fixed | 角色 x=90 起步（crate 右边缘 82，角色宽 20，x≥89 才不贴边；x=90 留 1px 余量） |
| 45–105 | `walk-in` move →(115,139) + `cam-pan` | 90→115，扫掠包围盒 `[83,128]`，不碰 crate（右缘 82）、不碰 panel_box |
| 105–124 | `cam-hold` fixed | 停在解算站位 115 |
| 124–150 | `press-button` interact(press, pose `press_stand`) + `cam-close` close_up | **接触帧 = 124 + 8 = 132** |
| 132 | `button-pressed` set_state `signal:"on"` | 规范化为 `pressed`（封闭别名表），与接触同帧 |
| 150–210 | `walk-out` move →(90,139) facing left + `cam-follow` | 回位 |
| 210 | `settle` set_state `action:"idle"` | 恢复 idle |
| 210–300 | `cam-out` pan | 收尾 |

编译结果（`build\out\pilot-press.ir.json`）：

```
sha256      : a37d39408fab66820ad7e6ae9ce5bf7145fe0d3df38d442249dbfa97b1f4a353
project     : pilot-platform-press   frames: 300（1 镜头 / 5 事件 / 2 轨道 / 3 同步点）
assets      : character/pilot_scout@1, prop/button_l@1, scene/platform_dusk@1
contact     : press-button @132  stand_x=115  point_world=(126, 124)
contract    : production-ir/1 schema+semantic+projection = PASS
warnings    : 2 条 PROSE_RESOLVED（off→idle、on→pressed）
```

**接触帧的二层关系**（本题要求“正确处理二者关系”，实际按两层落地）：

1. 全局接触帧 `132 = interact.start(124) + press_stand.contact_frame(8)`，写进 `interactResolved.contact_frame`，同时生成 `sync-contact-press-button @132`（note 里带完整算式）；
2. `press_stand` 的局部 `contact_frame=8` 只是动作内的偏移，**不单独进入时间轴**，只用于上式与“接触帧是否落在事件区间 `[124,150)` 内”的校验（`CONTACT_OUTSIDE_EVENT`）；
3. 道具状态写入与接触同帧（DSL 里 `button-pressed.start=132`），不是事件结束帧——契约只要求 `set_state` 的值与轨道值一致，不要求与 `end` 对齐。

几何自洽（`sem_production_ir` 的三条实测都成立）：
`stand_x(115) + contact_point.x(11) = 126 = point_world.x`；`point_world = prop.position(126,139) + world_offset(0,-15) = (126,124)`；
肩点世界坐标 `(115+1, 139-18) = (116,121)`（`rig.shoulder[17,13]` 减 origin `[16,31]` 得脚底相对偏移 `(1,-18)`），
到接触点 `(126,124)` 的距离 `hypot(10,3) = 10.44 ≤ arm_length 11` → 可达。

时间轴（`shots[0].tracks` 的实测 key，与 `timeline` 段一致）：

```
scout / motion.x : 0:90 hold | 45:90 linear | 105:115 hold | 150:115 linear | 210:90 hold
scout / motion.y : 0:139 hold
scout / action   : 0:idle | 45:walk | 105:idle | 124:press_stand | 150:walk | 210:idle   (step)
scout / facing   : 0:right | 150:left                                                 (step)
button / state.signal : 0:idle | 132:pressed                                          (step)
```

两处细节值得记录：`motion.x` 在 45 与 150 各有一个“值不变、interp=linear”的 key（移动起点），
在 105 与 210 各有一个 `hold`（移动终点）——这正是“终止 key 必须是 hold/step”的落地方式；
`facing` 只在真正转身时写 key（150 转左），值未变不写，避免噪声。

---

## 4. 编译器架构

两个前端 → 同一个 `Show` 模型 → 同一套解算/发射，避免 DSL 与 DirectorPlan 两条路径长出两套语义。

```
DSL v0.1 ──dsl_frontend──┐
                          ├─► Show（镜头/场景/实例/事件/cue，事件带 raw_start 与 source_ref）
Plan+binding ─plan_frontend┘        │
                                    ├─► resolve（when 拓扑 → 帧窗口 → 逐镜头解算 → sync）
                                    ├─► emit（production-ir/1，固定键序）
                                    └─► contract_check（schema + semantic + projection）
```

固定顺序，任一阶段有错即停并返回结构化 `CompileResult`（不抛异常给调用方，测试要拿 `errors` 做断言）：

1. **前端**：先做**资产预检**（`preflight_assets`，让资产类错误精确），再跑原 validator，然后逐镜头构建 `Show`；
2. **解算**：`when.after` 拓扑排序（DFS + 环检测）→ 事件/cue 帧窗口检查 → 逐镜头编译轨道与事件，跨镜头保留世界状态 `world[(scene,inst)]`；
3. **发射**：固定键序 `ir/ir_version/project/provenance/assets/scenes/shots/timeline/sync/render`，`assets` 按 `KIND_ORDER + ref` 排序；
4. **契约**：成功才落盘；写盘后核对字节 sha256；`CONTRACT_UNAVAILABLE`（缺 jsonschema）一律视为失败，不假装通过。

确定性来自三条硬约束（`jsonio.py` 顶部注释）：不写时间戳/随机数/主机名；LF + 末尾单换行 + `ensure_ascii=False, indent=2`；所有 dict 按固定顺序构造，绝不用 set 迭代决定顺序。

一处实测到的外部不确定性：**官方 `project_catalog.py` 的索引 JSON 里，`dsl_catalog`/`audit_catalog`/`assets` 的键序来自 set 迭代，每次投影可能不同**（`production.view_sha256` 与全部内容稳定，本机实测多次都是 `dc2c9ca7…`）。
编译器不能跟着索引顺序走，因此发射时按 `KIND_ORDER + ref` 排序；`determinism-index-key-order` 用例把索引键序整体反转后重编，IR 字节完全相同——**IR 的确定性不依赖索引的键序**。

---

## 5. 关键判定规则（验收点对应的实现）

### 5.1 资产、版本、动作、朝向、交互点

| 判定 | 依据 | 错误码 |
|---|---|---|
| 资产存在 | 索引 `assets` 里有 `id@version` 行 | `ASSET_MISSING` |
| 版本合法 | 十进制整数串（`^[1-9][0-9]*$`），语义化版本拒收 | `ASSET_VERSION_INVALID` |
| 版本可用 | 索引里该 id 没有这个 version | `ASSET_VERSION_UNAVAILABLE` |
| 正式输入 | 该行必须带 `asset-descriptor/1` sidecar（16 个 pending 走这条） | `ASSET_DESCRIPTOR_MISSING` |
| 描述符自洽 | `asset_id`/`version`/`kind` 与引用一致，sha256 与索引登记一致，`status=approved` | `ASSET_DESCRIPTOR_MISMATCH`/`_HASH_MISMATCH`/`ASSET_NOT_APPROVED` |
| 动作存在 | **一律查 `descriptor.actions`**（初始 `state.action`、`set_state.action`、交互 `pose`） | `ACTION_MISSING` |
| 朝向可用 | `descriptor.facing.supported` + `mirror` | `FACING_UNSUPPORTED`/`FACING_CONFLICT` |
| 角色交互能力 | `descriptor.contact_points["hand:"+action]` 存在 | `ACTOR_INTERACTION_INCAPABLE` |
| 道具交互能力 | `descriptor.interaction_points` + `interaction_types` | `PROP_INTERACTION_INCAPABLE` |

`walk` 与 `press_stand` 都是**从 `descriptor.actions` 读**的，不读 registry 主图集：
`_compile_move` 先确认 `walk` 在 actions 里，`_resolve_action` 只在 `actions` 里按
`(requirements.min_arm_length, contact_frame, id)` 排序选姿态。因此图集里有帧、描述符里没声明的动作一律拒编。

### 5.2 路径合法性

`_compile_move` 用**扫掠包围盒**（起止脚底 x 之间的整段 × 角色 bounds）与所有 `blocking` 障碍物做闭区间相交测试（贴边算重叠）。
主样例的两个“为什么是这个数”：

- 起步 `x=90`：crate 右边缘 82，角色宽度 `13-(-7)=20`，x=89 时包围盒 `[82,102]` 贴边 → 判重叠；x=90 才是最小合法值。
- 不能从更左边起步：`walk_bounds` 左端 8 起，`panel_box[24,109]` 把 8..11 的口袋封死，任何向右的直线移动都会穿过它（除非先拆障碍，v0.1 不支持）。

### 5.3 接触点与站立位置

```
contact_point_local = contact_points["hand:"+action]        # pilot_scout: [11,-15]
若 facing_mirrored(action.facing, instance.facing): x → -x
stand_x     = point_world.x - contact_point.x               # 126 - 11 = 115
point_world = prop.position + interaction_point.world_offset # (126,139)+(0,-15) = (126,124)
reach       = |shoulder - contact| ≤ rig.arm_length          # 两者都用“脚底相对”坐标
```

合法性检查包含（任一不满足即 `CONTACT_*` 拒编，绝不“就近凑一个位置”）：
站位在 `walk_bounds` 内 → 交互开始时角色确实在该站位 → 站位不压障碍物 → 脚底不落在道具solid body 内 → 手臂够得到 → 接触帧落在事件窗口内 → 角色朝向等于交互点 facing 的反向（站左侧朝右）。
其中“朝向”先于“站位”判定，这样左向交互点到右向角色的错配会报 `CONTACT_FACING_CONFLICT` 而不是含糊的站位错。

### 5.4 并行事件与 `when.after`

- **并行**：不同 subject 的帧窗口允许重叠（沿用原 validator 的规则：同一 subject 不允许重叠）；
- **顺序依赖**：`when.after` 做 DFS 拓扑排序，环 → `WHEN_CYCLE`；引用不存在 → `WHEN_UNRESOLVED`；推迟后 `start = max(raw_start, dep.start+dep.duration)`，并写 `WHEN_RESOLVED` 警告；
- **越界**：推迟后越过镜头 `end` → `TIMELINE_OUT_OF_BOUNDS`（原始窗口本身由原 validator 先行把关）；
- **`when.state`**：编译期求值，真则折叠为无条件，假或无法求值 → `STATE_PREDICATE_UNSUPPORTED`（v0.1 不做运行时状态机，不猜）。

### 5.5 跨镜头世界状态

`world[(scene,inst)]` 跨镜头保留。若某实例在后续镜头没有事件、但当前状态与布局值不同，则**在该镜头起点补一条派生 key**，
使状态在剪辑点后继续成立。DirectorPlan 样例的 S02 因此带有 `button` 的 `state.signal=pressed` 轨道（S01 按下，S02 仍是按下）。

---

## 6. 验收证据

### 6.1 总表（`tests\run_tests.py`，30/30 PASS）

| # | 用例 | 期望 | 实际 code | 结果 |
|---|---|---|---|---|
| 1 | determinism-in-process | 同进程两次编译文本相同 | — | PASS |
| 2 | determinism-two-processes | 两个独立进程字节相同 | — | PASS |
| 3 | determinism-index-key-order | 打乱索引键序后 IR 字节不变 | — | PASS |
| 4 | cli-compile-then-validate | `compile` 后 `validate` 均返回 0 | — | PASS |
| 5 | cli-reject-exit-1 | 拒编退出码 1 且不落盘 | — | PASS |
| 6 | asset-missing | 资产不存在 | `ASSET_MISSING` | PASS |
| 7 | asset-no-descriptor | 存量 16 个之一不得作正式输入 | `ASSET_DESCRIPTOR_MISSING` | PASS |
| 8 | version-semver | `1.0.0` 非法版本 | `ASSET_VERSION_INVALID` | PASS |
| 9 | version-unavailable | 版本不存在 | `ASSET_VERSION_UNAVAILABLE` | PASS |
| 10 | action-missing | 初始动作不存在 | `ACTION_MISSING` | PASS |
| 11 | action-missing-pose | 交互 pose 不存在 | `ACTION_MISSING` | PASS |
| 12 | interaction-unsupported | 道具不支持该交互类型（pull） | `INTERACTION_UNSUPPORTED` | PASS |
| 13 | actor-interaction-incapable | 角色动作存在但无对应 hand 接触点 | `ACTOR_INTERACTION_INCAPABLE` | PASS |
| 14 | timeline-oob-raw | 区间直接写出镜头（原 validator 拦截） | `DSL_INVALID`（消息含“超出镜头区间”） | PASS |
| 15 | timeline-oob-push | `when.after` 推到镜头外 | `TIMELINE_OUT_OF_BOUNDS` | PASS |
| 16 | when-cycle | 循环依赖 | `WHEN_CYCLE` | PASS |
| 17 | contact-unreachable | 站位出界 | `CONTACT_UNREACHABLE` | PASS |
| 18 | contact-stand-mismatch | 角色不在解算站位 | `CONTACT_STAND_MISMATCH` | PASS |
| 19 | contact-outside-event | 接触帧落在事件外 | `CONTACT_OUTSIDE_EVENT` | PASS |
| 20 | path-blocked | 扫掠包围盒穿 crate | `PATH_BLOCKED` | PASS |
| 21 | state-field-unsupported | 改未声明的 color | `STATE_FIELD_UNSUPPORTED` | PASS |
| 22 | state-unmapped | 状态值不在词表 | `STATE_UNMAPPED` | PASS |
| 23 | scene-unbound | 场景未绑定资产 | `SCENE_ASSET_UNBOUND` | PASS |
| 24 | adjacent-move | 两段 move 首尾相接 | `ADJACENT_MOVE_UNSUPPORTED` | PASS |
| 25 | facing-conflict | 朝向与交互点冲突 | `CONTACT_FACING_CONFLICT` | PASS |
| 26 | when-push-ok（正向） | 推迟后仍合法 | 编译成功 + `WHEN_RESOLVED` | PASS |
| 27 | plan-codex-no-binding | 真实 Codex 散文方案 + 空 binding | `PROSE_UNBOUND` | PASS |
| 28 | plan-binding-unknown-key | binding 多出键 | `BINDING_UNKNOWN_KEY` | PASS |
| 29 | plan-transition-unsupported | 非硬切转场 | `TRANSITION_UNSUPPORTED` | PASS |
| 30 | plan-ok（正向） | DirectorPlan + 显式 binding | 编译成功，2 镜头 165 帧 | PASS |

### 6.2 验收清单逐条对照

| 验收项 | 证据 |
|---|---|
| 同一输入编译两次，IR 字节一致 | 同进程两次 + 两个独立进程两次，`build\out\det-a.json` 与 `det-b.json` 字节相同，`sha256=a37d3940…`；打乱索引键序后重编仍相同 |
| 资产不存在时拒编 | `asset-missing` → `ASSET_MISSING` |
| 动作不存在时拒编 | `action-missing` / `action-missing-pose` → `ACTION_MISSING` |
| 未支持的交互类型拒编 | `interaction-unsupported` → `INTERACTION_UNSUPPORTED` |
| 角色/道具交互能力分别按 descriptor 判定 | `actor-interaction-incapable`（pose=idle 存在但无 `hand:idle` 接触点）→ `ACTOR_INTERACTION_INCAPABLE`；`interaction-unsupported` 反证道具侧 |
| 时间轴越界拒编 | `timeline-oob-raw`（`DSL_INVALID`）+ `timeline-oob-push`（`TIMELINE_OUT_OF_BOUNDS`） |
| 循环事件依赖拒编 | `when-cycle` → `WHEN_CYCLE` |
| 非法资产版本拒编 | `version-semver` / `version-unavailable` |
| 不可达的接触点拒编 | `contact-unreachable` / `contact-stand-mismatch` / `contact-outside-event` |
| 缺少 binding 的散文执行指令拒编 | `plan-codex-no-binding` → `PROSE_UNBOUND`（用的是真实 Codex 产物） |
| 所有有效 IR 通过正式契约校验 | 每个成功用例都断言 `contract.ok=True`、`skipped` 为空；主样例三层 PASS |

### 6.3 DirectorPlan + binding 正向

`examples\plan\plan.json`（2 镜头，4s + 1.5s）+ `binding.json`（scene/character/prop/camera/event/transition 全绑定）：

```
sha256  : c7c1cd488f6746a03a2c491f15192579b2208ef3db056a69c10714bd66e419c2
frames  : 165（2 镜头 / 5 事件 / 4 轨道 / 4 同步点）
S01 0..120   walk-in(0,60) press-button(70,26) button-pressed(78,0)   contact @78
S02 120..165 walk-out(120,40) settle(160,0)   含 button 状态跨镜头延续
sync    : contact@78, state@78, cut@120, state@160
contract: PASS（schema + semantic；plan 不是 DSL，无投影层）
warnings: PROSE_RESOLVED ×2（散文语义全来自 binding；on→pressed）
```

负向用真实 Codex 输出 `director-agent\workspace\codex-verification\runs\task-mxd6klnk-5ae89f\script\director-script.json`
配空 binding，第一条错误即：

```
[PROSE_UNBOUND] @ plan:scenes[0] 场景 'S1' 没有 scene_map 绑定：staging='320×180，30 FPS。信使从 x=52 出发…' 无法确定场景资产
```

**编译器不解析自然语言**：`staging`/`action`/`transition`/角色道具串只用于报错时引用原文，执行语义 100% 来自 binding。

---

## 7. 过程中发现并修正的真实契约不一致

这些都曾以真实报错出现，记录在此以备契约侧复核：

1. DSL `schemaVersion` 必须是 `"0.1"`，写 `"director-dsl/0.1"` 会被原 validator 拒（`必须为 '0.1'`）。
2. IR 根最初漏了 `ir`/`ir_version`，`schema_errors` 报 `'ir' is a required property`。
3. 道具 `set_state` 最初写 DSL 原值 `"on"`，`sem_production_ir` 同时报
   `set_state signal='on' 不在道具状态 ['idle','pressed'] 中` 与 `通道值 'pressed' != 写入值 'on'`
   → 改为解算阶段把 `ev.state` 规范化为 `states[].id`（事件值与轨道值必须同一词汇）。
4. 轨道 `facing` 最初在值未变时也写 key（噪声）→ 只在真正转身时写。
5. 原 validator 的 `_cue_time` 也被事件复用，越界消息里出现 “cue” 字样（措辞瑕疵，不影响判定）。

---

## 8. 需要评审裁决的契约缺口（3 项）

### 8.1 `prop.state.signal` 的词表与 `states[].id` 不一致（影响：必须做封闭别名表）

DSL schema 把 `signal` 固定为 `["on","off"]`，而 `prop/button_l@1` 的 `states[].id` 是 `["idle","pressed"]`。
两者之间没有显式映射字段，编译器只能用**封闭别名表** `off→idle`、`on→pressed` 桥接，并写 `PROSE_RESOLVED` 警告；
表外取值（如 `blink`）一律 `STATE_UNMAPPED` 拒编。

- 现在的做法：封闭、可枚举、有警告、有测试（`state-unmapped` 反证）。
- 建议：契约侧给道具描述符加 `states[].dsl_signal`（或给 DSL 的 `signal` 加 `state_id` 字段），让映射成为数据而不是编译器知识。
- 在此之前，这层映射**只对 pilot 资产成立**，新增资产若词表不同必须补别名表。

### 8.2 `check_dsl_projection` 与 `when.after` 语义互斥（影响：投影层的判定口径）

`DSL_SPEC` 6.5 明确 `when.after` 是“被引用事件结束后本事件才生效”，而投影层逐事件要求
`IR.start_frame == DSL.start`。只要 `when.after` 真的推迟了事件，两者不可能同时成立。

- 现在的做法：IR 只记录**解算后的绝对帧**（执行真相）；投影先按原始 DSL 跑，
  若失败且差异可完全由 when 改帧解释，则改按“解算后视图”（把解算后的 start 写回 DSL 副本）重校验，
  要求整体 PASS；此时 `contract.projection_basis = "resolved-dsl-view"`，原始差异保留在
  `contract.projection_raw_errors`，并写 `WHEN_RESOLVED` 警告。
- 证据：`when-push-ok`（button-pressed 132→150）编译成功，`projection_basis=resolved-dsl-view`。
- 建议：要么投影层声明“允许 when 改帧”，要么在 IR 里增加 `raw_start_frame` 供投影比对。
  当前口径已在 CLI 输出里显式标注（`PASS (projection=resolved-dsl-view)`），不会伪装成普通 PASS。

### 8.3 `motion.x` 单帧单 key 限制（影响：相邻 move 必须拒编）

IR 的通道是 `[{frame,value,interp}]`，同一帧只能有一个 key。前一段 move 的终点需要 `hold`，
后一段 move 的起点需要 `linear`，同一帧两个语义无法共存。
编译器选择**拒编** `ADJACENT_MOVE_UNSUPPORTED` 并给出“中间留 1 帧或合并 move”的 hint，
而不是悄悄改插值（那会让渲染速度与导演意图不符）。这是 v1 IR 的插值 key 限制，不是 DSL 限制。

如果评审希望支持“连续 move 拼接”，需要 IR 侧支持同帧双 key 或增加 `curve` 段语义。

---

## 9. 已知限制（明确未做，避免误读）

1. **不渲染**：只产出 IR；`render` 段按契约给出 320×180 / 30fps / RGBA8 / nearest / integer / 帧文件路径模板，未调用 Godot。
2. **`when.state` 不做运行时求值**：编译期能定则折叠，不能定则拒编。
3. **不支持角色—角色交互、垂直位移、曲线缓动、非 30FPS、小数帧**（与 DSL_SPEC 第 11 节一致）。
4. **`kind:"patch"` 只做 base 合并**（scenes/timeline 整体替换），不做字段级 JSON Patch。
5. **障碍物 `set_state`**（动态拆除障碍）不产出事件：IR 无 `obstacleInstance`，报 `STATE_FIELD_UNSUPPORTED`。
6. **无法表达多机位切换**：一个镜头一条 `camera`，cue 不得重叠。
7. 契约校验依赖 `.venv-contracts`；换解释器会以 `CONTRACT_UNAVAILABLE` 拒编而不是假装通过。

---

## 10. 复现步骤

```powershell
cd E:\AnimationLab\dsl-compiler
$py = 'E:\AnimationLab\.venv-contracts\Scripts\python.exe'

# 1) 生成索引（官方工具投影）
& $py -m dslcompiler index `
  --catalog 'E:\AnimationLab\projects\godot-asset-lab\assets\delivered\catalog.json' `
  --descriptor-dir 'E:\AnimationLab\assets\descriptors' --out 'build\asset-index.i2.json'

# 2) 编译主样例（300 帧）
& $py -m dslcompiler compile --dsl 'examples\300f-press\dsl.json' --out 'build\out\pilot-press.ir.json'

# 3) 编译 DirectorPlan + binding
& $py -m dslcompiler compile-plan --plan 'examples\plan\plan.json' `
  --binding 'examples\plan\binding.json' --out 'build\out\plan.ir.json'

# 4) 全量测试（30 项）
& $py tests\run_tests.py
```

期望：主样例 `sha256=a37d3940…`、`contract = PASS`、`PASS 30 / FAIL 0`。
