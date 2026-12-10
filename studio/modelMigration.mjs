import { randomUUID } from 'node:crypto';
import { getRecord, listRecords, putRecord, AGENT_KEYS, MODEL_ROLES } from './db.mjs';
import { normalizeEndpoint, roleProfile } from './modelCapability.mjs';

/**
 * 旧模型配置识别与增量迁移（T1-4）。
 *
 * 原则：
 * 1. 只读识别优先：report 不改任何表、不改 settings、不读日志密钥；
 * 2. apply 只在显式 {dryRun:false, apply:true} 时执行，且幂等：
 *    供应商按“归一化 baseUrl + 协议”或 migrationKey 复用；模型按
 *    “providerId + providerModelName + role”复用；已有绑定绝不覆盖；
 * 3. 不删除任何 settings / providers / models / bindings / jobs；
 * 4. 不由迁移自动探测模型能力；迁移出的绑定明确标 needsProbe。
 */

const DEFAULT_PARAMS = { temperature: 0.7, topP: 1.0, maxTokens: 2048, timeoutMs: 30000, retries: 1 };

function now() { return new Date().toISOString(); }

function safeSettings(db, id) {
  const row = db.prepare('SELECT value FROM settings WHERE id=?').get(id);
  if (!row) return null;
  try { return JSON.parse(row.value); } catch { return { invalid: true }; }
}

function credentialState(value) {
  const sealed = typeof value?.key === 'string' && value.key.trim();
  return { configured: Boolean(sealed), reference: sealed ? 'sealed:settings' : null, last4: null };
}

function sourceOfSettings(db, node, role) {
  const value = safeSettings(db, node);
  if (!value) return null;
  const baseUrl = String(value.url ?? '').trim();
  const modelName = String(value.model ?? '').trim();
  if (!baseUrl && !modelName) return null;
  return {
    source: `settings:${node}`,
    origin: 'settings',
    agentRole: role,
    roleLabel: roleProfile(role).label,
    baseUrl,
    modelName,
    credential: credentialState(value),
    issues: [
      ...(!baseUrl ? ['缺少 baseUrl'] : []),
      ...(!modelName ? ['缺少模型名'] : []),
    ],
    mappable: Boolean(baseUrl && modelName),
    legacyShape: { url: baseUrl, model: modelName, key: value.key ? '[已配置 sealed key]' : '' },
  };
}

function sourceOfEnv(env, { baseKey, modelKey, keyKey, role }) {
  const baseUrl = String(env?.[baseKey] ?? '').trim();
  const modelName = String(env?.[modelKey] ?? '').trim();
  const rawKey = String(env?.[keyKey] ?? '');
  if (!baseUrl && !modelName && !rawKey) return null;
  return {
    source: `env:${baseKey}`,
    origin: 'process-env',
    agentRole: role,
    roleLabel: roleProfile(role).label,
    baseUrl,
    modelName,
    credential: { configured: Boolean(rawKey), reference: rawKey ? 'env:raw-key' : null, last4: null },
    issues: [
      ...(!baseUrl ? ['进程环境缺少 Base URL'] : []),
      ...(!modelName ? ['进程环境缺少模型名'] : []),
    ],
    mappable: Boolean(baseUrl && modelName),
    rawKey: rawKey || null,
    legacyShape: { baseUrl, modelName, key: rawKey ? '[进程环境变量]' : '' },
  };
}

export function collectLegacySources(db, env = process.env) {
  const sources = [];
  for (const [node, role] of [['director', 'director'], ['reviewer', 'reviewer']]) {
    const source = sourceOfSettings(db, node, role);
    if (source) sources.push(source);
  }
  for (const item of [
    { baseKey: 'DIRECTOR_API_BASE_URL', modelKey: 'DIRECTOR_API_MODEL', keyKey: 'DIRECTOR_API_KEY', role: 'director' },
    { baseKey: 'DIRECTOR_REVIEWER_BASE_URL', modelKey: 'DIRECTOR_REVIEWER_MODEL', keyKey: 'DIRECTOR_REVIEWER_API_KEY', role: 'reviewer' },
  ]) {
    const source = sourceOfEnv(env, item);
    if (source) sources.push(source);
  }
  return sources.map(({ rawKey, ...source }) => ({ ...source, hasRawKey: Boolean(rawKey) }));
}

function jobsWithoutSnapshot(jobs) {
  return jobs.filter(job => {
    if (job.input?.mode && job.input.mode !== 'production') return false;
    return ['director', 'reviewer'].some(role => {
      const config = job.config?.[role];
      if (!config) return true;
      return !config.snapshot || !config.modelId;
    });
  }).map(job => ({
    jobId: job.id, status: job.status ?? null, created: job.created ?? null,
    directorSnapshot: Boolean(job.config?.director?.snapshot),
    reviewerSnapshot: Boolean(job.config?.reviewer?.snapshot),
    directorModelId: job.config?.director?.modelId ?? null,
    reviewerModelId: job.config?.reviewer?.modelId ?? null,
  }));
}

export function migrationReport(db, env = process.env) {
  const sources = collectLegacySources(db, env);
  const providers = listRecords(db, 'providers');
  const models = listRecords(db, 'models');
  const bindings = Object.fromEntries(AGENT_KEYS.map(key => [key, getRecord(db, 'agent_bindings', key) ?? null]));
  const jobs = listRecords(db, 'jobs');
  const rolesWithoutBinding = AGENT_KEYS.filter(key => !bindings[key]?.modelId);
  const bindingsWithDisabled = AGENT_KEYS.filter(key => {
    const binding = bindings[key];
    if (!binding?.modelId) return false;
    const model = models.find(item => item.id === binding.modelId);
    if (!model || !model.enabled || model.archived) return true;
    const provider = providers.find(item => item.id === model.providerId);
    return !provider || !provider.enabled || provider.archived;
  });
  const providerIds = new Set(providers.map(item => item.id));
  const modelIds = new Set(models.map(item => item.id));
  return {
    schema: 'model-migration-report/1',
    generatedAt: now(),
    legacySources: sources,
    legacySettingsStillPresent: ['director', 'reviewer'].some(node => {
      const value = safeSettings(db, node);
      return Boolean(value && (value.url || value.model || value.key));
    }),
    inventory: {
      providers: providers.length, models: models.length,
      bindings: AGENT_KEYS.filter(key => bindings[key]?.modelId).length,
      jobs: jobs.length,
    },
    integrity: {
      modelsWithoutProvider: models.filter(model => !providerIds.has(model.providerId)).map(model => model.id),
      providersWithoutModels: providers.filter(provider => !models.some(model => model.providerId === provider.id)).map(provider => provider.id),
      bindingsPointingToMissingModel: AGENT_KEYS.filter(key => bindings[key]?.modelId && !modelIds.has(bindings[key].modelId)),
    },
    rolesWithoutBinding,
    bindingsWithDisabled,
    jobsWithoutSnapshot: jobsWithoutSnapshot(jobs),
    rules: [
      'settings 只读保留，不删除、不改写；导演/复核不再从旧 settings 静默兜底。',
      '供应商按“归一化 baseUrl + 协议”复用，模型按“providerId + providerModelName + role”复用。',
      '已有角色绑定绝不覆盖；迁移模型没有探测结论，绑定会明确标 needsProbe，不能直接执行任务。',
      '历史任务不做破坏性回填；缺少快照的任务只在报告中列出。',
    ],
  };
}

function findProvider(db, source) {
  const providers = listRecords(db, 'providers');
  const target = normalizeEndpoint(source.baseUrl);
  return providers.find(provider => normalizeEndpoint(provider.baseUrl) === target && provider.protocol === 'openai-compatible')
    ?? providers.find(provider => provider.migrationKey === `legacy:${source.source}`)
    ?? null;
}

function findModel(db, providerId, source) {
  return listRecords(db, 'models').find(model =>
    model.providerId === providerId
    && (model.providerModelName ?? model.modelName) === source.modelName
    && model.role === source.agentRole) ?? null;
}

/**
 * 执行迁移。默认 dryRun，只有 { dryRun: false, apply: true } 才写库。
 * applyBindings=false 时只建供应商/模型，不碰绑定。
 */
export function applyMigration(db, sealer, { env = process.env, dryRun = true, apply = false, applyBindings = false } = {}) {
  const report = migrationReport(db, env);
  const plan = report.legacySources.filter(source => source.mappable).map(source => ({
    source: source.source, agentRole: source.agentRole,
    action: findProvider(db, source) ? 'reuse-provider' : 'create-provider',
  }));
  if (dryRun !== false || apply !== true) {
    return { applied: false, dryRun: true, plan, report };
  }
  const envKeys = {
    'env:DIRECTOR_API_BASE_URL': env.DIRECTOR_API_KEY,
    'env:DIRECTOR_REVIEWER_BASE_URL': env.DIRECTOR_REVIEWER_API_KEY,
  };
  const createdProviders = [];
  const reusedProviders = [];
  const createdModels = [];
  const reusedModels = [];
  const bindingsCreated = [];
  const bindingsSkipped = [];
  const skippedSources = [];
  let providerRecords = listRecords(db, 'providers');
  for (const source of report.legacySources) {
    if (!source.mappable) { skippedSources.push({ source: source.source, reason: source.issues.join('；') }); continue; }
    let provider = findProvider(db, source);
    if (provider) {
      reusedProviders.push({ providerId: provider.id, source: source.source });
    } else {
      const raw = String(envKeys[source.source] ?? '').trim() || null;
      provider = {
        id: randomUUID(),
        name: `迁移：${source.roleLabel}旧配置`.slice(0, 120),
        kind: 'language', providerType: 'language', protocol: 'openai-compatible',
        baseUrl: source.baseUrl,
        apiKeySealed: raw ? sealer.seal(raw) : '',
        keyLast4: raw ? raw.slice(-4) : '',
        billing: 'unknown',
        enabled: true,
        note: `由 ${source.source} 增量迁移；原始 settings/环境变量保留`,
        supportedInterfaces: ['openai-chat', 'openai-models'],
        connection: { status: 'unknown', ok: null, checkedAt: null, latencyMs: null, error: null, errorKind: null },
        source: 'legacy-migration',
        migrationKey: `legacy:${source.source}`,
        configVersion: 1,
        createdAt: now(), updatedAt: now(),
      };
      putRecord(db, 'providers', provider.id, provider);
      providerRecords = listRecords(db, 'providers');
      createdProviders.push({ providerId: provider.id, source: source.source, baseUrl: provider.baseUrl });
    }
    let model = findModel(db, provider.id, source);
    if (model) {
      reusedModels.push({ modelId: model.id, source: source.source });
    } else {
      model = {
        id: randomUUID(), providerId: provider.id,
        modelName: source.modelName, providerModelName: source.modelName, displayName: source.modelName,
        role: source.agentRole, category: 'language',
        capabilities: { text: true },
        params: { ...DEFAULT_PARAMS },
        modelVersion: null,
        contextWindowTokens: null,
        maxOutputTokens: null,
        paramSupport: { reasoningEffort: null },
        enabled: true,
        source: 'legacy-migration',
        sourceMeta: { migratedFrom: source.source, migratedAt: now() },
        configVersion: 1,
        probe: { ok: null, latencyMs: null, detail: null, testedAt: null },
        createdAt: now(), updatedAt: now(),
      };
      putRecord(db, 'models', model.id, model);
      createdModels.push({ modelId: model.id, source: source.source, modelName: model.modelName, role: model.role, needsProbe: true });
    }
    if (applyBindings) {
      if (!MODEL_ROLES.includes(source.agentRole)) {
        bindingsSkipped.push({ agentKey: source.agentRole, reason: '角色不在模型角色表中' });
        continue;
      }
      const current = getRecord(db, 'agent_bindings', source.agentRole);
      if (current?.modelId) {
        bindingsSkipped.push({ agentKey: source.agentRole, reason: `已有绑定 ${current.modelId}，迁移不覆盖` });
      } else {
        putRecord(db, 'agent_bindings', source.agentRole, {
          id: source.agentRole, agentKey: source.agentRole, modelId: model.id, enabled: true,
          params: {}, budget: null, requiredCapabilities: [], optionalCapabilities: [],
          configVersion: 1,
          lastVerification: { at: now(), ready: false, reason: 'legacy-migrated; needs capability probe' },
          updatedAt: now(),
        });
        bindingsCreated.push({ agentKey: source.agentRole, modelId: model.id, needsProbe: true });
      }
    }
  }
  return {
    applied: true, dryRun: false, applyBindings,
    createdProviders, reusedProviders, createdModels, reusedModels,
    bindingsCreated, bindingsSkipped, skippedSources,
    after: migrationReport(db, env),
  };
}

/** 独立 HTTP 处理器：由 server.mjs 在 modelApi 之前/之后接入，避免共享路由继续膨胀。 */
export function modelMigrationApi(method, path, body, { db, sealer }) {
  if (method === 'GET' && path === '/api/model-migration/report') {
    return { status: 200, body: migrationReport(db) };
  }
  if (method === 'POST' && path === '/api/model-migration/apply') {
    const result = applyMigration(db, sealer, {
      dryRun: body?.dryRun !== false,
      apply: body?.apply === true,
      applyBindings: body?.applyBindings === true,
    });
    return { status: 200, body: result };
  }
  return null;
}
