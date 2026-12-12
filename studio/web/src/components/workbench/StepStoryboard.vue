<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { NAlert, NButton, NCard, NEmpty, NSpace, NText } from 'naive-ui';
import {
  fetchAudioJob,
  fetchPlan,
  fetchPreviewManifest,
  type AudioJobSummary,
  type PlanVersion,
  type PreviewManifest,
} from '../../api/client';
import { useWorkbenchStore, type NormalizedShot } from '../../stores/workbench';
import StagePlayer from './StagePlayer.vue';
import MultiTrackTimeline from './MultiTrackTimeline.vue';
import ShotInspector from './ShotInspector.vue';
import AudioVoicePanel from './AudioVoicePanel.vue';

const emit = defineEmits<{
  (e: 'go-step', step: 1 | 2 | 3): void;
  (e: 'plan-updated', plan: PlanVersion): void;
  (e: 'production-started', jobId: string): void;
}>();

const workbenchStore = useWorkbenchStore();

const playheadSeconds = ref(0);
const audioSummary = ref<AudioJobSummary | null>(null);
const previewManifest = ref<PreviewManifest | null>(null);
const manifestError = ref<string | null>(null);

let previewPollTimer: number | null = null;
let previewPollInFlight = false;
let loadedManifestKey = '';

const currentPlan = computed(() => workbenchStore.currentPlan);
const normalized = computed(() => workbenchStore.normalizedPlan);
const shots = computed(() => workbenchStore.shots);
const selectedShot = computed(() => workbenchStore.selectedShot);
const previewInfo = computed(() => currentPlan.value?.preview ?? null);

const planJobs = computed(() => {
  if (!currentPlan.value) return [];
  return workbenchStore.jobs.filter(
    (j) => j.input?.planVersionId === currentPlan.value?.id,
  );
});

const finalJob = computed(
  () => planJobs.value.find((j) => j.stages?.compose?.status === 'succeeded') ?? null,
);

const audioJob = computed(() => finalJob.value ?? planJobs.value[0] ?? null);

watch(
  () => audioJob.value?.id,
  async (jid) => {
    audioSummary.value = null;
    if (!jid) return;
    try {
      audioSummary.value = await fetchAudioJob(jid);
    } catch {
      // Optional audio summary
    }
  },
  { immediate: true },
);

async function refreshPlanPreviewSilent() {
  const planId = currentPlan.value?.id;
  if (!planId || previewPollInFlight) return;
  previewPollInFlight = true;
  try {
    const fresh = await fetchPlan(planId);
    if (fresh.id !== currentPlan.value?.id) return;
    const prev = currentPlan.value?.preview;
    const next = fresh.preview;
    const changed =
      prev?.status !== next?.status ||
      prev?.job_id !== next?.job_id ||
      prev?.frames !== next?.frames ||
      prev?.error !== next?.error ||
      prev?.updatedAt !== next?.updatedAt ||
      currentPlan.value?.status !== fresh.status;
    if (changed) {
      workbenchStore.applyPlanInPlace(fresh);
    }
  } catch {
    // Silent background preview poll
  } finally {
    previewPollInFlight = false;
  }
}

function stopPreviewPoll() {
  if (previewPollTimer !== null) {
    window.clearInterval(previewPollTimer);
    previewPollTimer = null;
  }
}

function startPreviewPoll() {
  if (previewPollTimer !== null) return;
  previewPollTimer = window.setInterval(() => {
    void refreshPlanPreviewSilent();
  }, 2000);
}

watch(
  () => [currentPlan.value?.id, previewInfo.value?.status],
  ([planId, status]) => {
    if (planId && (status === 'queued' || status === 'rendering')) {
      startPreviewPoll();
    } else {
      stopPreviewPoll();
    }
  },
  { immediate: true },
);

watch(
  () => [previewInfo.value?.status, previewInfo.value?.job_id, previewInfo.value?.updatedAt],
  async ([status, jobId, updatedAt]) => {
    manifestError.value = null;
    if (!jobId) {
      previewManifest.value = null;
      loadedManifestKey = '';
      return;
    }
    if (status !== 'ready') {
      if (status === 'queued' || status === 'rendering') {
        previewManifest.value = null;
        loadedManifestKey = '';
      }
      return;
    }
    const key = `${jobId}:${updatedAt ?? ''}`;
    if (loadedManifestKey === key && previewManifest.value) return;
    try {
      const manifest = await fetchPreviewManifest(jobId);
      if (previewInfo.value?.job_id !== jobId) return;
      previewManifest.value = manifest;
      loadedManifestKey = key;
      const frameCount = Number(manifest?.frames ?? previewInfo.value?.frames ?? 0);
      if (frameCount > 0 && typeof Image !== 'undefined') {
        const img = new Image();
        img.src = `/api/preview/${encodeURIComponent(jobId)}/frame/0`;
      }
    } catch (err: unknown) {
      manifestError.value = err instanceof Error ? err.message : String(err);
    }
  },
  { immediate: true },
);

async function handlePreviewTriggered() {
  await refreshPlanPreviewSilent();
  void workbenchStore.pollSilent();
}

onUnmounted(() => {
  stopPreviewPoll();
});

function handleSelectShot(shot: NormalizedShot) {
  workbenchStore.selectShot(shot.id);
  playheadSeconds.value = shot.startSeconds;
}

function handleSeek(seconds: number) {
  playheadSeconds.value = seconds;
  const hit = shots.value.find(
    (s) => seconds >= s.startSeconds && seconds < s.endSeconds,
  );
  if (hit && hit.id !== workbenchStore.selectedShotId) {
    workbenchStore.selectShot(hit.id);
  }
}

function handleAudioPlanUpdated(plan: PlanVersion) {
  workbenchStore.applyPlanInPlace(plan);
  emit('plan-updated', plan);
}
</script>

<template>
  <div v-if="currentPlan" class="sb-layout">
    <!-- Left / Center: Stage Player + Multi-Track Timeline -->
    <div class="sb-main">
      <StagePlayer
        :plan="currentPlan"
        :final-job="finalJob"
        :fps="normalized.fps"
        :total-frames="normalized.totalFrames"
        v-model:playhead-seconds="playheadSeconds"
        @preview-triggered="handlePreviewTriggered"
      />

      <NAlert
        v-if="previewInfo?.status === 'failed' && !previewInfo.error"
        type="warning"
        :bordered="false"
        style="padding: 6px 10px"
      >
        Godot 预演失败，请检查宿主渲染器状态后重试。
      </NAlert>
      <NAlert
        v-else-if="manifestError"
        type="warning"
        :bordered="false"
        style="padding: 6px 10px"
      >
        预演清单加载失败：{{ manifestError }}
      </NAlert>
      <div
        v-else-if="previewInfo?.status === 'ready' && previewManifest"
        class="sb-preview-meta mono"
      >
        <span>Godot 实机预演就绪：{{ previewManifest.frames ?? previewInfo.frames ?? 0 }} 帧</span>
        <span>{{ previewManifest.fps ?? normalized.fps }} fps</span>
        <span v-if="previewManifest.root">SHA {{ String(previewManifest.root).slice(0, 12) }}</span>
      </div>

      <MultiTrackTimeline
        :plan="currentPlan"
        :shots="shots"
        :selected-shot-id="selectedShot?.id ?? null"
        :fps="normalized.fps"
        :total-frames="normalized.totalFrames"
        :playhead-seconds="playheadSeconds"
        :audio-summary="audioSummary"
        @select-shot="handleSelectShot"
        @seek="handleSeek"
      />

      <AudioVoicePanel
        :plan="currentPlan"
        @plan-updated="handleAudioPlanUpdated"
      />
    </div>

    <!-- Right: Shot Inspector & Plan Gate -->
    <div class="sb-side">
      <ShotInspector
        :plan="currentPlan"
        :shot="selectedShot"
        :fps="normalized.fps"
        @plan-updated="(p) => emit('plan-updated', p)"
        @production-started="(jid) => emit('production-started', jid)"
        @go-review="emit('go-step', 3)"
      />
    </div>
  </div>

  <NCard v-else size="small">
    <NEmpty description="当前项目还没有分镜方案">
      <template #extra>
        <NSpace vertical align="center" :size="8">
          <NText depth="3">请先在 Step ① 编写或贴入故事，点击「一键 AI 规划」自动生成分镜。</NText>
          <NButton type="primary" @click="emit('go-step', 1)">返回 Step ① 编写故事与剧本</NButton>
        </NSpace>
      </template>
    </NEmpty>
  </NCard>
</template>

<style scoped>
.sb-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(320px, 1fr);
  gap: 14px;
  align-items: start;
}

@media (max-width: 1080px) {
  .sb-layout {
    grid-template-columns: 1fr;
  }
}

.sb-main,
.sb-side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.sb-preview-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--text-2);
  padding: 2px 4px;
}
</style>
