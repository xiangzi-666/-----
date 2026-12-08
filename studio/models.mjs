import { randomUUID } from 'node:crypto';
import { request } from './pipeline.mjs';
import {
  getRecord, listRecords, putRecord, deleteRecord, fail,
  AGENT_KEYS, MODEL_ROLES,
} from './db.mjs';

const VALID_KINDS = ['language', 'vision', 'image', 'tts'];
const VALID_PROTOCOLS = ['openai-compatible', 'cosyvoice-local', 'image-generic'];

function now() { return new Date().toISOString(); }

function validateBaseUrl(raw) {
  const url = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!url) throw fail(400, '请填写 Base URL');
  let parsed;
  try { parsed = new URL(url); } catch { throw fail(400, 'Base URL 格式无效'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw fail(400, 'Base URL 必须为正常 HTTP/HTTPS 地址，不含用户名密码');
  }
  return url;
}

function publicProvider(record) {
  if (!record) return null;
  const { apiKeySealed, ...rest } = record;
  return { ...rest, configured: Boolean(apiKeySealed), keyLast4: record.keyLast4 ?? '' };
}

function publicModel(record) {
  return record;
}

function listProviders(db) { return listRecords(db, 'providers').map(publicProvider); }

function listModels(db, filter = {}) {
  let records = listRecords(db, 'models');
  if (filter.role) records = records.filter(m => m.role === filter.role);
  if (filter.providerId) records = records.filter(m => m.providerId === filter.providerId);
  return records.map(publicModel);
}

export function getBinding(db, agentKey) {
  return getRecord(db, 'agent_bindings', agentKey) ?? { id: agentKey, modelId: null, updatedAt: null };
}

export function resolveModel(db, sealer, modelId) {
  if (!modelId) return null;
  const model = getRecord(db, 'models', modelId);
  if (!model || !model.enabled) return null;
  const provider = getRecord(db, 'providers', model.providerId);
  if (!provider || !provider.enabled) return null;
  return { model, provider, key: provider.apiKeySealed ? sealer.open(provider.apiKeySealed) : '' };
}

/** 供流水线 lookup 使用：解析 Agent 默认绑定或任务覆盖模型，返回旧版 config 形状。 */
export function resolveAgentConfig(db, sealer, agentKey, overrideModelId) {
  const resolved = resolveModel(db, sealer, overrideModelId) ?? resolveModel(db, sealer, getBinding(db, agentKey).modelId);
  if (!resolved) return null;
  const { model, provider, key } = resolved;
  return {
    url: provider.baseUrl,
    model: model.modelName,
    key,
    modelId: model.id,
    providerId: provider.id,
    capabilities: model.capabilities,
    params: model.params,
  };
}

export function recordUsage(db, entry) {
  const record = {
    id: randomUUID(),
    projectId: entry.projectId ?? null,
    jobId: entry.jobId ?? null,
    agentKey: entry.agentKey,
    modelId: entry.modelId ?? null,
    providerId: entry.providerId ?? null,
    calls: Number(entry.calls ?? 1),
    inputTokens: Number(entry.inputTokens ?? 0),
    outputTokens: Number(entry.outputTokens ?? 0),
    totalTokens: Number(entry.totalTokens ?? 0),
    durationMs: Number(entry.durationMs ?? 0),
    status: entry.status ?? 'ok',
    error: entry.error ?? null,
    costUsd: entry.costUsd ?? null,
    recordedAt: now(),
  };
  putRecord(db, 'usage_log', record.id, record);
  return record;
}

async function fetchModels(provider, key) {
  const base = provider.baseUrl.replace(/\/+$/, '');
  const headers = key ? { authorization: `Bearer ${key}` } : {};
  const response = await request(`${base}/models`, { headers, timeout: Number(provider.timeoutMs ?? 10000) });
  const payload = await response.json().catch(() => ({}));
  const raw = Array.isArray(payload) ? payload : payload.data ?? [];
  return raw.map(item => (typeof item === 'string' ? item : item.id ?? item.name ?? '')).filter(Boolean);
}

export async function modelApi(method, path, body, deps) {
  const { db, sealer } = deps;

  // GET /api/providers
  if (method === 'GET' && path === '/api/providers') return { status: 200, body: listProviders(db) };

  // POST /api/providers
  if (method === 'POST' && path === '/api/providers') {
    const kind = String(body.kind ?? 'language');
    const protocol = String(body.protocol ?? (kind === 'tts' ? 'cosyvoice-local' : 'openai-compatible'));
    if (!VALID_KINDS.includes(kind)) throw fail(400, '供应商类别无效');
    if (!VALID_PROTOCOLS.includes(protocol)) throw fail(400, '供应商协议无效');
    const baseUrl = validateBaseUrl(body.baseUrl);
    const apiKey = String(body.apiKey ?? '');
    const record = {
      id: randomUUID(),
      name: String(body.name ?? '').trim().slice(0, 120),
      kind, protocol, baseUrl,
      apiKeySealed: apiKey ? sealer.seal(apiKey) : '',
      keyLast4: apiKey ? apiKey.slice(-4) : '',
      enabled: body.enabled !== false,
      note: String(body.note ?? '').slice(0, 500),
      createdAt: now(), updatedAt: now(),
    };
    if (!record.name) throw fail(400, '请填写供应商名称');
    putRecord(db, 'providers', record.id, record);
    return { status: 201, body: publicProvider(record) };
  }

  const providerMatch = /^\/api\/providers\/([a-f0-9-]{36})(?:\/(test|models))?$/.exec(path);
  if (providerMatch) {
    const [, id, action] = providerMatch;
    const provider = getRecord(db, 'providers', id);
    if (!provider) throw fail(404, '供应商不存在');

    if (method === 'GET' && !action) return { status: 200, body: publicProvider(provider) };

    if (method === 'PUT' && !action) {
      const next = { ...provider };
      if (body.name !== undefined) next.name = String(body.name).trim().slice(0, 120);
      if (body.baseUrl !== undefined) next.baseUrl = validateBaseUrl(body.baseUrl);
      if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
      if (body.note !== undefined) next.note = String(body.note).slice(0, 500);
      if (body.clearKey) { next.apiKeySealed = ''; next.keyLast4 = ''; }
      if (body.apiKey) { next.apiKeySealed = sealer.seal(String(body.apiKey)); next.keyLast4 = String(body.apiKey).slice(-4); }
      if (!next.name) throw fail(400, '供应商名称不能为空');
      next.updatedAt = now();
      putRecord(db, 'providers', id, next);
      return { status: 200, body: publicProvider(next) };
    }

    if (method === 'DELETE' && !action) {
      const referenced = listRecords(db, 'models').filter(m => m.providerId === id);
      if (referenced.length) throw fail(409, `该供应商下仍有 ${referenced.length} 个模型，请先删除或迁移模型`);
      deleteRecord(db, 'providers', id);
      return { status: 200, body: { ok: true } };
    }

    if (action === 'test' && method === 'POST') {
      const key = provider.apiKeySealed ? sealer.open(provider.apiKeySealed) : '';
      const started = Date.now();
      let models = null;
      let modelsError = null;
      let chat = { ok: false, detail: '未发送对话探测' };
      try {
        models = await fetchModels(provider, key);
      } catch (error) {
        modelsError = String(error.message ?? error).slice(0, 300);
      }
      const modelName = String(body.modelName ?? '').trim();
      if (modelName && provider.protocol === 'openai-compatible') {
        try {
          const base = provider.baseUrl.replace(/\/+$/, '');
          const response = await request(`${base}/chat/completions`, {
            data: { model: modelName, messages: [{ role: 'user', content: '仅回复 OK' }], max_tokens: 1 },
            headers: key ? { authorization: `Bearer ${key}` } : {}, timeout: 15000,
          });
          const payload = await response.json().catch(() => ({}));
          chat = { ok: Boolean(payload.choices?.[0]?.message?.content), detail: '对话探测成功' };
        } catch (error) {
          chat = { ok: false, detail: String(error.message ?? error).slice(0, 300) };
        }
      }
      const ok = Boolean(models?.length || chat.ok);
      return { status: 200, body: {
        ok, latencyMs: Date.now() - started, probeAt: now(),
        models, modelsError, chat,
        capabilities: { text: ok, tools: false, structuredOutput: false },
      } };
    }

    if (action === 'models' && method === 'GET') {
      const key = provider.apiKeySealed ? sealer.open(provider.apiKeySealed) : '';
      try {
        return { status: 200, body: { available: true, models: await fetchModels(provider, key) } };
      } catch (error) {
        return { status: 200, body: { available: false, models: [], note: String(error.message ?? error).slice(0, 300) } };
      }
    }
  }

  // GET /api/models?role=&providerId=
  if (method === 'GET' && path === '/api/models') {
    const url = new URL(path, 'http://localhost');
    return { status: 200, body: listModels(db, { role: url.searchParams.get('role'), providerId: url.searchParams.get('providerId') }) };
  }

  // POST /api/models
  if (method === 'POST' && path === '/api/models') {
    const provider = getRecord(db, 'providers', String(body.providerId ?? ''));
    if (!provider) throw fail(400, '请选择有效供应商');
    if (!provider.enabled) throw fail(409, '供应商已停用，不能绑定模型');
    const role = String(body.role ?? 'director');
    if (!MODEL_ROLES.includes(role)) throw fail(400, '模型角色无效');
    const modelName = String(body.modelName ?? '').trim();
    if (!modelName) throw fail(400, '请填写模型名称（支持手工录入）');
    const capabilities = {
      text: true, image: false, multimodal: false, tools: role === 'director', structuredOutput: true,
      ...(body.capabilities ?? {}),
    };
    const params = {
      temperature: 0.7, topP: 1.0, maxTokens: 2048, timeoutMs: 30000, retries: 1,
      ...(body.params ?? {}),
    };
    const record = {
      id: randomUUID(), providerId: provider.id, modelName, role, capabilities, params,
      enabled: body.enabled !== false,
      probe: { ok: null, latencyMs: null, detail: null, testedAt: null },
      createdAt: now(), updatedAt: now(),
    };
    putRecord(db, 'models', record.id, record);
    return { status: 201, body: record };
  }

  const modelMatch = /^\/api\/models\/([a-f0-9-]{36})$/.exec(path);
  if (modelMatch) {
    const [, id] = modelMatch;
    const model = getRecord(db, 'models', id);
    if (!model) throw fail(404, '模型不存在');
    if (method === 'PUT') {
      const next = { ...model };
      if (body.modelName !== undefined) next.modelName = String(body.modelName).trim();
      if (body.capabilities !== undefined) next.capabilities = { ...next.capabilities, ...body.capabilities };
      if (body.params !== undefined) next.params = { ...next.params, ...body.params };
      if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
      if (!next.modelName) throw fail(400, '模型名称不能为空');
      next.updatedAt = now();
      putRecord(db, 'models', id, next);
      return { status: 200, body: next };
    }
    if (method === 'DELETE') {
      const bound = AGENT_KEYS.find(key => getBinding(db, key).modelId === id);
      if (bound) throw fail(409, `模型已绑定到 ${bound} Agent，请先解绑`);
      deleteRecord(db, 'models', id);
      return { status: 200, body: { ok: true } };
    }
  }

  // Agent 绑定
  if (method === 'GET' && path === '/api/agent-bindings') {
    const bindings = {};
    for (const key of AGENT_KEYS) {
      const binding = getBinding(db, key);
      const resolved = resolveModel(db, sealer, binding.modelId);
      bindings[key] = binding.modelId
        ? { modelId: binding.modelId, modelName: resolved?.model.modelName ?? null, providerName: resolved?.provider.name ?? null, enabled: Boolean(resolved) }
        : { modelId: null, modelName: null, providerName: null, enabled: false };
    }
    return { status: 200, body: bindings };
  }
  const bindingMatch = /^\/api\/agent-bindings\/([a-z_]+)$/.exec(path);
  if (bindingMatch && method === 'PUT') {
    const [, agentKey] = bindingMatch;
    if (!AGENT_KEYS.includes(agentKey)) throw fail(400, 'Agent 键无效');
    const modelId = body.modelId || null;
    if (modelId) {
      const resolved = resolveModel(db, sealer, modelId);
      if (!resolved) throw fail(409, '模型不存在、已停用或供应商不可用');
      if (resolved.model.role !== agentKey && !(agentKey === 'voice_tts' && resolved.model.role === 'voice_tts')) {
        throw fail(409, '模型角色与该 Agent 不匹配');
      }
    }
    putRecord(db, 'agent_bindings', agentKey, { id: agentKey, modelId, updatedAt: now() });
    return { status: 200, body: { id: agentKey, modelId } };
  }

  // 用量台账
  if (method === 'GET' && path === '/api/usage') {
    const url = new URL(path, 'http://localhost');
    let rows = listRecords(db, 'usage_log');
    if (url.searchParams.get('projectId')) rows = rows.filter(r => r.projectId === url.searchParams.get('projectId'));
    if (url.searchParams.get('jobId')) rows = rows.filter(r => r.jobId === url.searchParams.get('jobId'));
    if (url.searchParams.get('agentKey')) rows = rows.filter(r => r.agentKey === url.searchParams.get('agentKey'));
    const aggregate = rows.reduce((acc, r) => ({
      calls: acc.calls + r.calls, totalTokens: acc.totalTokens + r.totalTokens,
      durationMs: acc.durationMs + r.durationMs, costUsd: r.costUsd == null ? null : (acc.costUsd ?? 0) + r.costUsd,
    }), { calls: 0, totalTokens: 0, durationMs: 0, costUsd: null });
    return { status: 200, body: { rows: rows.reverse(), aggregate } };
  }

  return null;
}
