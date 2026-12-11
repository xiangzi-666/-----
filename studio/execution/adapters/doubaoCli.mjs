/**
 * 豆包 CLI 执行适配器（模型语义，Sprint-4）。
 *
 * 语义边界：
 * - 这是「一次性模型请求」适配器，与 `doubao-cli-agent`（智能体任务）分开登记；
 * - CLI 的 `-p` 在宿主沙箱里以受限权限模式运行，工作目录是每次独立临时目录；
 * - CLI 不提供 OpenAI `tool_calls`：请求里带 tools 时**直接失败**，不静默丢参数，
 *   避免上层以为工具真的被调用了；
 * - CLI 不返回 token 用量与积分消耗：usage 保持 null（unknown），不写 0；
 * - 绝不在失败后自动换模型、换来源或改用本地 llama.cpp。
 */
import { executionResult } from '../contracts.mjs';
import { messagesToPrompt } from '../../doubao/prompt.mjs';
import { bridgeRun, describeBridgeFailure } from '../../doubao/client.mjs';

function coded(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

function parseJsonFromText(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1] ?? trimmed;
  try { return JSON.parse(candidate); } catch { /* 继续尝试截取对象 */ }
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(candidate.slice(start, end + 1)); } catch { return null; }
  }
  return null;
}

function wantsJson(input) {
  const format = input?.responseFormat;
  if (!format) return false;
  const type = typeof format === 'string' ? format : format.type;
  return type === 'json_object' || type === 'json_schema' || type === 'json';
}

export function createDoubaoCliAdapter({ id = 'doubao-cli', label = '豆包 CLI', runner = bridgeRun } = {}) {
  return {
    id,
    label,
    semantics: 'model',

    async execute(task, options = {}) {
      const { model, input, context = {} } = task;
      const startedMs = Date.now();
      const startedAt = new Date().toISOString();
      const timeout = Number(options.timeoutMs ?? context.timeoutMs ?? 0) || 180000;
      const recorder = options.telemetry?.beginCall
        ? options.telemetry.beginCall({
          job: options.job, stage: options.stage, attempt: options.attempt,
          agentRole: options.agentRole, config: options.config,
        })
        : null;
      const modelRef = { providerId: model.providerId, modelId: model.modelId, modelName: model.modelName };
      const meta = { startedAt, endedAt: null, durationMs: null, stage: context.stage ?? null, attempt: context.attempt ?? null };

      const failWith = async (code, message, extra = {}) => {
        const recorded = recorder
          ? await recorder.finish({
            status: extra.status ?? 'error',
            httpStatus: extra.httpStatus ?? null,
            errorCode: code,
            errorMessage: message,
            retryable: extra.retryable ?? null,
          }).catch(() => null)
          : null;
        return executionResult({
          ok: false,
          status: extra.status ?? 'error',
          adapterId: id,
          model: modelRef,
          error: { code, message, retryable: extra.retryable ?? null, httpStatus: extra.httpStatus ?? null },
          meta: {
            ...meta, endedAt: new Date().toISOString(), durationMs: Date.now() - startedMs,
            callId: recorded?.callId ?? null, requestedModel: model.modelName, confirmedModel: null,
            requestedEffort: extra.effort ?? null, cliRunId: extra.runId ?? null,
          },
        });
      };

      // CLI 没有原生工具协议：带 tools 的请求必须失败，不能假装工具调用成功。
      if (Array.isArray(input.tools) && input.tools.length) {
        return failWith(
          'DOUBAO_CLI_TOOLS_UNSUPPORTED',
          '豆包 CLI 不提供 OpenAI tool_calls 协议，本次请求包含 tools，已在执行前拒绝（如需工具调用请改绑其他来源）',
          { retryable: false, effort: model.params?.reasoningEffort ?? null },
        );
      }

      let prompt;
      try {
        prompt = messagesToPrompt(input.messages);
      } catch (error) {
        return failWith(error.code ?? 'CLI_PROMPT_REQUIRED', describeBridgeFailure(error), { retryable: false });
      }

      const effort = model.params?.reasoningEffort ? String(model.params.reasoningEffort) : null;
      const requestedBy = `${context.agentRole ?? 'studio'}:${context.stage ?? 'model'}`;
      let outcome;
      try {
        outcome = await runner({
          prompt,
          modelId: model.modelName,
          effort,
          permissionMode: model.params?.permissionMode ?? 'ask_risky',
          timeoutMs: timeout,
          requestedBy,
          signal: options.signal ?? null,
        });
      } catch (error) {
        const cancelled = error.code === 'TASK_CANCELLED' || Boolean(options.signal?.aborted);
        const status = cancelled ? 'cancelled' : error.code === 'CLI_TIMEOUT' || error.code === 'BRIDGE_TIMEOUT' ? 'timeout' : 'error';
        return failWith(
          cancelled ? 'TASK_CANCELLED' : (error.code ?? 'DOUBAO_CLI_FAILED'),
          describeBridgeFailure(error),
          { status, retryable: error.retryable ?? null, httpStatus: error.httpStatus ?? null, effort, runId: error.runId ?? null },
        );
      }

      const run = outcome?.run ?? outcome ?? {};
      const runStatus = run.status ?? (outcome?.ok ? 'ok' : 'error');
      if (runStatus !== 'ok') {
        const status = runStatus === 'cancelled' ? 'cancelled' : runStatus === 'timeout' ? 'timeout' : runStatus === 'invalid_output' ? 'invalid_output' : 'error';
        const code = run.error?.code ?? (status === 'cancelled' ? 'TASK_CANCELLED' : status === 'timeout' ? 'CLI_TIMEOUT' : status === 'invalid_output' ? 'MODEL_RESPONSE_INVALID' : 'DOUBAO_CLI_FAILED');
        return failWith(code, run.error?.message ?? '豆包 CLI 执行失败', {
          status, retryable: run.error?.retryable ?? null, effort, runId: run.runId ?? null,
        });
      }

      const text = typeof run.text === 'string' ? run.text : '';
      if (!text.trim()) {
        return failWith('MODEL_RESPONSE_INVALID', '豆包 CLI 返回空内容', { status: 'invalid_output', effort, runId: run.runId ?? null });
      }
      // 结构化输出：CLI 只有提示词级 JSON，这里只做「形状」校验；业务 Schema 仍由调用方校验。
      let structured = null;
      if (wantsJson(input)) {
        structured = parseJsonFromText(text);
        if (!structured) {
          return failWith('MODEL_RESPONSE_INVALID', '豆包 CLI 返回内容不是可解析的 JSON（提示词级 JSON 未生效）', {
            status: 'invalid_output', effort, runId: run.runId ?? null,
          });
        }
      }

      const recorded = recorder
        ? await recorder.finish({
          status: 'ok',
          // 桥接层用 200 表示执行完成；这里不伪造上游 HTTP 语义。
          httpStatus: 200,
          // CLI 不返回用量：显式 unknown，不写 0。
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          usageSource: 'unknown',
          reasoningEffort: effort,
          toolCalls: run.toolCalls ?? 0,
          finishReason: 'stop',
        }).catch(() => null)
        : null;

      return executionResult({
        ok: true,
        status: 'ok',
        adapterId: id,
        model: modelRef,
        output: {
          text,
          structured,
          toolCalls: null,
          finishReason: 'stop',
        },
        // CLI 没有 token / 积分明细：保持未知，绝不写 0。
        usage: null,
        meta: {
          ...meta,
          endedAt: new Date().toISOString(),
          durationMs: Date.now() - startedMs,
          callId: recorded?.callId ?? null,
          cliRunId: run.runId ?? null,
          cliSessionId: run.sessionId ?? null,
          requestedModel: model.modelName,
          confirmedModel: null,
          requestedEffort: effort,
          cliToolCalls: run.toolCalls ?? null,
          cliDurationMs: run.durationMs ?? null,
          usageSource: 'unknown',
          // 结果里没有 “实际模型” 字段时明确标未知，避免界面误认为已确认。
          modelConfirmed: false,
        },
      });
    },
  };
}
