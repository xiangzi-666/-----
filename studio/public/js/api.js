/* 后端 API 访问：统一错误、制作台标识头 */
export class ApiError extends Error {
  constructor(message, status = 0, code = '', payload = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

async function request(method, path, data, signal) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: {
        ...(data !== undefined && !['GET', 'HEAD'].includes(method) ? { 'Content-Type': 'application/json' } : {}),
        ...(['GET', 'HEAD'].includes(method) ? {} : { 'x-studio-request': '1' }),
      },
      body: data !== undefined && !['GET', 'HEAD'].includes(method) ? JSON.stringify(data) : undefined,
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('无法连接工作台服务（127.0.0.1:8787）。请确认本地服务已启动（stack.ps1 up 或 Start-Studio.ps1）。', 0, 'NETWORK');
  }
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    const raw = payload?.error;
    const message = typeof raw === 'string' ? raw : (raw?.message ?? payload?.message ?? `请求失败（HTTP ${res.status}）`);
    const code = payload?.code ?? raw?.code ?? '';
    const backendDown = res.status === 503 && !/读模型|legacy/.test(String(message));
    throw new ApiError(code ? `${message}（${code}）` : message, res.status, backendDown ? 'BACKEND_UNAVAILABLE' : code, payload);
  }
  if (res.status === 204) return null;
  return res.json().catch(() => null);
}

/** data 为 undefined 时 GET，否则 POST。 */
export const api = (path, data, signal) => data === undefined ? request('GET', path, undefined, signal) : request('POST', path, data, signal);
export const put = (path, data, signal) => request('PUT', path, data, signal);
export const del = (path, signal) => request('DELETE', path, undefined, signal);
export { request as apiRequest };
