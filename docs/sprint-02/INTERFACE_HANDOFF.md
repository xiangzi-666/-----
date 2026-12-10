# Sprint-2 接口交接清单

> 版本：2026-12-10 · 集成分支 `integ/sprint-02-production`（运行代码部署点 `2e46332`，最终以 `git log` 为准）
> 适用方：Studio（制作台）、n8n 调度、导演框架、渲染工作器、评审 Runner、视频服务

## 1. 端口与地址（权威表 `stack/ports.json`）

| 组件 | 地址 | 说明 |
| --- | --- | --- |
| Studio | `http://127.0.0.1:8787` | 容器 `douyin-studio-studio-1`，挂载 `./studio:/app:ro`、`./:/project` |
| Ops | `http://127.0.0.1:8788` | 宿主，人工终审 W5 |
| 评审 Runner | `http://127.0.0.1:8791` | 宿主，`studio/review/runner.mjs` |
| 导演 Agent | `http://127.0.0.1:17861` | 宿主，稳定目录 `E:/AnimationLab/production/director-agent` |
| 渲染工作器 | `http://127.0.0.1:18767` | 宿主，`studio/renderer.mjs`，必须窗口渲染 |
| 模型服务 | `http://127.0.0.1:18080/v1` | 宿主，OpenAI 兼容 |
| 视频服务 | `http://127.0.0.1:8102` | 容器 `studio-video`，编码/混音/字幕 |
| TTS | `http://studio-tts:5000` | 仅容器网络，Studio 内部调用 |
| n8n | `http://127.0.0.1:5678` | 工作流 `抖音制作台 · 生产 v1` |
| 资产服务 | `http://asset-service:8101` | 容器网络 |

旧口径 `17900/8790` 已废弃，不得再写入配置。

## 2. 导演 Agent：`POST /v1/plans`

把「结构化导演输入」变成 plan/binding/timeline，供 Studio 的 compile-plan 阶段消费。

请求头：`x-director-key: <E:/抖音流水线/.studio-runtime/director.key>`（生产由 `stack.ps1` 以 keyfile 引用注入）。

请求体：

```json
{
  "input": { "schema": "director-input/1", "title": "...", "brief": "...", "script": "...", "cast": [], "props": [], "locations": [], "durationTargetSeconds": {"min":15,"max":18} },
  "model": "none | mock | controlled | local",
  "maxModelCalls": 3,
  "runsDir": "可选：宿主绝对路径；缺省用服务 data 目录",
  "assetIndexPath": "可选：缺省按 DIRECTOR_ASSET_INDEX → 实验室索引 → 运行副本 顺序查找",
  "capabilitiesPath": "可选：缺省 E:/AnimationLab/engine/engine-capabilities.json"
}
```

响应 `200`：

```json
{
  "runId": "20261210102735-d2bc578c",
  "status": "ok | warning | blocked",
  "plan": { "schema": "director-plan/1", "shots": [], "durationSeconds": 15 },
  "binding": { "schema": "plan-binding/1", "scene_map": {}, "character_map": {}, "prop_map": {}, "event_map": {}, "camera_map": {}, "transition_map": {}, "unbound": [] },
  "timeline": { "schema": "director-timeline/1", "fps": 30, "totalFrames": 450, "shots": [] },
  "validation": { "status": "pass | warning | blocked", "counts": {} },
  "findings": [{ "severity": "error|warning|info", "code": "...", "message": "..." }],
  "capabilities": {},
  "artifacts": { "runDir": "..." }
}
```

约定：

- `status=blocked` 时 `findings` 至少有一条 `severity=error`，Studio 直接失败，不降级为模板。
- `model=none` 只跑确定性阶段；`local` 仅在 shot framing 阶段调用模型，失败降级为 warning。
- `prop_map[*].mount` 允许 `ground`（默认，必须贴地）和 `hand`（静态抬到演员手部高度，0..48px，不做骨骼挂接）。
- 事件字段在 binding 里是下划线：`start_frame`、`duration_frames`、`to.x`、`state`；Studio 读 `event_map`，不读 plan 本体的叙述字段。

## 3. 渲染工作器：`POST /compile-plan/<jobId>`

- 读取 `<runtime>/jobs/<jobId>/{plan.json,binding.json,asset-index.json?}`。
- 执行 `python -m dslcompiler compile-plan --plan ... --binding ... --out ... --report ... --index ...`。
- 返回：

```json
{
  "fps": 30,
  "frames": 450,
  "sourceCanvas": { "width": 320, "height": 180 },
  "canvas": { "width": 1920, "height": 1080 },
  "assets": ["character/postman_eli@1", "prop/letter_env@1", "scene/courtyard_day@1"]
}
```

- 交付画布固定 1920×1080（源 320×180 ×6 最近邻）；如需其他画布，必须改协议并重新做像素验收。
- 旧 `/compile/<jobId>`（DSL 路径）保持不变，plan 模式不得回退到它。

## 4. Studio：`POST /internal/stages/<stage>`

n8n 调用方式（与 `studio/workflow.mjs` 生成的工作流一致）：

- Header：`x-studio-key: <worker.key>`
- Body：`{ "id": "<jobId>", "dispatch": "<dispatchId>", "execution": "<n8nExecutionId>" }`
- 阶段顺序：`direct → review → compile → render → voice → compose → quality`

plan 模式输入（`POST /api/jobs`，Header `x-studio-request: 1`）：

```json
{
  "mode": "plan",
  "directorInput": { "schema": "director-input/1", "...": "..." },
  "directorModel": "none",
  "script": "第 1 句\n第 2 句\n第 3 句",
  "starts": [0, 6.2, 10.4],
  "lineAnchors": ["S01-move-courier", "S02-interact-letter", "S03"],
  "voice": "请用温和、克制的成年男声，语速偏慢，句间留半拍。",
  "outputLayout": "native"
}
```

- `starts`：人工指定每句起播秒数；早于锚点超过 0.6s 会被 voice 阶段拒绝。
- `lineAnchors`：每句的视觉锚点，取 `binding.event_map` 的事件 id 或 `timeline.shots[].shotId`；`null` 表示该句不绑定锚点。长度不得超过句数。

阶段行为：

- `direct`：调导演 `/v1/plans`，落盘 `plan.json`、`binding.json`、`timeline.json`、`director-validation.json`、`director-findings.json`；blocked 直接失败。
- `review`：以导演确定性校验为门（`plan-review/1`），不把模型意见当通过依据。
- `compile`：调渲染工作器 `/compile-plan/<id>`。
- `voice`：从 `binding.event_map` 还原绝对帧锚点（`timelineAnchorsFromPlan`），再 TTS/混音/字幕。
- `compose`：按 1920×1080 输出，字幕字号按输出高度缩放。
- `quality`：L1 技术评审，`pending_human_final` 交 Ops W5 人工确认；Studio 的 `/api/state/*` 只是读模型，不是终审。

## 5. 资产索引

- 权威索引：`E:/AnimationLab/dsl-compiler/build/asset-index.i2.json`（28 件 / 12 件可生产）。
- Studio 运行副本：`E:/抖音流水线/.studio-runtime/asset-index.json`，建任务时复制进 job；必须与权威索引同步，否则新资产会被判 `descriptor_only`。
- catalog：`E:/AnimationLab/projects/godot-asset-lab/assets/delivered/catalog.json`（28 件，备份 `.bak-2026-12-10T10-00-12-460Z`）。
- 同步工具：`tools/sprint02/sync-delivered-catalog.mjs --check|--apply`。

## 6. 失败与回滚约定

- 任一阶段失败：任务 `failed`，`stages.<name>.error` 保留原始错误；不自动重跑、不静默换模型。
- 重试：`POST /api/jobs/<id>/retry`（失败/中断/取消状态），已成功阶段复用；`latest:true` 才重解析模型绑定。
- 回滚：主 worktree 回到上一部署点（`git checkout --detach <上一 SHA>`），`stack.ps1 restart studio`；导演回滚到上一 production worktree 提交并重启 `director`。
- 证据：每次真实验收写 `evidence/sprint-02/<story>-final/`，至少含 plan/binding/timeline/validation/findings、ir/compile-report/render-manifest/render-verify、audio-plan/audio-audit/subtitles、quality-review/review-l1/review-evidence 与 `artifact.json`。本轮终版：`last-letter-final/`、`rainy-watchshop-final/`。
