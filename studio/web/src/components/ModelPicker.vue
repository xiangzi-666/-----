<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  NPopover,
  NInput,
  NTag,
  NSelect,
  NScrollbar,
  NText,
  NSpace,
} from 'naive-ui';
import type { ModelPoolEntry } from '../api/client';

export interface ModelPickerValue {
  modelId: string | null;
  reasoningEffort: string | null;
}

const props = withDefaults(
  defineProps<{
    models: ModelPoolEntry[];
    modelValue: ModelPickerValue;
    allowGlobal?: boolean;
    globalLabel?: string;
    disabled?: boolean;
  }>(),
  {
    allowGlobal: false,
    globalLabel: '',
    disabled: false,
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: ModelPickerValue): void;
  (e: 'change', value: ModelPickerValue): void;
}>();

const EFFORT_LABELS: Record<string, string> = {
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最大',
};

const showPop = ref(false);
const keyword = ref('');

function effortLabel(level: string) {
  return EFFORT_LABELS[level] ?? level;
}

function getEffortInfo(model: ModelPoolEntry | null) {
  if (!model) return { supported: false, levels: [] as string[], defaultLevel: null as string | null };
  if (model.efforts && typeof model.efforts === 'object') return model.efforts;
  const doubao = model.doubao ?? null;
  const declared = Array.isArray(model.paramSupport?.efforts)
    ? model.paramSupport.efforts
    : Array.isArray(doubao?.efforts)
      ? doubao.efforts
      : [];
  const supported = model.paramSupport?.reasoningEffort === true || declared.length > 0;
  const levels = declared.length ? [...declared] : supported ? ['low', 'medium', 'high'] : [];
  return {
    supported,
    levels,
    defaultLevel: model.paramSupport?.defaultEffort ?? doubao?.defaultEffort ?? levels[0] ?? null,
  };
}

function capabilityHints(model: ModelPoolEntry): string[] {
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

function isSelectable(model: ModelPoolEntry) {
  return model.available !== false && model.enabled !== false && model.providerEnabled !== false;
}

function availabilityText(model: ModelPoolEntry) {
  if (model.available === false) return '目录已下架';
  if (model.enabled === false) return '已停用';
  if (model.providerEnabled === false) return '供应商已停用';
  if (model.pool?.probe?.state === 'fresh') return '能力已实测';
  return '能力待验证';
}

function availabilityType(model: ModelPoolEntry): 'success' | 'warning' | 'error' {
  if (!isSelectable(model)) return 'error';
  return model.pool?.probe?.state === 'fresh' ? 'success' : 'warning';
}

const selectedModel = computed(
  () => props.models.find((m) => m.id === props.modelValue.modelId) ?? null,
);

const currentTitle = computed(() => {
  if (props.modelValue.modelId) {
    const m = selectedModel.value;
    return m?.displayName ?? m?.providerModelName ?? props.modelValue.modelId;
  }
  if (props.allowGlobal) {
    return `跟随全局默认${props.globalLabel ? `（${props.globalLabel}）` : ''}`;
  }
  return '未绑定模型';
});

const effortInfo = computed(() =>
  props.modelValue.modelId
    ? getEffortInfo(selectedModel.value)
    : { supported: false, levels: [] as string[], defaultLevel: null as string | null },
);

const effortOptions = computed(() =>
  effortInfo.value.levels.map((level) => ({
    label: effortLabel(level),
    value: level,
  })),
);

const resolvedEffort = computed(() => {
  if (!props.modelValue.modelId || !effortInfo.value.supported) return null;
  const levels = effortInfo.value.levels;
  if (props.modelValue.reasoningEffort && levels.includes(props.modelValue.reasoningEffort)) {
    return props.modelValue.reasoningEffort;
  }
  return effortInfo.value.defaultLevel && levels.includes(effortInfo.value.defaultLevel)
    ? effortInfo.value.defaultLevel
    : (levels[0] ?? null);
});

const groupedModels = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  const map = new Map<string, ModelPoolEntry[]>();
  for (const model of props.models) {
    const providerName = model.providerName ?? model.provider?.name ?? '未命名供应商';
    const haystack =
      `${model.displayName ?? ''} ${model.providerModelName ?? ''} ${providerName} ${model.doubao?.cliModelId ?? ''}`.toLowerCase();
    if (kw && !haystack.includes(kw)) continue;
    const arr = map.get(providerName) ?? [];
    arr.push(model);
    map.set(providerName, arr);
  }
  return Array.from(map.entries());
});

function emitValue(next: ModelPickerValue) {
  emit('update:modelValue', next);
  emit('change', next);
}

function chooseModel(modelId: string | null) {
  if (!modelId) {
    showPop.value = false;
    emitValue({ modelId: null, reasoningEffort: null });
    return;
  }
  const model = props.models.find((m) => m.id === modelId) ?? null;
  if (model && !isSelectable(model)) return;
  const info = getEffortInfo(model);
  const nextEffort = info.supported
    ? (props.modelValue.reasoningEffort && info.levels.includes(props.modelValue.reasoningEffort)
        ? props.modelValue.reasoningEffort
        : info.defaultLevel && info.levels.includes(info.defaultLevel)
          ? info.defaultLevel
          : info.levels[0] ?? null)
    : null;
  showPop.value = false;
  emitValue({ modelId, reasoningEffort: nextEffort });
}

function onEffortUpdate(val: string | null) {
  emitValue({
    modelId: props.modelValue.modelId,
    reasoningEffort: props.modelValue.modelId ? val : null,
  });
}
</script>

<template>
  <div class="mp-wrap">
    <NPopover
      v-model:show="showPop"
      trigger="click"
      placement="bottom-start"
      :disabled="disabled"
      :width="380"
      raw
      @update:show="(v: boolean) => { if (v) keyword = ''; }"
    >
      <template #trigger>
        <button type="button" class="mp-trigger" :disabled="disabled">
          <div class="mp-trigger-main">
            <span class="mp-current">{{ currentTitle }}</span>
            <span class="mp-sub">
              <template v-if="selectedModel">
                <span>{{ selectedModel.providerName ?? selectedModel.provider?.name ?? '供应商未知' }}</span>
                <span>·</span>
                <NTag size="tiny" :type="availabilityType(selectedModel)" :bordered="false">
                  {{ availabilityText(selectedModel) }}
                </NTag>
              </template>
              <template v-else>
                {{ allowGlobal ? '角色默认模型 · 本次任务可临时覆盖' : '尚未选择模型' }}
              </template>
            </span>
          </div>
          <span class="mp-caret">▾</span>
        </button>
      </template>

      <div class="mp-popover">
        <div class="mp-search-box">
          <NInput
            v-model:value="keyword"
            size="small"
            clearable
            placeholder="搜索模型 / 供应商"
          />
        </div>
        <NScrollbar style="max-height: 300px">
          <div class="mp-list">
            <button
              v-if="allowGlobal"
              type="button"
              class="mp-option"
              :class="{ selected: !modelValue.modelId }"
              @click="chooseModel(null)"
            >
              <div class="mp-option-top">
                <span class="mp-option-name">跟随全局默认</span>
                <NText depth="3" style="font-size: 11px">{{ globalLabel || '使用角色配置' }}</NText>
              </div>
            </button>

            <template v-for="[providerName, items] in groupedModels" :key="providerName">
              <div class="mp-group">{{ providerName }}</div>
              <button
                v-for="item in items"
                :key="item.id"
                type="button"
                class="mp-option"
                :class="{
                  selected: item.id === modelValue.modelId,
                  disabled: !isSelectable(item),
                }"
                :disabled="!isSelectable(item)"
                @click="chooseModel(item.id)"
              >
                <div class="mp-option-top">
                  <span class="mp-option-name">{{ item.displayName ?? item.providerModelName }}</span>
                  <NTag size="tiny" :type="availabilityType(item)" :bordered="false">
                    {{ availabilityText(item) }}
                  </NTag>
                </div>
                <NSpace :size="4" style="margin-top: 3px">
                  <NTag
                    v-for="hint in capabilityHints(item)"
                    :key="hint"
                    size="tiny"
                    type="info"
                    :bordered="false"
                  >
                    {{ hint }}
                  </NTag>
                </NSpace>
              </button>
            </template>

            <div v-if="!groupedModels.length && !allowGlobal" class="mp-empty">
              没有匹配的模型
            </div>
          </div>
        </NScrollbar>
      </div>
    </NPopover>

    <div class="mp-effort">
      <NText depth="3" style="font-size: 11.5px; white-space: nowrap">推理强度</NText>
      <NSelect
        v-if="modelValue.modelId && effortInfo.supported"
        size="small"
        style="width: 140px"
        :value="resolvedEffort"
        :options="effortOptions"
        :disabled="disabled"
        @update:value="onEffortUpdate"
      />
      <NText v-else depth="3" style="font-size: 11.5px">
        {{
          !modelValue.modelId
            ? allowGlobal
              ? '使用角色默认推理强度'
              : '选择模型后显示档位'
            : '该模型不提供推理强度'
        }}
      </NText>
    </div>
  </div>
</template>

<style scoped>
.mp-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.mp-trigger {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  text-align: left;
  padding: 8px 10px;
  background: var(--raised);
  border: 1px solid var(--line);
  border-radius: 6px;
  color: var(--text);
  cursor: pointer;
}

.mp-trigger:hover:not(:disabled) {
  border-color: rgba(226, 169, 78, 0.55);
}

.mp-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.mp-trigger-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.mp-current {
  font-size: 13px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mp-sub {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-3);
}

.mp-caret {
  color: var(--text-3);
  flex-shrink: 0;
}

.mp-popover {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 8px;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55);
  overflow: hidden;
}

.mp-search-box {
  padding: 8px;
  border-bottom: 1px solid var(--line-soft);
}

.mp-list {
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mp-group {
  padding: 6px 8px 2px;
  font-size: 11px;
  color: var(--text-3);
}

.mp-option {
  width: 100%;
  text-align: left;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  cursor: pointer;
}

.mp-option:hover:not(:disabled) {
  background: var(--raised);
}

.mp-option.selected {
  background: var(--accent-dim);
  border-color: rgba(226, 169, 78, 0.4);
}

.mp-option.disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.mp-option-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mp-option-name {
  font-size: 12.5px;
  font-weight: 550;
}

.mp-empty {
  padding: 16px;
  text-align: center;
  color: var(--text-3);
  font-size: 12px;
}

.mp-effort {
  display: flex;
  align-items: center;
  gap: 10px;
}
</style>
