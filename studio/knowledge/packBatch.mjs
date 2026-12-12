import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { appendEvent, getRecord, listRecords, putRecord, transaction } from '../db.mjs';
import { saveCase, saveRule, activateRule, deleteReference } from '../knowledge.mjs';
import { cleanText, coded, normalizeTags, now } from '../shared/utils.mjs';
import { ARCHIVE_CATEGORIES, parsePackFiles } from './packParser.mjs';

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function promotePackCandidates(db, refId, payload = {}) {
  const rec = getRecord(db, 'reference_analyses', String(refId));
  if (!rec) throw coded(404, 'REFERENCE_NOT_FOUND', '参考拆解记录不存在');
  const candidates = Array.isArray(rec.candidates) ? rec.candidates : [];
  if (!candidates.length) {
    throw coded(400, 'NO_CANDIDATES', '该拆解记录没有可批量提炼的结构化候选知识（18_knowledge_candidates.json）');
  }

  const allowedStages = Array.isArray(payload.stages) && payload.stages.length
    ? new Set(payload.stages.map(s => String(s).trim()))
    : null;
  const wantedIds = Array.isArray(payload.candidateIds) && payload.candidateIds.length
    ? new Set(payload.candidateIds.map(x => String(x).trim()))
    : new Set(
        candidates
          .filter(c => !allowedStages || allowedStages.has(c.stage))
          .map(c => c.knowledgeId),
      );
  const createCases = payload.saveAsCases !== false;
  const createRules = payload.createRules !== false;
  const activate = payload.activateRules !== false;

  const existingCases = listRecords(db, 'knowledge_cases');
  const existingRules = listRecords(db, 'knowledge_rules');
  const createdCases = [];
  const createdRules = [];
  const skipped = [];

  const updatedCandidates = candidates.map(cand => {
    if (!wantedIds.has(cand.knowledgeId)) return cand;
    let caseId = cand.promotedCaseId ?? null;
    let ruleId = cand.promotedRuleId ?? null;

    if (createCases) {
      const dupCase = existingCases.find(c => c.id === caseId || (c.referenceId === rec.id && c.tags?.includes(cand.knowledgeId)));
      if (dupCase) {
        caseId = dupCase.id;
      } else {
        const savedCase = saveCase(db, {
          referenceId: rec.id,
          title: `[${cand.knowledgeId}] ${cand.name}`,
          genre: rec.genre || '通用',
          stage: cand.stage || 'director',
          goal: `${cand.category}（目标：${cand.targetModule}）`,
          technique: cand.principle,
          effect: cand.reviewCriteria.join('；') || `置信度：${cand.confidence}`,
          applicableWhen: cand.applicableWhen || `${rec.genre || '通用'} / ${cand.category}`,
          failureModes: cand.antiPatterns.join('；') || (rec.packSummary?.negativeCases?.slice(0, 2).join('；') ?? ''),
          engineConstraints: cand.validationExperiment || '',
          tags: [cand.knowledgeId, cand.category, rec.archiveCategory ?? 'general', ...(rec.tags ?? []).slice(0, 3)],
          status: activate ? 'verified' : 'draft',
        });
        caseId = savedCase.id;
        existingCases.push(savedCase);
        createdCases.push(savedCase);
      }
    }

    if (createRules) {
      const exactTitle = `[${cand.knowledgeId}] ${cand.name}`;
      const dupRule = existingRules.find(r => r.id === ruleId || r.title === exactTitle);
      if (dupRule) {
        ruleId = dupRule.id;
        if (activate && dupRule.status !== 'active') {
          activateRule(db, dupRule.id, { notes: `从拆解包「${rec.title}」重新激活` });
        }
        skipped.push(cand.knowledgeId);
      } else {
        const instructionParts = [
          cand.principle,
          cand.reviewCriteria.length ? `验收要点：${cand.reviewCriteria.join('；')}` : '',
          cand.antiPatterns.length ? `避免踩坑：${cand.antiPatterns.join('；')}` : '',
        ].filter(Boolean);
        const savedRule = saveRule(db, {
          title: exactTitle,
          stage: cand.stage || 'director',
          genre: rec.genre || '通用',
          content: instructionParts.join('\n') || cand.name,
          applicableWhen: cand.applicableWhen || `${cand.category} · ${cand.targetModule}`,
          failureModes: cand.antiPatterns.join('；'),
          caseIds: caseId ? [caseId] : [],
          tags: [cand.knowledgeId, cand.category, cand.targetModule, rec.archiveCategory ?? 'general'],
          notes: `从 Gemini 拆解包「${rec.title}」提取（置信度：${cand.confidence || '中'}）`,
        });
        let finalRule = savedRule;
        if (activate) {
          finalRule = activateRule(db, savedRule.id, {
            notes: `从 Gemini 拆解包「${rec.title}」一键晋升并启用`,
          });
        }
        ruleId = finalRule.id;
        existingRules.push(finalRule);
        createdRules.push(finalRule);
      }
    }

    return {
      ...cand,
      status: activate ? 'active_rule' : (caseId ? 'promoted_case' : cand.status),
      promotedCaseId: caseId,
      promotedRuleId: ruleId,
    };
  });

  const nextStatus = activate && (createdRules.length > 0 || skipped.length > 0)
    ? 'verified'
    : (rec.archiveStatus === 'inbox' ? 'curated' : (rec.archiveStatus ?? 'curated'));
  const updatedRec = {
    ...rec,
    candidates: updatedCandidates,
    archiveStatus: nextStatus,
    updatedAt: now(),
  };

  transaction(db, () => {
    putRecord(db, 'reference_analyses', updatedRec.id, updatedRec);
    appendEvent(db, {
      type: 'knowledge.pack.candidates_promoted',
      actor: 'studio.knowledgePack',
      detail: {
        referenceId: updatedRec.id,
        createdCases: createdCases.length,
        createdRules: createdRules.length,
        activated: activate,
      },
    });
  });

  return {
    reference: updatedRec,
    createdCases,
    createdRules,
    skipped,
  };
}

function hashPayloadSha256(item = {}) {
  if (typeof item.zipBase64 === 'string' && item.zipBase64.trim()) {
    const cleaned = item.zipBase64.trim().replace(/^data:[^;]+;base64,/i, '');
    return createHash('sha256').update(Buffer.from(cleaned, 'base64')).digest('hex');
  }
  return '';
}

export async function importGeminiPackBatch({ db, runtime, payload = {}, importPackFn = null }) {
  const importer = importPackFn ?? (await import('../knowledgePack.mjs')).importGeminiPack;
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!items.length) {
    throw coded(400, 'BATCH_ITEMS_REQUIRED', '请提供至少一个拆解包项目（items）');
  }
  if (items.length > 50) {
    throw coded(400, 'BATCH_LIMIT_EXCEEDED', '单次批量导入最多支持 50 个拆解包');
  }
  const skipDuplicates = payload.skipDuplicates !== false;
  const existing = listRecords(db, 'reference_analyses');
  const seenHashes = new Set(existing.map(r => r.packSummary?.sha256).filter(Boolean));
  const seenNames = new Set(existing.map(r => r.packSummary?.filename).filter(Boolean));

  const imported = [];
  const skipped = [];
  const failed = [];

  for (const item of items) {
    const filename = cleanText(item?.filename, 160);
    const sha = hashPayloadSha256(item);
    if (skipDuplicates && ((sha && seenHashes.has(sha)) || (filename && seenNames.has(filename)))) {
      skipped.push({ filename: filename || '(未命名)', reason: '已存在同名或同内容拆解包' });
      continue;
    }
    try {
      const merged = {
        ...item,
        archiveCategory: item?.archiveCategory ?? payload.defaultCategory ?? 'auto',
        archiveStatus: item?.archiveStatus ?? payload.defaultStatus ?? 'inbox',
        genre: item?.genre ?? payload.defaultGenre ?? '',
        rating: item?.rating ?? payload.defaultRating ?? null,
        tags: item?.tags ?? payload.defaultTags ?? [],
      };
      const rec = await importer({ db, runtime, payload: merged });
      if (rec.packSummary?.sha256) seenHashes.add(rec.packSummary.sha256);
      if (rec.packSummary?.filename) seenNames.add(rec.packSummary.filename);
      imported.push(rec);
    } catch (err) {
      failed.push({
        filename: filename || '(未命名)',
        error: err?.message ?? String(err),
        code: err?.code ?? 'IMPORT_FAILED',
      });
    }
  }

  return {
    imported,
    skipped,
    failed,
    summary: {
      total: items.length,
      importedCount: imported.length,
      skippedCount: skipped.length,
      failedCount: failed.length,
    },
  };
}

export async function importLocalPacksDir({ db, runtime, project, payload = {}, importPackFn = null }) {
  const dir = join(String(project || ''), '拆解素材');
  let names = [];
  try {
    names = await readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw coded(404, 'LOCAL_PACK_DIR_MISSING', `未找到本地拆解素材目录：${dir}`);
    }
    throw err;
  }
  const zipNames = names.filter(n => /\.zip$/i.test(n)).sort();
  if (!zipNames.length) {
    return {
      directory: dir,
      imported: [],
      skipped: [],
      failed: [],
      summary: { total: 0, importedCount: 0, skippedCount: 0, failedCount: 0 },
    };
  }

  const items = [];
  for (const fname of zipNames) {
    const full = join(dir, fname);
    const st = await stat(full).catch(() => null);
    if (!st?.isFile()) continue;
    const buf = await readFile(full);
    items.push({
      filename: fname,
      zipBase64: buf.toString('base64'),
    });
  }

  const res = await importGeminiPackBatch({
    db,
    runtime,
    importPackFn,
    payload: {
      items,
      defaultCategory: payload.archiveCategory ?? 'auto',
      defaultStatus: payload.archiveStatus ?? 'inbox',
      defaultGenre: payload.genre ?? '',
      defaultRating: payload.rating ?? null,
      defaultTags: payload.tags ?? [],
      skipDuplicates: payload.skipDuplicates !== false,
    },
  });

  return { directory: dir, ...res };
}

export function batchUpdateReferences(db, payload = {}, updateRefFn = null) {
  const ids = Array.isArray(payload.ids) ? [...new Set(payload.ids.map(x => String(x).trim()).filter(Boolean))] : [];
  if (!ids.length) throw coded(400, 'IDS_REQUIRED', '请至少选择一条拆解归档记录');

  const updated = [];
  const notFound = [];
  for (const id of ids) {
    const existing = getRecord(db, 'reference_analyses', id);
    if (!existing) {
      notFound.push(id);
      continue;
    }
    const patch = {};
    if (payload.archiveCategory && payload.archiveCategory !== 'keep') patch.archiveCategory = payload.archiveCategory;
    if (payload.archiveStatus && payload.archiveStatus !== 'keep') patch.archiveStatus = payload.archiveStatus;
    if (payload.genre !== undefined && payload.genre !== '') patch.genre = payload.genre;
    if (payload.rating !== undefined && payload.rating !== null) patch.rating = payload.rating;
    if (payload.tags !== undefined) {
      patch.tags = payload.mergeTags
        ? [...new Set([...(existing.tags ?? []), ...normalizeTags(payload.tags)])].slice(0, 24)
        : normalizeTags(payload.tags);
    }
    if (typeof updateRefFn === 'function') {
      updated.push(updateRefFn(db, id, patch));
    } else {
      const nextCategory = patch.archiveCategory !== undefined
        ? (ARCHIVE_CATEGORIES.some(c => c.id === patch.archiveCategory) ? patch.archiveCategory : existing.archiveCategory ?? 'general')
        : (existing.archiveCategory ?? 'general');
      const next = {
        ...existing,
        ...(patch.genre !== undefined ? { genre: cleanText(patch.genre, 60) } : {}),
        ...(patch.archiveStatus !== undefined ? { archiveStatus: patch.archiveStatus } : {}),
        ...(patch.rating !== undefined ? { rating: patch.rating } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        archiveCategory: nextCategory,
        updatedAt: now(),
      };
      putRecord(db, 'reference_analyses', next.id, next);
      updated.push(next);
    }
  }
  return { updated, notFound };
}

export async function batchDeleteReferences(db, runtime, payload = {}, cleanupFn = null) {
  const ids = Array.isArray(payload.ids) ? [...new Set(payload.ids.map(x => String(x).trim()).filter(Boolean))] : [];
  if (!ids.length) throw coded(400, 'IDS_REQUIRED', '请至少选择一条拆解归档记录');

  const cleaner = cleanupFn ?? (await import('../knowledgePack.mjs')).cleanupPackFiles;
  const deletedIds = [];
  const notFound = [];
  for (const id of ids) {
    try {
      deleteReference(db, id);
      await cleaner(runtime, id);
      deletedIds.push(id);
    } catch (err) {
      if (err?.code === 'REFERENCE_NOT_FOUND' || err?.status === 404) {
        notFound.push(id);
      } else {
        throw err;
      }
    }
  }
  return { ok: true, deletedIds, notFound };
}

export function batchPromoteCandidates(db, payload = {}) {
  const refIds = Array.isArray(payload.referenceIds)
    ? [...new Set(payload.referenceIds.map(x => String(x).trim()).filter(Boolean))]
    : [];
  if (!refIds.length) throw coded(400, 'IDS_REQUIRED', '请至少选择一条拆解归档记录');

  const stages = Array.isArray(payload.stages) && payload.stages.length ? payload.stages : ['director'];
  const processedReferences = [];
  const createdCases = [];
  const createdRules = [];
  const skipped = [];

  for (const refId of refIds) {
    const rec = getRecord(db, 'reference_analyses', refId);
    if (!rec || !Array.isArray(rec.candidates) || !rec.candidates.length) {
      skipped.push({ referenceId: refId, reason: '无候选知识可晋升' });
      continue;
    }
    const matchingIds = rec.candidates
      .filter(c => stages.includes('all') || stages.includes(c.stage))
      .map(c => c.knowledgeId);
    if (!matchingIds.length) {
      skipped.push({ referenceId: refId, reason: '没有匹配目标阶段的候选知识' });
      continue;
    }
    const res = promotePackCandidates(db, refId, {
      candidateIds: matchingIds,
      saveAsCases: payload.saveAsCases !== false,
      createRules: payload.createRules !== false,
      activateRules: payload.activateRules !== false,
    });
    processedReferences.push(res.reference);
    createdCases.push(...res.createdCases);
    createdRules.push(...res.createdRules);
    for (const kid of res.skipped) skipped.push({ referenceId: refId, knowledgeId: kid, reason: '规则已存在' });
  }

  return {
    processedReferences,
    createdCases,
    createdRules,
    skipped,
  };
}

function isKnowledgePackRecord(rec, hasDiskFiles = false) {
  if (!rec) return false;
  if (Array.isArray(rec.packFiles) && rec.packFiles.length > 0) return true;
  if (rec.modality === 'gemini_research_pack') return true;
  return Boolean(hasDiskFiles);
}

async function loadPackFilesFromDisk(runtime, refId) {
  if (!runtime || !refId) return [];
  const packDir = join(runtime, 'knowledge-packs', String(refId));
  let entries = [];
  try {
    entries = await readdir(packDir);
  } catch {
    return [];
  }
  const files = [];
  for (const name of entries.sort()) {
    if (!name || name.startsWith('.')) continue;
    const full = join(packDir, name);
    const st = await stat(full).catch(() => null);
    if (!st?.isFile()) continue;
    const text = await readFile(full, 'utf8').catch(() => null);
    if (text === null) continue;
    files.push({
      filename: name,
      originalPath: name,
      text,
      sizeBytes: st.size,
    });
  }
  return files;
}

function buildFallbackFilesFromRecord(rec) {
  const files = [];
  if (rec.rawNotes) {
    files.push({
      filename: '01_video_profile.md',
      text: rec.rawNotes,
      sizeBytes: Buffer.byteLength(rec.rawNotes, 'utf8'),
    });
  }
  if (rec.packSummary?.fingerprint) {
    const fpText = JSON.stringify({ creative_fingerprint: rec.packSummary.fingerprint });
    files.push({
      filename: '15_creative_fingerprint.json',
      text: fpText,
      sizeBytes: Buffer.byteLength(fpText, 'utf8'),
    });
  }
  if (Array.isArray(rec.candidates) && rec.candidates.length) {
    const candText = JSON.stringify({
      knowledge_candidates: rec.candidates.map(c => ({
        knowledge_id: c.knowledgeId,
        name: c.name,
        category: c.category,
        target_module: c.targetModule,
        principle: c.principle,
        applicable_conditions: c.applicableWhen,
        review_criteria: c.reviewCriteria,
        failure_modes: c.antiPatterns,
        validation_experiment: c.validationExperiment,
        confidence: c.confidence,
        status: c.status,
      })),
    });
    files.push({
      filename: '18_knowledge_candidates.json',
      text: candText,
      sizeBytes: Buffer.byteLength(candText, 'utf8'),
    });
  }
  return files;
}

/**
 * 重新解析/重洗单个已归档拆解包（R2）：
 * - 拒绝非拆解包记录（manual_notes / manual_with_attachments / model_dissection）返回 400 NOT_A_KNOWLEDGE_PACK；
 * - 优先从磁盘 knowledge-packs/<id>/ 读取原始文件按最新解析器重洗，按 knowledgeId 保留晋升状态；
 * - syncLinked !== false 时同步修正关联 knowledge_cases 与 knowledge_rules 的 genre / applicableWhen / tags。
 */
export async function reparseKnowledgeReference({ db, runtime, id, payload = {} }) {
  const existing = getRecord(db, 'reference_analyses', String(id));
  if (!existing) throw coded(404, 'REFERENCE_NOT_FOUND', '参考拆解记录不存在');

  const diskFiles = await loadPackFilesFromDisk(runtime, existing.id);
  if (!isKnowledgePackRecord(existing, diskFiles.length > 0)) {
    throw coded(400, 'NOT_A_KNOWLEDGE_PACK', '仅 Gemini 拆解包记录支持重新解析（人工笔记或模型拆解记录请直接编辑）');
  }

  const extractedFiles = diskFiles.length > 0 ? diskFiles : buildFallbackFilesFromRecord(existing);
  const forceReinfer = payload.forceReinfer !== false;
  const requestedCategory = cleanText(payload.archiveCategory, 60);
  const requestedGenre = cleanText(payload.genre, 60);

  const parsed = parsePackFiles(extractedFiles, {
    sourceFilename: existing.packSummary?.filename ?? '',
    archiveCategory: requestedCategory || (forceReinfer ? 'auto' : (existing.archiveCategory || 'auto')),
    genre: requestedGenre || (forceReinfer ? '' : (existing.genre || '')),
  });

  const nextCategory = requestedCategory && requestedCategory !== 'auto' && ARCHIVE_CATEGORIES.some(c => c.id === requestedCategory)
    ? requestedCategory
    : (forceReinfer ? parsed.archiveCategory : (existing.archiveCategory || parsed.archiveCategory));

  const nextGenre = requestedGenre
    ? requestedGenre
    : (forceReinfer ? parsed.genre : (existing.genre || parsed.genre));

  const prevByKid = new Map(
    (Array.isArray(existing.candidates) ? existing.candidates : []).map(c => [c.knowledgeId, c]),
  );
  const baseCandidates = parsed.candidates.length ? parsed.candidates : (existing.candidates ?? []);
  const mergedCandidates = baseCandidates.map(cand => {
    const prev = prevByKid.get(cand.knowledgeId);
    if (!prev) return cand;
    return {
      ...cand,
      status: prev.status ?? cand.status,
      promotedCaseId: prev.promotedCaseId ?? null,
      promotedRuleId: prev.promotedRuleId ?? null,
    };
  });

  const oldGenre = cleanText(existing.genre, 60);
  const oldCategory = cleanText(existing.archiveCategory, 60);
  const pollutedTags = new Set(
    ['像素喜剧短片', oldGenre, oldCategory].filter(val => val && val !== nextGenre && val !== nextCategory),
  );
  const cleanedExistingTags = (Array.isArray(existing.tags) ? existing.tags : [])
    .filter(t => !pollutedTags.has(t));
  const nextTags = normalizeTags([
    ...cleanedExistingTags,
    ...mergedCandidates.map(c => c.category),
  ]);

  const nextTitle = forceReinfer
    ? (parsed.title || existing.title)
    : existing.title;

  const ts = now();
  const nextPackFiles = diskFiles.length > 0 ? parsed.packFiles : (existing.packFiles ?? parsed.packFiles);
  const nextRecord = {
    ...existing,
    title: nextTitle,
    genre: nextGenre,
    archiveCategory: nextCategory,
    timeRange: parsed.timeRange ?? existing.timeRange ?? null,
    tags: nextTags,
    observations: parsed.observations.length ? parsed.observations : (existing.observations ?? []),
    inferences: parsed.inferences.length ? parsed.inferences : (existing.inferences ?? []),
    transferableMethods: parsed.transferableMethods.length ? parsed.transferableMethods : (existing.transferableMethods ?? []),
    sourceSpecifics: parsed.sourceSpecifics.length ? parsed.sourceSpecifics : (existing.sourceSpecifics ?? []),
    rawNotes: parsed.rawNotes ?? existing.rawNotes ?? null,
    packSummary: {
      ...(existing.packSummary ?? {}),
      filename: existing.packSummary?.filename ?? null,
      sha256: existing.packSummary?.sha256 ?? null,
      fileCount: nextPackFiles.length,
      videoAlias: parsed.videoAlias,
      measuredSpecs: parsed.measuredSpecs ?? existing.packSummary?.measuredSpecs ?? null,
      confidence: parsed.confidence ?? existing.packSummary?.confidence ?? null,
      fingerprint: parsed.fpDims ?? existing.packSummary?.fingerprint ?? null,
      safeReuse: parsed.safeReuse,
      negativeCases: parsed.negativeItems.length ? parsed.negativeItems : (existing.packSummary?.negativeCases ?? []),
    },
    packFiles: nextPackFiles,
    candidates: mergedCandidates,
    updatedAt: ts,
  };

  let updatedCasesCount = 0;
  let updatedRulesCount = 0;
  const syncLinked = payload.syncLinked !== false;

  transaction(db, () => {
    putRecord(db, 'reference_analyses', nextRecord.id, nextRecord);

    if (syncLinked) {
      const prefixCandidates = ['像素喜剧短片', oldGenre].filter(v => v && v !== nextGenre);
      const prefixRe = prefixCandidates.length
        ? new RegExp(`^(?:${prefixCandidates.map(escapeRegExp).join('|')})\\s*\\/\\s*`)
        : null;

      const cleanLinkedTags = (tags) => {
        const list = (Array.isArray(tags) ? tags : []).filter(t => !pollutedTags.has(t));
        if (nextCategory && !list.includes(nextCategory)) list.push(nextCategory);
        return normalizeTags(list, 20);
      };

      const linkedCases = listRecords(db, 'knowledge_cases').filter(c => c.referenceId === existing.id);
      const linkedCaseIds = new Set(linkedCases.map(c => c.id));
      for (const c of linkedCases) {
        const updatedCaseGenre = nextGenre || '通用';
        const updatedApplicable = prefixRe && typeof c.applicableWhen === 'string'
          ? c.applicableWhen.replace(prefixRe, `${updatedCaseGenre} / `)
          : c.applicableWhen;
        const updatedCaseTags = cleanLinkedTags(c.tags);
        const changed = c.genre !== updatedCaseGenre
          || updatedApplicable !== c.applicableWhen
          || JSON.stringify(updatedCaseTags) !== JSON.stringify(c.tags ?? []);
        if (changed) {
          putRecord(db, 'knowledge_cases', c.id, {
            ...c,
            genre: updatedCaseGenre,
            applicableWhen: updatedApplicable,
            tags: updatedCaseTags,
            updatedAt: ts,
          });
          updatedCasesCount += 1;
        }
      }

      const promotedRuleIds = new Set(mergedCandidates.map(c => c.promotedRuleId).filter(Boolean));
      const allRules = listRecords(db, 'knowledge_rules');
      for (const r of allRules) {
        const matchesRule = promotedRuleIds.has(r.id)
          || (Array.isArray(r.caseIds) && r.caseIds.some(cid => linkedCaseIds.has(cid)));
        if (!matchesRule) continue;
        const updatedRuleGenre = nextGenre || '通用';
        const updatedApplicable = prefixRe && typeof r.applicableWhen === 'string'
          ? r.applicableWhen.replace(prefixRe, `${updatedRuleGenre} / `)
          : r.applicableWhen;
        const updatedRuleTags = cleanLinkedTags(r.tags);
        const changed = r.genre !== updatedRuleGenre
          || updatedApplicable !== r.applicableWhen
          || JSON.stringify(updatedRuleTags) !== JSON.stringify(r.tags ?? []);
        if (changed) {
          putRecord(db, 'knowledge_rules', r.id, {
            ...r,
            genre: updatedRuleGenre,
            applicableWhen: updatedApplicable,
            tags: updatedRuleTags,
            updatedAt: ts,
          });
          updatedRulesCount += 1;
        }
      }
    }

    appendEvent(db, {
      type: 'knowledge.pack.reparsed',
      actor: 'studio.knowledgePack',
      detail: {
        referenceId: nextRecord.id,
        title: nextRecord.title,
        archiveCategory: nextRecord.archiveCategory,
        genre: nextRecord.genre,
        updatedCasesCount,
        updatedRulesCount,
      },
    });
  });

  return {
    reference: nextRecord,
    updatedCasesCount,
    updatedRulesCount,
  };
}

export async function batchReparseKnowledgeReferences({ db, runtime, payload = {} }) {
  const allRefs = listRecords(db, 'reference_analyses');
  const explicitIds = Array.isArray(payload.ids) && payload.ids.length
    ? [...new Set(payload.ids.map(x => String(x).trim()).filter(Boolean))]
    : null;
  const targetRefs = explicitIds
    ? explicitIds.map(id => ({ id, rec: getRecord(db, 'reference_analyses', id) }))
    : allRefs.map(rec => ({ id: rec.id, rec }));

  const reparsed = [];
  const skipped = [];
  const failed = [];
  let updatedCasesCount = 0;
  let updatedRulesCount = 0;

  for (const item of targetRefs) {
    if (!item.rec) {
      skipped.push({ id: item.id, reason: '参考拆解记录不存在' });
      continue;
    }
    try {
      const res = await reparseKnowledgeReference({
        db,
        runtime,
        id: item.id,
        payload: {
          archiveCategory: payload.archiveCategory,
          genre: payload.genre,
          syncLinked: payload.syncLinked,
          forceReinfer: payload.forceReinfer,
        },
      });
      reparsed.push(res.reference);
      updatedCasesCount += res.updatedCasesCount;
      updatedRulesCount += res.updatedRulesCount;
    } catch (err) {
      if (err?.code === 'NOT_A_KNOWLEDGE_PACK') {
        skipped.push({ id: item.id, reason: err.message });
      } else {
        failed.push({ id: item.id, error: err?.message ?? String(err), code: err?.code ?? 'REPARSE_FAILED' });
      }
    }
  }

  return {
    reparsed,
    skipped,
    failed,
    summary: {
      total: targetRefs.length,
      reparsedCount: reparsed.length,
      updatedCasesCount,
      updatedRulesCount,
    },
  };
}
