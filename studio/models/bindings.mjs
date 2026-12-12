import { createHash } from 'node:crypto';
import { getRecord, AGENT_KEYS } from '../db.mjs';
import {
  PROBE_SCHEMA, roleProfile, capabilityMatrix, requestBodyFor, effortLevelsOf,
} from '../modelCapability.mjs';
import { adapterForProtocol } from '../execution/index.mjs';
import { now, coded, DEFAULT_PARAMS, publicModel } from './shared.mjs';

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

export function capabilityGaps(matrix, extraRequired, extraOptional) {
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

export function describeGaps(gaps) {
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

export function bindingStatus(db, sealer, agentKey) {
  const binding = getBinding(db, agentKey);
  const profile = roleProfile(agentKey);
  const base = {
    agentKey, label: profile.label, wired: profile.wired, wiring: profile.wiring,
    roleCategory: profile.wired ? 'live' : 'extended',
    modelId: binding.modelId, enabled: binding.enabled, configVersion: binding.configVersion,
    params: binding.params, budget: binding.budget,
    requiredCapabilities: [...profile.required, ...(binding.requiredCapabilities ?? [])],
    optionalCapabilities: [...profile.optional, ...(binding.optionalCapabilities ?? [])],
    recommendedCapabilities: Array.isArray(profile.recommendedCapabilities) ? [...profile.recommendedCapabilities] : [...profile.required],
    bindingHint: profile.bindingHint ?? null,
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
export function poolModel(db, record) {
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
