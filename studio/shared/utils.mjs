import { fail } from '../db.mjs';

export function now() {
  return new Date().toISOString();
}

export function coded(status, code, message, extra = {}) {
  return Object.assign(fail(status, message), { code, ...extra });
}

export function cleanText(value, maxLen = 2000) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, maxLen);
}

export function nullableText(value, maxLen = 2000) {
  const text = cleanText(value, maxLen);
  return text || null;
}

export function normalizeTags(value, maxItems = 24) {
  const list = Array.isArray(value)
    ? value
    : String(value ?? '').split(/[,，、\s]+/);
  return [...new Set(list.map(t => cleanText(t, 40)).filter(Boolean))].slice(0, maxItems);
}

export function normalizeStringList(value, { maxItems = 40, maxLen = 500 } = {}) {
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

export function nullableFiniteNumber(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function sortDescByTime(items) {
  return items.slice().sort((a, b) =>
    String(b.updatedAt ?? b.createdAt ?? '').localeCompare(String(a.updatedAt ?? a.createdAt ?? '')));
}

export function safeJsonParse(text, fallback = null) {
  if (text === undefined || text === null || text === '') return fallback;
  if (typeof text === 'object') return text;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function parseJsonObjectFromText(text, {
  errorCode = 'KNOWLEDGE_MODEL_OUTPUT_INVALID',
  emptyMessage = '模型返回空内容',
  invalidMessage = '模型未返回可解析的 JSON 结构化拆解结果',
} = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) throw coded(502, errorCode, emptyMessage);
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
    throw coded(502, errorCode, invalidMessage);
  }
}

const DIRECTOR_KNOWLEDGE_MARKER = '【导演知识注入】';

/**
 * 将检索得到的导演知识段落安全拼入 directorInput.brief：
 * - 空注入直接返回原 brief；
 * - 已包含固定 marker 或前 80 字片段时防重复拼接；
 * - 空 brief 不带前导换行；
 * - 严格遵守 maxBriefChars（默认 10000），剩余预算 < 40 字符时跳过拼接，不产生空 marker；
 * - 单次注入上限 1800 字符，超长时按行边界优雅裁剪。
 */
export function injectKnowledgeIntoBrief(brief, promptInjection, { maxBriefChars = 10000 } = {}) {
  const rawBrief = String(brief ?? '');
  if (!promptInjection || !String(promptInjection).trim()) {
    return rawBrief;
  }
  const injection = String(promptInjection).trim();
  const dedupeProbe = injection.slice(0, Math.min(80, injection.length));
  if (rawBrief.includes(DIRECTOR_KNOWLEDGE_MARKER) || (dedupeProbe && rawBrief.includes(dedupeProbe))) {
    return rawBrief;
  }

  const cleanBrief = rawBrief.trim();
  const limit = Number.isFinite(Number(maxBriefChars)) && Number(maxBriefChars) > 0
    ? Math.floor(Number(maxBriefChars))
    : 10000;
  const prefix = cleanBrief
    ? `${cleanBrief}\n\n${DIRECTOR_KNOWLEDGE_MARKER}\n`
    : `${DIRECTOR_KNOWLEDGE_MARKER}\n`;
  const remainingBudget = limit - prefix.length;
  if (remainingBudget < 40) {
    return cleanBrief;
  }

  const snippetBudget = Math.min(1800, remainingBudget);
  let clipped = injection;
  if (clipped.length > snippetBudget) {
    const slice = clipped.slice(0, snippetBudget);
    const lastNewline = slice.lastIndexOf('\n');
    if (lastNewline >= Math.max(40, Math.floor(snippetBudget * 0.5))) {
      clipped = slice.slice(0, lastNewline).trimEnd();
    } else {
      clipped = slice.trimEnd();
    }
  }
  if (!clipped) {
    return cleanBrief;
  }
  return `${prefix}${clipped}`;
}
