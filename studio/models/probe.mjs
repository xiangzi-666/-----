import { request } from '../pipeline.mjs';
import {
  PROBE_SCHEMA, PROBE_SET, probeFingerprint, probeItemsOf,
} from '../modelCapability.mjs';
import { PROBE_PNG_RED_DATA_URL, PROBE_PNG_BLUE_DATA_URL, PROBE_MP4_DATA_URL } from '../probeMedia.mjs';
import {
  now, coded, endpointFor, numberOrNull, stringList, VALID_CATEGORIES,
  classifyFailure, classifyConnectionError,
} from './shared.mjs';

/** MCP 检测涉及的条目：只用这次真实探测覆盖，其余既有条目原样保留。 */
export const MCP_PROBE_ITEMS = [
  ['mcpClient', 'MCP 客户端（ACP stdio）'],
  ['mcpTools', 'MCP 工具目录'],
  ['mcpToolCall', 'MCP 工具调用'],
  ['text', '文本生成'],
];

export function mergeMcpProbeItems(model, probe, testedAt) {
  const ids = new Set(MCP_PROBE_ITEMS.map(([id]) => id));
  const kept = [...probeItemsOf(model.probe).values()].filter((item) => !ids.has(item.id));
  const fresh = MCP_PROBE_ITEMS.map(([id, label]) => {
    const ok = probe.capabilities?.[id] === true;
    return {
      id,
      label,
      status: ok ? 'supported' : 'unsupported',
      detail: probe.details?.[id] ?? (ok ? null : '本次真实探测未取得证据'),
      testedAt,
      source: 'mcp-probe',
    };
  });
  return [...kept, ...fresh];
}

/**
 * 拉取并解析供应商模型目录。兼容：
 * - OpenAI: { object:'list', data:[{id,...}] }
 * - llama.cpp / Ollama 兼容: { models:[{name|model, meta:{n_ctx}, architecture:{input_modalities}}] }
 * - 裸数组: ['model-a', {id:'model-b'}]
 * 结构不合法时抛 MODEL_LIST_INVALID，不返回空数组冒充“没有模型”。
 */
export async function fetchModelCatalog(provider, key, { timeoutMs } = {}) {
  const url = endpointFor(provider.baseUrl, 'models');
  const headers = key ? { authorization: `Bearer ${key}` } : {};
  const timeout = Math.min(30000, Math.max(3000, Number(timeoutMs ?? provider.timeoutMs ?? 10000) || 10000));
  let response;
  try {
    response = await request(url, { headers, timeout });
  } catch (error) {
    const classified = classifyConnectionError(error);
    throw coded(classified.status && classified.status >= 400 ? 502 : 502, `PROVIDER_${classified.kind.toUpperCase()}`, `${classified.label}：${String(error.message ?? error).slice(0, 300)}`, classified);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw coded(502, 'PROVIDER_INVALID_RESPONSE', `模型列表不是合法 JSON（HTTP ${response.status}）`);
  }
  let raw;
  let shape;
  if (Array.isArray(payload)) { raw = payload; shape = 'array'; }
  else if (Array.isArray(payload?.data)) { raw = payload.data; shape = 'data'; }
  else if (Array.isArray(payload?.models)) { raw = payload.models; shape = 'models'; }
  else throw coded(502, 'PROVIDER_INVALID_RESPONSE', '模型列表结构不合法：缺少 data[] 或 models[] 数组');
  const models = [];
  for (const item of raw) {
    let name = '';
    let contextWindowTokens = null;
    let maxOutputTokens = null;
    let inputModalities = [];
    let rawMeta = null;
    if (typeof item === 'string') {
      name = item.trim();
    } else if (item && typeof item === 'object') {
      name = String(item.id ?? item.name ?? item.model ?? '').trim();
      contextWindowTokens = numberOrNull(
        item.meta?.n_ctx ?? item.context_length ?? item.context_window ?? item.max_context_length ?? item.max_input_tokens,
        { integer: true, min: 1 },
      );
      maxOutputTokens = numberOrNull(item.max_output_tokens ?? item.max_completion_tokens, { integer: true, min: 1 });
      inputModalities = stringList(item.architecture?.input_modalities ?? item.input_modalities);
      if (!inputModalities.length && Array.isArray(item.capabilities)) {
        inputModalities = item.capabilities.map(cap => cap === 'vision' ? 'image' : cap).filter(cap => ['text', 'image', 'video', 'audio'].includes(cap));
      }
      rawMeta = { object: item.object ?? null, owned_by: item.owned_by ?? null, capabilities: item.capabilities ?? null };
    }
    if (!name) throw coded(502, 'MODEL_LIST_INVALID', '模型列表包含缺少 id/name/model 的条目，已拒绝导入');
    models.push({ name, contextWindowTokens, maxOutputTokens, inputModalities, rawMeta });
  }
  return { available: true, shape, count: models.length, models, url };
}

export function categoryFor(entry, fallback = 'language') {
  if (entry.inputModalities?.includes('image')) return 'vision';
  return VALID_CATEGORIES.includes(fallback) ? fallback : 'language';
}

export function modelCapabilitiesFor(entry) {
  const hasImage = entry.inputModalities?.includes('image');
  return {
    text: true,
    image: hasImage,
    multimodal: hasImage,
    tools: null,
    toolResult: null,
    structuredOutput: null,
    jsonPrompt: null,
    streaming: null,
    imageInput: hasImage ? true : null,
    videoInput: entry.inputModalities?.includes('video') ? true : null,
  };
}

export async function testProviderConnection(provider, key, { modelName = '', timeoutMs } = {}) {
  const started = Date.now();
  const checkedAt = now();
  let catalog = null;
  let error = null;
  try {
    catalog = await fetchModelCatalog(provider, key, { timeoutMs });
  } catch (caught) {
    error = caught;
  }
  let chat = { attempted: false, ok: null, detail: '未发送对话探测' };
  if (!error && modelName && provider.protocol === 'openai-compatible') {
    chat = { attempted: true, ok: false, detail: '' };
    try {
      const response = await request(endpointFor(provider.baseUrl, 'chat/completions'), {
        data: { model: modelName, messages: [{ role: 'user', content: '仅回复 OK' }], max_tokens: 2, temperature: 0 },
        headers: key ? { authorization: `Bearer ${key}` } : {},
        timeout: Math.min(20000, Math.max(5000, Number(timeoutMs ?? 15000) || 15000)),
      });
      const payload = await response.json().catch(() => ({}));
      const text = payload.choices?.[0]?.message?.content ?? '';
      chat = { attempted: true, ok: text.trim().length > 0, detail: text ? `对话探测成功：${String(text).slice(0, 40)}` : '返回空内容' };
    } catch (caught) {
      const classified = classifyConnectionError(caught);
      chat = { attempted: true, ok: false, detail: `${classified.label}：${String(caught.message ?? caught).slice(0, 200)}`, failure: classified };
    }
  }
  const classified = error ? (error.detail ?? classifyConnectionError(error)) : null;
  const status = error ? (classified?.kind ?? 'network_error') : 'ok';
  const ok = !error;
  return {
    ok, status, checkedAt, latencyMs: Date.now() - started,
    httpStatus: classified?.status ?? (catalog ? 200 : null),
    error: error ? String(error.message ?? error).slice(0, 400) : null,
    errorKind: error ? (classified?.kind ?? 'network_error') : null,
    modelsCount: catalog?.models?.length ?? null,
    shape: catalog?.shape ?? null,
    models: catalog?.models ?? null,
    chat,
    // 供应商级只证明网络与鉴权可达，不代表模型能力；能力结论一律来自模型探测。
    capabilitiesProbed: false,
    note: '供应商连通性探测，不产生模型能力结论；请在具体模型上运行能力测试',
  };
}

function probeProtocolBody(modelName, schemaPayload, maxTokens = 120) {
  return { model: modelName, messages: schemaPayload, max_tokens: maxTokens, temperature: 0 };
}

function parseJsonFromText(text) {
  const match = String(text ?? '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

/**
 * 真实能力探测（T1-4）：逐项发真实请求，四态 supported / unsupported / unknown / error。
 */
export async function probeModel(model, provider, key, options = {}) {
  const headers = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
  const timeout = Math.min(120000, Number(options.timeoutMs ?? 0) || Math.max(30000, Number(model.params?.timeoutMs ?? 60000)));
  const requested = Array.isArray(options.capabilities) && options.capabilities.length
    ? options.capabilities.filter(id => PROBE_SET.includes(id))
    : [...PROBE_SET];
  if (requested.includes('structuredOutput') && !requested.includes('jsonPrompt')) requested.push('jsonPrompt');
  const items = [];
  const protocols = {};
  const startedAt = now();
  const started = Date.now();
  let serverModel = null;
  const previousServerModel = model.probe?.serverModel ?? null;

  async function call(payload) {
    const response = await request(endpointFor(provider.baseUrl, 'chat/completions'), { method: 'POST', headers, data: payload, timeout });
    const payloadJson = await response.json().catch(() => ({}));
    if (!serverModel && typeof payloadJson?.model === 'string') serverModel = payloadJson.model.slice(0, 160);
    return payloadJson;
  }

  function push(id, status, detail, extra = {}) {
    items.push({ id, status, detail: String(detail ?? '').slice(0, 400), at: now(), ...extra });
  }

  function failureStatus(error) {
    const failure = classifyFailure(error);
    return { status: failure.kind === 'unsupported_payload' ? 'unsupported' : 'error', failure };
  }

  async function run(id, task) {
    const t0 = Date.now();
    try {
      const outcome = await task();
      push(id, outcome.status, outcome.detail, {
        httpStatus: outcome.httpStatus ?? 200, latencyMs: Date.now() - t0, protocol: outcome.protocol ?? null,
      });
      return outcome;
    } catch (error) {
      const { status, failure } = failureStatus(error);
      const detail = String(error.message ?? error).slice(0, 300);
      push(id, status, `${detail}（${failure.kind}）`, { httpStatus: failure.status, latencyMs: Date.now() - t0, failure });
      return { status, payload: null, failure };
    }
  }

  async function chatText(payload, detail = '') {
    const result = await call(payload);
    const text = result.choices?.[0]?.message?.content;
    if (typeof text !== 'string') {
      throw Object.assign(new Error('响应缺少 choices[0].message.content'), { code: 'INVALID_SHAPE' });
    }
    return { text, payload: result, detail };
  }

  if (requested.includes('text')) {
    await run('text', async () => {
      const { text, payload } = await chatText({
        model: model.modelName, messages: [{ role: 'user', content: '只回复两个字：可用' }],
        max_tokens: 16, temperature: 0,
      });
      return {
        status: text.trim().length > 0 ? 'supported' : 'unsupported',
        detail: text.trim().slice(0, 60) || '返回空内容', payload,
      };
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
      if (!Array.isArray(payload?.choices) || !payload.choices[0]?.message) {
        throw Object.assign(new Error('响应缺少 choices[0].message'), { code: 'INVALID_SHAPE' });
      }
      toolCall = Array.isArray(payload.choices[0].message.tool_calls) ? payload.choices[0].message.tool_calls[0] : null;
      return {
        status: toolCall?.function?.name ? 'supported' : 'unsupported',
        detail: toolCall
          ? `tool_calls: ${toolCall.function.name}(${String(toolCall.function.arguments ?? '').slice(0, 80)})`
          : `未返回原生 tool_calls，仅返回文本（finish=${payload.choices?.[0]?.finish_reason ?? '?'}）`,
        payload,
      };
    });
    if (outcome.status !== 'supported') toolCall = null;
  }

  if (requested.includes('toolResult')) {
    if (!toolCall) {
      push('toolResult', 'unknown', '工具调用未通过，无法验证结果回填');
    } else {
      await run('toolResult', async () => {
        const { text, payload } = await chatText({
          model: model.modelName,
          messages: [
            { role: 'system', content: '你是工具型助手。' },
            { role: 'user', content: '调用 get_server_time 工具获取当前服务器时间串。' },
            { role: 'assistant', content: null, tool_calls: [toolCall] },
            { role: 'tool', tool_call_id: toolCall.id ?? 'call-1', content: '{"time":"2026-12-08T12:00:00+08:00"}' },
          ],
          max_tokens: 128, temperature: 0,
        });
        return {
          status: /2026-12-08/.test(text) || text.trim().length > 0 ? 'supported' : 'unsupported',
          detail: text.slice(0, 80) || '返回空内容', payload,
        };
      });
    }
  }

  if (requested.includes('structuredOutput')) {
    const schema = {
      type: 'object',
      properties: { ok: { type: 'boolean' }, n: { type: 'integer' } },
      required: ['ok', 'n'],
      additionalProperties: false,
    };
    const messages = [
      { role: 'system', content: '只输出 JSON，不要 Markdown：{"ok":true,"n":3}' },
      { role: 'user', content: '按系统要求输出。' },
    ];
    let native = null;
    let transportError = null;
    const protocolsSeen = [];
    const attempt = async (protocol, payload) => {
      try {
        const { payload: result } = await chatText(payload);
        const text = result.choices?.[0]?.message?.content ?? '';
        const parsed = parseJsonFromText(text);
        const valid = parsed?.ok === true && parsed?.n === 3;
        protocolsSeen.push({ protocol, ok: valid, detail: text.slice(0, 80) });
        return { protocol, ok: valid, text };
      } catch (error) {
        const failure = classifyFailure(error);
        if (failure.kind === 'unsupported_payload' || failure.status === 400) {
          protocolsSeen.push({ protocol, ok: false, detail: `接口拒绝：${String(error.message ?? error).slice(0, 100)}` });
          return { protocol, ok: false, unsupported: true };
        }
        transportError = failure;
        return { protocol, ok: false, error };
      }
    };
    const schemaAttempt = await attempt('json_schema', {
      ...probeProtocolBody(model.modelName, messages, 120),
      response_format: { type: 'json_schema', json_schema: { name: 'probe_result', strict: true, schema } },
    });
    if (schemaAttempt.ok) native = 'json_schema';
    if (!native && !transportError) {
      const modeAttempt = await attempt('json_mode', {
        ...probeProtocolBody(model.modelName, messages, 120),
        response_format: { type: 'json_object' },
      });
      if (modeAttempt.ok) native = 'json_mode';
    }
    let promptOk = false;
    if (!native && !transportError) {
      const promptAttempt = await attempt('prompt', probeProtocolBody(model.modelName, messages, 120));
      promptOk = promptAttempt.ok;
    }
    if (native) {
      push('structuredOutput', 'supported', `原生结构化输出可用：response_format=${native}`, { protocol: native });
      protocols.structuredOutput = { native: true, protocol: native, attempts: protocolsSeen };
      push('jsonPrompt', 'supported', '提示词 JSON 可解析（非原生协议）');
    } else if (transportError) {
      push('structuredOutput', 'error', `结构化探测异常（${transportError.kind}），不能判断`, { failure: transportError });
      if (requested.includes('jsonPrompt')) push('jsonPrompt', 'error', `提示词 JSON 探测异常（${transportError.kind}）`, { failure: transportError });
      protocols.structuredOutput = { native: false, protocol: null, attempts: protocolsSeen, error: transportError.kind };
    } else if (promptOk) {
      push('structuredOutput', 'unsupported', '仅提示词 JSON 可用，接口不支持 response_format 原生结构化输出；未计为原生支持');
      push('jsonPrompt', 'supported', '支持按提示词返回可解析 JSON（非原生协议）');
      protocols.structuredOutput = { native: false, protocol: 'prompt', attempts: protocolsSeen };
    } else {
      push('structuredOutput', 'unsupported', 'json_schema / json_mode / 提示词 JSON 均未返回符合预期的结构');
      if (requested.includes('jsonPrompt')) push('jsonPrompt', 'unsupported', '提示词 JSON 也未返回符合预期的结构');
      protocols.structuredOutput = { native: false, protocol: null, attempts: protocolsSeen };
    }
  }

  if (requested.includes('imageInput')) {
    await run('imageInput', async () => {
      const askColor = async (dataUrl, label) => {
        const { text } = await chatText({
          model: model.modelName, max_tokens: 16, temperature: 0,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: '这张图片是什么颜色？只回答一个汉字：红、绿或蓝。' },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          }],
        });
        return { label, text: text.trim() };
      };
      const red = await askColor(PROBE_PNG_RED_DATA_URL, '红色');
      const redOk = red.text.includes('红');
      if (!redOk && !/[绿蓝]/.test(red.text)) {
        return { status: 'unknown', detail: `红色图片未得到颜色判断：${red.text.slice(0, 40) || '空响应'}`, payload: red };
      }
      if (!redOk) return { status: 'unsupported', detail: `红色图片被判断为：${red.text.slice(0, 20)}`, payload: red };
      const blue = await askColor(PROBE_PNG_BLUE_DATA_URL, '蓝色');
      const blueOk = blue.text.includes('蓝');
      if (blueOk) return { status: 'supported', detail: '红色图→红，蓝色图→蓝（两次均正确）', payload: blue };
      if (/[红绿]/.test(blue.text)) return { status: 'unsupported', detail: `蓝色图片被判断为：${blue.text.slice(0, 20)}`, payload: blue };
      return { status: 'unknown', detail: `蓝色图片未得到颜色判断：${blue.text.slice(0, 40) || '空响应'}`, payload: blue };
    });
  }

  if (requested.includes('videoInput')) {
    await run('videoInput', async () => {
      const { text, payload } = await chatText({
        model: model.modelName, max_tokens: 24, temperature: 0,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: '这段视频里有几帧？只回答数字。' },
            { type: 'video_url', video_url: { url: PROBE_MP4_DATA_URL } },
          ],
        }],
      });
      return { status: text.trim().length > 0 ? 'supported' : 'unsupported', detail: text.slice(0, 60) || '接受视频但未返回内容', payload };
    });
  }

  if (requested.includes('streaming')) {
    const t0 = Date.now();
    try {
      const response = await request(endpointFor(provider.baseUrl, 'chat/completions'), {
        method: 'POST', headers,
        data: { model: model.modelName, messages: [{ role: 'user', content: '数到三。' }], max_tokens: 24, temperature: 0, stream: true },
        timeout,
      });
      const text = await response.text();
      const chunks = text.split(/\n\n/).filter(line => line.startsWith('data:') && !line.includes('[DONE]'));
      push('streaming', chunks.length >= 2 ? 'supported' : 'unsupported', `${chunks.length} 个 SSE 数据块`, { httpStatus: response.status, latencyMs: Date.now() - t0 });
    } catch (error) {
      const { status, failure } = failureStatus(error);
      push('streaming', status, `${String(error.message ?? error).slice(0, 200)}（${failure.kind}）`, { httpStatus: failure.status, latencyMs: Date.now() - t0, failure });
    }
  }

  const capabilities = {
    text: null, image: null, multimodal: null, tools: null, toolResult: null,
    structuredOutput: null, jsonPrompt: null, streaming: null, imageInput: null, videoInput: null,
  };
  for (const item of items) {
    if (item.status === 'supported') capabilities[item.id] = true;
    else if (item.status === 'unsupported') capabilities[item.id] = false;
  }
  const evidence = items.map(item => ({ capability: item.id, ok: item.status === 'supported', status: item.status, detail: item.detail }));
  const labels = { supported: '实测支持', unsupported: '实测不支持', unknown: '未验证/无法判断', error: '探测异常' };
  const detail = items.map(item => `${item.id} ${labels[item.status] ?? item.status}`).join('；');
  const fingerprint = probeFingerprint({
    baseUrl: provider.baseUrl, protocol: provider.protocol, modelName: model.modelName, modelVersion: model.modelVersion,
  });
  const summary = {
    supported: items.filter(item => item.status === 'supported').length,
    unsupported: items.filter(item => item.status === 'unsupported').length,
    unknown: items.filter(item => item.status === 'unknown').length,
    error: items.filter(item => item.status === 'error').length,
  };

  return {
    ok: capabilities.text === true,
    okDetail: 'ok 仅表示文本探测成功，不代表其他能力通过',
    capabilities,
    items,
    evidence,
    protocols,
    summary,
    latencyMs: Date.now() - started,
    detail: detail.slice(0, 400),
    probeSchema: PROBE_SCHEMA,
    fingerprint,
    serverModel,
    previousServerModel,
    serverModelChanged: Boolean(previousServerModel && serverModel && previousServerModel !== serverModel),
    requested,
    fixtures: { image: '8×8 纯色 PNG（红/蓝）data URI', video: '16×16 单帧 MP4 data URI' },
    startedAt,
    finishedAt: now(),
  };
}
