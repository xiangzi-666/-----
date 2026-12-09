# 2026-12-10 P1 第一批集成与收口 · 证据索引

> 分支 `integ/p1-wave1-20261210`，工作树 `E:/抖音流水线/.worktrees/p1-wave1`，运行根 `E:/抖音流水线`。
> 结论与根因分析看 [`02-integration-report.md`](02-integration-report.md)。

## 交付物

| 文件 | 说明 |
|---|---|
| `02-integration-report.md` | 集成验收报告：合并结果、3 处运行态漂移、5 个缺陷修复、13 问回答、遗留问题 |
| `stack-up.log` / `stack-down.log` | 真机冷启动 / 停止输出（exit 0） |
| `doctor-before-down.json` / `doctor-after-up.json` | 6 个检查器前后结果（修复前 workflow-export FAIL） |
| `status-before-down.json` / `status-after-up.json` | 组件与端口只读状态 |
| `versions-after-up.json` | 20 项版本/挂载/端口/compose 一致性 |
| `launcher-plaintext-scan-before.json` / `-after-cleanup.json` | launcher 明文扫描（只记长度与 SHA256，不含值） |
| `8790-pre-stop-inspect.json` / `8790-post-stop-inspect.json` | 8790 停用前后（字段子集，不 dump env） |
| `legacy-video-service-inspect.json` | legacy `exited` + `restart=no` |
| `docker-ps-pre-stop-8790.txt` / `docker-ps-post-stop-8790.txt` | 容器清单前后 |
| `prototype/flow-run.json` | 五条流程 30 步截图清单，`errors=[]` |
| `prototype/screenshots/` | 30 张流程截图（A/B/C/D/E） |
| `prototype-server.txt` | 原型服务 pid、端口、入口 |
| `stack-test.log` | `stack.ps1 test`：105 Node + 6 Python |

## 复跑命令

```powershell
cd E:\抖音流水线\.worktrees\p1-wave1

# 1) 工程校验
docker compose -f E:\抖音流水线\compose.yaml config --quiet
node docs/architecture-recovery/verify/validate-tasks.mjs
node docs/architecture-recovery/verify/validate-tasks.mjs --strict-docs
node docs/architecture-recovery/verify/render-task-registry.mjs --check
node 06_n8n调度/verify/verify-startup-table.mjs --json
node 06_n8n调度/verify/verify-workflow-export.mjs --json
pwsh -File stack.ps1 test

# 2) 负向测试（受控环境，不碰生产）
pwsh -File stack\test\run-negative.ps1 -OutFile E:\抖音流水线\.studio-runtime\test\p1-wave1-negative\result.json
pwsh -File stack\test\run-launcher-secret.ps1 -OutFile E:\抖音流水线\.studio-runtime\test\p1-wave1-launcher\result.json

# 3) 运行验收（确认无未结束任务后串行执行）
pwsh -File stack.ps1 status --json
pwsh -File stack.ps1 doctor --json
pwsh -File stack.ps1 down
pwsh -File stack.ps1 up
pwsh -File stack.ps1 doctor --json

# 4) 评审配置与 8102 契约
pwsh -File tools\deploy\Apply-ReviewRuntimeConfig.ps1 -Check
docker port douyin-studio-studio-video-1 8102/tcp
curl http://127.0.0.1:8102/health

# 5) 原型五条流程（先起服务）
cd prototypes\workbench-20261209; node serve.mjs 8795
$env:P1_SHOTS_DIR='E:\抖音流水线\.worktrees\p1-wave1\docs\architecture-recovery\evidence\2026-12-10-p1-wave1\prototype\screenshots'
$env:P1_FLOW_OUT='E:\抖音流水线\.worktrees\p1-wave1\docs\architecture-recovery\evidence\2026-12-10-p1-wave1\prototype\flow-run.json'
node ..\..\docs\architecture-recovery\evidence\2026-12-09-p1-5\tools\run-flows.mjs
```

> 运行验收必须在业务空闲时做；`down` 检测到 `queued/running` 任务会拒绝执行（exit 1），确认后才可加 `--force`。
