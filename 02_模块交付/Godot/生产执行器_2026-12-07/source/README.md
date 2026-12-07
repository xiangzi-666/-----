# Godot 自动化执行器（director-runtime-spike）

Windows 上的 Godot 4.7.2 执行器：外部程序通过命令行 + 一份临时测试指令 JSON，驱动 Godot
加载工程与场景、摆放对象、播放动画、控制镜头，按指定分辨率与帧率输出 PNG 序列，
并返回日志、帧清单、状态轨迹与退出码。全程不打开编辑器、不需要人工点击。

本工程是独立实验工程，未改动 `E:\AnimationLab\projects` 下任何现有工程，也未触碰素材服务、导演 Agent、n8n。

## 1. 快速开始

```powershell
cd E:\AnimationLab\director-runtime-spike

# 环境自检
python tools\director_runtime.py doctor

# 渲染 60 帧到默认渲染目录
python tools\director_runtime.py run --task tasks\demo_basic.json --trace

# 指定输出目录（必须为空）
python tools\director_runtime.py run --task tasks\demo_basic.json --out E:\AnimationLab\renders\director-runtime-spike\demo

# 指定另一个 Godot 工程（该工程需自带 runtime/ 脚本，否则直接报错）
python tools\director_runtime.py run --project E:\AnimationLab\projects\godot-engine-lab --task tasks\demo_basic.json

# 只盘点场景，不渲染
python tools\director_runtime.py inspect --task tasks\demo_basic.json --out E:\AnimationLab\renders\director-runtime-spike\inspect

# 两次执行做确定性比对
python tools\director_runtime.py verify --a <runA> --b <runB> --key-frames 0,29,59

# PNG 序列合成 MP4（内部调用系统 FFmpeg，不重复实现编码）
python tools\director_runtime.py encode --run <runDir>

# 完整验收（会重写 TEST-REPORT.md）
python tests\acceptance.py
```

底层实际执行的就是一条 Godot 命令，也可以脱离 Python 直接调用：

```powershell
& "E:\AnimationLab\tools\Godot\Godot_v4.7.2-stable_win64_console.exe" `
  --path "E:\AnimationLab\director-runtime-spike" `
  --scene "res://runtime/boot.tscn" `
  --rendering-driver vulkan --resolution 640x360 --position -6000,-6000 `
  --disable-vsync --fixed-fps 30 `
  --log-file "E:\AnimationLab\renders\director-runtime-spike\_manual\godot.log" `
  -- --task "E:\AnimationLab\director-runtime-spike\tasks\demo_basic.json" --out "E:\AnimationLab\renders\director-runtime-spike\_manual"
```

`GODOT_BIN`、`FFMPEG_BIN` 两个环境变量可覆盖可执行文件路径。

## 2. 目录结构

```
director-runtime-spike/
├─ project.godot
├─ runtime/                  # Godot 侧执行器
│  ├─ boot.tscn / boot.gd    #   入口：参数、校验、载场景、逐帧渲染、摘要
│  ├─ task_spec.gd           #   临时指令解析与严格校验
│  ├─ frame_state.gd         #   逐帧状态求值（纯函数式，无累积）
│  ├─ scene_inspector.gd     #   场景盘点 -> JSON
│  ├─ render_writer.gd       #   PNG 写出 + 像素/文件双哈希
│  └─ runtime_log.gd         #   结构化日志 + 进度
├─ fixtures/
│  └─ stage_demo.tscn        # 由脚本生成的测试场景（含 AnimationPlayer）
├─ tools/
│  ├─ director_runtime.py    # 外部执行器 CLI（主入口）
│  └─ make_fixture.gd/.tscn  # 夹具生成器（重跑可重建场景）
├─ tasks/                    # 演示任务 + invalid/ 异常用例
├─ tests/acceptance.py       # 端到端验收脚本
├─ examples/call_executor.py # 外部程序调用示例
├─ probe/                    # 机制探针（验证命令行与抓帧通路）
└─ TEST-REPORT.md            # 真实数据测试报告
```

## 3. 执行链路

```
外部程序 / n8n / 导演 Agent
        │  传 JSON 任务文件
        ▼
tools/director_runtime.py          校验入参、准备输出目录、拼 Godot 命令、超时看护
        │  godot --path ... --scene res://runtime/boot.tscn -- --task ... --out ...
        ▼
runtime/boot.gd                    解析 -> 校验 -> 设视口 -> 载场景 -> 绑定节点
        │                          逐帧：求值 -> force_draw -> 抓视口 -> 写 PNG -> 记哈希
        ▼
frames/*.png + manifest.json + summary.json + runtime.log + state_trace.jsonl
        │
        ▼
执行器复核（帧数、文件存在、大小、分辨率、errors.log）→ executor.json / 退出码
```

## 4. 临时测试指令（本阶段明确不是正式 DSL）

字段故意扁平，一条指令对应一个未来接口。正式导演 DSL 应由导演 Agent 编译成这一层，
运行时只认这层指令，不感知上层语义。

```json
{
  "format": "director.runtime.test-task",
  "version": 1,
  "label": "demo_basic",
  "scene": "res://fixtures/stage_demo.tscn",
  "render": {"width": 640, "height": 360, "fps": 30, "frame_start": 0, "frame_end": 59, "prefix": "frame_"},
  "ops": [
    {"op": "place_object", "node": "Actor", "position": [-2.6, 0.75, 0.4], "rotation_deg": [0, 0, 0]},
    {"op": "animate_object", "node": "Actor", "property": "position",
     "from": [-2.6, 0.75, 0.4], "to": [0.9, 0.75, 0.4],
     "start_frame": 6, "end_frame": 53, "easing": "smoothstep"},
    {"op": "control_camera", "node": "Camera3D", "mode": "look_at",
     "position_from": [0, 2.8, 7.8], "position_to": [0.6, 2.2, 6.2],
     "target_from": [0, 0.85, 0], "target_to": [0.3, 0.9, 0],
     "start_frame": 0, "end_frame": 59, "easing": "smoothstep"},
    {"op": "play_action", "node": "OrbAnim", "animation": "bob", "start_frame": 0, "speed": 1.0, "loop": true},
    {"op": "inspect_scene", "file": "scene_frame0.json", "frame": 0}
  ]
}
```

| op | 关键字段 | 说明 |
| --- | --- | --- |
| `spawn_object` | `name`, `parent?`(默认 `.`), `shape`(box/sphere/capsule), `size?`, `color?`(#hex 或 RGB 0..1), `position?`, `rotation_deg?`, `scale?` | 运行时创建基础体；同名节点冲突直接报错 |
| `place_object` | `node`, `position?`, `rotation_deg?`, `scale?` | 设静态变换；未写的分量保留场景原值 |
| `animate_object` | `node`, `property`(position/rotation_deg/scale), `from`, `to`, `start_frame`, `end_frame`, `easing` | 绝对关键帧，区间外保持端点值 |
| `control_camera` | `mode`(look_at/pose), `position`或`position_from/to`, `target`或`target_from/to`, `rotation_deg`或`rotation_deg_from/to`, `fov`或`fov_from/to` | 每个相机只允许一条，冲突直接报错 |
| `play_action` | `node`(AnimationPlayer), `animation`, `start_frame`, `speed`, `loop`, `offset` | 播放器挂起后按帧 seek，循环时长取模 |
| `inspect_scene` | `file`, `frame` | 在指定帧导出场景快照 JSON，不影响渲染 |

校验是严格的：未知字段、缺字段、类型不对、坐标不是三个数、帧区间倒置、fps 越界、
节点不存在、动画不存在、同一相机多条指令，都会带 `code + path` 报错并返回退出码 4。

## 5. 与未来导演 Agent 的接口对应

| 预留接口 | 当前落地 |
| --- | --- |
| `create_scene` | 任务的 `scene` 字段 + `PackedScene.instantiate()` |
| 场景对象创建 | `{"op":"spawn_object"}`（仅 box/sphere/capsule 基础体） |
| `place_object` | `{"op":"place_object"}` |
| `animate_object` | `{"op":"animate_object"}` |
| `play_action` | `{"op":"play_action"}` |
| `control_camera` | `{"op":"control_camera"}` |
| `render_preview` | 执行器 `run`（render 模式必产出 PNG 序列） |
| `inspect_scene` | 执行器 `inspect`，或任务内 `{"op":"inspect_scene"}` |

导演 Agent 后续只需要生成这份 JSON，调用 `director_runtime.py run`，再读 `summary.json`。

## 6. 退出码

| 码 | 来源 | 含义 |
| ---: | --- | --- |
| 0 | 两侧 | 成功 |
| 2 | 两侧 | 命令行参数错误；输出目录非空且未加 `--force` |
| 3 | 两侧 | 任务文件不存在、JSON 解析失败 |
| 4 | Godot | 任务校验失败、节点/动画绑定失败 |
| 5 | Godot | 运行期失败：场景加载、视口尺寸不符、headless 下请求渲染 |
| 6 | 两侧 | 输出失败：PNG 写入失败、帧缺失、尺寸不符 |
| 7 | CLI | 超时，已强制结束进程树 |
| 8 | CLI | Godot 可执行文件启动失败 |
| 9 | CLI | FFmpeg 合成或 ffprobe 探测失败 |

## 7. 输出产物

| 文件 | 内容 |
| --- | --- |
| `frames/<prefix>00000.png` | PNG 序列，按绝对帧号命名 |
| `manifest.json` | 每帧：序号、文件、字节数、PNG SHA256、RGBA 像素 SHA256 |
| `summary.json` | 任务、渲染参数、帧数、耗时、运行时信息、错误列表 |
| `state_trace.jsonl` | `--trace` 时逐帧输出节点变换、相机、动画时间 |
| `task.used.json` | 归一化后的实际执行指令，便于回溯 |
| `scene.json` | inspect 模式的场景盘点（节点树、AABB、材质、相机、动画） |
| `runtime.log` / `errors.log` | 全量结构化日志 / 仅错误 |
| `godot.log` / `stdout.log` / `stderr.log` | 引擎原始输出 |
| `executor.json` | 执行器复核结果与完整命令行 |

## 8. 确定性是怎么保证的

1. 每帧都从场景初始变换重算，再叠加关键帧，不依赖上一帧，不存在累积误差。
2. 时间基准是绝对帧号 `t = frame / fps`，与真实时钟、物理步长、`_process` 顺序无关。
3. AnimationPlayer 先 `pause()`，再按帧 `seek(t, true)`，动画不自行推进。
4. 关闭 TAA、MSAA、SSAO、SSIL、SDFGI、Glow、雾，使用纯色背景，去掉时间性后处理。
5. 每帧记录节点状态（`state_trace.jsonl`）、像素哈希与 PNG 文件哈希，三层可比对。

实测（见 `TEST-REPORT.md`）：同一输入两次执行，60/60 与 90/90 帧的 RGBA 像素哈希和
PNG 文件字节哈希全部一致，状态轨迹逐行一致。

## 9. Headless 结论（实测，不是推测）

在这台机器 + Godot 4.7.2 上：

- `--headless` 可以执行脚本与场景逻辑，退出码正常。
- 但 headless 没有渲染设备：`DisplayServer.get_name()` 为 `headless`，适配器名为空，
  视口退化为 64×64，`RenderingServer.frame_post_draw` 不会触发，抓帧会一直等下去。
- 因此渲染必须用窗口模式。执行器把窗口移到屏幕外（`--position -6000,-6000`），
  不弹到用户面前，同时保留真实 Vulkan 渲染。
- `--disable-render-loop` 与 `frame_post_draw` 组合会挂起，执行器不使用该参数。
- 执行器在 headless + render 时会立刻返回 `HEADLESS_CANNOT_RENDER`（退出码 5），不会挂死。

## 10. 边界与限制

- 单进程串行渲染；未做多实例并发与显存控制。
- 工程是显式参数（`--project`），但目标工程必须自带 `runtime/` 脚本；跨工程不会自动注入，避免改动别人的工程。
- 单次最多 20000 帧，边长 16..7680，fps 1..240。
- 同机同驱动逐字节可复现；跨 GPU / 驱动版本不保证像素完全一致。
- 相机不支持景深、运动模糊等时间性效果（会破坏确定性），如需请在场景内固定参数。
- `--force` 只允许写入非空目录，不会清理旧帧；换目录更安全。

## 11. 复验

```powershell
python tests\acceptance.py
```

会重跑全部渲染、确定性、异常输入、边界行为与 FFmpeg 合成，并重写 `TEST-REPORT.md`。
