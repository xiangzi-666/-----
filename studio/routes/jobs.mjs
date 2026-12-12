import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { request } from '../pipeline.mjs';
import { stages } from '../workflow.mjs';
import {
  fail, getRecord, deleteRecord, appendEvent, insertVersioned, saveVersioned, transaction,
} from '../db.mjs';
import { resolveAgentConfig, freezeModelSnapshot } from '../models.mjs';
import { productionPlanInput, productionPlanBundle } from '../projects.mjs';
import {
  DIRECTOR_PLAN_FORMAT, isDirectorPlanRecord,
  normalizeVoiceMap, normalizeSoundDesign,
} from '../planSupport.mjs';

export function createJobEngine({
  db, runtime, urls, sealer, pipeline, observability,
  fakePipeline, uuid, resourceHelpers, getSetting, errorText,
}) {
  const { catalog, resolveAuthorizedVoiceSample, validateVoiceMapSamples } = resourceHelpers;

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

  function stageModelRef(config, stageName) {
    const role = stageName === 'direct' ? 'director' : stageName === 'review' ? 'reviewer' : null;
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

  function commitJob(job, expectedRev, events = []) {
    return transaction(db, () => {
      const rev = store(job, expectedRev);
      for (const event of events) appendEvent(db, typeof event === 'function' ? event(rev) : event);
      return rev;
    });
  }

  const active = new Map();
  let gpuOwner = null;

  for (const row of db.prepare('SELECT id FROM jobs').all()) {
    const job = readJob(row.id);
    if (!['running', 'queued'].includes(job.status)) continue;
    const previous = job.status;
    job.status = 'interrupted';
    for (const st of Object.values(job.stages ?? {})) if (st.status === 'running') st.status = 'interrupted';
    job.error = '服务曾重启，已保留完成步骤，可从中断处重跑';
    commitJob(job, job.rev, [{
      type: 'job.interrupted', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
      versionId: job.input?.planVersionId ?? null, jobId: job.id, executionId: job.execution ?? null,
      status: 'interrupted', errorCode: 'SERVICE_RESTART', actor: 'studio.startup',
      detail: { previousStatus: previous },
    }]);
  }

  function reapStalled(job) {
    const elapsed = Date.now() - Date.parse(job.updated);
    const allowance = job.status === 'queued' ? 120000 : 90000;
    if (!['queued', 'running'].includes(job.status) || active.has(job.id) || elapsed <= allowance) return job;
    const previous = job.status;
    job.status = 'interrupted';
    job.error = 'n8n 长时间没有推进任务，已保留完成步骤';
    for (const st of Object.values(job.stages ?? {})) if (st?.status === 'running') st.status = 'interrupted';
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
    if (!parent && (assets.length > 16 || assets.some(assetId => !allowed.has(assetId)))) throw fail(400, '请选择已交付且未归档的素材');
    const starts = Array.isArray(input.starts) ? input.starts : [];
    const tones = Array.isArray(input.tones) ? input.tones.map(tone => String(tone).slice(0, 100)) : [];
    if (starts.length > lines.length || tones.length > lines.length || starts.some(at => at !== undefined && at !== null && (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > 600))) throw fail(400, '配音起点和语气配置无效');
    const outputLayout = input.outputLayout === 'portrait' ? 'portrait' : 'native';
    const value = { mode, brief, assets, lines, starts, tones, outputLayout, voice: String(input.voice ?? '请以自然的普通话叙述。').slice(0, 140),
      assetVersions: available.filter(item => assets.includes(item.id)).map(({ id: assetId, sha256 }) => ({ id: assetId, sha256 })) };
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
      const voice = getSetting('voice');
      if (voice?.url || voice?.model) config.voice = voice;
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
      for (const st of stages.slice(0, 4)) job.stages[st] = parent.stages[st];
      for (const name of ['dsl.json', 'ir.json', 'asset-index.json', 'render-manifest.json', 'render-verify.json', 'director-review.json']) {
        await readFile(join(runtime, 'jobs', parent.id, name)).then(data => writeFile(join(directory, name), data), error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
    }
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
        job.stages[name] = { ...job.stages[name], executionId: input.execution };
        commitJob(job, job.rev, [{
          type: 'job.stage.reused', projectId: job.input?.projectId ?? null, planId: job.input?.planVersionId ?? null,
          jobId: job.id, executionId: input.execution, stage: name,
          attempt: job.stages[name].attempt ?? null, status: 'succeeded',
          detail: { reason: 'retry_reuse', previousExecution: storedExecution, batch: job.batch ?? 1 },
        }]);
        return { reused: true, stage: name, status: 'succeeded' };
      }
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
      if (error.review) current.review = error.review;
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

  return {
    modelSummary,
    liveModelConfig,
    clean,
    readJob,
    commitJob,
    loadJob,
    start,
    stage,
    enqueue,
    artifactIdentity,
    archiveFinalArtifact,
    active,
    getGpuOwner: () => gpuOwner,
    setGpuOwner: (v) => { gpuOwner = v; },
  };
}

export async function handleReviewAndJobRoutes(ctx, { method, path, payload, requestIn, response, reply }) {
  const { db, runtime, sealer, reviewDesk, stream, getSetting, jobEngine } = ctx;
  const {
    modelSummary, liveModelConfig, clean, commitJob, loadJob, start, enqueue,
    artifactIdentity, archiveFinalArtifact, active, getGpuOwner, setGpuOwner,
  } = jobEngine;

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
    const search = new URL(requestIn.url, 'http://localhost').searchParams;
    const scopeProject = search.get('projectId');
    const unlinkedOnly = ['1', 'true', 'yes'].includes(String(search.get('unlinked') ?? '').toLowerCase());
    if (unlinkedOnly) {
      const rows = db.prepare(
        "SELECT id FROM jobs WHERE json_extract(record, '$.input.projectId') IS NULL OR json_extract(record, '$.input.projectId') = '' ORDER BY rowid DESC",
      ).all().map(row => clean(loadJob(row.id)));
      return reply(rows);
    }
    if (scopeProject) {
      const rows = db.prepare(
        "SELECT id FROM jobs WHERE json_extract(record, '$.input.projectId') = ? ORDER BY rowid DESC LIMIT 100",
      ).all(scopeProject).map(row => clean(loadJob(row.id)));
      return reply(rows);
    }
    const rows = db.prepare('SELECT id FROM jobs ORDER BY rowid DESC LIMIT 100').all().map(row => clean(loadJob(row.id)));
    return reply(rows);
  }
  if (method === 'POST' && path === '/api/jobs') return reply(await start(payload), 202);
  if (method === 'POST' && path === '/api/jobs/batch-delete') {
    const rawIds = Array.isArray(payload?.ids) ? [...new Set(payload.ids.map(x => String(x ?? '').trim()).filter(Boolean))] : [];
    if (!rawIds.length) throw fail(400, '请至少选择一个要删除的任务');
    const deletedIds = [];
    const skipped = [];
    const notFound = [];
    const toDelete = [];
    for (const id of rawIds) {
      if (!/^[a-f0-9-]{36}$/i.test(id)) {
        notFound.push(id);
        continue;
      }
      const row = db.prepare('SELECT id FROM jobs WHERE id=?').get(id);
      if (!row) {
        notFound.push(id);
        continue;
      }
      const job = loadJob(id);
      if (['queued', 'running'].includes(job.status) || active.has(id)) {
        skipped.push({ id, reason: 'ACTIVE_JOB', status: job.status });
        continue;
      }
      toDelete.push(job);
    }
    if (toDelete.length) {
      transaction(db, () => {
        for (const job of toDelete) {
          deleteRecord(db, 'jobs', job.id);
          appendEvent(db, {
            type: 'job.deleted',
            projectId: job.input?.projectId ?? null,
            planId: job.input?.planVersionId ?? null,
            versionId: job.input?.planVersionId ?? null,
            jobId: job.id,
            actor: 'studio.workbench',
            detail: { previousStatus: job.status, batch: true },
          });
          deletedIds.push(job.id);
        }
      });
    }
    return reply({ ok: true, deletedIds, skipped, notFound });
  }
  if (method === 'POST' && path === '/api/jobs/cleanup-unlinked') {
    const includeSucceeded = payload?.includeSucceeded !== false;
    const dryRun = payload?.dryRun === true;
    const unlinkedRows = db.prepare(
      "SELECT id FROM jobs WHERE json_extract(record, '$.input.projectId') IS NULL OR json_extract(record, '$.input.projectId') = '' ORDER BY rowid DESC",
    ).all();
    const candidates = [];
    const skippedIds = [];
    const counts = { total: 0, succeeded: 0, failed: 0, other: 0 };
    for (const row of unlinkedRows) {
      const job = loadJob(row.id);
      if (['queued', 'running'].includes(job.status) || active.has(job.id)) {
        skippedIds.push(job.id);
        continue;
      }
      if (!includeSucceeded && job.status === 'succeeded') {
        skippedIds.push(job.id);
        continue;
      }
      candidates.push(job);
      counts.total += 1;
      if (job.status === 'succeeded') counts.succeeded += 1;
      else if (job.status === 'failed') counts.failed += 1;
      else counts.other += 1;
    }
    if (dryRun) {
      return reply({
        ok: true,
        dryRun: true,
        candidateIds: candidates.map(j => j.id),
        counts,
        skippedIds,
      });
    }
    const deletedIds = [];
    if (candidates.length) {
      transaction(db, () => {
        for (const job of candidates) {
          deleteRecord(db, 'jobs', job.id);
          appendEvent(db, {
            type: 'job.deleted',
            projectId: null,
            planId: job.input?.planVersionId ?? null,
            versionId: job.input?.planVersionId ?? null,
            jobId: job.id,
            actor: 'studio.workbench',
            detail: { previousStatus: job.status, reason: 'cleanup_unlinked' },
          });
          deletedIds.push(job.id);
        }
      });
    }
    const remainingUnlinked = db.prepare(
      "SELECT COUNT(*) AS n FROM jobs WHERE json_extract(record, '$.input.projectId') IS NULL OR json_extract(record, '$.input.projectId') = ''",
    ).get().n;
    return reply({
      ok: true,
      deletedIds,
      skippedIds,
      remainingUnlinked,
    });
  }
  const jobMatch = /^\/api\/jobs\/([a-f0-9-]{36})(?:\/([a-z]+)(?:\/([a-z0-9.-]+))?)?$/.exec(path);
  if (jobMatch) {
    const [, id, action, file] = jobMatch;
    const job = loadJob(id);
    if (method === 'GET' && !action) return reply(clean(job));
    if (method === 'DELETE' && !action) {
      if (['queued', 'running'].includes(job.status) || active.has(id)) {
        throw fail(409, '任务正在排队或运行中，请先取消后再删除');
      }
      transaction(db, () => {
        deleteRecord(db, 'jobs', id);
        appendEvent(db, {
          type: 'job.deleted',
          projectId: job.input?.projectId ?? null,
          planId: job.input?.planVersionId ?? null,
          versionId: job.input?.planVersionId ?? null,
          jobId: id,
          actor: 'studio.workbench',
          detail: { previousStatus: job.status },
        });
      });
      return reply({ ok: true, deleted: true, id });
    }
    if (method === 'POST' && action === 'cancel') {
      if (!['queued', 'running'].includes(job.status)) throw fail(409, '任务已结束');
      const ownedGpu = getGpuOwner() === id;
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
      active.get(id)?.abort();
      if (ownedGpu) setGpuOwner(null);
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
        if (job.stages.voice?.status !== 'succeeded') {
          const voice = getSetting('voice');
          if (voice?.url || voice?.model) job.config.voice = voice;
        }
      }
      if (job.stages.compose?.status === 'succeeded') {
        const identity = await artifactIdentity(job, {
          attempt: job.stages.compose.attempt ?? null,
          executionId: job.stages.compose.executionId ?? job.execution ?? null,
          batch: job.batch,
        });
        if (identity) job.finalArtifact = identity;
      }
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

  return undefined;
}
