# Godot 2D 渲染 — 双跑 SHA256 对比报告

- 生成时间：2026-12-07 22:30:00 +08:00
- 结论：**IDENTICAL（逐帧一致）**
- 运行 A：`i3-regression-final-20261207-222954` / run-a / mode=windowed
- 运行 B：`i3-regression-final-20261207-222954` / run-b / mode=windowed

## 基线

| 项 | 值 |
| --- | --- |
| 画布 | 320 x 180 |
| 帧率 | 30 fps |
| 帧数 | 300 |
| Godot | 4.7.2 |
| 工程 | `E:\AnimationLab\projects\godot-asset-lab` |
| project.godot SHA256 | `e36a3cbfb4faaf393bb76d05f5a4ef17c3dfcf020d573c126dc43704f881e6a9` |
| shot.json SHA256 | `cf9f5b25bd2ab50dae5dad9c1df3eed28b72e4799144fc2339a2ff4ffc728a12` |

## 逐帧结果

| 指标 | 值 |
| --- | --- |
| 期望帧数 | 300 |
| A 帧数 / B 帧数 | 300 / 300 |
| 相同帧 | 300 |
| 差异帧 | 0 |
| 首个差异帧 | — |
| 缺失（A / B） | 0 / 0 |
| 聚合 SHA256 A | `c191387f0313a8d221eb170cbab833b8512f4c447f9d53069196b2d550ca2d0b` |
| 聚合 SHA256 B | `c191387f0313a8d221eb170cbab833b8512f4c447f9d53069196b2d550ca2d0b` |

## 清单完整性

| 运行 | 重算通过 | 总数 | 清单聚合哈希 | 问题数 |
| --- | --- | --- | --- | --- |
| A | 300 | 300 | True | 0 |
| B | 300 | 300 | True | 0 |

## 受保护文件

- run-a protected_files_intact = `True`
- run-b protected_files_intact = `True`

