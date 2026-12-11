// 统一 AI 执行适配层：HTTP 传输原语。
// 从 pipeline.mjs 抽出，保证业务层与适配器共用同一套超时/取消/密钥脱敏行为。
export async function request(url, { data, headers, timeout = 30000, signal, method } = {}) {
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch(url, { method: method ?? (data === undefined ? 'GET' : 'POST'),
    headers: { ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: data === undefined ? undefined : JSON.stringify(data), redirect: 'error',
    signal: signal ? AbortSignal.any([deadline, signal]) : deadline });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    let message = typeof detail.error === 'string' ? detail.error : detail.error?.message;
    if (!message && typeof detail.detail === 'string') message = detail.detail;
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (/authorization|key/i.test(name) && value && message) message = message.replaceAll(value.replace(/^Bearer /i, ''), '[密钥已隐藏]');
    }
    throw Object.assign(new Error(`${new URL(url).hostname} HTTP ${response.status}${message ? `：${message.slice(0, 1800)}` : ''}`), { upstreamStatus: response.status });
  }
  return response;
}
