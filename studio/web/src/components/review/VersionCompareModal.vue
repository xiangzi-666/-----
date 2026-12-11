<script setup lang="ts">
import { ref, watch } from 'vue';
import {
  NAlert,
  NDataTable,
  NDescriptions,
  NDescriptionsItem,
  NModal,
  NSpace,
  NSpin,
  NTag,
  NText,
  type DataTableColumns,
} from 'naive-ui';
import { compareReviewVersion, type ReviewCompareResult } from '../../api/client';

const props = defineProps<{
  show: boolean;
  planId: string | null;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
}>();

const loading = ref(false);
const error = ref<string | null>(null);
const data = ref<ReviewCompareResult | null>(null);

async function loadCompare() {
  if (!props.planId) return;
  loading.value = true;
  error.value = null;
  try {
    data.value = await compareReviewVersion(props.planId);
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err);
    data.value = null;
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.show, props.planId],
  ([visible]) => {
    if (visible && props.planId) {
      void loadCompare();
    }
  },
  { immediate: true },
);

const roleLabel: Record<string, { text: string; type: 'warning' | 'info' | 'success' | 'default' }> = {
  target: { text: '返工目标', type: 'warning' },
  changed: { text: '内容变更', type: 'info' },
  shifted: { text: '帧位顺延', type: 'default' },
  unchanged: { text: '完全不变', type: 'success' },
};

type ShotRow = ReviewCompareResult['shots'][number];

const columns: DataTableColumns<ShotRow> = [
  {
    title: '镜头',
    key: 'id',
    width: 90,
    render: (row) => row.id,
  },
  {
    title: '变化角色',
    key: 'role',
    width: 110,
    render: (row) => {
      const meta = roleLabel[row.role] ?? { text: row.role, type: 'default' as const };
      return meta.text;
    },
  },
  {
    title: '父版本区间',
    key: 'parent',
    render: (row) =>
      row.parent
        ? `${row.parent.startFrame}–${row.parent.endFrame} (${row.parent.durationFrames}帧)`
        : '新增',
  },
  {
    title: '子版本区间',
    key: 'child',
    render: (row) =>
      `${row.child.startFrame}–${row.child.endFrame} (${row.child.durationFrames}帧)`,
  },
  {
    title: '时长变化',
    key: 'durationDelta',
    width: 100,
    render: (row) => {
      if (row.durationDelta == null) return '—';
      if (row.durationDelta === 0) return '0 帧';
      return `${row.durationDelta > 0 ? '+' : ''}${row.durationDelta} 帧`;
    },
  },
  {
    title: '内容哈希',
    key: 'contentChanged',
    width: 110,
    render: (row) => (row.contentChanged ? '已改变' : '一致'),
  },
];
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="父子版本镜头对比"
    style="width: min(860px, 92vw)"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NSpin :show="loading">
      <NAlert v-if="error" type="error" :bordered="false" style="margin-bottom: 12px">
        {{ error }}
      </NAlert>

      <template v-else-if="data">
        <NSpace vertical :size="12">
          <NDescriptions bordered :column="3" size="small">
            <NDescriptionsItem label="父版本">
              v{{ data.parent.versionNo }}
              <NTag size="tiny" :bordered="false" style="margin-left: 6px">
                {{ data.parent.status }}
              </NTag>
            </NDescriptionsItem>
            <NDescriptionsItem label="子版本">
              v{{ data.child.versionNo }}
              <NTag size="tiny" type="info" :bordered="false" style="margin-left: 6px">
                {{ data.child.status }}
              </NTag>
            </NDescriptionsItem>
            <NDescriptionsItem label="总帧差">
              {{ data.summary.frameDelta >= 0 ? `+${data.summary.frameDelta}` : data.summary.frameDelta }} 帧
            </NDescriptionsItem>
            <NDescriptionsItem label="目标镜头">
              {{ data.targetShotId ?? '—' }}
            </NDescriptionsItem>
            <NDescriptionsItem label="其他镜头内容">
              <NTag
                size="tiny"
                :type="data.summary.otherShotsUnchanged ? 'success' : 'warning'"
                :bordered="false"
              >
                {{ data.summary.otherShotsUnchanged ? '哈希未变（保留原设计）' : '存在变更或未声明' }}
              </NTag>
            </NDescriptionsItem>
            <NDescriptionsItem label="父版本保护">
              <NTag size="tiny" type="success" :bordered="false">
                {{ data.summary.parentUntouched ? '父方案与父成片只读保留' : '未知' }}
              </NTag>
            </NDescriptionsItem>
          </NDescriptions>

          <NText depth="3" style="font-size: 12px">
            当前引擎执行整片重新渲染；未受影响镜头的动作/机位内容哈希保持不变，起始帧随前方镜头时长自动顺延。
          </NText>

          <NDataTable
            :columns="columns"
            :data="data.shots"
            size="small"
            :pagination="false"
            max-height="360"
          />
        </NSpace>
      </template>
    </NSpin>
  </NModal>
</template>
