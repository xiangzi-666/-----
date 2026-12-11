// 统一 AI 执行适配层单测（无外部网络）。
// 覆盖：适配器注册表状态、动态配置字段、模型请求参数真实透传、遥测一条请求一行、
// 能力不足前置拒绝、智能体任务契约校验、未安装适配器明确报错。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createExecutionLayer, PROTOCOL_ADAPTERS } from '../execution/index.mjs';
import { createAdapterRegistry, defineAdapter } from '../execution/registry.mjs';
import { validateAgentTask, AGENT_TASK_CONTRACT } from '../execution/adapters/agentCli.mjs';
import { openDatabase } from '../db.mjs';
import { createObservability } from '../observability/index.mjs';

async function mock(handler) {
  const calls = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    calls.push({ payload, headers: request.headers, url: request.url });
    await handler(payload, response, request);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, calls, base: `http://127.0.0.1:${server.address().port}` };
}

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function runtime() {
  return mkdtempSync(join(tmpdir(), 'studio-exec-'));
}

test('注册表：可用适配器有实现，未实现的一律 not_installed / unavailable', () => {
  const execution = createExecutionLayer();
  const adapters = execution.adapters();
  const byId = Object.fromEntries(adapters.map(item => [item.id, item]));
  assert.equal(byId['openai-compatible'].status, 'available');
  assert.equal(byId['llama-cpp'].status, 'available');
  assert.equal(byId['custom-endpoint'].status, 'available');
  assert.equal(byId.codex.status, 'not_installed');
  assert.equal(byId.antigravity.status, 'not_installed');
  // Sprint-4：豆包 CLI 已接入（模型语义 + 智能体语义各一个适配器），不再是占位。
  assert.equal(byId['doubao-cli'].status, 'available');
  assert.equal(byId['doubao-cli'].implemented, true);
  assert.equal(byId['doubao-cli'].semantics, 'model');
  assert.equal(byId['doubao-cli-agent'].semantics, 'agent');
  assert.equal(byId['agent-cli'].status, 'unavailable');
  for (const id of ['codex', 'antigravity', 'agent-cli']) {
    assert.equal(byId[id].implemented, false, `${id} 本轮不得实现`);
    assert.equal(byId[id].semantics, 'agent');
    assert.ok(byId[id].configFields.some(field => field.key === 'timeoutMs'));
  }
  // 供应商协议到适配器的映射只有一张表。
  assert.equal(PROTOCOL_ADAPTERS['openai-compatible'], 'openai-compatible');
  assert.equal(PROTOCOL_ADAPTERS['llama-cpp'], 'llama-cpp');
  assert.equal(PROTOCOL_ADAPTERS['doubao-cli'], 'doubao-cli');
});

test('动态配置字段：按适配器返回不同字段，且不泄漏密钥默认值', () => {
  const execution = createExecutionLayer();
  const openai = execution.describeAdapter('openai-compatible');
  const llama = execution.describeAdapter('llama-cpp');
  const codex = execution.describeAdapter('codex');
  assert.deepEqual(openai.configFields.map(item => item.key), ['baseUrl', 'apiKey', 'modelName', 'timeoutMs', 'params']);
  assert.ok(llama.configFields.some(item => item.key === 'nCtx'));
  assert.ok(codex.configFields.some(item => item.key === 'authRef'));
  const keyField = openai.configFields.find(item => item.key === 'apiKey');
  assert.equal(keyField.type, 'password');
  assert.equal(keyField.secret, true);
  const llamaUrl = llama.configFields.find(item => item.key === 'baseUrl');
  assert.equal(llamaUrl.default, 'http://127.0.0.1:8080/v1');
  assert.equal(execution.describeAdapter('missing-adapter'), null);
});

test('扩展接口：新适配器只需注册一条 descriptor 即可被选中', () => {
  const registry = createAdapterRegistry([]);
  registry.register(defineAdapter({
    id: 'fake-agent', label: '测试智能体', semantics: 'agent', status: 'available', implemented: true,
    protocols: [], capabilities: ['taskRun'], configFields: [],
    execute: { kind: 'agent', run: async () => ({ ok: true }) },
  }));
  const resolved = registry.resolveFor({ adapterId: 'fake-agent', semantics: 'agent' });
  assert.equal(resolved.adapter.id, 'fake-agent');
  // 语义不匹配时不允许跨语义复用。
  assert.equal(registry.resolveFor({ adapterId: 'fake-agent', semantics: 'model' }).adapter, null);
});

test('模型请求：参数/响应格式/工具声明真实下发，遥测一条请求一行', async () => {
  const stub = await mock((payload, response) => json(response, 200, {
    model: 'stub-model',
    choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
  }));
  try {
    const dir = runtime();
    const db = openDatabase(dir);
    const telemetry = createObservability({ db, state: null, runtime: dir });
    const execution = createExecutionLayer({ telemetry });
    const job = {
      id: 'job-exec-1', execution: 'exec-1', batch: 1,
      input: { projectId: 'project-1', planVersionId: 'plan-1' },
      config: { director: { modelId: 'model-1', providerId: 'provider-1', model: 'stub-model' } },
    };
    const result = await execution.executeModel({
      adapterId: 'openai-compatible',
      model: { providerId: 'provider-1', modelId: 'model-1', modelName: 'stub-model', baseUrl: stub.base, key: 'sk-test' },
      messages: [{ role: 'user', content: 'hi' }],
      responseFormat: { type: 'json_object' },
      tools: [{ type: 'function', function: { name: 'ping', parameters: { type: 'object' } } }],
      context: { jobId: job.id, stage: 'direct', attempt: 2, timeoutMs: 5000, planId: 'plan-1', projectId: 'project-1' },
    }, { telemetry, job, stage: 'direct', attempt: 2, agentRole: 'director', config: job.config.director });

    assert.equal(result.ok, true);
    assert.equal(result.output.text, '{"ok":true}');
    assert.equal(result.usage.totalTokens, 13);
    assert.ok(result.meta.callId, '真实请求必须留下调用编号');
    const [call] = stub.calls;
    assert.equal(call.headers.authorization, 'Bearer sk-test');
    assert.equal(call.payload.model, 'stub-model');
    assert.deepEqual(call.payload.response_format, { type: 'json_object' });
    assert.equal(call.payload.tools[0].function.name, 'ping');
    const rows = telemetry.list({ jobId: job.id }).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'ok');
    assert.equal(rows[0].stage, 'direct');
    assert.equal(rows[0].attempt, 2);
    assert.equal(rows[0].totalTokens, 13);
  } finally {
    stub.server.close();
  }
});

test('模型请求：供应商不返回 usage 时记 unknown，不写 0', async () => {
  const stub = await mock((payload, response) => json(response, 200, {
    choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
  }));
  try {
    const dir = runtime();
    const db = openDatabase(dir);
    const telemetry = createObservability({ db, state: null, runtime: dir });
    const execution = createExecutionLayer({ telemetry });
    const job = {
      id: 'job-no-usage', execution: 'exec-2', batch: 1,
      input: { projectId: 'project-1', planVersionId: 'plan-1' },
      config: { reviewer: { modelId: 'm', providerId: 'p', model: 'no-usage' } },
    };
    const result = await execution.executeModel({
      model: { providerId: 'p', modelId: 'm', modelName: 'no-usage', baseUrl: stub.base },
      messages: [{ role: 'user', content: 'hi' }],
      context: { jobId: job.id, stage: 'review', attempt: 1 },
    }, { telemetry, job, stage: 'review', attempt: 1, agentRole: 'reviewer', config: job.config.reviewer });
    assert.equal(result.ok, true);
    assert.equal(result.usage.totalTokens, null);
    assert.equal(result.usage.usageSource, 'unknown');
    const [row] = telemetry.list({ jobId: 'job-no-usage' }).rows;
    assert.equal(row.totalTokens, null);
    assert.equal(row.usageSource, 'unknown');
  } finally {
    stub.server.close();
  }
});

test('能力不足：执行前拒绝，不发请求', async () => {
  const stub = await mock((payload, response) => json(response, 200, { choices: [{ message: { content: 'x' } }] }));
  try {
    const execution = createExecutionLayer();
    await assert.rejects(() => execution.executeModel({
      adapterId: 'openai-compatible',
      model: { modelName: 'no-tools', baseUrl: stub.base, capabilities: { tools: false } },
      messages: [{ role: 'user', content: 'hi' }],
    }, { requiredCapabilities: ['tools'] }), error => {
      assert.equal(error.code, 'EXECUTION_CAPABILITY_UNSUPPORTED');
      assert.deepEqual(error.missing, ['tools']);
      return true;
    });
    assert.equal(stub.calls.length, 0, '能力不足不得先把请求发给供应商');
  } finally {
    stub.server.close();
  }
});

test('未安装的智能体适配器：调用前明确报 ADAPTER_NOT_INSTALLED', async () => {
  const execution = createExecutionLayer();
  for (const id of ['codex', 'antigravity', 'doubao-cli']) {
    await assert.rejects(() => execution.executeAgentTask({ adapterId: id, agent: { instruction: 'x', workdir: runtime() } }), error => {
      assert.equal(error.code, 'ADAPTER_NOT_INSTALLED');
      return true;
    });
  }
  // 智能体型适配器不能执行模型请求：语义不符按不可用处理。
  await assert.rejects(() => execution.executeModel({ adapterId: 'codex', model: { modelName: 'x', baseUrl: 'http://127.0.0.1:1' }, messages: [] }), error => {
    assert.equal(error.code, 'ADAPTER_UNAVAILABLE');
    return true;
  });
});

test('智能体任务契约：工作目录越界、shell 元字符、缺超时一律拒绝', () => {
  const root = runtime();
  assert.equal(AGENT_TASK_CONTRACT.required.includes('timeoutMs'), true);
  assert.throws(() => validateAgentTask({ instruction: 'run', workdir: root, argv: ['codex', '--help'], timeoutMs: 0 }), /timeoutMs/);
  assert.throws(() => validateAgentTask({ instruction: 'run', workdir: 'C:\\Windows', argv: ['codex'], timeoutMs: 1000, allowedRoots: [root] }), /outside_allowed_roots/);
  assert.throws(() => validateAgentTask({ instruction: 'run', workdir: root, argv: ['sh', '-c', 'rm -rf /'], timeoutMs: 1000, allowedRoots: [root] }), /shell_metacharacter/);
  assert.throws(() => validateAgentTask({ instruction: 'run', workdir: root, argv: ['codex'], timeoutMs: 1000, authRef: 'sk-plain text', allowedRoots: [root] }), /must_be_reference_not_secret/);
  const ok = validateAgentTask({ instruction: 'run', workdir: join(root, 'sub'), argv: ['codex', 'exec'], timeoutMs: 2000, authRef: 'CODEX_TOKEN', allowedRoots: [root] });
  assert.equal(ok.ok, true);
  assert.equal(ok.timeoutMs, 2000);
});
