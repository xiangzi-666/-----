import { createHash } from 'node:crypto';

/**
 * 模型能力矩阵（T1-4 收敛版）。
 *
 * 设计约束：
 * 1. 声明（model.capabilities）与实测（model.probe）分开保存，展示时并列，不互相覆盖；
 * 2. 实测四态：supported / unsupported / unknown / error。
 *    - unknown：尚未验证，或验证过程无法得出能力结论（例如工具没返回就无法验证回填）；
 *    - error：测试本身异常（超时、限流、5xx、响应格式非法），不能据此说模型支持或不支持；
 *    - unsupported：模型/接口给出确定的不支持答复。
 * 3. 探测带指纹（接入地址 + 模型名 + 版本 + 探测 schema）。模型名、地址或版本变更，
 *    或旧 schema 的探测记录，一律标记 stale，旧结论降级为「历史值」，不复用；
 * 4. 结构化输出区分原生协议（json_schema / json_mode）与仅提示词 JSON，不合并成一个布尔。
 */

export const PROBE_SCHEMA = 3;

export const PROBE_STATUS_LABELS = {
  supported: '实测支持',
  unsupported: '实测不支持',
  unknown: '未验证/无法判断',
  error: '探测异常（不能判断）',
};

export const CAPABILITY_ITEMS = [
  { id: 'text', label: '文本生成', probe: true, legacyKey: 'text' },
  { id: 'tools', label: '工具调用', probe: true, legacyKey: 'tools' },
  { id: 'toolResult', label: '工具结果回填', probe: true, legacyKey: 'toolResult' },
  { id: 'structuredOutput', label: '结构化输出（原生协议）', probe: true, legacyKey: 'structuredOutput' },
  { id: 'jsonPrompt', label: '提示词 JSON 遵循（非原生）', probe: true, legacyKey: null },
  { id: 'imageInput', label: '图片输入理解', probe: true, legacyKey: null },
  { id: 'videoInput', label: '视频输入理解', probe: true, legacyKey: null },
  { id: 'streaming', label: '流式输出', probe: true, legacyKey: 'streaming' },
  // MCP 是「执行策略」能力，不是 chat 接口能力：没有通用探测载荷，只能由一次真实
  // MCP 握手取证（ACP session/new + tools/list + tools/call）写入 probe.items。
  // 因此它们不在 PROBE_SET 里，不会被 /test 自动跑到，也不会因为声明就变成已验证。
  { id: 'mcpClient', label: 'MCP 客户端连接', probe: true, manualProbe: true, legacyKey: null },
  { id: 'mcpTools', label: 'MCP 工具发现', probe: true, manualProbe: true, legacyKey: null },
  { id: 'mcpToolCall', label: 'MCP 工具调用', probe: true, manualProbe: true, legacyKey: null },
  { id: 'image', label: '图片/视觉（旧字段，未区分输入与生成）', probe: false, legacyKey: 'image' },
  { id: 'multimodal', label: '多模态（旧字段，含义未定义）', probe: false, legacyKey: 'multimodal' },
];

/** 默认探测集合：文本、工具、结构化、图片、视频、流式；均为极小测试载荷。 */
export const PROBE_SET = ['text', 'tools', 'toolResult', 'structuredOutput', 'imageInput', 'videoInput', 'streaming'];

/** 只能由 MCP 握手取证写入的能力项（不在通用探测集合里）。 */
export const MCP_CAPABILITY_IDS = ['mcpClient', 'mcpTools', 'mcpToolCall'];

/**
 * 角色能力契约（来自当前真实实现）：
 * - director：有两条执行策略，满足任一即可绑定，不再强制 OpenAI tools：
 *   A「原生模型工具调用」= text + tools + toolResult（现有行为，保持不变）；
 *   B「MCP Agent 执行」= text + mcpClient + mcpTools + mcpToolCall（CLI 智能体经 MCP 调用业务工具）。
 *   两条策略产出同一套权威产物（director-plan / binding / timeline / validation）。
 * - reviewer：当前复核只要求模型按提示词返回 JSON，因此 text 必需，structuredOutput 可选；
 * - script_writer：执行链路尚未接入，只要求 text；状态标 configured-but-not-wired；
 * - video_reviewer：需要真实图片理解；视频输入可选（当前评审链路未使用视频）。
 */
export const ROLE_PROFILES = {
  director: {
    label: '导演', required: ['text', 'tools', 'toolResult'], optional: ['structuredOutput', 'streaming'],
    strategies: [
      {
        id: 'native-tools',
        label: '原生模型工具调用',
        required: ['text', 'tools', 'toolResult'],
        optional: ['structuredOutput', 'streaming'],
        executor: 'director-agent /v1/tasks mode=api',
        note: '模型直接返回 OpenAI tools/tool_calls，由 apiExecutor 执行工具并回填结果。',
      },
      {
        id: 'mcp-agent',
        label: 'MCP Agent 执行',
        required: ['text', 'mcpClient', 'mcpTools', 'mcpToolCall'],
        optional: ['streaming'],
        executor: 'director-agent /v1/tasks mode=mcp',
        note: 'CLI 智能体通过 MCP tools/list + tools/call 调用同一套业务工具；能力必须由一次真实 MCP 握手取证确认。',
      },
    ],
    wired: true, wiring: 'studio.pipeline.direct + director-agent /v1/tasks（api 或 mcp 策略）',
  },
  reviewer: {
    label: '复核', required: ['text'], optional: ['structuredOutput', 'streaming'],
    wired: true, wiring: 'studio.pipeline.review',
  },
  script_writer: {
    label: '编剧', required: ['text'], optional: ['structuredOutput'],
    wired: false, wiring: 'configured-but-not-wired：现有编剧执行链路尚未接入模型调用',
  },
  asset_generator: {
    label: '资产生成', required: ['text'], optional: ['imageInput'],
    wired: true, wiring: 'studio.resourceMeta.generateCustomDescriptorDraft（POST /api/resources/custom/draft + /api/resources/custom）',
  },
  video_reviewer: {
    label: '视频内容评审', required: ['text', 'imageInput'], optional: ['videoInput'],
    recommendedCapabilities: ['text', 'imageInput'],
    bindingHint: '必须绑定支持图片输入（imageInput）的多模态模型，否则 L2 语义/艺术评审将被阻断（blocked），无法用纯文本模型替代。',
    wired: true, wiring: 'wired:quality-semantic-review',
  },
  optimizer: {
    label: '导演优化', required: ['text'], optional: ['structuredOutput', 'imageInput'],
    recommendedCapabilities: ['text', 'structuredOutput', 'imageInput'],
    bindingHint: '需绑定支持 text 的模型（推荐同时支持 structuredOutput 与 imageInput 用于关键帧多模态拆解）；未绑定时参考拆解回退 video_reviewer，优化建议退化为确定性启发模式。',
    wired: true, wiring: 'studio.knowledge.optimize（参考拆解、规则检索与 A/B 优化）',
  },
  voice_tts: {
    label: '配音 TTS', required: [], optional: [],
    wired: false, wiring: '由本地 CosyVoice 服务承担，不走通用 chat 接口',
  },
};

export const ROLE_REQUIREMENTS = Object.fromEntries(Object.entries(ROLE_PROFILES).map(([key, profile]) => [key, profile.required]));

export const STATUS_LABELS = {
  verified: '实测可用（与声明一致）',
  'probe-only': '实测可用（未声明）',
  'declared-only': '仅声明，未实测',
  unsupported: '实测不支持',
  conflict: '声明与实测冲突',
  unknown: '未知（未探测）',
  error: '探测异常（不能判断）',
  stale: '探测已失效，需复测',
};

export function roleProfile(role) {
  const profile = ROLE_PROFILES[role] ?? { label: String(role ?? ''), required: ['text'], optional: [], wired: false, wiring: '未知角色' };
  return {
    ...profile,
    recommendedCapabilities: Array.isArray(profile.recommendedCapabilities) ? profile.recommendedCapabilities : [...(profile.required ?? [])],
    bindingHint: profile.bindingHint ?? null,
  };
}

/** 同一台机器上的 loopback 别名归一，容器与宿主机探测指纹才会一致。 */
export function normalizeEndpoint(raw) {
  try {
    const url = new URL(String(raw ?? ''));
    let host = url.hostname.toLowerCase();
    if (['host.docker.internal', 'localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1'].includes(host)) host = 'loopback';
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    return `${url.protocol}//${host}:${port}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return String(raw ?? '').trim().replace(/\/+$/, '');
  }
}

export function probeFingerprint({ baseUrl, protocol, modelName, modelVersion, probeSchema = PROBE_SCHEMA } = {}) {
  const core = [normalizeEndpoint(baseUrl), String(protocol ?? ''), String(modelName ?? '').trim(), String(modelVersion ?? '').trim(), String(probeSchema)];
  return createHash('sha256').update(core.join('|')).digest('hex').slice(0, 32);
}

/** 声明值只认显式布尔；缺字段一律 null（未知），不把缺省当 false。 */
export function declarationOf(model, item) {
  const caps = model?.capabilities ?? {};
  const key = item.id === item.legacyKey ? item.id : (caps[item.id] !== undefined ? item.id : item.legacyKey);
  if (!key || caps[key] === undefined || caps[key] === null) return null;
  return Boolean(caps[key]);
}

function legacyItems(probe) {
  const evidence = Array.isArray(probe?.evidence) ? probe.evidence : [];
  const seen = new Map();
  for (const entry of evidence) {
    if (!entry?.capability) continue;
    const id = entry.capability === 'image' ? 'image' : entry.capability;
    seen.set(id, {
      id,
      status: entry.ok ? 'supported' : 'unsupported',
      detail: String(entry.detail ?? '').slice(0, 300),
      at: probe?.testedAt ?? null,
    });
  }
  // 旧记录里 false 多半是字段默认值而不是真测过，只在 evidence 里出现过才算结论。
  const known = new Set(CAPABILITY_ITEMS.map(item => item.id));
  for (const id of Object.keys(probe?.capabilities ?? {})) {
    if (seen.has(id) || !known.has(id)) continue;
    seen.set(id, { id, status: 'unknown', detail: '旧版探测未覆盖该项，false 仅为字段默认值' });
  }
  return seen;
}

export function probeItemsOf(probe) {
  if (!probe) return new Map();
  if (Array.isArray(probe.items)) {
    return new Map(probe.items.filter(item => item?.id).map(item => [item.id, item]));
  }
  return legacyItems(probe);
}

/**
 * 探测记录状态：fresh / stale / none。
 * stale 原因逐条返回，供界面与报告直接展示。
 */
export function probeState(model, provider, { now = Date.now(), maxAgeMs = 30 * 24 * 3600 * 1000 } = {}) {
  const probe = model?.probe;
  if (!probe || !probe.testedAt) {
    return { state: 'none', stale: true, testedAt: null, ageMs: null, reasons: ['没有探测记录'], fingerprint: null, recordedFingerprint: null, serverModel: null };
  }
  const fingerprint = probeFingerprint({
    baseUrl: provider?.baseUrl, protocol: provider?.protocol,
    modelName: model.modelName, modelVersion: model.modelVersion,
  });
  const recorded = probe.fingerprint ?? null;
  const schema = Number(probe.probeSchema ?? 1);
  const reasons = [];
  if (schema !== PROBE_SCHEMA) reasons.push(`旧版探测 schema v${schema}（当前 v${PROBE_SCHEMA}）`);
  if (recorded && recorded !== fingerprint) reasons.push('模型名、接入地址或版本与探测时不一致');
  if (!recorded) reasons.push('探测记录没有指纹，无法确认模型与接口未变');
  if (probe.serverModel && model.modelName && probe.serverModel !== model.modelName && !String(probe.serverModel).includes(model.modelName)) {
    reasons.push(`服务端返回模型 ${probe.serverModel} 与登记的 ${model.modelName} 不同`);
  }
  const testedAtMs = Date.parse(probe.testedAt);
  const ageMs = Number.isFinite(testedAtMs) ? Math.max(0, now - testedAtMs) : null;
  if (ageMs !== null && ageMs > maxAgeMs) reasons.push(`探测已超过 ${Math.round(maxAgeMs / 86400000)} 天`);
  const stale = reasons.length > 0;
  return {
    state: stale ? 'stale' : 'fresh', stale, testedAt: probe.testedAt, ageMs, reasons,
    fingerprint, recordedFingerprint: recorded, probeSchema: schema, serverModel: probe.serverModel ?? null,
  };
}

function statusOf({ declared, probed, probeStatus, stale }) {
  if (stale) return declared === null && probed === undefined ? 'unknown' : 'stale';
  if (probeStatus === 'error') return 'error';
  if (probed === true) return declared === true ? 'verified' : (declared === false ? 'conflict' : 'probe-only');
  if (probed === false) return declared === true ? 'conflict' : 'unsupported';
  return declared === true ? 'declared-only' : 'unknown';
}

/**
 * 输出并列能力矩阵：
 * - declared：模型记录里的声明（true / false / null=未声明）
 * - probed：最新可信探测（true / false / null=未探测或探测异常）
 * - status：逐项标记（见 STATUS_LABELS）
 * - previous：探测失效时保留的历史值，明确标注不可复用
 */
export function capabilityMatrix(model, provider, options = {}) {
  const state = probeState(model, provider, options);
  const stale = state.state === 'stale';
  const items = probeItemsOf(model?.probe);
  // Sprint 4.3：同一个模型可以被多个业务角色复用，能力要按「调用方声明的角色」计算；
  // options.role === null 表示模型池视角（不按角色要求判缺口）。
  const hasRoleOption = Object.prototype.hasOwnProperty.call(options, 'role');
  const role = hasRoleOption ? options.role : (model?.role ?? null);
  const profile = role
    ? roleProfile(role)
    : { label: '模型池', required: [], optional: [], wired: false, wiring: '全局模型池不绑定业务角色', strategies: [] };
  const required = profile.required;
  const optional = profile.optional;
  const rows = CAPABILITY_ITEMS.map(item => {
    const declared = declarationOf(model, item);
    const probeItem = items.get(item.id);
    const probed = probeItem && ['supported', 'unsupported'].includes(probeItem.status)
      ? probeItem.status === 'supported'
      : null;
    const status = item.probe
      ? statusOf({ declared, probed, probeStatus: probeItem?.status, stale })
      : (declared === null ? 'unknown' : (stale ? 'stale' : 'declared-only'));
    return {
      id: item.id,
      label: item.label,
      probeable: item.probe,
      requiredForRole: required.includes(item.id),
      optionalForRole: optional.includes(item.id),
      declared,
      probed,
      status,
      statusLabel: STATUS_LABELS[status],
      detail: probeItem?.detail ?? null,
      testedAt: stale ? null : (probeItem?.at ?? state.testedAt ?? null),
      previous: stale && probeItem ? { status: probeItem.status, detail: probeItem.detail ?? null, at: probeItem.at ?? state.testedAt ?? null } : null,
      note: item.probe ? null : '旧字段没有对应探测项，只能显示声明',
    };
  });
  // 探测失效时，声明与旧结论的差异只作为历史信息，不计入「当前冲突」。
  const conflicts = stale ? [] : rows.filter(row => row.status === 'conflict' || (row.declared === false && row.probed === true));
  // 未知、异常、仅声明都不算满足角色要求；实测支持即使未声明（probe-only）也算通过。
  const gaps = rows.filter(row => row.requiredForRole && !['verified', 'probe-only'].includes(row.status));
  // 多策略角色（当前只有导演）：逐条策略算缺口，任一策略满足即可绑定。
  const strategies = (profile.strategies ?? []).map(strategy => {
    const strategyGaps = rows
      .filter(row => strategy.required.includes(row.id) && !['verified', 'probe-only'].includes(row.status))
      .map(row => ({ id: row.id, label: row.label, status: row.status, statusLabel: row.statusLabel }));
    return {
      id: strategy.id,
      label: strategy.label,
      required: strategy.required,
      executor: strategy.executor ?? null,
      note: strategy.note ?? null,
      gaps: strategyGaps,
      ok: strategyGaps.length === 0,
    };
  });
  const satisfiedStrategy = strategies.find(strategy => strategy.ok) ?? null;
  const readyByStrategy = strategies.length ? Boolean(satisfiedStrategy) : gaps.length === 0;
  return {
    model: {
      id: model?.id ?? null, modelName: model?.modelName ?? null, role,
      roleLabel: profile.label, roleWired: profile.wired, roleWiring: profile.wiring,
      modelVersion: model?.modelVersion ?? null,
      providerId: provider?.id ?? null, providerName: provider?.name ?? null,
      protocol: provider?.protocol ?? null, baseUrl: provider?.baseUrl ?? null,
    },
    probe: state,
    required,
    optional,
    items: rows,
    conflicts: conflicts.map(row => ({
      id: row.id, label: row.label, declared: row.declared, probed: row.probed,
      note: row.declared === false ? '记录声明不支持，但实测可用' : '记录声明支持，但实测未通过',
    })),
    gaps: gaps.map(row => ({ id: row.id, label: row.label, status: row.status, statusLabel: row.statusLabel })),
    strategies,
    satisfiedStrategy: satisfiedStrategy ? satisfiedStrategy.id : null,
    readyForRole: readyByStrategy && state.state === 'fresh',
    // 模型池视角：只关心「能力是否真实验证过」，不按某个角色的门槛下结论。
    poolReady: state.state === 'fresh',
    checkedForRole: role ?? null,
    summary: {
      declared: rows.filter(row => row.declared === true).length,
      verified: rows.filter(row => row.status === 'verified' || row.status === 'probe-only').length,
      unsupported: rows.filter(row => row.status === 'unsupported').length,
      unknown: rows.filter(row => row.status === 'unknown' || row.status === 'declared-only').length,
      error: rows.filter(row => row.status === 'error').length,
      conflicts: conflicts.length,
      stale: state.stale,
    },
  };
}

/** 模型支持的推理参数（未声明一律不发送，避免无条件传 reasoning_effort 导致 400）。 */export const PARAM_SUPPORT = {
  temperature: 'standard',
  topP: 'standard',
  maxTokens: 'standard',
  timeoutMs: 'client',
  retries: 'client',
  contextWindowTokens: 'standard',
  reasoningEffort: 'optional',
};

/**
 * 把本系统模型参数字典转换成实际请求体。只输出明确支持的字段：
 * - reasoningEffort 仅在 model.paramSupport.reasoningEffort === true 时发送；
 * - 未声明支持时绝不发送，并返回 skipped 供界面和台账记录。
 */
export function requestBodyFor(model, params = {}) {
  const merged = { ...(model?.params ?? {}), ...(params ?? {}) };
  const body = {};
  const applied = [];
  const skipped = [];
  const add = (key, field, value) => {
    if (value === undefined || value === null || value === '') return;
    body[field] = value;
    applied.push(key);
  };
  add('temperature', 'temperature', Number.isFinite(Number(merged.temperature)) ? Number(merged.temperature) : undefined);
  add('topP', 'top_p', Number.isFinite(Number(merged.topP)) ? Number(merged.topP) : undefined);
  add('maxTokens', 'max_tokens', Number.isFinite(Number(merged.maxTokens)) ? Number(merged.maxTokens) : undefined);
  if (merged.reasoningEffort !== undefined && merged.reasoningEffort !== null && merged.reasoningEffort !== '') {
    if (model?.paramSupport?.reasoningEffort === true) {
      body.reasoning_effort = String(merged.reasoningEffort);
      applied.push('reasoningEffort');
    } else {
      skipped.push({ key: 'reasoningEffort', reason: '该模型未声明支持 reasoningEffort，未发送' });
    }
  }
  return { body, applied, skipped };
}

/**
 * 推理强度档位：只认模型真实声明的档位（豆包 CLI 目录 / paramSupport.efforts）。
 * 未声明就是「该模型不提供推理强度」，界面不显示可选项，也不会把 effort 发出去。
 */
export function effortLevelsOf(model) {
  const doubao = model?.custom?.doubao ?? {};
  const declared = Array.isArray(model?.paramSupport?.efforts)
    ? model.paramSupport.efforts
    : (Array.isArray(doubao.efforts) ? doubao.efforts : []);
  const supported = model?.paramSupport?.reasoningEffort === true || declared.length > 0;
  const levels = declared.length ? [...declared] : (supported ? ['low', 'medium', 'high'] : []);
  const defaultLevel = model?.paramSupport?.defaultEffort ?? doubao.defaultEffort ?? levels[0] ?? null;
  return { supported, levels, defaultLevel };
}

