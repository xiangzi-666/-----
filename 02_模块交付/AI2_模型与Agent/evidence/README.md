# 证据索引（AI-2 E2E）

- `task.json` / `result.json`：v6 任务、方案、DSL/preview 引用、usage、复核
- `events.jsonl`：32 条事件（模型调用、工具调用、阶段约束、复核、版本）
- `tools.jsonl`：13 次工具调用（工具名、状态、耗时、参数）
- `usage.jsonl`：10 条模型调用台账（director 9 + reviewer 1）
- `v3.json` / `v6.json` / `index.json`：返工前/后独立版本与版本索引
- `dsl-v6.json`：v6 真实 DSL（3 镜头、450 帧、3 资产、按压交互）
- `compile.json`：真实 IR 编译结果（jobId/450 帧）
- `compile-report-v6.json`：production-ir/1 校验与资产解析报告
- `render-manifest.json`：Godot 450 帧 manifest、根哈希、双跑一致
- `frame00000000.png` / `frame00000090.png` / `frame00000360.png` / `frame00000449.png`：0 / shot-02 起点 / shot-03 起点 / 末帧
- `ai-review.json`：独立复核结论（needs_revision，score 65）
- `studio-model-probe.json`：模型能力探测证据（text/tools/toolResult/structured/streaming）
- `studio-agent-bindings.json`：director 绑定
- `binding-gate.txt`：未探测模型绑定被 409 拒绝
- `studio-models-server.diff`：studio 代码增量
- `test-output.txt`：27/27 单测
- `studio-code-checks.txt`：快照/探测/门禁代码存在性检查
