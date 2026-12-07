# 最小资产元数据规范 v0（验证用草案）
> 本文件只定义"空间交互所必需"的最小字段，不建设完整资产管理系统。
> 字段命名以本轮的 TEST FIXTURE 实现为准，属于验证产物，不是最终协议。

## 0. 坐标系与单位约定

| 项 | 约定 | 说明 |
|---|---|---|
| 世界坐标 | 像素，原点在画面左上，y 向下 | 与现有工程一致 |
| 地面基准 | 世界 y = 139 | 角色脚底、道具底座都落在该线上 |
| 角色原点 | 脚底锚点 (foot_anchor)，局部 (0,0) | 不能用图片左上角定位 |
| 道具原点 | 底座中心 (base_center)，局部 (0,0) | 交互点用局部偏移表达 |
| 像素比例 | 1 源像素 = 1 世界单位（`pixels_per_unit = 1.0`） | 镜头缩放不改变源像素误差口径 |
| 接触误差 | 以**源像素**计，默认容差 1.0 px | 镜头 zoom=2 时屏幕误差需除以 2 |

## 1. 角色资产（character）

| 字段 | 类型 | 必需 | 本轮用途 |
|---|---|---|---|
| `asset_id` / `version` | string | 是 | 目录寻址与版本校验 |
| `kind` | string | 是 | `character` |
| `test_fixture` | bool | 是（夹具） | 标记非生产资产 |
| `origin` | `{name, local}` | 是 | 明确脚底锚点 |
| `bounds` | `{left, top, right, bottom}` | 是 | 实际像素边界，用于穿模/碰撞判断 |
| `height_px` / `width_px` | number | 是 | 身高/身宽，动作匹配的分母 |
| `pixels_per_unit` / `scale` | number | 是 | 像素比例与缩放规则 |
| `facing` / `facing_supported` | string / array | 是 | 朝向能力 |
| `rig.shoulder` | `[x, y]` | 是 | 手臂枢轴（局部坐标） |
| `rig.arm_length` | number | 是 | 水平最大伸展，决定可达范围 |
| `rig.posture_drop` | map | 是 | 站/蹲等姿态对肩高的修正 |
| `contact_points["hand:<action_id>"]` | `[x, y]` | 是 | **按动作**声明的手部接触点 |
| `actions` / `interaction_actions` | array | 是 | 可执行动作清单 |

关键点：接触点必须绑定到动作，而不是角色上的单一常量。同一角色在站立、下蹲、过顶三种动作下的手部位置不同。

## 2. 动作资产（action）

| 字段 | 类型 | 必需 | 本轮用途 |
|---|---|---|---|
| `action_id` / `version` | string | 是 | 检索与版本 |
| `frames` / `fps` / `duration_s` | number | 是 | 时长与帧率 |
| `contact_frame` | int | 是 | 接触发生在第几帧；缺失即报错 |
| `root_motion` / `in_place` | bool | 是 | 是否移动根节点 |
| `posture` | string | 是 | `stand` / `crouch` |
| `aim_limits` | `[below, above]` | 是 | 相对**本角色臂长**的垂直瞄准范围 |
| `requirements` | map | 是 | `min_arm_length` / `min_height_px` / `postures`，用于能力匹配 |
| `contact_offset` | `[dx, dy]` | 否 | 动作自身接触点偏差（异常测试用） |
| `start_state` / `end_state` | string | 是 | 动作前后状态 |
| `facing_requirement` | map | 是 | 必须面向目标 |

`aim_limits` 用臂长比例而非绝对像素，是让同一动作被不同身高角色复用的关键：短臂角色的可达高度自动变小，不需要按角色名写分支。

## 3. 道具资产（prop）

| 字段 | 类型 | 必需 | 本轮用途 |
|---|---|---|---|
| `asset_id` / `version` / `kind` | string | 是 | 寻址 |
| `origin` / `bounds` / `body` | map | 是 | 原点、像素边界、实体碰撞盒 |
| `interaction_points[]` | array | 是 | **多点**支持：`button_L/button_R/lever_L/lever_R` |
| `interaction_points[].id` | string | 是 | 导演可寻址 |
| `interaction_points[].kind` | string | 是 | `press` / `pull` |
| `interaction_points[].world_offset` | `[x, y]` | 是 | 局部接触坐标 |
| `interaction_points[].facing` | string | 是 | 允许的接近方向 |
| `interaction_points[].state` / `trigger` | string | 是 | 交互状态与触发条件 |
| `interaction_points[].occluded` | bool | 否 | 遮挡标记 |
| `interaction_types` | array | 是 | 道具支持的类型集合 |

## 4. 场景资产（scene）

| 字段 | 类型 | 必需 | 说明 |
|---|---|---|---|
| `ground_y` | number | 是 | 地面基准 |
| `scene_left/right` | number | 是 | 角色可站立的横向边界 |
| `obstacles[]` | `[[x0,y0,x1,y1]]` | 是 | 障碍区域，参与可达性判断 |
| `camera` | map | 是 | 镜头坐标（本轮固定，便于 1:1 像素测量） |

禁止混淆：角色局部坐标（含镜面）、道具局部坐标、场景世界坐标、镜头屏幕坐标。本轮的转换只有"世界 = 局部 + 节点位置"和"屏幕 = 世界（镜头恒等）"两层，且都写进了验证器。

## 5. 本轮没有纳入规范的字段

- 骨骼、IK、蒙皮权重：像素帧动画 + 接触点已经足够，未验证不做扩张。
- 动作混合/过渡曲线：本轮只验证接触帧，不验证过渡手感。
- 资产依赖图与打包：属于后续资产管线，不属于最小验证范围。
