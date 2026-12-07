# dsl-compiler（I2）

`director-dsl v0.1` → `production-ir/1` 的确定性编译器。独立工程，不修改任何冻结件：
契约、Godot 工程、素材服务、导演 Agent、n8n、评审系统都只读。

- 解释器：`E:\AnimationLab\.venv-contracts\Scripts\python.exe`（**只有它装了 jsonschema**；
  用系统 python 会让契约校验变成 `CONTRACT_UNAVAILABLE` 并拒编）
- 包：`dslcompiler/`；示例：`examples/`；测试：`tests/`；产物：`build/`

## 1. 生成资产索引（官方工具，不自己写规则）

```powershell
cd E:\AnimationLab\dsl-compiler
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' -m dslcompiler index `
  --catalog 'E:\AnimationLab\projects\godot-asset-lab\assets\delivered\catalog.json' `
  --descriptor-dir 'E:\AnimationLab\assets\descriptors' `
  --out 'build\asset-index.i2.json'
```

`index` 子命令直接转调 `contracts/tools/project_catalog.py --no-timestamp`。
期望统计：`catalog_assets 19 / usable 3 / pending_descriptor 16 / naming_violations 0`
（16 个无描述符的存量资产留在 pending，**不阻断** 3 个合法 pilot 资产的编译）。

## 2. 编译 DSL

```powershell
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' -m dslcompiler compile `
  --dsl 'examples\300f-press\dsl.json' `
  --out 'build\out\pilot-press.ir.json'
```

`--index` 缺省时优先用 `build\asset-index.i2.json`（存在时），否则回落到
`contracts\validation\asset-index.live.json`。
`--scene-bind <DSL场景id>=scene/<name>@<ver>` 可重复，用于 DSL 场景 id 与资产名不同名时显式绑定；
缺省要求“索引里恰好有一个同名 scene 资产”。

成功时打印 sha256、帧数、事件/轨道/同步点计数、接触点解算结果、索引统计、警告和 `contract: ... = PASS`；
退出码 0。任一层拒编退出码 1，且**不写文件**。

## 3. 编译 DirectorPlan + 显式 binding

```powershell
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' -m dslcompiler compile-plan `
  --plan 'examples\plan\plan.json' `
  --binding 'examples\plan\binding.json' `
  --out 'build\out\plan.ir.json'
```

DirectorPlan 的散文（`staging` / `action` / `transition` / 角色与道具串）**不参与编译**：
执行语义必须由 `plan-binding/1` 逐条给出。

| binding 字段 | 作用 |
|---|---|
| `scene_map` | plan 场景 id → `{scene_ref}` |
| `character_map` | plan 角色串 → `{instance_id, asset_ref, position, facing, action}` |
| `prop_map` | plan 道具串 → `{instance_id, asset_ref, position, facing, state}` |
| `camera_map` | 镜头 id → cue 数组（`start` 为**镜头内相对帧**） |
| `event_map` | 镜头 id → 事件数组（同上，相对帧；字段名与 DSL 事件一致，`start`→`start_frame`，`duration`→`duration_frames`） |
| `transition_map` | 镜头 id → `cut`（其它值拒编：IR 没有 transition 字段） |
| `unbound` | 必须为空数组；非空即 `PROSE_UNBOUND` |

任何 plan 里出现、binding 没覆盖的对象都会以 `PROSE_UNBOUND` 拒编。

## 4. 校验已有 IR

```powershell
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' -m dslcompiler validate `
  --ir 'build\out\pilot-press.ir.json' --dsl 'examples\300f-press\dsl.json'
```

不带 `--dsl` 只跑 schema + semantic；带 `--dsl` 追加投影层。

## 5. 测试

```powershell
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' tests\run_tests.py
```

28 项：3 项确定性/CLI + 20 个 DSL 用例（19 负例 + 1 正向 when 推挤）+ 4 个 plan 用例 + 1 项拒编不落盘。
报告写到 `build\test-report.json`；用例定义在 `tests/cases.json`
（每个负例 = 从正例 JSON 派生根因的最小 `set`/`append` 操作，物化到 `build\cases\<id>.json`）。

## 6. 目录

```
dslcompiler/
  config.py            路径、常量、画布/FPS 上限
  errors.py            错误码、累积式 ErrorCollector、去重 WarningSink
  jsonio.py            确定性写盘（ensure_ascii=False, indent=2, LF, 末尾单换行）
  asset_index.py       加载 asset-index/1、解析资产、按描述符校验编译依赖字段
  dsl_validator_bridge.py  按路径加载并复用原 director-spec validator（不复制规则）
  geometry.py          闭区间像素矩形、扫掠包围盒、镜像、接触点/肩点、可达距离
  model.py             Show/Shot/Scene/Instance/Event/CameraCue 中间模型
  tracks.py            轨道与通道（同帧 key 优先级：显式 > 派生）
  dsl_frontend.py      DSL → Show（含 patch 合并、资产预检、validator 复核）
  plan_frontend.py     DirectorPlan + binding → 同一个 Show
  resolve.py           when 拓扑、帧窗口、move/interact/set_state 解算、sync
  emit.py              Show → production-ir/1（固定键序）
  contract_check.py    调用 contracts/tools/validate_contracts.py 三层校验
  pipeline.py          四步流水线 + 投影策略
  cli.py               compile / compile-plan / validate / index
```

## 7. 已知的契约边界（详见 I2_COMPILER_REPORT.md）

1. `prop.state.signal` 的 DSL 取值是 `on|off`，而 `button_l` 的 `states[].id` 是 `idle|pressed`。
   编译器用**封闭别名表**（`off→idle`、`on→pressed`）桥接，并写 `PROSE_RESOLVED` 警告；表外取值报 `STATE_UNMAPPED`。
2. `check_dsl_projection` 逐事件比对 `start`，而 `when.after` 按规范会把事件推迟到依赖结束。
   两者不可能同时满足：IR 只记录解算后的绝对帧，投影改按“解算后视图”校验（`contract.projection_basis = resolved-dsl-view`），
   原始差异保留在 `contract.projection_raw_errors`，并写 `WHEN_RESOLVED` 警告。
3. production-ir/1 的 `motion.x` 同一帧只能有一个 key，因此两段 move 首尾相接时无法同时表达“前段 hold + 后段 linear”，
   编译器以 `ADJACENT_MOVE_UNSUPPORTED` 拒编，而不是悄悄改插值。
