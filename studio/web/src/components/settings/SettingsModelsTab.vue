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
  NInputNumber,
  NPopconfirm,
  NSelect,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  deleteModel,
  updateModel,
  type ModelPoolEntry,
  type ProviderEntry,
} from '../../api/client';

const props = defineProps<{
  models: ModelPoolEntry[];
  providers: ProviderEntry[];
  verifyModel: (model: ModelPoolEntry, agentKey: string | null) => Promise<void>;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
}>();

const message = useMessage();

const MODEL_CATEGORIES = [
  { label: '语言', value: 'language' },
  { label: '视觉理解', value: 'vision' },
  { label: '图像生成', value: 'image' },
  { label: '语音', value: 'tts' },
  { label: '向量', value: 'embedding' },
  { label: '其他', value: 'other' },
];

const EFFORT_LABELS: Record<string, string> = {
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最大',
};

const activeProviders = computed(() => props.providers.filter((p) => !p.archived));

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
  return props.models.filter((model) => {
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

async function handleToggleModel(model: ModelPoolEntry) {
  try {
    await updateModel(model.id, { enabled: model.enabled === false });
    message.success(model.enabled === false ? '模型已启用' : '模型已停用');
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleArchiveModel(model: ModelPoolEntry) {
  try {
    await deleteModel(model.id);
    message.success('模型已归档；历史任务快照保留');
    emit('refresh');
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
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
            <NTag v-if="m.available === false" size="tiny" type="error" :bordered="false">
              目录已下架
            </NTag>
            <NTag v-else-if="m.enabled === false" size="tiny" type="warning" :bordered="false">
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
                    <NSelect v-model:value="ensureModelDraft(m).category" :options="MODEL_CATEGORIES" />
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
</template>

<style scoped>
.pool-filters {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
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
</style>
