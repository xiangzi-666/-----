# legacy video-service / studio-video 重复服务盘点

盘点时间：2026-12-09 21:10–21:15 +0800。**本任务未停止任何容器**（受 `startup-table-ready` 握手约束），本文件为停机前只读对比。

## 当前运行态（实测）

| 检查 | 结果 |
|---|---|
| `docker version` / `docker ps -a` | 失败：`failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine`，守护进程不可用 |
| `Get-Process Docker*` | 无 Docker 进程 |
| 监听端口 8787 / 8790 / 8102 | 均无监听（curl 000） |
| 8787 `/api/health`、`/api/health/layers` | 连接失败 |

因此“当前容器状态”无法由 Docker 实测；以下状态来自 P0 快照与 `compose.yaml`，均标注来源。T1-1 故障注入/重启窗口结束前不做共享环境验收，也不自行启动 Docker。

## 拓扑对比

| 项 | legacy `video-service`（宿主） | `studio-video`（ compose 服务 `douyin-studio-studio-video-1`） | 8790 `studio-integ-20261209` |
|---|---|---|---|
| 镜像 | `video-service:1.0.0` | `video-service:1.0.0`（`compose.yaml:46-57`） | `sha256:239af82...`（历史快照） |
| 历史状态 | `up_healthy`（`docs/architecture-recovery/services.json`，P0 前快照） | `up_healthy`（同上）；P0 `health-8787.json` 中 video ready | running（P0 快照 `container-8790.before-reswitch.json`） |
| 端口 | `127.0.0.1:8102` | 容器内 8102，未发布宿主端口；网络 `n8n-net` | `127.0.0.1:8790` → 容器 8787；网络 `n8n-net` |
| 数据根 | `C:\...\video-service\data`（C 盘 948 条 job） | `E:\抖音流水线\.studio-runtime/video:/data`，`renders:/data/renders:ro` | `/runtime=E:\验收_2026-12-09\runtime`，并读写挂 `.studio-runtime/jobs|renders|video` |
| 调用方 | review-runtime `base_url=http://127.0.0.1:8102`；ops/脚本与旧取证脚本 | 8787 `STUDIO_VIDEO=http://studio-video:8102`；8787 健康检查依赖其 healthy | 浏览器/人工验证实例 |
| 重启策略 | 当前不可实测；历史文档记为独立宿主容器，未纳入正式启动表 | `unless-stopped`（compose） | `no`（P0 快照，见 `container-snapshots-summary.txt`） |
| 挂载 | C 盘历史证据目录（只读保留） | 见上，正式 runtime 数据 | 同时写正式 runtime（违反“只读验证”约束，需停） |

## 产物 / 证据格式对比

| 维度 | legacy（C 盘） | studio-video → 8787 正式 runtime |
|---|---|---|
| 技术质检 | `analysis/review/<id>/quality-check.json`，顶层键 `checks,input,media,notes,status,thresholds` | `<job>/quality-review.json`，顶层键 `schema_version,artifact,layers,validation,verdict,issues,hard_fail,...` |
| L1 评审 | `contact-sheets/`、`full/`、`keyframes/`、`scenes/` 图片目录 | `<job>/review/l1/review.json`、`review.md`、`review.sidecar.json`、`review.config.generated.json` 与日志 |
| 证据索引 | EV-007～EV-029 仍指向 C 盘绝对路径（历史引用） | `<job>/review-evidence.json` 含 EV-001～EV-032、`base_dir`、`counts`、`missing` |
| 健康接口 | `/health`、`/version` 等（历史调查记录） | 同一镜像同接口能力；8787 通过容器 DNS `studio-video:8102` 调用 |

结论：两套服务使用同一镜像 `video-service:1.0.0`，接口能力同源；正式链路已由 `studio-video` 产出 `quality-review.json` / `review-evidence.json` / `review/l1/` 全套证据，格式比 legacy 的 `quality-check.json` 更完整，可替代 legacy 作为正式证据源。历史 C 盘证据与 EV 路径保留原样，不批量改写。原始 schema 输出见 `video-evidence-schema-compare.txt`。

## 停机执行情况（22:03 +0800，已执行且可回滚）

动态握手通过、且确认 8787/8790 两库均无非终态 job 后执行：

```powershell
docker stop video-service   # 输出 video-service，exit 0
```

实测停机前：容器 Id `4834dd3e0f02da9a4792fc8bc859c858eb68edfd8940311ad193a06d60f6b00d6`，镜像 `sha256:d39de95a501eaa03a17ad594c839c85613357ae49377b377ce42a74d5945fcef`，绑定 `127.0.0.1:8102`，重启策略 `unless-stopped`，StartedAt `2026-12-09T13:24:22.205851295Z`。

停机后：`Status=exited (143)`，容器 Id / 镜像 / StartedAt 不变；`curl 127.0.0.1:8102/health` 返回 000；8787 `/api/health/layers` 仍 `ready=true`、`blockedServices=[]`。原始 inspect 留在本机 D 盘，脱敏副本见 `video-service-pre-stop-inspect.redacted.json`、`video-service-post-stop-inspect.redacted.json`；真实输出见 `stop-execution.txt`。

保留容器与镜像 tag `video-service:1.0.0`，不删除容器/镜像/历史数据。回滚：`docker start video-service`（原重启策略 `unless-stopped` 保持不变，容器未删除）。

## 端口调用方风险与 compose 变更申请

legacy 停止后，`review-runtime` 的 `base_url=http://127.0.0.1:8102` 将失去宿主入口。已将“发布 `studio-video` 到 `127.0.0.1:8102`”作为变更申请写入 `compose-change-request.md`，**由 T1-1 实施**，本任务未改 `compose.yaml`。
