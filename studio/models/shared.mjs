import { randomUUID } from 'node:crypto';
import { getRecord, listRecords, putRecord, fail } from '../db.mjs';
import { capabilityMatrix } from '../modelCapability.mjs';
import { adapterForProtocol, createExecutionLayer } from '../execution/index.mjs';
import { DOUBAO_PROVIDER_PROTOCOL, UNKNOWN_FIELDS } from '../doubao/catalog.mjs';

export const VALID_KINDS = ['language', 'vision', 'image', 'tts'];
export const VALID_PROTOCOLS = ['openai-compatible', 'llama-cpp', 'custom-endpoint', 'cosyvoice-local', 'image-generic', DOUBAO_PROVIDER_PROTOCOL];
export const VALID_CATEGORIES = ['language', 'vision', 'image', 'tts', 'embedding', 'other'];
export const BILLING = ['free', 'paid', 'unknown'];
export const DEFAULT_PARAMS = { temperature: 0.7, topP: 1.0, maxTokens: 2048, timeoutMs: 30000, retries: 1 };

// 只读注册表（不发起网络请求）：供应商/模型登记时用它校验执行适配器是否真的可用。
export const execution = createExecutionLayer();

export function now() { return new Date().toISOString(); }

export function coded(status, code, message, detail = null) {
  return Object.assign(new Error(message), { status, code, detail });
}

export function validateBaseUrl(raw) {
  const url = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!url) throw fail(400, '请填写 Base URL');
  let parsed;
  try { parsed = new URL(url); } catch { throw fail(400, 'Base URL 格式无效'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw fail(400, 'Base URL 必须为正常 HTTP/HTTPS 地址，不含用户名密码');
  }
  return url;
}

/**
 * 统一拼接 OpenAI 兼容端点，避免 /v1、/v1/、/chat/completions、/models 重复。
 */
export function endpointFor(baseUrl, resource) {
  const parsed = new URL(validateBaseUrl(baseUrl));
  let path = parsed.pathname.replace(/\/+$/, '');
  path = path.replace(/\/(chat\/completions|models)$/i, '');
  if (!path) path = '/v1';
  return `${parsed.origin}${path}/${resource}`;
}

export function numberOrNull(value, { integer = false, min = 0 } = {}) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min) return null;
  return integer ? Math.round(number) : number;
}

export function stringList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => String(item ?? '').trim()).filter(Boolean);
}

export function doubaoModelView(record) {
  const doubao = record.custom?.doubao ?? {};
  return {
    cliModelId: doubao.cliModelId ?? record.modelName,
    displayName: record.displayName ?? record.modelName,
    series: doubao.series ?? null,
    seriesSource: doubao.seriesSource ?? null,
    modelVersion: doubao.modelVersion ?? null,
    efforts: doubao.efforts ?? [],
    defaultEffort: doubao.defaultEffort ?? null,
    isDefault: doubao.isDefault === true,
    available: record.available !== false,
    enabled: record.enabled !== false,
    multiplier: doubao.multiplier ?? null,
    multiplierUnit: doubao.multiplierUnit ?? null,
    multiplierSource: doubao.multiplierSource ?? UNKNOWN_FIELDS.multiplier,
    credits: null,
    creditsSource: UNKNOWN_FIELDS.credits,
    unknownFields: doubao.unknownFields ?? UNKNOWN_FIELDS,
    lastSeenAt: record.sourceMeta?.lastSeenAt ?? null,
    unavailableSince: record.unavailableSince ?? null,
  };
}

export function publicProvider(record) {
  if (!record) return null;
  const { apiKeySealed, ...rest } = record;
  const configured = Boolean(apiKeySealed);
  return {
    ...rest,
    adapterId: record.adapterId ?? adapterForProtocol(record.protocol),
    billing: record.billing ?? 'unknown',
    providerType: record.providerType ?? record.kind ?? 'language',
    configured,
    keyLast4: configured ? (record.keyLast4 ?? '') : '',
    credential: { configured, last4: configured ? (record.keyLast4 ?? '') : '', scheme: 'studio-sealed' },
    credentialRef: configured ? 'sealed:studio-settings' : null,
    connection: record.connection ?? { status: 'unknown', ok: null, checkedAt: null, latencyMs: null, error: null },
    supportedInterfaces: record.supportedInterfaces ?? (record.protocol === 'openai-compatible' ? ['openai-chat', 'openai-models'] : []),
    configVersion: Number(record.configVersion ?? 1),
  };
}

/** 模型视图：保留旧字段，追加并列能力矩阵（声明 / 实测 / 未知 / 探测时间）。 */
export function publicModel(db, record) {
  const provider = getRecord(db, 'providers', record.providerId);
  const matrix = capabilityMatrix(record, provider);
  return {
    ...record,
    providerModelName: record.providerModelName ?? record.modelName,
    displayName: record.displayName || record.modelName,
    category: record.category ?? record.kind ?? 'language',
    source: record.source ?? 'manual',
    contextWindowTokens: record.contextWindowTokens ?? null,
    maxOutputTokens: record.maxOutputTokens ?? null,
    configVersion: Number(record.configVersion ?? 1),
    provider: provider ? { id: provider.id, name: provider.name, enabled: Boolean(provider.enabled), baseUrl: provider.baseUrl } : null,
    capabilityMatrix: matrix,
    // 豆包 CLI 模型：附上 CLI 真实倍率（未知即 null）、推理强度与可售状态。
    available: record.available !== false,
    doubao: record.custom?.doubao ? doubaoModelView(record) : null,
  };
}

export function listProviders(db) { return listRecords(db, 'providers').map(publicProvider); }

export function listModels(db, filter = {}) {
  let records = listRecords(db, 'models');
  if (filter.role) records = records.filter(m => m.role === filter.role);
  if (filter.providerId) records = records.filter(m => m.providerId === filter.providerId);
  if (filter.enabled !== undefined) records = records.filter(m => Boolean(m.enabled) === filter.enabled);
  return records.map(record => publicModel(db, record));
}

/** 上游失败归因：限流、超时、上下文超限、鉴权与普通错误分开，便于台账与报告如实标注。 */
export function classifyFailure(error) {
  const status = Number(error?.upstreamStatus ?? 0) || null;
  const text = String(error?.message ?? error);
  if (status === 429) return { kind: 'rate_limited', status, retryable: true };
  if (status === 401 || status === 403) return { kind: 'unauthorized', status, retryable: false };
  if (status === 404) return { kind: 'not_found', status, retryable: false };
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /timed? out|timeout|aborted/i.test(text)) {
    return { kind: 'timeout', status, retryable: true };
  }
  if (status === 400 && /context|too long|too many|max_tokens|exceed/i.test(text)) return { kind: 'context_exceeded', status, retryable: false };
  if (status === 400 && /tool|image|video|content type|unknown variant|not support/i.test(text)) return { kind: 'unsupported_payload', status, retryable: false };
  // 服务端明确回答「该模态不支持」时，即使外壳是 500 也算确定性结论，例如 llama.cpp 的
  // "image input is not supported"；其余 5xx 仍按未证实的故障处理。
  if (/(is not supported|not supported|unsupported|not implemented|not available)/i.test(text)) return { kind: 'unsupported_payload', status, retryable: false };
  return { kind: 'error', status, retryable: false };
}

/** 连接/模型列表错误归因：DNS、拒绝、鉴权、超时、接口格式与普通 HTTP 分开。 */
export function classifyConnectionError(error) {
  const status = Number(error?.upstreamStatus ?? 0) || null;
  const cause = error?.cause?.code ?? error?.code ?? '';
  const text = String(error?.message ?? error);
  if (status === 401 || status === 403) return { kind: 'auth_failed', status, label: '认证失败（密钥无效或无权限）' };
  if (cause === 'ENOTFOUND' || cause === 'EAI_AGAIN' || /getaddrinfo|ENOTFOUND|EAI_AGAIN/i.test(text)) return { kind: 'dns_error', status, label: '域名解析失败' };
  if (cause === 'ECONNREFUSED' || /ECONNREFUSED/i.test(text)) return { kind: 'refused', status, label: '连接被拒绝（服务未启动或端口不对）' };
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /timed? out|timeout|aborted/i.test(text)) return { kind: 'timeout', status, label: '连接超时' };
  if (status) return { kind: 'http_error', status, label: `接口返回 HTTP ${status}` };
  if (/JSON|Unexpected token|parse/i.test(text)) return { kind: 'invalid_response', status, label: '响应不是合法 JSON' };
  return { kind: 'network_error', status, label: '网络或接口异常' };
}

/** 台账：保留实际模型名、角色、档位、上下文、预算、耗时、用量与费用状态（未知即 unknown）。 */
export function recordUsage(db, entry) {
  const record = {
    id: randomUUID(),
    callId: entry.callId ?? randomUUID(),
    projectId: entry.projectId ?? null,
    jobId: entry.jobId ?? null,
    agentRole: entry.agentRole ?? entry.agentKey ?? null,
    agentKey: entry.agentKey ?? entry.agentRole ?? null,
    modelId: entry.modelId ?? null,
    providerId: entry.providerId ?? null,
    providerModelName: entry.providerModelName ?? entry.modelName ?? null,
    modelName: entry.modelName ?? entry.providerModelName ?? null,
    providerName: entry.providerName ?? null,
    providerProtocol: entry.providerProtocol ?? null,
    configSnapshotId: entry.configSnapshotId ?? null,
    role: entry.role ?? null,
    reasoningEffort: entry.reasoningEffort ?? null,
    contextWindow: entry.contextWindow ?? null,
    calls: Number(entry.calls ?? 1),
    modelCalls: Number(entry.modelCalls ?? entry.calls ?? 1),
    toolCalls: Number(entry.toolCalls ?? 0),
    inputTokens: Number(entry.inputTokens ?? 0),
    outputTokens: Number(entry.outputTokens ?? 0),
    totalTokens: Number(entry.totalTokens ?? 0),
    durationMs: Number(entry.durationMs ?? 0),
    status: entry.status ?? 'ok',
    error: entry.error ?? null,
    failure: entry.failure ?? null,
    budget: entry.budget ?? null,
    costUsd: entry.costUsd ?? null,
    costStatus: entry.costStatus ?? 'unknown',
    billingSource: entry.billingSource ?? 'unknown',
    simulated: Boolean(entry.simulated),
    recordedAt: now(),
  };
  putRecord(db, 'usage_log', record.id, record);
  return record;
}

const USAGE_FIELDS = ['modelName', 'providerName', 'role', 'reasoningEffort', 'contextWindow', 'costStatus', 'budget'];

/** 旧台账行没有新字段时显式标缺口，不猜值。 */
export function usageRow(db, row) {
  const missing = USAGE_FIELDS.filter(field => row[field] === undefined || row[field] === null);
  const model = row.modelId ? getRecord(db, 'models', row.modelId) : null;
  const provider = row.providerId ? getRecord(db, 'providers', row.providerId) : null;
  return {
    ...row,
    providerModelName: row.providerModelName ?? row.modelName ?? model?.providerModelName ?? model?.modelName ?? null,
    modelName: row.modelName ?? model?.modelName ?? null,
    providerName: row.providerName ?? provider?.name ?? null,
    role: row.role ?? model?.role ?? null,
    costStatus: row.costStatus ?? (row.costUsd == null ? 'unknown' : 'known'),
    missing: missing.filter(field => !(field === 'modelName' && model?.modelName) && !(field === 'providerName' && provider?.name)),
    completeness: missing.length ? `缺 ${missing.join('、')}` : '完整',
  };
}

/** 台账聚合：未知 token / 未知费用单独计数，绝不把「没记录」算成 0。 */
export function aggregateUsage(rows) {
  const aggregate = rows.reduce((acc, r) => {
    const known = (r.costUsd != null && Number.isFinite(Number(r.costUsd))) || r.costStatus === 'free';
    const tokenKnown = r.tokensComplete === true || ['provider', 'provider_partial'].includes(r.usageSource);
    const tokens = Number(r.totalTokens);
    return {
      calls: acc.calls + Number(r.calls ?? 1),
      modelCalls: acc.modelCalls + Number(r.modelCalls ?? 0),
      toolCalls: acc.toolCalls + Number(r.toolCalls ?? 0),
      totalTokens: tokenKnown && Number.isFinite(tokens) ? (acc.totalTokens ?? 0) + tokens : acc.totalTokens,
      unknownTokenRows: acc.unknownTokenRows + (tokenKnown ? 0 : Number(r.calls ?? 1)),
      durationMs: acc.durationMs + Number(r.durationMs ?? 0),
      knownCostUsd: acc.knownCostUsd + (known ? Number(r.costUsd ?? 0) : 0),
      unknownCostRows: acc.unknownCostRows + (known ? 0 : 1),
      freeRows: acc.freeRows + (r.costStatus === 'free' ? 1 : 0),
      failedRows: acc.failedRows + (r.status && r.status !== 'ok' ? 1 : 0),
      simulatedRows: acc.simulatedRows + (r.simulated ? 1 : 0),
    };
  }, { calls: 0, modelCalls: 0, toolCalls: 0, totalTokens: null, unknownTokenRows: 0, durationMs: 0, knownCostUsd: 0, unknownCostRows: 0, freeRows: 0, failedRows: 0, simulatedRows: 0 });
  aggregate.costStatus = aggregate.unknownCostRows ? (aggregate.freeRows > 0 ? 'partial' : 'unknown') : 'known';
  // 有未知费用时不给出总费用（costUsd=null），只给「已知部分」的 knownCostUsd。
  aggregate.costUsd = aggregate.unknownCostRows ? null : Number(aggregate.knownCostUsd.toFixed(6));
  aggregate.tokensStatus = aggregate.unknownTokenRows ? 'partial' : 'known';
  aggregate.knownTokens = aggregate.totalTokens;
  if (aggregate.unknownTokenRows && rows.length === aggregate.unknownTokenRows) aggregate.totalTokens = null;
  return aggregate;
}

export function usageSnapshot(db, limit = 30) {
  const rows = listRecords(db, 'usage_log');
  return {
    total: rows.length,
    rows: rows.slice(-limit).reverse().map(row => usageRow(db, row)),
    aggregate: aggregateUsage(rows),
  };
}
