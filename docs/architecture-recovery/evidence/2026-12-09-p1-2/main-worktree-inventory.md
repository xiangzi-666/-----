# 主工作区未提交成果盘点（R2）

> 盘点对象：`E:\抖音流水线` @ `1a1c0d2`（`integ/arch-docs-e9-20261209`）。**未清理、未回滚、未提交、未部署**。完整 diff 已导出 `main-worktree.patch`（25627 字节，SHA256 前 16 位 `9679D59111A1F98F`）。

## 1. 已修改的 tracked 文件（8 个，179 insertions / 24 deletions）

| 文件 | 工作区 SHA256 前 16 位 | 分类 | 处理 |
|---|---|---|---|
| `compose.yaml` | `A4E9935CC3889E30` | **已包含在统一基点** | 工作区内容与 `a5cf464` 完全一致；只是当前分支 HEAD 落后，不是新成果 |
| `Start-Stack.ps1` | `B1A84AFE19F6620A` | **已被取代/过时** | 引入 `host\HostServices.ps1` 四层健康检查；与 R1“唯一入口 stack.ps1”冲突，不吸收 |
| `Start-Daemon.ps1` | `A87F658829D802F9` | **部分吸收** | PID 指纹、陈旧 pid 清理、CIM 映像+参数校验已吸收；WMI `cmd.exe` 包装未吸收（T1-1 已有 `Resolve-LauncherExe` 选真实 exe，等效且更稳） |
| `studio/Start-Renderer.ps1` | `C3C1F2C5A2FCD310` | **与现有实现重复** | 自写 PID+创建时间+命令行预检；统一规则已在 `Start-Daemon`/`stack.ps1`，保留原文件不合并 |
| `studio/Start-Studio.ps1` | `42FDCA31DECC3609` | **落后于统一基点** | 少了 `ForceRecreate`，worker key 写法更旧；**禁止反向覆盖** |
| `06_n8n调度/启动调度适配器.ps1` | `84999CED6D6A9643` | **有效但重复** | ops 启动前自写 PID 指纹预检；语义与 R3 相同，保留不合并，统一路径由 `Start-Daemon` 覆盖 |
| `06_n8n调度/docs/运行与恢复说明.md` | `36C46ADD1B940D2C` | **过时/已取代** | 旧 Host Service Manager 运行说明；T1-1 的 stack 文档已接管 |
| `README.md` | `AED055B5E3586E1E` | **过时/已取代** | 增加 `host` 管理器与 `HostServices.ps1` 说明；与 R1 新入口不符，不吸收 |

### 补丁安全扫描

- 扫描 `sk-`、`apiKey`、`api_key`、`token=`、`secret=`：未发现真实密钥值；仅出现字段名/变量名（如 `$apiKey = (...).apiKey`）。
- 补丁只含 tracked 文本 diff，不含数据库、日志、模型权重。

## 2. 未跟踪文件/目录

| 路径 | 大小/内容 | 分类 | 处理 |
|---|---|---|---|
| `Docker_二次故障与仓库回归诊断报告_2026-12-09.md` | 报告 | 历史证据 | 保留原处 |
| `Docker_宿主机服务恢复报告_2026-12-09.md` | 报告 | 历史证据 | 保留原处 |
| `HOST_SERVICE_MANAGER_REPORT.md` | 报告 | 历史证据 | 保留原处 |
| `HOST_SERVICE_RECOVERY_REPORT.md` | 报告 | 历史证据 | 保留原处 |
| `MEMORY_AUDIT_REPORT.md` | 报告 | 历史证据 | 保留原处 |
| `VIDEO_SERVICE_MIGRATION_REPORT.md` | 报告 | 历史证据 | 保留原处 |
| `docs/architecture-recovery/evidence/2026-09-hosting/n8n-WF-01-before-20261209.json` | 1 个 JSON | 历史证据 | 保留原处 |
| `host/`（6 文件，约 54KB） | `HostServices.ps1`、`services.json`、`Register-HostAutostart.ps1`、`Autostart.ps1`、2 份日志 | 旧管理器 + 运行日志 | **保留**，不删除、不提交；R1 迁移需要 `Autostart.ps1` 回滚备份 |

## 3. 未推送 infra 分支

- `infra/host-service-manager-20261209` @ `c6656ba`，worktree `E:\抖音流水线\.worktrees\host-services`；远端无同名分支（`origin/infra/host-service-manager-20261209` 不存在）。
- 提交内容为宿主机恢复 / 视频服务迁移 / 服务管理器 / 内存审计四份报告，与主工作区未跟踪报告同源；属于历史证据 + 旧管理器路径，**不纳入 T1-2**，不推送、不合并、不删除。

## 4. 结论

- R2 的“有效成果”是 PID 指纹与陈旧 pid 清理，已最小吸收到 `Start-Daemon.ps1` / `stack.ps1`。
- 旧 Host Service Manager 整套（`Start-Stack.ps1`、README/运行说明、`host/HostServices.ps1`）与 R1 唯一入口冲突，**不纳入 T1-2**；待正式根切换后由 T1-1/后续任务决定归档。
- 主工作区 `Start-Daemon.ps1` 的 WMI 包装、`启动调度适配器.ps1`/`Start-Renderer.ps1` 的重复预检，保留原文件，不在本轮扩大修改。
- 不清理、不移动、不删除任何主工作区文件；本任务只新增 worktree 内的证据与代码。
