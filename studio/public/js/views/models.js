/* 模型与 Agent 管理：移植 Sprint 1 / T1-4 全部功能 —— 供应商、模型、能力探测、角色绑定、迁移、台账 */
import { api, apiRequest } from '../api.js';
import {
  element, button, pill, card, field, input, form, submit, muted, group, kv, statePanel,
  AGENT_LABELS, shortId, fmtDate, toast,
} from '../ui.js';

const PROVIDER_KINDS = [['language', '通用语言模型'], ['vision', '视觉模型'], ['image', '图像生成模型'], ['tts', 'TTS 模型']];
const PROVIDER_PROTOCOLS = [['openai-compatible', 'OpenAI Compatible'], ['llama-cpp', 'llama.cpp 本地'], ['custom-endpoint', '自定义第三方兼容端点'], ['cosyvoice-local', 'CosyVoice 本地'], ['image-generic', '图像生成通用'], ['doubao-cli', '豆包 CLI（账号积分）']];
const ADAPTER_STATUS_TEXT = { available: '可用', not_installed: '未安装', unavailable: '不可用' };
const MODEL_CATEGORIES = [['language', '语言'], ['vision', '视觉理解'], ['image', '图像生成'], ['tts', '语音'], ['embedding', '向量'], ['other', '其他']];
const CAP_LABELS = {
  text: '文本生成', tools: '工具调用', toolResult: '工具结果回填', structuredOutput: '原生结构化输出',
  jsonPrompt: '提示词 JSON', imageInput: '图片输入理解', videoInput: '视频输入理解', streaming: '流式输出',
};
const PROBE_TONE = { verified: 'ok', 'probe-only': 'ok', 'declared-only': 'warn', stale: 'warn', unknown: 'info', unsupported: 'danger', conflict: 'danger', error: 'danger' };
const ROLE_STATUS_TEXT = {
  ready: '可用', configured_not_wired: '已配置，未接入执行', unbound: '未绑定', disabled: '模型/供应商不可用',
  capability_gap: '能力未验证或不满足', error: '配置异常',
};
/* 未接入的外部 CLI 适配器：诚实展示，不伪造可用状态 */
const FUTURE_ADAPTERS = [
  ['Codex CLI', '编码智能体适配器', '规划中，未接入执行层'],
  ['Antigravity CLI', '智能体适配器', '规划中，未接入执行层'],
];

export async function modelsView(ctx) {
  const [providers, models, bindings, usage, readiness, migration, executionCatalog, doubaoCli] = await Promise.all([
    api('/api/providers', undefined, ctx.signal), api('/api/models', undefined, ctx.signal),
    api('/api/agent-bindings', undefined, ctx.signal), api('/api/usage', undefined, ctx.signal),
    api('/api/model-readiness', undefined, ctx.signal), api('/api/model-migration/report', undefined, ctx.signal).catch(() => null),
    api('/api/execution/adapters', undefined, ctx.signal).catch(() => ({ adapters: [] })),
    api('/api/doubao-cli/status', undefined, ctx.signal).catch(error => ({ error: String(error.message ?? error) })),
  ]);
  const adapters = executionCatalog.adapters ?? [];
  const modelsByProvider = new Map(providers.map(item => [item.id, models.filter(model => model.providerId === item.id)]));

  const readinessCard = card(
    element('h2', {}, '配置是否实际可用'),
    muted(`角色 ${readiness.summary.roles} 个 · 已绑定且能力通过 ${readiness.summary.ready} 个 · 已接入执行 ${readiness.summary.wired} 个 · 当前可直接执行：${readiness.summary.executable.map(key => AGENT_LABELS[key] ?? key).join('、') || '无'}`),
    element('div', { class: 'table-list' }, ...Object.values(readiness.roles).map(role => card(
      element('div', { class: 'row' }, element('h3', {}, role.label),
        pill(ROLE_STATUS_TEXT[role.status] ?? role.status, toneForStatus(role.status)),
        role.wired ? pill('已接入执行层', 'ok') : pill('仅配置，未接入', 'warn')),
      role.modelId ? muted(`模型：${role.modelName ?? role.modelId} · 供应商：${role.providerName ?? '—'} · 配置版本 v${role.configVersion}`) : muted('当前角色没有绑定模型。'),
      role.reasons?.length ? element('div', { class: 'notice' }, role.reasons.join('；')) : null,
      muted(`下一步：${role.nextAction}`)))));

  const providerCards = element('div', { class: 'table-list' });
  for (const provider of providers) {
    const bound = modelsByProvider.get(provider.id) ?? [];
    providerCards.append(card(
      element('div', { class: 'row' }, element('h3', {}, provider.name),
        pill(PROVIDER_KINDS.find(kind => kind[0] === provider.providerType)?.[1] ?? provider.providerType, 'neutral'),
        connectionBadge(provider),
        pill(provider.enabled ? '启用' : '已停用', provider.enabled ? 'ok' : 'warn'),
        provider.protocol === 'doubao-cli'
          ? pill('认证：宿主桥接令牌（自动维护）', 'neutral')
          : pill(provider.credential?.configured ? `密钥已配置 · 尾号 ${provider.keyLast4}` : '无密钥（本地服务）', 'neutral')),
      kv([
        ['协议', PROVIDER_PROTOCOLS.find(kind => kind[0] === provider.protocol)?.[1] ?? provider.protocol],
        ['Base URL', provider.baseUrl],
        ['模型数', String(bound.length)],
        ['最近检测', provider.connection?.checkedAt ? `${fmtDate(provider.connection.checkedAt)} · ${provider.connection.latencyMs ?? '—'}ms` : '从未检测'],
      ]),
      provider.connection?.error ? muted(`最近错误：${provider.connection.error}`) : null,
      group(
        button('测试连接', async () => {
          const report = await api(`/api/providers/${provider.id}/test`, {});
          toast(report.ok
            ? `连接成功：${report.modelsCount ?? 0} 个模型（${report.shape ?? '—'}，${report.latencyMs}ms）`
            : `连接失败：${report.error ?? report.status}${report.errorKind ? `（${report.errorKind}）` : ''}`);
          location.reload();
        }),
        button('查看可用模型', async () => {
          const list = await api(`/api/providers/${provider.id}/models`);
          toast(list.available ? `可用模型：${(list.models ?? []).map(model => model.name).join('、') || '（空列表）'}` : `模型列表不可用：${list.note ?? '未知原因'}`);
        }),
        button('同步模型目录', async () => {
          const result = await api(`/api/providers/${provider.id}/models/sync`, { defaultRole: 'script_writer' });
          toast(`同步完成：新增 ${result.created.length} 个，已存在 ${result.unchanged.length + result.updated.length} 个`);
          location.reload();
        }),
        button(provider.enabled ? '停用' : '启用', async () => {
          await apiRequest('PUT', `/api/providers/${provider.id}`, { enabled: !provider.enabled });
          location.reload();
        }),
        button('归档', async () => {
          await apiRequest('DELETE', `/api/providers/${provider.id}`);
          toast('供应商已归档；历史任务与台账保留');
          location.reload();
        })),
      form(submit('保存供应商'), async data => {
        await apiRequest('PUT', `/api/providers/${provider.id}`, provider.protocol === 'doubao-cli'
          ? { name: data.get('name'), enabled: data.has('enabled'), note: data.get('note') }
          : {
            name: data.get('name'), baseUrl: data.get('baseUrl'), enabled: data.has('enabled'),
            note: data.get('note'), apiKey: data.get('apiKey') || undefined, clearKey: data.has('clearKey'),
          });
        toast('供应商已保存');
        location.reload();
      },
        element('div', { class: 'grid-2' },
          field('名称', input('name', { value: provider.name, required: true })),
          provider.protocol === 'doubao-cli'
            ? field('Base URL（由宿主桥接决定，不可编辑）', input('baseUrl', { value: provider.baseUrl, disabled: true }))
            : field('Base URL', input('baseUrl', { type: 'url', value: provider.baseUrl, required: true })),
          provider.protocol === 'doubao-cli'
            ? field('认证方式', input('apiKey', { value: '豆包 CLI 本机登录态（不使用 API Key）', disabled: true }))
            : field('API Key（留空保留）', input('apiKey', { type: 'password', autocomplete: 'new-password' })),
          field('备注', input('note', { value: provider.note ?? '' }))),
        element('div', { class: 'cap-row' },
          element('label', {}, input('enabled', { type: 'checkbox', checked: provider.enabled }), '启用'),
          provider.protocol === 'doubao-cli' ? null : element('label', {}, input('clearKey', { type: 'checkbox' }), '清除已保存密钥')))));
  }
  if (!providers.length) providerCards.append(statePanel('empty', '尚未配置供应商', '本地 llama.cpp 可以不填密钥；Base URL 填 http://127.0.0.1:18080/v1。'));

  /* 新增供应商 */
  const addProvider = card(element('h2', {}, '新增供应商'), addProviderForm(adapters));

  /* 手工添加模型 */
  const enabledProviders = providers.filter(provider => provider.enabled && !provider.archived);
  const addModel = card(element('h2', {}, '手工添加模型'),
    enabledProviders.length ? form(submit('添加模型'), async data => {
      await api('/api/models', {
        providerId: data.get('providerId'), modelName: data.get('modelName'), displayName: data.get('displayName'),
        role: data.get('role'), category: data.get('category'), modelVersion: data.get('modelVersion'),
        contextWindowTokens: numericOrNull(data.get('contextWindowTokens')),
        maxOutputTokens: numericOrNull(data.get('maxOutputTokens')),
        capabilities: {
          text: data.has('cap_text'),
          tools: data.has('cap_tools') ? true : null,
          structuredOutput: data.has('cap_structured') ? true : null,
          imageInput: data.has('cap_image') ? true : null,
        },
        paramSupport: { reasoningEffort: data.has('param_reasoning') },
        enabled: data.has('enabled'),
        params: {
          temperature: Number(data.get('temperature') || 0.7), topP: Number(data.get('topP') || 1),
          maxTokens: Number(data.get('maxTokens') || 2048), timeoutMs: Number(data.get('timeoutMs') || 30000),
          retries: Number(data.get('retries') || 1),
        },
      });
      toast('模型已添加');
      location.reload();
    },
      element('div', { class: 'grid-2' },
        field('所属供应商', element('select', { name: 'providerId' }, ...enabledProviders.map(item => element('option', { value: item.id }, item.name)))),
        field('供应商实际模型名', input('modelName', { required: true, maxlength: '160', placeholder: '例如 qwen3-4b-instruct' })),
        field('界面显示名', input('displayName', { maxlength: '120', placeholder: '留空则同实际模型名' })),
        field('模型角色', element('select', { name: 'role' }, ...Object.entries(AGENT_LABELS).map(([key, label]) => element('option', { value: key }, label)))),
        field('模型类别', element('select', { name: 'category' }, ...MODEL_CATEGORIES.map(([value, label]) => element('option', { value }, label)))),
        field('模型版本（可选）', input('modelVersion', { maxlength: '120' }))),
      element('div', { class: 'grid-2' },
        field('已知上下文长度（未知留空）', input('contextWindowTokens', { type: 'number', min: '1', placeholder: '未知不要填' })),
        field('已知最大输出', input('maxOutputTokens', { type: 'number', min: '1', placeholder: '未知留空' })),
        field('temperature', input('temperature', { type: 'number', step: '0.1', value: '0.7' })),
        field('top_p', input('topP', { type: 'number', step: '0.1', value: '1' })),
        field('最大输出 tokens', input('maxTokens', { type: 'number', value: '2048' })),
        field('超时 ms', input('timeoutMs', { type: 'number', value: '30000' })),
        field('重试次数', input('retries', { type: 'number', value: '1' }))),
      element('div', { class: 'cap-row' },
        capCheck('cap_text', '文本生成', true),
        capCheck('cap_image', '声明图片输入'),
        capCheck('cap_tools', '声明工具调用'),
        capCheck('cap_structured', '声明原生结构化'),
        capCheck('param_reasoning', '声明支持 reasoningEffort')),
      element('div', { class: 'cap-row' }, element('label', {}, input('enabled', { type: 'checkbox', checked: true }), '启用')))
    : muted('没有启用的供应商，请先新增供应商。'));

  /* 模型列表 */
  const modelList = element('div', { class: 'table-list' });
  for (const model of models) {
    const provider = providers.find(item => item.id === model.providerId);
    const matrix = model.capabilityMatrix;
    const boundRole = Object.entries(bindings).find(([, binding]) => binding.modelId === model.id)?.[0] ?? null;
    modelList.append(card(
      element('div', { class: 'row' }, element('h3', {}, model.displayName || model.providerModelName),
        pill(AGENT_LABELS[model.role] ?? model.role, 'neutral'),
        pill(model.enabled ? '启用' : '已停用', model.enabled ? 'ok' : 'warn'),
        matrix?.probe?.state === 'fresh' ? pill('探测有效', 'ok') : pill(matrix?.probe?.state === 'stale' ? '探测失效' : '未探测', 'warn')),
      muted(`供应商：${provider?.name ?? '—'} · 实际模型名：${model.providerModelName} · 绑定角色：${boundRole ? AGENT_LABELS[boundRole] : '未绑定'}`),
      model.doubao ? muted(`豆包 CLI：${model.doubao.cliModelId} · 推理强度 ${(model.doubao.efforts ?? []).join('/') || '未知'} · 倍率 ${model.doubao.multiplier == null ? '未知（CLI 未提供）' : `${model.doubao.multiplier}×`} · ${model.available === false ? '已从目录下架，需重新选择' : '目录中可售'}`) : null,
      muted(`上下文：${model.contextWindowTokens ?? '未知（未伪造）'} · 最大输出：${model.maxOutputTokens ?? '未知'} · 参数：temperature ${model.params?.temperature ?? '—'} · 超时 ${model.params?.timeoutMs ?? '—'}ms`),
      capabilityPanel(matrix),
      form(submit('保存模型配置'), async data => {
        await apiRequest('PUT', `/api/models/${model.id}`, {
          displayName: data.get('displayName'), role: data.get('role'), category: data.get('category'),
          modelVersion: data.get('modelVersion'),
          contextWindowTokens: numericOrNull(data.get('contextWindowTokens')),
          maxOutputTokens: numericOrNull(data.get('maxOutputTokens')),
          enabled: data.has('enabled'),
          paramSupport: { reasoningEffort: data.has('param_reasoning') },
          capabilities: {
            text: data.has('cap_text'),
            tools: triState(data.get('cap_tools')),
            structuredOutput: triState(data.get('cap_structured')),
            imageInput: triState(data.get('cap_image')),
          },
          params: {
            temperature: Number(data.get('temperature') || 0.7), topP: Number(data.get('topP') || 1),
            maxTokens: Number(data.get('maxTokens') || 2048), timeoutMs: Number(data.get('timeoutMs') || 30000),
            retries: Number(data.get('retries') || 1),
          },
        });
        toast('模型配置已保存；配置变化会使旧探测失效');
        location.reload();
      },
        element('details', { class: 'panel' }, element('summary', {}, '编辑模型配置'),
          element('div', { class: 'stack' },
            element('div', { class: 'grid-2' },
              field('显示名', input('displayName', { value: model.displayName ?? '' })),
              field('模型角色', element('select', { name: 'role' }, ...Object.entries(AGENT_LABELS).map(([key, label]) => element('option', { value: key, selected: key === model.role }, label)))),
              field('类别', element('select', { name: 'category' }, ...MODEL_CATEGORIES.map(([value, label]) => element('option', { value, selected: value === model.category }, label)))),
              field('模型版本', input('modelVersion', { value: model.modelVersion ?? '' })),
              field('上下文长度', input('contextWindowTokens', { type: 'number', min: '1', value: model.contextWindowTokens ?? '' })),
              field('最大输出', input('maxOutputTokens', { type: 'number', min: '1', value: model.maxOutputTokens ?? '' })),
              field('temperature', input('temperature', { type: 'number', step: '0.1', value: model.params?.temperature ?? 0.7 })),
              field('top_p', input('topP', { type: 'number', step: '0.1', value: model.params?.topP ?? 1 })),
              field('最大 tokens', input('maxTokens', { type: 'number', value: model.params?.maxTokens ?? 2048 })),
              field('超时 ms', input('timeoutMs', { type: 'number', value: model.params?.timeoutMs ?? 30000 })),
              field('重试', input('retries', { type: 'number', value: model.params?.retries ?? 1 }))),
            element('div', { class: 'cap-row' },
              capCheck('cap_text', '声明文本', model.capabilities?.text === true),
              capSelect('cap_image', '图片输入', model.capabilities?.imageInput),
              capSelect('cap_tools', '工具调用', model.capabilities?.tools),
              capSelect('cap_structured', '原生结构化', model.capabilities?.structuredOutput),
              capCheck('param_reasoning', '声明 reasoningEffort', model.paramSupport?.reasoningEffort === true),
              element('label', {}, input('enabled', { type: 'checkbox', checked: model.enabled }), '启用')))),
        group(
          button('探测全部能力', async () => {
            await api(`/api/models/${model.id}/test`, { scope: 'full' });
            toast('能力探测完成；未验证能力不会显示为通过');
            location.reload();
          }),
          button('按角色探测', async () => {
            await api(`/api/models/${model.id}/test`, { scope: 'role' });
            toast('已按该角色必需能力探测');
            location.reload();
          }),
          model.doubao ? button('MCP 能力检测', async () => {
            // 一次真实 ACP 会话：模型自主调一个只读工具，结论取服务侧观测，不靠模型自报。
            const effort = model.doubao.defaultEffort
              ?? (model.doubao.efforts ?? [])[0] ?? 'low';
            const result = await api(`/api/models/${model.id}/mcp-test`, { effort });
            const caps = result?.directorProbe?.capabilities ?? {};
            toast(`MCP 检测：会话 ${caps.mcpClient ? '✓' : '✗'} · 工具目录 ${caps.mcpTools ? '✓' : '✗'} · 工具调用 ${caps.mcpToolCall ? '✓' : '✗'}（1 次真实调用）`);
            location.reload();
          }) : null,
          button(model.enabled ? '停用模型' : '启用模型', async () => {
            await apiRequest('PUT', `/api/models/${model.id}`, { enabled: !model.enabled });
            location.reload();
          }),
          button('归档模型', async () => {
            await apiRequest('DELETE', `/api/models/${model.id}`);
            toast('模型已归档；历史快照与台账保留');
            location.reload();
          })))));
  }
  if (!models.length) modelList.append(statePanel('empty', '暂无模型', '可先同步供应商模型目录，或手工添加。'));

  /* 角色绑定 */
  const bindingCards = element('div', { class: 'table-list' });
  for (const [agentKey, binding] of Object.entries(bindings)) {
    const roleModels = models.filter(model => model.role === agentKey && model.enabled);
    const select = element('select', { 'aria-label': `绑定 ${AGENT_LABELS[agentKey]}` },
      element('option', { value: '' }, '未绑定模型'),
      ...roleModels.map(model => element('option', { value: model.id, selected: model.id === binding.modelId }, modelOptionLabel(model, providers))));
    const params = binding.params ?? {};
    const budget = binding.budget ?? {};
    const boundModel = models.find(model => model.id === binding.modelId) ?? null;
    const cliEfforts = boundModel?.doubao?.efforts ?? [];
    bindingCards.append(card(
      element('div', { class: 'row' }, element('h3', {}, AGENT_LABELS[agentKey]),
        pill(ROLE_STATUS_TEXT[binding.status] ?? binding.status, toneForStatus(binding.status)),
        binding.wired ? pill('已接入执行层', 'ok') : pill('仅配置，未接入', 'warn')),
      muted(binding.modelId ? `当前：${binding.modelName ?? binding.modelId} · ${binding.providerName ?? '—'} · v${binding.configVersion}` : '未绑定；该角色执行时会明确报错，不会静默换模型。'),
      muted(`必需能力：${(binding.requiredCapabilities ?? []).map(id => CAP_LABELS[id] ?? id).join('、') || '无'}；可选：${(binding.optionalCapabilities ?? []).map(id => CAP_LABELS[id] ?? id).join('、') || '无'}`),
      binding.strategies?.length ? muted(`执行策略：${binding.activeStrategy ?? '未满足'} · ${binding.strategies.map(strategy => `${strategy.label}${strategy.ok ? '✓' : '✗'}`).join(' / ')}`) : null,
      binding.reasons?.length ? element('div', { class: 'notice' }, binding.reasons.join('；')) : null,
      form(submit('保存绑定'), async data => {
        const paramsNext = {};
        for (const key of ['temperature', 'maxTokens', 'timeoutMs']) {
          const value = numericOrNull(data.get(key));
          if (value !== null) paramsNext[key] = value;
        }
        if (data.get('reasoningEffort')) paramsNext.reasoningEffort = data.get('reasoningEffort');
        if (data.get('cliEffort')) paramsNext.effort = data.get('cliEffort');
        const maxCalls = numericOrNull(data.get('maxCalls'));
        const maxTokensBudget = numericOrNull(data.get('maxTokensBudget'));
        await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, {
          modelId: select.value || null,
          params: paramsNext,
          budget: (maxCalls || maxTokensBudget) ? { maxCalls, maxTokens: maxTokensBudget } : null,
        });
        toast('角色绑定已保存；只影响新任务');
        location.reload();
      },
        element('div', { class: 'grid-2' },
          field('绑定模型', select),
          field('temperature 覆盖', input('temperature', { type: 'number', step: '0.1', value: params.temperature ?? '' })),
          field('maxTokens 覆盖', input('maxTokens', { type: 'number', value: params.maxTokens ?? '' })),
          field('timeoutMs 覆盖', input('timeoutMs', { type: 'number', value: params.timeoutMs ?? '' })),
          field('reasoningEffort', element('select', { name: 'reasoningEffort' },
            element('option', { value: '' }, '不发送'),
            ...['low', 'medium', 'high'].map(level => element('option', { value: level, selected: params.reasoningEffort === level }, level)))),
          boundModel?.doubao ? field('推理强度（豆包 CLI）', element('select', { name: 'cliEffort' },
            ...(cliEfforts.length ? cliEfforts : ['low', 'medium', 'high']).map(level => element('option', {
              value: level, selected: (params.effort ?? boundModel.doubao.defaultEffort) === level,
            }, level)))) : null,
          field('调用次数预算', input('maxCalls', { type: 'number', min: '1', value: budget.maxCalls ?? '' })),
          field('Token 预算', input('maxTokensBudget', { type: 'number', min: '1', value: budget.maxTokens ?? '' }))),
        group(
          button('解绑', async () => {
            await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, { modelId: null });
            location.reload();
          }),
          button(binding.enabled === false ? '启用绑定' : '停用绑定', async () => {
            await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, { enabled: binding.enabled === false });
            location.reload();
          })))));
  }

  /* 豆包 CLI 供应来源（Sprint-4） */
  const doubaoProvider = doubaoCli?.provider ?? null;
  const doubaoModels = (doubaoCli?.models ?? []).filter(model => model.doubao);
  const bridge = doubaoCli?.bridge ?? null;
  const bridgeOk = bridge?.reachable === true;
  const cliOk = bridge?.cli?.found === true;
  const loginOk = bridge?.auth?.loggedIn === true;
  const catalogSync = doubaoCli?.catalogSync ?? null;

  const catalogSearch = input('doubaoSearch', { placeholder: '搜索模型名 / CLI ID / 系列', 'aria-label': '搜索豆包模型' });
  const seriesSelect = element('select', { 'aria-label': '按系列筛选' });
  const sortSelect = element('select', { 'aria-label': '排序' },
    element('option', { value: 'default' }, '默认顺序（CLI 目录）'),
    element('option', { value: 'name' }, '按名称'),
    element('option', { value: 'effort' }, '按最高推理强度'),
    element('option', { value: 'available' }, '可用优先'));
  const catalogRows = element('div', { class: 'table-list' });

  const seriesList = [...new Set(doubaoModels.map(model => model.doubao.series).filter(Boolean))].sort();
  seriesSelect.append(element('option', { value: '' }, '全部系列'), ...seriesList.map(series => element('option', { value: series }, series)));

  const effortRank = levels => Math.max(...(levels ?? []).map(level => ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].indexOf(level)), -1);
  function renderDoubaoRows() {
    const keyword = String(catalogSearch.value ?? '').trim().toLowerCase();
    const series = seriesList.includes(seriesSelect.value) ? seriesSelect.value : '';
    const sort = sortSelect.value;
    let rows = doubaoModels.filter(model => {
      const haystack = `${model.displayName ?? ''} ${model.doubao.cliModelId ?? ''} ${model.doubao.series ?? ''}`.toLowerCase();
      if (keyword && !haystack.includes(keyword)) return false;
      if (series && model.doubao.series !== series) return false;
      return true;
    });
    if (sort === 'name') rows = [...rows].sort((a, b) => String(a.displayName).localeCompare(String(b.displayName), 'zh-Hans-CN'));
    if (sort === 'effort') rows = [...rows].sort((a, b) => effortRank(b.doubao.efforts) - effortRank(a.doubao.efforts));
    if (sort === 'available') rows = [...rows].sort((a, b) => Number(b.available !== false) - Number(a.available !== false));
    catalogRows.replaceChildren(...(rows.length ? rows.map(model => card(
      element('div', { class: 'row' },
        element('h3', {}, model.displayName),
        pill(model.doubao.series ?? '系列未知', 'neutral'),
        model.doubao.isDefault ? pill('CLI 默认', 'ok') : null,
        model.available === false ? pill('已下架', 'danger') : pill('可售', 'ok'),
        model.capabilityMatrix?.probe?.state === 'fresh' ? pill('探测有效', 'ok') : pill('未探测', 'warn')),
      muted(`CLI 模型 ID：${model.doubao.cliModelId} · 推理强度：${(model.doubao.efforts ?? []).join(' / ') || '未知'}${model.doubao.defaultEffort ? `（默认 ${model.doubao.defaultEffort}）` : ''}`),
      muted(`倍率：${model.doubao.multiplier == null ? '未知（CLI 未提供）' : `${model.doubao.multiplier}×`} · 积分消耗：未知（CLI 未返回 token/积分明细）`),
      muted(`角色：${AGENT_LABELS[model.role] ?? model.role} · 最近出现在目录：${model.doubao.lastSeenAt ? fmtDate(model.doubao.lastSeenAt) : '—'}${model.doubao.unavailableSince ? ` · 下架时间：${fmtDate(model.doubao.unavailableSince)}` : ''}`)
    )) : [statePanel('empty', '目录为空', '点击“连接并同步目录”，模型列表完全来自 `doubao model list --json`。')]));
  }
  catalogSearch.addEventListener('input', renderDoubaoRows);
  seriesSelect.addEventListener('change', renderDoubaoRows);
  sortSelect.addEventListener('change', renderDoubaoRows);
  renderDoubaoRows();

  const doubaoCard = card(
    element('h2', {}, '豆包 CLI 供应来源（账号积分）'),
    element('div', { class: 'row' },
      pill(bridgeOk ? '宿主桥接可达' : '宿主桥接不可达', bridgeOk ? 'ok' : 'danger'),
      pill(cliOk ? `CLI ${bridge?.cli?.version ?? '版本未知'}` : 'CLI 未安装', cliOk ? 'ok' : 'warn'),
      pill(loginOk ? `已登录 ${bridge?.auth?.accountHint ?? ''}` : '未登录', loginOk ? 'ok' : 'warn'),
      pill(`目录 ${doubaoProvider ? doubaoModels.length : 0} 个模型`, doubaoProvider ? 'neutral' : 'warn')),
    kv([
      ['桥接地址', bridge?.baseUrl ?? doubaoCli?.health?.baseUrl ?? '—（DOUBAO_BRIDGE_URL 未配置）'],
      ['CLI 路径', bridge?.cli?.exe ?? '—'],
      ['目录同步', catalogSync?.lastSuccessAt ? `${fmtDate(catalogSync.lastSuccessAt)}${catalogSync.stale ? '（已过期，需重新同步）' : ''}` : '从未同步'],
      ['倍率', '未知：CLI 未提供倍率字段，界面不推算'],
      ['积分余额', '未知：CLI 没有余额查询接口'],
      ['执行协议', '固定可执行文件 + argv 数组，经宿主桥接调用 `-p`，不使用 API Key'],
    ]),
    catalogSync?.error ? muted(`最近同步失败：${catalogSync.error.message ?? catalogSync.error.code}（已保留上次成功目录，旧模型未删除）`) : null,
    muted(`计费提醒：豆包 CLI 每次真实调用按账号积分扣费。能力探测默认只发 1 次最短文本请求；完整探测请显式选择能力。CLI 不支持图片/视频输入、原生结构化输出与 OpenAI 工具调用，这些能力在模型卡片上显示为不支持而不是“未知通过”。`),
    group(
      button(doubaoProvider ? '重新连接并同步' : '连接并同步目录', async () => {
        const result = await api('/api/doubao-cli/connect', { defaultRole: 'reviewer' });
        toast(`已连接：新增 ${result.sync.created.length} 个模型，更新 ${result.sync.updated.length} 个`);
        location.reload();
      }),
      button('仅刷新目录', async () => {
        const result = await api('/api/doubao-cli/refresh', {});
        toast(`目录已刷新：${result.count} 个模型，新增 ${result.created.length}，下架 ${result.unavailable.length}`);
        location.reload();
      }),
      button('测试连接（不扣积分）', async () => {
        if (!doubaoProvider) { toast('请先连接豆包 CLI 来源'); return; }
        const report = await api(`/api/providers/${doubaoProvider.id}/test`, {});
        toast(report.ok ? `桥接正常：CLI ${report.cli?.version ?? '—'}，已登录，排队 ${report.queue?.waiting ?? 0}` : `检测未通过：${report.status} · ${report.note ?? ''}`);
        location.reload();
      })),
    element('details', { class: 'panel' },
      element('summary', {}, `模型目录（${doubaoModels.length}）`),
      element('div', { class: 'stack' },
        element('div', { class: 'grid-2' },
          field('搜索', catalogSearch),
          field('系列', seriesSelect),
          field('排序', sortSelect)),
        catalogRows)));

  /* 迁移 */
  let migrationCard = muted('迁移报告不可用。');
  if (migration) {
    let armed = false;
    const migrationButton = button('执行迁移（需二次确认）', async () => {
      if (!armed) {
        armed = true;
        migrationButton.textContent = '再次点击确认执行迁移';
        toast('迁移只新增供应商/模型与未绑定角色的绑定，不会删除旧配置。再次点击确认。');
        return;
      }
      const result = await api('/api/model-migration/apply', { dryRun: false, apply: true, applyBindings: true });
      toast(`迁移完成：新增供应商 ${result.createdProviders.length}、模型 ${result.createdModels.length}、绑定 ${result.bindingsCreated.length}`);
      location.reload();
    });
    migrationCard = card(
      element('h2', {}, '旧模型配置兼容与迁移'),
      muted(`供应商 ${migration.inventory?.providers ?? 0} · 模型 ${migration.inventory?.models ?? 0} · 已绑定角色 ${migration.inventory?.bindings ?? 0}；旧 settings 仍保留：${migration.legacySettingsStillPresent ? '是' : '否'}`),
      muted(`未绑定角色：${(migration.rolesWithoutBinding ?? []).map(key => AGENT_LABELS[key] ?? key).join('、') || '无'}`),
      element('div', { class: 'actions' },
        button('演练迁移', async () => {
          const result = await api('/api/model-migration/apply', { dryRun: true });
          toast(`演练：将处理 ${result.plan?.length ?? 0} 个来源；未写库`);
        }),
        migrationButton));
  }

  /* 台账 */
  const usageRows = (usage.rows ?? []).slice(0, 30).map(row => card(kv([
    ['角色', AGENT_LABELS[row.agentRole ?? row.agentKey] ?? row.agentRole ?? row.agentKey],
    ['模型', `${row.providerModelName ?? row.modelName ?? '—'} · ${row.providerName ?? '—'}`],
    ['调用 / Token', `${row.calls} 次 · ${row.totalTokens ?? '未知'} tokens`],
    ['记录时间', row.recordedAt ?? '—'],
  ])));

  return element('div', { class: 'stack' },
    readinessCard,
    doubaoCard,
    card(element('h2', {}, '执行适配器'),
      muted('适配器由后端注册。豆包 CLI 已接入模型执行与智能体任务两种语义；Codex / Antigravity 未安装，一律显示为未接入，不伪造可用性。'),
      element('div', { class: 'table-list' },
        ...adapters.map(adapter => card(
          element('div', { class: 'row' }, element('h3', {}, adapter.label),
            pill(ADAPTER_STATUS_TEXT[adapter.status] ?? adapter.status, adapter.status === 'available' ? 'ok' : 'warn'),
            pill(adapter.semantics === 'agent' ? '智能体任务' : '模型请求', 'neutral')),
          muted(`${adapter.id} · 协议：${adapter.protocols?.join('、') || '—'} · 配置项：${adapter.configFields?.map(item => item.label).join('、') || '—'}`),
          adapter.notes ? muted(adapter.notes) : null)),
        ...FUTURE_ADAPTERS.map(([name, kind, note]) => card(
          element('div', { class: 'row' }, element('h3', {}, name), pill('未接入', 'warn'), pill(kind, 'neutral')),
          muted(note))))),
    addProvider,
    card(element('h2', {}, '供应商'), providerCards),
    addModel,
    card(element('h2', {}, '模型目录、能力与探测状态'), modelList),
    card(element('h2', {}, '业务角色绑定'), bindingCards),
    migrationCard,
    card(element('h2', {}, '调用台账'),
      muted(`累计调用 ${usage.aggregate?.calls ?? 0} 次 · ${usage.aggregate?.totalTokens == null ? `token 未知（${usage.aggregate?.unknownTokenRows ?? 0} 行未记录）` : `${usage.aggregate.totalTokens} tokens`}`),
      usageRows.length ? element('div', { class: 'table-list' }, ...usageRows) : muted('暂无模型调用记录。')));
}

function toneForStatus(status) {
  if (status === 'ready') return 'ok';
  if (status === 'configured_not_wired') return 'warn';
  if (status === 'unbound') return 'info';
  return 'danger';
}

function connectionBadge(provider) {
  const connection = provider.connection ?? {};
  if (connection.status === 'ok') return pill(`连接正常${connection.modelsCount == null ? '' : ` · ${connection.modelsCount} 个模型`}`, 'ok');
  if (!connection.status || connection.status === 'unknown') return pill('未检测连接', 'info');
  if (connection.status === 'auth_failed') return pill('认证失败', 'danger');
  if (['timeout', 'dns_error', 'refused'].includes(connection.status)) return pill('无法连接', 'danger');
  if (connection.status === 'invalid_response') return pill('接口格式不兼容', 'danger');
  return pill(`连接失败：${connection.status}`, 'danger');
}

function capabilityPanel(matrix) {
  if (!matrix) return muted('没有能力矩阵。');
  const rows = matrix.items.filter(row => row.probeable || row.requiredForRole || row.optionalForRole || row.declared !== null);
  return element('div', { class: 'stack' },
    element('div', { class: 'row' },
      pill(`实测通过 ${matrix.summary.verified}`, matrix.summary.verified ? 'ok' : 'info'),
      pill(`不支持 ${matrix.summary.unsupported}`, matrix.summary.unsupported ? 'danger' : 'neutral'),
      matrix.probe.state === 'fresh' ? pill('探测有效', 'ok') : pill(matrix.probe.state === 'stale' ? '探测失效' : '未探测', 'warn')),
    ...rows.map(row => element('div', { class: 'row' },
      element('strong', { style: 'font-size:var(--fs-small)' }, row.label),
      pill(row.declared === null ? '未声明' : row.declared ? '声明支持' : '声明不支持', row.declared === true ? 'neutral' : 'info'),
      pill(row.probed === null ? '未实测' : row.probed ? '实测支持' : '实测不支持', row.probed === true ? 'ok' : row.probed === false ? 'danger' : 'info'),
      pill(row.statusLabel, PROBE_TONE[row.status] ?? 'info'))),
    matrix.gaps?.length ? element('div', { class: 'notice' }, `该角色仍缺：${matrix.gaps.map(gap => `${gap.label}（${gap.statusLabel}）`).join('、')}`) : null,
    matrix.conflicts?.length ? element('div', { class: 'notice' }, `声明与实测冲突：${matrix.conflicts.map(item => `${item.label} ${item.note}`).join('；')}`) : null);
}

function modelOptionLabel(model, providers) {
  const provider = providers.find(item => item.id === model.providerId);
  const probe = model.capabilityMatrix?.probe?.state === 'fresh' ? '已探测' : '未探测/失效';
  return `${model.displayName || model.providerModelName}（${provider?.name ?? '—'} · ${probe}）`;
}

function capCheck(name, text, checked = false) {
  return element('label', {}, input(name, { type: 'checkbox', checked }), text);
}

function capSelect(name, text, value) {
  const selected = value === true ? 'true' : value === false ? 'false' : '';
  return element('label', { class: 'field' }, text, element('select', { name },
    element('option', { value: '' }, '未声明'),
    element('option', { value: 'true', selected: selected === 'true' }, '声明支持'),
    element('option', { value: 'false', selected: selected === 'false' }, '声明不支持')));
}

function triState(value) {
  return value === 'true' ? true : value === 'false' ? false : null;
}

function numericOrNull(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function adapterConfigValue(fieldDef, raw) {
  const text = String(raw ?? '').trim();
  if (!text) return undefined;
  if (fieldDef.type === 'number') {
    const value = Number(text);
    if (!Number.isFinite(value)) throw new Error(`${fieldDef.label} 必须是数字`);
    return value;
  }
  if (fieldDef.type === 'boolean') return text === 'true';
  if (fieldDef.type === 'json') {
    try { return JSON.parse(text); } catch { throw new Error(`${fieldDef.label} 不是合法 JSON`); }
  }
  return text;
}

function addProviderForm(adapters = []) {
  const extra = element('div', { class: 'grid-2' });
  const adapterSelect = element('select', { name: 'adapterId' },
    element('option', { value: '' }, '按协议自动选择'),
    ...adapters.map(adapter => {
      const statusSuffix = adapter.status === 'available' ? '' : `（${ADAPTER_STATUS_TEXT[adapter.status] ?? adapter.status}）`;
      return element('option', { value: adapter.id, disabled: adapter.status !== 'available' }, `${adapter.label}${statusSuffix}`);
    }));

  function renderFields() {
    extra.replaceChildren();
    const descriptor = adapters.find(adapter => adapter.id === adapterSelect.value);
    if (!descriptor) return;
    const fields = descriptor.configFields.filter(fieldDef => !['baseUrl', 'apiKey'].includes(fieldDef.key));
    if (!fields.length) return;
    extra.append(element('div', { class: 'muted', style: 'grid-column:1/-1' }, `${descriptor.label} 扩展配置`));
    for (const fieldDef of fields) {
      const control = fieldDef.type === 'select'
        ? element('select', { name: `cfg.${fieldDef.key}` }, ...(fieldDef.options ?? []).map(option => element('option', { value: option.value ?? option }, option.label ?? option)))
        : input(`cfg.${fieldDef.key}`, { type: fieldDef.type === 'password' ? 'password' : fieldDef.type === 'number' ? 'number' : 'text', placeholder: fieldDef.placeholder ?? '', value: fieldDef.default ?? '' });
      extra.append(field(fieldDef.label + (fieldDef.help ? `（${fieldDef.help}）` : ''), control));
    }
  }
  adapterSelect.addEventListener('change', renderFields);

  const baseUrlInput = input('baseUrl', { type: 'url', required: true, placeholder: 'http://127.0.0.1:18080/v1' });
  const protocolSelect = element('select', { name: 'protocol' }, ...PROVIDER_PROTOCOLS.map(([value, label]) => element('option', { value }, label)));
  const kindSelect = element('select', { name: 'kind' }, ...PROVIDER_KINDS.map(([value, label]) => element('option', { value }, label)));
  function syncProtocolFields() {
    const isDoubao = protocolSelect.value === 'doubao-cli';
    baseUrlInput.required = !isDoubao;
    baseUrlInput.disabled = isDoubao;
    baseUrlInput.placeholder = isDoubao ? '由宿主桥接自动配置，无需填写' : 'http://127.0.0.1:18080/v1';
    if (isDoubao) {
      baseUrlInput.value = '';
      kindSelect.value = 'language';
      adapterSelect.value = 'doubao-cli';
    }
  }
  protocolSelect.addEventListener('change', syncProtocolFields);

  return form(submit('添加供应商'), async data => {
    const descriptor = adapters.find(adapter => adapter.id === data.get('adapterId'));
    const adapterConfig = {};
    if (descriptor) {
      for (const fieldDef of descriptor.configFields) {
        if (['baseUrl', 'apiKey'].includes(fieldDef.key)) continue;
        const value = adapterConfigValue(fieldDef, data.get(`cfg.${fieldDef.key}`));
        if (value !== undefined) adapterConfig[fieldDef.key] = value;
      }
    }
    await api('/api/providers', {
      name: data.get('name'), kind: data.get('kind'), protocol: data.get('protocol'),
      adapterId: data.get('adapterId') || undefined,
      adapterConfig: Object.keys(adapterConfig).length ? adapterConfig : undefined,
      baseUrl: String(data.get('baseUrl') ?? '').trim() || undefined,
      apiKey: data.get('apiKey') || '', enabled: data.has('enabled'), note: data.get('note'),
    });
    toast('供应商已创建');
    location.reload();
  },
    element('div', { class: 'grid-2' },
      field('供应商名称', input('name', { required: true, maxlength: '120' })),
      field('类别', kindSelect),
      field('协议', protocolSelect),
      field('执行适配器', adapterSelect)),
    extra,
    element('div', { class: 'grid-2' },
      field('Base URL', baseUrlInput),
      field('API Key（本地无密钥服务可留空）', input('apiKey', { type: 'password', autocomplete: 'new-password' })),
      field('备注', input('note', { maxlength: '500' }))),
    element('div', { class: 'cap-row' }, element('label', {}, input('enabled', { type: 'checkbox', checked: true }), '启用')));
}
