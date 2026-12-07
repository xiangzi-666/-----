# L1 评审运行时测试报告

- 生成时间：2026-12-07T21:04:45+08:00
- 运行时：review-runtime `1.0.0`
- video-service：`1.0.0`，`ffmpeg version 7.1.6-0+deb13u1 Copyright (c) 2000-2026 the FFmpeg developers`
- 报告 Schema：`review-report/1.0.0`（`E:\AnimationLab\review-spec\02-review-report.schema.json`）
- 结论：**7/7 通过**

## 1. 正向测试：现有 29 秒成片

输入：`E:\抖音流水线\03_证据\成片\final-compose_29s.mp4`（1344123 bytes，文件不在挂载点内，走 staging 映射）

| 项目 | 结果 |
| --- | --- |
| 结论 | pass / gate_decision=approve |
| 规格 | 960x540 / 30.0fps / 870 帧 / 29000ms |
| 编解码 | h264 / aac / 2ch @ 48000Hz |
| 场景 | 7 个场景（审计描述为 3 段，段内含硬切） |
| 问题数 | 0 |
| 调用接口 | /analysis/contact-sheet, /analysis/full, /analysis/keyframes, /analysis/metadata, /analysis/scenes, /quality/check |

未发现 L1 技术问题。

## 2. 异常样本回归

| 用例 | 注入缺陷 | 预期规则 | 实际命中 | 断言 |
| --- | --- | --- | --- | --- |
| `bad_black` | black_gap_1.5s | `RULE-BLACK` | `RULE-BLACK` / blocker / 1000–2500ms / f30–74 | PASS |
| `bad_freeze` | freeze_7s | `RULE-FREEZE` | `RULE-FREEZE` / critical / 2000–9000ms / f60–269 | PASS |
| `bad_short` | duration_6s_expected_10s | `RULE-DUR` | `RULE-DUR` / critical / 0–6000ms / f0–179 | PASS |
| `bad_fps` | fps_15_expected_30 | `RULE-FPS` | `RULE-FPS` / critical / 0–6000ms / f0–89 | PASS |
| `bad_resolution` | resolution_640x360_expected_320x180 | `RULE-RES` | `RULE-RES` / blocker / 0–6000ms / f0–179 | PASS |
| `bad_silent_audio` | audio_track_digital_silence | `RULE-SILENCE` | `RULE-SILENCE` / critical / 0–6000ms / f0–179 | PASS |

## 3. 覆盖矩阵

| 检查项 | 数据来源 | 状态 |
| --- | --- | --- |
| 视频完整性 / 解码 | `/quality/check` decode | 已执行 |
| 分辨率 / DAR | `/quality/check` media.video | 已执行 |
| 帧率 / VFR | `/quality/check` fps + probe | 已执行 |
| 总时长 / 帧数 | `/quality/check` duration + probe | 已执行 |
| 黑帧 | `/quality/check` black_frames | 已执行 |
| 冻结画面 | `/quality/check` frozen_frames | 已执行 |
| 场景切换 | `/analysis/scenes` | 已执行 |
| 音频存在性 / 音画同步 | `/quality/check` av_sync + probe | 已执行 |
| 静音 / 响度 / 削波 | `/analysis/full` audio | 已执行 |
| 字幕时间轴 | `/quality/check` subtitles（外挂字幕时） | 条件执行 |
| 画面运动 / 亮度 | `/analysis/full` motion/color | 已执行 |
| 关键帧 / 联系表证据 | `/analysis/keyframes`、`/analysis/contact-sheet` | 已执行 |
| 烧录字幕 OCR | - | 未执行（L1 边界） |
| 坏帧 / 绿帧扫描 | - | 未执行（video-service 无该指标） |

## 4. 已知边界

- L1 只做程序化技术评审，不做语义/审美判断；`aesthetic_scores` 为空对象，`verdict` 的 pass 仅代表技术通过。
- 未提供 `shot-manifest` 时，冻结/黑场按 profile 的严重级别处理；29s 像素动画 profile 将 2s 以上定格降为 major + needs_human。
- 场景切点依赖 profile 的 `scene_threshold`；29s 像素动画使用 15.0，默认 27.0 会漏检低对比硬切。
- 音画同步只做时长级对齐，不做口型级；响度只报 dBFS，不伪造 LUFS。
- `review-report/1.0.0` 未修改；`work_id/request_id/preview_ref` 等关联信息写入 sidecar。

## 5. 复现

```powershell
cd E:\AnimationLab\review-runtime
$env:PYTHONPATH="E:\AnimationLab\review-runtime"
python tests\run_tests.py
```

## 6. 实际评审 JSON

| 用例 | review.json | sidecar |
| --- | --- | --- |
| `positive_29s` | `E:\AnimationLab\review-runtime\out\test-runs\positive_29s\review.json` | `E:\AnimationLab\review-runtime\out\test-runs\positive_29s\review.sidecar.json` |
| `bad_black` | `E:\AnimationLab\review-runtime\out\test-runs\bad_black\review.json` | `E:\AnimationLab\review-runtime\out\test-runs\bad_black\review.sidecar.json` |
| `bad_freeze` | `E:\AnimationLab\review-runtime\out\test-runs\bad_freeze\review.json` | `E:\AnimationLab\review-runtime\out\test-runs\bad_freeze\review.sidecar.json` |
| `bad_short` | `E:\AnimationLab\review-runtime\out\test-runs\bad_short\review.json` | `E:\AnimationLab\review-runtime\out\test-runs\bad_short\review.sidecar.json` |
| `bad_fps` | `E:\AnimationLab\review-runtime\out\test-runs\bad_fps\review.json` | `E:\AnimationLab\review-runtime\out\test-runs\bad_fps\review.sidecar.json` |
| `bad_resolution` | `E:\AnimationLab\review-runtime\out\test-runs\bad_resolution\review.json` | `E:\AnimationLab\review-runtime\out\test-runs\bad_resolution\review.sidecar.json` |
| `bad_silent_audio` | `E:\AnimationLab\review-runtime\out\test-runs\bad_silent_audio\review.json` | `E:\AnimationLab\review-runtime\out\test-runs\bad_silent_audio\review.sidecar.json` |
