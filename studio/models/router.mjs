import { randomUUID } from 'node:crypto';
import { getRecord, listRecords, putRecord, fail, AGENT_KEYS, MODEL_ROLES } from '../db.mjs';
import {
  PROBE_SCHEMA, PROBE_SET, ROLE_REQUIREMENTS, roleProfile,
  probeFingerprint, capabilityMatrix, effortLevelsOf,
} from '../modelCapability.mjs';
import { adapterForProtocol } from '../execution/index.mjs';
import { bridgeBaseUrl, bridgeStatus, bridgeCatalog, bridgeHealth, describeBridgeFailure } from '../doubao/client.mjs';
import { DOUBAO_PROVIDER_PROTOCOL, DOUBAO_PROVIDER_NAME, UNKNOWN_FIELDS } from '../doubao/catalog.mjs';
import {
  VALID_KINDS, VALID_PROTOCOLS, VALID_CATEGORIES, BILLING, DEFAULT_PARAMS, execution,
  now, coded, validateBaseUrl, publicProvider, publicModel, listProviders, listModels,
  numberOrNull, stringList, usageRow, aggregateUsage, usageSnapshot,
} from './shared.mjs';
import {
  isDoubaoProvider, findDoubaoProvider, doubaoProviderBaseUrl, ensureDoubaoProvider, syncDoubaoCatalog,
} from './doubao.mjs';
import {
  getBinding, resolveModelDetailed, capabilityGaps, describeGaps, resolveAgentConfig,
  freezeModelSnapshot, bindingStatus, poolModel,
} from './bindings.mjs';
import {
  mergeMcpProbeItems, fetchModelCatalog, categoryFor, modelCapabilitiesFor,
  testProviderConnection, probeModel,
} from './probe.mjs';

export async function modelApi(method, path, body, deps) {
  const { db, sealer, search } = deps;

  // ── Sprint 4.3：全局模型池 ─────────────────────────────────────────────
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
    const query = search instanceof URLSearchParams ? search : url.searchParams;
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
      const next = { ...provider, enabled: false, archived: true, archivedAt: now(), configVersion: Number(provider.configVersion ?? 1) + 1, updatedAt: now() };
      putRecord(db, 'providers', id, next);
      return { status: 200, body: { ok: true, archived: true, provider: publicProvider(next) } };
    }

    if (action === 'test' && method === 'POST') {
      if (isDoubaoProvider(provider)) {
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
  if (method === 'GET' && path.split('?')[0] === '/api/models') {
    const url = new URL(path, 'http://localhost');
    const query = search instanceof URLSearchParams
      ? search
      : (typeof search === 'string' && search ? new URLSearchParams(search.replace(/^\?/, '')) : url.searchParams);
    const enabledParam = query.get('enabled');
    return {
      status: 200,
      body: listModels(db, {
        role: query.get('role'),
        providerId: query.get('providerId'),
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
      if (isDoubaoModel && !Array.isArray(body.capabilities)) scope = 'role';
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
  if (method === 'GET' && path.split('?')[0] === '/api/usage') {
    const url = new URL(path, 'http://localhost');
    const query = search instanceof URLSearchParams
      ? search
      : (typeof search === 'string' && search ? new URLSearchParams(search.replace(/^\?/, '')) : url.searchParams);
    const hasFilter = ['projectId', 'jobId', 'agentKey'].some(key => query.get(key));
    if (!hasFilter) return { status: 200, body: usageSnapshot(db, 50) };
    let rows = listRecords(db, 'usage_log');
    if (query.get('projectId')) rows = rows.filter(r => r.projectId === query.get('projectId'));
    if (query.get('jobId')) rows = rows.filter(r => r.jobId === query.get('jobId'));
    if (query.get('agentKey')) rows = rows.filter(r => r.agentKey === query.get('agentKey'));
    return { status: 200, body: { total: rows.length, rows: [...rows].reverse().map(row => usageRow(db, row)), aggregate: aggregateUsage(rows) } };
  }

  return null;
}
