/**
 * OpenAI 兼容执行适配器（模型请求型）。
 *
 * 覆盖三类实际执行来源：
 * - 本地 llama.cpp 的 /v1/chat/completions；
 * - 官方云端 / 第三方 OpenAI 兼容端点；
 * - 本地其他兼容服务（Ollama 的 /v1 等）。
 *
 * 只负责“请求 → 响应 → 统一结果 + 一条调用遥测”，不决定创作内容。
 */
import { request } from '../http.mjs';
import { executionResult, usageDetail } from '../contracts.mjs';

export function createChatAdapter({ id = 'openai-compatible', label = 'OpenAI 兼容接口' } = {}) {
  return {
    id,
    label,
    semantics: 'model',

    async execute(task, options = {}) {
      const { model, input, context = {} } = task;
      const startedMs = Date.now();
      const startedAt = new Date().toISOString();
      const timeout = Number(options.timeoutMs ?? context.timeoutMs ?? 0) || 150000;
      const recorder = options.telemetry?.beginCall
        ? options.telemetry.beginCall({
          job: options.job, stage: options.stage, attempt: options.attempt,
          agentRole: options.agentRole, config: options.config,
        })
        : null;
      const signal = options.signal ?? null;
      const url = `${String(model.baseUrl).replace(/\/+$/, '').replace(/\/chat\/completions$/, '')}/chat/completions`;
      const body = {
        model: model.modelName,
        messages: input.messages,
        stream: false,
        ...(model.body ?? {}),
      };
      if (input.responseFormat) body.response_format = input.responseFormat;
      if (Array.isArray(input.tools) && input.tools.length) {
        body.tools = input.tools;
        if (input.toolChoice) body.tool_choice = input.toolChoice;
      }
      if (input.temperature !== null && input.temperature !== undefined) body.temperature = input.temperature;
      if (input.maxOutputTokens) body.max_tokens = input.maxOutputTokens;

      try {
        const response = await request(url, {
          data: body,
          headers: model.key ? { authorization: `Bearer ${model.key}` } : {},
          timeout,
          signal,
        });
        const payload = await response.json();
        const detail = usageDetail(payload.usage);
        const choice = payload.choices?.[0];
        const text = choice?.message?.content;
        const toolCalls = Array.isArray(choice?.message?.tool_calls) ? choice.message.tool_calls : null;
        const serverModel = typeof payload.model === 'string' ? payload.model.slice(0, 160) : model.modelName;
        const meta = { startedAt, endedAt: new Date().toISOString(), durationMs: Date.now() - startedMs, stage: context.stage ?? null, attempt: context.attempt ?? null, serverModel };
        const modelRef = { providerId: model.providerId, modelId: model.modelId, modelName: model.modelName };

        if ((typeof text !== 'string' || !text.trim()) && !toolCalls?.length) {
          const recorded = recorder ? await recorder.finish({
            status: 'invalid_output', httpStatus: response.status, model: serverModel,
            errorCode: 'MODEL_RESPONSE_INVALID', errorMessage: '模型返回空内容',
            ...detail,
          }) : null;
          const error = Object.assign(new Error('模型返回空内容'), {
            code: 'MODEL_RESPONSE_INVALID', modelCallId: recorded?.callId ?? null, httpStatus: response.status,
          });
          return executionResult({
            ok: false, status: 'invalid_output', adapterId: id, model: modelRef,
            usage: detail, error, meta: { ...meta, callId: recorded?.callId ?? null },
          });
        }

        const recorded = recorder ? await recorder.finish({
          status: 'ok', httpStatus: response.status, model: serverModel,
          ...detail,
          finishReason: choice?.finish_reason ?? null,
          toolCalls: toolCalls?.length ?? 0,
        }) : null;
        return executionResult({
          ok: true, status: 'ok', adapterId: id, model: modelRef,
          output: { text: typeof text === 'string' ? text : null, toolCalls, finishReason: choice?.finish_reason ?? null },
          usage: detail,
          meta: { ...meta, callId: recorded?.callId ?? null },
        });
      } catch (error) {
        const cancelled = Boolean(signal?.aborted);
        const classification = options.telemetry?.classify
          ? options.telemetry.classify({ kind: 'model', status: error.upstreamStatus, message: error.message, cancelled })
          : { code: error.code ?? 'MODEL_ERROR', retryable: null };
        let recorded = null;
        if (recorder) {
          recorded = await recorder.finish({
            status: cancelled ? 'cancelled' : classification.code === 'MODEL_TIMEOUT' ? 'timeout' : 'error',
            httpStatus: error.upstreamStatus ?? null,
            errorCode: cancelled ? 'TASK_CANCELLED' : classification.code,
            errorMessage: error.message,
            retryable: classification.retryable,
          }).catch(() => null);
        }
        const code = cancelled ? 'TASK_CANCELLED' : classification.code;
        return executionResult({
          ok: false,
          status: cancelled ? 'cancelled' : code === 'MODEL_TIMEOUT' ? 'timeout' : 'error',
          adapterId: id,
          model: { providerId: model.providerId, modelId: model.modelId, modelName: model.modelName },
          error: { code, message: error.message, retryable: classification.retryable ?? null, httpStatus: error.upstreamStatus ?? null },
          meta: {
            startedAt, endedAt: new Date().toISOString(), durationMs: Date.now() - startedMs,
            callId: recorded?.callId ?? null, stage: context.stage ?? null, attempt: context.attempt ?? null,
          },
        });
      }
    },
  };
}

