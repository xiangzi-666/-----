<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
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
  NInput,
  NInputNumber,
  NPopconfirm,
  NSelect,
  NSpace,
  NSpin,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  addReviewAnnotation,
  exportReviewFinal,
  fetchReviewDesk,
  resolveReviewAnnotation,
  submitReviewDecision,
  type ReviewDeskData,
  type ReviewShot,
} from '../../api/client';
import ShotReworkPanel from './ShotReworkPanel.vue';
import VersionCompareModal from './VersionCompareModal.vue';

const props = defineProps<{
  jobId: string;
  initialShotId?: string | null;
}>();

const emit = defineEmits<{
  (e: 'desk-loaded', desk: ReviewDeskData): void;
  (e: 'job-created', jobId: string): void;
  (e: 'plan-changed', planId: string): void;
}>();

const message = useMessage();

const loading = ref(false);
const error = ref<string | null>(null);
const desk = ref<ReviewDeskData | null>(null);
const selectedShotId = ref<string | null>(props.initialShotId ?? null);

const videoEl = ref<HTMLVideoElement | null>(null);
const currentTime = ref(0);
const videoDuration = ref(0);

const annotationForm = reactive({
  timeSeconds: 0,
  shotId: '' as string,
  category: 'visual',
  severity: 'major',
  text: '',
  timeTouched: false,
});
const annotating = ref(false);

const decisionNotes = ref('');
const acknowledgeBlockers = ref(false);
const localOffline = ref(false);
const deciding = ref(false);
const exporting = ref(false);

const compareModalOpen = ref(false);
const comparePlanId = ref<string | null>(null);

let pollTimer: number | null = null;

async function loadDesk(silent = false) {
  if (!props.jobId) return;
  if (!silent) loading.value = true;
  error.value = null;
  try {
    const fresh = await fetchReviewDesk(props.jobId);
    if (silent && desk.value) {
      const prevSig = JSON.stringify([
        desk.value.job.status,
        desk.value.artifact?.sha256,
        desk.value.technical.status,
        desk.value.artistic.status,
        desk.value.artistic.weighted,
        desk.value.human.status,
        desk.value.human.authority,
        desk.value.human.bound,
        desk.value.release.exportAllowed,
        desk.value.annotations.length,
        desk.value.exports.length,
      ]);
      const nextSig = JSON.stringify([
        fresh.job.status,
        fresh.artifact?.sha256,
        fresh.technical.status,
        fresh.artistic.status,
        fresh.artistic.weighted,
        fresh.human.status,
        fresh.human.authority,
        fresh.human.bound,
        fresh.release.exportAllowed,
        fresh.annotations.length,
        fresh.exports.length,
      ]);
      if (prevSig === nextSig) return;
    }
    desk.value = fresh;
    if (!selectedShotId.value || !fresh.shots.some((s) => s.id === selectedShotId.value)) {
      selectedShotId.value = fresh.shots[0]?.id ?? null;
    }
    if (!annotationForm.shotId && selectedShotId.value) {
      annotationForm.shotId = selectedShotId.value;
    }
    emit('desk-loaded', fresh);
  } catch (err: unknown) {
    if (!silent) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (!silent) loading.value = false;
  }
}

watch(
  () => props.jobId,
  () => {
    currentTime.value = 0;
    videoDuration.value = 0;
    annotationForm.timeTouched = false;
    void loadDesk(false);
  },
  { immediate: true },
);

watch(
  () => props.initialShotId,
  (val) => {
    if (val) selectedShotId.value = val;
  },
);

onMounted(() => {
  pollTimer = window.setInterval(() => {
    if (desk.value && ['queued', 'running'].includes(desk.value.job.status)) {
      void loadDesk(true);
    }
  }, 4000);
});

onUnmounted(() => {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
});

const totalFrames = computed(() => desk.value?.shots?.at(-1)?.endFrame ?? 0);

const activePlayheadShot = computed(() => {
  const t = currentTime.value;
  return (desk.value?.shots ?? []).find((s) => t >= s.timeStart && t < s.timeEnd) ?? null;
});

const selectedShot = computed<ReviewShot | null>(
  () => (desk.value?.shots ?? []).find((s) => s.id === selectedShotId.value) ?? null,
);

function fmtTime(sec: number) {
  if (!Number.isFinite(sec)) return '00:00.00';
  const v = Math.max(0, sec);
  const m = Math.floor(v / 60);
  return `${String(m).padStart(2, '0')}:${(v % 60).toFixed(2).padStart(5, '0')}`;
}

function pct(val: number, total: number) {
  if (!total || total <= 0) return '0%';
  return `${Math.max(0, Math.min(100, (val / total) * 100))}%`;
}

function seekTo(seconds: number) {
  const el = videoEl.value;
  if (!el) return;
  el.currentTime = Math.max(0, seconds);
  currentTime.value = el.currentTime;
}

function selectAndSeekShot(shot: ReviewShot) {
  selectedShotId.value = shot.id;
  annotationForm.shotId = shot.id;
  seekTo(shot.timeStart);
}

function onVideoTimeUpdate() {
  const el = videoEl.value;
  if (!el) return;
  currentTime.value = el.currentTime || 0;
  if (Number.isFinite(el.duration) && el.duration > 0) {
    videoDuration.value = el.duration;
  }
  if (!annotationForm.timeTouched) {
    annotationForm.timeSeconds = Number(currentTime.value.toFixed(2));
  }
}

function onScrubInput(e: Event) {
  const val = Number((e.target as HTMLInputElement).value);
  if (videoEl.value && videoDuration.value > 0) {
    seekTo((val / 1000) * videoDuration.value);
  }
}

function markAnnotateHere() {
  annotationForm.timeSeconds = Number(currentTime.value.toFixed(2));
  annotationForm.timeTouched = true;
  if (activePlayheadShot.value) {
    annotationForm.shotId = activePlayheadShot.value.id;
  }
}

async function handleAddAnnotation() {
  if (!desk.value) return;
  const text = annotationForm.text.trim();
  if (!text) {
    message.warning('请输入批注内容');
    return;
  }
  annotating.value = true;
  try {
    const res = await addReviewAnnotation(desk.value.job.id, {
      timeSeconds: Number(annotationForm.timeSeconds) || 0,
      text,
      category: annotationForm.category,
      severity: annotationForm.severity,
      shotId: annotationForm.shotId || undefined,
      author: 'human.reviewer',
    });
    desk.value = res.desk;
    annotationForm.text = '';
    annotationForm.timeTouched = false;
    message.success('时间点批注已记录');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    annotating.value = false;
  }
}

async function handleResolveAnnotation(annotationId: string) {
  if (!desk.value) return;
  try {
    const res = await resolveReviewAnnotation(desk.value.job.id, annotationId, {
      resolved: true,
      author: 'human.reviewer',
    });
    desk.value = res.desk;
    message.success('批注已标记解决');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleDecision(decision: 'approved' | 'rejected') {
  if (!desk.value) return;
  const notes = decisionNotes.value.trim();
  if (decision === 'rejected' && !notes) {
    message.warning('驳回必须填写审片意见');
    return;
  }
  deciding.value = true;
  try {
    const res = await submitReviewDecision(desk.value.job.id, {
      decision,
      notes,
      author: 'human.reviewer',
      acknowledgeBlockers: acknowledgeBlockers.value,
      localOffline: localOffline.value,
    });
    desk.value = res.desk;
    if (decision === 'approved') {
      if (res.desk?.human?.authority === 'studio.reviewDesk.local') {
        message.success(
          localOffline.value
            ? '本地离线终审已通过（studio.reviewDesk.local），可正式导出'
            : 'Ops W5 不可用，已自动完成本地离线终审（studio.reviewDesk.local）',
        );
      } else {
        message.success('人工终审已通过（Ops W5）');
      }
    } else {
      message.success('已记录人工驳回意见');
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    deciding.value = false;
  }
}

async function handleExport(mode: 'approved' | 'draft') {
  if (!desk.value) return;
  exporting.value = true;
  try {
    const res = await exportReviewFinal(desk.value.job.id, {
      mode,
      author: 'human.reviewer',
      includeScript: true,
      includePlan: true,
    });
    desk.value = res.desk;
    const url = res.export?.download ?? res.downloadUrl;
    message.success(mode === 'approved' ? '正式成片已导出，可点击下方链接下载' : '预览草稿已导出');
    if (url) {
      window.open(url, '_blank', 'noopener');
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    exporting.value = false;
  }
}

function techTagType(status?: string): 'success' | 'error' | 'warning' {
  if (status === 'pass') return 'success';
  if (status === 'fail') return 'error';
  return 'warning';
}

function artTagType(status?: string): 'success' | 'error' | 'warning' | 'default' {
  if (status === 'pass') return 'success';
  if (status === 'fail') return 'error';
  if (status === 'blocked') return 'default';
  return 'warning';
}

function humanTagType(status?: string): 'success' | 'error' | 'warning' {
  if (status === 'approved') return 'success';
  if (status === 'rejected') return 'error';
  return 'warning';
}

function severityType(severity?: string): 'error' | 'warning' | 'info' | 'default' {
  if (severity === 'blocker') return 'error';
  if (severity === 'major') return 'warning';
  if (severity === 'minor') return 'info';
  return 'default';
}

function openCompare(planId: string) {
  comparePlanId.value = planId;
  compareModalOpen.value = true;
}

const DIMENSION_LABELS: Record<string, string> = {
  visual_narrative: '视觉叙事',
  plot_logic: '剧情逻辑',
  character_performance: '角色表演',
  action_plausibility: '动作合理性',
  cinematography: '镜头语言',
  visual_continuity: '画面连贯性',
  rhythm_emotion: '节奏与情绪',
  dubbing_sync: '配音与画面配合',
  ai_originality: 'AI 味与原创性',
};

const semanticScores = computed(() => {
  const scores = desk.value?.artistic?.scores;
  if (!scores || typeof scores !== 'object') return [];
  const details = desk.value?.artistic?.scoreDetails ?? {};
  return Object.entries(scores).map(([dim, raw]) => {
    const score = typeof raw === 'number' ? raw : Number((raw as { score?: number })?.score ?? 0);
    const detail = details[dim]
      ?? (typeof raw === 'object' && raw !== null ? (raw as { comment?: string; anchor?: string }) : {});
    return {
      key: dim,
      label: DIMENSION_LABELS[dim] ?? dim,
      score,
      comment: detail?.comment ?? '',
      anchor: detail?.anchor ?? '',
    };
  });
});

const semanticIssues = computed(() =>
  Array.isArray(desk.value?.artistic?.issues) ? desk.value.artistic.issues : [],
);

function humanAuthorityBadge(authority?: string, bound?: boolean): {
  label: string;
  type: 'success' | 'info' | 'warning' | 'default';
} {
  if (authority === 'ops.w5.confirm' && bound) {
    return { label: 'Ops W5 (ops.w5.confirm)', type: 'info' };
  }
  if (authority === 'studio.reviewDesk.local' && bound) {
    return { label: '本地工作台离线终审 (studio.reviewDesk.local)', type: 'success' };
  }
  if (authority === 'ops.w5.unbound' || authority === 'studio.reviewDesk.unbound') {
    return { label: `未绑定 (${authority})`, type: 'warning' };
  }
  return { label: authority && authority !== 'none' ? authority : '待确认', type: 'default' };
}
</script>

<template>
  <div class="rd-root">
    <NSpin :show="loading">
      <NAlert v-if="error" type="error" :bordered="false" style="margin-bottom: 12px">
        {{ error }}
      </NAlert>

      <template v-else-if="desk">
        <!-- Header Bar -->
        <div class="rd-head-card">
          <div class="rd-head-left">
            <div class="rd-title-row">
              <strong class="rd-title">
                {{ desk.plan?.title ?? desk.refs.projectName ?? '审片台' }}
              </strong>
              <NTag size="small" :bordered="false">
                {{ desk.refs.versionLabel ?? '无版本' }}
              </NTag>
              <NTag size="small" :bordered="false">批次 {{ desk.job.batch }}</NTag>
            </div>
            <div class="rd-meta-row">
              <span>项目：{{ desk.refs.projectName ?? '未归属' }}</span>
              <span>任务状态：{{ desk.job.businessStatus ?? desk.job.status }}</span>
              <span v-if="desk.artifact">
                成片 SHA：<code class="mono">{{ desk.artifact.sha256.slice(0, 14) }}</code>
              </span>
            </div>
          </div>

          <NSpace :size="6" wrap>
            <NTag size="small" :type="techTagType(desk.technical.status)" :bordered="false">
              技术：{{ desk.technical.label }}
            </NTag>
            <NTag size="small" :type="artTagType(desk.artistic.status)" :bordered="false">
              艺术：{{ desk.artistic.label }}
            </NTag>
            <NTag size="small" :type="humanTagType(desk.human.status)" :bordered="false">
              人工：{{
                desk.human.status === 'approved'
                  ? '已通过'
                  : desk.human.status === 'rejected'
                    ? '已驳回'
                    : '待终审'
              }}
            </NTag>
            <NTag size="small" :type="desk.release.eligible ? 'success' : 'warning'" :bordered="false">
              {{ desk.release.eligible ? '可正式导出' : '未达导出门禁' }}
            </NTag>
          </NSpace>
        </div>

        <div class="rd-layout">
          <!-- Left: Video Player + Shot Timeline + Annotations + Rework -->
          <div class="rd-col-main">
            <NCard title="成片播放与镜头时间轴" size="small">
              <template v-if="desk.artifact">
                <div class="rd-stage">
                  <video
                    ref="videoEl"
                    class="rd-video"
                    controls
                    preload="metadata"
                    :src="desk.artifact.url"
                    @timeupdate="onVideoTimeUpdate"
                    @loadedmetadata="onVideoTimeUpdate"
                  />
                </div>

                <div class="rd-scrub-row">
                  <span class="mono rd-timecode">
                    {{ fmtTime(currentTime) }} / {{ fmtTime(videoDuration) }}
                    <template v-if="totalFrames">
                      · 帧 {{ Math.floor(currentTime * 30) }}/{{ totalFrames }}
                    </template>
                  </span>
                  <input
                    class="rd-range"
                    type="range"
                    min="0"
                    max="1000"
                    :value="videoDuration > 0 ? Math.round((currentTime / videoDuration) * 1000) : 0"
                    @input="onScrubInput"
                  />
                  <NButton size="tiny" type="primary" secondary @click="markAnnotateHere">
                    定位当前时间批注
                  </NButton>
                </div>

                <!-- Shot Segments & Annotation Markers -->
                <div v-if="desk.shots.length" class="rd-tl-wrap">
                  <div class="rd-tl-shots">
                    <button
                      v-for="shot in desk.shots"
                      :key="shot.id"
                      type="button"
                      class="rd-tl-seg"
                      :class="{
                        active: activePlayheadShot?.id === shot.id || selectedShotId === shot.id,
                        target: shot.reworkRole === 'target',
                      }"
                      :style="{ width: pct(shot.durationFrames, totalFrames) }"
                      :title="`${shot.id} (${fmtTime(shot.timeStart)}–${fmtTime(shot.timeEnd)})`"
                      @click="selectAndSeekShot(shot)"
                    >
                      <span>{{ shot.id }}</span>
                    </button>
                  </div>
                  <div class="rd-tl-marks">
                    <button
                      v-for="ann in desk.annotations"
                      :key="ann.id"
                      type="button"
                      class="rd-tl-dot"
                      :class="[ann.severity, { stale: ann.stale, resolved: ann.resolved }]"
                      :style="{ left: pct(ann.frame, totalFrames) }"
                      :title="`${fmtTime(ann.timeSeconds)} · ${ann.text}`"
                      @click="seekTo(ann.timeSeconds)"
                    />
                  </div>
                </div>

                <!-- Clickable Shot Chips -->
                <div class="rd-shot-chips">
                  <button
                    v-for="shot in desk.shots"
                    :key="shot.id"
                    type="button"
                    class="rd-chip"
                    :class="{ selected: selectedShotId === shot.id }"
                    @click="selectAndSeekShot(shot)"
                  >
                    <span>{{ shot.id }} · {{ (shot.durationFrames / 30).toFixed(1) }}s</span>
                    <NTag v-if="shot.blockerCount" size="tiny" type="error" :bordered="false">
                      {{ shot.blockerCount }} 阻断
                    </NTag>
                    <NTag v-if="shot.reworkRole === 'target'" size="tiny" type="warning" :bordered="false">
                      返工目标
                    </NTag>
                  </button>
                </div>

                <div v-if="selectedShot" class="rd-shot-summary">
                  <NText strong style="font-size: 12px">{{ selectedShot.id }} 镜头详情：</NText>
                  <NText depth="2" style="font-size: 12px">
                    {{ selectedShot.description || selectedShot.intent || '—' }}
                  </NText>
                  <NText depth="3" class="mono" style="font-size: 11px; margin-left: 8px">
                    [{{ selectedShot.startFrame }}–{{ selectedShot.endFrame }}帧]
                  </NText>
                </div>
              </template>

              <NAlert v-else type="warning" :bordered="false">
                该任务尚未生成真实成片文件（final.mp4），无法进行时间轴审片与导出。
              </NAlert>
            </NCard>

            <!-- Timecode Annotations -->
            <NCard title="时间点批注" size="small">
              <template #header-extra>
                <NText depth="3" style="font-size: 12px">共 {{ desk.annotations.length }} 条</NText>
              </template>

              <NSpace vertical :size="10">
                <div class="rd-ann-form">
                  <NInputNumber
                    v-model:value="annotationForm.timeSeconds"
                    size="small"
                    :min="0"
                    :step="0.5"
                    :precision="2"
                    placeholder="秒数"
                    style="width: 105px"
                    @update:value="() => { annotationForm.timeTouched = true; }"
                  />
                  <NSelect
                    v-model:value="annotationForm.shotId"
                    size="small"
                    clearable
                    placeholder="关联镜头"
                    style="width: 120px"
                    :options="desk.shots.map((s) => ({ label: s.id, value: s.id }))"
                  />
                  <NSelect
                    v-model:value="annotationForm.category"
                    size="small"
                    style="width: 105px"
                    :options="[
                      { label: '画面', value: 'visual' },
                      { label: '节奏', value: 'pace' },
                      { label: '配音', value: 'audio' },
                      { label: '字幕', value: 'subtitle' },
                      { label: '剧情', value: 'story' },
                      { label: '技术', value: 'technical' },
                      { label: '其他', value: 'other' },
                    ]"
                  />
                  <NSelect
                    v-model:value="annotationForm.severity"
                    size="small"
                    style="width: 105px"
                    :options="[
                      { label: '阻断 blocker', value: 'blocker' },
                      { label: '主要 major', value: 'major' },
                      { label: '次要 minor', value: 'minor' },
                      { label: '提示 info', value: 'info' },
                    ]"
                  />
                  <NInput
                    v-model:value="annotationForm.text"
                    size="small"
                    placeholder="输入批注内容（定位问题帧后提交）"
                    style="flex: 1; min-width: 180px"
                    @keyup.enter="handleAddAnnotation"
                  />
                  <NButton
                    size="small"
                    type="primary"
                    :loading="annotating"
                    :disabled="!desk.artifact"
                    @click="handleAddAnnotation"
                  >
                    添加批注
                  </NButton>
                </div>

                <div v-if="desk.annotations.length" class="rd-ann-list">
                  <div
                    v-for="item in desk.annotations"
                    :key="item.id"
                    class="rd-ann-item"
                    :class="{ stale: item.stale, resolved: item.resolved }"
                  >
                    <div class="rd-ann-top">
                      <NSpace :size="6" align="center">
                        <NTag size="tiny" :type="severityType(item.severity)" :bordered="false">
                          {{ item.severity }}
                        </NTag>
                        <NTag size="tiny" :bordered="false">{{ item.category }}</NTag>
                        <NButton size="tiny" text type="primary" @click="seekTo(item.timeSeconds)">
                          {{ fmtTime(item.timeSeconds) }}
                        </NButton>
                        <NText v-if="item.shotId" depth="3" style="font-size: 11.5px">
                          {{ item.shotId }}
                        </NText>
                      </NSpace>

                      <NSpace :size="6" align="center">
                        <NTag v-if="item.stale" size="tiny" type="warning" :bordered="false">
                          旧批次
                        </NTag>
                        <NTag v-else-if="item.resolved" size="tiny" type="success" :bordered="false">
                          已解决
                        </NTag>
                        <NButton
                          v-else
                          size="tiny"
                          secondary
                          @click="handleResolveAnnotation(item.id)"
                        >
                          标记已解决
                        </NButton>
                      </NSpace>
                    </div>
                    <div class="rd-ann-text">{{ item.text }}</div>
                  </div>
                </div>
                <NEmpty v-else size="small" description="暂无时间点批注" />
              </NSpace>
            </NCard>

            <!-- Shot Rework Panel -->
            <ShotReworkPanel
              :desk="desk"
              :selected-shot-id="selectedShotId"
              @rework-created="(nextDesk) => { desk = nextDesk; }"
              @plan-approved="(pid) => { emit('plan-changed', pid); void loadDesk(false); }"
              @production-started="(jid, nextDesk) => { desk = nextDesk; emit('job-created', jid); }"
              @open-compare="openCompare"
            />
          </div>

          <!-- Right: 3-Axis Quality Gate Cards + Decision + Export + Versions -->
          <div class="rd-col-side">
            <!-- Axis 1: Technical -->
            <NCard size="small" title="1. 技术评审（L1 确定性门禁）">
              <template #header-extra>
                <NTag size="small" :type="techTagType(desk.technical.status)" :bordered="false">
                  {{ desk.technical.label }}
                </NTag>
              </template>
              <NSpace vertical :size="8">
                <NDescriptions :column="1" size="small" label-placement="left">
                  <NDescriptionsItem label="权威来源">{{ desk.technical.authority }}</NDescriptionsItem>
                  <NDescriptionsItem label="多模态状态">
                    {{ desk.technical.semantic?.label ?? '未执行' }}
                  </NDescriptionsItem>
                </NDescriptions>
                <div
                  v-for="(note, idx) in desk.technical.notes ?? []"
                  :key="idx"
                  class="rd-note-line"
                >
                  {{ note }}
                </div>
                <NCollapse v-if="(desk.technical.checks ?? []).length || (desk.technical.issues ?? []).length">
                  <NCollapseItem title="查看详细检查项与问题" name="tech-detail">
                    <div
                      v-for="(chk, idx) in desk.technical.checks ?? []"
                      :key="`c-${idx}`"
                      class="rd-check-row"
                    >
                      <span>{{ chk.id }}</span>
                      <NTag size="tiny" :type="techTagType(chk.status)" :bordered="false">
                        {{ chk.status }}
                      </NTag>
                    </div>
                  </NCollapseItem>
                </NCollapse>
              </NSpace>
            </NCard>

            <!-- Axis 2: Artistic -->
            <NCard size="small" title="2. 艺术评审（L2/L3 多模态语义）">
              <template #header-extra>
                <NSpace :size="6" align="center">
                  <NTag
                    v-if="desk.artistic.weighted != null"
                    size="small"
                    :type="desk.artistic.weighted >= 3.5 ? 'success' : 'warning'"
                    :bordered="false"
                  >
                    加权 {{ Number(desk.artistic.weighted).toFixed(2) }} / 5
                  </NTag>
                  <NTag size="small" :type="artTagType(desk.artistic.status)" :bordered="false">
                    {{ desk.artistic.label }}
                  </NTag>
                </NSpace>
              </template>
              <NSpace vertical :size="8">
                <NText depth="2" style="font-size: 12px">
                  {{ desk.artistic.summary || desk.artistic.semantic?.label || '暂无评审摘要' }}
                </NText>
                <NAlert
                  v-if="desk.artistic.status === 'blocked'"
                  type="warning"
                  :bordered="false"
                  style="padding: 6px 10px"
                >
                  多模态艺术评审未执行（需在设置中绑定具备图片/视频理解能力的视频评审模型），界面不冒充通过。
                </NAlert>
                <div v-if="semanticScores.length" class="rd-scores-grid">
                  <div
                    v-for="item in semanticScores"
                    :key="item.key"
                    class="rd-score-pill"
                    :title="[item.anchor, item.comment].filter(Boolean).join(' · ') || item.label"
                  >
                    <span class="muted">{{ item.label }}</span>
                    <strong>{{ item.score }}</strong>
                  </div>
                </div>
                <NCollapse v-if="semanticIssues.length">
                  <NCollapseItem :title="`查看语义评审问题（${semanticIssues.length} 项）`" name="semantic-issues">
                    <div v-for="(iss, idx) in semanticIssues" :key="idx" class="rd-sem-issue">
                      <NSpace :size="6" align="center">
                        <NTag size="tiny" :type="severityType(String(iss.severity ?? 'major'))" :bordered="false">
                          {{ String(iss.severity ?? 'major') }}
                        </NTag>
                        <NText v-if="(iss.location as Record<string, unknown> | undefined)?.shot_id" depth="3" style="font-size: 11px">
                          {{ String((iss.location as Record<string, unknown>).shot_id) }}
                        </NText>
                        <NButton
                          v-if="Number.isFinite(Number((iss.location as Record<string, unknown> | undefined)?.time_start_ms))"
                          size="tiny"
                          text
                          type="primary"
                          @click="seekTo(Number((iss.location as Record<string, unknown>).time_start_ms) / 1000)"
                        >
                          {{ fmtTime(Number((iss.location as Record<string, unknown>).time_start_ms) / 1000) }}
                        </NButton>
                      </NSpace>
                      <div style="font-size: 12px; margin-top: 3px">{{ String(iss.description ?? '') }}</div>
                      <div v-if="iss.suggestion" style="font-size: 11.5px; color: var(--text-3); margin-top: 2px">
                        建议：{{ String(iss.suggestion) }}
                      </div>
                    </div>
                  </NCollapseItem>
                </NCollapse>
              </NSpace>
            </NCard>

            <!-- Axis 3: Human Final Decision -->
            <NCard size="small" title="3. 人工终审">
              <template #header-extra>
                <NTag size="small" :type="humanTagType(desk.human.status)" :bordered="false">
                  {{
                    desk.human.status === 'approved'
                      ? '人工已通过'
                      : desk.human.status === 'rejected'
                        ? '人工已驳回'
                        : '待人工终审'
                  }}
                </NTag>
              </template>
              <NSpace vertical :size="8">
                <NDescriptions :column="1" size="small" label-placement="left">
                  <NDescriptionsItem label="权威写入点">
                    <NTag
                      size="tiny"
                      :type="humanAuthorityBadge(desk.human.authority, desk.human.bound).type"
                      :bordered="false"
                    >
                      {{ humanAuthorityBadge(desk.human.authority, desk.human.bound).label }}
                    </NTag>
                  </NDescriptionsItem>
                  <NDescriptionsItem v-if="desk.human.taskId" label="Ops W5 任务">
                    <code class="mono">{{ desk.human.taskId.slice(0, 12) }}</code>
                  </NDescriptionsItem>
                  <NDescriptionsItem v-if="desk.human.artifact?.sha256" label="成片绑定">
                    <code class="mono">{{ desk.human.artifact.sha256.slice(0, 12) }}</code>
                    <NTag
                      v-if="desk.artifact?.matchesReview === true"
                      size="tiny"
                      type="success"
                      :bordered="false"
                      style="margin-left: 6px"
                    >
                      SHA 一致
                    </NTag>
                  </NDescriptionsItem>
                  <NDescriptionsItem v-if="desk.human.by" label="审核人">
                    {{ desk.human.by }}
                  </NDescriptionsItem>
                  <NDescriptionsItem v-if="desk.human.decidedAt" label="结论时间">
                    {{ new Date(desk.human.decidedAt).toLocaleString('zh-CN', { hour12: false }) }}
                  </NDescriptionsItem>
                </NDescriptions>

                <NAlert
                  v-for="(c, idx) in desk.human.conflicts ?? []"
                  :key="idx"
                  type="warning"
                  :bordered="false"
                  style="padding: 6px 10px"
                >
                  {{ String(c.message ?? c.code ?? '审核存在状态冲突') }}
                </NAlert>

                <NInput
                  v-model:value="decisionNotes"
                  type="textarea"
                  :rows="2"
                  placeholder="填写终审意见（驳回时必填）"
                />
                <NCheckbox v-model:checked="localOffline" size="small">
                  离线本地终审（不依赖 Ops W5；Ops 离线时也会自动回退本地终审）
                </NCheckbox>
                <NCheckbox v-model:checked="acknowledgeBlockers" size="small">
                  已知晓并确认未解决的阻断批注（若存在）
                </NCheckbox>

                <NSpace :size="8">
                  <NPopconfirm @positive-click="handleDecision('approved')">
                    <template #trigger>
                      <NButton
                        size="small"
                        type="primary"
                        :loading="deciding"
                        :disabled="!desk.artifact || desk.technical.status !== 'pass' || desk.artistic.status === 'fail'"
                      >
                        通过终审
                      </NButton>
                    </template>
                    确认人工通过该成片？通过后将校验成片 SHA256 并允许正式导出。
                  </NPopconfirm>

                  <NButton
                    size="small"
                    type="error"
                    secondary
                    :loading="deciding"
                    :disabled="!desk.artifact"
                    @click="handleDecision('rejected')"
                  >
                    驳回返工
                  </NButton>
                </NSpace>
              </NSpace>
            </NCard>

            <!-- Formal Export -->
            <NCard size="small" title="成片导出与版本谱系">
              <NSpace vertical :size="10">
                <div v-if="desk.release.blockers.length" class="rd-blockers">
                  <NText depth="3" style="font-size: 11.5px">当前导出门禁限制：</NText>
                  <ul class="rd-blocker-list">
                    <li v-for="b in desk.release.blockers" :key="b">{{ b }}</li>
                  </ul>
                </div>

                <NSpace :size="8" wrap>
                  <NButton
                    size="small"
                    type="primary"
                    :loading="exporting"
                    :disabled="!desk.release.exportAllowed"
                    @click="handleExport('approved')"
                  >
                    正式导出成片
                  </NButton>
                  <NButton
                    size="small"
                    secondary
                    :loading="exporting"
                    :disabled="!desk.artifact"
                    @click="handleExport('draft')"
                  >
                    导出预览草稿
                  </NButton>
                  <NButton
                    v-if="desk.plan?.parentId"
                    size="small"
                    quaternary
                    @click="openCompare(desk.plan.id)"
                  >
                    对比父版本
                  </NButton>
                </NSpace>

                <div v-if="desk.exports.length" class="rd-exports-list">
                  <div v-for="exp in desk.exports" :key="exp.exportId" class="rd-export-row">
                    <NSpace :size="6" align="center">
                      <NTag size="tiny" :type="exp.draft ? 'warning' : 'success'" :bordered="false">
                        {{ exp.draft ? '预览草稿' : '正式导出' }}
                      </NTag>
                      <NTag v-if="exp.stale" size="tiny" type="error" :bordered="false">旧批次</NTag>
                      <code class="mono" style="font-size: 11px">{{ exp.exportId.slice(0, 8) }}</code>
                    </NSpace>
                    <a
                      :href="exp.download || `/api/review/exports/${encodeURIComponent(exp.exportId)}/file`"
                      target="_blank"
                      rel="noopener"
                      class="rd-dl-link"
                    >
                      下载 MP4
                    </a>
                  </div>
                </div>
              </NSpace>
            </NCard>
          </div>
        </div>
      </template>

      <NEmpty v-else description="请选择待审任务" />
    </NSpin>

    <VersionCompareModal v-model:show="compareModalOpen" :plan-id="comparePlanId" />
  </div>
</template>

<style scoped>
.rd-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rd-head-card {
  background: var(--panel);
  border: 1px solid var(--line-soft);
  border-radius: 8px;
  padding: 12px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.rd-head-left {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.rd-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rd-title {
  font-size: 15px;
  font-weight: 650;
}

.rd-meta-row {
  display: flex;
  gap: 14px;
  font-size: 12px;
  color: var(--text-3);
  flex-wrap: wrap;
}

.rd-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(320px, 1fr);
  gap: 12px;
  align-items: start;
}

@media (max-width: 1100px) {
  .rd-layout {
    grid-template-columns: 1fr;
  }
}

.rd-col-main,
.rd-col-side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.rd-stage {
  background: #07090b;
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
  aspect-ratio: 16 / 9;
  display: flex;
  align-items: center;
  justify-content: center;
}

.rd-video {
  width: 100%;
  height: 100%;
  display: block;
  background: #000;
}

.rd-scrub-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
  flex-wrap: wrap;
}

.rd-timecode {
  font-size: 11.5px;
  color: var(--text-2);
  white-space: nowrap;
}

.rd-range {
  flex: 1;
  min-width: 140px;
  accent-color: var(--accent);
}

.rd-tl-wrap {
  margin-top: 10px;
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 6px;
}

.rd-tl-shots {
  display: flex;
  width: 100%;
  height: 26px;
  gap: 2px;
}

.rd-tl-seg {
  border: 1px solid var(--line);
  border-radius: 4px;
  background: #1d2229;
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 4px;
}

.rd-tl-seg.active {
  background: var(--accent-dim);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}

.rd-tl-seg.target {
  border-style: dashed;
  border-color: var(--warn);
}

.rd-tl-marks {
  position: relative;
  height: 14px;
  margin-top: 4px;
}

.rd-tl-dot {
  position: absolute;
  top: 3px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: none;
  transform: translateX(-50%);
  cursor: pointer;
  background: var(--info);
}

.rd-tl-dot.blocker {
  background: var(--danger);
}

.rd-tl-dot.major {
  background: var(--warn);
}

.rd-tl-dot.resolved {
  background: var(--ok);
}

.rd-tl-dot.stale {
  opacity: 0.35;
}

.rd-shot-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.rd-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  font-size: 12px;
  background: var(--raised);
  border: 1px solid var(--line);
  border-radius: 6px;
  color: var(--text-2);
  cursor: pointer;
}

.rd-chip.selected {
  border-color: var(--accent);
  background: var(--accent-dim);
  color: var(--text);
}

.rd-shot-summary {
  margin-top: 8px;
  padding: 8px 10px;
  background: var(--raised);
  border-radius: 6px;
  border: 1px solid var(--line-soft);
}

.rd-ann-form {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}

.rd-ann-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rd-ann-item {
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 8px 10px;
}

.rd-ann-item.stale {
  opacity: 0.55;
}

.rd-ann-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rd-ann-text {
  margin-top: 5px;
  font-size: 12.5px;
  color: var(--text);
}

.rd-note-line {
  font-size: 12px;
  color: var(--text-2);
  background: var(--raised);
  border-left: 2px solid var(--accent);
  padding: 5px 8px;
  border-radius: 4px;
}

.rd-check-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 4px 0;
  border-bottom: 1px solid var(--line-soft);
  font-size: 12px;
}

.rd-scores-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}

.rd-score-pill {
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 5px 8px;
  display: flex;
  justify-content: space-between;
  font-size: 12px;
}

.rd-sem-issue {
  padding: 6px 8px;
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  margin-bottom: 6px;
}

.rd-blocker-list {
  margin: 4px 0 0;
  padding-left: 16px;
  font-size: 12px;
  color: var(--warn);
}

.rd-exports-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rd-export-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 6px 10px;
}

.rd-dl-link {
  color: var(--accent);
  text-decoration: none;
  font-size: 12px;
  font-weight: 600;
}

.rd-dl-link:hover {
  text-decoration: underline;
}
</style>
