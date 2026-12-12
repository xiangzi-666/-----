<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  createKnowledgeExperiment,
  decideKnowledgeExperiment,
  optimizeKnowledge,
  type JobRecord,
  type KnowledgeExperimentItem,
  type KnowledgeRuleItem,
  type OptimizationSuggestionPayload,
} from '../../api/client';

const props = defineProps<{
  experiments: KnowledgeExperimentItem[];
  rules: KnowledgeRuleItem[];
  recentJobs: JobRecord[];
  optimizerReady: boolean;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'adopt-hypothesis', payload: { hypothesis: OptimizationSuggestionPayload['hypotheses'][number]; genre?: string }): void;
}>();

const message = useMessage();

const stageValueOptions = [
  { label: '编剧 (script)', value: 'script' },
  { label: '导演 (director)', value: 'director' },
  { label: '美术视觉 (visual)', value: 'visual' },
  { label: '声音配音 (audio)', value: 'audio' },
  { label: '评审质检 (review)', value: 'review' },
];

const optForm = reactive({
  jobId: null as string | null,
  planId: '',
  stage: 'director',
  genre: '',
  feedback: '',
});
const optimizing = ref(false);
const optResult = ref<OptimizationSuggestionPayload | null>(null);

const jobOptions = computed(() =>
  props.recentJobs.map((j) => ({
    label: `${j.id.slice(0, 8)} · ${j.status} · ${j.input?.brief?.slice(0, 24) || '无简介'}`,
    value: j.id,
  })),
);

async function runOptimizer() {
  optimizing.value = true;
  try {
    optResult.value = await optimizeKnowledge({
      jobId: optForm.jobId || undefined,
      planId: optForm.planId.trim() || undefined,
      stage: optForm.stage,
      genre: optForm.genre,
      feedback: optForm.feedback,
    });
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    optimizing.value = false;
  }
}

const expModal = ref(false);
const savingExp = ref(false);
const expForm = reactive({
  title: '',
  hypothesis: '',
  ruleId: null as string | null,
  baselinePlanId: '',
  candidatePlanId: '',
  baselineJobId: null as string | null,
  candidateJobId: null as string | null,
  beforeFindings: null as number | null,
  afterFindings: null as number | null,
  beforeAesthetic: null as number | null,
  afterAesthetic: null as number | null,
});

const ruleSelectOptions = computed(() =>
  props.rules.map((r) => ({
    label: `[${r.status}] ${r.title}`,
    value: r.id,
  })),
);

async function submitExperiment() {
  savingExp.value = true;
  try {
    const metricsBefore: Record<string, unknown> = {};
    const metricsAfter: Record<string, unknown> = {};
    if (expForm.beforeFindings !== null) metricsBefore.findingCount = expForm.beforeFindings;
    if (expForm.afterFindings !== null) metricsAfter.findingCount = expForm.afterFindings;
    if (expForm.beforeAesthetic !== null) metricsBefore.aestheticWeighted = expForm.beforeAesthetic;
    if (expForm.afterAesthetic !== null) metricsAfter.aestheticWeighted = expForm.afterAesthetic;

    await createKnowledgeExperiment({
      title: expForm.title,
      hypothesis: expForm.hypothesis,
      ruleId: expForm.ruleId || null,
      baselinePlanId: expForm.baselinePlanId.trim() || null,
      candidatePlanId: expForm.candidatePlanId.trim() || null,
      baselineJobId: expForm.baselineJobId || null,
      candidateJobId: expForm.candidateJobId || null,
      metricsBefore: Object.keys(metricsBefore).length ? metricsBefore : undefined,
      metricsAfter: Object.keys(metricsAfter).length ? metricsAfter : undefined,
    });
    expModal.value = false;
    expForm.title = '';
    expForm.hypothesis = '';
    expForm.ruleId = null;
    expForm.baselinePlanId = '';
    expForm.candidatePlanId = '';
    expForm.baselineJobId = null;
    expForm.candidateJobId = null;
    expForm.beforeFindings = null;
    expForm.afterFindings = null;
    expForm.beforeAesthetic = null;
    expForm.afterAesthetic = null;
    message.success('对照实验已记录并计算差异');
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingExp.value = false;
  }
}

async function handleDecideExperiment(exp: KnowledgeExperimentItem, decision: 'approve_rule' | 'rollback_rule') {
  try {
    await decideKnowledgeExperiment(exp.id, {
      decision,
      reason: decision === 'approve_rule' ? '对照实验效果提升，批准规则生效' : '对照实验出现回退或未改善，执行回滚',
    });
    message.success(decision === 'approve_rule' ? '实验已裁决：规则已激活' : '实验已裁决：规则已回滚');
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

function verdictTagType(verdict: string): 'default' | 'success' | 'warning' | 'error' | 'info' {
  if (verdict === 'improved') return 'success';
  if (verdict === 'regressed') return 'error';
  if (verdict === 'neutral') return 'info';
  return 'warning';
}

function formatTime(iso?: string | null) {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}
</script>

<template>
  <div class="two-col-layout">
    <div class="col-main">
      <div class="toolbar-row">
        <NButton type="primary" size="small" @click="expModal = true">+ 新建 A/B 对照实验</NButton>
        <NText depth="3" style="font-size: 12px">
          对比基线与候选方案/任务的真实校验发现与评审分数，未改善或回退时一键回滚关联规则。
        </NText>
      </div>

      <NEmpty v-if="!experiments.length" description="暂无 A/B 对照实验记录" style="margin: 36px 0" />

      <div v-else class="card-stack">
        <NCard v-for="exp in experiments" :key="exp.id" size="small" :title="exp.title">
          <template #header-extra>
            <NSpace :size="6">
              <NTag size="tiny" :bordered="false" :type="verdictTagType(exp.verdict)">
                判定：{{ exp.verdict }}
              </NTag>
              <NTag size="tiny" :bordered="false">
                {{ exp.status === 'decided' ? `已裁决 (${exp.decision})` : '待裁决' }}
              </NTag>
              <NButton
                v-if="exp.status !== 'decided'"
                size="tiny"
                type="success"
                secondary
                @click="handleDecideExperiment(exp, 'approve_rule')"
              >
                批准规则
              </NButton>
              <NButton
                v-if="exp.status !== 'decided'"
                size="tiny"
                type="error"
                secondary
                @click="handleDecideExperiment(exp, 'rollback_rule')"
              >
                回滚规则
              </NButton>
            </NSpace>
          </template>

          <div v-if="exp.hypothesis" style="margin-bottom: 8px">
            <b>假设：</b>{{ exp.hypothesis }}
          </div>
          <div class="exp-metrics">
            <span>校验发现变化：<b>{{ exp.delta?.findingCountDelta ?? '—' }}</b></span>
            <span>错误数变化：<b>{{ exp.delta?.errorCountDelta ?? '—' }}</b></span>
            <span>审美加权变化：<b>{{ exp.delta?.aestheticWeightedDelta ?? '—' }}</b></span>
            <span>技术通过变化：<b>{{ exp.delta?.technicalPassDelta ?? '—' }}</b></span>
          </div>
          <div v-if="exp.decisionReason" class="muted" style="margin-top: 6px; font-size: 12px">
            裁决说明：{{ exp.decisionReason }}（{{ formatTime(exp.decidedAt) }}）
          </div>
        </NCard>
      </div>
    </div>

    <div class="col-side">
      <NCard size="small" title="Optimizer 改进假设生成">
        <NForm label-placement="top" size="small">
          <NFormItem label="关联任务（可选）">
            <NSelect
              v-model:value="optForm.jobId"
              :options="jobOptions"
              clearable
              filterable
              placeholder="选择有审片/批注的任务"
            />
          </NFormItem>
          <NFormItem label="关联方案 ID（可选）">
            <NInput v-model:value="optForm.planId" placeholder="plan_versions UUID" />
          </NFormItem>
          <NFormItem label="目标阶段">
            <NSelect v-model:value="optForm.stage" :options="stageValueOptions" />
          </NFormItem>
          <NFormItem label="人工反馈 / 优化目标">
            <NInput
              v-model:value="optForm.feedback"
              type="textarea"
              :rows="3"
              placeholder="例：开场镜头切换太快，需要留出角色反应停顿…"
            />
          </NFormItem>
          <NButton type="primary" block :loading="optimizing" @click="runOptimizer">
            {{ optimizerReady ? '调用 optimizer 模型分析' : '生成启发式改进假设' }}
          </NButton>
        </NForm>

        <div v-if="optResult" style="margin-top: 12px">
          <NAlert :type="optResult.modelEvaluated ? 'success' : 'info'" style="margin-bottom: 10px">
            <template #header>
              {{ optResult.modelEvaluated ? '模型推理建议' : '确定性启发建议（未调用模型）' }}
            </template>
            {{ optResult.summary }}
          </NAlert>
          <div class="card-stack">
            <NCard v-for="(h, idx) in optResult.hypotheses" :key="idx" size="small" :title="h.title">
              <template #header-extra>
                <NButton
                  size="tiny"
                  type="primary"
                  secondary
                  @click="emit('adopt-hypothesis', { hypothesis: h, genre: optForm.genre })"
                >
                  转为草稿规则
                </NButton>
              </template>
              <div style="font-size: 12px; margin-bottom: 4px"><b>假设：</b>{{ h.hypothesis }}</div>
              <div style="font-size: 12px"><b>建议规则：</b>{{ h.proposedRule }}</div>
            </NCard>
          </div>
        </div>
      </NCard>
    </div>

    <NModal v-model:show="expModal" preset="card" title="新建 A/B 对照实验" style="width: 600px; max-width: 95vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="实验名称" required>
          <NInput v-model:value="expForm.title" placeholder="例如：验证反应停顿规则对叙事评分的影响" />
        </NFormItem>
        <NFormItem label="待验证规则（可选）">
          <NSelect v-model:value="expForm.ruleId" :options="ruleSelectOptions" clearable placeholder="关联规则后可直接批准或回滚" />
        </NFormItem>
        <NFormItem label="改进假设">
          <NInput v-model:value="expForm.hypothesis" type="textarea" :rows="2" placeholder="启用该规则后，校验告警减少且审片评分提升" />
        </NFormItem>
        <div class="modal-two-col">
          <NFormItem label="基线方案 ID（可选）">
            <NInput v-model:value="expForm.baselinePlanId" placeholder="plan_versions UUID" />
          </NFormItem>
          <NFormItem label="候选方案 ID（可选）">
            <NInput v-model:value="expForm.candidatePlanId" placeholder="plan_versions UUID" />
          </NFormItem>
        </div>
        <div class="modal-two-col">
          <NFormItem label="基线校验发现数（可选覆盖）">
            <NInputNumber v-model:value="expForm.beforeFindings" :min="0" style="width: 100%" />
          </NFormItem>
          <NFormItem label="候选校验发现数（可选覆盖）">
            <NInputNumber v-model:value="expForm.afterFindings" :min="0" style="width: 100%" />
          </NFormItem>
        </div>
        <div class="modal-two-col">
          <NFormItem label="基线审美加权分（可选）">
            <NInputNumber v-model:value="expForm.beforeAesthetic" :min="0" :max="5" :step="0.1" style="width: 100%" />
          </NFormItem>
          <NFormItem label="候选审美加权分（可选）">
            <NInputNumber v-model:value="expForm.afterAesthetic" :min="0" :max="5" :step="0.1" style="width: 100%" />
          </NFormItem>
        </div>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="expModal = false">取消</NButton>
          <NButton type="primary" :loading="savingExp" @click="submitExperiment">保存并计算对照差异</NButton>
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.toolbar-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.card-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.two-col-layout {
  display: grid;
  grid-template-columns: 1fr 380px;
  gap: 14px;
  align-items: start;
}

@media (max-width: 980px) {
  .two-col-layout {
    grid-template-columns: 1fr;
  }
}

.exp-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  font-size: 12.5px;
  color: var(--text-2);
}

.modal-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
</style>
