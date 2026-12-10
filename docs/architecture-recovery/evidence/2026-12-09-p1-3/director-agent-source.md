# 外部 Director Agent 源码版本与恢复方式

## 1. 仓库与版本

| 项 | 值 |
|---|---|
| 仓库目录 | `E:\AnimationLab\director-agent`（独立 Git 仓） |
| 任务 worktree | `E:\AnimationLab\director-agent-t1-3` |
| 任务分支 | `task/T1-3-observability` |
| 外部基线 | `c4254997b0696cb56696ec114e301717bb460abd`（运行分支 `fix/d02-dir03-eng02`） |
| 任务提交 | `e880c849e713598332b6c8988636c44e8e6e3539` |
| 提交信息 | `feat(observability): call-level telemetry, budget ledger, structured usage API` |
| 变更规模 | 11 个文件，+1741 / −101 |
| 远端 | **无 remote**（`git remote -v` 为空），无法 push |
| 运行仓状态 | `E:\AnimationLab\director-agent` 仍在 `fix/d02-dir03-eng02` / `c425499`，未被切换或改写 |

运行仓有一个未跟踪目录 `data-rework/`，非本任务产生，未触碰。

## 2. 改动文件

```text
M src/core/budget.ts
A src/core/callTelemetry.ts
M src/core/executors/apiExecutor.ts
M src/core/modelRuntime.ts
M src/core/taskManager.ts
M src/http/app.ts
M src/review/reviewer.ts
M src/types.ts
A src/test/budget.test.ts
A src/test/executorTelemetry.test.ts
A src/test/telemetry.test.ts
```

说明：

- `apiExecutor.ts` 在 `08_并行开发任务与AI分工.md` 中登记为 T2-1 文件；T1-3 只做“调用前后记录 + 预算占槽 + 错误分类”的最小接入，未改提示词、DSL 装配与创作策略。已在 `shared-file-changes.md` 登记，需 T2-1/导演负责人复核。
- `reviewer.ts`、`modelRuntime.ts`、`taskManager.ts`、`http/app.ts` 不属于 T1-3 明示文件边界，但为“复核也记账、失败也回填、usage 可查询”所必需；同样登记为共享变更，等待集成确认。
- `types.ts` 只增补可选字段与错误码，不破坏旧调用方。

## 3. 构建与测试

环境：PATH 上的 `node` 为 20.20.2（不支持 `node --test` 的 glob 展开），必须用绝对路径 Node 24.16.0 与 npm。

```powershell
cd E:\AnimationLab\director-agent-t1-3
& "C:\Program Files\nodejs\npm.cmd" ci --ignore-scripts
& "C:\Program Files\nodejs\npm.cmd" run build
$files = Get-ChildItem dist\test -Filter *.test.js | ForEach-Object FullName
& "C:\Program Files\nodejs\node.exe" --test @files
```

结果：`build_exit=0`、`tests 64`、`pass 64`、`fail 0`、`test_exit=0`（`director-tests.log`）。

本地配置 `config/director.config.json` 被 `.gitignore` 忽略，测试前从运行仓复制；**未提交**该文件（含本机端点信息）。

## 4. 恢复材料

因仓库无远端，已生成可校验 Git bundle：

| 项 | 值 |
|---|---|
| 路径 | `E:\AnimationLab\t1-3-director-agent.bundle` |
| 大小 | 341948 bytes |
| SHA256 | `4881A727C558CBE2A88AAF8EC9D2915A9EFF84CFB0FA02A14828082BF1BF92A7` |

校验：

```powershell
Get-FileHash E:\AnimationLab\t1-3-director-agent.bundle -Algorithm SHA256
git -C E:\AnimationLab\director-agent bundle verify E:\AnimationLab\t1-3-director-agent.bundle
```

实测 `bundle verify`：`is okay`、包含 `refs/heads/task/T1-3-observability` → `e880c849...`、`records a complete history`、exit 0（`git bundle verify` 把正常信息写到 stderr，PowerShell 会显示 NativeCommandError，但退出码为 0）。

从 bundle 恢复：

```powershell
git clone E:\AnimationLab\director-agent-t1-3 E:\AnimationLab\director-agent-restore
# 或已有仓库：
git fetch E:\AnimationLab\t1-3-director-agent.bundle task/T1-3-observability:task/T1-3-observability
git checkout task/T1-3-observability
git rev-parse HEAD   # 必须是 e880c849...
```

bundle 未放入主仓、未上传公开远端；外部私有源码未经授权不外传。

## 5. 回滚

只回滚导演仓任务分支（不影响运行仓）：

```powershell
cd E:\AnimationLab\director-agent-t1-3
git reset --hard c4254997b0696cb56696ec114e301717bb460abd
git clean -fd src dist
```

或直接删除任务 worktree：

```powershell
git -C E:\AnimationLab\director-agent worktree remove E:\AnimationLab\director-agent-t1-3 --force
git -C E:\AnimationLab\director-agent branch -D task/T1-3-observability
```

运行仓未改动，无需回滚；若未来合并，按 `e880c849` 反向 `git revert` 即可。

## 6. 提交状态

- 外部仓：**已提交，无法推送**（无 remote）。
- 主仓：见 `summary.md` 的提交/推送核对。
- 合并/部署：未做，等待集成负责人。
