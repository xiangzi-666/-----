<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCollapse,
  NCollapseItem,
  NEmpty,
  NPopconfirm,
  NSelect,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  cancelJob,
  extendPlanForAudio,
  fetchJobFiles,
  fetchJobState,
  retryJob,
  type AudioOverflowItem,
  type JobRecord,
  type PlanVersion,
} from '../../api/client';
import { useWorkbenchStore } from '../../stores/workbench';
import ReviewDesk from '../review/ReviewDesk.vue';
import AudioVoicePanel from './AudioVoicePanel.vue';

const emit = defineEmits<{
  (e: 'go-step', step: 1 | 2 | 3): void;
  (e: 'plan-changed', planId: string): void;
}>();

const message = useMessage();
const workbenchStore = useWorkbenchStore();

const STAGE_ORDER = ['direct', 'review', 'compile', 'render', 'voice', 'compose', 'quality'];
const STAGE_LABELS: Record<string, string> = {
  direct: '导演编排',
  review: '方案复核',
  compile: 'IR 编译',
  render: 'Godot 渲染',
  voice: 'TTS 配音',
  compose: '音画合成',
  quality: '质量评审',
};

const STATUS_TYPE: Record<string, 'default' | 'info' | 'success' | 'warning' | 'error'> = {
  queued: 'info',
  running: 'info',
  succeeded: 'success',
  skipped: 'default',
  failed: 'error',
  cancelled: 'warning',
  interrupted: 'warning',
  pending: 'default',
};

const actionBusy = ref(false);
const extendingOverflow = ref(false);
const extendedChildPlan = ref<PlanVersion | null>(null);
const jobStateView = ref<Record<string, unknown> | null>(null);
const jobFiles = ref<string[]>([]);
let detailPollTimer: number | null = null;

const jobs = computed(() => workbenchStore.jobs);

const selectedJob = computed<JobRecord | null>(() => {
  if (!jobs.value.length) return null;
  if (workbenchStore.activeJobId) {
    return jobs.value.find((j) => j.id === workbenchStore.activeJobId) ?? jobs.value[0];
  }
  return jobs.value[0];
});

const jobOptions = computed(() =>
  jobs.value.map((j) => {
    const planLabel = j.input?.planVersionId
      ? (() => {
          const p = workbenchStore.project?.plans?.find((x) => x.id === j.input?.planVersionId);
          return p ? `v${p.versionNo}` : '';
        })()
      : '';
    return {
      label: `${j.id.slice(0, 8)} ${planLabel ? `· ${planLabel}` : ''} · ${j.status} (批次 ${j.batch ?? 1})`,
      value: j.id,
    };
  }),
);

async function loadJobSupplement(jid: string) {
  try {
    const [st, files] = await Promise.all([
      fetchJobState(jid).catch(() => null),
      fetchJobFiles(jid).catch(() => [] as string[]),
    ]);
    jobStateView.value = st;
    jobFiles.value = Array.isArray(files) ? files : [];
  } catch {
    // Non-blocking
  }
}

watch(
  () => selectedJob.value?.id,
  (jid) => {
    jobStateView.value = null;
    jobFiles.value = [];
    if (jid) void loadJobSupplement(jid);
  },
  { immediate: true },
);

onMounted(() => {
  detailPollTimer = window.setInterval(() => {
    if (selectedJob.value && ['queued', 'running'].includes(selectedJob.value.status)) {
      void loadJobSupplement(selectedJob.value.id);
    }
  }, 4000);
});

onUnmounted(() => {
  if (detailPollTimer !== null) {
    window.clearInterval(detailPollTimer);
    detailPollTimer = null;
  }
});

const hasFinalArtifact = computed(() => {
  const j = selectedJob.value;
  if (!j) return false;
  return (
    j.stages?.compose?.status === 'succeeded' ||
    Boolean(j.finalArtifact) ||
    Boolean(j.stages?.quality?.status)
  );
});

const voiceOverflows = computed<AudioOverflowItem[]>(() => {
  const j = selectedJob.value as (JobRecord & { errorDetail?: { overflows?: AudioOverflowItem[] } }) | null;
  const ov = j?.stages?.voice?.overflows ?? j?.errorDetail?.overflows;
  return Array.isArray(ov) ? (ov as AudioOverflowItem[]) : [];
});

const overflowTargetPlanId = computed(
  () => selectedJob.value?.input?.planVersionId ?? workbenchStore.currentPlan?.id ?? null,
);

async function handleExtendForOverflow() {
  const planId = overflowTargetPlanId.value;
  if (!planId) {
    message.error('当前任务未关联导演方案版本，请返回 Step ② 调整镜头时长');
    return;
  }
  extendingOverflow.value = true;
  try {
    const res = await extendPlanForAudio(planId, {
      overflows: voiceOverflows.value,
      jobId: selectedJob.value?.id,
      setActive: true,
    });
    if (res.extended && res.plan) {
      extendedChildPlan.value = res.plan;
      workbenchStore.applyPlanInPlace(res.plan);
      emit('plan-changed', res.plan.id);
      message.success(`已自动延长镜头生成子版本 v${res.plan.versionNo}（${res.editSummary ?? ''}）`);
    } else {
      message.info(res.message ?? '无需延长镜头');
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    extendingOverflow.value = false;
  }
}

function handleAudioPanelPlanUpdated(plan: PlanVersion) {
  workbenchStore.applyPlanInPlace(plan);
  emit('plan-changed', plan.id);
}

async function handleCancel() {
  if (!selectedJob.value) return;
  actionBusy.value = true;
  try {
    await cancelJob(selectedJob.value.id);
    message.warning('已发送取消任务指令');
    await workbenchStore.pollSilent();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    actionBusy.value = false;
  }
}

async function handleRetry() {
  if (!selectedJob.value) return;
  actionBusy.value = true;
  try {
    await retryJob(selectedJob.value.id);
    message.success('已发起重试，任务已重新入队');
    await workbenchStore.pollSilent();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    actionBusy.value = false;
  }
}

async function handleDeleteJob() {
  if (!selectedJob.value) return;
  actionBusy.value = true;
  try {
    await workbenchStore.removeJob(selectedJob.value.id);
    message.success('任务记录已删除');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    actionBusy.value = false;
  }
}

function handleJobCreated(newJobId: string) {
  if (newJobId) {
    workbenchStore.selectJob(newJobId);
  }
  void workbenchStore.pollSilent();
}

function handlePlanChanged(planId: string) {
  emit('plan-changed', planId);
}
</script>

<template>
  <div class="sp-prod-root">
    <!-- Job Monitor Bar -->
    <NCard size="small" title="③ 后台制作任务监控">
      <template #header-extra>
        <NSpace align="center" :size="8">
          <NSelect
            v-if="jobOptions.length"
            size="small"
            style="width: 290px"
            :value="selectedJob?.id ?? null"
            :options="jobOptions"
            @update:value="(v: string) => workbenchStore.selectJob(v)"
          />
          <NButton
            v-if="selectedJob && ['queued', 'running'].includes(selectedJob.status)"
            size="small"
            type="warning"
            secondary
            :loading="actionBusy"
            @click="handleCancel"
          >
            取消任务
          </NButton>
          <NButton
            v-if="selectedJob && ['failed', 'interrupted', 'cancelled'].includes(selectedJob.status)"
            size="small"
            type="primary"
            secondary
            :loading="actionBusy"
            @click="handleRetry"
          >
            断点重试
          </NButton>
          <NPopconfirm
            v-if="selectedJob && !['queued', 'running'].includes(selectedJob.status)"
            @positive-click="handleDeleteJob"
          >
            <template #trigger>
              <NButton size="small" quaternary type="error" :loading="actionBusy">
                删除任务
              </NButton>
            </template>
            确定删除任务 {{ selectedJob.id.slice(0, 8) }} 的记录？
          </NPopconfirm>
        </NSpace>
      </template>

      <template v-if="selectedJob">
        <NSpace vertical :size="10">
          <!-- Stage Pipeline Strip -->
          <div class="sp-stage-strip">
            <div
              v-for="stageKey in STAGE_ORDER"
              :key="stageKey"
              class="sp-stage-pill"
              :class="selectedJob.stages?.[stageKey]?.status ?? 'pending'"
            >
              <span class="sp-stage-name">{{ STAGE_LABELS[stageKey] ?? stageKey }}</span>
              <NTag
                size="tiny"
                :type="STATUS_TYPE[selectedJob.stages?.[stageKey]?.status ?? 'pending'] ?? 'default'"
                :bordered="false"
              >
                {{ selectedJob.stages?.[stageKey]?.status ?? 'pending' }}
              </NTag>
            </div>
          </div>

          <NAlert
            v-if="selectedJob.error"
            type="error"
            :bordered="false"
            style="padding: 8px 12px"
          >
            <strong>任务异常：</strong>{{ selectedJob.error }}
          </NAlert>

          <NAlert
            v-if="voiceOverflows.length"
            type="warning"
            :bordered="false"
            style="padding: 8px 12px"
          >
            <NSpace vertical :size="6">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap">
                <strong>检测到配音时长超出镜头帧长（{{ voiceOverflows.length }} 处）：</strong>
                <NSpace :size="6">
                  <NButton
                    v-if="overflowTargetPlanId"
                    size="tiny"
                    type="primary"
                    :loading="extendingOverflow"
                    @click="handleExtendForOverflow"
                  >
                    自动延长镜头生成子版本
                  </NButton>
                  <NButton
                    v-if="extendedChildPlan"
                    size="tiny"
                    secondary
                    @click="emit('go-step', 2)"
                  >
                    前往 Step ② 查看 v{{ extendedChildPlan.versionNo }}
                  </NButton>
                </NSpace>
              </div>
              <div v-for="(ov, i) in voiceOverflows" :key="i" style="font-size: 12px; margin-top: 2px">
                第 {{ (ov.line ?? i) + 1 }} 句
                <NTag v-if="ov.shotId" size="tiny" :bordered="false" style="margin: 0 4px">{{ ov.shotId }}</NTag>
                ：实际 {{ ov.actualDuration }}s / 可用 {{ ov.available }}s
                <span v-if="ov.recommendedFrames">（建议延长至 {{ ov.recommendedFrames }} 帧）</span>
                <span v-if="ov.recommendations?.length"> — {{ ov.recommendations[0] }}</span>
              </div>
            </NSpace>
          </NAlert>

          <NCollapse v-if="jobFiles.length || jobStateView">
            <NCollapseItem title="任务产物与日志链接" name="files">
              <NSpace :size="8" wrap>
                <a
                  v-for="fname in jobFiles"
                  :key="fname"
                  :href="`/api/jobs/${encodeURIComponent(selectedJob.id)}/files/${encodeURIComponent(fname)}`"
                  target="_blank"
                  rel="noopener"
                  class="sp-file-link"
                >
                  {{ fname }}
                </a>
              </NSpace>
            </NCollapseItem>
          </NCollapse>
        </NSpace>
      </template>

      <NEmpty v-else description="该项目还没有提交过正式生产任务">
        <template #extra>
          <NButton type="primary" size="small" @click="emit('go-step', 2)">
            前往 Step ② 确认方案并开始生产
          </NButton>
        </template>
      </NEmpty>
    </NCard>

    <!-- Audio & Voice Quick Panel -->
    <NCard v-if="workbenchStore.currentPlan" size="small">
      <NCollapse>
        <NCollapseItem title="配音试听、音色绑定与 BGM / 音效配置" name="audio-voice">
          <AudioVoicePanel
            :plan="workbenchStore.currentPlan"
            @plan-updated="handleAudioPanelPlanUpdated"
          />
        </NCollapseItem>
      </NCollapse>
    </NCard>

    <!-- Native Dark Review Desk (inline when artifact exists) -->
    <ReviewDesk
      v-if="selectedJob && hasFinalArtifact"
      :job-id="selectedJob.id"
      :initial-shot-id="workbenchStore.selectedShotId"
      @job-created="handleJobCreated"
      @plan-changed="handlePlanChanged"
    />

    <NCard v-else-if="selectedJob" size="small">
      <NText depth="2">
        {{
          ['queued', 'running'].includes(selectedJob.status)
            ? '任务正在后台执行渲染与合成（每 3 秒静默更新进度），成片生成后将在此自动展开原生深色审片台…'
            : '当前任务尚未产出最终成片，请查看上方阶段状态或点击「断点重试」。'
        }}
      </NText>
    </NCard>
  </div>
</template>

<style scoped>
.sp-prod-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sp-stage-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 8px;
}

.sp-stage-pill {
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 6px 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.sp-stage-pill.running {
  border-color: var(--info);
}

.sp-stage-pill.succeeded {
  border-color: rgba(70, 184, 132, 0.45);
}

.sp-stage-pill.failed {
  border-color: rgba(224, 92, 92, 0.55);
}

.sp-stage-name {
  font-size: 12px;
  font-weight: 550;
}

.sp-file-link {
  display: inline-block;
  padding: 3px 8px;
  border-radius: 5px;
  background: var(--raised);
  border: 1px solid var(--line);
  color: var(--accent);
  font-family: var(--mono);
  font-size: 11.5px;
  text-decoration: none;
}

.sp-file-link:hover {
  border-color: var(--accent);
}
</style>
