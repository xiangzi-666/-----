# Sprint 2 音频：验证证据（2026-12-10）

分支 `task/sprint-02-audio`（基于 `642b30f`）。所有验证为真实服务，无测试替身。

## 运行时产物（E:\抖音流水线\.studio-runtime\video\temp\sprint02-audio\last-letter\）

- `last-letter.mp4` — 成片：H.264 960×540（320×180 最近邻 2x，16:9 横屏）@30fps + AAC 48kHz，43.00s，烧录字幕
- `subtitles.srt` — 10 条字幕（长句拆 4 条，文本拼接等于原文，无重叠）
- `audio-plan.json` / `workbench-audio.json` — 可复用中间产物与工作台汇总
- `audio/voice-*.wav` / `audio/mix.wav` — 逐句配音与 15 轨混音（voice/sfx×12/ambience/bgm 独立音量）

## 验证结论（studio/test/last-letter.e2e.mjs，E2E_PASS）

1. 真实 CosyVoice（Fun-CosyVoice3-0.5B，CUDA）5 句配音成功；角色音色映射生效（林晚/沈青/旁白三种音色，跨镜头一致）；时长全部来自真实 WAV 样本（4.56/3.28/1.24/6.40/13.44s）。
2. 音频缓存命中：重复运行 0 次调用（内容哈希键：文本+音色+语速）。
3. action_sync「我拆开了这封信。」起点 15s = 事件锚点 15s，漂移 0ms（容差 1000ms）。
4. designed_pause 16.39–18.89s 显式记录（理由：拆信后情绪停顿），不出字幕、不进分母。
5. line-anchor/1 审计 8 项全部 pass；无 ≥5s 未声明空档。
6. 过长台词结构化错误：真实录音 13.44s 塞进 4s 镜头 → 输出超出位置/实际时长/可用时间/推荐处理（3.36x > 1.15x，不建议无限加速，建议镜头后移/人工改写）。
7. 返工模拟：仅改第 2 句 → 只重合成 1 句（5s），其余 4 句复用原录音（sha256 一致），未触碰无关镜头。
8. ffprobe：h264 / aac / 960×540 / 30fps / 43.00s 全部符合。
9. 成片静音复检：仅 1 段静音，落在设计停顿与句间自然间隙内。

## 已知环境问题（非代码问题）

- CosyVoice 偶发 500（hifigan f0 predictor 对个别采样块输入过短）；单句重试（默认 3 次）可覆盖，E2E 中已验证。
- Windows 下 `docker exec -i` stdin 管道不可靠，E2E 的 TTS 代理走容器挂载 /runtime 的临时文件交换。
- video-service 混音 inputs 有路径白名单（renders/videos/audio/subtitles/references/analysis/temp）与字段校验（不接受自定义 role 字段）。

## 测试覆盖

- `studio/verify-audio-timeline.test.mjs`：10 项（四类台词、锚定与容差、subtitle_policy 四模式、required 校验、长句拆分、结构化溢出、srt 按 kind 容差与 orphan）。
- 全仓音频/字幕/管线相关测试 98 项全部通过（含既有回归）。
