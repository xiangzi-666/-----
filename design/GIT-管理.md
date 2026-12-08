# AI-1 Git 管理约定

仓库：`E:\抖音流水线`（共享，6 个 AI 并行）
主体：AI-1（前端 / UI / Design System）

## 1. 归属与隔离

| 项 | 值 |
|---|---|
| 分支 | `ai1/frontend-design`（从 `main@8957de0` 拉出） |
| 工作树 | `E:\抖音流水线\.worktrees\ai1-frontend` |
| 提交身份 | `AI-1 <ai1@local>`（仅用于本分支提交，不写入仓库或全局配置） |
| 基线提交 | `003a892 design(ai1): 前端设计提案 v0.1` |
| 标签 | `ai1-design-v0.1`（交付给总工程师审阅的固定点） |

其他 AI 的工作树（`ai4-runtime` / `ai5-qa` / `ai6-douyin-cli`）互不干扰；本 AI 不读不写它们的目录。

## 2. 三条硬规则

1. **只在 `ai1-frontend-design` 工作树里提交**。`main` 工作树只读，不动 `studio/public`、`server.mjs`、`compose.yaml`、`.gitignore`、数据库。
2. **提交范围只含本模块产物**：`design/`（设计提案与原型），后续正式前端落在 `design/impl/` 或 `02_模块交付/前端/`。跨模块文件一律不提交。
3. **不合并其他分支**，也不 rebase 别人的分支；只在总工程师指定时把 `main` 的最新提交合入自己的分支。

## 3. 身份为什么不用全局配置

`git config user.*` 是仓库级共享配置，改它会影响另外 5 个 AI 的提交归属。因此本 AI 使用**每次提交注入环境变量**的方式固定身份，等价写法：

```powershell
$env:GIT_AUTHOR_NAME="AI-1"; $env:GIT_AUTHOR_EMAIL="ai1@local"
$env:GIT_COMMITTER_NAME="AI-1"; $env:GIT_COMMITTER_EMAIL="ai1@local"
git commit -m "feat(ai1): ..."
```

已封装为 `design/tools/ai1-commit.ps1`：带三项前置检查（是否在正确工作树、是否不在 main、暂存文件是否都在本模块范围内），检查不过直接拒绝提交。

## 4. `.worktrees/` 的忽略

`.worktrees/` 写在 `.git/info/exclude`（本仓库私有、不随代码分发、无需改共享的 `.gitignore`）。
这一条同时保护了其他 AI 的工作树不被 `git add -A` 误提交。**是否把它正式写进 `.gitignore` 属于共享配置变更，留给总工程师决定。**

## 5. 集成方式（由总工程师执行）

```powershell
git switch main
git merge --no-ff ai1/frontend-design
```

本 AI 只提供分支与标签，不自行合并。合并前可用 `git log --oneline main..ai1/frontend-design` 查看本分支独有的提交。

## 6. 回滚

- 撤销最近一次未推送提交：`git reset --soft HEAD~1`（只回退提交记录，文件保留）。
- 放弃工作区改动：`git restore .`（本工作树内执行，不影响 main 与其他工作树）。
- 万一误提交到 `main`：不要 `reset` 共享分支，改用 `git revert <sha>` 留痕。
