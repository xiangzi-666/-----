# 制作台交付审查

## 配音实跑复核（2026-12-08 CST）

`.studio-runtime/voice-verification.json` 记录的状态为 `passed`，起止 10:27:52 至 10:30:29。复核时 `GET /api/health` 返回 `200`，asset、video、render、portrait、tts 五个服务均为 `ready`。

四条实跑全部 `succeeded`，各自 7 个阶段（direct、review、compile、render、voice、compose、quality）均无失败，`quality.json` 判定 `pass`，8 项技术检测全通过；n8n 执行号依次为 48、49、50、51。

- 试镜 `b106bb05-5ae3-45e0-8aa1-9b22b7531fc9`：2 句台词，320×180、300 帧、10.0 秒，配音 2 次调用，成片 100,947 B。[10 秒试镜](http://127.0.0.1:8787/#run/b106bb05-5ae3-45e0-8aa1-9b22b7531fc9)
- 逐句返工 `46e3c655-fcb1-4b6a-b6c3-02cbbc39746b`：以试镜为父任务，只改第 2 句（“再确认一下。”→“再看一眼。”）。配音仅 1 次调用，第 1 句 `voice-1.wav` 与前次 SHA256 前缀同为 `9A0DB2192858E94C2EB1C28A`，第 2 句哈希已变，返工按句生效。[返工成片](http://127.0.0.1:8787/#run/46e3c655-fcb1-4b6a-b6c3-02cbbc39746b)
- 竖屏样片 `7c0273c0-2471-4319-b9c1-eb719177ccd7`：以无声竖屏样片 `b065085a` 为父任务导入导演 DSL，3 句台词，900 帧、30.0 秒，输出 810×1440，配音 3 次调用，字幕 3 条、末条止于 22.02 秒，重复帧 0.11%。[竖屏成片](http://127.0.0.1:8787/#run/7c0273c0-2471-4319-b9c1-eb719177ccd7)
- 重启探针 `75c06478-288f-4f44-ac72-0cfb6b96f801`：`docker compose --profile voice restart studio-tts` 之后等 health 中 tts 重新 `ready` 再发起，1 句台词、1 次调用，320×180、300 帧、10.0 秒，成片 103,598 B。[重启后成片](http://127.0.0.1:8787/#run/75c06478-288f-4f44-ac72-0cfb6b96f801)

四条成片的 `GET /api/jobs/{id}/files/final.mp4` 加 `Range: bytes=0-15` 均返回 `206`、`video/mp4`，正文以 `ftypisom` 开头，与 `Content-Range` 中的总长度一致。

**范围限制**：四条本次只新建了 voice、compose、quality 三个阶段；`render` 阶段沿用父任务的帧目录与哈希（`renders/0dbf74cf…`、`renders/b065085a…`，哈希 `63d521fa…`、`b36c45d4…`），阶段时间戳仍是 2026-12-07 19:20 与 19:39。所以本节验证的是配音接入、逐句返工、竖屏合成与重启后模型重载，不是一次新的 Godot 渲染。浏览器布局复核仍受访问许可限制，第二版生产资产仍缺，两项边界照旧。

**WeText 归一化回退（已确认）**：`wetext==0.0.4` 已安装，但 CosyVoice 构造 `Normalizer` 时需要从 ModelScope 拉取 `pengzhendong/wetext`。容器日志在 02:24:48 和 02:29:48 两次以 `403`、`Authentication token does not exist` 失败，随后记录 `no frontend is avaliable`，`frontend.py` 的兜底分支把 `text_frontend` 置空，只保留 `replace_blank`、`remove_bracket` 等规则清理，跳过 WeText 归一化。影响限于文本归一化：四条成片的音轨、字幕时间轴与技术质检均正常，但数字、符号的口语化扩展没有生效，直到该模型在本地缓存后才可恢复。

## 操作验证

- 以 n8n 执行 39 验证项目 10 秒试镜。渲染 300 帧，合成 H.264、320×180、30 fps 的画面版，技术质检通过。修复 Windows 工作进程误用 PowerShell 5.1 后，从失败的渲染步骤恢复。编译步骤的原有记录保留。
- 同时提交两份相同任务 ID 的请求，在渲染时取消，再从网页后端接口续跑。n8n 执行 44 转为 45，复用原有编译结果并成功出片。
- 主动在渲染期间重启 n8n。旧执行 46 被识别为中断，恢复后的执行 47 复用了原编译结果并通过质检。
- 以 n8n 执行 43 验证《灯亮之后》画面版。三个镜头共 900 帧，输出 810×1440、30 fps、30 秒，技术质检通过。前两次质检暴露了竖屏留黑边和长时间画面变化过小的问题。调整为真正的居中裁切和适合竖屏的取景后复核了六帧。第 132 帧的按钮接触沿用项目契约。
- 在线备份制作台及 n8n SQLite，两个副本通过 `PRAGMA quick_check`。用独立本机端口打开恢复副本，读取旧任务和 MP4，字节范围请求实际返回 206。备份位于 `.studio-runtime/backups`。
- 使用项目既有音轨单独验证视频服务的编码、配音轨和中文硬字幕。试镜输出 10 秒，音画同步、解码和字幕等八项技术检测全部通过。
- 摄入真实生产索引中的角色、道具、场景共三个资产，缩略图接口均可读。三个生产可用资产目前都只有 `@1`，没有通过交付校验的第二版本可供替换验收。

## 独立审查与界面改动

- CBC 审查了视频路径、超时和拒绝假成功的判据。实跑验证了视频容器的分层挂载。合成会校对真实帧数，质检未通过时保留报告和成片并显示失败。已接受的视频服务任务编号会保留，恢复时可重新查询。
- CBC 还检查了首次使用、切换页面和逐句返工。配置缺失时默认可直接跑试镜，保留页面内草稿，台词返工用源句索引和音色签名确定哪些音频可以复用。
- 豆包核对了 CosyVoice 实际依赖及模型下载进度，指出基础镜像缺少 `libgomp`。系统依赖通过 Docker 从官方源下载并提取到 E 盘。
- CosyVoice 权重从官方源直接下载成功。Docker 中的 PyTorch `2.3.1+cu121` 实际完成了 CUDA 张量计算，确认能使用本机 RTX 4060。
- 界面参考 n8n 的状态筛选与失败恢复、Kitsu 的预览时间点和历史版本，以及 Descript 的按句试听与重生成。[n8n 执行记录](https://docs.n8n.io/workflows/executions/all-executions/) · [Kitsu 审片](https://kitsu.cg-wire.com/guides/review-publishing/review/) · [Descript 局部重生成](https://help.descript.com/hc/en-us/articles/17676714027533-Using-Regenerate-to-fix-smooth-out-any-jumpy-abrupt-or-awkward-audio)

## 制作台可用性复核

- 制作页在未配置外部配音且本地 TTS 未就绪时，提示可留空台词先完成无声试镜，并提供服务设置入口。
- 运行页指出失败阶段，提示哪些合成结果或画面已保留。默认使用原模型设置继续，另可仅对未完成阶段应用最新模型设置。
- `node --check studio/public/app.js` 通过。对 `http://127.0.0.1:8787` 发出 `GET /`、`GET /app.js`、`GET /api/resources`、`GET /api/jobs` 和 `GET /api/health` 均返回 `200`。`/app.js` 响应包含新提示和重试选项。
- 对两条运行各自的 `/api/jobs/{id}/files/final.mp4` 发送 `GET` 和 `Range: bytes=0-15`，均返回 `206`、`video/mp4` 及 MP4 文件头 `ftyp`。这两条样片无台词，本节验证覆盖源码语法和 HTTP 接口。[10 秒试镜](http://127.0.0.1:8787/#run/c460eb87-b361-4706-9f70-33a147fab974) · [《灯亮之后》](http://127.0.0.1:8787/#run/b065085a-b095-447a-ba50-8f0af955a386)

## 验收边界

- 浏览器自动化对本机地址的访问未获批准。验证了网页和脚本的 HTTP 入口、静态检查、素材预览接口和真实 n8n 作业。浏览器内的鼠标、键盘与布局体验仍待实际复核。
- 本地正式导演与复核需要各自保存兼容 API 的地址和模型。试镜可使用项目原有 DSL。《灯亮之后》的分镜方案来自豆包 CLI，按照引擎约束修订后导入渲染。
- CosyVoice 的依赖和权重下载、启动检查和有声样片验收通过 `.studio-runtime/voice-verification.json` 跟踪。保留报告中的状态和错误作为交付依据。
- **2026-12-08 配音验收结论**：`.studio-runtime/voice-verification.json` 总体状态 `passed`，起止 10:27:52–10:30:29；四条实跑全部 `succeeded`、质检全通过，重启 `studio-tts` 后 `tts.ready` 为 `true`，无脚本错误。[试镜（2 句）](http://127.0.0.1:8787/#run/b106bb05-5ae3-45e0-8aa1-9b22b7531fc9) · [逐句返工（2 句）](http://127.0.0.1:8787/#run/46e3c655-fcb1-4b6a-b6c3-02cbbc39746b) · [竖屏样片（3 句）](http://127.0.0.1:8787/#run/7c0273c0-2471-4319-b9c1-eb719177ccd7) · [重启探针（1 句）](http://127.0.0.1:8787/#run/75c06478-288f-4f44-ac72-0cfb6b96f801)。该结论只覆盖配音接入与重启恢复，画面沿用父任务帧，浏览器布局复核与第二版生产资产两项边界不变。
