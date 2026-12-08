# 评审生产接入（D-07 / QA-01）

把 `review-runtime` 的 L1 技术检查接成 studio 的可调用模块，并补上 L1 明确不做的字幕/台词锚点判定与语义评审接入位。

- 实现位置：`studio/review/`
- 共享文件接线补丁：`studio/review/patches/h-prod-review-wiring.patch`（`studio/pipeline.mjs`、`studio/server.mjs`、`studio/public/app.js`）
- 机器可读 schema：`studio/review/schema/production-review.schema.json`
- 工作台字段：`studio/review/schema/workbench-fields.json`

## 1. 调用关系

```
pipeline.quality(job)
  → buildReviewRequest(job)                 读 compile/voice/compose 结果、render-manifest、dsl 时间线
  → runL1()                                 调用 review-runtime CLI（不改检测实现）
  → checkSubtitleAndAnchors()               只用 SRT + 预期台词/锚点，不重复 FFmpeg 分析
  → buildBundle() + runSemanticReview()     实际帧/音轨/字幕/成片；无多模态模型时 blocked
  → buildProductionReport()                 production-review/1.0
  → quality-review.json / review-evidence.json / quality-review.md
```

## 2. 输入契约

`reviewProduction(request)`：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `job_id` | 是 | 任务 ID |
| `video` | 是 | 成片绝对路径 |
| `subtitle` | 否 | 烧录/外挂 SRT；烧录字幕时传同一份 SRT |
| `burn_in` | 否 | 是否烧录字幕；`true` 时字幕存在性按 `burned_srt` 记账，不做 OCR |
| `render_manifest` | 推荐 | 渲染清单；帧数与 `expected.frames` 不一致直接拒绝评审 |
| `expected` | 是 | `fps/duration/frames/width/height/lines/anchors/shots` |
| `model` | 否 | 评审模型 `{url, model, key, capabilities}`；可带 key，不写盘 |
| `human_review` | 否 | `{reviewer, notes[], scores?}`；自由文本只记 `note_only` |
| `out_dir` | 是 | 证据目录（绝对路径，建议在任务目录 `review/` 下） |
| `mirror_dir` | 否 | 报告副本目录（pipeline 传任务根目录，供工作台读取） |

时间锚点来源优先级：显式 `anchorsPath`（回归/覆盖用）> 任务目录 `audio-plan.json` 的 `mapping(line→事件 anchor)` + `anchors(time)`（音效组已落盘）> `job.input.starts`（制作台逐句填写）> `job.input.subtitleAnchors`。都没有时只做字幕存在性/覆盖率判定，不做事件错位判定，并在报告标 `anchor_source: none`。

`subtitle-anchors.json`：

```json
{
  "source": "dsl_event_derived",
  "anchors": [
    { "line": 0, "text": "按下按钮。", "expectedStart": 10.5, "expectedEnd": 12.0, "eventId": "shot-02-press", "shotId": "shot-02" }
  ]
}
```

## 3. 生效规则

- L1 检测阈值复用 `E:\AnimationLab\review-runtime\config\review.config.json` 的 `final-cut-29s`（像素动画允许短定格），仅把 **RULE-SILENCE / RULE-SYNC / RULE-SUB 严重度恢复为 `profile_defaults` 基线**：静音 ≥1.5s critical、音画漂移 >100ms critical、字幕缺失 blocker。
- 本轮新增两个字幕判定初值（尚无标定数据）：台词-事件锚点容差 **1000ms**、字幕覆盖率下限 **0.5**。
- `RULE-SUB` 分三类证据：`missing`（无任何可核验字幕）/ `expected_line`（预期台词缺句）/ `coverage`（覆盖不足，major+人工）。
- `RULE-SYNC` 分两类证据：`drift`（L1 音画漂移）/ `event_anchor`（台词早于/晚于动作）。
- `RULE-NAR-MISS` 不由 L1 判定，交给语义评审（`rhythm_emotion`/`visual_narrative` 维度）与人工复核。
- 九维加权 3.5 是**建议初值**，未标定；只影响建议分级，不参与硬失败。报告内 `rules_effective.aesthetic_pass_note` 会随输出注明。

## 4. 状态语义

| 状态 | technical_pass | result | final_state | 含义 |
| --- | --- | --- | --- | --- |
| 硬失败 | false | fail | fail | 命中 blocker/critical，任务失败，报告保留 |
| 技术通过/语义受阻 | true | conditional_pass | pending_human_final | L1 过关，但九维未评或未过线，禁止发布 |
| 技术通过/九维过线 | true | pass | pending_human_final | 九维 ≥3.5 且无 major，仍需人工点终审 |

`blocked`、`text_only`、`skipped` 一律 `counts_as_multimodal=false`，`aesthetic_scores` 为空；不会算作多模态通过。

## 5. 使用

```powershell
node studio/review/cli.mjs --job <jobId> --runtime E:\抖音流水线\.studio-runtime --out E:\证据\评审 --anchors anchors.json --model model.json
node studio/review/cli.mjs --request review-request.json
node --test studio/review/tests/srt.test.mjs studio/review/tests/report.test.mjs studio/review/tests/semantic.test.mjs studio/review/tests/request.test.mjs
```

退出码：0 技术通过（仍待人工终审）；2 命中硬失败；3 运行/配置错误。

## 6. 已知边界

- 烧录字幕的视觉存在性未做 OCR：以“烧录来源 SRT + 时间轴”记账，报告中 `visual_verification=not_ocr`。
- 无多模态模型时语义评审 `blocked`；有纯文本模型时只执行文本辅助并标 `text_only`，不计多模态通过。
- 人工终审动作尚未在工作台落地（现有 notes 为自由文本），`human_approved/human_rejected` 状态由后续人工确认接口写入。
