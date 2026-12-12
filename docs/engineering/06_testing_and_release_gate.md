# 06. 测试体系、发布门禁与容器/Git 规范

> 适用范围：全仓库验证门禁（`package.json`、`studio/scripts/gate.mjs`、`06_n8n调度/verify/stack-health.mjs`）及日常开发与发布流程。

---

## 1. 测试与校验分层

| 层级 | 工具 / 命令 | 覆盖范围与门禁断言 |
|---|---|---|
| 1. 后端与脚本语法 | `node --check <file>` (`npm run check:syntax`) | 动态扫描 `studio/**/*.mjs`（排除 `node_modules`、`public`、`.git`、`.studio-runtime`），确保无 ESM 语法错误 |
| 2. 前端类型检查 | `npm --prefix studio/web exec -- vue-tsc -p studio/web/tsconfig.json --noEmit` (`npm run typecheck`) | 全量检查 `studio/web/src/` Vue SFC 与 TypeScript 严格类型契约 |
| 3. 前端拆包构建 | `npm --prefix studio/web run build` (`npm run build:web`) | 执行 `vue-tsc --noEmit && vite build` 输出至 `studio/public/`，验证懒加载与 `manualChunks` 正常拆分 |
| 4. 构建产物与语法测试 | `studio/test/public-syntax.test.mjs` | 使用 `vm.SourceTextModule` 校验 `studio/public/assets/*.js` 可被 V8 ESM 解析，且源码与产物禁止包含 `location.reload` 与 `#f5f6f4` |
| 5. 后端单测与集成测试 | `node --experimental-vm-modules --test studio/*.test.mjs studio/test/public-syntax.test.mjs` (`npm run test`) | 覆盖数据库 CAS 与审计事件、模型能力矩阵与双策略、资产描述符与生成闭环、知识解析与导演注入、审片返工与孤立任务清理等全套用例 |
| 6. 全栈健康检查 | `node 06_n8n调度/verify/stack-health.mjs --project . --require-tts` (`npm run health`) | 探测宿主机进程（`studio`、`director`、`ops`、`review-runner-8791`、`studio-renderer`、`n8n`）、容器内互通、`127.0.0.1:8102` 端口归属与 `legacy:video-service` 停用断言、以及 `studio-tts` 就绪 |

---

## 2. 统一门禁脚本（`studio/scripts/gate.mjs`）

根目录 `package.json` 提供统一脚本入口，所有门禁仅复用现有工具链（不引入额外第三方 linter）：

```bash
# 完整发布门禁（语法检查 → 前端类型与构建 → 全量单测 → 全栈健康检查）
npm run gate

# 离线/CI 门禁（无 Docker/实机服务时跳过 stack-health.mjs）
npm run gate:offline

# 分项执行
npm run check:syntax
npm run typecheck
npm run build:web
npm run test
npm run health
```

`studio/scripts/gate.mjs` 支持参数：
- `--only-syntax`：仅执行 `studio/**/*.mjs` 的 `node --check`；
- `--skip-build`：跳过前端构建步骤；
- `--skip-health`：跳过全栈健康检查步骤（对应 `npm run gate:offline`）。

---

## 3. 容器更新与实机回归工作流

1. `compose.yaml` 中 `douyin-studio-studio-1` 以 `./studio:/app:ro` 只读挂载工作台源码，并挂载 `./.studio-runtime:/runtime`、`/assets:ro`、`/asset-service-assets:ro` 与 `/exchange:ro`。
2. 修改 `studio/` 后端代码或重新执行 `npm run build:web` 更新 `studio/public/` 后：
   - 若仅修改 `studio/` 下代码，重启容器使 `server.mjs` 重新加载（例如 `docker compose restart studio` 或 `pwsh -File .\stack.ps1 restart studio`）；
   - 若修改了 `compose.yaml` 环境变量或卷挂载，必须重建容器（`docker compose up -d --force-recreate studio`）。
3. 容器就绪后依次验证：
   - `GET http://127.0.0.1:8787/api/health` 关键服务就绪；
   - `npm run gate`（含 `stack-health.mjs --require-tts`）退出码 `0`。
4. 实机回归验证严禁污染生产或 Git 仓库，测试临时数据应可清理或限定在隔离项目/测试目录内。

---

## 4. Git 提交与安全红线

1. **严禁修改、暂存或提交的文件/目录**：
   - `.env`、`studio/.env`、`*.key`
   - `studio.sqlite` / `studio.sqlite-wal` / `studio.sqlite-shm`
   - `.studio-runtime/` 全部运行时数据与密钥文件
   - `拆解素材/` 内原始 ZIP 文件
2. **目录稳定性红线**：不得擅自移动或重命名 `06_n8n调度/`、`02_模块交付/` 等被 `compose.yaml`、`stack.ps1`、`ops` 与 n8n 硬引用的目录。
3. **发布前强制检查**：
   - 提交前执行 `git status --short` 核对变更清单，确认无运行时产物与敏感文件混入；
   - 确认 `npm run gate:offline`（若在实机完整环境则 `npm run gate`）全绿通过后再执行 `git commit` 与 `git push`。
