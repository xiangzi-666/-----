import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  modelApi, resolveAgentConfig, freezeModelSnapshot, endpointFor,
} from './models.mjs';
import { modelMigrationApi } from './modelMigration.mjs';
import { probeState } from './modelCapability.mjs';

const sealer = { seal: value => `sealed:${value}`, open: value => String(value).replace(/^sealed:/, '') };

function memoryDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE providers (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE models (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE agent_bindings (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE usage_log (id TEXT PRIMARY KEY, record TEXT NOT NULL);
    CREATE TABLE settings (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE jobs (id TEXT PRIMARY KEY, record TEXT NOT NULL);`);
  return db;
}

async function freePort() {
  return new Promise(resolve => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function stubServer(options = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    if (options.hang) await new Promise(resolve => setTimeout(resolve, options.hang));
    if (options.html) {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<html>not a model api</html>');
    }
    if (req.url.endsWith('/models')) {
      if (options.unauthorized) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'invalid api key' }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      if (options.shape === 'llama') {
        return res.end(JSON.stringify({ models: [{ name: 'llama-local', meta: { n_ctx: 8192 }, architecture: { input_modalities: ['text', 'image'] } }] }));
      }
      if (options.shape === 'models-only') {
        return res.end(JSON.stringify({ models: [{ model: 'only-models', meta: { n_ctx: 4096 } }] }));
      }
      if (options.shape === 'invalid') {
        return res.end(JSON.stringify({ data: 'not-an-array' }));
      }
      if (options.shape === 'empty') return res.end(JSON.stringify({ data: [] }));
      return res.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'stub-a', meta: { n_ctx: 32768 } },
          { id: 'stub-b', context_length: 131072, capabilities: ['completion', 'vision'] },
        ],
      }));
    }
    if (!req.url.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'not found' }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const content = payload.messages?.at(-1)?.content;
    const hasImage = Array.isArray(content) && content.some(part => part.type === 'image_url');
    const hasVideo = Array.isArray(content) && content.some(part => part.type === 'video_url');
    const imageUrl = hasImage ? content.find(part => part.type === 'image_url')?.image_url?.url : '';
    calls.push({ url: req.url, model: payload.model, payload });
    if (options.unauthorized) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'invalid api key SECRET' }));
    }
    if (payload.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"1"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"2"}}]}\n\n');
      return res.end('data: [DONE]\n\n');
    }
    if ((hasImage || hasVideo) && !options.vision) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: `unknown variant '${hasImage ? 'image_url' : 'video_url'}'` }));
    }
    if (hasVideo && options.vision) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: '1' }, finish_reason: 'stop' }] }));
    }
    if (hasImage && options.vision) {
      const isRed = imageUrl.includes('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mO4IyKCFTEMLQkAmD9BAeEqE6gAAAAASUVORK5CYII=');
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: isRed ? '红' : '蓝' }, finish_reason: 'stop' }] }));
    }
    if (payload.tools) {
      res.writeHead(200, { 'content-type': 'application/json' });
      const message = options.tools === false
        ? { role: 'assistant', content: '我不会调用工具' }
        : { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'get_server_time', arguments: '{}' } }] };
      return res.end(JSON.stringify({ model: payload.model, choices: [{ message, finish_reason: 'stop' }], usage: { total_tokens: 42 } }));
    }
    const jsonSchema = payload.response_format?.type === 'json_schema';
    const jsonMode = payload.response_format?.type === 'json_object';
    const jsonPrompt = (payload.messages ?? []).some(message => typeof message.content === 'string' && message.content.includes('JSON'));
    if ((jsonSchema || jsonMode || jsonPrompt) && options.structured !== false) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: '{"ok":true,"n":3}' }, finish_reason: 'stop' }] }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    const final = (payload.messages ?? []).some(message => message.role === 'tool') ? '2026-12-08 12:00:00' : '可用';
    res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: final }, finish_reason: 'stop' }], usage: { total_tokens: 12 } }));
  });
  return { server, calls };
}

async function withStub(options, fn) {
  const { server, calls } = stubServer(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    await fn({ baseUrl: `http://127.0.0.1:${port}/v1`, port, calls });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function createProvider(db, baseUrl, extra = {}) {
  const result = await modelApi('POST', '/api/providers', {
    name: extra.name ?? '桩供应商', kind: 'language', protocol: 'openai-compatible',
    baseUrl, apiKey: extra.apiKey ?? '', billing: 'free', enabled: extra.enabled !== false,
  }, { db, sealer });
  return result.body;
}

async function createModel(db, providerId, role, overrides = {}) {
  const result = await modelApi('POST', '/api/models', {
    providerId, modelName: overrides.modelName ?? `${role}-model`, role,
    capabilities: overrides.capabilities ?? { text: true },
    contextWindowTokens: overrides.contextWindowTokens ?? null,
    maxOutputTokens: overrides.maxOutputTokens ?? null,
    params: overrides.params ?? { timeoutMs: 3000, maxTokens: 512 },
    paramSupport: overrides.paramSupport ?? {},
    enabled: overrides.enabled !== false,
  }, { db, sealer });
  return result.body;
}

test('供应商：本地无密钥、重复配置、编辑保留旧密钥、停用与归档', async () => {
  const db = memoryDb();
  const provider = await createProvider(db, 'http://127.0.0.1:18080/v1');
  assert.equal(provider.configured, false);
  assert.equal(provider.credential.configured, false);
  await assert.rejects(() => createProvider(db, 'http://127.0.0.1:18080/v1'), /已存在同名同地址/);

  const withKey = await createProvider(db, 'http://127.0.0.1:18081/v1', { name: '带密钥', apiKey: 'sk-test-SECRET-9999' });
  const before = JSON.parse(db.prepare('SELECT record FROM providers WHERE id=?').get(withKey.id).record);
  assert.match(before.apiKeySealed, /^sealed:/);
  await modelApi('PUT', `/api/providers/${withKey.id}`, { name: '改名' }, { db, sealer });
  const after = JSON.parse(db.prepare('SELECT record FROM providers WHERE id=?').get(withKey.id).record);
  assert.equal(after.apiKeySealed, before.apiKeySealed, '未提交新密钥时必须保留旧密钥');
  assert.ok(!JSON.stringify(JSON.parse(JSON.stringify(withKey))).includes('sk-test-SECRET-9999'));

  await modelApi('PUT', `/api/providers/${withKey.id}`, { enabled: false }, { db, sealer });
  assert.equal(JSON.parse(db.prepare('SELECT record FROM providers WHERE id=?').get(withKey.id).record).enabled, false);
  const archived = await modelApi('DELETE', `/api/providers/${withKey.id}`, {}, { db, sealer });
  assert.equal(archived.body.archived, true);
  assert.ok(db.prepare('SELECT record FROM providers WHERE id=?').get(withKey.id), '归档不能物理删除供应商');
});

test('供应商连接检测：成功、401、超时、非法 JSON、连接拒绝都能区分', async () => {
  const db = memoryDb();
  await withStub({}, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl);
    const result = await modelApi('POST', `/api/providers/${provider.id}/test`, {}, { db, sealer });
    assert.equal(result.body.ok, true);
    assert.equal(result.body.status, 'ok');
    assert.equal(result.body.modelsCount, 2);
    const stored = JSON.parse(db.prepare('SELECT record FROM providers WHERE id=?').get(provider.id).record);
    assert.equal(stored.connection.status, 'ok');
    assert.ok(stored.connection.checkedAt);
    assert.ok(!JSON.stringify(result.body).includes('sealed:'));
  });
  await withStub({ unauthorized: true }, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '401供应商', apiKey: 'sk-bad' });
    const result = await modelApi('POST', `/api/providers/${provider.id}/test`, {}, { db, sealer });
    assert.equal(result.body.ok, false);
    assert.equal(result.body.status, 'auth_failed');
  });
  await withStub({ hang: 4000 }, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '慢供应商' });
    const result = await modelApi('POST', `/api/providers/${provider.id}/test`, { timeoutMs: 3000 }, { db, sealer });
    assert.equal(result.body.ok, false);
    assert.equal(result.body.status, 'timeout');
  });
  await withStub({ html: true }, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: 'HTML供应商' });
    const result = await modelApi('POST', `/api/providers/${provider.id}/test`, {}, { db, sealer });
    assert.equal(result.body.status, 'invalid_response');
  });
  const deadPort = await freePort();
  const dead = await createProvider(db, `http://127.0.0.1:${deadPort}/v1`, { name: '拒绝供应商' });
  const result = await modelApi('POST', `/api/providers/${dead.id}/test`, {}, { db, sealer });
  assert.equal(result.body.ok, false);
  assert.equal(result.body.status, 'refused');
});

test('端点拼接：/v1、/chat/completions、/models 不重复', () => {
  assert.equal(endpointFor('http://h:18080', 'models'), 'http://h:18080/v1/models');
  assert.equal(endpointFor('http://h:18080/v1', 'models'), 'http://h:18080/v1/models');
  assert.equal(endpointFor('http://h:18080/v1/', 'chat/completions'), 'http://h:18080/v1/chat/completions');
  assert.equal(endpointFor('http://h:18080/v1/chat/completions', 'models'), 'http://h:18080/v1/models');
  assert.equal(endpointFor('http://h:18080/v1/models', 'chat/completions'), 'http://h:18080/v1/chat/completions');
  assert.equal(endpointFor('http://h:18080/api', 'models'), 'http://h:18080/api/models');
});

test('模型目录：OpenAI data、llama models、空列表、非法结构、重复同步、同名跨供应商', async () => {
  const db = memoryDb();
  await withStub({ shape: 'llama' }, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: 'llama' });
    const sync = await modelApi('POST', `/api/providers/${provider.id}/models/sync`, { defaultRole: 'script_writer' }, { db, sealer });
    assert.equal(sync.body.created.length, 1);
    assert.equal(sync.body.created[0].name, 'llama-local');
    const model = JSON.parse(db.prepare('SELECT record FROM models WHERE id=?').get(sync.body.created[0].modelId).record);
    assert.equal(model.contextWindowTokens, 8192);
    assert.equal(model.category, 'vision', '供应商声明图片输入时类别为视觉');
    assert.equal(model.capabilities.imageInput, true, '目录声明图片输入，但仍需实测');
  });
  await withStub({ shape: 'empty' }, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '空' });
    const sync = await modelApi('POST', `/api/providers/${provider.id}/models/sync`, {}, { db, sealer });
    assert.equal(sync.body.count, 0);
    assert.equal(sync.body.created.length, 0);
  });
  await withStub({ shape: 'invalid' }, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '非法' });
    await assert.rejects(() => modelApi('POST', `/api/providers/${provider.id}/models/sync`, {}, { db, sealer }), /结构不合法/);
  });

  await withStub({}, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: 'OpenAI' });
    const first = await modelApi('POST', `/api/providers/${provider.id}/models/sync`, { defaultRole: 'script_writer' }, { db, sealer });
    assert.equal(first.body.count, 2);
    assert.equal(first.body.created.length, 2);
    const second = await modelApi('POST', `/api/providers/${provider.id}/models/sync`, { defaultRole: 'script_writer' }, { db, sealer });
    assert.equal(second.body.created.length, 0);
    assert.equal(second.body.updated.length + second.body.unchanged.length, 2);
    const models = JSON.parse(JSON.stringify(db.prepare('SELECT record FROM models WHERE id IN (SELECT id FROM models)').all())).map(row => JSON.parse(row.record)).filter(model => model.providerId === provider.id);
    assert.equal(models.length, 2, '重复同步不能重复创建');
  });

  await withStub({ shape: 'llama' }, async ({ baseUrl }) => {
    const providerA = await createProvider(db, baseUrl, { name: 'A' });
    const providerB = await createProvider(db, baseUrl, { name: 'B' });
    const a = await modelApi('POST', `/api/providers/${providerA.id}/models/sync`, { defaultRole: 'director' }, { db, sealer });
    const b = await modelApi('POST', `/api/providers/${providerB.id}/models/sync`, { defaultRole: 'director' }, { db, sealer });
    assert.notEqual(a.body.created[0].modelId, b.body.created[0].modelId, '不同供应商同名模型必须是独立身份');
  });
});

test('能力探测：text/tools/structured/vision 四态与协议区分', async () => {
  const db = memoryDb();
  await withStub({}, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '能力' });
    const model = await createModel(db, provider.id, 'director', { modelName: 'stub-a' });
    const result = await modelApi('POST', `/api/models/${model.id}/test`, { capabilities: ['text', 'tools', 'toolResult', 'structuredOutput', 'imageInput'] }, { db, sealer });
    const items = Object.fromEntries(result.body.probe.items.map(item => [item.id, item]));
    assert.equal(items.text.status, 'supported');
    assert.equal(items.tools.status, 'supported');
    assert.equal(items.toolResult.status, 'supported');
    assert.equal(items.structuredOutput.status, 'supported');
    assert.equal(result.body.probe.protocols.structuredOutput.protocol, 'json_schema');
    assert.equal(items.imageInput.status, 'unsupported', '接口拒绝图片是确定性不支持');
    assert.equal(result.body.probe.capabilityMatrix, undefined);
    assert.equal(result.body.capabilityMatrix.items.find(row => row.id === 'imageInput').status, 'unsupported');
    assert.equal(result.body.model.probe.ok, true);
  });

  await withStub({ structured: false }, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '无结构化' });
    const model = await createModel(db, provider.id, 'reviewer', { modelName: 'stub-a' });
    const result = await modelApi('POST', `/api/models/${model.id}/test`, { capabilities: ['structuredOutput'] }, { db, sealer });
    const items = Object.fromEntries(result.body.probe.items.map(item => [item.id, item]));
    assert.equal(items.structuredOutput.status, 'unsupported');
    assert.equal(items.jsonPrompt.status, 'unsupported');
    assert.equal(result.body.probe.protocols.structuredOutput.native, false);
  });

  await withStub({ vision: true }, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '视觉' });
    const model = await createModel(db, provider.id, 'video_reviewer', { modelName: 'stub-a' });
    const result = await modelApi('POST', `/api/models/${model.id}/test`, { capabilities: ['imageInput'] }, { db, sealer });
    const item = result.body.probe.items.find(entry => entry.id === 'imageInput');
    assert.equal(item.status, 'supported');
    assert.match(item.detail, /红色图→红/);
  });

  await withStub({ vision: false }, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '文本' });
    const model = await createModel(db, provider.id, 'video_reviewer', { modelName: 'stub-a' });
    const result = await modelApi('POST', `/api/models/${model.id}/test`, { capabilities: ['imageInput'] }, { db, sealer });
    assert.equal(result.body.probe.items.find(entry => entry.id === 'imageInput').status, 'unsupported');
  });
});

test('角色绑定：三个角色独立、能力不足拒绝、无绑定明确报错、停用供应商状态正确', async () => {
  const db = memoryDb();
  await withStub({}, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '绑定' });
    const provider2 = await createProvider(db, baseUrl, { name: '绑定二' });
    const director = await createModel(db, provider.id, 'director', { modelName: 'stub-a' });
    const reviewer = await createModel(db, provider2.id, 'reviewer', { modelName: 'stub-b' });
    const writer = await createModel(db, provider2.id, 'script_writer', { modelName: 'stub-a' });
    for (const model of [director, reviewer, writer]) {
      await modelApi('POST', `/api/models/${model.id}/test`, { scope: 'full' }, { db, sealer });
    }
    await modelApi('PUT', '/api/agent-bindings/director', { modelId: director.id }, { db, sealer });
    await modelApi('PUT', '/api/agent-bindings/reviewer', { modelId: reviewer.id }, { db, sealer });
    await modelApi('PUT', '/api/agent-bindings/script_writer', { modelId: writer.id }, { db, sealer });
    const bindings = (await modelApi('GET', '/api/agent-bindings', undefined, { db, sealer })).body;
    assert.equal(bindings.director.modelId, director.id);
    assert.equal(bindings.reviewer.modelId, reviewer.id);
    assert.equal(bindings.script_writer.modelId, writer.id);
    assert.equal(bindings.script_writer.status, 'configured_not_wired');
    assert.equal(bindings.director.status, 'ready');

    // Sprint 4.3：模型不属于角色。同一个模型可以同时被导演与复核引用，模型池不重复建记录。
    const shared = await modelApi('PUT', '/api/agent-bindings/director', { modelId: reviewer.id }, { db, sealer });
    assert.equal(shared.body.modelId, reviewer.id);
    assert.equal(shared.body.saved, true);
    const reviewerBound = (await modelApi('GET', '/api/agent-bindings/reviewer', undefined, { db, sealer })).body;
    assert.equal(reviewerBound.modelId, reviewer.id, '同一模型可被多个角色同时引用');
    assert.equal((await modelApi('GET', '/api/models', undefined, { db, sealer })).body.filter(item => item.id === reviewer.id).length, 1, '模型池里只有一个模型记录');
    await modelApi('PUT', '/api/agent-bindings/director', { modelId: director.id }, { db, sealer });
    await modelApi('PUT', `/api/models/${writer.id}`, { enabled: false }, { db, sealer });
    const afterDisable = (await modelApi('GET', '/api/agent-bindings/script_writer', undefined, { db, sealer })).body;
    assert.equal(afterDisable.status, 'disabled');

    const directorConfig = resolveAgentConfig(db, sealer, 'director');
    const reviewerConfig = resolveAgentConfig(db, sealer, 'reviewer');
    assert.notEqual(directorConfig.modelId, reviewerConfig.modelId);
    assert.equal(directorConfig.model, 'stub-a');
    assert.equal(reviewerConfig.model, 'stub-b');
    assert.equal(directorConfig.paramsApplied.includes('temperature'), true);

    await modelApi('PUT', `/api/providers/${provider.id}`, { enabled: false }, { db, sealer });
    const disabled = (await modelApi('GET', '/api/agent-bindings/director', undefined, { db, sealer })).body;
    assert.equal(disabled.status, 'disabled');
    assert.match(disabled.reasons.join('；'), /供应商/);
  });
});

test('无绑定/覆盖不存在时明确报错，不从其他角色静默回退', async () => {
  const db = memoryDb();
  await assert.rejects(async () => resolveAgentConfig(db, sealer, 'reviewer'), error => {
    assert.equal(error.code, 'MODEL_BINDING_MISSING');
    assert.match(error.message, /没有绑定模型/);
    return true;
  });
  await withStub({}, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '覆盖' });
    const director = await createModel(db, provider.id, 'director', { modelName: 'stub-a' });
    await modelApi('POST', `/api/models/${director.id}/test`, { scope: 'full' }, { db, sealer });
    await modelApi('PUT', '/api/agent-bindings/director', { modelId: director.id }, { db, sealer });
    await assert.rejects(async () => resolveAgentConfig(db, sealer, 'director', '00000000-0000-0000-0000-000000000000'), /不存在/);
  });
});

test('推理参数：只发送白名单；reasoningEffort 未声明不发送；快照不含密钥', async () => {
  const db = memoryDb();
  await withStub({}, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '参数' });
    const model = await createModel(db, provider.id, 'reviewer', { modelName: 'stub-b', params: { temperature: 0.2, topP: 0.8, maxTokens: 321, timeoutMs: 4000, reasoningEffort: 'high' } });
    await modelApi('POST', `/api/models/${model.id}/test`, { scope: 'full' }, { db, sealer });
    await modelApi('PUT', '/api/agent-bindings/reviewer', { modelId: model.id, params: { temperature: 0.1 }, budget: { maxCalls: 3, maxTokens: 1000 } }, { db, sealer });
    const config = resolveAgentConfig(db, sealer, 'reviewer');
    assert.equal(config.body.temperature, 0.1);
    assert.equal(config.body.top_p, 0.8);
    assert.equal(config.body.max_tokens, 321);
    assert.equal(config.body.reasoning_effort, undefined, '未声明支持时不发送');
    assert.equal(config.paramsSkipped.some(item => item.key === 'reasoningEffort'), true);
    assert.equal(config.budget.maxCalls, 3);
    const snapshot = freezeModelSnapshot(config);
    assert.equal(snapshot.agentRole, 'reviewer');
    assert.equal(snapshot.providerId, provider.id);
    assert.equal(snapshot.modelId, model.id);
    assert.equal(snapshot.providerModelName, 'stub-b');
    assert.equal(snapshot.configVersion, 1);
    assert.ok(snapshot.createdAt === undefined);
    assert.equal(JSON.stringify(snapshot).includes('sealed:'), false);
    assert.equal(JSON.stringify(snapshot).includes('sk-'), false);

    await modelApi('PUT', `/api/models/${model.id}`, { paramSupport: { reasoningEffort: true } }, { db, sealer });
    // 探测失效后绑定不能继续用于执行；这里只验证参数映射本身。
    const modelRecord = JSON.parse(db.prepare('SELECT record FROM models WHERE id=?').get(model.id).record);
    const { requestBodyFor } = await import('./modelCapability.mjs');
    const mapped = requestBodyFor(modelRecord, { reasoningEffort: 'high' });
    assert.equal(mapped.body.reasoning_effort, 'high');
  });
});

test('绑定校验：未验证可保存为待验证；模型不存在、停用模型仍明确拒绝', async () => {
  const db = memoryDb();
  await withStub({}, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '校验' });
    const weak = await createModel(db, provider.id, 'director', { modelName: 'stub-weak', capabilities: { text: true } });
    await modelApi('POST', `/api/models/${weak.id}/test`, { capabilities: ['text'] }, { db, sealer });
    // Sprint 4.3：不要求先跑通探测才能保存；未验证的配置保存为「待验证」，不伪装成可用。
    const pending = await modelApi('PUT', '/api/agent-bindings/director', { modelId: weak.id }, { db, sealer });
    assert.equal(pending.body.saved, true);
    assert.equal(pending.body.status, 'pending_verification');
    assert.equal(pending.body.ready, false);
    await assert.rejects(async () => resolveAgentConfig(db, sealer, 'director'), /缺少实测能力/);
    await assert.rejects(() => modelApi('PUT', '/api/agent-bindings/director', { modelId: '00000000-0000-0000-0000-000000000000' }, { db, sealer }), /不存在/);
    const disabled = await createModel(db, provider.id, 'reviewer', { modelName: 'stub-disabled', enabled: false });
    await assert.rejects(() => modelApi('PUT', '/api/agent-bindings/reviewer', { modelId: disabled.id }, { db, sealer }), /停用/);
    const matrix = (await modelApi('GET', `/api/models/${weak.id}`, undefined, { db, sealer })).body.capabilityMatrix;
    assert.equal(matrix.readyForRole, false);
    assert.equal(matrix.gaps.some(row => row.id === 'tools'), true);
    assert.equal(matrix.gaps.some(row => row.id === 'toolResult'), true);
  });
});

test('旧配置识别与幂等迁移：不删 settings、不覆盖已有绑定、重复执行不重复建', async () => {
  const db = memoryDb();
  db.prepare('INSERT INTO settings VALUES (?,?)').run('director', JSON.stringify({ url: 'http://127.0.0.1:18080/v1', model: 'legacy-director', key: 'sealed:old' }));
  db.prepare('INSERT INTO settings VALUES (?,?)').run('reviewer', JSON.stringify({ url: '', model: '', key: '' }));
  db.prepare('INSERT INTO jobs VALUES (?,?)').run('job-1', JSON.stringify({
    id: 'job-1', status: 'succeeded', created: '2026-12-08T00:00:00Z', input: { mode: 'production' },
    config: { director: { modelId: 'm-old', model: 'old-model' }, reviewer: {} },
  }));
  const report = modelMigrationApi('GET', '/api/model-migration/report', undefined, { db, sealer }).body;
  assert.equal(report.legacySources.length, 1);
  assert.equal(report.legacySources[0].modelName, 'legacy-director');
  assert.equal(report.legacySettingsStillPresent, true);
  assert.equal(report.jobsWithoutSnapshot.length, 1);
  assert.equal(report.rolesWithoutBinding.length, AGENT_COUNT);

  const dry = modelMigrationApi('POST', '/api/model-migration/apply', { dryRun: true }, { db, sealer }).body;
  assert.equal(dry.applied, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM providers').get().n, 0, '演练不写库');

  const applied = modelMigrationApi('POST', '/api/model-migration/apply', { dryRun: false, apply: true, applyBindings: true }, { db, sealer }).body;
  assert.equal(applied.applied, true);
  assert.equal(applied.createdProviders.length, 1);
  assert.equal(applied.createdModels.length, 1);
  assert.equal(applied.bindingsCreated.length, 1);
  assert.ok(db.prepare('SELECT value FROM settings WHERE id=?').get('director'), 'settings 必须保留');

  const again = modelMigrationApi('POST', '/api/model-migration/apply', { dryRun: false, apply: true, applyBindings: true }, { db, sealer }).body;
  assert.equal(again.createdProviders.length, 0);
  assert.equal(again.createdModels.length, 0);
  assert.equal(again.bindingsCreated.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM providers').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM models').get().n, 1);
});

test('探测失效：模型名变化后旧结论不可用于绑定', async () => {
  const db = memoryDb();
  await withStub({}, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '失效' });
    const model = await createModel(db, provider.id, 'director', { modelName: 'stub-a' });
    await modelApi('POST', `/api/models/${model.id}/test`, { scope: 'full' }, { db, sealer });
    await modelApi('PUT', `/api/models/${model.id}`, { modelName: 'stub-a-v2' }, { db, sealer });
    const record = JSON.parse(db.prepare('SELECT record FROM models WHERE id=?').get(model.id).record);
    const state = probeState(record, JSON.parse(db.prepare('SELECT record FROM providers WHERE id=?').get(provider.id).record));
    assert.equal(state.state, 'stale');
    // 探测失效可以保存为待验证，但执行门禁不变：旧结论不能用于真实任务。
    const saved = await modelApi('PUT', '/api/agent-bindings/director', { modelId: model.id }, { db, sealer });
    assert.equal(saved.body.pendingVerification, true);
    await assert.rejects(async () => resolveAgentConfig(db, sealer, 'director'), /能力探测|缺少实测能力/);
  });
});

const AGENT_COUNT = 7;

test('用量口径：未知 token 不计 0，已知部分单独给出', async () => {
  const db = memoryDb();
  const insert = (id, row) => db.prepare('INSERT INTO usage_log (id, record) VALUES (?,?)').run(id, JSON.stringify(row));
  insert('u1', { jobId: 'j1', stage: 'direct', calls: 2, modelCalls: 2, totalTokens: 100, tokensComplete: true, usageSource: 'provider', costStatus: 'free' });
  insert('u2', { jobId: 'j1', stage: 'review', calls: 1, modelCalls: 1, totalTokens: null, tokensComplete: false, usageSource: 'unknown', costStatus: 'free' });
  const all = (await modelApi('GET', '/api/usage', undefined, { db, sealer })).body.aggregate;
  assert.equal(all.calls, 3);
  assert.equal(all.totalTokens, 100, '未知行不得把总量拉成 0');
  assert.equal(all.unknownTokenRows, 1);
  assert.equal(all.tokensStatus, 'partial');

  const onlyUnknownDb = memoryDb();
  onlyUnknownDb.prepare('INSERT INTO usage_log (id, record) VALUES (?,?)').run('u3', JSON.stringify({ calls: 1, modelCalls: 1, totalTokens: 0, usageSource: 'unknown' }));
  const unknown = (await modelApi('GET', '/api/usage', undefined, { db: onlyUnknownDb, sealer })).body.aggregate;
  assert.equal(unknown.totalTokens, null, '全部未知时不得声称 0 token');
  assert.equal(unknown.tokensStatus, 'partial');
});


test('Sprint 4.3 任务级覆盖：临时模型与推理强度只影响本次解析，不写回绑定；快照记录档位', async () => {
  const db = memoryDb();
  await withStub({}, async ({ baseUrl }) => {
    const provider = await createProvider(db, baseUrl, { name: '任务覆盖' });
    const a = await createModel(db, provider.id, 'director', { modelName: 'stub-a', paramSupport: { reasoningEffort: true } });
    const b = await createModel(db, provider.id, 'director', { modelName: 'stub-b', paramSupport: { reasoningEffort: true } });
    for (const model of [a, b]) await modelApi('POST', `/api/models/${model.id}/test`, { scope: 'full' }, { db, sealer });
    await modelApi('PUT', '/api/agent-bindings/director', { modelId: a.id, params: { effort: 'low' } }, { db, sealer });

    const base = resolveAgentConfig(db, sealer, 'director');
    assert.equal(base.modelId, a.id);
    assert.equal(base.effectiveEffort, 'low');

    const overridden = resolveAgentConfig(db, sealer, 'director', { modelId: b.id, reasoningEffort: 'high' });
    assert.equal(overridden.modelId, b.id);
    assert.equal(overridden.effectiveEffort, 'high');
    assert.equal(overridden.effortApplied, true);

    const binding = (await modelApi('GET', '/api/agent-bindings/director', undefined, { db, sealer })).body;
    assert.equal(binding.modelId, a.id, '任务级覆盖不能改角色默认绑定');
    assert.equal(binding.effectiveEffort, 'low');

    const snapshot = freezeModelSnapshot(overridden);
    assert.equal(snapshot.reasoningEffort, 'high');
    assert.equal(snapshot.effortSource, 'task-override');
    assert.equal(snapshot.modelId, b.id);

    await assert.rejects(async () => resolveAgentConfig(db, sealer, 'director', { modelId: b.id, reasoningEffort: 'ultra' }), /不支持推理强度/);

    const preview = await modelApi('GET', `/api/model-config/preview?agentKey=director&modelId=${b.id}&reasoningEffort=high`, undefined, { db, sealer });
    assert.equal(preview.body.ok, true);
    assert.equal(preview.body.effort, 'high');
    assert.equal(preview.body.modelId, b.id);
    assert.equal(preview.body.source, 'task-override');
    assert.equal(preview.body.configSnapshotId, snapshot.hash, '预览与执行必须使用同一份配置哈希');
  });
});
