/**
 * 豆包 CLI 模型目录归一化（Sprint-4）。
 *
 * 输入只来自 `doubao model list --json` 的真实返回，本模块负责：
 * - 生成稳定且唯一的模型 ID（供应商前缀 + CLI 模型 ID），同名不同版本不会被合并；
 * - 把 CLI 真实给出的字段（名称 / 推理强度 / 是否默认）原样保留；
 * - 把 CLI 没有给出的字段（倍率、积分、上下文、最大输出、视觉能力）显式标成 null，
 *   并记录来源，禁止用网上名单或常见规格补齐。
 */
import { createHash } from 'node:crypto';
import { CLI_EFFORTS } from './cliClient.mjs';

export const DOUBAO_PROVIDER_PROTOCOL = 'doubao-cli';
export const DOUBAO_PROVIDER_NAME = '豆包 CLI（账号积分）';
export const CATALOG_SCHEMA = 'studio.doubao.catalog/1';

/** CLI 明确没有提供的能力/计费字段，这里集中声明来源，便于界面显示“未知原因”。 */
export const UNKNOWN_FIELDS = {
  multiplier: 'not_exposed_by_cli',
  credits: 'not_exposed_by_cli',
  contextWindowTokens: 'not_exposed_by_cli',
  maxOutputTokens: 'not_exposed_by_cli',
  imageInput: 'not_exposed_by_cli',
  videoInput: 'not_exposed_by_cli',
  fileInput: 'not_exposed_by_cli',
  params: 'not_exposed_by_cli',
};

/**
 * 模型系列只用于界面分组，来源标成 derived，不作为能力或计费结论。
 * 例：`DeepSeek V4.1 Flash` → `DeepSeek`；`豆包 2.1 Lite` → `豆包`。
 */
export function deriveSeries(displayName) {
  const name = String(displayName ?? '').trim();
  if (!name) return null;
  const token = name.split(/[\s/]+/)[0];
  return token && token.length <= 24 ? token : null;
}

export function stableModelId(cliModelId) {
  const raw = String(cliModelId ?? '').trim();
  return raw ? `doubao-cli:${raw}` : null;
}

/** 单条目录 → 内部模型描述。未知字段一律 null，不猜。 */
export function normalizeCatalogEntry(entry = {}) {
  const cliModelId = String(entry.id ?? '').trim() || null;
  if (!cliModelId) return null;
  const displayName = String(entry.name ?? '').trim() || cliModelId;
  const efforts = Array.isArray(entry.efforts)
    ? entry.efforts.map(item => String(item)).filter(item => CLI_EFFORTS.includes(item))
    : [];
  const defaultEffort = efforts.includes(String(entry.default_effort)) ? String(entry.default_effort) : null;
  return {
    id: stableModelId(cliModelId),
    cliModelId,
    displayName,
    isDefault: entry.is_default === true,
    efforts,
    defaultEffort,
    series: deriveSeries(displayName),
    seriesSource: 'derived_from_display_name',
    modelVersion: null,
    versionSource: 'not_exposed_by_cli',
    contextWindowTokens: null,
    maxOutputTokens: null,
    multiplier: null,
    multiplierUnit: null,
    billingNote: null,
    creditsBalance: null,
    capabilities: {
      // 出现在 CLI 对话模型目录里 = 该账号可通过 -p 使用；其余能力 CLI 未声明。
      text: true,
      textSource: 'cli_model_catalog',
      imageInput: null,
      videoInput: null,
      fileInput: null,
      tools: null,
      structuredOutput: null,
      streaming: null,
    },
    unknownFields: { ...UNKNOWN_FIELDS },
    raw: {
      id: entry.id ?? null,
      name: entry.name ?? null,
      is_default: entry.is_default ?? null,
      efforts: Array.isArray(entry.efforts) ? entry.efforts : null,
      default_effort: entry.default_effort ?? null,
    },
  };
}

export function normalizeCatalog(models = [], { fetchedAt = new Date().toISOString(), cliVersion = null, source = 'doubao model list --json' } = {}) {
  const normalized = [];
  const rejected = [];
  for (const entry of Array.isArray(models) ? models : []) {
    const model = normalizeCatalogEntry(entry);
    if (model) normalized.push(model);
    else rejected.push({ raw: entry, reason: 'missing_id' });
  }
  const ids = new Set();
  const duplicates = [];
  for (const model of normalized) {
    if (ids.has(model.id)) duplicates.push(model.id);
    ids.add(model.id);
  }
  return {
    schema: CATALOG_SCHEMA,
    source,
    fetchedAt,
    cliVersion,
    count: normalized.length,
    models: normalized,
    rejected,
    duplicates,
    // 目录本身不提供倍率/积分，明确标注，避免界面把“未知”显示成 0 或 1×。
    multiplierAvailable: false,
    creditsAvailable: false,
    note: '倍率、积分余额、上下文与视觉能力未由 CLI 提供，界面按“未知”展示',
  };
}

/** 目录指纹：同一次同步结果可复现，用于判断“倍率/模型是否有变化”。 */
export function catalogFingerprint(catalog) {
  const core = (catalog?.models ?? []).map(model => ({
    id: model.id,
    name: model.displayName,
    efforts: model.efforts,
    defaultEffort: model.defaultEffort,
    isDefault: model.isDefault,
  })).sort((a, b) => a.id.localeCompare(b.id));
  return createHash('sha256').update(JSON.stringify(core)).digest('hex').slice(0, 24);
}

/**
 * 差异：新增 / 变更 / 消失。消失的模型不删除记录，只标记 unavailable（由调用方决定）。
 */
export function diffCatalog(previousModels = [], catalog = {}) {
  const next = new Map((catalog.models ?? []).map(model => [model.id, model]));
  const added = [];
  const changed = [];
  const unchanged = [];
  for (const model of catalog.models ?? []) {
    const before = previousModels.find(item => item.id === model.id || item.cliModelId === model.cliModelId);
    if (!before) { added.push(model); continue; }
    const effortChanged = JSON.stringify(before.efforts ?? null) !== JSON.stringify(model.efforts ?? null);
    const nameChanged = (before.displayName ?? null) !== model.displayName;
    if (effortChanged || nameChanged) changed.push({ id: model.id, name: model.displayName, before: { name: before.displayName ?? null, efforts: before.efforts ?? null }, after: { name: model.displayName, efforts: model.efforts ?? null } });
    else unchanged.push(model);
  }
  const missing = previousModels.filter(item => !next.has(item.id) && !next.has(stableModelId(item.cliModelId ?? '')));
  return { added, changed, unchanged, missing };
}

/** 脱敏样本：目录本身不含账号信息；这里再剔除任何运行期请求 ID / 日志字段。 */
export function sanitizeCatalogSample(catalog) {
  return {
    schema: catalog.schema,
    source: catalog.source,
    fetchedAt: catalog.fetchedAt,
    cliVersion: catalog.cliVersion,
    count: catalog.count,
    multiplierAvailable: catalog.multiplierAvailable,
    creditsAvailable: catalog.creditsAvailable,
    note: catalog.note,
    models: (catalog.models ?? []).map(model => ({
      id: model.cliModelId,
      name: model.displayName,
      is_default: model.isDefault,
      efforts: model.efforts,
      default_effort: model.defaultEffort,
    })),
  };
}
