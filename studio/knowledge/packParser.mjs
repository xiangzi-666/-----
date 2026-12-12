import { basename, extname } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { cleanText, coded, normalizeTags, nullableFiniteNumber, safeJsonParse } from '../shared/utils.mjs';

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

const GENERIC_TASK_NAME_RE = /^(?:精品动画作品逆向研究|动画作品逆向研究|视频逆向研究与全生产链知识提取)/;
const GENERIC_PROFILE_HEADER_RE = /^(?:\d+\s*)?(?:作品|视频)整体画像(?:[与及]研究价值)?(?:评估)?(?:\s*[（(]Video\s*Profile[）)])?$/i;
const GENERIC_FILENAME_ALIAS_RE = /^(?:video_\d+|input|sample)\.(?:mp4|mov|mkv|webm)$/i;

const FP_KEY_ALIASES = {
  topic_angle: 'topic_angle',
  first_frame_hook: 'first_frame_hook',
  opening_hook: 'first_frame_hook',
  narrative_structure: 'narrative_structure',
  time_span: 'time_span',
  core_emotion: 'core_emotion',
  ending_style: 'ending_style',
  ending_pattern: 'ending_style',
  art_style: 'art_style',
  palette_signature: 'palette_signature',
  character_design: 'character_design',
  scene_design: 'scene_design',
  animation_style: 'animation_style',
  animation_expression: 'animation_style',
  animation_signature: 'animation_style',
  motion_language: 'animation_style',
  camera_language: 'camera_language',
  cinematography: 'camera_language',
  camera_and_transitions: 'camera_language',
  cinematic_language: 'camera_language',
  cinematography_signature: 'camera_language',
  vfx_strategy: 'vfx_strategy',
  vfx_signature: 'vfx_strategy',
  audio_strategy: 'audio_strategy',
  audio_signature: 'audio_strategy',
};

const HOMOG_CONTAINER_KEYS = [
  'brand_consistency_vs_homogenization',
  'brand_consistency_vs_homogenization_boundary',
  'brand_consistency_vs_content_homogenization',
  'brand_consistency_vs_homogenization_matrix',
  'anti_homogenization_framework',
  'anti_homogenization_governance',
  'reusability_governance_matrix',
];

const SAFE_REUSE_FIELD_KEYS = [
  'safe_for_long_term_brand_reuse',
  'safe_for_long_term_brand_dna',
  'safe_long_term_brand_assets',
  'lock_for_brand_identity_long_term',
  'long_term_reusable_elements',
  'long_term_reusable_brand_dna',
  'long_term_reusable_capabilities',
  'keep_for_brand_identity',
  'brand_consistency_keep_long_term',
  'brand_consistency_anchors',
  'reusable_rules',
  'safe_to_reuse',
  'brand_consistency_definition',
];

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

export function classifyDimension(filename) {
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

export function mapTargetModuleToStage(targetModule = '', category = '') {
  const text = `${targetModule} ${category}`.toLowerCase();
  if (/导演|镜头|分镜|运镜|剪辑|节奏|收尾/.test(text)) return 'director';
  if (/编剧|选题|叙事|喜剧|剧情|脚本/.test(text)) return 'script';
  if (/音频|声音|配音|拟音|后期|bgm/.test(text)) return 'audio';
  if (/评审|质量|防同质化|门禁|review/.test(text)) return 'review';
  if (/美术|色彩|角色|资产|特效|动画|动作|渲染|godot/.test(text)) return 'visual';
  return 'director';
}

export function normalizeCandidate(raw, index) {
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

export function parseNegativeLines(mdText) {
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

function isGenericProfileHeader(rawHeading) {
  const cleaned = cleanText(rawHeading, 160).replace(/^\d+\s+/, '').trim();
  if (!cleaned) return true;
  if (GENERIC_PROFILE_HEADER_RE.test(cleaned)) return true;
  if (/^video\s*profile$/i.test(cleaned)) return true;
  return false;
}

export function extractTitleFromMarkdown(mdText) {
  if (!mdText) return '';
  const regex = /^#\s+(.+)$/gm;
  let match;
  while ((match = regex.exec(String(mdText))) !== null) {
    const candidate = cleanText(match[1].replace(/^\d+\s+/, ''), 140);
    if (candidate && !isGenericProfileHeader(candidate)) {
      return candidate;
    }
  }
  return '';
}

function cleanMdInline(text) {
  return String(text ?? '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/^\s*[-*>]\s*/, '')
    .trim();
}

function extractProfileMetadata(mdText) {
  const result = {
    observedTitle: '',
    positiveHints: [],
    observationNotes: [],
    fallbackSpecs: {},
  };
  if (!mdText) return result;
  const text = String(mdText);

  const resMatch = /(\d{3,4})\s*[×x]\s*(\d{3,4})/i.exec(text);
  if (resMatch) result.fallbackSpecs.resolution = `${resMatch[1]}x${resMatch[2]}`;

  const fpsMatch = /(\d+(?:\.\d+)?)\s*fps/i.exec(text);
  if (fpsMatch) result.fallbackSpecs.fps = Number(fpsMatch[1]);

  const frameMatch = /共\s*([\d,]+)\s*帧|总帧数\s*`?([\d,]+)`?\s*帧|([\d,]+)\s*帧/.exec(text);
  if (frameMatch) {
    const rawFrames = (frameMatch[1] ?? frameMatch[2] ?? frameMatch[3]).replace(/,/g, '');
    if (Number.isFinite(Number(rawFrames))) result.fallbackSpecs.totalFrames = Number(rawFrames);
  }

  const durMatch = /总时长\s*[：:]*\s*\*{0,2}`?(\d+(?:\.\d+)?)\s*秒|视频时长\s*[：:]*\s*\*{0,2}`?(\d+(?:\.\d+)?)\s*秒/.exec(text);
  if (durMatch) {
    const rawDur = durMatch[1] ?? durMatch[2];
    if (Number.isFinite(Number(rawDur))) result.fallbackSpecs.durationSec = Number(rawDur);
  }

  for (const line of text.split(/\r?\n/).slice(0, 60)) {
    const cleaned = cleanMdInline(line);
    if (!cleaned) continue;

    // 表格行：| 字段 | 值 | ... |
    if (cleaned.startsWith('|')) {
      const cells = cleaned.split('|').map(c => cleanMdInline(c)).filter(Boolean);
      if (cells.length >= 2 && !/^:?-+:?$/.test(cells[0])) {
        const key = cells[0];
        const val = cells[1];
        if (/^(?:片名与落款|片名|作品名称|单期标题|作品标题)$/.test(key) && val && !result.observedTitle) {
          result.observedTitle = cleanText(val.split('/')[0], 120);
        }
        if (/^(?:作品类型|内容类型|表现形式|声音形态|音频构成)$/.test(key) && val) {
          result.positiveHints.push(val);
          result.observationNotes.push(`${key}：${cleanText(val, 180)}`);
        }
      }
      continue;
    }

    // 列表/引用键值行：Key：Value
    const kv = /^([^：:]{2,18})[：:]\s*(.+)$/.exec(cleaned);
    if (!kv) continue;
    const key = kv[1].trim();
    const val = kv[2].trim();
    if (!val) continue;

    if (/^(?:单期标题|歌曲标题|作品系列与期数)$/.test(key)) {
      if (!result.observedTitle) result.observedTitle = cleanText(val, 120);
      result.positiveHints.push(val);
    } else if (/^(?:内容类型|作品类型|表现形式|内容归属|声音形态|音频构成|核心受众)$/.test(key)) {
      result.positiveHints.push(val);
      result.observationNotes.push(`${key}：${cleanText(val, 180)}`);
    }
  }

  return result;
}

function extractTitleFromManifestEntity(entity) {
  if (!entity) return { title: '', alias: '' };
  if (typeof entity === 'string') {
    const text = cleanText(entity, 120);
    return { title: GENERIC_FILENAME_ALIAS_RE.test(text) ? '' : text, alias: text };
  }
  if (typeof entity !== 'object') return { title: '', alias: '' };

  const series = cleanText(entity.identified_series, 80);
  const episode = cleanText(entity.episode, 40);
  const titleField = cleanText(
    entity.on_screen_title
      ?? entity.observed_title
      ?? entity.topic_observed
      ?? entity.title,
    120,
  );
  const composedSeries = series
    ? `${series}${episode ? ` ${episode}` : ''}${titleField ? ` · ${titleField}` : ''}`
    : titleField;

  const fallbackAlias = cleanText(
    entity.video_alias
      ?? entity.display_name
      ?? entity.logical_name
      ?? entity.uploaded_name
      ?? entity.user_filename
      ?? entity.user_reference_name
      ?? entity.filename
      ?? entity.local_filename
      ?? entity.disk_filename,
    120,
  );
  return {
    title: cleanText(composedSeries, 120),
    alias: cleanText(composedSeries || fallbackAlias, 120),
  };
}

function normalizeMeasuredSpecs(manifest, profileMeta) {
  const candidates = [
    manifest?.analysis_source?.measured_specs,
    manifest?.measured_technical_specs,
    manifest?.video_technical_facts,
    manifest?.source_video?.observed_technical_specs,
    manifest?.source_video && typeof manifest.source_video === 'object' ? manifest.source_video : null,
    manifest?.video_identifier && typeof manifest.video_identifier === 'object' ? manifest.video_identifier : null,
  ].filter(Boolean);

  const merged = {};
  for (const src of candidates) {
    if (typeof src !== 'object') continue;
    if (merged.resolution == null && (src.resolution ?? src.measured_resolution)) {
      merged.resolution = src.resolution ?? src.measured_resolution;
    }
    if (merged.fps == null && (src.fps ?? src.measured_fps) !== undefined) {
      merged.fps = src.fps ?? src.measured_fps;
    }
    if (merged.totalFrames == null && (src.totalFrames ?? src.total_frames ?? src.frame_count) !== undefined) {
      merged.totalFrames = src.totalFrames ?? src.total_frames ?? src.frame_count;
    }
    if (merged.durationSec == null && (src.durationSec ?? src.duration_sec ?? src.duration_seconds) !== undefined) {
      merged.durationSec = src.durationSec ?? src.duration_sec ?? src.duration_seconds;
    }
    if (merged.active_pixel_viewport == null && src.active_pixel_viewport) {
      merged.active_pixel_viewport = src.active_pixel_viewport;
    }
    if (merged.aspect_ratio == null && src.aspect_ratio) {
      merged.aspect_ratio = src.aspect_ratio;
    }
    if (merged.visual_medium == null && (src.visual_medium ?? src.native_art_medium ?? src.medium_classification)) {
      merged.visual_medium = src.visual_medium ?? src.native_art_medium ?? src.medium_classification;
    }
    if (merged.shot_count == null && (src.shot_count ?? src.detected_shots) !== undefined) {
      merged.shot_count = src.shot_count ?? src.detected_shots;
    }
  }

  const fb = profileMeta?.fallbackSpecs ?? {};
  if (merged.resolution == null && fb.resolution) merged.resolution = fb.resolution;
  if (merged.fps == null && fb.fps !== undefined) merged.fps = fb.fps;
  if (merged.totalFrames == null && fb.totalFrames !== undefined) merged.totalFrames = fb.totalFrames;
  if (merged.durationSec == null && fb.durationSec !== undefined) merged.durationSec = fb.durationSec;

  const resolution = merged.resolution
    ? cleanText(merged.resolution, 60).replace(/\s*[×x]\s*/gi, 'x')
    : null;
  const fps = nullableFiniteNumber(merged.fps);
  const totalFrames = nullableFiniteNumber(merged.totalFrames);
  const durationSec = nullableFiniteNumber(merged.durationSec);

  if (!resolution && fps === null && totalFrames === null && durationSec === null && !merged.active_pixel_viewport) {
    return null;
  }

  return {
    resolution,
    fps,
    totalFrames,
    durationSec,
    // 兼容历史 snake_case 访问字段
    total_frames: totalFrames,
    duration_sec: durationSec,
    ...(merged.active_pixel_viewport ? { active_pixel_viewport: cleanText(merged.active_pixel_viewport, 120) } : {}),
    ...(merged.aspect_ratio ? { aspect_ratio: cleanText(merged.aspect_ratio, 40) } : {}),
    ...(merged.visual_medium ? { visual_medium: cleanText(merged.visual_medium, 240) } : {}),
    ...(merged.shot_count !== undefined && merged.shot_count !== null ? { shot_count: nullableFiniteNumber(merged.shot_count) } : {}),
  };
}

function stringifyDimValue(val) {
  if (val === undefined || val === null) return '';
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val)) {
    return val.map(x => (typeof x === 'string' ? x.trim() : JSON.stringify(x))).filter(Boolean).join('；');
  }
  if (typeof val === 'object') {
    const direct = val.summary ?? val.description ?? val.observation ?? val.inference ?? val.value;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    return JSON.stringify(val);
  }
  return String(val);
}

export function normalizeFingerprintDimensions(fingerprint) {
  const rawFpDims = fingerprint?.creative_fingerprint_14_dimensions
    ?? fingerprint?.creative_fingerprint
    ?? null;
  if (!rawFpDims || typeof rawFpDims !== 'object' || Array.isArray(rawFpDims)) {
    return null;
  }
  const normalized = {};
  for (const [rawKey, rawVal] of Object.entries(rawFpDims)) {
    const text = stringifyDimValue(rawVal);
    if (!text) continue;
    const stripped = String(rawKey).replace(/^\d+_/, '').trim().toLowerCase();
    const canonical = FP_KEY_ALIASES[stripped] ?? stripped;
    if (!normalized[canonical]) normalized[canonical] = text;
    if (stripped === 'opening_hook' && !normalized.opening_hook) normalized.opening_hook = text;
    if (stripped === 'first_frame_hook' && !normalized.opening_hook) normalized.opening_hook = text;
    if (!normalized[stripped]) normalized[stripped] = text;
  }
  return Object.keys(normalized).length ? normalized : null;
}

export function extractSafeReuse(fingerprint) {
  if (!fingerprint || typeof fingerprint !== 'object') return [];
  const items = [];
  const seen = new Set();
  const pushVal = (val) => {
    const text = cleanText(typeof val === 'string' ? val : JSON.stringify(val), 400);
    if (!text || seen.has(text)) return;
    seen.add(text);
    items.push(text);
  };

  for (const containerKey of HOMOG_CONTAINER_KEYS) {
    const block = fingerprint[containerKey];
    if (!block || typeof block !== 'object') continue;
    for (const fieldKey of SAFE_REUSE_FIELD_KEYS) {
      const raw = block[fieldKey];
      if (Array.isArray(raw)) {
        for (const entry of raw) pushVal(entry);
      } else if (typeof raw === 'string' && raw.trim()) {
        pushVal(raw);
      }
    }
  }
  return items;
}

function scrubNegationClauses(text) {
  return String(text ?? '')
    .replace(/(?:非|不是|不走|切勿|避免|区别于|拒绝|严禁|忌|不要|无)[^，。；;\n]{0,18}(?:喜剧|搞笑|幽默|吐槽|像素|科普|剧情)/g, ' ');
}

export function inferArchiveCategory({ observedTitle = '', fpDims = null, profilePositiveHints = '', candidates = [] } = {}) {
  const topicText = scrubNegationClauses([
    observedTitle,
    fpDims?.topic_angle,
    fpDims?.core_emotion,
    profilePositiveHints,
  ].filter(Boolean).join(' ')).toLowerCase();

  const fullPositive = scrubNegationClauses([
    topicText,
    fpDims?.narrative_structure,
    fpDims?.art_style,
    fpDims?.audio_strategy,
    ...(candidates ?? []).map(c => c?.category ?? ''),
  ].filter(Boolean).join(' ')).toLowerCase();

  const scores = {
    comedy_sketch: 0,
    knowledge_explainer: 0,
    story_drama: 0,
    audio_rhythm: 0,
    pixel_craft: 0,
    cinematography: 0,
  };

  const addMatches = (cat, text, re, weight) => {
    const matches = text.match(re);
    if (matches) scores[cat] += matches.length * weight;
  };

  addMatches('comedy_sketch', topicText, /喜剧|搞笑|吐槽|幽默|包袱|荒诞|爆笑|戏谑|恶搞/g, 5);
  addMatches('comedy_sketch', fullPositive, /喜剧|搞笑|吐槽|幽默|包袱/g, 1.5);

  addMatches('knowledge_explainer', topicText, /科普|知识|教学|讲解|理财|拆书|通识|百科|经济学|商业书籍|创业史/g, 5);
  addMatches('knowledge_explainer', fullPositive, /科普|知识|教学|讲解|信息卡/g, 1.5);

  addMatches('story_drama', topicText, /剧情|故事|情感|悬疑|抒情|治愈|依恋|分手|失恋|恋爱|情侣|孤寂|救赎|成长|歌词|mv|微动画|微电影|思念|重逢/g, 4);
  addMatches('story_drama', fullPositive, /剧情|故事|情感|悬疑|抒情|治愈|依恋|分手|歌词/g, 1.5);

  addMatches('audio_rhythm', topicText, /拟音|节拍|器乐|纯音乐|混音|mashup|节奏驱动|bgm-driven/g, 4);
  addMatches('pixel_craft', topicText, /像素工艺|色板|立体书|微缩|描边|mixels|定格/g, 3.5);
  addMatches('cinematography', fullPositive, /运镜|分镜|长镜头|转场|奇观|空间调度/g, 2);

  let bestCat = 'cinematography';
  let bestScore = 0;
  for (const [cat, score] of Object.entries(scores)) {
    if (score > bestScore) {
      bestScore = score;
      bestCat = cat;
    }
  }
  return bestScore > 0 ? bestCat : 'cinematography';
}

export function inferPackGenre({
  requestedGenre = '',
  archiveCategory = 'general',
  fpDims = null,
  observedTitle = '',
  profilePositiveHints = '',
} = {}) {
  const explicit = cleanText(requestedGenre, 60);
  if (explicit) return explicit;

  const context = `${observedTitle ?? ''} ${profilePositiveHints ?? ''} ${fpDims?.topic_angle ?? ''} ${fpDims?.audio_strategy ?? ''}`;
  switch (archiveCategory) {
    case 'knowledge_explainer':
      return '科普知识动画';
    case 'comedy_sketch':
      return '喜剧吐槽短剧';
    case 'story_drama':
      return /mv|歌词|音乐|演唱/i.test(context) ? '抒情音乐动画' : '情感剧情短片';
    case 'pixel_craft':
      return '像素艺术短片';
    case 'cinematography':
      return '视听分镜短片';
    case 'audio_rhythm':
      return '节奏拟音短片';
    default:
      return '通用';
  }
}

/**
 * 解析 Gemini 拆解包文件列表（不执行任何数据库或磁盘写入），供导入与重洗共用。
 */
export function parsePackFiles(extractedFiles, {
  sourceFilename = '',
  title = '',
  archiveCategory = 'auto',
  genre = '',
} = {}) {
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

  const profileMeta = extractProfileMetadata(profileFile?.text ?? '');
  const fromAnalysis = extractTitleFromManifestEntity(manifest?.analysis_source);
  const fromVideoId = extractTitleFromManifestEntity(manifest?.video_identifier);
  const fromSourceVideo = extractTitleFromManifestEntity(manifest?.source_video);
  const rawTaskName = cleanText(manifest?.task_name, 120);
  const nonGenericTaskName = rawTaskName && !GENERIC_TASK_NAME_RE.test(rawTaskName) ? rawTaskName : '';

  const observedTitle = cleanText(
    fromAnalysis.title
      || fromVideoId.title
      || fromSourceVideo.title
      || profileMeta.observedTitle
      || nonGenericTaskName,
    120,
  );
  const videoAlias = cleanText(
    observedTitle
      || (fromAnalysis.alias && !GENERIC_FILENAME_ALIAS_RE.test(fromAnalysis.alias) ? fromAnalysis.alias : '')
      || (fromVideoId.alias && !GENERIC_FILENAME_ALIAS_RE.test(fromVideoId.alias) ? fromVideoId.alias : '')
      || (fromSourceVideo.alias && !GENERIC_FILENAME_ALIAS_RE.test(fromSourceVideo.alias) ? fromSourceVideo.alias : '')
      || fromAnalysis.alias
      || fromVideoId.alias
      || fromSourceVideo.alias
      || nonGenericTaskName,
    120,
  );

  const measuredSpecs = normalizeMeasuredSpecs(manifest, profileMeta);
  const fpDims = normalizeFingerprintDimensions(fingerprint);
  const safeReuse = extractSafeReuse(fingerprint);
  const negativeItems = parseNegativeLines(negativeFile?.text ?? '');

  const observations = [];
  if (measuredSpecs) {
    const specParts = [
      measuredSpecs.resolution || null,
      measuredSpecs.fps !== null ? `${measuredSpecs.fps}fps` : null,
      measuredSpecs.durationSec !== null
        ? `时长 ${measuredSpecs.durationSec}s${measuredSpecs.totalFrames !== null ? `（${measuredSpecs.totalFrames} 帧）` : ''}`
        : (measuredSpecs.totalFrames !== null ? `${measuredSpecs.totalFrames} 帧` : null),
      measuredSpecs.aspect_ratio && !measuredSpecs.resolution ? measuredSpecs.aspect_ratio : null,
    ].filter(Boolean);
    if (specParts.length) {
      observations.push(`实测规格：${specParts.join(' · ')}`);
    }
    if (measuredSpecs.active_pixel_viewport) {
      observations.push(`有效像素视口：${measuredSpecs.active_pixel_viewport}`);
    }
  }
  if (fpDims?.first_frame_hook) observations.push(`开场钩子：${fpDims.first_frame_hook}`);
  if (fpDims?.narrative_structure) observations.push(`叙事结构：${fpDims.narrative_structure}`);
  if (fpDims?.camera_language) observations.push(`镜头语言：${fpDims.camera_language}`);
  if (fpDims?.audio_strategy) observations.push(`声音策略：${fpDims.audio_strategy}`);
  if (!observations.length && profileMeta.observationNotes.length) {
    observations.push(...profileMeta.observationNotes.slice(0, 4));
  } else if (profileMeta.observationNotes.length && observations.length < 2) {
    observations.push(...profileMeta.observationNotes.slice(0, 2));
  }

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

  const titlePrefix = observedTitle || (videoAlias && !GENERIC_FILENAME_ALIAS_RE.test(videoAlias) ? videoAlias : '');
  const topicSnippet = fpDims?.topic_angle ? cleanText(fpDims.topic_angle, 80) : '';
  const composedAutoTitle = titlePrefix && topicSnippet
    ? (titlePrefix.includes(topicSnippet) || topicSnippet.includes(titlePrefix)
      ? (titlePrefix.length >= topicSnippet.length ? titlePrefix : topicSnippet)
      : `${titlePrefix} · ${topicSnippet}`)
    : (titlePrefix || topicSnippet);

  const markdownTitle = extractTitleFromMarkdown(profileFile?.text ?? '');
  const cleanFileBase = sourceFilename ? sourceFilename.replace(/\.(zip|md|json)$/i, '') : '';
  const inferredTitle = cleanText(title, 160)
    || cleanText(composedAutoTitle, 160)
    || markdownTitle
    || cleanFileBase
    || 'Gemini 视频拆解归档';

  const profilePositiveHints = profileMeta.positiveHints.join(' ');
  const requestedCat = cleanText(archiveCategory, 60);
  const resolvedCategory = requestedCat && requestedCat !== 'auto' && ARCHIVE_CATEGORIES.some(c => c.id === requestedCat)
    ? requestedCat
    : inferArchiveCategory({
        observedTitle,
        fpDims,
        profilePositiveHints,
        candidates,
      });

  const resolvedGenre = inferPackGenre({
    requestedGenre: genre,
    archiveCategory: resolvedCategory,
    fpDims,
    observedTitle,
    profilePositiveHints,
  });

  const confidence = manifest?.confidence_assessment?.overall_confidence
    ?? manifest?.overall_confidence
    ?? manifest?.confidence_summary?.overall
    ?? null;

  const durationSec = measuredSpecs?.durationSec ?? null;
  const timeRange = durationSec
    ? `00:00 - ${Math.floor(durationSec / 60)}:${String(Math.round(durationSec % 60)).padStart(2, '0')}`
    : null;

  const packFiles = extractedFiles
    .map(f => {
      const ext = extname(f.filename).toLowerCase();
      return {
        filename: f.filename,
        dimension: classifyDimension(f.filename),
        format: ext === '.json' ? 'json' : (ext === '.md' ? 'markdown' : 'text'),
        sizeBytes: f.sizeBytes ?? Buffer.byteLength(f.text ?? '', 'utf8'),
        description: manifestFileDesc.get(f.filename.toLowerCase()) ?? '',
      };
    })
    .sort((a, b) => a.filename.localeCompare(b.filename));

  return {
    title: inferredTitle,
    genre: resolvedGenre,
    archiveCategory: resolvedCategory,
    timeRange,
    observations,
    inferences,
    transferableMethods,
    sourceSpecifics,
    rawNotes: cleanText(profileFile?.text?.slice(0, 6000) ?? extractedFiles[0]?.text?.slice(0, 6000), 12000) || null,
    videoAlias: videoAlias || null,
    measuredSpecs,
    confidence,
    fpDims,
    safeReuse,
    negativeItems,
    packFiles,
    candidates,
  };
}
