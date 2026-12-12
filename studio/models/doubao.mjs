import { randomUUID } from 'node:crypto';
import { listRecords, putRecord, fail, MODEL_ROLES } from '../db.mjs';
import { bridgeBaseUrl, bridgeStatus, bridgeCatalog, bridgeHealth, describeBridgeFailure, readBridgeToken } from '../doubao/client.mjs';
import { DOUBAO_PROVIDER_PROTOCOL, DOUBAO_PROVIDER_NAME, diffCatalog, catalogFingerprint, UNKNOWN_FIELDS } from '../doubao/catalog.mjs';
import { now, coded, DEFAULT_PARAMS, doubaoModelView } from './shared.mjs';

export { doubaoModelView };

export function isDoubaoProvider(provider) {
  return provider?.protocol === DOUBAO_PROVIDER_PROTOCOL;
}

/** 豆包 CLI 只有一个供应来源：按协议查，不用固定 UUID 猜。 */
export function findDoubaoProvider(db) {
  return listRecords(db, 'providers').find(provider => isDoubaoProvider(provider) && !provider.archived) ?? null;
}

/** 供应来源的 baseUrl 指向宿主桥接的 OpenAI 兼容前缀（内部使用，不要求用户填写）。 */
export function doubaoProviderBaseUrl() {
  return `${bridgeBaseUrl()}/v1`;
}

/**
 * 建立/修复豆包 CLI 供应来源：不写 API Key，不要求 Base URL。
 * 连接前先体检桥接、CLI 版本与登录状态，任一项不满足就明确失败，不登记假来源。
 */
export async function ensureDoubaoProvider(db, { name = DOUBAO_PROVIDER_NAME, sealer = null } = {}) {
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

/**
 * 模型目录同步（豆包）：新增 / 更新 / 下架标记，不删除、不改名、不自动换模型。
 * CLI 断开或同步失败时保留上次目录并标 stale，历史用量与绑定不受影响。
 */
export async function syncDoubaoCatalog(db, provider, { refresh = true, defaultRole = 'reviewer' } = {}) {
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
