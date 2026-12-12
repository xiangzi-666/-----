<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  NAlert,
  NButton,
  NCard,
  NEmpty,
  NPopconfirm,
  NSelect,
  NSpace,
  NSpin,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  cleanupUnlinkedJobs,
  fetchReviewQueue,
  type CleanupUnlinkedResult,
  type ReviewQueueItem,
} from '../api/client';
import { useAppStore } from '../stores/app';
import ReviewDesk from '../components/review/ReviewDesk.vue';

const route = useRoute();
const router = useRouter();
const appStore = useAppStore();
const message = useMessage();

const loading = ref(false);
const error = ref<string | null>(null);
const queue = ref<ReviewQueueItem[]>([]);
const projectFilter = ref<string>('');
const selectedJobId = ref<string | null>(
  typeof route.query.job === 'string' ? route.query.job : null,
);
const unlinkedCount = ref(0);
const unlinkedCounts = ref<CleanupUnlinkedResult['counts'] | null>(null);
const cleaningUnlinked = ref(false);

async function loadQueue() {
  loading.value = true;
  error.value = null;
  try {
    const [res, dryRun] = await Promise.all([
      fetchReviewQueue(projectFilter.value || undefined),
      cleanupUnlinkedJobs({ dryRun: true, includeSucceeded: true }).catch(() => null),
    ]);
    queue.value = Array.isArray(res.items) ? res.items : [];
    unlinkedCount.value =
      dryRun?.counts?.total ?? (Array.isArray(dryRun?.candidateIds) ? dryRun.candidateIds.length : 0);
    unlinkedCounts.value = dryRun?.counts ?? null;
    if (
      (!selectedJobId.value || !queue.value.some((i) => i.jobId === selectedJobId.value)) &&
      queue.value.length > 0
    ) {
      selectedJobId.value = queue.value[0].jobId;
    }
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function handleCleanupUnlinked() {
  cleaningUnlinked.value = true;
  try {
    const res = await cleanupUnlinkedJobs({ includeSucceeded: true, dryRun: false });
    const deletedIds = Array.isArray(res?.deletedIds) ? res.deletedIds : [];
    if (selectedJobId.value && deletedIds.includes(selectedJobId.value)) {
      selectedJobId.value = null;
      const nextQuery = { ...route.query };
      delete nextQuery.job;
      void router.replace({ query: nextQuery });
    }
    message.success(`已清理 ${deletedIds.length} 条无项目归属历史任务`);
    await loadQueue();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    cleaningUnlinked.value = false;
  }
}

onMounted(() => {
  if (typeof route.query.project === 'string') {
    projectFilter.value = route.query.project;
  }
  void loadQueue();
});

watch(projectFilter, () => {
  void loadQueue();
});

const projectOptions = computed(() => {
  const map = new Map<string, string>();
  for (const item of queue.value) {
    if (item.projectId) {
      map.set(item.projectId, item.projectName ?? item.projectId.slice(0, 8));
    }
  }
  return [
    { label: '全部项目', value: '' },
    ...Array.from(map.entries()).map(([value, label]) => ({ label, value })),
  ];
});

function selectQueueItem(item: ReviewQueueItem) {
  selectedJobId.value = item.jobId;
  appStore.setContext({
    projectId: item.projectId,
    projectName: item.projectName,
    planId: item.versionId,
    planLabel: item.versionLabel,
  });
  void router.replace({
    query: {
      ...route.query,
      job: item.jobId,
      ...(projectFilter.value ? { project: projectFilter.value } : {}),
    },
  });
}

function handleJobCreated(newJobId: string) {
  if (newJobId) {
    selectedJobId.value = newJobId;
  }
  void loadQueue();
}

function techType(status: string): 'success' | 'error' | 'warning' {
  if (status === 'pass') return 'success';
  if (status === 'fail') return 'error';
  return 'warning';
}

function humanType(status: string): 'success' | 'error' | 'warning' {
  if (status === 'approved') return 'success';
  if (status === 'rejected') return 'error';
  return 'warning';
}
</script>

<template>
  <div class="page-shell-wide rv-layout">
    <!-- Left Column: Cross-Project Review Queue -->
    <NCard class="rv-queue-card" size="small" title="跨项目审片队列">
      <template #header-extra>
        <NSpace :size="6" align="center">
          <NTag size="tiny" :bordered="false">{{ queue.length }} 件</NTag>
          <NButton size="tiny" secondary :loading="loading" @click="loadQueue">
            刷新
          </NButton>
        </NSpace>
      </template>

      <NSpace vertical :size="10">
        <NSelect
          v-model:value="projectFilter"
          size="small"
          :options="projectOptions"
          placeholder="按项目筛选"
        />

        <NAlert v-if="unlinkedCount > 0" type="warning" :bordered="false" style="padding: 8px 10px">
          <div style="display: flex; flex-direction: column; gap: 6px">
            <span style="font-size: 12px">
              发现 {{ unlinkedCount }} 条无项目归属历史任务（未关联项目 ID
              <template v-if="unlinkedCounts">
                ：成功 {{ unlinkedCounts.succeeded }} / 失败 {{ unlinkedCounts.failed }}
              </template>
              ）
            </span>
            <div>
              <NPopconfirm @positive-click="handleCleanupUnlinked">
                <template #trigger>
                  <NButton size="tiny" type="warning" :loading="cleaningUnlinked">
                    清理无项目归属任务 ({{ unlinkedCount }})
                  </NButton>
                </template>
                确定永久清理这 {{ unlinkedCount }} 条无项目归属历史任务？（不会影响已关联项目的正式成片）
              </NPopconfirm>
            </div>
          </div>
        </NAlert>

        <NAlert v-if="error" type="error" :bordered="false">
          {{ error }}
        </NAlert>

        <NSpin :show="loading">
          <div v-if="queue.length" class="rv-list">
            <button
              v-for="item in queue"
              :key="item.jobId"
              type="button"
              class="rv-row"
              :class="{ active: selectedJobId === item.jobId }"
              @click="selectQueueItem(item)"
            >
              <div class="rv-row-top">
                <strong>{{ item.projectName ?? '未归属项目' }} · {{ item.versionLabel ?? '无版本' }}</strong>
                <span class="mono rv-batch">b{{ item.batch }}</span>
              </div>
              <div class="rv-row-sub">
                <span>{{ item.annotationCount }} 批注</span>
                <span v-if="item.updatedAt">
                  {{ new Date(item.updatedAt).toLocaleString('zh-CN', { hour12: false }) }}
                </span>
              </div>
              <NSpace :size="4" style="margin-top: 6px" wrap>
                <NTag size="tiny" :type="techType(item.techStatus)" :bordered="false">
                  技术:{{ item.technicalLabel }}
                </NTag>
                <NTag size="tiny" :type="humanType(item.humanStatus)" :bordered="false">
                  {{
                    item.humanStatus === 'approved'
                      ? '人工通过'
                      : item.humanStatus === 'rejected'
                        ? '人工驳回'
                        : '待审'
                  }}
                </NTag>
                <NTag v-if="item.blockerCount" size="tiny" type="error" :bordered="false">
                  {{ item.blockerCount }} 阻断
                </NTag>
              </NSpace>
            </button>
          </div>
          <NEmpty
            v-else
            size="small"
            description="暂无可审作品。完成一次正式生产后，成片会自动进入待审队列。"
          />
        </NSpin>
      </NSpace>
    </NCard>

    <!-- Right Column: Native Dark Review Desk -->
    <div class="rv-desk-col">
      <ReviewDesk
        v-if="selectedJobId"
        :job-id="selectedJobId"
        @job-created="handleJobCreated"
        @desk-loaded="() => {}"
      />
      <NCard v-else size="small">
        <NEmpty description="请在左侧队列选择一个成片进入审片台">
          <template #extra>
            <NText depth="3" style="font-size: 12px">
              或前往「项目中心」新建作品并提交制作。
            </NText>
          </template>
        </NEmpty>
      </NCard>
    </div>
  </div>
</template>

<style scoped>
.rv-layout {
  display: grid;
  grid-template-columns: 310px minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
  height: 100%;
  overflow: hidden;
  padding-bottom: 14px;
}

@media (max-width: 980px) {
  .rv-layout {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}

.rv-queue-card {
  height: 100%;
  overflow-y: scroll;
  scrollbar-gutter: stable;
}

.rv-desk-col {
  min-width: 0;
  height: 100%;
  overflow-y: scroll;
  scrollbar-gutter: stable;
}

.rv-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: calc(100vh - 200px);
  overflow-y: auto;
}

.rv-row {
  width: 100%;
  text-align: left;
  padding: 9px 10px;
  border-radius: 7px;
  border: 1px solid var(--line-soft);
  background: var(--raised);
  color: var(--text);
  cursor: pointer;
  transition: border-color 0.14s, background 0.14s;
}

.rv-row:hover {
  border-color: rgba(226, 169, 78, 0.45);
}

.rv-row.active {
  background: var(--accent-dim);
  border-color: var(--accent);
}

.rv-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12.5px;
}

.rv-batch {
  font-size: 11px;
  color: var(--text-3);
}

.rv-row-sub {
  margin-top: 3px;
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-3);
}
</style>
