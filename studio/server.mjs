import http from 'node:http';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { createPipeline } from './pipeline.mjs';
import { openDatabase, createSealer, fail } from './db.mjs';
import { projectApi } from './projects.mjs';
import { createReviewDesk } from './reviewDesk/index.mjs';
import { requestPlan } from './directorClient.mjs';
import { assetCatalog } from './resourceMeta.mjs';
import { orchestrateStoryPlan } from './storyOrchestrator.mjs';
import { createOpsBridge } from './opsBridge.mjs';
import { createPreviewQueue } from './previewQueue.mjs';
import { createStateModel } from './state.mjs';
import { createObservability } from './observability/index.mjs';
import { createExecutionLayer } from './execution/index.mjs';
import { createFakePipeline } from './test/fakePipeline.mjs';
import { createResourceHelpers, handleResourceRoutes } from './routes/resources.mjs';
import { createPlanHelpers, handleDirectorRoutes, handlePreviewRoutes, handlePlansRoutes } from './routes/plans.mjs';
import { createJobEngine, handleReviewAndJobRoutes } from './routes/jobs.mjs';
import { handleAudioRoutes } from './routes/audio.mjs';
import { createOpsHelpers, handleOpsRoutes, handleKnowledgeRoutes } from './routes/opsKnowledge.mjs';
import {
  handleInternalRoutes,
  handleHealthAndSettingsRoutes,
  handleStateAndModelRoutes,
  handleGitAndSpaRoutes,
} from './routes/admin.mjs';

const runtime = resolve(process.env.STUDIO_RUNTIME ?? '.studio-runtime');
const project = resolve(process.env.STUDIO_PROJECT ?? '.');
const urls = Object.fromEntries(['n8n', 'render', 'asset', 'video', 'portrait', 'tts'].map(name => [name, process.env[`STUDIO_${name.toUpperCase()}`] ?? '']));
const nodes = ['director', 'reviewer', 'voice'];
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.srt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
};

await Promise.all(['jobs', 'uploads', 'renders', 'video/videos', 'video/audio', 'video/subtitles', 'video/analysis', 'video/state', 'video/temp'].map(
  path => mkdir(join(runtime, path), { recursive: true })));

async function secret(name) {
  const file = join(runtime, name);
  try { await writeFile(file, (await import('node:crypto')).randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return (await readFile(file, 'utf8')).trim();
}

const [key, settingsKey] = await Promise.all([secret('worker.key'), secret('settings.key')]);
const sealer = createSealer(Buffer.from(settingsKey, 'hex'));
const db = openDatabase(runtime);

function getSetting(id) {
  return JSON.parse(db.prepare('SELECT value FROM settings WHERE id=?').get(id)?.value ?? '{}');
}

function resolveTtsEndpoint() {
  const voice = getSetting('voice');
  const url = String(voice?.url || urls.tts || '').trim().replace(/\/+$/, '');
  return { url, model: voice?.model || null };
}

function errorText(error, job) {
  let message = String(error.message ?? error);
  for (const config of Object.values(job?.config ?? {})) {
    const apiKey = sealer.open(config.key);
    if (apiKey) message = message.replaceAll(apiKey, '[密钥已隐藏]');
  }
  return message.slice(0, 4200);
}

async function body(requestIn, limit = 65536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of requestIn) {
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

async function stream(requestIn, response, filename) {
  const details = await stat(filename).catch(() => null);
  if (!details?.isFile()) throw fail(404, '文件尚未生成');
  const [startText, endText] = /^bytes=(\d+)-(\d*)$/.exec(requestIn.headers.range ?? '')?.slice(1) ?? [];
  const start = Number(startText ?? 0);
  const end = Math.min(details.size - 1, Number(endText || details.size - 1));
  if (details.size && (start > end || start >= details.size)) {
    response.writeHead(416, { 'Content-Range': `bytes */${details.size}` });
    return response.end();
  }
  response.writeHead(startText ? 206 : 200, {
    'Content-Type': types[extname(filename).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': details.size ? end - start + 1 : 0,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    ...(startText ? { 'Content-Range': `bytes ${start}-${end}/${details.size}` } : {}),
  });
  if (requestIn.method === 'HEAD' || !details.size) return response.end();
  createReadStream(filename, { start, end }).on('error', () => response.destroy()).pipe(response);
}

function send(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

const fakePipeline = String(process.env.STUDIO_TEST_PIPELINE ?? '') === 'fake';
const stateModel = createStateModel({ db, runtime, project });
const observability = createObservability({ db, state: stateModel, runtime });
const execution = createExecutionLayer({ telemetry: observability });
const pipeline = fakePipeline
  ? createFakePipeline({ runtime })
  : createPipeline({
      runtime, project, urls, key, telemetry: observability, execution,
      lookup(job, node) {
        const config = job.config[node] ?? {};
        return { ...config, key: sealer.open(config.key) };
      },
    });

const previewQueue = createPreviewQueue({ db, runtime, getRenderUrl: () => urls.render, key });
const resourceHelpers = createResourceHelpers({ db, runtime, uuid });
const planHelpers = createPlanHelpers({
  db, runtime, project, sealer, previewQueue, observability,
  resourceHelpers, getSetting, resolveTtsEndpoint,
});
const jobEngine = createJobEngine({
  db, runtime, urls, sealer, pipeline, observability,
  fakePipeline, uuid, resourceHelpers, getSetting, errorText,
});
const reviewDesk = createReviewDesk({
  db, runtime, project, state: stateModel,
  readJob: jobEngine.readJob, commitJob: jobEngine.commitJob, startJob: jobEngine.start, projectApi,
});
const opsBridge = createOpsBridge({
  db, runtime, project, projectApi,
  orchestrateStoryPlanFn: orchestrateStoryPlan,
  assetCatalogFn: assetCatalog,
  resourceOverrides: resourceHelpers.resourceOverrides,
  readAssetIndexSafe: planHelpers.readAssetIndexSafe,
  readCapabilitiesSafe: planHelpers.readCapabilitiesSafe,
  readSceneGeometry: planHelpers.readSceneGeometry,
  requestPlanFn: requestPlan,
  directorModelConfigFn: planHelpers.directorModelConfig,
  ingestPlanModelCallsFn: planHelpers.ingestPlanModelCalls,
});
const opsHelpers = createOpsHelpers({ runtime, project });

const ctx = {
  runtime, project, studioDir: import.meta.dirname,
  urls, nodes, uuid, types, key, sealer, db, fakePipeline,
  stateModel, observability, execution, pipeline, previewQueue,
  reviewDesk, opsBridge, opsHelpers, resourceHelpers, planHelpers, jobEngine,
  getSetting, resolveTtsEndpoint, body, stream, send, errorText,
  readCapabilitiesSafe: planHelpers.readCapabilitiesSafe,
};

const routeHandlers = [
  handleHealthAndSettingsRoutes,
  handleDirectorRoutes,
  handleOpsRoutes,
  handlePreviewRoutes,
  handleStateAndModelRoutes,
  handlePlansRoutes,
  handleAudioRoutes,
  handleKnowledgeRoutes,
  handleReviewAndJobRoutes,
  handleResourceRoutes,
  handleGitAndSpaRoutes,
];

async function handle(requestIn, response) {
  const method = requestIn.method;
  const path = new URL(requestIn.url, 'http://localhost').pathname;
  const reply = (value, code = 200) => { send(response, code, value); return true; };

  if (path.startsWith('/internal/')) {
    await handleInternalRoutes(ctx, { method, path, requestIn, reply });
    return;
  }

  const origin = requestIn.headers.origin;
  const local = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(requestIn.headers.host ?? '');
  if (!local || (origin && origin !== `http://${requestIn.headers.host}`)) throw fail(403, '请使用本机地址');
  if (!['GET', 'HEAD'].includes(method) && requestIn.headers['x-studio-request'] !== '1') throw fail(403, '请求缺少制作台标识');
  const payload = ['GET', 'HEAD', 'DELETE'].includes(method) ? {} : await body(requestIn, 12 * 1024 * 1024);

  for (const handler of routeHandlers) {
    const handled = await handler(ctx, { method, path, payload, requestIn, response, reply });
    if (handled !== undefined || response.writableEnded || response.headersSent) return;
  }
  throw fail(404, '页面或操作不存在');
}

const server = http.createServer((requestIn, response) => handle(requestIn, response).catch(error => {
  if (!response.headersSent) {
    const errorBody = { error: errorText(error) };
    if (error.code) errorBody.code = error.code;
    if (error.currentRev !== undefined) errorBody.currentRev = error.currentRev;
    if (error.expectedRev !== undefined) errorBody.expectedRev = error.expectedRev;
    send(response, error.status ?? 500, errorBody);
  } else response.destroy();
}));
server.requestTimeout = 0;
server.headersTimeout = 0;
server.keepAliveTimeout = 620_000;
server.on('connection', socket => socket.setKeepAlive(true, 15_000));
server.on('close', () => previewQueue.close());
server.listen(Number(process.env.PORT ?? 8787), process.env.STUDIO_BIND ?? (process.env.STUDIO_PROJECT ? '0.0.0.0' : '127.0.0.1'));
