<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCheckbox,
  NCollapse,
  NCollapseItem,
  NDescriptions,
  NDescriptionsItem,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NPopconfirm,
  NSelect,
  NSpace,
  NSpin,
  NSwitch,
  NTabPane,
  NTabs,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  applyMigration,
  connectDoubaoCli,
  createProvider,
  deleteModel,
  deleteProvider,
  exportGit,
  saveVoiceSettings,
  syncModelPool,
  syncProviderModels,
  testModel,
  testModelMcp,
  testProvider,
  testVoiceSettings,
  updateAgentBinding,
  updateModel,
  updateProvider,
  type AgentBindingEntry,
  type ModelPoolEntry,
  type ProviderEntry,
} from '../api/client';
import { useAppStore } from '../stores/app';
import { useSettingsStore } from '../stores/settings';
import ModelPicker, { type ModelPickerValue } from '../components/ModelPicker.vue';

const message = useMessage();
const appStore = useAppStore();
const settingsStore = useSettingsStore();

const activeTab = ref(sessionStorage.getItem('studio.settings.tab') || 'providers');
watch(activeTab, (tab) => {
  sessionStorage.setItem('studio.settings.tab', tab);
  if (tab === 'health') void settingsStore.loadHealth();
  if (tab === 'advanced') void settingsStore.loadDiagnostics();
});

const AGENT_LABELS: Record<string, string> = {
  director: '导演',
  reviewer: '复核',
  script_writer: '编剧',
  asset_generator: '资产生成',
  video_reviewer: '视频评审',
  optimizer: '优化',
  voice_tts: '配音',
};

const ROLE_STATUS_TEXT: Record<string, string> = {
  ready: '可用',
  configured_not_wired: '已配置（执行链路未接通）',
  pending_verification: '待验证',
  unbound: '未绑定',
  disabled: '模型/供应商不可用',
  error: '配置异常',
};

const PROVIDER_KINDS = [
  { label: '通用语言模型', value: 'language' },
  { label: '视觉模型', value: 'vision' },
  { label: '图像生成模型', value: 'image' },
  { label: 'TTS 模型', value: 'tts' },
];

const PROVIDER_PROTOCOLS = [
  { label: 'OpenAI Compatible', value: 'openai-compatible' },
  { label: 'llama.cpp 本地', value: 'llama-cpp' },
  { label: '自定义第三方兼容端点', value: 'custom-endpoint' },
  { label: 'CosyVoice 本地', value: 'cosyvoice-local' },
  { label: '图像生成通用', value: 'image-generic' },
  { label: '豆包 CLI 桥接', value: 'doubao-cli' },
];

const MODEL_CATEGORIES = [
  { label: '语言', value: 'language' },
  { label: '视觉理解', value: 'vision' },
  { label: '图像生成', value: 'image' },
  { label: '语音', value: 'tts' },
  { label: '向量', value: 'embedding' },
  { label: '其他', value: 'other' },
];

const SERVICE_NAMES: Record<string, string> = {
  asset: '资产服务',
  video: '视频服务',
  render: '渲染服务',
  portrait: '竖屏安全区',
  tts: '配音服务',
};

const EFFORT_LABELS: Record<string, string> = {
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最大',
};

const pool = computed(() => settingsStore.pool);
const models = computed(() => pool.value?.models ?? []);
const activeProviders = computed(() => (pool.value?.providers ?? []).filter((p) => !p.archived));

function fmtDate(value?: string) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function protocolLabel(value: string) {
  return PROVIDER_PROTOCOLS.find((p) => p.value === value)?.label ?? value;
}

function effortLabel(level?: string | null) {
  if (!level) return '';
  return EFFORT_LABELS[level] ?? level;
}

function capabilityHints(model: ModelPoolEntry) {
  const caps = model.capabilities ?? {};
  const hints: string[] = [];
  if (model.doubao) hints.push('MCP 智能体');
  if (caps.tools === true) hints.push('工具调用');
  if (caps.structuredOutput === true) hints.push('原生结构化');
  if (caps.imageInput === true) hints.push('图片理解');
  if (model.category === 'tts') hints.push('语音');
  if (!hints.length || (!model.doubao && caps.tools !== true && caps.imageInput !== true)) {
    hints.push('文本生成');
  }
  return [...new Set(hints)];
}

function connectionInfo(provider: ProviderEntry): {
  label: string;
  type: 'success' | 'info' | 'error';
} {
  const conn = provider.connection ?? {};
  if (conn.status === 'ok') {
    return {
      label: `连接正常${conn.modelsCount == null ? '' : ` · ${conn.modelsCount} 个模型`}`,
      type: 'success',
    };
  }
  if (!conn.status || conn.status === 'unknown') return { label: '未检测连接', type: 'info' };
  if (conn.status === 'auth_failed') return { label: '认证失败', type: 'error' };
  if (['timeout', 'dns_error', 'refused'].includes(conn.status)) return { label: '无法连接', type: 'error' };
  if (conn.status === 'invalid_response') return { label: '接口格式不兼容', type: 'error' };
  return { label: `连接失败：${conn.status}`, type: 'error' };
}

function roleTagType(status?: string): 'success' | 'warning' | 'info' | 'error' {
  if (status === 'ready') return 'success';
  if (status === 'configured_not_wired' || status === 'pending_verification') return 'warning';
  if (status === 'unbound') return 'info';
  return 'error';
}

/* ==================== 顶部模型池操作 ==================== */
const syncingPool = ref(false);
async function handleSyncPool() {
  syncingPool.value = true;
  try {
    const res = await syncModelPool();
    message.success(`目录已刷新：${res.count} 个模型，新增 ${res.created.length}，下架 ${res.unavailable.length}`);
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    syncingPool.value = false;
  }
}

async function handleConnectDoubao() {
  syncingPool.value = true;
  try {
    const res = await connectDoubaoCli();
    message.success(`已连接：新增 ${res.sync.created.length} 个模型，更新 ${res.sync.updated.length} 个`);
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    syncingPool.value = false;
  }
}

/* ==================== Tab 1: 供应商管理 ==================== */
const newProvider = reactive({
  name: '',
  kind: 'language',
  protocol: 'openai-compatible',
  baseUrl: '',
  apiKey: '',
  enabled: true,
});
const creatingProvider = ref(false);

const providerEditDrafts = reactive<
  Record<
    string,
    { name: string; baseUrl: string; apiKey: string; note: string; enabled: boolean; clearKey: boolean }
  >
>({});

function ensureProviderDraft(p: ProviderEntry) {
  if (!providerEditDrafts[p.id]) {
    providerEditDrafts[p.id] = {
      name: p.name,
      baseUrl: p.baseUrl ?? '',
      apiKey: '',
      note: p.note ?? '',
      enabled: p.enabled,
      clearKey: false,
    };
  }
  return providerEditDrafts[p.id];
}

async function handleTestProvider(p: ProviderEntry) {
  try {
    const report = await testProvider(p.id);
    message.info(
      report.ok
        ? `连接成功${report.modelsCount != null ? ` · ${report.modelsCount} 个模型` : ''}`
        : `连接失败：${report.error ?? report.status}`,
    );
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleSyncProviderModels(p: ProviderEntry) {
  try {
    const res = await syncProviderModels(p.id, 'reviewer');
    message.success(
      `同步完成：新增 ${res.created.length}，更新 ${res.updated.length}${res.missing?.length ? `，未返回 ${res.missing.length}` : ''}`,
    );
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleToggleProvider(p: ProviderEntry) {
  try {
    await updateProvider(p.id, { enabled: !p.enabled });
    message.success(p.enabled ? '供应商已停用：绑定保留，执行会明确报错' : '供应商已启用');
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleArchiveProvider(p: ProviderEntry) {
  try {
    await deleteProvider(p.id);
    message.success('供应商已归档；历史任务与台账保留');
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleSaveProviderEdit(p: ProviderEntry) {
  const draft = ensureProviderDraft(p);
  const isDoubao = p.protocol === 'doubao-cli';
  try {
    await updateProvider(
      p.id,
      isDoubao
        ? { name: draft.name.trim(), enabled: draft.enabled, note: draft.note }
        : {
            name: draft.name.trim(),
            baseUrl: draft.baseUrl.trim(),
            enabled: draft.enabled,
            note: draft.note,
            apiKey: draft.apiKey || undefined,
            clearKey: draft.clearKey,
          },
    );
    draft.apiKey = '';
    draft.clearKey = false;
    message.success('供应商已保存');
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleCreateProvider() {
  if (!newProvider.name.trim()) {
    message.warning('请填写供应商名称');
    return;
  }
  creatingProvider.value = true;
  try {
    await createProvider({
      name: newProvider.name.trim(),
      kind: newProvider.kind,
      protocol: newProvider.protocol,
      baseUrl: newProvider.protocol === 'doubao-cli' ? undefined : newProvider.baseUrl.trim() || undefined,
      apiKey: newProvider.apiKey,
      enabled: newProvider.enabled,
    });
    newProvider.name = '';
    newProvider.baseUrl = '';
    newProvider.apiKey = '';
    message.success(
      newProvider.protocol === 'doubao-cli'
        ? '豆包 CLI 已连接，模型目录已同步'
        : '供应商已创建，可在下方点击同步模型目录',
    );
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    creatingProvider.value = false;
  }
}

/* ==================== Tab 2: 模型目录 ==================== */
const poolSearch = ref('');
const poolProviderId = ref<string | null>(null);
const poolStateFilter = ref<string | null>(null);

const providerFilterOptions = computed(() => [
  { label: '全部供应商', value: '' },
  ...activeProviders.value.map((p) => ({ label: p.name, value: p.id })),
]);

const poolStateOptions = [
  { label: '全部状态', value: '' },
  { label: '已实测', value: 'verified' },
  { label: '待验证', value: 'pending' },
  { label: '不可用', value: 'unavailable' },
];

const filteredModels = computed(() => {
  const kw = poolSearch.value.trim().toLowerCase();
  return models.value.filter((model) => {
    const haystack = `${model.displayName ?? ''} ${model.providerModelName ?? ''} ${model.providerName ?? ''}`.toLowerCase();
    if (kw && !haystack.includes(kw)) return false;
    if (poolProviderId.value && model.providerId !== poolProviderId.value) return false;
    if (poolStateFilter.value === 'verified' && model.pool?.probe?.state !== 'fresh') return false;
    if (poolStateFilter.value === 'pending' && model.pool?.probe?.state === 'fresh') return false;
    if (poolStateFilter.value === 'unavailable' && model.available !== false && model.enabled !== false) {
      return false;
    }
    return true;
  });
});

const modelEditDrafts = reactive<
  Record<
    string,
    {
      displayName: string;
      category: string;
      contextWindowTokens: number | null;
      maxOutputTokens: number | null;
      temperature: number;
      topP: number;
      maxTokens: number;
      timeoutMs: number;
      retries: number;
      capText: boolean;
      capTools: string;
      capStructured: string;
      capImage: string;
      reasoningEffort: boolean;
    }
  >
>({});

function ensureModelDraft(m: ModelPoolEntry) {
  if (!modelEditDrafts[m.id]) {
    modelEditDrafts[m.id] = {
      displayName: m.displayName ?? m.providerModelName ?? '',
      category: m.category ?? 'language',
      contextWindowTokens: m.contextWindowTokens ?? null,
      maxOutputTokens: m.maxOutputTokens ?? null,
      temperature: m.params?.temperature ?? 0.7,
      topP: m.params?.topP ?? 1,
      maxTokens: m.params?.maxTokens ?? 2048,
      timeoutMs: m.params?.timeoutMs ?? 30000,
      retries: m.params?.retries ?? 1,
      capText: m.capabilities?.text === true,
      capTools: m.capabilities?.tools === true ? 'true' : m.capabilities?.tools === false ? 'false' : '',
      capStructured:
        m.capabilities?.structuredOutput === true
          ? 'true'
          : m.capabilities?.structuredOutput === false
            ? 'false'
            : '',
      capImage:
        m.capabilities?.imageInput === true ? 'true' : m.capabilities?.imageInput === false ? 'false' : '',
      reasoningEffort: m.paramSupport?.reasoningEffort === true,
    };
  }
  return modelEditDrafts[m.id];
}

const triOptions = [
  { label: '未声明', value: '' },
  { label: '支持', value: 'true' },
  { label: '不支持', value: 'false' },
];

function triVal(v: string): boolean | null {
  return v === 'true' ? true : v === 'false' ? false : null;
}

async function verifyModel(model: ModelPoolEntry, agentKey: string | null) {
  const role = agentKey ?? model.boundRoles?.[0]?.agentKey ?? null;
  const efforts = model.efforts;
  const effort = efforts?.defaultLevel ?? efforts?.levels?.[0] ?? null;
  const isDoubao = Boolean(model.doubao);
  try {
    let summary = '';
    if (isDoubao && agentKey !== 'director') {
      const res = await testModel(model.id, { scope: 'role', agentKey: role ?? undefined });
      summary = `文本探测${res?.probe?.ok ? '通过' : '未通过'}`;
    } else if (isDoubao) {
      const res = await testModelMcp(model.id, { effort, withToolCall: true });
      const caps = res?.directorProbe?.capabilities ?? {};
      summary = `MCP 连接 ${caps.mcpClient ? '✓' : '✗'} · 工具发现 ${caps.mcpTools ? '✓' : '✗'} · 工具调用 ${caps.mcpToolCall ? '✓' : '✗'}`;
    } else {
      await testModel(model.id, { scope: 'role', agentKey: role ?? undefined });
      summary = '按角色必需能力探测完成';
    }
    await settingsStore.loadCore(true);
    if (!agentKey) {
      message.info(summary);
      return;
    }
    const status = settingsStore.pool?.roles?.[agentKey];
    if (status?.ready) {
      message.success(`${AGENT_LABELS[agentKey] ?? agentKey}：检测通过，已可用（${summary}）`);
    } else {
      message.warning(
        `${AGENT_LABELS[agentKey] ?? agentKey}：${summary}；仍为待验证：${(status?.reasons ?? []).join('；') || '能力未全部通过'}`,
      );
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleToggleModel(model: ModelPoolEntry) {
  try {
    await updateModel(model.id, { enabled: model.enabled === false });
    message.success(model.enabled === false ? '模型已启用' : '模型已停用');
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleArchiveModel(model: ModelPoolEntry) {
  try {
    await deleteModel(model.id);
    message.success('模型已归档；历史任务快照保留');
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleSaveModel(model: ModelPoolEntry) {
  const d = ensureModelDraft(model);
  try {
    await updateModel(model.id, {
      displayName: d.displayName,
      category: d.category,
      contextWindowTokens: d.contextWindowTokens,
      maxOutputTokens: d.maxOutputTokens,
      paramSupport: { reasoningEffort: d.reasoningEffort },
      params: {
        temperature: d.temperature,
        topP: d.topP,
        maxTokens: d.maxTokens,
        timeoutMs: d.timeoutMs,
        retries: d.retries,
      },
      capabilities: {
        text: d.capText,
        tools: triVal(d.capTools),
        structuredOutput: triVal(d.capStructured),
        imageInput: triVal(d.capImage),
      },
    });
    message.success('模型设置已保存；配置变化会让旧探测失效');
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

/* ==================== Tab 3: 角色配置 (Split Live vs Extended + CosyVoice) ==================== */
const roleEntries = computed(() => Object.entries(pool.value?.roles ?? {}));
const LIVE_ROLE_FALLBACK = ['director', 'reviewer', 'video_reviewer', 'optimizer', 'asset_generator'];
const liveRoleEntries = computed(() =>
  roleEntries.value.filter(
    ([key, b]) => b.wired === true || b.roleCategory === 'live' || LIVE_ROLE_FALLBACK.includes(key),
  ),
);
const extendedRoleEntries = computed(() =>
  roleEntries.value.filter(
    ([key, b]) => !(b.wired === true || b.roleCategory === 'live' || LIVE_ROLE_FALLBACK.includes(key)),
  ),
);

const rolePickers = reactive<Record<string, ModelPickerValue>>({});
const roleBudgets = reactive<
  Record<
    string,
    {
      temperature: number | null;
      maxTokens: number | null;
      timeoutMs: number | null;
      maxCalls: number | null;
      maxTokensBudget: number | null;
    }
  >
>({});

watch(
  roleEntries,
  (entries) => {
    for (const [key, binding] of entries) {
      rolePickers[key] = {
        modelId: binding.modelId ?? null,
        reasoningEffort: binding.effectiveEffort ?? null,
      };
      roleBudgets[key] = {
        temperature: typeof binding.params?.temperature === 'number' ? binding.params.temperature : null,
        maxTokens: typeof binding.params?.maxTokens === 'number' ? binding.params.maxTokens : null,
        timeoutMs: typeof binding.params?.timeoutMs === 'number' ? binding.params.timeoutMs : null,
        maxCalls: typeof binding.budget?.maxCalls === 'number' ? binding.budget.maxCalls : null,
        maxTokensBudget: typeof binding.budget?.maxTokens === 'number' ? binding.budget.maxTokens : null,
      };
    }
  },
  { immediate: true },
);

async function handleSaveRole(agentKey: string) {
  const pickerVal = rolePickers[agentKey] ?? { modelId: null, reasoningEffort: null };
  const budgetVal = roleBudgets[agentKey];
  const params: Record<string, unknown> = {};
  if (pickerVal.reasoningEffort) {
    params.effort = pickerVal.reasoningEffort;
    params.reasoningEffort = pickerVal.reasoningEffort;
  }
  if (budgetVal?.temperature != null) params.temperature = budgetVal.temperature;
  if (budgetVal?.maxTokens != null) params.maxTokens = budgetVal.maxTokens;
  if (budgetVal?.timeoutMs != null) params.timeoutMs = budgetVal.timeoutMs;

  const budget =
    budgetVal && (budgetVal.maxCalls || budgetVal.maxTokensBudget)
      ? { maxCalls: budgetVal.maxCalls, maxTokens: budgetVal.maxTokensBudget }
      : null;

  try {
    const res = await updateAgentBinding(agentKey, {
      modelId: pickerVal.modelId || null,
      params,
      budget,
    });
    message.success(
      res.ready
        ? `${AGENT_LABELS[agentKey] ?? agentKey} 已保存并可用`
        : `${AGENT_LABELS[agentKey] ?? agentKey} 已保存（未完成实测前不会当作可执行）`,
    );
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleVerifyRole(agentKey: string, binding: AgentBindingEntry) {
  if (!binding.modelId) {
    message.warning('先绑定并保存模型，再执行检测');
    return;
  }
  const model = models.value.find((m) => m.id === binding.modelId);
  if (!model) {
    message.warning('模型不在当前模型池中');
    return;
  }
  await verifyModel(model, agentKey);
}

async function handleUnbindRole(agentKey: string) {
  try {
    await updateAgentBinding(agentKey, { modelId: null });
    message.success('已解绑；历史任务快照不受影响');
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleToggleRole(agentKey: string, binding: AgentBindingEntry) {
  try {
    await updateAgentBinding(agentKey, { enabled: binding.enabled === false });
    message.success(binding.enabled === false ? '绑定已启用' : '绑定已停用');
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

/* CosyVoice TTS 本地配音节点配置（保留 voice，绝不渲染旧 director/reviewer 表单） */
const voiceForm = reactive({
  url: '',
  model: '',
  key: '',
  clear: false,
});
const savingVoice = ref(false);

watch(
  () => settingsStore.voiceSetting,
  (v) => {
    if (v) {
      voiceForm.url = v.url ?? '';
      voiceForm.model = v.model ?? '';
    }
  },
  { immediate: true },
);

async function handleSaveVoice() {
  savingVoice.value = true;
  try {
    await saveVoiceSettings({
      url: voiceForm.url.trim(),
      model: voiceForm.model.trim(),
      key: voiceForm.key,
      clear: voiceForm.clear,
    });
    voiceForm.key = '';
    voiceForm.clear = false;
    message.success('CosyVoice 配音配置已保存');
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingVoice.value = false;
  }
}

async function handleTestVoice() {
  try {
    await testVoiceSettings();
    message.success('CosyVoice 配音服务连接正常');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

/* ==================== Tab 6: 高级诊断 ==================== */
const migrationArmed = ref(false);

async function handleDryRunMigration() {
  try {
    const res = await applyMigration({ dryRun: true });
    message.info(`演练：将处理 ${res.plan?.length ?? 0} 个来源（未写库）`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleApplyMigration() {
  if (!migrationArmed.value) {
    migrationArmed.value = true;
    message.warning('迁移只新增供应商/模型与未绑定角色的绑定，不会删除旧配置。再次点击确认执行。');
    return;
  }
  try {
    const res = await applyMigration({ dryRun: false, apply: true, applyBindings: true });
    migrationArmed.value = false;
    message.success(
      `迁移完成：供应商 ${res.createdProviders?.length ?? 0}、模型 ${res.createdModels?.length ?? 0}、绑定 ${res.bindingsCreated?.length ?? 0}`,
    );
    await settingsStore.loadCore(true);
    await settingsStore.loadDiagnostics();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleExportGit() {
  try {
    const res = await exportGit();
    message.success(`已导出 ${res.files.length} 个索引文件到 studio/ 目录`);
    await settingsStore.loadDiagnostics();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

onMounted(async () => {
  await settingsStore.loadCore();
  if (activeTab.value === 'health') await settingsStore.loadHealth();
  if (activeTab.value === 'advanced') await settingsStore.loadDiagnostics();
});
</script>

<template>
  <div class="page-shell">
    <!-- 顶部模型池总览 -->
    <div class="fixed-page-header">
    <NCard size="small">
      <NSpace vertical :size="12">
        <div class="settings-head">
          <NSpace align="center">
            <h2 style="margin: 0; font-size: 18px">系统设置与模型池</h2>
            <NTag
              size="small"
              :type="pool?.doubaoCli?.connected ? 'success' : 'warning'"
              :bordered="false"
            >
              {{
                pool?.doubaoCli?.connected
                  ? `豆包 CLI 已连接${pool?.doubaoCli?.cli?.version ? ` · v${pool.doubaoCli.cli.version}` : ''}`
                  : '豆包 CLI 未连接'
              }}
            </NTag>
          </NSpace>
          <NSpace>
            <NButton
              v-if="pool?.doubaoCli?.connected"
              :loading="syncingPool"
              @click="handleSyncPool"
            >
              刷新模型目录
            </NButton>
            <NButton v-else type="primary" :loading="syncingPool" @click="handleConnectDoubao">
              连接豆包 CLI
            </NButton>
            <NButton quaternary @click="settingsStore.loadCore()">刷新</NButton>
          </NSpace>
        </div>

        <div class="stat-grid">
          <div class="stat-box">
            <span class="stat-value">{{ pool?.stats?.providers ?? 0 }}</span>
            <span class="stat-label">供应商</span>
          </div>
          <div class="stat-box">
            <span class="stat-value">{{ pool?.stats?.models ?? 0 }}</span>
            <span class="stat-label">模型池</span>
          </div>
          <div class="stat-box">
            <span class="stat-value">{{ pool?.stats?.available ?? 0 }}</span>
            <span class="stat-label">可用模型</span>
          </div>
          <div class="stat-box">
            <span class="stat-value" style="color: var(--ok)">{{ pool?.stats?.verified ?? 0 }}</span>
            <span class="stat-label">已实测</span>
          </div>
          <div class="stat-box">
            <span class="stat-value" style="color: var(--warn)">{{ pool?.stats?.pending ?? 0 }}</span>
            <span class="stat-label">待验证</span>
          </div>
          <div class="stat-box">
            <span class="stat-value" style="color: var(--ok)">{{ pool?.stats?.readyRoles ?? 0 }}</span>
            <span class="stat-label">可执行角色</span>
          </div>
        </div>
      </NSpace>
    </NCard>

    <NAlert v-if="settingsStore.error" type="error" :title="settingsStore.error" closable />
    </div>

    <NSpin :show="settingsStore.loading" class="fixed-spin">
      <NTabs v-model:value="activeTab" type="line" class="fixed-tabs">
        <!-- 1. 供应商管理 -->
        <NTabPane name="providers" tab="供应商管理">
          <NSpace vertical :size="12">
            <NCard
              v-for="p in activeProviders"
              :key="p.id"
              size="small"
            >
              <NSpace vertical :size="8">
                <NSpace align="center" justify="space-between">
                  <NSpace align="center" :size="8">
                    <strong style="font-size: 14.5px">{{ p.name }}</strong>
                    <NTag size="tiny" :bordered="false">{{ protocolLabel(p.protocol) }}</NTag>
                    <NTag size="tiny" :type="connectionInfo(p).type" :bordered="false">
                      {{ connectionInfo(p).label }}
                    </NTag>
                    <NTag size="tiny" :type="p.enabled ? 'success' : 'warning'" :bordered="false">
                      {{ p.enabled ? '启用' : '已停用' }}
                    </NTag>
                  </NSpace>
                  <NSpace :size="6">
                    <NButton size="small" @click="handleTestProvider(p)">测试连接</NButton>
                    <NButton size="small" @click="handleSyncProviderModels(p)">同步模型目录</NButton>
                    <NButton size="small" @click="handleToggleProvider(p)">
                      {{ p.enabled ? '停用' : '启用' }}
                    </NButton>
                    <NPopconfirm @positive-click="handleArchiveProvider(p)">
                      <template #trigger>
                        <NButton size="small" quaternary type="error">归档</NButton>
                      </template>
                      归档供应商「{{ p.name }}」？历史任务与台账保留。
                    </NPopconfirm>
                  </NSpace>
                </NSpace>

                <NText depth="3" style="font-size: 12px">
                  模型 {{ models.filter((m) => m.providerId === p.id).length }} 个 · 最近检测：
                  {{ p.connection?.checkedAt ? fmtDate(p.connection.checkedAt) : '从未检测' }}
                  <span v-if="p.connection?.error"> · {{ p.connection.error }}</span>
                </NText>

                <NText depth="3" style="font-size: 12px">
                  <template v-if="p.protocol === 'doubao-cli'">
                    认证由宿主桥接自动维护 · CLI {{ p.cli?.version ?? '版本未知' }}
                    {{ p.cli?.accountHint ? ` · 账号 ${p.cli.accountHint}` : '' }}
                  </template>
                  <template v-else>
                    {{ p.baseUrl || '未填地址' }} ·
                    {{ p.credential?.configured ? `密钥已配置（尾号 ${p.keyLast4}）` : '无密钥（本地服务）' }}
                  </template>
                </NText>

                <NCollapse>
                  <NCollapseItem title="编辑连接" name="edit" @click="ensureProviderDraft(p)">
                    <NForm v-if="ensureProviderDraft(p)" label-placement="top">
                      <div class="grid-2">
                        <NFormItem label="名称">
                          <NInput v-model:value="ensureProviderDraft(p).name" />
                        </NFormItem>
                        <NFormItem :label="p.protocol === 'doubao-cli' ? '接入地址' : 'Base URL'">
                          <NInput
                            v-model:value="ensureProviderDraft(p).baseUrl"
                            :disabled="p.protocol === 'doubao-cli'"
                          />
                        </NFormItem>
                        <NFormItem
                          :label="
                            p.protocol === 'doubao-cli' ? '认证方式' : 'API Key（留空保留）'
                          "
                        >
                          <NInput
                            v-if="p.protocol === 'doubao-cli'"
                            value="豆包 CLI 本机登录态（不使用 API Key）"
                            disabled
                          />
                          <NInput
                            v-else
                            v-model:value="ensureProviderDraft(p).apiKey"
                            type="password"
                            show-password-on="click"
                          />
                        </NFormItem>
                        <NFormItem label="备注">
                          <NInput v-model:value="ensureProviderDraft(p).note" />
                        </NFormItem>
                      </div>
                      <NSpace align="center" justify="space-between">
                        <NSpace>
                          <NCheckbox v-model:checked="ensureProviderDraft(p).enabled">启用</NCheckbox>
                          <NCheckbox
                            v-if="p.protocol !== 'doubao-cli'"
                            v-model:checked="ensureProviderDraft(p).clearKey"
                          >
                            清除已保存密钥
                          </NCheckbox>
                        </NSpace>
                        <NButton type="primary" size="small" @click="handleSaveProviderEdit(p)">
                          保存修改
                        </NButton>
                      </NSpace>
                    </NForm>
                  </NCollapseItem>
                </NCollapse>
              </NSpace>
            </NCard>

            <NEmpty v-if="!activeProviders.length" description="还没有供应商，可在下方新增或连接豆包 CLI。" />

            <NCard size="small" title="新增供应商">
              <NForm label-placement="top" @submit.prevent="handleCreateProvider">
                <div class="grid-2">
                  <NFormItem label="名称" required>
                    <NInput v-model:value="newProvider.name" maxlength="120" placeholder="如 OpenAI / 本地 llama.cpp" />
                  </NFormItem>
                  <NFormItem label="类别">
                    <NSelect v-model:value="newProvider.kind" :options="PROVIDER_KINDS" />
                  </NFormItem>
                  <NFormItem label="协议">
                    <NSelect v-model:value="newProvider.protocol" :options="PROVIDER_PROTOCOLS" />
                  </NFormItem>
                  <NFormItem label="Base URL（豆包 CLI 无需填写）">
                    <NInput
                      v-model:value="newProvider.baseUrl"
                      :disabled="newProvider.protocol === 'doubao-cli'"
                      placeholder="http://127.0.0.1:18080/v1"
                    />
                  </NFormItem>
                  <NFormItem label="API Key（本地服务可留空）">
                    <NInput
                      v-model:value="newProvider.apiKey"
                      type="password"
                      show-password-on="click"
                    />
                  </NFormItem>
                </div>
                <NSpace justify="space-between" align="center">
                  <NCheckbox v-model:checked="newProvider.enabled">启用</NCheckbox>
                  <NButton type="primary" :loading="creatingProvider" attr-type="submit">
                    添加供应商
                  </NButton>
                </NSpace>
              </NForm>
            </NCard>
          </NSpace>
        </NTabPane>

        <!-- 2. 模型目录 -->
        <NTabPane name="pool" tab="模型目录">
          <NSpace vertical :size="12">
            <NCard size="small">
              <div class="pool-filters">
                <NInput
                  v-model:value="poolSearch"
                  clearable
                  placeholder="搜索模型 / 供应商"
                  style="max-width: 260px"
                />
                <NSelect
                  v-model:value="poolProviderId"
                  :options="providerFilterOptions"
                  placeholder="按供应商筛选"
                  style="width: 190px"
                />
                <NSelect
                  v-model:value="poolStateFilter"
                  :options="poolStateOptions"
                  placeholder="按状态筛选"
                  style="width: 160px"
                />
                <div style="flex: 1" />
                <NText depth="3" style="font-size: 12px">
                  {{ filteredModels.length }} / {{ models.length }} 个模型
                </NText>
              </div>
            </NCard>

            <NCard v-for="m in filteredModels" :key="m.id" size="small">
              <NSpace vertical :size="8">
                <NSpace align="center" justify="space-between">
                  <NSpace align="center" :size="8">
                    <strong style="font-size: 14px">{{ m.displayName ?? m.providerModelName }}</strong>
                    <NTag size="tiny" :bordered="false">{{ m.providerName ?? '供应商未知' }}</NTag>
                    <NTag
                      v-if="m.available === false"
                      size="tiny"
                      type="error"
                      :bordered="false"
                    >
                      目录已下架
                    </NTag>
                    <NTag
                      v-else-if="m.enabled === false"
                      size="tiny"
                      type="warning"
                      :bordered="false"
                    >
                      已停用
                    </NTag>
                    <NTag
                      size="tiny"
                      :type="m.pool?.probe?.state === 'fresh' ? 'success' : 'warning'"
                      :bordered="false"
                    >
                      {{ m.pool?.probe?.state === 'fresh' ? '能力已实测' : '待验证' }}
                    </NTag>
                  </NSpace>

                  <NSpace :size="6">
                    <NButton
                      size="small"
                      :type="m.pool?.probe?.state === 'fresh' ? 'default' : 'primary'"
                      @click="verifyModel(m, null)"
                    >
                      {{ m.pool?.probe?.state === 'fresh' ? '重新检测能力' : '检测能力' }}
                    </NButton>
                    <NButton size="small" @click="handleToggleModel(m)">
                      {{ m.enabled === false ? '启用' : '停用' }}
                    </NButton>
                    <NPopconfirm @positive-click="handleArchiveModel(m)">
                      <template #trigger>
                        <NButton size="small" quaternary type="error">归档</NButton>
                      </template>
                      归档模型「{{ m.displayName }}」？历史快照与台账保留。
                    </NPopconfirm>
                  </NSpace>
                </NSpace>

                <NSpace :size="4">
                  <NTag
                    v-for="hint in capabilityHints(m)"
                    :key="hint"
                    size="tiny"
                    type="info"
                    :bordered="false"
                  >
                    {{ hint }}
                  </NTag>
                </NSpace>

                <NText depth="3" style="font-size: 12px">
                  实际模型 ID：<code>{{ m.providerModelName ?? m.modelName }}</code>
                  <template v-if="m.efforts?.supported">
                    · 推理强度 {{ m.efforts.levels.map((l) => effortLabel(l)).join(' / ') }}
                  </template>
                  <template v-else> · 不提供推理强度</template>
                </NText>

                <NText depth="3" style="font-size: 12px">
                  被引用：
                  {{
                    m.boundRoles?.length
                      ? m.boundRoles
                          .map((r) => `${r.label}${r.wired === false ? '（未接通）' : ''}`)
                          .join('、')
                      : '未绑定角色'
                  }}
                </NText>

                <NCollapse>
                  <NCollapseItem title="模型参数与实测矩阵" name="settings" @click="ensureModelDraft(m)">
                    <NSpace vertical :size="12">
                      <NForm v-if="ensureModelDraft(m)" label-placement="top">
                        <div class="grid-3">
                          <NFormItem label="显示名">
                            <NInput v-model:value="ensureModelDraft(m).displayName" />
                          </NFormItem>
                          <NFormItem label="类别">
                            <NSelect
                              v-model:value="ensureModelDraft(m).category"
                              :options="MODEL_CATEGORIES"
                            />
                          </NFormItem>
                          <NFormItem label="上下文长度">
                            <NInputNumber
                              v-model:value="ensureModelDraft(m).contextWindowTokens"
                              :min="1"
                              style="width: 100%"
                            />
                          </NFormItem>
                          <NFormItem label="temperature">
                            <NInputNumber
                              v-model:value="ensureModelDraft(m).temperature"
                              :step="0.1"
                              style="width: 100%"
                            />
                          </NFormItem>
                          <NFormItem label="maxTokens">
                            <NInputNumber
                              v-model:value="ensureModelDraft(m).maxTokens"
                              :min="1"
                              style="width: 100%"
                            />
                          </NFormItem>
                          <NFormItem label="超时 ms">
                            <NInputNumber
                              v-model:value="ensureModelDraft(m).timeoutMs"
                              :min="1000"
                              style="width: 100%"
                            />
                          </NFormItem>
                        </div>

                        <NSpace :size="14" align="center" style="margin-bottom: 10px">
                          <NCheckbox v-model:checked="ensureModelDraft(m).capText">文本生成</NCheckbox>
                          <NCheckbox v-model:checked="ensureModelDraft(m).reasoningEffort">
                            支持推理强度
                          </NCheckbox>
                          <NSpace align="center" :size="4">
                            <NText depth="3" style="font-size: 12px">工具调用</NText>
                            <NSelect
                              v-model:value="ensureModelDraft(m).capTools"
                              :options="triOptions"
                              size="small"
                              style="width: 100px"
                            />
                          </NSpace>
                          <NSpace align="center" :size="4">
                            <NText depth="3" style="font-size: 12px">结构化输出</NText>
                            <NSelect
                              v-model:value="ensureModelDraft(m).capStructured"
                              :options="triOptions"
                              size="small"
                              style="width: 100px"
                            />
                          </NSpace>
                          <NSpace align="center" :size="4">
                            <NText depth="3" style="font-size: 12px">图片输入</NText>
                            <NSelect
                              v-model:value="ensureModelDraft(m).capImage"
                              :options="triOptions"
                              size="small"
                              style="width: 100px"
                            />
                          </NSpace>
                        </NSpace>

                        <NButton type="primary" size="small" @click="handleSaveModel(m)">
                          保存模型设置
                        </NButton>
                      </NForm>

                      <div v-if="m.pool?.items?.length" class="cap-matrix">
                        <template
                          v-for="row in m.pool.items.filter((i) => i.probeable || i.declared !== null)"
                          :key="row.label"
                        >
                          <span class="text-2">{{ row.label }}</span>
                          <span class="muted">
                            {{
                              row.declared === null
                                ? '未声明'
                                : row.declared
                                  ? '声明支持'
                                  : '声明不支持'
                            }}
                          </span>
                          <span
                            :style="{
                              color:
                                row.status === 'verified' || row.status === 'probe-only'
                                  ? 'var(--ok)'
                                  : row.status === 'unsupported' || row.status === 'conflict'
                                    ? 'var(--danger)'
                                    : 'var(--warn)',
                            }"
                          >
                            {{ row.statusLabel }}
                          </span>
                        </template>
                      </div>
                    </NSpace>
                  </NCollapseItem>
                </NCollapse>
              </NSpace>
            </NCard>

            <NEmpty v-if="!filteredModels.length" description="没有匹配的模型" />
          </NSpace>
        </NTabPane>

        <!-- 3. 角色配置 -->
        <NTabPane name="roles" tab="角色配置">
          <NSpace vertical :size="16">
            <NAlert type="info" size="small">
              所有角色均直接绑定「模型目录」中的模型，已彻底移除旧版分散 URL/Key 表单（仅保留 CosyVoice 本地配音服务配置）。未接通执行链路的角色明确标记，不会伪装为可执行。
            </NAlert>

            <!-- 分区 1: 已接通可执行角色 -->
            <NSpace vertical :size="10">
              <div class="section-heading">
                <strong>
                  已接通可执行角色（{{
                    liveRoleEntries.length
                      ? liveRoleEntries.map(([k]) => k).join(' / ')
                      : 'director / reviewer / video_reviewer / optimizer / asset_generator'
                  }}）
                </strong>
                <NTag size="tiny" type="success" :bordered="false">真实执行链路</NTag>
              </div>

              <NCard v-for="[agentKey, binding] in liveRoleEntries" :key="agentKey" size="small">
                <NSpace vertical :size="10">
                  <NSpace align="center" justify="space-between">
                    <NSpace align="center" :size="8">
                      <strong style="font-size: 14.5px">{{ AGENT_LABELS[agentKey] ?? agentKey }}</strong>
                      <NTag size="tiny" :type="roleTagType(binding.status)" :bordered="false">
                        {{ ROLE_STATUS_TEXT[binding.status ?? ''] ?? binding.status }}
                      </NTag>
                      <NTag size="tiny" type="success" :bordered="false">已接通执行链路</NTag>
                    </NSpace>
                  </NSpace>

                  <NText depth="3" style="font-size: 12px">
                    <template v-if="binding.modelId">
                      当前：{{ binding.modelName ?? binding.modelId }} · {{ binding.providerName ?? '—' }}
                      {{ binding.effectiveEffort ? ` · 推理强度 ${effortLabel(binding.effectiveEffort)}` : '' }}
                      {{ binding.activeStrategy ? ` · 策略 ${binding.activeStrategy}` : '' }}
                    </template>
                    <template v-else>
                      尚未绑定模型：该角色执行时会明确报错，不会静默替换。
                    </template>
                  </NText>

                  <NAlert v-if="binding.reasons?.length" type="warning" size="small">
                    {{ binding.reasons.join('；') }}
                  </NAlert>

                  <ModelPicker
                    v-if="rolePickers[agentKey]"
                    v-model="rolePickers[agentKey]"
                    :models="models"
                  />

                  <NSpace>
                    <NButton type="primary" size="small" @click="handleSaveRole(agentKey)">
                      保存配置
                    </NButton>
                    <NButton size="small" @click="handleVerifyRole(agentKey, binding)">
                      {{ binding.probe?.state === 'fresh' ? '重新检测' : '一键检测' }}
                    </NButton>
                    <NButton
                      v-if="binding.modelId"
                      size="small"
                      quaternary
                      @click="handleUnbindRole(agentKey)"
                    >
                      解绑
                    </NButton>
                    <NButton
                      v-if="binding.modelId"
                      size="small"
                      quaternary
                      @click="handleToggleRole(agentKey, binding)"
                    >
                      {{ binding.enabled === false ? '启用绑定' : '停用绑定' }}
                    </NButton>
                  </NSpace>

                  <NCollapse v-if="roleBudgets[agentKey]">
                    <NCollapseItem title="预算与高级参数覆盖" name="budget">
                      <div class="grid-3">
                        <NFormItem label="temperature 覆盖">
                          <NInputNumber
                            v-model:value="roleBudgets[agentKey].temperature"
                            :step="0.1"
                            style="width: 100%"
                          />
                        </NFormItem>
                        <NFormItem label="maxTokens 覆盖">
                          <NInputNumber
                            v-model:value="roleBudgets[agentKey].maxTokens"
                            :min="1"
                            style="width: 100%"
                          />
                        </NFormItem>
                        <NFormItem label="超时 ms 覆盖">
                          <NInputNumber
                            v-model:value="roleBudgets[agentKey].timeoutMs"
                            :min="1000"
                            style="width: 100%"
                          />
                        </NFormItem>
                        <NFormItem label="调用次数预算">
                          <NInputNumber
                            v-model:value="roleBudgets[agentKey].maxCalls"
                            :min="1"
                            style="width: 100%"
                          />
                        </NFormItem>
                        <NFormItem label="Token 预算">
                          <NInputNumber
                            v-model:value="roleBudgets[agentKey].maxTokensBudget"
                            :min="1"
                            style="width: 100%"
                          />
                        </NFormItem>
                      </div>
                      <NButton type="primary" size="small" @click="handleSaveRole(agentKey)">
                        保存预算（仅影响新任务）
                      </NButton>
                    </NCollapseItem>
                  </NCollapse>
                </NSpace>
              </NCard>
            </NSpace>

            <!-- 分区 2: 扩展角色（配置暂存，执行链路未接通） -->
            <NSpace vertical :size="10">
              <div class="section-heading">
                <strong>扩展角色（配置暂存，执行链路未接通）</strong>
                <NTag size="tiny" type="warning" :bordered="false">
                  {{
                    extendedRoleEntries.length
                      ? extendedRoleEntries.map(([k]) => k).join(' · ')
                      : 'script_writer · voice_tts'
                  }}
                </NTag>
              </div>

              <NCard v-for="[agentKey, binding] in extendedRoleEntries" :key="agentKey" size="small">
                <NSpace vertical :size="10">
                  <NSpace align="center" :size="8">
                    <strong style="font-size: 14px">{{ AGENT_LABELS[agentKey] ?? agentKey }}</strong>
                    <NTag size="tiny" :type="roleTagType(binding.status)" :bordered="false">
                      {{ ROLE_STATUS_TEXT[binding.status ?? ''] ?? binding.status }}
                    </NTag>
                    <NTag size="tiny" type="warning" :bordered="false">执行链路未接通</NTag>
                  </NSpace>

                  <NText depth="3" style="font-size: 12px">
                    {{
                      binding.modelId
                        ? `当前暂存：${binding.modelName ?? binding.modelId} · ${binding.providerName ?? '—'}（执行链路尚未接入，仅保存绑定）`
                        : '可提前绑定模型池中的模型并保存；执行链路接入前不会显示为可执行。'
                    }}
                  </NText>

                  <ModelPicker
                    v-if="rolePickers[agentKey]"
                    v-model="rolePickers[agentKey]"
                    :models="models"
                  />

                  <NSpace>
                    <NButton type="primary" size="small" @click="handleSaveRole(agentKey)">
                      保存配置
                    </NButton>
                    <NButton size="small" @click="handleVerifyRole(agentKey, binding)">
                      {{ binding.probe?.state === 'fresh' ? '重新检测' : '一键检测' }}
                    </NButton>
                    <NButton
                      v-if="binding.modelId"
                      size="small"
                      quaternary
                      @click="handleUnbindRole(agentKey)"
                    >
                      解绑
                    </NButton>
                  </NSpace>
                </NSpace>
              </NCard>
            </NSpace>

            <!-- 分区 3: CosyVoice 本地配音服务配置 -->
            <NCard size="small" title="配音服务（CosyVoice 本地节点）">
              <NSpace vertical :size="10">
                <NText depth="3" style="font-size: 12px">
                  当前地址：{{ settingsStore.voiceSetting?.url || '默认本地 CosyVoice（studio-tts:5000）' }} ·
                  模型：{{ settingsStore.voiceSetting?.model || '默认' }} ·
                  密钥：{{ settingsStore.voiceSetting?.configured ? '已保存' : '未配置（本地服务无需密钥）' }}
                </NText>
                <NForm label-placement="top" @submit.prevent="handleSaveVoice">
                  <div class="grid-3">
                    <NFormItem label="Base URL（留空使用本地 CosyVoice）">
                      <NInput v-model:value="voiceForm.url" placeholder="http://studio-tts:5000" />
                    </NFormItem>
                    <NFormItem label="模型">
                      <NInput v-model:value="voiceForm.model" placeholder="CosyVoice2-0.5B" />
                    </NFormItem>
                    <NFormItem label="API 密钥（留空保留已保存）">
                      <NInput
                        v-model:value="voiceForm.key"
                        type="password"
                        show-password-on="click"
                      />
                    </NFormItem>
                  </div>
                  <NSpace justify="space-between" align="center">
                    <NCheckbox v-model:checked="voiceForm.clear">清除密钥</NCheckbox>
                    <NSpace>
                      <NButton size="small" @click="handleTestVoice">测试当前连接</NButton>
                      <NButton type="primary" size="small" :loading="savingVoice" attr-type="submit">
                        保存配音配置
                      </NButton>
                    </NSpace>
                  </NSpace>
                </NForm>
              </NSpace>
            </NCard>
          </NSpace>
        </NTabPane>

        <!-- 4. 调用统计 -->
        <NTabPane name="usage" tab="调用统计">
          <NCard size="small" title="真实调用统计">
            <NSpace vertical :size="14">
              <div class="stat-grid">
                <div class="stat-box">
                  <span class="stat-value">{{ pool?.usage?.aggregate?.calls ?? 0 }}</span>
                  <span class="stat-label">调用次数</span>
                </div>
                <div class="stat-box">
                  <span class="stat-value">{{ pool?.usage?.aggregate?.modelCalls ?? 0 }}</span>
                  <span class="stat-label">模型调用</span>
                </div>
                <div class="stat-box">
                  <span class="stat-value">
                    {{
                      pool?.usage?.aggregate?.totalTokens == null
                        ? '未知'
                        : pool.usage.aggregate.totalTokens
                    }}
                  </span>
                  <span class="stat-label">Token</span>
                </div>
                <div class="stat-box">
                  <span class="stat-value">
                    {{
                      pool?.usage?.aggregate?.costUsd == null
                        ? '未知'
                        : `$${pool.usage.aggregate.costUsd}`
                    }}
                  </span>
                  <span class="stat-label">费用</span>
                </div>
              </div>

              <NText depth="3" style="font-size: 12px">
                {{
                  pool?.usage?.aggregate?.unknownTokenRows
                    ? `${pool.usage.aggregate.unknownTokenRows} 行未返回 token：未知不按 0 计算。`
                    : 'Token 与费用均来自真实响应，未返回时明确标注未知。'
                }}
              </NText>

              <div v-if="pool?.usage?.rows?.length" class="usage-list">
                <div v-for="(row, idx) in pool.usage.rows.slice(0, 30)" :key="idx" class="usage-row">
                  <strong>
                    {{
                      AGENT_LABELS[row.agentRole ?? row.agentKey ?? ''] ??
                      row.agentRole ??
                      row.agentKey ??
                      '—'
                    }}
                  </strong>
                  <span>{{ row.providerModelName ?? row.modelName ?? '—' }} · {{ row.providerName ?? '—' }}</span>
                  <span>{{ row.calls ?? 1 }} 次 · {{ row.totalTokens ?? '未知' }} tokens</span>
                  <NText depth="3">{{ row.recordedAt ? fmtDate(row.recordedAt) : '—' }}</NText>
                </div>
              </div>
              <NEmpty v-else description="暂无调用记录" />
            </NSpace>
          </NCard>
        </NTabPane>

        <!-- 5. 服务健康 -->
        <NTabPane name="health" tab="服务健康">
          <NCard size="small" title="本地服务健康与层级状态">
            <template #header-extra>
              <NButton size="small" @click="settingsStore.loadHealth()">重新检测</NButton>
            </template>

            <NSpace vertical :size="12">
              <NAlert v-if="settingsStore.healthLayers" :type="settingsStore.healthLayers.ready ? 'success' : 'warning'" size="small">
                工作台整体就绪：{{ settingsStore.healthLayers.ready ? '是' : '否' }} ·
                宿主层 {{ settingsStore.healthLayers.layers?.host ? '运行中' : '未运行' }} ·
                容器层 {{
                  settingsStore.healthLayers.layers?.container
                    ? '运行中'
                    : settingsStore.healthLayers.layers?.not_configured
                      ? '未配置'
                      : '未运行'
                }}
              </NAlert>

              <div v-if="settingsStore.health.length" class="health-list">
                <div v-for="item in settingsStore.health" :key="item.name" class="health-row">
                  <NSpace align="center">
                    <strong>{{ SERVICE_NAMES[item.name] ?? item.name }}</strong>
                    <NTag
                      size="tiny"
                      :type="item.ready ? 'success' : item.state === 'not_configured' ? 'default' : 'error'"
                      :bordered="false"
                    >
                      {{
                        item.ready ? '就绪' : item.state === 'not_configured' ? '未配置' : '未就绪'
                      }}
                    </NTag>
                  </NSpace>
                  <NText depth="3" style="font-size: 12px">
                    {{ item.state }}
                    {{ item.latencyMs ? ` · ${item.latencyMs}ms` : '' }}
                    {{ item.detail ? ` · ${item.detail}` : '' }}
                  </NText>
                </div>
              </div>
              <NEmpty v-else description="无法读取服务健康状态" />

              <NText depth="3" style="font-size: 12px">
                未配置或未就绪的服务不会阻断浏览与编辑；执行对应制作阶段时会明确报错，绝不静默跳过。
              </NText>
            </NSpace>
          </NCard>
        </NTabPane>

        <!-- 6. 高级诊断 -->
        <NTabPane name="advanced" tab="高级诊断">
          <NSpin :show="settingsStore.diagnosticsLoading">
            <NSpace vertical :size="12">
              <NCard size="small" title="执行适配器">
                <NSpace vertical :size="8">
                  <NText depth="3" style="font-size: 12px">
                    适配器由后端注册；未实现或未安装的一律显示不可用，不伪造能力。
                  </NText>
                  <div v-for="ad in settingsStore.adapters" :key="ad.id" class="health-row">
                    <NSpace align="center">
                      <strong>{{ ad.label }}</strong>
                      <NTag
                        size="tiny"
                        :type="ad.status === 'available' ? 'success' : 'warning'"
                        :bordered="false"
                      >
                        {{
                          ad.status === 'available'
                            ? '可用'
                            : ad.status === 'not_installed'
                              ? '未安装'
                              : '不可用'
                        }}
                      </NTag>
                      <NTag size="tiny" :bordered="false">
                        {{ ad.semantics === 'agent' ? '智能体任务' : '模型请求' }}
                      </NTag>
                    </NSpace>
                    <NText depth="3" style="font-size: 12px">
                      {{ ad.id }} · 协议：{{ ad.protocols?.join('、') || '—' }}
                    </NText>
                  </div>
                </NSpace>
              </NCard>

              <NCard size="small" title="旧模型配置迁移">
                <NSpace vertical :size="8">
                  <NText depth="3" style="font-size: 12px">
                    供应商 {{ settingsStore.migrationReport?.inventory?.providers ?? 0 }} · 模型
                    {{ settingsStore.migrationReport?.inventory?.models ?? 0 }} · 已绑定角色
                    {{ settingsStore.migrationReport?.inventory?.bindings ?? 0 }}
                  </NText>
                  <NSpace>
                    <NButton size="small" @click="handleDryRunMigration">演练迁移</NButton>
                    <NButton
                      size="small"
                      :type="migrationArmed ? 'warning' : 'default'"
                      @click="handleApplyMigration"
                    >
                      {{ migrationArmed ? '再次点击确认执行迁移' : '执行迁移（二次确认）' }}
                    </NButton>
                  </NSpace>
                </NSpace>
              </NCard>

              <NCard size="small" title="豆包 CLI 桥接">
                <NDescriptions :column="1" size="small" label-placement="left" bordered>
                  <NDescriptionsItem label="状态">
                    {{ pool?.doubaoCli?.connected ? '已连接' : '未连接' }}
                  </NDescriptionsItem>
                  <NDescriptionsItem label="CLI 版本">
                    {{ pool?.doubaoCli?.cli?.version ?? '未知' }}
                  </NDescriptionsItem>
                  <NDescriptionsItem label="最近同步">
                    {{
                      pool?.doubaoCli?.catalogSync?.lastSuccessAt
                        ? fmtDate(pool.doubaoCli.catalogSync.lastSuccessAt)
                        : '从未同步'
                    }}
                  </NDescriptionsItem>
                  <NDescriptionsItem label="执行协议">
                    固定可执行文件 + argv 数组，经宿主桥接调用 -p，不使用 API Key
                  </NDescriptionsItem>
                </NDescriptions>
              </NCard>

              <NCard size="small" title="状态读模型权威（State Read Model）">
                <NSpace v-if="settingsStore.stateMeta" vertical :size="8">
                  <NText depth="3" style="font-size: 12px">
                    Schema {{ settingsStore.stateMeta.schemaVersion }} · 已启用：
                    {{ settingsStore.stateMeta.enabled ? '是' : '否（legacy 模式）' }}
                    {{ settingsStore.stateMeta.testPipeline ? ' · 测试流水线模式' : '' }}
                  </NText>
                  <NDescriptions :column="1" size="small" label-placement="left" bordered>
                    <NDescriptionsItem
                      v-for="[k, v] in Object.entries(settingsStore.stateMeta.authority ?? {}).slice(0, 10)"
                      :key="k"
                      :label="k"
                    >
                      {{ typeof v === 'string' ? v : JSON.stringify(v) }}
                    </NDescriptionsItem>
                  </NDescriptions>
                </NSpace>
                <NText v-else depth="3">状态读模型接口不可用。</NText>
              </NCard>

              <NCard size="small" title="Git 索引导出与工作区状态">
                <NSpace vertical :size="10">
                  <NSpace align="center" justify="space-between">
                    <NText depth="3" style="font-size: 12px">
                      把模型目录与素材索引导出为仓库文件（studio/project-models.json、studio-model-catalog.json 等）。
                    </NText>
                    <NButton size="small" @click="handleExportGit">导出索引到 studio/</NButton>
                  </NSpace>
                  <pre v-if="settingsStore.gitStatus?.status">{{ settingsStore.gitStatus.status }}</pre>
                  <NText v-else depth="3" style="font-size: 12px">Git 索引路径当前无未提交变更。</NText>
                </NSpace>
              </NCard>
            </NSpace>
          </NSpin>
        </NTabPane>
      </NTabs>
    </NSpin>
  </div>
</template>

<style scoped>
.settings-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.pool-filters {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.section-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}

.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}

.grid-3 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
}

.cap-matrix {
  display: grid;
  grid-template-columns: minmax(120px, 1fr) minmax(80px, auto) minmax(110px, auto);
  gap: 4px 12px;
  font-size: 12px;
  align-items: center;
}

.usage-list,
.health-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.usage-row {
  display: grid;
  grid-template-columns: 100px 1fr 160px 120px;
  gap: 10px;
  align-items: center;
  padding: 8px 10px;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  background: var(--raised);
  font-size: 12.5px;
}

.health-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  background: var(--raised);
}
</style>
