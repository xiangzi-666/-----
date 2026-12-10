# T1-3 全量回归日志

日期：2026-12-10（UTC+8）。全部命令在 `E:\抖音流水线\.worktrees\T1-3` 执行；PowerShell 使用 pwsh 7（脚本为 UTF-8 无 BOM，Windows PowerShell 5.1 会解析失败）。

## 1. 主回归（Studio + Python）

```powershell
& "C:\Users\10839\AppData\Local\Microsoft\WindowsApps\pwsh.exe" -NoProfile -File "E:\抖音流水线\.worktrees\T1-3\stack.ps1" test
```

结果（`stack-test.log`）：

```text
node_exit: 0
python_exit: 0
node_files: 14
python_files: 1
stack_exit=0
```

- Node：14 个文件、**115/115 pass**、0 fail（`studio-node-tests.log`）。
- Python：`test_portrait_geometry` **6/6 OK**（`studio-python-tests.log`）。
- 新增文件均计入 14 个：`studio/test/observability.test.mjs`、`studio/test/observability.e2e.test.mjs`。

## 2. T1-2 状态一致性

```powershell
& "C:\Program Files\nodejs\node.exe" studio/test/state.e2e.mjs
```

结果（`state-e2e.log`）：**14/14 PASS**、`failed:0`、`ok:true`、`state_e2e_exit=0`。覆盖状态机、乐观锁、state_events、legacy 503、重启 interrupted 等。

## 3. 任务计划 strict-docs

```powershell
& "C:\Program Files\nodejs\node.exe" docs/architecture-recovery/verify/validate-tasks.mjs --strict-docs
```

结果（`tasks-validation.json`）：`ok:true`、`errors:[]`、`warnings:[]`、`taskCount:26`。

## 4. 工作流导出完整性

```powershell
& "C:\Program Files\nodejs\node.exe" 06_n8n调度/verify/verify-workflow-export.mjs
```

结果（`workflow-export-verify.json`）：`PASS`、19/19、`findings:0`、`failures:0`。

## 5. 导演仓

```powershell
cd E:\AnimationLab\director-agent-t1-3
& "C:\Program Files\nodejs\npm.cmd" run build
$files = Get-ChildItem dist\test -Filter *.test.js | ForEach-Object FullName
& "C:\Program Files\nodejs\node.exe" --test @files
```

结果（`director-tests.log`）：`build_exit=0`、`tests 64`、`pass 64`、`fail 0`、`test_exit=0`。新增 23 项（budget 9、telemetry 7、executorTelemetry 7）。

## 6. 历史兼容

- `live-diagnostics.json`：真实生产库副本 22 jobs 可读；旧 `usage_log` 15 行、8 个 job，其中 15 行 token 全 0、0 行有 `stage/attempt/callIds`、15 行 `calls=1`。这些旧行保持原样，不被新遥测回填或改写。
- `director-historical-case.json`：`task-mxfo158a-ba2ba0` 的 24 行 usage 可读，`task.usage=0` 的旧缺陷被记录；未改历史文件。
- 旧 `/api/jobs`、`/api/state/*`、`/api/usage` 路由未删除；新增路由独立。

## 7. 回归风险与未验证

- 未运行真实渲染/配音/发布的全链路重任务（避免占用生产资源）；相关阶段仅跑既有单测/集成测试。
- 未在生产 n8n 制造故障；相关判定由受控单测覆盖。
- `studio/server.mjs` 是 T1-2 共享文件，本次只在任务分支做最小接入；合并前需 T1-2 负责人复核。
- 外部导演仓无 remote，64 项测试通过但无法 `git push`；以 commit + bundle 交付，见 `director-agent-source.md`。
