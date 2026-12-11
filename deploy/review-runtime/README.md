# review-runtime 配置的正式保存与恢复

`E:\AnimationLab\review-runtime` 是宿主机上的评审运行器（Python L1 质检）。它不是 Git 仓库，但它的配置决定评审能不能访问正确的视频服务，因此仓库保存一份**可复现的模板 + 应用脚本**：

| 文件 | 作用 |
|---|---|
| `deploy/review-runtime/review.config.template.json` | 正式模板，只含 `{{RUNTIME_ROOT}}` / `{{ANIMATION_LAB}}` 占位符，无绝对路径、无凭据 |
| `tools/deploy/Apply-ReviewRuntimeConfig.ps1` | 渲染模板 → 应用（自动 `.bak.<时间戳>` 备份）或 `-Check` 只比对 |

## 视频服务契约（8102）

| 项 | 值 |
|---|---|
| 评审 `base_url` | `http://127.0.0.1:8102` |
| 发布者 | `compose.yaml` 的 `studio-video.ports = 127.0.0.1:8102:8102` |
| 绑定范围 | 仅宿主回环，不对外网发布 |
| 容器内部调用 | `http://studio-video:8102`（studio 容器变量 `STUDIO_VIDEO`） |
| legacy `video-service` | 必须 `exited` + `restart=no`，禁止抢占 8102 |
| 评审写盘根 | `E:\抖音流水线\.studio-runtime\video`（与 `studio-video` 的 `/data` 挂载一致） |

## 用法

```powershell
# 只比对，不写盘（doctor 之外的人工核对）
pwsh -File tools/deploy/Apply-ReviewRuntimeConfig.ps1 -Check

# 应用（会先备份原配置）
pwsh -File tools/deploy/Apply-ReviewRuntimeConfig.ps1

# 换机器或换盘符时显式指定根
pwsh -File tools/deploy/Apply-ReviewRuntimeConfig.ps1 -RuntimeRoot 'E:\抖音流水线' -AnimationLab 'E:\AnimationLab'
```

改完配置不需要重启服务：`review.cmd` 每次运行都会重新读取 `config/review.config.json`；只有 `studio-video` 的端口发布变化才需要 `docker compose up -d studio-video`。

## 恢复顺序

1. 确认 `docker port douyin-studio-studio-video-1 8102/tcp` 返回 `127.0.0.1:8102`。
2. `pwsh -File tools/deploy/Apply-ReviewRuntimeConfig.ps1 -Check` 必须 `CHECK OK`。
3. `curl http://127.0.0.1:8102/health` 返回 `service=video-service`。
4. 跑一次评审（`review.cmd` 或 L1 用例），确认新产物写入 `E:\抖音流水线\.studio-runtime\video\analysis\review\`，C 盘无新增。

## 不做什么

- 不把 `review-runtime/out` 的历史报告、fixtures、模型或运行数据库提交进仓库。
- 不在模板里写任何令牌、Cookie、密钥；评审运行器本身不需要鉴权令牌。
