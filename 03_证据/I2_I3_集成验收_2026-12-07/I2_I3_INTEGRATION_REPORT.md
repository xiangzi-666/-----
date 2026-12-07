# I2 DSL 编译器 → I3 Godot 执行器 端到端集成报告

- 任务范围：仅 I2 → I3 集成；未扩展导演 Agent、n8n、视频服务或发布系统。
- 唯一主测试输入：`E:\AnimationLab\dsl-compiler\examples\300f-press\dsl.json`
- 输入 DSL SHA256：`5c670c7788ff11843367fc6ab759d293e0bf5542efef645c8e71fce109718d2a`
- 最终 IR：`E:\AnimationLab\dsl-compiler\build\out\pilot-press.ir.json`
- 最终 IR SHA256：`e2cc44d92e2ac0f82ace67862412dbb0a4088b64ccd5e24c2250107f61d15c65`
- 验收结论：**通过**。同一份编译器真实生成的 IR 贯穿契约校验、资产检查、两次 Godot 渲染、逐帧比对、独立 verify 与 manifest 校验；无手工 IR、无 IR 适配层。

---

## 1. 原始问题及根因

### 1.1 资产 clip 缺失

- 现象：Godot 启动失败，退出码 3，日志含 `道具实例 button 的资产 prop/button_l@1 缺少 assets[].clip（道具图集登记）`。
- 证据：`E:\AnimationLab\renders\i2-i3-integration-20261207-230310\diagnostics\baseline-godot.log`。
- 根因：`dslcompiler/emit.py` 原先只把 `ref / kind / version / descriptor` 写进 `assets[]`，没有把 `asset-index/1` 中已有的 `sheet_png / sheet_json` 投影成契约允许的 `assets[].clip`。而 `runtime/ir_model.gd:185` 明确规定道具资产必须带 `clip` 才能渲染。
- 修正：发射层从已解析的 `ResolvedAsset.index_row` 读取交付图集路径，只给 `prop` 与 `scene` 写 `clip`；索引缺字段时编译期以 `ASSET_CLIP_MISSING` 拒编，不允许事后手工补 IR。

### 1.2 场景资产绑定

- 现象：编译器只写 `scenes[].backdrop.color = "#151433"`，没有 `asset_ref`，Godot 只画纯色背景。
- 根因：场景描述符 `scene/platform_dusk@1.json` 的 `scene.backdrop` 只有 `color`，真实位图登记在 asset-index/1 与交付目录；发射层没有把 `Show.scene.asset` 解析出的 `scene/platform_dusk@1` 写入 `backdrop.asset_ref`。
- 修正：`emit._scene()` 保留 `color` 作为 fallback，同时写入 `asset_ref: scene.asset.ref`。冻结契约 `production-ir-1.schema.json:229` 允许二者共存；Godot `ir_runtime.gd:147-159` 按 `asset_ref` 找 `assets[].clip` 并加载真实场景位图。

### 1.3 道具状态轨道不一致

- 现象：IR 写 `state.signal`，值为 `idle / pressed`；旧 `sprite_prop.gd` 只识别 `state` 字段或“字段名本身是状态 id”的布尔式写法，因此 `signal` 被忽略，按钮不变。
- 根因：这是**执行器读取面缺口**，不是编译器状态值错误。冻结契约 `validate_contracts.py:417-424` 明确把道具 `signal` 的值校验为 `prop.states[].id`，并强制 `set_state` 与 `state.signal` 通道值一致。
- 修正：`sprite_prop.apply_state()` 增加 `signal → primary_state` 映射，且只在值属于 descriptor 声明的 `state_ids` 时生效；保留 `state` 和布尔式状态字段的原有行为。

### 1.4 诊断中发现的层级缺口

- 第一轮修正 clip/backdrop 后，两次 Godot 渲染仍逐帧一致，但独立 verify 报 41 帧重建差异、接触帧找不到手套像素。
- 根因：编译器把角色和道具都写成 `z_index=0`，Godot 按节点插入顺序让后加入的按钮盖住手；验证器按契约排序让角色在上。旧 I3 正确 IR（如 `ir/pilot-scout-main.json`）实际是角色 `1`、道具 `0`。
- 修正：`emit._actor()` 明确写 `z_index=1`，道具保持 `0`。这是确定性绘制顺序语义，不是为了绕过像素校验。
- 中间产物说明：第一轮编译器产物 SHA256 为 `e764b640713fde3f08b3bd9e69bad55fe3600d93b69a52a13fe6ab8cf66c0e07`，未通过像素验收；补齐层级后重新编译得到最终 `e2cc44d9…`。两份均为编译器产物，中间产物未用于最终验收。

---

## 2. 修改前备份

工程 `E:\AnimationLab` 不是 Git 仓库，修改前已建立完整备份：

- 备份目录：`E:\AnimationLab\backups\i2-i3-integration-pre-20261207-230310`
- 备份清单：`E:\AnimationLab\backups\i2-i3-integration-pre-20261207-230310\BACKUP_MANIFEST.json`
- 文件数：14,727
- 总字节数：788,356,086
- 清单含每个文件的相对路径、字节数与 SHA256，可直接逐文件复核。

冻结契约与描述符均未修改，修改前后哈希一致：

| 文件 | SHA256 | 结果 |
|---|---|---|
| `contracts/production-ir-1.schema.json` | `a7e68ba8fdb0cc551b360317460b7a9b1fb331ee3027a007e575ba20b7c84ec7` | UNCHANGED |
| `contracts/asset-descriptor-1.schema.json` | `594ed31c1241bff0533d32c3894e32b2cddecd514d01a21d10459d8e1a8a32e8` | UNCHANGED |
| `contracts/render-manifest-1.schema.json` | `07193e8cbd1ef6f801a15005f42dfd4c9efffb60361385e6629dc9a07581ffd7` | UNCHANGED |
| `contracts/tools/validate_contracts.py` | `7543973157db96f6e4a4dae50dbaedf08f03c3c49a8f50f902b2b7eab7703e74` | UNCHANGED |
| `assets/descriptors/character/pilot_scout@1.json` | `f61cc894f4a7536857d79cf352fd355b6298d0422db90645dc5243f14ce399b2` | UNCHANGED |
| `assets/descriptors/prop/button_l@1.json` | `14a0c9010fd2fba57de146944741f3e15c4aae807bf337a7298253002ce1404a` | UNCHANGED |
| `assets/descriptors/scene/platform_dusk@1.json` | `151bdf4a98584cb71b03581618a6421007aea873fab65ea14ede5c59cd5caa3f` | UNCHANGED |

旧固定镜头回归工程未修改。

---

## 3. 修改的文件及原因

| 文件 | 备份 SHA256 → 修改后 SHA256 | 原因 |
|---|---|---|
| `dsl-compiler/dslcompiler/emit.py` | `289b662ef15b5dc7bfc9f199a8412358fb4a09008c6ce430b62260599621c9ff` → `15d9975c0df0cdb4734c50105753713cb829fee1cdfd23fa1deeb41d7119c037` | 发射 `assets[].clip`、`backdrop.asset_ref`，并固定角色/道具绘制层级 |
| `dsl-compiler/dslcompiler/asset_index.py` | `df3e1acef64827e6984ed26dd31ad013ec15dbe192ad133d86c53dc1004bbcba` → `39911d75d620f72f1c22b7979a81e09850d8fad3fa975daaa53d264c557a3067` | prop/scene 缺交付图集登记时以 `ASSET_CLIP_MISSING` 拒编，fail-closed |
| `projects/godot-asset-lab/runtime/sprite_prop.gd` | `fc0be8ecfbed52e6f51e5aa06e546e14f74d47bcf53a09a642ab9b4b731d4512` → `7850dd5bb1fc8a443445d301c6ac4095fac09922b94ed55882ef613390052d2d` | 按契约语义把 `state.signal` 映射为道具主状态 |
| `dsl-compiler/docs/ERROR_CODES.md` | `65dd0e99245a42578eacd8adfbb03376a49cde70e720a614e2e1b2edc82659d1` → `85b0e67763403aa1e3801fc583772f85a345c284cb57cec32a61157ca5548b50` | 登记新增错误码 `ASSET_CLIP_MISSING` |

具体改动：

```diff
--- a/dsl-compiler/dslcompiler/emit.py
+++ b/dsl-compiler/dslcompiler/emit.py
@@
-    doc["assets"] = [ ... descriptor only ... ]
+    doc["assets"] = [_asset_use(a) for a in assets]
+
+def _asset_use(asset):
+    ...
+    if asset.kind in ("prop", "scene"):
+        use["clip"] = {
+            "sheet_png": row.get("sheet_png"),
+            "sheet_json": row.get("sheet_json"),
+        }
@@
-        "backdrop": {"color": scene.backdrop},
+        "backdrop": {"color": scene.backdrop, "asset_ref": scene.asset.ref},
@@
-        "z_index": 0,   # actor
+        "z_index": 1,   # actor；角色必须在道具之上
```

```diff
--- a/dsl-compiler/dslcompiler/asset_index.py
+++ b/dsl-compiler/dslcompiler/asset_index.py
@@
+        if expect_kind in ("prop", "scene"):
+            missing = [key for key in ("sheet_png", "sheet_json")
+                       if not isinstance(row.get(key), str) or not row.get(key)]
+            if missing:
+                ec.add("ASSET_CLIP_MISSING", ... )
+                return None
```

```diff
--- a/projects/godot-asset-lab/runtime/sprite_prop.gd
+++ b/projects/godot-asset-lab/runtime/sprite_prop.gd
@@
 	if state_fields.has("state"):
 		next = str(state_fields["state"])
+	elif state_fields.has("signal") and state_ids.has(str(state_fields["signal"])):
+		next = str(state_fields["signal"])
 	else:
 		for sid in state_ids:
 			...
```

---

## 4. 最终数据结构映射

| 层 | 源 / 权威数据 | IR 字段 | Godot 读取点 |
|---|---|---|---|
| 道具位图 | asset-index/1 `prop/button_l@1.sheet_png/json` | `assets[].clip = {sheet_png, sheet_json}` | `asset_loader.gd:sheet_frame_images` → `sprite_prop.gd:setup` |
| 场景位图 | asset-index/1 `scene/platform_dusk@1.sheet_png/json` | `assets[].clip` + `scenes[].backdrop.asset_ref` | `ir_runtime.gd:_build_world` → `stage.gd:setup` → `SceneImage` |
| 角色位图 | descriptor `actions[].clip` | 不写入 `assets[].clip`；保留 descriptor 动作表 | `sprite_actor.gd` 按动作读取 |
| 道具初始状态 | DSL `state.signal: off` + 封闭别名表 | `propInstance.initial_state = "idle"` | `sprite_prop.gd:setup` |
| 道具状态写入 | DSL `set_state.signal: on` + 封闭别名表 | `event.state.fields = [{field:"signal", value:"pressed"}]`；`tracks: state.signal @0=idle, @132=pressed` | `ir_runtime.gd:_apply` → `sprite_prop.gd:apply_state` → `primary_state=pressed` → `state_visuals.json` tint `c2cbe0` + `offset_y=1` |
| 绘制层级 | 发射层确定性规则 | actor `z_index=1`，prop `z_index=0` | Godot `z_index` + verify 重建排序一致 |
| 接触解算 | descriptor `press_stand.contact_frame=8`、`hand:press_stand=[11,-15]` | `interact.contact_frame=132`、`stand_x=115`、`point_world={126,124}` | `ir_runtime.gd:_contact_probe` 与 `verify_frames.py` 双重核对 |

最终 IR 中的关键片段：

```json
{
  "asset": {
    "ref": "prop/button_l@1",
    "clip": {
      "sheet_png": "res://assets/delivered/prop/button_l/v1/button_l_sheet.png",
      "sheet_json": "res://assets/delivered/prop/button_l/v1/button_l_sheet.json"
    }
  },
  "scene_asset": {
    "ref": "scene/platform_dusk@1",
    "clip": {
      "sheet_png": "res://assets/delivered/scene/platform_dusk/v1/platform_dusk_sheet.png",
      "sheet_json": "res://assets/delivered/scene/platform_dusk/v1/platform_dusk_sheet.json"
    }
  },
  "backdrop": {"color": "#151433", "asset_ref": "scene/platform_dusk@1"},
  "actor": {"id": "scout", "z_index": 1, "foot_anchor": {"x": 16, "y": 31}},
  "prop": {"id": "button", "z_index": 0, "initial_state": "idle"},
  "state_track": {
    "subject": "button",
    "channel": "state.signal",
    "keys": [
      {"frame": 0, "value": "idle", "interp": "step"},
      {"frame": 132, "value": "pressed", "interp": "step"}
    ]
  }
}
```

### 适配层声明

- **IR 适配层：不存在。** 最终 IR 直接由 DSL 编译器生成，未做手工构造、未做中间转换，因此不存在“原始 IR / 适配产物 IR”的 SHA256 对。
- 环境适配：本机只有 Windows PowerShell 5.1，而官方 `Invoke-IRRender.ps1` 要求 7.0。渲染时在证据目录生成了两个仅做版本兼容替换的副本，未改正式工具、未改 IR/渲染语义：
  - 记录：`renders/i2-i3-integration-20261207-230310/ps51/ADAPTATION.json`
  - 官方脚本 SHA256：`a7f3910f3b597195acaace545f4b2e58feae449da69fec81c3bdd7321b97bfd3`（HarnessCommon）、`234dc93469fec5bbd42e0305d2f4402b7437e7d57c4b2084ad87c18ad5a8d596`（Invoke-IRRender）
  - 兼容副本 SHA256：`b26a44e8536e63643ce156d57f6026ca058a52ac176aa9dec7e03f9df5966e17`、`ddb0aaa783fcec802b4cf3a72d6b52284ba8c0a87cab04b27436fbc87c3b343b`
  - 变更仅：`#Requires -Version 7.0 → 5.1`；`ProcessStartInfo.ArgumentList.Add` 循环改为 5.1 可用的参数字符串；副本指向副本 HarnessCommon。

---

## 5. 编译与契约校验

执行命令：

```powershell
cd E:\AnimationLab\dsl-compiler
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' -m dslcompiler compile `
  --dsl examples\300f-press\dsl.json `
  --out build\out\pilot-press.ir.json
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' -m dslcompiler validate `
  --ir build\out\pilot-press.ir.json `
  --dsl examples\300f-press\dsl.json
```

结果：

- 编译退出码：`0`
- 独立 validate 退出码：`0`
- 输出：`PASS  production-ir/1 schema+semantic+projection`
- 帧数：300；1 镜头；5 事件；2 轨道；3 同步点
- 接触解算：`press-button @132  stand_x=115  point_world=(126, 124)`
- 警告：两条 `PROSE_RESOLVED`，均为封闭别名表转换（`off→idle`、`on→pressed`），无自然语言猜测

资产引用检查：

```powershell
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' E:\AnimationLab\contracts\tools\check_asset_refs.py `
  --index E:\AnimationLab\dsl-compiler\build\asset-index.i2.json `
  --dsl E:\AnimationLab\dsl-compiler\examples\300f-press\dsl.json `
  --ir E:\AnimationLab\dsl-compiler\build\out\pilot-press.ir.json `
  --scope task --fail-on-nonproduction `
  --json-out E:\AnimationLab\renders\i2-i3-integration-20261207-230310\acceptance\asset_refs_check.json
```

结果：`checked=3 ok=3 failed=0 scope=task`，输出文件 SHA256 `b7b82e4a9564d957d3788d92b68f48f9d6ba0a62bcf11bd1dc7128a680a3ad39`（`acceptance/asset_refs_check.json`）。Godot 日志同时记录 `descriptor_sha_mismatch: []`。

编译器回归测试：`30 / 30 PASS`，报告 `dsl-compiler/build/test-report.json`，SHA256 `93d60b25e23618f6239b434026cd1bb200f8bb531e7fa850b8b04566436f4654`。

---

## 6. 两次 Godot 执行记录

渲染命令：

```powershell
& 'E:\AnimationLab\renders\i2-i3-integration-20261207-230310\ps51\Invoke-IRRender-ps51.ps1' `
  -IrPath 'E:\AnimationLab\dsl-compiler\build\out\pilot-press.ir.json' `
  -RunRoot 'E:\AnimationLab\renders\i2-i3-integration-20261207-230310\acceptance'
```

Godot 实际参数来自同一份 IR 的 `render.engine` 与 `render.spec`：

```text
--path E:\AnimationLab\projects\godot-asset-lab
res://runtime/main_ir.tscn
--write-movie <run>\frames\frame.png
--fixed-fps 30 --disable-vsync --quit-after 300
--log-file <run>\godot.log --position 6000,6000
-- --ir <final IR> --trace <run>\runtime_trace.jsonl
```

| 项 | run-a | run-b |
|---|---|---|
| 退出码 | 0 | 0 |
| 超时 | false | false |
| 耗时 | 2145 ms | 2006 ms |
| 帧数 | 300 | 300 |
| 分辨率 | 320×180 | 320×180 |
| `frames_sha256_root` | `63d521fa0d19f71cbe7e7908536a0a10ebedd06734e5a22251cc2d8030d5a8db` | 同左 |
| Godot 日志 | `acceptance/run-a/godot.log` | `acceptance/run-b/godot.log` |
| verify | `acceptance/run-a/verify.json` | `acceptance/run-b/verify.json` |
| manifest | `acceptance/run-a/render-manifest.json` | `acceptance/run-b/render-manifest.json` |

两次日志均含：

```text
IR_RUNTIME_READY project=pilot-platform-press frames=300 shots=1 scenes=1 actors=1 props=1
IR_RUNTIME_SUMMARY ... "frames_applied":300, "max_foot_error":0.0,
"foot_violations":[], "bound_violations":[], "descriptor_sha_mismatch":[],
"actions_seen":{"idle":true,"press_stand":true,"walk":true},
"states_seen":{"button=idle":true,"button=pressed":true},
"contacts":[{"contact_frame":132,"dist":0.0,"dist_contract":0.0,"hand":[126,124],"point_world":[126,124]}]
```

角色动作与位移（trace 抽样）：

| 帧 | x | y | 朝向 | 动作 | 道具状态 |
|---:|---:|---:|---|---|---|
| 0 | 90 | 139 | right | idle | idle |
| 45 | 90 | 139 | right | walk | idle |
| 105 | 115 | 139 | right | idle | idle |
| 124 | 115 | 139 | right | press_stand | idle |
| 131 | 115 | 139 | right | press_stand | idle |
| 132 | 115 | 139 | right | press_stand | **pressed** |
| 150 | 115 | 139 | left | walk | pressed |
| 210 | 90 | 139 | left | idle | pressed |
| 299 | 90 | 139 | left | idle | pressed |

---

## 7. 两次 SHA256 对比与逐帧验收

`acceptance/compare_report.json`：

```json
{
  "schema": "ir-runtime-compare/1",
  "ir_path": "E:\\AnimationLab\\dsl-compiler\\build\\out\\pilot-press.ir.json",
  "ir_sha256": "e2cc44d92e2ac0f82ace67862412dbb0a4088b64ccd5e24c2250107f61d15c65",
  "total_frames": 300,
  "comparability_errors": [],
  "integrity_errors": [],
  "frame_diffs": [],
  "verdict": "identical",
  "method": "sha256",
  "identical_frames": 300
}
```

- 两次逐帧 SHA256：`300/300` 一致，差异帧 `0`。
- 两次帧序列根哈希一致：`63d521fa…8030d5a8db`。
- 帧 0 示例 SHA256：`2df86af4e4b150332e518f5c31f16494dfafa6b0dea7b270c1f9bbf2fa8b479b`。
- 帧 299 示例 SHA256：`bee85c2376b1b840d81448a1f9be8f240b326e74756f49a612ca8b7e52551fc0`。
- 逐像素重建：`300/300` 无差异，`max_diff_pixels = 0`。
- 空白/纯色帧：`0`；尺寸异常帧：`0`。
- 脚底对齐：最低不透明行 `139`，`ground_y = 139`，误差 `0 px`；trace 最大脚底误差 `0.0`。
- 接触帧：132 帧，接触点世界坐标 `(126,124)`，实测手部中心 `(126.25,124.25)`，误差 `0.354 px ≤ 1 px`。
- 道具状态：132 帧 `idle → pressed`，可见变化 `800 px`，tint `ffffff → c2cbe0`，下沉 `0 → 1 px`。
- 场景位图：keyframe 可见完整黄昏平台位图，非纯色背景；`assets[].clip` 与 `backdrop.asset_ref` 均指向已交付 PNG。

---

## 8. verify.json

独立复核命令（渲染器之外的单独执行）：

```powershell
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' `
  E:\AnimationLab\tools\ir-runtime\verify_frames.py `
  --ir E:\AnimationLab\dsl-compiler\build\out\pilot-press.ir.json `
  --frames E:\AnimationLab\renders\i2-i3-integration-20261207-230310\acceptance\run-b\frames `
  --trace E:\AnimationLab\renders\i2-i3-integration-20261207-230310\acceptance\run-b\runtime_trace.jsonl `
  --out E:\AnimationLab\renders\i2-i3-integration-20261207-230310\acceptance\verify-independent-run-b.json
```

退出码 `0`；输出 `VERIFY PASS`。文件：`renders/i2-i3-integration-20261207-230310/acceptance/verify-independent-run-b.json`，SHA256 `6c9888a4b9491e8520040b05f05895a043564f7d13e659c3a99cc73ed7d94d1e`。完整内容：

```json
{
  "ir": "E:\\AnimationLab\\dsl-compiler\\build\\out\\pilot-press.ir.json",
  "frames_dir": "E:\\AnimationLab\\renders\\i2-i3-integration-20261207-230310\\acceptance\\run-b\\frames",
  "frame_count": 300,
  "expected_count": 300,
  "resolution": [320, 180],
  "checks": {
    "reconstruction": {
      "compared_frames": 300,
      "identical_frames": 300,
      "diff_frame_total": 0,
      "diff_frames_sample": [],
      "worst_frame": null,
      "max_diff_pixels": 0,
      "method": "交付 PNG + descriptor 锚点 + trace 整数几何 + 相机 → 逐像素重建"
    },
    "inventory": {
      "frame_count": 300,
      "bad_size_frames": [],
      "blank_or_flat_frames": [],
      "min_unique_colors": 48,
      "mean_unique_colors": 63.17
    },
    "foot_alignment": {
      "identity_frames": 217,
      "ground_y": 139,
      "samples": [
        {
          "frame": 0,
          "actor": "scout",
          "bottom_opaque_row": 139,
          "expected_row": 139,
          "error_px": 0
        }
      ],
      "max_trace_foot_error": 0.0
    },
    "contact": [
      {
        "event": "press-button",
        "contact_frame": 132,
        "action": "press_stand",
        "pose_key": 3,
        "pose_tick": 8,
        "point_world": [126.0, 124.0],
        "screen": [160.0, 102.0],
        "hand_colors": ["#bd7423", "#f2a03d", "#ffc46b"],
        "hand_pixels_found": 36,
        "measured_hand_stage": [126.25, 124.25],
        "error_px": 0.354,
        "trace_dist": 0.0
      }
    ],
    "prop_state_visual": [
      {
        "event": "button-pressed",
        "prop": "button",
        "frame": 132,
        "state_before": "idle",
        "state_after": "pressed",
        "tint_before": "ffffff",
        "tint_after": "c2cbe0",
        "dy_before": 0,
        "dy_after": 1,
        "changed_pixels_in_prop_box": 800,
        "max_channel_delta": 225,
        "box": [142, 84, 178, 136]
      }
    ],
    "no_draw_rect": {
      "runtime_scripts_with_draw_rect": [],
      "proof": "重建比对全部一致 ⇒ 每一帧的像素都来自交付 PNG"
    }
  },
  "failures": [],
  "verdict": "PASS"
}
```

---

## 9. render-manifest/1

正式文件：

- `renders/i2-i3-integration-20261207-230310/acceptance/run-a/render-manifest.json`
  - SHA256 `001c6399fad562bd254535922993664a441321e9f233bef9c542e50936fae765`
- `renders/i2-i3-integration-20261207-230310/acceptance/run-b/render-manifest.json`
  - SHA256 `8be69a3713ae2cccb16547850f0ae2690615cca87f9eb861c8ff635887df70aa`

两份 manifest 均通过：

```text
MANIFEST_VALIDATE PASS schema_errors=0 semantic_errors=0
```

run-b manifest 除 300 条 `frames.files` 展开项以外的全部字段（完整 160,798 字节文件见上述路径）：

```json
{
  "manifest": "render-manifest/1",
  "manifest_version": 1,
  "project_id": "pilot-platform-press",
  "render_task_id": "pilot-platform-press-S01-e2cc44d92e2a",
  "created_at": "2026-12-07T15:09:31.277Z",
  "ir": {
    "path": "E:\\AnimationLab\\dsl-compiler\\build\\out\\pilot-press.ir.json",
    "sha256": "e2cc44d92e2ac0f82ace67862412dbb0a4088b64ccd5e24c2250107f61d15c65"
  },
  "engine": {
    "name": "godot",
    "version": "4.7.2",
    "binary": "E:\\AnimationLab\\tools\\Godot\\Godot_v4.7.2-stable_win64_console.exe",
    "project_path": "E:\\AnimationLab\\projects\\godot-asset-lab"
  },
  "resolution": {"width": 320, "height": 180},
  "fps": 30,
  "total_frames": 300,
  "frame_range": {"start": 0, "end": 300},
  "frames": {
    "dir": "E:\\AnimationLab\\renders\\i2-i3-integration-20261207-230310\\acceptance\\run-b\\frames",
    "pattern": "frame%08d.png",
    "first_index": 0,
    "count": 300,
    "files": "<完整 300 条 index/name/path/bytes/sha256 记录见文件>"
  },
  "frames_sha256_root": "63d521fa0d19f71cbe7e7908536a0a10ebedd06734e5a22251cc2d8030d5a8db",
  "determinism": {
    "runs": [
      {"run_id": "run-a", "frames_sha256_root": "63d521fa0d19f71cbe7e7908536a0a10ebedd06734e5a22251cc2d8030d5a8db", "rendered_at": "2026-12-07T15:09:14.754Z", "host": "XIANGZI"},
      {"run_id": "run-b", "frames_sha256_root": "63d521fa0d19f71cbe7e7908536a0a10ebedd06734e5a22251cc2d8030d5a8db", "rendered_at": "2026-12-07T15:09:17.426Z", "host": "XIANGZI"}
    ],
    "identical": true,
    "method": "sha256"
  },
  "status": {
    "state": "succeeded",
    "started_at": "2026-12-07T15:09:15.419Z",
    "finished_at": "2026-12-07T15:09:17.426Z",
    "duration_ms": 2006,
    "exit_code": 0
  },
  "outputs": [],
  "quality": {
    "profile": "quality-profile-pixel-animation-v1",
    "report_path": null,
    "verdict": "not_run",
    "checks_run": 0,
    "checks_failed": 0
  },
  "asset_refs": [
    "character/pilot_scout@1",
    "prop/button_l@1",
    "scene/platform_dusk@1"
  ]
}
```

Manifest 记录的 `ir.sha256` 与本次实际输入文件哈希一致：`e2cc44d92e2ac0f82ace67862412dbb0a4088b64ccd5e24c2250107f61d15c65`。

---

## 10. 关键帧截图

生成命令：

```powershell
& 'E:\AnimationLab\.venv-contracts\Scripts\python.exe' `
  E:\AnimationLab\tools\ir-runtime\make_keyframes.py `
  --ir E:\AnimationLab\dsl-compiler\build\out\pilot-press.ir.json `
  --frames E:\AnimationLab\renders\i2-i3-integration-20261207-230310\acceptance\run-a\frames `
  --out E:\AnimationLab\renders\i2-i3-integration-20261207-230310\acceptance\keyframes `
  --frame-list 0,45,105,124,131,132,150,210,299 `
  --contact-frame 132 --contact-window 10
```

九帧拼版（0/45/105/124/131/132/150/210/299）：

![关键帧拼版](renders/i2-i3-integration-20261207-230310/acceptance/keyframes/contact_sheet.png)

接触帧 8× 特写（132）：

![接触帧特写](renders/i2-i3-integration-20261207-230310/acceptance/keyframes/contact_closeup_f132.png)

文件：

- `renders/i2-i3-integration-20261207-230310/acceptance/keyframes/contact_sheet.png` — SHA256 `816b2c08fde8633d2500faacb81def19c932f2398a861deeb857d3c8f62619d1`
- `renders/i2-i3-integration-20261207-230310/acceptance/keyframes/contact_closeup_f132.png` — SHA256 `df90c334a14d353b9b061ead51fb95a62a10bd49fd93ec3cf28bf23ad5b1fc3c`
- 单帧放大图 `key_00000000.png` … `key_00000299.png` 同目录。

---

## 11. 未解决的问题

无阻断验收的问题。非阻断观察：

1. `button_l` 只有一张 16×24 静态位图，`pressed` 表现沿用 I1 既有的确定性 tint + 1px 下沉规则（`runtime/state_visuals.json`），不是新增美术帧；该素材限制在 I1 已登记。
2. 正式 harness 脚本要求 PowerShell 7，本机只有 5.1；本报告使用证据目录中的 5.1 兼容副本，并逐字节记录原有/副本 SHA256 与三处替换。它只解决脚本运行环境，不参与 IR 结构转换。
3. manifest 的 `quality.verdict` 由官方 harness 固定写成 `not_run`；独立 `verify_frames.py` 已实际执行且 PASS，但未反向改写 manifest 的该字段，以免偏离正式 harness 产物。

---

## 12. 是否真正通过同一 IR 端到端验收

**是。**

可追溯链条：

```text
dsl.json (5c670c77…)
  → dslcompiler compile (exit 0)
  → production-ir/1 e2cc44d9… (schema + semantic + projection PASS)
  → check_asset_refs.py (3/3 OK)
  → Godot run-a (exit 0, 300 帧)
  → Godot run-b (exit 0, 300 帧)
  → compare_report.json (300/300 identical)
  → verify_frames.py 独立复核 (PASS, 300/300 像素一致)
  → render-manifest/1 × 2 (schema + semantic PASS, ir.sha256 = e2cc44d9…)
```

- 未使用手工 IR；未把手工 IR “转换”为编译器 IR。
- 未绕过语义校验；`ASSET_CLIP_MISSING` 反而是新增的 fail-closed 校验。
- 未修改冻结契约、资产描述符或旧固定镜头回归工程。
- 两次 Godot 消费的是同一个文件路径、同一个 SHA256 的 IR；manifest 记录的 IR SHA256 与磁盘文件一致。
