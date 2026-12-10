/**
 * Sprint-3 director-plan/1 全链路集成测试（真实 Studio 进程 + 真实 director-agent 进程）。
 *
 * 覆盖：
 * 1) 人工建方案 → 校验 → 局部编辑生成子版本 → 确认 → 设为激活版本；
 * 2) mode:'plan' + confirmedPlan 提交后，direct 阶段只冻结落盘，绝不回调导演服务；
 * 3) AI 规划无绑定 → 409 MODEL_BINDING_MISSING；
 * 4) 两家受控 OpenAI 端点分别路由到各自模型，模型名/参数/密钥按供应商隔离；
 * 5) model_calls / usage_log 落库且不含 apiKey；
 * 6) planDirectorShotRework 只改目标镜头、父方案不变。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { planDirectorShotRework } from './reviewDesk/reworkPlan.mjs';

const STUDIO_ROOT = resolve(import.meta.dirname, '..');
const DIRECTOR_ROOT = 'E:/AnimationLab/production/director-agent';
const E2E_ROOT = 'E:/sprint3-plan-e2e';
const RUNTIME = join(E2E_ROOT, 'runtime');
const DIRECTOR_TOKEN = 'sprint3-e2e-director-key';
const SECRET_A = 'sk-plan-provider-a-never-leak';

const inputDoc = JSON.parse(readFileSync(join(STUDIO_ROOT, 'docs/sprint-02/stories/last-letter.director-input.json'), 'utf8'));

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitFor(fn, { timeout = 30000, interval = 250, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { last = error; }
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error(`${label} 超时${last ? `：${last.message}` : ''}`);
}

function processLogs(child, name) {
  const logs = [];
  child.stdout?.on('data', chunk => logs.push(String(chunk)));
  child.stderr?.on('data', chunk => logs.push(String(chunk)));
  return () => `\n--- ${name} ---\n${logs.join('').slice(-6000)}`;
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise(r => child.once('exit', r)),
    new Promise(r => setTimeout(r, 5000)),
  ]);
  if (child.exitCode === null && process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  }
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function jsonResponse(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function modelPayload(modelName, payload) {
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const contentParts = messages.flatMap(item => (Array.isArray(item.content) ? item.content : []));
  if (contentParts.some(part => part?.type === 'image_url' || part?.type === 'video_url')) {
    return { status: 400, body: { error: { code: 'unsupported_input', message: '本端点不支持图片/视频输入' } } };
  }
  if (messages.some(item => item.role === 'tool')) {
    return {
      status: 200,
      body: {
        id: 'chatcmpl-tool-result', object: 'chat.completion', model: modelName,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '2026-12-11T00:00:00Z' } }],
        usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
      },
    };
  }
  if (Array.isArray(payload.tools) && payload.tools.length) {
    return {
      status: 200,
      body: {
        id: 'chatcmpl-tool', object: 'chat.completion', model: modelName,
        choices: [{
          index: 0, finish_reason: 'tool_calls',
          message: {
            role: 'assistant', content: null,
            tool_calls: [{ id: 'call_probe_1', type: 'function', function: { name: 'get_server_time', arguments: '{}' } }],
          },
        }],
        usage: { prompt_tokens: 21, completion_tokens: 5, total_tokens: 26 },
      },
    };
  }
  const system = messages.filter(item => item.role === 'system').map(item => String(item.content ?? '')).join('\n');
  if (system.includes('分镜师')) {
    let request = {};
    try { request = JSON.parse(String(messages.find(item => item.role === 'user')?.content ?? '{}')); } catch { request = {}; }
    const shots = (Array.isArray(request.shots) ? request.shots : [{ shotId: 'S01' }]).map((shot, index) => ({
      shotId: String(shot.shotId ?? `S0${index + 1}`),
      shotSize: index % 2 === 0 ? 'wide' : 'close-up',
      movement: 'fixed',
      angle: 'eye-level',
      lensMm: 35,
      motivation: `由受控模型 ${modelName} 生成的导演镜头`,
    }));
    return {
      status: 200,
      body: {
        id: 'chatcmpl-plan', object: 'chat.completion', model: modelName,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ shots }) } }],
        usage: { prompt_tokens: 320, completion_tokens: 64, total_tokens: 384 },
      },
    };
  }
  if (payload.response_format) {
    return {
      status: 200,
      body: {
        id: 'chatcmpl-json', object: 'chat.completion', model: modelName,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ ok: true, n: 3 }) } }],
        usage: { prompt_tokens: 15, completion_tokens: 6, total_tokens: 21 },
      },
    };
  }
  return {
    status: 200,
    body: {
      id: 'chatcmpl-plan', object: 'chat.completion', model: modelName,
      choices: [{
        index: 0, finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({
            shots: [{
              shotId: 'S01',
              shotSize: 'wide',
              movement: 'fixed',
              angle: 'eye-level',
              lensMm: 35,
              motivation: `由受控模型 ${modelName} 生成的导演镜头`,
            }],
          }),
        },
      }],
      usage: { prompt_tokens: 320, completion_tokens: 64, total_tokens: 384 },
    },
  };
}

async function startModelStub() {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const raw = await readBody(req);
    const payload = raw ? JSON.parse(raw) : {};
    const path = req.url ?? '';
    const match = /^\/(a|b)\/v1\/(models|chat\/completions)$/.exec(path);
    if (!match) return jsonResponse(res, 404, { error: 'not found' });
    const [, lane, action] = match;
    const modelName = lane === 'a' ? 'plan-model-a' : 'plan-model-b';
    calls.push({
      lane, path, action, model: payload.model ?? null,
      authorization: req.headers.authorization ?? null,
      temperature: payload.temperature ?? null,
      topP: payload.top_p ?? null,
      maxTokens: payload.max_tokens ?? null,
      body: payload,
    });
    if (action === 'models') {
      return jsonResponse(res, 200, { object: 'list', data: [{ id: modelName, object: 'model', owned_by: lane }] });
    }
    const result = modelPayload(modelName, payload);
    if (payload.stream === true) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl-stream', object: 'chat.completion.chunk', model: modelName, choices: [{ index: 0, delta: { role: 'assistant', content: '可用' } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    return jsonResponse(res, result.status, result.body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, calls, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function startDirectorProxy(directorPort) {
  const state = { calls: [], fail: true };
  const server = http.createServer(async (req, res) => {
    const raw = await readBody(req);
    if (req.url !== '/v1/plans') return jsonResponse(res, 404, { error: 'not found' });
    state.calls.push({ at: Date.now(), body: raw });
    if (state.fail) {
      return jsonResponse(res, 500, { error: { code: 'DIRECTOR_MUST_NOT_BE_CALLED', message: 'confirmedPlan 不应回调导演服务' } });
    }
    const upstream = await fetch(`http://127.0.0.1:${directorPort}/v1/plans`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-director-key': DIRECTOR_TOKEN },
      body: raw,
    });
    const text = await upstream.text();
    res.writeHead(upstream.status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(text);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, state, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function startStudio({ port, directorUrl, n8nUrl }) {
  const env = {
    ...process.env,
    PORT: String(port),
    STUDIO_BIND: '127.0.0.1',
    STUDIO_RUNTIME: RUNTIME,
    STUDIO_PROJECT: STUDIO_ROOT,
    STUDIO_N8N: n8nUrl,
    DIRECTOR_AGENT_URL: directorUrl,
    DIRECTOR_API_TOKEN: DIRECTOR_TOKEN,
    STUDIO_TEST_HOOKS: '1',
    STUDIO_STATE_MODEL: 'v1',
  };
  const child = spawn(process.execPath, ['studio/server.mjs'], { cwd: STUDIO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = processLogs(child, 'studio');
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitFor(async () => {
      const res = await fetch(`${base}/api/state/meta`).catch(() => null);
      return res?.ok === true;
    }, { label: 'Studio 启动', timeout: 30000 });
  } catch (error) {
    throw new Error(`${error.message}${logs()}`);
  }
  return { child, base, logs };
}

async function startDirector(port) {
  const env = {
    ...process.env,
    DIRECTOR_PORT: String(port),
    DIRECTOR_HOST: '127.0.0.1',
    DIRECTOR_API_TOKEN: DIRECTOR_TOKEN,
    DIRECTOR_DATA_DIR: join(E2E_ROOT, 'director-data'),
    DIRECTOR_WORKSPACE_DIR: join(E2E_ROOT, 'director-workspace'),
    DIRECTOR_ROOT,
  };
  const child = spawn(process.execPath, ['dist/server.js'], { cwd: DIRECTOR_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = processLogs(child, 'director-agent');
  try {
    await waitFor(() => new Promise(resolveConnect => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolveConnect(true); });
      socket.once('error', () => { socket.destroy(); resolveConnect(false); });
    }), { label: 'director-agent 启动', timeout: 30000 });
  } catch (error) {
    throw new Error(`${error.message}${logs()}`);
  }
  return { child, logs };
}

async function startN8nStub() {
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => jsonResponse(res, 200, { ok: true })); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}/webhook/stub` };
}

async function api(base, method, path, body, headers = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-studio-request': '1', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: response.status, body: json, text };
}

function minimalAssetIndex() {
  const asset = (ref, kind) => ({
    asset_id: ref.split('@')[0], version: Number(ref.split('@')[1]), kind, ref,
    production_eligible: true, descriptor_status: 'approved', quarantined: false,
  });
  return {
    schema: 'asset-index/1',
    assets: {
      'scene/courtyard_day@1': asset('scene/courtyard_day@1', 'scene'),
      'character/postman_eli@1': asset('character/postman_eli@1', 'character'),
    },
  };
}

test('Sprint-3 director-plan/1：人工方案冻结 + AI 双模型路由 + 遥测 + 镜头返工', { timeout: 240000 }, async (t) => {
  if (!existsSync(join(DIRECTOR_ROOT, 'dist/server.js'))) return t.skip('director-agent 未编译');
  rmSync(E2E_ROOT, { recursive: true, force: true });
  mkdirSync(RUNTIME, { recursive: true });
  writeFileSync(join(RUNTIME, 'asset-index.json'), JSON.stringify(minimalAssetIndex(), null, 2));

  const [studioPort, directorPort] = [await freePort(), await freePort()];
  const modelStub = await startModelStub();
  const n8n = await startN8nStub();
  const proxy = await startDirectorProxy(directorPort);
  let director;
  let studio;
  const closeHttp = server => new Promise(r => {
    server.close(r);
    server.closeAllConnections?.();
  });
  const cleanup = async () => {
    await stopChild(studio?.child);
    await stopChild(director?.child);
    await closeHttp(proxy.server);
    await closeHttp(modelStub.server);
    await closeHttp(n8n.server);
  };
  t.after(cleanup);

  try {
    director = await startDirector(directorPort);
    studio = await startStudio({ port: studioPort, directorUrl: proxy.baseUrl, n8nUrl: n8n.baseUrl });
    const base = studio.base;
    const workerKey = await waitFor(() => {
      try { return readFileSync(join(RUNTIME, 'worker.key'), 'utf8').trim(); } catch { return null; }
    }, { label: 'worker.key', timeout: 15000 });
    const stage = (id, name, dispatch) => api(base, 'POST', `/internal/stages/${name}`, { id, dispatch, execution: 'sprint3-integration' }, { 'x-studio-key': workerKey });

    // ---- 0. 未绑定模型时 AI 规划必须 409，不能静默回落确定性方案 ----
    const project = await api(base, 'POST', '/api/projects', { name: 'Sprint3 计划集成项目', brief: '自动化验收' });
    assert.equal(project.status, 201, project.text);
    const projectId = project.body.id;
    const script = await api(base, 'POST', `/api/projects/${projectId}/scripts`, {
      title: '最后一封信（测试）', content: '邮差把信交给老人，老人读信。',
    });
    assert.equal(script.status, 201, script.text);
    const scriptVersionId = script.body.id;

    const unbound = await api(base, 'POST', '/api/plans/generate', {
      projectId, scriptVersionId, planningMode: 'ai', directorInput: inputDoc,
    });
    assert.equal(unbound.status, 409, unbound.text);
    assert.equal(unbound.body.code ?? unbound.body.error?.code, 'MODEL_BINDING_MISSING', unbound.text);
    assert.equal(proxy.state.calls.length, 0, '缺绑定不应请求导演服务');

    // ---- 1. 人工结构化建方案 ----
    const manual = await api(base, 'POST', '/api/plans/manual', {
      projectId, scriptVersionId, title: '人工结构化方案',
      brief: '邮差在院落把信交给老人',
      script: '镜头一：邮差从院门走入。\n镜头二：老人接过信。',
      sceneRef: 'scene/courtyard_day@1', sceneName: '院落',
      characters: [{ id: 'courier', role: '邮差', assetRef: 'character/postman_eli@1', x: 96, y: 139 }],
      shots: [
        { id: 'S01', durationSeconds: 4, description: '邮差走入', action: 'walk', cameraAction: 'fixed', moveToX: 150 },
        { id: 'S02', durationSeconds: 3, description: '老人接信', action: 'react', cameraAction: 'close_up', zoom: 2 },
      ],
    });
    assert.equal(manual.status, 201, manual.text);
    const planV1 = manual.body;
    assert.equal(planV1.planFormat, 'director-plan/1');
    assert.equal(planV1.planOrigin, 'manual');
    assert.equal(planV1.status, 'draft');
    assert.equal(planV1.validation?.status, 'pass', JSON.stringify(planV1.validation));
    assert.equal(planV1.plan.shots.length, 2);
    const totalV1 = planV1.timeline.totalFrames;

    // ---- 2. 校验 / 局部编辑（只改 S01 时长）→ 子版本 ----
    const validate = await api(base, 'POST', `/api/plans/${planV1.id}/validate`, {});
    assert.equal(validate.status, 200, validate.text);
    assert.equal(validate.body.validation?.status ?? validate.body.status, 'pass', validate.text);

    const edited = await api(base, 'POST', `/api/plans/${planV1.id}/edit`, { shotId: 'S01', durationFrames: 150 });
    assert.equal(edited.status, 201, edited.text);
    const planV2 = edited.body;
    assert.notEqual(planV2.id, planV1.id);
    assert.equal(planV2.parentId, planV1.id);
    assert.equal(planV2.planOrigin, 'manual');
    assert.equal(planV2.timeline.totalFrames, totalV1 + 30, 'S01 120→150 帧，总帧数应 +30');
    assert.equal(planV2.validation?.status, 'pass', JSON.stringify(planV2.validation));

    const parentAfter = await api(base, 'GET', `/api/plans/${planV1.id}`);
    assert.equal(parentAfter.body.plan.shots[0].id, 'S01');
    assert.equal(parentAfter.body.timeline.totalFrames, totalV1, '父版本不能被编辑覆盖');

    // ---- 3. 确认 + 设激活 ----
    const approved = await api(base, 'PUT', `/api/plans/${planV2.id}`, { status: 'approved' });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.body.status, 'approved');
    const active = await api(base, 'PUT', `/api/projects/${projectId}/active-version`, { versionId: planV2.id });
    assert.equal(active.status, 200, active.text);
    assert.equal(active.body.activeVersionId, planV2.id);

    // ---- 4. mode:'plan' 提交：冻结方案，不回调导演 ----
    const job = await api(base, 'POST', '/api/jobs', {
      projectId, scriptVersionId, planVersionId: planV2.id, mode: 'plan', outputLayout: 'native',
    });
    assert.equal(job.status, 202, job.text);
    assert.equal(job.body.input?.mode, 'plan');
    assert.equal(job.body.input?.confirmedPlan, true);
    assert.equal(job.body.input?.planSha256, planV2.planSha256);
    assert.equal(job.body.input?.plan?.title, planV2.plan.title);
    assert.ok(job.body.dispatch, '任务必须带 dispatch 批次号');

    proxy.state.fail = true;
    const direct = await stage(job.body.id, 'direct', job.body.dispatch);
    assert.equal(direct.status, 200, direct.text);
    assert.equal(proxy.state.calls.length, 0, 'confirmedPlan 的 direct 阶段绝不能回调导演服务');
    const jobAfter = await api(base, 'GET', `/api/jobs/${job.body.id}`);
    assert.equal(jobAfter.body.stages?.direct?.status, 'succeeded', JSON.stringify(jobAfter.body.stages?.direct));
    const savedPlan = await api(base, 'GET', `/api/jobs/${job.body.id}/files/plan.json`);
    assert.equal(savedPlan.status, 200, savedPlan.text);
    assert.equal(savedPlan.body.title, planV2.plan.title);
    const savedTimeline = await api(base, 'GET', `/api/jobs/${job.body.id}/files/timeline.json`);
    assert.equal(savedTimeline.body.totalFrames, planV2.timeline.totalFrames);
    const savedBinding = await api(base, 'GET', `/api/jobs/${job.body.id}/files/binding.json`);
    assert.equal(savedBinding.body.schema, 'plan-binding/1');

    // ---- 5. 两家受控供应商 + 模型 + 探测 + 绑定 ----
    const providerA = await api(base, 'POST', '/api/providers', {
      name: 'Sprint3 计划供应商 A', kind: 'language', protocol: 'openai-compatible',
      baseUrl: `${modelStub.baseUrl}/a/v1`, apiKey: SECRET_A, billing: 'free',
    });
    assert.equal(providerA.status, 201, providerA.text);
    const providerB = await api(base, 'POST', '/api/providers', {
      name: 'Sprint3 计划供应商 B', kind: 'language', protocol: 'openai-compatible',
      baseUrl: `${modelStub.baseUrl}/b/v1`, billing: 'free',
    });
    assert.equal(providerB.status, 201, providerB.text);

    const modelA = await api(base, 'POST', '/api/models', {
      providerId: providerA.body.id, modelName: 'plan-model-a', displayName: '计划模型 A',
      role: 'director', category: 'language', params: { temperature: 0.2, topP: 0.9, maxTokens: 512, timeoutMs: 30000 },
    });
    assert.equal(modelA.status, 201, modelA.text);
    const modelB = await api(base, 'POST', '/api/models', {
      providerId: providerB.body.id, modelName: 'plan-model-b', displayName: '计划模型 B',
      role: 'director', category: 'language', params: { temperature: 0.6, topP: 1, maxTokens: 700, timeoutMs: 30000 },
    });
    assert.equal(modelB.status, 201, modelB.text);

    for (const model of [modelA.body, modelB.body]) {
      const probed = await api(base, 'POST', `/api/models/${model.id}/test`, { scope: 'full' });
      assert.equal(probed.status, 200, probed.text);
    }
    const binding = await api(base, 'PUT', '/api/agent-bindings/director', { modelId: modelA.body.id });
    assert.equal(binding.status, 200, binding.text);
    assert.equal(binding.body.ready, true, binding.text);

    // ---- 6. AI 规划：模型 A → A 端点，参数/密钥正确 ----
    proxy.state.fail = false;
    const aiA = await api(base, 'POST', '/api/plans/generate', {
      projectId, scriptVersionId, planningMode: 'ai', modelOverride: modelA.body.id, directorInput: inputDoc,
    });
    assert.equal(aiA.status, 201, aiA.text);
    const planA = aiA.body;
    assert.equal(planA.planOrigin, 'ai');
    assert.equal(planA.modelSummary?.providerId, providerA.body.id);
    assert.equal(planA.modelSummary?.modelId, modelA.body.id);
    assert.equal(planA.modelSummary?.modelName, 'plan-model-a');
    assert.equal(planA.modelSummary?.modelProducedArt, true);
    assert.ok(planA.modelSummary.calls.length >= 1);
    assert.equal(JSON.stringify(planA).includes(SECRET_A), false, '方案响应不得泄露密钥');
    assert.equal(JSON.stringify(planA).includes('chatcmpl'), false, '方案响应不得包含供应商原始响应');

    const isPlanCall = call => JSON.stringify(call.body?.messages ?? []).includes('分镜师');
    const callsA = modelStub.calls.filter(call => call.path.includes('/a/v1/chat/completions') && call.model === 'plan-model-a' && isPlanCall(call));
    assert.ok(callsA.length >= 1, '模型 A 必须收到规划请求');
    assert.equal(callsA[0].authorization, `Bearer ${SECRET_A}`);
    assert.equal(callsA[0].temperature, 0.2);
    assert.equal(callsA[0].topP, 0.9);
    assert.equal(callsA[0].maxTokens, 512);

    // ---- 7. AI 规划：模型 B → B 端点，不串到 A ----
    const callsABefore = modelStub.calls.filter(call => call.path.includes('/a/v1/chat/completions')).length;
    const aiB = await api(base, 'POST', '/api/plans/generate', {
      projectId, scriptVersionId, planningMode: 'ai', modelOverride: modelB.body.id, directorInput: inputDoc,
    });
    assert.equal(aiB.status, 201, aiB.text);
    const planB = aiB.body;
    assert.equal(planB.planOrigin, 'ai');
    assert.equal(planB.modelSummary?.providerId, providerB.body.id);
    assert.equal(planB.modelSummary?.modelName, 'plan-model-b');
    assert.equal(planB.modelSummary?.modelProducedArt, true);
    const callsB = modelStub.calls.filter(call => call.path.includes('/b/v1/chat/completions') && call.model === 'plan-model-b' && isPlanCall(call));
    assert.ok(callsB.length >= 1, '模型 B 必须收到规划请求');
    assert.equal(callsB[0].authorization, null, '供应商 B 没有密钥，不能发送 Authorization');
    assert.equal(callsB[0].temperature, 0.6);
    assert.equal(callsB[0].maxTokens, 700);
    const callsAAfter = modelStub.calls.filter(call => call.path.includes('/a/v1/chat/completions')).length;
    assert.equal(callsAAfter, callsABefore, '模型 B 的请求不能串到供应商 A');

    // ---- 8. 遥测落库：按 planId 过滤，provider/model 对得上且不含密钥 ----
    const telemetryA = await api(base, 'GET', `/api/observability/calls?planId=${planA.id}`);
    assert.equal(telemetryA.status, 200, telemetryA.text);
    const rowsA = telemetryA.body.rows ?? telemetryA.body.calls ?? [];
    assert.ok(rowsA.length >= 1, `模型 A 的调用必须落库：${telemetryA.text}`);
    assert.ok(rowsA.every(row => row.providerId === providerA.body.id), telemetryA.text);
    assert.ok(rowsA.every(row => row.planId === planA.id), telemetryA.text);
    assert.equal(JSON.stringify(rowsA).includes(SECRET_A), false, '遥测不得泄露密钥');

    const telemetryB = await api(base, 'GET', `/api/observability/calls?planId=${planB.id}`);
    assert.equal(telemetryB.status, 200, telemetryB.text);
    const rowsB = telemetryB.body.rows ?? telemetryB.body.calls ?? [];
    assert.ok(rowsB.length >= 1, `模型 B 的调用必须落库：${telemetryB.text}`);
    assert.ok(rowsB.every(row => row.providerId === providerB.body.id), telemetryB.text);
    assert.ok(rowsB.every(row => row.planId === planB.id), telemetryB.text);

    // ---- 9. 镜头返工：只改目标镜头，父方案不变 ----
    const planRecord = await api(base, 'GET', `/api/plans/${planV2.id}`);
    assert.equal(planRecord.status, 200, planRecord.text);
    const beforeSnapshot = JSON.stringify(planRecord.body);
    const reworked = planDirectorShotRework(planRecord.body, {
      shotId: 'S01', changes: { durationFrames: 180 }, instruction: 'S01 再慢一点', requestedBy: 'integration-test',
    });
    assert.equal(reworked.report.parentUntouched, true);
    assert.equal(reworked.report.otherShotsUnchanged, true);
    assert.ok(reworked.report.changedShots.includes('S01'), JSON.stringify(reworked.report.changedShots));
    assert.ok(reworked.report.shiftedShots.includes('S02'), 'S02 因 S01 时长变化整体后移，应记为 shifted 而非内容变更');
    assert.equal(reworked.timeline.totalFrames, planRecord.body.timeline.totalFrames + 30);
    assert.equal(reworked.plan.shots.find(shot => shot.id === 'S01').id, 'S01');
    assert.equal(reworked.validation.status, 'pass', JSON.stringify(reworked.findings));
    assert.equal(JSON.stringify(planRecord.body), beforeSnapshot, '返工函数不能修改传入的父方案记录');

    console.log('[sprint3-integration] PASS', {
      manualPlan: planV1.id, editedPlan: planV2.id, job: job.body.id,
      aiPlanA: planA.id, aiPlanB: planB.id, modelCalls: modelStub.calls.length,
    });
  } catch (error) {
    throw new Error(`${error.message}\n\tStudio 日志：${studio?.logs?.() ?? '未启动'}\n\tDirector 日志：${director?.logs?.() ?? '未启动'}`);
  }
});
