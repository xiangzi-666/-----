import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { appendEvent, getRecord, putRecord, transaction } from './db.mjs';
import { cleanText, coded, normalizeTags, now, safeJsonParse } from './shared/utils.mjs';
import {
  ARCHIVE_CATEGORIES,
  ARCHIVE_STATUSES,
  PACK_DIMENSIONS,
  extractSafeReuse,
  extractZipEntries,
  inferArchiveCategory,
  inferPackGenre,
  normalizeFingerprintDimensions,
  parsePackFiles,
} from './knowledge/packParser.mjs';
import {
  batchDeleteReferences,
  batchPromoteCandidates,
  batchReparseKnowledgeReferences,
  batchUpdateReferences,
  importGeminiPackBatch,
  importLocalPacksDir,
  promotePackCandidates,
  reparseKnowledgeReference,
} from './knowledge/packBatch.mjs';

export {
  ARCHIVE_CATEGORIES,
  ARCHIVE_STATUSES,
  PACK_DIMENSIONS,
  extractZipEntries,
  parsePackFiles,
  inferArchiveCategory,
  inferPackGenre,
  extractSafeReuse,
  normalizeFingerprintDimensions,
  promotePackCandidates,
  importGeminiPackBatch,
  importLocalPacksDir,
  batchUpdateReferences,
  batchDeleteReferences,
  batchPromoteCandidates,
  reparseKnowledgeReference,
  batchReparseKnowledgeReferences,
};

/**
 * 导入 Gemini 视频拆解研究包（支持 .zip 完整 20 文件包、多文件 .md/.json，或纯文本粘贴）。
 */
export async function importGeminiPack({ db, runtime, payload = {} }) {
  let extractedFiles = [];
  const sourceFilename = cleanText(payload.filename, 160);
  let analysisSource = 'gemini_pack_import';
  let packSha256 = '';

  if (typeof payload.zipBase64 === 'string' && payload.zipBase64.trim()) {
    const cleaned = payload.zipBase64.trim().replace(/^data:[^;]+;base64,/i, '');
    const buf = Buffer.from(cleaned, 'base64');
    if (!buf.length) throw coded(400, 'EMPTY_ZIP', '上传的拆解包为空');
    packSha256 = createHash('sha256').update(buf).digest('hex');
    extractedFiles = extractZipEntries(buf);
    if (!extractedFiles.length) throw coded(400, 'EMPTY_ZIP', 'ZIP 压缩包内没有可读取的拆解文件');
  } else if (Array.isArray(payload.files) && payload.files.length) {
    const h = createHash('sha256');
    for (const item of payload.files.slice(0, 60)) {
      const fname = basename(String(item?.filename ?? 'note.md').replace(/\\/g, '/'));
      if (!fname || fname === '.' || fname === '..') continue;
      const text = typeof item.content === 'string'
        ? item.content
        : (typeof item.base64 === 'string' ? Buffer.from(item.base64, 'base64').toString('utf8') : '');
      const bytes = Buffer.from(text, 'utf8');
      h.update(fname).update('\0').update(bytes);
      extractedFiles.push({ filename: fname, originalPath: fname, bytes, text, sizeBytes: bytes.length });
    }
    packSha256 = h.digest('hex');
    analysisSource = 'gemini_files_import';
  } else if (typeof payload.rawText === 'string' && payload.rawText.trim()) {
    const text = payload.rawText.trim();
    const fname = sourceFilename && /\.(md|json|txt)$/i.test(sourceFilename) ? sourceFilename : 'gemini_breakdown.md';
    const bytes = Buffer.from(text, 'utf8');
    packSha256 = createHash('sha256').update(bytes).digest('hex');
    extractedFiles.push({ filename: fname, originalPath: fname, bytes, text, sizeBytes: bytes.length });
    analysisSource = 'gemini_text_import';
  } else {
    throw coded(400, 'PACK_INPUT_REQUIRED', '请上传 Gemini 拆解包 (.zip)、拆解文件 (.md/.json) 或粘贴拆解文本');
  }

  const parsed = parsePackFiles(extractedFiles, {
    sourceFilename,
    title: payload.title,
    archiveCategory: payload.archiveCategory ?? 'auto',
    genre: payload.genre ?? '',
  });

  const archiveStatus = ARCHIVE_STATUSES.includes(payload.archiveStatus) ? payload.archiveStatus : 'inbox';
  const tags = normalizeTags([
    ...(Array.isArray(payload.tags) ? payload.tags : String(payload.tags ?? '').split(/[,，、\s]+/)),
    ...parsed.candidates.map(c => c.category),
  ]);

  const refId = randomUUID();
  const packDir = join(runtime, 'knowledge-packs', refId);
  await mkdir(packDir, { recursive: true });

  for (const f of extractedFiles) {
    const outPath = join(packDir, f.filename);
    await writeFile(outPath, f.bytes);
  }

  const ts = now();
  const record = {
    id: refId,
    title: parsed.title,
    sourceUrl: cleanText(payload.sourceUrl ?? payload.url, 500) || null,
    sourceLabel: cleanText(payload.sourceLabel, 120) || (sourceFilename ? `Gemini 拆解包 · ${sourceFilename}` : 'Gemini 视频拆解研究包'),
    genre: parsed.genre,
    archiveCategory: parsed.archiveCategory,
    archiveStatus,
    rating: Number.isInteger(Number(payload.rating)) && Number(payload.rating) >= 1 && Number(payload.rating) <= 5
      ? Number(payload.rating)
      : null,
    timeRange: parsed.timeRange,
    tags,
    resourceIds: [],
    observations: parsed.observations,
    inferences: parsed.inferences,
    transferableMethods: parsed.transferableMethods,
    sourceSpecifics: parsed.sourceSpecifics,
    rawNotes: cleanText(payload.notes ?? parsed.rawNotes, 12000) || null,
    modality: 'gemini_research_pack',
    analysisSource,
    modelEvaluated: false,
    modelInfo: null,
    packSummary: {
      filename: sourceFilename || null,
      sha256: packSha256 || null,
      fileCount: parsed.packFiles.length,
      videoAlias: parsed.videoAlias,
      measuredSpecs: parsed.measuredSpecs,
      confidence: parsed.confidence,
      fingerprint: parsed.fpDims,
      safeReuse: parsed.safeReuse,
      negativeCases: parsed.negativeItems,
    },
    packFiles: parsed.packFiles,
    candidates: parsed.candidates,
    createdAt: ts,
    updatedAt: ts,
  };

  transaction(db, () => {
    putRecord(db, 'reference_analyses', record.id, record);
    appendEvent(db, {
      type: 'knowledge.pack.imported',
      actor: 'studio.knowledgePack',
      detail: {
        referenceId: record.id,
        title: record.title,
        archiveCategory: record.archiveCategory,
        fileCount: parsed.packFiles.length,
        candidateCount: parsed.candidates.length,
      },
    });
  });

  return record;
}

export function updateReferenceArchive(db, id, payload = {}) {
  const existing = getRecord(db, 'reference_analyses', String(id));
  if (!existing) throw coded(404, 'REFERENCE_NOT_FOUND', '参考拆解记录不存在');

  const nextCategory = payload.archiveCategory !== undefined
    ? (ARCHIVE_CATEGORIES.some(c => c.id === payload.archiveCategory) ? payload.archiveCategory : existing.archiveCategory ?? 'general')
    : (existing.archiveCategory ?? 'general');
  const nextStatus = payload.archiveStatus !== undefined
    ? (ARCHIVE_STATUSES.includes(payload.archiveStatus) ? payload.archiveStatus : (existing.archiveStatus ?? 'inbox'))
    : (existing.archiveStatus ?? 'inbox');
  const nextRating = payload.rating === null
    ? null
    : (payload.rating !== undefined && Number.isInteger(Number(payload.rating)) && Number(payload.rating) >= 1 && Number(payload.rating) <= 5
      ? Number(payload.rating)
      : (existing.rating ?? null));

  const next = {
    ...existing,
    title: payload.title !== undefined ? (cleanText(payload.title, 160) || existing.title) : existing.title,
    genre: payload.genre !== undefined ? cleanText(payload.genre, 60) : (existing.genre ?? ''),
    sourceUrl: payload.sourceUrl !== undefined ? (cleanText(payload.sourceUrl, 500) || null) : existing.sourceUrl,
    archiveCategory: nextCategory,
    archiveStatus: nextStatus,
    rating: nextRating,
    tags: payload.tags !== undefined ? normalizeTags(payload.tags) : (existing.tags ?? []),
    rawNotes: payload.rawNotes !== undefined ? (cleanText(payload.rawNotes, 12000) || null) : existing.rawNotes,
    updatedAt: now(),
  };

  transaction(db, () => {
    putRecord(db, 'reference_analyses', next.id, next);
    appendEvent(db, {
      type: 'knowledge.reference.updated',
      actor: 'studio.knowledgePack',
      detail: {
        referenceId: next.id,
        archiveCategory: next.archiveCategory,
        archiveStatus: next.archiveStatus,
        rating: next.rating,
      },
    });
  });
  return next;
}

export async function readPackFile({ db, runtime, refId, filename }) {
  const rec = getRecord(db, 'reference_analyses', String(refId));
  if (!rec) throw coded(404, 'REFERENCE_NOT_FOUND', '参考拆解记录不存在');
  const safeName = basename(String(filename ?? '').replace(/\\/g, '/'));
  if (!safeName || safeName !== String(filename ?? '') || safeName.includes('..')) {
    throw coded(400, 'INVALID_FILENAME', '非法文件名');
  }
  const fileMeta = (rec.packFiles ?? []).find(f => f.filename === safeName);
  if (!fileMeta) throw coded(404, 'PACK_FILE_NOT_FOUND', `拆解包中不存在文件：${safeName}`);

  const fullPath = join(runtime, 'knowledge-packs', rec.id, safeName);
  const content = await readFile(fullPath, 'utf8').catch(err => {
    if (err.code === 'ENOENT') throw coded(404, 'PACK_FILE_MISSING', `归档文件已丢失：${safeName}`);
    throw err;
  });
  const parsedJson = fileMeta.format === 'json' ? safeJsonParse(content) : null;
  return {
    referenceId: rec.id,
    ...fileMeta,
    content,
    parsedJson,
  };
}

export async function cleanupPackFiles(runtime, refId) {
  if (!runtime || !refId) return;
  const packDir = join(runtime, 'knowledge-packs', String(refId));
  await rm(packDir, { recursive: true, force: true }).catch(() => {});
}
