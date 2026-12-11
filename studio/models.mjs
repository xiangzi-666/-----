import { randomUUID, createHash } from 'node:crypto';
import { request } from './pipeline.mjs';
import {
  getRecord, listRecords, putRecord, fail,
  AGENT_KEYS, MODEL_ROLES,
} from './db.mjs';
import {
  PROBE_SCHEMA, PROBE_SET, ROLE_REQUIREMENTS, ROLE_PROFILES, roleProfile,
  probeFingerprint, capabilityMatrix, requestBodyFor, probeItemsOf, effortLevelsOf,
} from './modelCapability.mjs';
import { PROBE_PNG_RED_DATA_URL, PROBE_PNG_BLUE_DATA_URL, PROBE_MP4_DATA_URL } from './probeMedia.mjs';
import { adapterForProtocol, createExecutionLayer } from './execution/index.mjs';
import { bridgeBaseUrl, bridgeStatus, bridgeCatalog, bridgeHealth, describeBridgeFailure, readBridgeToken } from './doubao/client.mjs';
import { DOUBAO_PROVIDER_PROTOCOL, DOUBAO_PROVIDER_NAME, diffCatalog, catalogFingerprint, UNKNOWN_FIELDS } from './doubao/catalog.mjs';

const VALID_KINDS = ['language', 'vision', 'image', 'tts'];
const VALID_PROTOCOLS = ['openai-compatible', 'llama-cpp', 'custom-endpoint', 'cosyvoice-local', 'image-generic', DOUBAO_PROVIDER_PROTOCOL];
const VALID_CATEGORIES = ['language', 'vision', 'image', 'tts', 'embedding', 'other'];
const BILLING = ['free', 'paid', 'unknown'];
const DEFAULT_PARAMS = { temperature: 0.7, topP: 1.0, maxTokens: 2048, timeoutMs: 30000, retries: 1 };

// 只读注册表（不发起网络请求）：供应商/模型登记时用它校验执行适配器是否真的可用。
const execution = createExecutionLayer();

function now() { return new Date().toISOString(); }

/** MCP 检测涉及的条目：只用这次真实探测覆盖，其余既有条目原样保留。 */
const MCP_PROBE_ITEMS = [
  ['mcpClient', 'MCP 客户端（ACP stdio）'],
  ['mcpTools', 'MCP 工具目录'],
  ['mcpToolCall', 'MCP 工具调用'],
  ['text', '文本生成'],
];

export function mergeMcpProbeItems(model, probe, testedAt) {
  const ids = new Set(MCP_PROBE_ITEMS.map(([id]) => id));
  const kept = [...probeItemsOf(model.probe).values()].filter((item) => !ids.has(item.id));
  const fresh = MCP_PROBE_ITEMS.map(([id, label]) => {
    const ok = probe.capabilities?.[id] === true;
    return {
      id,
      label,
      status: ok ? 'supported' : 'unsupported',
      detail: probe.details?.[id] ?? (ok ? null : '本次真实探测未取得证据'),
      testedAt,
      source: 'mcp-probe',
    };
  });
  return [...kept, ...fresh];
}

function coded(status, code, message, detail = null) {
  return Object.assign(new Error(message), { status, code, detail });
}

function validateBaseUrl(raw) {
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
 * 例：
 *   http://h:18080            -> http://h:18080/v1/models
 *   http://h:18080/v1         -> http://h:18080/v1/models
 *   http://h:18080/v1/        -> http://h:18080/v1/models
 *   http://h:18080/v1/chat/completions -> http://h:18080/v1/models
 *   http://h:18080/api        -> http://h:18080/api/models
 */
export function endpointFor(baseUrl, resource) {
  const parsed = new URL(validateBaseUrl(baseUrl));
  let path = parsed.pathname.replace(/\/+$/, '');
  path = path.replace(/\/(chat\/completions|models)$/i, '');
  if (!path) path = '/v1';
  return `${parsed.origin}${path}/${resource}`;
}

function publicProvider(record) {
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
function publicModel(db, record) {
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

function listProviders(db) { return listRecords(db, 'providers').map(publicProvider); }
function listModels(db, filter = {}) {
  let records = listRecords(db, 'models');
  if (filter.role) records = records.filter(m => m.role === filter.role);
  if (filter.providerId) records = records.filter(m => m.providerId === filter.providerId);
  if (filter.enabled !== undefined) records = records.filter(m => Boolean(m.enabled) === filter.enabled);
  return records.map(record => publicModel(db, record));
}

/* ───────────────────────── 豆包 CLI（Sprint-4） ───────────────────────── */

export function isDoubaoProvider(provider) {
  return provider?.protocol === DOUBAO_PROVIDER_PROTOCOL;
}

/** 豆包 CLI 只有一个供应来源：按协议查，不用固定 UUID 猜。 */
export function findDoubaoProvider(db) {
  return listRecords(db, 'providers').find(provider => isDoubaoProvider(provider) && !provider.archived) ?? null;
}

/** 供应来源的 baseUrl 指向宿主桥接的 OpenAI 兼容前缀（内部使用，不要求用户填写）。 */
function doubaoProviderBaseUrl() {
  return `${bridgeBaseUrl()}/v1`;
}

/**
 * 建立/修复豆包 CLI 供应来源：不写 API Key，不要求 Base URL。
 * 连接前先体检桥接、CLI 版本与登录状态，任一项不满足就明确失败，不登记假来源。
 */
async function ensureDoubaoProvider(db, { name = DOUBAO_PROVIDER_NAME, sealer = null } = {}) {
  const health = await bridgeHealth();
  if (!health.reachable) {
    throw coded(503, 'DOUBAO_BRIDGE_UNREACHABLE', `豆包 CLI 宿主桥接不可达（${health.baseUrl ?? bridgeBaseUrl()}）：${health.error ?? '未响应'}。请先在宿主机启动 studio/doubao/bridge.mjs。`);
  }
  let status;
  try {
    status = await bridgeStatus();
  } catch (error) {
    throw coded(error.httpStatus === 401 ? 409 : 503, error.code ?? 'DOUBAO_BRIDGE_ERROR', `无法读取豆包 CLI 状态：${describeBridgeFailure(error)}`);
  }
  if (!status?.cli?.found) throw coded(503, 'DOUBAO_CLI_NOT_INSTALLED', '宿主机没有检测到豆包 CLI，请先安装后重试');
  if (status.auth?.loggedIn !== true) throw coded(409, 'DOUBAO_CLI_NOT_LOGGED_IN', '豆包 CLI 未登录：需要账号本人执行 doubao login 扫码登录后重试');

  const existing = findDoubaoProvider(db);
  const baseUrl = doubaoProviderBaseUrl();
  // 桥接令牌只在本机 .studio-runtime/doubao.key 里；把它当作“供应商密钥”密封保存，
  // 供能力探测 / 导演复核 / pipeline.chat 这些只会带 Bearer 的调用方使用。
  const bridgeToken = await readBridgeToken();
  const sealedBridge = sealer ? sealer.seal(bridgeToken) : '';
  const keyLast4 = bridgeToken.slice(-4);
  if (existing) {
    const next = {
      ...existing,
      baseUrl,
      enabled: true,
      adapterId: 'doubao-cli',
      apiKeySealed: sealedBridge || existing.apiKeySealed,
      keyLast4,
      cli: {
        version: status.cli.version ?? null,
        installedPath: status.cli.exe ?? null,
        loggedInAt: status.auth.checkedAt ?? now(),
        accountHint: status.auth.accountHint ?? null,
      },
      connection: {
        status: 'ok', ok: true, checkedAt: now(), latencyMs: null, error: null,
        errorKind: null, httpStatus: 200, modelsCount: status.catalog?.count ?? null, shape: 'doubao-cli',
      },
      updatedAt: now(),
    };
    putRecord(db, 'providers', existing.id, next);
    return { provider: next, created: false, status };
  }
  const record = {
    id: randomUUID(),
    name,
    kind: 'language',
    providerType: 'language',
    protocol: DOUBAO_PROVIDER_PROTOCOL,
    adapterId: 'doubao-cli',
    adapterConfig: { timeoutMs: 180000, permissionMode: 'ask_risky', maxConcurrency: 2 },
    baseUrl,
    apiKeySealed: sealedBridge,
    keyLast4,
    // 豆包账号按积分计费；倍率与余额 CLI 未提供，只能记 unknown。
    billing: 'unknown',
    billingNote: '账号积分计费；CLI 未提供倍率与余额查询接口，系统不推算单价',
    enabled: true,
    note: '豆包 CLI 账号积分来源：模型目录与执行均经宿主桥接，不使用 API Key',
    supportedInterfaces: ['doubao-cli-catalog', 'openai-chat-shim'],
    cli: {
      version: status.cli.version ?? null,
      installedPath: status.cli.exe ?? null,
      loggedInAt: status.auth.checkedAt ?? now(),
      accountHint: status.auth.accountHint ?? null,
    },
    connection: {
      status: 'ok', ok: true, checkedAt: now(), latencyMs: null, error: null,
      errorKind: null, httpStatus: 200, modelsCount: status.catalog?.count ?? null, shape: 'doubao-cli',
    },
    catalogSync: { lastSyncAt: null, lastSuccessAt: null, fingerprint: null, count: null, stale: true, error: null },
    configVersion: 1,
    createdAt: now(), updatedAt: now(),
  };
  putRecord(db, 'providers', record.id, record);
  return { provider: record, created: true, status };
}

function doubaoModelView(record) {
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

/**
 * 模型目录同步（豆包）：新增 / 更新 / 下架标记，不删除、不改名、不自动换模型。
 * CLI 断开或同步失败时保留上次目录并标 stale，历史用量与绑定不受影响。
 */
async function syncDoubaoCatalog(db, provider, { refresh = true, defaultRole = 'reviewer' } = {}) {
  if (!MODEL_ROLES.includes(defaultRole)) throw fail(400, '默认角色无效');
  let catalog;
  try {
    catalog = await bridgeCatalog({ refresh });
  } catch (error) {
    const next = {
      ...provider,
      catalogSync: {
        ...(provider.catalogSync ?? {}),
        lastSyncAt: now(),
        stale: true,
        error: { code: error.code ?? 'DOUBAO_CATALOG_FAILED', message: describeBridgeFailure(error), at: now() },
      },
      connection: { ...(provider.connection ?? {}), ok: false, status: 'error', checkedAt: now(), error: describeBridgeFailure(error) },
      updatedAt: now(),
    };
    putRecord(db, 'providers', provider.id, next);
    // 关键：不删除已登记模型，也不清空角色绑定。
    throw coded(error.httpStatus && error.httpStatus >= 400 ? 502 : 503, error.code ?? 'DOUBAO_CATALOG_FAILED', `豆包 CLI 模型目录同步失败：${describeBridgeFailure(error)}（已保留上次成功目录并标记过期）`);
  }

  const existing = listRecords(db, 'models').filter(model => model.providerId === provider.id);
  const existingWithCli = existing.map(model => ({
    id: model.id,
    cliModelId: model.custom?.doubao?.cliModelId ?? model.modelName,
    displayName: model.displayName ?? model.modelName,
    efforts: model.custom?.doubao?.efforts ?? null,
  }));
  const diff = diffCatalog(existingWithCli, catalog);
  const created = [];
  const updated = [];
  const unavailable = [];

  for (const entry of catalog.models) {
    const found = existing.find(model => (model.custom?.doubao?.cliModelId ?? model.modelName) === entry.cliModelId);
    const doubaoMeta = {
      cliModelId: entry.cliModelId,
      efforts: entry.efforts,
      defaultEffort: entry.defaultEffort,
      isDefault: entry.isDefault,
      series: entry.series,
      seriesSource: entry.seriesSource,
      multiplier: null,
      multiplierUnit: null,
      multiplierSource: UNKNOWN_FIELDS.multiplier,
      modelVersion: null,
      versionSource: entry.versionSource,
      unknownFields: UNKNOWN_FIELDS,
      capabilitiesDeclaredBy: 'cli_catalog+protocol',
    };
    if (found) {
      const next = {
        ...found,
        displayName: found.displayName && found.displayName !== (found.sourceMeta?.catalogName ?? '') ? found.displayName : entry.displayName,
        available: true,
        unavailableSince: null,
        paramSupport: { ...(found.paramSupport ?? {}), reasoningEffort: true, efforts: entry.efforts, defaultEffort: entry.defaultEffort },
        custom: { ...(found.custom ?? {}), doubao: doubaoMeta },
        sourceMeta: {
          ...(found.sourceMeta ?? {}),
          lastSeenAt: now(),
          catalogName: entry.displayName,
          shape: 'doubao-cli',
          raw: entry.raw,
        },
        updatedAt: now(),
        configVersion: Number(found.configVersion ?? 1) + 1,
      };
      // CLI 改名只同步展示名，模型 ID 与绑定不动。
      if (next.displayName !== found.displayName || JSON.stringify(next.custom) !== JSON.stringify(found.custom) || found.available === false) {
        putRecord(db, 'models', found.id, next);
        updated.push({ modelId: found.id, cliModelId: entry.cliModelId, name: next.displayName });
      }
    } else {
      const record = {
        id: randomUUID(),
        providerId: provider.id,
        // modelName 必须是 CLI `--model` 接受的真实 ID，展示名另存。
        modelName: entry.cliModelId,
        providerModelName: entry.cliModelId,
        displayName: entry.displayName,
        role: defaultRole,
        category: 'language',
        capabilities: {
          text: true,
          image: false,
          multimodal: false,
          // CLI 没有 OpenAI tools 协议：这里是协议级事实，不是猜测。
          tools: false,
          toolResult: false,
          // 仅提示词级 JSON，原生 response_format 未声明。
          structuredOutput: false,
          jsonPrompt: true,
          streaming: false,
          imageInput: false,
          videoInput: false,
        },
        params: { ...DEFAULT_PARAMS, timeoutMs: 180000, retries: 0 },
        paramSupport: { reasoningEffort: true, efforts: entry.efforts, defaultEffort: entry.defaultEffort },
        modelVersion: null,
        contextWindowTokens: null,
        maxOutputTokens: null,
        enabled: true,
        available: true,
        source: 'doubao-cli-catalog',
        sourceMeta: { firstSeenAt: now(), lastSeenAt: now(), shape: 'doubao-cli', catalogName: entry.displayName, raw: entry.raw },
        custom: { doubao: doubaoMeta, billing: { model: 'account-credits', multiplier: null, source: UNKNOWN_FIELDS.multiplier } },
        configVersion: 1,
        probe: { ok: null, latencyMs: null, detail: null, testedAt: null },
        createdAt: now(), updatedAt: now(),
      };
      putRecord(db, 'models', record.id, record);
      existing.push(record);
      created.push({ modelId: record.id, cliModelId: entry.cliModelId, name: entry.displayName });
    }
  }

  // 目录里没有返回的模型：标记不可用，保留记录与绑定，明确要求人工重新选择。
  for (const model of existing) {
    const cliId = model.custom?.doubao?.cliModelId ?? model.modelName;
    if (catalog.models.some(entry => entry.cliModelId === cliId)) continue;
    if (model.available === false) continue;
    const next = {
      ...model,
      available: false,
      unavailableSince: now(),
      updatedAt: now(),
      configVersion: Number(model.configVersion ?? 1) + 1,
    };
    putRecord(db, 'models', model.id, next);
    unavailable.push({ modelId: model.id, cliModelId: cliId, name: model.displayName });
  }

  const fingerprint = catalogFingerprint(catalog);
  const nextProvider = {
    ...provider,
    baseUrl: doubaoProviderBaseUrl(),
    cli: {
      ...(provider.cli ?? {}),
      version: catalog.cliVersion ?? provider.cli?.version ?? null,
    },
    connection: { ...(provider.connection ?? {}), ok: true, status: 'ok', checkedAt: now(), modelsCount: catalog.count, shape: 'doubao-cli' },
    catalogSync: {
      lastSyncAt: now(),
      lastSuccessAt: now(),
      fingerprint,
      previousFingerprint: provider.catalogSync?.fingerprint ?? null,
      count: catalog.count,
      stale: false,
      error: null,
      // 倍率变化：CLI 未提供倍率，这里如实记录“无可比字段”。
      multiplierComparison: 'cli_not_exposed',
    },
    updatedAt: now(),
  };
  putRecord(db, 'providers', provider.id, nextProvider);
  return {
    providerId: provider.id,
    shape: 'doubao-cli',
    count: catalog.count,
    created, updated, unavailable,
    changed: diff.changed,
    unchanged: diff.unchanged.length,
    multiplierAvailable: false,
    fingerprint,
    note: '倍率/积分未由 CLI 提供，未做任何推算；下架模型只标记不可用，记录与绑定保留',
  };
}

export function getBinding(db, agentKey) {
  const record = getRecord(db, 'agent_bindings', agentKey);
  if (!record) {
    return { id: agentKey, agentKey, modelId: null, enabled: true, configVersion: 0, updatedAt: null, params: {}, budget: null, requiredCapabilities: [], optionalCapabilities: [], lastVerification: null };
  }
  return {
    ...record,
    agentKey,
    enabled: record.enabled !== false,
    configVersion: Number(record.configVersion ?? 1),
    params: record.params ?? {},
    requiredCapabilities: Array.isArray(record.requiredCapabilities) ? record.requiredCapabilities : [],
    optionalCapabilities: Array.isArray(record.optionalCapabilities) ? record.optionalCapabilities : [],
  };
}

export function resolveModelDetailed(db, sealer, modelId) {
  if (!modelId) return { model: null, provider: null, key: '', problem: { code: 'MODEL_ID_MISSING', status: 409, message: '没有选择模型' } };
  const model = getRecord(db, 'models', modelId);
  if (!model) return { model: null, provider: null, key: '', problem: { code: 'MODEL_NOT_FOUND', status: 409, message: `模型 ${modelId} 不存在` } };
  if (model.archived) return { model, provider: null, key: '', problem: { code: 'MODEL_DISABLED', status: 409, message: `模型「${model.displayName || model.modelName}」已归档停用` } };
  if (!model.enabled) return { model, provider: null, key: '', problem: { code: 'MODEL_DISABLED', status: 409, message: `模型「${model.displayName || model.modelName}」已停用` } };
  // 来源目录里已下架/不可用：明确要求重新选择，绝不静默换模型。
  if (model.available === false) {
    return {
      model, provider: null, key: '',
      problem: {
        code: 'MODEL_UNAVAILABLE', status: 409,
        message: `模型「${model.displayName || model.modelName}」已从 CLI 模型目录中下架或不可用（${model.unavailableSince ?? '时间未知'}）。请刷新模型目录后重新选择，系统不会自动切换到其他模型。`,
      },
    };
  }
  const provider = getRecord(db, 'providers', model.providerId);
  if (!provider) return { model, provider: null, key: '', problem: { code: 'PROVIDER_NOT_FOUND', status: 409, message: '模型所属供应商不存在' } };
  if (provider.archived) return { model, provider, key: '', problem: { code: 'PROVIDER_DISABLED', status: 409, message: `供应商「${provider.name}」已归档停用` } };
  if (!provider.enabled) return { model, provider, key: '', problem: { code: 'PROVIDER_DISABLED', status: 409, message: `供应商「${provider.name}」已停用` } };
  return { model, provider, key: provider.apiKeySealed ? sealer.open(provider.apiKeySealed) : '', problem: null };
}

export function resolveModel(db, sealer, modelId) {
  const resolved = resolveModelDetailed(db, sealer, modelId);
  return resolved.problem ? null : resolved;
}

function capabilityGaps(matrix, extraRequired, extraOptional) {
  const rows = new Map(matrix.items.map(item => [item.id, item]));
  // 多策略角色（导演）：取缺口最少的那条策略作为展示口径，任一策略满足即无角色侧缺口。
  const roleGaps = Array.isArray(matrix.strategies) && matrix.strategies.length
    ? [...matrix.strategies].sort((a, b) => a.gaps.length - b.gaps.length)[0].gaps
    : matrix.gaps;
  const gaps = roleGaps.map(gap => ({ ...gap, source: gap.source ?? 'role' }));
  for (const id of [...extraRequired, ...extraOptional]) {
    const row = rows.get(id);
    const required = extraRequired.includes(id);
    if (!row) {
      if (required) gaps.push({ id, label: id, status: 'unknown', statusLabel: '未知（未探测）', source: 'binding' });
      continue;
    }
    if (required && row.status !== 'verified') {
      if (!gaps.some(gap => gap.id === id)) gaps.push({ id, label: row.label, status: row.status, statusLabel: row.statusLabel, source: 'binding' });
    }
  }
  return gaps;
}

function describeGaps(gaps) {
  return gaps.map(gap => `${gap.label}（${gap.statusLabel}）`).join('、');
}

/**
 * 解析某个业务角色本次任务应使用的模型配置。
 * 严格模式（默认）：无绑定、模型/供应商停用、角色不匹配、能力未实测，一律抛出带原因的错误；
 * 绝不从其他角色或其他模型静默回退。
 */
export function resolveAgentConfig(db, sealer, agentKey, override, { requireReady = true } = {}) {
  if (!AGENT_KEYS.includes(agentKey)) throw coded(400, 'AGENT_KEY_INVALID', `未知业务角色 ${agentKey}`);
  // 任务级覆盖：兼容旧的「只传 modelId 字符串」与新的 { modelId, reasoningEffort } 对象。
  const overrideModelId = typeof override === 'string' ? override : (override?.modelId ?? null);
  const overrideEffort = override && typeof override === 'object'
    ? (override.reasoningEffort ?? override.effort ?? null)
    : null;
  const binding = getBinding(db, agentKey);
  const profile = roleProfile(agentKey);
  if (!binding.enabled && !overrideModelId) {
    throw coded(409, 'MODEL_BINDING_DISABLED', `角色「${profile.label}」的模型绑定已停用`);
  }
  const modelId = overrideModelId || binding.modelId;
  if (!modelId) {
    throw coded(409, 'MODEL_BINDING_MISSING', `角色「${profile.label}」没有绑定模型。请在“模型与 Agent 管理”为该角色选择一个已探测的模型。`, { agentKey, role: agentKey });
  }
  const resolved = resolveModelDetailed(db, sealer, modelId);
  if (resolved.problem) {
    throw coded(resolved.problem.status, resolved.problem.code, `角色「${profile.label}」无法使用模型：${resolved.problem.message}`, { agentKey, modelId });
  }
  const { model, provider, key } = resolved;
  const providerModelName = model.providerModelName ?? model.modelName;
  // 模型不再专属于某个角色：只按本次调用角色的能力契约判定，角色不一致不再阻断。
  const matrix = capabilityMatrix(model, provider, { role: agentKey });
  const extraRequired = binding.requiredCapabilities ?? [];
  const extraOptional = binding.optionalCapabilities ?? [];
  const gaps = capabilityGaps(matrix, extraRequired, extraOptional);
  // 双执行策略：有策略矩阵时按「是否有一条策略被真实探测满足」判定，
  // 不再要求模型同时具备原生 tools 能力（豆包 CLI 的能力在 MCP 一侧）。
  const strategyAware = Array.isArray(matrix.strategies) && matrix.strategies.length > 0;
  const strategyMissing = strategyAware && !matrix.satisfiedStrategy;
  const effectiveGaps = strategyAware
    ? (strategyMissing ? [...matrix.strategies].sort((a, b) => a.gaps.length - b.gaps.length)[0].gaps : [])
    : gaps;
  if (requireReady && (strategyAware ? strategyMissing : gaps.length)) {
    throw coded(409, 'MODEL_CAPABILITY_UNVERIFIED',
      `角色「${profile.label}」绑定的模型「${model.displayName || providerModelName}」缺少实测能力：${describeGaps(effectiveGaps)}。请在该模型上重新运行能力探测，或改绑其他模型。`,
      { agentKey, modelId, gaps: effectiveGaps, probeState: matrix.probe.state, probeReasons: matrix.probe.reasons, strategies: matrix.strategies });
  }
  const params = { ...DEFAULT_PARAMS, ...(model.params ?? {}), ...(binding.params ?? {}) };
  const efforts = effortLevelsOf(model);
  // 任务级推理强度只覆盖本次调用，不写回角色绑定；档位不在模型声明范围内直接拒绝，
  // 避免界面显示与实际执行参数不一致。
  const effectiveEffort = overrideEffort ?? params.effort ?? params.reasoningEffort ?? null;
  if (overrideEffort) {
    if (!efforts.supported) {
      throw coded(400, 'MODEL_EFFORT_UNSUPPORTED', `模型「${model.displayName || providerModelName}」不提供推理强度档位，不能指定 ${overrideEffort}`, { agentKey, modelId });
    }
    if (efforts.levels.length && !efforts.levels.includes(overrideEffort)) {
      throw coded(400, 'MODEL_EFFORT_INVALID', `模型「${model.displayName || providerModelName}」不支持推理强度 ${overrideEffort}（可选：${efforts.levels.join('/')}）`, { agentKey, modelId, levels: efforts.levels });
    }
    params.effort = overrideEffort;
    params.reasoningEffort = overrideEffort;
  }
  const mapped = requestBodyFor(model, params);
  return {
    url: provider.baseUrl,
    model: providerModelName,
    key,
    modelId: model.id,
    providerId: provider.id,
    providerName: provider.name,
    providerProtocol: provider.protocol,
    adapterId: provider.adapterId ?? adapterForProtocol(provider.protocol),
    providerModelName,
    modelName: model.modelName,
    modelVersion: model.modelVersion ?? null,
    agentRole: agentKey,
    role: agentKey,
    configVersion: binding.configVersion || 1,
    bindingVersion: binding.configVersion || 1,
    modelConfigVersion: Number(model.configVersion ?? 1),
    capabilities: model.capabilities ?? null,
    capabilitySummary: matrix.summary,
    probe: { state: matrix.probe.state, testedAt: matrix.probe.testedAt, fingerprint: matrix.probe.recordedFingerprint, schema: matrix.probe.probeSchema ?? PROBE_SCHEMA },
    params,
    body: mapped.body,
    paramsApplied: mapped.applied,
    paramsSkipped: mapped.skipped,
    timeoutMs: Number(params.timeoutMs ?? 0) || 30000,
    contextWindowTokens: model.contextWindowTokens ?? null,
    maxOutputTokens: model.maxOutputTokens ?? null,
    budget: binding.budget ?? null,
    requiredCapabilities: [...profile.required, ...extraRequired],
    optionalCapabilities: [...profile.optional, ...extraOptional],
    gaps: effectiveGaps,
    // 执行策略由真实探测结果决定，绑定上的人工选择只在探测未覆盖时兜底。
    executionStrategy: matrix.satisfiedStrategy ?? binding.executionStrategy ?? null,
    strategies: matrix.strategies ?? [],
    doubao: model.custom?.doubao ?? null,
    efforts,
    effectiveEffort,
    effortApplied: Boolean(overrideEffort),
    override: { modelId: overrideModelId ?? null, reasoningEffort: overrideEffort },
  };
}

/** 任务开始时冻结的模型配置快照（不含密钥），用于事后复现与审计。 */
export function freezeModelSnapshot(config) {
  const core = {
    schema: 'model-config-snapshot/1',
    agentRole: config.agentRole ?? config.role ?? null,
    providerId: config.providerId ?? null,
    providerName: config.providerName ?? null,
    modelId: config.modelId ?? null,
    providerModelName: config.providerModelName ?? config.model ?? null,
    modelName: config.modelName ?? config.model ?? null,
    modelVersion: config.modelVersion ?? null,
    baseUrl: config.url ?? config.baseUrl ?? null,
    configVersion: config.configVersion ?? config.bindingVersion ?? null,
    modelConfigVersion: config.modelConfigVersion ?? null,
    // 任务级覆盖也要进快照：历史任务必须能复现「当时用的是哪个档位」。
    reasoningEffort: config.effectiveEffort ?? null,
    effortSource: config.effortApplied ? 'task-override' : 'binding-default',
    params: config.params ?? null,
    paramsApplied: config.paramsApplied ?? null,
    paramsSkipped: config.paramsSkipped ?? null,
    capabilities: config.capabilities ?? null,
    probe: config.probe ?? null,
    budget: config.budget ?? null,
  };
  // frozenAt 是审计元数据，不参与身份；同一配置必须得到同一 hash。
  const hash = createHash('sha256').update(JSON.stringify(core)).digest('hex').slice(0, 32);
  return { ...core, configSnapshotId: hash, frozenAt: now(), hash };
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
function usageRow(db, row) {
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

function numberOrNull(value, { integer = false, min = 0 } = {}) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min) return null;
  return integer ? Math.round(number) : number;
}

function stringList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => String(item ?? '').trim()).filter(Boolean);
}

/**
 * 拉取并解析供应商模型目录。兼容：
 * - OpenAI: { object:'list', data:[{id,...}] }
 * - llama.cpp / Ollama 兼容: { models:[{name|model, meta:{n_ctx}, architecture:{input_modalities}}] }
 * - 裸数组: ['model-a', {id:'model-b'}]
 * 结构不合法时抛 MODEL_LIST_INVALID，不返回空数组冒充“没有模型”。
 */
export async function fetchModelCatalog(provider, key, { timeoutMs } = {}) {
  const url = endpointFor(provider.baseUrl, 'models');
  const headers = key ? { authorization: `Bearer ${key}` } : {};
  const timeout = Math.min(30000, Math.max(3000, Number(timeoutMs ?? provider.timeoutMs ?? 10000) || 10000));
  let response;
  try {
    response = await request(url, { headers, timeout });
  } catch (error) {
    const classified = classifyConnectionError(error);
    throw coded(classified.status && classified.status >= 400 ? 502 : 502, `PROVIDER_${classified.kind.toUpperCase()}`, `${classified.label}：${String(error.message ?? error).slice(0, 300)}`, classified);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw coded(502, 'PROVIDER_INVALID_RESPONSE', `模型列表不是合法 JSON（HTTP ${response.status}）`);
  }
  let raw;
  let shape;
  if (Array.isArray(payload)) { raw = payload; shape = 'array'; }
  else if (Array.isArray(payload?.data)) { raw = payload.data; shape = 'data'; }
  else if (Array.isArray(payload?.models)) { raw = payload.models; shape = 'models'; }
  else throw coded(502, 'PROVIDER_INVALID_RESPONSE', '模型列表结构不合法：缺少 data[] 或 models[] 数组');
  const models = [];
  for (const item of raw) {
    let name = '';
    let contextWindowTokens = null;
    let maxOutputTokens = null;
    let inputModalities = [];
    let rawMeta = null;
    if (typeof item === 'string') {
      name = item.trim();
    } else if (item && typeof item === 'object') {
      name = String(item.id ?? item.name ?? item.model ?? '').trim();
      contextWindowTokens = numberOrNull(
        item.meta?.n_ctx ?? item.context_length ?? item.context_window ?? item.max_context_length ?? item.max_input_tokens,
        { integer: true, min: 1 },
      );
      maxOutputTokens = numberOrNull(item.max_output_tokens ?? item.max_completion_tokens, { integer: true, min: 1 });
      inputModalities = stringList(item.architecture?.input_modalities ?? item.input_modalities);
      if (!inputModalities.length && Array.isArray(item.capabilities)) {
        inputModalities = item.capabilities.map(cap => cap === 'vision' ? 'image' : cap).filter(cap => ['text', 'image', 'video', 'audio'].includes(cap));
      }
      rawMeta = { object: item.object ?? null, owned_by: item.owned_by ?? null, capabilities: item.capabilities ?? null };
    }
    if (!name) throw coded(502, 'MODEL_LIST_INVALID', '模型列表包含缺少 id/name/model 的条目，已拒绝导入');
    models.push({ name, contextWindowTokens, maxOutputTokens, inputModalities, rawMeta });
  }
  return { available: true, shape, count: models.length, models, url };
}

function categoryFor(entry, fallback = 'language') {
  if (entry.inputModalities?.includes('image')) return 'vision';
  return VALID_CATEGORIES.includes(fallback) ? fallback : 'language';
}

function modelCapabilitiesFor(entry) {
  const hasImage = entry.inputModalities?.includes('image');
  return {
    text: true,
    image: hasImage,
    multimodal: hasImage,
    tools: null,
    toolResult: null,
    structuredOutput: null,
    jsonPrompt: null,
    streaming: null,
    imageInput: hasImage ? true : null,
    videoInput: entry.inputModalities?.includes('video') ? true : null,
  };
}

async function testProviderConnection(provider, key, { modelName = '', timeoutMs } = {}) {
  const started = Date.now();
  const checkedAt = now();
  let catalog = null;
  let error = null;
  try {
    catalog = await fetchModelCatalog(provider, key, { timeoutMs });
  } catch (caught) {
    error = caught;
  }
  let chat = { attempted: false, ok: null, detail: '未发送对话探测' };
  if (!error && modelName && provider.protocol === 'openai-compatible') {
    chat = { attempted: true, ok: false, detail: '' };
    try {
      const response = await request(endpointFor(provider.baseUrl, 'chat/completions'), {
        data: { model: modelName, messages: [{ role: 'user', content: '仅回复 OK' }], max_tokens: 2, temperature: 0 },
        headers: key ? { authorization: `Bearer ${key}` } : {},
        timeout: Math.min(20000, Math.max(5000, Number(timeoutMs ?? 15000) || 15000)),
      });
      const payload = await response.json().catch(() => ({}));
      const text = payload.choices?.[0]?.message?.content ?? '';
      chat = { attempted: true, ok: text.trim().length > 0, detail: text ? `对话探测成功：${String(text).slice(0, 40)}` : '返回空内容' };
    } catch (caught) {
      const classified = classifyConnectionError(caught);
      chat = { attempted: true, ok: false, detail: `${classified.label}：${String(caught.message ?? caught).slice(0, 200)}`, failure: classified };
    }
  }
  const classified = error ? (error.detail ?? classifyConnectionError(error)) : null;
  const status = error ? (classified?.kind ?? 'network_error') : 'ok';
  const ok = !error;
  return {
    ok, status, checkedAt, latencyMs: Date.now() - started,
    httpStatus: classified?.status ?? (catalog ? 200 : null),
    error: error ? String(error.message ?? error).slice(0, 400) : null,
    errorKind: error ? (classified?.kind ?? 'network_error') : null,
    modelsCount: catalog?.models?.length ?? null,
    shape: catalog?.shape ?? null,
    models: catalog?.models ?? null,
    chat,
    // 供应商级只证明网络与鉴权可达，不代表模型能力；能力结论一律来自模型探测。
    capabilitiesProbed: false,
    note: '供应商连通性探测，不产生模型能力结论；请在具体模型上运行能力测试',
  };
}

function probeProtocolBody(modelName, schemaPayload, maxTokens = 120) {
  return { model: modelName, messages: schemaPayload, max_tokens: maxTokens, temperature: 0 };
}

function parseJsonFromText(text) {
  const match = String(text ?? '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

/**
 * 真实能力探测（T1-4）：逐项发真实请求，四态 supported / unsupported / unknown / error。
 * - 400/接口明确说 not supported -> unsupported；
 * - 超时、限流、5xx、响应结构非法 -> error（不能判断）；
 * - 工具没返回 tool_calls 且返回了文本 -> unsupported（确定性未按工具协议调用）；
 * - 无法验证的依赖项（如工具未触发无法验证回填）-> unknown。
 */
async function probeModel(model, provider, key, options = {}) {
  const headers = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
  const timeout = Math.min(120000, Number(options.timeoutMs ?? 0) || Math.max(30000, Number(model.params?.timeoutMs ?? 60000)));
  const requested = Array.isArray(options.capabilities) && options.capabilities.length
    ? options.capabilities.filter(id => PROBE_SET.includes(id))
    : [...PROBE_SET];
  if (requested.includes('structuredOutput') && !requested.includes('jsonPrompt')) requested.push('jsonPrompt');
  const items = [];
  const protocols = {};
  const startedAt = now();
  const started = Date.now();
  let serverModel = null;
  const previousServerModel = model.probe?.serverModel ?? null;

  async function call(payload) {
    const response = await request(endpointFor(provider.baseUrl, 'chat/completions'), { method: 'POST', headers, data: payload, timeout });
    const payloadJson = await response.json().catch(() => ({}));
    if (!serverModel && typeof payloadJson?.model === 'string') serverModel = payloadJson.model.slice(0, 160);
    return payloadJson;
  }

  function push(id, status, detail, extra = {}) {
    items.push({ id, status, detail: String(detail ?? '').slice(0, 400), at: now(), ...extra });
  }

  function failureStatus(error) {
    const failure = classifyFailure(error);
    return { status: failure.kind === 'unsupported_payload' ? 'unsupported' : 'error', failure };
  }

  async function run(id, task) {
    const t0 = Date.now();
    try {
      const outcome = await task();
      push(id, outcome.status, outcome.detail, {
        httpStatus: outcome.httpStatus ?? 200, latencyMs: Date.now() - t0, protocol: outcome.protocol ?? null,
      });
      return outcome;
    } catch (error) {
      const { status, failure } = failureStatus(error);
      const detail = String(error.message ?? error).slice(0, 300);
      push(id, status, `${detail}（${failure.kind}）`, { httpStatus: failure.status, latencyMs: Date.now() - t0, failure });
      return { status, payload: null, failure };
    }
  }

  async function chatText(payload, detail = '') {
    const result = await call(payload);
    const text = result.choices?.[0]?.message?.content;
    if (typeof text !== 'string') {
      throw Object.assign(new Error('响应缺少 choices[0].message.content'), { code: 'INVALID_SHAPE' });
    }
    return { text, payload: result, detail };
  }

  if (requested.includes('text')) {
    await run('text', async () => {
      const { text, payload } = await chatText({
        model: model.modelName, messages: [{ role: 'user', content: '只回复两个字：可用' }],
        max_tokens: 16, temperature: 0,
      });
      return {
        status: text.trim().length > 0 ? 'supported' : 'unsupported',
        detail: text.trim().slice(0, 60) || '返回空内容', payload,
      };
    });
  }

  let toolCall = null;
  if (requested.includes('tools')) {
    const outcome = await run('tools', async () => {
      const payload = await call({
        model: model.modelName,
        messages: [
          { role: 'system', content: '你是工具型助手。需要外部信息时必须调用工具。' },
          { role: 'user', content: '调用 get_server_time 工具获取当前服务器时间串。' },
        ],
        tools: [{
          type: 'function',
          function: {
            name: 'get_server_time',
            description: 'Return the server time string',
            parameters: { type: 'object', properties: {}, additionalProperties: false },
          },
        }],
        tool_choice: 'auto', temperature: 0, max_tokens: 256,
      });
      if (!Array.isArray(payload?.choices) || !payload.choices[0]?.message) {
        throw Object.assign(new Error('响应缺少 choices[0].message'), { code: 'INVALID_SHAPE' });
      }
      toolCall = Array.isArray(payload.choices[0].message.tool_calls) ? payload.choices[0].message.tool_calls[0] : null;
      return {
        status: toolCall?.function?.name ? 'supported' : 'unsupported',
        detail: toolCall
          ? `tool_calls: ${toolCall.function.name}(${String(toolCall.function.arguments ?? '').slice(0, 80)})`
          : `未返回原生 tool_calls，仅返回文本（finish=${payload.choices?.[0]?.finish_reason ?? '?'}）`,
        payload,
      };
    });
    if (outcome.status !== 'supported') toolCall = null;
  }

  if (requested.includes('toolResult')) {
    if (!toolCall) {
      push('toolResult', 'unknown', '工具调用未通过，无法验证结果回填');
    } else {
      await run('toolResult', async () => {
        const { text, payload } = await chatText({
          model: model.modelName,
          messages: [
            { role: 'system', content: '你是工具型助手。' },
            { role: 'user', content: '调用 get_server_time 工具获取当前服务器时间串。' },
            { role: 'assistant', content: null, tool_calls: [toolCall] },
            { role: 'tool', tool_call_id: toolCall.id ?? 'call-1', content: '{"time":"2026-12-08T12:00:00+08:00"}' },
          ],
          max_tokens: 128, temperature: 0,
        });
        return {
          status: /2026-12-08/.test(text) || text.trim().length > 0 ? 'supported' : 'unsupported',
          detail: text.slice(0, 80) || '返回空内容', payload,
        };
      });
    }
  }

  if (requested.includes('structuredOutput')) {
    const schema = {
      type: 'object',
      properties: { ok: { type: 'boolean' }, n: { type: 'integer' } },
      required: ['ok', 'n'],
      additionalProperties: false,
    };
    const messages = [
      { role: 'system', content: '只输出 JSON，不要 Markdown：{"ok":true,"n":3}' },
      { role: 'user', content: '按系统要求输出。' },
    ];
    let native = null;
    let transportError = null;
    const protocolsSeen = [];
    const attempt = async (protocol, payload) => {
      try {
        const { payload: result } = await chatText(payload);
        const text = result.choices?.[0]?.message?.content ?? '';
        const parsed = parseJsonFromText(text);
        const valid = parsed?.ok === true && parsed?.n === 3;
        protocolsSeen.push({ protocol, ok: valid, detail: text.slice(0, 80) });
        return { protocol, ok: valid, text };
      } catch (error) {
        const failure = classifyFailure(error);
        if (failure.kind === 'unsupported_payload' || failure.status === 400) {
          protocolsSeen.push({ protocol, ok: false, detail: `接口拒绝：${String(error.message ?? error).slice(0, 100)}` });
          return { protocol, ok: false, unsupported: true };
        }
        transportError = failure;
        return { protocol, ok: false, error };
      }
    };
    const schemaAttempt = await attempt('json_schema', {
      ...probeProtocolBody(model.modelName, messages, 120),
      response_format: { type: 'json_schema', json_schema: { name: 'probe_result', strict: true, schema } },
    });
    if (schemaAttempt.ok) native = 'json_schema';
    if (!native && !transportError) {
      const modeAttempt = await attempt('json_mode', {
        ...probeProtocolBody(model.modelName, messages, 120),
        response_format: { type: 'json_object' },
      });
      if (modeAttempt.ok) native = 'json_mode';
    }
    let promptOk = false;
    if (!native && !transportError) {
      const promptAttempt = await attempt('prompt', probeProtocolBody(model.modelName, messages, 120));
      promptOk = promptAttempt.ok;
    }
    if (native) {
      push('structuredOutput', 'supported', `原生结构化输出可用：response_format=${native}`, { protocol: native });
      protocols.structuredOutput = { native: true, protocol: native, attempts: protocolsSeen };
      push('jsonPrompt', 'supported', '提示词 JSON 可解析（非原生协议）');
    } else if (transportError) {
      push('structuredOutput', 'error', `结构化探测异常（${transportError.kind}），不能判断`, { failure: transportError });
      if (requested.includes('jsonPrompt')) push('jsonPrompt', 'error', `提示词 JSON 探测异常（${transportError.kind}）`, { failure: transportError });
      protocols.structuredOutput = { native: false, protocol: null, attempts: protocolsSeen, error: transportError.kind };
    } else if (promptOk) {
      push('structuredOutput', 'unsupported', '仅提示词 JSON 可用，接口不支持 response_format 原生结构化输出；未计为原生支持');
      push('jsonPrompt', 'supported', '支持按提示词返回可解析 JSON（非原生协议）');
      protocols.structuredOutput = { native: false, protocol: 'prompt', attempts: protocolsSeen };
    } else {
      push('structuredOutput', 'unsupported', 'json_schema / json_mode / 提示词 JSON 均未返回符合预期的结构');
      if (requested.includes('jsonPrompt')) push('jsonPrompt', 'unsupported', '提示词 JSON 也未返回符合预期的结构');
      protocols.structuredOutput = { native: false, protocol: null, attempts: protocolsSeen };
    }
  }

  if (requested.includes('imageInput')) {
    await run('imageInput', async () => {
      const askColor = async (dataUrl, label) => {
        const { text } = await chatText({
          model: model.modelName, max_tokens: 16, temperature: 0,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: '这张图片是什么颜色？只回答一个汉字：红、绿或蓝。' },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          }],
        });
        return { label, text: text.trim() };
      };
      const red = await askColor(PROBE_PNG_RED_DATA_URL, '红色');
      const redOk = red.text.includes('红');
      if (!redOk && !/[绿蓝]/.test(red.text)) {
        return { status: 'unknown', detail: `红色图片未得到颜色判断：${red.text.slice(0, 40) || '空响应'}`, payload: red };
      }
      if (!redOk) return { status: 'unsupported', detail: `红色图片被判断为：${red.text.slice(0, 20)}`, payload: red };
      const blue = await askColor(PROBE_PNG_BLUE_DATA_URL, '蓝色');
      const blueOk = blue.text.includes('蓝');
      if (blueOk) return { status: 'supported', detail: '红色图→红，蓝色图→蓝（两次均正确）', payload: blue };
      if (/[红绿]/.test(blue.text)) return { status: 'unsupported', detail: `蓝色图片被判断为：${blue.text.slice(0, 20)}`, payload: blue };
      return { status: 'unknown', detail: `蓝色图片未得到颜色判断：${blue.text.slice(0, 40) || '空响应'}`, payload: blue };
    });
  }

  if (requested.includes('videoInput')) {
    await run('videoInput', async () => {
      const { text, payload } = await chatText({
        model: model.modelName, max_tokens: 24, temperature: 0,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: '这段视频里有几帧？只回答数字。' },
            { type: 'video_url', video_url: { url: PROBE_MP4_DATA_URL } },
          ],
        }],
      });
      return { status: text.trim().length > 0 ? 'supported' : 'unsupported', detail: text.slice(0, 60) || '接受视频但未返回内容', payload };
    });
  }

  if (requested.includes('streaming')) {
    const t0 = Date.now();
    try {
      const response = await request(endpointFor(provider.baseUrl, 'chat/completions'), {
        method: 'POST', headers,
        data: { model: model.modelName, messages: [{ role: 'user', content: '数到三。' }], max_tokens: 24, temperature: 0, stream: true },
        timeout,
      });
      const text = await response.text();
      const chunks = text.split(/\n\n/).filter(line => line.startsWith('data:') && !line.includes('[DONE]'));
      push('streaming', chunks.length >= 2 ? 'supported' : 'unsupported', `${chunks.length} 个 SSE 数据块`, { httpStatus: response.status, latencyMs: Date.now() - t0 });
    } catch (error) {
      const { status, failure } = failureStatus(error);
      push('streaming', status, `${String(error.message ?? error).slice(0, 200)}（${failure.kind}）`, { httpStatus: failure.status, latencyMs: Date.now() - t0, failure });
    }
  }

  const capabilities = {
    text: null, image: null, multimodal: null, tools: null, toolResult: null,
    structuredOutput: null, jsonPrompt: null, streaming: null, imageInput: null, videoInput: null,
  };
  for (const item of items) {
    if (item.status === 'supported') capabilities[item.id] = true;
    else if (item.status === 'unsupported') capabilities[item.id] = false;
  }
  const evidence = items.map(item => ({ capability: item.id, ok: item.status === 'supported', status: item.status, detail: item.detail }));
  const labels = { supported: '实测支持', unsupported: '实测不支持', unknown: '未验证/无法判断', error: '探测异常' };
  const detail = items.map(item => `${item.id} ${labels[item.status] ?? item.status}`).join('；');
  const fingerprint = probeFingerprint({
    baseUrl: provider.baseUrl, protocol: provider.protocol, modelName: model.modelName, modelVersion: model.modelVersion,
  });
  const summary = {
    supported: items.filter(item => item.status === 'supported').length,
    unsupported: items.filter(item => item.status === 'unsupported').length,
    unknown: items.filter(item => item.status === 'unknown').length,
    error: items.filter(item => item.status === 'error').length,
  };

  return {
    ok: capabilities.text === true,
    okDetail: 'ok 仅表示文本探测成功，不代表其他能力通过',
    capabilities,
    items,
    evidence,
    protocols,
    summary,
    latencyMs: Date.now() - started,
    detail: detail.slice(0, 400),
    probeSchema: PROBE_SCHEMA,
    fingerprint,
    serverModel,
    previousServerModel,
    serverModelChanged: Boolean(previousServerModel && serverModel && previousServerModel !== serverModel),
    requested,
    fixtures: { image: '8×8 纯色 PNG（红/蓝）data URI', video: '16×16 单帧 MP4 data URI' },
    startedAt,
    finishedAt: now(),
  };
}

function bindingStatus(db, sealer, agentKey) {
  const binding = getBinding(db, agentKey);
  const profile = roleProfile(agentKey);
  const base = {
    agentKey, label: profile.label, wired: profile.wired, wiring: profile.wiring,
    roleCategory: profile.wired ? 'live' : 'extended',
    modelId: binding.modelId, enabled: binding.enabled, configVersion: binding.configVersion,
    params: binding.params, budget: binding.budget,
    requiredCapabilities: [...profile.required, ...(binding.requiredCapabilities ?? [])],
    optionalCapabilities: [...profile.optional, ...(binding.optionalCapabilities ?? [])],
    executionStrategy: binding.executionStrategy ?? null,
    strategies: (profile.strategies ?? []).map(strategy => ({
      id: strategy.id, label: strategy.label, required: strategy.required,
      executor: strategy.executor ?? null, note: strategy.note ?? null,
    })),
    updatedAt: binding.updatedAt, lastVerification: binding.lastVerification ?? null,
  };
  if (!binding.modelId) {
    return { ...base, status: 'unbound', ready: false, modelName: null, providerName: null, reasons: ['当前角色没有绑定模型'], nextAction: '为角色选择模型并完成能力探测' };
  }
  const resolved = resolveModelDetailed(db, sealer, binding.modelId);
  if (resolved.problem) {
    return { ...base, status: 'disabled', ready: false, modelName: resolved.model?.displayName ?? resolved.model?.modelName ?? null, providerName: resolved.provider?.name ?? null, reasons: [resolved.problem.message], nextAction: '重新启用模型/供应商，或改绑其他模型', code: resolved.problem.code };
  }
  const matrix = capabilityMatrix(resolved.model, resolved.provider, { role: agentKey });
  const efforts = effortLevelsOf(resolved.model);
  // 双执行策略下不能再按「原生 tools 能力」一刀切：MCP 模型走 mcp-agent，
  // 只要有一条策略被真实探测满足就算可用，缺什么按最接近的那条策略报。
  const strategyAware = Array.isArray(matrix.strategies) && matrix.strategies.length > 0;
  const closest = strategyAware
    ? [...matrix.strategies].sort((a, b) => a.gaps.length - b.gaps.length)[0]
    : null;
  const gaps = strategyAware
    ? (matrix.satisfiedStrategy ? [] : closest.gaps)
    : capabilityGaps(matrix, binding.requiredCapabilities ?? [], binding.optionalCapabilities ?? []);
  const ready = (strategyAware ? Boolean(matrix.satisfiedStrategy) : gaps.length === 0) && matrix.probe.state === 'fresh';
  // 已保存但还没验证通过：保留绑定，明确标为「待验证」，执行时仍然会阻断。
  const status = ready ? (profile.wired ? 'ready' : 'configured_not_wired') : 'pending_verification';
  return {
    ...base,
    status,
    pendingVerification: !ready,
    ready,
    modelName: resolved.model.displayName || resolved.model.providerModelName || resolved.model.modelName,
    providerModelName: resolved.model.providerModelName ?? resolved.model.modelName,
    providerName: resolved.provider.name,
    probe: matrix.probe,
    gaps,
    capabilitySummary: matrix.summary,
    activeStrategy: matrix.satisfiedStrategy ?? binding.executionStrategy ?? null,
    strategyEffort: binding.params?.effort ?? binding.params?.reasoningEffort ?? resolved.model.custom?.doubao?.defaultEffort ?? null,
    effectiveEffort: binding.params?.effort ?? binding.params?.reasoningEffort ?? resolved.model.custom?.doubao?.defaultEffort ?? null,
    efforts,
    strategies: matrix.strategies ?? [],
    reasons: ready ? [] : [
      ...(matrix.probe.state !== 'fresh' ? [`能力探测${matrix.probe.state === 'stale' ? '已失效' : '缺失'}：${matrix.probe.reasons.join('；')}`] : []),
      ...(gaps.length ? [`${closest && !matrix.satisfiedStrategy ? `策略「${closest.label}」缺少` : '缺少'}实测能力：${describeGaps(gaps)}`] : []),
    ],
    nextAction: ready ? (profile.wired ? '可直接用于新任务' : '配置已保存，但执行链路尚未接入') : '在该模型上重新运行能力探测，或改绑其他模型',
  };
}

/** 模型池视图：模型本身不带业务角色，只带「被哪些角色引用」与可核实的能力状态。 */
function poolModel(db, record) {
  const provider = getRecord(db, 'providers', record.providerId);
  const view = publicModel(db, record);
  const boundRoles = AGENT_KEYS
    .filter(key => getBinding(db, key).modelId === record.id)
    .map(key => {
      const profile = roleProfile(key);
      return {
        agentKey: key,
        label: profile.label,
        wired: profile.wired,
        wiring: profile.wiring,
        roleCategory: profile.wired ? 'live' : 'extended',
      };
    });
  return {
    ...view,
    // 池视角：不按某个角色判缺口，只看能力是否被真实验证过。
    pool: capabilityMatrix(record, provider, { role: null }),
    efforts: effortLevelsOf(record),
    boundRoles,
    providerEnabled: Boolean(provider?.enabled && !provider?.archived),
    providerName: provider?.name ?? null,
  };
}

/** 台账聚合：未知 token / 未知费用单独计数，绝不把「没记录」算成 0。 */
function aggregateUsage(rows) {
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

function usageSnapshot(db, limit = 30) {
  const rows = listRecords(db, 'usage_log');
  return {
    total: rows.length,
    rows: rows.slice(-limit).reverse().map(row => usageRow(db, row)),
    aggregate: aggregateUsage(rows),
  };
}

export async function modelApi(method, path, body, deps) {
  const { db, sealer, search } = deps;

  // ── Sprint 4.3：全局模型池 ─────────────────────────────────────────────
  // 模型池 = 所有供应商同步进来的模型；角色只是「引用」模型，不再拥有模型。
  // 一次请求返回页面需要的全部只读数据，避免前端拼接多个接口、整页刷新。
  if (method === 'GET' && path === '/api/model-pool') {
    const providers = listProviders(db);
    const models = listRecords(db, 'models')
      .sort((a, b) => String(a.displayName ?? a.modelName).localeCompare(String(b.displayName ?? b.modelName), 'zh-Hans-CN'))
      .map(record => poolModel(db, record));
    const roles = {};
    for (const key of AGENT_KEYS) roles[key] = bindingStatus(db, sealer, key);
    const usage = usageSnapshot(db);
    const doubaoProvider = findDoubaoProvider(db);
    return {
      status: 200,
      body: {
        generatedAt: now(),
        providers,
        models,
        roles,
        stats: {
          providers: providers.filter(provider => !provider.archived).length,
          models: models.length,
          available: models.filter(model => model.available !== false && model.enabled).length,
          verified: models.filter(model => model.pool?.probe?.state === 'fresh').length,
          pending: models.filter(model => model.pool?.probe?.state !== 'fresh' && model.available !== false).length,
          boundRoles: Object.values(roles).filter(role => role.modelId).length,
          readyRoles: Object.values(roles).filter(role => role.ready).length,
          calls: usage.total,
        },
        usage,
        doubaoCli: {
          providerId: doubaoProvider?.id ?? null,
          connected: Boolean(doubaoProvider),
          catalogSync: doubaoProvider?.catalogSync ?? null,
          cli: doubaoProvider?.cli ?? null,
          connection: doubaoProvider?.connection ?? null,
          modelCount: doubaoProvider ? models.filter(model => model.providerId === doubaoProvider.id).length : 0,
        },
      },
    };
  }

  // 目录刷新：只重拉豆包 CLI 的真实目录（不会静默删除模型、不会动绑定）。
  if (method === 'POST' && path === '/api/model-pool/sync') {
    const provider = findDoubaoProvider(db);
    if (!provider) throw coded(409, 'DOUBAO_PROVIDER_MISSING', '还没有连接豆包 CLI，请先在“供应商管理”里连接');
    const sync = await syncDoubaoCatalog(db, provider, { refresh: true, defaultRole: 'reviewer' });
    return { status: 200, body: { providerId: provider.id, ...sync } };
  }

  // 任务级参数预览：业务页面在发任务前看到的「实际会用什么模型、什么参数」必须来自同一套解析。
  if (method === 'GET' && path.split('?')[0] === '/api/model-config/preview') {
    const url = new URL(path, 'http://localhost');
    // 服务端路由只带 pathname：查询串优先取调用方传入的 searchParams，测试可直接写在 path 上。
    const query = deps.search instanceof URLSearchParams ? deps.search : url.searchParams;
    const agentKey = String(query.get('agentKey') ?? '');
    const modelId = String(query.get('modelId') ?? '').trim() || null;
    const effort = String(query.get('reasoningEffort') ?? '').trim() || null;
    if (!AGENT_KEYS.includes(agentKey)) return { status: 200, body: { ok: false, code: 'AGENT_KEY_INVALID', message: `未知业务角色 ${agentKey}` } };
    try {
      const bound = resolveAgentConfig(db, sealer, agentKey, { modelId, reasoningEffort: effort }, { requireReady: false });
      const ready = bound.gaps.length === 0 && bound.probe.state === 'fresh';
      return {
        status: 200,
        body: {
          ok: true,
          agentKey,
          source: modelId ? 'task-override' : 'role-default',
          modelId: bound.modelId,
          displayName: getRecord(db, 'models', bound.modelId)?.displayName ?? bound.providerModelName,
          modelName: bound.providerModelName,
          providerName: bound.providerName,
          strategy: bound.executionStrategy,
          strategyLabel: (bound.strategies ?? []).find(item => item.id === bound.executionStrategy)?.label ?? bound.executionStrategy,
          effort: bound.effectiveEffort,
          efforts: bound.efforts,
          // MCP 会话不吃 HTTP 参数体：推理强度走 argv 的 effort，不能把 body 参数说成「已发送」。
          transport: String(bound.executionStrategy ?? '').startsWith('mcp') ? 'mcp-cli' : 'http',
          paramsApplied: String(bound.executionStrategy ?? '').startsWith('mcp') ? ['effort'] : bound.paramsApplied,
          paramsSkipped: String(bound.executionStrategy ?? '').startsWith('mcp') ? [] : bound.paramsSkipped,
          probeState: bound.probe.state,
          ready,
          pendingReasons: ready ? [] : [
            ...(bound.probe.state !== 'fresh' ? ['能力尚未验证或探测已失效'] : []),
            ...(bound.gaps.length ? [`缺少能力：${describeGaps(bound.gaps)}`] : []),
          ],
          configSnapshotId: freezeModelSnapshot(bound).hash,
        },
      };
    } catch (error) {
      return { status: 200, body: { ok: false, code: error.code ?? 'PREVIEW_FAILED', message: error.message ?? String(error) } };
    }
  }

  // GET /api/providers
  if (method === 'GET' && path === '/api/providers') return { status: 200, body: listProviders(db) };

  // POST /api/providers
  if (method === 'POST' && path === '/api/providers') {
    const kind = String(body.kind ?? body.providerType ?? 'language');
    const protocol = String(body.protocol ?? (kind === 'tts' ? 'cosyvoice-local' : 'openai-compatible'));
    if (!VALID_KINDS.includes(kind)) throw fail(400, '供应商类别无效');
    if (!VALID_PROTOCOLS.includes(protocol)) throw fail(400, '供应商协议无效');
    // 豆包 CLI 来源：不要求 Base URL / API Key，先体检再登记，并立即同步真实模型目录。
    if (protocol === DOUBAO_PROVIDER_PROTOCOL) {
      const { provider, created } = await ensureDoubaoProvider(db, {
        name: String(body.name ?? '').trim().slice(0, 120) || DOUBAO_PROVIDER_NAME,
        sealer,
      });
      const sync = await syncDoubaoCatalog(db, provider, {
        refresh: true,
        defaultRole: MODEL_ROLES.includes(String(body.defaultRole ?? '')) ? String(body.defaultRole) : 'reviewer',
      });
      const stored = getRecord(db, 'providers', provider.id);
      return { status: created ? 201 : 200, body: { ...publicProvider(stored), catalogSync: stored.catalogSync ?? null, sync } };
    }
    // 执行适配器由注册表裁决：未实现/未安装的适配器不能被登记成生产来源。
    const adapterId = body.adapterId ? String(body.adapterId) : adapterForProtocol(protocol);
    let adapterConfig = null;
    if (adapterId) {
      const descriptor = execution.describeAdapter(adapterId);
      if (!descriptor) throw coded(400, 'ADAPTER_UNKNOWN', `未注册的执行适配器：${adapterId}`);
      if (descriptor.status !== 'available') {
        throw coded(409, 'ADAPTER_UNAVAILABLE', `执行适配器「${descriptor.label}」当前不可用（${descriptor.status}），不能作为生产来源`);
      }
      if (!descriptor.protocols.includes(protocol)) {
        throw coded(400, 'ADAPTER_PROTOCOL_MISMATCH', `执行适配器「${descriptor.label}」不支持协议 ${protocol}`);
      }
      if (body.adapterConfig !== undefined && body.adapterConfig !== null) {
        const input = body.adapterConfig;
        if (typeof input !== 'object' || Array.isArray(input)) throw fail(400, '适配器扩展配置必须是 JSON 对象');
        const allowed = new Set(descriptor.configFields.filter(field => !field.secret).map(field => field.key));
        for (const key of Object.keys(input)) {
          if (!allowed.has(key)) throw coded(400, 'ADAPTER_CONFIG_UNKNOWN_FIELD', `适配器「${descriptor.label}」没有配置项 ${key}`);
        }
        adapterConfig = Object.fromEntries(Object.entries(input).map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 500) : value]));
      }
    }
    const baseUrl = validateBaseUrl(body.baseUrl);
    const name = String(body.name ?? '').trim().slice(0, 120);
    if (!name) throw fail(400, '请填写供应商名称');
    const duplicate = listRecords(db, 'providers').find(provider =>
      provider.name === name && provider.baseUrl.replace(/\/+$/, '') === baseUrl.replace(/\/+$/, '') && provider.protocol === protocol);
    if (duplicate) throw coded(409, 'PROVIDER_DUPLICATE', `已存在同名同地址的供应商「${name}」（${duplicate.id}）`, { providerId: duplicate.id });
    const apiKey = String(body.apiKey ?? '');
    const billing = String(body.billing ?? 'unknown');
    if (!BILLING.includes(billing)) throw fail(400, '计费来源只能是 free、paid 或 unknown');
    const record = {
      id: randomUUID(),
      name, kind, providerType: kind, protocol, adapterId, adapterConfig, baseUrl,
      apiKeySealed: apiKey ? sealer.seal(apiKey) : '',
      keyLast4: apiKey ? apiKey.slice(-4) : '',
      billing,
      enabled: body.enabled !== false,
      note: String(body.note ?? '').slice(0, 500),
      supportedInterfaces: ['openai-compatible', 'llama-cpp', 'custom-endpoint'].includes(protocol) ? ['openai-chat', 'openai-models'] : [],
      connection: { status: 'unknown', ok: null, checkedAt: null, latencyMs: null, error: null, errorKind: null },
      configVersion: 1,
      createdAt: now(), updatedAt: now(),
    };
    putRecord(db, 'providers', record.id, record);
    return { status: 201, body: publicProvider(record) };
  }

  const providerMatch = /^\/api\/providers\/([a-f0-9-]{36})(?:\/(test|models))?$/.exec(path);
  if (providerMatch) {
    const [, id, action] = providerMatch;
    const provider = getRecord(db, 'providers', id);
    if (!provider) throw fail(404, '供应商不存在');

    if (method === 'GET' && !action) return { status: 200, body: publicProvider(provider) };

    if (method === 'PUT' && !action) {
      if (isDoubaoProvider(provider) && body.baseUrl !== undefined) {
        throw coded(400, 'DOUBAO_BASE_URL_MANAGED', '豆包 CLI 来源的地址由宿主桥接决定，不能手工修改；如需换机请调整 DOUBAO_BRIDGE_URL 并重启桥接');
      }
      if (isDoubaoProvider(provider) && body.clearKey) {
        throw coded(400, 'DOUBAO_KEY_MANAGED', '豆包 CLI 来源的认证令牌由宿主桥接自动维护，不能手工清除；请重新连接以刷新');
      }
      const next = { ...provider };
      if (body.name !== undefined) next.name = String(body.name).trim().slice(0, 120);
      if (body.baseUrl !== undefined && !isDoubaoProvider(provider)) next.baseUrl = validateBaseUrl(body.baseUrl);
      if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
      if (body.note !== undefined) next.note = String(body.note).slice(0, 500);
      if (body.billing !== undefined) {
        if (!BILLING.includes(String(body.billing))) throw fail(400, '计费来源只能是 free、paid 或 unknown');
        next.billing = String(body.billing);
      }
      if (body.kind !== undefined || body.providerType !== undefined) {
        const kind = String(body.kind ?? body.providerType);
        if (!VALID_KINDS.includes(kind)) throw fail(400, '供应商类别无效');
        next.kind = kind;
        next.providerType = kind;
      }
      if (body.clearKey === true) { next.apiKeySealed = ''; next.keyLast4 = ''; }
      // 未提交 apiKey 时保留旧密钥；只有显式提交非空密钥才覆盖。
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
        next.apiKeySealed = sealer.seal(body.apiKey.trim());
        next.keyLast4 = body.apiKey.trim().slice(-4);
      }
      if (!next.name) throw fail(400, '供应商名称不能为空');
      if (body.baseUrl !== undefined) next.connection = { ...(next.connection ?? {}), status: 'unknown', ok: null, checkedAt: null, error: null };
      next.configVersion = Number(next.configVersion ?? 1) + 1;
      next.updatedAt = now();
      putRecord(db, 'providers', id, next);
      return { status: 200, body: publicProvider(next) };
    }

    if (method === 'DELETE' && !action) {
      const models = listRecords(db, 'models').filter(m => m.providerId === id);
      if (models.length) throw coded(409, 'PROVIDER_IN_USE', `该供应商下仍有 ${models.length} 个模型，请先停用/迁移模型`, { providerId: id, modelIds: models.map(m => m.id) });
      const bound = AGENT_KEYS.filter(key => {
        const binding = getBinding(db, key);
        return binding.modelId && models.some(model => model.id === binding.modelId);
      });
      if (bound.length) throw coded(409, 'PROVIDER_BOUND', `该供应商仍被角色绑定引用：${bound.join('、')}，请先解除绑定`, { providerId: id, roles: bound });
      // 软归档：保留历史任务与台账里对 providerId 的引用，不做物理删除。
      const next = { ...provider, enabled: false, archived: true, archivedAt: now(), configVersion: Number(provider.configVersion ?? 1) + 1, updatedAt: now() };
      putRecord(db, 'providers', id, next);
      return { status: 200, body: { ok: true, archived: true, provider: publicProvider(next) } };
    }

    if (action === 'test' && method === 'POST') {
      if (isDoubaoProvider(provider)) {
        // 豆包 CLI 的“测试连接”只验证桥接、CLI 版本与登录状态，不消耗积分。
        let status;
        try {
          status = await bridgeStatus();
        } catch (error) {
          const result = {
            ok: false, status: 'error', checkedAt: now(), latencyMs: null,
            error: describeBridgeFailure(error), errorKind: error.code ?? 'DOUBAO_BRIDGE_ERROR', httpStatus: error.httpStatus ?? null,
            modelsCount: null, shape: 'doubao-cli', capabilitiesProbed: false,
            note: '桥接不可达：未发起任何模型调用，未消耗积分',
          };
          const next = { ...provider, connection: { status: 'error', ok: false, checkedAt: result.checkedAt, latencyMs: null, error: result.error, errorKind: result.errorKind, httpStatus: result.httpStatus }, updatedAt: now() };
          putRecord(db, 'providers', id, next);
          return { status: 200, body: { ...result, provider: publicProvider(next) } };
        }
        const result = {
          ok: status.cli?.found === true && status.auth?.loggedIn === true,
          status: status.cli?.found !== true ? 'cli_missing' : status.auth?.loggedIn !== true ? 'login_required' : 'ok',
          checkedAt: now(),
          latencyMs: null,
          cli: status.cli,
          auth: status.auth,
          queue: status.queue,
          capabilities: status.capabilities,
          modelsCount: status.catalog?.count ?? null,
          shape: 'doubao-cli',
          capabilitiesProbed: false,
          note: '只检查安装与登录状态，不发起模型调用；模型能力请在具体模型上单独探测（会消耗积分）',
        };
        const next = {
          ...provider,
          cli: { ...(provider.cli ?? {}), version: status.cli?.version ?? null, installedPath: status.cli?.exe ?? null, loggedInAt: status.auth?.checkedAt ?? null, accountHint: status.auth?.accountHint ?? null },
          connection: { status: result.status, ok: result.ok, checkedAt: result.checkedAt, latencyMs: null, error: result.ok ? null : (status.auth?.note ?? '未登录'), errorKind: null, httpStatus: 200, modelsCount: result.modelsCount, shape: 'doubao-cli' },
          updatedAt: now(),
        };
        putRecord(db, 'providers', id, next);
        return { status: 200, body: { ...result, provider: publicProvider(next) } };
      }
      const key = provider.apiKeySealed ? sealer.open(provider.apiKeySealed) : '';
      const result = await testProviderConnection(provider, key, { modelName: String(body.modelName ?? '').trim(), timeoutMs: body.timeoutMs });
      const next = {
        ...provider,
        connection: {
          status: result.status, ok: result.ok, checkedAt: result.checkedAt, latencyMs: result.latencyMs,
          error: result.error, errorKind: result.errorKind, httpStatus: result.httpStatus,
          modelsCount: result.modelsCount, shape: result.shape,
        },
        updatedAt: now(),
      };
      putRecord(db, 'providers', id, next);
      return { status: 200, body: { ...result, provider: publicProvider(next) } };
    }

    if (action === 'models' && method === 'GET') {
      if (isDoubaoProvider(provider)) {
        try {
          const catalog = await bridgeCatalog({ refresh: true });
          return {
            status: 200,
            body: {
              available: true, shape: 'doubao-cli', count: catalog.count,
              models: catalog.models.map(model => ({ name: model.cliModelId, displayName: model.displayName, efforts: model.efforts, defaultEffort: model.defaultEffort, isDefault: model.isDefault })),
              multiplierAvailable: catalog.multiplierAvailable,
              note: catalog.note,
            },
          };
        } catch (error) {
          return { status: 200, body: { available: false, shape: 'doubao-cli', count: 0, models: [], code: error.code ?? null, note: describeBridgeFailure(error) } };
        }
      }
      const key = provider.apiKeySealed ? sealer.open(provider.apiKeySealed) : '';
      try {
        const catalog = await fetchModelCatalog(provider, key);
        return { status: 200, body: { available: true, shape: catalog.shape, count: catalog.count, models: catalog.models } };
      } catch (error) {
        return { status: 200, body: { available: false, shape: null, count: 0, models: [], code: error.code ?? null, note: String(error.message ?? error).slice(0, 400) } };
      }
    }
  }

  const providerSyncMatch = /^\/api\/providers\/([a-f0-9-]{36})\/models\/sync$/.exec(path);
  if (providerSyncMatch && method === 'POST') {
    const [, id] = providerSyncMatch;
    const provider = getRecord(db, 'providers', id);
    if (!provider) throw fail(404, '供应商不存在');
    if (isDoubaoProvider(provider)) {
      const sync = await syncDoubaoCatalog(db, provider, {
        refresh: body.refresh !== false,
        defaultRole: MODEL_ROLES.includes(String(body.defaultRole ?? '')) ? String(body.defaultRole) : 'reviewer',
      });
      return { status: 200, body: { providerId: id, ...sync } };
    }
    const key = provider.apiKeySealed ? sealer.open(provider.apiKeySealed) : '';
    let entries;
    let shape = 'manual';
    if (Array.isArray(body.models) && body.models.length) {
      entries = body.models.map(item => {
        if (typeof item === 'string') return { name: item.trim(), contextWindowTokens: null, maxOutputTokens: null, inputModalities: [] };
        const name = String(item?.name ?? item?.id ?? item?.model ?? '').trim();
        if (!name) throw coded(400, 'MODEL_LIST_INVALID', '提交的模型列表包含缺少 name 的条目');
        return {
          name,
          contextWindowTokens: numberOrNull(item.contextWindowTokens ?? item.context_length ?? item.meta?.n_ctx, { integer: true, min: 1 }),
          maxOutputTokens: numberOrNull(item.maxOutputTokens ?? item.max_output_tokens, { integer: true, min: 1 }),
          inputModalities: stringList(item.inputModalities ?? item.architecture?.input_modalities),
        };
      });
      shape = 'request';
    } else {
      const catalog = await fetchModelCatalog(provider, key);
      entries = catalog.models;
      shape = catalog.shape;
    }
    if (!Array.isArray(entries)) throw coded(400, 'MODEL_LIST_INVALID', '模型列表必须是数组');
    const defaultRole = String(body.defaultRole ?? 'script_writer');
    if (!MODEL_ROLES.includes(defaultRole)) throw fail(400, '默认角色无效');
    const existing = listRecords(db, 'models').filter(model => model.providerId === id);
    const created = [];
    const updated = [];
    const unchanged = [];
    for (const entry of entries) {
      const found = existing.find(model => (model.providerModelName ?? model.modelName) === entry.name);
      if (found) {
        const next = {
          ...found,
          sourceMeta: {
            ...(found.sourceMeta ?? {}),
            lastSeenAt: now(),
            shape,
            raw: entry.rawMeta ?? found.sourceMeta?.raw ?? null,
          },
        };
        // 只补空缺的已知上下文，绝不覆盖人工填写的值，也不改模型名/角色/能力/探测结论。
        if (next.contextWindowTokens == null && entry.contextWindowTokens != null) next.contextWindowTokens = entry.contextWindowTokens;
        if (next.maxOutputTokens == null && entry.maxOutputTokens != null) next.maxOutputTokens = entry.maxOutputTokens;
        if (JSON.stringify(next) === JSON.stringify(found)) unchanged.push({ modelId: found.id, name: entry.name });
        else { putRecord(db, 'models', found.id, next); updated.push({ modelId: found.id, name: entry.name }); }
      } else {
        const record = {
          id: randomUUID(), providerId: id,
          modelName: entry.name, providerModelName: entry.name, displayName: entry.name,
          role: defaultRole, category: categoryFor(entry),
          capabilities: modelCapabilitiesFor(entry),
          params: { ...DEFAULT_PARAMS },
          modelVersion: null,
          contextWindowTokens: entry.contextWindowTokens ?? null,
          maxOutputTokens: entry.maxOutputTokens ?? null,
          paramSupport: { reasoningEffort: null },
          enabled: true,
          source: 'provider-sync',
          sourceMeta: { firstSeenAt: now(), lastSeenAt: now(), shape, raw: entry.rawMeta ?? null },
          configVersion: 1,
          probe: { ok: null, latencyMs: null, detail: null, testedAt: null },
          createdAt: now(), updatedAt: now(),
        };
        putRecord(db, 'models', record.id, record);
        created.push({ modelId: record.id, name: entry.name, role: defaultRole });
        existing.push(record);
      }
    }
    const seen = new Set(entries.map(entry => entry.name));
    const missing = existing.filter(model => !seen.has(model.providerModelName ?? model.modelName)).map(model => ({
      modelId: model.id, name: model.providerModelName ?? model.modelName, note: '本次供应商列表未返回，未删除、未改名、未自动映射',
    }));
    return { status: 200, body: { providerId: id, shape, count: entries.length, created, updated, unchanged, missing } };
  }

  // GET /api/models?role=&providerId=&enabled=
  if (method === 'GET' && path === '/api/models') {
    const url = new URL(path, 'http://localhost');
    const enabledParam = url.searchParams.get('enabled');
    return {
      status: 200,
      body: listModels(db, {
        role: url.searchParams.get('role'),
        providerId: url.searchParams.get('providerId'),
        enabled: enabledParam === null ? undefined : enabledParam === 'true',
      }),
    };
  }

  // POST /api/models（手工录入）
  if (method === 'POST' && path === '/api/models') {
    const provider = getRecord(db, 'providers', String(body.providerId ?? ''));
    if (!provider) throw fail(400, '请选择有效供应商');
    if (!provider.enabled || provider.archived) throw fail(409, '供应商已停用，不能新增模型');
    const role = String(body.role ?? 'director');
    if (!MODEL_ROLES.includes(role)) throw fail(400, '模型角色无效');
    const modelName = String(body.modelName ?? body.providerModelName ?? '').trim();
    if (!modelName) throw fail(400, '请填写模型名称（支持手工录入）');
    const duplicate = listRecords(db, 'models').find(model => model.providerId === provider.id && (model.providerModelName ?? model.modelName) === modelName);
    if (duplicate) throw coded(409, 'MODEL_DUPLICATE', `该供应商下已存在同名模型「${modelName}」`, { modelId: duplicate.id });
    const capabilities = {
      text: true, image: false, multimodal: false, tools: null, toolResult: null,
      structuredOutput: null, jsonPrompt: null, streaming: null, imageInput: null, videoInput: null,
      ...(body.capabilities ?? {}),
    };
    const params = { ...DEFAULT_PARAMS, ...(body.params ?? {}) };
    const record = {
      id: randomUUID(), providerId: provider.id, modelName, providerModelName: modelName,
      displayName: String(body.displayName ?? '').trim().slice(0, 120) || modelName,
      role, category: String(body.category ?? (provider.kind === 'vision' ? 'vision' : 'language')),
      capabilities, params,
      modelVersion: String(body.modelVersion ?? '').trim().slice(0, 120) || null,
      contextWindowTokens: numberOrNull(body.contextWindowTokens, { integer: true, min: 1 }),
      maxOutputTokens: numberOrNull(body.maxOutputTokens, { integer: true, min: 1 }),
      paramSupport: { reasoningEffort: body.paramSupport?.reasoningEffort === true ? true : null },
      enabled: body.enabled !== false,
      source: 'manual',
      sourceMeta: { createdAt: now() },
      configVersion: 1,
      probe: { ok: null, latencyMs: null, detail: null, testedAt: null },
      createdAt: now(), updatedAt: now(),
    };
    if (!VALID_CATEGORIES.includes(record.category)) throw fail(400, '模型类别无效');
    putRecord(db, 'models', record.id, record);
    return { status: 201, body: publicModel(db, record) };
  }

  const modelMatch = /^\/api\/models\/([a-f0-9-]{36})(?:\/(test|mcp-test))?$/.exec(path);
  if (modelMatch) {
    const [, id, action] = modelMatch;
    const model = getRecord(db, 'models', id);
    if (!model) throw fail(404, '模型不存在');
    if (method === 'GET' && !action) return { status: 200, body: publicModel(db, model) };
    if (action === 'mcp-test' && method === 'POST') {
      // MCP 能力不是自报项：这里驱动 Director Agent 发起一次真实 ACP 会话，
      // 结论来自服务侧观测（session/new、tools/list、tools/call 是否真的发生）。
      const resolved = resolveModelDetailed(db, sealer, id);
      if (resolved.problem) throw coded(resolved.problem.status, resolved.problem.code, resolved.problem.message);
      if (resolved.provider?.protocol !== DOUBAO_PROVIDER_PROTOCOL) {
        throw fail(400, '只有豆包 CLI 模型具备 MCP 导演策略：原生 API 模型请使用常规能力探测');
      }
      if (typeof deps.probeMcp !== 'function') {
        throw fail(503, '导演服务未接线，无法执行 MCP 能力检测');
      }
      const doubao = model.custom?.doubao ?? {};
      const cliModelId = doubao.cliModelId ?? model.modelName;
      const efforts = Array.isArray(doubao.efforts) && doubao.efforts.length ? doubao.efforts : ['low', 'medium', 'high'];
      const effort = String(body.effort ?? doubao.defaultEffort ?? efforts[0] ?? 'low');
      if (!efforts.includes(effort)) throw fail(400, `该模型不支持推理强度 ${effort}（支持：${efforts.join('/')}）`);
      const probe = await deps.probeMcp({ modelId: cliModelId, effort, withToolCall: body.withToolCall !== false });
      const testedAt = now();
      const items = mergeMcpProbeItems(model, probe, testedAt);
      const capabilities = {
        ...(model.probe?.capabilities ?? {}),
        mcpClient: probe.capabilities?.mcpClient === true,
        mcpTools: probe.capabilities?.mcpTools === true,
        mcpToolCall: probe.capabilities?.mcpToolCall === true,
        text: probe.capabilities?.text === true ? true : (model.probe?.capabilities?.text ?? false),
      };
      const next = {
        ...model,
        probe: {
          ...(model.probe ?? {}),
          ok: probe.ok === true,
          okDetail: probe.ok === true ? 'MCP 能力检测通过' : (probe.error?.message ?? 'MCP 能力检测未通过'),
          latencyMs: probe.durationMs ?? null,
          detail: probe.details?.mcpToolCall ?? probe.error?.message ?? null,
          capabilities, items,
          testedAt,
          probeSchema: PROBE_SCHEMA,
          fingerprint: probeFingerprint({
            baseUrl: resolved.provider.baseUrl, protocol: resolved.provider.protocol,
            modelName: model.modelName, modelVersion: model.modelVersion,
          }),
          // 只有真实 MCP 结果，不复制给其它模型、也不写推测值。
          mcpProbe: {
            schema: probe.schema, modelId: probe.modelId, effort: probe.effort,
            cliVersion: probe.cliVersion, stopReason: probe.stopReason ?? null,
            sessionId: probe.sessionId ?? null, tools: probe.tools ?? [],
            durationMs: probe.durationMs ?? null, testedAt,
            creditNote: probe.creditNote ?? null,
            error: probe.error ?? null,
            capabilities: probe.capabilities ?? null,
          },
        },
        updatedAt: now(),
      };
      putRecord(db, 'models', id, next);
      const view = publicModel(db, next);
      return {
        status: 200,
        body: {
          model: view,
          probe: next.probe,
          capabilityMatrix: view.capabilityMatrix,
          directorProbe: probe,
          creditNote: probe.creditNote ?? null,
        },
      };
    }
    if (action === 'test' && method === 'POST') {
      const resolved = resolveModelDetailed(db, sealer, id);
      if (resolved.problem) throw coded(resolved.problem.status, resolved.problem.code, resolved.problem.message);
      const isDoubaoModel = resolved.provider?.protocol === DOUBAO_PROVIDER_PROTOCOL;
      let scope = String(body.scope ?? 'full');
      // 豆包 CLI 每次探测都会真实扣积分：未显式指定能力时只做 1 次最短文本请求。
      if (isDoubaoModel && !Array.isArray(body.capabilities)) scope = 'role';
      // 按角色探测时以调用方给的业务角色为准：同一模型可能被多个角色复用。
      const probeRole = AGENT_KEYS.includes(String(body.agentKey ?? '')) ? String(body.agentKey) : resolved.model.role;
      const required = ROLE_REQUIREMENTS[probeRole] ?? [];
      const capabilities = Array.isArray(body.capabilities) && body.capabilities.length
        ? body.capabilities
        : (scope === 'role' ? [...new Set([...required, 'text'])] : PROBE_SET);
      const result = await probeModel(resolved.model, resolved.provider, resolved.key, { capabilities, timeoutMs: body.timeoutMs });
      const next = {
        ...model,
        probe: {
          ok: result.ok, okDetail: result.okDetail,
          latencyMs: result.latencyMs, detail: result.detail,
          capabilities: result.capabilities, items: result.items, evidence: result.evidence,
          protocols: result.protocols, summary: result.summary,
          testedAt: now(),
          probeSchema: result.probeSchema, fingerprint: result.fingerprint,
          serverModel: result.serverModel, previousServerModel: result.previousServerModel,
          serverModelChanged: result.serverModelChanged, requested: result.requested,
          fixtures: result.fixtures, startedAt: result.startedAt, finishedAt: result.finishedAt,
          providerBaseUrl: resolved.provider.baseUrl,
          // 从真实响应里能看到 chat template 是否支持 reasoning_effort 的供应商，可在此扩展；
          // 通用 OpenAI 兼容接口没有标准探测方法，因此默认不声明。
        },
        updatedAt: now(),
      };
      putRecord(db, 'models', id, next);
      const view = publicModel(db, next);
      return {
        status: 200,
        body: {
          model: view,
          probe: next.probe,
          capabilityMatrix: view.capabilityMatrix,
          // 豆包 CLI 没有 token/积分返回值：这里说明探测的真实代价与未知项，不伪造消耗。
          creditNote: isDoubaoModel
            ? `本次对豆包 CLI 发起了 ${capabilities.length} 项真实请求（按账号积分计费）；CLI 不返回 token 与积分明细，系统不推算单价。`
            : null,
        },
      };
    }
    if (method === 'PUT') {
      const next = { ...model };
      if (body.modelName !== undefined || body.providerModelName !== undefined) {
        const name = String(body.modelName ?? body.providerModelName).trim();
        if (!name) throw fail(400, '模型名称不能为空');
        next.modelName = name;
        next.providerModelName = name;
      }
      if (body.displayName !== undefined) next.displayName = String(body.displayName ?? '').trim().slice(0, 120) || next.modelName;
      if (body.modelVersion !== undefined) next.modelVersion = String(body.modelVersion ?? '').trim().slice(0, 120) || null;
      if (body.capabilities !== undefined) next.capabilities = { ...(next.capabilities ?? {}), ...body.capabilities };
      if (body.params !== undefined) next.params = { ...(next.params ?? {}), ...body.params };
      if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
      if (body.category !== undefined) {
        if (!VALID_CATEGORIES.includes(String(body.category))) throw fail(400, '模型类别无效');
        next.category = String(body.category);
      }
      if (body.role !== undefined && body.role !== model.role) {
        const bound = AGENT_KEYS.find(key => getBinding(db, key).modelId === id);
        if (bound) throw coded(409, 'MODEL_ROLE_CHANGE_BOUND', `模型已绑定到角色 ${bound}，不能直接修改角色；请先解绑`, { agentKey: bound });
        if (!MODEL_ROLES.includes(String(body.role))) throw fail(400, '模型角色无效');
        next.role = String(body.role);
      }
      if (body.contextWindowTokens !== undefined) next.contextWindowTokens = numberOrNull(body.contextWindowTokens, { integer: true, min: 1 });
      if (body.maxOutputTokens !== undefined) next.maxOutputTokens = numberOrNull(body.maxOutputTokens, { integer: true, min: 1 });
      if (body.paramSupport !== undefined) {
        next.paramSupport = {
          ...(next.paramSupport ?? {}),
          reasoningEffort: body.paramSupport?.reasoningEffort === true ? true : null,
        };
      }
      if (body.custom !== undefined && body.custom && typeof body.custom === 'object') next.custom = body.custom;
      if (!next.modelName) throw fail(400, '模型名称不能为空');
      next.configVersion = Number(next.configVersion ?? 1) + 1;
      next.updatedAt = now();
      putRecord(db, 'models', id, next);
      return { status: 200, body: publicModel(db, next) };
    }
    if (method === 'DELETE') {
      const bound = AGENT_KEYS.find(key => getBinding(db, key).modelId === id);
      if (bound) throw coded(409, 'MODEL_BOUND', `模型已绑定到角色 ${bound}，请先解绑`, { agentKey: bound });
      // 软归档：历史任务快照与 usage_log 仍引用 modelId，不做物理删除。
      const next = { ...model, enabled: false, archived: true, archivedAt: now(), configVersion: Number(model.configVersion ?? 1) + 1, updatedAt: now() };
      putRecord(db, 'models', id, next);
      return { status: 200, body: { ok: true, archived: true, model: publicModel(db, next) } };
    }
  }

  // 豆包 CLI 供应来源状态（Sprint-4）
  if (method === 'GET' && path === '/api/doubao-cli/status') {
    const provider = findDoubaoProvider(db);
    const health = await bridgeHealth();
    let bridge = null;
    try {
      bridge = await bridgeStatus();
    } catch (error) {
      bridge = { reachable: false, code: error.code ?? 'DOUBAO_BRIDGE_ERROR', error: describeBridgeFailure(error), baseUrl: bridgeBaseUrl() };
    }
    const models = provider
      ? listRecords(db, 'models').filter(model => model.providerId === provider.id).map(model => publicModel(db, model))
      : [];
    return {
      status: 200,
      body: {
        bridge: { ...bridge, reachable: bridge.reachable !== false && health.reachable === true },
        health,
        provider: provider ? publicProvider(provider) : null,
        catalogSync: provider?.catalogSync ?? null,
        models,
        availableCount: models.filter(model => model.available !== false).length,
        totalCount: models.length,
        // 倍率与积分：CLI 无查询接口，界面必须显示“未知”，不能显示 0 或 1×。
        multiplierAvailable: false,
        creditsAvailable: false,
        credits: { balance: null, source: UNKNOWN_FIELDS.credits, note: '豆包 CLI 未提供积分余额查询接口' },
        note: '模型目录来自 `doubao model list --json`；执行经宿主桥接调用 `-p`，不使用 API Key',
      },
    };
  }

  if (method === 'POST' && path === '/api/doubao-cli/connect') {
    const { provider, created } = await ensureDoubaoProvider(db, {
      name: String(body.name ?? '').trim().slice(0, 120) || DOUBAO_PROVIDER_NAME,
      sealer,
    });
    const sync = await syncDoubaoCatalog(db, provider, {
      refresh: true,
      defaultRole: MODEL_ROLES.includes(String(body.defaultRole ?? '')) ? String(body.defaultRole) : 'reviewer',
    });
    return { status: created ? 201 : 200, body: { providerId: provider.id, created, sync } };
  }

  if (method === 'POST' && path === '/api/doubao-cli/refresh') {
    const provider = findDoubaoProvider(db);
    if (!provider) throw coded(409, 'DOUBAO_PROVIDER_MISSING', '还没有登记豆包 CLI 供应来源，请先连接');
    const sync = await syncDoubaoCatalog(db, provider, {
      refresh: true,
      defaultRole: MODEL_ROLES.includes(String(body.defaultRole ?? '')) ? String(body.defaultRole) : 'reviewer',
    });
    return { status: 200, body: { providerId: provider.id, ...sync } };
  }

  // Agent 绑定
  if (method === 'GET' && path === '/api/agent-bindings') {
    const bindings = {};
    for (const key of AGENT_KEYS) bindings[key] = bindingStatus(db, sealer, key);
    return { status: 200, body: bindings };
  }
  const bindingMatch = /^\/api\/agent-bindings\/([a-z_]+)$/.exec(path);
  if (bindingMatch && method === 'GET') {
    const [, agentKey] = bindingMatch;
    if (!AGENT_KEYS.includes(agentKey)) throw fail(400, 'Agent 键无效');
    return { status: 200, body: bindingStatus(db, sealer, agentKey) };
  }
  if (bindingMatch && method === 'PUT') {
    const [, agentKey] = bindingMatch;
    if (!AGENT_KEYS.includes(agentKey)) throw fail(400, 'Agent 键无效');
    const profile = roleProfile(agentKey);
    const modelId = body.modelId || null;
    if (body.enabled === false) {
      const current = getBinding(db, agentKey);
      const next = { ...current, enabled: false, configVersion: current.configVersion + 1, updatedAt: now(), lastVerification: null };
      putRecord(db, 'agent_bindings', agentKey, next);
      return { status: 200, body: bindingStatus(db, sealer, agentKey) };
    }
    if (!modelId) {
      const next = { id: agentKey, agentKey, modelId: null, enabled: true, params: {}, budget: null, executionStrategy: null,
        requiredCapabilities: [], optionalCapabilities: [], configVersion: getBinding(db, agentKey).configVersion + 1, updatedAt: now(), lastVerification: null };
      putRecord(db, 'agent_bindings', agentKey, next);
      return { status: 200, body: bindingStatus(db, sealer, agentKey) };
    }
    const resolved = resolveModelDetailed(db, sealer, modelId);
    if (resolved.problem) throw coded(resolved.problem.status, resolved.problem.code, resolved.problem.message);
    // 模型不再专属于某个角色：同一模型可绑定到任意角色，能力按该角色的契约单独判定。
    const extraRequired = stringList(body.requiredCapabilities).filter(id => !profile.required.includes(id));
    const extraOptional = stringList(body.optionalCapabilities).filter(id => !profile.optional.includes(id));
    const params = body.params && typeof body.params === 'object' ? body.params : {};
    const budget = body.budget && typeof body.budget === 'object' ? {
      maxCalls: numberOrNull(body.budget.maxCalls, { integer: true, min: 1 }),
      maxTokens: numberOrNull(body.budget.maxTokens, { integer: true, min: 1 }),
    } : null;
    const matrix = capabilityMatrix(resolved.model, resolved.provider, { role: agentKey });
    const efforts = effortLevelsOf(resolved.model);
    const gaps = capabilityGaps(matrix, extraRequired, extraOptional);
    const strategyAware = Array.isArray(matrix.strategies) && matrix.strategies.length > 0;
    const verified = (strategyAware ? Boolean(matrix.satisfiedStrategy) : gaps.length === 0) && matrix.probe.state === 'fresh';
    // Sprint 4.3：未验证/探测失效的模型允许保存为「待验证」配置，不再要求先跑探测才能保存；
    // 真正的执行门禁仍在 resolveAgentConfig（requireReady）一侧，未验证不会被当成可执行。
    const effortOverride = typeof params.effort === 'string' ? params.effort
      : (typeof params.reasoningEffort === 'string' ? params.reasoningEffort : null);
    if (effortOverride && (!efforts.supported || (efforts.levels.length && !efforts.levels.includes(effortOverride)))) {
      throw coded(400, 'MODEL_EFFORT_INVALID', `模型「${resolved.model.displayName || resolved.model.modelName}」不支持推理强度 ${effortOverride}${efforts.levels.length ? `（可选：${efforts.levels.join('/')}）` : '（该模型不提供推理强度）'}`, { agentKey, modelId, levels: efforts.levels });
    }
    const current = getBinding(db, agentKey);
    const executionStrategy = matrix.satisfiedStrategy ?? null;
    const next = {
      id: agentKey, agentKey, modelId, enabled: true,
      params, budget, requiredCapabilities: extraRequired, optionalCapabilities: extraOptional,
      // 绑定即冻结执行策略：同一模型的不同协议路径决定实际执行器，后续任务按此路由。
      executionStrategy,
      configVersion: current.configVersion + 1,
      lastVerification: {
        at: now(), ready: verified, probeState: matrix.probe.state,
        probeTestedAt: matrix.probe.testedAt, probeFingerprint: matrix.probe.recordedFingerprint,
        gaps: verified ? [] : gaps, executionStrategy, modelConfigVersion: Number(resolved.model.configVersion ?? 1),
      },
      updatedAt: now(),
    };
    putRecord(db, 'agent_bindings', agentKey, next);
    const status = bindingStatus(db, sealer, agentKey);
    return { status: 200, body: { ...status, saved: true, pending: !status.ready } };
  }

  // 角色配置“是否实际可用”
  if (method === 'GET' && path === '/api/model-readiness') {
    const roles = {};
    for (const key of AGENT_KEYS) roles[key] = bindingStatus(db, sealer, key);
    const executable = Object.values(roles).filter(role => role.wired && role.ready);
    return {
      status: 200,
      body: {
        generatedAt: now(),
        roles,
        summary: {
          roles: AGENT_KEYS.length,
          ready: Object.values(roles).filter(role => role.ready).length,
          wired: Object.values(roles).filter(role => role.wired).length,
          executable: executable.map(role => role.agentKey),
          configuredNotWired: Object.values(roles).filter(role => role.ready && !role.wired).map(role => role.agentKey),
        },
      },
    };
  }

  // 用量台账
  if (method === 'GET' && path === '/api/usage') {
    const url = new URL(path, 'http://localhost');
    const hasFilter = ['projectId', 'jobId', 'agentKey'].some(key => url.searchParams.get(key));
    if (!hasFilter) return { status: 200, body: usageSnapshot(db, 50) };
    let rows = listRecords(db, 'usage_log');
    if (url.searchParams.get('projectId')) rows = rows.filter(r => r.projectId === url.searchParams.get('projectId'));
    if (url.searchParams.get('jobId')) rows = rows.filter(r => r.jobId === url.searchParams.get('jobId'));
    if (url.searchParams.get('agentKey')) rows = rows.filter(r => r.agentKey === url.searchParams.get('agentKey'));
    return { status: 200, body: { total: rows.length, rows: [...rows].reverse().map(row => usageRow(db, row)), aggregate: aggregateUsage(rows) } };
  }

  return null;
}
