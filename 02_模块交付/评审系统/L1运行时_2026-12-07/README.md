# AnimationLab Review Runtime (L1)

独立审片系统的 **L1 程序化技术评审运行时**。它把现有 `video-service` 的分析能力接成一条可执行的评审流水线，输出符合 `review-report/1.0.0` 的报告、关联信息 sidecar 和证据索引。

当前只实现 L1：**不接多模态模型，不做语义/审美判断，不做 OCR，不重新实现任何 FFmpeg 编码、视频分析或 QC 阈值**。所有检测都由现有 `video-service` 完成。

## 1. 快速开始

前置条件：

- `video-service` 已运行（默认 `http://127.0.0.1:8102`，`/health` 返回 `ok`）
- Python 3.11+，**无第三方依赖**（仅标准库）

```powershell
cd E:\AnimationLab\review-runtime

# 评审 29 秒成片，含 keyframes / contact-sheet 证据包
.\review.cmd review --input "E:\抖音流水线\03_证据\成片\final-compose_29s.mp4" `
  --profile final-cut-29s `
  --work-id W-2026-1207-29S `
  --request-id REQ-L1-29S-001 `
  --preview-ref "preview://final-compose_29s.mp4" `
  --with-evidence
```

也可以直接 `python -m review_runtime review ...`（需要把本目录加入 `PYTHONPATH`，`review.cmd` 已处理）。

退出码：

| 退出码 | 含义 |
| --- | --- |
| 0 | `pass`，技术检查通过 |
| 1 | `conditional_pass`，无 blocker/critical，但有 major |
| 2 | `fail`，存在 blocker/critical |
| 3 | 配置/运行错误（服务不可用、路径无法映射、报告不合 Schema 等） |

产物写到 `out/<时间戳>_<profile>_<report_id 前 8 位>/`：

- `review.json`：`review-report/1.0.0`，可直接给 n8n / 后续 L2 消费
- `review.sidecar.json`：关联信息、路径映射、作业 ID、覆盖范围、证据路径
- `review.md`：人读摘要

## 2. 路径映射（Windows ↔ /data）

`video-service` 只接受 `/data` 下的**相对路径**，且会拒绝绝对路径、盘符和 `..`。运行时用显式挂载表转换，不靠字符串拼接猜路径：

| Windows | 容器内 | 模式 |
| --- | --- | --- |
| `E:\AnimationLab\renders` | `/data/renders` | 只读 |
| `...\new-chat-3\video-service\data` | `/data` | 读写 |

规则：

1. 文件在挂载点下 → 取相对路径，例如
   `E:\AnimationLab\renders\a\b.png` → `renders/a/b.png`
2. 文件不在任何挂载点下（例如 `E:\抖音流水线\...`）→ 以 `sha256` 前缀复制到
   `data\videos\review-staging\`，再传 `videos/review-staging/...`。
   原文件不改动；重复运行复用同一份 staging 副本。
3. 报告里的证据路径同时记录 `service_path` 与 `windows_path`，便于人工打开。

挂载表在 `config/review.config.json` 的 `mounts`，按 Windows 路径长度优先匹配，新增挂载点不需要改代码。

## 3. 调用的现有接口

| 接口 | 用途 | 是否必需 |
| --- | --- | --- |
| `/health` | 服务版本、FFmpeg 版本 | 是 |
| `/analysis/metadata` | 流信息、字幕流计数、probe 兜底 | 否 |
| `/quality/check` | 解码完整性、fps、时长、黑帧、冻结、重复帧、音画同步、字幕时间轴 | 是 |
| `/analysis/scenes` | 场景切点、镜头时长 | 否（失败则降级） |
| `/analysis/full` | 运动、亮度、音频静音/响度、关键帧、联系表 | 否（失败则降级） |
| `/analysis/keyframes` | 均匀关键帧证据（`--with-evidence`） | 否 |
| `/analysis/contact-sheet` | 12 格联系表证据（`--with-evidence`） | 否 |

`quality/check` 是唯一硬依赖：没有 probe 就无法生成符合 Schema 的报告，失败时退出码 3。其余作业失败会记入 sidecar 的 `coverage.degraded_jobs`，报告继续生成。

## 4. 评审项与规则

| 检查 | 判定 | 规则 ID | 默认级别 |
| --- | --- | --- | --- |
| 解码完整性 | `quality.decode` | `RULE-FORMAT` | blocker |
| 分辨率 | 与 profile 期望比对 | `RULE-RES` | blocker |
| 显示宽高比 | 与期望比例比对 | `RULE-DAR` | blocker |
| 帧率 | 与期望比对（容差 1%） | `RULE-FPS` | critical |
| VFR | 帧数 vs 时长×帧率 | `RULE-VFR` | major |
| 总时长 | 硬容差 1.0s / 软容差按 profile | `RULE-DUR` / `RULE-DUR-WARN` | critical / major |
| 总帧数 | 与期望比对（默认 ±1 帧） | `RULE-FRAMES` | major |
| 黑帧 | `blackdetect` 区间；≥1.0s 为 blocker | `RULE-BLACK` | blocker |
| 冻结 | `freezedetect` 区间；≥2.0s 为 critical | `RULE-FREEZE` | critical |
| 场景切换 | 与 `expected_scene_count` 比对、过短镜头 | `RULE-SHOT` / `RULE-SHOT-SHORT` | major / minor |
| 音轨缺失 | 规范要求但无音轨 | `RULE-AUDIO-MISSING` | critical |
| 音画同步 | 漂移 >100ms | `RULE-SYNC` | critical |
| 静音 | ≥1.5s，或全片静音占比 >90% | `RULE-SILENCE` | critical |
| 响度 / 削波 | 平均 < -50 dBFS / 削波采样超限 | `RULE-LOUDNESS` / `RULE-CLIPPING` | major / minor |
| 字幕 | 要求字幕流但缺失；外挂字幕时间轴问题 | `RULE-SUB` | blocker |
| 画面运动 | 静止帧占比 >95% | `RULE-VISUAL-STILL` | major |
| 近乎全黑 | 亮度最低 <0.02 且无黑场区间 | `RULE-VISUAL-DARK` | major |
| 重复帧 | 重复比例超 profile 阈值 | `RULE-DUPLICATE` | info/minor |

所有问题都带：

- `location.time_start_ms/time_end_ms`
- `location.frame_start/frame_end`（按实际 fps 换算，结束帧为闭区间）
- `location.shot_id`（有场景信息时，`S00` 起）
- `evidence.rule` 与检测器原始指标

### 严重级别策略

`verdict` 的判定：

- 有 blocker/critical → `fail`，`technical_pass=false`
- 只有 major → `conditional_pass`
- 否则 → `pass`

像素动画的“设计定格”是合法表达，因此 `final-cut-29s` profile 把冻结 2s 以上降为 `major + needs_human=true`，冻结检测阈值放宽到 3s；`fixture-320x180-30fps` 保持 `critical`，用于证明检测本身有效。这条差异写在 sidecar 的 `policy` 里，可审计。

未提供 `shot-manifest` 时，运行时不会假装知道“这个黑场是不是转场设计”，只会按 profile 的级别上报并标记 `needs_human`。

## 5. Profile 配置

`config/review.config.json`：

```json
{
  "profiles": {
    "final-cut-29s": {
      "expect": {
        "width": 960, "height": 540, "fps": 30.0,
        "duration_seconds": 29.0,
        "duration_tolerance_seconds": 0.15,
        "duration_hard_tolerance_seconds": 1.0,
        "frame_count": 870,
        "require_audio": true
      },
      "quality_thresholds": { "...": "原样传给 /quality/check" },
      "scene_threshold": 15.0,
      "policy": { "freeze_over_hard": "major", "allow_holds": true }
    }
  }
}
```

- `quality_thresholds` **不复制检测逻辑**，只作为 `/quality/check` 的阈值覆盖参数透传。
- `scene_threshold`：像素画低对比硬切用 15.0；默认 27.0 在 29s 成片上会漏掉全部切点（实测 27.0 只报 1 个场景，15.0 报 7 个）。
- 单次运行可用 `--expect-*` 覆盖 profile，不写回配置。

## 6. 命令

```text
review.cmd review --input <视频> [选项]

  --profile <name>            配置中的 profile，默认 final-cut-29s
  --work-id <id>              n8n work_id，写入 sidecar
  --request-id <id>           本次请求 id，缺省自动生成
  --preview-ref <ref>         预览引用，缺省用 service 路径
  --project-id <id>           导演项目 id
  --artifact-type previz|final_cut
  --gate gate_a_previz|gate_b_final
  --subtitle <srt/ass/vtt>    外挂字幕，参与 time line 校验
  --with-evidence             追加 keyframes + contact-sheet
  --out-dir <dir>             指定输出目录
  --expect-width/height/fps/duration/frames
  --require-audio / --no-require-audio
  --quiet                     只输出结果 JSON 一行
```

辅助命令：

```powershell
.\review.cmd config      # 打印生效配置、挂载表
.\review.cmd profiles    # 列出 profile
```

## 7. 报告与 sidecar

`review.json` 严格使用 `review-spec/02-review-report.schema.json`，**未修改 Schema**。L1 阶段：

- `technical.checks` 与 `issues` 相同，仅含 L1 问题
- `aesthetic_scores` 为空对象（L2/L3 尚未接入）
- `hard_fail.items` 为 blocker/critical 问题
- `verdict.technical_pass` 只代表技术通过，不代表审美通过

`review.sidecar.json` 记录 Schema 不允许承载的关联信息：

```json
{
  "sidecar_schema": "1.0.0",
  "report_id": "...",
  "work_id": "W-2026-1207-29S",
  "request_id": "REQ-L1-29S-001",
  "preview_ref": "preview://final-compose_29s.mp4",
  "artifact": { "sha256": "...", "path_service": "videos/review-staging/...", "transport": "staged" },
  "video_service": { "version": "1.0.0", "jobs": [ ... ] },
  "path_mapping": { "source": { ... }, "mounts": [ ... ] },
  "coverage": { "completed": [ ... ], "skipped": [ ... ], "degraded_jobs": [] },
  "scene_summary": { "scene_count": 7, "cuts": [ ... ] },
  "evidence": [ { "role": "contact_sheet_evidence", "service_path": "...", "windows_path": "..." } ],
  "review": { "schema_valid": true, "schema_errors": [] }
}
```

## 8. 测试

```powershell
# 1) 生成/更新异常样本（只画 PNG 帧 + 静音 WAV，编码仍由 video-service 完成）
python tests\make_fixtures.py --force

# 2) 正向 29s + 6 个异常样本，逐项断言规则、级别与帧定位
python tests\run_tests.py
```

测试产物：

- `docs/TEST_REPORT.md`
- `out/test-runs/results.json`
- `out/test-runs/<case>/review.json`

异常样本位于
`...\video-service\data\videos\review-fixtures\`：

| 样本 | 注入 |
| --- | --- |
| `bad_black.mp4` | 1.0–2.5s 纯黑（1.5s） |
| `bad_freeze.mp4` | 2.0–9.0s 完全定格（7s） |
| `bad_short.mp4` | 实际 6s，时间线要求 10s |
| `bad_fps.mp4` | 15fps，规范 30fps |
| `bad_resolution.mp4` | 640×360，规范 320×180 |
| `bad_silent_audio.mp4` | 有音轨但数字静音 6s |

## 9. 故障排查

| 现象 | 处理 |
| --- | --- |
| `video-service is not healthy` | 检查 `docker ps` 与 `http://127.0.0.1:8102/health` |
| `is not under any declared mount` | 正常路径下会自动 staging；若报错检查 `staging.windows_dir` 是否可写 |
| `path escapes data root` / `invalid input` | 挂载表配错，确认 `container_root` 以 `/data` 开头 |
| 作业长时间 `running` | 任务串行执行；用 sidecar 里的 job_id 查 `/jobs/{id}`，不能用就 `POST /jobs/{id}/cancel` |
| 报告 Schema 校验失败 | 运行时会直接退出 3，并打印 `schema_errors`；这是程序缺陷，不要绕过 |
| 29s 场景数只报 1 | profile 的 `scene_threshold` 被改回 27.0；像素画用 15.0 |

## 10. 边界（明确不做）

- 不安装 Qwen / Ollama / vLLM，不调用任何多模态模型
- 不修改 `video-service`、Codex Agent、n8n
- 不自行解码视频、不自行算黑帧/冻结/音频指标
- 不做烧录字幕 OCR、不做坏帧/绿帧逐帧扫描（video-service 无此指标）
- 不做 LUFS 伪造：只有 dBFS 就只报 dBFS
- 不做口型级音画同步，只做时长级

这些缺口都写进 sidecar 的 `coverage.skipped`，不会在报告里假装已检查。
