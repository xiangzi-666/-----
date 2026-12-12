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
  NModal,
  NPopconfirm,
  NSelect,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  deleteOpsPublishRecord,
  recordManualPublish,
  triggerOpsW7Preflight,
  type OpsW7Payload,
} from '../../api/client';

defineProps<{
  w7Data: OpsW7Payload | null;
  opsReady: boolean;
  douyinOnline: boolean;
  jobOptions: Array<{ label: string; value: string }>;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'publish-deleted', id: string): void;
}>();

const message = useMessage();

function formatTime(iso?: string | null) {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}

function publishTagType(status: string): 'default' | 'success' | 'warning' | 'error' {
  if (status === 'published') return 'success';
  if (status === 'pending_manual') return 'warning';
  if (status === 'failed' || status === 'cancelled') return 'error';
  return 'default';
}

const publishModal = ref(false);
const savingPublish = ref(false);
const publishForm = reactive({
  jobId: null as string | null,
  manualJobId: '',
  title: '',
  platformItemId: '',
  publishUrl: '',
  status: 'published',
  notes: '',
});

const publishStatusOptions = [
  { label: '已人工发布 (published)', value: 'published' },
  { label: '待人工发布 (pending_manual)', value: 'pending_manual' },
  { label: '已取消 (cancelled)', value: 'cancelled' },
];

async function submitManualPublish() {
  const jobId = (publishForm.jobId || publishForm.manualJobId).trim();
  savingPublish.value = true;
  try {
    await recordManualPublish({
      jobId,
      title: publishForm.title || undefined,
      platformItemId: publishForm.platformItemId || undefined,
      publishUrl: publishForm.publishUrl || undefined,
      status: publishForm.status,
      notes: publishForm.notes || undefined,
    });
    publishModal.value = false;
    publishForm.jobId = null;
    publishForm.manualJobId = '';
    publishForm.title = '';
    publishForm.platformItemId = '';
    publishForm.publishUrl = '';
    publishForm.status = 'published';
    publishForm.notes = '';
    message.success('已记录人工发布台账（method=manual_backfill, cliAutoPublish=false）');
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingPublish.value = false;
  }
}

const preflightModal = ref(false);
const runningPreflight = ref(false);
const preflightForm = reactive({
  jobId: null as string | null,
  manualJobId: '',
  title: '',
  description: '',
});

async function submitPreflight() {
  const jobId = (preflightForm.jobId || preflightForm.manualJobId).trim();
  runningPreflight.value = true;
  try {
    const res = await triggerOpsW7Preflight({
      jobId,
      title: preflightForm.title || undefined,
      description: preflightForm.description || undefined,
    });
    preflightModal.value = false;
    message.success(`W7 平台预检已执行（状态：${String(res.task?.status ?? 'waiting_approval')}）`);
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    runningPreflight.value = false;
  }
}

async function handleDeletePublish(id: string) {
  try {
    await deleteOpsPublishRecord(id);
    emit('publish-deleted', id);
    message.success('发布台账记录已删除');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
  <div>
    <NAlert type="info" title="官方 CLI 1.0.12 不支持自动投稿（501 UNSUPPORTED_CAPABILITY）" style="margin-bottom: 12px">
      成片须由创作者在抖音创作者平台/官方渠道人工发布，并在此登记平台作品 ID、链接与 AI 标识声明；系统绝不伪造自动投稿成功回执。
    </NAlert>

    <div class="toolbar-row">
      <NSpace>
        <NButton type="primary" size="small" @click="publishModal = true">+ 登记人工发布回填</NButton>
        <NButton
          size="small"
          secondary
          :disabled="!opsReady || !douyinOnline"
          @click="preflightModal = true"
        >
          触发 W7 平台预检（Ops + 8120）
        </NButton>
      </NSpace>
      <NText depth="3" style="font-size: 12px">
        已合并 Studio 台账（{{ w7Data?.entries?.length ?? 0 }}）、Ops records.jsonl（{{ w7Data?.jsonlRecords?.length ?? 0 }}）与 W7 任务
      </NText>
    </div>

    <div class="section-heading">Studio 权威人工发布台账（ops_publish_ledger）</div>
    <NEmpty
      v-if="!w7Data?.entries?.length"
      description="暂无人工发布台账记录"
      style="margin: 22px 0"
    />
    <div v-else class="card-stack">
      <NCard v-for="entry in w7Data.entries" :key="entry.id" size="small" :title="entry.title">
        <template #header-extra>
          <NSpace :size="6">
            <NTag size="tiny" :type="publishTagType(entry.status)" :bordered="false">{{ entry.status }}</NTag>
            <NTag size="tiny" :bordered="false">{{ entry.method }}</NTag>
            <NTag size="tiny" :type="entry.cliAutoPublish ? 'warning' : 'default'" :bordered="false">
              cliAutoPublish={{ entry.cliAutoPublish }}
            </NTag>
            <NTag v-if="entry.aiLabel" size="tiny" type="info" :bordered="false">AI 生成内容标识</NTag>
            <NPopconfirm @positive-click="handleDeletePublish(entry.id)">
              <template #trigger>
                <NButton size="tiny" quaternary type="error">删除</NButton>
              </template>
              确定删除此发布台账记录？
            </NPopconfirm>
          </NSpace>
        </template>
        <div class="meta-line">
          <span>Job：<code>{{ entry.jobId }}</code></span>
          <span v-if="entry.platformItemId">平台作品 ID：<code>{{ entry.platformItemId }}</code></span>
          <span v-if="entry.publishUrl">链接：{{ entry.publishUrl }}</span>
          <span>发布时间：{{ formatTime(entry.publishedAt) }}</span>
        </div>
        <NText v-if="entry.notes" depth="2" style="font-size: 12px; display: block; margin-top: 6px">
          备注：{{ entry.notes }}
        </NText>
      </NCard>
    </div>

    <NCollapse v-if="w7Data?.jsonlRecords?.length || w7Data?.w7Tasks?.length" style="margin-top: 16px">
      <NCollapseItem title="查看 Ops W7 历史记录（records.jsonl 与 W7 任务）" name="w7-ops">
        <pre class="json-pre">{{ JSON.stringify({ jsonlRecords: w7Data?.jsonlRecords ?? [], w7Tasks: w7Data?.w7Tasks ?? [] }, null, 2) }}</pre>
      </NCollapseItem>
    </NCollapse>

    <NModal v-model:show="publishModal" preset="card" title="登记人工发布回填" style="width: 540px; max-width: 94vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="选择已生产任务（jobId）">
          <NSelect
            v-model:value="publishForm.jobId"
            :options="jobOptions"
            clearable
            filterable
            placeholder="从任务列表选择，或在下方手动输入 UUID"
          />
        </NFormItem>
        <NFormItem v-if="!publishForm.jobId" label="手动填写 jobId">
          <NInput v-model:value="publishForm.manualJobId" placeholder="输入存在的 job UUID" />
        </NFormItem>
        <NFormItem label="作品发布标题">
          <NInput v-model:value="publishForm.title" placeholder="发布到抖音时使用的标题" />
        </NFormItem>
        <NSpace>
          <NFormItem label="平台作品 ID（item_id）" style="width: 240px">
            <NInput v-model:value="publishForm.platformItemId" placeholder="抖音作品 item_id" />
          </NFormItem>
          <NFormItem label="台账状态" style="width: 220px">
            <NSelect v-model:value="publishForm.status" :options="publishStatusOptions" />
          </NFormItem>
        </NSpace>
        <NFormItem label="平台发布链接（可选）">
          <NInput v-model:value="publishForm.publishUrl" placeholder="https://www.douyin.com/video/..." />
        </NFormItem>
        <NFormItem label="备注（含 AI 生成声明确认等）">
          <NInput v-model:value="publishForm.notes" type="textarea" :rows="2" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton size="small" @click="publishModal = false">取消</NButton>
          <NButton size="small" type="primary" :loading="savingPublish" @click="submitManualPublish">保存台账</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="preflightModal" preset="card" title="触发 Ops W7 平台预检" style="width: 500px; max-width: 94vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="选择已成片任务（jobId）">
          <NSelect v-model:value="preflightForm.jobId" :options="jobOptions" clearable filterable />
        </NFormItem>
        <NFormItem v-if="!preflightForm.jobId" label="或手动填写 jobId">
          <NInput v-model:value="preflightForm.manualJobId" />
        </NFormItem>
        <NFormItem label="预检标题">
          <NInput v-model:value="preflightForm.title" placeholder="像素动画短片" />
        </NFormItem>
        <NFormItem label="文案描述">
          <NInput v-model:value="preflightForm.description" type="textarea" :rows="2" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton size="small" @click="preflightModal = false">取消</NButton>
          <NButton size="small" type="primary" :loading="runningPreflight" @click="submitPreflight">执行预检</NButton>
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

.section-heading {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
  margin: 4px 0 8px;
}

.card-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.meta-line {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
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
