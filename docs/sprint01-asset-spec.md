# sprint-01 资产规范（给资产 AI 的最小契约）

版本：2026-12-10 · 契约：`asset-descriptor/1`（E:\AnimationLab\contracts\asset-descriptor-1.schema.json）

## 1. 画布与输出

| 项 | 值 |
|---|---|
| 逻辑画布 | 320×180（16:9 横屏，锁死） |
| 帧率 | 30fps，整数帧，`[start, end)` 语义 |
| 输出 | 整数倍 nearest 放大，最终 1920×1080（×6） |
| 过滤 | 一律 nearest，禁平滑/禁非整数缩放 |

## 2. 目录与命名（不可变版本）

```
res://assets/<scope>/<category>/<name>/v<n>/
  <name>_sheet.png        # 图集（或单帧整图）
  <name>_sheet.json       # Aseprite 风格：frames[].frame{x,y,w,h} + duration(ms，仅供参考) + meta
```
- `<scope>`：`delivered`（正式）或 `sprint01`（本轮占位）
- `<category>`：`character | prop | scene | action | effect | expression`
- 版本目录 `v1/v2` 不可变，改图=新版本目录

## 3. 角色（character）

- 位图画布：32×32 RGBA（透明通道必须），侧视。
- **锚点 foot_anchor = 脚底中心像素**，必须等于 `origin.local`；节点原点=脚底世界坐标。
- `bounds`：相对锚点的不透明包围盒（逐像素实测，工具 `gen_assets.py` 的 PIL getbbox 流程）。
- `facing`：default right，`mirror:true`（运行时 flip_h 像素精确镜像，不要交付左右两套图）。
- 动作 `actions[]`：每动作独立图集 + `frame_durations_frames`（整数帧总长）；
  动作 id 命名：`idle` / `walk` / `<动词>_<姿态>`（如 `press_stand`）。
- 交互动作需给 `contact_frame`（接触发生的帧序号）和 `contact_points["hand:<action>"]`
  （锚点相对坐标）；参照 `pilot_scout@1`（press_stand：contact 8，hand [11,-15]）。
- 已有可用：`pilot_scout`（idle/walk/press_stand）、`hero_knight`（idle/walk，sprint-01 组装）。
- **缺口（优先交付）**：骑士的“转身/惊讶/接过”反应动作；邮差的“弯腰放置”动作。

## 4. 场景（scene）

- 整幅 320×180 单层位图（贴 z=-90），背景色 `backdrop.color` 兜底。
- 必须在描述符 `scene` 块声明：`ground_y`（默认行走线，当前 139）、`walk_bounds`、
  `obstacles[]`（rect + blocking，与画出的实体逐像素对齐）。
- 纵深表现画进位图透视里；**前景遮挡层单独交付为 prop**（见 §5），不要画进场景位图。
- 缺口：sprint-01 的 `yard_day` / `room_interior` 是程序生成的占位画，**原路径替换即可**，
  但 `ground_y=139`、obstacle rect、`walk_bounds` 需要与新画对齐。

## 5. 道具（prop）

- 透明 RGBA；锚点 `origin.local` = base_center（底座贴地/贴桌面）。
- `prop.states[]`：`{id, tint?}`；状态可视化 = CPU 整数烘焙 tint（可逐像素复现）+ 1px 下沉，
  **没有独立状态帧**——需要明显状态差异时优先设计 tint 差异大的图。
- `prop.interaction_points[]`：`{id, kind, world_offset, state}`，`world_offset` 为相对锚点；
  递接类交互点高度建议 `-15`（对齐 pilot_scout 手部高度）。
- 已有：`button_l`（idle/pressed）、`potion_red`、`letter`（idle/placed，sprint-01 占位）。

## 6. 硬性禁忌

- 不要改变画布尺寸/锚点语义（会连锁改 IR 的 foot_anchor 与场景校验）。
- 不要交付含半透明过渡/抗锯齿边的图（nearest 放大后会脏）。
- 不要在场景位图里画需要角色穿行的前景遮挡物（用前景 prop 实现）。
- 帧动画时长用 `frame_durations_frames` 表达（30fps 整数帧），sheet JSON 毫秒仅作参考。
