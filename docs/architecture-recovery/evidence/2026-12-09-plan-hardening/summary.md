# P1 开工前计划修订与门禁加固 — 验收摘要

- 日期：2026-12-09（Asia/Shanghai）
- 主仓库：`E:\抖音流水线`
- 修订 worktree：`E:\抖音流水线\.worktrees\plan-hardening`
- 修订分支：`integ/arch-plan-hardening-20261209`
- 基线提交：`1a1c0d21d3ea707eb27689ec2caa1a22652847b5`
- 基线父提交：`155d7ee019123235530c997187d60a53c795b3b6`
- 基线 tree：`52fdc7c41baf3e6f69a7935cf531f7ee6ae6f447`
- main / origin/main：`e9e8000ee7e77bb019ffaba46ca1de44c4828a64`
- 校验/测试 Node：`C:\Program Files\nodejs\node.exe`（v24.16.0）

## 1. 五个问题的修复

### 1.1 统一三个 P1 任务的开发基点

- `tasks.json` 新增顶层 `development_base`：修订分支、基线父提交、任务分支表（`task/T1-0-runtime-cleanup`、`task/T1-1-stack-manager`、`task/T1-5-workbench-ux`）与独立 worktree、证据目录、禁止来源（`main`、`origin/main`、`1a1c0d2`、旧计划分支）和开工检查命令。
- `08` 新增 §8.0，`15` 新增 §0：三个任务必须从本轮修订分支的**同一个最终提交**创建，三个任务分支父提交 SHA 字节级一致；各自独立 worktree；不得改计划分支；开工时把 `git rev-parse HEAD` 写入各自 `evidence/2026-12-09-p1-{0,1,5}/base-sha.txt`。
- 本轮只修订计划，未创建三个空任务分支。

### 1.2 T1-1 → T1-0 的 `startup-table-ready` 握手

- `tasks.json` 新增 `handshakes`：producer `T1-1`，consumer `T1-0`；交付物 `startup-table-ready` 包含 `stack/ports.json`、`verify-startup-table.mjs`、`evidence/2026-12-09-p1-1/startup-table-ready.md` 和 4 条验收条件。
- 受控操作 3 条：`stop-legacy-video-service`、`stop-8790`、`mark-8790-disabled`；T1-0 的 `operations.parallel_allowed` 另列 6 件可立即并行的工作（C 盘证据冻结、六仓备份、恢复演练、8787 盘点、评审根切换、compose 变更申请）。
- `must_not_block_wholly: true`；校验器强制 T1-0 的 `depends_on` 不得包含 T1-1，也不得通过传递依赖整体阻塞。
- 握手验证绑定 `verification_workdir: E:/抖音流水线/.worktrees/T1-1`：合并前 `stack.ps1` 与 `verify-startup-table.mjs` 只存在于 T1-1 worktree，T1-0 只读复跑，不得假设主工作区已有脚本，也不得复制脚本。
- `08` §8.3、T1-0/T1-1 卡与 `15` §2.4/§3.1.1 写明：T1-1 未交付握手前，T1-0 只能做并行清单；握手交付后才允许停机。

### 1.3 统一 T3-2 / T5-1 阶段豁免

- `tasks.json` 顶层 `phase_gate_exemptions` 改为对象数组：
  - `EX-T3-2`：豁免 `G2-0`、`G2-1`，理由为 C-05 已冻结；允许存量盘点、兼容 C-05 的生产、人工及 Pixel Art Studio 准备；不得新增未冻结公共契约字段、不得绕过契约评审；进入 T3-3 前仍需满足 P2 门禁，完整 AI 资产能力仍在 T6-5 验收。
  - `EX-T5-1`：豁免 `G2-0`、`G2-1`，理由为独立 `douyin-service` 只依赖 T0-2；允许 CLI 探测、8120 健康检查、真实能力清单；不得伪造发布能力、不得提前启动 T5-2；无真实上传命令必须标记 `unsupported`。
- `08` §8.3/§8.6、`13` §7、任务卡与 `tasks.json` 使用同一组理由/范围/限制；`T5-2` 仍直接依赖 `T4-3` 与 `T5-1`，且不得豁免。
- 豁免不是删除门禁：T3-2 进入 T3-3 前、T5-1 的 T5-2 仍受原门禁约束。

### 1.4 修复回滚范围过大

- 移除 `15` 中递归删除 `06_n8n调度\workflows\export` 的写法，改为：仅删除本任务 manifest 新增的文件，保留历史导出与其他日期目录，覆盖文件先备份后恢复。
- `tasks.json` 新增 `rollback_policy`（禁止 `git reset --hard`、`git clean -fd`、`git push --force`、`rm -rf`；共享目录禁止递归删除；C 盘历史证据、原始 worktree、Git 分支/提交必须保留）。
- T1-0/T1-1/T1-5 各自新增 `rollback_owned_new_paths`，回滚只处理本任务新增路径；覆盖文件用 `.bak` 恢复，Git 跟踪文件用基线 SHA `git restore`。
- 校验器扫描 `tasks.json` 回滚文本与 `15` 全部回滚代码块，按任务归属检查递归删除、共享根、未登记路径和 C 盘证据。

### 1.5 增强 `validate-tasks.mjs`

- 通配符重叠：新增段级自动机 + 积状态 BFS，支持精确路径、目录前缀、`*` 单层、`**` 多层、反斜杠归一化、大小写不敏感；只有能证明两个模式互不相交才判不冲突。
- 文档一致性：`08` 的 `AUTO-GENERATED: TASK REGISTRY` 与 `13` 的 `AUTO-GENERATED: GATE REGISTRY` 由 `render-task-registry.mjs` 从 `tasks.json` 生成；`--strict-docs` 逐字段比对任务 ID、标题、负责人、模型、上下文规格、依赖、并行组、文件边界、证据路径，以及门禁阶段、名称、依赖、显式排除、负责人、文件边界；不再用字符串包含代替。`--check` 统一 CRLF 后比较，避免工作树换行造成误报。
- 新增握手校验：producer/consumer 存在、交付物证据与验收条件、受控操作与 command、producer 声明交付、consumer 声明等待、consumer 未整体依赖 producer、传递依赖未整体阻塞、并行清单未混入受控操作、启动表内容（`video-service managed:false`、8790 不在生产/up 列表）。
- 新增豁免校验：授权清单、理由、范围、限制、仍须满足项、阶段与门禁一致性；未知任务自行添加豁免直接失败；T5-2 必须直接依赖 T4-3。
- 新增回滚与证据校验：禁止命令、共享目录递归删除、C 盘证据删除、未登记路径、P1 任务缺 `rollback_owned_new_paths`、任务证据目录缺失/重复/不在 `evidence/` 下。

## 2. 测试设计

- `validate-tasks.test.mjs` 使用 `node:test` + `node:assert/strict`，不引入第三方依赖。
- 每个负向用例在临时目录复制 `tasks.json` / `08` / `13` / `15` 后修改副本，不触碰真实计划文件。
- 断言同时检查退出码与错误码，不只看错误消息；正常基线额外断言 0 error。
- 20 个用例覆盖：正常基线、循环依赖、依赖不存在、P2 绕过 G2-1、T3-2 缺理由、未授权豁免、T5-2 不依赖 T4-3、共享独占文件、通配符目录重叠、允许/禁止文件冲突、T1-0 提前停机、T1-1 启动表含 8790、T1-0 被整体阻塞、文档负责人/模型/门禁不一致、删除回滚信息、删除证据路径。
- 结果：20 tests / 20 pass / 0 fail。

## 3. 设计决策

1. **`tasks.json` 是唯一任务数据源**：文档注册表由脚本生成，人工说明保留在自动区之外；`--check` 可在 CI 中防止漂移。
2. **保守重叠判定**：两个通配符范围无法证明互斥时按冲突处理；但通过段兼容性证明（前后缀冲突、字面段差异）放过可证明不相交的组合，避免“全部判冲突”。
3. **握手只约束停机**：没有把 T1-1 设为 T1-0 的 `depends_on`，而是用 `handshakes.gated_operations` 精确锁定三个停机动作；校验器同时验证“不得整体阻塞”。
4. **回滚按所有权**：每个 P1 任务声明 `rollback_owned_new_paths`；共享目录只允许逐文件删除本任务 manifest 中的新增项。
5. **自引用限制**：`tasks.json.development_base.base_commit` 置 `null`，因为包含它的提交无法记录自身 SHA。统一基点在下一轮开工时由 `git rev-parse integ/arch-plan-hardening-20261209` 读取，并写入三个任务的 `base-sha.txt`；本轮最终 SHA 见交付报告与 `git-verification.json` 的 `content_commit`。

## 4. 遗留事项

- **按设计未做**：未创建 `task/T1-0-*`、`task/T1-1-*`、`task/T1-5-*` 三个任务分支；未启动任何 P1 生产工作；未合并 main。
- **待下一轮执行**：T1-1 先交付 `startup-table-ready`；T1-0 在握手前只做冻结/备份/演练/盘点；T1-5 可全程并行。
- **网络提示**：直连 GitHub 443 失败（`Recv failure: Connection was reset` / `Could not connect to server`）；仅对 `ls-remote`、`fetch`、`push` 单条命令临时使用本机 `127.0.0.1:10808` HTTP 代理，未修改 Git 全局配置。首次 push 在直连下失败，代理下成功。
- **无生产代码改动**：`studio/**`、`director-agent/**`、`contracts/**`、`compose.yaml`、n8n 工作流与数据库均未修改。

## 5. 证据文件

- `summary.md`：本文件。
- `commands.txt`：真实执行命令与关键输出。
- `validate.json`：正常任务计划校验结果（0 error）。
- `strict-docs.json`：`--strict-docs` 字段级校验结果（0 error）。
- `negative-tests.json`：TAP 汇总后的测试结果（20/20）。
- `negative-tests.tap`：原始 TAP 输出。
- `git-verification.json`：分支、基线、内容提交、tree、main 与工作树状态。
