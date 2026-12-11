# sprint-01 横屏像素动画引擎能力验证 — 证据索引

日期：2026-12-10 · 分支：`task/sprint-01-landscape-engine` · 基线：`f02b9807`

## 结论一句话

320×180 横屏 16:9 像素管线**可直接支撑**：多场景切换、多镜头切镜（远/中/特写）、
双角色独立表演、z_index 遮挡与前景遮挡、motion.y 纵深、道具状态事件、双跑确定性。
全部能力均有真实 Godot 渲染 + 逐像素重建验收证据；缺口（手持物品、反应动作、非 cut
转场、其他分辨率）已在 engine-capabilities.json 标注。

## 交付物

| 交付 | 路径 | 验证 |
|---|---|---|
| 正片《最后一封信》450f | `last-letter-film-1080p.mp4`（1920×1080@30，h264） | ffprobe + T5 |
| 室外场景渲染 | 正片 shot-01/02（yard_day）+ 探针（platform_dusk） | verify.json 450/450 |
| 室内场景渲染 | 正片 shot-03（room_interior，f330-450） | 同上 |
| 双角色纵深/道具互动 | 正片 shot-02（递信 contact@240 误差 0.354px） | T8 |
| 遮挡/纵深探针 | `probe-occlusion-depth-1080p.mp4` | T6/T7 |
| 切镜/场景探针 | `probe-shots-scenes-1080p.mp4` | T3/T4 |
| 能力清单 | 主仓 `engine-capabilities.json` | — |
| 资产规范 | 主仓 `docs/sprint01-asset-spec.md` | — |
| 自动化测试 | `tools/sprint01/verify_sprint.py`（21 项，exit 0） | 全 PASS |
| 可复验输入 | `ir/*.json`（外部契约校验 PASS）+ `tools/sprint01/build_ir.py` | T1 |

## 逐片证据

每片目录 `<project_id>/`：
- `run-a/`、`run-b/`：完整 PNG 帧序列（不入 git，保留在磁盘）、`runtime_trace.jsonl`、
  `render-manifest.json`（逐帧 SHA256）、`verify.json`（逐像素重建验收）、`godot.log`
- `compare_report.json`：双跑判定（verdict=identical）
- `ir-render-summary-*.json`：汇总

数字：probe-occlusion-depth 150/150 identical；probe-shots-scenes 240/240；
last-letter-film 450/450。像素重建 identical（fork 版 verify_frames）。

## 引擎与工具改动（最小必要）

1. worktree 引擎副本 `engine/godot-asset-lab/runtime/ir_runtime.gd`：消费 IR `z_index`
   轨道通道（角色+道具）+ trace 记录 z。详见 `ENGINE_PATCH.md`。
2. 外部仓 `ir-runtime` 分支 `sprint/01-multishot-verify`（基线 b008e85）：
   `verify_frames.py` 支持多场景 + 纵深感知脚底规则。正本 main 分支未动。
3. 未动：`E:\AnimationLab\projects\godot-asset-lab` 正本、contracts、dsl-compiler、assets 仓。

## 复验命令

```powershell
# 1) 重生成 IR（确定性）
E:\AnimationLab\.venv-contracts\Scripts\python.exe tools\sprint01\build_ir.py
# 2) 双跑渲染（外部驱动，输出到 evidence/sprint-01/<id>）
pwsh -File E:\AnimationLab\tools\ir-runtime\Invoke-IRRender.ps1 -IrPath ir\last-letter-film.json -SkipVerify
# 3) 像素验收（fork 版，多场景）
E:\AnimationLab\.venv-contracts\Scripts\python.exe external\ir-runtime\verify_frames.py --ir ir\last-letter-film.json --frames evidence\sprint-01\last-letter-film\run-a\frames --trace evidence\sprint-01\last-letter-film\run-a\runtime_trace.jsonl --out evidence\sprint-01\last-letter-film\run-a\verify.json
# 4) 全套自动化测试
E:\AnimationLab\.venv-contracts\Scripts\python.exe tools\sprint01\verify_sprint.py
```

## 已知限制（诚实清单）

- 纵深（motion.y）是轨道级能力：契约语义禁止 move 事件离开地面线；纵深主体 foot_err>0，
  必须使用 sprint 校验分支；无 y 自动排序（遮挡靠 z_index 轨道手工编排）。
- 递信=『放置 + 状态变化 + 面向反应』；无手持/传递系统。
- 等待者反应只有转身（hero_knight 无反应动作资产）。
- headless 渲染崩溃，必须窗口渲染（--position 6000,6000 移出屏幕）。
