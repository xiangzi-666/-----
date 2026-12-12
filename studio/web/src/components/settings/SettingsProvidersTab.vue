<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import {
  NButton,
  NCard,
  NCheckbox,
  NCollapse,
  NCollapseItem,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NPopconfirm,
  NSelect,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  createProvider,
  deleteProvider,
  syncProviderModels,
  testProvider,
  updateProvider,
  type ModelPoolEntry,
  type ProviderEntry,
} from '../../api/client';

const props = defineProps<{
  providers: ProviderEntry[];
  models: ModelPoolEntry[];
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
}>();

const message = useMessage();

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

const activeProviders = computed(() => props.providers.filter((p) => !p.archived));

function fmtDate(value?: string) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function protocolLabel(value: string) {
  return PROVIDER_PROTOCOLS.find((p) => p.value === value)?.label ?? value;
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
    emit('refresh');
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleToggleProvider(p: ProviderEntry) {
  try {
    await updateProvider(p.id, { enabled: !p.enabled });
    message.success(p.enabled ? '供应商已停用：绑定保留，执行会明确报错' : '供应商已启用');
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleArchiveProvider(p: ProviderEntry) {
  try {
    await deleteProvider(p.id);
    message.success('供应商已归档；历史任务与台账保留');
    emit('refresh');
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
    emit('refresh');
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    creatingProvider.value = false;
  }
}
</script>

<template>
  <NSpace vertical :size="12">
    <NCard v-for="p in activeProviders" :key="p.id" size="small">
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
                  :label="p.protocol === 'doubao-cli' ? '认证方式' : 'API Key（留空保留）'"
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
</template>

<style scoped>
.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}
</style>
