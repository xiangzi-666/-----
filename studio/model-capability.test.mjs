import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { capabilityMatrix, probeState, probeFingerprint, normalizeEndpoint, PROBE_SCHEMA } from './modelCapability.mjs';
import { modelApi, classifyFailure, recordUsage, resolveAgentConfig } from './models.mjs';

const provider = { id: 'p', name: '本地测试供应商', protocol: 'openai-compatible', baseUrl: 'http://host.docker.internal:18080/v1', billing: 'free' };

function model(overrides = {}) {
  return {
    id: 'm1', providerId: 'p', modelName: 'qwen3-4b-instruct', role: 'director',
    capabilities: { text: true, image: false, multimodal: false, tools: true, toolResult: true, structuredOutput: true, streaming: false },
    params: { maxTokens: 4096, timeoutMs: 3000 },
    enabled: true,
    probe: null,
    ...overrides,
  };
}

function legacyProbe({ toolsOk = true, testedAt = '2026-12-08T07:11:09.876Z' } = {}) {
  return {
    ok: true, latencyMs: 1878, detail: '旧版探测', testedAt,
    capabilities: { text: true, tools: toolsOk, toolResult: toolsOk, structuredOutput: true, imageInput: false, multimodal: false, streaming: true },
    evidence: [
      { capability: 'text', ok: true, detail: '可用' },
      { capability: 'tools', ok: toolsOk, detail: toolsOk ? 'tool_calls: get_server_time({})' : '未返回 tool_calls' },
      { capability: 'toolResult', ok: toolsOk, detail: '时间串' },
      { capability: 'structuredOutput', ok: true, detail: '{"ok":true,"n":3}' },
      { capability: 'streaming', ok: true, detail: '7 个 SSE 数据块' },
    ],
  };
}

function freshProbe({ tools = 'supported', streaming = 'unsupported', imageInput = 'unsupported' } = {}) {
  const items = [
    { id: 'text', status: 'supported', detail: '可用', at: '2026-12-09T02:00:00.000Z' },
    { id: 'tools', status: tools, detail: 'tool_calls', at: '2026-12-09T02:00:00.000Z' },
    { id: 'toolResult', status: tools === 'supported' ? 'supported' : 'unknown', detail: '时间串', at: '2026-12-09T02:00:00.000Z' },
    { id: 'structuredOutput', status: 'supported', detail: '{"ok":true}', at: '2026-12-09T02:00:00.000Z' },
    { id: 'imageInput', status: imageInput, detail: '400', at: '2026-12-09T02:00:00.000Z' },
    { id: 'videoInput', status: 'unsupported', detail: '400', at: '2026-12-09T02:00:00.000Z' },
    { id: 'streaming', status: streaming, detail: 'SSE', at: '2026-12-09T02:00:00.000Z' },
  ];
  return {
    ok: true, latencyMs: 3000, detail: '新版探测', testedAt: '2026-12-09T02:00:00.000Z',
    probeSchema: PROBE_SCHEMA,
    fingerprint: probeFingerprint({ baseUrl: provider.baseUrl, protocol: provider.protocol, modelName: 'qwen3-4b-instruct', modelVersion: null }),
    items, evidence: items.map(item => ({ capability: item.id, ok: item.status === 'supported' })),
    capabilities: { text: true, image: null, multimodal: null, tools: tools === 'supported', toolResult: tools === 'supported', structuredOutput: true, streaming: streaming === 'supported', imageInput: imageInput === 'supported', videoInput: false },
    serverModel: 'qwen3-4b-instruct',
  };
}

test('声明 tools=true 但实测未返回 tool_calls：标冲突，不合并成一个布尔', () => {
  const probe = freshProbe({ tools: 'unsupported' });
  const matrix = capabilityMatrix(model({ probe }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  const row = matrix.items.find(item => item.id === 'tools');
  assert.equal(row.declared, true);
  assert.equal(row.probed, false);
  assert.equal(row.status, 'conflict');
  assert.equal(matrix.conflicts.length, 1);
});

test('声明 streaming=false 但实测可用：同样标冲突并给出方向', () => {
  const matrix = capabilityMatrix(model({ probe: freshProbe({ streaming: 'supported' }) }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  const row = matrix.items.find(item => item.id === 'streaming');
  assert.equal(row.status, 'conflict');
  assert.equal(matrix.conflicts[0].note, '记录声明不支持，但实测可用');
});

test('未探测的图片能力是未知，不是「不支持」', () => {
  const matrix = capabilityMatrix(model({ probe: freshProbe({ imageInput: 'unknown' }) }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  const row = matrix.items.find(item => item.id === 'imageInput');
  assert.equal(row.probed, null);
  assert.equal(row.status, 'unknown');
  assert.equal(matrix.summary.unsupported, 2, '仅 videoInput 与 streaming 有确定的不支持结论');
});

test('旧版探测记录（schema v1）一律标 stale，旧值降级为历史值', () => {
  const state = probeState(model({ probe: legacyProbe() }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  assert.equal(state.state, 'stale');
  assert.match(state.reasons.join('；'), /旧版探测 schema v1/);
  const matrix = capabilityMatrix(model({ probe: legacyProbe() }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  const row = matrix.items.find(item => item.id === 'tools');
  assert.equal(row.status, 'stale');
  assert.equal(row.previous.status, 'supported');
  assert.equal(matrix.readyForRole, false);
  assert.equal(matrix.items.find(item => item.id === 'imageInput').status, 'stale');
  assert.equal(matrix.items.find(item => item.id === 'imageInput').previous.status, 'unknown', '旧记录没有跑过图片探测，false 只是默认值');
});

test('旧记录里真实失败的 evidence 仍能读出「不支持」', () => {
  const matrix = capabilityMatrix(model({ probe: legacyProbe({ toolsOk: false }) }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  assert.equal(matrix.items.find(item => item.id === 'tools').previous.status, 'unsupported');
});

test('模型名变更后旧探测失效', () => {
  const probe = freshProbe();
  const state = probeState(model({ probe, modelName: 'qwen3-4b-instruct-2507' }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  assert.equal(state.state, 'stale');
  assert.match(state.reasons.join('；'), /模型名、接入地址或版本与探测时不一致/);
  assert.equal(capabilityMatrix(model({ probe, modelName: 'qwen3-4b-instruct-2507' }), provider, { now: Date.parse('2026-12-09T02:05:00Z') }).readyForRole, false);
});

test('显式登记 modelVersion 变更后旧探测失效', () => {
  const probe = freshProbe();
  const stale = probeState(model({ probe, modelVersion: '2507-Q4_K_M' }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  assert.equal(stale.state, 'stale');
  const stillFresh = probeState(model({ probe, modelVersion: null }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  assert.equal(stillFresh.state, 'fresh');
});

test('loopback 别名归一：host.docker.internal 与 127.0.0.1 指纹相同', () => {
  assert.equal(normalizeEndpoint('http://host.docker.internal:18080/v1'), 'http://loopback:18080/v1');
  assert.equal(normalizeEndpoint('http://127.0.0.1:18080/v1/'), 'http://loopback:18080/v1');
  assert.equal(
    probeFingerprint({ baseUrl: 'http://host.docker.internal:18080/v1', protocol: 'openai-compatible', modelName: 'm' }),
    probeFingerprint({ baseUrl: 'http://127.0.0.1:18080/v1', protocol: 'openai-compatible', modelName: 'm' }),
  );
});

test('导演角色要求最新可信的 tools + toolResult，缺一项就不 ready', () => {
  const matrix = capabilityMatrix(model({ probe: freshProbe({ tools: 'unsupported' }) }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  assert.equal(matrix.readyForRole, false);
  assert.deepEqual(matrix.gaps.map(gap => gap.id), ['tools', 'toolResult']);
  const ok = capabilityMatrix(model({ probe: freshProbe() }), provider, { now: Date.parse('2026-12-09T02:05:00Z') });
  assert.equal(ok.readyForRole, true);
});

test('失败归因区分限流、超时与上下文超限', () => {
  assert.equal(classifyFailure(Object.assign(new Error('HTTP 429'), { upstreamStatus: 429 })).kind, 'rate_limited');
  assert.equal(classifyFailure(Object.assign(new Error('x'), { name: 'TimeoutError' })).kind, 'timeout');
  assert.equal(classifyFailure(Object.assign(new Error('context length exceeded'), { upstreamStatus: 400 })).kind, 'context_exceeded');
  assert.equal(classifyFailure(Object.assign(new Error('unknown variant image_url'), { upstreamStatus: 400 })).kind, 'unsupported_payload');
});

// ---- 探测引擎：本地测试替身（不是真实模型，只验证探测语义） ----

function stubServer(options = {}) {
  const state = { calls: [] };
  const server = http.createServer(async (req, res) => {
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const content = payload.messages?.at(-1)?.content;
    const hasVideo = Array.isArray(content) && content.some(part => part.type === 'video_url');
    const hasImage = Array.isArray(content) && content.some(part => part.type === 'image_url');
    state.calls.push({ model: payload.model, image: hasImage, video: hasVideo, tools: Boolean(payload.tools), stream: Boolean(payload.stream) });

    if (options.hang) {
      await new Promise(resolve => setTimeout(resolve, options.hang));
    }
    if (hasImage && options.rateLimitImage) {
      res.writeHead(429, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'rate limited' }));
    }
    if (hasImage || hasVideo) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: `unknown variant '${hasImage ? 'image_url' : 'video_url'}'` }));
    }
    if (payload.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"1"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"2"}}]}\n\n');
      return res.end('data: [DONE]\n\n');
    }
    const wantsJson = (payload.messages ?? []).some(message => typeof message.content === 'string' && message.content.includes('JSON'));
    res.writeHead(200, { 'content-type': 'application/json' });
    const message = payload.tools && options.tools === false
      ? { role: 'assistant', content: '我不会调用工具' }
      : payload.tools
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'get_server_time', arguments: '{}' } }] }
        : { role: 'assistant', content: wantsJson ? '{"ok":true,"n":3}' : '可用' };
    return res.end(JSON.stringify({ model: 'stub-model', choices: [{ message, finish_reason: 'stop' }], usage: { total_tokens: 42 } }));
  });
  return { server, state };
}

async function withStub(options, fn) {
  const { server, state } = stubServer(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    await fn({ baseUrl: `http://127.0.0.1:${port}/v1`, state });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function memoryDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE providers (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE models (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE agent_bindings (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE usage_log (id TEXT PRIMARY KEY, record TEXT NOT NULL);`);
  return db;
}

const sealer = { seal: value => `sealed:${value}`, open: value => String(value).replace(/^sealed:/, '') };

async function seedModel(db, baseUrl, overrides = {}) {
  const providerId = '11111111-1111-1111-1111-111111111111';
  const modelId = '22222222-2222-2222-2222-222222222222';
  db.prepare('INSERT INTO providers VALUES (?,?)').run(providerId, JSON.stringify({ id: providerId, name: '桩供应商', protocol: 'openai-compatible', baseUrl, enabled: true, apiKeySealed: 'sealed:k' }));
  db.prepare('INSERT INTO models VALUES (?,?)').run(modelId, JSON.stringify({
    id: modelId, providerId, modelName: 'stub-model', role: 'director', enabled: true,
    capabilities: { text: true, tools: true, toolResult: true, structuredOutput: true, image: false, multimodal: false, streaming: true },
    params: { timeoutMs: 3000, maxTokens: 4096 }, probe: null, ...overrides,
  }));
  return { providerId, modelId };
}

test('探测引擎：文本模型逐项标记，图片/视频被接口拒绝记「不支持」', async () => {
  await withStub({ tools: false }, async ({ baseUrl }) => {
    const db = memoryDb();
    const { modelId } = await seedModel(db, baseUrl);
    const result = await modelApi('POST', `/api/models/${modelId}/test`, {}, { db, sealer });
    const items = Object.fromEntries(result.body.probe.items.map(item => [item.id, item]));
    assert.equal(items.text.status, 'supported');
    assert.equal(items.tools.status, 'unsupported', '未返回 tool_calls 是确定性的不支持');
    assert.equal(items.toolResult.status, 'unknown', '工具没通过时回填无法验证，只能记未知');
    assert.equal(items.imageInput.status, 'unsupported');
    assert.equal(items.videoInput.status, 'unsupported');
    assert.equal(items.videoInput.httpStatus, 400);
    assert.equal(result.body.probe.probeSchema, PROBE_SCHEMA);
    assert.equal(result.body.capabilityMatrix.items.find(row => row.id === 'tools').status, 'conflict');
    assert.equal(result.body.model.probe.capabilities.text, true);
    assert.equal(result.body.model.probe.capabilities.tools, false);
  });
});

test('探测引擎：429 限流记「探测异常」而不是「不支持」，并标 failure 类型', async () => {
  await withStub({ rateLimitImage: true }, async ({ baseUrl }) => {
    const db = memoryDb();
    const { modelId } = await seedModel(db, baseUrl);
    const result = await modelApi('POST', `/api/models/${modelId}/test`, { capabilities: ['text', 'imageInput'] }, { db, sealer });
    const image = result.body.probe.items.find(item => item.id === 'imageInput');
    assert.equal(image.status, 'error');
    assert.equal(image.httpStatus, 429);
    assert.equal(image.failure.kind, 'rate_limited');
  });
});

test('探测引擎：超时记「探测异常」+ timeout，不冒充不支持', async () => {
  await withStub({ hang: 4000 }, async ({ baseUrl }) => {
    const db = memoryDb();
    const { modelId } = await seedModel(db, baseUrl, { params: { timeoutMs: 3000 } });
    const result = await modelApi('POST', `/api/models/${modelId}/test`, { capabilities: ['text'], timeoutMs: 600 } , { db, sealer });
    const text = result.body.probe.items.find(item => item.id === 'text');
    assert.equal(text.status, 'error');
    assert.equal(text.failure.kind, 'timeout');
  });
});

test('供应商测试不再凭空给出模型能力结论', async () => {
  await withStub({}, async ({ baseUrl }) => {
    const db = memoryDb();
    const providerId = '33333333-3333-3333-3333-333333333333';
    db.prepare('INSERT INTO providers VALUES (?,?)').run(providerId, JSON.stringify({ id: providerId, name: '桩', protocol: 'openai-compatible', baseUrl, enabled: true }));
    const result = await modelApi('POST', `/api/providers/${providerId}/test`, { modelName: 'stub-model' }, { db, sealer });
    assert.equal(result.body.capabilitiesProbed, false);
    assert.equal(result.body.ok, true);
    assert.match(result.body.note, /不产生模型能力结论/);
  });
});

test('导演绑定：fresh 直接可用；stale 允许保存为待验证，但执行前仍被拒绝', async () => {
  await withStub({ tools: true }, async ({ baseUrl }) => {
    const db = memoryDb();
    const { modelId } = await seedModel(db, baseUrl);
    await modelApi('POST', `/api/models/${modelId}/test`, {}, { db, sealer });
    const ok = await modelApi('PUT', '/api/agent-bindings/director', { modelId }, { db, sealer });
    assert.equal(ok.body.modelId, modelId);
    assert.equal(ok.body.ready, true);

    // 改模型名 → 指纹失效 → 旧探测不可再用
    await modelApi('PUT', `/api/models/${modelId}`, { modelName: 'stub-model-v2' }, { db, sealer });
    // Sprint 4.3：界面允许先把配置保存下来（待验证），不再要求先探测才能保存。
    const pending = await modelApi('PUT', '/api/agent-bindings/director', { modelId }, { db, sealer });
    assert.equal(pending.body.saved, true);
    assert.equal(pending.body.pendingVerification, true);
    assert.equal(pending.body.status, 'pending_verification');
    // 但真正的执行门禁不变：未验证/失效不能被当成可执行。
    await assert.rejects(async () => resolveAgentConfig(db, sealer, 'director'), /能力探测|缺少实测能力/);
  });
});

test('台账保留模型名/档位/上下文/预算，未知费用显式为 unknown', () => {
  const db = memoryDb();
  recordUsage(db, { agentKey: 'director', modelName: 'deepseek-v4.1-flash', providerName: 'DeepSeek', role: 'director', reasoningEffort: 'high', contextWindow: 128000, totalTokens: 1200, durationMs: 4200, status: 'ok', costUsd: null, costStatus: 'unknown', budget: { maxTokens: 8192 } });
  const row = JSON.parse(db.prepare('SELECT record FROM usage_log').get().record);
  assert.equal(row.modelName, 'deepseek-v4.1-flash');
  assert.equal(row.reasoningEffort, 'high');
  assert.equal(row.contextWindow, 128000);
  assert.equal(row.costUsd, null);
  assert.equal(row.costStatus, 'unknown');
  assert.deepEqual(row.budget, { maxTokens: 8192 });
});
