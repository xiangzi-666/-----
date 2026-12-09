import { randomUUID, createHash } from 'node:crypto';
import { request } from './pipeline.mjs';
import {
  getRecord, listRecords, putRecord, deleteRecord, fail,
  AGENT_KEYS, MODEL_ROLES,
} from './db.mjs';
import {
  PROBE_SCHEMA, PROBE_SET, ROLE_REQUIREMENTS,
  probeFingerprint, capabilityMatrix,
} from './modelCapability.mjs';
import { PROBE_PNG_DATA_URL, PROBE_MP4_DATA_URL } from './probeMedia.mjs';

const VALID_KINDS = ['language', 'vision', 'image', 'tts'];
const VALID_PROTOCOLS = ['openai-compatible', 'cosyvoice-local', 'image-generic'];
const BILLING = ['free', 'paid', 'unknown'];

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
  return { ...rest, billing: record.billing ?? 'unknown', configured: Boolean(apiKeySealed), keyLast4: record.keyLast4 ?? '' };
}

/** 模型视图：保留旧字段，追加并列能力矩阵（声明 / 实测 / 未知 / 探测时间）。 */
function publicModel(db, record) {
  const provider = getRecord(db, 'providers', record.providerId);
  return { ...record, capabilityMatrix: capabilityMatrix(record, provider) };
}

function listProviders(db) { return listRecords(db, 'providers').map(publicProvider); }
function listModels(db, filter = {}) {
  let records = listRecords(db, 'models');
  if (filter.role) records = records.filter(m => m.role === filter.role);
  if (filter.providerId) records = records.filter(m => m.providerId === filter.providerId);
  return records.map(record => publicModel(db, record));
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
    modelVersion: config.modelVersion ?? null,
    params: config.params ?? null,
    capabilities: config.capabilities ?? null,
    probe: config.probe ?? null,
  };
  // frozenAt is audit metadata, not part of identity: the same config must
  // always produce the same snapshot hash.
  const hash = createHash('sha256').update(JSON.stringify(core)).digest('hex').slice(0, 32);
  return { ...core, frozenAt: now(), hash };
}

/** 上游失败归因：限流、超时、上下文超限、鉴权与普通错误分开，便于台账与报告如实标注。 */
export function classifyFailure(error) {
  const status = Number(error?.upstreamStatus ?? 0) || null;
  const text = String(error?.message ?? error);
  if (status === 429) return { kind: 'rate_limited', status, retryable: true };
  if (status === 401 || status === 403) return { kind: 'unauthorized', status, retryable: false };
  if (status === 404) return { kind: 'not_found', status, retryable: false };
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /timed? out|timeout|aborted/i.test(text)) {
    return { kind: 'timeout', status, retryable: true };
  }
  if (status === 400 && /context|too long|too many|max_tokens|exceed/i.test(text)) return { kind: 'context_exceeded', status, retryable: false };
  if (status === 400 && /tool|image|video|content type|unknown variant|not support/i.test(text)) return { kind: 'unsupported_payload', status, retryable: false };
  // 服务端明确回答「该模态不支持」时，即使外壳是 500 也算确定性结论，例如 llama.cpp 的
  // "image input is not supported"；其余 5xx 仍按未证实的故障处理。
  if (/(is not supported|not supported|unsupported|not implemented|not available)/i.test(text)) return { kind: 'unsupported_payload', status, retryable: false };
  return { kind: 'error', status, retryable: false };
}

/** 台账：保留实际模型名、角色、档位、上下文、预算、耗时、用量与费用状态（未知即 unknown）。 */
export function recordUsage(db, entry) {
  const record = {
    id: randomUUID(),
    projectId: entry.projectId ?? null,
    jobId: entry.jobId ?? null,
    agentKey: entry.agentKey,
    modelId: entry.modelId ?? null,
    providerId: entry.providerId ?? null,
    modelName: entry.modelName ?? null,
    providerName: entry.providerName ?? null,
    providerProtocol: entry.providerProtocol ?? null,
    role: entry.role ?? null,
    reasoningEffort: entry.reasoningEffort ?? null,
    contextWindow: entry.contextWindow ?? null,
    calls: Number(entry.calls ?? 1),
    modelCalls: Number(entry.modelCalls ?? entry.calls ?? 1),
    toolCalls: Number(entry.toolCalls ?? 0),
    inputTokens: Number(entry.inputTokens ?? 0),
    outputTokens: Number(entry.outputTokens ?? 0),
    totalTokens: Number(entry.totalTokens ?? 0),
    durationMs: Number(entry.durationMs ?? 0),
    status: entry.status ?? 'ok',
    error: entry.error ?? null,
    failure: entry.failure ?? null,
    budget: entry.budget ?? null,
    costUsd: entry.costUsd ?? null,
    costStatus: entry.costStatus ?? 'unknown',
    billingSource: entry.billingSource ?? 'unknown',
    simulated: Boolean(entry.simulated),
    recordedAt: now(),
  };
  putRecord(db, 'usage_log', record.id, record);
  return record;
}

const USAGE_FIELDS = ['modelName', 'providerName', 'role', 'reasoningEffort', 'contextWindow', 'costStatus', 'budget'];

/** 旧台账行没有新字段时显式标缺口，不猜值。 */
function usageRow(db, row) {
  const missing = USAGE_FIELDS.filter(field => row[field] === undefined || row[field] === null);
  const model = row.modelId ? getRecord(db, 'models', row.modelId) : null;
  const provider = row.providerId ? getRecord(db, 'providers', row.providerId) : null;
  return {
    ...row,
    modelName: row.modelName ?? model?.modelName ?? null,
    providerName: row.providerName ?? provider?.name ?? null,
    role: row.role ?? model?.role ?? null,
    costStatus: row.costStatus ?? (row.costUsd == null ? 'unknown' : 'known'),
    missing: missing.filter(field => !(field === 'modelName' && model?.modelName) && !(field === 'providerName' && provider?.name)),
    completeness: missing.length ? `缺 ${missing.join('、')}` : '完整',
  };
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
 * 真实能力探测（MOD-01）：逐项发真实请求，结果三态 supported / unsupported / unknown。
 * 只有「模型/接口给出确定答复」才记 supported / unsupported；超时、限流、5xx 记 unknown（未证实），
 * 不用基础设施故障冒充「模型不支持」。
 */
async function probeModel(model, provider, key, options = {}) {
  const base = provider.baseUrl.replace(/\/+$/, '');
  const headers = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
  const timeout = Number(options.timeoutMs ?? 0) || Math.max(30000, Number(model.params?.timeoutMs ?? 60000));
  const requested = Array.isArray(options.capabilities) && options.capabilities.length
    ? options.capabilities.filter(id => PROBE_SET.includes(id))
    : PROBE_SET;
  const items = [];
  const startedAt = now();
  const started = Date.now();
  let serverModel = null;
  const previousServerModel = model.probe?.serverModel ?? null;

  async function call(payload) {
    const response = await request(`${base}/chat/completions`, { method: 'POST', headers, data: payload, timeout });
    const payloadJson = await response.json().catch(() => ({}));
    if (!serverModel && typeof payloadJson?.model === 'string') serverModel = payloadJson.model.slice(0, 160);
    return payloadJson;
  }

  function push(id, status, detail, extra = {}) {
    items.push({ id, status, detail: String(detail ?? '').slice(0, 400), at: now(), ...extra });
  }

  async function run(id, task) {
    const t0 = Date.now();
    try {
      const outcome = await task();
      push(id, outcome.status, outcome.detail, { httpStatus: outcome.httpStatus ?? 200, latencyMs: Date.now() - t0 });
      return outcome;
    } catch (error) {
      const failure = classifyFailure(error);
      const detail = String(error.message ?? error).slice(0, 300);
      // 400 且明确指出载荷不支持，是模型/接口的确定答复；其余按「未证实」处理。
      const status = failure.kind === 'unsupported_payload' ? 'unsupported' : 'unknown';
      push(id, status, `${detail}（${failure.kind}）`, { httpStatus: failure.status, latencyMs: Date.now() - t0, failure });
      return { status, payload: null, failure };
    }
  }

  if (requested.includes('text')) {
    await run('text', async () => {
      const payload = await call({
        model: model.modelName, messages: [{ role: 'user', content: '只回复两个字：可用' }],
        max_tokens: 16, temperature: 0,
      });
      const text = payload.choices?.[0]?.message?.content ?? '';
      return { status: text.trim().length > 0 ? 'supported' : 'unsupported', detail: text.slice(0, 60) || '返回空内容', payload };
    });
  }

  let toolCall = null;
  if (requested.includes('tools')) {
    const outcome = await run('tools', async () => {
      const payload = await call({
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
      toolCall = Array.isArray(payload.choices?.[0]?.message?.tool_calls) ? payload.choices[0].message.tool_calls[0] : null;
      return {
        status: toolCall?.function?.name ? 'supported' : 'unsupported',
        detail: toolCall
          ? `tool_calls: ${toolCall.function.name}(${String(toolCall.function.arguments ?? '').slice(0, 80)})`
          : `未返回 tool_calls（finish=${payload.choices?.[0]?.finish_reason ?? '?'}）`,
        payload,
      };
    });
    if (outcome.status === 'unsupported') toolCall = null;
  }

  if (requested.includes('toolResult')) {
    if (!toolCall) {
      push('toolResult', 'unknown', '工具调用未通过，无法验证结果回填');
    } else {
      await run('toolResult', async () => {
        const payload = await call({
          model: model.modelName,
          messages: [
            { role: 'system', content: '你是工具型助手。' },
            { role: 'user', content: '调用 get_server_time 工具获取当前服务器时间串。' },
            { role: 'assistant', content: null, tool_calls: [toolCall] },
            { role: 'tool', tool_call_id: toolCall.id ?? 'call-1', content: '{"time":"2026-12-08T12:00:00+08:00"}' },
          ],
          max_tokens: 128, temperature: 0,
        });
        const text = payload.choices?.[0]?.message?.content ?? '';
        return {
          status: /2026-12-08/.test(text) || text.trim().length > 0 ? 'supported' : 'unsupported',
          detail: text.slice(0, 80) || '返回空内容', payload,
        };
      });
    }
  }

  if (requested.includes('structuredOutput')) {
    await run('structuredOutput', async () => {
      const payload = await call({
        model: model.modelName,
        messages: [
          { role: 'system', content: '只输出 JSON，不要 Markdown：{"ok":true,"n":3}' },
          { role: 'user', content: '按系统要求输出。' },
        ],
        max_tokens: 80, temperature: 0,
      });
      const text = payload.choices?.[0]?.message?.content ?? '';
      const match = text.match(/\{[\s\S]*\}/);
      let parsed = null;
      try { parsed = match ? JSON.parse(match[0]) : null; } catch { parsed = null; }
      return { status: parsed?.ok === true ? 'supported' : 'unsupported', detail: text.slice(0, 80) || '未返回 JSON', payload };
    });
  }

  if (requested.includes('imageInput')) {
    await run('imageInput', async () => {
      const payload = await call({
        model: model.modelName, max_tokens: 24, temperature: 0,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: '这张图的主色是什么？只回答一个词。' },
            { type: 'image_url', image_url: { url: PROBE_PNG_DATA_URL } },
          ],
        }],
      });
      const text = payload.choices?.[0]?.message?.content ?? '';
      return { status: text.trim().length > 0 ? 'supported' : 'unsupported', detail: text.slice(0, 60) || '接受图片但未返回内容', payload };
    });
  }

  if (requested.includes('videoInput')) {
    await run('videoInput', async () => {
      const payload = await call({
        model: model.modelName, max_tokens: 24, temperature: 0,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: '这段视频里有几帧？只回答数字。' },
            { type: 'video_url', video_url: { url: PROBE_MP4_DATA_URL } },
          ],
        }],
      });
      const text = payload.choices?.[0]?.message?.content ?? '';
      return { status: text.trim().length > 0 ? 'supported' : 'unsupported', detail: text.slice(0, 60) || '接受视频但未返回内容', payload };
    });
  }

  if (requested.includes('streaming')) {
    const t0 = Date.now();
    try {
      const response = await request(`${base}/chat/completions`, {
        method: 'POST', headers,
        data: { model: model.modelName, messages: [{ role: 'user', content: '数到三。' }], max_tokens: 24, temperature: 0, stream: true },
        timeout,
      });
      const text = await response.text();
      const chunks = text.split(/\n\n/).filter(line => line.startsWith('data:') && !line.includes('[DONE]'));
      push('streaming', chunks.length >= 2 ? 'supported' : 'unsupported', `${chunks.length} 个 SSE 数据块`, { httpStatus: response.status, latencyMs: Date.now() - t0 });
    } catch (error) {
      const failure = classifyFailure(error);
      push('streaming', failure.kind === 'unsupported_payload' ? 'unsupported' : 'unknown', `${String(error.message ?? error).slice(0, 200)}（${failure.kind}）`, { httpStatus: failure.status, latencyMs: Date.now() - t0, failure });
    }
  }

  const capabilities = { text: null, image: null, multimodal: null, tools: null, toolResult: null, structuredOutput: null, streaming: null, imageInput: null, videoInput: null };
  for (const item of items) {
    if (item.status === 'supported') capabilities[item.id] = true;
    else if (item.status === 'unsupported') capabilities[item.id] = false;
  }
  const evidence = items.map(item => ({ capability: item.id, ok: item.status === 'supported', status: item.status, detail: item.detail }));
  const labels = { supported: '实测可用', unsupported: '实测不支持', unknown: '未证实' };
  const detail = items.map(item => `${item.id} ${labels[item.status]}`).join('；');
  const fingerprint = probeFingerprint({
    baseUrl: provider.baseUrl, protocol: provider.protocol, modelName: model.modelName, modelVersion: model.modelVersion,
  });

  return {
    ok: capabilities.text === true && capabilities.tools === true,
    capabilities,
    items,
    evidence,
    latencyMs: Date.now() - started,
    detail: detail.slice(0, 400),
    probeSchema: PROBE_SCHEMA,
    fingerprint,
    serverModel,
    previousServerModel,
    serverModelChanged: Boolean(previousServerModel && serverModel && previousServerModel !== serverModel),
    requested,
    fixtures: { image: '1x1 PNG data URI', video: '16x16 单帧 MP4 data URI' },
    startedAt,
    finishedAt: now(),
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
    const billing = String(body.billing ?? 'unknown');
    if (!BILLING.includes(billing)) throw fail(400, '计费来源只能是 free、paid 或 unknown');
    const record = {
      id: randomUUID(),
      name: String(body.name ?? '').trim().slice(0, 120),
      kind, protocol, baseUrl,
      apiKeySealed: apiKey ? sealer.seal(apiKey) : '',
      keyLast4: apiKey ? apiKey.slice(-4) : '',
      billing,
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
      if (body.billing !== undefined) {
        if (!BILLING.includes(String(body.billing))) throw fail(400, '计费来源只能是 free、paid 或 unknown');
        next.billing = String(body.billing);
      }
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
          chat = { ok: false, detail: String(error.message ?? error).slice(0, 300), failure: classifyFailure(error) };
        }
      }
      const ok = Boolean(models?.length || chat.ok);
      return { status: 200, body: {
        ok, latencyMs: Date.now() - started, probeAt: now(),
        models, modelsError, chat,
        // 供应商级只证明网络与鉴权可达，不代表模型能力；能力结论一律来自模型探测。
        capabilitiesProbed: false,
        note: '供应商连通性探测，不产生模型能力结论；请在具体模型上运行能力测试',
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
      modelVersion: String(body.modelVersion ?? '').trim().slice(0, 120) || null,
      enabled: body.enabled !== false,
      probe: { ok: null, latencyMs: null, detail: null, testedAt: null },
      createdAt: now(), updatedAt: now(),
    };
    putRecord(db, 'models', record.id, record);
    return { status: 201, body: publicModel(db, record) };
  }

  const modelMatch = /^\/api\/models\/([a-f0-9-]{36})(?:\/(test))?$/.exec(path);
  if (modelMatch) {
    const [, id, action] = modelMatch;
    const model = getRecord(db, 'models', id);
    if (!model) throw fail(404, '模型不存在');
    if (method === 'GET' && !action) return { status: 200, body: publicModel(db, model) };
    if (action === 'test' && method === 'POST') {
      const resolved = resolveModel(db, sealer, id);
      if (!resolved) throw fail(409, '模型或供应商已停用，无法测试');
      const scope = String(body.scope ?? 'full');
      const required = ROLE_REQUIREMENTS[resolved.model.role] ?? [];
      const capabilities = Array.isArray(body.capabilities) && body.capabilities.length
        ? body.capabilities
        : (scope === 'role' ? [...new Set([...required, 'text'])] : PROBE_SET);
      const result = await probeModel(resolved.model, resolved.provider, resolved.key, { capabilities, timeoutMs: body.timeoutMs });
      const next = {
        ...model,
        probe: {
          ok: result.ok, latencyMs: result.latencyMs, detail: result.detail,
          capabilities: result.capabilities, items: result.items, evidence: result.evidence,
          testedAt: now(),
          probeSchema: result.probeSchema, fingerprint: result.fingerprint,
          serverModel: result.serverModel, previousServerModel: result.previousServerModel,
          serverModelChanged: result.serverModelChanged, requested: result.requested,
          fixtures: result.fixtures, startedAt: result.startedAt, finishedAt: result.finishedAt,
          providerBaseUrl: resolved.provider.baseUrl,
        },
        updatedAt: now(),
      };
      putRecord(db, 'models', id, next);
      return { status: 200, body: { model: publicModel(db, next), probe: next.probe, capabilityMatrix: publicModel(db, next).capabilityMatrix } };
    }
    if (method === 'PUT') {
      const next = { ...model };
      if (body.modelName !== undefined) next.modelName = String(body.modelName).trim();
      if (body.modelVersion !== undefined) next.modelVersion = String(body.modelVersion ?? '').trim().slice(0, 120) || null;
      if (body.capabilities !== undefined) next.capabilities = { ...next.capabilities, ...body.capabilities };
      if (body.params !== undefined) next.params = { ...next.params, ...body.params };
      if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
      if (!next.modelName) throw fail(400, '模型名称不能为空');
      next.updatedAt = now();
      putRecord(db, 'models', id, next);
      return { status: 200, body: publicModel(db, next) };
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
      const matrix = resolved ? capabilityMatrix(resolved.model, resolved.provider) : null;
      bindings[key] = binding.modelId
        ? {
          modelId: binding.modelId, modelName: resolved?.model.modelName ?? null, providerName: resolved?.provider.name ?? null,
          enabled: Boolean(resolved), readyForRole: matrix?.readyForRole ?? false,
          probe: matrix ? { state: matrix.probe.state, testedAt: matrix.probe.testedAt, stale: matrix.probe.stale, reasons: matrix.probe.reasons, gaps: matrix.gaps, conflicts: matrix.conflicts } : null,
        }
        : { modelId: null, modelName: null, providerName: null, enabled: false, readyForRole: false, probe: null };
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
        const matrix = capabilityMatrix(resolved.model, resolved.provider);
        const tools = matrix.items.find(item => item.id === 'tools');
        const toolResult = matrix.items.find(item => item.id === 'toolResult');
        if (tools?.status !== 'verified' || toolResult?.status !== 'verified') {
          throw fail(409, '导演 Agent 需要「最新」实测的 tool 调用与结果回填能力：请先在该模型上重新运行能力测试');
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
    const aggregate = rows.reduce((acc, r) => {
      const known = (r.costUsd != null && Number.isFinite(Number(r.costUsd))) || r.costStatus === 'free';
      return {
        calls: acc.calls + Number(r.calls ?? 1),
        modelCalls: acc.modelCalls + Number(r.modelCalls ?? 0),
        toolCalls: acc.toolCalls + Number(r.toolCalls ?? 0),
        totalTokens: acc.totalTokens + Number(r.totalTokens ?? 0),
        durationMs: acc.durationMs + Number(r.durationMs ?? 0),
        knownCostUsd: acc.knownCostUsd + (known ? Number(r.costUsd ?? 0) : 0),
        unknownCostRows: acc.unknownCostRows + (known ? 0 : 1),
        freeRows: acc.freeRows + (r.costStatus === 'free' ? 1 : 0),
        failedRows: acc.failedRows + (r.status && r.status !== 'ok' ? 1 : 0),
        simulatedRows: acc.simulatedRows + (r.simulated ? 1 : 0),
      };
    }, { calls: 0, modelCalls: 0, toolCalls: 0, totalTokens: 0, durationMs: 0, knownCostUsd: 0, unknownCostRows: 0, freeRows: 0, failedRows: 0, simulatedRows: 0 });
    aggregate.costStatus = aggregate.unknownCostRows ? (aggregate.freeRows > 0 ? 'partial' : 'unknown') : 'known';
    // 有未知费用时不给出总费用（costUsd=null），只给「已知部分」的 knownCostUsd，避免把未知当 0。
    aggregate.costUsd = aggregate.unknownCostRows ? null : Number(aggregate.knownCostUsd.toFixed(6));
    return { status: 200, body: { rows: rows.reverse().map(row => usageRow(db, row)), aggregate } };
  }

  return null;
}
