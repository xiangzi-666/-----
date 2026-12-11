/**
 * Shared error taxonomy for Studio observability (T1-3).
 *
 * These codes are ADDITIVE. Existing codes (STAGE_FAILED, HTTP_429,
 * N8N_DISPATCH_FAILED, STALE_EXECUTION, ...) remain valid and are preserved in
 * `legacyCode`; nothing here renames or rewrites an existing caller contract.
 */

export const ERROR_TAXONOMY = Object.freeze({
  MODEL_TIMEOUT: { family: 'model', retryable: true, label: '模型超时' },
  MODEL_RATE_LIMIT: { family: 'model', retryable: true, label: '模型限流（429）' },
  MODEL_AUTH_FAILED: { family: 'model', retryable: false, label: '模型鉴权失败（401/403）' },
  MODEL_NETWORK_ERROR: { family: 'model', retryable: true, label: '模型网络错误' },
  MODEL_CONTEXT_LIMIT: { family: 'model', retryable: false, label: '模型上下文超限' },
  MODEL_BUDGET_EXCEEDED: { family: 'model', retryable: false, label: '模型预算耗尽' },
  MODEL_RESPONSE_INVALID: { family: 'model', retryable: false, label: '模型响应不可解析' },
  MODEL_SERVER_ERROR: { family: 'model', retryable: true, label: '模型服务端错误（5xx）' },
  MODEL_UNAVAILABLE: { family: 'model', retryable: false, label: '模型端点不可用' },
  DIRECTOR_DSL_INVALID: { family: 'director', retryable: true, label: '导演未返回有效 DSL' },
  DIRECTOR_TASK_FAILED: { family: 'director', retryable: true, label: '导演任务失败' },
  SERVICE_UNAVAILABLE: { family: 'service', retryable: true, label: '下游服务不可用' },
  STAGE_TIMEOUT: { family: 'stage', retryable: true, label: '阶段超时' },
  STAGE_FAILED: { family: 'stage', retryable: true, label: '阶段失败（未细分）' },
  WORKFLOW_STALLED: { family: 'workflow', retryable: false, label: '工作流停滞' },
  TASK_CANCELLED: { family: 'task', retryable: false, label: '任务已取消' },
});

export const LEGACY_CODE_MAP = Object.freeze({
  STAGE_FAILED: null,
  LATE_AFTER_TERMINAL: 'TASK_CANCELLED',
  N8N_DISPATCH_FAILED: 'SERVICE_UNAVAILABLE',
  SERVICE_RESTART: 'SERVICE_UNAVAILABLE',
  DIRECTOR_UNREACHABLE: 'SERVICE_UNAVAILABLE',
  DIRECTOR_TIMEOUT: 'MODEL_TIMEOUT',
  DIRECTOR_HTTP_401: 'MODEL_AUTH_FAILED',
  DIRECTOR_HTTP_403: 'MODEL_AUTH_FAILED',
  DIRECTOR_HTTP_429: 'MODEL_RATE_LIMIT',
  DIRECTOR_HTTP_500: 'SERVICE_UNAVAILABLE',
  DIRECTOR_HTTP_502: 'SERVICE_UNAVAILABLE',
  DIRECTOR_HTTP_503: 'SERVICE_UNAVAILABLE',
  DIRECTOR_HTTP_504: 'SERVICE_UNAVAILABLE',
});

const MESSAGE_RULES = [
  { code: 'MODEL_CONTEXT_LIMIT', pattern: /context (length|window)|too many tokens|上下文(长度|窗口)|超出上下文/i },
  { code: 'MODEL_TIMEOUT', pattern: /timed?\s?out|timeout|超时/i },
  { code: 'MODEL_RATE_LIMIT', pattern: /\b429\b|rate.?limit|限流|请求过于频繁/i },
  { code: 'MODEL_AUTH_FAILED', pattern: /\b401\b|\b403\b|unauthorized|forbidden|鉴权|未授权|api key/i },
  { code: 'MODEL_BUDGET_EXCEEDED', pattern: /budget|预算|调用次数.*上限|token 用量.*超出/i },
  { code: 'DIRECTOR_DSL_INVALID', pattern: /valid dsl|no dsl|dsl.*(invalid|missing)|有效 DSL|没有.*DSL|DSL.*(不合法|缺失)/i },
  { code: 'MODEL_NETWORK_ERROR', pattern: /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|网络|socket/i },
  { code: 'MODEL_RESPONSE_INVALID', pattern: /JSON|parse|unexpected token|解析失败/i },
  { code: 'SERVICE_UNAVAILABLE', pattern: /不可用|unavailable|ECONNREFUSED|服务未启动/i },
];

/**
 * Map any observed error to the taxonomy without discarding the original code.
 * Returns { code, family, retryable, legacyCode, label }.
 */
export function classifyObservabilityError(input = {}) {
  const rawCode = input.code == null ? null : String(input.code);
  const message = String(input.message ?? input.error ?? '');
  const status = Number.isFinite(Number(input.status)) ? Number(input.status) : null;

  if (rawCode && Object.hasOwn(ERROR_TAXONOMY, rawCode)) {
    return describe(rawCode, rawCode);
  }
  let code = rawCode && LEGACY_CODE_MAP[rawCode] ? LEGACY_CODE_MAP[rawCode] : null;

  if (!code && status !== null) {
    if (status === 401 || status === 403) code = 'MODEL_AUTH_FAILED';
    else if (status === 429) code = 'MODEL_RATE_LIMIT';
    // A 5xx answered by the model endpoint is a model-side failure; a 5xx from any
    // other downstream stays a service failure. Never conflate the two.
    else if (status >= 500) code = input.kind === 'model' ? 'MODEL_SERVER_ERROR' : 'SERVICE_UNAVAILABLE';
  }
  if (!code) {
    for (const rule of MESSAGE_RULES) {
      if (rule.pattern.test(message)) { code = rule.code; break; }
    }
  }
  if (!code) code = rawCode ?? 'STAGE_FAILED';
  return describe(code, rawCode);
}

function describe(code, legacyCode) {
  const entry = ERROR_TAXONOMY[code];
  if (!entry) {
    return {
      code: 'UNCLASSIFIED',
      family: 'unknown',
      retryable: null,
      label: '未归类错误',
      legacyCode: legacyCode ?? null,
    };
  }
  return {
    code,
    family: entry.family,
    retryable: entry.retryable,
    label: entry.label,
    legacyCode: legacyCode && legacyCode !== code ? legacyCode : null,
  };
}

/** True when an error code is a model-call failure (budget included). */
export function isModelErrorCode(code) {
  const entry = ERROR_TAXONOMY[String(code ?? '')];
  return Boolean(entry && entry.family === 'model');
}
