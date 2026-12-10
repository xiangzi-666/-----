# 抖音流水线

抖音 AI 动画生产系统（n8n + Godot 2D + video-service + CosyVoice + 导演 Agent），本地使用，制作台入口 `http://127.0.0.1:8787`。

## 当前状态（2026-12-09，P0 完成后）

**当前唯一基线以 `docs/architecture-recovery/11_P0_正式基线收敛验收_2026-12-09.md` 为准；P1 起的执行计划以 `docs/architecture-recovery/13_架构计划修订_2026-12-09.md` 为准；任务卡/依赖/并行窗口/共享文件锁以 `docs/architecture-recovery/08_并行开发任务与AI分工.md` §8.2 为唯一映射，`tasks.json` 是执行任务卡。P1-0/P1-1/P1-5 的启动条件、文件边界和回滚见 `15_P1_开工卡_2026-12-09.md`；任务计划校验用 `node docs/architecture-recovery/verify/validate-tasks.mjs`（必须通过）。**

8787 与 8790 均已挂载 main 工作区 `studio/`；候选基线 `e9b9273` 已并入 main（合并提交 `713057a`）；旧 `final-merge` 容器以 `studio-integ-20261209-rollback` 停止保留。

以下为 **2026-12-08 历史交接快照**，保留作追溯，不再代表当前版本。

| 模块 | 状态 | 日期 | 证据文件 |
|---|---|---|---|
| 导演 Agent（导演创作） | 实测通过：导演任务 → 可编译 DSL（540 帧） | 2026-12-08 | `07_独立验收_2026-12-08/evidence/agent_result_v1.json` |
| 正式生产（方案 → 成片） | 链路通过（18s 竖屏成片，质检全 pass） | 2026-12-08 | `07_独立验收_2026-12-08/成片_18s竖屏_71aed8b2.mp4` |
| 镜头级返工 | 未通过（上下文超限 / DSL 帧重基 / JSON 截断） | 2026-12-08 | `07_独立验收_2026-12-08/evidence/rework_simple_failed.json` |
| CosyVoice 配音 | 未实跑，健康口径待区分 | 2026-12-08 | `05_导演工作台V1/12_未完成事项与下一阶段清单.md` |
| n8n 调度 | 运行态已核对（11 条工作流） | 2026-12-08 | `05_导演工作台V1/06_n8n工作流清单.md` |

### 阻断项（12-08 独立验收结论：不予合并）

| 编号 | 问题 | 处理状态 |
|---|---|---|
| P0-1 | n8n API JWT 曾明文入库且未轮换 | 未处理（需轮换密钥） |
| P0-2 | 运行 SQLite 数据库与日志入库 | 已处理（`data/` 停止跟踪） |
| P0-4 | 默认 compose 不能独立启动导演链路 | 已修复（compose 注入导演环境变量） |
| P0-5 | 正式生产不校验方案确认与 DSL 归属 | 已修复（生产校验） |

## 目录

| 目录 | 内容 |
|---|---|
| `00_总控` | 总控与交接文档 |
| `01_基线` | v1.2 合并方案 docx |
| `02_模块交付` | 素材/视频/Godot/评审/n8n/抖音CLI 交付 |
| `03_证据` | 服务快照、执行记录、成片 |
| `04_数据位置` | 数据迁移说明与原件指针 |
| `05_导演工作台V1` | 工作台设计、接口契约、回归、未完成清单 |
| `06_n8n调度` | n8n 工作流与调度适配器 |
| `host` | 宿主机服务管理器（`services.json` 登记表、`HostServices.ps1`、登录自启） |
| `07_独立验收_2026-12-08` | 独立验收报告与证据 |
| `data` | 全量运行数据副本（不跟踪） |
| `studio` | 制作台代码（入口 :8787） |
| `_archive` | 已归档文档 |

## 启动方式

整栈（制作台容器 → 渲染 → 配音预热 → 本地模型 → 导演 Agent → ops 调度）：

```powershell
pwsh -File Start-Stack.ps1
```

只做体检不启动：`pwsh -File Start-Stack.ps1 -CheckOnly`。启动顺序、端口与数据归属、恢复工作流和分层验收命令见 [运行与恢复说明](06_n8n调度/docs/运行与恢复说明.md)，制作台细节见 [制作台说明](studio/README.md)。

## 宿主机服务（渲染 / 模型 / 导演 / 评审 / 调度）

Windows 重启或重新登录后，宿主机五个常驻服务由统一管理器拉起，不再手工逐个启动：

```powershell
pwsh -File host\HostServices.ps1 status     # 分层状态：进程 / 监听 / HTTP ready / 依赖
pwsh -File host\HostServices.ps1 health     # 完整健康检查（退出码 0 = 全健康）
pwsh -File host\HostServices.ps1 start      # 幂等启动（已健康则跳过，不产生重复进程）
pwsh -File host\HostServices.ps1 restart -Only ops
pwsh -File host\HostServices.ps1 verify     # 登记表/重复进程/端口归属/无容器操作自检
```

登录自启由计划任务 `DouyinStudio-HostServices` 承担（当前用户登录后延迟 90 秒，Retry 3 次）；注册/查看/注销见 `host\Register-HostAutostart.ps1`。管理器只做宿主机进程，`container_lifecycle_ops: forbidden`，不会执行任何 `docker compose up/down/restart`。详见 `HOST_SERVICE_MANAGER_REPORT.md`。

## 已归档文档

- `_archive/2026-12-07/`：2026-12-07 的审计报告、项目数据索引、素材服务交付、数据快照等旧文档。
- `_archive/Mac远程连接指南.md`：与项目无关，已移出根目录。
