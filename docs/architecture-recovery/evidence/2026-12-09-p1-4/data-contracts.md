# T1-4 数据契约

## 1. 供应商 `providers`

| 字段 | 含义 | 规则 |
| --- | --- | --- |
| `id` | 供应商 UUID | 不可变 |
| `name` | 显示名 | 必填；同一归一化 Base URL + 名称重复时 409 |
| `providerType` / `kind` | `language / vision / image / tts` | 影响模型目录类别提示 |
| `protocol` | `openai-compatible / cosyvoice-local / image-generic` | 能力探测只对 OpenAI 兼容协议执行 |
| `baseUrl` | 接口根地址 | 归一化后存储；`endpointFor` 统一处理 `/v1`、`/chat/completions`、`/models` 重复 |
| `apiKeySealed` | 加密后的密钥 | 只写；公开响应只返回 `credential.configured` 与 `keyLast4`；空字符串表示本地无密钥 |
| `connection` | 最近连接检测 | `status/ok/checkedAt/latencyMs/error/errorKind/httpStatus/modelsCount/shape`，成功和失败都持久化 |
| `configVersion` | 配置版本 | 修改 Base URL/密钥/停用/归档时递增；修改后旧连接状态置 `unknown` |
| `enabled` / `archived` | 启停/软归档 | 删除是软归档，历史任务/台账仍可引用 |
| `supportedInterfaces` | 声明接口 | 不参与能力判定 |

连接状态：`ok / auth_failed / timeout / dns_error / refused / invalid_response / network_error`。

## 2. 模型 `models`

| 字段 | 含义 | 规则 |
| --- | --- | --- |
| `id` | 模型 UUID | 独立身份 |
| `providerId` | 所属供应商 | 必填 |
| `modelName` | 工作台内部模型名 | 可编辑；改名会使旧探测失效 |
| `providerModelName` | 供应商实际模型名 | 同步时写入；请求体使用它 |
| `displayName` | 界面显示名 | 可空 |
| `role` | 业务角色 | `director / reviewer / script_writer / asset_generator / video_reviewer / optimizer / voice_tts` |
| `category` | `language / vision / image` | 目录声明视觉输入时自动设为 vision |
| `capabilities` | 声明能力 | `text/image/multimodal/tools/toolResult/structuredOutput/jsonPrompt/streaming/imageInput/videoInput`；`true/false/null`，`null` 表示未声明，绝不伪造 |
| `contextWindowTokens` | 上下文长度 | 未知为 `null`；同步只补空缺，不覆盖人工值 |
| `maxOutputTokens` | 最大输出 | 未知为 `null` |
| `params` | `temperature/topP/maxTokens/timeoutMs/retries` | 默认值 + 覆盖；请求只发送白名单 |
| `paramSupport.reasoningEffort` | 是否确认支持 reasoning_effort | `true` 才发送；`null/false` 不发送 |
| `probe` | 最近探测 | `ok` 只表示文本通过；还存 `items/evidence/protocols/summary/fingerprint/serverModel/...` |
| `configVersion` | 模型配置版本 | 每次 PUT 递增；创建/同步为 1 |
| `enabled` / `archived` | 启停/软归档 | 绑定检查会拒绝停用/归档模型 |

重复规则：同一 `providerId + providerModelName` 只能有一个模型（即使角色不同）；不同供应商的同名模型是不同 ID。

## 3. 角色绑定 `agent_bindings`

| 字段 | 含义 |
| --- | --- |
| `agentKey` | 7 个角色之一 |
| `modelId` | 绑定模型；`null` 表示未绑定 |
| `enabled` | 绑定开关 |
| `requiredCapabilities` | 角色必需能力（默认来自角色 profile，可追加） |
| `optionalCapabilities` | 可选能力（不阻塞绑定） |
| `params` | 角色覆盖参数（`temperature/maxTokens/timeoutMs/reasoningEffort`） |
| `budget` | `maxCalls/maxTokens` |
| `configVersion` | 绑定配置版本，保存时递增 |
| `lastVerification` | 最近一次成功绑定的模型/供应商/快照/时间 |

绑定状态：`unbound / ready / configured_not_wired / capability_gap / disabled`；`script_writer` 当前 `wired:false`（只配置，不接入执行层）。

绑定校验顺序：模型存在 → 模型启用 → 供应商启用 → 角色匹配 → 探测 fresh → 必需能力全部 satisfied（`verified` 或 `probe-only` 均算实测支持）。任何一步失败都返回明确错误，不静默回退旧 settings。

## 4. 任务配置快照 `model-config-snapshot/1`

`freezeModelSnapshot()` 生成，任务 `config` 内每个角色保存一份，`clean(job)` 只投影摘要：

| 字段 | 含义 |
| --- | --- |
| `schema` | `model-config-snapshot/1` |
| `agentRole` | `director/reviewer` |
| `providerId/providerName` | 供应商身份 |
| `modelId` | 模型 ID |
| `providerModelName` | 真实请求模型名 |
| `modelVersion` | 模型版本（可空） |
| `baseUrl` | 当次请求地址 |
| `configVersion/modelConfigVersion` | 绑定/模型配置版本 |
| `params/paramsApplied/paramsSkipped` | 解析后的参数与跳过原因 |
| `capabilities` | 当时的实测/声明能力 |
| `probe` | 探测摘要（不含密钥） |
| `budget` | 当次预算 |
| `configSnapshotId` | 快照哈希 |
| `frozenAt/hash` | 冻结时间与内容哈希 |

快照不含 `apiKey`/`sealed key`；任务记录、日志、迁移报告均不输出凭据。

## 5. 任务与台账

- 创建 production 任务：director + reviewer 必须已绑定、能力 fresh；否则 409 `MODEL_BINDING_MISSING` / `MODEL_BINDING_DISABLED` / `MODEL_CAPABILITY_GAP`。
- `job.models`：当前批次模型摘要；`job.configHistory`：重试产生的历史摘要（`reason: retry_latest`），旧任务不会因全局绑定改变而漂移。
- `usage_log` 新增 `providerModelName/configSnapshotId/callId`；本轮写入，统计口径留给 T1-3。
