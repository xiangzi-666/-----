# P1 第一批集成与收口验收报告（2026-12-10）

> 角色：P1 第一批集成与最终收口执行者
> 基线：统一开发基点 `81f76b83a89a24cc7ffc84591ee1083f369f8c3b`（`main` 的 `e9e8000` 是其祖先，`81f76b8` 是三条任务分支共同的第一父提交）
> 集成分支：`integ/p1-wave1-20261210`；工作树：`E:/抖音流水线/.worktrees/p1-wave1`
> 运行根：`E:/抖音流水线`（代码根与运行根分离，服务挂载和 PID 全部仍指向正式 runtime）

## 0. 结论

1. **三条分支全部合并成功，零冲突。** T1-0（42 文件）、T1-1（79 文件）、T1-5（104 文件）按序 `--no-ff` 合并，合并后相对基点 225 个文件变化。
2. **五个被点名的缺陷全部修复并实测通过**：8102 视频服务契约对齐、launcher 明文密钥、`down` 假成功、8790/legacy 最终停用、review 根可复现。
3. **额外发现并修复 3 个集成级缺陷**：`portrait_geometry.py` 挂载只存在于本机未提交改动；`core.autocrlf` 导致 19 条工作流哈希全失效；`down` 的停止结果被输出流吞掉、失败会被判成功。
4. **全链路实测通过**：`stack.ps1 up` 冷启动 → `doctor` 6/6 → `versions` 20/20 → 真实 L1 评审经 8102 写盘到 E 盘 → 原型五条流程 30 张截图 0 异常 → `down` exit 0 无残留 → 再 `up` 恢复。
5. **如实说明未完成项**：T1-5 仍是 `pending`（原型已交付，三方签字与生产 UI 合并未发生）；生产登录自启仍指向未纳管的 `host/HostServices`（R1），因此“生产完全可复现”只做到配置级，脚本级需先做 R1 裁决。

---

## 1. 合并结果与冲突（对应 8.1-①）

| 合并顺序 | 任务分支 | 首提交（父=81f76b8） | 合并提交 | 冲突 |
|---|---|---|---|---|
| 1 | `task/T1-0-runtime-cleanup` | `2d23b27` | `974490e355ef709afeb2514417b8653a3c5e1019` | 无 |
| 2 | `task/T1-1-stack-manager` | `4e9849d` | `4ec6b27fe9f56773d23a7590216b0814dc155ef6` | 无 |
| 3 | `task/T1-5-workbench-ux` | `f3b4e53` | `f06f4cb6cb864fef73f549a6f4504c391c7de4c7` | 无 |

- 三条分支的 `git merge-base <base> <branch>` 均等于 `81f76b8`；首提交父提交逐一核对相等（`baseMatch=True`）。
- 合并策略：`--no-ff --no-edit`，保留各自历史；没有覆盖任何任务分支的提交，没有改写历史。
- 合并后差异：`225 files changed, 38001 insertions(+), 246 deletions(-)`（相对基点，含任务成果，未含本报告的修复提交）。

## 2. 文件归属与共享文件（对应 8.1-②）

逐分支核对 `files` 允许清单，结果：

- **T1-0**：42 个文件全部在 `docs/architecture-recovery/evidence/2026-12-09-p1-0/` 内，未碰 `compose.yaml`（只提交了变更申请），合规。
- **T1-5**：104 个文件全部落在 `docs/design/`、`prototypes/workbench-20261209/`、`evidence/2026-12-09-p1-5/`，未碰生产代码，合规。
- **T1-1**：79 个文件；其中 **2 个文件没有登记在 `tasks.json` 的 `files` 里**：
  - `Start-Daemon.ps1`：`shared_files` 已声明归 T1-1（唯一后台启动原语），但 `files` 漏列；
  - `06_n8n调度/verify/verify-w4.mjs`：T1-1 的 W4 验证脚本，同样漏列。

处置：把这两个路径补进 `T1-1.files`，并重新生成 08 注册表（`render-task-registry.mjs --write`）。这是**登记遗漏**，不是越界修改——两个文件都在 `shared_files` 里已归属 T1-1。

集成轮自身新增、不归属任何任务分支的路径，统一在本文档登记（不塞回任务 `files`，避免把集成产物伪装成任务成果）：

| 路径 | 归属 | 说明 |
|---|---|---|
| `.gitattributes` | 集成轮 | 固定 `06_n8n调度/workflows/export/**` 字节，防 CRLF 破坏哈希 |
| `stack/test/` | 集成轮（产品属 T1-1） | 负向测试与 docker 替身；T1-1 侧已补入 `files` |
| `deploy/review-runtime/` | 集成轮 | 评审配置模板 + 契约说明（可恢复机制） |
| `tools/deploy/` | 集成轮 | `Apply-ReviewRuntimeConfig.ps1`（备份/`-Check`） |
| `docs/architecture-recovery/evidence/2026-12-10-p1-wave1/` | 集成轮 | 本轮全部证据 |

## 3. 运行态与 Git 不一致（对应 8.1-③）

集成前逐项比对“运行中的配置 / Git 版本”，结论：**存在 3 处不一致，全部不是三条任务分支的产物**。

### 3.1 compose.yaml：8102 端口发布 + `portrait_geometry.py` 挂载

- 运行中的 `E:/抖音流水线/compose.yaml` 有 `studio-video.ports: ["127.0.0.1:8102:8102"]` 和 `./studio/portrait_geometry.py:/studio/portrait_geometry.py:ro`。
- `task/T1-1-stack-manager` 的 `compose.yaml` **两者都没有**；T1-0 只提交了 `compose-change-request.md`。
- 来源：主工作区（`E:/抖音流水线`）未提交改动，另有一个**未推送**分支 `infra/host-service-manager-20261209`（`c6656ba`）包含同样改动。
- 影响：任何人从 Git 重新拉起，8102 没有发布（评审直接失败），`portrait.py` 会 import 失败（portrait 容器不健康 → studio `depends_on` 失败）。这解释了为什么 T1-0 报告写“T1-1 已实施”，而 T1-1 分支却查不到该改动——报告观察的是主工作区，不是分支。
- 处置：把两项都写进集成分支，并新增 `official_compose_matches_git` 检查（运行 compose 与代码根 compose 必须逐字一致），同类漂移以后会被 `doctor` 直接拦下。覆盖前原件已备份到 `.studio-runtime/backup/compose.yaml.pre-wave1-20261210`（与 `c6656ba:compose.yaml` 仅差注释，SHA256 `2dd5e61b…`）。

### 3.2 另有未纳管的宿主服务管理器

- 主工作区存在 `host/HostServices.ps1`、`host/services.json`、`host/Autostart.ps1`，以及计划任务 **`DouyinStudio-HostServices`**（登录触发，延迟 1m30s，执行 `pwsh -File E:\抖音流水线\host\Autostart.ps1`，最近一次 2026-12-09 23:26:26 结果 0）。
- 它不属于 T1-0/T1-1/T1-5，**本轮不合并**；但它与 `stack.ps1` 的“唯一服务管理器”定位冲突，登录后会按另一套脚本拉起服务。
- 处置：列为 R1（见 §12），本轮只记录、不擅自删除用户的管理器与计划任务。

### 3.3 原型服务

- 8795 端口原由 T1-5 工作树的 `serve.mjs` 占用（PID 13460，自 22:13 起）。本轮已停掉它，改由集成分支的 `prototypes/workbench-20261209/serve.mjs` 在 8795 提供（PID 29068），作为原型验收对象。

## 4. 5.1 视频服务 8102 配置不一致（对应 8.1-④）

### 4.1 根因

不是“端口没改”，而是**改动只存在于本机未提交的工作区**（见 §3.1）。三条任务分支的 compose 都没有 `ports`，因此 `stack-health.mjs`、`ports.json`、runbook 也都没有宿主 8102 这一层，doctor 与评审同时“看起来正常”。

### 4.2 修改

| 文件 | 修改 |
|---|---|
| `compose.yaml` | `studio-video` 增加 `ports: ["127.0.0.1:8102:8102"]`（只绑回环，不对外网）+ `portrait_geometry.py` 挂载 |
| `stack/ports.json` | `studio-video`：`host_port=8102`、`host_bind=127.0.0.1`、`host_health`；新增 `video_service_contract`（owner/发布者/legacy 策略/评审配置/模板/校验脚本）；legacy 与 8790 注释改为“已停用” |
| `stack-health.mjs` | 新增端口层 3 项：`port:studio-video-host`（`docker port` 必须返回 `127.0.0.1:8102`）、`host.studio-video`（宿主 `/health` 且 `service=video-service`）、`legacy:video-service`（不得 running）；任一失败计入 `summary.failed` |
| `stack-versions.mjs` | 新增 5 项：发布端口、legacy `exited`+`restart=no`、8790 `exited`+`restart=no`、`studio-video` 的 `/data` 挂载、`official_compose_matches_git` |
| `docs/runbook/stack.md` | 端口表重写：8102 分“容器内”和“宿主回环”两行；新增 §4.1 契约与三件套校验；doctor 检查清单同步 |

### 4.3 实测

- `docker port douyin-studio-studio-video-1 8102/tcp` → `127.0.0.1:8102`
- `curl http://127.0.0.1:8102/health` → `{"status":"ok","service":"video-service","data_root":"/data"}`（发布者确为 studio-video，不是 legacy）
- 容器内 `studio-video:8102` 仍 200（studio 的 `STUDIO_VIDEO` 未改）
- legacy `video-service`：`exited`、`restart=no`，`legacy:video-service` PASS
- 真实评审：`review.cmd review --input ...\bad_black.mp4 --profile fixture-320x180-30fps --work-id p1-wave1-verify --with-evidence`，`full / keyframes / contact-sheet` 等分析 job 全部 `succeeded`，`verdict=fail` 是该样本注入 1.5s 黑场的预期结果；产物落在 `E:/抖音流水线/.studio-runtime/video/analysis/review/d2b014b1/`，sidecar 中 `C:\` 出现次数 **0**，`C:\Users\10839\Doubao` 下无新增文件。

### 4.4 回滚

移除 `studio-video.ports` 与 `portrait_geometry` 挂载 → `docker compose up -d studio-video`（会重新创建容器但数据卷不变）；先 `docker stop studio-video` 释放 8102，再 `docker start video-service` 可回到 legacy 供货；评审配置用 `review.config.json.bak.<时间戳>` 还原。禁止删除镜像、容器与 `.studio-runtime/video`。

## 5. 5.2 launcher 明文序列化密钥（对应 8.1-⑤）

### 5.2.1 缺陷确认

`E:/抖音流水线/.studio-runtime/launchers/` 下旧 launcher 实测含明文赋值（只记长度，不记值）：

| 文件 | 明文赋值 | 值长度 |
|---|---|---|
| `director.ps1` | `DIRECTOR_API_TOKEN` | 48 |
| `review-runner-8791.ps1` | `REVIEW_RUNNER_TOKEN` | 16 |
| `review-runner.ps1` | `REVIEW_RUNNER_TOKEN` | 16 |

扫描结果（文件哈希、长度、赋值个数）存在 `launcher-plaintext-scan-before.json`。

### 5.2.2 修复机制

- `Start-Daemon.ps1` 新增 `-EnvironmentRefs`：只接受 `envfile:<path>#<KEY>` 与 `keyfile:<path>` 两种引用；launcher 内只有 `Read-EnvRef` 调用与引用字符串，真实值在进程启动瞬间读取。
- 生成后做**明文包含自检**：把被引用密钥的真实值读出来做 `Contains` 判断，命中即删除 launcher 并抛错（不发散、不打印值）。
- `stack.ps1` 不再把 token/key 放进 `-Environment`，改为传引用；`Get-EnvValue` 只用于“存在性检查”。

### 5.2.3 实测

- 独立测试 `stack/test/run-launcher-secret.ps1`：一次性测试密钥 → 真实 WMI 拉起 node 子进程 → 子进程把环境变量的 SHA256 写回（不落明文）。结果 **8/8 PASS**：launcher 无 envfile 明文、无 keyfile 明文、错误日志无明文、子进程确实拿到了两份密钥。
- 生产冷启动后重新生成的 4 个 launcher（director/model/renderer/review-runner-8791）**明文赋值 0**，只含引用；`review-runner-8791` 的 `/health` `hasToken=true`，证明运行时注入有效。
- 旧 3 个明文 launcher 已删除（`launcher-plaintext-scan-after-cleanup.json` 只剩 model/renderer 且赋值 0）。

## 6. 5.3 统一运行管理器 `down` 错误成功（对应 8.1-⑥）

### 6.1 缺陷

原实现：`docker compose stop` 非零只 `Write-Warning` 然后照样输出“down 完成”；PID 身份不匹配只告警不判定；外部依赖 `docker stop` 后不看退出码与状态就打印“已停止”；停止后没有复核容器/进程/端口。**更隐蔽的一条**：`Stop-ManagedProcess` 的返回值被 `$record = ...` 整体捕获，函数里的 `Write-Output` 消息也被吞，数组化后 `$record.ok/.action` 判定失效——即使停止失败也会 exit 0。

### 6.2 修复

- `Invoke-Down` 全程收集 `failures`：compose stop 非零、kill 失败、8 秒未退出、PID 身份不匹配且端口仍占用、停止后容器仍 `running`、停止后端口仍监听 → 任一命中 `exit 1` 且不输出“down 完成”。
- 外部依赖：`docker stop` 退出码 + `inspect` 状态双校验，失败不打印“已停止”。
- `Invoke-Restart` 同样校验 compose restart 退出码、重启后容器状态、宿主进程停止失败/端口残留。
- 停止结果改存 `$script:LastStopResult`，消息回到正常输出流；这是上面那条隐蔽缺陷的修法。
- **生产任务保护**：`down`/`restart` 前查 `GET http://127.0.0.1:8787/api/jobs`（`x-studio-request: 1`），存在 `queued/running` 就 exit 1，需 `--force`；`voice` profile 仍旧只影响 `studio-tts`，不误停其它服务。
- 顶层所有命令包在 `try/catch`，异常统一 `exit 1`。

### 6.3 负向测试（`stack/test/run-negative.ps1`）

受控环境：临时 `ports.json` + `stack/test/fake-docker` 替身 + 临时 runtime，**不停止任何真实服务、不做真实故障注入**。9/9 PASS：

| 场景 | 期望 | 结果 |
|---|---|---|
| docker compose stop 返回 1 | exit≠0 | PASS |
| PID 文件过期（进程不存在）+ 端口占用 | exit≠0 | PASS |
| PID 指向错误进程（身份不匹配）+ 端口占用 | exit≠0 且不结束该进程 | PASS（2 项断言） |
| 无 PID 文件但目标端口仍占用 | exit≠0 | PASS |
| 启动阶段依赖失败（缺 `REVIEW_RUNNER_TOKEN`） | exit≠0 且报缺令牌 | PASS |
| 外部依赖停止失败 | exit≠0 且不出现“外部依赖已停止” | PASS |
| 全部正常停止（正向对照） | exit 0 且输出“down 完成” | PASS |
| restart 目标容器失败 | exit≠0 | PASS |

真实环境 `stack.ps1 down` 输出：5 个宿主进程 + 3 个托管容器全部停止，`exit 0`；随后 `up` 冷启动 `exit 0`，`doctor` 6/6 全绿，说明“成功路径”没有被改坏。

## 7. 5.4 8790 验证实例与 legacy（对应 8.1-⑦）

- 停止前复核：8787 与 8790 的 `/api/jobs` 未结束任务数量 `nonterminal=0`（8787 亦为 0），满足“无执行中任务再停”。
- `studio-integ-20261209`：停前 `running`、`restart=no`；`docker stop` 退出 0；停后 `exited`、`restart=no`、8790 无监听；容器、镜像、挂载、数据未删除。inspect 前后字段见 `8790-pre-stop-inspect.json` / `8790-post-stop-inspect.json`（字段子集，故意不 dump env，避免把凭据写进证据）。
- legacy `video-service`：`exited`、`restart=no`，全程未被 `up` 重启（`legacy-video-service-inspect.json`）。
- `stack-versions.mjs` 的 `validation_instance_stopped` 从 FAIL 变为 PASS。

## 8. 配置可恢复机制（对应 8.1-⑧）

`E:/AnimationLab/review-runtime` 不是 Git 仓库，但其 `base_url` 决定评审能否命中 8102。本轮把它纳入“可复现配置”：

- `deploy/review-runtime/review.config.template.json`：占位符 `{{RUNTIME_ROOT}}` / `{{ANIMATION_LAB}}`，**无绝对路径、无凭据**；
- `tools/deploy/Apply-ReviewRuntimeConfig.ps1`：渲染模板 → `-Check` 只比对 / 默认应用前自动 `.bak.<时间戳>` 备份；
- `stack/ports.json` 的 `video_service_contract` 指向模板、脚本与两个校验器；
- `deploy/review-runtime/README.md`：契约表 + 恢复顺序 + 明确不提交 `out/` 历史产物。

实测：`Apply-ReviewRuntimeConfig.ps1 -Check` → `CHECK OK ... base_url=http://127.0.0.1:8102`；模板渲染结果与线上配置语义一致。

## 9. 测试结果（对应 8.1-⑨）

| 测试 | 命令 | 结果 |
|---|---|---|
| compose 配置 | `docker compose -f E:/抖音流水线/compose.yaml config --quiet` | PASS |
| 任务计划 | `validate-tasks.mjs` | PASS 0 error |
| 任务计划 strict | `validate-tasks.mjs --strict-docs` | PASS（注册表已再生成） |
| 计划校验单测 | `node --test docs/architecture-recovery/verify/validate-tasks.test.mjs` | 20/20 PASS |
| Node 回归 | `node --test` 12 个文件 | **106/106 PASS** |
| Python 回归 | `python -m unittest -v test_portrait_geometry` | **6/6 OK** |
| 统一 test | `stack.ps1 test` | node_exit=0, python_exit=0 |
| 新增负向测试 | `stack/test/run-negative.ps1` | **9/9 PASS** |
| launcher 密钥测试 | `stack/test/run-launcher-secret.ps1` | **8/8 PASS** |
| 工作流导出/哈希/凭据 | `verify-workflow-export.mjs` | 19/19 哈希匹配，`findings=[]` |
| 启动表 | `verify-startup-table.mjs` | PASS，`forbidden_hits=[]` |
| 健康矩阵 | `stack-health.mjs` | 6 宿主 + 8 容器网络 + 8 容器状态 + 3 端口项全绿 |
| 版本/漂移 | `stack-versions.mjs --json` | 20/20 PASS |
| doctor | `stack.ps1 doctor --json` | 6/6 PASS，exit 0 |
| 冷启动/停止/恢复 | `stack.ps1 up` / `down` / `status` | exit 0 / 0 / 0 |
| 真实 L1 评审 | `review.cmd ... --with-evidence` | 分析 job 全 succeeded，产物落 E 盘 |
| 原型五条流程 | `run-flows.mjs`（本轮参数化） | 30 张截图，`errors=[]`，exit 0 |

> 回归口径说明：`validate-tasks.mjs` 的并行组冲突与回滚扫描只作用于**未完成**任务（`status==='done'` 跳过）。本轮把 T1-0/T1-1 置 `done` 后，原先默认三支任务都为 pending 的 3 条单测失去被测对象（表现为 `parallel.conflict` 缺失、`rollback.unsafe` 缺失、通配符表全判不冲突）。修法是在这 3 条用例的 mutator 里显式 `task.status='pending'`，让单测验证规则本身而不依赖真实验收状态；校验器语义未改。修正后 Node 全量 106/106、`stack.ps1 test` node_exit=0。

> 注：`node --test` 的 106 项里包含 20 项计划校验单测，因此“20/20”与“106/106”不是相加关系。

## 10. 生产可复现性（对应 8.1-⑩）

| 维度 | 状态 | 说明 |
|---|---|---|
| compose 配置 | ✅ 与 Git 一致 | `official_compose_matches_git` PASS；8102 与 portrait 挂载都已进基线 |
| 端口/健康/版本数据源 | ✅ | `stack/ports.json`、`stack/versions.json` 唯一来源；doctor 每次核对 |
| 评审配置 | ✅ | 模板 + `-Check`，漂移可发现、可一键还原 |
| 服务进程源码 | ⚠️ 当前一致，登录自启不一致 | 本轮 down/up 由集成分支脚本拉起（PID 文件与 launcher 均指向本分支代码根）；但计划任务 `DouyinStudio-HostServices` 登录后会用主工作区的 `host/` 变体再拉一次（R1） |
| 主工作区脚本 | ⚠️ | `Start-Studio.ps1` / `Start-Renderer.ps1` / `启动调度适配器.ps1` 的“PID 指纹”增强版只存在于主工作区与未推送的 infra 分支，本轮保留 T1-1 版本，未强改 |

**生产切换步骤（建议，未执行）**

1. `git -C E:\抖音流水线 worktree add` 之外，先确认当前服务可停：`pwsh -File .worktrees\p1-wave1\stack.ps1 down`（有任务时加 `--force` 前先人工确认）。
2. 用集成分支目录作为 `code_root` 常驻：把 `stack.ps1`/`stack/`/`Start-Daemon.ps1` 指向 `E:\抖音流水线`（合并后即天然一致），再 `up`。
3. 处理 R1：禁用或改指向 `DouyinStudio-HostServices`（`Disable-ScheduledTask -TaskName DouyinStudio-HostServices`），或把 `host/Autostart.ps1` 改成只调用 `stack.ps1 up`。**本轮未改计划任务，需用户确认。**

**回滚**：`stack.ps1 down` → `git -C E:\抖音流水线 checkout <旧分支>` → 恢复 `compose.yaml.pre-wave1-20261210` → `docker start video-service`（先释放 8102）→ 恢复 `review.config.json.bak.*` → `stack.ps1 up`。

## 11. T1-5 状态（对应 8.1-⑪）

- 交付物：`docs/design/`（9 篇设计文档 + README）、`prototypes/workbench-20261209/`（纯 HTML/CSS/JS，mock 数据，不连 8787）。
- 本轮把原型服务切到集成分支代码重新拉起（8795，index 200，`js/main.js`/`js/seed.js`/`css/app.css`/`js/views/creative.js` 全 200），并复跑五条流程：A 新建作品、B 导演方案、C 预演返工对比、D 生产/审片/发布、E 空态与失败恢复；30 张截图、`errors=[]`、exit 0。
- **仍为 `pending`**：`delivery_state=prototype-delivered`、`human_acceptance=pending`、`production_ui_merged=false`。理由：09 的三方签字（产品/前端/导演）没有发生，生产 `studio/public` 未合并原型。不得据此宣称 T1-5 验收通过。

## 12. T1-2 开工条件（对应 8.1-⑫）

开工卡原文：`T1-2` 等 T1-1 的“端口表/健康契约”。现在：

- ✅ `stack/ports.json` 端口表 + `stack-health.mjs` 三层健康契约已冻结并在真实环境跑通；
- ✅ 8102 契约由实测确认（不是纸面）；
- ✅ T1-0/T1-1 已 `done`，T1-5 设计文档可读（`docs/design/01~09`）；
- ⚠️ 但 T1-2 的 `depends_on` 仍为空、G2-0 还等 T1-2/T1-3/T1-4，属于计划结构，不需要现在改。

**结论：T1-2 满足开工条件，可以起分支。** 起分支前建议先做两件事：

1. **R1 裁决**（宿主服务管理器去留），否则 T1-2 会在两套启动逻辑之间反复踩 PID；
2. 决定 `Start-Renderer.ps1` 是否采用主工作区的“PID 指纹”增强版（当前基线是 T1-1 的简化版，见 §3）。

## 13. 遗留问题（对应 8.1-⑬）

| ID | 问题 | 影响 | 建议 | 归属 |
|---|---|---|---|---|
| R1 | 计划任务 `DouyinStudio-HostServices` + `host/` 变体未纳管，与“唯一 stack.ps1”冲突 | 登录后可能用另一套脚本拉起服务，PID/端口被抢 | 二选一：禁用任务，或让 `Autostart.ps1` 只调 `stack.ps1 up`；完成后删除 `host/` 或降级为只读说明 | T1-2 前 |
| R2 | 主工作区仍脏：8 个修改文件 + `host/` + 5 份报告 + `evidence/2026-12-09-hosting/` | 生产代码与 Git 仍有漂移 | 由用户确认后合并或丢弃；`compose.yaml` 已对齐基线 | 用户 |
| R3 | `Start-Renderer.ps1` 的 PID 指纹增强只在主工作区 | PID 复用可能误判“已在运行” | 在 T1-2 用同一套 `Test-PidIdentity` 收敛 | T1-2 |
| R4 | W4 业务链路 FAIL（导演未返回有效 DSL） | 调度通、业务不通 | 属 P2 导演算法，不在本轮修 | T2-1 |
| R5 | 8102 只绑回环 | 外部机器无法访问评审服务 | 当前设计如此；若将来要远程评审，加网关而不是直接对外发布 | 设计决策 |
| R6 | 8790 回滚策略 | 需要时可恢复验证实例 | `docker update --restart=no` 已保留；恢复前先确认 8790 端口空闲，并由人工确认后再 start | 运维 |
| R7 | T1-5 三方签字 | G2-0 不需要 T1-5，但 P4 前必须完成 | 安排产品/前端/导演评审 | 用户 |
| R8 | 原型截图 4.6MB 进 Git | 仓库体积 | 可接受（与 T1-5 历史 42 张同量级）；如介意改存 E 盘并只留索引 | 后续 |

## 14. 禁止行为核对

- 未强制推送、未 `rebase`、未 `reset --hard`、未改写任何任务分支历史；
- 未删除 C 盘证据、未移动 `p0-20261209`、未删除 worktree/分支/容器/镜像；
- 未把任何 token/key 写入 Git、文档、日志或本报告（只记长度与哈希）；
- 未把 8790 的凭据或 n8n 凭据写入证据（inspect 只取字段子集）；
- 未把 T1-5 标成 `done`，未宣称 P1 整体结束；
- 未修改计划任务、未删除主工作区未提交改动（除 `compose.yaml` 覆盖前已备份）。

## 15. 证据索引

| 文件 | 内容 |
|---|---|
| `stack-up.log` / `stack-down.log` | 冷启动与停止的真实输出 |
| `doctor-before-down.json` / `doctor-after-up.json` | 6 个检查器前后对比（修复前 workflow-export 曾 FAIL） |
| `status-before-down.json` / `status-after-up.json` | 组件/端口只读状态 |
| `versions-after-up.json` | 20 项版本/挂载/端口/一致性检查 |
| `launcher-plaintext-scan-before.json` / `-after-cleanup.json` | launcher 明文扫描（只含长度与哈希） |
| `8790-pre-stop-inspect.json` / `8790-post-stop-inspect.json` | 8790 停用前后（字段子集） |
| `legacy-video-service-inspect.json` | legacy 停用状态 |
| `docker-ps-pre-stop-8790.txt` / `docker-ps-post-stop-8790.txt` | 容器清单前后 |
| `prototype/flow-run.json` + `prototype/screenshots/` | 五条流程 30 步截图与错误列表 |
| `prototype-server.txt` | 原型服务 pid/端口/入口 |
| `stack-test.log` | 106 Node + 6 Python 统一测试输出 |
| 本报告 | 结论、根因、修复、测试、遗留 |
| `README.md` | 本轮交付索引与复跑命令 |
