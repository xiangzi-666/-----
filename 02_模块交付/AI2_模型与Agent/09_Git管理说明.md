# Git 管理说明（AI-2）

## 一、结论

AI-2 的代码已进入两个彼此独立的 Git 管理域，均使用独立分支，未合并 `main`，未触碰其他 AI 分支。

| 范围 | 仓库 | 分支 | 代码提交 | 标签 |
|---|---|---|---|---|
| 共享仓库内的 AI-2 增量 | `E:\抖音流水线` | `ai2/model-agent`（worktree：`.worktrees/ai2-model-agent`） | `c41ee50e59cfc3da2b866325e02f16d7710eafbd` | `ai2-e2e-20261208` |
| 独立导演 Agent | `E:\AnimationLab\director-agent`（本次 `git init`，独立仓库） | `main` | `5cbdaee5d8c16e94035e5a6160a25fed28018675` | `ai2-e2e-20261208` |

文档（01/06/08/09）在代码提交之后单独提交，标签指向包含文档的最终提交；用 `git log --oneline -2` 可看到代码与文档两次提交。

共享仓库只提交了 AI-2 所有的两个文件与交付目录：

- `studio/models.mjs`
- `studio/server.mjs`
- `02_模块交付/AI2_模型与Agent/`

未提交其他 AI 的未跟踪目录（n8n、抖音 CLI 接入、runtime 状态文件等），未切换或合并任何其他分支。

## 二、共享仓库隔离方式

- 原仓库当时已有 `main` 与 AI-1/4/5/6 分支及 4 个 worktree，满足 Worktree 条件，因此 AI-2 新建第 5 个 worktree。
- 主工作区 `E:\抖音流水线` 中 AI-2 的未提交改动保留原处；worktree 内放入同一份文件快照后单独提交，避免直接在主分支提交。
- 后续如需集成，由总工程师在合并窗口执行 `git merge ai2/model-agent` 或 cherry-pick `c41ee50`，AI-2 不自行合并。
- 公共契约申请（`07_公共契约变更申请.md`）仍未批准，`studio/server.mjs` 的 4 行增量随分支提交但不代表已获准进入主线。

## 三、独立导演 Agent 仓库

- `E:\AnimationLab\director-agent` 原先不是 Git 仓库，无法使用 worktree；已执行 `git init -b main`，提交 120 个源码/知识库/工具文件。
- 该仓库与 `E:\抖音流水线` 无远程关联、无子模块关系，保持物理隔离。
- 已打标签 `ai2-e2e-20261208`，可与交付证据中的 v6 任务对应。

### 敏感与运行数据排除

`.gitignore` 已覆盖：

- `config/local-keys.json`（真实 API Key）
- `config/director.config.json`（本地运行配置）
- `data/`（任务、台账、日志）
- `workspace/`（方案、渲染产物）
- `node_modules/`、`dist/`、`tmp/`
- `.env`、`*.log`

为保留配置结构，新增 `config/director.config.example.json`，其中 `apiKey` 置空。提交前已扫描暂存区，未发现真实 Key、worker key 或 `sk-` 形式凭据。

## 四、状态声明

| 项目 | 状态 |
|---|---|
| 共享仓库 AI-2 分支与 worktree 建立 | 已实际验证（`git worktree list`、`git log`） |
| AI-2 文件独立提交 | 已实际验证（35 files，commit `c41ee50`） |
| 导演 Agent 独立仓库初始化与提交 | 已实际验证（120 files，commit `5cbdaee`） |
| 敏感文件排除 | 已实际验证（`git check-ignore`、暂存区扫描为空） |
| 合并到 `main` | 未实现（按纪律等待总工程师集成） |
| 远端备份/推送 | 未实现（当前无远程仓库，未擅自创建） |
| 其他 AI 分支合并 | 未做，也不由 AI-2 执行 |

## 五、复现命令

```powershell
# 共享仓库 AI-2 分支
git -C 'E:\抖音流水线' worktree list
git -C 'E:\抖音流水线\.worktrees\ai2-model-agent' log --oneline -1
git -C 'E:\抖音流水线\.worktrees\ai2-model-agent' show --stat c41ee50

# 独立导演 Agent
git -C 'E:\AnimationLab\director-agent' log --oneline -1
git -C 'E:\AnimationLab\director-agent' tag --list
```
