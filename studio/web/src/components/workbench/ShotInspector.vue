<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCollapse,
  NCollapseItem,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NSelect,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  createJob,
  editPlan,
  fetchAudioVoices,
  fetchResources,
  setActiveProjectVersion,
  updatePlan,
  validatePlan,
  type PlanFinding,
  type PlanVersion,
  type ResourceItem,
} from '../../api/client';
import { useWorkbenchStore, type NormalizedShot } from '../../stores/workbench';
import VersionCompareModal from '../review/VersionCompareModal.vue';

const props = defineProps<{
  plan: PlanVersion | null;
  shot: NormalizedShot | null;
  fps: number;
}>();

const emit = defineEmits<{
  (e: 'plan-updated', plan: PlanVersion): void;
  (e: 'production-started', jobId: string): void;
  (e: 'go-review'): void;
}>();

const message = useMessage();
const workbenchStore = useWorkbenchStore();

const saving = ref(false);
const validating = ref(false);
const approving = ref(false);
const startingProd = ref(false);

const resources = ref<ResourceItem[]>([]);
const voicePresets = ref<Array<{ label: string; value: string }>>([]);
const validationFindings = ref<PlanFinding[] | null>(null);
const validationStatus = ref<string | null>(null);
const compareOpen = ref(false);

const shotForm = reactive({
  durationFrames: 90,
  cameraAction: 'fixed' as 'fixed' | 'close_up',
  cameraZoom: 2,
  cameraX: 160,
  cameraY: 90,
  moveEventId: '',
  moveToX: 160,
  moveToY: 139,
  moveDur: 30,
});

const charForm = reactive({
  key: '',
  action: 'idle',
  facing: 'right' as 'left' | 'right',
  assetRef: '',
});

const dialogueForm = reactive({
  linesText: '',
  voice: '请以自然的普通话叙述。',
  subtitlePolicy: 'full',
});

async function loadOptions() {
  try {
    const [resList, voices] = await Promise.all([
      fetchResources('production').catch(() => [] as ResourceItem[]),
      fetchAudioVoices().catch(() => null),
    ]);
    if (Array.isArray(resList)) resources.value = resList;
    if (voices && typeof voices === 'object') {
      const presets = (voices as Record<string, unknown>).presets ?? (voices as Record<string, unknown>).voices;
      if (Array.isArray(presets)) {
        voicePresets.value = presets.map((p) =>
          typeof p === 'string'
            ? { label: p, value: p }
            : {
                label: String((p as Record<string, unknown>).label ?? (p as Record<string, unknown>).name ?? (p as Record<string, unknown>).id ?? ''),
                value: String((p as Record<string, unknown>).id ?? (p as Record<string, unknown>).value ?? ''),
              },
        );
      }
    }
  } catch {
    // Non-blocking
  }
}
void loadOptions();

const binding = computed(() => props.plan?.binding ?? {});
const characterEntries = computed(() =>
  Object.entries((binding.value.character_map ?? {}) as Record<string, Record<string, unknown>>),
);
const sceneEntries = computed(() =>
  Object.entries((binding.value.scene_map ?? {}) as Record<string, Record<string, unknown>>),
);
const propEntries = computed(() =>
  Object.entries((binding.value.prop_map ?? {}) as Record<string, Record<string, unknown>>),
);

const executableCharacters = computed(() =>
  resources.value
    .filter((r) => r.kind === 'character' && r.availability?.canUseInProduction && !r.archived)
    .map((r) => ({ label: `${r.name} (${r.id})`, value: r.ref ?? r.id })),
);

const executableScenes = computed(() =>
  resources.value
    .filter((r) => r.kind === 'scene' && r.availability?.canUseInProduction && !r.archived)
    .map((r) => ({ label: `${r.name} (${r.id})`, value: r.ref ?? r.id })),
);

const moveEvents = computed(() =>
  (props.shot?.events ?? []).filter((e) => e.type === 'move'),
);

watch(
  () => [props.plan?.id, props.shot?.id],
  () => {
    if (props.shot) {
      shotForm.durationFrames = props.shot.durationFrames || 90;
      const cam = props.shot.camera?.[0] ?? {};
      shotForm.cameraAction = cam.action === 'close_up' ? 'close_up' : 'fixed';
      shotForm.cameraZoom = Number(cam.zoom) === 1 ? 1 : 2;
      const pos = (cam.position ?? {}) as Record<string, unknown>;
      shotForm.cameraX = Number.isFinite(Number(pos.x)) ? Number(pos.x) : 160;
      shotForm.cameraY = Number.isFinite(Number(pos.y)) ? Number(pos.y) : 90;

      const firstMove = moveEvents.value[0];
      if (firstMove) {
        shotForm.moveEventId = String(firstMove.id ?? '');
        const to = (firstMove.to ?? {}) as Record<string, unknown>;
        shotForm.moveToX = Number.isFinite(Number(to.x)) ? Number(to.x) : 160;
        shotForm.moveToY = Number.isFinite(Number(to.y)) ? Number(to.y) : 139;
        shotForm.moveDur = Number.isFinite(Number(firstMove.duration_frames))
          ? Number(firstMove.duration_frames)
          : 30;
      } else {
        shotForm.moveEventId = '';
      }
    }

    if (characterEntries.value.length) {
      const [firstKey, entry] = characterEntries.value[0];
      if (!charForm.key || !characterEntries.value.some(([k]) => k === charForm.key)) {
        charForm.key = firstKey;
      }
      const selectedEntry =
        characterEntries.value.find(([k]) => k === charForm.key)?.[1] ?? entry;
      charForm.action = String(selectedEntry.action ?? 'idle');
      charForm.facing = selectedEntry.facing === 'left' ? 'left' : 'right';
      charForm.assetRef = String(selectedEntry.asset_ref ?? '');
    }

    const dlg = props.plan?.dialogue;
    const rawLines = Array.isArray(dlg?.lines) ? dlg.lines : [];
    dialogueForm.linesText = rawLines
      .map((l) => (typeof l === 'string' ? l : String((l as Record<string, unknown>)?.text ?? '')))
      .filter(Boolean)
      .join('\n');
    dialogueForm.voice = dlg?.voice ?? '请以自然的普通话叙述。';
    dialogueForm.subtitlePolicy = dlg?.subtitlePolicy ?? 'full';
    validationFindings.value = null;
    validationStatus.value = null;
  },
  { immediate: true },
);

watch(
  () => charForm.key,
  (key) => {
    const entry = characterEntries.value.find(([k]) => k === key)?.[1];
    if (entry) {
      charForm.action = String(entry.action ?? 'idle');
      charForm.facing = entry.facing === 'left' ? 'left' : 'right';
      charForm.assetRef = String(entry.asset_ref ?? '');
    }
  },
);

const isDirectorPlan = computed(
  () =>
    props.plan?.planFormat === 'director-plan/1' ||
    Boolean(props.plan?.binding && props.plan?.timeline),
);

const displayedFindings = computed(
  () => validationFindings.value ?? props.plan?.findings ?? [],
);

const currentValidationStatus = computed(
  () => validationStatus.value ?? props.plan?.validation?.status ?? null,
);

async function applyEditInPlace(payload: Record<string, unknown>, successMsg: string) {
  if (!props.plan) return;
  saving.value = true;
  try {
    const child = await editPlan(props.plan.id, payload);
    workbenchStore.applyPlanInPlace(child);
    if (workbenchStore.project) {
      await setActiveProjectVersion(workbenchStore.project.id, child.id).catch(() => null);
    }
    emit('plan-updated', child);
    message.success(`${successMsg}（已生成子版本 v${child.versionNo}，父版本保留）`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    saving.value = false;
  }
}

async function handleSaveShotParams() {
  if (!props.shot) return;
  const payload: Record<string, unknown> = {
    shotId: props.shot.id,
    durationFrames: Math.round(shotForm.durationFrames),
    camera: {
      action: shotForm.cameraAction,
      zoom: shotForm.cameraAction === 'close_up' ? shotForm.cameraZoom : 1,
      position: {
        x: Math.round(shotForm.cameraX),
        y: Math.round(shotForm.cameraY),
      },
    },
  };
  if (shotForm.moveEventId) {
    payload.moveEvent = {
      eventId: shotForm.moveEventId,
      to: { x: Math.round(shotForm.moveToX), y: Math.round(shotForm.moveToY) },
      durationFrames: Math.round(shotForm.moveDur),
    };
  }
  await applyEditInPlace(payload, `镜头 ${props.shot.id} 参数已保存`);
}

async function handleSaveCharacter() {
  if (!charForm.key) return;
  await applyEditInPlace(
    {
      character: {
        key: charForm.key,
        action: charForm.action.trim() || 'idle',
        facing: charForm.facing,
        ...(charForm.assetRef ? { assetRef: charForm.assetRef } : {}),
      },
    },
    `角色 ${charForm.key} 配置已更新`,
  );
}

async function handleReplaceScene(key: string, assetRef: string) {
  await applyEditInPlace(
    {
      assetBinding: { kind: 'scene', key, assetRef },
    },
    `场景 ${key} 资产已替换`,
  );
}

async function handleSaveDialogue() {
  const lines = dialogueForm.linesText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  await applyEditInPlace(
    {
      dialogue: {
        lines,
        voice: dialogueForm.voice.trim() || '请以自然的普通话叙述。',
      },
    },
    `配音与台词已保存（${lines.length} 句）`,
  );
}

async function handleValidate() {
  if (!props.plan) return;
  validating.value = true;
  try {
    const res = await validatePlan(props.plan.id);
    validationStatus.value = res.status;
    validationFindings.value = res.findings ?? [];
    if (res.status === 'pass') {
      message.success('确定性校验通过');
    } else if (res.status === 'warning') {
      message.warning(`校验完成，存在 ${res.counts?.warning ?? 0} 条警告`);
    } else {
      message.error(`校验存在 ${res.counts?.error ?? 0} 条阻断错误`);
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    validating.value = false;
  }
}

async function handleApprovePlan() {
  if (!props.plan) return;
  approving.value = true;
  try {
    const updated = await updatePlan(props.plan.id, { status: 'approved' });
    workbenchStore.applyPlanInPlace(updated);
    if (workbenchStore.project) {
      await setActiveProjectVersion(workbenchStore.project.id, updated.id).catch(() => null);
    }
    emit('plan-updated', updated);
    message.success(`方案 v${updated.versionNo} 已确认，可以提交正式生产`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    approving.value = false;
  }
}

async function handleStartProduction() {
  if (!props.plan || !workbenchStore.project) return;
  startingProd.value = true;
  try {
    const dialogue = props.plan.dialogue ?? {};
    const rawLines = Array.isArray(dialogue.lines) ? dialogue.lines : [];
    const linesText = rawLines
      .map((l) => (typeof l === 'string' ? l : String((l as Record<string, unknown>)?.text ?? '')))
      .filter(Boolean)
      .join('\n');

    const payload = isDirectorPlan.value
      ? {
          id: crypto.randomUUID(),
          mode: 'plan',
          projectId: props.plan.projectId,
          scriptVersionId: props.plan.scriptVersionId ?? null,
          planVersionId: props.plan.id,
          outputLayout: 'native',
          brief: props.plan.plan?.logline ?? props.plan.plan?.title ?? workbenchStore.project.name,
          script: linesText,
          ...(rawLines.length ? { lines: rawLines } : {}),
          starts: Array.isArray(dialogue.starts) ? dialogue.starts : [],
          lineAnchors: Array.isArray(dialogue.lineAnchors) ? dialogue.lineAnchors : [],
          voice: dialogue.voice ?? '请以自然的普通话叙述。',
          ...(dialogue.voiceMap ? { voiceMap: dialogue.voiceMap } : {}),
          ...(dialogue.subtitlePolicy ? { subtitlePolicy: dialogue.subtitlePolicy } : {}),
          directorModel: 'none',
        }
      : {
          id: crypto.randomUUID(),
          mode: 'import',
          dsl: props.plan.dsl,
          projectId: props.plan.projectId,
          scriptVersionId: props.plan.scriptVersionId ?? null,
          planVersionId: props.plan.id,
          directorTaskId: props.plan.directorTaskId ?? null,
          outputLayout: 'native',
          brief: props.plan.plan?.logline ?? workbenchStore.project.name,
          script: linesText,
          voice: dialogue.voice ?? '请以自然的普通话叙述。',
        };

    const job = await createJob(payload);
    workbenchStore.prependJob(job);
    message.success(`制作任务 ${job.id.slice(0, 8)} 已提交，正在后台执行`);
    emit('production-started', job.id);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    startingProd.value = false;
  }
}
</script>

<template>
  <div class="si-root">
    <!-- Plan Gate & Actions Card -->
    <NCard size="small" title="方案确认与生产投产">
      <template #header-extra>
        <NTag
          v-if="plan"
          size="small"
          :type="plan.status === 'approved' ? 'success' : 'warning'"
          :bordered="false"
        >
          v{{ plan.versionNo }} · {{ plan.status }}
        </NTag>
      </template>

      <NSpace v-if="plan" vertical :size="10">
        <NSpace :size="6" wrap>
          <NTag
            v-if="currentValidationStatus"
            size="tiny"
            :type="
              currentValidationStatus === 'pass'
                ? 'success'
                : currentValidationStatus === 'warning'
                  ? 'warning'
                  : 'error'
            "
            :bordered="false"
          >
            校验：{{ currentValidationStatus }}
          </NTag>
          <NTag v-if="plan.planFormat" size="tiny" :bordered="false">
            {{ plan.planFormat }}
          </NTag>
          <NTag v-if="plan.planOrigin" size="tiny" :bordered="false">
            来源：{{ plan.planOrigin }}
          </NTag>
        </NSpace>

        <NSpace :size="8" wrap>
          <NButton
            v-if="isDirectorPlan"
            size="small"
            secondary
            :loading="validating"
            @click="handleValidate"
          >
            运行校验
          </NButton>

          <NButton
            v-if="plan.status !== 'approved'"
            size="small"
            type="primary"
            secondary
            :loading="approving"
            :disabled="currentValidationStatus === 'blocked'"
            @click="handleApprovePlan"
          >
            确认方案 (Approve)
          </NButton>

          <NButton
            size="small"
            type="primary"
            :loading="startingProd"
            :disabled="plan.status !== 'approved'"
            @click="handleStartProduction"
          >
            开始正式生产
          </NButton>

          <NButton
            v-if="plan.parentId"
            size="small"
            quaternary
            @click="compareOpen = true"
          >
            对比父版本
          </NButton>
        </NSpace>

        <NAlert
          v-if="plan.status !== 'approved'"
          type="info"
          :bordered="false"
          style="padding: 6px 10px"
        >
          需先点击「确认方案」锁定版本哈希，才能提交正式生产任务。
        </NAlert>

        <NCollapse v-if="displayedFindings.length">
          <NCollapseItem :title="`校验结果 (${displayedFindings.length} 条)`" name="findings">
            <div class="si-findings">
              <div
                v-for="(f, idx) in displayedFindings"
                :key="idx"
                class="si-finding"
                :class="f.severity"
              >
                <strong>{{ f.code || f.severity }}</strong>：{{ f.message }}
              </div>
            </div>
          </NCollapseItem>
        </NCollapse>
      </NSpace>
      <NEmpty v-else size="small" description="尚未生成方案" />
    </NCard>

    <!-- Selected Shot Inspector -->
    <NCard size="small" :title="shot ? `镜头检查器 · ${shot.id}` : '镜头检查器'">
      <template v-if="shot" #header-extra>
        <NText depth="3" class="mono" style="font-size: 11.5px">
          {{ shot.startFrame }}–{{ shot.endFrame }}帧 ({{ shot.durationSeconds.toFixed(2) }}s)
        </NText>
      </template>

      <template v-if="shot && plan">
        <NSpace vertical :size="10">
          <div class="si-shot-desc">
            <NText depth="2" style="font-size: 12px">
              {{ shot.description || shot.action || '无镜头描述' }}
            </NText>
          </div>

          <NForm v-if="isDirectorPlan" label-placement="top" size="small" :show-feedback="false">
            <div class="si-grid-2">
              <NFormItem label="镜头时长（帧 · 30fps）">
                <NInputNumber
                  v-model:value="shotForm.durationFrames"
                  :min="15"
                  :step="5"
                  style="width: 100%"
                />
              </NFormItem>

              <NFormItem label="相机动作">
                <NSelect
                  v-model:value="shotForm.cameraAction"
                  :options="[
                    { label: '固定机位 (fixed)', value: 'fixed' },
                    { label: '特写 (close_up)', value: 'close_up' },
                  ]"
                />
              </NFormItem>
            </div>

            <div class="si-grid-3" style="margin-top: 8px">
              <NFormItem label="相机 X">
                <NInputNumber v-model:value="shotForm.cameraX" :min="40" :max="280" style="width: 100%" />
              </NFormItem>
              <NFormItem label="相机 Y">
                <NInputNumber v-model:value="shotForm.cameraY" :min="30" :max="150" style="width: 100%" />
              </NFormItem>
              <NFormItem label="特写 Zoom">
                <NSelect
                  v-model:value="shotForm.cameraZoom"
                  :disabled="shotForm.cameraAction !== 'close_up'"
                  :options="[
                    { label: '1x', value: 1 },
                    { label: '2x', value: 2 },
                  ]"
                />
              </NFormItem>
            </div>

            <div v-if="moveEvents.length" class="si-move-box">
              <NFormItem label="移动事件目标位置">
                <NSelect
                  v-model:value="shotForm.moveEventId"
                  :options="moveEvents.map((e) => ({ label: String(e.id), value: String(e.id) }))"
                />
              </NFormItem>
              <div class="si-grid-3" style="margin-top: 6px">
                <NFormItem label="目标 X">
                  <NInputNumber v-model:value="shotForm.moveToX" :min="24" :max="296" style="width: 100%" />
                </NFormItem>
                <NFormItem label="目标 Y">
                  <NInputNumber v-model:value="shotForm.moveToY" :min="30" :max="180" style="width: 100%" />
                </NFormItem>
                <NFormItem label="移动帧数">
                  <NInputNumber v-model:value="shotForm.moveDur" :min="5" style="width: 100%" />
                </NFormItem>
              </div>
            </div>

            <div style="margin-top: 10px">
              <NButton size="small" type="primary" :loading="saving" @click="handleSaveShotParams">
                保存镜头修改（原地生成子版本）
              </NButton>
            </div>
          </NForm>

          <NAlert v-else type="info" :bordered="false" style="padding: 6px 10px">
            当前为旧版 DSL 方案，仅支持查看镜头信息与确认生产；如需局部编辑请使用 Step ① 生成新版方案。
          </NAlert>
        </NSpace>
      </template>
      <NEmpty v-else size="small" description="在时间轴点击任意镜头查看与编辑" />
    </NCard>

    <!-- Character, Assets & Dialogue Accordions -->
    <NCard v-if="plan && isDirectorPlan" size="small">
      <NCollapse>
        <NCollapseItem v-if="characterEntries.length || sceneEntries.length" title="角色动作与资产绑定" name="bindings">
          <NSpace vertical :size="10">
            <div v-for="[scKey, scVal] in sceneEntries" :key="scKey" class="si-bind-row">
              <NText depth="3" style="font-size: 11.5px">场景 {{ scKey }}：</NText>
              <NSelect
                size="small"
                :value="String(scVal.scene_ref ?? '')"
                :options="executableScenes"
                @update:value="(val: string) => handleReplaceScene(scKey, val)"
              />
            </div>

            <div v-if="characterEntries.length" class="si-char-box">
              <NForm label-placement="top" size="small" :show-feedback="false">
                <NFormItem label="选择角色">
                  <NSelect
                    v-model:value="charForm.key"
                    :options="characterEntries.map(([k, v]) => ({ label: `${k} (${v.asset_ref})`, value: k }))"
                  />
                </NFormItem>
                <div class="si-grid-2" style="margin-top: 6px">
                  <NFormItem label="默认动作">
                    <NInput v-model:value="charForm.action" placeholder="idle / walk" />
                  </NFormItem>
                  <NFormItem label="朝向">
                    <NSelect
                      v-model:value="charForm.facing"
                      :options="[
                        { label: '向右 (right)', value: 'right' },
                        { label: '向左 (left)', value: 'left' },
                      ]"
                    />
                  </NFormItem>
                </div>
                <NFormItem v-if="executableCharacters.length" label="角色资产" style="margin-top: 6px">
                  <NSelect v-model:value="charForm.assetRef" :options="executableCharacters" />
                </NFormItem>
                <NButton size="tiny" secondary style="margin-top: 8px" :loading="saving" @click="handleSaveCharacter">
                  更新角色绑定
                </NButton>
              </NForm>
            </div>

            <div v-if="propEntries.length" class="si-props">
              <NText depth="3" style="font-size: 11.5px">
                道具绑定：{{ propEntries.map(([k, v]) => `${k}=${v.asset_ref}`).join('，') }}
              </NText>
            </div>
          </NSpace>
        </NCollapseItem>

        <NCollapseItem title="配音台词与音色设置" name="dialogue">
          <NSpace vertical :size="8">
            <NInput
              v-model:value="dialogueForm.linesText"
              type="textarea"
              :rows="5"
              placeholder="每行一句台词（最多 24 句，每句最多 250 字）"
            />
            <NInput
              v-model:value="dialogueForm.voice"
              size="small"
              placeholder="叙述语气说明，如：请以自然的普通话叙述。"
            />
            <NButton size="small" secondary :loading="saving" @click="handleSaveDialogue">
              保存台词修改
            </NButton>
          </NSpace>
        </NCollapseItem>
      </NCollapse>
    </NCard>

    <VersionCompareModal
      v-model:show="compareOpen"
      :plan-id="plan?.id ?? null"
    />
  </div>
</template>

<style scoped>
.si-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.si-shot-desc {
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 7px 10px;
}

.si-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.si-grid-3 {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 8px;
}

.si-move-box,
.si-char-box {
  border-top: 1px dashed var(--line);
  padding-top: 8px;
  margin-top: 8px;
}

.si-bind-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.si-findings {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.si-finding {
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--raised);
  border-left: 3px solid var(--info);
}

.si-finding.error {
  border-left-color: var(--danger);
}

.si-finding.warning {
  border-left-color: var(--warn);
}
</style>
