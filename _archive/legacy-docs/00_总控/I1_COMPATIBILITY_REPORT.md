# I1 兼容性修复报告：资产索引与公共契约

- 日期：2026-12-07
- 项目根：`E:\AnimationLab`
- 范围：I1 试点报告遗留的四类跨模块兼容问题（资产 ID 大小写、道具交互判定、正式资产索引、跨模块契约差异）
- 性质：**修复兼容层，不开发新功能，不重写契约，不改其他 AI 正在开发的工程，不调用 Codex**
- 最终结论：**四问全部有结论；前三问已落地并验收，第四问只读差异与适配建议已产出**
- 自建验收：**21/21 PASS**；G0 契约回归：**18/18 PASS**
- 冻结 Schema：**5 份哈希全部未变**；交付资产树：**180 文件 / 901,812 字节，字节级未变**

---

## 0. 给总控的三句话

1. **命名不一致是真的，但不需要现在改 Schema。** 素材服务只收全小写，`asset-descriptor/1` 允许大写；本轮按"服务 ∩ Schema"的交集定义生产约定，在投影层和输入层都只报告、不转换。19 个 catalog 资产 0 违规，真正的违规样本是契约自带的两个示例 `character/fx_actor_A5`、`prop/fx_prop_P3`。若要彻底统一，建议走 `asset-descriptor/2` 版本迁移（§2.5），由总控决定，本轮未动 Schema。
2. **`prop/button_l@1` 现在是 `interactive_capable = true`。** 旧逻辑只看角色接触点，对 prop 恒为 false；新逻辑按 `kind` 分支，prop 看 `interaction_points` + `interaction_types` + `states`。同时用一份 schema 合法、0 交互点的普通道具 `prop/crate_static` 做对照，判 false，证明不是"见 prop 就 true"。
3. **render-harness 与 review-runtime 的输出都不能直接当正式契约产物用。** harness manifest 与冻结 `render-manifest/1` 共用同一个 `$id`、却校验出 19 条错误，帧根哈希算法也不同；`review-report/1.0.0` 与 `quality-report/1` 结构不可互换（required 8 缺 12 余，QC 覆盖 5/2/14）。适配器可以解，但必须由各工程 owner 实施，本轮只出差异清单与建议（§5）。

---

## 1. 范围、输入与方法

### 1.1 输入

| 文档 / 代码 | 用途 |
|---|---|
| `E:\抖音流水线\00_总控\CONTRACT_FREEZE_REPORT.md` | 冻结边界、G0 契约清单 |
| `E:\抖音流水线\00_总控\I1_PILOT_ASSET_REPORT.md` | 试点发现的服务/契约不一致、button_l 实测 |
| `E:\抖音流水线\00_总控\I1_ASSET_INVENTORY.md` | 19 个资产、16 个 pending、10 个测试残留的来源 |
| `contracts\contract-registry.json` | 4 份冻结契约 + `_meta` 的权威哈希 |
| `contracts\tools\project_catalog.py`（旧版） | 原资产投影逻辑（已快照回滚） |
| `projects\godot-asset-lab\assets\delivered\catalog.json` | 交付资产目录（19 个资产） |
| `assets\descriptors\{character,prop,scene}\*@1.json` | 三件试点 descriptor（正式资产） |

### 1.2 做了什么 / 没做什么

| 做了 | 没做 |
|---|---|
| 新增生产命名判定模块 `asset_naming.py`，投影层 + 输入层双报告 | 没有改任何冻结 Schema（哈希不变） |
| 重写 `project_catalog.py`：审计 / 生产双层、kind 分支交互判定、隔离登记、`--require` / `--strict` / `--check` | 没有把任何资产 ID 做大小写转换或改名 |
| 新增 `check_asset_refs.py`：任务级资产引用校验 | 没有删除、移动、重写 16 个存量资产或 `catalog.json` |
| 新增 `asset-quarantine.json`：10 个测试残留 / 14 个版本，逻辑隔离、带 bundle 证据 | 没有伪造 descriptor（三件试点 descriptor 为 I1 既有产物；`prop/crate_static` 只是 `tools\i1-compat\fixtures` 下的对照夹具，不是生产资产） |
| 重生成 `asset-index.live.json`、`asset-index.production.json` | 没有改 `render-harness`、`review-runtime` 的任何文件 |
| 新增 `check_cross_module.py`：只读差异检查，输出 `I1_CROSS_MODULE_DIFF.json` | 没有调用 Codex |
| 新增 `run_acceptance.py`：21 项一键验收 + 契约影子副本 G0 | 没有重生成 `asset-index.with-examples.json`（保留冻结期产物） |
| 建立修复前快照 `contracts\validation\archive\2026-12-07_pre-i1-compat\` | 没有清理 `.tmp-i1-compat\`（临时目录，可随时删） |

### 1.3 复现入口

```powershell
# 1) 重建两份索引并校验是否漂移
pwsh -File E:\AnimationLab\contracts\tools\rebuild-asset-index.ps1
pwsh -File E:\AnimationLab\contracts\tools\rebuild-asset-index.ps1 -Check

# 2) 跑全部验收（含 G0 影子回归）
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\tools\i1-compat\run_acceptance.py

# 3) 重出跨模块差异（只读）
E:\AnimationLab\.venv-contracts\Scripts\python.exe E:\AnimationLab\tools\i1-compat\check_cross_module.py
```

---

## 2. 问题一：资产 ID 大小写

### 2.1 事实：三层正则不一致

| 层 | 正则 | 大写 | 连字符 `-` |
|---|---|---|---|
| 素材服务注册表 `ASSET_ID_PATTERN` | `^(character\|action\|expression\|prop\|scene\|effect)/[a-z0-9][a-z0-9_-]{0,63}$` | 拒绝（422） | 允许 |
| `asset-descriptor/1` 的 `asset_id` | `^(character\|prop\|scene\|action\|effect\|expression)/[A-Za-z0-9_]+$` | 允许 | 拒绝 |
| `render-manifest/1` 的 `asset_refs[]` | `^(...)/[A-Za-z0-9_]+@[1-9][0-9]*$` | 允许 | 拒绝 |
| `production-ir/1` 的 `assets[].ref` | 同上 | 允许 | 拒绝 |
| **生产约定（本轮采用）** | `^(...)/[a-z0-9][a-z0-9_]{0,63}$` | 拒绝 | 拒绝（Schema 也不允许，取交集） |

> 服务正则的出处：`I1_PILOT_ASSET_REPORT.md` §7-1 第 270 行（实测 422）。本轮没有改服务，也没有改 Schema。

这里有一个容易被忽略的事实：**契约自己的示例就不符合生产约定**。

- `contracts\examples\asset-descriptor\valid-character-migrated-fixture.json` → `character/fx_actor_A5`
- `contracts\examples\asset-descriptor\valid-prop-migrated-fixture.json` → `prop/fx_prop_P3`

这两个示例都是 schema 合法的，但按服务正则会被 422 拒绝。这不是推测，是"Schema 允许、服务拒绝"的实证；也是为什么本轮坚持"只报告、不转换"——一旦转换，就等于在兼容层偷偷替契约做了决定。

### 2.2 处置：只报告，不转换，双层报告

新增 `contracts\tools\asset_naming.py`：

- `analyze(asset_id)` 返回 `ok / issues[] / suggestion / applied=false`，问题码包括 `uppercase`、`hyphen_not_in_schema`、`leading_separator`、`too_long`、`illegal_character`、`whitespace`、`missing_category`、`unknown_category`、`empty_name`；
- `suggestion` 只是候选（例如 `prop/button_l`），**永远 `applied=false`**；
- 投影层：`asset-index.live.json` 的顶层 `naming` 汇总 + 每个资产的 `naming` 对象与 `exclusion_reasons`；
- 输入层：`check_asset_refs.py` 对用到的 ref 返回 `ASSET_ID_NAMING_VIOLATION`，并同时报 `ASSET_NOT_IN_CATALOG`（如果 catalog 里确实没有大写版本），不猜、不 fallback。

真实 catalog 的结果：

```json
"naming": {"checked": 19, "violations": [], "suggested_migrations": [], "policy": "只报告，不转换 ID；不修改冻结 Schema"}
```

### 2.3 负向证据（可复现）

夹具：`tools\i1-compat\fixtures\negative\catalog-uppercase.json` + `descriptor-prop-Button_L.json`。

投影层：

```text
counts: {... 'production_usable': 0, 'excluded': 1, 'naming_violations': 1}
production: 0 (empty)
NAMING: 1 violation(s)
  ! prop/Button_L -> uppercase
```

输入层（`tools\i1-compat\fixtures\dsl-negative-uppercase-button.json`，只把 `assetId` 改成 `prop/Button_L`）：

```text
[OK] character/pilot_scout@1
[FAIL] prop/Button_L@1                    ASSET_ID_NAMING_VIOLATION
        ASSET_ID_NAMING_VIOLATION    name 'Button_L' 含大写字母：素材服务注册表只接受 [a-z0-9_-]
        suggestion                   候选 'prop/button_l'（未应用）
        ASSET_NOT_IN_CATALOG         delivered catalog 中没有 'prop/Button_L'
checked=2 ok=1 failed=1 scope=task
exit=1
```

两层都明确报告了不合规，且没有任何一处把 `Button_L` 静默改成 `button_l`。验收项 `naming.projection_negative`、`naming.input_layer_negative`、`naming.no_silent_conversion` 分别覆盖。

### 2.4 迁移建议（交总控决定，本轮未实施）

**提案编号：MIG-ASSET-ID-2**

| 项 | 内容 |
|---|---|
| 触发原因 | 服务与 3 份公共契约的资产 ID 字符集不一致；schema 合法 ≠ 服务可注册 |
| 目标 | `asset-descriptor/2` + `production-ir/2` + `render-manifest/2` 同步收紧到服务字符集 |
| 变更 | `asset_id` / `asset_refs[]` / `assets[].ref` 的正则统一为 `^(...)/[a-z0-9][a-z0-9_-]{0,63}(@[1-9][0-9]*)?$`；新增可选 `legacy_asset_id` 保留迁移前原值 |
| 兼容 | v1 文件字节不动、继续只读；v2 只对 writer 生效；v1→v2 升级器负责填 `legacy_asset_id` |
| 影响面 | 当前 19 个 catalog 资产 **0 个需要改名**；需要改的是 2 个契约示例和任何外部大写 ID |
| 实施步骤 | ①总控批准 → ②新增 v2 Schema（不改 v1）→ ③registry 登记 v2 与并存策略 → ④迁移示例/外部资产 → ⑤G0 增补 v2 用例并重跑 → ⑥I3 起 writer 只写 v2，v1 reader 保留至少一个里程碑 |
| 回滚 | v2 全部是新增文件；删除 v2 + 撤销 registry 条目即可回到当前状态 |
| 不做的后果 | 大写 ID 仍会在服务注册时 422；`asset_refs` 仍可能写入服务不接受的引用；跨模块仍要靠兼容层兜底 |

**三个决策点，请总控拍板：**

1. **D1 时机**：现在启动 v2，还是留到 I3（建议 I3，不阻塞 I2 的 DSL/IR 工作）。
2. **D2 连字符**：v2 是否允许 `-`（建议允许，向服务看齐；当前生产约定为了兼容 v1 Schema 暂时禁用了 `-`）。
3. **D3 溯源字段**：是否加 `legacy_asset_id`（建议加，成本低、审计价值高）。

> 本轮边界：以上只是建议。没有新建 v2 Schema，没有改 registry，没有改任何示例文件。

---

## 3. 问题二：道具交互能力判定

### 3.1 旧逻辑为什么把 button_l 判成 false

旧实现的等价简化（不是逐字代码）：

```python
has_contact = bool(desc.get("contact_points")) and any(
    a.get("contact_frame") is not None for a in desc.get("actions") or [])
```

`button_l` 是 prop：没有 `actions[]`、没有 `contact_points`（它的交互信息在 `prop.interaction_points`），所以恒为 `false`。这不是数据缺失，是判定规则只覆盖了 character。

### 3.2 新分类矩阵

`project_catalog.classify_interaction()` 按 `kind` 分支，不跨 kind 借规则：

| kind | 判定依据 | 一致条件 | 典型结果 |
|---|---|---|---|
| `character` | `actions[].contact_frame` + `contact_points["hand:<action>"]` 成对出现 | 有 contact_frame 必须有对应接触点；有接触点必须指向有 contact_frame 的动作 | `pilot_scout@1` → `true` |
| `prop` | `prop.interaction_points` 非空；若声明了 `interaction_types`，point.kind 必须被覆盖；point.state 必须在 `prop.states` 中 | 三类信息互相自洽（缺 `interaction_types` 会记 issue，但仍以交互点为准） | `button_l@1` → `true`；`crate_static` → `false` |
| `scene` / `action` / `effect` / `expression` | 契约中没有交互点定义 | — | `platform_dusk@1` → `false`，basis 明写"契约无交互点定义" |
| 无 descriptor | — | — | `potion_red@1` → `null`（unknown，不伪造 false） |

返回结构固定为 `{capable, known, basis, consistent, issues, evidence}`，其中 `capable=null` 只用于"无法判定"，不会和"判定为不可交互"混在一起。

### 3.3 button_l 与普通道具的对照

| 资产 | schema 合法 | 交互点 | 能力 | 依据 |
|---|---|---|---|---|
| `prop/button_l@1` | 是 | `press`（kind=press，state=pressed，offset=[0,-15]） | `true` | `prop.interaction_points + prop.interaction_types` |
| `prop/crate_static@1`（对照夹具） | 是（`schema_errors=[]`） | `[]` | `false` | 同上，`evidence.points=[]` |
| `character/pilot_scout@1` | 是 | 动作接触帧 + 手部接触点 | `true` | `character.actions[].contact_frame + contact_points` |
| `scene/platform_dusk@1` | 是 | 契约无定义 | `false` | `kind=scene 在 asset-descriptor/1 中没有交互点定义` |
| `prop/potion_red@1` | 无 descriptor | — | `null` | `descriptor_missing` |

`crate_static` 是 `tools\i1-compat\fixtures\descriptor-prop-crate_static.json` 下的**对照夹具**，不写入 `assets\descriptors`，不进 catalog，不进生产视图；它存在的唯一目的，是证明"prop 分支不是见 prop 就 true"。

### 3.4 结果

- `button_l@1`：`interactive_capable=true`，`interaction_basis="prop.interaction_points + prop.interaction_types"`；
- 旧算法（只查 contact_points + contact_frame）对同一份 descriptor 仍然返回 `false` —— 验收里专门记录了 `button_legacy_algorithm=false`，用来证明修复确实改变了判定路径，而不是数据碰巧变了；
- 验收 `interaction.matrix`、`interaction.plain_prop` 均通过。

---

## 4. 问题三：正式资产索引

### 4.1 双层结构

`project_catalog.py` 现在同时产出两个视图，职责分开：

| 视图 | 文件 | 用途 | 内容 |
|---|---|---|---|
| 全量审计 | `contracts\validation\asset-index.live.json` | 资产库健康度、缺口台账 | 19 个 catalog 资产全部在 `assets`；`pending_descriptor` 16 条；`production` 只含 3 条 |
| 生产视图 | `contracts\validation\asset-index.production.json` | DSL / IR / 搜索消费 | 只含 3 件试点；`excluded` 16 条带原因 |

`live` 里还镜像了 `dsl_catalog`（可执行资产表，恰好 3 条）和 `audit_catalog`（同一份内容，语义上给审计用），并保留根级的 `actor` / `prop` / `scene` 表，兼容旧消费方。

### 4.2 生产准入 7 条

一个资产要进 `production` / `dsl_catalog`，必须同时满足：

1. 在 delivered `catalog.json` 里；
2. `asset-descriptor/1` 存在；
3. `descriptor.status == approved`；
4. descriptor 结构完整（必填字段、类型、status；这是生产准入的最低门槛，完整语义仍以 `validate_contracts.py` 为唯一权威）；
5. `descriptor.asset_id / version / kind` 与 catalog 条目一致；
6. `asset_id` 符合生产命名约定（§2）；
7. 没有被 `asset-quarantine.json` 命中。

任一条不满足 → 进 `excluded`，带 `reason`，不静默丢掉。

### 4.3 计数（当前真实数据）

```json
{"catalog_assets":19,"usable":3,"pending_descriptor":16,
 "pending_descriptor_quarantined":10,"pending_descriptor_audit_only":6,
 "descriptor_only":0,"duplicate_descriptors":0,"rejected_descriptors":0,
 "production_usable":3,"quarantined":10,"excluded":16,"naming_violations":0}
```

- 19 = 16 存量 + 3 试点；
- 3 = `character/pilot_scout@1`、`prop/button_l@1`、`scene/platform_dusk@1`；
- 16 pending = 10 测试残留（隔离）+ 6 待补 descriptor（`action/knight_walk`、`character/hero_knight`、`effect/spark_burst`、`expression/hero_smile`、`prop/potion_red`、`scene/meadow_village`）；
- 0 命名违规、0 重复 descriptor、0 被拒绝的 descriptor。

生产视图指纹：

```text
view_sha256 = dc2c9ca768be3d12eaba48fb58c060ac6730308d71853608d42fc86d44ee5684
count = 3 (character 1 / prop 1 / scene 1)
excluded = 16 (test_residue 10 / descriptor_missing 6)
```

### 4.4 十个测试残留怎么处理

`contracts\registry\asset-quarantine.json` 是**登记表，不是删除清单**：

- 10 个 asset_id、14 个版本；
- 每个版本都记录 `bundle`（outbox 证据）、`approved_by`（`e2e` / `e2e-second-review` / `e2e-dup` / `dup-test`）、`note`；
- 策略明写 `logical_only=true`、`delete_or_move=false`、`catalog_rewrite=false`；
- 命中隔离的资产**全部版本**一起排除（避免把 `current` 切回旧版本绕过隔离）。

10 个 asset_id：

```text
character/dlv_184057, dlv_184136, dlv_184207, dlv_184251, dlv_probe1, dlv_probe2,
character/dlvdup_184057, dlvdup_184136, dlvdup_184207, dlvdup_184251
```

验收 `index.quarantine` 断言：10 个全部在隔离表、生产视图 0 泄漏。

### 4.5 全量审计 vs 任务级校验

这是本次刻意拆开的两个概念，命令行为就是证据：

```text
# 具体任务：只关心三件试点，16 个无关 pending 不阻断
E:\AnimationLab\.venv-contracts\Scripts\python.exe contracts\tools\project_catalog.py \
    --require character/pilot_scout@1 --require prop/button_l@1 \
    --require scene/platform_dusk@1 --out <tmp>
  [require] character/pilot_scout@1          OK
  [require] prop/button_l@1                  OK
  [require] scene/platform_dusk@1            OK
  exit=0

# 全量目录审计：如实报告 16 个 pending
E:\AnimationLab\.venv-contracts\Scripts\python.exe contracts\tools\project_catalog.py --strict --out <tmp>
  STRICT: 16 assets pending descriptor (10 quarantined / 6 non-quarantined)
  exit=1
```

另有 `check_asset_refs.py` 作为输入校验层：`--dsl` / `--ir` / `--ref` 三种入口，`--scope task`（默认，只看用到的）和 `--scope audit`（全量），退出码区分"任务不合法"和"资产库有缺口"。

### 4.6 旧数据保留

- `assets\descriptors` 三件试点 descriptor 原地未动；
- `catalog.json` 未改写；
- 16 个存量资产未删除、未移动、未重写；
- `delivered` 资产树 180 文件 / 901,812 字节 / 树哈希 `73017c1d…` 与修复前基线一致（验收 `assets.untouched`）。

---

## 5. 问题四：跨模块契约差异（只读）

工具：`tools\i1-compat\check_cross_module.py`（只读，不写任何工程目录）
证据：`tools\i1-compat\out\I1_CROSS_MODULE_DIFF.json`

### 5.1 render-harness 输出 vs `render-manifest/1`

**结论：不兼容。**

样本：`renders\render-harness\baseline-v2-20261207-210143\run-a\render_manifest.json`

#### (1) `$id` 冲突

| 项 | 值 |
|---|---|
| 冻结 Schema `$id` | `https://animationlab.local/schemas/render-manifest-1.schema.json` |
| harness Schema `$id` | **同一个值** |
| 两边声明的契约名 | 都声明 `render-manifest/1` |

两个语义完全不同的 Schema 共用同一个 `$id`，任何按 `$id` 做注册/解析的工具都会拿到错的那份。

#### (2) 校验结果：19 条错误

| 类型 | 数量 | 说明 |
|---|---|---|
| `required` 缺失 | 17 | `manifest`、`manifest_version`、`project_id`、`render_task_id`、`created_at`、`ir`、`engine`、`resolution`、`fps`、`total_frames`、`frame_range`、`frames_sha256_root`、`determinism`、`status`、`outputs`、`quality`、`asset_refs` |
| 额外字段 | 1 | `aggregate`、`audio_track`、`baseline`、`checks`、`environment`、`harness`、`project`、`render`、`run`、`schema` 均不在冻结 Schema 中 |
| 类型不匹配 | 1 | `frames` 是数组；冻结要求 `{dir, pattern, first_index, count, files[]}` 对象 |

#### (3) 字段映射（节选）

| 冻结字段 | harness 对应 | 状态 | 备注 |
|---|---|---|---|
| `manifest` | `schema`（值 `render-manifest/1`） | 改名 | key 名不同 |
| `manifest_version` | — | 缺失 | — |
| `project_id` | `project.path` | 语义不同 | 路径不是 ID；review 侧固定 `animationlab` |
| `render_task_id` | `run.id` | 语义不同 | `run.id` 是 `<label>-<时间戳>` 运行目录名，不满足任务 ID 语义 |
| `created_at` | `run.started_at` | 改名 | 时间在，字段名/语义未对齐 |
| `ir.path` / `ir.sha256` | — | 缺失 | harness 不接收 IR，只渲染固定镜头工程 |
| `engine.name` | `harness.name` | 语义不同 | harness 名不是引擎名；引擎信息只在 `environment.godot_version` |
| `resolution.width/height` | `baseline.width/height` | 改名 | 320×180 |
| `fps` | `baseline.fps` | 改名 | 30 |
| `total_frames` | `aggregate.frame_count` | 改名 | 300 |
| `frame_range.start/end` | `frames[0].index` / `baseline.frame_count` | 部分可推导 | 没有显式 `frame_range` |
| `frames` | `frames`（数组） | 结构不同 | 见下 |
| `frames_sha256_root` | `aggregate.frames_sha256` | 算法不同 | 见下 |
| `determinism` | — | 缺失 | 双跑一致性只在 `compare_report.json` |
| `status.state` | — | 缺失 | 没有 pending/running/succeeded 状态对象 |
| `outputs` | — | 缺失 | 没有交付编码产物清单 |
| `quality` | — | 缺失 | 没有 quality-profile 绑定与 verdict |
| `asset_refs` | — | 缺失 | 没有本次用到的资产引用（含版本） |

完整 24 条映射见 `I1_CROSS_MODULE_DIFF.json` 的 `render_manifest.field_map`。

#### (4) 帧条目

| 冻结要求 | harness 实际 |
|---|---|
| `index`, `name`, `path`, `bytes`, `sha256` | `index`, `file`, `bytes`, `width`, `height`, `sha256` |
| `additionalProperties=false` | 多出 `file`、`width`、`height`，缺少 `name`、`path` |

#### (5) 帧根哈希：同一个字段名，两种算法

```text
冻结公式：sha256( concat(index + ':' + name + ':' + sha256 + '\n') )
harness ：sha256( concat(index + ':' + sha256 + '\n') )

recorded            = c191387f0313a8d221eb170cbab833b8512f4c447f9d53069196b2d550ca2d0b
harness 重算        = c191387f0313a8d221eb170cbab833b8512f4c447f9d53069196b2d550ca2d0b  ✓
冻结公式重算        = 767f87098d86f4b710e77c2420f6c560630cc1262c603b0b027f82a875b8dd72  ✗
```

结论：**同一个 `aggregate.frames_sha256` 无法同时满足两份契约**；换算法必须换字段或换版本。

#### (6) 适配建议（render-harness）

| 优先级 | 动作 |
|---|---|
| P0 | 把 harness Schema 的 `$id` 改为 `render-harness-manifest/1`，不要与冻结契约共用 |
| P0 | 新增只读适配器：harness manifest + shot.json + project.godot + IR → `render-manifest/1`，补 17 个 required 字段，`frames` 转对象 |
| P0 | 帧根哈希要么按冻结三分量公式重算，要么在新版本里显式声明算法，不能同名换算法 |
| P1 | 交付前跑一次冻结 Schema 校验，把 19 条错误作为适配器的回归用例 |

### 5.2 review-runtime 与 `quality-profile` 的差异

**结论：`review-report/1.0.0` 与 `quality-report/1` 不可互换，需要适配器。**

样本：`review-runtime\out` 下 9 份 `review.json`（2 份 stale，见 §5.3）。

#### (1) required 差集

- `review` required（14）：`aesthetic_scores, artifact_id, artifact_type, created_at, gate, hard_fail, inputs, issues, project_id, report_id, reviewer, schema_version, technical, verdict`
- `quality` required（10）：`asset_consistency, checks, created_at, frame_integrity, manifest, picture_integrity, profile, report, report_id, summary`

| 方向 | 字段 |
|---|---|
| review 缺（8） | `asset_consistency`、`checks`、`frame_integrity`、`manifest`、`picture_integrity`、`profile`、`report`、`summary` |
| review 多（12） | `aesthetic_scores`、`artifact_id`、`artifact_type`、`gate`、`hard_fail`、`inputs`、`issues`、`project_id`、`reviewer`、`schema_version`、`technical`、`verdict` |

注意：`gate` / `verdict` 在 quality 里不是顶层 required（在 `summary` 内），所以被算进"review 多"，这不代表 quality 没有门禁概念。

#### (2) 枚举差异

| 字段 | review | quality | 差异 |
|---|---|---|---|
| `verdict` | `pass` / `fail` / `conditional_pass` | `pass` / `fail` / `not_run` | `conditional_pass`、`not_run` 无法互相表达 |
| `gate` | `gate_a_previz` / `gate_b_final` | `render` / `delivery` | 词表不同，映射未登记 |

#### (3) 结构缺口（7 条）

1. review 没有 `manifest{path, sha256}`，无法绑定渲染证据；
2. review 没有 `profile` 常量，无法证明按哪份标准执行；
3. review 没有 `asset_consistency` / `frame_integrity` / `picture_integrity` 三段；
4. `review.technical.checks` 与 `review.issues` 是**同一个数组**（9 份文件逐份比对均相同），不是 QC 逐条结果；
5. `review.verdict` 的 `conditional_pass` 在 quality 里没有对应值；
6. `review.gate` 与 quality 的 `render` / `delivery` 没有登记映射；
7. `artifact_id` 是 `sha256:<hex>`，quality 的 `manifest.sha256` 是裸 hex，格式不一致。

#### (4) QC 标准 21 条覆盖度：5 covered / 2 partial / 14 missing

| 覆盖 | 条目 |
|---|---|
| covered（5） | `QC-RES-001`、`QC-RES-002`、`QC-RES-003`、`QC-FPS-001`、`QC-PIC-001` |
| partial（2） | `QC-OUT-002`（只按固定 expectation 比对，不是由 total_frames/fps 派生）、`QC-PIC-002`（按阈值报冻结时长，标准要求 `frozen_spans` 计数为 0） |
| missing（14） | `QC-FRM-001..004`（帧范围/清单/连续性/首帧）、`QC-HASH-001..002`（逐帧 sha 格式、根哈希复算）、`QC-DET-001`（双跑）、`QC-STA-001`（status）、`QC-AST-001..002`（资产一致性）、`QC-OUT-001`（整数倍放大）、`QC-OUT-003`（pix_fmt/scale）、`QC-PIC-003..004`（主体/接地检查，需 IR） |

三个已确认的具体问题：

- **`RULE-RES` 对合法 2× 交付会误报**：它按固定 320×180 精确比对，没有实现 2/3/4/6 倍整数放大；而标准 `QC-OUT-001` 要求先判放大倍数；
- **`QC-OUT-003`（pix_fmt/scale/fps 组合）没有任何规则**：probe 里有 `video_codec`，但没有对应校验；
- **`QC-PIC-003/004` 没有 IR 做不了**：需要 `IR` 的镜头主体与 `ground_y`/接触帧，review 输入里没有。

#### (5) 适配建议（review-runtime）

| 优先级 | 动作 |
|---|---|
| P0 | 保留 `review-report/1.0.0` 作为 L1 证据，新增适配器读 `review.json` + `review.sidecar.json` + `quality-check.json` + `render-manifest`，输出 `quality-report/1`，不要改 review Schema |
| P0 | `conditional_pass` 在 quality 里只能映射为 `fail`（除非人工豁免进 `quality-report/2`）；`not_run` 目前无法表达，需要新增 |
| P1 | `checks[]` 从 `quality-check.json` 的逐项结果 + manifest 派生项重建，不能把 `technical.checks` 当 QC 结果 |
| P1 | delivery gate 先判 2/3/4/6 倍整数放大，再比对母版尺寸，避免 `RULE-RES` 误报 |
| P1 | `gate` 映射登记为 `gate_a_previz→render`、`gate_b_final→delivery`；`artifact_id` 统一成裸 hex 或显式 `sha256:` 前缀 |
| P2 | 补 `QC-FRM/HASH/DET/STA/AST` 需要的 manifest 字段后再谈覆盖率 |

### 5.3 评审闭区间帧号 vs IR 左闭右开区间

#### (1) 两套约定

| 层 | 约定 | 出处 |
|---|---|---|
| `production-ir/1` | `[start_frame, end_frame)` 左闭右开 | `shots.start_frame/end_frame` |
| `review-report/1.0.0` | `[frame_start, frame_end]` 闭区间 | `review_runtime/l1.py:349` 用 `round(end*fps)-1` |

#### (2) 换算

```text
closed → half-open ：end_exclusive = frame_end + 1   （仅当 time_end_ms > time_start_ms）
half-open → closed ：frame_end = end_exclusive - 1   （end_exclusive <= start 时非法）
点事件             ：time_end_ms == time_start_ms 时 frame_start == frame_end，
                     是点，不是 1 帧；写成 [f, f+1) 会把点伪造成 1 帧时长
```

同时要注意取整：评审用 `int(round(sec*fps))`，标准公式是 `floor(ms*fps/1000 + 0.5)`。Python 的 `round` 是银行家舍入，恰在 .5 帧时会差 1。建议统一用整数毫秒公式，不要走浮点 `round`。

#### (3) 实例

| 样本 | 闭区间 | 换算后 | 帧数 | 结论 |
|---|---|---|---|---|
| `bad_black` | `[30, 74]` | `[30, 75)` | 45 | 与 review 的 `frames=45` 一致，换算正确 |
| `bad_freeze` | `[60, 269]` | `[60, 270)` | 210 | 一致 |
| stale `20261207T205856_fixture-320x180-30fps` | `[0, 180]` | `[0, 181)` | 181 | `total_frames=180`，越界 1 帧；应由 `[0,179]` 修正 |
| `bad_fps`（15fps 成片） | `[0, 89]` | `[0, 90)` | 90 | **这是 15fps 空间的帧号**；换到 30fps 工程帧应是 180 帧，不能直接和 IR 对齐 |

#### (4) 帧号基准

`review` 的帧号是**成片 fps 空间**，`IR` 固定 30fps。`fps != 30` 时必须先换算到 30fps 工程帧空间：

```text
f_ir = floor(ms * 30 / 1000 + 0.5)
```

不能直接复用成片帧号。本次 9 份 review 里恰好有 1 份 15fps（`bad_fps`），已单独标注。

#### (5) `shot_id` 命名空间

`review.location.shot_id` 目前是 `S00` 这种"检测到的镜头序号"，来自 video-service 的场景切分，**不是** IR 的 `shots[].id`。两者不能直接 join。建议 review 增加 `ir_shot_id`，或由编排层提供映射表。

#### (6) 2 份 stale 产物不能当交付证据

`review-runtime\out` 下 9 份 `review.json`，其中 2 份的 mtime 早于 `l1.py`（21:02:21）：

| 文件 | mtime | 问题 |
|---|---|---|
| `20261207T205856_fixture-320x180-30fps_ef11596f\review.json` | 20:58:56 | 闭区间 `-1` 修复前产物；`frame_end=180`、`span=181`、`total_frames=180`，3 类异常各 2 条 |
| `20261207T205918_final-cut-29s_3de61b84\review.json` | 20:59:18 | 同为修复前产物；无异常，但不应作为当前证据 |

6 条异常全部落在第一份（20:58:56，`fixture-320x180-30fps`）里（`frame_end_rounding` 2、`out_of_range` 2、`span_mismatch` 2）；第二份（20:59:18）没有帧区间异常，但同为修复前产物。**当前有效的 7 份没有帧区间异常。** 这反过来说明：闭区间 `-1` 修复本身是对的，问题在旧产物。

### 5.4 任务关联字段缺口

| 字段 | manifest 要求 | render_manifest | review | review.sidecar | quality-report |
|---|---|---|---|---|---|
| `render_task_id` | required | 缺失 | 缺失 | 缺失 | 缺失 |
| `ir.sha256` | required | 缺失 | 缺失 | 缺失 | 缺失 |
| `project_id` | required | `project.path`（路径） | `animationlab`（固定值） | 缺失 | 缺失 |
| `work_id` | optional | 缺失 | 缺失 | 有 | 缺失 |
| `request_id` | optional | 缺失 | 缺失 | 有 | 缺失 |
| `manifest.sha256` | n/a | —（自身） | 缺失 | 缺失 | 有 |
| 视频 `sha256` | n/a | 缺失 | `artifact_id=sha256:<hex>` | `artifact.sha256` | 缺失 |

**结论：四份产物之间没有共同键，无法 join。** 具体缺口：

- `render_task_id` 只在冻结 manifest 里；harness、review、sidecar、quality 都没有；
- `ir_sha256` 只在冻结 manifest 里；review 无法证明评审的是哪份 IR 渲出的片子；
- `manifest_sha256` 只在 quality-report 里；review 无法把报告挂到具体渲染产物；
- review 只有视频 sha256，quality 只有 manifest sha256，两者没有共同键；
- `work_id` / `request_id` 只在 manifest 与 sidecar，quality 结构里没有；
- `project_id` 有三套值：manifest 自由字符串、harness 路径、review 固定 `animationlab`。

**适配建议（编排层）**：在 render_task 创建时生成 `render_task_id`，并把它作为 `task-context/1` 的一部分传给三个下游：

```json
{
  "render_task_id": "rt-20261207-0001",
  "work_id": "n8n-wf-...",
  "request_id": "req-...",
  "project_id": "godot-asset-lab",
  "ir": {"path": "...", "sha256": "..."},
  "manifest": {"path": "...", "sha256": "..."}
}
```

review / quality 报告都从同一份 `task-context` 取值，才能证明"三份报告说的是同一次渲染"。

### 5.5 边界声明

- 本轮**没有修改** `tools\render-harness`、`review-runtime`、`review-spec`、`dsl-compiler` 的任何文件；
- 差异是**读**出来的，不是推断的：所有数字都能在 `I1_CROSS_MODULE_DIFF.json` 里逐条对上；
- 适配建议只写在本报告和 JSON 的 `adaptations[]` 里，供各工程 owner 排期。

---

## 6. 验收

### 6.1 自建验收 21/21

报告：`tools\i1-compat\out\I1_COMPAT_ACCEPTANCE.json`
运行时间：2026-12-07T22:30:32+08:00

| # | 检查 | 结果 |
|---|---|---|
| 1 | `contract.hashes` 四份冻结 Schema + `_meta` 哈希不变 | PASS |
| 2 | `contract.g0` G0 契约回归 18/18 + 投影 + QC 判定 | PASS |
| 3 | `descriptor.pilot` 三件试点 descriptor schema + 语义 3/3 | PASS |
| 4 | `index.counts` 索引计数与预期一致 | PASS |
| 5 | `index.production_refs` 生产视图恰好三件试点 | PASS |
| 6 | `index.descriptor_sha` 生产资产 descriptor sha256 与磁盘一致 | PASS |
| 7 | `index.production_file` `asset-index.production.json` 与主索引一致 | PASS |
| 8 | `index.quarantine` 10 个测试残留全部隔离且 0 泄漏 | PASS |
| 9 | `index.pending` pending 状态如实记录（16 = 10 隔离 + 6 待补） | PASS |
| 10 | `index.audit_assets` 全量目录 19 条资产都还在索引里 | PASS |
| 11 | `assets.untouched` delivered 资产树与 catalog 字节级未变 | PASS |
| 12 | `refs.pilot` 三件试点在生产索引里可解析 | PASS |
| 13 | `dsl.pilot` 真实 DSL 校验器接受试点角色 + 道具 | PASS |
| 14 | `interaction.matrix` 交互能力按 kind 分支判定（button=true） | PASS |
| 15 | `interaction.plain_prop` 普通道具（schema 合法、0 交互点）判 false，与 button_l 区分 | PASS |
| 16 | `naming.rules` 生产命名规则判定正确且生产索引 0 违规 | PASS |
| 17 | `naming.projection_negative` 投影层报告大写 ID 且不转换、不进生产 | PASS |
| 18 | `naming.input_layer_negative` 输入校验层报告大写 ID（仅候选，未应用） | PASS |
| 19 | `naming.no_silent_conversion` 索引资产 ID 与 catalog 键逐字一致 | PASS |
| 20 | `scope.task_vs_audit` 任务级 `--require` 不被 16 个无关 pending 阻断 | PASS |
| 21 | `rollback.archive` 修复前快照与回滚说明可用 | PASS |

**ACCEPTANCE: PASS (21/21)**

### 6.2 G0 契约回归 18/18

报告：`tools\i1-compat\out\g0-contract-validation.json`

- 用例：`cases_total=18`、`cases_passed=18`、`failures=0`、`gate_g0=pass`；
- 覆盖 4 份契约 + quality-standard：`asset-descriptor` 7 例、`production-ir` 4 例、`render-manifest` 3 例、`quality-profile` 3 例、`quality-standard` 1 例；
- 说明：G0 跑在 `contracts` 的**影子副本**上（`.tmp-i1-compat\acceptance\contracts-shadow-*`），避免官方 `validate_contracts.py` 重写 `contracts\examples\quality-profile` 下 3 份报告的 `created_at`。真实示例文件未被改动。

### 6.3 冻结 Schema 哈希（修复前后一致）

| 文件 | sha256 |
|---|---|
| `asset-descriptor-1.schema.json` | `594ed31c1241bff0533d32c3894e32b2cddecd514d01a21d10459d8e1a8a32e8` |
| `production-ir-1.schema.json` | `a7e68ba8fdb0cc551b360317460b7a9b1fb331ee3027a007e575ba20b7c84ec7` |
| `render-manifest-1.schema.json` | `07193e8cbd1ef6f801a15005f42dfd4c9efffb60361385e6629dc9a07581ffd7` |
| `quality-profile-pixel-animation-v1.json` | `f290832da9e4e4779253c128ea367716c216613c33321f2f2ed026bd8b56254e` |
| `_meta/quality-standard-1.schema.json` | `cb979e519e869b58fef060b53c2bfe2d06a37b4bd26aba888f847953539c1eef` |

与 `contracts\contract-registry.json`、`tools\i1-compat\baseline.json` 三方一致。

### 6.4 关键基线

| 项 | 值 |
|---|---|
| 交付资产树 | 180 文件 / 901,812 字节 / `sha256=73017c1deca2e8066cb6a4ae27d99bc01914136f17bfe535c0c93f329124dd8d` |
| `catalog.json` | `sha256=046cc01a0319ac161cdd8ac569d3e478a35f56e99c43701377c2b475ce5a21ce` |
| 生产视图 | `view_sha256=dc2c9ca768be3d12eaba48fb58c060ac6730308d71853608d42fc86d44ee5684` |
| 索引生成时间 | `2026-12-07T22:16:42+08:00` |

---

## 7. 变更清单

### 7.1 新增

| 文件 | 作用 |
|---|---|
| `contracts\tools\asset_naming.py` | 生产命名规则、`analyze()`、`split_ref()`、`describe()` |
| `contracts\tools\check_asset_refs.py` | 任务级资产引用校验（`--dsl` / `--ir` / `--ref` / `--scope`） |
| `contracts\tools\rebuild-asset-index.ps1` | 一条命令重建两份索引，`-Check` 校验漂移 |
| `contracts\registry\asset-quarantine.json` | 10 资产 / 14 版本的测试残留登记（逻辑隔离，含 bundle 证据） |
| `tools\i1-compat\run_acceptance.py` | 21 项一键验收 |
| `tools\i1-compat\check_cross_module.py` | 跨模块只读差异检查 |
| `tools\i1-compat\fixtures\dsl-pilot-button-press.json` | 试点 DSL（真实校验器通过） |
| `tools\i1-compat\fixtures\dsl-negative-uppercase-button.json` | 负向 DSL（`prop/Button_L`） |
| `tools\i1-compat\fixtures\descriptor-prop-crate_static.json` | 普通不可交互道具对照夹具（非生产） |
| `tools\i1-compat\fixtures\negative\catalog-uppercase.json` | 负向 catalog |
| `tools\i1-compat\fixtures\negative\descriptor-prop-Button_L.json` | 负向 descriptor |
| `tools\i1-compat\baseline.json` | 修复前只读基线 |
| `contracts\validation\archive\2026-12-07_pre-i1-compat\` | 回滚快照（旧 `project_catalog.py`、旧索引、`ROLLBACK.md`） |

### 7.2 修改

| 文件 | 变更 |
|---|---|
| `contracts\tools\project_catalog.py` | 重写：命名报告、kind 分支交互判定、生产视图、隔离登记、`--require` / `--strict` / `--check` / `--production-out` |
| `contracts\validation\asset-index.live.json` | 重生成（19 资产 / 3 生产 / 16 pending） |
| `contracts\validation\asset-index.production.json` | 重生成（3 件试点 / 16 excluded） |

### 7.3 明确未改

- `contracts\*.schema.json`（4 份）、`contracts\_meta\quality-standard-1.schema.json`；
- `projects\godot-asset-lab\assets\delivered\**`（180 文件）、`catalog.json`；
- `assets\descriptors\**`（3 件试点 descriptor 原样）；
- `tools\render-harness\**`、`review-runtime\**`、`review-spec\**`、`dsl-compiler\**`；
- `contracts\examples\**`（G0 影子运行，未动真实示例）；
- `contracts\validation\VALIDATION_REPORT.json`（保留冻结期记录）。

---

## 8. 回滚

`E:\AnimationLab` **不是 git 仓库**，所以回滚靠文件快照，不靠 `git revert`。

快照：`contracts\validation\archive\2026-12-07_pre-i1-compat\`

| 文件 | 说明 |
|---|---|
| `project_catalog.py` | 修复前版本，`sha256=3fc697fee152ab30562505d1f51edec0b93122d02c53e1e69137201ec2dd4ecc` |
| `asset-index.live.json` | 修复前索引，`sha256=65f019f39b29cc074a4c6b46a14cb8061d35a2aca1df0d5a25d112419ff8e1a3` |
| `asset-index.with-examples.json` | 冻结期示例索引，`sha256=2956450fdc650a84a24dd5006336799f9449c8b82ee51a19c0f2d56aae8d7245` |
| `ROLLBACK.md` | 逐步回滚说明 |

回滚步骤（概要）：

1. 用快照覆盖 `contracts\tools\project_catalog.py`；
2. 用快照覆盖 `contracts\validation\asset-index.live.json`；
3. 按需恢复 `asset-index.with-examples.json`；
4. 删除本轮新增文件（`asset_naming.py`、`check_asset_refs.py`、`rebuild-asset-index.ps1`、`asset-quarantine.json`、`tools\i1-compat\*`）；
5. 不需要动资产树、catalog、descriptor、冻结 Schema —— 本轮从未改过它们，恢复后仍是同一份字节。

注意：快照只覆盖"本轮改过的文件"。资产树、catalog、Schema 不需要回滚，因为验收已证明它们字节级未变。

---

## 9. 遗留与建议

### 9.1 需要总控拍板

| 编号 | 事项 | 建议 |
|---|---|---|
| D1 | 是否启动 `asset-descriptor/2` 命名迁移 | 建议 I3 启动，不阻塞 I2；三份 Schema 同版本波次改，避免只改一层 |
| D2 | v2 是否允许连字符 `-` | 建议允许，向服务看齐 |
| D3 | v2 是否加 `legacy_asset_id` | 建议加 |
| D4 | 跨模块适配器归属 | render-harness 适配器归 harness owner；quality-report 适配器归 review-runtime owner；`task-context` 归编排层 |

### 9.2 工程建议（按优先级）

| 优先级 | 事项 | Owner |
|---|---|---|
| P0 | harness Schema `$id` 改名，消除与冻结契约的 `$id` 冲突 | render-harness |
| P0 | harness → `render-manifest/1` 适配器；帧根哈希按冻结公式重算 | render-harness |
| P0 | review → `quality-report/1` 适配器；`conditional_pass` 映射为 `fail` | review-runtime |
| P0 | `render_task_id` / `ir_sha256` / `manifest_sha256` 通过 `task-context` 贯通 | 编排层 |
| P0 | 删除或重生成 2 份 stale `review.json`，避免被当成交付证据 | review-runtime |
| P1 | 帧区间统一：review 显式声明 `interval="closed"`，换算统一 `+1`；点事件保持点语义 | review-runtime |
| P1 | 15fps 成片先换算到 30fps 工程帧再对齐 IR | review-runtime |
| P1 | `shot_id` 增加 `ir_shot_id` 或映射表 | review-runtime |
| P1 | `RULE-RES` 支持 2/3/4/6 倍整数放大，避免合法交付误报 | review-runtime |
| P2 | 补 `QC-FRM/HASH/DET/STA/AST` 所需 manifest 字段，提升 QC 覆盖率 | review-runtime + 编排层 |

### 9.3 本轮未做

- 没有改任何公共 Schema（只提交迁移建议）；
- 没有改 render-harness / review-runtime 工程（只读差异）；
- 没有重生成 `asset-index.with-examples.json`（保留冻结期产物；如要重生成，需带 `--catalog-scope all --include-descriptor-only`，会因示例 `fx_actor_A5` / `fx_prop_P3` 报 2 条命名违规、因 examples 目录 2 组 `character/sample_runner@1` 报 duplicate 警告）；
- 没有清理 `.tmp-i1-compat\`（临时目录，含验收影子副本，可随时删）；
- 没有做视频级 QC 复核（需要 IR/视频，超出本次只读差异范围）。

---

## 10. 证据文件索引

| 文件 | 内容 |
|---|---|
| `tools\i1-compat\out\I1_COMPAT_ACCEPTANCE.json` | 21 项验收明细 |
| `tools\i1-compat\out\g0-contract-validation.json` | G0 18 例逐条结果 + 5 份哈希 |
| `tools\i1-compat\out\I1_CROSS_MODULE_DIFF.json` | 跨模块差异（render / review / frames / correlation / adaptations） |
| `tools\i1-compat\baseline.json` | 修复前资产树 / catalog / 契约 / archive 哈希 |
| `contracts\validation\asset-index.live.json` | 全量审计 + 生产视图 + 命名 + 交互 |
| `contracts\validation\asset-index.production.json` | 只含 3 件试点的可执行视图 |
| `contracts\registry\asset-quarantine.json` | 10 资产 / 14 版本隔离登记 |
| `contracts\validation\archive\2026-12-07_pre-i1-compat\ROLLBACK.md` | 回滚步骤 |
