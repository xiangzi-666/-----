<script setup lang="ts">
import { computed, ref, watch } from 'vue';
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

type FieldDiffItem = { field: string; before: unknown; after: unknown };
type CompareShotRow = ReviewCompareResult['shots'][number] & { fieldDiffs?: FieldDiffItem[] };
type ExtendedCompareResult = ReviewCompareResult & {
  renderScope?: string;
  voiceReuse?: string;
  changes?: Array<{ field?: string; [key: string]: unknown }>;
  shots: CompareShotRow[];
};

const props = defineProps<{
  show: boolean;
  planId: string | null;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
}>();

const loading = ref(false);
const error = ref<string | null>(null);
const data = ref<ExtendedCompareResult | null>(null);

async function loadCompare() {
  if (!props.planId) return;
  loading.value = true;
  error.value = null;
  try {
    data.value = (await compareReviewVersion(props.planId)) as ExtendedCompareResult;
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err);
    data.value = null;
  } finally {
    loading.value = false;
  }
}

const reworkMeta = computed(() => {
  const rw = (data.value?.rework ?? null) as Record<string, unknown> | null;
  if (!rw) return null;
  const nl = (rw.nlTranslation ?? null) as { rationale?: string; modelUsed?: { model?: string; role?: string } } | null;
  const changes = Array.isArray(rw.changes) ? (rw.changes as Array<{ field?: string; from?: unknown; to?: unknown }>) : [];
  const instruction = typeof rw.instruction === 'string' ? rw.instruction : '';
  return { nl, changes, instruction };
});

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

type ShotRow = CompareShotRow;

function formatFieldDiff(diff: FieldDiffItem): string {
  if (diff.field === 'durationFrames') {
    return `时长 ${String(diff.before)}→${String(diff.after)} 帧`;
  }
  if (diff.field === 'camera') {
    const bArr = Array.isArray(diff.before) ? (diff.before as Array<{ action?: string; zoom?: number }>) : [];
    const aArr = Array.isArray(diff.after) ? (diff.after as Array<{ action?: string; zoom?: number }>) : [];
    const bStr = bArr.map((c) => `${c.action ?? 'fixed'}${c.zoom ? `(x${c.zoom})` : ''}`).join('+') || '—';
    const aStr = aArr.map((c) => `${c.action ?? 'fixed'}${c.zoom ? `(x${c.zoom})` : ''}`).join('+') || '—';
    return `机位 ${bStr}→${aStr}`;
  }
  if (diff.field === 'events') {
    const bLen = Array.isArray(diff.before) ? diff.before.length : 0;
    const aLen = Array.isArray(diff.after) ? diff.after.length : 0;
    return `动作事件 (${bLen}→${aLen})`;
  }
  return `${diff.field} 已改`;
}

const columns: DataTableColumns<ShotRow> = [
  {
    title: '镜头',
    key: 'id',
    width: 80,
    render: (row) => row.id,
  },
  {
    title: '变化角色',
    key: 'role',
    width: 96,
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
    width: 86,
    render: (row) => {
      if (row.durationDelta == null) return '—';
      if (row.durationDelta === 0) return '0 帧';
      return `${row.durationDelta > 0 ? '+' : ''}${row.durationDelta} 帧`;
    },
  },
  {
    title: '字段差异',
    key: 'fieldDiffs',
    render: (row) =>
      row.fieldDiffs?.length ? row.fieldDiffs.map(formatFieldDiff).join('；') : '无内容变更',
  },
  {
    title: '内容哈希',
    key: 'contentChanged',
    width: 84,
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

          <NAlert
            v-if="reworkMeta && (reworkMeta.instruction || reworkMeta.nl?.rationale || reworkMeta.changes.length)"
            type="info"
            :bordered="false"
            style="padding: 8px 12px"
          >
            <NSpace vertical :size="4">
              <NText v-if="reworkMeta.instruction" style="font-size: 12px">
                <strong>返工指令：</strong>{{ reworkMeta.instruction }}
              </NText>
              <NText v-if="reworkMeta.nl?.rationale" style="font-size: 12px">
                <strong>AI 补丁说明：</strong>{{ reworkMeta.nl.rationale }}
                <template v-if="reworkMeta.nl.modelUsed?.model">
                  （{{ reworkMeta.nl.modelUsed.role }}: {{ reworkMeta.nl.modelUsed.model }}）
                </template>
              </NText>
              <NSpace v-if="reworkMeta.changes.length" :size="6" wrap>
                <NTag v-for="(chg, idx) in reworkMeta.changes" :key="idx" size="tiny" :bordered="false">
                  {{ chg.field ?? 'change' }}
                </NTag>
              </NSpace>
            </NSpace>
          </NAlert>

          <NText depth="3" style="font-size: 12px">
            渲染范围：{{ data.renderScope ?? 'full-film' }} · 配音策略：{{ data.voiceReuse ?? 'per-line' }} · 未受影响镜头的动作/机位内容哈希保持不变，起始帧随前方镜头时长自动顺延。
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
