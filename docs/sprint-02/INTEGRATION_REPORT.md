# Sprint-2 正式生产链路集成与最小可用产品交付报告

> 集成分支：`integ/sprint-02-production`（主仓 worktree `E:\抖音流水线\.worktrees\sprint-02-production`）
> 基线：`642b30f1d3f4116ec7780db8771164942ff2f1da`
> 运行代码部署点：`2e46332`（主 worktree `E:\抖音流水线` detached；文档与证据提交不参与运行）
> 验收日期：2026-12-10
> 结论：**技术门通过（technical_pass=true），两部 1080p 成片已产出；按制度保持 `pending_human_final`，等待 Ops W5 人工终审。**

## 1. 交付结论

| 项目 | 结果 |
| --- | --- |
| Sprint-1 三份成果合并 | 完成，三次 `--no-ff` 合并，合并点 `db7884d` |
| 统一引擎能力契约 | 完成，`engine-capabilities/2`，部署到 `E:/AnimationLab/engine/engine-capabilities.json` |
| 导演 → Studio → n8n → 渲染 → 配音 → 字幕 → 视频 → 评审 | 完成，plan 模式七阶段全链路跑通 |
| 双故事真实验收 | 完成：《最后一封信》450 帧 15s；《雨夜修表铺》330 帧 11s；均 1920×1080/30fps |
| 新资产落地 | 邮差、等待者、信件等 9 件资产登记 catalog，索引 28 件/12 件可生产 |
| 旧成片保护 | 旧版 `3c09139c...mp4` SHA256 保持 `5c801dc5...` 不变，未被覆盖 |
| n8n 实际调度 | 两次验收分别由 n8n execution `5676`、`5680` 驱动七阶段 |
| 自动化测试 | `studio/plan-timeline.test.mjs` 3/3 通过 |
| 人工终审 | 未完成（制度要求）；两部成片均为 `hold_for_human` |

## 2. 合并与提交

基线 `642b30f` 上依次合入：

| 来源 | 内容 | 合并提交 |
| --- | --- | --- |
| `af4a0e9` | Sprint-1 横屏像素动画引擎验证 | `dd2a7b0` |
| `89fccc1` | Sprint-1 导演执行框架与能力契约 draft | `902c0cf` |
| `c268d75` | Sprint-1 九件像素资产与引擎证据 | `db7884d` |

冲突仅 `.gitignore`，人工合并后提交。后续关键提交：

- `314b755`：接通 plan→compile-plan；能力契约 v2；双故事素材。
- `b43dda1`：第二故事 plan/IR/双跑证据。
- `e4c2cca`：导演常驻服务切到 `E:/AnimationLab/production/director-agent`。
- `69eee84`：评审 Runner 固定 `.venv-review` 与 `PYTHONPATH`。
- `d65e3c5`：《最后一封信》时长目标改为 15–18s。
- `a97ed96`：plan 模式配音锚点改读 `binding.event_map`。
- `0166793`：恢复集成分支 `server.mjs`（含 plan 模式与版本化写入）。
- `2e46332`：plan 任务接受人工 `lineAnchors`（事件或镜头锚点）。

## 3. 统一引擎能力契约

权威文件 `engine-capabilities.json`（schema `engine-capabilities/2`），部署副本 `E:/AnimationLab/engine/engine-capabilities.json`。关键裁决：

- `camera.close_up`：zoom `1/2` 为 verified；`3/4` 标 unverified，禁止写进剧本。
- `canvas`：只验证 `×6` 到 1920×1080；其他分辨率列 unsupported。
- `characterActions=[]`：动作合法性以资产描述符为权威。
- `walkSpeedPxPerFrame=1`；`propStateFields=["signal","state"]`。
- 新增 `prop.hand-mount-static`（limited，0..48px，不做骨骼挂接）。
- `unsupported` 明确包含 `headless-render`、`prop-handheld-attachment`、`canvas-other-resolution`、`set-state-facing`、`transition-not-cut` 等。
- `actorFacingSetState` 保持 false（无证据，不放开）。

详见 `ENGINE_CAPABILITIES.md`。

## 4. 正式生产链路

```text
人工剧本 / director-input
  → 导演 POST /v1/plans
  → plan.json + binding.json + timeline.json + validation/findings
  → Studio review（plan-review/1 确定性门）
  → 渲染工作器 POST /compile-plan/<jobId>
  → ir.json + compile-report.json
  → Godot 窗口渲染（源 320×180，×6）
  → render-manifest / render-verify（逐像素重建 + 双跑）
  → voice：binding.event_map → 绝对帧锚点 → TTS → 混音 → SRT
  → compose：1920×1080 + 字幕烧录 + 视频编码
  → quality：video-service L1 + review-runtime
  → pending_human_final（Ops W5）
```

Studio 关键改造：

- `pipeline.mjs`：`mode=plan` 分支；`compile` 调 `compile-plan`；`compose` 固定 1920×1080；`timelineFor` 优先读 `timeline.json`。
- `audio.mjs`：`timelineAnchorsFromPlan` 从 `binding.event_map` 还原锚点，兼容 `start_frame`/`duration_frames` 与 `startFrame`/`durationFrames`。
- `renderer.mjs`：`/compile-plan/<jobId>` 路由与 `compilePlan()`。
- `server.mjs`：plan 任务不要求 director/reviewer 模型绑定；接受 `lineAnchors`；版本化写入兼容 `rev` 列。
- `review/index.mjs`：plan 模式读取 `timeline.json`。
- 新增 `studio/plan-timeline.test.mjs`（3 个测试）。

n8n 仍按 `POST /internal/stages/<stage>` 顺序推进，Body 为 `{id, dispatch, execution}`；两次验收的 execution 分别为 `5676`、`5680`，七阶段均由 n8n 触发并回写 Studio。

## 5. 双故事验收

### 5.1 《最后一封信（院落版）》终版

- 任务：`1c6286b3-daa4-fd89-58e1-938d2605cc4c`
- 剧本：邮差伊莱入院 → 递信 → 米拉按信；3 镜头 195/127/128 帧。
- 成片：`E:\抖音流水线\.studio-runtime\video\videos\1c6286b3-daa4-fd89-58e1-938d2605cc4c.mp4`
- 规格：15.000s / 450 帧 / 1920×1080 / 30fps / 548,993 bytes
- SHA256：`e5d4123c2af248091334bd82cfbcbeb1fc15e0406f9c6a3cb609b01320214056`
- 渲染校验：450/450 帧逐像素一致；脚点误差 0；接触误差 0.542px；信件 `idle→in_hand` 可见变化 43px。
- 配音：3/3 句；锚点显式绑定 `S01-move-courier`、`S02-interact-letter`、`S03`；起播 0/6.2/10.4s；audio audit `pass`。
- 评审：`conditional_pass`，`technical_pass=true`，`pending_human_final`，`hold_for_human`。
- 唯一问题：`RULE-FREEZE` major，6.200–10.467s 检测到 4.267s 画面冻结（S02 递信后等待，像素动画可能为设计定格，需人工确认）。
- n8n execution：`5676`。

### 5.2 《雨夜修表铺》终版

- 任务：`bd9a0630-e2dc-3998-f172-bb1f53c760c1`
- 剧本：学徒入院 → 按下铜旋钮 → 抬头看钟；3 镜头 143/93/94 帧。
- 成片：`E:\抖音流水线\.studio-runtime\video\videos\bd9a0630-e2dc-3998-f172-bb1f53c760c1.mp4`
- 规格：11.000s / 330 帧 / 1920×1080 / 30fps / 400,074 bytes
- SHA256：`17cc28bc7e38bc98f0210386a7aa28ac289dba18a373bd37336d1240f709ebaa`
- 渲染校验：330/330 帧逐像素一致；脚点误差 0；接触误差 0.0px；旋钮 `idle→pressed` 可见变化 200px。
- 配音：3/3 句；锚点显式绑定 `S01`、`S02-interact-knob`、`S03`；起播 0/4.55/8.1s；audio audit `pass`。
- 评审：`conditional_pass`，`technical_pass=true`，`pending_human_final`，`hold_for_human`；问题 0 项。
- n8n execution：`5680`。

### 5.3 旧成片保护

旧版任务 `3c09139c-a3d2-4312-b3d7-69e114aadb1c` 的成片仍在：

- 路径：`E:\抖音流水线\.studio-runtime\video\videos\3c09139c-a3d2-4312-b3d7-69e114aadb1c.mp4`
- SHA256：`5c801dc50ed5aff57a13d8137995a40e0939ae79cf847643c71dcd63c7620d86`（验收前后一致）
- 该版为 15s/450 帧旧锚点版，已被 `1c6286b3` 终版替代，但文件未被删除或覆盖。

失败尝试 `d3b3346b-adb5-4106-ad74-1aa2bad5a81b` 只保留 job 目录与失败报告，未生成可交付成片，不参与验收。

### 5.4 模型接入一致性

- 本地模型服务 `http://127.0.0.1:18080/v1` 已加载 `qwen3-4b-instruct`，`GET /v1/models` 返回 200。
- 本轮两条正式验收均以 `directorModel=none` 运行，导演只走确定性阶段，不发起模型调用；因此不存在“配置某模型但实际调用另一模型”的偏差。
- Studio `/api/settings` 当前 `director/reviewer/voice` 均为 `configured=false`；quality 的语义/艺术评审因此保持 `MODEL_NOT_CONFIGURED`、`semantic.status=blocked`，不影响 L1 技术门，但不能替代九维人工/多模态评审。
- 若要开启语义评审，需要绑定支持图像/视频输入的多模态模型；`qwen3-4b-instruct` 是文本模型，不能直接承担画面语义评分。

## 6. 测试与证据

- `node --test studio/plan-timeline.test.mjs`：3 tests / 3 pass / 0 fail。
- 两个终版 job 的 `compile-report.json` 均 `result.ok=true`。
- `render-verify.json` 均 `verdict=PASS`。
- 证据目录：
  - `evidence/sprint-02/last-letter-final/`（plan/binding/timeline/validation/findings/ir/compile/report/manifest/verify/audio/srt/quality/artifact）
  - `evidence/sprint-02/rainy-watchshop-final/`（同上）
- 历史证据保留：`last-letter-v1/`、`rainy-watchshop-v1/`。

## 7. 资产目录

- catalog：`E:/AnimationLab/projects/godot-asset-lab/assets/delivered/catalog.json`，28 件；备份 `.bak-2026-12-10T10-00-12-460Z`。
- 权威索引：`E:/AnimationLab/dsl-compiler/build/asset-index.i2.json`，28 件/12 件 `production_usable`。
- Studio 运行副本：`E:/抖音流水线/.studio-runtime/asset-index.json` 已同步 28/12。
- 九件新增资产：`character/postman_eli`、`character/grandma_mira`、`prop/letter_env`、`prop/signpost_wood`、`prop/wood_crate`、`effect/sparkle_ring`、`expression/surprise_pop`、`scene/courtyard_day`、`scene/room_warm`。
- 同步工具：`tools/sprint02/sync-delivered-catalog.mjs --check|--apply`。

## 8. 部署与回滚

- 主 worktree：`E:\抖音流水线`，detached 在运行代码提交 `2e46332`。
- Studio：容器 `douyin-studio-studio-1`，`http://127.0.0.1:8787`。
- 导演：`E:/AnimationLab/production/director-agent`（detached `27375a5`），`http://127.0.0.1:17861`。
- 渲染器：宿主 `studio/renderer.mjs`，`http://127.0.0.1:18767`，必须窗口渲染。
- 评审 Runner：`http://127.0.0.1:8791`，Python `E:/AnimationLab/.venv-review/Scripts/python.exe`。
- 视频服务：容器 `studio-video`，`http://127.0.0.1:8102`。
- n8n：`http://127.0.0.1:5678`，工作流 `抖音制作台 · 生产 v1`。
- 回滚：主 worktree 切回上一部署 SHA，`docker restart douyin-studio-studio-1`；导演切回上一 production 提交并重启 `director`；不删除旧成片与旧 job 目录。

## 9. 已知边界与未完成项

1. **人工终审未完成**：两部成片按制度保持 `pending_human_final`，需 Ops W5 人工确认后才可 `human_approved`；本报告不把技术通过等同于交付通过。
2. **《最后一封信》存在 4.267s 冻结告警**：S02 递信后画面基本静止，评审标为 major（`RULE-FREEZE`），需人工确认是否为设计定格；若不接受，需要给等待段补呼吸/微动动画后重渲染。
3. **语义/艺术评审未评分**：评审模型未配置，`semantic.status=blocked`，`aesthetic_scores` 为空；技术门可用，但不能替代九维艺术评审。
4. **外部三仓无 remote**：`AnimationLab` 的 director/dsl-compiler/contracts 只在本地提交，未推送；主仓 remote 为 `https://github.com/xiangzi-666/-----.git`，集成分支推送结果以实际 `git push` 输出为准。
5. **能力边界**：`set-state-facing`、headless 渲染、手持挂接、非 ×6 画布仍为 unsupported；等待者无 walk，S03 的“看向”只能降级为停顿，不能做真实视线表演。
6. **资产版本**：交付目录 `v1` 与资产服务 registry 的 `v2` bundle 哈希存在已知不一致，本轮只记录未改资产本体；替换资产后必须重跑 catalog 同步与像素验收。

## 10. 交付物索引

| 交付物 | 路径 |
| --- | --- |
| 集成报告 | `docs/sprint-02/INTEGRATION_REPORT.md` |
| 能力契约说明 | `docs/sprint-02/ENGINE_CAPABILITIES.md` |
| 接口交接清单 | `docs/sprint-02/INTERFACE_HANDOFF.md` |
| 能力契约 JSON | `engine-capabilities.json` |
| 故事输入与剧本 | `docs/sprint-02/stories/last-letter.*`、`rainy-watchshop.*` |
| 终版证据 | `evidence/sprint-02/last-letter-final/`、`rainy-watchshop-final/` |
| 成片 | `E:\抖音流水线\.studio-runtime\video\videos\1c6286b3-...mp4`、`bd9a0630-...mp4` |
| 同步工具 | `tools/sprint02/sync-delivered-catalog.mjs` |
| Studio 改造 | `studio/{pipeline,audio,renderer,server,directorClient}.mjs`、`studio/review/index.mjs`、`studio/plan-timeline.test.mjs` |
