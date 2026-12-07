# L1 评审报告 `0515a09a`

- 结论：**pass**（gate_decision `approve`）
- 产物：`E:\抖音流水线\03_证据\成片\final-compose_29s.mp4`
- 规格：960x540 / 30.0fps / 870 帧 / 29000 ms / h264
- 关联：work_id `W-2026-1207-29S` · request_id `REQ-L1-29S-001` · preview_ref `preview://final-compose_29s.mp4`
- 摘要：L1 程序化评审完成：0 项问题（blocker 0 / critical 0 / major 0 / minor 0 / info 0）。技术判定：通过。

## 问题清单

未发现 L1 技术问题。

## 覆盖范围

- 已完成：container/probe、decode/container、resolution/dar、fps/vfr、duration、frame_count、black_frames、frozen_frames、scene_boundaries、audio_presence、av_sync、silence、loudness/clipping、motion_still_ratio、brightness、duplicate_frames
- 未执行：subtitle_timeline: 未提供外挂字幕，仅检查流级存在性、subtitle_visual_ocr: L1 不读取画面文字，烧录字幕覆盖率需 L2/人工、corrupt_frame_scan(坏帧/绿帧): video-service 未提供该指标，L1 不自行解码逐帧扫描

## 证据

- quality_report: `analysis/review/0515a09a/quality-check.json`
- scenes_json: `analysis/review/0515a09a/scenes/scenes.json`
- full_report: `analysis/review/0515a09a/full/report.json`
- contact_sheet_full: `analysis/review/0515a09a/full/contact-sheets/contact-sheet.jpg`
- contact_sheet_evidence: `analysis/review/0515a09a/contact-sheets/evidence.jpg`
