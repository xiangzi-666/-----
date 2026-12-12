<script setup lang="ts">
import { reactive, ref } from 'vue';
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
  NModal,
  NPopconfirm,
  NSelect,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  deleteOpsMetricsRecord,
  recordOpsMetrics,
  type OpsW8Payload,
} from '../../api/client';

defineProps<{
  w8Data: OpsW8Payload | null;
  jobOptions: Array<{ label: string; value: string }>;
  ledgerOptions: Array<{ label: string; value: string }>;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'metrics-deleted', id: string): void;
}>();

const message = useMessage();

function formatMetric(value: number | null | undefined, suffix = ''): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return '缺失（未采集）';
  }
  return `${value}${suffix}`;
}

function formatTime(iso?: string | null) {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}

const metricsModal = ref(false);
const savingMetrics = ref(false);
const metricsForm = reactive({
  ledgerId: null as string | null,
  jobId: null as string | null,
  platformItemId: '',
  playCount: null as number | null,
  completionRate: null as number | null,
  diggCount: null as number | null,
  commentCount: null as number | null,
  shareCount: null as number | null,
  note: '',
});

async function submitMetrics() {
  savingMetrics.value = true;
  try {
    await recordOpsMetrics({
      ledgerId: metricsForm.ledgerId || undefined,
      jobId: metricsForm.jobId || undefined,
      platformItemId: metricsForm.platformItemId.trim() || undefined,
      playCount: metricsForm.playCount,
      completionRate: metricsForm.completionRate,
      diggCount: metricsForm.diggCount,
      commentCount: metricsForm.commentCount,
      shareCount: metricsForm.shareCount,
      note: metricsForm.note,
    });
    metricsModal.value = false;
    metricsForm.ledgerId = null;
    metricsForm.jobId = null;
    metricsForm.platformItemId = '';
    metricsForm.playCount = null;
    metricsForm.completionRate = null;
    metricsForm.diggCount = null;
    metricsForm.commentCount = null;
    metricsForm.shareCount = null;
    metricsForm.note = '';
    message.success('已回填运营指标（未填字段已保留为 null，不补造为 0）');
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingMetrics.value = false;
  }
}

async function handleDeleteMetrics(id: string) {
  try {
    await deleteOpsMetricsRecord(id);
    emit('metrics-deleted', id);
    message.success('运营指标记录已删除');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
  <div>
    <NAlert type="info" title="缺失指标严格保留 null（展示为「缺失（未采集）」）" style="margin-bottom: 12px">
      未获取到的播放量、完播率或互动指标不会自动填 0，避免误导后续导演进化与策略评估。
    </NAlert>

    <div class="toolbar-row">
      <NButton type="primary" size="small" @click="metricsModal = true">+ 回填运营指标</NButton>
      <NText depth="3" style="font-size: 12px">
        已记录 {{ w8Data?.entries?.length ?? 0 }} 条指标反馈 · Ops W8 任务 {{ w8Data?.w8Tasks?.length ?? 0 }} 条
      </NText>
    </div>

    <NEmpty
      v-if="!w8Data?.entries?.length"
      description="暂无运营反馈指标 — 请在作品发布后手动回填已观测到的指标"
      style="margin: 24px 0"
    />
    <div v-else class="card-stack">
      <NCard
        v-for="item in w8Data.entries"
        :key="item.id"
        size="small"
        :title="item.platformItemId ? `作品 ${item.platformItemId}` : (item.jobId ? `任务 ${item.jobId.slice(0, 8)}` : '运营指标记录')"
      >
        <template #header-extra>
          <NSpace :size="6">
            <NTag size="tiny" :bordered="false" type="info">{{ item.source }}</NTag>
            <NText depth="3" style="font-size: 11.5px">{{ formatTime(item.recordedAt) }}</NText>
            <NPopconfirm @positive-click="handleDeleteMetrics(item.id)">
              <template #trigger>
                <NButton size="tiny" quaternary type="error">删除</NButton>
              </template>
              确定删除此条运营指标记录？
            </NPopconfirm>
          </NSpace>
        </template>
        <div class="metrics-grid">
          <div class="metric-box">
            <span class="metric-label">播放量</span>
            <strong :class="{ missing: item.playCount === null }">{{ formatMetric(item.playCount) }}</strong>
          </div>
          <div class="metric-box">
            <span class="metric-label">完播率</span>
            <strong :class="{ missing: item.completionRate === null }">{{ formatMetric(item.completionRate, '%') }}</strong>
          </div>
          <div class="metric-box">
            <span class="metric-label">点赞数</span>
            <strong :class="{ missing: item.diggCount === null }">{{ formatMetric(item.diggCount) }}</strong>
          </div>
          <div class="metric-box">
            <span class="metric-label">评论数</span>
            <strong :class="{ missing: item.commentCount === null }">{{ formatMetric(item.commentCount) }}</strong>
          </div>
          <div class="metric-box">
            <span class="metric-label">分享数</span>
            <strong :class="{ missing: item.shareCount === null }">{{ formatMetric(item.shareCount) }}</strong>
          </div>
        </div>
        <NText v-if="item.note" depth="2" style="font-size: 12px; display: block; margin-top: 8px">
          复盘备注：{{ item.note }}
        </NText>
      </NCard>
    </div>

    <NCollapse v-if="w8Data?.latestSnapshot || w8Data?.w8Tasks?.length" style="margin-top: 16px">
      <NCollapseItem title="查看 Ops W8 快照（latest.json 与 W8 任务）" name="w8-ops">
        <pre class="json-pre">{{ JSON.stringify({ latestSnapshot: w8Data?.latestSnapshot ?? null, w8Tasks: w8Data?.w8Tasks ?? [] }, null, 2) }}</pre>
      </NCollapseItem>
    </NCollapse>

    <NModal v-model:show="metricsModal" preset="card" title="回填运营反馈指标" style="width: 560px; max-width: 94vw">
      <NAlert type="warning" style="margin-bottom: 10px" :show-icon="false">
        未采集到的数字指标请直接留空（不要填 0），后端将严格保存为 null。
      </NAlert>
      <NForm label-placement="top" size="small">
        <NFormItem label="关联发布台账（可选）">
          <NSelect v-model:value="metricsForm.ledgerId" :options="ledgerOptions" clearable filterable />
        </NFormItem>
        <NSpace>
          <NFormItem label="关联任务 jobId（可选）" style="width: 240px">
            <NSelect v-model:value="metricsForm.jobId" :options="jobOptions" clearable filterable />
          </NFormItem>
          <NFormItem label="平台作品 ID（可选）" style="width: 240px">
            <NInput v-model:value="metricsForm.platformItemId" placeholder="item_id" />
          </NFormItem>
        </NSpace>
        <NSpace>
          <NFormItem label="播放量 (playCount)" style="width: 160px">
            <NInputNumber v-model:value="metricsForm.playCount" :min="0" clearable placeholder="未采集留空" />
          </NFormItem>
          <NFormItem label="完播率 % (completionRate)" style="width: 170px">
            <NInputNumber v-model:value="metricsForm.completionRate" :min="0" :max="100" clearable placeholder="未采集留空" />
          </NFormItem>
          <NFormItem label="点赞数 (diggCount)" style="width: 160px">
            <NInputNumber v-model:value="metricsForm.diggCount" :min="0" clearable placeholder="未采集留空" />
          </NFormItem>
        </NSpace>
        <NSpace>
          <NFormItem label="评论数 (commentCount)" style="width: 160px">
            <NInputNumber v-model:value="metricsForm.commentCount" :min="0" clearable placeholder="未采集留空" />
          </NFormItem>
          <NFormItem label="分享数 (shareCount)" style="width: 160px">
            <NInputNumber v-model:value="metricsForm.shareCount" :min="0" clearable placeholder="未采集留空" />
          </NFormItem>
        </NSpace>
        <NFormItem label="复盘备注">
          <NInput v-model:value="metricsForm.note" type="textarea" :rows="2" placeholder="观众评论热点、流失节点观察…" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton size="small" @click="metricsModal = false">取消</NButton>
          <NButton size="small" type="primary" :loading="savingMetrics" @click="submitMetrics">保存指标</NButton>
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.toolbar-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.card-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}

.metric-box {
  background: var(--raised);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.metric-label {
  font-size: 11px;
  color: var(--text-3);
}

.metric-box strong {
  font-size: 14px;
  color: var(--text);
}

.metric-box strong.missing {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-3);
}

.json-pre {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-2);
}
</style>
