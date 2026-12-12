export class ApiError extends Error {
  status: number;
  code: string;
  payload: unknown;

  constructor(message: string, status = 0, code = '', payload: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export async function apiRequest<T = unknown>(
  method: HttpMethod,
  path: string,
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const isMutating = !['GET', 'HEAD'].includes(method);
  const hasBody = data !== undefined && isMutating;

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        ...(isMutating ? { 'x-studio-request': '1' } : {}),
      },
      body: hasBody ? JSON.stringify(data) : undefined,
      signal,
    });
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(
      '无法连接工作台服务（127.0.0.1:8787）。请确认本地服务已启动（stack.ps1 up 或 Start-Studio.ps1）。',
      0,
      'NETWORK',
    );
  }

  if (!res.ok) {
    const contentType = res.headers.get('content-type') ?? '';
    let payload: Record<string, unknown> | null = null;
    let fallbackText = '';
    if (contentType.includes('application/json')) {
      payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    } else {
      const rawText = await res.text().catch(() => '');
      try {
        payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
      } catch {
        fallbackText = rawText.slice(0, 300).trim();
      }
    }

    const rawErr = payload?.error;
    const rawObj = typeof rawErr === 'object' && rawErr !== null ? (rawErr as Record<string, unknown>) : null;
    const message =
      typeof rawErr === 'string'
        ? rawErr
        : typeof rawObj?.message === 'string'
          ? rawObj.message
          : typeof payload?.message === 'string'
            ? payload.message
            : fallbackText || `请求失败（HTTP ${res.status}）`;

    const code =
      typeof payload?.code === 'string'
        ? payload.code
        : typeof rawObj?.code === 'string'
          ? rawObj.code
          : '';

    const backendDown = res.status === 503 && !/读模型|legacy/.test(String(message));
    throw new ApiError(
      code ? `${message}（${code}）` : message,
      res.status,
      backendDown ? 'BACKEND_UNAVAILABLE' : code,
      payload,
    );
  }

  if (res.status === 204) {
    return null as T;
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json') || contentType === '') {
    return (await res.json().catch(() => null)) as T;
  }
  return (await res.blob()) as unknown as T;
}

export const apiGet = <T = unknown>(path: string, signal?: AbortSignal) =>
  apiRequest<T>('GET', path, undefined, signal);
export const apiPost = <T = unknown>(path: string, data: unknown = {}, signal?: AbortSignal) =>
  apiRequest<T>('POST', path, data, signal);
export const apiPut = <T = unknown>(path: string, data: unknown = {}, signal?: AbortSignal) =>
  apiRequest<T>('PUT', path, data, signal);
export const apiPatch = <T = unknown>(path: string, data: unknown = {}, signal?: AbortSignal) =>
  apiRequest<T>('PATCH', path, data, signal);
export const apiDelete = <T = unknown>(path: string, signal?: AbortSignal) =>
  apiRequest<T>('DELETE', path, undefined, signal);
