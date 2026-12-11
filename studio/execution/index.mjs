/**
 * 统一 AI 执行层门面。
 *
 * 业务角色（导演 / 复核 / 编剧 / 未来的智能体）只看到：
 *   executeModel(request, options)  /  executeAgentTask(request, options)
 * 以及统一的 ExecutionResult。供应商差异、认证方式、超时、取消、遥测
 * 都在适配器内部完成。
 *
 * 关键约束：
 * - 未注册或未实现的适配器明确报 ADAPTER_UNAVAILABLE / ADAPTER_NOT_INSTALLED，
 *   不做“失败后偷偷换模型/换来源”的兜底。
 * - 能力不足时在执行前拒绝（EXECUTION_CAPABILITY_UNSUPPORTED），不把不支持
 *   的参数硬发出去再让供应商 400。
 */
import { createAdapterRegistry } from './registry.mjs';
import { createChatAdapter } from './adapters/openaiCompatible.mjs';
import { cliAdapterDescriptor } from './adapters/agentCli.mjs';
import { createDoubaoCliAdapter } from './adapters/doubaoCli.mjs';
import { createDoubaoCliAgentAdapter } from './adapters/doubaoCliAgent.mjs';
import {
  EXECUTION_SCHEMA_VERSION,
  MODEL_CAPABILITIES,
  AGENT_CAPABILITIES,
  capabilityProfile,
  executionRequest,
  executionResult,
  missingCapabilities,
  normalizeBaseUrl,
  usageDetail,
} from './contracts.mjs';

export { EXECUTION_SCHEMA_VERSION, MODEL_CAPABILITIES, AGENT_CAPABILITIES, capabilityProfile, executionRequest, executionResult, usageDetail };

function coded(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

/** 供应商协议 → 默认适配器。新增协议时只改这张表。 */
export const PROTOCOL_ADAPTERS = {
  'openai-compatible': 'openai-compatible',
  'llama-cpp': 'llama-cpp',
  'custom-endpoint': 'custom-endpoint',
  'doubao-cli': 'doubao-cli',
};

export function adapterForProtocol(protocol) {
  return PROTOCOL_ADAPTERS[String(protocol ?? '')] ?? null;
}

const SHARED_MODEL_FIELDS = [
  { key: 'baseUrl', label: 'Base URL', type: 'url', required: true, help: '兼容接口根地址，例如 http://127.0.0.1:8080/v1' },
  { key: 'apiKey', label: '密钥', type: 'password', required: false, secrets: true, help: '只写不读；本地服务可留空' },
  { key: 'modelName', label: '模型名称', type: 'text', required: true, help: '供应商侧真实模型名' },
  { key: 'timeoutMs', label: '超时（毫秒）', type: 'number', required: false, default: 150000 },
  { key: 'params', label: '推理参数', type: 'json', required: false, help: 'temperature / top_p / max_tokens / reasoning_effort，未知参数会被剔除' },
];

export function createExecutionLayer({ telemetry = null, logger = console } = {}) {
  const chatAdapter = createChatAdapter({ id: 'openai-compatible', label: 'OpenAI 兼容接口' });
  const llamaAdapter = createChatAdapter({ id: 'llama-cpp', label: '本地 llama.cpp' });
  const customAdapter = createChatAdapter({ id: 'custom-endpoint', label: '自定义第三方端点' });

  const registry = createAdapterRegistry([
    {
      id: 'openai-compatible',
      label: 'OpenAI 兼容接口',
      semantics: 'model',
      status: 'available',
      implemented: true,
      protocols: ['openai-compatible'],
      kinds: ['language', 'vision'],
      capabilities: MODEL_CAPABILITIES,
      configFields: SHARED_MODEL_FIELDS,
      notes: '标准 /v1/chat/completions；官方云端与第三方兼容服务都走这里。',
      execute: { kind: 'model', run: chatAdapter.execute },
    },
    {
      id: 'llama-cpp',
      label: '本地 llama.cpp',
      semantics: 'model',
      status: 'available',
      implemented: true,
      protocols: ['llama-cpp', 'openai-compatible'],
      kinds: ['language'],
      capabilities: ['text', 'structuredOutput', 'jsonPrompt', 'tools', 'toolResult'],
      configFields: [
        { ...SHARED_MODEL_FIELDS[0], default: 'http://127.0.0.1:8080/v1', help: 'llama-server 默认监听 8080；容器内用 host.docker.internal' },
        { ...SHARED_MODEL_FIELDS[1], help: 'llama.cpp 通常不需要密钥' },
        SHARED_MODEL_FIELDS[2],
        { key: 'nCtx', label: '上下文长度 n_ctx', type: 'number', required: false, help: '与模型实际加载参数一致时才填' },
        SHARED_MODEL_FIELDS[3],
        SHARED_MODEL_FIELDS[4],
      ],
      notes: '复用 llama.cpp 的 OpenAI 兼容接口；不额外引入私有协议。',
      execute: { kind: 'model', run: llamaAdapter.execute },
    },
    {
      id: 'custom-endpoint',
      label: '自定义第三方端点',
      semantics: 'model',
      status: 'available',
      implemented: true,
      protocols: ['custom-endpoint', 'openai-compatible'],
      kinds: ['language', 'vision'],
      capabilities: MODEL_CAPABILITIES,
      configFields: [
        SHARED_MODEL_FIELDS[0],
        SHARED_MODEL_FIELDS[1],
        SHARED_MODEL_FIELDS[2],
        SHARED_MODEL_FIELDS[3],
        SHARED_MODEL_FIELDS[4],
      ],
      notes: '自建或第三方兼容端点；仍是 OpenAI 协议，只是地址与认证由使用者决定。',
      execute: { kind: 'model', run: customAdapter.execute },
    },
    cliAdapterDescriptor({
      id: 'codex',
      label: 'Codex（未接入）',
      notes: '本轮不安装、不调用；仅登记执行语义与配置边界。',
    }),
    cliAdapterDescriptor({
      id: 'antigravity',
      label: 'Antigravity（未接入）',
      notes: '本轮不安装、不调用；仅登记执行语义与配置边界。',
    }),
    {
      id: 'doubao-cli',
      label: '豆包 CLI（账号积分）',
      semantics: 'model',
      status: 'available',
      implemented: true,
      protocols: ['doubao-cli'],
      kinds: ['language'],
      // CLI 没有原生 response_format / tool_calls：只声明文本与提示词级 JSON。
      capabilities: ['text', 'jsonPrompt'],
      configFields: [
        { key: 'timeoutMs', label: '执行超时（毫秒）', type: 'number', required: false, default: 180000, help: '单次 CLI 执行上限；超时会终止整棵进程树' },
        { key: 'permissionMode', label: 'CLI 权限模式', type: 'select', required: false, default: 'ask_risky', options: ['ask_risky', 'ask_always'], help: '文本模型场景只允许受限模式；always_allow 仅用于显式登记的智能体任务' },
        { key: 'maxConcurrency', label: '最大并发', type: 'number', required: false, default: 2, help: '由宿主桥接统一排队，容器侧只做提示' },
      ],
      notes: '不填 Base URL / API Key；模型目录来自 `doubao model list --json`，经宿主桥接执行 `-p` 非交互调用。CLI 不返回 token 用量与积分明细，按 unknown 记录。',
      execute: { kind: 'model', run: createDoubaoCliAdapter().execute },
    },
    {
      id: 'doubao-cli-agent',
      label: '豆包 CLI 智能体（有副作用）',
      semantics: 'agent',
      status: 'available',
      implemented: true,
      protocols: [],
      kinds: ['agent'],
      capabilities: AGENT_CAPABILITIES,
      configFields: [
        { key: 'timeoutMs', label: '任务超时（毫秒）', type: 'number', required: true, default: 300000 },
        { key: 'workdir', label: '任务工作目录', type: 'text', required: true, help: '必须位于 .studio-runtime/doubao-runs 之下；默认不继承业务仓库' },
        { key: 'permissionMode', label: 'CLI 权限模式', type: 'select', required: false, default: 'ask_risky', options: ['ask_risky', 'always_allow'] },
      ],
      notes: '智能体任务模式：读写独立工作目录、可能执行命令，与无副作用文本模型严格区分；产物从工作目录回收。',
      execute: { kind: 'agent', run: createDoubaoCliAgentAdapter().execute },
    },
    {
      id: 'agent-cli',
      label: '通用 CLI 智能体（骨架）',
      semantics: 'agent',
      status: 'unavailable',
      implemented: false,
      protocols: [],
      kinds: ['agent'],
      capabilities: AGENT_CAPABILITIES,
      configFields: [
        { key: 'command', label: '可执行文件', type: 'text', required: true },
        { key: 'workdir', label: '工作目录', type: 'text', required: false },
        { key: 'authRef', label: '认证引用', type: 'text', required: false },
        { key: 'timeoutMs', label: '超时（毫秒）', type: 'number', required: true, default: 300000 },
      ],
      notes: '只提供契约与校验；没有实现执行，状态固定 unavailable。',
    },
  ]);

  function demand(adapterId, { protocol = null, semantics = 'model' } = {}) {
    const resolved = registry.resolveFor({ adapterId, protocol, semantics });
    if (!resolved.adapter) {
      const code = semantics === 'agent' ? 'ADAPTER_NOT_INSTALLED' : 'ADAPTER_UNAVAILABLE';
      throw coded(code, resolved.reason);
    }
    return resolved.adapter;
  }

  /**
   * 执行一次模型请求。request 可传原始字段，由 executionRequest 归一化。
   */
  async function executeModel(input = {}, options = {}) {
    // 先裁决适配器：未注册 / 未安装 / 不可用时直接报出来，不要被后面的报文校验盖住。
    const requestedId = input.adapterId ? String(input.adapterId) : null;
    const adapterId = requestedId ?? adapterForProtocol(options.protocol);
    // 旧调用方（历史 settings / 单测）没有协议字段，按 OpenAI 兼容处理；
    // 有协议但协议未登记时不做猜测，直接拒绝。
    const protocol = options.protocol ?? (adapterId ? null : 'openai-compatible');
    const adapter = demand(adapterId, { protocol, semantics: 'model' });
    const request = executionRequest({ ...input, adapterId: adapter.id, semantics: 'model' });
    const required = options.requiredCapabilities ?? [];
    if (required.length) {
      const profile = capabilityProfile({ capabilities: request.model.capabilities });
      const missing = missingCapabilities(profile, required);
      if (missing.length) {
        throw coded('EXECUTION_CAPABILITY_UNSUPPORTED',
          `${adapter.label} 缺少通过验证的能力：${missing.join(', ')}；请先探测或改绑其他来源`, { missing });
      }
    }
    const activeTelemetry = options.telemetry ?? telemetry;
    try {
      return await adapter.execute.run({ ...request, adapterId: adapter.id }, { ...options, telemetry: activeTelemetry });
    } catch (error) {
      if (error.code) throw error;
      const failure = executionResult({
        ok: false, status: 'error', adapterId: adapter.id,
        model: request.model,
        error: { code: 'ADAPTER_EXECUTION_FAILED', message: error.message },
        meta: { stage: request.context.stage ?? null, attempt: request.context.attempt ?? null },
      });
      logger?.error?.('execution: adapter failed without code', error?.message ?? error);
      return failure;
    }
  }

  /**
   * 执行一次智能体任务。本轮没有可用实现，全部在调用前拒绝。
   */
  async function executeAgentTask(input = {}, options = {}) {
    const request = executionRequest({ ...input, semantics: 'agent' });
    const adapter = demand(request.adapterId, { semantics: 'agent' });
    if (typeof adapter.execute?.run !== 'function') {
      throw coded('ADAPTER_NOT_INSTALLED', `${adapter.label} 没有执行实现，不能运行智能体任务`);
    }
    return adapter.execute.run(request, { ...options, telemetry: options.telemetry ?? telemetry });
  }

  return {
    schemaVersion: EXECUTION_SCHEMA_VERSION,
    registry,
    adapters: () => registry.describe(),
    describeAdapter: id => registry.describe(id),
    status: () => Object.fromEntries(registry.list().map(adapter => [adapter.id, adapter.status])),
    executeModel,
    executeAgentTask,
    adapterForProtocol,
    normalizeBaseUrl,
  };
}
