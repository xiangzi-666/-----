# 抖音动画制作台

本机入口 `http://127.0.0.1:8787`。网页在 Docker 内，n8n 运行节点，Windows 图形会话执行 Godot。

## 日常制作

打开「制作」，可直接运行项目的 10 秒按键试镜，或导入 `director-dsl/0.1` JSON。台词每行一句。需要从剧本自动生成方案时，在「模型与服务」分别保存并测试导演、独立复核的兼容 API。

「运行记录」显示逐节点状态和成片。可从失败阶段续跑、复制输入到制作页、保存带时间位置的审片意见。单句修改创建新版本，复用原画面和没有变化的语音。前一版始终保留。正式模型与费用由各节点的配置决定。

「素材库」展示已通过契约的角色、道具和场景。参考文件和生产素材拥有独立状态。Godot 完成交付后运行 `pwsh -File studio/Sync-ProductionAssets.ps1` 同步索引及缩略图。「Git 版本」可以导出模型与素材索引并手动提交。

## 部署和维护

1. 启动 Docker Desktop，确认已有的 n8n 容器、`n8n-net` 网络和 `video-service:1.0.0` 镜像可用。常规整栈启动从项目根执行 `pwsh -File Start-Stack.ps1`；只启制作台与渲染时执行 `pwsh -File studio/Start-Studio.ps1`。两者对已存在容器只做 `docker start`，不会重建或覆盖其他并行工作树的实例。
2. Godot 在当前 Windows 图形会话运行。锁屏后能否启动图形渲染需要单机验收。
3. 从项目根运行 `node studio/workflow.mjs .studio-runtime/worker.key .studio-runtime/n8n-workflow.json`。把生成的工作流导入本机 n8n，发布 `DouyinStudioV1`。生成文件包含本机执行密钥，只保存在 `.studio-runtime`。
4. CosyVoice 使用本机现有 `python:3.11-slim-bookworm` 镜像。`pwsh -File studio/Install-Voice.ps1` 按固定版本直连下载源码、依赖和权重。它们放在 `.studio-runtime`。准备后执行 `docker compose --profile voice up -d studio-tts`，推理使用本地权重。TTS 只监听容器网 `studio-tts:5000`，宿主机没有映射端口；验收时从容器网络调用，见 `06_n8n调度/verify/business-probes.mjs`。
5. 启动顺序与就绪条件、端口与数据归属、恢复工作流行为见 `06_n8n调度/docs/运行与恢复说明.md`；分层健康矩阵用 `node 06_n8n调度/verify/stack-health.mjs`。
6. 项目空闲时运行 `pwsh -File studio/Backup-Studio.ps1`。它在线备份制作台和 n8n 的 SQLite、n8n 配置和任务资产，并校验副本完整性。备份只保存在 `.studio-runtime/backups`，其中含密钥恢复材料。

「灯亮之后」样片的 DSL 可通过 `node studio/samples/platform-confirmation.mjs` 生成。加 `--request` 生成包含逐句语气和时间的制作请求。

配音与字幕以方案的镜头边界和关键事件帧为时间锚点：台词起点默认落在按压/亮灯锚点前 0.15–0.35 秒（`lineAnchors` 可逐句指定锚点与提前量，提前量上限 0.6 秒），终点由真实 WAV 长度决定。字幕只用台词原文，逐句一条，不做改写或截断；`captions` 用于登记无台词时也应出现的信息字幕。音效按事件触发：按键、亮灯、迈步分别取事件起始帧；环境底噪为原创合成，`designSilence` 声明的留白必须写理由与区间，且不能压住台词。voice 阶段产出 `audio-plan.json`、`audio-audit.json` 与混音轨，compose 阶段用视频服务对成片复检并把结果写入 `audio-film-audit.json`；非设计静音超过 1.5 秒即判失败（`audioPolicy: "report"` 可只记录不阻断）。音效与混音的来源、许可、sha256 都在 `audio-plan.json` 的 `mix.library` 中。

竖屏输出沿用冻结的 320×180 引擎画布。在 Docker 合成时按 8 倍最近邻放大、居中裁到 810×1440，再按竖屏画面烧录字幕。镜头设计时保留人物与道具的中央可见区域。
