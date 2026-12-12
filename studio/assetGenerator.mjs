import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fail } from './db.mjs';
import { resolveAgentConfig } from './models.mjs';
import { chat } from './pipeline.mjs';
import {
  assetCatalog,
  registerCustomAsset,
  sha256,
  validateAssetDescriptor,
} from './resourceMeta.mjs';

const VALID_KINDS = ['character', 'scene', 'prop'];
const VALID_SOURCES = ['template', 'build_script', 'source_image'];
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const GEN_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const PROP_TYPES = new Set(['potion', 'crate', 'coin', 'chest', 'key', 'sword']);
const SCENE_THEMES = new Set(['meadow', 'desert', 'night']);
const EXPORT_FORMATS = new Set(['png', 'png_scaled', 'gif', 'sheet', 'project', 'silhouette', 'swatch', 'preview']);

const DEFAULT_HOST_ASSET_SERVICE_ROOT = 'C:/Users/10839/Doubao/chats/2026-12-07/new-chat-2/asset-service/assets';
const DEFAULT_HOST_EXCHANGE_ROOT = 'E:/AnimationLab/exchange';

const STRUCTURAL_SPEAKERS = new Set([
  '镜头', '场景', '画面', '动作', '分镜', '机位', '转场', '音效', '配乐',
  '时间', '地点', '备注', '提示', '说明', '旁白', '字幕', '标题', '简介',
  '人物', '角色', '道具', 'shot', 'scene', 'note', 'narrator', 'sfx', 'bgm',
]);

const STOP_SUBJECTS = new Set([
  '他', '她', '它', '他们', '她们', '它们', '大家', '有人', '众人', '自己',
  '这里', '那里', '这时', '此时', '突然', '然后', '于是', '只见', '接着',
  '镜头', '画面', '场景', '背景', '太阳', '月亮', '风', '雨', '时间',
  '主角', '反派', '路人', '声音', '光线',
]);

const STOP_PROPS = new Set([
  '话', '气', '声', '声音', '眼', '眼睛', '心', '笑', '头', '手', '脚',
  '眉', '嘴', '步', '脚步', '身', '身体', '门外', '屋里', '地方', '方向',
  '事情', '东西', '问题', '时间', '机会', '动作', '表情',
]);

const COMMON_PROP_NOUNS = [
  '灯笼', '信封', '信件', '钥匙', '宝箱', '药水', '宝剑', '按钮', '茶壶',
  '咖啡杯', '书本', '怀表', '地图', '火把', '雨伞', '手机', '笔记本', '吉他',
  '木箱', '金币', '面包', '相机', '望远镜', '魔杖', '盾牌', '书包', '台灯',
  '蜡烛', '耳机', '麦克风', '包裹', '快递盒', '令牌', '折扇', '酒杯', '罗盘',
];

const SLUG_HINT_DICT = new Map([
  ['邮差', 'postman'],
  ['守卫', 'guard'],
  ['骑士', 'knight'],
  ['侦探', 'detective'],
  ['猫', 'cat'],
  ['小猫', 'kitten'],
  ['店主', 'shopkeeper'],
  ['老板', 'boss'],
  ['医生', 'doctor'],
  ['老师', 'teacher'],
  ['学生', 'student'],
  ['工程师', 'engineer'],
  ['程序员', 'coder'],
  ['街道', 'street'],
  ['小巷', 'alley'],
  ['夜巷', 'night_alley'],
  ['院落', 'courtyard'],
  ['咖啡馆', 'cafe'],
  ['茶馆', 'teahouse'],
  ['森林', 'forest'],
  ['竹林', 'bamboo_forest'],
  ['实验室', 'lab'],
  ['图书馆', 'library'],
  ['教室', 'classroom'],
  ['办公室', 'office'],
  ['客厅', 'living_room'],
  ['厨房', 'kitchen'],
  ['灯笼', 'lantern'],
  ['钥匙', 'key'],
  ['宝箱', 'chest'],
  ['药水', 'potion'],
  ['宝剑', 'sword'],
  ['木箱', 'crate'],
  ['金币', 'coin'],
  ['茶壶', 'teapot'],
  ['信封', 'envelope'],
  ['信件', 'letter'],
  ['按钮', 'button'],
  ['怀表', 'pocket_watch'],
  ['地图', 'map'],
  ['火把', 'torch'],
]);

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

export function validateGenId(genId) {
  const clean = String(genId ?? '').trim();
  if (!GEN_ID_RE.test(clean)) {
    throw coded(400, 'INVALID_GENERATED_ID', '生成记录 ID 格式无效（仅允许 1-64 位字母、数字、下划线或短横线）');
  }
  return clean;
}

/**
 * 确定性全小写 slug 规范化（与 resourceMeta.mjs slugifyName 对齐，满足 ^[a-z0-9][a-z0-9_-]{0,63}$）。
 */
export function normalizeAssetSlug(name, kind = 'character', explicitSlug = null) {
  const candidateRaw = explicitSlug !== null && explicitSlug !== undefined && String(explicitSlug).trim()
    ? String(explicitSlug).trim()
    : String(name ?? '').trim();

  const ascii = candidateRaw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 48);
  if (ascii && SLUG_RE.test(ascii)) {
    return ascii;
  }

  if (!explicitSlug) {
    const cleanName = String(name ?? '').trim();
    if (SLUG_HINT_DICT.has(cleanName)) {
      return SLUG_HINT_DICT.get(cleanName);
    }
  }

  const shortHash = createHash('sha256')
    .update(`${kind}:${String(name ?? '').trim()}`)
    .digest('hex')
    .slice(0, 8);
  return `custom_${shortHash}`;
}

export function resolveAssetServiceUrl(explicitUrl = null) {
  const raw = explicitUrl ?? process.env.STUDIO_ASSET ?? 'http://127.0.0.1:8101';
  const url = String(raw || 'http://127.0.0.1:8101').trim().replace(/\/+$/, '');
  return url || 'http://127.0.0.1:8101';
}

export function resolveAssetServiceRoot(explicitRoot = null) {
  const candidates = [
    explicitRoot,
    process.env.STUDIO_ASSET_SERVICE_ROOT,
    process.env.ASSET_SERVICE_ASSETS_DIR,
    DEFAULT_HOST_ASSET_SERVICE_ROOT,
  ]
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);

  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  throw coded(
    503,
    'ASSET_SERVICE_ROOT_UNCONFIGURED',
    '未配置或无法访问 STUDIO_ASSET_SERVICE_ROOT（请确认 compose 挂载 /asset-service-assets 或设置环境变量 STUDIO_ASSET_SERVICE_ROOT）',
    { probedPaths: candidates },
  );
}

export function resolveExchangeRoot(explicitRoot = null) {
  const candidates = [
    explicitRoot,
    process.env.STUDIO_EXCHANGE_ROOT,
    process.env.EXCHANGE_DIR,
    DEFAULT_HOST_EXCHANGE_ROOT,
  ]
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);

  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  return candidates[0] ?? DEFAULT_HOST_EXCHANGE_ROOT;
}

function safeResolveUnder(rootDir, relPath) {
  const cleanRel = String(relPath ?? '').replaceAll('\\', '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('\0')) {
    throw coded(400, 'UNSAFE_PATH', '资产相对路径无效');
  }
  const rootResolved = resolve(rootDir);
  const full = resolve(rootResolved, cleanRel);
  if (full !== rootResolved && !full.startsWith(rootResolved + sep)) {
    throw coded(400, 'UNSAFE_PATH', `路径越界：${cleanRel}`);
  }
  return full;
}

function parsePngDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width > 0 && height > 0) return [width, height];
  return null;
}

function stripCodeFences(text) {
  const raw = String(text ?? '').trim();
  const match = /```(?:python|py)?\s*([\s\S]*?)```/i.exec(raw);
  return match ? match[1].trim() : raw;
}

// ---------------------------------------------------------------------------
// Story / Script Gap Analysis
// ---------------------------------------------------------------------------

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

function matchedTermsForHaystack(asset, haystack) {
  const terms = [];
  let score = 0;
  for (const token of assetKeywords(asset)) {
    if (haystack.includes(token)) {
      terms.push(token);
      score += token.length;
    }
  }
  return { score, matchedTerms: terms };
}

function matchEntityToAsset(entityName, entitySlug, assetsOfKind) {
  const needle = entityName.toLowerCase();
  const slugNeedle = entitySlug.toLowerCase();
  let best = null;

  for (const asset of assetsOfKind) {
    const assetSlug = String(asset.id ?? '').split('/')[1]?.split('@')[0]?.toLowerCase() ?? '';
    const tokens = assetKeywords(asset);
    const matchedTerms = [];
    let score = 0;

    if (assetSlug && (assetSlug === slugNeedle || assetSlug === needle)) {
      score += 100;
      matchedTerms.push(assetSlug);
    }
    for (const token of tokens) {
      if (token === needle) {
        score += 50 + token.length;
        matchedTerms.push(token);
      } else if (needle.length >= 2 && (token.includes(needle) || needle.includes(token))) {
        score += Math.min(token.length, needle.length) * 2;
        matchedTerms.push(token);
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = {
        asset,
        score,
        matchedTerms: [...new Set(matchedTerms)],
      };
    }
  }
  return best;
}

function cleanExtractedEntity(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^[「『"“'【\[]+|[」』"”'】\]]+$/g, '')
    .replace(/[，。！？、；：.!?,;:]+$/g, '')
    .trim();
}

function extractEntitiesFromStory(text) {
  const characters = new Map();
  const scenes = new Map();
  const props = new Map();

  const addEntity = (map, rawName, reason, explicitSlug = null) => {
    const name = cleanExtractedEntity(rawName);
    if (!name || name.length > 36) return;
    const key = name.toLowerCase();
    if (!map.has(key)) {
      map.set(key, { name, reason, explicitSlug });
    }
  };

  // 1. Explicit asset references like character/hero, scene/alley, prop/lantern
  const refRe = /\b(character|scene|prop)\/([a-z0-9][a-z0-9_-]{0,63})(?:@\d+)?/gi;
  let refMatch;
  while ((refMatch = refRe.exec(text)) !== null) {
    const kind = refMatch[1].toLowerCase();
    const slug = refMatch[2].toLowerCase();
    const target = kind === 'character' ? characters : kind === 'scene' ? scenes : props;
    addEntity(target, slug, `剧本显式引用 ${kind}/${slug}`, slug);
  }

  // 2. Line-by-line structured extraction
  const lines = text.split(/\r?\n/);
  const sceneLineRe = /^(?:场景|地点|外景|内景|scene)[一二三四五六七八九十百\d]*\s*[:：]\s*(.+)$/i;
  const charLineRe = /^(?:角色|人物|主角|配角)[一二三四五六七八九十百\d]*\s*[:：]\s*(.+)$/i;
  const propLineRe = /^(?:道具|物品)[一二三四五六七八九十百\d]*\s*[:：]\s*(.+)$/i;
  const speakerLineRe = /^([^\s:：()（）\[\]【】]{1,20})\s*[:：]\s*(.+)$/;
  const structuralPrefixRe = /^(?:镜头|场景|画面|动作|分镜|机位|转场|音效|配乐|时间|地点|备注|提示|说明|旁白|字幕|标题|简介|shot|scene|note)\s*[一二三四五六七八九十百\d]*$/i;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const sceneLine = sceneLineRe.exec(line);
    if (sceneLine) {
      const val = sceneLine[1].split(/[，。；]/)[0].trim();
      if (val && val.length >= 2) addEntity(scenes, val, '剧本场景标注');
      continue;
    }

    const charLine = charLineRe.exec(line);
    if (charLine) {
      for (const part of charLine[1].split(/[、,，/和]+/)) {
        const cleaned = cleanExtractedEntity(part);
        if (cleaned && !STOP_SUBJECTS.has(cleaned)) addEntity(characters, cleaned, '剧本角色声明');
      }
      continue;
    }

    const propLine = propLineRe.exec(line);
    if (propLine) {
      for (const part of propLine[1].split(/[、,，/和]+/)) {
        const cleaned = cleanExtractedEntity(part);
        if (cleaned && !STOP_PROPS.has(cleaned)) addEntity(props, cleaned, '剧本道具声明');
      }
      continue;
    }

    const speaker = speakerLineRe.exec(line);
    if (speaker) {
      const spName = cleanExtractedEntity(speaker[1]);
      if (
        spName
        && spName.length >= 1
        && !STRUCTURAL_SPEAKERS.has(spName.toLowerCase())
        && !structuralPrefixRe.test(spName)
      ) {
        addEntity(characters, spName, '台词说话人');
      }
    }
  }

  // 3. Narrative prose extraction for characters
  const namedCharRe = /(?:主角|角色)(?:是|叫|名为)?[：:「“]?([\u4e00-\u9fa5A-Za-z0-9_-]{2,12})/g;
  let m;
  while ((m = namedCharRe.exec(text)) !== null) {
    const cand = cleanExtractedEntity(m[1]);
    if (cand && !STOP_SUBJECTS.has(cand)) addEntity(characters, cand, '故事角色提及');
  }

  const actionSubjectRe = /(?:^|[，。；！？\n]\s*)([\u4e00-\u9fa5A-Za-z0-9_]{2,10}?)(?:走进|走来|跑进|来到|站在|坐在|举起|拿起|递出|按下|打开|推开|看着|盯着|背着|戴着|拿着|捧着)/g;
  while ((m = actionSubjectRe.exec(text)) !== null) {
    const cand = cleanExtractedEntity(m[1]);
    if (
      cand
      && cand.length >= 2
      && !STOP_SUBJECTS.has(cand)
      && !STRUCTURAL_SPEAKERS.has(cand.toLowerCase())
      && !/^(?:在|从|把|被|给|向|朝|和|与|或|但|因|若)/.test(cand)
    ) {
      addEntity(characters, cand, '动作主语');
    }
  }

  // 4. Narrative prose extraction for scenes
  const locRe = /(?:在|来到|进入|走进|身处|背景是|位于)\s*(?:一座|一间|一条|一片|热闹的|阴暗的|古老的|深夜的|白天的|下雨的)?([\u4e00-\u9fa5A-Za-z0-9_-]{2,16}?(?:街道|小巷|胡同|广场|咖啡馆|茶馆|书店|教室|办公室|实验室|医院|车站|地铁站|机场|森林|树林|山洞|庭院|院落|客厅|卧室|厨房|走廊|天台|酒吧|餐厅|集市|村庄|城堡|神庙|宫殿|海边|沙滩|港口|夜市|古镇|图书馆|仓库|工厂|沙漠|雪山|竹林|公园|花店|面包店|房间|大厅|屋顶))/g;
  while ((m = locRe.exec(text)) !== null) {
    const cand = cleanExtractedEntity(m[1]);
    if (cand && cand.length >= 2) addEntity(scenes, cand, '故事地点描述');
  }

  // 5. Narrative prose extraction for props
  const propVerbRe = /(?:递出|拿出|掏出|按下|打开|拿起|举起|放下|放入|戴上|摘下|握住|挥舞|点燃|捧着|背着|提着|端起|拧开)(?:了|着|起)?(?:一只|一把|一盏|一封|一张|一个|一块|一本|一瓶|一盒|一台|一部|那只|那把|那盏|这封)?([\u4e00-\u9fa5A-Za-z0-9_-]{2,10})/g;
  while ((m = propVerbRe.exec(text)) !== null) {
    const cand = cleanExtractedEntity(m[1]);
    if (cand && !STOP_PROPS.has(cand) && !/^[着了过把被给向]/.test(cand)) {
      addEntity(props, cand, '动作交互道具');
    }
  }

  for (const noun of COMMON_PROP_NOUNS) {
    if (text.includes(noun)) {
      addEntity(props, noun, '剧本关键道具');
    }
  }

  return {
    characters: [...characters.values()],
    scenes: [...scenes.values()],
    props: [...props.values()],
  };
}

function inferPaletteAndTheme(name, storyContext) {
  const combined = `${name} ${storyContext}`;
  if (/夜|暗|黑|月|雨|霓虹|赛博|shadow|night|dark/i.test(combined)) {
    return {
      paletteName: 'pico8',
      paletteDesc: '冷夜深蓝 #1d2b53 + 霓虹亮黄 #ffec27 + 深紫阴影 #1a1c2c',
      sceneTheme: 'night',
      cloth: '#29366f',
      hair: '#5f574f',
      accent: '#ffec27',
    };
  }
  if (/沙漠|黄昏|秋|金|沙|desert|sand|gold/i.test(combined)) {
    return {
      paletteName: 'endesga32',
      paletteDesc: '暖沙金 #ffcd75 + 赭石棕 #b86f50 + 朱红点缀 #e43b44',
      sceneTheme: 'desert',
      cloth: '#d77643',
      hair: '#733e39',
      accent: '#fee761',
    };
  }
  return {
    paletteName: 'sweetie16',
    paletteDesc: '明快像素色板 sweetie16（钴蓝 #3b5dc9 + 暖金 #ffcd75 + 墨线 #1a1c2c）',
    sceneTheme: 'meadow',
    cloth: '#3b5dc9',
    hair: '#b13e53',
    accent: '#ffec27',
  };
}

function inferPropType(name) {
  if (/药水|瓶|液|potion|bottle/i.test(name)) return 'potion';
  if (/钥匙|key/i.test(name)) return 'key';
  if (/宝箱|箱子|chest/i.test(name)) return 'chest';
  if (/金币|硬币|钱|coin/i.test(name)) return 'coin';
  if (/剑|刀|武器|sword/i.test(name)) return 'sword';
  return 'crate';
}

function buildGapSuggestion({ kind, name, slug, storyContext }) {
  const theme = inferPaletteAndTheme(name, storyContext);
  if (kind === 'character') {
    return {
      appearance: `32×32 Q版像素角色「${name}」，带清晰 1px #1a1c2c 外轮廓与 4 帧待机呼吸动画`,
      palette: theme.paletteDesc,
      template: 'character',
      templateParams: {
        size: 32,
        frames: 4,
        cloth: theme.cloth,
        hair: theme.hair,
        accent: theme.accent,
      },
      canvas: { width: 32, height: 32 },
      prompt: `生成 32×32 像素角色「${name}」（asset_id: character/${slug}），具备明确剪影、${theme.paletteDesc} 与 4 帧 idle 动画。`,
    };
  }
  if (kind === 'scene') {
    return {
      appearance: `320×180 Godot 逻辑画布像素场景「${name}」，含远景天空、中景层次与可站立地面线`,
      palette: theme.paletteDesc,
      template: 'scene',
      templateParams: {
        theme: theme.sceneTheme,
        width: 320,
        height: 180,
        trees: 2,
      },
      canvas: { width: 320, height: 180 },
      prompt: `生成 320×180 像素背景场景「${name}」（asset_id: scene/${slug}），无硬黑描边以免与角色抢视觉，地面线约 y=139。`,
    };
  }
  const propType = inferPropType(name);
  return {
    appearance: `16×16 透明背景像素道具「${name}」，带 1px #1a1c2c 外轮廓`,
    palette: theme.paletteDesc,
    template: 'prop',
    templateParams: {
      size: 16,
      type: propType,
      accent: theme.accent,
    },
    canvas: { width: 16, height: 16 },
    prompt: `生成 16×16 像素道具「${name}」（asset_id: prop/${slug}），二值透明背景、无孤立像素。`,
  };
}

/**
 * 分析剧本/故事所需资产缺口：返回可复用资产、缺失资产建议与回退预览。
 */
export async function analyzeStoryAssetGaps({
  runtimeDir,
  overrides = null,
  script = '',
  title = '',
  brief = '',
  include = 'production',
} = {}) {
  const cleanScript = String(script ?? '').trim();
  if (!cleanScript || cleanScript.length > 20000) {
    throw coded(400, 'SCRIPT_REQUIRED', '请填写 1 至 20000 字的剧本或故事内容，再进行资产缺口分析');
  }
  const cleanTitle = cleanText(title, 200);
  const cleanBrief = cleanText(brief, 4000);
  const fullContext = `${cleanTitle}\n${cleanBrief}\n${cleanScript}`;
  const haystack = fullContext.toLowerCase();

  const catalog = await assetCatalog({
    runtimeDir,
    include: include === 'all' ? 'all' : 'production',
    overrides,
  });
  const usable = (Array.isArray(catalog) ? catalog : [])
    .filter(item => item && item.executable !== false && item.production !== false && !item.archived);

  const reusableMap = {
    scene: new Map(),
    character: new Map(),
    prop: new Map(),
  };

  const addReusable = (asset, score, matchedTerms) => {
    const bucket = reusableMap[asset.kind];
    if (!bucket) return;
    const prev = bucket.get(asset.id);
    const mergedTerms = [...new Set([...(prev?.matchedTerms ?? []), ...matchedTerms])];
    if (!prev || score > prev.score) {
      bucket.set(asset.id, {
        id: asset.id,
        name: asset.name || asset.displayName || asset.id,
        kind: asset.kind,
        score,
        matchedTerms: mergedTerms,
        thumbnail: asset.thumbnail ?? null,
        customAsset: Boolean(asset.customAsset),
      });
    } else if (mergedTerms.length > (prev.matchedTerms?.length ?? 0)) {
      prev.matchedTerms = mergedTerms;
    }
  };

  // Direct catalog matching against story haystack
  for (const asset of usable) {
    if (!['scene', 'character', 'prop'].includes(asset.kind)) continue;
    const { score, matchedTerms } = matchedTermsForHaystack(asset, haystack);
    if (score > 0) addReusable(asset, score, matchedTerms);
  }

  const extracted = extractEntitiesFromStory(fullContext);
  const missing = [];
  const missingSeen = new Set();

  for (const [kind, list] of [
    ['character', extracted.characters],
    ['scene', extracted.scenes],
    ['prop', extracted.props],
  ]) {
    const assetsOfKind = usable.filter(a => a.kind === kind);
    for (const entity of list) {
      const slug = normalizeAssetSlug(entity.name, kind, entity.explicitSlug);
      const matched = matchEntityToAsset(entity.name, slug, assetsOfKind);
      if (matched) {
        addReusable(matched.asset, matched.score, matched.matchedTerms);
        continue;
      }
      const gapId = `${kind}/${slug}`;
      if (missingSeen.has(gapId)) continue;
      missingSeen.add(gapId);
      missing.push({
        id: gapId,
        kind,
        name: entity.name,
        slug,
        reason: `${entity.reason}「${entity.name}」，但当前生产资产库无匹配 ${kind} 资产`,
        suggestion: buildGapSuggestion({
          kind,
          name: entity.name,
          slug,
          storyContext: `${cleanTitle} ${cleanBrief}`,
        }),
      });
    }
  }

  const sortReusable = map => [...map.values()].sort((a, b) => b.score - a.score);
  const reusable = {
    scenes: sortReusable(reusableMap.scene),
    characters: sortReusable(reusableMap.character),
    props: sortReusable(reusableMap.prop),
  };

  // Compute non-throwing fallback preview aligned with matchAssetsForStory
  const usableScenes = usable.filter(item => item.kind === 'scene');
  const usableChars = usable.filter(item => item.kind === 'character');
  const usableProps = usable.filter(item => item.kind === 'prop');

  const directSceneHit = reusable.scenes[0]
    ? usableScenes.find(s => s.id === reusable.scenes[0].id)
    : null;
  const fallbackScene = directSceneHit
    ?? usableScenes.find(s => s.id === 'scene/courtyard_day@1')
    ?? usableScenes[0]
    ?? null;
  const sceneFallback = Boolean(!directSceneHit && fallbackScene);

  const directCharHits = reusable.characters
    .slice(0, 4)
    .map(rc => usableChars.find(c => c.id === rc.id))
    .filter(Boolean);
  const fallbackChar = !directCharHits.length
    ? (usableChars.find(c => c.id === 'character/postman_eli@1')
      ?? usableChars.find(c => Array.isArray(c.actions) && c.actions.some(a => a.id === 'walk'))
      ?? usableChars[0]
      ?? null)
    : null;
  const fallbackCharacters = directCharHits.length ? directCharHits : (fallbackChar ? [fallbackChar] : []);
  const characterFallback = Boolean(!directCharHits.length && fallbackChar);

  const matchedProps = reusable.props
    .slice(0, 4)
    .map(rp => usableProps.find(p => p.id === rp.id))
    .filter(Boolean);

  const fallbackUsed = Boolean(sceneFallback || characterFallback);

  const fallbackPreview = {
    fallbackUsed,
    sceneFallback,
    characterFallback,
    scene: fallbackScene ? { id: fallbackScene.id, name: fallbackScene.name, thumbnail: fallbackScene.thumbnail ?? null } : null,
    characters: fallbackCharacters.map(c => ({ id: c.id, name: c.name, thumbnail: c.thumbnail ?? null })),
    props: matchedProps.map(p => ({ id: p.id, name: p.name, thumbnail: p.thumbnail ?? null })),
    note: !usableScenes.length || !usableChars.length
      ? '当前生产资产库缺少可执行场景或角色，直接规划将阻断，建议先生成并审批补齐资产'
      : fallbackUsed
        ? '剧本中存在未匹配资产，若直接导演规划将临时回退到默认资产'
        : '所需资产均已在生产库命中',
  };

  return {
    hasGaps: missing.length > 0,
    reusable,
    missing,
    fallbackPreview,
    summary: {
      reusableCount: reusable.scenes.length + reusable.characters.length + reusable.props.length,
      missingCount: missing.length,
      charactersMissing: missing.filter(m => m.kind === 'character').length,
      scenesMissing: missing.filter(m => m.kind === 'scene').length,
      propsMissing: missing.filter(m => m.kind === 'prop').length,
    },
  };
}

// ---------------------------------------------------------------------------
// asset-service HTTP Helpers & StrictModel Whitelists
// ---------------------------------------------------------------------------

async function fetchJson(fetchFn, url, options = {}) {
  let res;
  try {
    res = await fetchFn(url, options);
  } catch (err) {
    throw coded(
      503,
      'ASSET_SERVICE_UNAVAILABLE',
      `无法连接像素资产服务（${url}）：${String(err?.message ?? err).slice(0, 200)}`,
    );
  }
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 400) };
  }
  return { status: res.status, ok: res.ok, body };
}

function buildMultipartPng(buffer, filename = 'upload.png') {
  const boundary = `----StudioAssetBoundary${randomUUID().replace(/-/g, '')}`;
  const isGif = buffer.subarray(0, 4).toString('ascii') === 'GIF8';
  const safeName = String(filename || (isGif ? 'upload.gif' : 'upload.png'))
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.[^.]+$/, '') + (isGif ? '.gif' : '.png');
  const contentType = isGif ? 'image/gif' : 'image/png';
  const head = Buffer.from(
    `--${boundary}\r\n`
    + `Content-Disposition: form-data; name="file"; filename="${safeName}"\r\n`
    + `Content-Type: ${contentType}\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([head, buffer, tail]),
  };
}

function whitelistTemplateParams(kind, rawParams = {}) {
  const p = rawParams && typeof rawParams === 'object' ? { ...rawParams } : {};
  if (kind === 'character') {
    const out = { size: 32 };
    if (Number.isInteger(Number(p.frames))) out.frames = Math.max(1, Math.min(12, Math.round(Number(p.frames))));
    if (Number.isInteger(Number(p.idle_ms))) out.idle_ms = Math.max(30, Math.min(2000, Math.round(Number(p.idle_ms))));
    if (Array.isArray(p.bob) && p.bob.every(v => Number.isInteger(v))) out.bob = p.bob;
    for (const colorKey of ['skin', 'hair', 'cloth', 'metal', 'leather', 'accent']) {
      if (typeof p[colorKey] === 'string' && /^#[0-9a-fA-F]{6}$/.test(p[colorKey].trim())) {
        out[colorKey] = p[colorKey].trim().toLowerCase();
      }
    }
    return out;
  }
  if (kind === 'prop') {
    const out = { size: 16 };
    out.type = PROP_TYPES.has(p.type) ? p.type : 'crate';
    for (const colorKey of ['liquid', 'wood', 'metal', 'accent']) {
      if (typeof p[colorKey] === 'string' && /^#[0-9a-fA-F]{6}$/.test(p[colorKey].trim())) {
        out[colorKey] = p[colorKey].trim().toLowerCase();
      }
    }
    return out;
  }
  // scene: default 320x180 for Godot logical canvas, clamped to [48..320] x [32..240]
  const wRaw = Number(p.width ?? 320);
  const hRaw = Number(p.height ?? 180);
  const out = {
    theme: SCENE_THEMES.has(p.theme) ? p.theme : 'meadow',
    width: Number.isFinite(wRaw) ? Math.max(48, Math.min(320, Math.round(wRaw))) : 320,
    height: Number.isFinite(hRaw) ? Math.max(32, Math.min(240, Math.round(hRaw))) : 180,
  };
  if (p.trees !== undefined && Number.isFinite(Number(p.trees))) {
    out.trees = Math.max(0, Math.min(6, Math.round(Number(p.trees))));
  }
  if (p.seed !== undefined && Number.isInteger(Number(p.seed))) {
    out.seed = Number(p.seed);
  }
  return out;
}

function whitelistCleanOptions(rawClean = {}) {
  const c = rawClean && typeof rawClean === 'object' ? rawClean : {};
  const out = {};
  if (c.strip_checker !== undefined) out.strip_checker = Boolean(c.strip_checker);
  if (c.scale !== undefined) out.scale = c.scale;
  if (c.max_colors !== undefined && c.max_colors !== null) {
    const n = Number(c.max_colors);
    if (Number.isFinite(n)) out.max_colors = Math.max(2, Math.min(256, Math.round(n)));
  }
  if (c.harden_alpha !== undefined) out.harden_alpha = Boolean(c.harden_alpha);
  if (c.despeckle !== undefined && Number.isFinite(Number(c.despeckle))) {
    out.despeckle = Math.max(0, Math.min(16, Math.round(Number(c.despeckle))));
  }
  if (c.dedupe !== undefined && Number.isFinite(Number(c.dedupe))) {
    out.dedupe = Math.max(0, Math.min(64, Math.round(Number(c.dedupe))));
  }
  if (c.dehalo !== undefined) out.dehalo = Boolean(c.dehalo);
  if (c.quantize_dither !== undefined) out.quantize_dither = Boolean(c.quantize_dither);
  return out;
}

function whitelistValidateExpect(rawExpect) {
  if (!rawExpect || typeof rawExpect !== 'object' || Array.isArray(rawExpect)) return null;
  const out = {};
  if (Number.isInteger(Number(rawExpect.width)) && Number(rawExpect.width) >= 1) out.width = Number(rawExpect.width);
  if (Number.isInteger(Number(rawExpect.height)) && Number(rawExpect.height) >= 1) out.height = Number(rawExpect.height);
  if (['PNG', 'GIF', 'ANY'].includes(rawExpect.format)) out.format = rawExpect.format;
  if (typeof rawExpect.transparent === 'boolean') out.transparent = rawExpect.transparent;
  if (Number.isInteger(Number(rawExpect.max_colors)) && Number(rawExpect.max_colors) >= 2) {
    out.max_colors = Math.min(256, Number(rawExpect.max_colors));
  }
  if (Number.isInteger(Number(rawExpect.frame_width)) && Number(rawExpect.frame_width) >= 1) {
    out.frame_width = Number(rawExpect.frame_width);
  }
  if (Number.isInteger(Number(rawExpect.frame_height)) && Number(rawExpect.frame_height) >= 1) {
    out.frame_height = Number(rawExpect.frame_height);
  }
  return Object.keys(out).length ? out : null;
}

function buildStrictAssetRequest({ kind, slug, source, params, buildScript, sourceImagePath, clean, palette, scale, formats, outputDir }) {
  const defaultFormats = kind === 'character'
    ? ['png', 'png_scaled', 'sheet', 'gif']
    : ['png', 'png_scaled'];
  const cleanFormats = Array.isArray(formats) && formats.length
    ? formats.filter(f => EXPORT_FORMATS.has(f))
    : defaultFormats;
  const safeScale = Number.isInteger(Number(scale))
    ? Math.max(1, Math.min(16, Number(scale)))
    : (kind === 'scene' ? 4 : 8);

  const req = {
    name: slug,
    source,
    scale: safeScale,
    formats: cleanFormats.length ? cleanFormats : defaultFormats,
    overwrite: true,
  };
  if (typeof palette === 'string' && /^[a-z0-9_-]{2,32}$/i.test(palette.trim())) {
    req.palette = palette.trim();
  }
  if (typeof outputDir === 'string' && outputDir.trim()) req.output_dir = outputDir.trim();

  if (source === 'template') {
    req.template = kind;
    req.params = whitelistTemplateParams(kind, params);
  } else if (source === 'build_script') {
    req.build_script = String(buildScript);
  } else if (source === 'source_image') {
    req.source_image = String(sourceImagePath);
    req.clean = whitelistCleanOptions(clean);
  }
  return req;
}

async function submitAndWaitAssetJob({
  baseUrl,
  kind,
  requestBody,
  fetchFn,
  pollIntervalMs = 400,
  jobTimeoutMs = 65000,
}) {
  const waitSec = Math.max(1, Math.min(120, Math.floor(jobTimeoutMs / 1000)));
  const submitRes = await fetchJson(fetchFn, `${baseUrl}/assets/${kind}?wait=${waitSec}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(requestBody),
  });

  if (submitRes.status >= 400) {
    const errObj = submitRes.body?.error ?? {};
    const detailText = Array.isArray(submitRes.body?.detail)
      ? submitRes.body.detail.map(d => `${(d.loc ?? []).join('.')}: ${d.msg}`).join('; ')
      : '';
    return {
      ok: false,
      httpStatus: submitRes.status,
      jobId: submitRes.body?.job_id ?? null,
      status: 'failed',
      error: {
        code: errObj.code ?? `ASSET_HTTP_${submitRes.status}`,
        message: errObj.message ?? detailText ?? `asset-service 返回 HTTP ${submitRes.status}`,
        details: errObj.details ?? submitRes.body?.detail ?? submitRes.body ?? null,
      },
      result: null,
      logs: [],
    };
  }

  let job = submitRes.body ?? {};
  const jobId = job.job_id;
  const pollPath = job.poll_url || (jobId ? `/jobs/${encodeURIComponent(jobId)}` : null);
  const deadline = Date.now() + jobTimeoutMs;

  while (
    (job.status === 'queued' || job.status === 'running' || (!job.result && !job.error && job.status !== 'succeeded' && job.status !== 'failed'))
    && pollPath
  ) {
    if (Date.now() >= deadline) {
      throw coded(504, 'ASSET_JOB_TIMEOUT', `等待资产任务 ${jobId} 完成超时（>${jobTimeoutMs}ms）`, { jobId });
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, pollIntervalMs));
    const pollRes = await fetchJson(fetchFn, `${baseUrl}${pollPath.startsWith('/') ? '' : '/'}${pollPath}`, {
      method: 'GET',
    });
    if (!pollRes.ok) {
      return {
        ok: false,
        httpStatus: pollRes.status,
        jobId,
        status: 'failed',
        error: {
          code: pollRes.body?.error?.code ?? `JOB_POLL_HTTP_${pollRes.status}`,
          message: pollRes.body?.error?.message ?? `轮询任务失败 HTTP ${pollRes.status}`,
          details: pollRes.body ?? null,
        },
        result: null,
        logs: [],
      };
    }
    job = pollRes.body ?? {};
  }

  if (job.status === 'failed') {
    const err = job.error ?? {};
    return {
      ok: false,
      httpStatus: submitRes.status,
      jobId: job.job_id ?? jobId ?? null,
      status: 'failed',
      error: {
        code: err.code ?? 'ASSET_JOB_FAILED',
        message: err.message ?? '资产生成任务执行失败',
        details: err.details ?? err ?? null,
      },
      result: null,
      logs: Array.isArray(job.logs) ? job.logs : [],
    };
  }

  return {
    ok: true,
    httpStatus: submitRes.status,
    jobId: job.job_id ?? jobId ?? null,
    status: job.status ?? 'succeeded',
    error: null,
    result: job.result ?? null,
    logs: Array.isArray(job.logs) ? job.logs : [],
  };
}

function resolveResultPaths(result, slug) {
  const outputs = Array.isArray(result?.outputs) ? result.outputs : [];
  const outputPaths = outputs.map(o => o?.path).filter(Boolean);
  const declaredPrimary = result?.asset?.primary ?? null;

  let primaryPath = null;
  if (declaredPrimary && (!outputPaths.length || outputPaths.includes(declaredPrimary))) {
    primaryPath = declaredPrimary;
  }
  if (!primaryPath) {
    primaryPath = outputPaths.find(p => p.endsWith(`/${slug}.png`) || p === `${slug}.png`)
      ?? outputPaths.find(p => p.toLowerCase().endsWith('.png')
        && !/(?:_sheet|_before_after|_preview|_silhouette|_palette)\.png$/i.test(p)
        && !/@\d+x\.png$/i.test(p))
      ?? outputPaths.find(p => p.toLowerCase().endsWith('.png'))
      ?? declaredPrimary;
  }

  const sheetPngPath = outputPaths.find(p => p.endsWith('_sheet.png')) ?? null;
  const sheetJsonPath = outputPaths.find(p => p.endsWith('_sheet.json')) ?? null;
  const scaledPath = outputPaths.find(p => /@\d+x\.png$/i.test(p))
    ?? outputPaths.find(p => p.endsWith('_preview.png'))
    ?? null;
  const gifPath = outputPaths.find(p => p.toLowerCase().endsWith('.gif')) ?? null;
  const beforeAfterPath = outputPaths.find(p => p.endsWith('_before_after.png')) ?? null;

  return {
    outputs,
    primaryPath,
    sheetPngPath,
    sheetJsonPath,
    scaledPath,
    gifPath,
    beforeAfterPath,
  };
}

async function generateBuildScriptWithModel({
  db,
  sealer,
  chatFn,
  kind,
  name,
  slug,
  prompt,
  previousScript = null,
  failureContext = null,
  modelOverride = null,
}) {
  const boundConfig = resolveAgentConfig(db, sealer, 'asset_generator', modelOverride, { requireReady: true });
  const caller = typeof chatFn === 'function' ? chatFn : chat;
  const canvasHint = kind === 'character' ? '32x32（支持 4 帧待机动画）' : kind === 'prop' ? '16x16（透明背景）' : '320x180（静态背景，地面线约 y=139）';

  const systemPrompt = [
    '你是 Pixel Art Studio (pixelstudio 1.0.0) 像素脚本生成专家。',
    '你必须只输出纯 Python 源码（不要 markdown 解释，不要省略实现）。',
    '硬性契约：',
    '1. 必须包含 `import pixelstudio` 或 `from pixelstudio import Sprite, PALETTES, ramp`。',
    `2. 必须在当前工作目录保存主 1x PNG 文件：\`s.save_png("${slug}.png")\`。`,
    `3. 若生成多帧角色/动画，必须同时保存精灵表与帧清单：\`s.save_spritesheet("${slug}_sheet.png", layout="horizontal", padding=1, save_json=True)\` 与 \`s.save_gif("${slug}.gif", scale=4)\`。`,
    '4. 必须同时保存预览放大图：`s.save_png("' + slug + '@' + (kind === 'scene' ? '4' : '8') + 'x.png", scale=' + (kind === 'scene' ? '4' : '8') + ')`。',
    '5. 可用 Sprite API：`Sprite(w, h, palette=[...])`、`px(x,y,c)`、`line(x0,y0,x1,y1,c)`、`rect(x0,y0,x1,y1,c)`、`circle(cx,cy,r,c,fill=True)`、`ellipse(x0,y0,x1,y1,c)`、`polygon([(x,y),...],c)`、`dither(...)`、`gradient_dither(...)`、`outline("#1a1c2c", where="outside")`、`frame(i)`、`add_frame(copy=False)`、`set_duration(ms, frames=[...])`、`tag(name, start, end)`。',
  ].join('\n');

  const userContent = previousScript
    ? JSON.stringify({
        task: '修复以下 pixelstudio Python 脚本使其执行并通过像素画质检',
        kind,
        name,
        slug,
        canvasHint,
        prompt,
        previousScript,
        failureContext,
      })
    : JSON.stringify({
        task: '编写 pixelstudio Python 脚本绘制像素资产',
        kind,
        name,
        slug,
        canvasHint,
        prompt: prompt || `绘制 ${kind} 像素资产「${name}」`,
      });

  const res = await caller(boundConfig, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userContent },
  ]);
  const script = stripCodeFences(res?.text ?? '');
  return {
    script,
    modelInfo: {
      agentRole: 'asset_generator',
      modelId: boundConfig.modelId ?? null,
      modelName: boundConfig.providerModelName ?? boundConfig.model ?? null,
      providerName: boundConfig.providerName ?? null,
    },
  };
}

function summarizeValidation(primaryVal, sheetVal) {
  const checks = [
    ...(Array.isArray(primaryVal?.checks) ? primaryVal.checks : []),
    ...(Array.isArray(sheetVal?.checks) ? sheetVal.checks.map(c => ({ ...c, id: `sheet:${c.id}` })) : []),
  ];
  const primaryPassed = primaryVal?.verdict?.passed !== false;
  const sheetPassed = sheetVal ? sheetVal?.verdict?.passed !== false : true;
  const errors = Number(primaryVal?.verdict?.errors ?? 0) + Number(sheetVal?.verdict?.errors ?? 0);
  const warnings = Number(primaryVal?.verdict?.warnings ?? 0) + Number(sheetVal?.verdict?.warnings ?? 0);
  return {
    passed: primaryPassed && sheetPassed && errors === 0,
    errors,
    warnings,
    image: primaryVal?.image ?? null,
    checks,
    primary: primaryVal ?? null,
    sheet: sheetVal ?? null,
  };
}

async function readArtifactBytes({ relPath, inlineFiles, readAssetFileFn, getRoot }) {
  if (!relPath) return null;
  if (typeof readAssetFileFn === 'function') {
    const data = await readAssetFileFn(relPath);
    if (data !== null && data !== undefined) {
      return Buffer.isBuffer(data) ? data : Buffer.from(data);
    }
  }
  if (inlineFiles && typeof inlineFiles[relPath] === 'string') {
    const cleaned = inlineFiles[relPath].replace(/^data:[^;]+;base64,/i, '');
    return Buffer.from(cleaned, 'base64');
  }
  const root = getRoot();
  const fullPath = safeResolveUnder(root, relPath);
  try {
    return await readFile(fullPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function generatedDir(runtimeDir, genId) {
  return join(runtimeDir, 'generated-assets', genId);
}

function previewUrlsFor(genId, files = {}) {
  const base = `/api/resources/generated/${encodeURIComponent(genId)}/preview`;
  return {
    primary: files.primary ? `${base}?variant=primary` : null,
    scaled: files.preview || files.primary ? `${base}?variant=scaled` : null,
    sheet: files.sheet ? `${base}?variant=sheet` : null,
    gif: files.gif ? `${base}?variant=gif` : null,
  };
}

async function saveGeneratedRecord(runtimeDir, genId, record) {
  const dir = generatedDir(runtimeDir, genId);
  await mkdir(dir, { recursive: true });
  const withUrls = {
    ...record,
    previewUrls: previewUrlsFor(genId, record.files),
  };
  await writeFile(join(dir, 'record.json'), JSON.stringify(withUrls, null, 2) + '\n', 'utf8');
  return withUrls;
}

/**
 * 调用 asset-service:8101 生成像素资产，执行 /assets/validate 质检并在失败时自动重试/修复，
 * 最终将预览产物与记录固化到 <runtimeDir>/generated-assets/<genId>/。
 */
export async function generateAssetWithService({
  db = null,
  sealer = null,
  runtimeDir,
  payload = {},
  assetServiceUrl = null,
  assetServiceRoot = null,
  chatFn = null,
  fetchFn = globalThis.fetch,
  readAssetFileFn = null,
  pollIntervalMs = 400,
  jobTimeoutMs = 65000,
} = {}) {
  if (!runtimeDir) throw coded(500, 'RUNTIME_DIR_REQUIRED', '缺少 runtimeDir');

  const kind = String(payload.kind ?? 'character').trim().toLowerCase();
  if (!VALID_KINDS.includes(kind)) {
    throw coded(400, 'INVALID_KIND', 'kind 必须为 character、scene 或 prop');
  }
  const rawName = cleanText(payload.name ?? payload.displayName ?? payload.slug, 120);
  if (!rawName) {
    throw coded(400, 'NAME_REQUIRED', '请填写资产名称（name）');
  }
  const source = String(payload.source ?? 'template').trim().toLowerCase();
  if (!VALID_SOURCES.includes(source)) {
    throw coded(400, 'INVALID_SOURCE', 'source 必须为 template、build_script 或 source_image');
  }

  const slug = normalizeAssetSlug(rawName, kind, payload.slug ?? null);
  const assetId = `${kind}/${slug}`;
  const baseUrl = resolveAssetServiceUrl(assetServiceUrl);
  const genId = payload.genId ? validateGenId(payload.genId) : `gen_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const maxRetries = Number.isInteger(Number(payload.maxRetries))
    ? Math.max(0, Math.min(4, Number(payload.maxRetries)))
    : 2;
  const autoRetry = payload.autoRetry !== false;
  const fallbackToTemplate = payload.fallbackToTemplate === true;

  // Handle source_image upload upfront if imageBase64 is passed
  let uploadedSourceImagePath = payload.sourceImagePath ? String(payload.sourceImagePath).trim() : null;
  if (source === 'source_image') {
    if (!uploadedSourceImagePath && typeof payload.imageBase64 === 'string' && payload.imageBase64.trim()) {
      const cleaned = payload.imageBase64.trim().replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
      const imgBuf = Buffer.from(cleaned, 'base64');
      if (!imgBuf.length) throw coded(400, 'EMPTY_IMAGE', '上传的图片内容为空');
      const multipart = buildMultipartPng(imgBuf, payload.imageFilename || `${slug}.png`);
      const upRes = await fetchJson(fetchFn, `${baseUrl}/assets/upload`, {
        method: 'POST',
        headers: { 'content-type': multipart.contentType },
        body: multipart.body,
      });
      if (!upRes.ok || !upRes.body?.path) {
        throw coded(
          upRes.status >= 400 ? upRes.status : 502,
          upRes.body?.error?.code ?? 'ASSET_UPLOAD_FAILED',
          upRes.body?.error?.message ?? '上传待清理图片到 asset-service 失败',
        );
      }
      uploadedSourceImagePath = upRes.body.path;
    }
    if (!uploadedSourceImagePath) {
      throw coded(400, 'SOURCE_IMAGE_REQUIRED', 'source=source_image 时请提供 imageBase64 或 sourceImagePath');
    }
  }

  let currentSource = source;
  let currentBuildScript = typeof payload.buildScript === 'string' ? stripCodeFences(payload.buildScript) : '';
  let currentParams = payload.params ?? payload.templateParams ?? {};
  let modelInfo = null;
  const attempts = [];

  let finalJobResult = null;
  let finalPaths = null;
  let finalValidation = null;
  let lastFailure = null;
  let usedFallbackTemplate = false;

  const totalTries = autoRetry ? 1 + maxRetries : 1;

  for (let attempt = 1; attempt <= totalTries; attempt += 1) {
    const attemptEntry = {
      attempt,
      source: currentSource,
      startedAt: now(),
      jobId: null,
      status: 'pending',
      error: null,
      validation: null,
    };

    try {
      if (currentSource === 'build_script') {
        if (!currentBuildScript || attempt > 1) {
          if (db && sealer) {
            try {
              const generated = await generateBuildScriptWithModel({
                db,
                sealer,
                chatFn,
                kind,
                name: rawName,
                slug,
                prompt: payload.prompt ?? '',
                previousScript: attempt > 1 ? currentBuildScript : null,
                failureContext: attempt > 1 ? lastFailure : null,
                modelOverride: payload.modelOverride ?? null,
              });
              currentBuildScript = generated.script;
              modelInfo = generated.modelInfo;
            } catch (err) {
              if (fallbackToTemplate && (err.code === 'MODEL_BINDING_MISSING' || err.code === 'MODEL_CAPABILITY_UNVERIFIED' || err.code === 'MODEL_BINDING_DISABLED')) {
                currentSource = 'template';
                usedFallbackTemplate = true;
                attemptEntry.source = 'template';
                attemptEntry.fallbackReason = err.message;
              } else {
                throw err;
              }
            }
          } else if (!currentBuildScript) {
            if (fallbackToTemplate) {
              currentSource = 'template';
              usedFallbackTemplate = true;
              attemptEntry.source = 'template';
              attemptEntry.fallbackReason = '未配置模型连接，自动回退模板生成';
            } else {
              throw coded(409, 'MODEL_BINDING_MISSING', '未提供 buildScript 且未配置模型数据库，无法调用 asset_generator');
            }
          }
        }
        if (currentSource === 'build_script' && !/pixelstudio/.test(currentBuildScript)) {
          const msg = '生成的脚本缺少 import pixelstudio';
          attemptEntry.status = 'failed';
          attemptEntry.error = { code: 'SCRIPT_MISSING_ENGINE_IMPORT', message: msg };
          lastFailure = attemptEntry.error;
          attempts.push(attemptEntry);
          if (attempt === totalTries - 1 && fallbackToTemplate) {
            currentSource = 'template';
            usedFallbackTemplate = true;
          }
          continue;
        }
      }

      const reqBody = buildStrictAssetRequest({
        kind,
        slug,
        source: currentSource,
        params: currentParams,
        buildScript: currentBuildScript,
        sourceImagePath: uploadedSourceImagePath,
        clean: payload.clean,
        palette: payload.palette,
        scale: payload.scale,
        formats: payload.formats,
        outputDir: payload.outputDir,
      });

      const jobOutcome = await submitAndWaitAssetJob({
        baseUrl,
        kind,
        requestBody: reqBody,
        fetchFn,
        pollIntervalMs,
        jobTimeoutMs,
      });
      attemptEntry.jobId = jobOutcome.jobId;

      if (!jobOutcome.ok) {
        attemptEntry.status = 'failed';
        attemptEntry.error = jobOutcome.error;
        lastFailure = jobOutcome.error;
        attempts.push(attemptEntry);
        if (attempt === totalTries - 1 && fallbackToTemplate && currentSource === 'build_script') {
          currentSource = 'template';
          usedFallbackTemplate = true;
        }
        continue;
      }

      const resolved = resolveResultPaths(jobOutcome.result, slug);
      if (!resolved.primaryPath) {
        attemptEntry.status = 'failed';
        attemptEntry.error = { code: 'SCRIPT_NO_PNG', message: '资产服务未返回主 PNG 路径' };
        lastFailure = attemptEntry.error;
        attempts.push(attemptEntry);
        continue;
      }

      // Validate primary PNG (without sheet_json so 1x size doesn't clash with sheet size)
      const expectObj = whitelistValidateExpect(payload.expect);
      const valPrimaryRes = await fetchJson(fetchFn, `${baseUrl}/assets/validate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          path: resolved.primaryPath,
          ...(expectObj ? { expect: expectObj } : {}),
        }),
      });
      if (!valPrimaryRes.ok) {
        attemptEntry.status = 'failed';
        attemptEntry.error = {
          code: valPrimaryRes.body?.error?.code ?? `VALIDATE_HTTP_${valPrimaryRes.status}`,
          message: valPrimaryRes.body?.error?.message ?? `质检接口返回 HTTP ${valPrimaryRes.status}`,
        };
        lastFailure = attemptEntry.error;
        attempts.push(attemptEntry);
        continue;
      }

      // Validate spritesheet + sheet_json separately when both exist
      let valSheetBody = null;
      if (resolved.sheetPngPath && resolved.sheetJsonPath) {
        const valSheetRes = await fetchJson(fetchFn, `${baseUrl}/assets/validate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            path: resolved.sheetPngPath,
            sheet_json: resolved.sheetJsonPath,
          }),
        });
        if (valSheetRes.ok) valSheetBody = valSheetRes.body;
      }

      const validation = summarizeValidation(valPrimaryRes.body, valSheetBody);
      attemptEntry.validation = validation;

      if (!validation.passed) {
        attemptEntry.status = 'validation_failed';
        attemptEntry.error = {
          code: 'ASSET_VALIDATION_FAILED',
          message: `像素质检未通过（${validation.errors} 项错误）`,
          details: validation.checks.filter(c => !c.passed && c.level === 'error'),
        };
        lastFailure = attemptEntry.error;
        attempts.push(attemptEntry);
        if (attempt === totalTries - 1 && fallbackToTemplate && currentSource === 'build_script') {
          currentSource = 'template';
          usedFallbackTemplate = true;
        }
        continue;
      }

      attemptEntry.status = 'succeeded';
      attempts.push(attemptEntry);
      finalJobResult = jobOutcome.result;
      finalPaths = resolved;
      finalValidation = validation;
      lastFailure = null;
      break;
    } catch (err) {
      if (
        err?.code === 'ASSET_SERVICE_UNAVAILABLE'
        || err?.code === 'ASSET_JOB_TIMEOUT'
        || err?.code === 'MODEL_BINDING_MISSING'
        || err?.code === 'MODEL_CAPABILITY_UNVERIFIED'
        || err?.code === 'MODEL_BINDING_DISABLED'
      ) {
        throw err;
      }
      attemptEntry.status = 'failed';
      attemptEntry.error = { code: err?.code ?? 'GENERATION_ERROR', message: err?.message ?? String(err) };
      lastFailure = attemptEntry.error;
      attempts.push(attemptEntry);
    }
  }

  const ts = now();
  if (!finalJobResult) {
    const failedRecord = await saveGeneratedRecord(runtimeDir, genId, {
      genId,
      ok: false,
      status: 'failed',
      kind,
      name: rawName,
      displayName: rawName,
      slug,
      assetId,
      source: currentSource,
      requestedSource: source,
      usedFallbackTemplate,
      prompt: cleanText(payload.prompt, 1000),
      tags: Array.isArray(payload.tags) ? payload.tags.slice(0, 32) : [kind],
      modelInfo,
      attempts,
      validation: attempts.at(-1)?.validation ?? null,
      error: lastFailure ?? { code: 'ASSET_GENERATION_FAILED', message: '资产生成失败' },
      files: {},
      approved: false,
      customAssetRef: null,
      delivery: null,
      createdAt: ts,
      updatedAt: ts,
    });
    if (payload.throwOnFailure === true) {
      throw coded(422, failedRecord.error.code, failedRecord.error.message, { record: failedRecord });
    }
    return failedRecord;
  }

  // Copy artifacts from asset-service root (or test reader / inlineFiles) to generated-assets/<genId>/
  const dir = generatedDir(runtimeDir, genId);
  await mkdir(dir, { recursive: true });
  const inlineFiles = finalJobResult.inlineFiles ?? null;
  let cachedRoot = null;
  const getRoot = () => {
    if (!cachedRoot) cachedRoot = resolveAssetServiceRoot(assetServiceRoot);
    return cachedRoot;
  };

  const primaryBytes = await readArtifactBytes({
    relPath: finalPaths.primaryPath,
    inlineFiles,
    readAssetFileFn,
    getRoot,
  });
  if (!primaryBytes) {
    throw coded(
      502,
      'ASSET_PRIMARY_FILE_MISSING',
      `未能从资产目录读取生成的主 PNG：${finalPaths.primaryPath}`,
      { primaryPath: finalPaths.primaryPath },
    );
  }

  const files = {};
  await writeFile(join(dir, 'primary.png'), primaryBytes);
  files.primary = 'primary.png';

  const scaledBytes = finalPaths.scaledPath
    ? await readArtifactBytes({ relPath: finalPaths.scaledPath, inlineFiles, readAssetFileFn, getRoot })
    : null;
  if (scaledBytes) {
    await writeFile(join(dir, 'preview.png'), scaledBytes);
    files.preview = 'preview.png';
  }

  const sheetPngBytes = finalPaths.sheetPngPath
    ? await readArtifactBytes({ relPath: finalPaths.sheetPngPath, inlineFiles, readAssetFileFn, getRoot })
    : null;
  if (sheetPngBytes) {
    await writeFile(join(dir, 'sheet.png'), sheetPngBytes);
    files.sheet = 'sheet.png';
  }

  let sheetFramesCount = null;
  const sheetJsonBytes = finalPaths.sheetJsonPath
    ? await readArtifactBytes({ relPath: finalPaths.sheetJsonPath, inlineFiles, readAssetFileFn, getRoot })
    : null;
  if (sheetJsonBytes) {
    await writeFile(join(dir, 'sheet.json'), sheetJsonBytes);
    files.sheetJson = 'sheet.json';
    try {
      const sj = JSON.parse(sheetJsonBytes.toString('utf8'));
      if (Array.isArray(sj?.frames)) sheetFramesCount = sj.frames.length;
    } catch { /* ignore malformed sheet.json */ }
  }

  const gifBytes = finalPaths.gifPath
    ? await readArtifactBytes({ relPath: finalPaths.gifPath, inlineFiles, readAssetFileFn, getRoot })
    : null;
  if (gifBytes) {
    await writeFile(join(dir, 'anim.gif'), gifBytes);
    files.gif = 'anim.gif';
  }

  const beforeAfterBytes = finalPaths.beforeAfterPath
    ? await readArtifactBytes({ relPath: finalPaths.beforeAfterPath, inlineFiles, readAssetFileFn, getRoot })
    : null;
  if (beforeAfterBytes) {
    await writeFile(join(dir, 'before_after.png'), beforeAfterBytes);
    files.beforeAfter = 'before_after.png';
  }

  const ihdrSize = parsePngDimensions(primaryBytes);
  const canvas = Array.isArray(finalJobResult.canvas) && finalJobResult.canvas.length === 2
    ? [Number(finalJobResult.canvas[0]), Number(finalJobResult.canvas[1])]
    : (finalValidation?.image?.size ?? ihdrSize ?? (kind === 'scene' ? [320, 180] : kind === 'prop' ? [16, 16] : [32, 32]));
  const frames = Number.isInteger(Number(finalJobResult.frames)) && Number(finalJobResult.frames) >= 1
    ? Number(finalJobResult.frames)
    : (sheetFramesCount ?? 1);

  const record = await saveGeneratedRecord(runtimeDir, genId, {
    genId,
    ok: true,
    status: 'succeeded',
    kind,
    name: rawName,
    displayName: cleanText(payload.displayName, 120) || rawName,
    slug,
    assetId,
    assetDir: finalJobResult.asset?.dir ?? null,
    remotePrimaryPath: finalPaths.primaryPath,
    remoteSheetPngPath: finalPaths.sheetPngPath,
    remoteSheetJsonPath: finalPaths.sheetJsonPath,
    source: currentSource,
    requestedSource: source,
    usedFallbackTemplate,
    artOrigin: finalJobResult.art_origin ?? null,
    template: finalJobResult.template ?? null,
    canvas,
    frames,
    durationsMs: Array.isArray(finalJobResult.durations_ms) ? finalJobResult.durations_ms : null,
    palette: finalJobResult.palette ?? payload.palette ?? null,
    prompt: cleanText(payload.prompt, 1000),
    tags: Array.isArray(payload.tags) ? payload.tags.slice(0, 32) : [kind, 'generated'],
    modelInfo,
    attempts,
    validation: finalValidation,
    contentSha256: sha256(primaryBytes),
    files,
    approved: false,
    customAssetRef: null,
    descriptor: null,
    delivery: null,
    error: null,
    createdAt: ts,
    updatedAt: ts,
  });

  return record;
}

// ---------------------------------------------------------------------------
// Record Query & Preview
// ---------------------------------------------------------------------------

export async function getGeneratedAsset({ runtimeDir, genId } = {}) {
  const cleanId = validateGenId(genId);
  const recordPath = join(generatedDir(runtimeDir, cleanId), 'record.json');
  const raw = await readFile(recordPath, 'utf8').catch(err => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });
  if (!raw) throw coded(404, 'GENERATED_ASSET_NOT_FOUND', `未找到生成资产记录：${cleanId}`);
  const parsed = JSON.parse(raw);
  return {
    ...parsed,
    previewUrls: previewUrlsFor(cleanId, parsed.files),
  };
}

export async function listGeneratedAssets({ runtimeDir } = {}) {
  if (!runtimeDir) return [];
  const root = join(runtimeDir, 'generated-assets');
  const entries = await readdir(root, { withFileTypes: true }).catch(err => {
    if (err?.code === 'ENOENT') return [];
    throw err;
  });
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const raw = await readFile(join(root, entry.name, 'record.json'), 'utf8').catch(() => null);
    if (!raw) continue;
    try {
      const rec = JSON.parse(raw);
      items.push({
        ...rec,
        previewUrls: previewUrlsFor(rec.genId ?? entry.name, rec.files),
      });
    } catch { /* 忽略损坏记录 */ }
  }
  return items.sort((a, b) =>
    String(b.updatedAt ?? b.createdAt ?? '').localeCompare(String(a.updatedAt ?? a.createdAt ?? '')));
}

export async function readGeneratedAssetPreview({ runtimeDir, genId, variant = 'scaled' } = {}) {
  const record = await getGeneratedAsset({ runtimeDir, genId });
  const cleanVariant = String(variant || 'scaled').trim().toLowerCase();
  const dir = generatedDir(runtimeDir, record.genId);

  let filename = null;
  if (cleanVariant === 'scaled') {
    filename = record.files?.preview || record.files?.primary || null;
  } else if (cleanVariant === 'primary') {
    filename = record.files?.primary || null;
  } else if (cleanVariant === 'sheet') {
    filename = record.files?.sheet || null;
  } else if (cleanVariant === 'gif') {
    filename = record.files?.gif || null;
  } else if (cleanVariant === 'before_after') {
    filename = record.files?.beforeAfter || null;
  } else {
    throw coded(400, 'INVALID_PREVIEW_VARIANT', 'variant 必须为 scaled、primary、sheet、gif 或 before_after');
  }

  if (!filename) {
    throw coded(404, 'PREVIEW_NOT_FOUND', `资产 ${record.genId} 没有 ${cleanVariant} 预览产物`);
  }
  const filePath = join(dir, filename);
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) {
    throw coded(404, 'PREVIEW_NOT_FOUND', `预览文件不存在：${filename}`);
  }
  return { filePath, filename, variant: cleanVariant };
}

// ---------------------------------------------------------------------------
// Descriptor Derivation, Approval & Studio Registration
// ---------------------------------------------------------------------------

function deriveDescriptorFromRecord(record, overrideDescriptor = null) {
  const kind = record.kind;
  const w = Number(record.canvas?.[0]) || (kind === 'scene' ? 320 : kind === 'prop' ? 16 : 32);
  const h = Number(record.canvas?.[1]) || (kind === 'scene' ? 180 : kind === 'prop' ? 16 : 32);
  const frames = Number.isInteger(Number(record.frames)) && Number(record.frames) >= 1 ? Number(record.frames) : 1;
  const nowIso = now();

  const base = {
    schema: 'asset-descriptor/1',
    asset_id: `${kind}/${record.slug}`,
    version: 1,
    kind,
    status: 'approved',
    display_name: record.displayName || record.name || record.slug,
    tags: Array.isArray(record.tags) && record.tags.length ? record.tags : [kind, 'generated'],
    provenance: {
      source: `asset-service:${record.source || 'template'}`,
      created_at: record.createdAt || nowIso,
      ...(record.prompt ? { notes: String(record.prompt).slice(0, 400) } : {}),
    },
    canvas: { width: w, height: h, pixels_per_unit: 1, scale: 1 },
  };

  let derived;
  if (kind === 'scene') {
    const walkLeft = Math.min(16, Math.max(2, Math.floor(w * 0.05)));
    const walkRight = Math.max(walkLeft + 16, w - walkLeft);
    derived = {
      ...base,
      rig: null,
      origin: { anchor: 'top_left', local: [0, 0] },
      bounds: { left: 0, top: 0, right: w, bottom: h },
      facing: { default: 'right', supported: ['right'], mirror: false },
      scene: {
        stage: { width: w, height: h },
        ground_y: Math.round(h * 0.77),
        walk_bounds: { left: walkLeft, right: walkRight },
        obstacles: [],
        backdrop: { color: '#1a1c2c' },
      },
    };
  } else if (kind === 'prop') {
    const halfW = Math.max(4, Math.floor(w / 2) - 2);
    derived = {
      ...base,
      rig: null,
      origin: { anchor: 'base_center', local: [Math.floor(w / 2), Math.max(0, h - 1)] },
      bounds: { left: -halfW, top: -Math.max(4, h - 2), right: halfW, bottom: 0 },
      facing: { default: 'right', supported: ['left', 'right'], mirror: true },
      prop: {
        interaction_points: [
          { id: 'use', kind: 'press', world_offset: [0, -Math.round(h * 0.6)], facing: 'left', state: 'active' },
        ],
        interaction_types: ['press'],
        states: [{ id: 'idle' }, { id: 'active' }],
      },
    };
  } else {
    const halfW = Math.max(4, Math.floor(w / 4));
    const footAnchor = [Math.floor(w / 2), Math.max(0, h - 1)];
    derived = {
      ...base,
      origin: { anchor: 'foot_anchor', local: [...footAnchor] },
      foot_anchor: [...footAnchor],
      bounds: { left: -halfW, top: -Math.max(8, h - 2), right: halfW, bottom: 0 },
      facing: { default: 'right', supported: ['left', 'right'], mirror: true },
      rig: {
        model: 'limb_v1',
        shoulder: [Math.round(w / 2), Math.round(h * 0.4)],
        arm_length: Math.max(6, Math.round(w * 0.3)),
        arm_thickness: 2,
        hand_size: 2,
        posture_drop: { stand: 0, crouch: 4, overhead: -3 },
      },
      contact_points: {
        'hand:press': [Math.round(w * 0.3), -Math.round(h * 0.5)],
      },
      default_action: 'idle',
      actions: [
        { id: 'idle', display_name: '待机', frames, fps: 30, loop: true },
        { id: 'walk', display_name: '行走', frames, fps: 30, loop: true },
      ],
    };
  }

  if (overrideDescriptor && typeof overrideDescriptor === 'object' && !Array.isArray(overrideDescriptor)) {
    const merged = {
      ...derived,
      ...overrideDescriptor,
      schema: 'asset-descriptor/1',
      kind,
      asset_id: overrideDescriptor.asset_id && /^(character|scene|prop)\/[a-z0-9][a-z0-9_-]{0,63}$/.test(String(overrideDescriptor.asset_id))
        ? overrideDescriptor.asset_id
        : derived.asset_id,
      canvas: {
        ...derived.canvas,
        ...(overrideDescriptor.canvas && typeof overrideDescriptor.canvas === 'object' ? overrideDescriptor.canvas : {}),
      },
    };
    if (kind === 'character' && Array.isArray(merged.origin?.local) && !overrideDescriptor.foot_anchor) {
      merged.foot_anchor = [...merged.origin.local];
    }
    return merged;
  }
  return derived;
}

function synthesizeSheetJson({ slug, canvas, spriteBytes, frameCount }) {
  const ihdr = parsePngDimensions(spriteBytes);
  const w = Math.max(1, Math.round(Number(canvas?.[0]) || ihdr?.[0] || 32));
  const h = Math.max(1, Math.round(Number(canvas?.[1]) || ihdr?.[1] || 32));
  const imgW = ihdr?.[0] ?? w;
  const imgH = ihdr?.[1] ?? h;
  const count = Math.max(1, Number(frameCount) || 1);

  if (count > 1 && imgW >= w * count) {
    const gap = Math.floor((imgW - w * count) / (count - 1));
    const stride = w + Math.max(0, gap);
    const frames = Array.from({ length: count }, (_, i) => ({
      filename: `${slug}#${i}`,
      frame: { x: i * stride, y: 0, w, h: Math.min(h, imgH) },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w, h: Math.min(h, imgH) },
      sourceSize: { w, h: Math.min(h, imgH) },
      duration: 100,
    }));
    return {
      frames,
      meta: { app: 'studio', format: 'RGBA8888', size: { w: imgW, h: imgH } },
    };
  }

  return {
    frames: [{
      filename: `${slug}#0`,
      frame: { x: 0, y: 0, w: imgW, h: imgH },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: imgW, h: imgH },
      sourceSize: { w: imgW, h: imgH },
      duration: 100,
    }],
    meta: { app: 'studio', format: 'RGBA8888', size: { w: imgW, h: imgH } },
  };
}

/**
 * 一键审批并注册生成的资产到 Studio 自定义资产库（.studio-runtime/custom-assets/）。
 */
export async function approveAndRegisterGeneratedAsset({
  runtimeDir,
  genId,
  descriptor = null,
  approved = true,
} = {}) {
  const record = await getGeneratedAsset({ runtimeDir, genId });
  if (record.status !== 'succeeded') {
    throw coded(409, 'GENERATED_ASSET_NOT_READY', '该生成记录尚未成功产出资产，无法审批入库');
  }

  const dir = generatedDir(runtimeDir, record.genId);
  const useSheet = record.kind === 'character' && Boolean(record.files?.sheet) && (Number(record.frames) > 1 || !record.files?.primary);
  const spriteFile = useSheet ? record.files.sheet : record.files?.primary;
  if (!spriteFile) {
    throw coded(404, 'SPRITE_NOT_FOUND', '生成记录缺少主 PNG / 精灵表文件');
  }

  const spriteBytes = await readFile(join(dir, spriteFile));
  let sheetJsonObj = null;
  if (useSheet && record.files?.sheetJson) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, record.files.sheetJson), 'utf8'));
      if (parsed && Array.isArray(parsed.frames) && parsed.frames.length > 0) {
        sheetJsonObj = parsed;
      }
    } catch {
      sheetJsonObj = null;
    }
  }
  if (!sheetJsonObj) {
    sheetJsonObj = synthesizeSheetJson({
      slug: record.slug,
      canvas: record.canvas,
      spriteBytes,
      frameCount: useSheet ? (Number(record.frames) || 1) : 1,
    });
  }

  const candidateDescriptor = deriveDescriptorFromRecord(record, descriptor);
  const validation = validateAssetDescriptor(candidateDescriptor);
  if (!validation.ok) {
    throw coded(400, 'INVALID_ASSET_DESCRIPTOR', `描述符校验失败：${validation.errors.join('；')}`, {
      errors: validation.errors,
    });
  }

  const registered = await registerCustomAsset({
    runtimeDir,
    descriptor: validation.normalized,
    spriteBase64: spriteBytes.toString('base64'),
    spriteFilename: useSheet ? `${record.slug}_sheet.png` : `${record.slug}.png`,
    sheetJson: sheetJsonObj,
    approved: approved !== false,
  });

  const updated = await saveGeneratedRecord(runtimeDir, record.genId, {
    ...record,
    approved: approved !== false,
    customAssetRef: registered.ref,
    descriptor: registered.descriptor,
    updatedAt: now(),
  });

  return {
    record: updated,
    registered,
    ref: registered.ref,
  };
}

// ---------------------------------------------------------------------------
// Godot Delivery Export via asset-service:8101
// ---------------------------------------------------------------------------

/**
 * 调用 asset-service 执行 register -> approve -> delivery/export -> delivery/verify 全套交付导出。
 */
export async function exportGeneratedAssetBundle({
  runtimeDir,
  genId,
  assetServiceUrl = null,
  reviewer = 'studio',
  note = '',
  targetProject = 'godot-asset-lab',
  fetchFn = globalThis.fetch,
} = {}) {
  const record = await getGeneratedAsset({ runtimeDir, genId });
  if (record.status !== 'succeeded') {
    throw coded(409, 'GENERATED_ASSET_NOT_READY', '仅已成功生成的资产可导出交付包');
  }

  const baseUrl = resolveAssetServiceUrl(assetServiceUrl);
  const assetId = `${record.kind}/${record.slug}`;
  if (!/^(character|scene|prop)\/[a-z0-9][a-z0-9_-]{0,63}$/.test(assetId)) {
    throw coded(400, 'INVALID_ASSET_ID', `非法资产 ID：${assetId}`);
  }

  // 1. POST /assets/register (StrictModel whitelist)
  const registerBody = {
    asset_id: assetId,
    ...(record.assetDir ? { source_dir: record.assetDir } : {}),
    ...(record.displayName ? { display_name: String(record.displayName).slice(0, 80) } : {}),
    tags: Array.isArray(record.tags) ? record.tags.map(t => String(t)).slice(0, 32) : [],
    metadata: {
      genId: record.genId,
      source: record.source,
      ...(record.customAssetRef ? { customAssetRef: record.customAssetRef } : {}),
    },
  };
  const regRes = await fetchJson(fetchFn, `${baseUrl}/assets/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(registerBody),
  });
  if (!regRes.ok) {
    throw coded(
      regRes.status >= 400 ? regRes.status : 502,
      regRes.body?.error?.code ?? 'DELIVERY_REGISTER_FAILED',
      regRes.body?.error?.message ?? 'asset-service 注册入库失败',
    );
  }

  // 2. POST /assets/approve (StrictModel whitelist)
  const approveBody = {
    asset_id: assetId,
    reviewer: String(reviewer || 'studio').trim().slice(0, 64) || 'studio',
    ...(note ? { note: String(note).slice(0, 500) } : {}),
  };
  const approveRes = await fetchJson(fetchFn, `${baseUrl}/assets/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(approveBody),
  });
  if (!approveRes.ok) {
    throw coded(
      approveRes.status >= 400 ? approveRes.status : 502,
      approveRes.body?.error?.code ?? 'DELIVERY_APPROVE_FAILED',
      approveRes.body?.error?.message ?? 'asset-service 审批失败',
    );
  }

  // 3. POST /delivery/export (StrictModel whitelist)
  const exportBody = {
    asset_id: assetId,
    ...(note ? { note: String(note).slice(0, 500) } : {}),
    ...(targetProject ? { target_project: String(targetProject).slice(0, 80) } : {}),
  };
  const exportRes = await fetchJson(fetchFn, `${baseUrl}/delivery/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(exportBody),
  });
  if (!exportRes.ok || !exportRes.body?.bundle_id) {
    throw coded(
      exportRes.status >= 400 ? exportRes.status : 502,
      exportRes.body?.error?.code ?? 'DELIVERY_EXPORT_FAILED',
      exportRes.body?.error?.message ?? 'asset-service 导出交付包失败',
    );
  }

  // 4. POST /delivery/verify (StrictModel whitelist)
  const verifyRes = await fetchJson(fetchFn, `${baseUrl}/delivery/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bundle_id: exportRes.body.bundle_id }),
  });

  const delivery = {
    assetId,
    bundleId: exportRes.body.bundle_id,
    version: exportRes.body.asset?.version ?? null,
    reused: Boolean(exportRes.body.reused),
    duplicate: Boolean(exportRes.body.duplicate),
    manifestPath: exportRes.body.manifest ?? null,
    godot: exportRes.body.godot ?? null,
    verify: verifyRes.ok ? verifyRes.body : { ok: false, status: verifyRes.status, error: verifyRes.body },
    exportedAt: now(),
  };

  const updated = await saveGeneratedRecord(runtimeDir, record.genId, {
    ...record,
    delivery,
    updatedAt: now(),
  });

  return {
    record: updated,
    delivery,
    register: regRes.body,
    approve: approveRes.body,
    export: exportRes.body,
    verify: delivery.verify,
  };
}

// ---------------------------------------------------------------------------
// Batch Generation
// ---------------------------------------------------------------------------

export async function generateAssetsBatch({
  db = null,
  sealer = null,
  runtimeDir,
  payload = {},
  assetServiceUrl = null,
  assetServiceRoot = null,
  chatFn = null,
  fetchFn = globalThis.fetch,
  readAssetFileFn = null,
  pollIntervalMs = 400,
  jobTimeoutMs = 65000,
} = {}) {
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (!rawItems.length) {
    throw coded(400, 'ITEMS_REQUIRED', '请至少提供一个待生成资产项（items[]）');
  }
  if (rawItems.length > 20) {
    throw coded(400, 'TOO_MANY_ITEMS', '单次批量生成最多支持 20 项资产');
  }

  const autoApprove = payload.autoApprove === true;
  const exportBundle = payload.exportBundle === true;
  const defaultSource = payload.source ?? 'template';
  const results = [];

  for (const rawItem of rawItems) {
    const item = rawItem && typeof rawItem === 'object' ? rawItem : {};
    const suggestion = item.suggestion && typeof item.suggestion === 'object' ? item.suggestion : {};
    const itemPayload = {
      kind: item.kind ?? 'character',
      name: item.name ?? item.displayName ?? item.slug,
      slug: item.slug,
      source: item.source ?? defaultSource,
      params: item.params ?? item.templateParams ?? suggestion.templateParams ?? {},
      prompt: item.prompt ?? suggestion.prompt ?? '',
      buildScript: item.buildScript,
      palette: item.palette,
      scale: item.scale,
      formats: item.formats,
      tags: item.tags,
      maxRetries: item.maxRetries ?? payload.maxRetries,
      autoRetry: item.autoRetry ?? payload.autoRetry,
      fallbackToTemplate: item.fallbackToTemplate ?? payload.fallbackToTemplate ?? true,
      modelOverride: item.modelOverride ?? payload.modelOverride ?? null,
    };

    try {
      const record = await generateAssetWithService({
        db,
        sealer,
        runtimeDir,
        payload: itemPayload,
        assetServiceUrl,
        assetServiceRoot,
        chatFn,
        fetchFn,
        readAssetFileFn,
        pollIntervalMs,
        jobTimeoutMs,
      });

      let approvedResult = null;
      let exportedResult = null;
      if (record.status === 'succeeded' && autoApprove) {
        approvedResult = await approveAndRegisterGeneratedAsset({
          runtimeDir,
          genId: record.genId,
          approved: true,
        });
      }
      if (record.status === 'succeeded' && exportBundle) {
        exportedResult = await exportGeneratedAssetBundle({
          runtimeDir,
          genId: record.genId,
          assetServiceUrl,
          reviewer: payload.reviewer ?? 'studio',
          note: payload.note ?? '',
          targetProject: payload.targetProject ?? 'godot-asset-lab',
          fetchFn,
        });
      }

      const finalRecord = exportedResult?.record ?? approvedResult?.record ?? record;
      results.push({
        ok: finalRecord.status === 'succeeded',
        id: `${finalRecord.kind}/${finalRecord.slug}`,
        genId: finalRecord.genId,
        record: finalRecord,
        customAssetRef: approvedResult?.ref ?? finalRecord.customAssetRef ?? null,
        delivery: exportedResult?.delivery ?? finalRecord.delivery ?? null,
        error: finalRecord.status === 'succeeded' ? null : (finalRecord.error ?? null),
      });
    } catch (err) {
      results.push({
        ok: false,
        id: item.id ?? `${itemPayload.kind}/${itemPayload.slug ?? ''}`,
        genId: null,
        record: null,
        customAssetRef: null,
        delivery: null,
        error: {
          code: err?.code ?? 'BATCH_ITEM_FAILED',
          message: err?.message ?? String(err),
        },
      });
    }
  }

  return {
    results,
    summary: {
      total: results.length,
      succeeded: results.filter(r => r.ok).length,
      failed: results.filter(r => !r.ok).length,
      approvedCount: results.filter(r => Boolean(r.customAssetRef)).length,
      exportedCount: results.filter(r => Boolean(r.delivery?.bundleId)).length,
    },
  };
}
