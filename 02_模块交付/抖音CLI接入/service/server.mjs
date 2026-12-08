import http from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CONFIG_DIR, DATA_DIR, MODULE_ROOT, RUNTIME_DIR, ServiceError, cliIdentity, runCli } from './cli.mjs';
import { CAPABILITIES } from './capabilities.mjs';
import { buildMaterialPack, dedupeItems, extractItems, normalizeItem } from './material.mjs';
import { newId, serviceToken, store } from './store.mjs';

const PORT = Number(process.env.DOUYIN_SERVICE_PORT || 8120);
const HOST = process.env.DOUYIN_SERVICE_HOST || '127.0.0.1';
const PUBLISH_DIR = path.resolve(process.env.DOUYIN_PUBLISH_DIR || path.join(RUNTIME_DIR, 'publish'));
const TOKEN = await serviceToken();
const TOKEN_BUFFER = Buffer.from(TOKEN);
const REQUIRED_SCOPES = ['user.video.list.info', 'user.video.engagement.records'];
const RETRYABLE = new Set(['REQUEST_TIMEOUT', 'REQUEST_CANCELED', 'INVALID_CLI_JSON', 'CLI_SPAWN_FAILED']);

await mkdir(DATA_DIR, { recursive: true });
await mkdir(PUBLISH_DIR, { recursive: true });

function send(res, status, payload, headers = {}) {
  const body = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...headers
  });
  res.end(body);
}

function errorPayload(error) {
  if (error instanceof ServiceError) {
    return { ok: false, error: { code: error.code, message: error.message, ...error.details } };
  }
  return { ok: false, error: { code: 'INTERNAL_ERROR', message: String(error?.message ?? error) } };
}

function authorized(req) {
  const provided = req.headers['x-douyin-service-token'] ?? req.headers['x-worker-key'];
  if (!provided || typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  return a.length === TOKEN_BUFFER.length && timingSafeEqual(a, TOKEN_BUFFER);
}

async function body(req, limit = 262144) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new ServiceError(413, 'BODY_TOO_LARGE', '请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('object required');
    return value;
  } catch {
    throw new ServiceError(400, 'INVALID_JSON', '请求体必须是 JSON 对象');
  }
}

function scrub(value, depth = 0) {
  if (depth > 20) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.map(item => scrub(item, depth + 1));
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, raw] of Object.entries(value)) {
      if (/token|cookie|secret|credential|private[_-]?key|authorization/i.test(key)) continue;
      result[key] = scrub(raw, depth + 1);
    }
    return result;
  }
  return value;
}

function maskId(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  if (text.length <= 8) return '***';
  return `${text.slice(0, 4)}***${text.slice(-4)}`;
}

function authView(payload) {
  const data = scrub(payload?.data ?? {});
  return {
    logged_in: data.logged_in === true,
    credential_status: data.credential_status ?? null,
    open_id_masked: maskId(data.open_id),
    expires_at: data.expires_at ?? null,
    token_expired: data.token_expired ?? null,
    missing_scopes: Array.isArray(data.missing_scopes) ? data.missing_scopes : [],
    reauthorization_required: data.reauthorization_required ?? null,
    required_scopes: Array.isArray(data.required_scopes) ? data.required_scopes : [],
    requested_scopes: Array.isArray(data.requested_scopes) ? data.requested_scopes : [],
    scope_verification: data.scope_verification ?? null,
    checked_at: new Date().toISOString(),
    source: 'douyin-open-cli'
  };
}

async function currentAuth() {
  const payload = await runCli('authStatus');
  return authView(payload);
}

async function requireAuth(scopes = REQUIRED_SCOPES) {
  const view = await currentAuth();
  if (!view.logged_in) {
    throw new ServiceError(401, 'AUTH_REQUIRED', '抖音账号尚未授权或登录态已失效', {
      notification: '请通过工作台重新扫码授权后再执行检索。',
      auth: view
    });
  }
  const missing = view.missing_scopes.filter(scope => scopes.includes(scope));
  if (missing.length) {
    throw new ServiceError(401, 'SCOPE_INSUFFICIENT', '当前授权缺少本任务所需权限', {
      notification: '请重新扫码授权以获取必要权限。',
      missing_scopes: missing,
      auth: view
    });
  }
  return view;
}

async function withRetry(name, params) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try { return await runCli(name, params); }
    catch (error) {
      if (!RETRYABLE.has(error.code) || attempt === 3) throw error;
      await delay(1000 * attempt);
    }
  }
}

function parseKeywords(raw) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(/[,，\n]/) : []);
  const cleaned = list.map(item => String(item).trim()).filter(Boolean).slice(0, 10);
  if (cleaned.some(item => item.length > 200)) throw new ServiceError(400, 'INVALID_PARAM', '关键词过长');
  return cleaned;
}

function parseLimit(raw) {
  const value = raw === undefined ? 10 : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 30) throw new ServiceError(400, 'INVALID_PARAM', 'limit 必须是 1-30 的整数');
  return value;
}

function parseTimeRange(value, source) {
  const unit = source === 'favorites' ? 'us' : 'ms';
  const now = unit === 'ms' ? Date.now() : Date.now() * 1000;
  const start = value?.start ?? value?.min ?? 0;
  const end = value?.end ?? value?.max ?? now;
  if (!/^\d{1,19}$/.test(String(start)) || !/^\d{1,19}$/.test(String(end))) throw new ServiceError(400, 'INVALID_PARAM', '时间范围必须是非负整数');
  if (BigInt(start) >= BigInt(end)) throw new ServiceError(400, 'INVALID_PARAM', '时间范围下界必须小于上界');
  return { start: String(start), end: String(end), unit, source };
}

function matchesKeywords(item, keywords) {
  if (!keywords.length) return true;
  const haystack = [item.title, item.description, item.transcript].filter(Boolean).join(' ').toLowerCase();
  return keywords.some(keyword => haystack.includes(keyword.toLowerCase()));
}

async function findJob(id) {
  const jobs = await store.jobs();
  return jobs.find(job => job.id === id) ?? null;
}

async function saveJob(job) {
  job.updated_at = new Date().toISOString();
  const jobs = await store.jobs();
  const index = jobs.findIndex(item => item.id === job.id);
  if (index < 0) jobs.unshift(job); else jobs[index] = job;
  await store.saveJobs(jobs.slice(0, 500));
  return job;
}

async function runResearchJob(request) {
  const source = request.source ?? 'own';
  if (!['own', 'favorites', 'provided'].includes(source)) throw new ServiceError(400, 'INVALID_PARAM', 'source 只允许 own/favorites/provided');
  const keywords = parseKeywords(request.keywords);
  const limit = parseLimit(request.limit);
  const timeRange = source === 'provided'
    ? { start: '0', end: '0', unit: 'provided', source: 'provided' }
    : parseTimeRange(request.time_range, source);
  const referenceItems = Array.isArray(request.reference_items) ? request.reference_items.slice(0, 30).map(item => scrub(item)) : [];
  if (source === 'provided' && !referenceItems.length) throw new ServiceError(400, 'INVALID_PARAM', 'source=provided 时必须提供 reference_items');
  const enrichTranscript = source === 'own' && request.enrich_transcript !== false;
  const transcriptLimit = Math.min(Math.max(Number(request.transcript_limit ?? 3), 0), 5);

  const fingerprint = createHash('sha256').update(JSON.stringify({ source, keywords, timeRange, limit, referenceItems, enrichTranscript, transcriptLimit })).digest('hex');
  const jobs = await store.jobs();
  const duplicate = jobs.find(job => job.fingerprint === fingerprint && Date.now() - Date.parse(job.created_at) < 10 * 60_000 && ['queued', 'running', 'succeeded'].includes(job.status));
  if (duplicate) return { ...duplicate, duplicate: true };

  const job = {
    id: newId(),
    type: 'material_pack',
    status: 'queued',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    request: { source, keywords, time_range: timeRange, limit, reference_item_count: referenceItems.length, enrich_transcript: enrichTranscript, transcript_limit: transcriptLimit, auto_publish: false },
    fingerprint,
    attempts: 0,
    result: null,
    error: null
  };
  await saveJob(job);
  job.status = 'running';
  await saveJob(job);

  try {
    if (source !== 'provided') {
      await requireAuth(source === 'own' ? ['user.video.list.info'] : ['user.video.engagement.records']);
    }
    let payload;
    if (source === 'own') {
      payload = await withRetry('videoList', { count: String(limit), minTime: timeRange.start, maxTime: timeRange.end });
    } else if (source === 'favorites') {
      payload = await withRetry('favorites', { count: String(limit), minTime: timeRange.start, maxTime: timeRange.end });
    } else {
      payload = { ok: true, data: referenceItems };
    }
    const rawItems = extractItems(payload);
    const normalized = rawItems.map(item => normalizeItem(item, {
      command: source === 'own' ? 'video list' : (source === 'favorites' ? 'user favorites' : 'caller-provided'),
      scope: source === 'own' ? 'user.video.list.info' : (source === 'favorites' ? 'user.video.engagement.records' : 'external'),
      queried_at: new Date().toISOString()
    }));
    const filtered = normalized.filter(item => matchesKeywords(item, keywords)).slice(0, limit);
    const deduped = dedupeItems(filtered);
    const warnings = [];
    if (source !== 'provided' && !rawItems.length) warnings.push('CLI 响应中没有可识别的作品列表；未生成虚构条目。');
    if (!filtered.length && keywords.length) warnings.push('本次结果没有命中关键词；未放宽条件或伪造素材。');
    if (enrichTranscript && transcriptLimit > 0) {
      for (const item of deduped.items.slice(0, transcriptLimit)) {
        if (item.transcript || !item.item_id || !/^\d+$/.test(item.item_id)) continue;
        try {
          const textPayload = await withRetry('videoText', { videoId: item.item_id });
          const text = textPayload?.data?.data?.high_quality_text;
          if (text) {
            item.transcript = String(text).slice(0, 20000);
            item.data_availability.transcript = 'video_text';
            item.provenance.transcript_command = 'video text';
          }
        } catch (error) {
          warnings.push(`作品 ${item.item_id} 文本获取失败：${error.code}`);
        }
      }
    }
    const pack = buildMaterialPack({
      keyword: keywords.join(' / '),
      source,
      timeRange,
      limit,
      normalizedItems: deduped.items,
      dedupe: deduped.removed_count,
      warnings
    });
    job.status = 'succeeded';
    job.result = { pack, raw_item_count: rawItems.length, filtered_item_count: filtered.length };
  } catch (error) {
    job.status = 'failed';
    job.attempts = error.code && RETRYABLE.has(error.code) ? 3 : 1;
    job.error = errorPayload(error).error;
    if (error.code === 'AUTH_REQUIRED' || error.code === 'SCOPE_INSUFFICIENT') {
      job.error.notification = '授权已过期或缺少权限，需要重新扫码；本轮未执行任何业务检索。';
    }
  }
  await saveJob(job);
  return job;
}

async function qrState() {
  try { return JSON.parse(await readFile(path.join(DATA_DIR, 'current-login.json'), 'utf8')); }
  catch { return null; }
}

async function saveQrState(data) {
  const state = {
    status: data.status ?? null,
    qr_image_path: data.qr_image_path ?? null,
    expires_at: data.expires_at ?? null,
    retry_after_seconds: data.retry_after_seconds ?? null,
    interval_seconds: data.interval_seconds ?? null,
    verification_url: data.verification_url ?? null,
    updated_at: new Date().toISOString()
  };
  await writeFile(path.join(DATA_DIR, 'current-login.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  return state;
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function assertPublishPath(input) {
  if (typeof input !== 'string' || !input.trim()) throw new ServiceError(400, 'INVALID_PARAM', 'video_path 不能为空');
  const resolved = path.resolve(input);
  if (resolved !== PUBLISH_DIR && !resolved.startsWith(`${PUBLISH_DIR}${path.sep}`)) {
    throw new ServiceError(400, 'PATH_OUT_OF_SCOPE', '视频文件必须位于服务发布目录内');
  }
  return resolved;
}

async function health() {
  let cli = 'error';
  try { const result = await runCli('version'); cli = result.data?.raw?.includes('version') ? 'ok' : 'error'; }
  catch { cli = 'error'; }
  return {
    ok: true,
    service: 'douyin-service',
    version: '1.0.0',
    at: new Date().toISOString(),
    cli: { status: cli, identity: cliIdentity() },
    publish: { supported: false, reason: '官方 CLI 1.0.12 没有上传/发布命令' }
  };
}

async function route(req, res, url) {
  const { pathname } = url;
  const method = req.method ?? 'GET';

  if (method === 'GET' && (pathname === '/health' || pathname === '/api/douyin/v1/health')) return send(res, 200, await health());

  if (!authorized(req)) throw new ServiceError(401, 'UNAUTHORIZED', '缺少有效的 X-Douyin-Service-Token');

  if (method === 'GET' && pathname === '/api/douyin/v1/capabilities') return send(res, 200, { ok: true, data: CAPABILITIES });

  if (method === 'GET' && pathname === '/api/douyin/v1/cli/version') {
    const version = await runCli('version');
    const update = await runCli('updateCheck');
    return send(res, 200, { ok: true, data: { version: version.data.raw, update: scrub(update.data), identity: cliIdentity() } });
  }

  if (method === 'GET' && pathname === '/api/douyin/v1/auth/status') return send(res, 200, { ok: true, data: await currentAuth() });

  if (method === 'POST' && pathname === '/api/douyin/v1/auth/login/begin') {
    const payload = await runCli('authBegin');
    const state = await saveQrState(payload.data ?? {});
    return send(res, 200, {
      ok: true,
      data: {
        status: state.status,
        qr_image_path: state.qr_image_path,
        qr_endpoint: '/api/douyin/v1/auth/qr.png',
        expires_at: state.expires_at,
        retry_after_seconds: state.retry_after_seconds,
        interval_seconds: state.interval_seconds,
        verification_url: state.status === 'pending' ? state.verification_url : null
      }
    });
  }

  if (method === 'GET' && pathname === '/api/douyin/v1/auth/qr.png') {
    const state = await qrState();
    if (!state?.qr_image_path) throw new ServiceError(404, 'QR_NOT_FOUND', '当前没有可展示的二维码');
    const file = path.resolve(state.qr_image_path);
    const info = await stat(file);
    if (!file.toLowerCase().endsWith('.png') || info.size > 200_000) throw new ServiceError(409, 'QR_INVALID', '二维码文件不符合预期');
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': info.size, 'Cache-Control': 'no-store' });
    createReadStream(file).pipe(res);
    return;
  }

  if (method === 'POST' && pathname === '/api/douyin/v1/auth/login/complete') {
    const payload = await runCli('authComplete');
    if (payload.data?.status !== 'success') await saveQrState(payload.data ?? {});
    return send(res, 200, { ok: true, data: { status: payload.data?.status ?? 'unknown', auth: await currentAuth(), retry_after_seconds: payload.data?.retry_after_seconds ?? null } });
  }

  if (method === 'POST' && pathname === '/api/douyin/v1/auth/logout') {
    const input = await body(req);
    if (input.confirm !== true) throw new ServiceError(400, 'CONFIRM_REQUIRED', '退出登录需要 confirm=true');
    const payload = await runCli('authLogout');
    return send(res, 200, { ok: true, data: { logged_out: true, cli: scrub(payload.data), auth: await currentAuth() } });
  }

  if (method === 'POST' && pathname === '/api/douyin/v1/videos/list') {
    const input = await body(req);
    await requireAuth(['user.video.list.info']);
    const payload = await withRetry('videoList', {
      count: String(input.count ?? 10),
      minTime: String(input.min_time ?? 0),
      maxTime: String(input.max_time ?? Date.now())
    });
    return send(res, 200, { ok: true, data: scrub(payload.data), normalized_items: extractItems(payload).map(item => normalizeItem(item, { command: 'video list', scope: 'user.video.list.info' })) });
  }

  if (method === 'POST' && pathname === '/api/douyin/v1/videos/text') {
    const input = await body(req);
    await requireAuth(['user.video.engagement.records']);
    const payload = await withRetry('videoText', { videoId: String(input.video_id ?? '') });
    return send(res, 200, { ok: true, data: scrub(payload.data) });
  }

  if (method === 'POST' && pathname === '/api/douyin/v1/favorites') {
    const input = await body(req);
    await requireAuth(['user.video.engagement.records']);
    const nowUs = Date.now() * 1000;
    const payload = await withRetry('favorites', {
      count: String(input.count ?? 10),
      minTime: String(input.min_time ?? 0),
      maxTime: String(input.max_time ?? nowUs)
    });
    return send(res, 200, { ok: true, data: scrub(payload.data) });
  }

  if (method === 'POST' && (pathname === '/api/douyin/v1/research/material-pack' || pathname === '/webhook/douyin-material-pack')) {
    const input = await body(req);
    const job = await runResearchJob(input);
    return send(res, 200, { ok: true, data: job });
  }

  if (method === 'GET' && pathname === '/api/douyin/v1/research/search') {
    throw new ServiceError(501, 'UNSUPPORTED_CAPABILITY', '当前官方 CLI 不支持抖音内容关键词搜索', {
      alternative: '使用 source=own/favorites 的素材包接口，或由调用方传入真实参考条目。',
      capability: CAPABILITIES.items.find(item => item.id === 'content_search')
    });
  }

  if (method === 'GET' && pathname === '/api/douyin/v1/jobs') {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 100), 500);
    return send(res, 200, { ok: true, data: (await store.jobs()).slice(0, limit) });
  }

  const jobMatch = pathname.match(/^\/api\/douyin\/v1\/jobs\/([a-f0-9-]+)$/);
  if (method === 'GET' && jobMatch) {
    const job = await findJob(jobMatch[1]);
    if (!job) throw new ServiceError(404, 'JOB_NOT_FOUND', '任务不存在');
    return send(res, 200, { ok: true, data: job });
  }

  if (method === 'GET' && pathname === '/api/douyin/v1/tasks') return send(res, 200, { ok: true, data: await store.tasks() });

  if (method === 'POST' && pathname === '/api/douyin/v1/tasks') {
    const input = await body(req);
    const cron = String(input.cron ?? '').trim();
    if (!/^(\S+\s+){4,5}\S+$/.test(cron)) throw new ServiceError(400, 'INVALID_PARAM', 'cron 需要 5 或 6 个字段');
    const task = {
      id: newId(), name: String(input.name ?? '未命名定时素材任务').slice(0, 120), cron,
      enabled: input.enabled !== false,
      auto_publish: false,
      request: { source: input.source ?? 'own', keywords: parseKeywords(input.keywords), limit: parseLimit(input.limit), time_range: input.time_range ?? {} },
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_run_at: null, last_job_id: null, last_status: null
    };
    const tasks = await store.tasks();
    tasks.unshift(task);
    await store.saveTasks(tasks.slice(0, 200));
    return send(res, 201, { ok: true, data: task });
  }

  const taskRun = pathname.match(/^\/api\/douyin\/v1\/tasks\/([a-f0-9-]+)\/run$/);
  if (method === 'POST' && taskRun) {
    const tasks = await store.tasks();
    const task = tasks.find(item => item.id === taskRun[1]);
    if (!task) throw new ServiceError(404, 'TASK_NOT_FOUND', '定时任务不存在');
    const job = await runResearchJob({ ...task.request, source: task.request.source, auto_publish: false });
    task.last_run_at = new Date().toISOString();
    task.last_job_id = job.id;
    task.last_status = job.status;
    task.updated_at = new Date().toISOString();
    await store.saveTasks(tasks);
    return send(res, 200, { ok: true, data: { task, job } });
  }

  if (method === 'POST' && pathname === '/api/douyin/v1/publish/preview') {
    const input = await body(req);
    const file = assertPublishPath(input.video_path);
    const info = await stat(file);
    if (!info.isFile()) throw new ServiceError(400, 'INVALID_PARAM', 'video_path 不是文件');
    const hash = await hashFile(file);
    const preview = {
      preview_id: randomUUID(),
      created_at: new Date().toISOString(),
      file: { name: path.basename(file), size_bytes: info.size, sha256: hash, modified_at: info.mtime.toISOString() },
      project_id: input.project_id ?? null,
      title: String(input.title ?? '').slice(0, 300),
      ai_generated_content_label: input.ai_generated_content_label === true,
      checklist: {
        video_in_allowlisted_directory: true,
        file_readable: true,
        ai_generated_content_label: input.ai_generated_content_label === true,
        official_cli_publish_command_available: false,
        user_confirmation_required: true
      },
      publish_supported: false,
      confirmed: false,
      dry_run_only: true,
      next_action: '人工在抖音官方渠道发布，并回填发布记录；不得调用非官方接口。'
    };
    return send(res, 200, { ok: true, data: preview });
  }

  if (method === 'POST' && pathname === '/api/douyin/v1/publish/confirm') {
    const input = await body(req);
    throw new ServiceError(501, 'UNSUPPORTED_CAPABILITY', '当前官方 CLI 不支持视频上传/发布，未执行任何投稿', {
      received_confirm: input.confirm === true,
      preview_id: input.preview_id ?? null,
      reason: CAPABILITIES.items.find(item => item.id === 'upload_publish').note
    });
  }

  if (method === 'GET' && pathname === '/api/douyin/v1/publish/records') return send(res, 200, { ok: true, data: await store.publish() });

  const metricsMatch = pathname.match(/^\/api\/douyin\/v1\/works\/(\d+)\/metrics$/);
  if (method === 'GET' && metricsMatch) {
    const itemId = metricsMatch[1];
    await requireAuth(['user.video.list.info']);
    const payload = await withRetry('videoList', { count: '30', minTime: '0', maxTime: String(Date.now()) });
    const items = extractItems(payload).map(item => normalizeItem(item, { command: 'video list', scope: 'user.video.list.info' }));
    const found = items.find(item => item.item_id === itemId || item.item_id_numeric_field === itemId);
    if (!found) throw new ServiceError(404, 'WORK_NOT_FOUND', '本人作品列表中未找到该作品', {
      note: 'video text 只能查自己的作品；数据回收同样仅限已授权账号可见的作品。'
    });
    return send(res, 200, {
      ok: true,
      data: {
        item_id: itemId,
        metrics: found.metrics,
        data_availability: found.data_availability.metrics,
        source: 'video list / ItemInfo.StatisticsInfo',
        log_id: payload?.data?.log_id ?? null,
        queried_at: new Date().toISOString()
      }
    });
  }

  if (method === 'GET' && pathname === '/api/douyin/v1/comments') {
    throw new ServiceError(501, 'UNSUPPORTED_CAPABILITY', '当前官方 CLI 不提供评论读取命令');
  }

  throw new ServiceError(404, 'NOT_FOUND', '接口不存在');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
  const origin = req.headers.origin;
  const headers = {};
  if (origin && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Headers'] = 'content-type,x-douyin-service-token,x-worker-key';
    headers['Access-Control-Allow-Methods'] = 'GET,POST,OPTIONS';
  }
  if (req.method === 'OPTIONS') { res.writeHead(204, headers); res.end(); return; }
  try { await route(req, res, url); }
  catch (error) {
    const status = error instanceof ServiceError ? error.status : 500;
    if (!res.headersSent) send(res, status, errorPayload(error), headers);
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(JSON.stringify({
    ok: true, service: 'douyin-service', host: HOST, port: PORT,
    module_root: MODULE_ROOT, config_dir: CONFIG_DIR, publish_dir: PUBLISH_DIR,
    token_file: path.join(DATA_DIR, 'service.token'),
    started_at: new Date().toISOString()
  }));
});
