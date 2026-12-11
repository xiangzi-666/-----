<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NButton, NCard, NEmpty, NSpace, NText } from 'naive-ui';
import { fetchAudioJob, type AudioJobSummary, type PlanVersion } from '../../api/client';
import { useWorkbenchStore, type NormalizedShot } from '../../stores/workbench';
import StagePlayer from './StagePlayer.vue';
import MultiTrackTimeline from './MultiTrackTimeline.vue';
import ShotInspector from './ShotInspector.vue';

const emit = defineEmits<{
  (e: 'go-step', step: 1 | 2 | 3): void;
  (e: 'plan-updated', plan: PlanVersion): void;
  (e: 'production-started', jobId: string): void;
}>();

const workbenchStore = useWorkbenchStore();

const playheadSeconds = ref(0);
const audioSummary = ref<AudioJobSummary | null>(null);

const currentPlan = computed(() => workbenchStore.currentPlan);
const normalized = computed(() => workbenchStore.normalizedPlan);
const shots = computed(() => workbenchStore.shots);
const selectedShot = computed(() => workbenchStore.selectedShot);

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
        @preview-triggered="workbenchStore.pollSilent()"
      />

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
</style>
