# T1-3 回滚说明

## 1. 回滚边界

- 主仓只动任务分支 `task/T1-3-observability` 与其 worktree；main 未被修改。
- 外部导演仓只动任务 worktree `E:\AnimationLab\director-agent-t1-3`；运行仓 `E:\AnimationLab\director-agent` 仍在 `fix/d02-dir03-eng02` / `c425499`。
- 未部署、未合并、未改生产库；生产库只通过 `VACUUM INTO` 副本读取。

## 2. 合并前回滚（推荐）

```powershell
cd E:\抖音流水线
git worktree remove .worktrees\T1-3 --force
git branch -D task/T1-3-observability
```

删除 worktree 会同时移除未提交/未合并的 Studio 代码与证据；如需保留证据，先复制 `docs/architecture-recovery/evidence/2026-12-09-p1-3/`。

导演：

```powershell
git -C E:\AnimationLab\director-agent worktree remove E:\AnimationLab\director-agent-t1-3 --force
git -C E:\AnimationLab\director-agent branch -D task/T1-3-observability
```

## 3. 合并后回滚

1. 对 Studio 合并提交执行 `git revert <merge-or-squash-sha>`。
2. 对导演仓执行 `git revert e880c849e713598332b6c8988636c44e8e6e3539`（或反向 cherry-pick）。
3. 两张新表可保留为空表，不影响旧代码；如需彻底清理：

```sql
DROP TABLE IF EXISTS model_calls;
DROP TABLE IF EXISTS telemetry_ingest_log;
```

4. 回滚后跑 `stack.ps1 test`、`state.e2e.mjs`、导演 `npm test` 确认恢复。

## 4. 不可回滚 / 需注意

- 已经写入 `model_calls` 的调用记录是追加式事实；删除表会丢失历史，不建议。
- `usage_log` 新行由遥测派生；旧行未被改写，回滚代码后旧读取方仍可读。
- 生产库若已自动建表，回滚代码不会自动删表；这是有意的（避免误删证据）。
- 外部仓无 remote，回滚只能基于本地 commit 或 bundle；bundle 校验值见 `director-agent-source.md`。

## 5. 回滚验证清单

- [ ] `git status` 干净，main / 运行导演仓 HEAD 未变。
- [ ] `stack.ps1 test` 通过（115/115 + 6/6）。
- [ ] `state.e2e.mjs` 14/14。
- [ ] 旧 `/api/jobs`、`/api/state/*`、`/api/usage` 可读。
- [ ] 无新增后台进程/端口占用。
