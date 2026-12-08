import http from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { execFile } from 'node:child_process';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { chat, createPipeline, request } from './pipeline.mjs';
import { stages } from './workflow.mjs';
import { openDatabase, tableCounts, createSealer, fail, getRecord } from './db.mjs';
import { modelApi, resolveAgentConfig, recordUsage, freezeModelSnapshot } from './models.mjs';
import { projectApi } from './projects.mjs';
import { directorApi } from './directorClient.mjs';

const runCommand = promisify(execFile);
const runtime = resolve(process.env.STUDIO_RUNTIME ?? '.studio-runtime');
const project = resolve(process.env.STUDIO_PROJECT ?? '.');
const urls = Object.fromEntries(['n8n', 'render', 'asset', 'video', 'portrait', 'tts'].map(name => [name, process.env[`STUDIO_${name.toUpperCase()}`] ?? '']));
const nodes = ['director', 'reviewer', 'voice'];
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.json': 'application/json', '.srt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8' };

await Promise.all(['jobs', 'uploads', 'renders', 'video/videos', 'video/audio', 'video/subtitles', 'video/analysis', 'video/state', 'video/temp'].map(
  path => mkdir(join(runtime, path), { recursive: true })));

async function secret(name) {
  const file = join(runtime, name);
  try { await writeFile(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return (await readFile(file, 'utf8')).trim();
}

const [key, settingsKey] = await Promise.all([secret('worker.key'), secret('settings.key')]);
const encryptionKey = Buffer.from(settingsKey, 'hex');
const sealer = createSealer(encryptionKey);
const db = openDatabase(runtime);
const startupCounts = tableCounts(db);

function getSetting(id) {
  return JSON.parse(db.prepare('SELECT value FROM settings WHERE id=?').get(id)?.value ?? '{}');
}

function clean(job) {
  const { config, ...publicJob } = job;
  return publicJob;
}

function loadJob(id) {
  const row = db.prepare('SELECT record FROM jobs WHERE id=?').get(id);
  if (!row) throw fail(404, '任务不存在');
  const job = JSON.parse(row.record);
  const elapsed = Date.now() - Date.parse(job.updated);
  const allowance = job.status === 'queued' ? 120000 : 90000;
  if (['queued', 'running'].includes(job.status) && !active.has(job.id) && elapsed > allowance) {
    job.status = 'interrupted';
    job.error = 'n8n 长时间没有推进任务，已保留完成步骤';
    store(job);
  }
  return job;
}

function store(job) {
  job.updated = new Date().toISOString();
  db.prepare('INSERT INTO jobs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record').run(job.id, JSON.stringify(job));
}

function resource(id) {
  return JSON.parse(db.prepare('SELECT record FROM resources WHERE id=?').get(id)?.record ?? '{}');
}

function saveResource(record) {
  db.prepare('INSERT INTO resources VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record').run(record.id, JSON.stringify(record));
}

function errorText(error, job) {
  let message = String(error.message ?? error);
  for (const config of Object.values(job?.config ?? {})) {
    const apiKey = sealer.open(config.key);
    if (apiKey) message = message.replaceAll(apiKey, '[密钥已隐藏]');
  }
  return message.slice(0, 4200);
}

const active = new Map();
let gpuOwner = null;
for (const row of db.prepare('SELECT record FROM jobs').all()) {
  const job = JSON.parse(row.record);
  if (!['running', 'queued'].includes(job.status)) continue;
  job.status = 'interrupted';
  for (const stage of Object.values(job.stages)) if (stage.status === 'running') stage.status = 'interrupted';
  job.error = '服务曾重启，已保留完成步骤，可从中断处重跑';
  store(job);
}

const pipeline = createPipeline({ runtime, project, urls, key, lookup(job, node) {
  const config = job.config[node] ?? {};
  return { ...config, key: sealer.open(config.key) };
} });

async function body(request, limit = 65536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw fail(413, '内容超过上传限制');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('不支持该 JSON 值');
    return value;
  } catch { throw fail(400, '请求需要有效 JSON 对象'); }
}

async function catalog() {
  const filename = join(runtime, 'asset-index.json');
  const index = JSON.parse(await readFile(filename, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  }));
  return Object.values(index.assets ?? {}).filter(item => item.ref && item.production_eligible && item.descriptor_path).map(item => ({
    ...resource(item.ref), id: item.ref, name: resource(item.ref).name || item.display_name || item.ref, kind: item.kind ?? item.ref.split('/')[0], production: true,
    sha256: item.content_hash,
    thumbnail: /^[a-f0-9]{64}$/.test(item.content_hash) ? `/api/thumbnails/${item.content_hash}.png` : null,
  }));
}

const resources = async () => [...await catalog(), ...db.prepare('SELECT record FROM resources WHERE id NOT LIKE ?').all('%@%').map(row => JSON.parse(row.record))];

async function enqueue(job) {
  job.status = 'queued';
  job.error = '';
  job.dispatch = randomUUID();
  job.execution = null;
  store(job);
  try {
    if (!urls.n8n) throw new Error('没有配置 n8n 入口');
    await request(urls.n8n, { data: { id: job.id, dispatch: job.dispatch }, timeout: 12000 });
  } catch (error) {
    const current = loadJob(job.id);
    if (current.status === 'queued') {
      current.status = 'failed';
      current.error = `提交给 n8n 失败：${errorText(error)}`;
      store(current);
    }
  }
  return clean(loadJob(job.id));
}

const creating = new Map();

function start(input, parent) {
  const id = input.id ?? randomUUID();
  if (!uuid.test(id)) throw fail(400, '任务编号无效');
  if (creating.has(id)) return creating.get(id);
  const creation = createJob(id, input, parent).finally(() => creating.delete(id));
  creating.set(id, creation);
  return creation;
}

async function createJob(id, input, parent) {
  if (db.prepare('SELECT 1 FROM jobs WHERE id=?').get(id)) return clean(loadJob(id));
  const mode = parent?.input.mode ?? (['pilot', 'import'].includes(input.mode) ? input.mode : 'production');
  const brief = String(input.brief ?? parent?.input.brief ?? '').trim();
  if ((!brief && mode === 'production') || brief.length > 10000) throw fail(400, '请填写 1 至 10000 字的剧本');
  const lines = String(input.script ?? '').split('\n').map(text => text.trim()).filter(Boolean);
  if (lines.length > 24 || lines.some(line => line.length > 250)) throw fail(400, '最多 24 句台词，每句最多 250 字');
  const available = (await catalog()).filter(item => !item.archived);
  const allowed = new Set(available.map(item => item.id));
  const assets = parent?.input.assets ?? (mode === 'pilot' ? [] : [...new Set(Array.isArray(input.assets) ? input.assets : [])]);
  if (!parent && (assets.length > 16 || assets.some(id => !allowed.has(id)))) throw fail(400, '请选择已交付且未归档的素材');
  const starts = Array.isArray(input.starts) ? input.starts : [];
  const tones = Array.isArray(input.tones) ? input.tones.map(tone => String(tone).slice(0, 100)) : [];
  if (starts.length > lines.length || tones.length > lines.length || starts.some(at => typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > 600)) throw fail(400, '配音起点和语气配置无效');
  const outputLayout = input.outputLayout === 'portrait' ? 'portrait' : 'native';
  const value = { mode, brief, assets, lines, starts, tones, outputLayout, voice: String(input.voice ?? '请以自然的普通话叙述。').slice(0, 140),
    assetVersions: available.filter(item => assets.includes(item.id)).map(({ id, sha256 }) => ({ id, sha256 })) };
  if (input.voiceSample) {
    const sample = resource(input.voiceSample);
    if (!uuid.test(input.voiceSample) || sample.suffix !== '.wav' || !sample.voiceAllowed || sample.archived) throw fail(400, '请选择已标记授权且未归档的 WAV 音色');
    value.voiceSample = { id: sample.id, name: sample.name, sha256: sample.sha256 };
  }
  if (mode === 'import' && !parent) {
    if (!input.dsl || input.dsl.dsl !== 'director-dsl' || !Array.isArray(input.dsl.timeline) || !input.dsl.timeline.length) throw fail(400, '请选择合法的导演 DSL JSON');
    value.dsl = input.dsl;
  }
  const modelOverrides = input.modelOverrides && typeof input.modelOverrides === 'object' ? input.modelOverrides : {};
  value.projectId = typeof input.projectId === 'string' && input.projectId ? input.projectId : null;
  value.scriptVersionId = typeof input.scriptVersionId === 'string' && input.scriptVersionId ? input.scriptVersionId : null;
  value.planVersionId = typeof input.planVersionId === 'string' && input.planVersionId ? input.planVersionId : null;
  value.modelOverrides = modelOverrides;
  value.budget = input.budget && typeof input.budget === 'object' ? input.budget : null;
  if (value.projectId && !getRecord(db, 'projects', value.projectId)) throw fail(400, '所选项目不存在');
  if (value.scriptVersionId && !getRecord(db, 'script_versions', value.scriptVersionId)) throw fail(400, '所选剧本版本不存在');
  if (value.planVersionId && !getRecord(db, 'plan_versions', value.planVersionId)) throw fail(400, '所选方案版本不存在');

  const config = Object.fromEntries(nodes.map(node => [node, getSetting(node)]));
  for (const node of ['director', 'reviewer']) {
    const bound = resolveAgentConfig(db, sealer, node, modelOverrides[node]);
    if (bound) {
      config[node] = {
        url: bound.url, model: bound.model,
        key: bound.key ? sealer.seal(bound.key) : '',
        modelId: bound.modelId, providerId: bound.providerId,
        capabilities: bound.capabilities ?? null, params: bound.params ?? null,
        snapshot: freezeModelSnapshot(bound),
      };
    }
  }
  const job = { id, input: value, config, status: 'queued', created: new Date().toISOString(), stages: {}, notes: [] };
  const directory = join(runtime, 'jobs', id);
  if (parent && parent.stages.render?.status !== 'succeeded') throw fail(409, '原任务需要先完成渲染');
  await mkdir(directory);
  if (!parent) await copyFile(join(runtime, 'asset-index.json'), join(directory, 'asset-index.json')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (parent) {
    job.config = parent.config;
    job.input = { ...parent.input, lines, voice: input.voice ?? parent.input.voice,
      starts: input.starts ?? parent.input.starts, tones: input.tones ?? parent.input.tones };
    const regenerate = Array.isArray(input.regenerate) ? input.regenerate.filter(index => Number.isInteger(index) && index >= 0 && index < lines.length) : [];
    job.parent = { id: parent.id, lines: parent.input.lines, voice: parent.input.voice, tones: parent.input.tones,
      sampleHash: parent.input.voiceSample?.sha256, regenerate };
    for (const stage of stages.slice(0, 4)) job.stages[stage] = parent.stages[stage];
    for (const name of ['dsl.json', 'ir.json', 'asset-index.json', 'render-manifest.json', 'render-verify.json', 'director-review.json']) {
      await readFile(join(runtime, 'jobs', parent.id, name)).then(data => writeFile(join(directory, name), data), error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
  }
  return enqueue(job);
}

async function stage(name, input) {
  const job = loadJob(input.id);
  if (!job.dispatch || input.dispatch !== job.dispatch) throw fail(409, '此执行批次已失效');
  if (job.stages[name]?.status === 'succeeded') return { reused: true };
  if (!['queued', 'running'].includes(job.status) || active.has(job.id) || (job.execution && job.execution !== input.execution)) throw fail(409, '此任务无法开始该步骤');
  const previous = stages[stages.indexOf(name) - 1];
  if (previous && job.stages[previous]?.status !== 'succeeded') throw fail(409, '前置步骤尚未完成');
  const controller = new AbortController();
  active.set(job.id, controller);
  job.status = 'running';
  job.execution = input.execution;
  const started = new Date().toISOString();
  job.stages[name] = { status: 'running', started };
  store(job);
  try {
    if (name === 'render' || (name === 'voice' && job.input.lines.length)) {
      const waitUntil = Date.now() + 120000;
      while (gpuOwner && Date.now() < waitUntil) await delay(250, undefined, { signal: controller.signal });
      if (gpuOwner) throw fail(409, '显卡任务忙，稍后可在运行记录里继续');
      gpuOwner = job.id;
    }
    const result = await pipeline[name](job, controller.signal);
    const current = loadJob(job.id);
    if (current.status === 'cancelled') throw fail(409, '任务已取消');
    const ended = new Date().toISOString();
    current.stages[name] = { status: 'succeeded', result, started, ended };
    if (name === 'direct' || name === 'review') {
      const agentKey = name === 'direct' ? 'director' : 'reviewer';
      const stageResult = current.stages[name].result ?? {};
      recordUsage(db, {
        jobId: current.id, projectId: current.input?.projectId ?? null, agentKey,
        modelId: current.config[agentKey]?.modelId ?? null, providerId: current.config[agentKey]?.providerId ?? null,
        calls: 1, totalTokens: Number.isFinite(stageResult.tokens) ? stageResult.tokens : 0,
        durationMs: new Date(ended).getTime() - new Date(started).getTime(), status: 'ok',
      });
    }
    if (name === stages.at(-1)) current.status = 'succeeded';
    store(current);
    return { ok: true };
  } catch (error) {
    const current = loadJob(job.id);
    if (current.status !== 'cancelled') current.status = 'failed';
    current.error = errorText(error, current);
    current.stages[name] = { status: current.status, started, error: current.error, ended: new Date().toISOString() };
    store(current);
    throw fail(error.status ?? 422, current.error);
  } finally {
    if (gpuOwner === job.id) gpuOwner = null;
    active.delete(job.id);
  }
}

const gitPaths = ['compose.yaml', 'studio', '.gitignore'];
async function git(...args) {
  return (await runCommand('git', ['-c', 'safe.directory=' + project, '-c', 'core.quotepath=false', ...args], { cwd: project, maxBuffer: 2 * 1024 * 1024 })).stdout;
}

async function stream(request, response, filename) {
  const details = await stat(filename).catch(() => null);
  if (!details?.isFile()) throw fail(404, '文件尚未生成');
  const [startText, endText] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')?.slice(1) ?? [];
  const start = Number(startText ?? 0);
  const end = Math.min(details.size - 1, Number(endText || details.size - 1));
  if (details.size && (start > end || start >= details.size)) {
    response.writeHead(416, { 'Content-Range': `bytes */${details.size}` });
    return response.end();
  }
  response.writeHead(startText ? 206 : 200, { 'Content-Type': types[extname(filename)] ?? 'application/octet-stream',
    'Content-Length': details.size ? end - start + 1 : 0, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
    ...(startText ? { 'Content-Range': `bytes ${start}-${end}/${details.size}` } : {}) });
  if (request.method === 'HEAD' || !details.size) return response.end();
  createReadStream(filename, { start, end }).on('error', () => response.destroy()).pipe(response);
}

function send(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

async function handle(requestIn, response) {
  const method = requestIn.method;
  const path = new URL(requestIn.url, 'http://localhost').pathname;
  const reply = (value, code = 200) => send(response, code, value);
  if (path.startsWith('/internal/')) {
    const supplied = Buffer.from(requestIn.headers['x-studio-key'] ?? '');
    const expected = Buffer.from(key);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw fail(401, '执行密钥无效');
    const name = path.split('/').at(-1);
    if (method !== 'POST' || !stages.includes(name)) throw fail(404, '步骤无效');
    return reply(await stage(name, await body(requestIn)));
  }
  const origin = requestIn.headers.origin;
  const local = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(requestIn.headers.host ?? '');
  if (!local || (origin && origin !== `http://${requestIn.headers.host}`)) throw fail(403, '请使用本机地址');
  if (!['GET', 'HEAD'].includes(method) && requestIn.headers['x-studio-request'] !== '1') throw fail(403, '请求缺少制作台标识');
  const payload = ['GET', 'HEAD', 'DELETE'].includes(method) ? {} : await body(requestIn, 12 * 1024 * 1024);
  if (method === 'GET' && path === '/api/health') return reply(await Promise.all(['asset', 'video', 'render', 'portrait', 'tts'].map(async name => {
    try { return { name, ready: Boolean(await request(`${urls[name]}/health`, { timeout: 2000 })) }; }
    catch { return { name, ready: false }; }
  })));
  if (method === 'GET' && path === '/api/settings') return reply(Object.fromEntries(nodes.map(name => {
    const { key, ...configuration } = getSetting(name);
    return [name, { ...configuration, configured: Boolean(key) }];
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
  const modelResult = await modelApi(method, path, payload, { db, sealer, request });
  if (modelResult) return reply(modelResult.body, modelResult.status);
  const projectResult = await projectApi(method, path, payload, { db });
  if (projectResult) return reply(projectResult.body, projectResult.status);
  const directorResult = await directorApi(method, path, payload);
  if (directorResult) return reply(directorResult.body, directorResult.status);
  if (method === 'GET' && path === '/api/jobs') return reply(db.prepare('SELECT id FROM jobs ORDER BY rowid DESC LIMIT 100').all().map(row => clean(loadJob(row.id))));
  if (method === 'POST' && path === '/api/jobs') return reply(await start(payload), 202);
  const jobMatch = /^\/api\/jobs\/([a-f0-9-]{36})(?:\/([a-z]+)(?:\/([a-z0-9.-]+))?)?$/.exec(path);
  if (jobMatch) {
    const [, id, action, file] = jobMatch;
    const job = loadJob(id);
    if (method === 'GET' && !action) return reply(clean(job));
    if (method === 'POST' && action === 'cancel') {
      if (!['queued', 'running'].includes(job.status)) throw fail(409, '任务已结束');
      job.status = 'cancelled';
      store(job);
      active.get(id)?.abort();
      return reply(clean(job));
    }
    if (method === 'POST' && action === 'retry') {
      if (!['failed', 'interrupted', 'cancelled'].includes(job.status) || active.has(id)) throw fail(409, '当前任务无法重试');
      const { latest } = payload;
      if (latest) {
        for (const [step, name] of [['direct', 'director'], ['review', 'reviewer'], ['voice', 'voice']]) {
          if (job.stages[step]?.status !== 'succeeded') job.config[name] = getSetting(name);
        }
      }
      return reply(await enqueue(job));
    }
    if (method === 'POST' && action === 'revise') return reply(await start(payload, job), 202);
    if (method === 'POST' && action === 'notes') {
      const input = payload;
      const text = String(input.text ?? '').trim().slice(0, 5000);
      if (!text) throw fail(400, '请填写审片意见');
      job.notes.push({ text, at: String(input.at ?? '').slice(0, 40), created: new Date().toISOString() });
      store(job);
      return reply(clean(job));
    }
    if (['GET', 'HEAD'].includes(method) && action === 'files') {
      if (file === 'final.mp4') return stream(requestIn, response, join(runtime, 'video', 'videos', `${id}.mp4`));
      if (file && /^(?:dsl\.json|ir\.json|director-review\.json|compile-report\.json|compile\.log|validate\.log|assets\.json|render\.log|render-manifest\.json|render-verify\.json|quality\.json|subtitles\.srt|voice-\d+\.wav)$/.test(file)) {
        return stream(requestIn, response, join(runtime, 'jobs', id, file));
      }
      return reply((await readdir(join(runtime, 'jobs', id))).filter(name => /\.(json|log|srt|wav)$/.test(name) && name !== 'asset-index.json' && !name.endsWith('.receipt.json')));
    }
  }
  if (method === 'GET' && path === '/api/resources') return reply(await resources());
  const thumbnail = /^\/api\/thumbnails\/([a-f0-9]{64}\.png)$/.exec(path);
  if (thumbnail && ['GET', 'HEAD'].includes(method)) return stream(requestIn, response, join(runtime, 'thumbnails', thumbnail[1]));
  if (path === '/api/resources' && method === 'POST') {
    const input = payload;
    const suffix = extname(String(input.filename)).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.gif', '.webp', '.wav', '.mp3', '.mp4'].includes(suffix)) throw fail(400, '支持 PNG、JPG、GIF、WebP、WAV、MP3 和 MP4');
    const id = randomUUID();
    const bytes = Buffer.from(input.base64 ?? '', 'base64');
    if (!bytes.length) throw fail(400, '文件为空');
    await writeFile(join(runtime, 'uploads', id + suffix), bytes, { flag: 'wx' });
    const record = { id, name: String(input.filename).slice(0, 150), suffix, production: false, kind: '参考文件', notes: '', archived: false,
      sha256: createHash('sha256').update(bytes).digest('hex') };
    saveResource(record);
    return reply(record, 201);
  }
  if (path.startsWith('/api/resources/')) {
    const id = decodeURIComponent(path.slice('/api/resources/'.length));
    const entry = (await resources()).find(item => item.id === id);
    if (!entry) throw fail(404, '素材不存在');
    if (method === 'GET' && entry.suffix) return stream(requestIn, response, join(runtime, 'uploads', entry.id + entry.suffix));
    if (method === 'POST') {
      const input = payload;
      const record = { ...entry, name: String(input.name ?? entry.name).trim().slice(0, 150),
        notes: String(input.notes ?? entry.notes ?? '').slice(0, 1000), archived: Boolean(input.archived),
        voiceAllowed: entry.suffix === '.wav' && Boolean(input.voiceAllowed) };
      saveResource(record);
      return reply(record);
    }
  }
  if (path === '/api/git' && method === 'GET') return reply({ status: await git('status', '--short', '--untracked-files=all', '--', ...gitPaths),
    history: await git('log', '-12', '--format=%h %ad %s', '--date=short'), diff: await git('diff', 'HEAD', '--', ...gitPaths) });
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
    for (const [name, value] of [['project-models.json', data], ['project-assets.json', selection]]) {
      await writeFile(join(project, 'studio', name), JSON.stringify(value, null, 2) + '\n');
      files.push(`studio/${name}`);
    }
    return reply({ files });
  }
  if (['GET', 'HEAD'].includes(method) && ['/', '/style.css', '/app.js'].includes(path)) {
    return stream(requestIn, response, join(import.meta.dirname, 'public', path === '/' ? 'index.html' : path.slice(1)));
  }
  throw fail(404, '页面或操作不存在');
}

const server = http.createServer((request, response) => handle(request, response).catch(error => {
  if (!response.headersSent) send(response, error.status ?? 500, { error: errorText(error) });
  else response.destroy();
}));
server.requestTimeout = 0;
server.listen(Number(process.env.PORT ?? 8787), process.env.STUDIO_BIND ?? (process.env.STUDIO_PROJECT ? '0.0.0.0' : '127.0.0.1'));
