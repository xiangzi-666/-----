import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { appendEvent, fail, getRecord, listRecords, putRecord, transaction } from './db.mjs';
import { saveCase, saveRule, activateRule, deleteReference } from './knowledge.mjs';

export const ARCHIVE_CATEGORIES = [
  { id: 'comedy_sketch', label: '喜剧/吐槽短剧' },
  { id: 'story_drama', label: '剧情/故事短片' },
  { id: 'knowledge_explainer', label: '科普/知识演绎' },
  { id: 'pixel_craft', label: '像素美术与动画工艺' },
  { id: 'cinematography', label: '导演运镜与分镜节奏' },
  { id: 'audio_rhythm', label: '声音/拟音与节拍设计' },
  { id: 'general', label: '综合参考' },
];

export const ARCHIVE_STATUSES = ['inbox', 'curated', 'verified', 'archived'];

export const PACK_DIMENSIONS = [
  { id: 'profile', label: '作品画像与指纹', prefixes: ['01_', '15_', '20_'] },
  { id: 'narrative', label: '编剧与叙事结构', prefixes: ['02_'] },
  { id: 'director', label: '导演与逐镜头拆解', prefixes: ['09_', '10_', '12_'] },
  { id: 'animation', label: '动作表演与视觉特效', prefixes: ['06_', '08_'] },
  { id: 'art_assets', label: '美术风格与资产规范', prefixes: ['03_', '04_', '05_', '07_'] },
  { id: 'audio', label: '声音设计与后期', prefixes: ['11_'] },
  { id: 'quality_engine', label: '候选知识 / 反例 / 引擎', prefixes: ['13_', '14_', '16_', '17_', '18_', '19_'] },
];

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

function normalizeTags(value) {
  const list = Array.isArray(value)
    ? value
    : String(value ?? '').split(/[,，、\s]+/);
  return [...new Set(list.map(t => cleanText(t, 40)).filter(Boolean))].slice(0, 24);
}

/**
 * 零依赖标准 ZIP 解压器（支持 Store=0 与 Deflate=8）。
 * 严格拒绝路径穿越，限制单包文件数与解压后总字节数（防 Zip Bomb）。
 */
export function extractZipEntries(buffer, { maxFiles = 80, maxTotalBytes = 25 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw coded(400, 'INVALID_ZIP', '上传的文件不是有效的 ZIP 压缩包');
  }
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw coded(400, 'INVALID_ZIP', '未找到 ZIP 中央目录标识，请确认文件未损坏');
  }
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (totalEntries > maxFiles) {
    throw coded(400, 'ZIP_TOO_MANY_FILES', `拆解包内文件过多（${totalEntries} 个，上限 ${maxFiles}）`);
  }

  const files = [];
  let cursor = cdOffset;
  let totalBytes = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw coded(400, 'INVALID_ZIP', 'ZIP 中央目录记录损坏');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith('/') || rawName.startsWith('__MACOSX/') || rawName.includes('/__MACOSX/')) continue;
    const safeName = basename(rawName.replace(/\\/g, '/'));
    if (!safeName || safeName === '.' || safeName === '..' || safeName.startsWith('._')) continue;

    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw coded(400, 'INVALID_ZIP', `ZIP 条目 ${safeName} 本地文件头损坏`);
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);

    let contentBuf;
    if (method === 0) {
      contentBuf = compressed;
    } else if (method === 8) {
      contentBuf = inflateRawSync(compressed);
    } else {
      throw coded(400, 'ZIP_UNSUPPORTED_METHOD', `不支持的 ZIP 压缩算法（method=${method}）`);
    }
    totalBytes += contentBuf.length;
    if (totalBytes > maxTotalBytes || (uncompressedSize && uncompressedSize > maxTotalBytes)) {
      throw coded(413, 'ZIP_TOO_LARGE', '解压后内容超过 25 MiB 上限');
    }
    files.push({
      filename: safeName,
      originalPath: rawName,
      bytes: contentBuf,
      text: contentBuf.toString('utf8'),
      sizeBytes: contentBuf.length,
    });
  }

  return files;
}

function classifyDimension(filename) {
  const lower = String(filename ?? '').toLowerCase();
  for (const dim of PACK_DIMENSIONS) {
    if (dim.prefixes.some(prefix => lower.startsWith(prefix))) return dim.id;
  }
  if (/shot|cinema|director|camera/.test(lower)) return 'director';
  if (/narrative|script|story/.test(lower)) return 'narrative';
  if (/art|style|character|env|scene|asset/.test(lower)) return 'art_assets';
  if (/anim|vfx|effect|motion/.test(lower)) return 'animation';
  if (/audio|sound|voice|music/.test(lower)) return 'audio';
  if (/profile|manifest|fingerprint/.test(lower)) return 'profile';
  return 'quality_engine';
}

function mapTargetModuleToStage(targetModule = '', category = '') {
  const text = `${targetModule} ${category}`.toLowerCase();
  if (/导演|镜头|分镜|运镜|剪辑|节奏|收尾/.test(text)) return 'director';
  if (/编剧|选题|叙事|喜剧|剧情|脚本/.test(text)) return 'script';
  if (/音频|声音|配音|拟音|后期|bgm/.test(text)) return 'audio';
  if (/评审|质量|防同质化|门禁|review/.test(text)) return 'review';
  if (/美术|色彩|角色|资产|特效|动画|动作|渲染|godot/.test(text)) return 'visual';
  return 'director';
}

function inferArchiveCategory(fingerprint, profileText, candidates) {
  const blob = `${JSON.stringify(fingerprint ?? {})} ${profileText ?? ''} ${(candidates ?? []).map(c => c.category).join(' ')}`;
  if (/喜剧|搞笑|吐槽|幽默|包袱/.test(blob)) return 'comedy_sketch';
  if (/科普|知识|教学|讲解/.test(blob)) return 'knowledge_explainer';
  if (/像素|美术|色板|描边/.test(blob) && !/剧情|故事/.test(blob)) return 'pixel_craft';
  if (/剧情|故事|情感|悬疑/.test(blob)) return 'story_drama';
  return 'cinematography';
}

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function normalizeCandidate(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const knowledgeId = cleanText(raw.knowledge_id ?? raw.id ?? `KN_${String(index + 1).padStart(3, '0')}`, 40);
  const name = cleanText(raw.name ?? raw.title, 160);
  const principle = cleanText(raw.principle ?? raw.technique ?? raw.summary ?? raw.description, 2000);
  if (!name && !principle) return null;
  const category = cleanText(raw.category ?? '通用', 80);
  const targetModule = cleanText(raw.target_module ?? raw.targetModule ?? '导演系统', 120);
  const stage = mapTargetModuleToStage(targetModule, category);
  const reviewCriteria = Array.isArray(raw.review_criteria)
    ? raw.review_criteria.map(x => cleanText(x, 300)).filter(Boolean)
    : (Array.isArray(raw.reviewCriteria) ? raw.reviewCriteria.map(x => cleanText(x, 300)).filter(Boolean) : []);
  const rawAnti = Array.isArray(raw.failure_modes)
    ? raw.failure_modes
    : (Array.isArray(raw.pitfalls) ? raw.pitfalls : []);
  const rawContras = Array.isArray(raw.contraindications)
    ? raw.contraindications
    : (typeof raw.contraindications === 'string' && raw.contraindications.trim() ? [raw.contraindications] : []);
  const antiPatterns = [...rawAnti, ...rawContras].map(x => cleanText(x, 300)).filter(Boolean);
  const applicableRaw = raw.applicable_conditions ?? raw.applicability ?? raw.applicable_when ?? raw.applicableWhen ?? '';
  const applicableWhen = cleanText(
    Array.isArray(applicableRaw)
      ? applicableRaw.join('；')
      : (typeof applicableRaw === 'object' && applicableRaw !== null ? JSON.stringify(applicableRaw) : applicableRaw),
    600,
  );
  const validationExperiment = cleanText(raw.validation_experiment ?? raw.validationExperiment ?? '', 600);
  const confidence = cleanText(raw.confidence ?? '中', 24);
  return {
    knowledgeId,
    name: name || knowledgeId,
    category,
    targetModule,
    stage,
    principle,
    applicableWhen,
    reviewCriteria,
    antiPatterns,
    validationExperiment,
    confidence,
    status: cleanText(raw.status ?? 'candidate', 32),
    promotedCaseId: null,
    promotedRuleId: null,
  };
}

function parseNegativeLines(mdText) {
  if (!mdText) return [];
  const lines = String(mdText).split(/\r?\n/);
  const items = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#{2,3}\s+/.test(trimmed)) {
      items.push(trimmed.replace(/^#{2,3}\s+/, '').trim());
    } else if (/^[-*]\s+\*\*/.test(trimmed)) {
      items.push(trimmed.replace(/^[-*]\s+/, '').replace(/\*\*/g, '').trim());
    }
    if (items.length >= 20) break;
  }
  return items;
}

function extractTitleFromMarkdown(mdText) {
  if (!mdText) return '';
  const match = /^#\s+(.+)$/m.exec(mdText);
  if (match) return cleanText(match[1].replace(/^\d+\s+/, ''), 140);
  return '';
}

/**
 * 导入 Gemini 视频拆解研究包（支持 .zip 完整 20 文件包、多文件 .md/.json，或纯文本粘贴）。
 */
export async function importGeminiPack({ db, runtime, payload = {} }) {
  let extractedFiles = [];
  let sourceFilename = cleanText(payload.filename, 160);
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

  const byName = new Map(extractedFiles.map(f => [f.filename.toLowerCase(), f]));
  const findFile = (exact, regex) => {
    if (byName.has(exact)) return byName.get(exact);
    return extractedFiles.find(f => regex.test(f.filename.toLowerCase())) ?? null;
  };

  const manifestFile = findFile('20_manifest.json', /manifest\.json$/);
  const profileFile = findFile('01_video_profile.md', /video_profile\.md$/);
  const fingerprintFile = findFile('15_creative_fingerprint.json', /creative_fingerprint\.json$/);
  const negativeFile = findFile('17_negative_cases.md', /negative_cases\.md$/);
  const candidatesFile = findFile('18_knowledge_candidates.json', /knowledge_candidates\.json$/);

  const manifest = manifestFile ? safeJsonParse(manifestFile.text) : null;
  const fingerprint = fingerprintFile ? safeJsonParse(fingerprintFile.text) : null;
  const candidatesRaw = candidatesFile ? safeJsonParse(candidatesFile.text) : null;

  const rawCandidateArray = Array.isArray(candidatesRaw?.knowledge_candidates)
    ? candidatesRaw.knowledge_candidates
    : (Array.isArray(candidatesRaw?.candidates)
      ? candidatesRaw.candidates
      : (Array.isArray(candidatesRaw) ? candidatesRaw : []));

  const candidates = rawCandidateArray
    .map((item, idx) => normalizeCandidate(item, idx))
    .filter(Boolean);

  const manifestFileDesc = new Map();
  const manifestList = manifest?.files
    ?? manifest?.output_files
    ?? manifest?.deliverables
    ?? manifest?.deliverable_files
    ?? manifest?.deliverables_inventory
    ?? manifest?.file_inventory;
  if (Array.isArray(manifestList)) {
    for (const entry of manifestList) {
      if (typeof entry === 'string') continue;
      const entryName = entry?.filename ?? entry?.file ?? entry?.name;
      if (entryName) manifestFileDesc.set(String(entryName).toLowerCase(), cleanText(entry.description ?? entry.purpose ?? '', 200));
    }
  }

  const measuredSpecs = manifest?.analysis_source?.measured_specs
    ?? manifest?.measured_technical_specs
    ?? manifest?.video_technical_facts
    ?? null;
  const videoAlias = cleanText(
    manifest?.analysis_source?.video_alias
      ?? manifest?.source_video?.alias
      ?? manifest?.source_video?.title
      ?? manifest?.video_identifier
      ?? manifest?.task_name
      ?? (typeof manifest?.source_video === 'string' ? manifest.source_video : ''),
    120,
  );
  const rawFpDims = fingerprint?.creative_fingerprint_14_dimensions
    ?? fingerprint?.creative_fingerprint
    ?? null;
  const fpDims = rawFpDims && typeof rawFpDims === 'object'
    ? Object.fromEntries(
        Object.entries(rawFpDims).map(([k, v]) => [
          k,
          typeof v === 'string' ? v : (Array.isArray(v) ? v.join('；') : JSON.stringify(v)),
        ]),
      )
    : null;
  const homogBlock = fingerprint?.brand_consistency_vs_homogenization
    ?? fingerprint?.brand_consistency_vs_homogenization_boundary
    ?? fingerprint?.brand_consistency_vs_content_homogenization
    ?? fingerprint?.brand_consistency_vs_homogenization_matrix
    ?? fingerprint?.anti_homogenization_framework
    ?? fingerprint?.anti_homogenization_governance
    ?? null;
  const safeReuseRaw = homogBlock?.safe_for_long_term_brand_reuse
    ?? homogBlock?.safe_to_reuse
    ?? homogBlock?.brand_consistency_anchors
    ?? homogBlock?.reusable_rules
    ?? [];
  const safeReuse = Array.isArray(safeReuseRaw)
    ? safeReuseRaw.map(x => cleanText(typeof x === 'string' ? x : JSON.stringify(x), 400)).filter(Boolean)
    : [];
  const negativeItems = parseNegativeLines(negativeFile?.text ?? '');

  const observations = [];
  if (measuredSpecs) {
    observations.push(`实测规格：${measuredSpecs.resolution ?? '?'} · ${measuredSpecs.fps ?? '?'}fps · 时长 ${measuredSpecs.duration_sec ?? '?'}s（${measuredSpecs.total_frames ?? '?'} 帧）`);
    if (measuredSpecs.active_pixel_viewport) {
      observations.push(`有效像素视口：${measuredSpecs.active_pixel_viewport}`);
    }
  }
  if (fpDims?.first_frame_hook) observations.push(`开场钩子：${fpDims.first_frame_hook}`);
  if (fpDims?.narrative_structure) observations.push(`叙事结构：${fpDims.narrative_structure}`);
  if (fpDims?.camera_language) observations.push(`镜头语言：${fpDims.camera_language}`);
  if (fpDims?.audio_strategy) observations.push(`声音策略：${fpDims.audio_strategy}`);

  const inferences = [];
  if (fpDims?.core_emotion) inferences.push(`情绪曲线：${fpDims.core_emotion}`);
  if (fpDims?.topic_angle) inferences.push(`选题切入点：${fpDims.topic_angle}`);
  if (fpDims?.ending_style) inferences.push(`收尾手法：${fpDims.ending_style}`);

  const transferableMethods = [
    ...safeReuse,
    ...candidates.slice(0, 12).map(c => `[${c.knowledgeId}] ${c.name}：${c.principle.slice(0, 160)}`),
  ].slice(0, 24);

  const sourceSpecifics = [
    ...negativeItems.slice(0, 10),
    ...(Array.isArray(manifest?.analysis_scope?.explicitly_inapplicable_items)
      ? manifest.analysis_scope.explicitly_inapplicable_items.map(x => `不适用：${cleanText(x, 200)}`)
      : []),
  ].slice(0, 16);

  const inferredTitle = cleanText(payload.title, 160)
    || (fpDims?.topic_angle ? `${videoAlias ? `${videoAlias} · ` : ''}${cleanText(fpDims.topic_angle, 80)}` : '')
    || extractTitleFromMarkdown(profileFile?.text ?? '')
    || (sourceFilename ? sourceFilename.replace(/\.(zip|md|json)$/i, '') : '')
    || 'Gemini 视频拆解归档';

  const requestedCat = cleanText(payload.archiveCategory, 60);
  const archiveCategory = requestedCat && requestedCat !== 'auto' && ARCHIVE_CATEGORIES.some(c => c.id === requestedCat)
    ? requestedCat
    : inferArchiveCategory(fingerprint, profileFile?.text, candidates);

  const archiveStatus = ARCHIVE_STATUSES.includes(payload.archiveStatus) ? payload.archiveStatus : 'inbox';
  const genre = cleanText(payload.genre, 60) || (fpDims?.art_style ? '像素喜剧短片' : '通用');
  const tags = normalizeTags([
    ...(Array.isArray(payload.tags) ? payload.tags : String(payload.tags ?? '').split(/[,，、\s]+/)),
    ...candidates.map(c => c.category),
  ]);

  const refId = randomUUID();
  const packDir = join(runtime, 'knowledge-packs', refId);
  await mkdir(packDir, { recursive: true });

  const packFiles = [];
  for (const f of extractedFiles) {
    const outPath = join(packDir, f.filename);
    await writeFile(outPath, f.bytes);
    const ext = extname(f.filename).toLowerCase();
    packFiles.push({
      filename: f.filename,
      dimension: classifyDimension(f.filename),
      format: ext === '.json' ? 'json' : (ext === '.md' ? 'markdown' : 'text'),
      sizeBytes: f.sizeBytes,
      description: manifestFileDesc.get(f.filename.toLowerCase()) ?? '',
    });
  }
  packFiles.sort((a, b) => a.filename.localeCompare(b.filename));

  const ts = now();
  const record = {
    id: refId,
    title: inferredTitle,
    sourceUrl: cleanText(payload.sourceUrl ?? payload.url, 500) || null,
    sourceLabel: cleanText(payload.sourceLabel, 120) || (sourceFilename ? `Gemini 拆解包 · ${sourceFilename}` : 'Gemini 视频拆解研究包'),
    genre,
    archiveCategory,
    archiveStatus,
    rating: Number.isInteger(Number(payload.rating)) && Number(payload.rating) >= 1 && Number(payload.rating) <= 5
      ? Number(payload.rating)
      : null,
    timeRange: measuredSpecs?.duration_sec ? `00:00 - ${Math.floor(measuredSpecs.duration_sec / 60)}:${String(Math.round(measuredSpecs.duration_sec % 60)).padStart(2, '0')}` : null,
    tags,
    resourceIds: [],
    observations,
    inferences,
    transferableMethods,
    sourceSpecifics,
    rawNotes: cleanText(payload.notes ?? profileFile?.text?.slice(0, 6000) ?? extractedFiles[0]?.text?.slice(0, 6000), 12000) || null,
    modality: 'gemini_research_pack',
    analysisSource,
    modelEvaluated: false,
    modelInfo: null,
    packSummary: {
      filename: sourceFilename || null,
      sha256: packSha256 || null,
      fileCount: packFiles.length,
      videoAlias: videoAlias || null,
      measuredSpecs,
      confidence: manifest?.confidence_assessment?.overall_confidence ?? manifest?.overall_confidence ?? manifest?.confidence_summary?.overall ?? null,
      fingerprint: fpDims,
      safeReuse,
      negativeCases: negativeItems,
    },
    packFiles,
    candidates,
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
        fileCount: packFiles.length,
        candidateCount: candidates.length,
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
          applicableWhen: cand.applicableWhen || `${rec.genre || '像素短片'} / ${cand.category}`,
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

export async function importGeminiPackBatch({ db, runtime, payload = {} }) {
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
      const rec = await importGeminiPack({ db, runtime, payload: merged });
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

export async function importLocalPacksDir({ db, runtime, project, payload = {} }) {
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

export function batchUpdateReferences(db, payload = {}) {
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
    updated.push(updateReferenceArchive(db, id, patch));
  }
  return { updated, notFound };
}

export async function batchDeleteReferences(db, runtime, payload = {}) {
  const ids = Array.isArray(payload.ids) ? [...new Set(payload.ids.map(x => String(x).trim()).filter(Boolean))] : [];
  if (!ids.length) throw coded(400, 'IDS_REQUIRED', '请至少选择一条拆解归档记录');

  const deletedIds = [];
  const notFound = [];
  for (const id of ids) {
    try {
      deleteReference(db, id);
      await cleanupPackFiles(runtime, id);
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
