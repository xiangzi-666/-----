# 导演执行框架（Sprint 1：主仓执行接入）

本模块是主仓在 Sprint-1 里承担的**引擎侧与执行侧**部分：一份引擎能力契约（draft）、一个把
plan/binding 真正送进 DSL Compiler 与 Godot 的生产 runner、以及对应的 node:test 与实测验收数据。

导演逻辑不在这里。剧本→场景→镜头→表演→时间轴→plan/binding 的规划在外部导演仓
（`E:\AnimationLab\worktrees\sprint-01-director-core`，分支 `task/sprint-01-director-core`），
本模块只消费它的产物，避免两仓各写一套导演。

## 1. 文件构成

| 路径 | 作用 |
| --- | --- |
| `capabilities/engine-capabilities.draft.json` | 引擎能力契约 0.1.0-**draft**：画布、事件/机位/交互词表、不支持项、draft 字段，附实测探针证据 |
| `runner/sprint1Runner.mjs` | 生产 runner：能力闸门 → binding 闸门 → `dslcompiler compile-plan` → `Invoke-IRRender.ps1` → `evidence.json` |
| `Invoke-Sprint1.ps1` | PowerShell 包装，供 n8n / 人工一键调用 |
| `tests/*.test.mjs` | 能力契约、binding 闸门、证据解析、可选真实链路，共 13 个 node:test |

## 2. 执行链路（全部是真实命令，没有替身）

```
导演仓 dist/cli.js plan --input <director-input.json> --out-dir E:\AnimationLab\director-runs
        ↓  plan.json + binding.json + validation.json + findings.json + provenance.json
本模块 binding 闸门（unbound 非空 / 空机位 / cue 缺 start·duration 直接拒）
        ↓
E:\AnimationLab\.venv-contracts\Scripts\python.exe -m dslcompiler compile-plan --plan … --binding … --out ir.json --project-id …
        ↓  production-ir/1（schema + semantic PASS）
pwsh -File E:\AnimationLab\tools\ir-runtime\Invoke-IRRender.ps1 -IrPath …\ir.json
        ↓  run-a / run-b 双跑 + verify_frames.py 逐帧重建 + manifest 校验
evidence.json（plan/binding/ir 的 sha256、双跑一致性、帧数、能力清单 sha、三仓 HEAD）
```

```powershell
# 从导演输入跑完整链路（推荐）
.\Invoke-Sprint1.ps1 -InputJson E:\AnimationLab\worktrees\sprint-01-director-core\test-fixtures\sprint1\last-letter.input.json -ProjectId last-letter

# 已有 plan/binding，只做编译 + 渲染
.\Invoke-Sprint1.ps1 -Plan E:\AnimationLab\director-runs\<runId>\plan.json -Binding E:\AnimationLab\director-runs\<runId>\binding.json -ProjectId last-letter

# 只编译不渲染
.\Invoke-Sprint1.ps1 -Plan …\plan.json -Binding …\binding.json -SkipRender
```

退出码：0 成功；非 0 时 stderr 打印 `SPRINT1_FAIL <code>`，code 取值为
`CAPABILITIES_MISSING / CAPABILITIES_INVALID / INPUT_MISSING / DIRECTOR_OUTPUT_INVALID /
DIRECTOR_BLOCKED / BINDING_UNBOUND / BINDING_INVALID / STEP_FAILED / RENDER_SUMMARY_MISSING /
RENDER_NOT_DETERMINISTIC`。失败不写 evidence.json，不假装通过。

路径覆盖用环境变量：`SPRINT1_DIRECTOR_REPO`、`SPRINT1_COMPILER_DIR`、`SPRINT1_PYTHON`、
`SPRINT1_RENDER_SCRIPT`、`SPRINT1_RUNS_DIR`、`SPRINT1_PWSH`、`SPRINT1_NODE`。

## 3. 引擎能力契约为什么是 draft

`sprint-01-engine` 尚未交付 `engine-capabilities.json`。按任务书要求：读现有已验证能力、框架独立可开发、
未确认字段标 draft、**不冻结公共契约**。因此：

- `status: draft`，`walkSpeedPxPerFrame`、`characterActions`、`camera.close_up.zoom`、`scene.depth`、
  `prop.stateAliases` 列入 `draftFields`；
- 每一条数值都附 `probeEvidence`，写明是哪次实跑量出来的，不写"文档说"；
- `actorFacingSetState: false` 与 `set-state-facing` 进 `unsupported`，原因见 §5 第 1 条。

引擎侧交付同名文件后，把路径给 `SPRINT1_*` 或直接替换本文件并把 `status` 改 `confirmed` 即可，runner 与导演仓的
`loadEngineCapabilities` 都按同一 schema 读取。

## 4. 实测验收数据（2026-12-10，本机）

| 项 | 用例 A《最后一封信》 | 用例 B《夜班交接》 |
| --- | --- | --- |
| runId | `20261210090748-441d57f6` | `20261210090839-415cad94` |
| 导演状态 | warning（两条 CAPABILITY_UNCONFIRMED 类提示） | warning |
| 镜头 / 总帧 | 3 镜头 / 360 帧（12.0s） | 2 镜头 / 360 帧 |
| 编译 | `compile-plan` OK，contact `S02-interact-letter @163 stand_x=182 point_world=(193,124)` | `compile-plan` OK，3 事件、无道具 |
| 渲染 | `VERIFY PASS 360/360`，双跑 `identical`，manifest `PASS` | `VERIFY PASS 360/360`，双跑 `identical`，manifest `PASS` |
| 接触像素实测 | hand 中心 `(193.0, 124.0)` 与编译器 `point_world` 完全一致，`max_trace_error=0.0` | — |

主仓 runner 自身跑通的一次（从导演输入到渲染证据）：runId `20261210091312-441d57f6`，
`SPRINT1_OK sprint1-e2e frames=360 determinism=identical`，evidence 记录
pipeline HEAD `f02b9807`、director HEAD `e880c849`、capabilities `draft`。

**真实模型规划**：以本地 OpenAI 兼容端点（`qwen3-4b-instruct`，`127.0.0.1:18080`）跑 1 次调用
（runId `20261210091505-441d57f6`，`--max-model-calls 1`），编译 OK、渲染 `360/360 identical`。
遥测落 `E:\AnimationLab\director-runs\_telemetry\usage.jsonl`：
`stage=shot-framing status=invalid_output httpStatus=200 input=464 output=158 latencyMs=2987`。
4B 模型输出不满足 `shot-framing/1`，框架记 `MODEL_UNAVAILABLE` 并保留程序取景——预算生效、
失败不重试、几何不被模型改动。

**负例（缺失资产 / 不支持动作）**：用例 A 去掉两条批准后，导演阶段即 `blocked`，错误项为
`PROP_SUBSTITUTED`（道具"信件"无同名资产，只能选 `prop/button_l@1`）与
`ACTION_APPROXIMATION`（"把信递给她"无对应动作）。runner 输出
`SPRINT1_FAIL DIRECTOR_BLOCKED: … PROP_SUBSTITUTED, ACTION_APPROXIMATION`，退出码 1，不进入编译，不静默降级。

**局部返工**：只把 S03 时长 110→140 帧（总长 360→390），S01/S02 的镜头哈希前后完全相同；
重编重渲后 `390/390 identical`，与返工前渲染逐帧比对 **359/360 帧字节相同**，差异只出现在被改镜头尾部。

**测试**：导演仓 `node --test` 18/18 通过（`sprint1.framework` 9 + `sprint1.revise` 4 + `sprint1.model` 5 中的可见部分）；
本模块 `node --test tests/*.test.mjs` 12 通过 1 跳过（跳过项是需要真实 run 目录的集成用例，用
`SPRINT1_INTEGRATION=1 SPRINT1_RUN_DIR=<runDir>` 打开）。

## 5. 已知问题与规避（都是实测，不是猜测）

1. **`set_state {facing}` 被契约拒绝**：编译器 `_compile_set_state` 写通道 `facing`，
   `contracts/tools/validate_contracts.py` 期望 `state.facing`。已在能力清单记 `actorFacingSetState=false`，
   导演侧改用 1px 重心位移表达转向。修契约前不要用 facing 通道。
2. **close_up `zoom≥3` 无法通过像素重建**：相机位置落到 163.67 半像素，Godot 与 `verify_frames.py`
   的整数裁剪不一致（103 帧差异）；`zoom=2`（half=80/45 恒整数）可 360/360 通过。zoom 上限仍是 draft。
3. **`Invoke-IRRender.ps1 -SkipSecondRun`** 的末尾 summary 会因缺 `identical_frames` 报错，runner 不使用该参数。
4. **语义匹配仍是 draft**：多道具/多场景的角色-道具-场景语义打分只做过单例验证，
   道具替换一律要求人工批准，不允许框架自行"看起来像"就替换。
5. 导演仓主工作树（HEAD `c425499`）的 `dist/cli.js` 没有 `plan` 子命令；`DEFAULT_PATHS` 因此优先解析
   `worktrees/sprint-01-director-core`，也可用 `SPRINT1_DIRECTOR_REPO` 显式指定。
6. 渲染是单进程串行、窗口 Vulkan；同机同驱动逐字节可复现，跨 GPU/驱动不保证。

## 6. 复验

```powershell
cd E:\抖音流水线\02_模块交付\导演执行框架
node --test tests/*.test.mjs

# 真实链路（用例 A）
.\Invoke-Sprint1.ps1 -InputJson E:\AnimationLab\worktrees\sprint-01-director-core\test-fixtures\sprint1\last-letter.input.json -ProjectId last-letter

# 负例（应当失败）
.\Invoke-Sprint1.ps1 -InputJson E:\AnimationLab\worktrees\sprint-01-director-core\test-fixtures\sprint1\last-letter.raw.input.json
```
