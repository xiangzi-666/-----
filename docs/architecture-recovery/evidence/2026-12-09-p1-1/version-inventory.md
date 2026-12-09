# 版本清单（T1-1）

机器口径：`stack/versions.json`。本文件是人读摘要；doctor 只信实际运行值。

| 组件 | 锁定值 | 实际核对 | 状态 |
|---|---|---|---|
| 宿主 Node | `24.16.0`，`C:\Program Files\nodejs\node.exe` | `v24.16.0` | PASS（实测） |
| 容器 Node | `26.13.0`，studio 与 n8n 容器 | 无法读取 | BLOCKED（Docker 引擎不可达） |
| n8n | `3.4.4` | 无法读取 | BLOCKED（同上） |
| n8n 镜像 | `docker.n8n.io/n8nio/n8n@sha256:239af82b5092901ccf086942e1312a535faf6e329053ba653dad310eba119d19` | 无法读取 | BLOCKED（同上） |
| Python | `3.13.16`，`E:/AnimationLab/.venv-contracts/Scripts/python.exe` | `Python 3.13.16` | PASS（实测） |
| 工作流基线 | 19 条（active + inactive） | 0 条已导出 | BLOCKED（Docker 引擎不可达） |
| 工作流标签 | `n8n-workflows-2026-12-09` | 未创建 | BLOCKED（依赖导出完成） |

实际环境差异：当前官方 `E:/抖音流水线/studio/.env` 只列 `DIRECTOR_API_TOKEN`，未列 `REVIEW_RUNNER_TOKEN`；备份容器配置中出现过该键，但本任务不读取、不打印、不轮换其值。恢复前 8791 无法完成带 token 的启动，属于环境配置差异，记录但不擅自修改。

错误注入验证：`T1_INJECT_HOST_NODE_VERSION=99.99.99` 后 `stack-versions.mjs` 报 `host_node_version` FAIL（证据 `versions-injection.json`）。其余注入变量见 `stack/versions.json.injection_env`。

运行时配置差异不擅自升级/降级：本轮只锁定与诊断，不自动升级 Node/n8n/Python，也不改全局依赖。
