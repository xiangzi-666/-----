<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCollapse,
  NCollapseItem,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NSelect,
  NSpace,
  NSwitch,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  checkPlanAudio,
  editPlan,
  extendPlanForAudio,
  fetchAudioLibrary,
  fetchAudioVoices,
  fetchResources,
  previewAudio,
  savePlanAudio,
  setActiveProjectVersion,
  type AudioOverflowItem,
  type AudioVoicesCapabilities,
  type CheckPlanAudioResponse,
  type PlanVersion,
  type ResourceItem,
} from '../../api/client';
import { useWorkbenchStore } from '../../stores/workbench';

interface VoiceBindingRow {
  speaker: string;
  presetId: string;
  instruction: string;
  speed: number;
  voiceSampleId: string | null;
}

const props = defineProps<{
  plan: PlanVersion | null;
}>();

const emit = defineEmits<{
  (e: 'plan-updated', plan: PlanVersion): void;
}>();

const message = useMessage();
const workbenchStore = useWorkbenchStore();

const voiceCaps = ref<AudioVoicesCapabilities | null>(null);
const audioLibrary = ref<Array<Record<string, unknown>>>([]);
const authorizedSamples = ref<ResourceItem[]>([]);

const previewing = ref(false);
const previewAudioUrl = ref<string | null>(null);
const previewMeta = ref<{ durationSec: number; sampleRate: number; fromCache?: boolean; model?: string | null } | null>(null);
const previewError = ref<string | null>(null);

const savingAudio = ref(false);
const checkingAudio = ref(false);
const extendingAudio = ref(false);
const checkResult = ref<CheckPlanAudioResponse | null>(null);

const auditionForm = reactive({
  text: '早安，这封信请你务必亲自交到她手里。',
  voiceId: 'dialogue_young_male',
  instruction: '请用自然、诚恳的青年男声说话。',
  speed: 1.0,
  voiceSampleId: null as string | null,
});

const globalAudioForm = reactive({
  voice: '请以自然的普通话叙述。',
  voiceSample: null as string | null,
  subtitlePolicy: 'full',
});

const soundForm = reactive({
  bgm: true,
  bgmAsset: 'bgm/letter-winter' as string | null,
  bgmVolume: 0.35,
  ambience: true,
  ambienceAsset: 'ambience/platform-dusk' as string | null,
  ambienceVolume: 0.25,
  voiceVolume: 1.0,
  sfxVolume: 0.85,
  voiceFirst: true,
  sfxPress: '' as string,
  sfxSignal: '' as string,
  sfxStep: '' as string,
});

const voiceBindings = ref<VoiceBindingRow[]>([]);
const newSpeakerName = ref('');

const presetOptions = computed(() =>
  (voiceCaps.value?.presets ?? []).map((p) => ({
    label: p.label,
    value: p.id,
  })),
);

const sampleOptions = computed(() =>
  authorizedSamples.value.map((s) => ({
    label: `${s.name} (${s.id.slice(0, 8)})`,
    value: s.id,
  })),
);

const bgmOptions = computed(() =>
  audioLibrary.value
    .filter((item) => item.kind === 'bgm' || String(item.id ?? '').startsWith('bgm/') || String(item.id ?? '').startsWith('local/'))
    .map((item) => ({
      label: `${String(item.purpose ?? item.id)} (${String(item.id)})`,
      value: String(item.id),
    })),
);

const ambienceOptions = computed(() =>
  audioLibrary.value
    .filter((item) => item.kind === 'ambience' || String(item.id ?? '').startsWith('ambience/') || String(item.id ?? '').startsWith('local/'))
    .map((item) => ({
      label: `${String(item.purpose ?? item.id)} (${String(item.id)})`,
      value: String(item.id),
    })),
);

const sfxOverrideOptions = computed(() => [
  { label: '默认内置音效', value: '' },
  ...audioLibrary.value
    .filter((item) => item.kind === 'sfx' || String(item.id ?? '').startsWith('local/'))
    .map((item) => ({
      label: `${String(item.purpose ?? item.id)} (${String(item.id)})`,
      value: String(item.id),
    })),
]);

const isDirectorPlan = computed(
  () =>
    props.plan?.planFormat === 'director-plan/1' ||
    Boolean(props.plan?.binding && props.plan?.timeline),
);

const knownSpeakers = computed(() => {
  const speakers = new Set<string>();
  const charMap = (props.plan?.binding?.character_map ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(charMap)) {
    if (key.trim()) speakers.add(key.trim());
  }
  const lines = props.plan?.dialogue?.lines;
  if (Array.isArray(lines)) {
    for (const raw of lines) {
      if (raw && typeof raw === 'object') {
        const sp = String((raw as Record<string, unknown>).speaker ?? '').trim();
        if (sp) speakers.add(sp);
      }
    }
  }
  const existingMap = props.plan?.dialogue?.voiceMap;
  if (existingMap && typeof existingMap === 'object') {
    for (const key of Object.keys(existingMap)) {
      if (key.trim()) speakers.add(key.trim());
    }
  }
  return [...speakers];
});

async function loadAudioMeta() {
  try {
    const [voices, lib, resList] = await Promise.all([
      fetchAudioVoices().catch(() => null),
      fetchAudioLibrary().catch(() => ({ items: [] })),
      fetchResources('all').catch(() => [] as ResourceItem[]),
    ]);
    if (voices) voiceCaps.value = voices;
    if (Array.isArray(lib?.items)) audioLibrary.value = lib.items;
    if (Array.isArray(resList)) {
      authorizedSamples.value = resList.filter(
        (r) => r.suffix === '.wav' && r.voiceAllowed === true && !r.archived,
      );
    }
  } catch {
    // Non-blocking
  }
}

onMounted(() => {
  void loadAudioMeta();
});

function syncFromPlan(plan: PlanVersion | null) {
  checkResult.value = null;
  if (!plan) {
    voiceBindings.value = [];
    return;
  }
  const dlg = plan.dialogue ?? {};
  globalAudioForm.voice = dlg.voice ?? '请以自然的普通话叙述。';
  const rawSample = dlg.voiceSample as unknown;
  globalAudioForm.voiceSample =
    typeof rawSample === 'string'
      ? rawSample
      : rawSample && typeof rawSample === 'object'
        ? String((rawSample as Record<string, unknown>).id ?? '') || null
        : null;
  globalAudioForm.subtitlePolicy = dlg.subtitlePolicy ?? 'full';

  const voiceMap = (dlg.voiceMap ?? {}) as Record<string, Record<string, unknown>>;
  const rows: VoiceBindingRow[] = [];
  for (const speaker of knownSpeakers.value) {
    const cfg = voiceMap[speaker] ?? {};
    rows.push({
      speaker,
      presetId: String(cfg.presetId ?? ''),
      instruction: String(cfg.instruction ?? globalAudioForm.voice),
      speed: Number.isFinite(Number(cfg.speed)) ? Number(cfg.speed) : 1.0,
      voiceSampleId: cfg.voiceSampleId ? String(cfg.voiceSampleId) : null,
    });
  }
  voiceBindings.value = rows;

  const sd = (plan.soundDesign ?? {}) as Record<string, unknown>;
  soundForm.bgm = sd.bgm !== false;
  soundForm.bgmAsset = typeof sd.bgmAsset === 'string' ? sd.bgmAsset : 'bgm/letter-winter';
  soundForm.bgmVolume = Number.isFinite(Number(sd.bgmVolume)) ? Number(sd.bgmVolume) : 0.35;
  soundForm.ambience = sd.ambience !== false;
  soundForm.ambienceAsset = typeof sd.ambienceAsset === 'string' ? sd.ambienceAsset : 'ambience/platform-dusk';
  soundForm.ambienceVolume = Number.isFinite(Number(sd.ambienceVolume)) ? Number(sd.ambienceVolume) : 0.25;
  soundForm.voiceVolume = Number.isFinite(Number(sd.voiceVolume)) ? Number(sd.voiceVolume) : 1.0;
  soundForm.sfxVolume = Number.isFinite(Number(sd.sfxVolume)) ? Number(sd.sfxVolume) : 0.85;
  soundForm.voiceFirst = sd.voiceFirst !== false;
  const sfxOver = (sd.sfxOverrides ?? {}) as Record<string, string>;
  soundForm.sfxPress = sfxOver['sfx/button-press@1'] ?? '';
  soundForm.sfxSignal = sfxOver['sfx/signal-on@1'] ?? '';
  soundForm.sfxStep = sfxOver['sfx/step@1'] ?? '';
}

watch(
  () => props.plan?.id,
  () => {
    syncFromPlan(props.plan);
  },
  { immediate: true },
);

function onAuditionPresetChange(presetId: string) {
  auditionForm.voiceId = presetId;
  const preset = voiceCaps.value?.presets.find((p) => p.id === presetId);
  if (preset) {
    auditionForm.instruction = preset.instruction;
    if (preset.defaultSpeed) auditionForm.speed = preset.defaultSpeed;
  }
}

function onRowPresetChange(row: VoiceBindingRow, presetId: string) {
  row.presetId = presetId;
  const preset = voiceCaps.value?.presets.find((p) => p.id === presetId);
  if (preset) {
    row.instruction = preset.instruction;
    if (preset.defaultSpeed) row.speed = preset.defaultSpeed;
  }
}

function addSpeakerRow() {
  const name = newSpeakerName.value.trim();
  if (!name) return;
  if (voiceBindings.value.some((r) => r.speaker === name)) {
    message.warning(`角色「${name}」已在绑定列表中`);
    return;
  }
  voiceBindings.value.push({
    speaker: name,
    presetId: '',
    instruction: globalAudioForm.voice,
    speed: 1.0,
    voiceSampleId: null,
  });
  newSpeakerName.value = '';
}

function auditionRow(row: VoiceBindingRow) {
  auditionForm.voiceId = row.presetId || '';
  auditionForm.instruction = row.instruction;
  auditionForm.speed = row.speed;
  auditionForm.voiceSampleId = row.voiceSampleId;
  void handlePreviewAudio();
}

async function handlePreviewAudio() {
  const text = auditionForm.text.trim();
  if (!text) {
    message.warning('请输入试听文本');
    return;
  }
  previewing.value = true;
  previewError.value = null;
  try {
    const res = await previewAudio({
      text,
      instruction: auditionForm.instruction,
      speed: auditionForm.speed,
      ...(auditionForm.voiceId ? { voiceId: auditionForm.voiceId } : {}),
      ...(auditionForm.voiceSampleId ? { voiceSampleId: auditionForm.voiceSampleId } : {}),
      format: 'json',
    });
    previewAudioUrl.value = `data:${res.mime || 'audio/wav'};base64,${res.audioBase64}`;
    previewMeta.value = {
      durationSec: res.durationSec,
      sampleRate: res.sampleRate,
      fromCache: res.fromCache,
      model: res.model,
    };
    message.success(`试听合成成功（${res.durationSec.toFixed(2)}s · ${res.sampleRate}Hz）`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    previewError.value = msg;
    message.error(msg);
  } finally {
    previewing.value = false;
  }
}

function buildAudioPayload() {
  const voiceMap: Record<string, Record<string, unknown>> = {};
  for (const row of voiceBindings.value) {
    if (!row.speaker.trim()) continue;
    voiceMap[row.speaker.trim()] = {
      ...(row.presetId ? { presetId: row.presetId } : {}),
      instruction: row.instruction.trim() || globalAudioForm.voice,
      speed: Number(row.speed) || 1.0,
      ...(row.voiceSampleId ? { voiceSampleId: row.voiceSampleId } : {}),
    };
  }
  const sfxOverrides: Record<string, string> = {};
  if (soundForm.sfxPress) sfxOverrides['sfx/button-press@1'] = soundForm.sfxPress;
  if (soundForm.sfxSignal) sfxOverrides['sfx/signal-on@1'] = soundForm.sfxSignal;
  if (soundForm.sfxStep) sfxOverrides['sfx/step@1'] = soundForm.sfxStep;

  return {
    dialogue: {
      lines: props.plan?.dialogue?.lines ?? [],
      starts: props.plan?.dialogue?.starts ?? [],
      lineAnchors: props.plan?.dialogue?.lineAnchors ?? [],
      voice: globalAudioForm.voice.trim() || '请以自然的普通话叙述。',
      voiceMap: Object.keys(voiceMap).length ? voiceMap : null,
      voiceSample: globalAudioForm.voiceSample || null,
      subtitlePolicy: globalAudioForm.subtitlePolicy,
    },
    soundDesign: {
      bgm: soundForm.bgm,
      bgmAsset: soundForm.bgm ? soundForm.bgmAsset : null,
      bgmVolume: soundForm.bgmVolume,
      ambience: soundForm.ambience,
      ambienceAsset: soundForm.ambience ? soundForm.ambienceAsset : null,
      ambienceVolume: soundForm.ambienceVolume,
      voiceVolume: soundForm.voiceVolume,
      sfxVolume: soundForm.sfxVolume,
      voiceFirst: soundForm.voiceFirst,
      ...(Object.keys(sfxOverrides).length ? { sfxOverrides } : {}),
    },
  };
}

async function handleSaveAudioConfig() {
  if (!props.plan) return;
  savingAudio.value = true;
  try {
    const audioPayload = buildAudioPayload();
    let updated: PlanVersion;
    if (props.plan.status === 'approved' && isDirectorPlan.value) {
      updated = await editPlan(props.plan.id, audioPayload);
      if (workbenchStore.project) {
        await setActiveProjectVersion(workbenchStore.project.id, updated.id).catch(() => null);
      }
      message.success(`已生成含新音频配置的子版本 v${updated.versionNo}`);
    } else {
      updated = await savePlanAudio(props.plan.id, audioPayload);
      message.success('音色、BGM 与音效配置已保存到当前方案');
    }
    workbenchStore.applyPlanInPlace(updated);
    emit('plan-updated', updated);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingAudio.value = false;
  }
}

async function handleCheckAudio() {
  if (!props.plan) return;
  checkingAudio.value = true;
  try {
    const audioPayload = buildAudioPayload();
    const res = await checkPlanAudio(props.plan.id, {
      dialogue: audioPayload.dialogue,
    });
    checkResult.value = res;
    if (res.ok) {
      message.success(`音频预检通过：${res.lineCount} 句台词可完整放入 ${res.totalDurationSec.toFixed(2)}s 时间轴`);
    } else {
      message.warning(`检测到 ${res.overflows.length} 处台词超时，请使用下方「自动延长镜头生成子版本」`);
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    checkingAudio.value = false;
  }
}

async function handleExtendForAudio(overflows: AudioOverflowItem[]) {
  if (!props.plan) return;
  extendingAudio.value = true;
  try {
    const res = await extendPlanForAudio(props.plan.id, {
      overflows,
      setActive: true,
    });
    if (res.extended && res.plan) {
      workbenchStore.applyPlanInPlace(res.plan);
      emit('plan-updated', res.plan);
      checkResult.value = null;
      message.success(`已自动延长镜头并生成子版本 v${res.plan.versionNo}（${res.editSummary ?? ''}）`);
    } else {
      message.info(res.message ?? '无需延长镜头');
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    extendingAudio.value = false;
  }
}
</script>

<template>
  <NCard size="small" title="配音音色、试听与 BGM / 音效工作台">
    <template #header-extra>
      <NSpace :size="6" align="center">
        <NTag v-if="voiceCaps" size="tiny" type="info" :bordered="false">
          {{ voiceCaps.engine }} ({{ voiceCaps.speedRange.min }}–{{ voiceCaps.speedRange.max }}x)
        </NTag>
        <NButton
          v-if="plan"
          size="tiny"
          secondary
          :loading="checkingAudio"
          @click="handleCheckAudio"
        >
          预检配音时长
        </NButton>
        <NButton
          v-if="plan"
          size="tiny"
          type="primary"
          :loading="savingAudio"
          @click="handleSaveAudioConfig"
        >
          保存音频配置
        </NButton>
      </NSpace>
    </template>

    <NSpace vertical :size="10">
      <!-- Overflow Check Alert & 1-Click Extension -->
      <NAlert
        v-if="checkResult && !checkResult.ok"
        type="warning"
        :bordered="false"
        style="padding: 8px 12px"
      >
        <NSpace vertical :size="6">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap">
            <strong>配音时长超出镜头帧长（{{ checkResult.overflows.length }} 处）</strong>
            <NButton
              v-if="isDirectorPlan"
              size="tiny"
              type="primary"
              :loading="extendingAudio"
              @click="handleExtendForAudio(checkResult.overflows)"
            >
              自动延长镜头生成子版本
            </NButton>
          </div>
          <div
            v-for="(ov, idx) in checkResult.overflows"
            :key="idx"
            style="font-size: 12px"
          >
            第 {{ ov.line + 1 }} 句
            <NTag v-if="ov.shotId" size="tiny" :bordered="false" style="margin: 0 4px">{{ ov.shotId }}</NTag>
            ：实际 {{ ov.actualDuration }}s / 可用 {{ ov.available }}s
            <span v-if="ov.recommendedFrames">（建议镜头 ≥ {{ ov.recommendedFrames }} 帧）</span>
            <span v-if="ov.recommendations?.length"> — {{ ov.recommendations[0] }}</span>
          </div>
        </NSpace>
      </NAlert>
      <NAlert
        v-else-if="checkResult && checkResult.ok"
        type="success"
        :bordered="false"
        style="padding: 6px 10px"
      >
        音频预检通过：{{ checkResult.lineCount }} 句台词均在 {{ checkResult.totalDurationSec.toFixed(2) }}s 镜头时间轴内。
      </NAlert>

      <NCollapse :default-expanded-names="['audition']">
        <!-- 1. Voice Audition -->
        <NCollapseItem title="音色试听（CosyVoice 实时合成）" name="audition">
          <NForm label-placement="top" size="small" :show-feedback="false">
            <div class="avp-grid-2">
              <NFormItem label="音色预设">
                <NSelect
                  :value="auditionForm.voiceId"
                  :options="presetOptions"
                  placeholder="选择预设音色"
                  @update:value="onAuditionPresetChange"
                />
              </NFormItem>
              <NFormItem label="语速 (0.7–1.4x)">
                <NInputNumber
                  v-model:value="auditionForm.speed"
                  :min="0.7"
                  :max="1.4"
                  :step="0.05"
                  style="width: 100%"
                />
              </NFormItem>
            </div>

            <NFormItem label="音色/语气指令 (instruction)" style="margin-top: 8px">
              <NInput
                v-model:value="auditionForm.instruction"
                placeholder="如：请用温和、克制的成年男声..."
              />
            </NFormItem>

            <NFormItem v-if="sampleOptions.length" label="参考音色 WAV（需资产库已授权 voiceAllowed）" style="margin-top: 8px">
              <NSelect
                v-model:value="auditionForm.voiceSampleId"
                clearable
                :options="sampleOptions"
                placeholder="可选：默认内置参考音色"
              />
            </NFormItem>

            <NFormItem label="试听台词文本" style="margin-top: 8px">
              <NInput
                v-model:value="auditionForm.text"
                type="textarea"
                :rows="2"
                placeholder="输入试听台词（1–500字）"
              />
            </NFormItem>

            <NSpace align="center" :size="10" style="margin-top: 8px" wrap>
              <NButton size="small" type="primary" secondary :loading="previewing" @click="handlePreviewAudio">
                试听配音
              </NButton>
              <NText v-if="previewMeta" depth="3" class="mono" style="font-size: 11.5px">
                时长 {{ previewMeta.durationSec.toFixed(2) }}s · {{ previewMeta.sampleRate }}Hz
                {{ previewMeta.fromCache ? '· 缓存命中' : '' }}
              </NText>
            </NSpace>

            <NAlert v-if="previewError" type="error" :bordered="false" style="margin-top: 8px; padding: 6px 10px">
              {{ previewError }}
            </NAlert>

            <audio
              v-if="previewAudioUrl"
              controls
              :src="previewAudioUrl"
              class="avp-audio-player"
            />
          </NForm>
        </NCollapseItem>

        <!-- 2. Per-character voiceMap & global voiceSample -->
        <NCollapseItem title="角色音色绑定（voiceMap / 参考音频 / 字幕策略）" name="voices">
          <NSpace vertical :size="10">
            <div class="avp-grid-2">
              <NFormItem label="默认旁白指令" :show-feedback="false">
                <NInput v-model:value="globalAudioForm.voice" size="small" />
              </NFormItem>
              <NFormItem label="字幕策略 (subtitlePolicy)" :show-feedback="false">
                <NSelect
                  v-model:value="globalAudioForm.subtitlePolicy"
                  size="small"
                  :options="[
                    { label: '全量字幕 (full)', value: 'full' },
                    { label: '仅对白与同步句 (dialogue_only)', value: 'dialogue_only' },
                    { label: '仅关键句 (intent_only)', value: 'intent_only' },
                    { label: '关闭字幕 (off)', value: 'off' },
                  ]"
                />
              </NFormItem>
            </div>

            <NFormItem v-if="sampleOptions.length" label="全局授权参考音色 (voiceSample)" :show-feedback="false">
              <NSelect
                v-model:value="globalAudioForm.voiceSample"
                size="small"
                clearable
                :options="sampleOptions"
                placeholder="可选：未单独绑定的角色将回落到此参考音色"
              />
            </NFormItem>

            <div v-for="row in voiceBindings" :key="row.speaker" class="avp-speaker-card">
              <div class="avp-speaker-head">
                <strong>{{ row.speaker }}</strong>
                <NButton size="tiny" quaternary @click="auditionRow(row)">试听此角色</NButton>
              </div>
              <div class="avp-grid-3">
                <NSelect
                  size="small"
                  :value="row.presetId || null"
                  clearable
                  :options="presetOptions"
                  placeholder="快速套用预设"
                  @update:value="(v: string | null) => v && onRowPresetChange(row, v)"
                />
                <NInputNumber
                  v-model:value="row.speed"
                  size="small"
                  :min="0.7"
                  :max="1.4"
                  :step="0.05"
                  style="width: 100%"
                />
                <NSelect
                  v-model:value="row.voiceSampleId"
                  size="small"
                  clearable
                  :options="sampleOptions"
                  placeholder="可选 WAV 样本"
                />
              </div>
              <NInput
                v-model:value="row.instruction"
                size="small"
                placeholder="角色音色描述"
                style="margin-top: 6px"
              />
            </div>

            <NSpace :size="6" align="center">
              <NInput
                v-model:value="newSpeakerName"
                size="small"
                style="width: 180px"
                placeholder="添加角色名（如：林晚）"
              />
              <NButton size="small" secondary @click="addSpeakerRow">添加角色音色</NButton>
            </NSpace>
          </NSpace>
        </NCollapseItem>

        <!-- 3. BGM / Ambience / SFX Tracks & Mix -->
        <NCollapseItem title="BGM / 环境音 / 音效轨与人声优先混音" name="soundDesign">
          <NForm label-placement="top" size="small" :show-feedback="false">
            <div class="avp-grid-2">
              <NFormItem label="启用 BGM 音乐轨">
                <NSpace align="center">
                  <NSwitch v-model:value="soundForm.bgm" />
                  <NText depth="3" style="font-size: 12px">{{ soundForm.bgm ? '已开启' : '静音' }}</NText>
                </NSpace>
              </NFormItem>
              <NFormItem label="启用环境底噪轨">
                <NSpace align="center">
                  <NSwitch v-model:value="soundForm.ambience" />
                  <NText depth="3" style="font-size: 12px">{{ soundForm.ambience ? '已开启' : '静音' }}</NText>
                </NSpace>
              </NFormItem>
            </div>

            <div class="avp-grid-2" style="margin-top: 8px">
              <NFormItem label="BGM 资产">
                <NSelect
                  v-model:value="soundForm.bgmAsset"
                  :disabled="!soundForm.bgm"
                  :options="bgmOptions"
                />
              </NFormItem>
              <NFormItem label="环境音资产">
                <NSelect
                  v-model:value="soundForm.ambienceAsset"
                  :disabled="!soundForm.ambience"
                  :options="ambienceOptions"
                />
              </NFormItem>
            </div>

            <div class="avp-grid-4" style="margin-top: 8px">
              <NFormItem label="人声音量">
                <NInputNumber v-model:value="soundForm.voiceVolume" :min="0" :max="2" :step="0.05" style="width: 100%" />
              </NFormItem>
              <NFormItem label="BGM 音量">
                <NInputNumber v-model:value="soundForm.bgmVolume" :min="0" :max="1.5" :step="0.05" style="width: 100%" />
              </NFormItem>
              <NFormItem label="环境音量">
                <NInputNumber v-model:value="soundForm.ambienceVolume" :min="0" :max="1.5" :step="0.05" style="width: 100%" />
              </NFormItem>
              <NFormItem label="SFX 音量">
                <NInputNumber v-model:value="soundForm.sfxVolume" :min="0" :max="1.5" :step="0.05" style="width: 100%" />
              </NFormItem>
            </div>

            <div class="avp-grid-3" style="margin-top: 8px">
              <NFormItem label="按键音效替换">
                <NSelect v-model:value="soundForm.sfxPress" :options="sfxOverrideOptions" />
              </NFormItem>
              <NFormItem label="信号灯音效替换">
                <NSelect v-model:value="soundForm.sfxSignal" :options="sfxOverrideOptions" />
              </NFormItem>
              <NFormItem label="脚步音效替换">
                <NSelect v-model:value="soundForm.sfxStep" :options="sfxOverrideOptions" />
              </NFormItem>
            </div>

            <NFormItem label="人声优先混音（自动压低 BGM/环境音）" style="margin-top: 8px">
              <NSwitch v-model:value="soundForm.voiceFirst" />
            </NFormItem>
          </NForm>
        </NCollapseItem>
      </NCollapse>
    </NSpace>
  </NCard>
</template>

<style scoped>
.avp-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.avp-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.avp-grid-4 {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

@media (max-width: 720px) {
  .avp-grid-2,
  .avp-grid-3,
  .avp-grid-4 {
    grid-template-columns: 1fr;
  }
}

.avp-audio-player {
  width: 100%;
  margin-top: 10px;
  height: 36px;
}

.avp-speaker-card {
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 8px 10px;
}

.avp-speaker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 12.5px;
}
</style>
