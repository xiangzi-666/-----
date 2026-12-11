/* 模型与系统设置（Sprint 4.3）
 *
 * 四层结构，一屏一个职责：
 *   供应商管理 → 模型目录（全局模型池） → 角色配置 → 调用统计；工程细节收进「高级设置」。
 * 模型不属于任何角色：同一模型可被多个角色引用，各角色独立保存推理强度/预算。
 * 所有保存都只做局部刷新，不再 location.reload() 整页重来。
 */
import { api, apiRequest } from '../api.js';
import {
  element, button, pill, card, field, input, form, submit, muted, group, kv, statePanel,
  AGENT_LABELS, fmtDate, toast,
} from '../ui.js';
import { createModelPicker, effortLabel, effortLevels, capabilityHints } from '../components/modelPicker.js';

const TABS = [
  ['providers', '供应商管理'],
  ['pool', '模型目录'],
  ['roles', '角色配置'],
  ['usage', '调用统计'],
  ['advanced', '高级设置'],
];

const PROVIDER_KINDS = [['language', '通用语言模型'], ['vision', '视觉模型'], ['image', '图像生成模型'], ['tts', 'TTS 模型']];
const PROVIDER_PROTOCOLS = [
  ['openai-compatible', 'OpenAI Compatible'],
  ['llama-cpp', 'llama.cpp 本地'],
  ['custom-endpoint', '自定义第三方兼容端点'],
  ['cosyvoice-local', 'CosyVoice 本地'],
  ['image-generic', '图像生成通用'],
  ['doubao-cli', '豆包 CLI 桥接'],
];
const MODEL_CATEGORIES = [['language', '语言'], ['vision', '视觉理解'], ['image', '图像生成'], ['tts', '语音'], ['embedding', '向量'], ['other', '其他']];
const ROLE_STATUS_TEXT = {
  ready: '可用',
  configured_not_wired: '已配置，执行链路未接入',
  pending_verification: '待验证',
  unbound: '未绑定',
  disabled: '模型/供应商不可用',
  error: '配置异常',
};
const ROLE_ALIAS = { voice: '配音', tts: '配音', planner: '编剧', reviewer: '复核', director: '导演' };
const CAP_LABELS = {  text: '文本生成', tools: '工具调用', toolResult: '工具结果回填', structuredOutput: '原生结构化输出',
  jsonPrompt: '提示词 JSON', imageInput: '图片输入理解', videoInput: '视频输入理解', streaming: '流式输出',
  mcpClient: 'MCP 连接', mcpTools: 'MCP 工具发现', mcpToolCall: 'MCP 工具调用',
};

function toneForRole(status) {
  if (status === 'ready') return 'ok';
  if (status === 'configured_not_wired') return 'warn';
  if (status === 'unbound') return 'info';
  if (status === 'pending_verification') return 'warn';
  return 'danger';
}

function protocolLabel(value) {
  return PROVIDER_PROTOCOLS.find(([key]) => key === value)?.[1] ?? value;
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

function numericOrNull(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function triState(value) {
  return value === 'true' ? true : value === 'false' ? false : null;
}

function statBlock(label, value, tone = '') {
  return element('div', { class: `stat${tone ? ` stat-${tone}` : ''}` },
    element('b', {}, String(value)), element('span', {}, label));
}

export async function modelsView(ctx) {
  let pool = await api('/api/model-pool', undefined, ctx.signal);
  let active = sessionStorage.getItem('studio.models.tab') ?? 'providers';
  if (!TABS.some(([key]) => key === active)) active = 'providers';
  let advanced = null;

  const summary = element('div', { class: 'stack' });
  const panelHost = element('div', { class: 'stack' });
  const tabBar = element('div', { class: 'tabs', role: 'tablist' });

  function models() { return pool.models ?? []; }
  function roleEntries() { return Object.entries(pool.roles ?? {}); }

  async function reload() {
    pool = await api('/api/model-pool');
    advanced = null;
    renderSummary();
    renderPanel();
    if (active === 'advanced') loadAdvanced();
  }

  function renderTabs() {
    tabBar.replaceChildren(...TABS.map(([key, label]) => element('button', {
      type: 'button', class: 'tab', role: 'tab', 'aria-selected': key === active ? 'true' : 'false',
      onclick: () => {
        if (active === key) return;
        active = key;
        sessionStorage.setItem('studio.models.tab', key);
        renderTabs();
        renderPanel();
        if (key === 'advanced') loadAdvanced();
      },
    }, label)));
  }

  function renderSummary() {
    const stats = pool.stats ?? {};
    const cli = pool.doubaoCli ?? {};
    const pending = Number(stats.pending ?? 0);
    const header = card(
      element('div', { class: 'row' },
        element('h2', {}, '模型池'),
        cli.connected ? pill(`豆包 CLI 已连接${cli.cli?.version ? ` · v${cli.cli.version}` : ''}`, 'ok') : pill('豆包 CLI 未连接', 'warn'),
        cli.catalogSync?.lastSuccessAt ? pill(`目录同步 ${fmtDate(cli.catalogSync.lastSuccessAt)}`, 'neutral') : null),
      element('div', { class: 'stat-grid' },
        statBlock('供应商', stats.providers ?? 0),
        statBlock('模型池', stats.models ?? 0),
        statBlock('可用模型', stats.available ?? 0),
        statBlock('已实测', stats.verified ?? 0, 'ok'),
        statBlock('待验证', pending, pending ? 'warn' : ''),
        statBlock('可执行角色', stats.readyRoles ?? 0, (stats.readyRoles ?? 0) ? 'ok' : 'warn')),
      muted(cli.connected
        ? `模型全部来自真实目录（豆包 CLI ${cli.modelCount} 个）；连接一次即可，不需要逐个添加模型，也不需要给模型指定角色。`
        : '连接豆包 CLI 后会自动同步真实模型目录，并立即进入统一模型池。'),
      element('div', { class: 'actions' },
        cli.connected
          ? button('刷新模型目录', async () => {
            const result = await api('/api/model-pool/sync', {});
            toast(`目录已刷新：${result.count} 个模型，新增 ${result.created.length}，下架 ${result.unavailable.length}`);
            await reload();
          })
          : button('连接豆包 CLI', async () => {
            const result = await api('/api/doubao-cli/connect', {});
            toast(`已连接：新增 ${result.sync.created.length} 个模型，更新 ${result.sync.updated.length} 个`);
            await reload();
          }, 'primary'),
        button('去角色配置', () => {
          active = 'roles';
          sessionStorage.setItem('studio.models.tab', active);
          renderTabs();
          renderPanel();
        }, 'ghost')),
      pending ? element('div', { class: 'notice' }, `${pending} 个模型还未验证能力：可以先保存为待验证配置，首次执行前会提示并可一键检测；系统不会把未验证能力显示为已通过。`) : null);
    summary.replaceChildren(header);
  }

  function renderPanel() {
    const renderers = { providers: providersPanel, pool: poolPanel, roles: rolesPanel, usage: usagePanel, advanced: advancedPanel };
    panelHost.replaceChildren(renderers[active]());
  }

  /* ---------------- 供应商管理 ---------------- */

  function providersPanel() {
    const wrap = element('div', { class: 'stack' });
    const providers = (pool.providers ?? []).filter(provider => !provider.archived);
    const list = element('div', { class: 'table-list' });
    for (const provider of providers) {
      const modelCount = models().filter(model => model.providerId === provider.id).length;
      const isDoubao = provider.protocol === 'doubao-cli';
      list.append(card(
        element('div', { class: 'row' },
          element('h3', {}, provider.name),
          pill(protocolLabel(provider.protocol), 'neutral'),
          connectionBadge(provider),
          pill(provider.enabled ? '启用' : '已停用', provider.enabled ? 'ok' : 'warn')),
        muted(`模型 ${modelCount} 个 · 最近检测：${provider.connection?.checkedAt ? fmtDate(provider.connection.checkedAt) : '从未检测'}${provider.connection?.error ? ` · ${provider.connection.error}` : ''}`),
        isDoubao
          ? muted(`认证由宿主桥接自动维护 · CLI ${provider.cli?.version ?? '版本未知'}${provider.cli?.accountHint ? ` · 账号 ${provider.cli.accountHint}` : ''}`)
          : muted(`${provider.baseUrl} · ${provider.credential?.configured ? `密钥已配置（尾号 ${provider.keyLast4}）` : '无密钥（本地服务）'}`),
        group(
          button('测试连接', async () => {
            const report = await api(`/api/providers/${provider.id}/test`, {});
            toast(report.ok ? `连接成功${report.modelsCount != null ? ` · ${report.modelsCount} 个模型` : ''}` : `连接失败：${report.error ?? report.status}`);
            await reload();
          }),
          button('同步模型目录', async () => {
            const result = await api(`/api/providers/${provider.id}/models/sync`, { defaultRole: 'reviewer' });
            toast(`同步完成：新增 ${result.created.length}，更新 ${result.updated.length}${result.missing?.length ? `，未返回 ${result.missing.length}` : ''}`);
            await reload();
          }),
          button(provider.enabled ? '停用' : '启用', async () => {
            await apiRequest('PUT', `/api/providers/${provider.id}`, { enabled: !provider.enabled });
            toast(provider.enabled ? '供应商已停用：绑定不受影响，执行会明确报错' : '供应商已启用');
            await reload();
          }),
          button('归档', async () => {
            if (!globalThis.confirm(`归档供应商「${provider.name}」？历史任务与台账保留。`)) return;
            await apiRequest('DELETE', `/api/providers/${provider.id}`);
            toast('供应商已归档；历史任务与台账保留');
            await reload();
          }, 'ghost')),
        element('details', { class: 'panel' },
          element('summary', {}, '编辑连接'),
          form(submit('保存'), async data => {
            await apiRequest('PUT', `/api/providers/${provider.id}`, isDoubao
              ? { name: data.get('name'), enabled: data.has('enabled'), note: data.get('note') }
              : {
                name: data.get('name'), baseUrl: data.get('baseUrl'), enabled: data.has('enabled'),
                note: data.get('note'), apiKey: data.get('apiKey') || undefined, clearKey: data.has('clearKey'),
              });
            toast('供应商已保存（其他供应商下的模型与绑定不受影响）');
            await reload();
          },
            element('div', { class: 'grid-2' },
              field('名称', input('name', { value: provider.name, required: true })),
              isDoubao
                ? field('接入地址', input('baseUrl', { value: provider.baseUrl, disabled: true }))
                : field('Base URL', input('baseUrl', { type: 'url', value: provider.baseUrl, required: true })),
              isDoubao
                ? field('认证', input('apiKey', { value: '豆包 CLI 本机登录态（不使用 API Key）', disabled: true }))
                : field('API Key（留空保留）', input('apiKey', { type: 'password', autocomplete: 'new-password' })),
              field('备注', input('note', { value: provider.note ?? '' }))),
            element('div', { class: 'cap-row' },
              element('label', {}, input('enabled', { type: 'checkbox', checked: provider.enabled }), '启用'),
              isDoubao ? null : element('label', {}, input('clearKey', { type: 'checkbox' }), '清除已保存密钥'))))));
    }
    if (!providers.length) list.append(statePanel('empty', '还没有供应商', '连接豆包 CLI，或新增一个 OpenAI 兼容端点。'));
    wrap.append(list, addProviderCard());
    return wrap;
  }

  function addProviderCard() {
    return card(
      element('h3', {}, '新增供应商'),
      muted('只填连接信息；执行适配器、协议细节在「高级设置」里。'),
      form(submit('添加供应商'), async data => {
        const protocol = data.get('protocol');
        await api('/api/providers', {
          name: data.get('name'), kind: data.get('kind'), protocol,
          baseUrl: protocol === 'doubao-cli' ? undefined : String(data.get('baseUrl') ?? '').trim() || undefined,
          apiKey: data.get('apiKey') || '',
          enabled: data.has('enabled'),
        });
        toast(protocol === 'doubao-cli' ? '豆包 CLI 已连接，模型目录已同步进模型池' : '供应商已创建，可在模型目录里同步模型');
        await reload();
      },
        element('div', { class: 'grid-2' },
          field('名称', input('name', { required: true, maxlength: '120' })),
          field('类别', element('select', { name: 'kind' }, ...PROVIDER_KINDS.map(([value, label]) => element('option', { value }, label)))),
          field('协议', element('select', { name: 'protocol' }, ...PROVIDER_PROTOCOLS.map(([value, label]) => element('option', { value }, label)))),
          field('Base URL（豆包 CLI 无需填写）', input('baseUrl', { type: 'url', placeholder: 'http://127.0.0.1:18080/v1' })),
          field('API Key（本地服务可留空）', input('apiKey', { type: 'password', autocomplete: 'new-password' }))),
        element('div', { class: 'cap-row' }, element('label', {}, input('enabled', { type: 'checkbox', checked: true }), '启用'))));
  }

  /* ---------------- 模型目录（全局模型池） ---------------- */

  function poolPanel() {
    const wrap = element('div', { class: 'stack' });
    const search = input('poolSearch', { placeholder: '搜索模型 / 供应商', 'aria-label': '搜索模型池' });
    const providerFilter = element('select', { 'aria-label': '按供应商筛选' }, element('option', { value: '' }, '全部供应商'));
    for (const provider of (pool.providers ?? []).filter(item => !item.archived)) {
      providerFilter.append(element('option', { value: provider.id }, provider.name));
    }
    const stateFilter = element('select', { 'aria-label': '按状态筛选' },
      element('option', { value: '' }, '全部状态'),
      element('option', { value: 'verified' }, '已实测'),
      element('option', { value: 'pending' }, '待验证'),
      element('option', { value: 'unavailable' }, '不可用'));
    const count = element('span', { class: 'muted' });
    const list = element('div', { class: 'table-list' });

    function renderRows() {
      const keyword = String(search.value ?? '').trim().toLowerCase();
      const providerId = providerFilter.value;
      const state = stateFilter.value;
      const rows = models().filter(model => {
        const haystack = `${model.displayName ?? ''} ${model.providerModelName ?? ''} ${model.providerName ?? ''}`.toLowerCase();
        if (keyword && !haystack.includes(keyword)) return false;
        if (providerId && model.providerId !== providerId) return false;
        if (state === 'verified' && model.pool?.probe?.state !== 'fresh') return false;
        if (state === 'pending' && model.pool?.probe?.state === 'fresh') return false;
        if (state === 'unavailable' && model.available !== false && model.enabled !== false) return false;
        return true;
      });
      count.textContent = `${rows.length} / ${models().length} 个模型`;
      list.replaceChildren(...(rows.length
        ? rows.map(model => modelRow(model))
        : [statePanel('empty', '没有匹配的模型', '换个关键词，或在供应商管理里同步模型目录。')]));
    }

    function modelRow(model) {
      const efforts = effortLevels(model);
      const boundText = model.boundRoles?.length
        ? model.boundRoles.map(role => `${role.label}${role.wired ? '' : '（未接通）'}`).join('、')
        : '未绑定角色';
      return card(
        element('div', { class: 'row' },
          element('h3', {}, model.displayName ?? model.providerModelName),
          pill(model.providerName ?? '供应商未知', 'neutral'),
          model.available === false ? pill('目录已下架', 'danger') : (model.enabled === false ? pill('已停用', 'warn') : null),
          model.pool?.probe?.state === 'fresh' ? pill('能力已实测', 'ok') : pill('待验证', 'warn')),
        element('div', { class: 'row' },
          ...capabilityHints(model).map(hint => element('span', { class: 'tag' }, hint))),
        muted(`实际模型 ID：${model.providerModelName ?? model.modelName}${efforts.supported ? ` · 推理强度 ${efforts.levels.map(effortLabel).join(' / ')}` : ' · 不提供推理强度'}`),
        muted(`被引用：${boundText}`),
        group(
          button(model.pool?.probe?.state === 'fresh' ? '重新检测能力' : '检测能力', async () => {
            await verifyModel(model, null);
          }, model.pool?.probe?.state === 'fresh' ? 'secondary' : 'primary'),
          button(model.enabled === false ? '启用' : '停用', async () => {
            await apiRequest('PUT', `/api/models/${model.id}`, { enabled: model.enabled === false });
            toast(model.enabled === false ? '模型已启用' : '模型已停用：绑定保留，执行会明确报错');
            await reload();
          }),
          button('归档', async () => {
            if (!globalThis.confirm(`归档模型「${model.displayName}」？历史快照与台账保留。`)) return;
            try {
              await apiRequest('DELETE', `/api/models/${model.id}`);
              toast('模型已归档；历史任务快照保留');
              await reload();
            } catch (error) {
              toast(error.message);
            }
          }, 'ghost')),
        element('details', { class: 'panel' },
          element('summary', {}, '模型设置'),
          form(submit('保存模型设置'), async data => {
            await apiRequest('PUT', `/api/models/${model.id}`, {
              displayName: data.get('displayName'),
              category: data.get('category'),
              contextWindowTokens: numericOrNull(data.get('contextWindowTokens')),
              maxOutputTokens: numericOrNull(data.get('maxOutputTokens')),
              paramSupport: { reasoningEffort: data.has('param_reasoning') },
              params: {
                temperature: Number(data.get('temperature') || 0.7), topP: Number(data.get('topP') || 1),
                maxTokens: Number(data.get('maxTokens') || 2048), timeoutMs: Number(data.get('timeoutMs') || 30000),
                retries: Number(data.get('retries') || 1),
              },
              capabilities: {
                text: data.has('cap_text'),
                tools: triState(data.get('cap_tools')),
                structuredOutput: triState(data.get('cap_structured')),
                imageInput: triState(data.get('cap_image')),
              },
            });
            toast('模型设置已保存；配置变化会让旧探测失效');
            await reload();
          },
            element('div', { class: 'grid-2' },
              field('显示名', input('displayName', { value: model.displayName ?? '' })),
              field('类别', element('select', { name: 'category' }, ...MODEL_CATEGORIES.map(([value, label]) => element('option', { value, selected: value === model.category }, label)))),
              field('上下文长度（未知留空）', input('contextWindowTokens', { type: 'number', min: '1', value: model.contextWindowTokens ?? '' })),
              field('最大输出（未知留空）', input('maxOutputTokens', { type: 'number', min: '1', value: model.maxOutputTokens ?? '' })),
              field('temperature', input('temperature', { type: 'number', step: '0.1', value: model.params?.temperature ?? 0.7 })),
              field('top_p', input('topP', { type: 'number', step: '0.1', value: model.params?.topP ?? 1 })),
              field('最大 tokens', input('maxTokens', { type: 'number', value: model.params?.maxTokens ?? 2048 })),
              field('超时 ms', input('timeoutMs', { type: 'number', value: model.params?.timeoutMs ?? 30000 })),
              field('重试', input('retries', { type: 'number', value: model.params?.retries ?? 1 }))),
            element('div', { class: 'cap-row' },
              element('label', {}, input('cap_text', { type: 'checkbox', checked: model.capabilities?.text === true }), '声明文本生成'),
              capabilitySelect('cap_tools', '工具调用', model.capabilities?.tools),
              capabilitySelect('cap_structured', '原生结构化', model.capabilities?.structuredOutput),
              capabilitySelect('cap_image', '图片输入', model.capabilities?.imageInput),
              element('label', {}, input('param_reasoning', { type: 'checkbox', checked: model.paramSupport?.reasoningEffort === true }), '支持推理强度'))),
          capabilityDetails(model)),
      );
    }

    search.addEventListener('input', renderRows);
    providerFilter.addEventListener('change', renderRows);
    stateFilter.addEventListener('change', renderRows);
    renderRows();

    wrap.append(card(
      element('div', { class: 'row' }, element('h3', {}, '全局模型池'), count,
        (pool.doubaoCli?.connected) ? button('刷新豆包目录', async () => {
          const result = await api('/api/model-pool/sync', {});
          toast(`目录已刷新：${result.count} 个模型，新增 ${result.created.length}`);
          await reload();
        }, 'ghost') : null),
      element('div', { class: 'grid-2' }, field('搜索', search), field('供应商', providerFilter), field('状态', stateFilter)),
      list));
    return wrap;
  }

  function capabilitySelect(name, text, value) {
    const selected = value === true ? 'true' : value === false ? 'false' : '';
    return element('label', {}, text, element('select', { name },
      element('option', { value: '' }, '未声明'),
      element('option', { value: 'true', selected: selected === 'true' }, '支持'),
      element('option', { value: 'false', selected: selected === 'false' }, '不支持')));
  }

  function capabilityDetails(model) {
    const matrix = model.pool;
    if (!matrix) return muted('没有能力数据。');
    const rows = matrix.items.filter(row => row.probeable || row.declared !== null);
    return element('div', { class: 'stack' },
      element('div', { class: 'row' },
        pill(`实测通过 ${matrix.summary.verified}`, matrix.summary.verified ? 'ok' : 'info'),
        pill(`实测不支持 ${matrix.summary.unsupported}`, matrix.summary.unsupported ? 'danger' : 'neutral'),
        matrix.probe.state === 'fresh' ? pill(`探测有效 · ${fmtDate(matrix.probe.testedAt)}`, 'ok') : pill(matrix.probe.state === 'stale' ? '探测失效' : '未探测', 'warn')),
      muted(matrix.probe.reasons?.length ? matrix.probe.reasons.join('；') : '探测记录与当前模型地址、名称一致'),
      element('div', { class: 'cap-matrix' },
        ...rows.flatMap(row => [
          element('span', { class: 'cap-name' }, row.label),
          element('span', { class: 'cap-decl' }, row.declared === null ? '未声明' : row.declared ? '声明支持' : '声明不支持'),
          element('span', { class: `cap-state cap-${row.status}` }, row.statusLabel),
        ])));
  }

  /* ---------------- 角色配置 ---------------- */

  function rolesPanel() {
    const wrap = element('div', { class: 'stack' });
    wrap.append(card(
      element('h3', {}, '业务角色'),
      muted('角色只引用模型池里的模型：同一个模型可以同时绑给多个角色，各角色独立保存推理强度和预算。未接通的角色会明确标注，不会伪装成可执行。')));
    const list = element('div', { class: 'table-list' });
    for (const [agentKey, binding] of roleEntries()) {
      list.append(roleCard(agentKey, binding));
    }
    wrap.append(list);
    return wrap;
  }

  function roleCard(agentKey, binding) {
    const picker = createModelPicker({
      models: models(),
      modelId: binding.modelId ?? null,
      effort: binding.effectiveEffort ?? null,
      ariaLabel: `绑定 ${AGENT_LABELS[agentKey] ?? agentKey}`,
    });
    const statusLine = element('div', { class: 'row' });
    const actionRow = element('div', { class: 'actions' });

    function paintStatus(next = binding) {
      statusLine.replaceChildren(...[
        pill(ROLE_STATUS_TEXT[next.status] ?? next.status, toneForRole(next.status)),
        next.wired ? pill('已接入执行链路', 'ok') : pill('执行链路未接通', 'warn'),
      ].filter(Boolean));
    }
    paintStatus();

    const save = button('保存配置', async () => {
      const value = picker.getValue();
      const params = {};
      if (value.reasoningEffort) params.effort = value.reasoningEffort;
      if (value.reasoningEffort) params.reasoningEffort = value.reasoningEffort;
      const result = await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, { modelId: value.modelId || null, params });
      toast(result.ready
        ? `${AGENT_LABELS[agentKey]} 已保存并可用`
        : `${AGENT_LABELS[agentKey]} 已保存为待验证：首次执行前检测即可，未验证不会被当成可执行`);
      await reload();
    }, 'primary');

    const verify = button(binding.probe?.state === 'fresh' ? '重新检测' : '一键检测', async () => {
      if (!binding.modelId) { toast('先选择模型再检测'); return; }
      const model = models().find(item => item.id === binding.modelId);
      if (!model) { toast('模型不在当前模型池（可能已被删除）'); return; }
      await verifyModel(model, agentKey);
    });

    const cardNode = card(
      element('div', { class: 'row' }, element('h3', {}, AGENT_LABELS[agentKey] ?? agentKey), statusLine),
      binding.modelId
        ? muted(`当前：${binding.modelName ?? binding.modelId} · ${binding.providerName ?? '—'}${binding.effectiveEffort ? ` · 推理强度 ${effortLabel(binding.effectiveEffort)}` : ''}${binding.activeStrategy ? ` · 策略 ${binding.activeStrategy}` : ''}`)
        : muted('尚未绑定模型：该角色执行时会明确报错，不会静默换模型。'),
      binding.reasons?.length ? element('div', { class: 'notice' }, binding.reasons.join('；')) : null,
      picker.node,
      !binding.wired
        ? element('div', { class: 'notice' }, `${AGENT_LABELS[agentKey]}：配置可以保存，但执行链路尚未接入，这里不会显示为可执行。`)
        : null,
      element('div', { class: 'actions' },
        save, verify,
        binding.modelId ? button('解绑', async () => {
          await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, { modelId: null });
          toast('已解绑；历史任务快照不受影响');
          await reload();
        }, 'ghost') : null,
        binding.modelId ? button(binding.enabled === false ? '启用绑定' : '停用绑定', async () => {
          await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, { enabled: binding.enabled === false });
          toast(binding.enabled === false ? '绑定已启用' : '绑定已停用');
          await reload();
        }, 'ghost') : null),
      element('details', { class: 'panel' },
        element('summary', {}, '预算与高级参数'),
        form(submit('保存预算'), async data => {
          const params = {};
          for (const key of ['temperature', 'maxTokens', 'timeoutMs']) {
            const value = numericOrNull(data.get(key));
            if (value !== null) params[key] = value;
          }
          const value = picker.getValue();
          if (value.reasoningEffort) { params.effort = value.reasoningEffort; params.reasoningEffort = value.reasoningEffort; }
          const maxCalls = numericOrNull(data.get('maxCalls'));
          const maxTokensBudget = numericOrNull(data.get('maxTokensBudget'));
          await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, {
            modelId: value.modelId || null, params,
            budget: (maxCalls || maxTokensBudget) ? { maxCalls, maxTokens: maxTokensBudget } : null,
          });
          toast('预算与参数已保存，只影响新任务');
          await reload();
        },
          element('div', { class: 'grid-2' },
            field('temperature 覆盖', input('temperature', { type: 'number', step: '0.1', value: binding.params?.temperature ?? '' })),
            field('maxTokens 覆盖', input('maxTokens', { type: 'number', value: binding.params?.maxTokens ?? '' })),
            field('超时 ms 覆盖', input('timeoutMs', { type: 'number', value: binding.params?.timeoutMs ?? '' })),
            field('调用次数预算', input('maxCalls', { type: 'number', min: '1', value: binding.budget?.maxCalls ?? '' })),
            field('Token 预算', input('maxTokensBudget', { type: 'number', min: '1', value: binding.budget?.maxTokens ?? '' }))))),
    );
    return cardNode;
  }

  /** 一键检测：豆包 CLI 走一次真实 MCP 会话；其他供应商按角色必需能力探测。 */
  async function verifyModel(model, agentKey) {
    const role = agentKey ?? (model.boundRoles?.[0]?.agentKey ?? null);
    const efforts = effortLevels(model);
    const effort = efforts.defaultLevel ?? (efforts.levels.length ? efforts.levels[0] : null);
    const isDoubao = Boolean(model.doubao);
    let summary = '';
    if (isDoubao && agentKey !== 'director') {
      // 豆包 CLI 的非导演角色没有 MCP 策略：只发 1 次最短文本请求，绝不跑全套探测。
      const result = await api(`/api/models/${model.id}/test`, { scope: 'role', agentKey: role ?? undefined });
      summary = `文本探测${result?.probe?.ok ? '通过' : '未通过'}（1 次真实请求，按账号积分计费）`;
    } else if (isDoubao) {
      const result = await api(`/api/models/${model.id}/mcp-test`, { effort, withToolCall: true });
      const caps = result?.directorProbe?.capabilities ?? {};
      summary = `MCP 连接 ${caps.mcpClient ? '✓' : '✗'} · 工具发现 ${caps.mcpTools ? '✓' : '✗'} · 工具调用 ${caps.mcpToolCall ? '✓' : '✗'}（1 次真实会话，按账号积分计费）`;
    } else {
      await api(`/api/models/${model.id}/test`, { scope: 'role', agentKey: role ?? undefined });
      summary = '按该角色必需能力探测完成';
    }
    await reload();
    if (!agentKey) { toast(summary); return; }
    const status = pool.roles?.[agentKey] ?? null;
    if (status?.ready) toast(`${AGENT_LABELS[agentKey]}：检测通过，已可用（${summary}）`);
    else toast(`${AGENT_LABELS[agentKey]}：${summary}；仍为待验证：${(status?.reasons ?? []).join('；') || '能力未全部通过'}`);
  }

  /* ---------------- 调用统计 ---------------- */

  function usagePanel() {
    const usage = pool.usage ?? { rows: [], aggregate: {} };
    return usageCard(usage);
  }

  function usageCard(usage) {
    const aggregate = usage.aggregate ?? {};
    const rows = (usage.rows ?? []).slice(0, 30);
    return card(
      element('h3', {}, '调用统计'),
      element('div', { class: 'stat-grid' },
        statBlock('调用次数', aggregate.calls ?? 0),
        statBlock('模型调用', aggregate.modelCalls ?? 0),
        statBlock('Token', aggregate.totalTokens == null ? '未知' : aggregate.totalTokens, aggregate.totalTokens == null ? 'warn' : ''),
        statBlock('费用', aggregate.costUsd == null ? '未知' : `$${aggregate.costUsd}`, aggregate.costUsd == null ? 'warn' : 'ok')),
      muted(aggregate.unknownTokenRows ? `${aggregate.unknownTokenRows} 行没有记录 token：未知不按 0 计算。` : 'token 与费用均来自真实响应或明确标注未知。'),
      rows.length
        ? element('div', { class: 'table-list' }, ...rows.map(row => element('div', { class: 'usage-row' },
          element('span', {}, AGENT_LABELS[row.agentRole ?? row.agentKey] ?? ROLE_ALIAS[row.agentRole ?? row.agentKey] ?? row.agentRole ?? row.agentKey ?? '—'),
          element('span', {}, `${row.providerModelName ?? row.modelName ?? '—'} · ${row.providerName ?? '—'}`),
          element('span', {}, `${row.calls ?? 1} 次 · ${row.totalTokens ?? '未知'} tokens`),
          element('span', { class: 'muted' }, row.recordedAt ? fmtDate(row.recordedAt) : '—'))))
        : muted('暂无调用记录。'));
  }

  /* ---------------- 高级设置 ---------------- */

  function advancedPanel() {
    if (!advanced) {
      return card(element('h3', {}, '高级设置与诊断'),
        muted('执行适配器、旧配置迁移、协议细节都在这里；业务页面不展示这些工程信息。'),
        statePanel('loading', '正在读取诊断信息…', '执行适配器与迁移报告'));
    }
    return advanced;
  }

  async function loadAdvanced() {
    if (active !== 'advanced') return;
    if (advanced) { renderPanel(); return; }
    panelHost.replaceChildren(advancedPanel());
    const [catalog, migration] = await Promise.all([
      api('/api/execution/adapters').catch(() => ({ adapters: [] })),
      api('/api/model-migration/report').catch(() => null),
    ]);
    const adapters = catalog.adapters ?? [];
    const nodes = [];
    nodes.push(card(element('h3', {}, '执行适配器'),
      muted('适配器由后端注册；未实现或未安装的一律显示未接入，不伪造可用性。'),
      element('div', { class: 'table-list' }, ...adapters.map(adapter => card(
        element('div', { class: 'row' }, element('h3', {}, adapter.label),
          pill(adapter.status === 'available' ? '可用' : adapter.status === 'not_installed' ? '未安装' : '不可用', adapter.status === 'available' ? 'ok' : 'warn'),
          pill(adapter.semantics === 'agent' ? '智能体任务' : '模型请求', 'neutral')),
        muted(`${adapter.id} · 协议：${adapter.protocols?.join('、') || '—'}`))))));
    nodes.push(card(element('h3', {}, '旧模型配置迁移'),
      muted(`供应商 ${migration?.inventory?.providers ?? 0} · 模型 ${migration?.inventory?.models ?? 0} · 已绑定角色 ${migration?.inventory?.bindings ?? 0}`),
      migration ? element('div', { class: 'actions' },
        button('演练迁移', async () => {
          const result = await api('/api/model-migration/apply', { dryRun: true });
          toast(`演练：将处理 ${result.plan?.length ?? 0} 个来源；未写库`);
        }),
        button('执行迁移（需二次确认）', async event => {
          const target = event.currentTarget;
          if (target.dataset.armed !== '1') {
            target.dataset.armed = '1';
            target.textContent = '再次点击确认执行';
            toast('迁移只新增供应商/模型与未绑定角色的绑定，不删除旧配置。再次点击确认。');
            return;
          }
          const result = await api('/api/model-migration/apply', { dryRun: false, apply: true, applyBindings: true });
          toast(`迁移完成：供应商 ${result.createdProviders.length}、模型 ${result.createdModels.length}、绑定 ${result.bindingsCreated.length}`);
          await reload();
        })) : null));
    const cli = pool.doubaoCli ?? {};
    nodes.push(card(element('h3', {}, '豆包 CLI 桥接'),
      kv([
        ['状态', cli.connected ? '已连接' : '未连接'],
        ['CLI 版本', cli.cli?.version ?? '未知'],
        ['最近同步', cli.catalogSync?.lastSuccessAt ? fmtDate(cli.catalogSync.lastSuccessAt) : '从未同步'],
        ['倍率', '未知：CLI 未提供倍率字段，界面不推算'],
        ['积分余额', '未知：CLI 没有余额查询接口'],
        ['执行协议', '固定可执行文件 + argv 数组，经宿主桥接调用 -p，不使用 API Key'],
      ]),
      cli.connection?.error ? muted(`最近错误：${cli.connection.error}`) : null));
    advanced = element('div', { class: 'stack' }, ...nodes);
    if (active === 'advanced') renderPanel();
  }

  renderTabs();
  renderSummary();
  renderPanel();
  if (active === 'advanced') await loadAdvanced();

  return element('div', { class: 'stack' }, summary, tabBar, panelHost);
}
