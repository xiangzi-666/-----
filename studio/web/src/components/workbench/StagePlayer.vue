<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NRadioButton,
  NRadioGroup,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  fetchPreviewManifest,
  triggerPlanPreview,
  type JobRecord,
  type PlanVersion,
  type PreviewManifest,
} from '../../api/client';

const props = defineProps<{
  plan: PlanVersion | null;
  finalJob: JobRecord | null;
  fps: number;
  totalFrames: number;
  playheadSeconds: number;
}>();

const emit = defineEmits<{
  (e: 'update:playheadSeconds', value: number): void;
  (e: 'preview-triggered'): void;
}>();

const message = useMessage();

const sourceMode = ref<'final' | 'preview'>('preview');
const playing = ref(false);
const triggeringPreview = ref(false);
const previewManifest = ref<PreviewManifest | null>(null);
const videoEl = ref<HTMLVideoElement | null>(null);
const videoDuration = ref(0);

let playTimer: number | null = null;

const hasFinalVideo = computed(() => props.finalJob?.stages?.compose?.status === 'succeeded');
const previewInfo = computed(() => props.plan?.preview ?? null);
const previewJobId = computed(() => previewInfo.value?.job_id ?? null);
const previewFramesCount = computed(() =>
  Number(previewManifest.value?.frames ?? previewInfo.value?.frames ?? 0),
);
const hasPreviewFrames = computed(
  () => Boolean(previewJobId.value) && previewFramesCount.value > 0,
);

watch(
  [hasFinalVideo, hasPreviewFrames],
  ([hasFinal, hasPrev]) => {
    if (hasFinal && !hasPrev) {
      sourceMode.value = 'final';
    } else if (hasPrev && !hasFinal) {
      sourceMode.value = 'preview';
    } else if (hasFinal) {
      sourceMode.value = 'final';
    }
  },
  { immediate: true },
);

watch(
  previewJobId,
  async (jid) => {
    previewManifest.value = null;
    if (!jid) return;
    try {
      previewManifest.value = await fetchPreviewManifest(jid);
    } catch {
      // Manifest might not be ready yet
    }
  },
  { immediate: true },
);

const effectiveDuration = computed(() => {
  if (sourceMode.value === 'final' && videoDuration.value > 0) {
    return videoDuration.value;
  }
  const frames = previewFramesCount.value || props.totalFrames;
  return frames > 0 ? frames / (props.fps || 30) : 0;
});

const currentFrame = computed(() => {
  const maxFrame = Math.max(0, (previewFramesCount.value || props.totalFrames) - 1);
  const f = Math.round(props.playheadSeconds * (props.fps || 30));
  return Math.max(0, Math.min(maxFrame, f));
});

const currentPreviewFrameUrl = computed(() => {
  if (!previewJobId.value || !hasPreviewFrames.value) return null;
  return `/api/preview/${encodeURIComponent(previewJobId.value)}/frame/${currentFrame.value}`;
});

function stopPlayLoop() {
  if (playTimer !== null) {
    window.clearInterval(playTimer);
    playTimer = null;
  }
  playing.value = false;
}

function togglePlay() {
  if (sourceMode.value === 'final' && videoEl.value) {
    if (videoEl.value.paused) {
      void videoEl.value.play().catch(() => {});
      playing.value = true;
    } else {
      videoEl.value.pause();
      playing.value = false;
    }
    return;
  }

  if (playing.value) {
    stopPlayLoop();
    return;
  }

  if (!hasPreviewFrames.value || effectiveDuration.value <= 0) return;
  playing.value = true;
  const stepSec = 1 / Math.min(15, props.fps || 30);
  playTimer = window.setInterval(() => {
    const next = props.playheadSeconds + stepSec;
    if (next >= effectiveDuration.value) {
      emit('update:playheadSeconds', 0);
      stopPlayLoop();
    } else {
      emit('update:playheadSeconds', Number(next.toFixed(3)));
    }
  }, Math.round(stepSec * 1000));
}

watch(
  () => props.playheadSeconds,
  (sec) => {
    if (sourceMode.value === 'final' && videoEl.value) {
      if (Math.abs((videoEl.value.currentTime || 0) - sec) > 0.15) {
        videoEl.value.currentTime = sec;
      }
    }
  },
);

watch(sourceMode, () => {
  stopPlayLoop();
});

onUnmounted(() => {
  stopPlayLoop();
});

function onVideoTimeUpdate() {
  if (!videoEl.value) return;
  if (Number.isFinite(videoEl.value.duration) && videoEl.value.duration > 0) {
    videoDuration.value = videoEl.value.duration;
  }
  playing.value = !videoEl.value.paused;
  emit('update:playheadSeconds', Number((videoEl.value.currentTime || 0).toFixed(3)));
}

function onScrub(e: Event) {
  const val = Number((e.target as HTMLInputElement).value);
  const nextSec = Number(((val / 1000) * effectiveDuration.value).toFixed(3));
  emit('update:playheadSeconds', nextSec);
  if (sourceMode.value === 'final' && videoEl.value) {
    videoEl.value.currentTime = nextSec;
  }
}

async function handleTriggerPreview() {
  if (!props.plan) return;
  triggeringPreview.value = true;
  try {
    const res = await triggerPlanPreview(props.plan.id);
    message.success(`已触发 Godot 预演（状态：${res.status}），完成后将自动加载帧画面`);
    emit('preview-triggered');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('404') || msg.includes('页面或操作不存在')) {
      message.warning('当前后端尚未开启独立预演接口（将于 Phase 2 接入），可直接确认方案并提交生产');
    } else {
      message.error(msg);
    }
  } finally {
    triggeringPreview.value = false;
  }
}

function fmtSec(sec: number) {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
}
</script>

<template>
  <div class="sp-card">
    <div class="sp-toolbar">
      <NSpace align="center" :size="8">
        <NRadioGroup v-model:value="sourceMode" size="small">
          <NRadioButton value="preview" :disabled="!hasPreviewFrames && hasFinalVideo">
            Godot 预演帧
          </NRadioButton>
          <NRadioButton value="final" :disabled="!hasFinalVideo">
            正式成片
          </NRadioButton>
        </NRadioGroup>

        <NTag
          v-if="previewInfo?.status === 'rendering' || previewInfo?.status === 'queued'"
          size="small"
          type="info"
          :bordered="false"
        >
          Godot 预演渲染中…
        </NTag>
        <NTag
          v-else-if="previewInfo?.status === 'failed'"
          size="small"
          type="error"
          :bordered="false"
        >
          预演失败
        </NTag>
        <NTag v-else-if="hasPreviewFrames" size="small" type="success" :bordered="false">
          预演 {{ previewFramesCount }} 帧
        </NTag>
      </NSpace>

      <NSpace align="center" :size="8">
        <NButton
          v-if="plan"
          size="tiny"
          secondary
          :loading="triggeringPreview"
          @click="handleTriggerPreview"
        >
          触发 Godot 预演
        </NButton>
      </NSpace>
    </div>

    <!-- 16:9 Cinema Stage -->
    <div class="sp-stage">
      <video
        v-if="sourceMode === 'final' && hasFinalVideo && finalJob"
        ref="videoEl"
        class="sp-media"
        controls
        preload="metadata"
        :src="`/api/jobs/${encodeURIComponent(finalJob.id)}/files/final.mp4`"
        @timeupdate="onVideoTimeUpdate"
        @loadedmetadata="onVideoTimeUpdate"
        @play="playing = true"
        @pause="playing = false"
      />
      <img
        v-else-if="sourceMode === 'preview' && currentPreviewFrameUrl"
        class="sp-media pixel-thumb"
        :src="currentPreviewFrameUrl"
        alt="Godot 预演帧"
      />
      <div v-else class="sp-empty">
        <NText strong style="font-size: 14px">16:9 舞台监视器（暂无预演帧或成片）</NText>
        <NText depth="3" style="font-size: 12px; max-width: 440px; text-align: center">
          {{
            previewInfo?.status === 'rendering'
              ? '正在后台调用宿主 Godot 渲染预演帧，请稍候…'
              : previewInfo?.status === 'failed'
                ? `预演失败：${previewInfo.error ?? '请检查宿主渲染器状态'}`
                : '可点击右上角「触发 Godot 预演」生成低成本分镜帧，或在右侧确认方案后直接「开始正式生产」。'
          }}
        </NText>
      </div>
    </div>

    <!-- Transport / Scrub Bar -->
    <div class="sp-transport">
      <NButton
        size="tiny"
        type="primary"
        secondary
        :disabled="sourceMode === 'final' ? !hasFinalVideo : !hasPreviewFrames"
        @click="togglePlay"
      >
        {{ playing ? '暂停' : '播放' }}
      </NButton>

      <span class="mono sp-tc">
        {{ fmtSec(playheadSeconds) }} / {{ fmtSec(effectiveDuration) }}
      </span>

      <input
        class="sp-range"
        type="range"
        min="0"
        max="1000"
        :disabled="effectiveDuration <= 0"
        :value="effectiveDuration > 0 ? Math.round((playheadSeconds / effectiveDuration) * 1000) : 0"
        @input="onScrub"
      />

      <span class="mono sp-tc">
        帧 {{ currentFrame }} / {{ previewFramesCount || totalFrames || 0 }}
      </span>
    </div>

    <NAlert
      v-if="previewInfo?.status === 'failed' && previewInfo.error"
      type="warning"
      :bordered="false"
      style="margin-top: 8px; padding: 6px 10px"
    >
      预演报错：{{ previewInfo.error }}
    </NAlert>
  </div>
</template>

<style scoped>
.sp-card {
  background: var(--panel);
  border: 1px solid var(--line-soft);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.sp-stage {
  background: #07090b;
  border: 1px solid var(--line);
  border-radius: 8px;
  aspect-ratio: 16 / 9;
  width: 100%;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.sp-media {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  background: #000;
}

.sp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 20px;
}

.sp-transport {
  display: flex;
  align-items: center;
  gap: 10px;
}

.sp-tc {
  font-size: 11.5px;
  color: var(--text-2);
  white-space: nowrap;
}

.sp-range {
  flex: 1;
  min-width: 100px;
  accent-color: var(--accent);
}
</style>
