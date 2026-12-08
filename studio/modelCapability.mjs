import { createHash } from 'node:crypto';

/**
 * 模型能力矩阵（MOD-01 / D-08）。
 *
 * 设计约束：
 * 1. 声明（model.capabilities）与实测（model.probe）分开保存，展示时并列，不互相覆盖；
 * 2. 实测三态：supported / unsupported / unknown（未探测 ≠ 不支持）；
 * 3. 探测带指纹（接入地址 + 模型名 + 版本 + 探测 schema）。模型名、地址或版本变更，
 *    或旧 schema 的探测记录，一律标记 stale，旧结论降级为「历史值」，不复用。
 */

export const PROBE_SCHEMA = 2;

export const CAPABILITY_ITEMS = [
  { id: 'text', label: '文本', probe: true, legacyKey: 'text' },
  { id: 'structuredOutput', label: '结构化输出', probe: true, legacyKey: 'structuredOutput' },
  { id: 'tools', label: '工具调用', probe: true, legacyKey: 'tools' },
  { id: 'toolResult', label: '工具结果回填', probe: true, legacyKey: 'toolResult' },
  { id: 'imageInput', label: '图片输入', probe: true, legacyKey: null },
  { id: 'videoInput', label: '视频输入', probe: true, legacyKey: null },
  { id: 'streaming', label: '流式输出', probe: true, legacyKey: 'streaming' },
  { id: 'image', label: '图片/视觉（旧字段，未区分输入与生成）', probe: false, legacyKey: 'image' },
  { id: 'multimodal', label: '多模态（旧字段，含义未定义）', probe: false, legacyKey: 'multimodal' },
];

/** 最小探测覆盖文本、结构化、工具、图片、视频；流式随文本一并测。 */
export const PROBE_SET = CAPABILITY_ITEMS.filter(item => item.probe).map(item => item.id);

export const ROLE_REQUIREMENTS = {
  director: ['text', 'structuredOutput', 'tools', 'toolResult'],
  reviewer: ['text', 'structuredOutput'],
  script_writer: ['text', 'structuredOutput'],
  // 资产生成属「图片输出」，当前没有输出探测项，只记文本；图像生成能力标未知。
  asset_generator: ['text'],
  video_reviewer: ['text', 'imageInput', 'videoInput'],
  optimizer: ['text', 'structuredOutput'],
  // 语音由本地 CosyVoice 服务承担，不走通用 chat 接口。
  voice_tts: [],
};

export const STATUS_LABELS = {
  verified: '实测可用（与声明一致）',
  'probe-only': '实测可用（未声明）',
  'declared-only': '仅声明，未实测',
  unsupported: '实测不支持',
  conflict: '声明与实测冲突',
  unknown: '未知（未探测）',
  stale: '探测已失效，需复测',
};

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

function statusOf({ declared, probed, stale }) {
  if (stale) return declared === null && probed === undefined ? 'unknown' : 'stale';
  if (probed === true) return declared === true ? 'verified' : (declared === false ? 'conflict' : 'probe-only');
  if (probed === false) return declared === true ? 'conflict' : 'unsupported';
  return declared === true ? 'declared-only' : 'unknown';
}

/**
 * 输出并列能力矩阵：
 * - declared：模型记录里的声明（true / false / null=未声明）
 * - probed：最新可信探测（true / false / null=未探测）
 * - status：逐项标记（见 STATUS_LABELS）
 * - previous：探测失效时保留的历史值，明确标注不可复用
 */
export function capabilityMatrix(model, provider, options = {}) {
  const state = probeState(model, provider, options);
  const items = probeItemsOf(model?.probe);
  const role = model?.role ?? null;
  const required = ROLE_REQUIREMENTS[role] ?? [];
  const rows = CAPABILITY_ITEMS.map(item => {
    const declared = declarationOf(model, item);
    const probeItem = items.get(item.id);
    const probed = probeItem && ['supported', 'unsupported'].includes(probeItem.status)
      ? probeItem.status === 'supported'
      : null;
    const status = item.probe ? statusOf({ declared, probed, stale: state.stale }) : (declared === null ? 'unknown' : (state.stale ? 'stale' : 'declared-only'));
    return {
      id: item.id,
      label: item.label,
      probeable: item.probe,
      requiredForRole: required.includes(item.id),
      declared,
      probed,
      status,
      statusLabel: STATUS_LABELS[status],
      detail: probeItem?.detail ?? null,
      testedAt: state.stale ? null : (probeItem?.at ?? state.testedAt ?? null),
      previous: state.stale && probeItem ? { status: probeItem.status, detail: probeItem.detail ?? null, at: probeItem.at ?? state.testedAt ?? null } : null,
      note: item.probe ? null : '旧字段没有对应探测项，只能显示声明',
    };
  });
  // 探测失效时，声明与旧结论的差异只作为历史信息，不计入「当前冲突」。
  const conflicts = state.stale ? [] : rows.filter(row => row.status === 'conflict' || (row.declared === false && row.probed === true));
  const gaps = rows.filter(row => row.requiredForRole && row.status !== 'verified');
  return {
    model: {
      id: model?.id ?? null, modelName: model?.modelName ?? null, role,
      modelVersion: model?.modelVersion ?? null,
      providerId: provider?.id ?? null, providerName: provider?.name ?? null,
      protocol: provider?.protocol ?? null, baseUrl: provider?.baseUrl ?? null,
    },
    probe: state,
    required,
    items: rows,
    conflicts: conflicts.map(row => ({
      id: row.id, label: row.label, declared: row.declared, probed: row.probed,
      note: row.declared === false ? '记录声明不支持，但实测可用' : '记录声明支持，但实测未通过',
    })),
    gaps: gaps.map(row => ({ id: row.id, status: row.status, statusLabel: row.statusLabel })),
    readyForRole: gaps.length === 0 && state.state === 'fresh',
    summary: {
      declared: rows.filter(row => row.declared === true).length,
      verified: rows.filter(row => row.status === 'verified').length,
      unsupported: rows.filter(row => row.status === 'unsupported').length,
      unknown: rows.filter(row => row.status === 'unknown' || row.status === 'declared-only').length,
      conflicts: conflicts.length,
      stale: state.stale,
    },
  };
}
