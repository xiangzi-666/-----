# 集成顺序与端到端测试方案 v0

- 配套：`总工程师审计报告_2026-12-07.md`、`统一接口清单_v0.json`
- 适用：素材服务、Godot 执行与渲染、导演 DSL、导演 Agent、独立评审、n8n
- 原则：先打通一条最小真实链路，再横向扩模块；**服务健康不算通过，只有产物+哈希+报告才算**。

---

## 1. 集成顺序（S0–S8）

### S0 契约冻结（0.5 天，阻塞所有开发）

**产出**
- `contracts/asset-descriptor-1.schema.json`
- `contracts/director-dsl-0.1.schema.json`
- `contracts/render-manifest-1.schema.json`
- `contracts/quality-profile-pixel-animation-v1.json`
- `contracts/review-report-mapping.md`（只补映射，不改评审 schema 主体）
- 1 份黄金样例：`fixtures/golden/`（1 角色、1 道具、1 场景、1 镜头 DSL）

**DoD**
- 5 份文件有版本号、`$id`、示例；JSON Schema 校验器可跑。
- 所有 Agent 的交付物引用同一份 schema 路径，不允许各自复制字段定义。

**禁止**
- 在 S0 完成前改 Godot 运行时、改 asset-service 元数据、改评审 schema。

---

### S1 素材消费端（1–2 天，P0-01）

**输入**：`E:\AnimationLab\exchange\outbox\c45e964b0ce3\manifest.json`

**工作项**
1. Windows 侧 `godot_delivery` 导入器（建议 Python 或 PowerShell + Godot CLI，不嵌入 asset-service）。
2. 校验 `integrity.manifest_sha256` 与每个 `files[].sha256`。
3. 安装到目标工程 `res://assets/delivered/<category>/<name>/v<version>/`。
4. 生成 `import_report.json`（bundle_id、逐文件 hash、目标路径、时间、结果）。
5. 原子更新 `catalog.json`；失败不得留下半套文件。
6. 负向测试：篡改 1 字节必须 `HASH_MISMATCH` 拒收。

**DoD**
- 导入 `c45e964b0ce3` 成功；`import_report.json` PASS；PNG sha256 与 manifest 一致。
- Godot 能在 640×360 场景里以 nearest 显示 32×32 角色（静态帧即可）。
- asset-service 的 T16 从 `NOT VERIFIED` 改为 PASS，并附截图/日志。

**证据**
`exchange/inbox/<bundle>/import_report.json`、Godot 截图、`catalog.json` diff。

---

### S2 位图资产管线（2–3 天，P0-05）

**工作项**
1. `asset-descriptor/1` 旁路文件（origin/bounds/pixels_per_unit/rig/contact_points/actions/facing）。
2. Godot 场景工厂：PNG + sheet JSON + descriptor → `SpriteActor.tscn` / `Prop.tscn`（或运行时节点）。
3. `AnimatedSprite2D` 4 帧 idle，按 30fps 量化后的帧表播放。
4. 用 contact resolver 跑至少 6 组“导入位图资产”交互（非夹具）。
5. 失败语义：不可达/缺接触点/身高臂长不够，必须给出明确 code。

**DoD**
- 1 角色 + 1 道具从 bundle 到上镜，不经过手工改工程。
- 6 组交互接触误差 ≤1px；不可达组 100% 正确拒绝。
- 截图证明是导入的 PNG，不是程序绘制的方块小人。

**证据**
`renders/<work>/asset-pipeline/` 截图、`interaction_report.json`、descriptor 校验日志。

---

### S3 DSL 编译器（2–3 天，P0-02）

**工作项**
1. 把 n8n Code 节点里的 30 行 JS 抽成 `dsl-compiler`（独立脚本/库，可单测）。
2. 输入 `director-dsl/0.1`，输出 `shot.json`（兼容 `timeline.gd`）或直接输出运行时场景描述。
3. 校验：资产存在且版本匹配、动作存在、事件帧单调、时长=帧数/fps、镜头不越界。
4. 生成 `render-manifest/1` 骨架（work_id/shot_id/fps/frame_count/dsl_sha256）。

**DoD**
- 同一 DSL 编译两次，输出字节一致（除时间戳）。
- 1 个 300 帧镜头，事件帧 45/132/150 与 `timeline.gd` 实际触发帧一致（误差 0）。
- 故意写错资产版本/动作名，编译器必须拒绝并给出字段级错误。

**证据**
`compiled/s01.shot.json`、`compiled/s01.manifest.json`、单测日志。

---

### S4 无人值守渲染（1–2 天，P0-06）

**现状约束**
- `--headless`：Godot 4.7.2 只有 64×64 空视口，无 `PROBE_CAPTURE`，**不能出图**。
- 窗口模式：RTX 4060 + Vulkan，viewport 截图 3/3 成功。

**工作项**
1. 选定正式渲染方式：`--write-movie`（推荐，帧序列确定）或 windowed + viewport capture。
2. 保证 n8n 触发时存在可渲染会话（交互式桌面/虚拟显示/计划任务配置）。
3. 连续 3 次无人点击渲染；记录每次 `render_manifest` 与帧哈希。
4. 失败恢复：Godot 崩溃/超时/锁屏，任务必须 failed 而非假 succeeded。

**DoD**
- 3 次连续成功，300/300 帧齐全，首末帧哈希一致（同 DSL）。
- 锁屏/无会话场景有明确失败码，不产生空帧目录。
- 重启机器后能恢复一次成功渲染。

**证据**
`renders/<work>/<shot>/render_manifest.json` ×3、`frame_hashes.txt`、调度日志。

---

### S5 n8n 生产主链（2–3 天）

**链路**
`POST /assets/...` → `POST /delivery/export` → Godot import → Godot render → `POST /video/compose` → `POST /quality/check` → 产物归档

**工作项**
1. 新建 `AnimationLab · 生产主链 v1` 工作流（不要改旧导演流，先并存）。
2. 每个 HTTP 节点带 `X-Request-Id: {{$execution.id}}/<stage>`；服务回显 `client_request_id`。
3. 只做参数映射与状态机，不在 Code 节点写 DSL 语义/时间轴编译。
4. 失败重试：仅网络/5xx 重试；4xx 不重试；Godot 非 0 退出立即 fail。
5. 产物目录：`E:\AnimationLab\renders\<work_id>\<shot_id>\`、`videos\<work_id>\`。

**DoD**
- 一条 10–30 秒、3 镜头、含音频与字幕的成片，从 DSL 到 MP4 全自动。
- 每个 stage 有 `run_id`、输入/输出路径、耗时、哈希；任一 stage 失败可定位。
- 成片通过 `/quality/check` 无 blocker；时长误差 ≤0.1s；音画漂移 ≤100ms。

**证据**
n8n execution 链接、`run.json`、成片、QC 报告。

---

### S6 独立评审（3–5 天，P0-04）

**工作项**
1. `review-runtime` 服务（独立进程/目录，只读 renders/projects）。
2. Gate A：预演/关键帧/分镜一致性；Gate B：成片技术+语义。
3. L1 技术检查**调用** video-service `/quality/check` + `/analysis/*`；阈值读 `quality-profile-pixel-animation-v1.json`。
4. L2 可选（本地 VLM）；未装模型前只做 L1 + 人工。
5. 报告写 `review-spec/reports/<report_id>.json`，通过 schema 校验。
6. DIR-03 从 `not_connected` 改为真实调用；评审只读，不写回导演产物。

**DoD**
- 坏样例（黑帧/缺道具/时长错）Gate A 必须 fail，且定位到 shot_id/time。
- 好样例 Gate B pass；报告 schema 0 error。
- 同一产物 + 同一规则版本，两次报告除时间戳外一致。

**证据**
两份报告 JSON、schema 校验日志、DIR-03 执行记录。

---

### S7 导演 Agent 服务（3–5 天，P0-03）

**工作项**
1. 实现 `POST /director/v1/plan`：输入剧本/受众/风格/资产清单，输出 `director-dsl/0.1`。
2. 实现 `POST /director/v1/preview`：调用 DSL 编译器 + Godot 低清渲染，返回 `preview_ref`。
3. 替换 18765 旧桥的 404；n8n 导演流改为调用新服务。
4. 导演流连续 3 次 success；每次产出 plan + preview_ref + 校验结果。

**DoD**
- 3 次连续成功，计划通过 DSL schema，preview 可被 S6 评审消费。
- 失败可回滚到上一版 plan；不产生“计划成功但无预览”的假成功。

**证据**
n8n execution 3 条 success、plan JSON、preview_ref、评审报告。

---

### S8 知识与进化（按需）

- PostgreSQL schema v0：`director_rules`、`cases`、`engine_capabilities`、`asset_index`、`work_feedback`。
- DIR-02 只编排 video-service 分析，不重复实现。
- DIR-04 A/B 实验：同剧本两版 plan，评审盲测。
- 成本账本：人工分钟/API token/渲染分钟。

**DoD**：迁移脚本可回滚；一条真实作品反馈入库；A/B 有统计结论。

---

## 2. 最小闭环 M0（先于一切扩展）

> 一条 10 秒、单角色、单道具、一次按键交互、一句字幕、一段音效的镜头。

链路：
1. asset-service 生成角色 + 道具（或复用 hero_knight + beacon）。
2. `/delivery/export` 产出 bundle。
3. Godot importer 导入并生成 sprite actor/prop。
4. 一份手写 `director-dsl/0.1`（s01，300 帧，132 帧按键）。
5. dsl-compiler 编译 → Godot 渲染 300 帧。
6. video-service 合成 + 烧字幕 + 混音 + QC。
7. review Gate B 出报告（L1 技术 + 人工语义）。

**M0 通过 = 项目第一次可以声称“有导演创作闭环”。** 在此之前，所有“闭环完成”表述都不成立。

---

## 3. E2E 测试矩阵

### E2E-00 环境与契约

| 项 | 命令/检查 | 通过标准 |
|---|---|---|
| 服务健康 | `GET :8101/health`、`:8102/health` | 200，字段符合 `service_health` v0 |
| n8n 连通 | `docker exec n8n wget -qO- http://asset-service:8101/health` | 200 |
| 交换区 | 容器内 `/exchange` 可写；Windows 侧可读 | 写读各 1 次成功 |
| Godot | `Godot_v4.7.2-stable_win64_console.exe --version` | 4.7.2.stable |
| 磁盘 | C/D/E 余量 | C ≥ 10GB（当前 8.6GB，预警） |
| 版本记录 | 各 `/version`、`/capabilities` | 全部落盘到 `run.json` |

任一失败 → 整轮 FAIL，不进入后续用例。

### E2E-01 资产交付与拒收

1. `POST /delivery/export`（approved asset）→ 得到 `bundle_id`。
2. importer 导入 → `import_report.json` PASS。
3. 复制 bundle，篡改 `files/...png` 1 字节 → importer 必须 `HASH_MISMATCH`，目标目录无残留。
4. 篡改 `manifest.json` 的 `content_hash` → 必须拒绝。
5. 重复导入同版本 → 必须幂等（不重复建目录，catalog 不抖动）。

**通过**：1/2/5 成功，3/4 拒绝且无半套文件。

### E2E-02 位图资产渲染

1. 导入角色（32×32，4 帧 idle，150ms/帧）。
2. Godot 1x 与 8x nearest 各渲染一帧。
3. 取像素哈希与 bundle 中 PNG 对比。
4. 播放 4 帧，检查每帧持续帧数（30fps 下应为 4/5 帧量化）。

**通过**：像素哈希一致；放大无插值；4 帧顺序正确；时长误差 ≤1 帧。

### E2E-03 交互解析（导入资产）

矩阵（最小 6 组）：
- 身高：28 / 36 / 48
- 臂长：7 / 9 / 12
- 道具交互点高度：低 / 中 / 高

**通过**：可达组接触误差 ≤1px；不可达组 100% 拒绝且 code 正确；不得出现“成功但手悬空”。

### E2E-04 DSL 编译与确定性

1. 编译 `s01` DSL → `shot.json` + `render-manifest`。
2. 渲染两次（同机器、同引擎、同资产版本）。
3. 比较 300 帧 sha256。
4. 检查事件帧 45/132/150 的实际触发帧。

**通过**：300/300 帧哈希一致；事件帧误差 0；manifest 的 `dsl_sha256` 与源一致。

### E2E-05 完整合成

1. 3 镜头（每镜 300 帧）→ concat。
2. 加 1 句 TTS、1 段 BGM、1 条字幕。
3. `/video/compose` → `/quality/check`。

**通过**：成片 30s±0.1s；fps=30；音频 48kHz；字幕在安全区；QC 无 blocker；黑帧/静音均在设计转场处。

### E2E-06 独立评审

1. 好片 → Gate B：`verdict=pass|conditional_pass`，无 blocker。
2. 坏片 A（插入 1.2s 黑帧）→ `hard_fail.failed=true`，issue 定位到 shot/time。
3. 坏片 B（删 1 个关键道具）→ Gate A fail，定位 shot。
4. 报告通过 `02-review-report.schema.json` 校验。

**通过**：2/3 必须 fail 且可定位；1 不得被审美分掩盖硬失败；4 schema 0 error。

### E2E-07 无人值守与恢复

1. 计划任务/定时触发 3 次（间隔 ≥10 分钟）。
2. 每次记录 `render_manifest` 与成片。
3. 中途锁屏 1 次、杀 Godot 进程 1 次。

**通过**：3 次产物齐全；锁屏/崩溃产生明确 failed，不产生假 succeeded；重试后成功。

### E2E-08 回归与替换

1. 只换角色（hero_knight → 另一角色），其余不变。
2. 只换道具（beacon → 另一道具），其余不变。
3. 只改一个动作（press_stand → press_crouch）。

**通过**：差异帧范围可解释；未变镜头哈希不变；无跨镜头状态串扰。

---

## 4. 测试数据与负向夹具

| 夹具 | 用途 | 期望 |
|---|---|---|
| `golden/character_hero_knight` | 基准角色 | PASS |
| `golden/prop_beacon` | 基准道具 | PASS |
| `golden/shot_s01.dsl.json` | 基准镜头 | PASS |
| `negative/tampered_bundle` | 篡改 1 字节 | HASH_MISMATCH |
| `negative/black_1.2s.mp4` | 黑帧 | review blocker |
| `negative/missing_prop.mp4` | 缺道具 | Gate A fail |
| `negative/short_duration.mp4` | 时长 -2s | review critical |
| `negative/wrong_asset_version.dsl.json` | 引用不存在版本 | compiler reject |

负向夹具必须纳入 CI/回归，不得只手工跑一次。

---

## 5. 证据包规范

每次 E2E 生成 `runs/<run_id>/`：

```text
run.json                 # run_id, 开始/结束, 各服务版本, 输入 DSL, 结果
01-asset/                # job 响应, bundle manifest, import_report
02-godot/                # render_manifest, frame_hashes.txt, 引擎日志
03-video/                # compose 请求/响应, QC 报告, 成片
04-review/               # review-report.json, schema 校验日志
05-logs/                 # n8n execution, 容器日志摘录
```

`run.json` 必填：`run_id`、`work_id`、`request_id`、`git/文件版本`、`asset_bundle_id`、`engine_version`、`video_service_version`、`result`、`failed_stage`。

没有证据包的“通过”一律不认。

---

## 6. 发布/移交检查单

- [ ] S0 五份契约文件已版本化并被所有模块引用
- [ ] S1 导入器可重复导入、可拒收篡改包
- [ ] S2 位图角色/道具上镜，交互 ≤1px
- [ ] S3 DSL 编译确定性，事件帧 0 误差
- [ ] S4 无人值守 3 连成功，失败不谎报
- [ ] S5 n8n 一条主链全自动，run_id 可追
- [ ] S6 Gate A/B 可拦坏片，报告 schema 通过
- [ ] S7 导演流 3 连 success，preview 可评审
- [ ] 无新增未使用依赖（PG 未接入前不加库）
- [ ] 旧 FFmpeg 桥不再接正式片；旧冒烟流可停
- [ ] C 盘余量 ≥10GB，Docker 数据有迁移计划
- [ ] 备份/恢复演练 1 次（PG + exchange + renders）

---

## 7. 需要项目负责人拍板的 3 件事

1. **正式 Godot 运行时工程是哪一个？**
   现状 4 个实验工程并存，bundle 的 `target_project` 写死 `godot-asset-lab`。建议新建 `godot-director-runtime` 或在 `godot-asset-lab` 上升级，但必须只保留一个“正式”目录，其余标 EXPERIMENTAL。

2. **无人值守渲染允不允许占用交互式桌面？**
   headless 实测不能出图。若允许“登录桌面 + 计划任务”，S4 可按 windowed 方案做；若要求完全无人/锁屏，需要虚拟显示或改用 `--write-movie` 的可行组合，二者工作量不同。

3. **评审 L1 是“调用 video-service”还是“自带 FFmpeg 9.1”？**
   建议调用 video-service，保证与成片编码同源、阈值同源；评审自带 FFmpeg 只做兜底。否则同一片会出现 QC/review 两套结论。

---

## 8. 本方案的边界

- 不修改任何现有 Agent 代码；只新增契约、测试与集成编排。
- 不推翻已定技术路线：asset-service / video-service / Godot / n8n / PostgreSQL 均保留。
- 不引入新模型、新数据库、新渲染器；先证明最小链路。
- 不在 M0 通过前承诺“完整导演系统”。
