<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCheckbox,
  NCollapse,
  NCollapseItem,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  saveVoiceSettings,
  testVoiceSettings,
  updateAgentBinding,
  type AgentBindingEntry,
  type ModelPoolEntry,
  type VoiceSettingInfo,
} from '../../api/client';
import ModelPicker, { type ModelPickerValue } from '../ModelPicker.vue';

const props = defineProps<{
  roles: Record<string, AgentBindingEntry>;
  models: ModelPoolEntry[];
  voiceSetting: VoiceSettingInfo | null;
  verifyModel: (model: ModelPoolEntry, agentKey: string | null) => Promise<void>;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
}>();

const message = useMessage();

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

const EFFORT_LABELS: Record<string, string> = {
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最大',
};

const CAPABILITY_LABELS: Record<string, string> = {
  text: '文本生成 (text)',
  tools: '工具调用 (tools)',
  toolResult: '工具结果回填 (toolResult)',
  structuredOutput: '原生结构化输出 (structuredOutput)',
  jsonPrompt: 'JSON 遵循 (jsonPrompt)',
  imageInput: '图片输入理解 (imageInput)',
  videoInput: '视频输入理解 (videoInput)',
  streaming: '流式输出 (streaming)',
  mcpClient: 'MCP 客户端 (mcpClient)',
  mcpTools: 'MCP 工具发现 (mcpTools)',
  mcpToolCall: 'MCP 工具调用 (mcpToolCall)',
};

function effortLabel(level?: string | null) {
  if (!level) return '';
  return EFFORT_LABELS[level] ?? level;
}

function roleTagType(status?: string): 'success' | 'warning' | 'info' | 'error' {
  if (status === 'ready') return 'success';
  if (status === 'configured_not_wired' || status === 'pending_verification') return 'warning';
  if (status === 'unbound') return 'info';
  return 'error';
}

function capabilityLabel(cap: string) {
  return CAPABILITY_LABELS[cap] ?? cap;
}

function capabilityTagType(
  agentKey: string,
  cap: string,
  binding: AgentBindingEntry,
): 'info' | 'warning' | 'success' {
  if (agentKey === 'video_reviewer' && cap === 'imageInput') {
    return binding.ready ? 'success' : 'warning';
  }
  if (agentKey === 'optimizer' && (cap === 'structuredOutput' || cap === 'imageInput')) {
    return binding.ready ? 'success' : 'info';
  }
  return 'info';
}

function hintAlertType(agentKey: string, binding: AgentBindingEntry): 'info' | 'warning' {
  if (agentKey === 'video_reviewer' && !binding.ready) return 'warning';
  if (agentKey === 'optimizer' && !binding.ready) return 'warning';
  return 'info';
}

function hintAlertTitle(agentKey: string, binding: AgentBindingEntry): string | undefined {
  if (agentKey === 'video_reviewer') {
    return binding.ready
      ? '多模态评审能力要求（imageInput）'
      : '视频评审需绑定多模态模型（imageInput 必需，未就绪将阻断 L2 评审）';
  }
  if (agentKey === 'optimizer') {
    return binding.ready
      ? '优化模型能力说明（推荐 structuredOutput + imageInput）'
      : '优化模型绑定提示（未绑定时拆解回退 video_reviewer，优化退化为确定性启发模式）';
  }
  return undefined;
}

const roleEntries = computed(() => Object.entries(props.roles ?? {}));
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleVerifyRole(agentKey: string, binding: AgentBindingEntry) {
  if (!binding.modelId) {
    message.warning('先绑定并保存模型，再执行检测');
    return;
  }
  const model = props.models.find((m) => m.id === binding.modelId);
  if (!model) {
    message.warning('模型不在当前模型池中');
    return;
  }
  await props.verifyModel(model, agentKey);
}

async function handleUnbindRole(agentKey: string) {
  try {
    await updateAgentBinding(agentKey, { modelId: null });
    message.success('已解绑；历史任务快照不受影响');
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleToggleRole(agentKey: string, binding: AgentBindingEntry) {
  try {
    await updateAgentBinding(agentKey, { enabled: binding.enabled === false });
    message.success(binding.enabled === false ? '绑定已启用' : '绑定已停用');
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

const voiceForm = reactive({
  url: '',
  model: '',
  key: '',
  clear: false,
});
const savingVoice = ref(false);

watch(
  () => props.voiceSetting,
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
    emit('refresh');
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
</script>

<template>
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
            <NSpace align="center" :size="8" wrap>
              <strong style="font-size: 14.5px">{{ AGENT_LABELS[agentKey] ?? agentKey }}</strong>
              <NTag size="tiny" :type="roleTagType(binding.status)" :bordered="false">
                {{ ROLE_STATUS_TEXT[binding.status ?? ''] ?? binding.status }}
              </NTag>
              <NTag size="tiny" type="success" :bordered="false">已接通执行链路</NTag>
            </NSpace>
          </NSpace>

          <NSpace v-if="binding.recommendedCapabilities?.length" align="center" :size="6" wrap>
            <NText depth="3" style="font-size: 11.5px">能力要求/推荐：</NText>
            <NTag
              v-for="cap in binding.recommendedCapabilities"
              :key="cap"
              size="tiny"
              :type="capabilityTagType(agentKey, cap, binding)"
              :bordered="false"
            >
              {{ capabilityLabel(cap) }}
            </NTag>
          </NSpace>

          <NAlert
            v-if="binding.bindingHint"
            :type="hintAlertType(agentKey, binding)"
            size="small"
            :title="hintAlertTitle(agentKey, binding)"
          >
            {{ binding.bindingHint }}
          </NAlert>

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
          <NSpace align="center" :size="8" wrap>
            <strong style="font-size: 14px">{{ AGENT_LABELS[agentKey] ?? agentKey }}</strong>
            <NTag size="tiny" :type="roleTagType(binding.status)" :bordered="false">
              {{ ROLE_STATUS_TEXT[binding.status ?? ''] ?? binding.status }}
            </NTag>
            <NTag size="tiny" type="warning" :bordered="false">执行链路未接通</NTag>
          </NSpace>

          <NSpace v-if="binding.recommendedCapabilities?.length" align="center" :size="6" wrap>
            <NText depth="3" style="font-size: 11.5px">能力要求/推荐：</NText>
            <NTag
              v-for="cap in binding.recommendedCapabilities"
              :key="cap"
              size="tiny"
              type="info"
              :bordered="false"
            >
              {{ capabilityLabel(cap) }}
            </NTag>
          </NSpace>

          <NAlert v-if="binding.bindingHint" type="info" size="small">
            {{ binding.bindingHint }}
          </NAlert>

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
          当前地址：{{ voiceSetting?.url || '默认本地 CosyVoice（studio-tts:5000）' }} ·
          模型：{{ voiceSetting?.model || '默认' }} ·
          密钥：{{ voiceSetting?.configured ? '已保存' : '未配置（本地服务无需密钥）' }}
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
</template>

<style scoped>
.section-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}

.grid-3 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
}
</style>
