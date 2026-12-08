import { fail } from './db.mjs';

const AGENT_BASE = process.env.DIRECTOR_AGENT_URL ?? 'http://127.0.0.1:17861';
const AGENT_TOKEN = process.env.DIRECTOR_API_TOKEN ?? '';

async function agentRequest(agentPath, options = {}) {
  const headers = { 'content-type': 'application/json', ...(options.headers ?? {}) };
  if (AGENT_TOKEN) headers['x-director-key'] = AGENT_TOKEN;
  const response = await fetch(`${AGENT_BASE}${agentPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message ?? `导演服务 HTTP ${response.status}`;
    throw fail(response.status === 401 ? 401 : 502, message);
  }
  return payload;
}

/**
 * 工作台后端 → director-agent(17861) 代理。
 * 服务未启动时返回 503 可用标志，由前端展示「导演服务暂不可用」，禁止以 mock 顶替。
 */
export async function directorApi(method, path, body) {
  try {
    if (method === 'POST' && path === '/api/director/tasks') {
      const payload = await agentRequest('/v1/tasks', { method: 'POST', body });
      return { status: 202, body: { available: true, task: payload.task } };
    }
    const taskMatch = /^\/api\/director\/tasks\/([a-z0-9-]+)(?:\/(result|events|review))?$/.exec(path);
    if (taskMatch) {
      const [, taskId, action] = taskMatch;
      if (method === 'GET' && !action) {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}`);
        return { status: 200, body: { available: true, task: payload.task } };
      }
      if (method === 'GET' && action === 'result') {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/result`);
        return { status: 200, body: { available: true, ...payload } };
      }
      if (method === 'GET' && action === 'events') {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/events`);
        return { status: 200, body: { available: true, ...payload } };
      }
      if (method === 'POST' && action === 'review') {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/review`, { method: 'POST', body });
        return { status: 200, body: { available: true, task: payload.task } };
      }
    }
    return null;
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED' || error.name === 'TypeError') {
      return { status: 503, body: { available: false, error: '导演 Agent 服务未启动（17861），暂不可调用；未生成模拟方案。' } };
    }
    throw error;
  }
}
