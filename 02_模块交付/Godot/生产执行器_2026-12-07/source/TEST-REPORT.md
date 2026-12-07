# Godot 自动化执行器 — 测试报告

- 生成时间：2026-12-07 19:11:20
- 工程：`E:\AnimationLab\director-runtime-spike`
- 结论：**45/45 项通过**

## 1. 环境

| 项 | 值 |
| --- | --- |
| Godot | `4.7.2.stable.official.ed1daf0bf` |
| Python | 3.13.16 |
| FFmpeg | ffmpeg version 9.1-full_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers |
| 渲染设备 | NVIDIA GeForce RTX 4060 Laptop GPU |
| 显示/渲染后端 | Windows / Vulkan Forward+ |
| 操作系统 | Windows |

## 2. 渲染用例

| 用例 | 分辨率 | 帧率 | 帧数 | 执行耗时(s) | PNG 总计 | 结果 |
| --- | --- | --- | --- | ---: | ---: | --- |
| det-a | 640x360 | 30 | 60 | 2.477 | 1024004 B | 通过 |
| det-b | 640x360 | 30 | 60 | 2.468 | 1024004 B | 通过 |
| act-a | 480x270 | 30 | 90 | 2.541 | 1122998 B | 通过 |
| act-b | 480x270 | 30 | 90 | 2.571 | 1122998 B | 通过 |
| camera | 960x540 | 24 | 72 | 3.5 | 2327346 B | 通过 |
| hd | 1280x720 | 30 | 90 | 6.363 | 3517381 B | 通过 |
| spawn | 640x360 | 24 | 48 | 2.254 | 1042682 B | 通过 |

## 3. 确定性验收（同一输入执行两次）

| 用例 | 帧数 | 帧数一致 | 像素一致 | PNG 字节一致 | 状态轨迹一致 | 关键帧 |
| --- | ---: | --- | --- | --- | --- | --- |
| demo_basic | 60 | 是 | 是 | 是 | 是（60 行） | 0✓/30✓/59✓ |
| demo_action | 90 | 是 | 是 | 是 | 是（90 行） | 0✓/45✓/89✓ |

判定口径：`pixel_sha256` 为 RGBA8 原始像素的 SHA256，`sha256` 为 PNG 文件字节的 SHA256。两者同时一致，说明不仅画面相同，编码结果也逐字节相同。

## 4. 异常输入

| 用例 | 期望退出码 | 实际退出码 | 期望错误标记 | 命中 |
| --- | ---: | ---: | --- | --- |
| bad_json.json | 3 | 3 | `任务 JSON 解析失败` | 是 |
| missing_field.json | 4 | 4 | `FIELD_MISSING` | 是 |
| unknown_op.json | 4 | 4 | `OP_UNKNOWN` | 是 |
| unknown_field.json | 4 | 4 | `UNKNOWN_FIELD` | 是 |
| node_not_found.json | 4 | 4 | `NODE_NOT_FOUND` | 是 |
| frame_range.json | 4 | 4 | `FRAME_RANGE` | 是 |
| fps_range.json | 4 | 4 | `FIELD_RANGE` | 是 |
| scene_missing.json | 4 | 4 | `SCENE_NOT_FOUND` | 是 |
| animation_missing.json | 4 | 4 | `ANIMATION_NOT_FOUND` | 是 |
| camera_conflict.json | 4 | 4 | `CAMERA_CONFLICT` | 是 |
| bad_vector.json | 4 | 4 | `VEC3` | 是 |
| no_render.json | 4 | 4 | `RENDER_MISSING` | 是 |
| spawn_duplicate.json | 4 | 4 | `SPAWN_FAILED` | 是 |

## 5. 边界行为

| 场景 | 结果 | 说明 |
| --- | --- | --- |
| 片段时间窗 100..129 | PASS | 帧数 30，首帧 index=100，文件 frames/part_00100.png |
| 非空输出目录拒绝覆盖 | PASS | exit=2 |
| headless 渲染被明确拒绝（不挂死） | PASS | exit=5，守卫命中=True |
| 超时终止 | PASS | exit=7 |

## 6. FFmpeg 合成

| 项 | 值 |
| --- | --- |
| 输入 | 60 张 PNG（det-a） |
| 输出 | `E:\AnimationLab\renders\director-runtime-spike\acceptance\det-a\preview.mp4` |
| 编码 | h264 / yuv420p |
| 分辨率 | 640x360 |
| 帧数 | 60 |
| 帧率 | 30/1 |
| 文件大小 | 57768 B |

## 7. 全部检查项

| # | 检查 | 结果 | 说明 |
| ---: | --- | --- | --- |
| 1 | 渲染 det-a | PASS | exit=0 frames=60 [640, 360] 用时 2.578s |
| 2 | 渲染 det-b | PASS | exit=0 frames=60 [640, 360] 用时 2.586s |
| 3 | 渲染 act-a | PASS | exit=0 frames=90 [480, 270] 用时 2.648s |
| 4 | 渲染 act-b | PASS | exit=0 frames=90 [480, 270] 用时 2.672s |
| 5 | 渲染 camera | PASS | exit=0 frames=72 [960, 540] 用时 3.596s |
| 6 | 渲染 hd | PASS | exit=0 frames=90 [1280, 720] 用时 6.458s |
| 7 | 渲染 spawn | PASS | exit=0 frames=48 [640, 360] 用时 2.355s |
| 8 | 场景快照两次一致 | PASS | scene.json 文本完全相同 |
| 9 | inspect 退出码 | PASS | 两次 inspect 均返回 0 |
| 10 | 输出完整 det-a | PASS | 60/60 帧，1024004 字节，缺 0 |
| 11 | 输出完整 det-b | PASS | 60/60 帧，1024004 字节，缺 0 |
| 12 | 输出完整 act-a | PASS | 90/90 帧，1122998 字节，缺 0 |
| 13 | 输出完整 act-b | PASS | 90/90 帧，1122998 字节，缺 0 |
| 14 | 输出完整 camera | PASS | 72/72 帧，2327346 字节，缺 0 |
| 15 | 输出完整 hd | PASS | 90/90 帧，3517381 字节，缺 0 |
| 16 | 输出完整 spawn | PASS | 48/48 帧，1042682 字节，缺 0 |
| 17 | spawn_object 进入场景 | PASS | 节点数 13，含 Crate/Ball |
| 18 | 帧数一致 demo_basic | PASS | 60 帧 |
| 19 | 像素一致 demo_basic | PASS | 全部帧 pixel_sha256 相同 |
| 20 | PNG 字节一致 demo_basic | PASS | 全部帧 SHA256 相同 |
| 21 | 状态轨迹一致 demo_basic | PASS | 比对 60 行 |
| 22 | 关键帧一致 demo_basic | PASS | 0:一致, 30:一致, 59:一致 |
| 23 | 帧数一致 demo_action | PASS | 90 帧 |
| 24 | 像素一致 demo_action | PASS | 全部帧 pixel_sha256 相同 |
| 25 | PNG 字节一致 demo_action | PASS | 全部帧 SHA256 相同 |
| 26 | 状态轨迹一致 demo_action | PASS | 比对 90 行 |
| 27 | 关键帧一致 demo_action | PASS | 0:一致, 45:一致, 89:一致 |
| 28 | 异常 bad_json.json | PASS | exit=3(期望 3) |
| 29 | 异常 missing_field.json | PASS | exit=4(期望 4)；FIELD_MISSING@$.render.fps |
| 30 | 异常 unknown_op.json | PASS | exit=4(期望 4)；OP_UNKNOWN@$.ops[0].op |
| 31 | 异常 unknown_field.json | PASS | exit=4(期望 4)；UNKNOWN_FIELD@$.ops[0]；PLACE_EMPTY@$.ops[0] |
| 32 | 异常 node_not_found.json | PASS | exit=4(期望 4)；NODE_NOT_FOUND@ActorX |
| 33 | 异常 frame_range.json | PASS | exit=4(期望 4)；FRAME_RANGE@$.render.frame_end |
| 34 | 异常 fps_range.json | PASS | exit=4(期望 4)；FIELD_RANGE@$.render.fps |
| 35 | 异常 scene_missing.json | PASS | exit=4(期望 4)；SCENE_NOT_FOUND@$.scene |
| 36 | 异常 animation_missing.json | PASS | exit=4(期望 4)；ANIMATION_NOT_FOUND@OrbAnim |
| 37 | 异常 camera_conflict.json | PASS | exit=4(期望 4)；CAMERA_CONFLICT@$.ops |
| 38 | 异常 bad_vector.json | PASS | exit=4(期望 4)；VEC3@$.ops[0].position |
| 39 | 异常 no_render.json | PASS | exit=4(期望 4)；RENDER_MISSING@$.render |
| 40 | 异常 spawn_duplicate.json | PASS | exit=4(期望 4)；SPAWN_FAILED@Actor |
| 41 | 片段时间窗 100..129 | PASS | 帧数 30，首帧 index=100，文件 frames/part_00100.png |
| 42 | 非空输出目录拒绝覆盖 | PASS | exit=2 |
| 43 | headless 渲染被明确拒绝（不挂死） | PASS | exit=5，守卫命中=True |
| 44 | 超时终止 | PASS | exit=7 |
| 45 | PNG 序列合成 MP4 | PASS | codec=h264 640x360 帧=60 rate=30/1 |

## 8. 已知限制

- Headless 模式没有渲染设备：视口退化为 64x64 dummy，`frame_post_draw` 不会触发，无法产出 PNG。执行器在 headless + render 时会立即返回 `HEADLESS_CANNOT_RENDER`，不会挂死。
- `--disable-render-loop` 与 `frame_post_draw` 组合会挂起，本执行器不使用该参数。
- 渲染使用真实 GPU（Vulkan Forward+），窗口被移到屏幕外；同机同驱动下逐字节可复现，跨 GPU/驱动不保证像素完全一致。
- 单进程串行渲染；未做多实例并发与显存占用控制。

