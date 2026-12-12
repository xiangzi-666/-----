<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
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
  produceReviewPlan,
  submitReviewRework,
  updatePlan,
  type ReviewDeskData,
} from '../../api/client';

const props = defineProps<{
  desk: ReviewDeskData;
  selectedShotId?: string | null;
}>();

const emit = defineEmits<{
  (e: 'rework-created', desk: ReviewDeskData, childPlanId?: string): void;
  (e: 'plan-approved', planId: string): void;
  (e: 'production-started', jobId: string, desk: ReviewDeskData): void;
  (e: 'open-compare', planId: string): void;
}>();

const message = useMessage();
const submitting = ref(false);
const actionBusy = ref(false);
const lastReworkNote = ref<string | null>(null);

const form = reactive({
  shotId: '',
  durationFrames: null as number | null,
  cameraAction: '' as '' | 'fixed' | 'close_up',
  cameraZoom: 2 as number | null,
  cameraX: 160 as number | null,
  cameraY: 90 as number | null,
  moveEventId: '',
  moveToX: null as number | null,
  moveToY: null as number | null,
  instruction: '',
  mode: 'manual' as 'manual' | 'auto' | 'director',
});

const shotOptions = computed(() =>
  (props.desk.shots ?? []).map((s) => ({
    label: `${s.id} · ${(s.durationFrames / 30).toFixed(2)}s (${s.durationFrames}帧)`,
    value: s.id,
  })),
);

const currentShot = computed(
  () => (props.desk.shots ?? []).find((s) => s.id === form.shotId) ?? null,
);

const moveEventOptions = computed(() => {
  const events = (currentShot.value?.events ?? []).filter((ev) => ev.type === 'move');
  return [
    { label: '不改走位', value: '' },
    ...events.map((ev) => ({
      label: `${String(ev.id ?? ev.subject ?? 'move')} → (${Number((ev.to as Record<string, unknown>)?.x ?? 0)}, ${Number((ev.to as Record<string, unknown>)?.y ?? 0)})`,
      value: String(ev.id ?? ''),
    })),
  ];
});

watch(
  () => props.selectedShotId,
  (val) => {
    if (val && (props.desk.shots ?? []).some((s) => s.id === val)) {
      form.shotId = val;
    }
  },
  { immediate: true },
);

watch(
  () => props.desk.shots,
  (list) => {
    if (!list?.length) return;
    if (!form.shotId || !list.some((s) => s.id === form.shotId)) {
      form.shotId = list[0].id;
    }
  },
  { immediate: true },
);

watch(
  () => form.shotId,
  () => {
    form.moveEventId = '';
    form.moveToX = null;
    form.moveToY = null;
    const cam = (currentShot.value?.camera?.[0] ?? null) as Record<string, unknown> | null;
    const pos = (cam?.position ?? null) as Record<string, unknown> | null;
    form.cameraX = Number.isFinite(Number(pos?.x)) ? Number(pos?.x) : 160;
    form.cameraY = Number.isFinite(Number(pos?.y)) ? Number(pos?.y) : 90;
    form.cameraZoom = Number.isFinite(Number(cam?.zoom)) ? Number(cam?.zoom) : 2;
  },
);

watch(
  () => form.moveEventId,
  (evId) => {
    if (!evId) return;
    const ev = (currentShot.value?.events ?? []).find((item) => String(item.id ?? '') === evId);
    const to = (ev?.to ?? null) as Record<string, unknown> | null;
    if (to) {
      form.moveToX = Number.isFinite(Number(to.x)) ? Number(to.x) : 160;
      form.moveToY = Number.isFinite(Number(to.y)) ? Number(to.y) : 139;
    }
  },
);

const pendingChild = computed(() => {
  if (props.desk.plan?.rework) {
    return {
      id: props.desk.plan.id,
      versionNo: props.desk.plan.versionNo,
      status: props.desk.plan.status,
      targetShotId: (props.desk.plan.rework as Record<string, unknown>)?.targetShotId as string | null,
      parentJobId:
        ((props.desk.plan.rework as Record<string, unknown>)?.parentJobId as string | null) ??
        props.desk.job.id,
      isCurrent: true,
    };
  }
  const child = (props.desk.childVersions ?? []).find(
    (c) => c.status === 'draft' || c.status === 'approved',
  );
  if (!child) return null;
  return {
    id: child.id,
    versionNo: child.versionNo,
    status: child.status,
    targetShotId: child.targetShotId ?? null,
    parentJobId: props.desk.job.id,
    isCurrent: false,
  };
});

async function handleSubmitRework() {
  if (!form.shotId) {
    message.warning('请选择要返工的镜头');
    return;
  }
  const changes: Record<string, unknown> = {};
  if (form.durationFrames !== null && form.durationFrames > 0) {
    if (currentShot.value && form.durationFrames !== currentShot.value.durationFrames) {
      changes.durationFrames = Math.round(form.durationFrames);
    }
  }
  if (form.moveEventId && form.moveToX !== null && form.moveToY !== null) {
    changes.move = {
      eventId: form.moveEventId,
      to: { x: Math.round(form.moveToX), y: Math.round(form.moveToY) },
    };
  }
  if (form.cameraAction) {
    const cam: Record<string, unknown> = {
      action: form.cameraAction,
      position: {
        x: Math.round(form.cameraX ?? 160),
        y: Math.round(form.cameraY ?? 90),
      },
    };
    if (form.cameraAction === 'close_up') {
      cam.zoom = form.cameraZoom === 1 ? 1 : 2;
    }
    changes.camera = cam;
  }

  const hasChanges = Object.keys(changes).length > 0;
  const instruction = form.instruction.trim();
  const modeToUse: 'manual' | 'director' | 'auto' = hasChanges
    ? 'manual'
    : props.desk.refs?.directorTaskId
      ? 'director'
      : 'auto';

  if (!hasChanges && !instruction) {
    message.warning('请填写至少一项结构化修改（时长/走位/相机）或输入自然语言返工指令');
    return;
  }

  submitting.value = true;
  lastReworkNote.value = null;
  try {
    const res = await submitReviewRework(props.desk.job.id, {
      shotId: form.shotId,
      ...(hasChanges ? { changes } : {}),
      instruction,
      mode: modeToUse,
      author: 'human.reviewer',
    });
    if (res.pending) {
      message.info(res.note ?? '已发起导演返工任务');
    } else {
      const reworkMeta = (res as { rework?: { nlTranslation?: { rationale?: string } } }).rework;
      const rationale = reworkMeta?.nlTranslation?.rationale;
      if (rationale) {
        lastReworkNote.value = `AI 局部补丁：${rationale}`;
      } else if (Array.isArray(res.report?.changes) && res.report.changes.length) {
        lastReworkNote.value = `已应用 ${res.report.changes.length} 项局部修改（其余镜头内容哈希不变）`;
      }
      message.success(
        res.reused
          ? '已存在相同返工子版本，直接复用'
          : `已生成返工子版本 v${res.plan?.versionNo ?? '?'}（父版本未改动）`,
      );
    }
    emit('rework-created', res.desk, res.plan?.id);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    submitting.value = false;
  }
}

async function handleApproveChild(planId: string) {
  actionBusy.value = true;
  try {
    await updatePlan(planId, { status: 'approved' });
    message.success('返工子方案已确认，可提交返工生产');
    emit('plan-approved', planId);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    actionBusy.value = false;
  }
}

async function handleProduceChild(planId: string, parentJobId: string) {
  actionBusy.value = true;
  try {
    const res = await produceReviewPlan(planId, {
      parentJobId,
      author: 'human.reviewer',
    });
    const newJobId = String((res.job?.job as Record<string, unknown>)?.id ?? res.desk?.job?.id ?? '');
    message.success('返工生产任务已提交，正在后台渲染');
    emit('production-started', newJobId, res.desk);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    actionBusy.value = false;
  }
}
</script>

<template>
  <NCard title="镜头级局部返工" size="small" :bordered="true">
    <template #header-extra>
      <NTag size="tiny" type="info" :bordered="false">不覆盖父版本</NTag>
    </template>

    <NSpace vertical :size="12">
      <NForm label-placement="top" size="small" :show-feedback="false">
        <NFormItem label="目标镜头">
          <NSelect
            v-model:value="form.shotId"
            :options="shotOptions"
            placeholder="选择镜头"
          />
        </NFormItem>

        <div class="rw-grid-2">
          <NFormItem label="新时长（帧 · 30fps，留空不改）">
            <NInputNumber
              v-model:value="form.durationFrames"
              :min="15"
              :step="5"
              clearable
              placeholder="如 120"
              style="width: 100%"
            />
          </NFormItem>

          <NFormItem label="相机机位">
            <NSelect
              v-model:value="form.cameraAction"
              :options="[
                { label: '不改相机', value: '' },
                { label: '固定机位 (fixed)', value: 'fixed' },
                { label: '特写 (close_up)', value: 'close_up' },
              ]"
            />
          </NFormItem>
        </div>

        <div v-if="form.cameraAction" class="rw-grid-3">
          <NFormItem label="相机 X">
            <NInputNumber v-model:value="form.cameraX" :min="40" :max="280" style="width: 100%" />
          </NFormItem>
          <NFormItem label="相机 Y">
            <NInputNumber v-model:value="form.cameraY" :min="30" :max="150" style="width: 100%" />
          </NFormItem>
          <NFormItem label="特写 Zoom">
            <NSelect
              v-model:value="form.cameraZoom"
              :disabled="form.cameraAction !== 'close_up'"
              :options="[
                { label: '1x', value: 1 },
                { label: '2x', value: 2 },
              ]"
            />
          </NFormItem>
        </div>

        <div v-if="moveEventOptions.length > 1" class="rw-move-box">
          <NFormItem label="调整走位（可选）">
            <NSelect v-model:value="form.moveEventId" :options="moveEventOptions" />
          </NFormItem>
          <div v-if="form.moveEventId" class="rw-grid-2" style="margin-top: 6px">
            <NFormItem label="目标 X">
              <NInputNumber v-model:value="form.moveToX" :min="24" :max="296" style="width: 100%" />
            </NFormItem>
            <NFormItem label="目标 Y">
              <NInputNumber v-model:value="form.moveToY" :min="30" :max="180" style="width: 100%" />
            </NFormItem>
          </div>
        </div>

        <NFormItem label="返工说明 / 自然语言指令">
          <NInput
            v-model:value="form.instruction"
            type="textarea"
            :rows="2"
            maxlength="1000"
            placeholder="例如：镜头 S02 延长 1 秒并切换特写；未填上方参数时将由绑定模型翻译为局部补丁"
          />
        </NFormItem>
      </NForm>

      <NText v-if="form.instruction.trim() && !form.durationFrames && !form.cameraAction && !form.moveEventId && !props.desk.refs?.directorTaskId" depth="3" style="font-size: 11.5px">
        自然语言模式：仅发送当前镜头与相邻镜头摘要给导演/复核模型翻译补丁，避免上下文溢出。
      </NText>

      <NAlert v-if="lastReworkNote" type="success" :bordered="false" style="padding: 6px 10px; font-size: 12px">
        {{ lastReworkNote }}
      </NAlert>

      <NSpace align="center" justify="space-between">
        <NButton
          type="primary"
          size="small"
          :loading="submitting"
          @click="handleSubmitRework"
        >
          生成返工子版本
        </NButton>
        <NText depth="3" style="font-size: 11px">
          renderScope: full-film · otherShotsUnchanged: true
        </NText>
      </NSpace>

      <NAlert v-if="pendingChild" type="info" :bordered="false" style="padding: 8px 12px">
        <NSpace vertical :size="6">
          <NSpace align="center" justify="space-between">
            <NText strong style="font-size: 12.5px">
              {{ pendingChild.isCurrent ? '当前为返工子版本' : '已有返工子版本' }} v{{ pendingChild.versionNo }}
              <template v-if="pendingChild.targetShotId"> · {{ pendingChild.targetShotId }}</template>
            </NText>
            <NTag size="tiny" :type="pendingChild.status === 'approved' ? 'success' : 'warning'" :bordered="false">
              {{ pendingChild.status }}
            </NTag>
          </NSpace>
          <NText depth="3" style="font-size: 11px">
            触发返工生产将执行整片重渲（renderScope: full-film · otherShotsUnchanged: true · voiceReuse: per-line）。
          </NText>
          <NSpace :size="8">
            <NButton
              v-if="pendingChild.status === 'draft'"
              size="tiny"
              type="primary"
              :loading="actionBusy"
              @click="handleApproveChild(pendingChild.id)"
            >
              确认子方案
            </NButton>
            <NButton
              v-else-if="pendingChild.status === 'approved'"
              size="tiny"
              type="primary"
              :loading="actionBusy"
              @click="handleProduceChild(pendingChild.id, pendingChild.parentJobId)"
            >
              开始返工生产
            </NButton>
            <NButton
              size="tiny"
              secondary
              @click="emit('open-compare', pendingChild.id)"
            >
              对比父版本
            </NButton>
          </NSpace>
        </NSpace>
      </NAlert>
    </NSpace>
  </NCard>
</template>

<style scoped>
.rw-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.rw-grid-3 {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 8px;
}

.rw-move-box {
  border-top: 1px dashed var(--line);
  padding-top: 8px;
  margin-top: 4px;
}
</style>
