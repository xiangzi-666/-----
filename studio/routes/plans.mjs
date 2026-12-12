import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  fail, getRecord, appendEvent, saveVersioned, readRev, transaction,
} from '../db.mjs';
import { resolveAgentConfig, freezeModelSnapshot } from '../models.mjs';
import { projectApi } from '../projects.mjs';
import {
  DIRECTOR_PLAN_FORMAT, isDirectorPlanRecord,
  buildManualDirectorPlan, applyManualPlanEdits, validateDirectorPlan,
  normalizeVoiceMap, normalizeSoundDesign, normalizeDialogueConfig,
} from '../planSupport.mjs';
import {
  timelineAnchors, timelineAnchorsFromPlan, normalizeLines, scheduleTimeline, computeRecommendedShotExtensions,
} from '../audio.mjs';
import { synthesizeAll } from '../audio-tts.mjs';
import { directorApi, requestPlan, directorResult as directorTaskResult, directorDsl } from '../directorClient.mjs';
import { assetCatalog, loadAssetIndex } from '../resourceMeta.mjs';
import { orchestrateStoryPlan } from '../storyOrchestrator.mjs';
import { retrieveKnowledgeForTask } from '../knowledge.mjs';
import { injectKnowledgeIntoBrief } from '../shared/utils.mjs';

export function createPlanHelpers({
  db, runtime, project, sealer, previewQueue, observability,
  resourceHelpers, getSetting, resolveTtsEndpoint,
}) {
  const { resolveAuthorizedVoiceSample, validateVoiceMapSamples } = resourceHelpers;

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

  function previewPlan(planId) {
    const entry = previewQueue.enqueue(planId);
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

  function directorModelConfig(override) {
    const bound = resolveAgentConfig(db, sealer, 'director', override);
    if (!bound) return null;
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
      baseUrl: String(bound.url ?? '').replace('host.docker.internal', '127.0.0.1').replace('://localhost', '://127.0.0.1'),
      modelName: mcpMode ? (doubao?.cliModelId ?? bound.providerModelName ?? bound.model) : (bound.providerModelName ?? bound.model),
      contextWindowTokens: bound.contextWindowTokens ?? undefined,
      params: { ...(bound.params ?? {}), ...(effort ? { effort } : {}) },
      capabilities: bound.capabilities ?? undefined,
      budget: bound.budget ?? undefined,
      apiKey: bound.key || undefined,
      ...(mcpMode ? { mode: 'mcp' } : {}),
      executionStrategy: strategy,
    };
  }

  async function readAssetIndexSafe() {
    try {
      const index = await loadAssetIndex(runtime);
      if (index && typeof index === 'object') {
        return {
          schema: index.schema ?? 'asset-index/1',
          ...index,
          assets: index.assets && typeof index.assets === 'object' ? index.assets : {},
        };
      }
    } catch {
      // 索引缺失或不可读时安全回退为空索引
    }
    return { schema: 'asset-index/1', assets: {} };
  }

  async function readCapabilitiesSafe() {
    const raw = await readFile(join(project, 'engine-capabilities.json'), 'utf8').catch(() => null);
    return raw ? JSON.parse(raw) : null;
  }

  async function readSceneGeometry(assetIndex) {
    const entries = assetIndex?.assets && typeof assetIndex.assets === 'object' ? Object.values(assetIndex.assets) : [];
    const scenes = {};
    const characters = {};
    const assetRoot = (process.env.STUDIO_ASSET_ROOT ?? '').trim();
    const relocate = (path) => {
      if (!assetRoot || !path) return null;
      const tail = String(path).replaceAll('\\', '/').split('/assets/')[1];
      return tail ? join(assetRoot, tail) : null;
    };
    await Promise.all(entries.map(async (item) => {
      if (!item?.descriptor_path || (item.kind !== 'scene' && item.kind !== 'character')) return;
      const ref = item.ref ?? (item.asset_id ? `${item.asset_id}@${item.version ?? 1}` : null);
      if (!ref) return;
      let descriptor = null;
      for (const candidate of [item.descriptor_path, relocate(item.descriptor_path)].filter(Boolean)) {
        try { descriptor = JSON.parse(await readFile(candidate, 'utf8')); break; } catch { /* 换下一个候选路径 */ }
      }
      if (!descriptor) return;
      if (item.kind === 'scene' && descriptor.scene) {
        const sceneGeo = {
          groundY: descriptor.scene.ground_y,
          walkBounds: descriptor.scene.walk_bounds ?? null,
          obstacles: Array.isArray(descriptor.scene.obstacles) ? descriptor.scene.obstacles : [],
        };
        scenes[ref] = sceneGeo;
        if (item.asset_id && !scenes[item.asset_id]) scenes[item.asset_id] = sceneGeo;
      } else if (item.kind === 'character' && descriptor.bounds) {
        const charGeo = {
          ...descriptor.bounds,
          actions: Array.isArray(descriptor.actions) ? descriptor.actions.map(action => String(action?.id ?? '')).filter(Boolean) : null,
        };
        characters[ref] = charGeo;
        if (item.asset_id && !characters[item.asset_id]) characters[item.asset_id] = charGeo;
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

  return {
    persistPlanAudioFields,
    measurePlanAudio,
    previewPlan,
    triggerAutoPreview,
    directorModelConfig,
    readAssetIndexSafe,
    readCapabilitiesSafe,
    readSceneGeometry,
    ingestPlanModelCalls,
    previewInfo,
  };
}

/** 浏览器不该看到任何凭据：导演任务里的 modelConfig.apiKey 一律抹掉后再下发。 */
function redactDirectorTask(body) {
  if (!body || typeof body !== 'object' || !body.task) return body;
  const task = body.task;
  const modelConfig = task.modelConfig;
  if (!modelConfig || !modelConfig.apiKey) return body;
  return { ...body, task: { ...task, modelConfig: { ...modelConfig, apiKey: null, apiKeyRedacted: true } } };
}

export async function handleDirectorRoutes(ctx, { method, path, payload, requestIn, reply }) {
  const { db, planHelpers, opsHelpers } = ctx;
  const { directorModelConfig } = planHelpers;
  const { opsRequest } = opsHelpers;

  if (method === 'POST' && path === '/api/director/tasks') {
    const modelConfig = directorModelConfig(payload?.modelOverrides?.director ?? null);
    if (!modelConfig) throw fail(409, '工作台未绑定 director 模型：请先在模型与 Agent 管理中完成绑定与能力测试');
    const rawBrief = payload?.brief;
    let brief = typeof rawBrief === 'string' ? rawBrief : (rawBrief == null ? '' : String(rawBrief));
    if (payload?.useKnowledge !== false) {
      const retrievedKnowledge = retrieveKnowledgeForTask(db, {
        genre: payload?.knowledgeGenre ?? '',
        stage: 'director',
        script: payload?.script ?? '',
        query: `${payload?.title ?? ''} ${brief}`,
      });
      const appliedRuleIds = retrievedKnowledge?.rules?.map(r => r.id) ?? [];
      if (retrievedKnowledge?.promptInjection && (appliedRuleIds.length > 0 || (retrievedKnowledge.cases?.length ?? 0) > 0)) {
        brief = injectKnowledgeIntoBrief(brief, retrievedKnowledge.promptInjection);
      }
    }
    const { mode, executionStrategy, ...modelConfigBody } = modelConfig;
    const started = await directorApi('POST', path, {
      ...payload,
      ...(brief ? { brief } : {}),
      modelConfig: modelConfigBody,
      reviewRequired: false,
      ...(mode ? { mode } : {}),
      executionStrategy: executionStrategy ?? null,
    });
    return reply(redactDirectorTask(started.body), started.status);
  }

  if (method === 'GET' && path === '/api/director/tasks') {
    const limit = Number(new URL(requestIn.url, 'http://localhost').searchParams.get('limit') ?? 10);
    const listed = await directorApi('GET', '/api/director/tasks', { limit: Number.isFinite(limit) ? limit : 10 });
    if (listed) return reply(listed.body, listed.status);
  }

  if (/^\/api\/director\/tasks\/[a-z0-9-]+(?:\/(events|result|cancel))?$/.test(path)) {
    const proxied = await directorApi(method, path, payload);
    if (proxied) return reply(redactDirectorTask(proxied.body), proxied.status);
  }

  if (method === 'POST' && path === '/api/plans/from-director') {
    const directorTaskId = String(payload.directorTaskId ?? '');
    if (!/^task-[a-z0-9-]+$/.test(directorTaskId)) throw fail(400, '导演任务编号无效');
    const projectId = String(payload.projectId ?? '');
    if (!projectId || !getRecord(db, 'projects', projectId)) throw fail(400, '请选择有效项目：导演产物不能落到未归属的项目');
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

  return undefined;
}

export async function handlePreviewRoutes(ctx, { method, path, requestIn, response, reply }) {
  const { planHelpers, stream } = ctx;
  const { previewInfo } = planHelpers;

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

  return undefined;
}

export async function handlePlansRoutes(ctx, { method, path, payload, requestIn, reply }) {
  const { db, runtime, uuid, resourceHelpers, planHelpers, jobEngine } = ctx;
  const { resolveAuthorizedVoiceSample, validateVoiceMapSamples, resourceOverrides } = resourceHelpers;
  const {
    persistPlanAudioFields, measurePlanAudio, previewPlan, triggerAutoPreview,
    directorModelConfig, readAssetIndexSafe, readCapabilitiesSafe, readSceneGeometry, ingestPlanModelCalls,
  } = planHelpers;
  const { loadJob } = jobEngine;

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
    const rawDirectorInput = payload.directorInput;
    if (!rawDirectorInput || typeof rawDirectorInput !== 'object' || !Array.isArray(rawDirectorInput.cast) || !rawDirectorInput.cast.length) {
      throw fail(400, '需要结构化 directorInput（至少含 cast[]）');
    }
    const directorInput = { ...rawDirectorInput };
    const retrievedKnowledge = payload.useKnowledge !== false
      ? retrieveKnowledgeForTask(db, {
        genre: payload.knowledgeGenre ?? '',
        stage: 'director',
        script: directorInput.script ?? '',
        query: `${directorInput.title ?? ''} ${directorInput.brief ?? ''}`,
      })
      : null;
    const appliedRuleIds = retrievedKnowledge?.rules?.map(r => r.id) ?? [];
    if (retrievedKnowledge?.promptInjection && (appliedRuleIds.length > 0 || (retrievedKnowledge.cases?.length ?? 0) > 0)) {
      directorInput.knowledgeHints = retrievedKnowledge.promptInjection;
      directorInput.brief = injectKnowledgeIntoBrief(directorInput.brief, retrievedKnowledge.promptInjection);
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
    if (appliedRuleIds.length > 0) {
      const nextPlan = { ...resultPlan, appliedRuleIds, updatedAt: new Date().toISOString() };
      const savedRev = transaction(db, () => {
        const currentRev = readRev(db, 'plan_versions', resultPlan.id);
        return saveVersioned(db, 'plan_versions', resultPlan.id, nextPlan, currentRev);
      });
      resultPlan = { ...nextPlan, rev: savedRev };
    }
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

  return undefined;
}
