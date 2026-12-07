# Godot 像素动画生产系统：资产兼容性与交互系统全量验证报告

- 测试执行时间：2026-12-06（22:46 起，全部为本次现场重跑，未引用历史结论充当实测）
- 证据根目录：`E:\AnimationLab\renders\godot-asset-lab\validation-20261206-contact-compat\`（2620 个文件）
- 历史产物目录 `validation-20261206-swap\` 全程只读，未修改、未覆盖
- Godot：4.7.2.stable.official.ed1daf0bf，gl_compatibility，视口 320×180，`--write-movie` 逐帧 PNG
- 工具链：Python 3.13.18（环境无 PIL / 无 numpy，像素读写使用自写 `png_io.py`，zlib 解码 + 滤波还原）；FFmpeg/ffprobe 9.1

---

## 0. 结论速览

| 项目 | 结论 | 关键证据 |
|---|---|---|
| 原有资产替换回归 A–E | **PASS** | 5 组各 300 帧全部现场重渲染并逐帧比对 |
| 资产元数据规范（最小集） | **PASS** | `spec/asset-metadata-v0.md`，字段经 108 例×20 异常实证可用 |
| 108 组异构资产组合 | **PASS**（92 PASS / 16 合理 FAIL / 0 BLOCKED） | `compatibility/matrix-108.csv` |
| 接触点像素对齐 | **PASS**（单点，误差 0.000 px） | `pixel-checks/pixel-contact-check.json` |
| 接触点运动轨迹 | **NOT TESTED** | 只测了接触帧单帧，未逐帧测量手部路径 |
| 异常与边界（20 项） | **PASS**（20/20 与预期一致） | `lab/anomalies/result.json` |
| 多角色复杂交互（6 场景） | **PASS** | `interaction/`、`lab/scenarios/result.json` |
| 确定性 | **PASS**（108/108 PNG 字节一致；300/300 帧一致） | `verification.json → determinism` |
| 当前 Godot 工程本身是否已具备该能力 | **FAIL**（接触点 / 可达性 / 能力匹配 / 版本校验 / 事件时序全部不存在） | `verification.json → defects D-01..D-09`、`F-01..F-02` |
| 位图（sprite sheet）资产管线 | **NOT TESTED** | 现工程与夹具均为程序化绘制，无贴图资产 |

一句话结论：**交互解析层的设计被验证成立，但它是在 TEST FIXTURE 上验证的；原工程只是"能渲染"，并不具备本次验证的任何交互能力。**

---

## 1. 工程现状及目录结构

### 1.1 审计结论（只读，未改动任何原文件）

| 项 | 实际情况 |
|---|---|
| Godot 版本 | 4.7.2.stable.official.ed1daf0bf，gl_compatibility |
| 视口 / 输出 | 320×180，`--write-movie` 输出 PNG 序列，30 fps |
| 场景组织 | 单场景 + `timeline.gd` 统一驱动；无 AnimationPlayer、无 SpriteFrames、无 AnimatedSprite2D |
| 角色资产 | `.tscn` + `.gd`（`ranger.gd extends actor.gd`），**用 `draw_rect` 程序化绘制**，不是精灵图 |
| 道具资产 | `.tscn` + `.gd`（`terminal.gd extends beacon.gd`），同样是程序化绘制 |
| 动画资产 | 两个 JSON（steady / spring），仅含 `holdFrames` 与 `keys{stride,lift}` |
| catalog | `assets/catalog.json` 以 `"<id>@<version>"` 为键映射到路径；**版本只存在于键字符串里，资产内部没有 asset_id / version** |
| shot.json | 有资产选择，**没有像素坐标，也没有交互意图字段** |
| 空间关系 | 几乎全部硬编码在 `timeline.gd`：起点 x=72、停点 282（由 `prop.stand_offset_x = -22` 推出）、离场 377；行走段 45/202/261；交互帧 132；信号帧 150；镜头 160/178/295/118、zoom 2、clamp 178/334/397、跟随偏移 +70/+52 |
| 唯一资产化的空间参数 | `prop.stand_offset_x`（一个标量） |
| 接触点概念 | **不存在**（角色、道具、动作三处都没有） |
| 动作能力声明 | **不存在**（无帧率、无时长、无接触帧、无姿态、无适用条件） |
| 交互可执行性判定 | **不存在** |

结论：原工程是"资产化渲染"，不是"资产化交互"。所谓"资产替换"实际是替换 `.tscn + .gd`，新增一个角色/道具要新增脚本。

### 1.2 本次新增（全部独立目录，未触碰原工程）

```
E:\AnimationLab\
├─ projects\
│  ├─ godot-engine-lab\          重构前原工程        （只读，用于回归 A 的 original-baseline）
│  ├─ godot-asset-lab\           资产化工程          （只读，回归 B–E）
│  └─ godot-contact-lab\         ★ TEST FIXTURE 夹具工程（新增）
│     ├─ data\                   9 角色 / 6 道具 / 4 动作 / 108 用例 / 场景
│     ├─ lab\                    lab.gd、resolver.gd、actor_fixture.gd、prop_fixture.gd、world_fixture.gd
│     └─ tools\                  gen_fixture_data.py、oracle.py、judge_matrix.py、visualize.py、png_io.py 等 11 个
└─ renders\godot-asset-lab\
   ├─ validation-20261206-swap\        上一轮历史产物（只读）
   └─ validation-20261206-contact-compat\   ★ 本轮证据
```

夹具工程内所有资产、脚本、产物均带 `test_fixture` 标记，命名前缀 `fx_`，不冒充正式生产资产。

### 1.3 证据目录

```
validation-20261206-contact-compat\
├─ report.md                       本报告
├─ verification.json               机器可读总账（108 例 + 20 异常 + 6 场景 + 回归 + 缺陷 + 结论）
├─ spec\asset-metadata-v0.md       最小资产元数据规范
├─ regression\                     original-baseline / baseline / character-swap / action-swap /
│                                  prop-swap / combined / combined-repeat（各 300 PNG + godot.log）
│                                  + 5 份 compare-*.json 逐帧明细
├─ compatibility\                  matrix-108.csv、reachability-results.json、contact-errors.json、failure-cases.json
├─ interaction\                    single-actor\、multi-actor\、retry\（场景证据帧与场景记录）
├─ visualizations\                 contact-point-overlays\（6）、actor-prop-comparisons\（2）、failed-cases\（矩阵拼版 + 3 异常帧）
├─ renders\                        representative-cases\（3 段）、repeated-renders\（2 段 10s 成片）
├─ frames-matrix\                  108 张矩阵接触帧
├─ pixel-checks\                   pixel-contact-check.json
├─ logs\                           execution.log、errors.log、performance.log
└─ lab\                            run1\、run2\、anomalies\、scenarios\、clips\、propcheck\（原始结果 + 帧 + godot.log）
```

---

## 2. 原有资产替换回归（A–E，全部本次重渲染）

比对方法：ffmpeg 解码为 rgb24 → Python 逐像素比较，记录每帧 md5、差异像素数、最大通道差、差异包围盒（`compare_frames.py`）。**不是文件大小比较，也不是人眼目测。**

| 测试 | 对比对象 | 帧数 | 结果 | 结论 |
|---|---|---|---|---|
| A 资产迁移一致性 | 重构前 `godot-engine-lab` vs 资产化 `godot-asset-lab` 基准 | 300 | **300/300 完全一致** | PASS |
| B 单换角色 | baseline vs ranger 替换 courier | 300 | 300 帧全部有差异，但 **8/8 状态采样（actorX/pose/shot/cameraX/zoom/beaconOn）完全一致**，差异包围盒 x∈[42,171]，**从未越过 171**（道具位于 294..316） | PASS |
| C 单换动作 | baseline vs spring 弹跳步 | 300 | **146 帧变化 / 154 帧一致，首帧 45、末帧 260** | PASS |
| D 单换道具 | baseline vs terminal 替换 beacon | 300 | 300 帧有差异，差异始终跟随道具投影位置（包围盒右沿到 316），状态采样一致 | PASS |
| E 三项组合 | combined vs combined-repeat（两次独立渲染） | 300 | **300/300 完全一致** | PASS |

关于 C 的复核：变化区间恰好是两段行走（45–131、202–260），与上一轮报告的 146 帧变化 / 154 帧一致**完全吻合**，本次独立复现成立，不是沿引历史数字。

关于 B / D 的口径说明（避免"视觉相似冒充逐帧一致"）：角色/道具被重绘，逐帧必然不同，因此这里不能宣称逐帧一致；能够宣称并被验证的是——**角色重绘没有移动道具像素、没有改变停点、没有改变镜头与触发帧**，差异包围盒与状态采样共同支持这一点。

### 2.1 回归顺带测出的原工程交互缺陷

用 `pixel_probe.py` 在近景段测量手部与道具轮廓的最小间距：

- 手与道具**最小间距 1 屏幕像素（zoom 2 ⇒ 0.5 源像素），从头到尾从未真正重合**；
- 手在第 144 帧已经贴到道具，第 159 帧才达到最大伸展，而信号在第 150 帧触发；
- 触发帧与任何"接触"度量之间**没有任何定义关系**，且工程里不存在"接触帧"这个数据。

也就是说：上一轮"交互有效"只是"时序看起来合理"，不是"接触点对齐"。这直接构成本轮要解决的问题，也说明原工程的交互成功判定不可验证。

---

## 3. 资产元数据检查结果

### 3.1 现有资产：几乎全缺

| 属性 | courier | ranger | beacon | terminal | steady/spring | shot.json |
|---|---|---|---|---|---|---|
| asset_id | 无 | 无 | 无 | 无 | 无 | — |
| version | 无 | 无 | 无 | 无 | 无 | — |
| 原点 / 脚底锚点 | 无 | 无 | 无 | 无 | — | — |
| 实际边界 / 宽高 | 无 | 无 | 无 | 无 | — | — |
| 朝向 | 无 | 无 | — | — | — | — |
| 接触点 | 无 | 无 | 无 | 无 | 无 | — |
| 动作清单 | 无 | 无 | — | — | 无 | — |
| 接触帧 | — | — | — | — | 无 | — |
| 帧数 / 帧率 / 时长 | — | — | — | — | 无 | — |
| 站立偏移 | — | — | 有（1 个标量） | 有（1 个标量） | — | — |
| 交互意图 | — | — | — | — | — | 无 |

### 3.2 最小规范（`spec/asset-metadata-v0.md`）

只在夹具里落地了"够用即止"的字段，没有建资产管理系统。

- **坐标系**：世界坐标（场景）为唯一真源；角色以**脚底中心**为原点 `origin: [0,0]` 且 `origin = 地面 y`；道具以**落地中心**为原点；镜头与世界的关系由引擎变换承担，资产不携带屏幕坐标。地面基准 `y=139`，场景可视边界 `8..312`。
- **角色**：`asset_id / version / kind / origin / bounds / height_px / width_px / facing / rig{shoulder:[x,y], arm_length, posture_drop{}} / contact_points{<action_id>: [x,y]} / actions[]`。
- **动作**：`action_id / version / frames / fps / duration / root_motion(bool) / posture / facing_required / aim_limits[lo,hi] / requirements{min_height_px, min_arm_length} / contact_frame / contact_offset[dx,dy] / start_state / end_state / interaction_kinds[]`。
- **道具**：`asset_id / version / origin / bounds / body{left,right,top,bottom} / interaction_points[]{id, world_offset[x,y], kind, facing, occluded, state, trigger} / state`。**一个道具可以有多个交互点**，夹具里每个道具有 4 个（button_L / button_R / lever_L / lever_R），不假设"单一中心点"。
- **场景**：`ground_y / bounds{left,right} / obstacles[]{rect, blocks}`，其余空间关系由解析层计算，不写进场景。

关键设计选择：动作的 `aim_limits` 用**臂长比例**（例如 `[0.35,0.95]`"表示目标高度落在肩高 +0.35L 到 +0.95L 之间"）而不是绝对像素。这是同一动作能跨身高复用的根本原因；绝对像素的写法必然退化成"每个角色一套动作"。

---

## 4. 108 种异构资产组合测试结果

### 4.1 测试维度（实际数值，非示意）

| 维度 | 取值 |
|---|---|
| 角色 | A1 矮/短(22/12)、A2 矮/标准(22/18)、A3 矮/长(22/25)、A4 标准/短(28/12)、A5 标准/标准(28/18)、A6 标准/长(28/25)、A7 高/短(36/12)、A8 高/标准(36/18)、A9 高/长(36/25)（身高 px / 臂长 px） |
| 肩高 | 12 / 15 / 20（按身高档），`shoulder.x = 2`，下蹲姿态额外下沉 6 |
| 道具 | P1 低近、P2 低远、P3 标准近、P4 标准远、P5 高近、P6 高远 |
| 按钮高度 | 低 13 / 标准 21 / 高 30（相对地面 y=139 的像素高度） |
| 水平位置 | near `world_offset.x = -26`、far `-8`（道具世界 x=220） |
| 方向 | left / right，各 54 例 |
| 容差 | 1.0 源像素 |

### 4.2 汇总

| 指标 | 数值 |
|---|---|
| 组合总数 | 108 |
| PASS | **92** |
| FAIL（合理不可达） | **16** |
| BLOCKED | 0 |
| 失败原因 | `ARM_TOO_SHORT_FOR_HEIGHT` 12、`BODY_COLLISION` 4 |
| 方向覆盖 | left 54 / right 54 |
| 选中动作分布 | press_stand 84、press_crouch 8、无（不可达）16 |
| 解析器接触误差最大值 | **0.000 px** |
| 渲染像素接触误差最大值 | **0.000 px**（容差 1 px） |
| 与独立 Python oracle 分歧 | **0 处** |

### 4.3 失败明细（16 例，全部为几何上确实不可达，不是实现缺陷）

| 用例 | 角色 | 道具 | 原因 |
|---|---|---|---|
| M-A1-P4-L/R | A1 矮/短 | P4 标准高度·远 | BODY_COLLISION（22 px 身高 + 12 px 臂，够到按钮必须把身体塞进道具实体） |
| M-A1-P5-L/R、M-A1-P6-L/R | A1 矮/短 | P5/P6 高 30 | ARM_TOO_SHORT_FOR_HEIGHT |
| M-A2-P5-L/R、M-A2-P6-L/R | A2 矮/标准 | P5/P6 高 30 | ARM_TOO_SHORT_FOR_HEIGHT |
| M-A4-P5-L/R、M-A4-P6-L/R | A4 标准/短 | P5/P6 高 30 | ARM_TOO_SHORT_FOR_HEIGHT |
| M-A7-P6-L/R | A7 高/短 | P6 高·远 | BODY_COLLISION（高个子短臂够高按钮，需要侵入道具实体） |

这些都是"机器人不可达"，属于正确结果；系统没有通过强制移动、拉伸角色或播放错误动画来伪造成功。

### 4.4 需要说明的两点局限

1. **press_overhead（过顶按压）没有出现在 108 矩阵里**。它的可达带是 0.85L–1.00L，而在当前 6 个道具高度（13/21/30）与 9 个角色的组合中，该带总是先被 `press_stand`（0.35–0.95）命中，只有"目标高度恰好等于臂展上限"才会落到过顶动作。这一点由 **AN-20** 单独验证（A7 + 32 px 高按钮 → 选中 press_overhead、PASS），机制成立，但矩阵内的覆盖面不足，报告不掩饰。
2. **`reach_touch`（伸手交互）在矩阵内 0 次被选中**。它的适用带 0.15–0.92 被 `press_stand` 覆盖，只在"目标明显低于肩"时才可能胜出，而低按钮已经被 `press_crouch` 优先接管。这是动作优先级设计的后果，说明"4 个动作"的粒度对 6 个按钮高度略粗，也说明动作库需要按"低/标准/高/过顶"重新划分带位，否则会出现"动作存在但永远选不中"的僵尸动作。

---

## 5. 接触点与动作匹配结果

### 5.1 解析算法（实际实现，不是描述）

```
hb     = 道具世界 y - 交互点 y                       // 目标相对地面的高度
dy     = hb - (肩高 - 姿态下沉)                       // 相对肩的垂直差
|dy| > L → ARM_TOO_SHORT_FOR_HEIGHT
hx     = floor(sqrt(L² - dy²))                       // 该高度上手臂的可用水平投影
stand_x= target_x - sign*(shoulder_x + hx)           // 反解站位
判 BODY_COLLISION → SCENE_BOUND(8..312) → BLOCKED_BY_OBSTACLE
按动作 contact_offset 算接触误差，> tolerance(1.0) → CONTACT_MISMATCH
```

动作选择是**能力匹配**：动作带位（`aim_limits`，以臂长比例表达）+ `requirements`（`min_height_px`、`min_arm_length`）+ 交互类型 + 姿态，全部来自数据；代码里没有任何 `if actor == "A7"` 这类分支。证据是 108 例中出现了 8 个不同站位、2 种动作（`press_crouch` 被 A7/A8 在低按钮上选中），以及 SC-F 中同一导演意图跨 9 个角色解析出 **8 个不同站位、同一动作**。

### 5.2 像素级对齐验证

方法：在每个 PASS 用例的接触帧读取渲染 PNG，定位"只有手部才用"的颜色 `#ffd9a0`(255,217,160)（全图仅手部使用，3×3 方块），求质心，与该例元数据接触点比较。

- 92 个 PASS 用例：手部色块**每次恰好 9 像素**，质心与目标点误差**全部 0.000 px**；
- 无一个用例误差落在 0.5–1.0 px 的"擦边"区间，说明对齐是几何求解出来的，不是碰巧；
- 与独立实现的 Python oracle 交叉验证：**0 处分歧**（两套代码从同一份书面规范独立写出，任一处写错都会暴露）。

### 5.3 触发时序

夹具里事件触发点在接触帧（`EV-01`：触发帧 == 接触帧 → PASS）。提前 6 帧 → `EVENT_EARLY`，延后 8 帧 → `EVENT_LATE`，中途打断 → `ACTION_INTERRUPTED`，播完未触发 → `ANIMATION_FINISHED_NO_CONTACT`，朝向错 → `FACING_MISMATCH`。这意味着**"动画播放完成"不再等于"交互成功"**，这与原工程的行为正好相反（原工程看信号帧，不看接触）。

### 5.4 未测项（必须标注）

- **接触点轨迹**：只测了接触帧那一帧的手部位置，没有逐帧测量整段伸手过程中手部路径是否单调逼近目标、是否穿模。归为 NOT TESTED。
- **多段动作的接触点插值**：夹具动作都是单接触帧，没有"按住并保持""连续两次接触"的动作。
- **骨骼 / IK**：按任务纪律未引入，也未测试。

---

## 6. 不可达场景及异常处理结果

20 项异常，全部有明确状态与原因，**20/20 与预期一致**（`lab/anomalies/result.json`）。

| 用例 | 场景 | 实际结果 | 预期一致 |
|---|---|---|---|
| AN-01 | 按钮高于可达高度 | FAIL / ARM_TOO_SHORT_FOR_HEIGHT | ✅ |
| AN-02 | 远位按钮要求站位侵入道具 | FAIL / BODY_COLLISION | ✅ |
| AN-03 | 站位超出场景左边界 | FAIL / SCENE_BOUND | ✅ |
| AN-04 | 接触通道被障碍物遮挡 | FAIL / BLOCKED_BY_OBSTACLE | ✅ |
| AN-05 | 角色缺该动作接触点 | FAIL / MISSING_ACTOR_CONTACT_POINT | ✅ |
| AN-06 | 道具交互点不存在 | FAIL / MISSING_PROP_INTERACTION_POINT | ✅ |
| AN-07 | 动作未声明接触帧 | FAIL / ACTION_MISSING_CONTACT_FRAME | ✅ |
| AN-08 | 动作能力要求与角色不符 | FAIL / ACTION_INCOMPATIBLE | ✅ |
| AN-09 | 交互点不支持该交互类型 | FAIL / INTERACTION_TYPE_UNSUPPORTED | ✅ |
| AN-10 | 从错误一侧接近 | FAIL / DIRECTION_NOT_SUPPORTED | ✅ |
| AN-11 | 交互点被遮挡 | FAIL / OCCLUDED | ✅ |
| AN-12 | 交互点被占用 | FAIL / CONFLICT_OCCUPIED | ✅ |
| AN-13 | 接触点偏移 2.0 px | FAIL / CONTACT_MISMATCH | ✅ |
| AN-14 | 接触点偏移恰 1.0 px | **PASS**（容差边界） | ✅ |
| AN-15 | 接触点偏移 1.5 px | FAIL / CONTACT_MISMATCH | ✅ |
| AN-16 | 资产版本不存在 | FAIL / VERSION_NOT_FOUND | ✅ |
| AN-17 | 资产加载失败 | FAIL / ASSET_LOAD_FAILED | ✅ |
| AN-18 | 站位与道具实体**恰好相切** | **PASS**（边界值） | ✅ |
| AN-19 | 道具实体再深 1 px | FAIL / BODY_COLLISION | ✅ |
| AN-20 | 过顶动作被能力匹配选中 | **PASS**（选中 press_overhead） | ✅ |

边界稳定性说明：AN-14（1.0 px → PASS）与 AN-15（1.5 px → FAIL）成对存在，AN-18（相切 → PASS）与 AN-19（深 1 px → COLLISION）成对存在，说明判定在阈值两侧都稳定，不是"卡在某个方向的偏置"。

失败原因有明确优先级（BODY_COLLISION 1 < SCENE_BOUND 2 < ARM_TOO_SHORT 3 < 缺失资产数据 4 < BLOCKED_BY_OBSTACLE 5），避免"多重错误时报错原因随机"。这条优先级不是拍脑袋定的：早期实现里优先级错乱，导致 A7×P6 误报 MISSING_ACTOR_CONTACT_POINT，是实测发现的。

---

## 7. 多角色交互结果

6 个场景全部 PASS（`lab/scenarios/result.json`，证据帧在 `interaction\`）。

| 场景 | 内容 | 结果 |
|---|---|---|
| SC-A | 一个角色连续操作控制台与信标 | PASS：两次站位不同、两次独立事件、无上一次交互的状态残留 |
| SC-B | 两个角色各操作一个道具 | PASS：状态互不串扰、站位独立、镜头可见 |
| SC-C | 两个角色争用同一交互点 | PASS：第二个返回 CONFLICT_OCCUPIED 且**零事件**，释放后可执行（不出现"两人同时触发同一点"） |
| SC-D | 失败后重新尝试 | PASS：首次 BLOCKED 无事件；重试仅产生 1 次事件；道具只在成功后置 on；不重复触发已完成事件 |
| SC-E | 事件时序探针 6 项 | PASS：EV-01 准时 PASS；EV-02 早 6 帧 EVENT_EARLY；EV-03 晚 8 帧 EVENT_LATE；EV-04 中途打断 ACTION_INTERRUPTED；EV-05 朝向错 FACING_MISMATCH；EV-06 播完未触发 ANIMATION_FINISHED_NO_CONTACT |
| SC-F | 同一导演意图跨 9 个角色 | PASS：解析出 8 个不同站位、1 种动作，导演输入不变 |

SC-F 是本节最重要的证据：**导演只说"谁、在什么时候、按哪个道具的哪个点"，站位与动作是程序算的**，换角色不需要改导演意图。

---

## 8. 确定性渲染结果

| 检查项 | 方法 | 结果 |
|---|---|---|
| 相同输入 → 相同站位/动作/接触帧/事件 | 108 例独立跑两次（`lab\run1`、`lab\run2`），结果 JSON 逐字段比对 | **108/108 完全一致**（唯一差异是记录里的 PNG 路径字符串） |
| 相同输入 → 相同画面 | 108 张接触帧 PNG 做 md5 | **108/108 字节级一致** |
| 完整 10 秒样片双次渲染 | combined vs combined-repeat 逐帧逐像素 | **300/300 帧一致，0 差异像素** |
| 成片元数据（ffprobe 实测） | combined-10s.mp4 | 300 帧 / 30 fps / 10.000 s / 640×360（源 320×180 以最近邻放大） |
| 是否出现随机偏移 | 全量逐帧比对 | 无；两次运行的 md5 全等 |

按要求没有用"MP4 文件大小或文件哈希"当确定性的证据，而是逐帧解码后逐像素比较，并从 PNG 层再验一次。

---

## 9. 性能及耗时

| 项 | 数值 |
|---|---|
| 108 例矩阵（含每例渲染 PNG） | **494 ms**（run1）/ 456 ms（run2），单例中位数 4 ms |
| 20 项异常 | 21 ms |
| 6 个场景 | 25 ms |
| 单次完整 300 帧原始渲染 | 约 1.73 s |
| 3 段代表性片段编码 | 36 / 42 / 36 帧，各 < 1 s |

解析本身是纯算术（一次开方 + 一次取整 + 几个比较），成本可以忽略；瓶颈在渲染与视频编码。对生产的意义：**导演可以每帧问一次"这个交互能不能做"，成本不构成约束。**

---

## 10. 本次发现的工程缺陷

针对**现有 Godot 工程**（不是夹具）：

| 编号 | 严重度 | 缺陷 | 证据 |
|---|---|---|---|
| D-01 | 高 | 工程内不存在接触点概念，交互靠"手部像素与道具轮廓相邻"达成 | 最小间距 1 屏幕像素且从未重合 |
| D-02 | 高 | 交互时机与接触帧无定义关系：信号固定 150 帧，手 144 帧贴上、159 帧最大伸展，**触发早于最大接触 9 帧** | `pixel_probe.py` 实测 |
| D-03 | 高 | 空间关系硬编码在 `timeline.gd`（72/282/377、45/132/202/261、镜头 295/118/zoom 2），唯一资产化参数是 `stand_offset_x` | 代码审计 |
| D-04 | 中 | 新资产必须写代码：新角色 = 新 `.tscn` + 新 `.gd` 子类 | `ranger.gd extends actor.gd` |
| D-05 | 中 | 无资产版本与能力声明：版本只在 catalog 键字符串里；动作无帧数/帧率/接触帧/姿态/适用条件 | 元数据审计 |
| D-06 | 低 | 无交互可执行性判定，无法回答"这个角色能否按到那个按钮" | 108 例所需的判定在工程里完全缺失 |
| D-07 | 中 | 无事件时序校验：只要播完就算成功，早触发/晚触发/中途打断/播完未触发都无法识别 | SC-E 的 6 类错误在原工程全部无法检出 |
| D-08 | 低 | 无版本校验路径：`catalog` 找不到键时表现为加载失败或静默回退，没有可追踪错误码 | AN-16/AN-17 在原工程无对应机制 |
| D-09 | 中 | 资产是程序化绘制的脚本单例，**不是位图资产**：无法对接 sprite sheet、图集、骨骼工具链 | 无任何贴图文件 |

另有两条属于**夹具/方案自身**的缺陷，一并记录：

| 编号 | 严重度 | 缺陷 |
|---|---|---|
| F-01 | 中 | 动作粒度粗：`reach_touch` 在 108 例中 0 次被选中，`press_overhead` 只在 AN-20 出现，说明动作带位划分与 6 档按钮高度不匹配，存在"僵尸动作" |
| F-02 | 低 | 夹具几何是矩形组合，按钮点的 `world_offset` 与角色手部色块是特意对齐的；真实美术资产不会这么配合，手部锚点会带 1–3 px 的美术误差，容差策略需要按资产校准 |

---

## 11. 需要新增的最小资产属性

只列这次被实测证明"少了就做不成"的字段，不建系统。

**角色**：`asset_id`、`version`、`kind`、`origin`（脚底）、`bounds`、`height_px`、`width_px`、`facing`、`rig.shoulder`、`rig.arm_length`、`rig.posture_drop`、`contact_points{action_id → [x,y]}`、`actions[]`。

**动作**：`action_id`、`version`、`frames`、`fps`、`duration`、`root_motion`、`posture`、`facing_required`、`aim_limits`（**必须是臂长比例**）、`requirements{min_height_px,min_arm_length}`、`contact_frame`、`contact_offset`、`start_state`、`end_state`、`interaction_kinds[]`。

**道具**：`asset_id`、`version`、`origin`、`bounds`、`body`、`interaction_points[]{id, world_offset, kind, facing, occluded, state, trigger}`（**多点，不是单点**）、`state`。

**场景**：`ground_y`、`bounds`、`obstacles[]`。

明确**不纳入** v0：骨骼、IK、贴图图集、动作混合树、时间轴曲线、粒子与特效钩子。这些在本次测试里没有任何一条证据表明"必需"。

---

## 12. 是否需要独立交互解析层

**需要，而且已经在夹具里以最小形态验证成立。**

理由不是"架构好看"，而是三条实测事实：

1. **站位必须算，不能写死**。同一意图跨 9 个角色算出 8 个不同站位（SC-F）；写死站位意味着 9×6×2 份坐标表，正是任务书要避免的。
2. **动作必须按能力检索**。`press_crouch` 在 A7/A8 上被选中、在 A5 上不被选中，靠的是 `aim_limits` + `requirements`；若按角色名分支，第 10 个角色就要改代码。
3. **成败必须可解释**。20 类异常全部返回结构化原因（`ARM_TOO_SHORT_FOR_HEIGHT` / `BODY_COLLISION` / `CONFLICT_OCCUPIED` …），而不是"没对上"。

职责边界（已验证的形态）：导演给意图 → 解析层读角色/道具/动作数据 → 判空间关系 → 选动作 → 算站位与朝向 → 出可执行指令 → **执行后回读实际接触点并校验** → 返回结构化结果（status / selected_action / facing / actor_position / contact_frame / target_contact / actual_contact / contact_error）。最后一步"执行后回读"是原工程完全没有的，也是"动画播完 ≠ 交互成功"能被发现的唯一途径。

---

## 13. 已具备 / 待开发

**已经具备（有实测证据）**

- 资产拆分后的渲染一致性（300/300）
- 角色 / 动作 / 道具的独立替换（角色与道具替换不影响彼此像素与状态；动作替换只影响 146 帧）
- 可版本化的资产标识与 catalog 查找（夹具层面）
- 接触点数据化，支持一个道具多个交互点、每点各自朝向与交互类型
- 基于身高/臂长/姿态/`requirements` 的动作能力检索与匹配
- 站位反解（勾股投影）、可达性判定、穿模/边界/遮挡/占用判定
- 接触帧单点像素级对齐（0.000 px，92 例）
- 结构化失败原因（20 类）
- 多角色状态隔离、争用冲突、失败重试、事件时序校验
- 双次运行确定性（108/108 PNG 字节一致，300/300 帧一致）

**待开发（本次未做，或只做了最小验证）**

- 原工程的改造：把 `timeline.gd` 的硬编码空间关系迁到数据；把 `stand_offset_x` 换成接触点体系
- 位图（sprite sheet / 图集）资产管线：本次全部是程序化绘制，"贴图 + 锚点"路径未验证
- 接触点轨迹与多接触帧动作（按住、持续、连续两次接触）
- 动作带位的重新划分（解决 F-01 僵尸动作）
- 真实美术资产的容差校准（F-02）
- 遮挡判定目前是"标记位"级，没有做几何遮挡求解
- 导演协议（DSL）本身：**尚未设计，未冻结**

---

## 14. 是否达到进入导演 DSL v0.1 设计阶段的条件

**有条件达到。**

可以进入的部分：交互意图的表达粒度已经被证明够用——`actor + action + target + interaction_point + time + 方向/侧` 这几个字段能驱动 9×6×2 全部组合，且换资产不需要改意图（SC-F）。接触帧、站位、朝向、容差这些"像素级"信息全部由解析层产生，没有一条需要导演填写。这意味着 DSL 可以按"意图级"设计，不必向下泄漏坐标。

进入之前必须先解决的两件事：

1. **原工程能力缺口**（D-01..D-09）。DSL 的语义要能落到执行侧，而现在执行侧只会"按固定帧播动画"，接触点、可达性、事件校验都不存在。至少要先完成 D-01/D-02/D-03 的改造，否则 DSL 设计出来无处落地。
2. **位图资产管线**。所有结论目前建立在程序化绘制上；一旦换成 sprite sheet，"手部锚点"从"由几何算出的点"变成"美术给的点"，容差与对齐策略需要重新标定（这正是 F-02 指出的风险）。

---

## 15. 逐项验收结论

不使用总体评分，逐项给出。

| 验收项 | 结论 | 依据 |
|---|---|---|
| A1 原有五项实验全部回归 | **PASS** | 300/300、146/154、300/300 均现场复现 |
| A2 角色/动作/道具可独立替换 | **PASS** | 回归 B/C/D，差异范围与状态采样互证 |
| A3 不需要按组合写场景代码 | **PASS** | 108 例共用同一解析器，零 per-combination 代码 |
| B1 108 组全部执行 | **PASS** | 92 PASS + 16 合理 FAIL + 0 BLOCKED |
| B2 不同身高正确计算接触位置 | **PASS** | 8 个不同站位，像素误差 0 |
| B3 不同臂长影响可达范围 | **PASS** | 12 例 ARM_TOO_SHORT 全部落在短臂/高位组合 |
| B4 不同高度按钮正确匹配 | **PASS** | 13/21/30 三档全部有 PASS 与 FAIL 的合理分布 |
| B5 左右两个方向均验证 | **PASS** | 54 / 54 |
| B6 **现有工程**是否已支持以上 | **FAIL** | D-01/D-03/D-06：无接触点、空间硬编码、无判定 |
| C1 手部接触点与道具交互点对齐 | **PASS**（接触帧单点） | 92 例误差 0.000 px，手部色块恒为 9 像素 |
| C2 接触点轨迹 | **NOT TESTED** | 未逐帧测量手部路径 |
| C3 触发时间与接触帧一致 | **PASS**（夹具） | EV-01..EV-06 六项时序全部可判 |
| C4 **原工程**触发时间与接触 | **FAIL** | 信号 150 帧，最大接触 159 帧，早 9 帧 |
| C5 不可达不会被强制判成功 | **PASS** | 16 例 FAIL 均有原因，无强移/拉伸 |
| D1 相同输入稳定复现 | **PASS** | 108/108 结果与 PNG 双一致 |
| D2 不同资产无状态串扰 | **PASS** | SC-B / SC-C |
| D3 异常输入有明确错误 | **PASS** | 20/20 结构化原因 |
| D4 多角色无错误状态覆盖 | **PASS** | SC-C CONFLICT_OCCUPIED + 零事件 |
| D5 局部修改不破坏其他镜头 | **PASS** | 动作替换只动 146 帧；角色/道具替换镜头与触发帧不变 |
| E1 asset_id / version 可识别 | **PASS**（夹具）；原工程 **FAIL** | catalog 键 + AN-16 |
| E2 接触点可由数据配置 | **PASS**（夹具）；原工程 **FAIL** | 6 道具 × 4 点 |
| E3 动作能力可被程序检索 | **PASS** | aim_limits / requirements，press_crouch 按能力被选中 |
| E4 无需为每种组合写适配代码 | **PASS** | 108 例零专用代码 |
| E5 导演指令与像素计算分离 | **PASS** | SC-F：同一意图，9 角色，8 站位 |
| F1 位图（sprite）资产管线 | **NOT TESTED** | 现工程与夹具均为程序化绘制（D-09） |
| F2 骨骼 / IK 方案 | **NOT TESTED / 未引入** | 按纪律不引入，现有帧动画 + 接触点已够用 |
| F3 导演 DSL 冻结 | **未做** | 按纪律不提前冻结 |

### 最终状态

- **PASS**：资产替换回归、最小元数据规范、108 组合空间适配、接触帧像素对齐、异常与边界、多角色交互、确定性、性能。
- **FAIL**：现有 `godot-asset-lab` 工程本身不具备接触点 / 可达性 / 能力匹配 / 版本校验 / 事件时序校验能力（D-01..D-09）。这不是"测试没通过"，而是"被测对象没有这个功能"，必须在报告里区分清楚，不能用夹具的 PASS 掩盖工程的 FAIL。
- **BLOCKED**：无。
- **NOT TESTED**：接触点运动轨迹、位图资产管线、骨骼/IK。

本次最终目标——"同一套 Godot 动画执行系统，能通过可版本化资产、动作能力和交互接触点适配不同角色与道具，而不需要为每种资产组合单独编写动画逻辑"——**在 TEST FIXTURE 上得到证实**（108 组合、零专用代码、像素误差 0、双次运行一致）；**在原工程上尚未证实**，因为原工程还没有这套机制。
