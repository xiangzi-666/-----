# 外部六仓备份与恢复演练

备份时间：2026-12-09 21:12:56–21:13:05 +0800。备份位置：`D:\T1-0-backup-20261209`（非 E 盘）。恢复演练位置：`D:\T1-0-restore-drill-20261209`（独立临时目录，非 E 盘）。未上传任何私有远端或公开仓库；未包含运行数据库、私密运行配置或模型权重。

| 仓库 | HEAD / tag commit | tag tree | bundle SHA256 | 字节 | 恢复到 D 盘后校验 |
|---|---|---|---|---:|---|
| director-agent | `c4254997b0696cb56696ec114e301717bb460abd` | `0050054f1a62e2301de6234214c85d5c06783421` | `b94788db89574ad2a8dcb00f63346ca6281495b21ac115080541f66653f2aa90` | 320998 | commit/tree 一致，fsck exit 0 |
| dsl-compiler | `6354566bd6a137fc5cb9add0537f2709e432d68c` | `e37251afcebfab773efc852c4993e217f7feff8a` | `d09ca2aec2629bfe08e5e048aed7335fb9954632afef0834d017911bb996e7a6` | 69337 | commit/tree 一致，fsck exit 0 |
| review-runtime | `a24540f7f66d68c4d4b2210145ad2252e5181358` | `fe0f5c7bc3067b9c8cc2d8733104c905fbe7626f` | `8ec69d95a4e080650ee5122b9509e1ed82d27265297ace9770aa255bddcfbbc3` | 44623 | commit/tree 一致，fsck exit 0 |
| contracts | `bb3ea35f23b08d6498eb39c1c9bd55c78d90a154` | `cb56de118639cdf0a3bc056e404950c4e2df353d` | `5e7eff3b26fdb7d001000a3733df4066b226d9f23eb7fea392f6a010bcb63301` | 127724 | commit/tree 一致，fsck exit 0 |
| assets | `83e45a84d893e64ac84ec6c120b317391ae3717e` | `655673a8f8117c23dfe4a50feab7c3d4fa7498f9` | `572ff8ed1044ea80635e3e3f3c4c3b80d6d2ba02690e40bf477dbf4ab6cf4f6f` | 4183 | commit/tree 一致，fsck exit 0 |
| tools/ir-runtime | `b008e85d288cf80202aabd4ffaba3ec28c88664e` | `9dff6b139082cdc8a4dc2de28bc88bf1f3094bfa` | `251075eda49806011884c63f19bd5f46ab6b526327a0cdaa1bcdadbba9c1e2ad` | 24567 | commit/tree 一致，fsck exit 0 |

六仓 HEAD 均等于各自 `p0-20261209` 标签 commit。完整真实命令与输出见 `six-repos-backup-restore.txt`。

## 工作区状态与注意事项

- `director-agent` 分支 `fix/d02-dir03-eng02`，未跟踪目录 `data-rework/`（约 1.5 MB，日志/报告/验证输出），不属于 tag 提交内容，未纳入 bundle；该目录保留原处，未删未移。
- `review-runtime` 因本任务切换评审根，工作区有 `config/review.config.json` 修改与未跟踪 `.bak`；tag commit 与 bundle 内容不受影响。
- 六仓无可用私有远端；因此选用 D 盘 Git bundle。命名中疑似敏感的跟踪文件仅 `.env.example`、`004-prompt-bloat-token-burn.md`、`make_keyframes.py`（按文件名筛查，非密钥）；bundle 仅本地保存，未外传。
- 恢复方式：`git clone D:\T1-0-backup-20261209\<name>.bundle <目标目录>`；已实际执行并验证 `git rev-parse p0-20261209^{commit/tree}` 与源仓一致。

## 回滚 / 清理

备份与演练目录均为本任务新增，保留用于后续恢复；如需回滚，仅删除 `D:\T1-0-backup-20261209` 与 `D:\T1-0-restore-drill-20261209`（不在 Git 边界内，需人工确认），不触碰 E 盘源仓与 `p0-20261209` 标签。
