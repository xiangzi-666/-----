import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fail } from './db.mjs';

const AGENT_BASE = process.env.DIRECTOR_AGENT_URL ?? 'http://127.0.0.1:17861';
const runtime = resolve(process.env.STUDIO_RUNTIME ?? '.studio-runtime');

// 导演服务令牌只从运行时文件读取，不写进源码、日志或文档。
function token() {
  if (process.env.DIRECTOR_API_TOKEN) return process.env.DIRECTOR_API_TOKEN.trim();
  try { return readFileSync(join(runtime, 'director.key'), 'utf8').trim(); } catch { return ''; }
}

async function agentRequest(agentPath, options = {}) {
  const headers = { 'content-type': 'application/json', ...(options.headers ?? {}) };
  const key = token();
  if (key) headers['x-director-key'] = key;
  const response = await fetch(`${AGENT_BASE}${agentPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    // 保留服务返回的真实状态码与错误码，前端据此展示超时 / 校验 / 冲突。
    const message = payload?.error?.message ?? `导演服务 HTTP ${response.status}`;
    const code = payload?.error?.code ?? `DIRECTOR_HTTP_${response.status}`;
    const error = fail(response.status === 401 ? 401 : response.status === 409 ? 409 : 502, message);
    error.code = code;
    throw error;
  }
  return payload;
}

/**
 * 工作台 → 导演服务：真实 MCP 能力检测。
 * 直接在导演服务里跑一次 ACP 会话（Python MCP 适配层 → 既有 ToolGateway），
 * 返回服务侧观测到的能力结论；失败时把服务给出的原因原样抛出，不做猜测。
 */
export async function directorMcpProbe({ modelId, effort, withToolCall = true }) {
  const payload = await agentRequest('/v1/mcp/probe', {
    method: 'POST',
    body: { modelId, effort, withToolCall },
    // 一次真实会话 + 一次模型调用：给足 5 分钟，超时由工作台显示原因。
    signal: AbortSignal.timeout(300000),
  });
  return payload;
}

/** 取导演任务已产出的可编译 DSL（未产出时服务会 404，这里原样上抛）。 */
export async function directorDsl(taskId) {
  const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/dsl`);
  return payload?.dsl ?? null;
}

/**
 * 工作台后端 → director-agent(17861) 代理。
 * 服务未启动时返回 503 可用标志，由前端展示「导演服务暂不可用」，禁止以 mock 顶替。
 * 任务返回体保留 director 的 task 原样（state / failure / usage / planVersion），不做补造。
 */
export async function directorApi(method, path, body) {
  try {
    if (method === 'POST' && path === '/api/director/tasks') {
      const idempotencyKey = body?.idempotencyKey;
      const payload = await agentRequest('/v1/tasks', {
        method: 'POST',
        body,
        headers: idempotencyKey ? { 'idempotency-key': String(idempotencyKey) } : {},
      });
      return { status: 202, body: { available: true, task: payload.task, lineage: payload.lineage ?? null } };
    }
    // 任务列表：工作台刷新后要能重新打开历史导演任务（否则页面一刷新任务就消失）。
    if (method === 'GET' && path === '/api/director/tasks') {
      const limit = Number.isFinite(Number(body?.limit)) ? Number(body.limit) : 10;
      const payload = await agentRequest(`/v1/tasks?limit=${encodeURIComponent(String(limit))}`);
      return { status: 200, body: { available: true, tasks: payload.tasks ?? [], count: payload.count ?? 0 } };
    }
    const taskMatch = /^\/api\/director\/tasks\/([a-z0-9-]+)(?:\/(result|events|review|rework|cancel))?$/.exec(path);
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
      if (method === 'POST' && action === 'cancel') {
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST', body: {} });
        return {
          status: 200,
          body: {
            available: true,
            task: payload.task,
            cancelRequested: payload.cancelRequested === true,
            release: payload.release ?? null,
          },
        };
      }
      if (method === 'POST' && action === 'rework') {
        // 镜头级返工：自然语言意见 + 选中镜头写进 instruction，由导演服务建新任务。
        // shotId 同时单独透传，导演服务用它锁定目标镜头（不再从文本猜）。
        const instruction = String(body?.instruction ?? '').trim();
        const shotId = String(body?.shotId ?? '').trim();
        if (instruction.length < 4) throw fail(400, '返工意见至少 4 个字');
        const text = shotId ? `镜头 ${shotId}：${instruction}` : instruction;
        const idempotencyKey = body?.idempotencyKey;
        const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/rework`, {
          method: 'POST',
          body: { instruction: text, title: body?.title ?? null, shotId: shotId || null, idempotencyKey: idempotencyKey ?? null },
          headers: idempotencyKey ? { 'idempotency-key': String(idempotencyKey) } : {},
        });
        return {
          status: 202,
          body: {
            available: true,
            task: payload.task,
            replayed: payload.replayed === true,
            parentTaskId: taskId,
            parentPlanVersion: payload.lineage?.parentPlanVersion ?? payload.task?.parentPlanVersion ?? null,
            shotId: shotId || null,
            lineage: payload.lineage ?? null,
          },
        };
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

/** 供工作台/编排器直接读取导演服务任务（含异步状态与产物），错误原样抛出。 */
export async function directorTask(taskId) {
  const payload = await agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}`);
  return payload.task;
}

/**
 * T1-3：读取导演任务已有的调用级用量（只读）。
 * 返回 { budget, usage, totals, calls }，由观测模块幂等导入；不修改导演状态。
 */
export async function directorUsage(taskId, options = {}) {
  const limit = Number.isFinite(Number(options.limit)) ? Number(options.limit) : 1000;
  return agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/usage?limit=${encodeURIComponent(limit)}`);
}

export async function directorResult(taskId) {
  return agentRequest(`/v1/tasks/${encodeURIComponent(taskId)}/result`);
}

/**
 * Sprint-2 / Sprint-3：结构化导演输入 → plan/binding/timeline。
 * 支持 model='none'（确定性）或 model='local'|'ai'（传入真实 modelConfig，不回退固定本地模型）。
 * 同步返回产物与 modelCalls 遥测；blocked 由调用方按 findings 拒绝，不在这里吞掉。
 */
export async function requestPlan(input, options = {}) {
  const payload = {
    input,
    model: options.model ?? 'none',
    maxModelCalls: options.maxModelCalls ?? 3,
    runsDir: options.runsDir ?? null,
  };
  if (options.modelConfig) payload.modelConfig = options.modelConfig;
  if (options.assetIndexPath) payload.assetIndexPath = options.assetIndexPath;
  if (options.capabilitiesPath) payload.capabilitiesPath = options.capabilitiesPath;
  if (options.traceId) payload.traceId = options.traceId;
  return agentRequest('/v1/plans', {
    method: 'POST',
    body: payload,
    signal: options.signal,
  });
}
