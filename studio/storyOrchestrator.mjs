import { randomUUID } from 'node:crypto';
import { deleteRecord, fail, getRecord, listRecords, readRev, saveVersioned, transaction } from './db.mjs';
import { retrieveKnowledgeForTask } from './knowledge.mjs';
import { validateDirectorPlan } from './planSupport.mjs';
import { injectKnowledgeIntoBrief } from './shared/utils.mjs';

const STRUCTURAL_PREFIX_RE = /^(?:镜头[一二三四五六七八九十百\d]*|场景[一二三四五六七八九十百\d]*|画面|动作|分镜[一二三四五六七八九十百\d]*|机位|转场|音效|配乐|时间|地点|备注|提示|说明|shot\s*\d*|scene\s*\d*|note)\s*[:：]/i;
const SPEAKER_LINE_RE = /^([^\s:：()（）\[\]【】]{1,20})\s*[:：]\s*(.+)$/;
const QUOTED_SPEECH_RE = /[“「『"]([^”」』"]+)[”」』"]/g;

function clampSegmentToClauses(segment, maxLen = 250) {
  const clean = String(segment ?? '').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const pieces = clean.split(/(?<=[，,；;、])\s*/).filter(Boolean);
  const out = [];
  let buffer = '';
  for (const piece of pieces) {
    if (piece.length > maxLen) {
      if (buffer) {
        out.push(buffer.trim());
        buffer = '';
      }
      for (let i = 0; i < piece.length; i += maxLen) {
        out.push(piece.slice(i, i + maxLen).trim());
      }
      continue;
    }
    if (buffer && buffer.length + piece.length > maxLen) {
      out.push(buffer.trim());
      buffer = piece;
    } else {
      buffer += piece;
    }
  }
  if (buffer.trim()) out.push(buffer.trim());
  return out.filter(Boolean);
}

/**
 * 从自然语言故事或分镜剧本中提取可配音台词：
 * - 识别「角色：台词」与引号内对白，自动忽略「镜头一：」「场景：」等舞台说明；
 * - 按 [。！？!?\n]+ 分句，超长句按子句切分至 <= 250 字/句，最多保留 24 句；
 * - 若为纯描写无对白文本，返回 null（避免提交 POST /api/jobs 时触发 400 或强行朗读旁白）。
 */
export function extractDialogueFromScript(script) {
  const raw = String(script ?? '').trim();
  if (!raw) return null;
  const extractedUtterances = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (STRUCTURAL_PREFIX_RE.test(line)) {
      let match;
      QUOTED_SPEECH_RE.lastIndex = 0;
      while ((match = QUOTED_SPEECH_RE.exec(line)) !== null) {
        const quoted = match[1].trim();
        if (quoted) extractedUtterances.push(quoted);
      }
      continue;
    }
    const speakerMatch = SPEAKER_LINE_RE.exec(line);
    if (speakerMatch) {
      const spoken = speakerMatch[2].replace(/^[“「『"]+|[”」』"]+$/g, '').trim();
      if (spoken) extractedUtterances.push(spoken);
      continue;
    }
    let match;
    QUOTED_SPEECH_RE.lastIndex = 0;
    while ((match = QUOTED_SPEECH_RE.exec(line)) !== null) {
      const quoted = match[1].trim();
      if (quoted) extractedUtterances.push(quoted);
    }
  }
  if (!extractedUtterances.length) return null;

  const lines = [];
  for (const utterance of extractedUtterances) {
    const sentences = utterance.split(/[。！？!?\n]+/).map(s => s.trim()).filter(Boolean);
    for (const sentence of sentences) {
      for (const chunk of clampSegmentToClauses(sentence, 250)) {
        if (chunk) lines.push(chunk);
        if (lines.length >= 24) break;
      }
      if (lines.length >= 24) break;
    }
    if (lines.length >= 24) break;
  }
  if (!lines.length) return null;
  return {
    lines: lines.slice(0, 24),
    starts: [],
    lineAnchors: [],
    voice: '请以自然的普通话叙述。',
  };
}

function assetKeywords(asset) {
  const slug = String(asset.id ?? '').split('/')[1]?.split('@')[0] ?? '';
  const tokens = [
    asset.name,
    asset.displayName,
    slug,
    slug.replace(/_/g, ' '),
    ...(Array.isArray(asset.tags) ? asset.tags : []),
  ]
    .map(item => String(item ?? '').trim().toLowerCase())
    .filter(token => token.length >= 2);
  return [...new Set(tokens)];
}

function matchScore(asset, haystack) {
  let score = 0;
  for (const token of assetKeywords(asset)) {
    if (haystack.includes(token)) score += token.length;
  }
  return score;
}

/**
 * 从已上线可执行生产资产中自动匹配场景、角色与可选道具。
 */
export function matchAssetsForStory(catalogAssets, { script = '', title = '', brief = '' } = {}) {
  const usable = (Array.isArray(catalogAssets) ? catalogAssets : [])
    .filter(item => item && item.executable !== false && item.production !== false && !item.archived);
  const haystack = `${title}\n${brief}\n${script}`.toLowerCase();

  const scenes = usable.filter(item => item.kind === 'scene');
  if (!scenes.length) {
    const error = fail(409, '资产库中没有可用于生产的场景资产，请先确认至少一个可执行场景');
    error.code = 'NO_EXECUTABLE_SCENE';
    throw error;
  }
  const scoredScenes = scenes
    .map(item => ({ item, score: matchScore(item, haystack) }))
    .sort((a, b) => b.score - a.score);
  const sceneFallback = scoredScenes[0].score <= 0;
  const scene = !sceneFallback
    ? scoredScenes[0].item
    : (scenes.find(item => item.id === 'scene/courtyard_day@1') ?? scenes[0]);

  const characters = usable.filter(item => item.kind === 'character');
  if (!characters.length) {
    const error = fail(409, '资产库中没有可用于生产的角色资产，请先确认至少一个可执行角色');
    error.code = 'NO_EXECUTABLE_CHARACTER';
    throw error;
  }
  const matchedChars = characters
    .map(item => ({ item, score: matchScore(item, haystack) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(entry => entry.item);
  let characterFallback = false;
  if (!matchedChars.length) {
    characterFallback = true;
    const fallbackChar = characters.find(item => item.id === 'character/postman_eli@1')
      ?? characters.find(item => Array.isArray(item.actions) && item.actions.some(a => a.id === 'walk'))
      ?? characters[0];
    matchedChars.push(fallbackChar);
  }

  const props = usable
    .filter(item => item.kind === 'prop')
    .map(item => ({ item, score: matchScore(item, haystack) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(entry => entry.item);

  return {
    scene,
    characters: matchedChars,
    props,
    fallback: { sceneFallback, characterFallback },
  };
}

function normalizeDurationTarget(raw) {
  const minRaw = Number(raw?.min);
  const maxRaw = Number(raw?.max);
  const min = Number.isFinite(minRaw) && minRaw >= 3 ? Math.round(minRaw) : 12;
  const max = Number.isFinite(maxRaw) && maxRaw >= min ? Math.round(maxRaw) : Math.max(min + 6, 22);
  return { min, max };
}

function safeIdentifier(value, fallback) {
  const cleaned = String(value ?? '').replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '');
  return /^[A-Za-z]/.test(cleaned) ? cleaned.slice(0, 40) : fallback;
}

export function buildStoryDirectorInput({ title, brief, script, matchedAssets, durationTargetSeconds } = {}) {
  const { scene, characters, props = [] } = matchedAssets;
  return {
    schema: 'director-input/1',
    title,
    brief,
    script,
    cast: characters.map((ch, idx) => {
      const slug = String(ch.id ?? '').split('/')[1]?.split('@')[0] ?? '';
      const actions = Array.isArray(ch.actions) && ch.actions.length
        ? ch.actions.map(a => a.id).filter(Boolean)
        : ['idle'];
      const ordered = actions.includes('walk')
        ? ['walk', ...actions.filter(a => a !== 'walk')]
        : actions;
      return {
        id: safeIdentifier(slug, `actor_${idx + 1}`),
        role: ch.name || ch.displayName || slug || `角色${idx + 1}`,
        kind: 'character',
        assetRef: ch.id,
        requiresActions: ordered.slice(0, 3),
        aliases: Array.isArray(ch.tags) ? ch.tags.slice(0, 6) : [],
      };
    }),
    props: props.map((pr, idx) => {
      const slug = String(pr.id ?? '').split('/')[1]?.split('@')[0] ?? '';
      return {
        id: safeIdentifier(slug, `prop_${idx + 1}`),
        role: pr.name || pr.displayName || slug || `道具${idx + 1}`,
        kind: 'prop',
        assetRef: pr.id,
        aliases: Array.isArray(pr.tags) ? pr.tags.slice(0, 6) : [],
      };
    }),
    locations: [{
      key: safeIdentifier(String(scene.id ?? '').split('/')[1]?.split('@')[0], 'SC1'),
      name: scene.name || scene.displayName || '默认场景',
      sceneRef: scene.id,
      space: 'outdoor',
      features: Array.isArray(scene.tags) ? scene.tags.slice(0, 6) : [],
    }],
    durationTargetSeconds: normalizeDurationTarget(durationTargetSeconds),
    production: true,
    adjustments: [],
  };
}

function deriveTitle(rawTitle, script, brief) {
  const explicit = String(rawTitle ?? '').trim().slice(0, 120);
  if (explicit) return explicit;
  const firstLine = String(script ?? '')
    .split(/\r?\n/)
    .map(l => l.trim().replace(/^[#*\-\s]+/, '').replace(STRUCTURAL_PREFIX_RE, '').trim())
    .find(Boolean);
  if (firstLine) return firstLine.slice(0, 40);
  const fromBrief = String(brief ?? '').trim().slice(0, 40);
  return fromBrief || '未命名故事';
}

function deriveBrief(rawBrief, script) {
  const explicit = String(rawBrief ?? '').trim().slice(0, 10000);
  if (explicit) return explicit;
  return String(script ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * 一键故事/剧本入流编排：
 * 自动建项目（如未传 projectId）→ 保存剧本版本 → 匹配可执行资产 → 构造 director-input/1
 * → 提取合规格台词 → 调用导演规划（ai 或 deterministic）→ 校验并落库方案 → 设为激活版本。
 */
export async function orchestrateStoryPlan(payload, deps) {
  const {
    db,
    runtime,
    projectApi,
    assetCatalogFn,
    resourceOverrides,
    readAssetIndexSafe,
    readCapabilitiesSafe,
    readSceneGeometry,
    requestPlanFn,
    directorModelConfigFn,
    ingestPlanModelCallsFn,
  } = deps;

  const script = String(payload?.script ?? '').trim();
  if (!script || script.length > 20000) {
    throw fail(400, '请填写 1 至 20000 字的故事或剧本内容');
  }
  const title = deriveTitle(payload?.title, script, payload?.brief);
  const brief = deriveBrief(payload?.brief, script);

  let projectRecord = null;
  let createdAutoProject = false;
  if (payload?.projectId) {
    projectRecord = getRecord(db, 'projects', String(payload.projectId));
    if (!projectRecord) throw fail(404, '项目不存在');
  } else {
    const createdProject = await projectApi('POST', '/api/projects', { name: title, brief }, { db });
    projectRecord = createdProject.body;
    createdAutoProject = true;
  }

  function cleanupAutoCreatedProject() {
    if (!createdAutoProject || !projectRecord?.id || !db) return;
    try {
      transaction(db, () => {
        for (const s of listRecords(db, 'script_versions')) {
          if (s.projectId === projectRecord.id) deleteRecord(db, 'script_versions', s.id);
        }
        deleteRecord(db, 'projects', projectRecord.id);
      });
    } catch {
      // best-effort cleanup
    }
  }

  let scriptRecord;
  let matchedAssets;
  let directorInput;
  let retrievedKnowledge;
  let appliedRuleIds;
  let dialogue;
  let isAi;
  let modelConfig;
  let traceId;
  let planned;
  let safeModelSummary;
  let check;
  let combinedFindings;
  let blocked;
  let createdPlan;

  try {
    const createdScript = await projectApi('POST', `/api/projects/${projectRecord.id}/scripts`, {
      title,
      body: script,
      source: 'manual',
    }, { db });
    scriptRecord = createdScript.body;

    const overrides = typeof resourceOverrides === 'function' ? resourceOverrides() : null;
    const catalogAssets = await assetCatalogFn({ runtimeDir: runtime, include: 'production', overrides });
    matchedAssets = matchAssetsForStory(catalogAssets, { script, title, brief });
    directorInput = buildStoryDirectorInput({
      title,
      brief,
      script,
      matchedAssets,
      durationTargetSeconds: payload?.durationTargetSeconds,
    });
    retrievedKnowledge = payload?.useKnowledge !== false
      ? retrieveKnowledgeForTask(db, {
        genre: payload?.knowledgeGenre ?? '',
        stage: 'director',
        script: directorInput.script,
        query: `${directorInput.title ?? ''} ${directorInput.brief ?? ''}`,
      })
      : null;
    appliedRuleIds = retrievedKnowledge?.rules?.map(r => r.id) ?? [];
    if (retrievedKnowledge?.promptInjection && (appliedRuleIds.length > 0 || (retrievedKnowledge.cases?.length ?? 0) > 0)) {
      directorInput.knowledgeHints = retrievedKnowledge.promptInjection;
      directorInput.brief = injectKnowledgeIntoBrief(directorInput.brief, retrievedKnowledge.promptInjection);
    }
    dialogue = extractDialogueFromScript(script);

    const requestedMode = payload?.planningMode;
    isAi = false;
    modelConfig = null;
    if (requestedMode === 'ai' || requestedMode === 'local') {
      isAi = true;
      modelConfig = directorModelConfigFn(payload?.modelOverride);
    } else if (requestedMode === 'deterministic' || requestedMode === 'none') {
      isAi = false;
    } else {
      try {
        modelConfig = directorModelConfigFn(payload?.modelOverride);
        isAi = Boolean(modelConfig);
      } catch {
        isAi = false;
        modelConfig = null;
      }
    }

    traceId = `story-${randomUUID().slice(0, 12)}`;
    planned = await requestPlanFn(directorInput, {
      model: isAi ? 'local' : 'none',
      modelConfig,
      maxModelCalls: isAi ? (Number.isFinite(payload?.maxModelCalls) ? Number(payload.maxModelCalls) : 3) : 0,
      traceId,
    });

    safeModelSummary = {
      mode: isAi ? 'ai' : 'deterministic',
      modelProducedArt: planned?.provenance?.modelProducedArt === true,
      providerId: modelConfig?.providerId ?? null,
      providerName: modelConfig?.providerName ?? null,
      modelId: modelConfig?.modelId ?? null,
      modelName: modelConfig?.modelName ?? null,
      configSnapshotId: modelConfig?.configSnapshotId ?? null,
      calls: (planned?.modelCalls ?? []).map(({ apiKey, ...rest }) => rest),
    };

    if (isAi && planned?.provenance?.modelProducedArt !== true && payload?.allowFallback !== true) {
      if (typeof ingestPlanModelCallsFn === 'function') {
        ingestPlanModelCallsFn({ calls: planned?.modelCalls, modelConfig, traceId, projectId: projectRecord.id });
      }
      const err = fail(502, `AI 导演规划未能由绑定模型 ${modelConfig?.modelName ?? ''} 完成（不会将确定性方案冒充 AI 创作）`);
      err.code = 'AI_PLAN_FAILED';
      throw err;
    }

    const [assetIndex, capabilities] = await Promise.all([readAssetIndexSafe(), readCapabilitiesSafe()]);
    const geometry = await readSceneGeometry(assetIndex);
    check = validateDirectorPlan({
      plan: planned.plan,
      binding: planned.binding,
      timeline: planned.timeline,
      assetIndex,
      capabilities,
      geometry,
    });
    combinedFindings = [
      ...(Array.isArray(planned.findings) ? planned.findings : []),
      ...check.findings.filter(cf => !(planned.findings ?? []).some(pf => pf.code === cf.code && pf.message === cf.message)),
    ];
    blocked = planned.status === 'blocked' || check.status === 'blocked';

    createdPlan = await projectApi('POST', '/api/plans', {
      projectId: projectRecord.id,
      scriptVersionId: scriptRecord.id,
      source: isAi ? 'agent' : 'deterministic',
      planOrigin: isAi ? 'ai' : 'deterministic',
      plan: planned.plan,
      binding: planned.binding,
      timeline: planned.timeline,
      directorInput,
      dialogue,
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
  } catch (error) {
    cleanupAutoCreatedProject();
    throw error;
  }

  if (typeof ingestPlanModelCallsFn === 'function') {
    ingestPlanModelCallsFn({
      calls: planned.modelCalls,
      modelConfig,
      traceId,
      projectId: projectRecord.id,
      planId: createdPlan.body.id,
    });
  }

  let finalPlan = createdPlan.body;
  if (appliedRuleIds.length > 0) {
    const nextPlan = { ...finalPlan, appliedRuleIds, updatedAt: new Date().toISOString() };
    const savedRev = transaction(db, () => {
      const currentRev = readRev(db, 'plan_versions', finalPlan.id);
      return saveVersioned(db, 'plan_versions', finalPlan.id, nextPlan, currentRev);
    });
    finalPlan = { ...nextPlan, rev: savedRev };
  }
  if (payload?.autoApprove === true && !blocked) {
    const approved = await projectApi('PUT', `/api/plans/${finalPlan.id}`, { status: 'approved' }, { db });
    finalPlan = approved.body;
  }

  const activeResult = await projectApi('PUT', `/api/projects/${projectRecord.id}/active-version`, {
    versionId: finalPlan.id,
  }, { db });

  const assetWarnings = [];
  if (matchedAssets.fallback?.sceneFallback) {
    assetWarnings.push(`未在剧本中匹配到专属场景资产，已临时回退使用默认场景「${matchedAssets.scene?.name ?? matchedAssets.scene?.id}」，建议执行资产缺口检测并补齐。`);
  }
  if (matchedAssets.fallback?.characterFallback) {
    const names = matchedAssets.characters.map(c => c.name ?? c.id).join('、');
    assetWarnings.push(`未在剧本中匹配到专属角色资产，已临时回退使用默认角色「${names}」，建议执行资产缺口检测并补齐。`);
  }
  const fallbackUsed = Boolean(matchedAssets.fallback?.sceneFallback || matchedAssets.fallback?.characterFallback);

  return {
    project: activeResult.body,
    script: scriptRecord,
    plan: finalPlan,
    matchedAssets: {
      scene: matchedAssets.scene,
      characters: matchedAssets.characters,
      props: matchedAssets.props,
      fallbackUsed,
      fallback: matchedAssets.fallback ?? { sceneFallback: false, characterFallback: false },
    },
    assetWarnings,
    knowledge: retrievedKnowledge
      ? {
        appliedRuleIds,
        caseIds: retrievedKnowledge.cases.map(c => c.id),
        totalChars: retrievedKnowledge.totalChars,
        truncated: retrievedKnowledge.truncated,
      }
      : null,
    planningModeUsed: isAi ? 'ai' : 'deterministic',
  };
}
