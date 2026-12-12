import http from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile, stat, unlink } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { execFile } from 'node:child_process';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { chat, createPipeline, request } from './pipeline.mjs';
import { stages } from './workflow.mjs';
import { openDatabase, tableCounts, createSealer, fail, getRecord, listRecords, appendEvent, insertVersioned, saveVersioned, readRev, listStateEvents, transaction, armEventWriteFailure } from './db.mjs';
import { modelApi, resolveAgentConfig, freezeModelSnapshot, getBinding } from './models.mjs';
import { modelMigrationApi } from './modelMigration.mjs';
import { projectApi, productionPlanInput, productionPlanBundle } from './projects.mjs';
import {
  DIRECTOR_PLAN_FORMAT, isDirectorPlanRecord,
  buildManualDirectorPlan, applyManualPlanEdits, validateDirectorPlan,
  normalizeVoiceMap, normalizeSoundDesign, normalizeDialogueConfig,
} from './planSupport.mjs';
import { createReviewDesk } from './reviewDesk/index.mjs';
import { timelineAnchors, timelineAnchorsFromPlan, normalizeLines, scheduleTimeline, computeRecommendedShotExtensions } from './audio.mjs';
import { getSupportedVoiceCapabilities, VOICE_PRESETS, TTS_DEFAULTS, synthesizeLine, synthesizeAll, sha256 as ttsSha256 } from './audio-tts.mjs';
import { listLocalAudioLibrary } from './audio-sfx.mjs';
import { workbenchAudioSummary } from './audio-workbench.mjs';
import { directorApi, requestPlan, directorMcpProbe, directorResult as directorTaskResult, directorDsl } from './directorClient.mjs';
import { assetCatalog, assetDetail, referenceView } from './resourceMeta.mjs';
import { orchestrateStoryPlan } from './storyOrchestrator.mjs';
import { createPreviewQueue } from './previewQueue.mjs';
import { createStateModel } from './state.mjs';
import { createObservability } from './observability/index.mjs';
import { createExecutionLayer } from './execution/index.mjs';
import { createFakePipeline } from './test/fakePipeline.mjs';

const runCommand = promisify(execFile);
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

function resolveTtsEndpoint() {
  const voice = getSetting('voice');
  const url = String(voice?.url || urls.tts || '').trim().replace(/\/+$/, '');
  return { url, model: voice?.model || null };
}

function resolveAuthorizedVoiceSample(sampleRef) {
  const id = typeof sampleRef === 'string' ? sampleRef.trim() : String(sampleRef?.id ?? '').trim();
  if (!id || !uuid.test(id)) throw fail(400, '请选择已标记授权且未归档的 WAV 音色');
  const sample = resource(id);
  if (!sample?.id || sample.suffix !== '.wav' || !sample.voiceAllowed || sample.archived) {
    throw fail(400, '请选择已标记授权且未归档的 WAV 音色');
  }
  return { id: sample.id, name: sample.name, sha256: sample.sha256 };
}

function validateVoiceMapSamples(voiceMap) {
  if (!voiceMap || typeof voiceMap !== 'object') return;
  for (const cfg of Object.values(voiceMap)) {
    if (cfg?.voiceSampleId) resolveAuthorizedVoiceSample(cfg.voiceSampleId);
  }
}

function persistPlanAudioFields(planRecord, { dialogue, soundDesign } = {}, { expectedRev, eventType = null } = {}) {
  if (!planRecord?.id) return planRecord;
  const hasDialogue = dialogue !== undefined;
  const hasSoundDesign = soundDesign !== undefined;
  if (!hasDialogue && !hasSoundDesign) return planRecord;
  const next = { ...planRecord };
  if (hasDialogue) {
    next.dialogue = dialogue ? normalizeDialogueConfig(dialogue, planRecord.dialogue ?? null) : null;
  }
  if (hasSoundDesign) {
    next.soundDesign = soundDesign ? normalizeSoundDesign(soundDesign) : null;
  }
  next.updatedAt = new Date().toISOString();
  const rev = transaction(db, () => {
    const currentRev = expectedRev !== undefined ? expectedRev : readRev(db, 'plan_versions', planRecord.id);
    const savedRev = saveVersioned(db, 'plan_versions', planRecord.id, next, currentRev);
    if (eventType) {
      appendEvent(db, {
        type: eventType,
        projectId: planRecord.projectId,
        planId: planRecord.id,
        versionId: planRecord.id,
        status: next.status,
        actor: 'studio.server',
        detail: {
          hasVoiceMap: Boolean(next.dialogue?.voiceMap),
          hasVoiceSample: Boolean(next.dialogue?.voiceSample),
          hasSoundDesign: Boolean(next.soundDesign),
          rev: savedRev,
        },
      });
    }
    return savedRev;
  });
  return { ...next, rev };
}

async function measurePlanAudio(plan, overrides = {}) {
  let timeline;
  if (isDirectorPlanRecord(plan)) {
    timeline = timelineAnchorsFromPlan(plan.plan, plan.timeline, {
      fps: plan.timeline?.fps ?? 30,
      binding: plan.binding,
    });
  } else if (plan?.dsl?.timeline?.length) {
    timeline = timelineAnchors(plan.dsl, { fps: plan.dsl?.project?.fps ?? 30 });
  } else {
    throw fail(400, '方案缺少可用时间轴，无法预检配音时长');
  }

  const baseDialogue = plan.dialogue ?? {};
  const overrideDialogue = overrides.dialogue && typeof overrides.dialogue === 'object' ? overrides.dialogue : {};
  const rawLines = Array.isArray(overrides.lines)
    ? overrides.lines
    : (Array.isArray(overrideDialogue.lines) ? overrideDialogue.lines : (Array.isArray(baseDialogue.lines) ? baseDialogue.lines : []));
  const lineAnchors = Array.isArray(overrides.lineAnchors)
    ? overrides.lineAnchors
    : (Array.isArray(overrideDialogue.lineAnchors) ? overrideDialogue.lineAnchors : (Array.isArray(baseDialogue.lineAnchors) ? baseDialogue.lineAnchors : null));
  const voiceInstruction = String(overrides.voice ?? overrideDialogue.voice ?? baseDialogue.voice ?? '请以自然的普通话叙述。');
  const voiceMap = overrides.voiceMap !== undefined
    ? normalizeVoiceMap(overrides.voiceMap)
    : (overrideDialogue.voiceMap !== undefined ? normalizeVoiceMap(overrideDialogue.voiceMap) : (baseDialogue.voiceMap ?? null));
  const voiceSample = overrides.voiceSample !== undefined
    ? overrides.voiceSample
    : (overrideDialogue.voiceSample !== undefined ? overrideDialogue.voiceSample : (baseDialogue.voiceSample ?? null));

  const entries = normalizeLines(rawLines);
  if (Array.isArray(lineAnchors)) {
    for (let index = 0; index < entries.length; index += 1) {
      const keyName = lineAnchors[index];
      if (!keyName || entries[index].shotId || entries[index].kind === 'designed_pause') continue;
      const shot = timeline.shots.find(item => item.id === keyName);
      if (shot) {
        entries[index].shotId = keyName;
        entries[index].startFrame = shot.startFrame;
        continue;
      }
      const event = timeline.events.find(item => item.id === keyName);
      if (event) {
        entries[index].shotId = event.shotId;
        entries[index].startFrame = event.startFrame;
      }
    }
  }

  if (!entries.length) {
    return {
      ok: true,
      planId: plan.id,
      totalDurationSec: timeline.duration,
      fps: timeline.fps,
      lineCount: 0,
      cues: [],
      takes: [],
      overflows: [],
      recommendedExtensions: [],
      issues: [],
      recommendations: [],
    };
  }

  const spokenEntries = entries.filter(item => item.kind !== 'designed_pause');
  let takes;
  let takesReport = [];
  if (spokenEntries.length) {
    const { url: ttsUrl, model: ttsModel } = resolveTtsEndpoint();
    if (!ttsUrl) throw fail(503, 'TTS 服务未配置，请先在环境变量 STUDIO_TTS 或系统设置中配置配音服务');
    const cacheDir = join(runtime, 'video', 'audio', 'cache');
    await mkdir(cacheDir, { recursive: true });
    const sampleCache = new Map();
    const globalSampleId = typeof voiceSample === 'string' ? voiceSample : (voiceSample?.id ?? null);
    if (globalSampleId) resolveAuthorizedVoiceSample(globalSampleId);
    validateVoiceMapSamples(voiceMap);
    const referenceResolver = async (entry) => {
      const targetId = (entry.speaker && voiceMap?.[entry.speaker]?.voiceSampleId) || globalSampleId;
      if (!targetId) return null;
      if (sampleCache.has(targetId)) return sampleCache.get(targetId);
      const buf = await readFile(join(runtime, 'uploads', `${targetId}.wav`)).catch(err => {
        if (err.code === 'ENOENT') throw fail(404, `授权音色样本文件 ${targetId}.wav 不存在`);
        throw err;
      });
      sampleCache.set(targetId, buf);
      return buf;
    };
    try {
      const synth = await synthesizeAll({
        entries,
        url: ttsUrl,
        voiceMap,
        defaultVoice: { instruction: voiceInstruction },
        model: ttsModel,
        referenceResolver,
        cacheDir,
        retries: 0,
      });
      takes = synth.takes;
      takesReport = synth.report.map(({ buffer, ...rest }) => rest);
    } catch (error) {
      const msg = String(error?.message ?? error);
      const isConnErr = /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|TimeoutError|abort/i.test(msg);
      const err = fail(error.status ?? (isConnErr ? 503 : 502), `TTS 预检失败：${msg}`);
      err.code = isConnErr ? 'TTS_UNAVAILABLE' : 'TTS_ERROR';
      throw err;
    }
  } else {
    takes = entries.map(() => null);
    takesReport = entries.map(item => ({ line: item.index, kind: item.kind, origin: 'designed_pause', duration: null, file: null }));
  }

  const scheduled = scheduleTimeline({ lines: entries, takes, timeline, duration: timeline.duration });
  const recommendedExtensions = computeRecommendedShotExtensions(scheduled.overflows, timeline);
  const recommendations = [
    ...scheduled.overflows.flatMap(ov => ov.recommendations ?? []),
    ...recommendedExtensions.map(ext => `建议将镜头 ${ext.shotId} 从 ${ext.currentFrames} 帧延长至 ${ext.recommendedFrames} 帧`),
  ];
  return {
    ok: scheduled.overflows.length === 0,
    planId: plan.id,
    totalDurationSec: timeline.duration,
    fps: timeline.fps,
    lineCount: entries.length,
    cues: scheduled.cues,
    takes: takesReport,
    overflows: scheduled.overflows,
    recommendedExtensions,
    issues: scheduled.issues,
    recommendations: [...new Set(recommendations)],
  };
}

function modelSummary(config = {}) {
  const summary = {};
  for (const role of ['director', 'reviewer', 'video_reviewer']) {
    const item = config?.[role];
    if (!item) continue;
    summary[role] = {
      agentRole: role,
      providerId: item.providerId ?? null,
      providerName: item.providerName ?? null,
      modelId: item.modelId ?? null,
      providerModelName: item.providerModelName ?? item.model ?? null,
      modelVersion: item.modelVersion ?? null,
      configVersion: item.configVersion ?? null,
      modelConfigVersion: item.modelConfigVersion ?? null,
      capabilities: item.capabilities ?? null,
      params: item.params ?? null,
      paramsApplied: item.paramsApplied ?? null,
      paramsSkipped: item.paramsSkipped ?? null,
      budget: item.budget ?? null,
      probe: item.probe ?? null,
      configSnapshotId: item.configSnapshotId ?? item.snapshot?.hash ?? null,
      snapshot: item.snapshot ?? null,
    };
  }
  return summary;
}

function liveModelConfig(bound) {
  const snapshot = freezeModelSnapshot(bound);
  return {
    url: bound.url,
    model: bound.model,
    key: bound.key ? sealer.seal(bound.key) : '',
    modelId: bound.modelId, providerId: bound.providerId, providerName: bound.providerName,
    providerModelName: bound.providerModelName, providerProtocol: bound.providerProtocol,
    modelVersion: bound.modelVersion,
    agentRole: bound.agentRole, role: bound.role,
    configVersion: bound.configVersion, modelConfigVersion: bound.modelConfigVersion,
    capabilities: bound.capabilities ?? null,
    params: bound.params ?? null,
    body: bound.body ?? null,
    paramsApplied: bound.paramsApplied ?? null,
    paramsSkipped: bound.paramsSkipped ?? null,
    timeoutMs: bound.timeoutMs ?? null,
    contextWindowTokens: bound.contextWindowTokens ?? null,
    maxOutputTokens: bound.maxOutputTokens ?? null,
    budget: bound.budget ?? null,
    probe: bound.probe ?? null,
    requiredCapabilities: bound.requiredCapabilities ?? null,
    optionalCapabilities: bound.optionalCapabilities ?? null,
    snapshot,
    configSnapshotId: snapshot.hash,
  };
}

function stageModelRef(config, stage) {
  const role = stage === 'direct' ? 'director' : stage === 'review' ? 'reviewer' : null;
  const item = role ? config?.[role] : null;
  if (!item) return null;
  return {
    agentRole: role,
    providerId: item.providerId ?? null,
    modelId: item.modelId ?? null,
    providerModelName: item.providerModelName ?? item.model ?? null,
    configVersion: item.configVersion ?? null,
    configSnapshotId: item.configSnapshotId ?? item.snapshot?.hash ?? null,
  };
}

function clean(job) {
  const { config, ...publicJob } = job;
  return {
    ...publicJob,
    models: modelSummary(config),
    // 历史重试只暴露各批次的模型摘要，不暴露任何凭据（config 内含 sealed key，禁止外传）。
    configHistory: Array.isArray(job.configHistory)
      ? job.configHistory.map(entry => ({ ...entry, config: undefined, models: entry.models ?? modelSummary(entry.config) }))
      : [],
  };
}

function readJob(id) {
  const row = db.prepare('SELECT record, rev FROM jobs WHERE id=?').get(id);
  if (!row) throw fail(404, '任务不存在');
  const job = JSON.parse(row.record);
  job.rev = Number(row.rev ?? 0);
  return job;
}

/** 唯一任务写入原语：已有记录走 rev CAS；新记录 rev=0。禁止直接 UPDATE jobs.record。 */
function store(job, expectedRev) {
  job.updated = new Date().toISOString();
  const row = db.prepare('SELECT rev FROM jobs WHERE id=?').get(job.id);
  if (!row) {
    insertVersioned(db, 'jobs', job.id, job);
    return 0;
  }
  const rev = saveVersioned(db, 'jobs', job.id, job, expectedRev ?? job.rev ?? 0);
  job.rev = rev;
  return rev;
}

/** 状态写入与事件追加必须在同一 SQLite 事务提交；失败一起回滚，不留下“状态已变但无事件”。 */
function commitJob(job, expectedRev, events = []) {
  return transaction(db, () => {
    const rev = store(job, expectedRev);
    for (const event of events) appendEvent(db, typeof event === 'function' ? event(rev) : event);
    return rev;
  });
}

/**
 * 读修复：queued/running 长时间没有推进 → interrupted。
 * 只在“读”入口显式调用；CAS 失败说明另一写入刚发生，重新读取返回最新值，不覆盖。
 */
function reapStalled(job) {
  const elapsed = Date.now() - Date.parse(job.updated);
  const allowance = job.status === 'queued' ? 120000 : 90000;
  if (!['queued', 'running'].includes(job.status) || active.has(job.id) || elapsed <= allowance) return job;
  const previous = job.status;
  job.status = 'interrupted';
  job.error = 'n8n 长时间没有推进任务，已保留完成步骤';
  for (const stage of Object.values(job.stages ?? {})) if (stage?.status === 'running') stage.status = 'interrupted';
  try {
    commitJob(job, job.rev, [{
      type: 'job.interrupted', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
      versionId: job.input?.planVersionId ?? null, jobId: job.id, executionId: job.execution ?? null,
      status: job.status, errorCode: 'STALE_EXECUTION', actor: 'studio.reaper',
      detail: { reason: 'idle_timeout', previousStatus: previous, allowanceMs: allowance },
    }]);
    return job;
  } catch (error) {
    if (error.code === 'STATE_CONFLICT') return readJob(job.id);
    throw error;
  }
}

function loadJob(id) {
  return reapStalled(readJob(id));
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
for (const row of db.prepare('SELECT id FROM jobs').all()) {  const job = readJob(row.id);
  if (!['running', 'queued'].includes(job.status)) continue;
  const previous = job.status;
  job.status = 'interrupted';
  for (const stage of Object.values(job.stages ?? {})) if (stage.status === 'running') stage.status = 'interrupted';
  job.error = '服务曾重启，已保留完成步骤，可从中断处重跑';
  commitJob(job, job.rev, [{
    type: 'job.interrupted', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
    versionId: job.input?.planVersionId ?? null, jobId: job.id, executionId: job.execution ?? null,
    status: 'interrupted', errorCode: 'SERVICE_RESTART', actor: 'studio.startup',
    detail: { previousStatus: previous },
  }]);
}

const fakePipeline = String(process.env.STUDIO_TEST_PIPELINE ?? '') === 'fake';

// T1-2 统一读模型。STUDIO_STATE_MODEL=legacy 时新接口整组关闭，旧 /api/jobs 与方案接口不受影响。
const stateModel = createStateModel({ db, runtime, project });

// T1-3 可观测性：调用明细与诊断投影。只读业务状态，不做生产状态权威。
const observability = createObservability({ db, state: stateModel, runtime });
// 统一执行层：业务阶段只发 ExecutionRequest，供应商差异在各适配器内消化。
const execution = createExecutionLayer({ telemetry: observability });

const pipeline = fakePipeline ? createFakePipeline({ runtime }) : createPipeline({ runtime, project, urls, key, telemetry: observability, execution, lookup(job, node) {
  const config = job.config[node] ?? {};
  return { ...config, key: sealer.open(config.key) };
} });

// n8n / 调度适配器入口：容器内走 host.docker.internal，宿主机直连则回退 127.0.0.1。
const OPS_BASE = process.env.STUDIO_OPS ?? 'http://host.docker.internal:8788';
const OPS_FALLBACK = process.env.STUDIO_OPS_FALLBACK ?? 'http://127.0.0.1:8788';
const W2_WEBHOOK = process.env.STUDIO_N8N_W2 ?? 'http://n8n:5678/webhook/ai3/w2';

async function opsToken() {
  for (const candidate of [process.env.STUDIO_OPS_TOKEN_FILE, join(project, '06_n8n调度', 'data', 'ops.token'), join(runtime, 'ops.token')].filter(Boolean)) {
    const value = await readFile(candidate, 'utf8').catch(() => '');
    if (value.trim()) return value.trim();
  }
  throw fail(503, '调度适配器令牌不可用：请先在 06_n8n调度 启动调度适配器');
}

async function opsRequest(method, path, payload) {
  const token = await opsToken();
  let lastError;
  for (const base of [OPS_BASE, OPS_FALLBACK]) {
    try {
      const response = await fetch(`${base}${path}`, {
        method, headers: { 'content-type': 'application/json', 'x-ops-key': token },
        body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(30000),
      });
      const text = await response.text();
      let body = {};
      try { body = text ? JSON.parse(text) : {}; } catch { body = { error: text.slice(0, 300) }; }
      if (!response.ok) {
        const error = fail(response.status, body.error ?? `调度适配器 HTTP ${response.status}`);
        error.code = body.code ?? `OPS_HTTP_${response.status}`;
        throw error;
      }
      return body;
    } catch (error) {
      if (error.status) throw error;
      lastError = error;
    }
  }
  throw fail(503, `调度适配器不可达：${String(lastError?.message ?? '').slice(0, 200)}`);
}

// 审片台：只读 Studio 业务权威 + 唯一写点 Ops W5 confirm；返工生成子方案，不覆盖父版本。
const reviewDesk = createReviewDesk({
  db, runtime, project, state: stateModel, readJob, commitJob, startJob: start, projectApi,
});

const previewQueue = createPreviewQueue({
  db,
  runtime,
  getRenderUrl: () => urls.render,
  key,
});

function previewPlan(planId) {
  const entry = previewQueue.enqueue(planId);
  // 后台异常已在 previewQueue 内部消化并写入 plan.preview.status='failed'，这里再挂兜底避免未捕获异常。
  entry.promise.catch(() => null);
  return entry;
}

function triggerAutoPreview(planId) {
  try {
    return previewPlan(planId);
  } catch {
    return null;
  }
}

/** 把工作台的导演模型绑定转成导演服务 /v1/plans|/v1/tasks 的 modelConfig；未绑定或未就绪由 resolveAgentConfig 明确阻断。 */
function directorModelConfig(override) {
  const bound = resolveAgentConfig(db, sealer, 'director', override);
  if (!bound) return null;
  // 执行策略由真实探测决定：mcp-agent 走 ACP + Python MCP 适配层；native-tools 保持原样。
  const strategy = bound.executionStrategy ?? null;
  const mcpMode = strategy === 'mcp-agent';
  const doubao = bound.doubao ?? null;
  const efforts = Array.isArray(doubao?.efforts) && doubao.efforts.length ? doubao.efforts : [];
  const requestedEffort = bound.params?.effort ?? bound.params?.reasoningEffort ?? null;
  const effort = mcpMode
    ? (requestedEffort && (!efforts.length || efforts.includes(requestedEffort))
      ? requestedEffort
      : (doubao?.defaultEffort ?? 'low'))
    : undefined;
  return {
    providerId: bound.providerId ?? undefined,
    providerName: bound.providerName ?? undefined,
    modelId: bound.modelId ?? undefined,
    configVersion: bound.configVersion ?? undefined,
    configSnapshotId: freezeModelSnapshot(bound).hash,
    // 导演服务在宿主机运行：容器内登记的 host.docker.internal 需要换回回环地址。
    baseUrl: String(bound.url ?? '').replace('host.docker.internal', '127.0.0.1').replace('://localhost', '://127.0.0.1'),
    modelName: mcpMode ? (doubao?.cliModelId ?? bound.providerModelName ?? bound.model) : (bound.providerModelName ?? bound.model),
    contextWindowTokens: bound.contextWindowTokens ?? undefined,
    params: { ...(bound.params ?? {}), ...(effort ? { effort } : {}) },
    capabilities: bound.capabilities ?? undefined,
    budget: bound.budget ?? undefined,
    apiKey: bound.key || undefined,
    // mode 只对 mcp 生效：不传时导演服务沿用自身 defaultMode，避免改变既有行为。
    ...(mcpMode ? { mode: 'mcp' } : {}),
    executionStrategy: strategy,
  };
}

async function readAssetIndexSafe() {
  const raw = await readFile(join(runtime, 'asset-index.json'), 'utf8').catch(() => null);
  return raw ? JSON.parse(raw) : null;
}

async function readCapabilitiesSafe() {
  const raw = await readFile(join(project, 'engine-capabilities.json'), 'utf8').catch(() => null);
  return raw ? JSON.parse(raw) : null;
}

/**
 * 场景/角色几何：从资产描述符读 ground_y、walk_bounds、obstacles 与角色 bounds。
 * 只服务工作台侧校验，读不到就返回空表（不做几何判定，保持旧行为）。
 */
async function readSceneGeometry(assetIndex) {
  const entries = assetIndex?.assets && typeof assetIndex.assets === 'object' ? Object.values(assetIndex.assets) : [];
  const scenes = {};
  const characters = {};
  // 索引里是宿主绝对路径；容器里描述符挂在 STUDIO_ASSET_ROOT（/assets），按 .../assets/ 之后重定位。
  const assetRoot = (process.env.STUDIO_ASSET_ROOT ?? '').trim();
  const relocate = (path) => {
    if (!assetRoot || !path) return null;
    const tail = String(path).replaceAll('\\', '/').split('/assets/')[1];
    return tail ? join(assetRoot, tail) : null;
  };
  await Promise.all(entries.map(async (item) => {
    if (!item?.descriptor_path || (item.kind !== 'scene' && item.kind !== 'character')) return;
    let descriptor = null;
    for (const candidate of [item.descriptor_path, relocate(item.descriptor_path)].filter(Boolean)) {
      try { descriptor = JSON.parse(await readFile(candidate, 'utf8')); break; } catch { /* 换下一个候选路径 */ }
    }
    if (!descriptor) return;
    if (item.kind === 'scene' && descriptor.scene) {
      scenes[item.ref] = {
        groundY: descriptor.scene.ground_y,
        walkBounds: descriptor.scene.walk_bounds ?? null,
        obstacles: Array.isArray(descriptor.scene.obstacles) ? descriptor.scene.obstacles : [],
      };
    } else if (item.kind === 'character' && descriptor.bounds) {
      characters[item.ref] = {
        ...descriptor.bounds,
        actions: Array.isArray(descriptor.actions) ? descriptor.actions.map(action => String(action?.id ?? '')).filter(Boolean) : null,
      };
    }
  }));
  return { scenes, characters };
}

function ingestPlanModelCalls({ calls, modelConfig, traceId, projectId = null, planId = null, jobId = null }) {
  if (!Array.isArray(calls) || !calls.length) return;
  const nowIso = new Date().toISOString();
  observability.ingest(calls.map(call => ({
    jobId,
    traceId: call.traceId ?? traceId ?? null,
    projectId,
    versionId: planId,
    planId,
    executionId: null,
    stage: 'direct',
    attempt: 1,
    agentRole: 'director',
    providerId: call.providerId ?? modelConfig?.providerId ?? null,
    modelId: call.modelId ?? modelConfig?.modelId ?? null,
    providerModelName: call.serverModel ?? call.modelName ?? modelConfig?.modelName ?? null,
    configSnapshotId: call.configSnapshotId ?? modelConfig?.configSnapshotId ?? null,
    callId: call.callId,
    status: call.status === 'invalid_output' ? 'error' : call.status,
    sent: call.sent !== false,
    httpStatus: call.httpStatus ?? null,
    errorCode: call.status === 'invalid_output' ? 'MODEL_RESPONSE_INVALID'
      : call.status === 'timeout' ? 'MODEL_TIMEOUT'
        : call.status === 'blocked' ? 'MODEL_BUDGET_EXCEEDED'
          : (call.httpStatus >= 400 ? `MODEL_HTTP_${call.httpStatus}` : null),
    errorMessage: call.error ?? null,
    startedAt: nowIso,
    endedAt: nowIso,
    durationMs: call.latencyMs ?? null,
    inputTokens: call.inputTokens ?? null,
    outputTokens: call.outputTokens ?? null,
    totalTokens: call.totalTokens ?? null,
    cachedInputTokens: call.cachedInputTokens ?? null,
    reasoningTokens: call.reasoningTokens ?? null,
    usageSource: call.usageSource ?? 'unknown',
    finishReason: call.finishReason ?? null,
    toolCalls: 0,
  })), { source: 'studio.plan' });
}

function runtimePath(value) {
  const normalized = String(value ?? '').replaceAll('\\', '/');
  const marker = '/.studio-runtime/';
  const at = normalized.indexOf(marker);
  return at >= 0 ? join(runtime, normalized.slice(at + marker.length)) : value;
}

async function previewInfo(id) {
  const manifest = JSON.parse(await readFile(join(runtime, 'jobs', id, 'render-manifest.json'), 'utf8').catch(() => 'null'));
  if (!manifest) return null;
  const frames = manifest.frames ?? {};
  return {
    frames: Number(frames.count ?? manifest.total_frames ?? 0),
    fps: Number(manifest.fps ?? 30),
    duration: Number(((frames.count ?? manifest.total_frames ?? 0) / (manifest.fps ?? 30)).toFixed(3)),
    root: manifest.frames_sha256_root ?? manifest.render?.frames_sha256_root ?? null,
    dir: frames.dir ? runtimePath(frames.dir) : null,
    status: manifest.status ?? null,
  };
}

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

function resourceOverrides() {
  const map = new Map();
  for (const row of db.prepare('SELECT id, record FROM resources WHERE id LIKE ?').all('%@%')) {
    try { map.set(row.id, JSON.parse(row.record)); } catch { /* 忽略损坏行 */ }
  }
  return map;
}

/** 生产素材目录：来源/许可/动作/哈希/预览/审核字段统一由 resourceMeta 适配层生成，并合并本地 SQLite 覆盖字段。 */
async function catalog() {
  return assetCatalog({ runtimeDir: runtime, overrides: resourceOverrides() });
}

const references = () => db.prepare('SELECT record FROM resources WHERE id NOT LIKE ?').all('%@%').map(row => referenceView(JSON.parse(row.record)));

const resources = async (include = 'production') => [
  ...await assetCatalog({ runtimeDir: runtime, include, overrides: resourceOverrides() }),
  ...references(),
];

async function enqueue(job, extraEvents = []) {
  job.status = 'queued';
  job.error = '';
  job.errorCode = null;
  job.dispatch = randomUUID();
  job.execution = null;
  commitJob(job, job.rev, [
    ...extraEvents,
    {
      type: 'job.dispatched', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
      versionId: job.input?.planVersionId ?? null, jobId: job.id, executionId: null, status: 'queued',
      detail: { dispatch: job.dispatch, retryCount: job.retryCount ?? 0, batch: job.batch ?? 1 },
    },
  ]);
  try {
    if (!urls.n8n) throw new Error('没有配置 n8n 入口');
    await request(urls.n8n, { data: { id: job.id, dispatch: job.dispatch }, timeout: 12000 });
  } catch (error) {
    const current = readJob(job.id);
    if (current.status === 'queued' && current.dispatch === job.dispatch) {
      current.status = 'failed';
      current.error = `提交给 n8n 失败：${errorText(error)}`;
      current.errorCode = 'N8N_DISPATCH_FAILED';
      try {
        commitJob(current, current.rev, [{
          type: 'job.stage.failed', projectId: current.input?.projectId ?? null, planId: current.input?.planVersionId ?? null,
          jobId: current.id, executionId: null, stage: null, status: 'failed', errorCode: 'N8N_DISPATCH_FAILED',
          detail: { phase: 'dispatch', message: current.error },
        }]);
      } catch (writeError) {
        if (writeError.code !== 'STATE_CONFLICT') throw writeError;
      }
    }
  }
  return clean(loadJob(job.id));
}

const creating = new Map();

/**
 * 同一项目 + 同一 idempotencyKey 映射到同一任务号；跨项目复用同一个键必须 409。
 * 同时兼容旧版仅按 key 计算的 id，避免升级后同一请求重复建任务。
 */
function idFromKey(value, scope = '') {
  const material = scope ? `${scope}\u0000${value}` : String(value);
  const hex = createHash('sha256').update(material).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function start(input, parent) {
  const scope = typeof input.projectId === 'string' ? input.projectId : '';
  const key = typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim() ? input.idempotencyKey.trim() : null;
  const candidates = key ? [idFromKey(key, scope), ...(scope ? [idFromKey(key)] : [])] : [];
  const existing = candidates.map(candidate => db.prepare('SELECT record FROM jobs WHERE id=?').get(candidate)).find(Boolean);
  if (existing) {
    const record = JSON.parse(existing.record);
    if (scope && record.input?.projectId && record.input.projectId !== scope) {
      throw fail(409, '该幂等键已被其他项目使用，不能跨项目复用任务');
    }
    return Promise.resolve(clean(loadJob(record.id)));
  }
  const id = input.id ?? candidates[0] ?? randomUUID();
  if (!uuid.test(id)) throw fail(400, '任务编号无效');
  if (creating.has(id)) return creating.get(id);
  const creation = createJob(id, input, parent).finally(() => creating.delete(id));
  creating.set(id, creation);
  return creation;
}

async function createJob(id, input, parent) {
  const existingRow = db.prepare('SELECT record FROM jobs WHERE id=?').get(id);
  if (existingRow) {
    const existing = JSON.parse(existingRow.record);
    const requestedProject = typeof input.projectId === 'string' ? input.projectId : null;
    if (requestedProject && existing.input?.projectId && existing.input.projectId !== requestedProject) {
      throw fail(409, '任务号已被其他项目占用，拒绝跨项目复用');
    }
    return clean(loadJob(id));
  }
  const earlyPlan = !parent && !input.mode && typeof input.planVersionId === 'string' && input.planVersionId
    ? getRecord(db, 'plan_versions', input.planVersionId)
    : null;
  const mode = parent?.input.mode ?? (['pilot', 'import', 'plan'].includes(input.mode) ? input.mode : (isDirectorPlanRecord(earlyPlan) ? 'plan' : 'production'));
  const brief = String(input.brief ?? parent?.input.brief ?? input.directorInput?.brief ?? '').trim();
  if ((!brief && mode !== 'import' && mode !== 'plan') || brief.length > 10000) throw fail(400, '请填写 1 至 10000 字的剧本');
  const lines = Array.isArray(input.lines) && input.lines.length
    ? input.lines.map(item => (item && typeof item === 'object'
        ? { ...item, text: String(item.text ?? '').trim() }
        : String(item ?? '').trim()))
      .filter(item => (typeof item === 'string' ? item.length > 0 : item.text.length > 0 || item.kind === 'designed_pause'))
    : String(input.script ?? '').split('\n').map(text => text.trim()).filter(Boolean);
  if (lines.length > 24 || lines.some(line => (typeof line === 'string' ? line : String(line.text ?? '')).length > 250)) {
    throw fail(400, '最多 24 句台词，每句最多 250 字');
  }
  const available = (await catalog()).filter(item => !item.archived);
  const allowed = new Set(available.map(item => item.id));
  const assets = parent?.input.assets ?? (mode === 'pilot' || mode === 'plan' ? [] : [...new Set(Array.isArray(input.assets) ? input.assets : [])]);
  if (!parent && (assets.length > 16 || assets.some(id => !allowed.has(id)))) throw fail(400, '请选择已交付且未归档的素材');
  const starts = Array.isArray(input.starts) ? input.starts : [];
  const tones = Array.isArray(input.tones) ? input.tones.map(tone => String(tone).slice(0, 100)) : [];
  if (starts.length > lines.length || tones.length > lines.length || starts.some(at => at !== undefined && at !== null && (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > 600))) throw fail(400, '配音起点和语气配置无效');
  const outputLayout = input.outputLayout === 'portrait' ? 'portrait' : 'native';
  const value = { mode, brief, assets, lines, starts, tones, outputLayout, voice: String(input.voice ?? '请以自然的普通话叙述。').slice(0, 140),
    assetVersions: available.filter(item => assets.includes(item.id)).map(({ id, sha256 }) => ({ id, sha256 })) };
  if (input.voiceMap && typeof input.voiceMap === 'object') {
    value.voiceMap = normalizeVoiceMap(input.voiceMap);
    validateVoiceMapSamples(value.voiceMap);
  }
  if (typeof input.subtitlePolicy === 'string' && input.subtitlePolicy) value.subtitlePolicy = input.subtitlePolicy;
  if (input.soundDesign && typeof input.soundDesign === 'object') {
    value.soundDesign = normalizeSoundDesign(input.soundDesign) ?? input.soundDesign;
  }
  if (typeof input.audioPolicy === 'string' && input.audioPolicy) value.audioPolicy = input.audioPolicy;
  if (input.audioOverflowPolicy !== undefined && input.audioOverflowPolicy !== null && input.audioOverflowPolicy !== '') {
    if (!['fail', 'report', 'auto_extend'].includes(input.audioOverflowPolicy)) {
      throw fail(400, 'audioOverflowPolicy 必须为 fail、report 或 auto_extend');
    }
    value.audioOverflowPolicy = input.audioOverflowPolicy;
  }
  if (typeof input.compositionPolicy === 'string' && input.compositionPolicy) value.compositionPolicy = input.compositionPolicy;
  if (Array.isArray(input.designSilence)) value.designSilence = input.designSilence;
  if (input.voiceSample) {
    value.voiceSample = resolveAuthorizedVoiceSample(input.voiceSample);
  }
  if (mode === 'import' && !parent) {
    if (!input.dsl || input.dsl.dsl !== 'director-dsl' || !Array.isArray(input.dsl.timeline) || !input.dsl.timeline.length) throw fail(400, '请选择合法的导演 DSL JSON');
    value.dsl = input.dsl;
  }
  if (mode === 'plan' && !parent) {
    if (input.directorInput && typeof input.directorInput === 'object') value.directorInput = input.directorInput;
    value.directorModel = ['none', 'controlled', 'mock', 'local', 'ai'].includes(input.directorModel) ? input.directorModel : 'none';
    value.maxModelCalls = Number.isFinite(input.maxModelCalls) ? Math.max(0, Math.min(8, Number(input.maxModelCalls))) : 3;
    // 人工可指定每句台词的视觉锚点（事件 id 或镜头 id）；null 表示该句不绑定锚点。
    if (Array.isArray(input.lineAnchors)) {
      value.lineAnchors = input.lineAnchors.slice(0, lines.length)
        .map(item => item === null ? null : (typeof item === 'string' ? item : null));
    }
  }
  const modelOverrides = input.modelOverrides && typeof input.modelOverrides === 'object' ? input.modelOverrides : {};
  value.projectId = typeof input.projectId === 'string' && input.projectId ? input.projectId : null;
  value.scriptVersionId = typeof input.scriptVersionId === 'string' && input.scriptVersionId ? input.scriptVersionId : null;
  value.planVersionId = typeof input.planVersionId === 'string' && input.planVersionId ? input.planVersionId : null;
  value.directorTaskId = typeof input.directorTaskId === 'string' && input.directorTaskId ? input.directorTaskId : null;
  value.parentPlanVersionId = typeof input.parentPlanVersionId === 'string' && input.parentPlanVersionId ? input.parentPlanVersionId : null;
  value.modelOverrides = modelOverrides;
  value.budget = input.budget && typeof input.budget === 'object' ? input.budget : null;
  if (value.projectId && !getRecord(db, 'projects', value.projectId)) throw fail(400, '所选项目不存在');
  const scriptRecord = value.scriptVersionId ? getRecord(db, 'script_versions', value.scriptVersionId) : null;
  if (value.scriptVersionId && !scriptRecord) throw fail(400, '所选剧本版本不存在');
  if (scriptRecord && value.projectId && scriptRecord.projectId !== value.projectId) throw fail(400, '剧本版本不属于所选项目');
  if (scriptRecord && !value.projectId) value.projectId = scriptRecord.projectId;
  const planRecord = value.planVersionId ? getRecord(db, 'plan_versions', value.planVersionId) : null;
  if (value.planVersionId && !planRecord) throw fail(400, '所选方案版本不存在');
  if (planRecord && value.projectId && planRecord.projectId !== value.projectId) throw fail(400, '方案版本不属于所选项目');
  if (planRecord && !value.projectId) value.projectId = planRecord.projectId;
  if (value.projectId && !getRecord(db, 'projects', value.projectId)) throw fail(400, '创作版本引用的项目不存在');
  if (planRecord) {
    if (mode === 'plan' && isDirectorPlanRecord(planRecord)) {
      const bundle = productionPlanBundle(db, value.projectId, value.planVersionId, input);
      value.confirmedPlan = true;
      value.planFormat = DIRECTOR_PLAN_FORMAT;
      value.plan = bundle.plan;
      value.binding = bundle.binding;
      value.timeline = bundle.timeline;
      value.validation = bundle.validation;
      value.findings = bundle.findings;
      value.planSha256 = bundle.planSha256;
      value.directorRunId = bundle.directorRunId;
      value.directorInput = value.directorInput ?? bundle.directorInput;
      if (!value.lines.length && bundle.dialogue?.lines?.length) {
        value.lines = bundle.dialogue.lines;
        if (!value.starts.length && Array.isArray(bundle.dialogue.starts)) value.starts = bundle.dialogue.starts;
        if (!value.lineAnchors && Array.isArray(bundle.dialogue.lineAnchors)) value.lineAnchors = bundle.dialogue.lineAnchors;
        if (!input.voice && bundle.dialogue.voice) value.voice = bundle.dialogue.voice;
      }
      if (!value.voiceMap && bundle.dialogue?.voiceMap) {
        value.voiceMap = normalizeVoiceMap(bundle.dialogue.voiceMap);
        validateVoiceMapSamples(value.voiceMap);
      }
      if (!value.subtitlePolicy && bundle.dialogue?.subtitlePolicy) value.subtitlePolicy = bundle.dialogue.subtitlePolicy;
      if (!value.voiceSample && bundle.dialogue?.voiceSample) {
        value.voiceSample = resolveAuthorizedVoiceSample(bundle.dialogue.voiceSample);
      }
      if (planRecord.soundDesign && typeof planRecord.soundDesign === 'object') {
        value.soundDesign = value.soundDesign
          ? { ...planRecord.soundDesign, ...value.soundDesign }
          : planRecord.soundDesign;
      }
    } else {
      value.dsl = productionPlanInput(db, value.projectId, value.planVersionId, input.dsl);
    }
    value.directorTaskId = value.directorTaskId ?? planRecord.directorTaskId ?? null;
    if (value.directorTaskId && planRecord.directorTaskId && value.directorTaskId !== planRecord.directorTaskId) {
      throw fail(409, '任务提交的导演任务与方案版本记录不一致，拒绝交叉关联');
    }
  } else if (mode === 'plan' && !parent && (!value.directorInput || !Array.isArray(value.directorInput.cast) || !value.directorInput.cast.length)) {
    throw fail(400, 'plan 模式需要已确认的 director-plan/1 方案（planVersionId）或结构化 directorInput（含 cast[]）');
  }

  const config = parent ? parent.config : {};
  if (!parent) {
    // 旧 settings 只保留配音节点；导演/复核不再从旧节点配置静默兜底。
    const voice = getSetting('voice');
    if (voice?.url || voice?.model) config.voice = voice;
    // 受控执行器（fake pipeline）、人工导入方案、以及已确认方案/确定性规划不强制要求配置 AI 模型；
    // production 模式与 AI 规划（directorModel='local'|'ai'）缺绑定时明确 409，绝不静默回落。
    const planNeedsDirector = mode === 'plan' && !value.confirmedPlan && ['local', 'ai'].includes(value.directorModel);
    const needsProductionModels = !fakePipeline && mode === 'production';
    const requiredRoles = fakePipeline ? []
      : needsProductionModels ? ['director', 'reviewer']
        : planNeedsDirector ? ['director'] : [];
    for (const node of ['director', 'reviewer', 'video_reviewer']) {
      let bound = null;
      try {
        bound = resolveAgentConfig(db, sealer, node, modelOverrides[node], {
          requireReady: node === 'video_reviewer' ? true : requiredRoles.includes(node),
        });
      } catch (error) {
        if (requiredRoles.includes(node)) throw error;
        if (node !== 'video_reviewer' && error.code !== 'MODEL_BINDING_MISSING' && error.code !== 'MODEL_BINDING_DISABLED') throw error;
      }
      if (bound) {
        const live = liveModelConfig(bound);
        if (node === 'video_reviewer') {
          const modelRec = bound.modelId ? getRecord(db, 'models', bound.modelId) : null;
          const probeItems = Array.isArray(modelRec?.probe?.items) ? modelRec.probe.items : null;
          const probedImage = probeItems?.some(item => (item?.id === 'imageInput' || item?.id === 'image') && item?.status === 'supported');
          if (probeItems) live.probe = { ...(live.probe ?? {}), items: probeItems };
          if (probedImage && live.capabilities?.imageInput === undefined) {
            live.capabilities = { ...(live.capabilities ?? {}), imageInput: true };
          }
        }
        config[node] = live;
      }
    }
  }
  const job = { id, input: value, config, status: 'queued', created: new Date().toISOString(), stages: {}, notes: [],
    batch: 1, finalArtifact: null, artifactHistory: [], reviewHistory: [], configHistory: [] };
  const directory = join(runtime, 'jobs', id);
  if (parent && parent.stages.render?.status !== 'succeeded') throw fail(409, '原任务需要先完成渲染');
  await mkdir(directory);
  if (!parent) await copyFile(join(runtime, 'asset-index.json'), join(directory, 'asset-index.json')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (parent) {
    job.config = parent.config;
    job.configHistory = Array.isArray(parent.configHistory) ? [...parent.configHistory] : [];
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
  // 镜头级返工任务：父任务、子方案与“复用父配音”身份必须在任务落库时就固定，
  // 不能等 start() 返回后再补写——流水线可能已经进入 voice 阶段。
  if (!parent && input.reworkOfJobId) {
    if (!uuid.test(String(input.reworkOfJobId))) throw fail(400, '返工父任务编号无效');
    const reworkParent = loadJob(String(input.reworkOfJobId));
    if (!reworkParent) throw fail(404, '返工父任务不存在');
    if (reworkParent.input?.projectId !== job.input.projectId) throw fail(403, '返工父任务不属于当前项目');
    job.rework = {
      ...(input.rework && typeof input.rework === 'object' ? input.rework : {}),
      parentJobId: reworkParent.id,
      parentPlanId: reworkParent.input?.planVersionId ?? null,
      childPlanId: input.reworkPlanId ?? null,
      recordedAt: new Date().toISOString(),
    };
    job.voiceParent = {
      id: reworkParent.id,
      lines: Array.isArray(reworkParent.input?.lines) ? [...reworkParent.input.lines] : [],
      voice: reworkParent.input?.voice ?? '',
      tones: Array.isArray(reworkParent.input?.tones) ? [...reworkParent.input.tones] : [],
      sampleHash: reworkParent.input?.voiceSample?.sha256 ?? null,
      regenerate: [],
    };
  }
  return enqueue(job);
}

async function artifactIdentity(job, { attempt = null, executionId = null, batch = null } = {}) {
  const path = join(runtime, 'video', 'videos', `${job.id}.mp4`);
  const details = await stat(path).catch(() => null);
  if (!details?.isFile() || details.size <= 0) return null;
  const digest = await new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path).on('error', reject).on('data', chunk => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });
  return {
    path: `video/videos/${job.id}.mp4`,
    bytes: details.size,
    mtime: details.mtime.toISOString(),
    sha256: digest,
    capturedAt: new Date().toISOString(),
    batch: batch ?? job.batch ?? 1,
    attempt,
    executionId,
  };
}

async function archiveFinalArtifact(job) {
  const identity = await artifactIdentity(job, { attempt: job.stages?.compose?.attempt ?? null, executionId: job.execution ?? null, batch: job.batch ?? 1 });
  if (!identity) return null;
  const historyDir = join(runtime, 'video', 'history');
  await mkdir(historyDir, { recursive: true });
  const target = join(historyDir, `${job.id}-batch${identity.batch}-${identity.sha256.slice(0, 12)}.mp4`);
  await copyFile(join(runtime, identity.path), target).catch(async error => {
    if (error.code !== 'EEXIST') throw error;
  });
  return { ...identity, archivedPath: `video/history/${target.split(/[\\/]/).at(-1)}`, archivedAt: new Date().toISOString() };
}

async function stage(name, input) {
  const job = readJob(input.id);
  if (!job.dispatch || input.dispatch !== job.dispatch) {
    appendEvent(db, {
      type: 'job.stage.discarded_late', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
      jobId: job.id, executionId: input.execution ?? null, stage: name, status: 'discarded', errorCode: 'STALE_DISPATCH',
      detail: { reason: 'dispatch 不匹配', currentDispatch: job.dispatch ?? null },
    });
    throw fail(409, '此执行批次已失效');
  }
  const storedExecution = job.stages[name]?.executionId ?? null;
  const stageAlreadySucceeded = job.stages[name]?.status === 'succeeded';
  // 重试后 n8n 会带新 executionId 重放已完成阶段；dispatch 已换新且任务回到 queued，
  // 这是合法复用，不是迟到的旧回调。旧 dispatch 的回调仍会在上面被拒绝。
  const retryReuse = stageAlreadySucceeded && job.status === 'queued' && !job.execution
    && input.execution && storedExecution && input.execution !== storedExecution;
  const newBatchStart = job.status === 'queued' && !job.execution && Boolean(input.execution);
  const executionMismatch = Boolean(
    (job.execution && input.execution && input.execution !== job.execution)
    || (storedExecution && input.execution && input.execution !== storedExecution)
    || (storedExecution && !input.execution)
  );
  if (executionMismatch && !retryReuse && !newBatchStart) {
    appendEvent(db, {
      type: 'job.stage.discarded_late', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
      jobId: job.id, executionId: input.execution ?? null, stage: name, status: 'discarded', errorCode: 'STALE_EXECUTION',
      detail: { reason: 'executionId 与当前批次不一致', currentExecution: job.execution ?? null, stageExecution: storedExecution },
    });
    throw fail(409, '此执行批次已失效');
  }
  if (stageAlreadySucceeded) {
    if (['cancelled', 'failed', 'interrupted'].includes(job.status)) {
      appendEvent(db, {
        type: 'job.stage.discarded_late', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
        jobId: job.id, executionId: input.execution ?? null, stage: name, status: 'discarded', errorCode: 'LATE_AFTER_TERMINAL',
        detail: { reason: '任务已终止', jobStatus: job.status },
      });
      throw fail(409, '任务已终止，迟到的重复回调已丢弃');
    }
    if (retryReuse) {
      // 阶段记录归入新批次，attempts 里仍保留旧执行历史。
      job.stages[name] = { ...job.stages[name], executionId: input.execution };
      commitJob(job, job.rev, [{
        type: 'job.stage.reused', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
        jobId: job.id, executionId: input.execution, stage: name,
        attempt: job.stages[name].attempt ?? null, status: 'succeeded',
        detail: { reason: 'retry_reuse', previousExecution: storedExecution, batch: job.batch ?? 1 },
      }]);
      return { reused: true, stage: name, status: 'succeeded' };
    }
    // 同一 dispatch + 同一 executionId 的重复回调：记录事件后直接返回，不再执行业务函数或覆盖结果。
    appendEvent(db, {
      type: 'job.stage.reused', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
      jobId: job.id, executionId: input.execution ?? job.execution ?? null, stage: name,
      attempt: job.stages[name].attempt ?? null, status: 'succeeded', detail: { reason: 'duplicate_callback' },
    });
    return { reused: true, stage: name, status: 'succeeded' };
  }
  if (!['queued', 'running'].includes(job.status) || active.has(job.id)) {
    throw fail(409, '此任务无法开始该步骤');
  }
  const previous = stages[stages.indexOf(name) - 1];
  if (previous && job.stages[previous]?.status !== 'succeeded') throw fail(409, '前置步骤尚未完成');
  const controller = new AbortController();
  active.set(job.id, controller);
  job.status = 'running';
  job.execution = input.execution;
  const started = new Date().toISOString();
  const prior = job.stages[name] ?? {};
  const attempt = (Number.isInteger(prior.attempt) ? prior.attempt : 0) + 1;
  const attempts = [...(Array.isArray(prior.attempts) ? prior.attempts : []),
    { attempt, status: 'running', started, executionId: input.execution ?? null, model: stageModelRef(job.config, name) }].slice(-20);
  job.stages[name] = { status: 'running', started, attempt, executionId: input.execution ?? null, attempts, model: stageModelRef(job.config, name) };
  commitJob(job, job.rev, [{
    type: 'job.stage.started', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
    versionId: job.input?.planVersionId ?? null, jobId: job.id, executionId: input.execution ?? null,
    stage: name, attempt, status: 'running', detail: { dispatch: job.dispatch },
  }]);
  try {
    if (name === 'render' || (name === 'voice' && job.input.lines.length)) {
      const waitUntil = Date.now() + 120000;
      while (gpuOwner && Date.now() < waitUntil) await delay(250, undefined, { signal: controller.signal });
      if (gpuOwner) throw fail(409, '显卡任务忙，稍后可在运行记录里继续');
      gpuOwner = job.id;
    }
    const result = await pipeline[name](job, controller.signal, { attempt, executionId: input.execution ?? null });
    const current = readJob(job.id);
    if (current.dispatch !== job.dispatch) {
      appendEvent(db, { type: 'job.stage.discarded_late', projectId: current.input?.projectId ?? null, jobId: current.id,
        executionId: input.execution ?? null, stage: name, status: 'discarded', errorCode: 'STALE_DISPATCH', detail: { phase: 'success' } });
      throw fail(409, '此执行批次已失效，迟到的成功结果已丢弃');
    }
    if (current.status === 'cancelled') {
      appendEvent(db, { type: 'job.stage.discarded_late', projectId: current.input?.projectId ?? null, jobId: current.id,
        executionId: input.execution ?? null, stage: name, status: 'discarded', errorCode: 'JOB_CANCELLED', detail: { phase: 'success' } });
      throw fail(409, '任务已取消，迟到的成功结果已丢弃');
    }
    const ended = new Date().toISOString();
    const stageRecord = {
      status: 'succeeded', result, started, ended, attempt, executionId: input.execution ?? null, error: null, errorCode: null,
      model: stageModelRef(current.config, name),
      attempts: [...(Array.isArray(current.stages[name]?.attempts) ? current.stages[name].attempts : attempts),
        { attempt, status: 'succeeded', started, ended, executionId: input.execution ?? null, model: stageModelRef(current.config, name) }].slice(-20),
    };
    current.stages[name] = stageRecord;
    if (name === 'compose' || name === stages.at(-1)) {
      const identity = await artifactIdentity(current, { attempt, executionId: input.execution ?? null, batch: current.batch ?? 1 });
      if (identity) current.finalArtifact = identity;
      if (name === 'compose' && !identity) throw fail(422, '合成阶段未生成最终成片，不能记录为成功');
    }
    if (name === 'quality') {
      // L1（D）返回的结构化终审结论；没有返回时按“技术未通过”记，不默认放行。
      const verdict = result ?? {};
      current.review = {
        status: verdict.finalStatus ?? (verdict.technicalPass ? 'pending_human_final' : 'fail'),
        technical_pass: verdict.technicalPass === true,
        verdict: verdict.verdict ?? null,
        gate_decision: verdict.gateDecision ?? null,
        semantic: verdict.semantic ?? null,
        blocking: verdict.blocking ?? [],
        report: verdict.report ?? null,
        evidence: verdict.evidence ?? null,
        l1: verdict.l1 ?? null,
        aesthetic_weighted: verdict.aestheticWeighted ?? null,
        humanStatus: current.review?.humanStatus ?? 'pending',
      };
    }
    if (name === 'direct' || name === 'review' || name === 'voice') {
      const agentKey = name === 'direct' ? 'director' : name === 'review' ? 'reviewer' : 'voice';
      const stageResult = current.stages[name].result ?? {};
      // 用量唯一口径：T1-3 的调用明细聚合（一次真实请求一行 model_calls）。
      // T1-4 的供应商/模型/参数/预算字段由同一份配置快照补齐，不再额外写一条汇总行，
      // 避免 usage_log 与 model_calls 重复累计。
      const usage = observability.buildStageUsage({
        job: current, stage: name, attempt, status: 'ok', started, ended,
        config: current.config[agentKey],
        calls: name === 'voice' ? [] : observability.stageCalls(current.id, name, attempt),
      });
      if (name === 'voice') {
        usage.kind = 'tts';
        usage.calls = Number.isFinite(Number(stageResult.calls)) ? Number(stageResult.calls) : 0;
        usage.modelCalls = 0;
        usage.tokensComplete = false;
      } else if (stageResult.callId) {
        usage.callIds = [...new Set([...(usage.callIds ?? []), stageResult.callId])];
      }
      if (name === stages.at(-1)) current.status = 'succeeded';
      transaction(db, () => {
        observability.writeStageUsage(current.id, usage);
        const rev = store(current, current.rev);
        appendEvent(db, {
          type: name === 'quality' ? 'review.recorded' : 'job.stage.succeeded',
          projectId: current.input?.projectId ?? null, planId: current.input?.planVersionId ?? null,
          versionId: current.input?.planVersionId ?? null, jobId: current.id, executionId: input.execution ?? null,
          stage: name, attempt, status: 'succeeded',
          detail: name === 'quality' ? { technicalPass: current.review?.technical_pass ?? null, semantic: current.review?.semantic ?? null } : { finalStage: name === stages.at(-1), rev, modelCalls: usage.modelCalls, totalTokens: usage.totalTokens },
        });
      });
      return { ok: true, stage: name, attempt };
    }
    if (name === stages.at(-1)) current.status = 'succeeded';
    commitJob(current, current.rev, [{
      type: name === 'quality' ? 'review.recorded' : 'job.stage.succeeded',
      projectId: current.input?.projectId ?? null, planId: current.input?.planVersionId ?? null,
      versionId: current.input?.planVersionId ?? null, jobId: current.id, executionId: input.execution ?? null,
      stage: name, attempt, status: 'succeeded',
      detail: name === 'quality' ? { technicalPass: current.review?.technical_pass ?? null, semantic: current.review?.semantic ?? null } : { finalStage: name === stages.at(-1), finalArtifactSha256: current.finalArtifact?.sha256 ?? null },
    }]);
    return { ok: true, stage: name, attempt };
  } catch (error) {
    const current = readJob(job.id);
    if (current.status === 'cancelled' || current.dispatch !== job.dispatch) {
      appendEvent(db, {
        type: 'job.stage.discarded_late', projectId: current.input?.projectId ?? null, jobId: current.id,
        executionId: input.execution ?? null, stage: name, attempt, status: 'discarded',
        errorCode: current.status === 'cancelled' ? 'JOB_CANCELLED' : 'STALE_DISPATCH', detail: { phase: 'failure' },
      });
      throw fail(409, current.status === 'cancelled' ? '任务已取消，迟到的失败结果已丢弃' : '此执行批次已失效');
    }
    current.status = 'failed';
    current.error = errorText(error, current);
    current.errorCode = error.code ?? (Number.isInteger(error.status) ? `HTTP_${error.status}` : 'STAGE_FAILED');
    const failedAt = new Date().toISOString();
    current.stages[name] = {
      status: 'failed', started, attempt, executionId: input.execution ?? null, error: current.error, errorCode: current.errorCode, ended: failedAt,
      ...(Array.isArray(error.overflows) ? { overflows: error.overflows } : {}),
      ...(Array.isArray(error.recommendedExtensions) ? { recommendedExtensions: error.recommendedExtensions } : {}),
      attempts: [...(Array.isArray(current.stages[name]?.attempts) ? current.stages[name].attempts : attempts),
        { attempt, status: 'failed', started, ended: failedAt, errorCode: current.errorCode }].slice(-20),
    };
    if (error.overflows || error.recommendedExtensions) {
      current.errorDetail = {
        code: current.errorCode,
        overflows: error.overflows ?? [],
        recommendedExtensions: error.recommendedExtensions ?? [],
      };
    }
    // 终审失败也保留结构化结论（拦截项/报告路径），失败态页面据此显示原因，不必去翻文件。
    if (error.review) current.review = error.review;
    // T1-3：失败也要留下本次 attempt 的真实调用与 token；不能只在成功路径记 usage。
    if (name === 'direct' || name === 'review' || name === 'voice') {
      try {
        const agentKey = name === 'direct' ? 'director' : name === 'review' ? 'reviewer' : 'voice';
        const usage = observability.buildStageUsage({
          job: current, stage: name, attempt, status: 'failed', started, ended: failedAt,
          error: current.error, config: current.config[agentKey],
          calls: name === 'voice' ? [] : observability.stageCalls(current.id, name, attempt),
        });
        usage.errorCode = current.errorCode;
        usage.kind = name === 'voice' ? 'tts' : 'model';
        observability.writeStageUsage(current.id, usage);
      } catch (usageError) {
        // 遥测失败不得覆盖真正的业务失败原因。
        console.error('observability: failed to persist stage usage', usageError.message);
      }
    }
    try {
      transaction(db, () => {
        store(current, current.rev);
        appendEvent(db, {
          type: 'job.stage.failed', projectId: current.input?.projectId ?? null, planId: current.input?.planVersionId ?? null,
          jobId: current.id, executionId: input.execution ?? null, stage: name, attempt, status: 'failed',
          errorCode: current.errorCode,
          detail: {
            message: current.error.slice(0, 800),
            ...(Array.isArray(error.overflows) ? { overflows: error.overflows } : {}),
          },
        });
      });
    } catch (conflictError) {
      if (conflictError.code !== 'STATE_CONFLICT') throw conflictError;
      // 取消与失败并发：以取消为准，失败结果丢弃。
      const latest = readJob(job.id);
      if (latest.status === 'cancelled') {
        appendEvent(db, { type: 'job.stage.discarded_late', projectId: latest.input?.projectId ?? null, jobId: latest.id,
          executionId: input.execution ?? null, stage: name, attempt, status: 'discarded', errorCode: 'JOB_CANCELLED', detail: { phase: 'failure-conflict' } });
        throw fail(409, '任务已取消，迟到的失败结果已丢弃');
      }
      throw conflictError;
    }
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
  response.writeHead(startText ? 206 : 200, { 'Content-Type': types[extname(filename).toLowerCase()] ?? 'application/octet-stream',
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
    if (path === '/internal/test/fail-next-event') {
      if (!fakePipeline && process.env.STUDIO_TEST_HOOKS !== '1') throw fail(404, '测试钩子未启用');
      armEventWriteFailure();
      return reply({ armed: true });
    }
    // 调度器取导演模型绑定：只返回一次解析后的配置，密钥不出现在任务记录与日志里。
    if (path === '/internal/agents/director-config') {
      if (method !== 'POST') throw fail(405, '仅支持 POST');
      const input = await body(requestIn);
      const config = directorModelConfig(input?.modelId ?? null);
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
    const stageResultOut = await stage(name, stageInput);
    return reply(stageResultOut);
  }
  const origin = requestIn.headers.origin;
  const local = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(requestIn.headers.host ?? '');
  if (!local || (origin && origin !== `http://${requestIn.headers.host}`)) throw fail(403, '请使用本机地址');
  if (!['GET', 'HEAD'].includes(method) && requestIn.headers['x-studio-request'] !== '1') throw fail(403, '请求缺少制作台标识');
  const payload = ['GET', 'HEAD', 'DELETE'].includes(method) ? {} : await body(requestIn, 12 * 1024 * 1024);
  // 分层健康（F）：保留原有数组返回给前端，同时区分“宿主进程 / 容器网服务 / 未配置”，
  // 避免把 ready:false 一律当成服务崩溃。真实业务调用由 ops verify/business-probes.mjs 另测。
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
/** 浏览器不该看到任何凭据：导演任务里的 modelConfig.apiKey 一律抹掉后再下发。 */
function redactDirectorTask(body) {
  if (!body || typeof body !== 'object' || !body.task) return body;
  const task = body.task;
  const modelConfig = task.modelConfig;
  if (!modelConfig || !modelConfig.apiKey) return body;
  return { ...body, task: { ...task, modelConfig: { ...modelConfig, apiKey: null, apiKeyRedacted: true } } };
}
  // ---- 导演任务：真实模型绑定下发 + 异步任务代理 ----
  if (method === 'POST' && path === '/api/director/tasks') {
    const modelConfig = directorModelConfig(payload?.modelOverrides?.director ?? null);
    if (!modelConfig) throw fail(409, '工作台未绑定 director 模型：请先在模型与 Agent 管理中完成绑定与能力测试');
    // mode 是任务级字段，不能塞进 modelConfig：导演服务按 body.mode 选执行器。
    const { mode, executionStrategy, ...modelConfigBody } = modelConfig;
    const started = await directorApi('POST', path, {
      ...payload,
      modelConfig: modelConfigBody,
      reviewRequired: false,
      ...(mode ? { mode } : {}),
      executionStrategy: executionStrategy ?? null,
    });
    return reply(redactDirectorTask(started.body), started.status);
  }
  // ---- 导演任务列表：页面刷新后仍能重新打开最近任务（不靠前端内存） ----
  if (method === 'GET' && path === '/api/director/tasks') {
    const limit = Number(new URL(requestIn.url, 'http://localhost').searchParams.get('limit') ?? 10);
    const listed = await directorApi('GET', '/api/director/tasks', { limit: Number.isFinite(limit) ? limit : 10 });
    if (listed) return reply(listed.body, listed.status);
  }

  // ---- 导演任务只读代理：状态/事件/结果/取消全部转发到导演服务，工作台不补造状态 ----
  if (/^\/api\/director\/tasks\/[a-z0-9-]+(?:\/(events|result|cancel))?$/.test(path)) {
    const proxied = await directorApi(method, path, payload);
    if (proxied) return reply(redactDirectorTask(proxied.body), proxied.status);
  }

  // ---- 导演产物入库：展示方案与可编译 DSL 分开保存，并回填导演任务 / 方案版本关联 ----
  if (method === 'POST' && path === '/api/plans/from-director') {
    const directorTaskId = String(payload.directorTaskId ?? '');
    if (!/^task-[a-z0-9-]+$/.test(directorTaskId)) throw fail(400, '导演任务编号无效');
    const projectId = String(payload.projectId ?? '');
    if (!projectId || !getRecord(db, 'projects', projectId)) throw fail(400, '请选择有效项目：导演产物不能落到未归属的项目');
    // 直接向导演服务取结果与 DSL（单一事实来源）；ops 桥只用于历史任务兼容。
    let bridge = null;
    try {
      const result = await directorTaskResult(directorTaskId);
      if (result?.result) bridge = { task: result.task, result: result.result, dsl: null };
    } catch {
      bridge = await opsRequest('GET', `/internal/ops/director/tasks/${directorTaskId}`).catch(() => null);
    }
    if (!bridge) throw fail(409, `导演任务 ${directorTaskId} 不存在或尚未产出结果`);
    if (!bridge.dsl) bridge.dsl = await directorDsl(directorTaskId).catch(() => null);
    if (!bridge.dsl) throw fail(409, `导演任务 ${directorTaskId} 尚未产出可编译 DSL（状态 ${bridge.task?.state ?? 'unknown'}）`);
    const result = bridge.result ?? {};
    const saved = await projectApi('POST', '/api/plans', {
      projectId, scriptVersionId: payload.scriptVersionId ?? null,
      parentId: payload.parentPlanId ?? null, dsl: bridge.dsl, plan: result.plan ?? null,
      source: 'agent', status: 'draft',
      reviewNotes: (result.review?.aiReview?.notes ?? []).join('\n').slice(0, 5000) || null,
      directorTaskId, productionId: null,
      preview: result.preview ?? null,
      toolUsage: result.plan?.toolUsage ?? [],
    }, { db });
    return reply(saved.body, saved.status);
  }

  // ---- 调度适配器 / n8n 入口：由现有工作台发起 W2，再由 n8n 执行真实阶段 ----
  if (method === 'POST' && path === '/api/ops/tasks') {
    const workflow = String(payload.workflow_id ?? '');
    if (!['W2', 'W5'].includes(workflow)) throw fail(400, '工作台只允许提交 W2 导演创作与 W5 作品评审');
    // 不显式传 idempotency_key：studio 与 n8n 用同一份 body 计算同一个键，避免重复建任务。
    const taskRequest = { workflow_id: workflow, trigger_type: 'manual', project_id: payload.project_id ?? null, input: payload.input ?? {} };
    const created = await opsRequest('POST', '/internal/ops/tasks', taskRequest);
    const webhook = workflow === 'W2' ? W2_WEBHOOK : (process.env.STUDIO_N8N_W5 ?? 'http://n8n:5678/webhook/ai3/w5');
    const trigger = await request(webhook, { data: taskRequest, timeout: 8000 }).then(() => 'triggered').catch(error => `trigger_failed: ${String(error.message).slice(0, 160)}`);
    return reply({ task: created.task, reused: Boolean(created.reused), n8n: trigger }, 202);
  }
  const opsTaskMatch = /^\/api\/ops\/tasks\/([a-f0-9-]{36})(?:\/(confirm|run|retry))?$/.exec(path);
  if (opsTaskMatch) {
    const [, id, action] = opsTaskMatch;
    if (method === 'GET' && !action) return reply(await opsRequest('GET', `/internal/ops/tasks/${id}`));
    if (method === 'POST' && action === 'confirm') {
      return reply(await opsRequest('POST', `/internal/ops/tasks/${id}/confirm`, { approve: payload.approve === true, notes: payload.notes ?? '', by: 'workbench' }));
    }
    if (method === 'POST' && action === 'run') return reply(await opsRequest('POST', `/internal/ops/tasks/${id}/run`, {}));
    if (method === 'POST' && action === 'retry') return reply(await opsRequest('POST', `/internal/ops/tasks/${id}/retry`, {}));
  }

  // ---- 导演预演帧：真实 Godot 产物按任务号回看 ----
  const previewMatch = /^\/api\/preview\/([a-f0-9-]{36})(?:\/(frame\/(\d+))?|\/manifest)?$/.exec(path);
  if (previewMatch && ['GET', 'HEAD'].includes(method)) {
    const [, id, framePath, frameIndex] = previewMatch;
    if (framePath) {
      const info = await previewInfo(id);
      if (!info?.dir) throw fail(404, '该任务还没有预演帧');
      const file = join(info.dir, `frame${String(Number(frameIndex)).padStart(8, '0')}.png`);
      return stream(requestIn, response, file);
    }
    const info = await previewInfo(id);
    if (!info) throw fail(404, '该任务还没有预演清单');
    return reply(info);
  }

  // ---- T1-2 统一业务读取（读模型 v1）；STUDIO_STATE_MODEL=legacy 时除 meta 外整组关闭 ----
  if (method === 'GET' && path === '/api/state/meta') return reply({ ...stateModel.meta(), enabled: stateModel.enabled, testPipeline: fakePipeline });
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

  // ---- 统一执行适配层：适配器清单与动态配置字段（只读；不含密钥） ----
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

  // ---- T1-3 可观测性（只读诊断 + 调用明细；不参与业务状态写入） ----
  const observabilityResult = await observability.handleRequest({
    method, pathname: path, searchParams: new URL(requestIn.url, 'http://localhost').searchParams, body: payload,
  });
  if (observabilityResult) return reply(observabilityResult.body, observabilityResult.status);

  // ---- T1-4 旧模型配置只读迁移（/api/models/migration*） ----
  const migrationResult = modelMigrationApi(method, path, payload, { db, sealer });
  if (migrationResult) return reply(migrationResult.body, migrationResult.status);
  const modelResult = await modelApi(method, path, payload, { db, sealer, request, probeMcp: directorMcpProbe, search: new URL(requestIn.url, 'http://localhost').searchParams });
  if (modelResult) return reply(modelResult.body, modelResult.status);
  // ---- Sprint-3 director-plan/1 创作与校验入口：人工建方案 / 确定性规划 / AI 规划 / 局部编辑 ----
  if (method === 'POST' && path === '/api/plans/manual') {
    if (!payload.projectId) throw fail(400, '缺少 projectId');
    if (payload.dialogue?.voiceSample) resolveAuthorizedVoiceSample(payload.dialogue.voiceSample);
    validateVoiceMapSamples(payload.dialogue?.voiceMap);
    const built = buildManualDirectorPlan({
      title: payload.title,
      brief: payload.brief,
      script: payload.script,
      sceneRef: payload.sceneRef,
      sceneName: payload.sceneName,
      groundY: payload.groundY,
      characters: payload.characters,
      props: payload.props,
      shots: payload.shots,
      dialogue: payload.dialogue,
      soundDesign: payload.soundDesign,
    });
    const [assetIndex, capabilities] = await Promise.all([readAssetIndexSafe(), readCapabilitiesSafe()]);
    const geometry = await readSceneGeometry(assetIndex);
    const check = validateDirectorPlan({
      plan: built.plan, binding: built.binding, timeline: built.timeline, assetIndex, capabilities, geometry,
    });
    if (check.status === 'blocked') {
      const msg = check.findings.filter(f => f.severity === 'error').map(f => `${f.code}: ${f.message}`).join('；');
      const err = fail(422, msg || '手动导演方案校验未通过');
      err.code = check.findings[0]?.code ?? 'PLAN_VALIDATION_FAILED';
      throw err;
    }
    const created = await projectApi('POST', '/api/plans', {
      projectId: payload.projectId,
      scriptVersionId: payload.scriptVersionId ?? null,
      parentId: payload.parentId ?? null,
      source: 'manual',
      planOrigin: 'manual',
      plan: built.plan,
      binding: built.binding,
      timeline: built.timeline,
      directorInput: built.directorInput,
      dialogue: built.dialogue,
      validation: { status: check.status, counts: check.counts, totalFrames: check.totalFrames, fps: check.fps },
      findings: check.findings,
      status: 'draft',
    }, { db });
    let resultPlan = persistPlanAudioFields(created.body, {
      dialogue: built.dialogue,
      soundDesign: built.soundDesign,
    });
    if (payload.autoApprove === true) {
      const approved = await projectApi('PUT', `/api/plans/${created.body.id}`, { status: 'approved' }, { db });
      resultPlan = approved.body;
    }
    if (check.status !== 'blocked' && payload.autoPreview !== false) {
      const queued = triggerAutoPreview(resultPlan.id);
      if (queued?.plan) resultPlan = queued.plan;
    }
    return reply(resultPlan, 201);
  }

  if (method === 'POST' && path === '/api/plans/generate') {
    if (!payload.projectId) throw fail(400, '缺少 projectId');
    const directorInput = payload.directorInput;
    if (!directorInput || typeof directorInput !== 'object' || !Array.isArray(directorInput.cast) || !directorInput.cast.length) {
      throw fail(400, '需要结构化 directorInput（至少含 cast[]）');
    }
    const planningMode = ['deterministic', 'ai', 'controlled', 'mock', 'none', 'local'].includes(payload.planningMode)
      ? payload.planningMode
      : 'deterministic';
    const isAi = planningMode === 'ai' || planningMode === 'local';
    const agentModelMode = isAi ? 'local' : (['controlled', 'mock'].includes(planningMode) ? planningMode : 'none');
    const traceId = `plan-${randomUUID().slice(0, 12)}`;
    const modelConfig = isAi ? directorModelConfig(payload.modelOverride) : null;
    const planned = await requestPlan(directorInput, {
      model: agentModelMode,
      modelConfig,
      modelFixturePath: payload.modelFixturePath ?? undefined,
      maxModelCalls: isAi ? (Number.isFinite(payload.maxModelCalls) ? Number(payload.maxModelCalls) : 3) : 0,
      traceId,
    });
    const safeModelSummary = {
      mode: isAi ? 'ai' : agentModelMode,
      modelProducedArt: planned.provenance?.modelProducedArt === true,
      providerId: modelConfig?.providerId ?? null,
      providerName: modelConfig?.providerName ?? null,
      modelId: modelConfig?.modelId ?? null,
      modelName: modelConfig?.modelName ?? null,
      configSnapshotId: modelConfig?.configSnapshotId ?? null,
      calls: (planned.modelCalls ?? []).map(({ apiKey, ...rest }) => rest),
    };
    if (isAi && planned.provenance?.modelProducedArt !== true && payload.allowFallback !== true) {
      ingestPlanModelCalls({ calls: planned.modelCalls, modelConfig, traceId, projectId: payload.projectId });
      const err = fail(502, `AI 导演规划未能由绑定模型 ${modelConfig?.modelName ?? ''} 完成（不会将确定性方案冒充 AI 创作）`);
      err.code = 'AI_PLAN_FAILED';
      throw err;
    }
    const [assetIndex, capabilities] = await Promise.all([readAssetIndexSafe(), readCapabilitiesSafe()]);
    const geometry = await readSceneGeometry(assetIndex);
    const check = validateDirectorPlan({
      plan: planned.plan, binding: planned.binding, timeline: planned.timeline, assetIndex, capabilities, geometry,
    });
    const combinedFindings = [
      ...(Array.isArray(planned.findings) ? planned.findings : []),
      ...check.findings.filter(cf => !(planned.findings ?? []).some(pf => pf.code === cf.code && pf.message === cf.message)),
    ];
    const blocked = planned.status === 'blocked' || check.status === 'blocked';
    if (payload.dialogue?.voiceSample) resolveAuthorizedVoiceSample(payload.dialogue.voiceSample);
    validateVoiceMapSamples(payload.dialogue?.voiceMap);
    const normalizedDialogue = payload.dialogue ? normalizeDialogueConfig(payload.dialogue) : null;
    const normalizedSoundDesign = payload.soundDesign ? normalizeSoundDesign(payload.soundDesign) : null;
    const created = await projectApi('POST', '/api/plans', {
      projectId: payload.projectId,
      scriptVersionId: payload.scriptVersionId ?? null,
      parentId: payload.parentId ?? null,
      source: isAi ? 'agent' : 'deterministic',
      planOrigin: isAi ? 'ai' : (agentModelMode === 'none' ? 'deterministic' : 'import'),
      plan: planned.plan,
      binding: planned.binding,
      timeline: planned.timeline,
      directorInput,
      dialogue: normalizedDialogue,
      directorRunId: planned.runId ?? null,
      modelSummary: safeModelSummary,
      validation: {
        status: blocked ? 'blocked' : (planned.validation?.status ?? check.status),
        counts: {
          info: combinedFindings.filter(f => f.severity === 'info').length,
          warning: combinedFindings.filter(f => f.severity === 'warning').length,
          error: combinedFindings.filter(f => f.severity === 'error').length,
        },
        totalFrames: planned.timeline?.totalFrames ?? check.totalFrames,
        fps: planned.timeline?.fps ?? check.fps,
      },
      findings: combinedFindings,
      status: 'draft',
    }, { db });
    ingestPlanModelCalls({
      calls: planned.modelCalls,
      modelConfig,
      traceId,
      projectId: payload.projectId,
      planId: created.body.id,
    });
    let resultPlan = persistPlanAudioFields(created.body, {
      dialogue: normalizedDialogue,
      soundDesign: normalizedSoundDesign,
    });
    if (payload.autoApprove === true && !blocked) {
      const approved = await projectApi('PUT', `/api/plans/${created.body.id}`, { status: 'approved' }, { db });
      resultPlan = approved.body;
    }
    if (!blocked && payload.autoPreview !== false) {
      const queued = triggerAutoPreview(resultPlan.id);
      if (queued?.plan) resultPlan = queued.plan;
    }
    return reply(resultPlan, 201);
  }

  if (method === 'POST' && path === '/api/plans/story') {
    const result = await orchestrateStoryPlan(payload, {
      db,
      runtime,
      projectApi,
      assetCatalogFn: assetCatalog,
      resourceOverrides,
      readAssetIndexSafe,
      readCapabilitiesSafe,
      readSceneGeometry,
      requestPlanFn: requestPlan,
      directorModelConfigFn: directorModelConfig,
      ingestPlanModelCallsFn: ingestPlanModelCalls,
    });
    if (result?.plan?.id && result.plan.validation?.status !== 'blocked' && payload.autoPreview !== false) {
      const queued = triggerAutoPreview(result.plan.id);
      if (queued?.plan) result.plan = queued.plan;
    }
    return reply(result, 201);
  }

  const planPreviewMatch = /^\/api\/plans\/([a-f0-9-]{36})\/preview$/.exec(path);
  if (planPreviewMatch && method === 'POST') {
    const [, planId] = planPreviewMatch;
    const queued = previewPlan(planId);
    return reply({
      status: queued.status,
      previewJobId: queued.previewJobId,
      planId,
    }, 202);
  }

  const planActionMatch = /^\/api\/plans\/([a-f0-9-]{36})\/(validate|edit)$/.exec(path);
  if (planActionMatch && method === 'POST') {
    const [, planId, action] = planActionMatch;
    const plan = getRecord(db, 'plan_versions', planId);
    if (!plan) throw fail(404, '方案版本不存在');
    if (!isDirectorPlanRecord(plan)) throw fail(400, '当前方案为旧版 DSL 格式，请切换到 director-plan/1');
    const [assetIndex, capabilities] = await Promise.all([readAssetIndexSafe(), readCapabilitiesSafe()]);
    const geometry = await readSceneGeometry(assetIndex);
    if (action === 'validate') {
      const check = validateDirectorPlan({
        plan: plan.plan, binding: plan.binding, timeline: plan.timeline, assetIndex, capabilities, geometry,
      });
      return reply({ planId: plan.id, ...check });
    }
    if (payload.dialogue?.voiceSample) resolveAuthorizedVoiceSample(payload.dialogue.voiceSample);
    validateVoiceMapSamples(payload.dialogue?.voiceMap);
    const edited = applyManualPlanEdits(plan, payload);
    const check = validateDirectorPlan({
      plan: edited.plan, binding: edited.binding, timeline: edited.timeline, assetIndex, capabilities, geometry,
    });
    if (check.status === 'blocked') {
      const msg = check.findings.filter(f => f.severity === 'error').map(f => `${f.code}: ${f.message}`).join('；');
      const err = fail(422, msg || '修改后的方案校验未通过');
      err.code = check.findings[0]?.code ?? 'PLAN_VALIDATION_FAILED';
      throw err;
    }
    const child = await projectApi('POST', '/api/plans', {
      projectId: plan.projectId,
      scriptVersionId: plan.scriptVersionId ?? null,
      parentId: plan.id,
      source: 'manual',
      planOrigin: 'manual',
      plan: edited.plan,
      binding: edited.binding,
      timeline: edited.timeline,
      directorInput: plan.directorInput ?? null,
      dialogue: edited.dialogue,
      validation: { status: check.status, counts: check.counts, totalFrames: check.totalFrames, fps: check.fps },
      findings: check.findings,
      reviewNotes: edited.summary,
      status: 'draft',
    }, { db });
    let resultChild = persistPlanAudioFields(child.body, {
      dialogue: edited.dialogue,
      soundDesign: edited.soundDesign,
    });
    if (payload.autoApprove === true) {
      const approved = await projectApi('PUT', `/api/plans/${child.body.id}`, { status: 'approved' }, { db });
      resultChild = approved.body;
    }
    return reply({ ...resultChild, editSummary: edited.summary }, 201);
  }

  const planAudioCheckMatch = /^\/api\/plans\/([a-f0-9-]{36})\/(check-audio|extend-for-audio)$/.exec(path);
  if (planAudioCheckMatch && method === 'POST') {
    const [, planId, audioAction] = planAudioCheckMatch;
    const plan = getRecord(db, 'plan_versions', planId);
    if (!plan) throw fail(404, '方案版本不存在');
    if (audioAction === 'check-audio') {
      return reply(await measurePlanAudio(plan, payload));
    }
    if (!isDirectorPlanRecord(plan)) throw fail(400, '当前方案为旧版 DSL 格式，无法自动延长镜头');
    let overflows = Array.isArray(payload.overflows) ? payload.overflows : null;
    if (!overflows && payload.jobId) {
      const savedAudioPlan = await readFile(join(runtime, 'jobs', String(payload.jobId), 'audio-plan.json'), 'utf8')
        .then(text => JSON.parse(text))
        .catch(() => null);
      if (Array.isArray(savedAudioPlan?.overflows)) {
        overflows = savedAudioPlan.overflows;
      } else if (uuid.test(String(payload.jobId))) {
        const job = loadJob(String(payload.jobId));
        if (Array.isArray(job?.stages?.voice?.overflows)) overflows = job.stages.voice.overflows;
      }
    }
    if (!overflows) {
      const checked = await measurePlanAudio(plan, payload);
      overflows = checked.overflows;
    }
    const timeline = timelineAnchorsFromPlan(plan.plan, plan.timeline, {
      fps: plan.timeline?.fps ?? 30,
      binding: plan.binding,
    });
    const extensions = computeRecommendedShotExtensions(overflows, timeline)
      .filter(ext => ext.shotId && ext.recommendedFrames > (ext.currentFrames ?? 0));
    if (!extensions.length) {
      return reply({ ok: true, extended: false, message: '当前音频时长未超出镜头范围，无需延长', plan, extensions: [] });
    }
    const edited = applyManualPlanEdits(plan, {
      shotExtensions: extensions.map(ext => ({ shotId: ext.shotId, durationFrames: ext.recommendedFrames })),
    });
    const [assetIndex, capabilities] = await Promise.all([readAssetIndexSafe(), readCapabilitiesSafe()]);
    const geometry = await readSceneGeometry(assetIndex);
    const check = validateDirectorPlan({
      plan: edited.plan, binding: edited.binding, timeline: edited.timeline, assetIndex, capabilities, geometry,
    });
    if (check.status === 'blocked') {
      const msg = check.findings.filter(f => f.severity === 'error').map(f => `${f.code}: ${f.message}`).join('；');
      const err = fail(422, msg || '延长镜头后的方案校验未通过');
      err.code = check.findings[0]?.code ?? 'PLAN_VALIDATION_FAILED';
      throw err;
    }
    const child = await projectApi('POST', '/api/plans', {
      projectId: plan.projectId,
      scriptVersionId: plan.scriptVersionId ?? null,
      parentId: plan.id,
      source: 'manual',
      planOrigin: 'manual',
      plan: edited.plan,
      binding: edited.binding,
      timeline: edited.timeline,
      directorInput: plan.directorInput ?? null,
      dialogue: edited.dialogue,
      validation: { status: check.status, counts: check.counts, totalFrames: check.totalFrames, fps: check.fps },
      findings: check.findings,
      reviewNotes: `音频溢出自动延长：${edited.summary}`,
      status: 'draft',
    }, { db });
    let resultChild = persistPlanAudioFields(child.body, {
      dialogue: edited.dialogue,
      soundDesign: edited.soundDesign,
    });
    if (payload.setActive === true || payload.activate === true) {
      await projectApi('PUT', `/api/projects/${plan.projectId}/active-version`, { versionId: resultChild.id }, { db });
    }
    if (payload.autoApprove === true) {
      const approved = await projectApi('PUT', `/api/plans/${resultChild.id}`, { status: 'approved' }, { db });
      resultChild = approved.body;
    }
    if (check.status !== 'blocked' && payload.autoPreview !== false) {
      const queued = triggerAutoPreview(resultChild.id);
      if (queued?.plan) resultChild = queued.plan;
    }
    return reply({
      ok: true,
      extended: true,
      parentPlanId: plan.id,
      plan: resultChild,
      extensions,
      editSummary: edited.summary,
    }, 201);
  }

  if (method === 'POST' && path === '/api/plans') {
    if (payload.dialogue?.voiceSample) resolveAuthorizedVoiceSample(payload.dialogue.voiceSample);
    validateVoiceMapSamples(payload.dialogue?.voiceMap);
  }
  const putPlanMatch = method === 'PUT' ? /^\/api\/plans\/([a-f0-9-]{36})$/.exec(path) : null;
  if (putPlanMatch && (payload.dialogue !== undefined || payload.soundDesign !== undefined)) {
    const [, planId] = putPlanMatch;
    const plan = getRecord(db, 'plan_versions', planId);
    if (!plan) throw fail(404, '方案版本不存在');
    if (payload.dialogue?.voiceSample) resolveAuthorizedVoiceSample(payload.dialogue.voiceSample);
    validateVoiceMapSamples(payload.dialogue?.voiceMap);
    const hasCorePutFields = payload.status !== undefined || payload.reviewNotes !== undefined || payload.jobId !== undefined || payload.preview !== undefined;
    if (hasCorePutFields) {
      const coreResult = await projectApi(method, path, payload, { db, search: new URL(requestIn.url, 'http://localhost').searchParams });
      const updated = persistPlanAudioFields(coreResult.body, {
        dialogue: payload.dialogue,
        soundDesign: payload.soundDesign,
      }, { expectedRev: coreResult.body.rev, eventType: 'plan.audio_updated' });
      return reply(updated, coreResult.status);
    }
    const updated = persistPlanAudioFields(plan, {
      dialogue: payload.dialogue,
      soundDesign: payload.soundDesign,
    }, { expectedRev: Number.isInteger(payload.rev) ? payload.rev : undefined, eventType: 'plan.audio_updated' });
    return reply(updated, 200);
  }

  const projectResult = await projectApi(method, path, payload, { db, search: new URL(requestIn.url, 'http://localhost').searchParams });
  if (projectResult) {
    if (method === 'POST' && path === '/api/plans' && projectResult.status === 201 && (payload.dialogue?.voiceSample !== undefined || payload.soundDesign !== undefined)) {
      const patched = persistPlanAudioFields(projectResult.body, {
        dialogue: payload.dialogue !== undefined ? payload.dialogue : undefined,
        soundDesign: payload.soundDesign !== undefined ? payload.soundDesign : undefined,
      });
      return reply(patched, 201);
    }
    return reply(projectResult.body, projectResult.status);
  }
  const directorResult = await directorApi(method, path, payload);
  if (directorResult) return reply(directorResult.body, directorResult.status);

  // ---- 音频工作台接口：支持音色、试听合成、本地音频库、任务音频与字幕汇总 ----
  if (method === 'GET' && path === '/api/audio/voices') {
    return reply(getSupportedVoiceCapabilities());
  }
  if (method === 'POST' && path === '/api/audio/preview') {
    const text = String(payload.text ?? '').trim();
    if (!text || text.length > 500) throw fail(400, '试听文本长度必须在 1 至 500 字之间');
    const preset = payload.voiceId ? VOICE_PRESETS.find(item => item.id === payload.voiceId) : null;
    const instruction = String(payload.instruction ?? preset?.instruction ?? '请以自然的普通话叙述。').trim().slice(0, 250)
      || '请以自然的普通话叙述。';
    const speedRaw = payload.speed !== undefined && payload.speed !== null && payload.speed !== ''
      ? Number(payload.speed)
      : (preset?.defaultSpeed ?? 1);
    if (!Number.isFinite(speedRaw) || speedRaw < TTS_DEFAULTS.minSpeed || speedRaw > TTS_DEFAULTS.maxSpeed) {
      throw fail(400, `语速必须在 ${TTS_DEFAULTS.minSpeed} 至 ${TTS_DEFAULTS.maxSpeed} 之间`);
    }
    const speed = Number(speedRaw.toFixed(3));
    const { url: ttsUrl, model: ttsModel } = resolveTtsEndpoint();
    if (!ttsUrl) throw fail(503, 'TTS 配音服务未配置，请先配置 STUDIO_TTS 或系统设置中的配音节点');

    let referenceBuffer = null;
    let referenceHash = '';
    if (payload.voiceSampleId) {
      const sample = resolveAuthorizedVoiceSample(payload.voiceSampleId);
      referenceBuffer = await readFile(join(runtime, 'uploads', `${sample.id}.wav`)).catch(err => {
        if (err.code === 'ENOENT') throw fail(404, `授权音色样本文件 ${sample.id}.wav 不存在`);
        throw err;
      });
      referenceHash = ttsSha256(referenceBuffer);
    }

    const cacheDir = join(runtime, 'video', 'audio', 'cache');
    let synth;
    try {
      synth = await synthesizeLine({
        url: ttsUrl,
        text,
        instruction,
        speed,
        model: ttsModel,
        reference: referenceBuffer,
        referenceHash,
        cacheDir,
        retries: 0,
      });
    } catch (error) {
      const msg = String(error?.message ?? error);
      const isUnreachable = /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|TimeoutError|abort/i.test(msg);
      const err = fail(isUnreachable ? 503 : 502, `音色试听失败：${msg}`);
      err.code = isUnreachable ? 'TTS_UNAVAILABLE' : 'TTS_ERROR';
      throw err;
    }
    if (payload.format === 'wav') {
      response.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': synth.buffer.length,
        'X-Audio-Duration': String(synth.duration),
        'X-Audio-Sample-Rate': String(synth.rate),
        'Cache-Control': 'no-store',
      });
      return response.end(synth.buffer);
    }
    return reply({
      ok: true,
      durationSec: synth.duration,
      sampleRate: synth.rate,
      bytes: synth.buffer.length,
      mime: 'audio/wav',
      audioBase64: synth.buffer.toString('base64'),
      fromCache: synth.fromCache,
      model: synth.model,
    });
  }
  if (method === 'GET' && path === '/api/audio/library') {
    return reply({ items: await listLocalAudioLibrary(join(runtime, 'video')) });
  }
  const audioJobMatch = /^\/api\/audio\/jobs\/([a-f0-9-]{36})$/.exec(path);
  if (audioJobMatch && method === 'GET') {
    const job = readJob(audioJobMatch[1]);
    if (!job) return reply({ error: '任务不存在' }, 404);
    const summary = await workbenchAudioSummary(join(runtime, 'jobs', job.id));
    return reply({ jobId: job.id, audio: summary, voices: getSupportedVoiceCapabilities() });
  }

  // ---- 审片台：待审队列 / 批注 / 通过驳回 / 镜头返工 / 父子版本 / 手动导出 ----
  const reviewUrl = new URL(requestIn.url, 'http://127.0.0.1');
  if (method === 'GET' && path === '/api/review/meta') {
    return reply({
      schema: 'studio.review-desk/1',
      authority: {
        human: 'ops.sqlite.tasks(W5).confirm（唯一人工结论写入点）',
        technical: 'studio.jobs.review + .studio-runtime/jobs/<id>/quality.json|review-l1.json|quality-review.json',
        artifact: 'final.mp4 实时 sha256（只证明文件身份，不证明通过）',
        version: 'studio.plan_versions.parentId（返工子版本，不覆盖父版本）',
      },
      technicalStates: [{ id: 'pass', label: '已通过' }, { id: 'fail', label: '明确失败' }, { id: 'not_run', label: '未执行' }, { id: 'unknown', label: '无法判断' }],
      artisticStates: [{ id: 'pass', label: '已通过' }, { id: 'fail', label: '明确失败' }, { id: 'pending', label: '未完成' }, { id: 'blocked', label: '已阻断（未执行多模态）' }],
      humanStates: [{ id: 'pending', label: '待人工终审' }, { id: 'approved', label: '已通过' }, { id: 'rejected', label: '已驳回' }],
      rework: { changes: ['durationFrames', 'move', 'pacing', 'camera', 'propState'], renderScope: 'full-film', voiceReuse: 'per-line', parentPreserved: true },
      release: { automatic: false, manualExport: true, requiresReviewedSha: true },
      ui: '/review/',
    });
  }
  if (method === 'GET' && path === '/api/review/queue') {
    return reply(await reviewDesk.queue({
      projectId: reviewUrl.searchParams.get('projectId') ?? undefined,
      limit: reviewUrl.searchParams.get('limit') ?? undefined,
    }));
  }
  const reviewDeskMatch = /^\/api\/review\/jobs\/([a-f0-9-]{36})$/.exec(path);
  if (reviewDeskMatch && method === 'GET') return reply(await reviewDesk.desk(reviewDeskMatch[1]));
  const reviewAnnotationMatch = /^\/api\/review\/jobs\/([a-f0-9-]{36})\/annotations$/.exec(path);
  if (reviewAnnotationMatch && method === 'POST') return reply(await reviewDesk.annotate(reviewAnnotationMatch[1], payload), 201);
  const reviewResolveMatch = /^\/api\/review\/jobs\/([a-f0-9-]{36})\/annotations\/([a-f0-9-]{36})\/resolve$/.exec(path);
  if (reviewResolveMatch && method === 'POST') return reply(await reviewDesk.resolveAnnotation(reviewResolveMatch[1], reviewResolveMatch[2], payload));
  const reviewActionMatch = /^\/api\/review\/jobs\/([a-f0-9-]{36})\/(decision|rework|export)$/.exec(path);
  if (reviewActionMatch && method === 'POST') {
    const [, id, action] = reviewActionMatch;
    if (action === 'decision') return reply(await reviewDesk.decide(id, payload));
    if (action === 'rework') return reply(await reviewDesk.requestRework(id, payload), 202);
    return reply(await reviewDesk.exportFinal(id, payload), 201);
  }
  const reviewCompareMatch = /^\/api\/review\/versions\/([a-f0-9-]{36})\/compare$/.exec(path);
  if (reviewCompareMatch && method === 'GET') return reply(await reviewDesk.compare(reviewCompareMatch[1]));
  const reviewProduceMatch = /^\/api\/review\/plans\/([a-f0-9-]{36})\/produce$/.exec(path);
  if (reviewProduceMatch && method === 'POST') return reply(await reviewDesk.produce(reviewProduceMatch[1], payload), 202);
  const reviewImportMatch = /^\/api\/review\/director\/import$/.exec(path);
  if (reviewImportMatch && method === 'POST') return reply(await reviewDesk.importDirector(String(payload.parentPlanId ?? ''), payload), 201);
  const reviewExportMatch = /^\/api\/review\/exports\/([a-f0-9-]{36})\/file$/.exec(path);
  if (reviewExportMatch && ['GET', 'HEAD'].includes(method)) {
    const entry = await reviewDesk.exportRecord(reviewExportMatch[1]);
    response.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(entry.record.file.split('/').at(-1))}"`);
    return stream(requestIn, response, entry.path);
  }

  if (method === 'GET' && path === '/api/jobs') {
    // ?projectId 之前被静默忽略，跨项目隔离只能靠前端自己筛；这里按项目归属过滤。
    const scopeProject = new URL(requestIn.url, 'http://localhost').searchParams.get('projectId');
    const rows = db.prepare('SELECT id FROM jobs ORDER BY rowid DESC LIMIT 100').all().map(row => clean(loadJob(row.id)));
    return reply(scopeProject ? rows.filter(job => job.input?.projectId === scopeProject) : rows);
  }
  if (method === 'POST' && path === '/api/jobs') return reply(await start(payload), 202);
  const jobMatch = /^\/api\/jobs\/([a-f0-9-]{36})(?:\/([a-z]+)(?:\/([a-z0-9.-]+))?)?$/.exec(path);
  if (jobMatch) {
    const [, id, action, file] = jobMatch;
    const job = loadJob(id);
    if (method === 'GET' && !action) return reply(clean(job));
    if (method === 'POST' && action === 'cancel') {
      if (!['queued', 'running'].includes(job.status)) throw fail(409, '任务已结束');
      const ownedGpu = gpuOwner === id;
      const runningStage = Object.entries(job.stages ?? {}).find(([, value]) => value?.status === 'running')?.[0] ?? null;
      const cancelledAt = new Date().toISOString();
      job.statusHistory = [...(Array.isArray(job.statusHistory) ? job.statusHistory : []),
        { status: job.status, at: cancelledAt, error: job.error ?? '', execution: job.execution ?? null, event: 'cancel' }].slice(-50);
      job.status = 'cancelled';
      job.cancelledAt = cancelledAt;
      if (runningStage) {
        const stageRecord = job.stages[runningStage];
        const attempt = Number.isInteger(stageRecord.attempt) ? stageRecord.attempt : null;
        job.stages[runningStage] = {
          ...stageRecord, status: 'cancelled', ended: cancelledAt,
          attempts: [...(Array.isArray(stageRecord.attempts) ? stageRecord.attempts : []),
            { attempt, status: 'cancelled', started: stageRecord.started ?? null, ended: cancelledAt }].slice(-20),
        };
      }
      // 取消要立刻释放执行资源：中止本任务的控制器、归还显卡占用，后续排队任务才能在本轮被调度（UI-04）。
      active.get(id)?.abort();
      if (ownedGpu) gpuOwner = null;
      commitJob(job, job.rev, [{
        type: 'job.cancelled', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
        versionId: job.input?.planVersionId ?? null, jobId: job.id, executionId: job.execution ?? null,
        stage: runningStage, status: 'cancelled', actor: 'studio.workbench',
        detail: { release: { gpu: ownedGpu, stage: runningStage, controller: active.has(id) }, completedStages: Object.entries(job.stages ?? {}).filter(([, value]) => value?.status === 'succeeded').map(([name]) => name) },
      }]);
      return reply({ ...clean(job), release: { gpu: ownedGpu, stage: runningStage, controller: active.has(id) } });
    }
    if (method === 'POST' && action === 'retry') {
      if (!['failed', 'interrupted', 'cancelled'].includes(job.status) || active.has(id)) throw fail(409, '当前任务无法重试');
      const { latest } = payload;
      // 显式“使用最新模型重试”先解析全部待重跑角色，任何角色未绑定/未探测/停用都明确报错，
      // 不在部分角色已换配置的情况下继续。普通重试完全不碰 job.config。
      let latestConfigs = null;
      if (latest) {
        latestConfigs = {};
        for (const [step, name] of [['direct', 'director'], ['review', 'reviewer'], ['quality', 'video_reviewer']]) {
          if (job.stages[step]?.status === 'succeeded') continue;
          try {
            const bound = resolveAgentConfig(db, sealer, name, job.input.modelOverrides?.[name], { requireReady: true });
            const live = liveModelConfig(bound);
            if (name === 'video_reviewer') {
              const modelRec = bound.modelId ? getRecord(db, 'models', bound.modelId) : null;
              const probeItems = Array.isArray(modelRec?.probe?.items) ? modelRec.probe.items : null;
              const probedImage = probeItems?.some(item => (item?.id === 'imageInput' || item?.id === 'image') && item?.status === 'supported');
              if (probeItems) live.probe = { ...(live.probe ?? {}), items: probeItems };
              if (probedImage && live.capabilities?.imageInput === undefined) {
                live.capabilities = { ...(live.capabilities ?? {}), imageInput: true };
              }
            }
            latestConfigs[name] = live;
          } catch (error) {
            if (name !== 'video_reviewer') throw error;
          }
        }
      }
      const retriedFrom = job.status;
      // 先把旧成片复制到 history，并保留旧评审/旧指纹；新批次不得复用旧审核结论。
      const archived = await archiveFinalArtifact(job);
      const previousReview = job.review ? { ...job.review, archivedAt: new Date().toISOString(), batch: job.batch ?? 1 } : null;
      const previousFinal = archived ?? (job.finalArtifact ? { ...job.finalArtifact, archivedPath: null } : null);
      job.statusHistory = [...(Array.isArray(job.statusHistory) ? job.statusHistory : []),
        { status: job.status, at: new Date().toISOString(), error: job.error ?? '', execution: job.execution ?? null, event: 'retry' }].slice(-50);
      job.retryCount = (Number.isInteger(job.retryCount) ? job.retryCount : 0) + 1;
      job.batch = (Number.isInteger(job.batch) ? job.batch : 1) + 1;
      job.cancelledAt = null;
      job.reviewHistory = [...(Array.isArray(job.reviewHistory) ? job.reviewHistory : []), ...(previousReview ? [previousReview] : [])].slice(-20);
      job.artifactHistory = [...(Array.isArray(job.artifactHistory) ? job.artifactHistory : []), ...(previousFinal ? [previousFinal] : [])].slice(-20);
      job.finalArtifact = null;
      // 技术评审结论随质量阶段重建；未完成质量阶段时清空旧结论，避免重试后仍显示上一次失败/通过。
      delete job.review;
      if (latest) {
        for (const [step, name] of [['direct', 'director'], ['review', 'reviewer'], ['quality', 'video_reviewer']]) {
          if (job.stages[step]?.status === 'succeeded') continue;
          const previous = job.config?.[name] ?? null;
          if (previous) {
            job.configHistory = [...(Array.isArray(job.configHistory) ? job.configHistory : []), {
              batch: job.batch - 1, reason: 'retry_latest', agentRole: name, savedAt: new Date().toISOString(),
              models: modelSummary({ [name]: previous }), config: previous,
            }].slice(-20);
          }
          if (latestConfigs[name]) job.config[name] = latestConfigs[name];
          else if (name === 'video_reviewer') delete job.config[name];
        }
        // 配音不属于模型目录，继续沿用旧节点配置。
        if (job.stages.voice?.status !== 'succeeded') {
          const voice = getSetting('voice');
          if (voice?.url || voice?.model) job.config.voice = voice;
        }
      }
      // 若 compose 已成功，成片文件仍是本批次输入；重新采集本批次身份，但不继承旧人工结论。
      if (job.stages.compose?.status === 'succeeded') {
        const identity = await artifactIdentity(job, {
          attempt: job.stages.compose.attempt ?? null,
          executionId: job.stages.compose.executionId ?? job.execution ?? null,
          batch: job.batch,
        });
        if (identity) job.finalArtifact = identity;
      }
      // 重试沿用同一 jobId（工作台当前详情页依赖它），但保留 statusHistory / stage.attempts / state_events / reviewHistory / artifactHistory 多层历史。
      return reply(await enqueue(job, [{
        type: 'job.retry.requested', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
        versionId: job.input?.planVersionId ?? null, jobId: job.id, executionId: job.execution ?? null,
        status: 'queued', actor: 'studio.workbench',
        detail: { fromStatus: retriedFrom, latestModel: Boolean(latest), retryCount: job.retryCount, batch: job.batch, archived: archived?.archivedPath ?? null, succeededStages: Object.entries(job.stages ?? {}).filter(([, value]) => value?.status === 'succeeded').map(([name]) => name) },
      }]));
    }
    if (method === 'POST' && action === 'revise') return reply(await start(payload, job), 202);
    if (method === 'POST' && action === 'notes') {
      const input = payload;
      const text = String(input.text ?? '').trim().slice(0, 5000);
      if (!text) throw fail(400, '请填写审片意见');
      job.notes = Array.isArray(job.notes) ? job.notes : [];
      job.notes.push({ text, at: String(input.at ?? '').slice(0, 40), created: new Date().toISOString() });
      commitJob(job, job.rev, [{ type: 'review.note', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
        jobId: job.id, status: job.status, actor: 'studio.workbench', detail: { text: text.slice(0, 500) } }]);
      return reply(clean(job));
    }
    if (['GET', 'HEAD'].includes(method) && action === 'files') {
      if (file === 'final.mp4') return stream(requestIn, response, join(runtime, 'video', 'videos', `${id}.mp4`));
      if (file && /^(?:plan\.json|binding\.json|timeline\.json|director-validation\.json|director-findings\.json|dsl\.json|ir\.json|director-review\.json|compile-report\.json|compile\.log|validate\.log|assets\.json|render\.log|render-manifest\.json|render-verify\.json|quality\.json|portrait-safety\.json|audio-plan\.json|audio-audit\.json|audio-film-audit\.json|audio-mix\.json|export-receipt\.json|quality-review\.json|quality-review\.md|review-evidence\.json|review-l1\.json|review-l1\.sidecar\.json|review-human\.json|subtitles\.srt|voice-\d+\.wav)$/.test(file)) {
        return stream(requestIn, response, join(runtime, 'jobs', id, file));
      }
      return reply((await readdir(join(runtime, 'jobs', id))).filter(name => /\.(json|log|srt|wav)$/.test(name) && name !== 'asset-index.json' && !name.endsWith('.receipt.json')));
    }
  }
  if (method === 'GET' && path === '/api/resources') {
    const include = new URL(requestIn.url, 'http://localhost').searchParams.get('include') === 'all' ? 'all' : 'production';
    return reply(await resources(include));
  }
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
    const nowIso = new Date().toISOString();
    const cleanName = String(input.name ?? input.filename ?? '').trim().slice(0, 150) || String(input.filename).slice(0, 150);
    const kind = typeof input.kind === 'string' && input.kind.trim() ? input.kind.trim().slice(0, 40) : '参考文件';
    const category = typeof input.category === 'string' && input.category.trim() ? input.category.trim().slice(0, 40) : 'reference';
    const notes = typeof input.notes === 'string' ? input.notes.slice(0, 1000) : '';
    const voiceAllowed = suffix === '.wav' && Boolean(input.voiceAllowed);
    const reviewStatus = input.registerForReview ? 'pending_review' : 'unreviewed';
    const record = {
      id,
      name: cleanName,
      suffix,
      production: false,
      kind,
      category,
      notes,
      archived: false,
      voiceAllowed,
      uploaded: true,
      reviewStatus,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveResource(record);
    return reply({ ...referenceView(record), id: record.id, name: record.name, suffix: record.suffix, sha256: record.sha256 }, 201);
  }
  if (path.startsWith('/api/resources/') && path.endsWith('/register')) {
    if (method !== 'POST') throw fail(405, '仅支持 POST');
    const rawId = path.slice('/api/resources/'.length, -'/register'.length);
    const id = decodeURIComponent(rawId);
    const entry = (await resources('all')).find(item => item.id === id);
    if (!entry) throw fail(404, '素材不存在');
    if (entry.ref) {
      const err = fail(409, '生产索引资产由描述符审核管理，不支持参考资产登记');
      err.code = 'ASSET_INDEX_PROTECTED';
      throw err;
    }
    const input = payload;
    const reviewStatus = typeof input.reviewStatus === 'string' && input.reviewStatus.trim()
      ? input.reviewStatus.trim()
      : 'pending_review';
    if (!['unreviewed', 'pending_review', 'approved_reference'].includes(reviewStatus)) {
      throw fail(400, 'reviewStatus 必须为 unreviewed、pending_review 或 approved_reference');
    }
    const stored = JSON.parse(db.prepare('SELECT record FROM resources WHERE id=?').get(entry.id)?.record ?? '{}');
    const record = {
      ...stored,
      id: entry.id,
      name: input.name !== undefined ? (String(input.name).trim().slice(0, 150) || stored.name || entry.name) : (stored.name ?? entry.name),
      kind: input.kind !== undefined ? String(input.kind).trim().slice(0, 40) : (stored.kind ?? entry.kind),
      category: input.category !== undefined ? String(input.category).trim().slice(0, 40) : (stored.category ?? entry.category ?? 'reference'),
      notes: input.notes !== undefined ? String(input.notes).slice(0, 1000) : (stored.notes ?? entry.notes ?? ''),
      reviewStatus,
      updatedAt: new Date().toISOString(),
    };
    saveResource(record);
    return reply(referenceView(record));
  }
  if (path.startsWith('/api/resources/')) {
    const id = decodeURIComponent(path.slice('/api/resources/'.length));
    const entry = (await resources('all')).find(item => item.id === id);
    if (!entry) throw fail(404, '素材不存在');
    const wantMeta = new URL(requestIn.url, 'http://localhost').searchParams.get('meta') === '1';
    // 上传文件默认按原始字节返回（现有前端预览依赖此行为）；?meta=1 或资产引用返回元数据。
    if (method === 'GET' && entry.suffix && !wantMeta) return stream(requestIn, response, join(runtime, 'uploads', entry.id + entry.suffix));
    if (method === 'GET') {
      if (entry.ref) return reply(await assetDetail({ runtimeDir: runtime, id: entry.ref, overrides: resourceOverrides() }));
      return reply(entry);
    }
    if (['POST', 'PUT', 'PATCH'].includes(method)) {
      const input = payload;
      const stored = JSON.parse(db.prepare('SELECT record FROM resources WHERE id=?').get(entry.id)?.record ?? '{}');
      const nextName = input.name !== undefined
        ? (String(input.name).trim().slice(0, 150) || stored.name || entry.name)
        : (stored.name ?? entry.name);
      const nextNotes = input.notes !== undefined
        ? String(input.notes).slice(0, 1000)
        : (stored.notes ?? entry.notes ?? '');
      const nextArchived = input.archived !== undefined
        ? Boolean(input.archived)
        : Boolean(stored.archived ?? entry.archived);
      const nextVoiceAllowed = entry.suffix === '.wav'
        ? (input.voiceAllowed !== undefined ? Boolean(input.voiceAllowed) : Boolean(stored.voiceAllowed))
        : false;
      const nextReviewStatus = !entry.ref && typeof input.reviewStatus === 'string' && ['unreviewed', 'pending_review', 'approved_reference'].includes(input.reviewStatus)
        ? input.reviewStatus
        : stored.reviewStatus;
      const record = {
        ...stored,
        id: entry.id,
        name: nextName,
        notes: nextNotes,
        archived: nextArchived,
        voiceAllowed: nextVoiceAllowed,
        kind: input.kind !== undefined ? String(input.kind).trim().slice(0, 40) : (stored.kind ?? entry.kind),
        category: input.category !== undefined ? String(input.category).trim().slice(0, 40) : (stored.category ?? entry.category),
        tags: Array.isArray(input.tags) ? input.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 40) : stored.tags,
        ...(nextReviewStatus ? { reviewStatus: nextReviewStatus } : {}),
        updatedAt: new Date().toISOString(),
      };
      saveResource(record);
      if (entry.ref) {
        return reply(await assetDetail({ runtimeDir: runtime, id: entry.ref, overrides: resourceOverrides() }));
      }
      return reply(referenceView(record));
    }
    if (method === 'DELETE') {
      if (entry.ref) {
        const err = fail(409, '资产索引条目不支持物理删除，请使用归档（archived: true）');
        err.code = 'ASSET_INDEX_PROTECTED';
        throw err;
      }
      if (entry.suffix) {
        await unlink(join(runtime, 'uploads', entry.id + entry.suffix)).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      db.prepare('DELETE FROM resources WHERE id=?').run(entry.id);
      return reply({ ok: true, deleted: true, id: entry.id });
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
    // 只导出可公开的模型目录字段：publicProvider/publicModel 已剥离 sealed key；绑定不导出密钥。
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
  // SPA 静态资源与 HTML5 History Fallback：不拦截 /api/*、/internal/*、/uploads/*、/exports/*、/video/*、/renders/*；
  // 显式静态资源扩展名若不存在则返回 404，其余前端路由回退到 studio/public/index.html。
  const nonSpaPrefixes = ['/api/', '/internal/', '/uploads/', '/exports/', '/video/', '/renders/'];
  const staticAssetExts = new Set([
    '.js', '.mjs', '.css', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg',
    '.woff', '.woff2', '.ttf', '.ico', '.map', '.json',
  ]);
  if (['GET', 'HEAD'].includes(method) && !nonSpaPrefixes.some(prefix => path.startsWith(prefix)) && !['/api', '/internal', '/uploads', '/exports', '/video', '/renders'].includes(path)) {
    const publicRoot = join(import.meta.dirname, 'public');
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
  throw fail(404, '页面或操作不存在');
}

const server = http.createServer((request, response) => handle(request, response).catch(error => {
  if (!response.headersSent) {
    const errorBody = { error: errorText(error) };
    if (error.code) errorBody.code = error.code;
    if (error.currentRev !== undefined) errorBody.currentRev = error.currentRev;
    if (error.expectedRev !== undefined) errorBody.expectedRev = error.expectedRev;
    send(response, error.status ?? 500, errorBody);
  } else response.destroy();
}));
server.requestTimeout = 0;
server.on('close', () => previewQueue.close());
server.listen(Number(process.env.PORT ?? 8787), process.env.STUDIO_BIND ?? (process.env.STUDIO_PROJECT ? '0.0.0.0' : '127.0.0.1'));

