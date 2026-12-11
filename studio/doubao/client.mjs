/**
 * Studio → 豆包 CLI 宿主桥接的 HTTP 客户端。
 *
 * Studio 可能在容器里运行，宿主桥接在 Windows 上监听 127.0.0.1；容器侧通过
 * DOUBAO_BRIDGE_URL（例如 http://host.docker.internal:8793）访问，令牌从挂载的
 * .studio-runtime/doubao.key 读取。这里不保存任何账号凭据。
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const DOUBAO_BRIDGE_DEFAULT_URL = 'http://127.0.0.1:8793';

function coded(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

export function bridgeBaseUrl(explicit = null) {
  const raw = String(explicit ?? process.env.DOUBAO_BRIDGE_URL ?? DOUBAO_BRIDGE_DEFAULT_URL).trim();
  return raw.replace(/\/+$/, '').replace(/\/v1$/, '');
}

let cachedToken = { value: null, at: 0 };

export async function readBridgeToken() {
  const envToken = String(process.env.DOUBAO_BRIDGE_TOKEN ?? '').trim();
  if (envToken) return envToken;
  if (cachedToken.value && Date.now() - cachedToken.at < 30000) return cachedToken.value;
  const runtime = resolve(process.env.STUDIO_RUNTIME ?? '.studio-runtime');
  try {
    const token = (await readFile(join(runtime, 'doubao.key'), 'utf8')).trim();
    if (token) { cachedToken = { value: token, at: Date.now() }; return token; }
  } catch { /* 下面给出可操作错误 */ }
  throw coded('BRIDGE_TOKEN_MISSING', `没有找到宿主桥接令牌（${join(runtime, 'doubao.key')}）。请先启动 studio/doubao/bridge.mjs 并挂载 .studio-runtime。`);
}

/** 统一的桥接请求：超时可取消，错误带可分类 code，不做静默重试。 */
export async function bridgeRequest(path, { method = 'GET', body = null, baseUrl = null, timeoutMs = 60000, signal = null } = {}) {
  const base = bridgeBaseUrl(baseUrl);
  const token = await readBridgeToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 60000));
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener?.('abort', onAbort, { once: true });
  }
  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'x-doubao-key': token,
        ...(body === null ? {} : { 'content-type': 'application/json' }),
      },
      body: body === null ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    const cancelled = Boolean(signal?.aborted);
    const timedOut = controller.signal.aborted && !cancelled;
    throw coded(
      cancelled ? 'TASK_CANCELLED' : timedOut ? 'BRIDGE_TIMEOUT' : 'BRIDGE_UNREACHABLE',
      cancelled ? '任务已取消' : timedOut ? '宿主桥接请求超时' : `连不上豆包 CLI 宿主桥接（${base}）：${error.message}`,
      { retryable: !cancelled, baseUrl: base },
    );
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener?.('abort', onAbort);
  }
  const text = await response.text().catch(() => '');
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) {
    const code = payload?.error?.code ?? `BRIDGE_HTTP_${response.status}`;
    throw coded(code, payload?.error?.message ?? `宿主桥接返回 HTTP ${response.status}`, {
      httpStatus: response.status,
      retryable: payload?.error?.retryable === true,
      runId: payload?.error?.runId ?? null,
    });
  }
  if (payload === null) throw coded('BRIDGE_INVALID_RESPONSE', '宿主桥接返回的不是合法 JSON', { httpStatus: response.status });
  return { payload, status: response.status };
}

export async function bridgeHealth({ baseUrl = null, timeoutMs = 5000 } = {}) {
  const base = bridgeBaseUrl(baseUrl);
  try {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const payload = await response.json().catch(() => ({}));
    return { reachable: response.ok, ...payload, baseUrl: base };
  } catch (error) {
    return { reachable: false, error: String(error.message ?? error), baseUrl: base };
  }
}

export async function bridgeStatus(options = {}) {
  const { payload } = await bridgeRequest('/v1/status', { timeoutMs: 45000, ...options });
  return payload;
}

export async function bridgeCatalog({ refresh = false, ...options } = {}) {
  const { payload } = await bridgeRequest(`/v1/catalog${refresh ? '?refresh=1' : ''}`, { timeoutMs: 90000, ...options });
  return payload;
}

export async function bridgeModels(options = {}) {
  const { payload } = await bridgeRequest('/v1/models', { timeoutMs: 45000, ...options });
  return payload;
}

export async function bridgeRun({
  prompt, modelId = null, effort = null, permissionMode = 'ask_risky', timeoutMs = 180000,
  workdir = null, requestedBy = 'studio', baseUrl = null, signal = null,
} = {}) {
  const { payload } = await bridgeRequest('/v1/run', {
    method: 'POST',
    body: { prompt, modelId, effort, permissionMode, timeoutMs, workdir, requestedBy },
    timeoutMs: timeoutMs + 15000,
    baseUrl,
    signal,
  });
  return payload;
}

export async function bridgeChat(body, options = {}) {
  const { payload } = await bridgeRequest('/v1/chat/completions', {
    method: 'POST',
    body,
    timeoutMs: Number(body?.timeoutMs ?? 180000) + 15000,
    ...options,
  });
  return payload;
}

export async function bridgeCancel(runId, options = {}) {
  const { payload } = await bridgeRequest('/v1/cancel', { method: 'POST', body: { runId }, timeoutMs: 15000, ...options });
  return payload;
}

/** 桥接错误 → 业务可读的中文原因（不掩盖任何失败）。 */
export function describeBridgeFailure(error) {
  const code = String(error?.code ?? 'DOUBAO_CLI_FAILED');
  const table = {
    BRIDGE_UNREACHABLE: '宿主桥接未启动或地址不可达，请在宿主机运行 studio/doubao/bridge.mjs',
    BRIDGE_TOKEN_MISSING: '缺少桥接令牌，.studio-runtime/doubao.key 不存在或未挂载',
    BRIDGE_UNAUTHORIZED: '桥接令牌不匹配，请检查 .studio-runtime/doubao.key 与容器挂载是否一致',
    BRIDGE_TIMEOUT: '桥接请求超时',
    CLI_NOT_INSTALLED: '宿主机没有安装豆包 CLI',
    CLI_NOT_LOGGED_IN: '豆包 CLI 未登录，需要账号本人执行 doubao login 后重试',
    CLI_SERVICE_UNAVAILABLE: '豆包 CLI 共享服务暂不可用（可稍后重试）',
    CLI_TIMEOUT: '豆包 CLI 执行超时，进程已终止',
    CLI_QUEUE_FULL: '豆包 CLI 并发已满，请稍后重试',
    CLI_INVALID_ARGUMENTS: '豆包 CLI 拒绝了本次参数（模型 ID 或推理强度可能已变化）',
    CLI_MODEL_UNAVAILABLE: '该模型当前不可用，请刷新模型目录后重新选择',
    CLI_UNSUPPORTED_INPUT: '豆包 CLI 不支持该输入类型（图片/视频/文件）',
    DOUBAO_CLI_TOOLS_UNSUPPORTED: '豆包 CLI 不提供 OpenAI tool_calls，不能用于需要工具调用的阶段',
    TASK_CANCELLED: '任务已取消',
    MODEL_RESPONSE_INVALID: '豆包 CLI 返回内容不符合结构化要求',
  };
  return table[code] ?? String(error?.message ?? error);
}
