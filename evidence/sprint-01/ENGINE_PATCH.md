# sprint-01 引擎补丁说明

## 1. worktree 引擎副本的补丁（已合入本轮渲染）

`engine/godot-asset-lab/runtime/ir_runtime.gd`（相对正本的唯一差异）：

- `_apply()` 角色循环：逐帧求值 IR 轨道通道 `z_index`（step），覆盖实例静态 z_index，
  并把 `z` 写入 runtime_trace.jsonl 的 actor 记录。
- `_apply()` 道具循环：同样支持 `z_index` 轨道，`z` 写入 prop 记录。

理由：production-ir/1 schema 的通道模式本来就允许
`^(motion\.(x|y)|action|facing|z_index|state\.[A-Za-z0-9_]+)$`，但原运行时从未消费
`z_index` —— 多角色遮挡换序与前景遮挡层因此不可表达。补丁 12 行，不改变其他语义，
单镜头旧 IR 行为不变（无 z_index 轨道时保持实例静态值）。

上游化建议：ir-runtime 仓库建补丁分支合入（本轮已在 `external/ir-runtime` 的
`sprint/01-multishot-verify` 分支修了校验器，引擎补丁建议同仓同批上游化）。

## 2. external/ir-runtime（分支 sprint/01-multishot-verify，基线 b008e85）

`verify_frames.py` 多场景/纵深支持：

- `build_stage()` 改为按 trace 帧所属镜头选择场景（原实现硬编码 `ir["scenes"][0]`，
  多镜头 IR 的第二镜头起全部误判）。
- 接触点/道具状态检查改为按事件所属镜头的场景查找实例。
- 脚底误差门槛改为**纵深感知**：motion.y 轨道出现偏离 ground_y 键的主体（纵深表演）
  放行，其余主体仍强制 0；`ground_violations` 单独记录。

## 3. 未动的部分

- 正式运行版本 `E:\AnimationLab\projects\godot-asset-lab`（正本）零改动。
- `E:\AnimationLab\tools\ir-runtime` main 分支零改动（改动全部在 sprint worktree 分支）。
- contracts / dsl-compiler / assets 仓零改动。
