# L1 评审报告 `4265f02e`

- 结论：**fail**（gate_decision `rework`）
- 产物：`C:\Users\10839\Doubao\chats\2026-12-07\new-chat-3\video-service\data\videos\review-fixtures\bad_resolution.mp4`
- 规格：640x360 / 30.0fps / 180 帧 / 6000 ms / h264
- 关联：work_id `W-L1-NEG-bad_resolution` · request_id `REQ-L1-NEG-bad_resolution` · preview_ref `videos/review-fixtures/bad_resolution.mp4`
- 摘要：L1 程序化评审完成：1 项问题（blocker 1 / critical 0 / major 0 / minor 0 / info 0）。技术判定：不通过。 阻断项：ISS-001 RULE-RES @00:00:00.000。

## 问题清单

| ID | 级别 | 规则 | 时间 | 帧 | 描述 |
| --- | --- | --- | --- | --- | --- |
| ISS-001 | blocker | `RULE-RES` | 00:00:00.000 | 0–179 | 分辨率 640x360 与项目规范 320x180 不符。 |

## 覆盖范围

- 已完成：container/probe、decode/container、resolution/dar、fps/vfr、duration、black_frames、frozen_frames、scene_boundaries、motion_still_ratio、brightness、duplicate_frames
- 未执行：audio: 无音轨，按配置不要求音频、subtitle_timeline: 未提供外挂字幕，仅检查流级存在性、subtitle_visual_ocr: L1 不读取画面文字，烧录字幕覆盖率需 L2/人工、corrupt_frame_scan(坏帧/绿帧): video-service 未提供该指标，L1 不自行解码逐帧扫描

## 证据

- quality_report: `analysis/review/4265f02e/quality-check.json`
- scenes_json: `analysis/review/4265f02e/scenes/scenes.json`
- full_report: `analysis/review/4265f02e/full/report.json`
- contact_sheet_full: `analysis/review/4265f02e/full/contact-sheets/contact-sheet.jpg`
