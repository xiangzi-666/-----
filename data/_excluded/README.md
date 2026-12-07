# 未复制内容说明

本目录不存放数据，只说明为什么有些外部内容没有进入 `data`。

| 内容 | 原位置 | 大小 | 不复制原因 |
|---|---|---|---|
| 工具链 | `E:\AnimationLab\tools` | 441.81 MB / 221 文件 | Godot/FFmpeg 等二进制工具，不是业务数据；版本与安装位置应独立管理 |
| n8n 运行库 | `D:\docker\n8n` | 8.13 MB / 8 文件 | SQLite 内含凭据密文；按项目规则不把运行数据库当普通快照复制 |
| PostgreSQL 卷 | Docker volume `pg-local` | 未统计 | 当前无业务表；命名卷不适合直接复制 |
| 服务源码/镜像 | `new-chat-2`、`new-chat-3` | — | 模块源码已有交付快照；本目录只收运行数据 |
| 容器临时文件 | Docker `/tmp`、video-service `temp` 的运行中部分 | — | 易变，已复制 19:32 的快照到 `data/video-service/data/temp` 和 `data/asset-service/temp` |

n8n 的工作流定义已导出到：

`02_模块交付\n8n\工作流导出_2026-12-07.json`

如果确需把 n8n 运行库也纳入项目，应先停 n8n、用 SQLite 备份命令生成一致性副本，再放入受控目录并限制访问；不要直接复制运行中的 `database.sqlite`。
