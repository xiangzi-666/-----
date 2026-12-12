import { timingSafeEqual } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chat, request } from '../pipeline.mjs';
import { stages } from '../workflow.mjs';
import {
  fail, listRecords, listStateEvents, armEventWriteFailure, AGENT_KEYS,
} from '../db.mjs';
import { modelApi, getBinding } from '../models.mjs';
import { modelMigrationApi } from '../modelMigration.mjs';
import { directorMcpProbe } from '../directorClient.mjs';

const runCommand = promisify(execFile);

export async function handleInternalRoutes(ctx, { method, path, requestIn, reply }) {
  if (!path.startsWith('/internal/')) return undefined;
  const { key, fakePipeline, body, observability, planHelpers, jobEngine } = ctx;
  const supplied = Buffer.from(requestIn.headers['x-studio-key'] ?? '');
  const expected = Buffer.from(key);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw fail(401, '执行密钥无效');
  if (path === '/internal/test/fail-next-event') {
    if (!fakePipeline && process.env.STUDIO_TEST_HOOKS !== '1') throw fail(404, '测试钩子未启用');
    armEventWriteFailure();
    return reply({ armed: true });
  }
  if (path === '/internal/agents/director-config') {
    if (method !== 'POST') throw fail(405, '仅支持 POST');
    const input = await body(requestIn);
    const config = planHelpers.directorModelConfig(input?.modelId ?? null);
    return reply(config ? { configured: true, ...config } : { configured: false, error: '工作台未绑定 director 模型，导演 Agent 无法调用' }, config ? 200 : 409);
  }
  if (path === '/internal/telemetry/calls') {
    if (method !== 'POST') throw fail(405, '仅支持 POST');
    const ingested = await observability.handleRequest({
      method, pathname: path, searchParams: new URL(requestIn.url, 'http://localhost').searchParams, body: await body(requestIn),
    });
    return reply(ingested?.body ?? { error: { code: 'TELEMETRY_INGEST_UNAVAILABLE' } }, ingested?.status ?? 500);
  }
  const name = path.split('/').at(-1);
  if (method !== 'POST' || !stages.includes(name)) throw fail(404, '步骤无效');
  const stageInput = await body(requestIn);
  const stageResultOut = await jobEngine.stage(name, stageInput);
  return reply(stageResultOut);
}

export async function handleHealthAndSettingsRoutes(ctx, { method, path, payload, reply }) {
  const { db, sealer, runtime, urls, nodes, getSetting } = ctx;

  async function healthEntry(name) {
    const target = urls[name] ?? '';
    const containerNetwork = Boolean(target) && !/^(?:http:\/\/)?(?:127\.0\.0\.1|localhost|host\.docker\.internal)/.test(target);
    const started = Date.now();
    if (!target) return { name, ready: false, state: 'not_configured', target: null, network: 'none', latencyMs: 0 };
    try {
      const response = await request(`${target}/health`, { timeout: 2000 });
      return { name, ready: Boolean(response), state: 'ready', target, network: containerNetwork ? 'container' : 'host', latencyMs: Date.now() - started };
    } catch (error) {
      return { name, ready: false, state: error.upstreamStatus ? 'unhealthy' : 'unreachable', target,
        network: containerNetwork ? 'container' : 'host', latencyMs: Date.now() - started,
        detail: String(error.message ?? '').slice(0, 160) };
    }
  }

  if (method === 'GET' && path === '/api/health') return reply(await Promise.all(['asset', 'video', 'render', 'portrait', 'tts'].map(healthEntry)));
  if (method === 'GET' && path === '/api/health/layers') {
    const services = await Promise.all(['asset', 'video', 'render', 'portrait', 'tts'].map(healthEntry));
    const host = services.filter(item => item.network === 'host').map(item => item.name);
    const container = services.filter(item => item.network === 'container').map(item => item.name);
    const ready = services.filter(item => item.ready).map(item => item.name);
    const blocked = services.filter(item => !item.ready).map(item => item.name);
    return reply({
      ok: true, ready: blocked.filter(name => name !== 'tts').length === 0,
      studio: { inContainer: process.env.STUDIO_IN_CONTAINER === '1', runtime, at: new Date().toISOString() },
      layers: { host, container, not_configured: services.filter(item => item.network === 'none').map(item => item.name) },
      readyServices: ready, blockedServices: blocked, services,
    });
  }

  if (method === 'GET' && path === '/api/settings') return reply(Object.fromEntries(nodes.map(name => {
    const { key, ...configuration } = getSetting(name);
    const entry = { ...configuration, configured: Boolean(key) };
    if (name === 'director' || name === 'reviewer') {
      return [name, { ...entry, deprecated: true, managedBy: '/api/agent-bindings' }];
    }
    return [name, entry];
  })));

  const setting = /^\/api\/settings\/(director|reviewer|voice)(\/test)?$/.exec(path);
  if (setting && method === 'POST') {
    const [, node, test] = setting;
    const current = getSetting(node);
    const input = payload;
    if (test) {
      if (node === 'voice') {
        const report = await (await request(`${current.url || urls.tts}/health`, {
          headers: current.key ? { authorization: `Bearer ${sealer.open(current.key)}` } : {},
        })).json();
        if (current.model && report.model && current.model !== report.model) throw fail(400, '配音服务加载的模型与设置不一致');
        return reply(report);
      }
      return reply({ answer: (await chat({ ...current, key: sealer.open(current.key) }, [{ role: 'user', content: '仅回复 OK' }])).text });
    }
    const url = String(input.url ?? '').trim().replace(/\/+$/, '');
    if (url) {
      let parsed;
      try { parsed = new URL(url); } catch { throw fail(400, 'URL 格式无效'); }
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw fail(400, 'URL 必须为正常 HTTP 或 HTTPS 地址');
    }
    const value = { url, model: String(input.model ?? '').trim().slice(0, 160), key: input.clear ? '' : input.key ? sealer.seal(input.key) : current.key };
    db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(node, JSON.stringify(value));
    return reply({ ok: true });
  }

  return undefined;
}

export async function handleStateAndModelRoutes(ctx, { method, path, payload, requestIn, reply }) {
  const { db, sealer, fakePipeline, stateModel, execution, observability } = ctx;

  if (method === 'GET' && path === '/api/state/meta') {
    return reply({ ...stateModel.meta(), enabled: stateModel.enabled, testPipeline: fakePipeline });
  }
  if (path.startsWith('/api/state/')) {
    if (!stateModel.enabled) throw fail(503, '读模型已回退到 legacy（STUDIO_STATE_MODEL=legacy），请使用原有 /api/jobs 接口');
    const query = new URL(requestIn.url, 'http://localhost').searchParams;
    const options = { reconcileDirector: query.get('reconcileDirector') === '1' };
    if (method === 'GET' && path === '/api/state/projects') return reply({ schemaVersion: stateModel.schema, model: 'v1', generatedAt: new Date().toISOString(), projects: await stateModel.projectsView() });
    if (method === 'GET' && path === '/api/state/reviews') {
      const queue = await stateModel.reviewQueue();
      const status = query.get('status') ?? 'pending';
      return reply(status === 'all' ? queue : { ...queue, items: queue.items.filter(item => item.humanStatus === 'pending') });
    }
    if (method === 'GET' && path === '/api/state/consistency') return reply(await stateModel.consistency());
    if (method === 'GET' && path === '/api/state/events') {
      return reply({
        schemaVersion: stateModel.schema, model: 'v1', generatedAt: new Date().toISOString(),
        events: listStateEvents(db, {
          jobId: query.get('jobId') ?? null, projectId: query.get('projectId') ?? null,
          planId: query.get('planId') ?? null, type: query.get('type') ?? null, stage: query.get('stage') ?? null,
          limit: query.get('limit') ?? 100,
        }),
      });
    }
    const projectStateMatch = /^\/api\/state\/projects\/([a-f0-9-]{36})$/.exec(path);
    if (method === 'GET' && projectStateMatch) return reply(await stateModel.projectView(projectStateMatch[1], options));
    const versionStateMatch = /^\/api\/state\/versions\/([a-f0-9-]{36})$/.exec(path);
    if (method === 'GET' && versionStateMatch) return reply(await stateModel.versionView(versionStateMatch[1], options));
    const jobStateMatch = /^\/api\/state\/jobs\/([a-f0-9-]{36})$/.exec(path);
    if (method === 'GET' && jobStateMatch) return reply(await stateModel.jobView(jobStateMatch[1], options));
    throw fail(404, '状态接口不存在');
  }

  if (method === 'GET' && path === '/api/execution/adapters') {
    return reply({
      schemaVersion: execution.schemaVersion,
      adapters: execution.adapters(),
      status: execution.status(),
      note: '未实现的适配器状态固定为 not_installed / unavailable，不会被当成可用来源。',
    });
  }
  const adapterMatch = /^\/api\/execution\/adapters\/([a-z0-9-]+)$/.exec(path);
  if (method === 'GET' && adapterMatch) {
    const descriptor = execution.describeAdapter(adapterMatch[1]);
    if (!descriptor) throw fail(404, `执行适配器不存在：${adapterMatch[1]}`);
    return reply(descriptor);
  }

  const observabilityResult = await observability.handleRequest({
    method, pathname: path, searchParams: new URL(requestIn.url, 'http://localhost').searchParams, body: payload,
  });
  if (observabilityResult) return reply(observabilityResult.body, observabilityResult.status);

  const migrationResult = modelMigrationApi(method, path, payload, { db, sealer });
  if (migrationResult) return reply(migrationResult.body, migrationResult.status);
  const modelResult = await modelApi(method, path, payload, { db, sealer, request, probeMcp: directorMcpProbe, search: new URL(requestIn.url, 'http://localhost').searchParams });
  if (modelResult) return reply(modelResult.body, modelResult.status);

  return undefined;
}

const gitPaths = ['compose.yaml', 'studio', '.gitignore'];
const staticAssetExts = new Set([
  '.js', '.mjs', '.css', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg',
  '.woff', '.woff2', '.ttf', '.ico', '.map', '.json',
]);
const nonSpaPrefixes = ['/api/', '/internal/', '/uploads/', '/exports/', '/video/', '/renders/'];

export async function handleGitAndSpaRoutes(ctx, { method, path, payload, requestIn, response, reply }) {
  const { db, project, nodes, types, getSetting, resourceHelpers, stream, studioDir } = ctx;
  const { resources } = resourceHelpers;

  async function git(...args) {
    return (await runCommand('git', ['-c', 'safe.directory=' + project, '-c', 'core.quotepath=false', ...args], { cwd: project, maxBuffer: 2 * 1024 * 1024 })).stdout;
  }

  if (path === '/api/git' && method === 'GET') {
    return reply({
      status: await git('status', '--short', '--untracked-files=all', '--', ...gitPaths),
      history: await git('log', '-12', '--format=%h %ad %s', '--date=short'),
      diff: await git('diff', 'HEAD', '--', ...gitPaths),
    });
  }
  if (path === '/api/git' && method === 'POST') {
    const input = payload;
    const message = String(input.message ?? '').trim();
    const files = [...new Set(Array.isArray(input.files) ? input.files : [])];
    if (!message || message.length > 150 || !files.length || files.length > 30 || files.some(file => typeof file !== 'string' ||
      file.split('/').some(segment => !segment || segment.startsWith('.') && file !== '.gitignore') ||
      !(file === 'compose.yaml' || file === '.gitignore' || file.startsWith('studio/')))) throw fail(400, '请填写提交说明和具体项目文件');
    const author = String(input.author ?? '').trim().slice(0, 100);
    const email = String(input.email ?? '').trim().slice(0, 100);
    if ((author || email) && (!author || !/^[^\s@]+@[^\s@]+$/.test(email) || /[\r\n]/.test(author))) throw fail(400, '请填写有效的 Git 作者名与邮箱');
    const identity = author ? ['-c', `user.name=${author}`, '-c', `user.email=${email}`] : [];
    try { await git(...identity, 'var', 'GIT_AUTHOR_IDENT'); }
    catch { throw fail(409, '请填写当前本地提交使用的 Git 作者名和邮箱'); }
    await git('add', '--', ...files);
    return reply({ commit: await git(...identity, 'commit', '--only', '-m', message, '--', ...files) });
  }
  if (path === '/api/git/export' && method === 'POST') {
    const files = [];
    const data = Object.fromEntries(nodes.map(name => {
      const { url, model } = getSetting(name);
      return [name, { url, model }];
    }));
    const selection = (await resources()).map(({ id, name, kind, notes, archived, production, sha256 }) => ({ id, name, kind, notes, archived, production, sha256 }));
    const catalog = {
      schema: 'studio-model-catalog/1',
      exportedAt: new Date().toISOString(),
      providers: listRecords(db, 'providers').map(provider => {
        const { apiKeySealed, ...rest } = provider;
        return { ...rest, credential: { configured: Boolean(apiKeySealed), last4: apiKeySealed ? provider.keyLast4 ?? '' : '' } };
      }),
      models: listRecords(db, 'models').map(model => {
        const { params, ...rest } = model;
        return { ...rest, params };
      }),
      bindings: AGENT_KEYS.map(agentKey => getBinding(db, agentKey)).map(({ id, agentKey, modelId, enabled, configVersion, params, budget, updatedAt }) => ({ id, agentKey, modelId, enabled, configVersion, params, budget, updatedAt })),
    };
    for (const [name, value] of [['project-models.json', data], ['project-assets.json', selection], ['studio-model-catalog.json', catalog]]) {
      await writeFile(join(project, 'studio', name), JSON.stringify(value, null, 2) + '\n');
      files.push(`studio/${name}`);
    }
    return reply({ files });
  }

  if (['GET', 'HEAD'].includes(method) && !nonSpaPrefixes.some(prefix => path.startsWith(prefix)) && !['/api', '/internal', '/uploads', '/exports', '/video', '/renders'].includes(path)) {
    const publicRoot = join(studioDir, 'public');
    if (path.includes('..') || path.includes('\\')) throw fail(404, '页面或操作不存在');
    if (path === '/') return stream(requestIn, response, join(publicRoot, 'index.html'));
    const ext = extname(path).toLowerCase();
    if (ext && staticAssetExts.has(ext)) {
      if (!types[ext]) throw fail(404, '页面或操作不存在');
      const candidate = resolve(publicRoot, path.slice(1));
      if (!candidate.startsWith(publicRoot)) throw fail(404, '页面或操作不存在');
      return stream(requestIn, response, candidate);
    }
    return stream(requestIn, response, join(publicRoot, 'index.html'));
  }

  return undefined;
}
