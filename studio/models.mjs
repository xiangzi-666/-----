import { randomUUID, createHash } from 'node:crypto';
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

/** 任务开始时冻结的模型配置快照（不含密钥），用于事后复现与审计。 */
export function freezeModelSnapshot(config) {
  const core = {
    modelId: config.modelId ?? null,
    providerId: config.providerId ?? null,
    baseUrl: config.url ?? config.baseUrl ?? null,
    modelName: config.model ?? config.modelName ?? null,
    params: config.params ?? null,
    capabilities: config.capabilities ?? null,
    probe: config.probe ?? null,
  };
  // frozenAt is audit metadata, not part of identity: the same config must
  // always produce the same snapshot hash.
  const hash = createHash('sha256').update(JSON.stringify(core)).digest('hex').slice(0, 32);
  return { ...core, frozenAt: now(), hash };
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
    modelCalls: Number(entry.modelCalls ?? entry.calls ?? 1),
    toolCalls: Number(entry.toolCalls ?? 0),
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

/**
 * 真实能力探测：不看配置勾选，逐个能力发真实请求并记录证据。
 * 结果写入 model.probe，绑定 director 时只认 probe.capabilities.tools。
 */
async function probeModel(model, provider, key) {
  const base = provider.baseUrl.replace(/\/+$/, '');
  const headers = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
  const evidence = [];
  const capabilities = {
    text: false, tools: false, toolResult: false, structuredOutput: false,
    imageInput: false, multimodal: false, streaming: false,
  };
  const started = Date.now();
  const timeout = Math.max(30000, Number(model.params?.timeoutMs ?? 60000));

  async function post(payload, extra = {}) {
    const response = await request(`${base}/chat/completions`, {
      method: 'POST', headers, data: payload, timeout, ...extra,
    });
    return response;
  }

  // 1. 普通文本
  try {
    const response = await post({
      model: model.modelName, messages: [{ role: 'user', content: '只回复两个字：可用' }],
      max_tokens: 16, temperature: 0,
    });
    const payload = await response.json();
    const text = payload.choices?.[0]?.message?.content ?? '';
    capabilities.text = text.trim().length > 0;
    evidence.push({ capability: 'text', ok: capabilities.text, detail: text.slice(0, 40) });
  } catch (error) {
    evidence.push({ capability: 'text', ok: false, detail: String(error.message ?? error).slice(0, 200) });
    return { ok: false, capabilities, evidence, latencyMs: Date.now() - started, detail: '文本能力探测失败，后续能力未测试' };
  }

  // 2. 工具调用（真实返回 tool_calls 才算）
  let toolCall = null;
  try {
    const response = await post({
      model: model.modelName,
      messages: [
        { role: 'system', content: '你是工具型助手。需要外部信息时必须调用工具。' },
        { role: 'user', content: '调用 get_server_time 工具获取当前服务器时间串。' },
      ],
      tools: [{
        type: 'function',
        function: {
          name: 'get_server_time',
          description: 'Return the server time string',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      }],
      tool_choice: 'auto', temperature: 0, max_tokens: 256,
    });
    const payload = await response.json();
    const message = payload.choices?.[0]?.message ?? {};
    toolCall = Array.isArray(message.tool_calls) ? message.tool_calls[0] : null;
    capabilities.tools = Boolean(toolCall?.function?.name);
    evidence.push({
      capability: 'tools', ok: capabilities.tools,
      detail: toolCall ? `tool_calls: ${toolCall.function.name}(${String(toolCall.function.arguments ?? '').slice(0, 80)})` : `未返回 tool_calls（finish=${payload.choices?.[0]?.finish_reason ?? '?'}）`,
    });
  } catch (error) {
    evidence.push({ capability: 'tools', ok: false, detail: String(error.message ?? error).slice(0, 200) });
  }

  // 3. 工具结果回填
  if (toolCall) {
    try {
      const response = await post({
        model: model.modelName,
        messages: [
          { role: 'system', content: '你是工具型助手。' },
          { role: 'user', content: '调用 get_server_time 工具获取当前服务器时间串。' },
          { role: 'assistant', content: null, tool_calls: [toolCall] },
          { role: 'tool', tool_call_id: toolCall.id ?? 'call-1', content: '{"time":"2026-12-08T12:00:00+08:00"}' },
        ],
        max_tokens: 128, temperature: 0,
      });
      const payload = await response.json();
      const text = payload.choices?.[0]?.message?.content ?? '';
      capabilities.toolResult = /2026-12-08/.test(text) || text.trim().length > 0;
      evidence.push({ capability: 'toolResult', ok: capabilities.toolResult, detail: text.slice(0, 80) });
    } catch (error) {
      evidence.push({ capability: 'toolResult', ok: false, detail: String(error.message ?? error).slice(0, 200) });
    }
  } else {
    evidence.push({ capability: 'toolResult', ok: false, detail: '未取得工具调用，无法验证结果回填' });
  }

  // 4. 结构化输出
  try {
    const response = await post({
      model: model.modelName,
      messages: [
        { role: 'system', content: '只输出 JSON，不要 Markdown：{"ok":true,"n":3}' },
        { role: 'user', content: '按系统要求输出。' },
      ],
      max_tokens: 80, temperature: 0,
    });
    const payload = await response.json();
    const text = payload.choices?.[0]?.message?.content ?? '';
    const match = text.match(/\{[\s\S]*\}/);
    const parsed = match ? JSON.parse(match[0]) : null;
    capabilities.structuredOutput = parsed?.ok === true;
    evidence.push({ capability: 'structuredOutput', ok: capabilities.structuredOutput, detail: text.slice(0, 80) });
  } catch (error) {
    evidence.push({ capability: 'structuredOutput', ok: false, detail: String(error.message ?? error).slice(0, 200) });
  }

  // 5. 流式输出
  try {
    const response = await request(`${base}/chat/completions`, {
      method: 'POST', headers,
      data: { model: model.modelName, messages: [{ role: 'user', content: '数到三。' }], max_tokens: 24, temperature: 0, stream: true },
      timeout,
    });
    const text = await response.text();
    const chunks = text.split(/\n\n/).filter(line => line.startsWith('data:') && !line.includes('[DONE]'));
    capabilities.streaming = chunks.length >= 2;
    evidence.push({ capability: 'streaming', ok: capabilities.streaming, detail: `${chunks.length} 个 SSE 数据块` });
  } catch (error) {
    evidence.push({ capability: 'streaming', ok: false, detail: String(error.message ?? error).slice(0, 200) });
  }

  return {
    ok: capabilities.text && capabilities.tools,
    capabilities,
    evidence,
    latencyMs: Date.now() - started,
    detail: capabilities.tools ? '文本与工具调用均已实测' : '工具调用未通过实测，不能绑定导演 Agent',
  };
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
      text: true, image: false, multimodal: false, tools: false, toolResult: false, structuredOutput: false, streaming: false,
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

  const modelMatch = /^\/api\/models\/([a-f0-9-]{36})(?:\/(test))?$/.exec(path);
  if (modelMatch) {
    const [, id, action] = modelMatch;
    const model = getRecord(db, 'models', id);
    if (!model) throw fail(404, '模型不存在');
    if (action === 'test' && method === 'POST') {
      const resolved = resolveModel(db, sealer, id);
      if (!resolved) throw fail(409, '模型或供应商已停用，无法测试');
      const result = await probeModel(resolved.model, resolved.provider, resolved.key);
      const next = {
        ...model,
        probe: {
          ok: result.ok, latencyMs: result.latencyMs, detail: result.detail,
          capabilities: result.capabilities, evidence: result.evidence, testedAt: now(),
        },
        updatedAt: now(),
      };
      putRecord(db, 'models', id, next);
      return { status: 200, body: { model: next, probe: next.probe } };
    }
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
      if (agentKey === 'director') {
        const caps = resolved.model.probe?.capabilities;
        if (!caps?.tools || !caps?.toolResult) {
          throw fail(409, '导演 Agent 需要已实测的工具调用与工具回填能力：请先在该模型上运行「能力测试」');
        }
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
      calls: acc.calls + r.calls, modelCalls: acc.modelCalls + (r.modelCalls ?? 0), toolCalls: acc.toolCalls + (r.toolCalls ?? 0),
      totalTokens: acc.totalTokens + r.totalTokens,
      durationMs: acc.durationMs + r.durationMs, costUsd: r.costUsd == null ? null : (acc.costUsd ?? 0) + r.costUsd,
    }), { calls: 0, modelCalls: 0, toolCalls: 0, totalTokens: 0, durationMs: 0, costUsd: null });
    return { status: 200, body: { rows: rows.reverse(), aggregate } };
  }

  return null;
}
