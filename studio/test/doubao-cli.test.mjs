// 豆包 CLI 适配器与宿主桥接单测（无网络、无真实模型调用、不消耗积分）。
// 覆盖：目录归一化与未知字段、固定 argv、桥接鉴权/工具拒绝/台账、适配器参数透传、
// 结构化输出校验、下架模型明确失败、模型目录差异与“不删除记录”策略、第二模型路由。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startDoubaoBridge, buildRunArgs } from '../doubao/bridge.mjs';
import { normalizeCatalog, diffCatalog, sanitizeCatalogSample, catalogFingerprint } from '../doubao/catalog.mjs';
import { createDoubaoCliAdapter } from '../execution/adapters/doubaoCli.mjs';
import { openDatabase, createSealer, putRecord } from '../db.mjs';
import { modelApi } from '../models.mjs';

const STUB_SOURCE = `
const args = process.argv.slice(2);
const get = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const prompt = get('-p');
const model = get('--model');
if (process.env.STUB_LOG) {
  require('node:fs').appendFileSync(process.env.STUB_LOG, JSON.stringify({ model, effort: get('--effort'), permission: get('--permission-mode'), promptChars: (prompt || '').length }) + '\\n');
}
if (model === 'model-boom') {
  process.stderr.write('invalid_arguments: 模型已下线\\n');
  process.exit(4);
}
if (prompt && prompt.includes('要求严格 JSON')) {
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, subtype: 'success', session_id: 'session-1', tool_calls: [], result: { type: 'text', content: '{"verdict":"pass","score":90,"reasons":["ok"]}' } }) + '\\n');
} else if (prompt && prompt.includes('要求非 JSON')) {
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, subtype: 'success', session_id: 'session-2', tool_calls: [], result: { type: 'text', content: '这不是 JSON' } }) + '\\n');
} else if (prompt && prompt.includes('睡一会')) {
  setTimeout(() => { process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: { content: 'late' } }) + '\\n'); }, 5000);
} else {
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, subtype: 'success', session_id: 'session-x', tool_calls: [], result: { type: 'text', content: '收到\\n' } }) + '\\n');
}
`;

function stubCli(root) {
  const script = join(root, 'stub-doubao.cjs');
  writeFileSync(script, STUB_SOURCE, 'utf8');
  return { found: true, kind: 'test-double', exe: process.execPath, prefixArgs: [script], shimPath: null, appRoot: null };
}

async function startBridge(stub, options = {}) {
  const runtime = mkdtempSync(join(tmpdir(), 'doubao-bridge-'));
  const instance = await startDoubaoBridge({
    runtimeDir: runtime,
    port: 0,
    maxConcurrency: 1,
    cliOverride: stub,
    logger: { log() {}, warn() {}, error() {} },
    ...options,
  });
  return { instance, runtime, base: `http://127.0.0.1:${instance.port}`, token: instance.token };
}

async function call(base, token, path, { method = 'GET', body = null } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'x-doubao-key': token, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

function catalogPayload() {
  return {
    type: 'result',
    subtype: 'success',
    result: {
      models: [
        { id: 'seed-lite-7b', name: '豆包 2.1 Lite', is_default: false, efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
        { id: 'person-glm-5-4', name: 'GLM 5.4', is_default: true, efforts: ['low', 'high', 'max'], default_effort: 'high' },
      ],
    },
  };
}

test('目录归一化：未知字段保持 null，ID 稳定且带供应商前缀', () => {
  const catalog = normalizeCatalog([
    { id: 'seed-lite-7b', name: '豆包 2.1 Lite', efforts: ['low', 'medium', 'high', 'bogus'], default_effort: 'medium', is_default: false },
    { id: 'seed-lite-7b', name: '重复条目' },
    { name: '缺 ID' },
  ], { cliVersion: '2.39.2' });
  assert.equal(catalog.count, 2);
  assert.deepEqual(catalog.duplicates, ['doubao-cli:seed-lite-7b']);
  assert.equal(catalog.rejected.length, 1);
  const model = catalog.models[0];
  assert.equal(model.id, 'doubao-cli:seed-lite-7b');
  assert.equal(model.multiplier, null);
  assert.equal(model.multiplierUnit, null);
  assert.equal(model.contextWindowTokens, null);
  assert.equal(model.capabilities.imageInput, null);
  assert.equal(model.unknownFields.multiplier, 'not_exposed_by_cli');
  // CLI 未声明的强度必须被剔除，不能照抄
  assert.deepEqual(model.efforts, ['low', 'medium', 'high']);
  assert.equal(catalog.multiplierAvailable, false);
  const sample = sanitizeCatalogSample(catalog);
  assert.equal(sample.models[0].id, 'seed-lite-7b');
  assert.equal(sample.models[0].multiplier, undefined);
});

test('目录差异与指纹：改名算变更，指纹随强度变化', () => {
  const first = normalizeCatalog([{ id: 'a', name: 'A', efforts: ['low'] }]);
  const second = normalizeCatalog([{ id: 'a', name: 'A 改名', efforts: ['low', 'high'] }, { id: 'b', name: 'B' }]);
  const diff = diffCatalog(first.models, second);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.changed.length, 1);
  assert.notEqual(catalogFingerprint(first), catalogFingerprint(second));
});

test('固定 argv：提示词是单个参数，非法强度/权限被拒绝', () => {
  const args = buildRunArgs({ prompt: 'a; rm -rf / && echo 不要执行', modelId: 'seed-lite-7b', effort: 'high', permissionMode: 'ask_risky', workdir: 'C:\\tmp\\run' });
  assert.equal(args[0], '-p');
  assert.equal(args[1], 'a; rm -rf / && echo 不要执行');
  assert.deepEqual(args.slice(2), ['--model', 'seed-lite-7b', '--effort', 'high', '--permission-mode', 'ask_risky', '--output-format', 'json', '-C', 'C:\\tmp\\run']);
  assert.throws(() => buildRunArgs({ prompt: 'x', effort: 'ultra' }), /不支持的推理强度/);
  assert.throws(() => buildRunArgs({ prompt: 'x', permissionMode: 'yolo' }), /不支持的权限模式/);
});

test('桥接：鉴权、模型执行、台账、工具拒绝', async () => {
  const runtime = mkdtempSync(join(tmpdir(), 'doubao-bridge-'));
  const logFile = join(runtime, 'stub.log');
  process.env.STUB_LOG = logFile;
  const { instance, base, token } = await startBridge(stubCli(runtime), { port: 0, runtimeDir: runtime });
  try {
    const unauthorized = await fetch(`${base}/v1/status`);
    assert.equal(unauthorized.status, 401);

    const health = await call(base, token, '/health');
    assert.equal(health.body.ok, true);

    const run = await call(base, token, '/v1/run', { method: 'POST', body: { prompt: '只回复收到', modelId: 'seed-lite-7b', effort: 'low', requestedBy: 'test' } });
    assert.equal(run.body.ok, true);
    assert.equal(run.body.run.status, 'ok');
    assert.equal(run.body.run.requestedModel, 'seed-lite-7b');
    assert.equal(run.body.run.confirmedModel, null);
    assert.equal(run.body.usage, null);

    const logged = readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).slice(-1)[0];
    assert.equal(logged.model, 'seed-lite-7b');
    assert.equal(logged.effort, 'low');
    assert.equal(logged.permission, 'ask_risky');

    const withTools = await call(base, token, '/v1/chat/completions', {
      method: 'POST',
      body: { model: 'seed-lite-7b', messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'x' } }] },
    });
    assert.equal(withTools.status, 400);
    assert.equal(withTools.body.error.code, 'DOUBAO_CLI_TOOLS_UNSUPPORTED');

    const chat = await call(base, token, '/v1/chat/completions', {
      method: 'POST',
      body: { model: 'GLM 5.4', messages: [{ role: 'system', content: '约束' }, { role: 'user', content: '你好' }], reasoning_effort: 'high' },
    });
    assert.equal(chat.status, 200);
    assert.equal(chat.body.choices[0].message.content.startsWith('收到'), true);
    assert.equal(chat.body.usage, undefined);
    assert.equal(chat.body.doubao.confirmedModel, null);

    const ledger = readFileSync(join(runtime, 'doubao-runs.jsonl'), 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.ok(ledger.length >= 2);
  } finally {
    await instance.close();
    delete process.env.STUB_LOG;
  }
});

test('适配器：参数透传、usage 保持未知、工具与非法 JSON 明确失败', async () => {
  const runtime = mkdtempSync(join(tmpdir(), 'doubao-adapt-'));
  const { instance, base, token } = await startBridge(stubCli(runtime));
  const runner = async payload => {
    const response = await call(base, token, '/v1/run', { method: 'POST', body: { ...payload, prompt: payload.prompt } });
    return response.body;
  };
  const adapter = createDoubaoCliAdapter({ runner });
  process.env.DOUBAO_BRIDGE_URL = base;
  process.env.DOUBAO_BRIDGE_TOKEN = token;
  try {
    const ok = await adapter.execute({
      model: { providerId: 'p', modelId: 'm1', modelName: 'seed-lite-7b', params: { reasoningEffort: 'low' } },
      input: { messages: [{ role: 'user', content: '只回复收到' }] },
      context: { stage: 'review', agentRole: 'reviewer' },
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.usage, null);
    assert.equal(ok.meta.requestedModel, 'seed-lite-7b');
    assert.equal(ok.meta.requestedEffort, 'low');
    assert.equal(ok.meta.confirmedModel, null);

    const withTools = await adapter.execute({
      model: { providerId: 'p', modelId: 'm1', modelName: 'seed-lite-7b' },
      input: { messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function' }] },
    });
    assert.equal(withTools.ok, false);
    assert.equal(withTools.error.code, 'DOUBAO_CLI_TOOLS_UNSUPPORTED');

    const badJson = await adapter.execute({
      model: { providerId: 'p', modelId: 'm1', modelName: 'seed-lite-7b' },
      input: { messages: [{ role: 'user', content: '要求非 JSON 的提示词' }], responseFormat: { type: 'json_object' } },
    });
    assert.equal(badJson.ok, false);
    assert.equal(badJson.error.code, 'MODEL_RESPONSE_INVALID');

    const image = await adapter.execute({
      model: { providerId: 'p', modelId: 'm1', modelName: 'seed-lite-7b' },
      input: { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }] },
    });
    assert.equal(image.ok, false);
    assert.equal(image.error.code, 'CLI_UNSUPPORTED_INPUT');

    const badModel = await adapter.execute({
      model: { providerId: 'p', modelId: 'm2', modelName: 'model-boom' },
      input: { messages: [{ role: 'user', content: 'x' }] },
    });
    assert.equal(badModel.ok, false);
    assert.equal(badModel.error.code, 'CLI_INVALID_ARGUMENTS');
  } finally {
    process.env.DOUBAO_BRIDGE_URL = base;
    delete process.env.DOUBAO_BRIDGE_TOKEN;
    await instance.close();
  }
});

test('模型管理：连接/同步/探测/绑定，第二模型独立路由，下架只标记不删除', async () => {
  const runtime = mkdtempSync(join(tmpdir(), 'doubao-api-'));
  const db = openDatabase(runtime);
  const sealer = createSealer(Buffer.from('11'.repeat(32), 'hex'));
  const deps = { db, sealer };
  const bridgeToken = 'test-bridge-token-0001';

  let catalogMode = 'both';
  // 受控桥接：只为 studio 侧提供目录/执行，不启动真实 CLI、不消耗积分。
  const stub = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const send = (status, payload) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(payload)); };
    if (request.url === '/health') return send(200, { ok: true, service: 'doubao-cli-bridge', cliFound: true });
    if (request.url.startsWith('/v1/status')) return send(200, { schema: 'studio.doubao.bridge/1', cli: { found: true, version: '2.39.2', exe: 'stub' }, auth: { loggedIn: true, accountHint: '…1234', checkedAt: new Date().toISOString() }, catalog: { count: 2 }, queue: { running: 0, waiting: 0 }, capabilities: {} });
    if (request.url.startsWith('/v1/catalog')) return send(200, normalizeCatalog(catalogMode === 'both' ? catalogPayload().result.models : [catalogPayload().result.models[0]], { cliVersion: '2.39.2' }));
    if (request.url.startsWith('/v1/models')) return send(200, { object: 'list', data: [{ id: '豆包 2.1 Lite' }] });
    if (request.url === '/v1/chat/completions') {
      if (body.tools) return send(400, { error: { code: 'DOUBAO_CLI_TOOLS_UNSUPPORTED', message: '不支持工具' } });
      return send(200, { id: 'stub', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '{"ok":true}' }, finish_reason: 'stop' }] });
    }
    return send(404, { error: { code: 'NOPE', message: 'no route' } });
  });
  await new Promise(resolve => stub.listen(0, '127.0.0.1', resolve));
  const stubBase = `http://127.0.0.1:${stub.address().port}`;
  process.env.DOUBAO_BRIDGE_URL = stubBase;
  process.env.DOUBAO_BRIDGE_TOKEN = bridgeToken;

  try {
    const created = await modelApi('POST', '/api/providers', { protocol: 'doubao-cli', defaultRole: 'reviewer' }, deps);
    assert.equal(created.status, 201);
    assert.equal(created.body.catalogSync.count, 2);
    assert.equal(created.body.apiKeySealed, undefined);
    const providerId = created.body.id;

    const models = await modelApi('GET', '/api/models', null, deps);
    const doubaoModels = models.body.filter(model => model.doubao);
    assert.equal(doubaoModels.length, 2);
    const lite = doubaoModels.find(model => model.doubao.cliModelId === 'seed-lite-7b');
    const glm = doubaoModels.find(model => model.doubao.cliModelId === 'person-glm-5-4');
    assert.equal(lite.doubao.multiplier, null);
    assert.equal(lite.available, true);

    const probe = await modelApi('POST', `/api/models/${lite.id}/test`, { scope: 'role' }, deps);
    assert.equal(probe.body.probe.ok, true);
    assert.equal(probe.body.capabilityMatrix.readyForRole, true);

    const bound = await modelApi('PUT', '/api/agent-bindings/reviewer', { modelId: lite.id }, deps);
    assert.equal(bound.body.status, 'ready');

    // 第二个模型独立路由：改角色后重新探测，再绑定到编剧角色，两者互不影响
    await modelApi('PUT', `/api/models/${glm.id}`, { role: 'script_writer' }, deps);
    const probeGlm = await modelApi('POST', `/api/models/${glm.id}/test`, { scope: 'role' }, deps);
    assert.equal(probeGlm.body.probe.ok, true);
    const boundGlm = await modelApi('PUT', '/api/agent-bindings/script_writer', { modelId: glm.id }, deps);
    assert.equal(boundGlm.body.modelId, glm.id);
    const reviewerBinding = await modelApi('GET', '/api/agent-bindings', null, deps);
    assert.equal(reviewerBinding.body.reviewer.modelId, lite.id);
    assert.equal(reviewerBinding.body.script_writer.modelId, glm.id);

    // 目录只返回一个模型：另一个被标记下架，记录与绑定都保留
    catalogMode = 'one';
    const refreshed = await modelApi('POST', '/api/doubao-cli/refresh', {}, deps);
    assert.equal(refreshed.body.unavailable.length, 1);
    const after = await modelApi('GET', `/api/models/${glm.id}`, null, deps);
    assert.equal(after.body.available, false);
    const bindings = await modelApi('GET', '/api/agent-bindings', null, deps);
    assert.equal(bindings.body.script_writer.modelId, glm.id);
    assert.ok(bindings.body.script_writer.reasons.join(' ').includes('下架'));

    // 手工改 Base URL / 清密钥被拒绝
    await assert.rejects(() => modelApi('PUT', `/api/providers/${providerId}`, { baseUrl: 'http://evil/v1' }, deps), /宿主桥接决定/);
    await assert.rejects(() => modelApi('PUT', `/api/providers/${providerId}`, { clearKey: true }, deps), /自动维护/);
  } finally {
    delete process.env.DOUBAO_BRIDGE_URL;
    delete process.env.DOUBAO_BRIDGE_TOKEN;
    await new Promise(resolve => stub.close(resolve));
  }
});
