/**
 * Adapter Registry：执行适配器注册表 + 面向界面的配置描述。
 *
 * 新增一种 AI 工具时，只需要：
 * 1) 在 adapters/ 下实现 executeModel / executeAgentTask；
 * 2) 在 registry 里登记一条 descriptor（含状态与 configFields）。
 * 生产流水线、server 路由、界面字段渲染都不需要改。
 *
 * 没有实现的适配器必须显式标 not_installed / unavailable，禁止伪装连接成功。
 */

const FIELD_TYPES = ['text', 'url', 'password', 'number', 'select', 'json', 'boolean'];

/** 执行实现可以是函数，也可以是 { kind, run }；两种都算“已实现”。 */
function runnable(execute) {
  return typeof execute === 'function' || typeof execute?.run === 'function';
}

function field(definition) {
  const type = FIELD_TYPES.includes(definition.type) ? definition.type : 'text';
  return {
    key: definition.key,
    label: definition.label,
    type,
    required: definition.required === true,
    secret: definition.secret === true || type === 'password',
    default: definition.default ?? null,
    placeholder: definition.placeholder ?? '',
    help: definition.help ?? '',
    options: Array.isArray(definition.options) ? definition.options : null,
  };
}

export function defineAdapter(definition) {
  const descriptor = {
    id: definition.id,
    label: definition.label,
    version: definition.version ?? 1,
    semantics: definition.semantics === 'agent' ? 'agent' : 'model',
    status: ['available', 'not_installed', 'unavailable'].includes(definition.status) ? definition.status : 'unavailable',
    implemented: definition.implemented === true,
    protocols: Array.isArray(definition.protocols) ? definition.protocols : [],
    kinds: Array.isArray(definition.kinds) ? definition.kinds : ['language'],
    capabilities: Array.isArray(definition.capabilities) ? definition.capabilities : [],
    configFields: (definition.configFields ?? []).map(field),
    notes: definition.notes ?? '',
    execute: definition.execute ?? null,
  };
  if (descriptor.status === 'available' && (!descriptor.implemented || !runnable(descriptor.execute))) {
    // 状态与实现不一致时按不可用处理，避免界面显示“可用”但一调用就崩。
    descriptor.status = 'unavailable';
    descriptor.notes = `${descriptor.notes}（缺少执行实现，按不可用处理）`.trim();
  }
  return descriptor;
}

export function createAdapterRegistry(adapters = []) {
  const map = new Map();
  for (const adapter of adapters) register(adapter);

  function register(adapter) {
    const descriptor = defineAdapter(adapter);
    if (map.has(descriptor.id)) throw new Error(`执行适配器重复注册：${descriptor.id}`);
    map.set(descriptor.id, descriptor);
    return descriptor;
  }

  function get(id) {
    return id ? map.get(id) ?? null : null;
  }

  /** 按供应商协议挑一个可用适配器；多候选时按注册顺序取第一个。 */
  function resolveFor({ adapterId = null, protocol = null, semantics = 'model' } = {}) {
    if (adapterId) {
      const adapter = get(adapterId);
      if (!adapter) return { adapter: null, reason: `未注册的执行适配器：${adapterId}` };
      if (adapter.semantics !== semantics) return { adapter: null, reason: `${adapterId} 是 ${adapter.semantics} 型适配器，不能执行 ${semantics} 请求` };
      if (adapter.status !== 'available') return { adapter: null, reason: `${adapter.label} 当前状态为 ${adapter.status}` };
      return { adapter, reason: null };
    }
    if (!protocol) return { adapter: null, reason: '缺少 adapterId 或供应商协议，无法选择执行适配器' };
    const candidates = [...map.values()].filter(adapter => adapter.semantics === semantics
      && adapter.status === 'available' && adapter.protocols.includes(protocol));
    if (!candidates.length) return { adapter: null, reason: `没有可用的执行适配器支持协议 ${protocol}` };
    return { adapter: candidates[0], reason: null };
  }

  function list() {
    return [...map.values()];
  }

  /** 给界面的视图：去掉执行函数与任何敏感默认值，只留渲染字段。 */
  function describe(id = null) {
    const view = adapter => ({
      id: adapter.id,
      label: adapter.label,
      version: adapter.version,
      semantics: adapter.semantics,
      status: adapter.status,
      implemented: adapter.implemented,
      protocols: adapter.protocols,
      kinds: adapter.kinds,
      capabilities: adapter.capabilities,
      configFields: adapter.configFields.map(item => ({ ...item, default: item.secret ? null : item.default })),
      notes: adapter.notes,
    });
    return id ? (get(id) ? view(get(id)) : null) : list().map(view);
  }

  return { register, get, list, resolveFor, describe };
}

export { field as adapterField };
