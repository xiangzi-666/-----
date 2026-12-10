/**
 * 统一 AI 执行层的公共契约（provider 无关）。
 *
 * 业务角色只构造 ExecutionRequest、只读 ExecutionResult，不接触任何供应商
 * 报文格式；供应商协议差异全部落在 adapters/ 下。
 *
 * 两种执行语义：
 * - model：一次模型请求（文本 / 结构化输出 / 工具调用 / 视觉输入），有 usage。
 * - agent：一次智能体任务（独立工作目录、文件产物、过程事件、可取消），
 *   usage 允许为空，不能按 chat completion 假设。
 *
 * 约定：未知 token 保持 null，不写 0；失败必须带可分类的 error.code。
 */

export const EXECUTION_SCHEMA_VERSION = 'studio.execution.v1';

export const MODEL_CAPABILITIES = ['text', 'structuredOutput', 'jsonPrompt', 'tools', 'toolResult', 'imageInput', 'videoInput', 'streaming'];
export const AGENT_CAPABILITIES = ['taskRun', 'fileArtifacts', 'processEvents', 'cancel', 'sandboxedWorkdir'];

export const ADAPTER_STATUS = ['available', 'not_installed', 'unavailable'];

function coded(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

/** 只接受 http(s)，拒绝带凭据/查询串的 Base URL，避免把密钥写进地址栏或日志。 */
export function normalizeBaseUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) throw coded('EXECUTION_BASE_URL_REQUIRED', '执行来源缺少 Base URL');
  let parsed;
  try { parsed = new URL(raw); } catch { throw coded('EXECUTION_BASE_URL_INVALID', `Base URL 不是合法地址：${raw.slice(0, 120)}`); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw coded('EXECUTION_BASE_URL_INVALID', 'Base URL 只允许 http/https，且不能包含账号、查询串或锚点');
  }
  return raw.replace(/\/+$/, '');
}

/**
 * 能力画像：把模型记录里的“声明值”和“实测值”分开表达。
 * declared 来自人工/目录同步，tested 来自四态探测；两者都不猜测。
 */
export function capabilityProfile(source = {}) {
  const declared = source.capabilities ?? {};
  const matrix = source.capabilityMatrix ?? null;
  const tested = source.probe?.capabilities ?? null;
  const state = capability => {
    const probeValue = tested ? tested[capability] : null;
    if (probeValue === true) return 'supported';
    if (probeValue === false) return 'unsupported';
    const declaredValue = declared[capability];
    if (declaredValue === true) return 'declared_only';
    if (declaredValue === false) return 'declared_unsupported';
    const cell = matrix?.cells?.find?.(item => item.id === capability);
    if (cell?.status) return cell.status;
    return 'unknown';
  };
  return Object.fromEntries(MODEL_CAPABILITIES.map(id => [id, state(id)]));
}

export function missingCapabilities(profile, required = []) {
  return required.filter(id => !['supported', 'declared_only'].includes(profile[id]));
}

/**
 * 统一任务请求。调用方传业务字段，这里补齐 schema 与校验，不解析供应商报文。
 */
export function executionRequest(input = {}) {
  const semantics = input.semantics === 'agent' ? 'agent' : 'model';
  const model = input.model ?? {};
  const request = {
    schemaVersion: EXECUTION_SCHEMA_VERSION,
    semantics,
    adapterId: input.adapterId ? String(input.adapterId) : null,
    requestId: input.requestId ? String(input.requestId) : null,
    model: {
      providerId: model.providerId ?? null,
      providerName: model.providerName ?? null,
      modelId: model.modelId ?? null,
      modelName: model.modelName ?? null,
      baseUrl: model.baseUrl ?? null,
      key: model.key ?? '',
      params: model.params ?? null,
      body: model.body ?? null,
      capabilities: model.capabilities ?? null,
      contextWindowTokens: model.contextWindowTokens ?? null,
      maxOutputTokens: model.maxOutputTokens ?? null,
    },
    input: {
      messages: Array.isArray(input.messages) ? input.messages : [],
      responseFormat: input.responseFormat ?? null,
      tools: Array.isArray(input.tools) ? input.tools : null,
      toolChoice: input.toolChoice ?? null,
      temperature: input.temperature ?? null,
      maxOutputTokens: input.maxOutputTokens ?? null,
      stream: input.stream === true,
    },
    agent: semantics === 'agent' ? {
      instruction: String(input.agent?.instruction ?? '').slice(0, 20000),
      workdir: input.agent?.workdir ?? null,
      permissions: input.agent?.permissions ?? null,
      inputs: Array.isArray(input.agent?.inputs) ? input.agent.inputs : [],
      expectedArtifacts: Array.isArray(input.agent?.expectedArtifacts) ? input.agent.expectedArtifacts : [],
    } : null,
    context: {
      jobId: input.context?.jobId ?? null,
      projectId: input.context?.projectId ?? null,
      planId: input.context?.planId ?? null,
      versionId: input.context?.versionId ?? null,
      directorTaskId: input.context?.directorTaskId ?? null,
      executionId: input.context?.executionId ?? null,
      dispatch: input.context?.dispatch ?? null,
      stage: input.context?.stage ?? null,
      attempt: input.context?.attempt ?? null,
      agentRole: input.context?.agentRole ?? null,
      timeoutMs: Number(input.context?.timeoutMs ?? 0) || null,
      budget: input.context?.budget ?? null,
      configSnapshotId: input.context?.configSnapshotId ?? null,
      traceId: input.context?.traceId ?? null,
    },
  };
  if (semantics === 'model') {
    if (!request.model.modelName) throw coded('EXECUTION_MODEL_REQUIRED', '执行请求缺少模型名称');
    if (!request.model.baseUrl) throw coded('EXECUTION_BASE_URL_REQUIRED', '执行请求缺少执行来源地址');
    if (!request.input.messages.length) throw coded('EXECUTION_MESSAGES_REQUIRED', '模型请求缺少 messages');
  }
  return request;
}

/** 统一执行结果；错误也可用同一形状返回，便于上层统一展示。 */
export function executionResult({
  ok = true, status = 'ok', adapterId = null, model = {}, output = {}, usage = null,
  error = null, meta = {},
} = {}) {
  return {
    schemaVersion: EXECUTION_SCHEMA_VERSION,
    ok,
    status,
    adapterId,
    providerId: model.providerId ?? null,
    modelId: model.modelId ?? null,
    modelName: model.modelName ?? null,
    output: {
      text: output.text ?? null,
      structured: output.structured ?? null,
      toolCalls: Array.isArray(output.toolCalls) ? output.toolCalls : null,
      artifacts: Array.isArray(output.artifacts) ? output.artifacts : null,
      events: Array.isArray(output.events) ? output.events : null,
      finishReason: output.finishReason ?? null,
    },
    usage: usage ? {
      inputTokens: usage.inputTokens ?? null,
      outputTokens: usage.outputTokens ?? null,
      totalTokens: usage.totalTokens ?? null,
      cachedInputTokens: usage.cachedInputTokens ?? null,
      reasoningTokens: usage.reasoningTokens ?? null,
      usageSource: usage.usageSource ?? 'unknown',
    } : null,
    error: error ? {
      code: error.code ?? 'EXECUTION_FAILED',
      message: String(error.message ?? error).slice(0, 1800),
      retryable: error.retryable ?? null,
      httpStatus: error.httpStatus ?? null,
    } : null,
    meta: {
      callId: meta.callId ?? null,
      durationMs: meta.durationMs ?? null,
      startedAt: meta.startedAt ?? null,
      endedAt: meta.endedAt ?? null,
      attempt: meta.attempt ?? null,
      stage: meta.stage ?? null,
      ...meta,
    },
  };
}

/** Normalize an OpenAI-compatible usage payload without inventing zeros. */
export function usageDetail(payloadUsage) {
  const usage = payloadUsage && typeof payloadUsage === 'object' ? payloadUsage : {};
  const num = value => (value === undefined || value === null || value === '' ? null : (Number.isFinite(Number(value)) ? Number(value) : null));
  const input = num(usage.input_tokens ?? usage.prompt_tokens);
  const output = num(usage.output_tokens ?? usage.completion_tokens);
  const total = num(usage.total_tokens) ?? (input !== null && output !== null ? input + output : null);
  const cached = num(usage.prompt_tokens_details?.cached_tokens ?? usage.cached_input_tokens ?? usage.cache_read_input_tokens);
  const reasoning = num(usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens);
  const any = input !== null || output !== null || total !== null;
  const complete = input !== null && output !== null && total !== null;
  return {
    inputTokens: input, outputTokens: output, totalTokens: total,
    cachedInputTokens: cached, reasoningTokens: reasoning,
    usageSource: !any ? 'unknown' : complete ? 'provider' : 'provider_partial',
  };
}
