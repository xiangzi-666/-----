# 能力探测：四态、协议与真实结果

## 1. 四态定义

| 状态 | 含义 | 典型证据 |
| --- | --- | --- |
| `supported` | 实际请求验证通过 | 返回合法文本/tool_calls/JSON/SSE；视觉红蓝双图均答对 |
| `unsupported` | 接口明确拒绝或确定性未按协议返回 | HTTP 400/500 且错误语义为 `not supported`；工具请求只返回文本、无 `tool_calls` |
| `unknown` | 未探测，或返回内容不足以判断（例如视觉返回非颜色文本） | 未运行该能力、视觉回答“看不清” |
| `error` | 探测过程异常，不能据此判断支持或不支持 | 429 限流、超时、5xx、响应结构非法 |

`probe.ok` 只表示文本探测成功，**不代表其他能力通过**；UI 与绑定判断使用逐项 `capabilityMatrix`，不把 `probe.ok` 染成绿色“全部通过”。

## 2. 探测项

- `text`：发送“只回复两个字：可用”，空内容判 unsupported。
- `tools`：提供 `get_server_time` 函数定义；只有返回原生 `tool_calls` 才 supported；返回文本则 unsupported。
- `toolResult`：把上一步 `tool_calls` 与 `tool` 消息回填，验证是否能消费工具结果。
- `structuredOutput`：依次尝试 `response_format=json_schema` → `json_object` → 提示词 JSON；记录实际命中的协议，三者分开，不把“提示词 JSON”冒充原生结构化。
- `jsonPrompt`：单独验证提示词 JSON 是否可解析。
- `imageInput`：8×8 红/蓝 PNG data URI，两次都答对才 supported；答错 unsupported；答非颜色 unknown。
- `videoInput`：16×16 单帧 MP4 data URI；接口接受且返回非空文本才 supported。
- `streaming`：`stream:true`，至少 2 个 SSE data 块才 supported。
- `image` / `multimodal`：兼容旧字段，矩阵中展示但角色契约以 `imageInput/videoInput` 为准。

探测指纹：`baseUrl + protocol + modelName + modelVersion + PROBE_SCHEMA`。改名、改地址、改版本、升级 schema 都会让旧结论 stale；stale 不允许绑定/执行，必须重测。

## 3. 真实 llama.cpp 结果（隔离 smoke，非生产）

- 供应商：`http://127.0.0.1:18080/v1`，模型 `qwen3-4b-instruct`
- 接口：`POST /api/models/79de8d10-15a5-4a37-9a65-1a162b8ec100/test`，`scope=full`
- 结果文件：`real-probe.json`
- 耗时：约 1.24s（本次记录；此前一次约 1.6s）

| 能力 | 状态 | 证据 |
| --- | --- | --- |
| text | supported | HTTP 200，返回“可用” |
| tools | supported | 原生 `tool_calls: get_server_time({})` |
| toolResult | supported | 回填后返回服务器时间 |
| structuredOutput | supported | `protocol=json_schema`，返回 `{"ok":true,"n":3}` |
| jsonPrompt | supported | 提示词 JSON 可解析 |
| streaming | supported | 7 个 SSE 数据块 |
| imageInput | unsupported | HTTP 500 `image input is not supported`（llama.cpp 未加载 mmproj） |
| videoInput | unsupported | HTTP 500 `video input is not supported` |
| image | unknown | 未单独探测 |
| multimodal | unknown | 未单独探测 |

矩阵汇总：`declared=1, verified=6, unsupported=2, unknown=2, error=0, conflicts=0, stale=false`；该模型角色为 `director`，`readyForRole=true`。

## 4. 边界

- 供应商测试只证明网络与鉴权可达，不产生模型能力结论；`capabilitiesProbed:false` 明确写在响应里。
- 探测请求使用最小样本，不判定画质、语义或长上下文；`contextWindowTokens` 只来自供应商元数据或人工填写，未知保持 `null`。
- 429/超时/5xx 记为 `error`，不是 `unknown`，更不是 `unsupported`；UI 用不同颜色和文字区分。
- 旧探测 schema（v1/v2）会被新代码判 stale；生产 director 绑定当前就是旧 schema，需重测后才能用于新 production 任务。
