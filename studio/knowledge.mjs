import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { appendEvent, deleteRecord, fail, getRecord, listRecords, putRecord, transaction } from './db.mjs';
import { getBinding, modelApi, resolveAgentConfig } from './models.mjs';
import { chat } from './pipeline.mjs';

export const KNOWLEDGE_STAGES = ['script', 'director', 'visual', 'audio', 'review'];
export const CASE_STATUSES = ['draft', 'verified', 'archived'];
export const RULE_STATUSES = ['draft', 'active', 'rolled_back'];
export const EXPERIMENT_DECISIONS = ['approve_rule', 'rollback_rule'];

const IMAGE_MIME_BY_SUFFIX = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function now() {
  return new Date().toISOString();
}

function coded(status, code, message, extra = {}) {
  return Object.assign(fail(status, message), { code, ...extra });
}

function cleanText(value, maxLen = 2000) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, maxLen);
}

function normalizeStringList(value, { maxItems = 40, maxLen = 500 } = {}) {
  if (!value) return [];
  const raw = Array.isArray(value)
    ? value
    : String(value)
      .split(/\r?\n/)
      .map(line => line.replace(/^\s*(?:[-*•]+|\d+[.)、])\s*/, '').trim());
  const out = [];
  for (const item of raw) {
    const text = typeof item === 'object' && item !== null
      ? cleanText(item.detail ?? item.text ?? item.summary ?? JSON.stringify(item), maxLen)
      : cleanText(item, maxLen);
    if (text) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeTags(value) {
  const list = Array.isArray(value)
    ? value
    : String(value ?? '').split(/[,，、\s]+/);
  return [...new Set(list.map(t => cleanText(t, 40)).filter(Boolean))].slice(0, 20);
}

function normalizeStage(value, fallback = 'director') {
  if (!value) return fallback;
  const s = String(value).trim().toLowerCase();
  if (s === 'all') return 'all';
  if (KNOWLEDGE_STAGES.includes(s)) return s;
  throw coded(400, 'KNOWLEDGE_STAGE_INVALID', `stage 必须为 ${KNOWLEDGE_STAGES.join(' / ')} 之一`);
}

function parseModelJson(text) {
  const raw = String(text ?? '').trim();
  if (!raw) throw coded(502, 'KNOWLEDGE_MODEL_OUTPUT_INVALID', '模型返回空内容');
  const fenced = raw.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
  try {
    return JSON.parse(fenced);
  } catch {
    const firstBrace = fenced.indexOf('{');
    const lastBrace = fenced.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(fenced.slice(firstBrace, lastBrace + 1));
      } catch {
        // fall through
      }
    }
    throw coded(502, 'KNOWLEDGE_MODEL_OUTPUT_INVALID', '模型未返回可解析的 JSON 结构化拆解结果');
  }
}

function sortDescByTime(items) {
  return items.slice().sort((a, b) => String(b.updatedAt ?? b.createdAt ?? '').localeCompare(String(a.updatedAt ?? a.createdAt ?? '')));
}

// ─── 1. Reference Video Dissection ──────────────────────────────────────────

export function listReferences(db) {
  return sortDescByTime(listRecords(db, 'reference_analyses'));
}

export function getReference(db, id) {
  return getRecord(db, 'reference_analyses', String(id));
}

/**
 * 手动导入外部参考拆解（如人工在外部 Gemini 分析后的结构化笔记，见 Vision §9.1）。
 * 严格区分「实际观察 observations」与「推断解释 inferences」以及「可迁移方法 transferableMethods」和「原作特有元素 sourceSpecifics」。
 */
export function createManualReference(db, payload = {}) {
  const title = cleanText(payload.title ?? payload.name, 160);
  const sourceUrl = cleanText(payload.sourceUrl ?? payload.url, 500);
  const sourceLabel = cleanText(payload.sourceLabel ?? payload.source ?? '人工外部拆解导入', 120);
  const genre = cleanText(payload.genre, 60);
  const timeRange = cleanText(payload.timeRange, 80);
  const rawNotes = cleanText(payload.rawNotes ?? payload.notes, 12000);
  const observations = normalizeStringList(payload.observations);
  const inferences = normalizeStringList(payload.inferences);
  const transferableMethods = normalizeStringList(payload.transferableMethods);
  const sourceSpecifics = normalizeStringList(payload.sourceSpecifics);
  const resourceIds = Array.isArray(payload.resourceIds)
    ? payload.resourceIds.map(id => cleanText(id, 120)).filter(Boolean).slice(0, 12)
    : [];
  const tags = normalizeTags(payload.tags);

  if (!title && !rawNotes && !observations.length && !sourceUrl) {
    throw coded(400, 'REFERENCE_CONTENT_REQUIRED', '请至少填写参考标题、观察记录、原始拆解笔记或来源链接');
  }

  const ts = now();
  const record = {
    id: randomUUID(),
    title: title || sourceLabel || '未命名参考拆解',
    sourceUrl: sourceUrl || null,
    sourceLabel,
    genre,
    archiveCategory: cleanText(payload.archiveCategory, 60) || 'general',
    archiveStatus: cleanText(payload.archiveStatus, 32) || 'inbox',
    rating: Number.isInteger(Number(payload.rating)) && Number(payload.rating) >= 1 && Number(payload.rating) <= 5 ? Number(payload.rating) : null,
    timeRange: timeRange || null,
    tags,
    resourceIds,
    observations,
    inferences,
    transferableMethods,
    sourceSpecifics,
    rawNotes: rawNotes || null,
    modality: resourceIds.length ? 'manual_with_attachments' : 'manual_notes',
    analysisSource: 'manual_import',
    modelEvaluated: false,
    modelInfo: null,
    createdAt: ts,
    updatedAt: ts,
  };

  transaction(db, () => {
    putRecord(db, 'reference_analyses', record.id, record);
    appendEvent(db, {
      type: 'knowledge.reference.created',
      actor: 'studio.knowledge',
      detail: {
        referenceId: record.id,
        title: record.title,
        analysisSource: record.analysisSource,
        observationCount: record.observations.length,
        inferenceCount: record.inferences.length,
      },
    });
  });
  return record;
}

function modelSupportsImageInput(db, config) {
  const modelRec = config?.modelId ? getRecord(db, 'models', config.modelId) : null;
  const probeItems = Array.isArray(modelRec?.probe?.items) ? modelRec.probe.items : [];
  const probedSupported = probeItems.some(item => (item?.id === 'imageInput' || item?.id === 'image') && item?.status === 'supported');
  const probedUnsupported = probeItems.some(item => item?.id === 'imageInput' && item?.status === 'unsupported');
  const declaredImage = config?.capabilities?.imageInput === true
    || config?.capabilities?.image === true
    || config?.capabilities?.multimodal === true
    || modelRec?.capabilities?.imageInput === true
    || modelRec?.capabilities?.image === true
    || modelRec?.capabilities?.multimodal === true;
  return probedSupported || (!probedUnsupported && declaredImage);
}

function resolveKnowledgeModel(db, sealer, modelOverride = null) {
  if (modelOverride) {
    try {
      return resolveAgentConfig(db, sealer, 'optimizer', modelOverride, { requireReady: true });
    } catch (error) {
      throw coded(409, 'KNOWLEDGE_MODEL_NOT_READY', error.message, {
        role: 'optimizer',
        causeCode: error.code ?? null,
      });
    }
  }
  const optimizerBinding = getBinding(db, 'optimizer');
  const primaryRole = optimizerBinding?.modelId ? 'optimizer' : 'video_reviewer';
  try {
    return resolveAgentConfig(db, sealer, primaryRole, null, { requireReady: true });
  } catch (primaryErr) {
    if (primaryRole === 'optimizer') {
      const reviewerBinding = getBinding(db, 'video_reviewer');
      if (reviewerBinding?.modelId && !optimizerBinding.enabled) {
        try {
          return resolveAgentConfig(db, sealer, 'video_reviewer', null, { requireReady: true });
        } catch {
          // 保留主错误提示
        }
      }
    }
    throw coded(
      409,
      'KNOWLEDGE_MODEL_NOT_READY',
      `知识拆解模型未就绪（请先绑定并探测「导演优化」optimizer 或「视频内容评审」video_reviewer 模型，或改用手动导入外部拆解）：${primaryErr.message}`,
      { role: primaryRole, causeCode: primaryErr.code ?? null },
    );
  }
}

async function collectReferenceImages({ db, runtime, payload }) {
  const urls = [];
  const usedResourceIds = [];
  const resourceIds = Array.isArray(payload?.resourceIds) ? payload.resourceIds.slice(0, 8) : [];
  for (const rawId of resourceIds) {
    const rid = cleanText(rawId, 120);
    if (!rid) continue;
    const rec = getRecord(db, 'resources', rid);
    if (!rec) throw coded(404, 'RESOURCE_NOT_FOUND', `参考资源 ${rid} 不存在`);
    const suffix = String(rec.suffix ?? '').toLowerCase();
    const mime = IMAGE_MIME_BY_SUFFIX[suffix];
    if (!mime) {
      throw coded(400, 'REFERENCE_RESOURCE_NOT_IMAGE', `资源「${rec.name ?? rid}」(${suffix || '未知类型'}) 不是图片关键帧，无法直接做图像输入分析；请上传关键帧截图或改用文本笔记`);
    }
    const bytes = await readFile(join(runtime, 'uploads', `${rec.id}${suffix}`)).catch(err => {
      if (err.code === 'ENOENT') throw coded(404, 'RESOURCE_FILE_MISSING', `资源文件 ${rec.id}${suffix} 不存在`);
      throw err;
    });
    urls.push(`data:${mime};base64,${bytes.toString('base64')}`);
    usedResourceIds.push(rid);
  }

  const rawImages = [
    ...(Array.isArray(payload?.images) ? payload.images : []),
    ...(Array.isArray(payload?.frames) ? payload.frames : []),
  ].slice(0, 8);
  for (const item of rawImages) {
    if (typeof item === 'string' && item.trim()) {
      const s = item.trim();
      urls.push(s.startsWith('data:image/') ? s : `data:image/png;base64,${s}`);
    } else if (item && typeof item === 'object' && typeof item.base64 === 'string' && item.base64.trim()) {
      const mime = cleanText(item.mimeType ?? 'image/png', 40) || 'image/png';
      urls.push(`data:${mime};base64,${item.base64.trim()}`);
    }
  }
  return { urls, usedResourceIds };
}

/**
 * 调用绑定模型（optimizer，未绑定时回退 video_reviewer）对参考关键帧或文本进行结构化拆解。
 * - 无可用模型时诚实报 409 KNOWLEDGE_MODEL_NOT_READY；
 * - 传入图片但模型无 imageInput 时诚实报 409 KNOWLEDGE_MODEL_TEXT_ONLY（除非显式 allowTextOnly 并带文字输入）。
 */
export async function analyzeReferenceWithModel({ db, runtime, sealer, payload = {}, chatFn = null }) {
  const config = resolveKnowledgeModel(db, sealer, payload?.modelOverride ?? null);
  const { urls: imageUrls, usedResourceIds } = await collectReferenceImages({ db, runtime, payload });
  const transcript = cleanText(payload.transcript, 12000);
  const notes = cleanText(payload.notes ?? payload.rawNotes, 12000);
  const title = cleanText(payload.title, 160);
  const sourceUrl = cleanText(payload.sourceUrl ?? payload.url, 500);
  const genre = cleanText(payload.genre, 60);
  const hasImages = imageUrls.length > 0;
  const hasText = Boolean(transcript || notes);

  if (!hasImages && !hasText) {
    throw coded(400, 'REFERENCE_INPUT_REQUIRED', '请提供至少一张关键帧图片（resourceIds/images）或参考字幕/文字说明');
  }

  const canImage = modelSupportsImageInput(db, config);
  let modality = 'text_only';
  if (hasImages) {
    if (!canImage) {
      if (payload.allowTextOnly === true && hasText) {
        modality = 'text_only';
      } else {
        throw coded(
          409,
          'KNOWLEDGE_MODEL_TEXT_ONLY',
          `当前绑定模型「${config.model}」不支持图片输入（imageInput），无法解析关键帧；请改绑多模态模型，或设置 allowTextOnly=true 并提供字幕/笔记做纯文本拆解。`,
          { modelId: config.modelId, modelName: config.model },
        );
      }
    } else {
      modality = 'multimodal_frames';
    }
  }

  const systemPrompt = [
    '你是动画创作与导演方法研究助手。请对提供的参考作品素材进行客观拆解，并严格区分「实际观察」与「推断解释」。',
    '核心要求：',
    '1. observations 只写画面或文本中可直接观察到的事实（景别、转场、节奏、动作、构图、色彩、音效提示等），不得脑补动机；',
    '2. inferences 写基于观察的导演意图与效果推断，明确区别于事实；',
    '3. transferableMethods 提取可迁移到程序化二维像素动画的创作方法；',
    '4. sourceSpecifics 列出仅属于原片（IP、角色形象、实拍特效等）不应照搬的要素；',
    '5. 严格输出一个 JSON 对象，不要输出 Markdown 代码块以外的多余说明：',
    '{"title":"...","genre":"...","observations":["..."],"inferences":["..."],"transferableMethods":["..."],"sourceSpecifics":["..."],"suggestedCases":[{"title":"...","stage":"director|script|visual|audio|review","goal":"...","technique":"...","effect":"...","applicableWhen":"...","failureModes":"...","engineConstraints":"...","tags":["..."]}]}',
  ].join('\n');

  const userPrompt = JSON.stringify({
    title: title || null,
    genre: genre || null,
    sourceUrl: sourceUrl || null,
    modality,
    frameCount: modality === 'multimodal_frames' ? imageUrls.length : 0,
    transcript: transcript || null,
    notes: notes || null,
  });

  const messages = modality === 'multimodal_frames'
    ? [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'text', text: userPrompt },
          ...imageUrls.map(url => ({ type: 'image_url', image_url: { url } })),
        ],
      },
    ]
    : [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ];

  const response = chatFn
    ? await chatFn(config, messages, { modality, payload })
    : await chat(config, messages, null, { agentRole: config.agentRole ?? 'optimizer', stage: 'knowledge_analyze' });

  const rawText = typeof response === 'string'
    ? response
    : (response?.text ?? JSON.stringify(response ?? ''));
  const parsed = parseModelJson(rawText);

  const ts = now();
  const record = {
    id: randomUUID(),
    title: title || cleanText(parsed.title, 160) || 'AI 参考拆解',
    sourceUrl: sourceUrl || null,
    sourceLabel: cleanText(payload.sourceLabel ?? `模型拆解(${config.agentRole})`, 120),
    genre: genre || cleanText(parsed.genre, 60),
    timeRange: cleanText(payload.timeRange, 80) || null,
    tags: normalizeTags(payload.tags),
    resourceIds: usedResourceIds,
    observations: normalizeStringList(parsed.observations),
    inferences: normalizeStringList(parsed.inferences),
    transferableMethods: normalizeStringList(parsed.transferableMethods),
    sourceSpecifics: normalizeStringList(parsed.sourceSpecifics),
    suggestedCases: Array.isArray(parsed.suggestedCases) ? parsed.suggestedCases.slice(0, 6) : [],
    rawNotes: notes || transcript || null,
    modality,
    analysisSource: 'model_dissection',
    modelEvaluated: true,
    modelInfo: {
      agentRole: config.agentRole ?? 'optimizer',
      modelId: config.modelId ?? null,
      modelName: typeof response === 'object' && response?.model ? response.model : config.model,
      providerName: config.providerName ?? null,
    },
    createdAt: ts,
    updatedAt: ts,
  };

  transaction(db, () => {
    putRecord(db, 'reference_analyses', record.id, record);
    appendEvent(db, {
      type: 'knowledge.reference.analyzed',
      actor: 'studio.knowledge',
      detail: {
        referenceId: record.id,
        modality: record.modality,
        agentRole: record.modelInfo.agentRole,
        modelName: record.modelInfo.modelName,
      },
    });
  });
  return record;
}

export function deleteReference(db, id) {
  const existing = getReference(db, id);
  if (!existing) throw coded(404, 'REFERENCE_NOT_FOUND', '参考拆解记录不存在');
  transaction(db, () => {
    deleteRecord(db, 'reference_analyses', existing.id);
    appendEvent(db, {
      type: 'knowledge.reference.deleted',
      actor: 'studio.knowledge',
      detail: { referenceId: existing.id, title: existing.title },
    });
  });
  return { ok: true, deleted: true, id: existing.id };
}

// ─── 2. Structured Cases (knowledge_cases) ───────────────────────────────────

export function listCases(db, filters = {}) {
  const genre = cleanText(filters.genre, 60).toLowerCase();
  const stage = cleanText(filters.stage, 40).toLowerCase();
  const status = cleanText(filters.status, 40).toLowerCase();
  const referenceId = cleanText(filters.referenceId, 120);
  const tag = cleanText(filters.tag, 40).toLowerCase();
  const q = cleanText(filters.q ?? filters.query, 120).toLowerCase();

  return sortDescByTime(listRecords(db, 'knowledge_cases')).filter(item => {
    if (stage && stage !== 'all' && String(item.stage ?? '').toLowerCase() !== stage) return false;
    if (status && status !== 'all' && String(item.status ?? '').toLowerCase() !== status) return false;
    if (referenceId && item.referenceId !== referenceId) return false;
    if (genre && !['all', '通用'].includes(genre) && !String(item.genre ?? '').toLowerCase().includes(genre)) return false;
    if (tag && !(Array.isArray(item.tags) ? item.tags : []).some(t => String(t).toLowerCase() === tag)) return false;
    if (q) {
      const hay = `${item.title ?? ''} ${item.goal ?? ''} ${item.technique ?? ''} ${item.effect ?? ''} ${(item.tags ?? []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function saveCase(db, payload = {}) {
  const title = cleanText(payload.title, 160);
  if (!title) throw coded(400, 'CASE_TITLE_REQUIRED', '请填写案例标题');
  const stage = normalizeStage(payload.stage, 'director');
  if (stage === 'all') throw coded(400, 'KNOWLEDGE_STAGE_INVALID', `案例 stage 不能为 all，请选择 ${KNOWLEDGE_STAGES.join(' / ')}`);
  const status = payload.status ? String(payload.status).trim().toLowerCase() : 'draft';
  if (!CASE_STATUSES.includes(status)) {
    throw coded(400, 'CASE_STATUS_INVALID', `案例状态必须为 ${CASE_STATUSES.join(' / ')}`);
  }
  const referenceId = cleanText(payload.referenceId, 120) || null;
  if (referenceId && !getReference(db, referenceId)) {
    throw coded(404, 'REFERENCE_NOT_FOUND', `关联的参考拆解 ${referenceId} 不存在`);
  }

  const ts = now();
  const record = {
    id: randomUUID(),
    referenceId,
    title,
    genre: cleanText(payload.genre, 60) || '通用',
    stage,
    goal: cleanText(payload.goal, 1000),
    technique: cleanText(payload.technique, 1500),
    effect: cleanText(payload.effect, 1000),
    applicableWhen: cleanText(payload.applicableWhen, 1000),
    failureModes: cleanText(payload.failureModes, 1000),
    engineConstraints: cleanText(payload.engineConstraints, 1000),
    tags: normalizeTags(payload.tags),
    status,
    createdAt: ts,
    updatedAt: ts,
  };

  transaction(db, () => {
    putRecord(db, 'knowledge_cases', record.id, record);
    appendEvent(db, {
      type: 'knowledge.case.saved',
      actor: 'studio.knowledge',
      detail: { caseId: record.id, title: record.title, stage: record.stage, status: record.status },
    });
  });
  return record;
}

export function updateCase(db, id, patch = {}) {
  const existing = getRecord(db, 'knowledge_cases', String(id));
  if (!existing) throw coded(404, 'CASE_NOT_FOUND', '知识案例不存在');

  const nextStage = patch.stage !== undefined ? normalizeStage(patch.stage, existing.stage) : existing.stage;
  if (nextStage === 'all') throw coded(400, 'KNOWLEDGE_STAGE_INVALID', `案例 stage 不能为 all`);
  const nextStatus = patch.status !== undefined ? String(patch.status).trim().toLowerCase() : existing.status;
  if (!CASE_STATUSES.includes(nextStatus)) {
    throw coded(400, 'CASE_STATUS_INVALID', `案例状态必须为 ${CASE_STATUSES.join(' / ')}`);
  }

  const next = {
    ...existing,
    ...(patch.referenceId !== undefined ? { referenceId: cleanText(patch.referenceId, 120) || null } : {}),
    ...(patch.title !== undefined ? { title: cleanText(patch.title, 160) || existing.title } : {}),
    ...(patch.genre !== undefined ? { genre: cleanText(patch.genre, 60) || '通用' } : {}),
    stage: nextStage,
    ...(patch.goal !== undefined ? { goal: cleanText(patch.goal, 1000) } : {}),
    ...(patch.technique !== undefined ? { technique: cleanText(patch.technique, 1500) } : {}),
    ...(patch.effect !== undefined ? { effect: cleanText(patch.effect, 1000) } : {}),
    ...(patch.applicableWhen !== undefined ? { applicableWhen: cleanText(patch.applicableWhen, 1000) } : {}),
    ...(patch.failureModes !== undefined ? { failureModes: cleanText(patch.failureModes, 1000) } : {}),
    ...(patch.engineConstraints !== undefined ? { engineConstraints: cleanText(patch.engineConstraints, 1000) } : {}),
    ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
    status: nextStatus,
    updatedAt: now(),
  };

  transaction(db, () => {
    putRecord(db, 'knowledge_cases', existing.id, next);
    appendEvent(db, {
      type: 'knowledge.case.updated',
      actor: 'studio.knowledge',
      detail: { caseId: existing.id, status: next.status },
    });
  });
  return next;
}

export function deleteCase(db, id) {
  const existing = getRecord(db, 'knowledge_cases', String(id));
  if (!existing) throw coded(404, 'CASE_NOT_FOUND', '知识案例不存在');
  transaction(db, () => {
    deleteRecord(db, 'knowledge_cases', existing.id);
    appendEvent(db, {
      type: 'knowledge.case.deleted',
      actor: 'studio.knowledge',
      detail: { caseId: existing.id, title: existing.title },
    });
  });
  return { ok: true, deleted: true, id: existing.id };
}

// ─── 3. Verified Director/Art Rules (knowledge_rules) ─────────────────────────

export function listRules(db, filters = {}) {
  const stage = cleanText(filters.stage, 40).toLowerCase();
  const genre = cleanText(filters.genre, 60).toLowerCase();
  const status = cleanText(filters.status, 40).toLowerCase();
  const q = cleanText(filters.q ?? filters.query, 120).toLowerCase();

  return sortDescByTime(listRecords(db, 'knowledge_rules')).filter(item => {
    if (stage && stage !== 'all' && String(item.stage ?? '').toLowerCase() !== stage) return false;
    if (status && status !== 'all' && String(item.status ?? '').toLowerCase() !== status) return false;
    if (genre && !['all', '通用'].includes(genre) && !String(item.genre ?? '').toLowerCase().includes(genre)) return false;
    if (q) {
      const hay = `${item.title ?? ''} ${item.content ?? ''} ${item.applicableWhen ?? ''} ${(item.tags ?? []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function saveRule(db, payload = {}) {
  const title = cleanText(payload.title, 160);
  const content = cleanText(payload.content ?? payload.rule ?? payload.guidance, 2000);
  if (!title || !content) {
    throw coded(400, 'RULE_CONTENT_REQUIRED', '请填写规则标题与可执行规则内容');
  }
  const stage = normalizeStage(payload.stage, 'director');
  const status = payload.status ? String(payload.status).trim().toLowerCase() : 'draft';
  if (!RULE_STATUSES.includes(status)) {
    throw coded(400, 'RULE_STATUS_INVALID', `规则状态必须为 ${RULE_STATUSES.join(' / ')}`);
  }

  const ts = now();
  const record = {
    id: randomUUID(),
    title,
    content,
    stage,
    genre: cleanText(payload.genre, 60) || '通用',
    tags: normalizeTags(payload.tags),
    caseIds: Array.isArray(payload.caseIds) ? payload.caseIds.map(id => cleanText(id, 120)).filter(Boolean).slice(0, 20) : [],
    applicableWhen: cleanText(payload.applicableWhen, 800),
    failureModes: cleanText(payload.failureModes, 800),
    status,
    version: 1,
    previousStatus: null,
    rollbackReason: null,
    activatedAt: status === 'active' ? ts : null,
    rolledBackAt: status === 'rolled_back' ? ts : null,
    experimentId: cleanText(payload.experimentId, 120) || null,
    activationNotes: cleanText(payload.notes, 500) || null,
    createdAt: ts,
    updatedAt: ts,
  };

  transaction(db, () => {
    putRecord(db, 'knowledge_rules', record.id, record);
    appendEvent(db, {
      type: 'knowledge.rule.created',
      actor: 'studio.knowledge',
      detail: { ruleId: record.id, title: record.title, stage: record.stage, status: record.status },
    });
  });
  return record;
}

export function updateRule(db, id, patch = {}) {
  const existing = getRecord(db, 'knowledge_rules', String(id));
  if (!existing) throw coded(404, 'RULE_NOT_FOUND', '创作规则不存在');
  const nextStage = patch.stage !== undefined ? normalizeStage(patch.stage, existing.stage) : existing.stage;
  const next = {
    ...existing,
    ...(patch.title !== undefined ? { title: cleanText(patch.title, 160) || existing.title } : {}),
    ...(patch.content !== undefined ? { content: cleanText(patch.content, 2000) || existing.content } : {}),
    stage: nextStage,
    ...(patch.genre !== undefined ? { genre: cleanText(patch.genre, 60) || '通用' } : {}),
    ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
    ...(patch.caseIds !== undefined ? { caseIds: Array.isArray(patch.caseIds) ? patch.caseIds.map(c => cleanText(c, 120)).filter(Boolean).slice(0, 20) : existing.caseIds } : {}),
    ...(patch.applicableWhen !== undefined ? { applicableWhen: cleanText(patch.applicableWhen, 800) } : {}),
    ...(patch.failureModes !== undefined ? { failureModes: cleanText(patch.failureModes, 800) } : {}),
    version: Number(existing.version ?? 1) + 1,
    updatedAt: now(),
  };

  transaction(db, () => {
    putRecord(db, 'knowledge_rules', existing.id, next);
    appendEvent(db, {
      type: 'knowledge.rule.updated',
      actor: 'studio.knowledge',
      detail: { ruleId: existing.id, version: next.version, status: next.status },
    });
  });
  return next;
}

export function activateRule(db, id, { experimentId = null, notes = null } = {}) {
  const existing = getRecord(db, 'knowledge_rules', String(id));
  if (!existing) throw coded(404, 'RULE_NOT_FOUND', '创作规则不存在');
  const ts = now();
  const next = {
    ...existing,
    previousStatus: existing.status,
    status: 'active',
    activatedAt: ts,
    experimentId: cleanText(experimentId, 120) || existing.experimentId || null,
    activationNotes: cleanText(notes, 500) || existing.activationNotes || null,
    rollbackReason: null,
    updatedAt: ts,
  };
  transaction(db, () => {
    putRecord(db, 'knowledge_rules', existing.id, next);
    appendEvent(db, {
      type: 'knowledge.rule.activated',
      actor: 'studio.knowledge',
      status: 'active',
      detail: {
        ruleId: existing.id,
        previousStatus: existing.status,
        version: next.version,
        experimentId: next.experimentId,
      },
    });
  });
  return next;
}

export function rollbackRule(db, id, { reason = '', experimentId = null } = {}) {
  const existing = getRecord(db, 'knowledge_rules', String(id));
  if (!existing) throw coded(404, 'RULE_NOT_FOUND', '创作规则不存在');
  const cleanReason = cleanText(reason, 800) || '效果未达预期或存在回归，执行规则回滚';
  const ts = now();
  const next = {
    ...existing,
    previousStatus: existing.status,
    status: 'rolled_back',
    rolledBackAt: ts,
    rollbackReason: cleanReason,
    ...(experimentId ? { experimentId: cleanText(experimentId, 120) } : {}),
    updatedAt: ts,
  };
  transaction(db, () => {
    putRecord(db, 'knowledge_rules', existing.id, next);
    appendEvent(db, {
      type: 'knowledge.rule.rolled_back',
      actor: 'studio.knowledge',
      status: 'rolled_back',
      detail: {
        ruleId: existing.id,
        previousStatus: existing.status,
        reason: cleanReason,
        experimentId: next.experimentId ?? null,
      },
    });
  });
  return next;
}

export function deleteRule(db, id) {
  const existing = getRecord(db, 'knowledge_rules', String(id));
  if (!existing) throw coded(404, 'RULE_NOT_FOUND', '创作规则不存在');
  transaction(db, () => {
    deleteRecord(db, 'knowledge_rules', existing.id);
    appendEvent(db, {
      type: 'knowledge.rule.deleted',
      actor: 'studio.knowledge',
      detail: { ruleId: existing.id, title: existing.title },
    });
  });
  return { ok: true, deleted: true, id: existing.id };
}

// ─── 4. On-Demand Retrieval (Strict Character Budget) ────────────────────────

function extractTokens(text) {
  const raw = String(text ?? '').toLowerCase();
  const tokens = new Set();
  for (const word of raw.split(/[^a-z0-9\u4e00-\u9fff]+/i)) {
    if (!word) continue;
    if (/^[a-z0-9]+$/i.test(word)) {
      if (word.length >= 2) tokens.add(word);
      continue;
    }
    if (word.length >= 2) {
      tokens.add(word);
      for (let i = 0; i <= word.length - 2; i += 1) {
        tokens.add(word.slice(i, i + 2));
      }
    }
  }
  return [...tokens];
}

function isGenericGenre(genre) {
  const g = String(genre ?? '').trim().toLowerCase();
  return !g || g === 'all' || g === '通用' || g === 'general';
}

function scoreKnowledgeItem(item, { stage, genre, haystack }) {
  const itemStage = String(item.stage ?? '').toLowerCase();
  const targetStage = String(stage ?? '').toLowerCase();
  if (targetStage && targetStage !== 'all' && itemStage && itemStage !== 'all' && itemStage !== targetStage) {
    return -1;
  }

  const itemGenre = String(item.genre ?? '').trim().toLowerCase();
  const targetGenre = String(genre ?? '').trim().toLowerCase();
  let score = 0;

  if (targetStage && itemStage === targetStage) score += 3;

  if (!isGenericGenre(targetGenre)) {
    if (!isGenericGenre(itemGenre)) {
      if (itemGenre === targetGenre || itemGenre.includes(targetGenre) || targetGenre.includes(itemGenre)) {
        score += 10;
      } else {
        return -1;
      }
    } else {
      score += 1;
    }
  } else if (isGenericGenre(itemGenre)) {
    score += 1;
  }

  if (haystack) {
    const tags = Array.isArray(item.tags) ? item.tags : [];
    for (const tag of tags) {
      const t = String(tag ?? '').trim().toLowerCase();
      if (t.length >= 2 && haystack.includes(t)) score += 6;
    }
    const itemTokens = extractTokens(`${item.title ?? ''} ${item.applicableWhen ?? ''} ${item.content ?? ''} ${item.technique ?? ''} ${item.goal ?? ''}`);
    let kwHits = 0;
    for (const tok of itemTokens) {
      if (haystack.includes(tok)) {
        kwHits += 1;
        if (kwHits >= 8) break;
      }
    }
    score += kwHits * 2;
  } else {
    score += 1;
  }

  return score;
}

function parseBudgetLimit(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
  if (typeof value === 'boolean' || typeof value === 'object') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, num) : fallback;
}

/**
 * 按任务按需检索已激活规则（status==='active'）与已验证案例（status==='verified'）。
 * 严禁将草稿、已回滚规则或全库资料注入提示词；严格遵守 maxChars 字符预算。
 */
export function retrieveKnowledgeForTask(
  db,
  { genre = '', stage = '', query = '', script = '', maxRules = 5, maxCases = 3, maxChars = 1800 } = {},
) {
  const budget = parseBudgetLimit(maxChars, 1800);
  const ruleLimit = parseBudgetLimit(maxRules, 5);
  const caseLimit = parseBudgetLimit(maxCases, 3);
  const haystack = `${query ?? ''}\n${script ?? ''}`.trim().toLowerCase();

  const activeRules = listRecords(db, 'knowledge_rules')
    .filter(rule => rule?.status === 'active')
    .map(rule => ({ item: rule, score: scoreKnowledgeItem(rule, { stage, genre, haystack }) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || String(b.item.updatedAt ?? '').localeCompare(String(a.item.updatedAt ?? '')));

  const verifiedCases = listRecords(db, 'knowledge_cases')
    .filter(c => c?.status === 'verified')
    .map(c => ({ item: c, score: scoreKnowledgeItem(c, { stage, genre, haystack }) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || String(b.item.updatedAt ?? '').localeCompare(String(a.item.updatedAt ?? '')));

  const candidateRules = activeRules.slice(0, ruleLimit).map(e => e.item);
  const candidateCases = verifiedCases.slice(0, caseLimit).map(e => e.item);

  const selectedRules = [];
  const selectedCases = [];
  let truncated = activeRules.length > candidateRules.length || verifiedCases.length > candidateCases.length;

  const lines = [];
  let currentChars = 0;

  const tryPush = (line) => {
    const addition = (lines.length ? 1 : 0) + line.length;
    if (currentChars + addition > budget) {
      truncated = true;
      return false;
    }
    lines.push(line);
    currentChars += addition;
    return true;
  };

  const appendSection = (header, items, formatLine, selectedList) => {
    if (!items.length || budget <= 0) return;
    const firstLine = formatLine(items[0]);
    const sepBeforeHeader = lines.length ? 1 : 0;
    if (currentChars + sepBeforeHeader + header.length + 1 + firstLine.length > budget) {
      truncated = true;
      return;
    }
    if (!tryPush(header)) return;
    for (const item of items) {
      const line = formatLine(item);
      if (!tryPush(line)) break;
      selectedList.push(item);
    }
  };

  appendSection(
    '【按需加载导演/创作规则】',
    candidateRules,
    (rule) => {
      const suffix = rule.applicableWhen ? `（适用：${cleanText(rule.applicableWhen, 80)}）` : '';
      return `- [${rule.stage}] ${cleanText(rule.title, 80)}：${cleanText(rule.content, 240)}${suffix}`;
    },
    selectedRules,
  );

  appendSection(
    '【参考已验证案例】',
    candidateCases,
    (item) => `- [${item.stage}] ${cleanText(item.title, 80)}：${cleanText(item.technique || item.goal, 180)}${item.effect ? ` → ${cleanText(item.effect, 100)}` : ''}`,
    selectedCases,
  );

  let promptInjection = lines.join('\n');
  if (promptInjection.length > budget) {
    promptInjection = promptInjection.slice(0, budget);
    truncated = true;
  }

  return {
    rules: selectedRules,
    cases: selectedCases,
    promptInjection,
    totalChars: promptInjection.length,
    truncated,
  };
}

// ─── 5. Controlled A/B Experiment & Rollback ─────────────────────────────────

function extractPlanMetrics(db, planId) {
  if (!planId) return null;
  const plan = getRecord(db, 'plan_versions', String(planId));
  if (!plan) throw coded(404, 'PLAN_NOT_FOUND', `方案版本 ${planId} 不存在`);
  const findings = Array.isArray(plan.findings) ? plan.findings : [];
  const errorCount = plan.validation?.counts?.error ?? findings.filter(f => f.severity === 'error').length;
  const warningCount = plan.validation?.counts?.warning ?? findings.filter(f => f.severity === 'warning').length;
  const findingCount = findings.length || (errorCount + warningCount);
  const shotCount = Array.isArray(plan.plan?.shots)
    ? plan.plan.shots.length
    : (Array.isArray(plan.timeline?.shots) ? plan.timeline.shots.length : 0);
  const totalFrames = Number(plan.timeline?.totalFrames ?? plan.validation?.totalFrames ?? 0) || 0;
  return {
    planId: plan.id,
    versionNo: plan.versionNo ?? null,
    validationStatus: plan.validation?.status ?? null,
    validationErrorCount: errorCount,
    validationWarningCount: warningCount,
    findingCount,
    shotCount,
    totalFrames,
  };
}

function extractJobMetrics(db, jobId) {
  if (!jobId) return null;
  const job = getRecord(db, 'jobs', String(jobId));
  if (!job) throw coded(404, 'JOB_NOT_FOUND', `任务 ${jobId} 不存在`);
  const technicalPass = typeof job.review?.technical_pass === 'boolean'
    ? job.review.technical_pass
    : (typeof job.review?.technicalPass === 'boolean' ? job.review.technicalPass : null);
  const rawWeighted = job.review?.aesthetic_weighted ?? job.review?.weighted ?? job.review?.semantic?.weighted;
  const aestheticWeighted = rawWeighted !== undefined && rawWeighted !== null && Number.isFinite(Number(rawWeighted))
    ? Number(rawWeighted)
    : null;
  const reviewIssuesCount = Array.isArray(job.review?.issues)
    ? job.review.issues.length
    : (Array.isArray(job.review?.semantic?.issues) ? job.review.semantic.issues.length : null);
  return {
    jobId: job.id,
    jobStatus: job.status ?? null,
    technicalPass,
    aestheticWeighted,
    reviewIssuesCount,
  };
}

function combineMetrics(db, { planId, jobId, explicit }) {
  const planM = extractPlanMetrics(db, planId);
  const jobM = extractJobMetrics(db, jobId);
  const override = explicit && typeof explicit === 'object' && !Array.isArray(explicit) ? explicit : {};
  return {
    ...(planM ?? {}),
    ...(jobM ?? {}),
    ...override,
  };
}

function numOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function computeExperimentDelta(before, after) {
  const findingBefore = numOrNull(before.findingCount ?? before.findingsCount);
  const findingAfter = numOrNull(after.findingCount ?? after.findingsCount);
  const errorBefore = numOrNull(before.validationErrorCount);
  const errorAfter = numOrNull(after.validationErrorCount);
  const aestheticBefore = numOrNull(before.aestheticWeighted ?? before.aesthetic_weighted);
  const aestheticAfter = numOrNull(after.aestheticWeighted ?? after.aesthetic_weighted);
  const techBefore = typeof before.technicalPass === 'boolean' ? before.technicalPass
    : (typeof before.technical_pass === 'boolean' ? before.technical_pass : null);
  const techAfter = typeof after.technicalPass === 'boolean' ? after.technicalPass
    : (typeof after.technical_pass === 'boolean' ? after.technical_pass : null);

  const findingCountDelta = findingBefore !== null && findingAfter !== null ? findingAfter - findingBefore : null;
  const errorCountDelta = errorBefore !== null && errorAfter !== null ? errorAfter - errorBefore : null;
  const aestheticWeightedDelta = aestheticBefore !== null && aestheticAfter !== null
    ? Number((aestheticAfter - aestheticBefore).toFixed(3))
    : null;
  const technicalPassDelta = techBefore !== null && techAfter !== null
    ? (techAfter === techBefore ? 0 : (techAfter ? 1 : -1))
    : null;

  const hasMeasurable = findingCountDelta !== null
    || errorCountDelta !== null
    || aestheticWeightedDelta !== null
    || technicalPassDelta !== null;

  let verdict = 'pending';
  if (hasMeasurable) {
    let score = 0;
    if (technicalPassDelta !== null) score += technicalPassDelta * 3;
    if (errorCountDelta !== null) score += errorCountDelta < 0 ? 2 : (errorCountDelta > 0 ? -2 : 0);
    if (findingCountDelta !== null) score += findingCountDelta < 0 ? 1 : (findingCountDelta > 0 ? -1 : 0);
    if (aestheticWeightedDelta !== null) {
      if (aestheticWeightedDelta >= 0.05) score += 2;
      else if (aestheticWeightedDelta <= -0.05) score -= 2;
    }
    if (technicalPassDelta === -1 || (errorCountDelta !== null && errorCountDelta > 0)) {
      verdict = 'regressed';
    } else if (score > 0) {
      verdict = 'improved';
    } else if (score < 0) {
      verdict = 'regressed';
    } else {
      verdict = 'neutral';
    }
  }

  return {
    delta: {
      findingCountDelta,
      errorCountDelta,
      aestheticWeightedDelta,
      technicalPassDelta,
    },
    verdict,
  };
}

export function listExperiments(db) {
  return sortDescByTime(listRecords(db, 'knowledge_experiments'));
}

export function createExperiment(db, payload = {}) {
  const ruleId = cleanText(payload.ruleId, 120) || null;
  if (ruleId && !getRecord(db, 'knowledge_rules', ruleId)) {
    throw coded(404, 'RULE_NOT_FOUND', `关联的创作规则 ${ruleId} 不存在`);
  }
  const caseId = cleanText(payload.caseId, 120) || null;
  const title = cleanText(payload.title, 160) || 'A/B 知识对照实验';
  const hypothesis = cleanText(payload.hypothesis, 1000);

  const baselinePlanId = cleanText(payload.baselinePlanId, 120) || null;
  const candidatePlanId = cleanText(payload.candidatePlanId, 120) || null;
  const baselineJobId = cleanText(payload.baselineJobId, 120) || null;
  const candidateJobId = cleanText(payload.candidateJobId, 120) || null;

  const metricsBefore = combineMetrics(db, {
    planId: baselinePlanId,
    jobId: baselineJobId,
    explicit: payload.metricsBefore,
  });
  const metricsAfter = combineMetrics(db, {
    planId: candidatePlanId,
    jobId: candidateJobId,
    explicit: payload.metricsAfter,
  });

  const { delta, verdict } = computeExperimentDelta(metricsBefore, metricsAfter);
  const ts = now();
  const record = {
    id: randomUUID(),
    title,
    hypothesis,
    ruleId,
    caseId,
    baselinePlanId,
    candidatePlanId,
    baselineJobId,
    candidateJobId,
    metricsBefore,
    metricsAfter,
    delta,
    verdict,
    status: 'open',
    decision: null,
    decisionReason: null,
    decidedAt: null,
    notes: cleanText(payload.notes, 1000) || null,
    createdAt: ts,
    updatedAt: ts,
  };

  transaction(db, () => {
    putRecord(db, 'knowledge_experiments', record.id, record);
    appendEvent(db, {
      type: 'knowledge.experiment.created',
      actor: 'studio.knowledge',
      detail: {
        experimentId: record.id,
        ruleId: record.ruleId,
        verdict: record.verdict,
        delta: record.delta,
      },
    });
  });
  return record;
}

export function decideExperiment(db, id, { decision, reason = '' } = {}) {
  const existing = getRecord(db, 'knowledge_experiments', String(id));
  if (!existing) throw coded(404, 'EXPERIMENT_NOT_FOUND', '对照实验记录不存在');
  if (!EXPERIMENT_DECISIONS.includes(decision)) {
    throw coded(400, 'EXPERIMENT_DECISION_INVALID', `decision 必须为 ${EXPERIMENT_DECISIONS.join(' / ')}`);
  }

  const cleanReason = cleanText(reason, 800) || null;
  let updatedRule = null;
  const ts = now();

  const updatedExperiment = transaction(db, () => {
    if (existing.ruleId) {
      if (decision === 'approve_rule') {
        updatedRule = activateRule(db, existing.ruleId, {
          experimentId: existing.id,
          notes: cleanReason ?? `对照实验 ${existing.title} 批准生效`,
        });
      } else if (decision === 'rollback_rule') {
        updatedRule = rollbackRule(db, existing.ruleId, {
          experimentId: existing.id,
          reason: cleanReason ?? `对照实验 ${existing.title}（${existing.verdict}）触发回滚`,
        });
      }
    }
    const next = {
      ...existing,
      status: 'decided',
      decision,
      decisionReason: cleanReason,
      decidedAt: ts,
      updatedAt: ts,
    };
    putRecord(db, 'knowledge_experiments', existing.id, next);
    appendEvent(db, {
      type: 'knowledge.experiment.decided',
      actor: 'studio.knowledge',
      status: decision,
      detail: {
        experimentId: existing.id,
        decision,
        ruleId: existing.ruleId ?? null,
        ruleStatus: updatedRule?.status ?? null,
        reason: cleanReason,
      },
    });
    return next;
  });

  return { experiment: updatedExperiment, rule: updatedRule };
}

// ─── 6. Optimizer Suggestions ────────────────────────────────────────────────

function buildHeuristicSuggestions({ job, plan, evidence, retrieved, feedback }) {
  const suggestions = [];
  const findings = Array.isArray(plan?.findings) ? plan.findings : [];
  const annotations = Array.isArray(job?.reviewDesk?.annotations) ? job.reviewDesk.annotations : [];
  const reviewIssues = [
    ...(Array.isArray(job?.review?.issues) ? job.review.issues : []),
    ...(Array.isArray(job?.review?.semantic?.issues) ? job.review.semantic.issues : []),
  ];

  for (const ann of annotations.slice(0, 4)) {
    suggestions.push({
      title: `针对审片批注（${ann.shotId || '全局'}）形成防错假设`,
      targetStage: ann.category === 'audio' || ann.category === 'subtitle' ? 'audio' : 'director',
      hypothesis: `批注「${cleanText(ann.text, 120)}」提示${ann.shotId ? `镜头 ${ann.shotId}` : '画面'}存在可复用改进点，可在同类任务中前置约束。`,
      proposedRule: `当题材涉及同类场景/表演时，检查并避免：${cleanText(ann.text, 160)}`,
      expectedImpact: '降低人工审片阻断率并减少返工次数',
      evidenceRefs: [ann.id ?? ann.shotId ?? 'annotation'],
    });
  }

  for (const issue of reviewIssues.slice(0, 4)) {
    const desc = cleanText(issue.description ?? issue.message, 160);
    if (!desc) continue;
    suggestions.push({
      title: `修复评审问题：${cleanText(issue.category ?? issue.basis ?? '质量问题', 40)}`,
      targetStage: issue.category === 'dubbing' ? 'audio' : 'director',
      hypothesis: `质量/语义评审发现「${desc}」，建议在方案规划阶段显式检查该约束。`,
      proposedRule: cleanText(issue.suggestion, 200) || `规划阶段核查：${desc}`,
      expectedImpact: '提升技术与艺术评审通过率',
      evidenceRefs: [issue.location?.shot_id ?? issue.basis ?? 'review_issue'],
    });
  }

  for (const finding of findings.filter(f => f.severity === 'error' || f.severity === 'warning').slice(0, 4)) {
    suggestions.push({
      title: `前置消除校验告警 ${finding.code ?? ''}`.trim(),
      targetStage: 'director',
      hypothesis: `方案校验出现 ${finding.code ?? 'FINDING'}（${cleanText(finding.message, 120)}），说明规划阶段约束不足。`,
      proposedRule: `生成 director-plan 时前置校验并避免触发 ${finding.code ?? ''}：${cleanText(finding.message, 160)}`,
      expectedImpact: '减少 blocked / warning 校验问题',
      evidenceRefs: [finding.code ?? 'finding'],
    });
  }

  if (!suggestions.length && (feedback || evidence.notes.length)) {
    const noteText = feedback || evidence.notes[0];
    suggestions.push({
      title: '基于创作反馈沉淀可验证假设',
      targetStage: 'director',
      hypothesis: `针对反馈「${cleanText(noteText, 140)}」，建议先创建草稿规则并以 A/B 对照实验验证前后差异。`,
      proposedRule: cleanText(noteText, 220),
      expectedImpact: '待 A/B 对照实验实测验证',
      evidenceRefs: ['manual_feedback'],
    });
  }

  if (!suggestions.length) {
    suggestions.push({
      title: '尚无失败或批注证据，建议先跑一次实片审片或指定反馈',
      targetStage: 'review',
      hypothesis: '当前任务/方案没有记录异常或批注，未捏造优化建议。',
      proposedRule: '继续按现有激活规则执行，待产生真实审片反馈后再做对照实验。',
      expectedImpact: '保持基线稳定',
      evidenceRefs: [],
    });
  }

  return {
    summary: `基于 ${annotations.length} 条批注、${reviewIssues.length} 条评审问题、${findings.length} 条校验发现与 ${retrieved.rules.length} 条已激活规则生成的启发式建议（未经模型推理）。`,
    hypotheses: suggestions.slice(0, 6),
  };
}

/**
 * optimizer 优化建议：读取真实任务审片问题、人工批注与方案校验发现，检索相关已激活知识。
 * - optimizer 就绪时调用模型生成结构化改进假设；
 * - 未就绪且 requireModel !== true 时诚实返回 rule_heuristic（modelEvaluated: false）；
 * - requireModel === true 时诚实抛 409 KNOWLEDGE_MODEL_NOT_READY。
 */
export async function suggestOptimizations({ db, sealer, payload = {}, chatFn = null }) {
  const jobId = cleanText(payload.jobId, 120) || null;
  let planId = cleanText(payload.planId, 120) || null;
  const job = jobId ? getRecord(db, 'jobs', jobId) : null;
  if (jobId && !job) throw coded(404, 'JOB_NOT_FOUND', `任务 ${jobId} 不存在`);
  if (!planId && job?.input?.planVersionId) planId = job.input.planVersionId;
  const plan = planId ? getRecord(db, 'plan_versions', planId) : null;
  if (payload.planId && !plan) throw coded(404, 'PLAN_NOT_FOUND', `方案版本 ${payload.planId} 不存在`);

  const feedback = cleanText(payload.feedback ?? payload.goal, 2000);
  const evidence = {
    jobId: job?.id ?? null,
    planId: plan?.id ?? null,
    jobStatus: job?.status ?? null,
    jobError: job?.error ?? null,
    technicalPass: job?.review?.technical_pass ?? null,
    aestheticWeighted: job?.review?.aesthetic_weighted ?? null,
    annotations: (job?.reviewDesk?.annotations ?? []).map(a => ({
      id: a.id, shotId: a.shotId ?? null, category: a.category, severity: a.severity, text: a.text, resolved: Boolean(a.resolved),
    })),
    reviewIssues: [
      ...(Array.isArray(job?.review?.issues) ? job.review.issues : []),
      ...(Array.isArray(job?.review?.semantic?.issues) ? job.review.semantic.issues : []),
    ].slice(0, 12),
    notes: (Array.isArray(job?.notes) ? job.notes : []).map(n => cleanText(n?.text ?? n, 300)).filter(Boolean),
    planFindings: (Array.isArray(plan?.findings) ? plan.findings : []).slice(0, 15),
    feedback: feedback || null,
  };

  const queryText = [
    feedback,
    ...evidence.annotations.map(a => a.text),
    ...evidence.planFindings.map(f => f.message),
    plan?.plan?.title ?? '',
  ].filter(Boolean).join(' ');

  const retrieved = retrieveKnowledgeForTask(db, {
    genre: cleanText(payload.genre, 60),
    stage: cleanText(payload.stage, 40) || 'director',
    query: queryText,
    script: plan?.directorInput?.script ?? '',
  });

  let config = null;
  let modelStatus = null;
  try {
    config = resolveAgentConfig(db, sealer, 'optimizer', payload?.modelOverride ?? null, { requireReady: true });
  } catch (err) {
    modelStatus = {
      ready: false,
      code: err.code ?? 'KNOWLEDGE_MODEL_NOT_READY',
      message: err.message,
    };
    if (payload.requireModel === true) {
      throw coded(409, 'KNOWLEDGE_MODEL_NOT_READY', `优化模型未就绪：${err.message}`, { causeCode: err.code ?? null });
    }
  }

  if (!config) {
    const heuristic = buildHeuristicSuggestions({ job, plan, evidence, retrieved, feedback });
    return {
      source: 'rule_heuristic',
      modelEvaluated: false,
      modelStatus,
      evidence,
      retrievedKnowledge: {
        ruleIds: retrieved.rules.map(r => r.id),
        caseIds: retrieved.cases.map(c => c.id),
        totalChars: retrieved.totalChars,
      },
      ...heuristic,
    };
  }

  const systemPrompt = [
    '你是动画创作系统的导演优化顾问（optimizer）。请根据真实任务审片问题、人工批注、方案校验发现以及当前已激活知识规则，提出可验证的改进假设（不要空泛夸赞，不要捏造未出现的镜头问题）。',
    '严格输出 JSON 对象：{"summary":"...","hypotheses":[{"title":"...","targetStage":"script|director|visual|audio|review","hypothesis":"...","proposedRule":"...","expectedImpact":"...","evidenceRefs":["..."]}]}',
  ].join('\n');

  const userPrompt = JSON.stringify({
    evidence,
    activeKnowledge: retrieved.promptInjection || null,
  });

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  const response = chatFn
    ? await chatFn(config, messages, { payload })
    : await chat(config, messages, null, { agentRole: 'optimizer', stage: 'knowledge_optimize' });
  const rawText = typeof response === 'string'
    ? response
    : (response?.text ?? JSON.stringify(response ?? ''));
  const parsed = parseModelJson(rawText);

  return {
    source: 'optimizer_model',
    modelEvaluated: true,
    modelStatus: { ready: true, modelId: config.modelId, modelName: config.model, providerName: config.providerName },
    evidence,
    retrievedKnowledge: {
      ruleIds: retrieved.rules.map(r => r.id),
      caseIds: retrieved.cases.map(c => c.id),
      totalChars: retrieved.totalChars,
    },
    summary: cleanText(parsed.summary, 1000) || '模型已生成结构化优化假设',
    hypotheses: (Array.isArray(parsed.hypotheses) ? parsed.hypotheses : []).slice(0, 8).map(h => ({
      title: cleanText(h?.title, 160) || '优化假设',
      targetStage: KNOWLEDGE_STAGES.includes(String(h?.targetStage ?? '').toLowerCase()) ? String(h.targetStage).toLowerCase() : 'director',
      hypothesis: cleanText(h?.hypothesis, 800),
      proposedRule: cleanText(h?.proposedRule, 1000),
      expectedImpact: cleanText(h?.expectedImpact, 500),
      evidenceRefs: Array.isArray(h?.evidenceRefs) ? h.evidenceRefs.map(r => cleanText(r, 120)).filter(Boolean).slice(0, 10) : [],
    })),
  };
}

export async function knowledgeSummary(db, sealer, previewParams = null) {
  const references = listRecords(db, 'reference_analyses');
  const cases = listRecords(db, 'knowledge_cases');
  const rules = listRecords(db, 'knowledge_rules');
  const experiments = listRecords(db, 'knowledge_experiments');

  const [optRes, revRes] = await Promise.all([
    modelApi('GET', '/api/agent-bindings/optimizer', {}, { db, sealer }).catch(() => null),
    modelApi('GET', '/api/agent-bindings/video_reviewer', {}, { db, sealer }).catch(() => null),
  ]);

  const optimizer = optRes?.body ?? { agentKey: 'optimizer', ready: false, status: 'unbound', reasons: ['未读取到绑定状态'] };
  const videoReviewer = revRes?.body ?? { agentKey: 'video_reviewer', ready: false, status: 'unbound', reasons: ['未读取到绑定状态'] };

  let optimizerHasImage = false;
  if (optimizer.modelId) {
    const m = getRecord(db, 'models', optimizer.modelId);
    optimizerHasImage = Boolean(m && modelSupportsImageInput(db, { modelId: m.id, capabilities: m.capabilities }));
  }

  const preview = previewParams ? retrieveKnowledgeForTask(db, previewParams) : null;

  return {
    counts: {
      references: references.length,
      cases: cases.length,
      verifiedCases: cases.filter(c => c.status === 'verified').length,
      rules: rules.length,
      activeRules: rules.filter(r => r.status === 'active').length,
      draftRules: rules.filter(r => r.status === 'draft').length,
      rolledBackRules: rules.filter(r => r.status === 'rolled_back').length,
      experiments: experiments.length,
      openExperiments: experiments.filter(e => e.status === 'open').length,
    },
    optimizer: {
      ...optimizer,
      imageInput: optimizerHasImage,
    },
    fallbackReviewer: videoReviewer,
    preview,
  };
}
