# 错误码表（dsl-compiler 1.0.0）

所有拒编都以 `[CODE] @ locator message` 的形式给出，`locator` 指向 DSL / 描述符 / binding 中的具体位置。
同一 code 可能有多种消息变体（例如 `PATH_BLOCKED` 既覆盖“扫掠包围盒撞障碍物”，也覆盖“目标 x 越界”），
以 `message` 为准，code 只用于程序判定。

退出码与错误类别的关系：

| 退出码 | 含义 |
|---|---|
| 0 | 编译成功且三层契约校验通过 |
| 1 | 输入或语义被拒编（下面任何一条 code） |
| 2 | 用法错误（argparse） |
| 3 | 契约校验工具自身不可用 |

---

## 1. 索引与资产（asset_index.py）

| code | 含义 |
|---|---|
| `INDEX_MISSING` | 资产索引文件不存在 |
| `INDEX_INVALID` | 索引 `schema` 不是 `asset-index/1` |
| `ASSET_ID_INVALID` | `assetId` 不是非空字符串 |
| `ASSET_VERSION_INVALID` | `assetVersion` 不是整数十进制字符串（`1.0.0` 这类语义化版本会被拒） |
| `ASSET_MISSING` | 索引里没有这个资产 id |
| `ASSET_VERSION_UNAVAILABLE` | 资产存在但没有请求的版本 |
| `ASSET_DESCRIPTOR_MISSING` | 资产没有 `asset-descriptor/1` sidecar → 不可进入 production-ir（**16 个存量 pending 资产走这条**） |
| `ASSET_DESCRIPTOR_INVALID` | 描述符不是合法 JSON，或未通过 `asset-descriptor/1` 的 schema+semantic 校验 |
| `ASSET_DESCRIPTOR_MISMATCH` | 描述符内的 `asset_id` 与索引引用不一致 |
| `ASSET_DESCRIPTOR_HASH_MISMATCH` | 描述符文件 sha256 与索引登记值不同（索引过期或文件被改） |
| `ASSET_NOT_APPROVED` | 描述符 `status` 不是 `approved` |
| `ASSET_CLIP_MISSING` | prop/scene 的 asset-index/1 行缺少 `sheet_png`/`sheet_json`，无法生成 `assets[].clip` |
| `PROP_STATE_MISSING` | 道具没有 `states[]`，`propInstance.initial_state` 无从取值 |
| `STAGE_MISMATCH` | 场景 `stage` 不是 320×180 |

## 2. DSL 结构与前端（dsl_frontend.py、dsl_validator_bridge.py）

| code | 含义 |
|---|---|
| `DSL_INVALID` | 原 `director-spec/validator/validate.py` 报出的任何结构/引用错误（含事件区间写出镜头、`when.after` 引用不存在等）。message 保留原 validator 原文 |
| `VALIDATOR_MISSING` | 找不到原 DSL validator（不复制规则，也不静默跳过） |
| `PATCH_BASE_MISSING` / `PATCH_BASE_INVALID` | `kind:"patch"` 的 base 不存在 / 不是 `kind:"document"` |
| `DUPLICATE_SCENE` / `DUPLICATE_INSTANCE` | 场景 id 或实例 id 重复 |
| `INSTANCE_ID_INVALID` / `INSTANCE_POSITION_INVALID` | 实例缺少 id / position 不是整数 `{x,y}` |
| `FPS_MISMATCH` | `project.fps` 不是 30（production-ir/1 固定 30） |
| `SCENE_ASSET_UNBOUND` | DSL 场景无法绑定场景资产（无同名唯一 scene 资产，且未给 `--scene-bind`） |
| `GROUND_MISMATCH` / `WALK_BOUNDS_MISMATCH` / `OBSTACLE_MISMATCH` / `BACKDROP_MISMATCH` | DSL 内联的场景参数与场景描述符不一致（一律以资产为准，DSL 若写了就必须一致） |
| `ACTOR_OUT_OF_BOUNDS` / `ACTOR_GROUND_MISMATCH` / `ACTOR_POSITION_BLOCKED` | 角色初始站位越界 / 不在 ground_y / 包围盒压住阻挡障碍物 |
| `PROP_GROUND_MISMATCH` | 道具初始 y 不在 ground_y |
| `FACING_UNSUPPORTED` / `FACING_CONFLICT` | 朝向不在描述符 `facing.supported` 内 / `state.facing` 与实例朝向冲突 |
| `ACTION_MISSING` | 动作 id 不在 `descriptor.actions`（初始动作、`state.action`、交互 `pose` 都走这条） |
| `STATE_FIELD_UNSUPPORTED` | 逐镜 `state` 字段无法映射到 IR（角色只支持 action/facing，道具只支持 signal/color） |
| `STATE_UNMAPPED` | 道具状态值既不是 `states[].id`，也不在封闭别名表（`off→idle`、`on→pressed`） |
| `TIMELINE_GAP` / `TIMELINE_OUT_OF_BOUNDS` | 镜头首尾不连续 / 镜头 `start`、`end` 非法 |
| `CAMERA_INVALID` / `CAMERA_UNSUPPORTED` | cue 的帧参数非法 / `action` 不是 fixed-pan-follow-close_up |
| `EVENT_UNSUPPORTED` / `EVENT_INVALID` | 事件类型不在 move-interact-set_state / 字段形态不合法 |
| `EVENT_ID_DUPLICATE` | 同一镜头内事件 id 重复 |
| `WHEN_INVALID` | `when.after` 不是字符串或字符串数组 |
| `SUBJECT_KIND_MISMATCH` / `SUBJECT_MISSING` | 事件 subject 类型不对（如 move 作用于道具）/ subject 不在场景 |

## 3. 解算与几何（resolve.py）

| code | 含义 |
|---|---|
| `WHEN_CYCLE` | `when.after` 形成环，执行顺序不可确定 |
| `WHEN_UNRESOLVED` | `when.after` 引用了本镜头不存在的事件 |
| `TIMELINE_OUT_OF_BOUNDS` | 事件或 cue 的区间（含 `when.after` 推迟后的区间）超出镜头 |
| `CAMERA_OVERLAP` | 同一镜头内两条 cue 重叠 |
| `SHOT_ID_DUPLICATE` / `SHOT_SCENE_MISSING` | 镜头 id 重复 / 引用不存在的场景 |
| `PATH_BLOCKED` | 直线 move 的扫掠包围盒（起点..终点外扩角色 bounds）与阻挡障碍物重叠，或目标 x 越界 |
| `MOVE_GROUND_MISMATCH` | `move.to.y` 不等于场景 ground_y |
| `ADJACENT_MOVE_UNSUPPORTED` | 两段 move 首尾相接：`motion.x` 同一个 key 无法同时满足前段 hold 与后段 linear（v1 IR 的插值 key 限制） |
| `PROP_INTERACTION_INCAPABLE` | 道具描述符没有 `interaction_points` / `interaction_types`，不具备交互能力 |
| `ACTOR_INTERACTION_INCAPABLE` | 角色描述符没有 `contact_points[hand:<action>]`，无法解算接触点 |
| `INTERACTION_POINT_MISSING` | 道具没有该交互点 |
| `INTERACTION_UNSUPPORTED` | 交互类型不在道具描述符 `interaction_types` 内（v0.1 只支持 press/pull） |
| `INTERACTION_KIND_MISMATCH` | 事件 `kind` 与交互点声明的 `kind` 不一致 |
| `INTERACTION_POINT_OCCLUDED` | 交互点被标记为遮挡，不能作为主动接触目标 |
| `CONTACT_FACING_CONFLICT` | 角色朝向与“站在交互点相反侧”的要求冲突 |
| `CONTACT_STAND_MISMATCH` | 交互开始时角色脚底 x 不等于解算站位 |
| `CONTACT_UNREACHABLE` | 解算站位越界 / 压住障碍物 / 站在道具实体上 / 肩到接触点距离超过 `rig.arm_length` |
| `CONTACT_SIDE_CONFLICT` | 解算站位落在道具的另一侧 |
| `CONTACT_OUTSIDE_EVENT` | `contact_frame = start + action.contact_frame` 落在事件区间之外 |
| `STATE_PREDICATE_UNSUPPORTED` | `when.state` 谓词为假或无法在编译期求值（v0.1 不做运行时状态机） |
| `SYNC_DUPLICATE` / `SYNC_OVERFLOW` | 同步点 id 重复 / 超过 512 条上限 |

## 4. DirectorPlan + binding（plan_frontend.py）

| code | 含义 |
|---|---|
| `PLAN_INVALID` | plan 缺少必填字段或结构不合法 |
| `BINDING_INVALID` | binding `schema` 不是 `plan-binding/1` |
| `PROSE_UNBOUND` | plan 里存在未被 binding 覆盖的散文对象/执行语义（**不猜自然语言**） |
| `BINDING_UNKNOWN_KEY` | binding 的键在 plan 里不存在 |
| `TRANSITION_UNSUPPORTED` | 声明了非硬切转场（IR 无 transition 字段） |

## 5. 契约层（pipeline.py）

| code | 含义 |
|---|---|
| `CONTRACT_SCHEMA` | 生成的 IR 未通过 `production-ir-1.schema.json` |
| `CONTRACT_SEMANTIC` | 未通过 `sem_production_ir`（帧连续、接触帧、站位、轨道 key、同步点） |
| `CONTRACT_PROJECTION` | 未通过 `check_dsl_projection`（镜头/事件/cue 帧区间与源 DSL 不一致） |
| `CONTRACT_UNAVAILABLE` | 契约校验被跳过（缺 jsonschema）。**此时一律不宣称成功** |

## 6. 警告（写进 IR `provenance.warnings`，code 必须落在契约的 8 值枚举内）

契约枚举共 8 个（另有 `MS_QUANTIZED`、`SEMVER_ALIASED`、`CLIP_RETIMED` 本编译器不产生），实际用到 5 个：

| code | 含义 |
|---|---|
| `PROSE_RESOLVED` | 用封闭别名表把散文式取值落到资产词汇（如 `on→pressed`），或 plan 的执行语义全部来自 binding |
| `WHEN_RESOLVED` | `when.after` 推迟了事件帧位；或（同 code）投影改按解算后视图校验 |
| `SECONDS_QUANTIZED` | `durationSeconds` 量化成整数帧时有余量 |
| `PIXEL_ROUNDED` | 解算出的像素坐标取整有偏差 |
| `PATCH_MERGED` | `kind:"patch"` 已按 base 合并 |
