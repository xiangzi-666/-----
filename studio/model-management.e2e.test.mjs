import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const NODE = process.execPath;

async function freePort() {
  return new Promise(resolve => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function llmStub() {
  const state = { directorMode: 'ok', calls: [], n8n: [], expectedKey: 'sk-e2e-secret' };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/a/') && req.headers.authorization !== `Bearer ${state.expectedKey}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'invalid api key' }));
    }
    if (url.pathname === '/n8n') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      state.n8n.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    }
    if (url.pathname.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (url.pathname.startsWith('/a/')) {
        return res.end(JSON.stringify({ object: 'list', data: [{ id: 'writer-model', meta: { n_ctx: 8192 } }, { id: 'reviewer-model', meta: { n_ctx: 8192 } }] }));
      }
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'director-model', meta: { n_ctx: 8192 } }] }));
    }
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{}');
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const system = payload.messages?.[0]?.content ?? '';
    const last = payload.messages?.at(-1)?.content;
    const hasImage = Array.isArray(last) && last.some(part => part.type === 'image_url');
    const hasVideo = Array.isArray(last) && last.some(part => part.type === 'video_url');
    state.calls.push({ model: payload.model, system, payload, path: url.pathname, authorization: req.headers.authorization ?? null });
    if (hasImage || hasVideo) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'image/video input is not supported' }));
    }
    if (payload.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"可"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"用"}}]}\n\n');
      return res.end('data: [DONE]\n\n');
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (payload.tools) {
      return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'get_server_time', arguments: '{}' } }] }, finish_reason: 'stop' }] }));
    }
    if (Array.isArray(payload.messages) && payload.messages.some(message => message.role === 'tool')) {
      return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: '2026-12-08 12:00:00' }, finish_reason: 'stop' }], usage: { total_tokens: 7 } }));
    }
    if (payload.response_format) {
      return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: '{"ok":true,"n":3}' }, finish_reason: 'stop' }], usage: { total_tokens: 9 } }));
    }
    if (system.includes('导演')) {
      if (state.directorMode === 'invalid') {
        return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: '不是 JSON' }, finish_reason: 'stop' }] }));
      }
      const input = JSON.parse(last);
      return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: JSON.stringify(input.template) }, finish_reason: 'stop' }], usage: { total_tokens: 88 } }));
    }
    if (system.includes('独立检查')) {
      return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: '{"pass":true,"notes":"ok"}' }, finish_reason: 'stop' }], usage: { total_tokens: 12 } }));
    }
    return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: '可用' }, finish_reason: 'stop' }], usage: { total_tokens: 3 } }));
  });
  return { server, state };
}

async function waitFor(fn, timeout = 10000, interval = 100) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { return await fn(); } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, interval));
  }
  throw last ?? new Error('等待超时');
}

test('真实请求链路：两供应商三角色、请求体参数、任务快照、旧任务不漂移、最新重试留痕', { timeout: 120000 }, async () => {
  const stub = llmStub();
  await new Promise(resolve => stub.server.listen(0, '127.0.0.1', resolve));
  const stubPort = stub.server.address().port;
  const studioPort = await freePort();
  const runtime = await mkdtemp(join(tmpdir(), 't1-4-e2e-'));
  const child = spawn(NODE, ['server.mjs'], {
    // 用当前检出目录启动，避免测试锁死到某个历史工作树。
    cwd: import.meta.dirname,
    env: {
      ...process.env, PORT: String(studioPort), STUDIO_BIND: '127.0.0.1', STUDIO_RUNTIME: runtime,
      STUDIO_PROJECT: 'E:\\抖音流水线', STUDIO_N8N: `http://127.0.0.1:${stubPort}/n8n`,
      STUDIO_RENDER: '', STUDIO_ASSET: '', STUDIO_VIDEO: '', STUDIO_PORTRAIT: '', STUDIO_TTS: '',
      REVIEW_RUNNER_URL: '', REVIEW_RUNNER_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', data => { logs += data.toString(); });
  child.stderr.on('data', data => { logs += data.toString(); });

  const base = `http://127.0.0.1:${studioPort}`;
  const api = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'X-Studio-Request': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let payload;
    try { payload = JSON.parse(text); } catch { payload = text; }
    if (!response.ok) throw Object.assign(new Error(`${method} ${path} -> ${response.status} ${text}`), { status: response.status, body: payload });
    return payload;
  };
  const internal = async (stage, body, key) => {
    const response = await fetch(`${base}/internal/stages/${stage}`, {
      method: 'POST', headers: { 'x-studio-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw Object.assign(new Error(`stage ${stage} -> ${response.status} ${text}`), { status: response.status, body: text });
    return JSON.parse(text);
  };

  try {
    await waitFor(async () => {
      const models = await api('GET', '/api/models');
      return Array.isArray(models);
    }, 15000);
    const workerKey = (await readFile(join(runtime, 'worker.key'), 'utf8')).trim();

    // 执行适配器注册表：未实现的 CLI 适配器必须显式不可用，且不能登记成生产来源。
    const catalog = await api('GET', '/api/execution/adapters');
    const adapterById = Object.fromEntries(catalog.adapters.map(item => [item.id, item]));
    assert.equal(adapterById['openai-compatible'].status, 'available');
    assert.equal(adapterById['llama-cpp'].status, 'available');
    assert.equal(adapterById.codex.status, 'not_installed');
    assert.equal(adapterById['agent-cli'].status, 'unavailable');
    assert.ok(adapterById['llama-cpp'].configFields.some(field => field.key === 'nCtx'));
    assert.equal(adapterById['openai-compatible'].configFields.find(field => field.key === 'apiKey').default, null);
    await assert.rejects(() => api('POST', '/api/providers', {
      name: '未安装的 Codex', kind: 'language', protocol: 'openai-compatible', adapterId: 'codex',
      baseUrl: `http://127.0.0.1:${stubPort}/a/v1`,
    }), error => error.status === 409 && /不可用/.test(error.message));
    await assert.rejects(() => api('POST', '/api/providers', {
      name: '未知配置项', kind: 'language', protocol: 'llama-cpp', adapterId: 'llama-cpp',
      adapterConfig: { notAField: 1 }, baseUrl: `http://127.0.0.1:${stubPort}/a/v1`,
    }), error => error.status === 400);

    const providerA = await api('POST', '/api/providers', {
      name: 'A 编剧供应商', kind: 'language', protocol: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${stubPort}/a/v1`, billing: 'free', apiKey: 'sk-e2e-secret',
    });
    const providerB = await api('POST', '/api/providers', {
      name: 'B 导演供应商', kind: 'language', protocol: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${stubPort}/b/v1`, billing: 'free',
    });
    const syncA = await api('POST', `/api/providers/${providerA.id}/models/sync`, { defaultRole: 'script_writer' });
    const syncB = await api('POST', `/api/providers/${providerB.id}/models/sync`, { defaultRole: 'director' });
    assert.equal(syncA.created.length, 2);
    assert.equal(syncB.created.length, 1);

    const models = await api('GET', '/api/models');
    const writer = models.find(model => model.modelName === 'writer-model');
    const reviewer = models.find(model => model.modelName === 'reviewer-model');
    const director = models.find(model => model.modelName === 'director-model');
    await api('PUT', `/api/models/${reviewer.id}`, { role: 'reviewer', params: { temperature: 0.2, topP: 0.9, maxTokens: 1600, timeoutMs: 20000 } });
    await api('PUT', `/api/models/${director.id}`, {
      role: 'director', capabilities: { text: true, tools: true, toolResult: true },
      params: { temperature: 0.25, topP: 0.9, maxTokens: 4096, timeoutMs: 30000 },
    });
    for (const model of [writer, reviewer, director]) {
      const result = await api('POST', `/api/models/${model.id}/test`, { scope: 'full' });
      assert.equal(result.capabilityMatrix.readyForRole, true, `${model.modelName} 应能用于角色`);
    }
    await api('PUT', '/api/agent-bindings/script_writer', { modelId: writer.id });
    await api('PUT', '/api/agent-bindings/director', { modelId: director.id });
    await api('PUT', '/api/agent-bindings/reviewer', { modelId: reviewer.id });

    const readiness = await api('GET', '/api/model-readiness');
    assert.equal(readiness.roles.director.ready, true);
    assert.equal(readiness.roles.reviewer.ready, true);
    assert.equal(readiness.roles.script_writer.wired, false);

    // reviewer 未绑定时 production 任务必须明确 409，不能用旧 settings 静默兜底。
    await api('PUT', '/api/agent-bindings/reviewer', { modelId: null });
    await assert.rejects(() => api('POST', '/api/jobs', { brief: '没有复核绑定的任务', mode: 'production', assets: [] }), error => {
      assert.equal(error.status, 409);
      assert.match(String(error.body?.error ?? ''), /复核|绑定/);
      return true;
    });
    await api('PUT', '/api/agent-bindings/reviewer', { modelId: reviewer.id });

    const job = await api('POST', '/api/jobs', { brief: '一只像素猫在雨夜找到回家的路。', mode: 'production', assets: [] });
    assert.equal(stub.state.n8n.length, 1);
    assert.equal(stub.state.n8n[0].id, job.id);
    assert.equal(job.models.director.providerModelName, 'director-model');
    assert.equal(job.models.reviewer.providerModelName, 'reviewer-model');
    assert.equal(job.models.director.params.temperature, 0.25);
    assert.equal(job.models.reviewer.params.maxTokens, 1600);
    assert.ok(job.models.director.configSnapshotId);
    assert.notEqual(job.models.director.configSnapshotId, job.models.reviewer.configSnapshotId);
    assert.equal(JSON.stringify(job).includes('sealed:'), false);
    assert.equal(JSON.stringify(job).includes('apiKey'), false);

    const direct = await internal('direct', { id: job.id, dispatch: job.dispatch }, workerKey);
    assert.equal(direct.ok, true);
    const directorCall = stub.state.calls.find(call => call.system.includes('导演'));
    assert.ok(directorCall, '导演必须实际收到请求');
    assert.equal(directorCall.model, 'director-model');
    assert.equal(directorCall.path, '/b/v1/chat/completions');
    assert.equal(directorCall.payload.temperature, 0.25);
    assert.equal(directorCall.payload.top_p, 0.9);
    assert.equal(directorCall.payload.max_tokens, 4096);
    assert.equal(directorCall.payload.reasoning_effort, undefined);

    const review = await internal('review', { id: job.id, dispatch: job.dispatch }, workerKey);
    assert.equal(review.ok, true);
    const reviewerCall = stub.state.calls.find(call => call.system.includes('独立检查'));
    assert.ok(reviewerCall, '复核必须实际收到请求');
    assert.equal(reviewerCall.model, 'reviewer-model');
    assert.equal(reviewerCall.path, '/a/v1/chat/completions');
    assert.equal(reviewerCall.authorization, 'Bearer sk-e2e-secret', '密钥必须解封后用于真实请求');
    assert.equal(reviewerCall.payload.temperature, 0.2);
    assert.equal(reviewerCall.payload.max_tokens, 1600);
    assert.equal(JSON.stringify(job).includes('sk-e2e-secret'), false);

    // 修改全局模型参数后，旧任务仍必须使用创建时的快照。
    await api('PUT', `/api/models/${director.id}`, { params: { temperature: 0.75, topP: 0.9, maxTokens: 2048, timeoutMs: 30000 } });
    const oldJob = await api('GET', `/api/jobs/${job.id}`);
    assert.equal(oldJob.models.director.params.temperature, 0.25);
    assert.equal(oldJob.stages.direct.model.providerModelName, 'director-model');
    const newJob = await api('POST', '/api/jobs', { brief: '第二只像素猫走进便利店。', mode: 'production', assets: [] });
    assert.equal(newJob.models.director.params.temperature, 0.75);
    assert.equal(newJob.models.director.configSnapshotId !== job.models.director.configSnapshotId, true);

    // 最新重试：先让导演失败，再更新参数，重试必须记录旧配置并使用新配置。
    stub.state.directorMode = 'invalid';
    const failed = await api('POST', '/api/jobs', { brief: '一只像素鸟迷路。', mode: 'production', assets: [] });
    await assert.rejects(() => internal('direct', { id: failed.id, dispatch: failed.dispatch }, workerKey), /JSON|导演没有返回有效 DSL/);
    const failedJob = await api('GET', `/api/jobs/${failed.id}`);
    assert.equal(failedJob.status, 'failed');
    assert.equal(failedJob.models.director.params.temperature, 0.75);
    stub.state.directorMode = 'ok';
    await api('PUT', `/api/models/${director.id}`, { params: { temperature: 0.55, topP: 0.9, maxTokens: 1024, timeoutMs: 30000 } });
    const retried = await api('POST', `/api/jobs/${failed.id}/retry`, { latest: true });
    assert.equal(retried.models.director.params.temperature, 0.55);
    assert.equal(retried.configHistory.length, 2);
    assert.equal(retried.configHistory.every(entry => entry.reason === 'retry_latest'), true);
    const directorHistory = retried.configHistory.find(entry => entry.agentRole === 'director');
    assert.equal(directorHistory.models.director.params.temperature, 0.75);
    assert.equal(JSON.stringify(retried.configHistory).includes('sealed:'), false);

    const retryDirect = await internal('direct', { id: failed.id, dispatch: retried.dispatch }, workerKey);
    assert.equal(retryDirect.ok, true);
    const retryCall = stub.state.calls.filter(call => call.system.includes('导演')).at(-1);
    assert.equal(retryCall.payload.temperature, 0.55);
    assert.equal(retryCall.payload.max_tokens, 1024);
  } catch (error) {
    error.message += `\n--- studio logs ---\n${logs.slice(-4000)}`;
    throw error;
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => child.once('exit', resolve));
    await new Promise(resolve => stub.server.close(resolve));
    await rm(runtime, { recursive: true, force: true });
  }
});
