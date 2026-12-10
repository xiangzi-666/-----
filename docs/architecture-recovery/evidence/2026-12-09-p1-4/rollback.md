# 回滚说明

## 1. 代码回滚

本轮变更集中在 `studio/` 与证据目录，提交后可用：

```powershell
Set-Location 'E:\抖音流水线\.worktrees\T1-4'
git revert <T1-4 提交 SHA>
```

或在集成分支上只回退 `studio/pipeline.mjs` 的共享补丁 hunk（见 `shared-file-patch.md`）。

## 2. 数据库兼容

- 新增的 `providers/models/agent_bindings/usage_log` 字段是**向后兼容的附加字段**；旧代码读取不到新字段时会忽略。
- 迁移只新增供应商/模型/绑定，不删除 settings、不重写历史任务、不物理删除供应商/模型。
- 供应商/模型删除是软归档（`archived:true, enabled:false`），历史任务快照与 usage 仍可引用。
- 旧 `/api/jobs`、旧 settings、旧导演/复核入口保留；`STUDIO_STATE_MODEL=legacy` 的 T1-2 读模型回退开关未改动。

## 3. 生产回退边界

- 本轮**未重启生产 8787，未写生产库，未生产迁移**；因此回滚代码不会影响当前生产运行。
- 若后续在生产执行了迁移/探测，回滚代码前先导出 `providers/models/agent_bindings`；旧代码不会使用新绑定，任务会回到旧 settings/旧入口行为。
- 外部 `E:\AnimationLab\director-agent` 配置未被修改；若已切换为读取 studio 下发配置，需同时回退该服务的配置读取开关。

## 4. 不建议的回滚

- 不要删除 `usage_log` 新增字段或历史任务快照；它们只增不减，删除会破坏台账与审计。
- 不要为了回滚物理删除供应商/模型；用停用/软归档，避免历史引用悬空。
