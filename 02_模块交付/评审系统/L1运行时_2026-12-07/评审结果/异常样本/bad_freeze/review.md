# L1 评审报告 `f8a8ffd6`

- 结论：**fail**（gate_decision `rework`）
- 产物：`C:\Users\10839\Doubao\chats\2026-12-07\new-chat-3\video-service\data\videos\review-fixtures\bad_freeze.mp4`
- 规格：320x180 / 30.0fps / 300 帧 / 10000 ms / h264
- 关联：work_id `W-L1-NEG-bad_freeze` · request_id `REQ-L1-NEG-bad_freeze` · preview_ref `videos/review-fixtures/bad_freeze.mp4`
- 摘要：L1 程序化评审完成：1 项问题（blocker 0 / critical 1 / major 0 / minor 0 / info 0）。技术判定：不通过。 阻断项：ISS-001 RULE-FREEZE @00:00:02.000。

## 问题清单

| ID | 级别 | 规则 | 时间 | 帧 | 描述 |
| --- | --- | --- | --- | --- | --- |
| ISS-001 | critical | `RULE-FREEZE` | 00:00:02.000 | 60–269 | 检测到 7.000s 画面冻结（2.000s–9.000s）。 |

## 覆盖范围

- 已完成：container/probe、decode/container、resolution/dar、fps/vfr、duration、black_frames、frozen_frames、scene_boundaries、motion_still_ratio、brightness、duplicate_frames
- 未执行：audio: 无音轨，按配置不要求音频、subtitle_timeline: 未提供外挂字幕，仅检查流级存在性、subtitle_visual_ocr: L1 不读取画面文字，烧录字幕覆盖率需 L2/人工、corrupt_frame_scan(坏帧/绿帧): video-service 未提供该指标，L1 不自行解码逐帧扫描

## 证据

- quality_report: `analysis/review/f8a8ffd6/quality-check.json`
- scenes_json: `analysis/review/f8a8ffd6/scenes/scenes.json`
- full_report: `analysis/review/f8a8ffd6/full/report.json`
- contact_sheet_full: `analysis/review/f8a8ffd6/full/contact-sheets/contact-sheet.jpg`
