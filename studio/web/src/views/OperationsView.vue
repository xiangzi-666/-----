<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  NAlert,
  NButton,
  NCard,
  NSpace,
  NSpin,
  NTabPane,
  NTabs,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  fetchJobs,
  fetchOpsOverview,
  fetchOpsSchedules,
  fetchOpsW0,
  fetchOpsW7,
  fetchOpsW8,
  type JobRecord,
  type OpsOverviewPayload,
  type OpsSchedulesPayload,
  type OpsW0Payload,
  type OpsW7Payload,
  type OpsW8Payload,
} from '../api/client';
import OpsTopicLeadsTab from '../components/operations/OpsTopicLeadsTab.vue';
import OpsSchedulesTab from '../components/operations/OpsSchedulesTab.vue';
import OpsPublishTab from '../components/operations/OpsPublishTab.vue';
import OpsMetricsTab from '../components/operations/OpsMetricsTab.vue';

const router = useRouter();
const message = useMessage();

const loading = ref(false);
const activeTab = ref<'w0' | 'schedules' | 'w7' | 'w8'>('w0');

const overview = ref<OpsOverviewPayload | null>(null);
const w0Data = ref<OpsW0Payload | null>(null);
const schedulesData = ref<OpsSchedulesPayload | null>(null);
const w7Data = ref<OpsW7Payload | null>(null);
const w8Data = ref<OpsW8Payload | null>(null);
const recentJobs = ref<JobRecord[]>([]);

const opsReady = computed(() => Boolean(overview.value?.ops?.ready));
const opsOnline = computed(() => Boolean(overview.value?.ops?.online));
const douyinOnline = computed(() => Boolean(overview.value?.douyin?.online));

const jobOptions = computed(() =>
  recentJobs.value.map((j) => ({
    label: `${j.id.slice(0, 8)} · ${j.status} · ${j.input?.brief?.slice(0, 26) || '无简介'}`,
    value: j.id,
  })),
);

const ledgerOptions = computed(() =>
  (w7Data.value?.entries ?? []).map((e) => ({
    label: `${e.title} · ${e.platformItemId || e.jobId.slice(0, 8)}`,
    value: e.id,
  })),
);

async function loadAll() {
  loading.value = true;
  try {
    const [ov, w0, sched, w7, w8, jobs] = await Promise.all([
      fetchOpsOverview(),
      fetchOpsW0(),
      fetchOpsSchedules(),
      fetchOpsW7(),
      fetchOpsW8(),
      fetchJobs().catch(() => [] as JobRecord[]),
    ]);
    overview.value = ov;
    w0Data.value = w0;
    schedulesData.value = sched;
    w7Data.value = w7;
    w8Data.value = w8;
    recentJobs.value = jobs;
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    loading.value = false;
  }
}

function openProjectWorkbench(projectId: string) {
  void router.push(`/projects/${encodeURIComponent(projectId)}/workbench`);
}

function onLeadDeleted(id: string) {
  if (w0Data.value) {
    w0Data.value = { ...w0Data.value, leads: w0Data.value.leads.filter((x) => x.id !== id) };
  }
}

function onPublishDeleted(id: string) {
  if (w7Data.value) {
    w7Data.value = { ...w7Data.value, entries: w7Data.value.entries.filter((x) => x.id !== id) };
  }
}

function onMetricsDeleted(id: string) {
  if (w8Data.value) {
    w8Data.value = { ...w8Data.value, entries: w8Data.value.entries.filter((x) => x.id !== id) };
  }
}

onMounted(() => {
  void loadAll();
});
</script>

<template>
  <div class="page-shell">
    <div class="fixed-page-header">
      <div class="page-head">
        <div>
          <h2 class="page-title">选题线索 · 定时调度 · 人工发布与运营反馈</h2>
          <NText depth="3" style="font-size: 12.5px">
            W0 选题线索池 → 采纳立项 → 定时任务控制 → W7 人工发布台账 → W8 指标回收（缺失指标保留 null）
          </NText>
        </div>
        <NSpace>
          <NTag size="small" :bordered="false" :type="opsReady ? 'success' : opsOnline ? 'warning' : 'error'">
            Ops 8788：{{ opsReady ? '就绪' : opsOnline ? '令牌未配置/受限' : '离线' }}
          </NTag>
          <NTag size="small" :bordered="false" :type="douyinOnline ? 'success' : 'warning'">
            抖音 CLI 8120：{{ douyinOnline ? `在线 v${overview?.douyin?.cliVersion ?? '1.0.12'}` : '离线' }}
          </NTag>
          <NButton size="small" secondary :loading="loading" @click="loadAll">刷新状态</NButton>
        </NSpace>
      </div>

      <!-- Top honest status & capability bar -->
      <NCard size="small" class="status-bar-card">
        <div class="status-grid">
          <div class="status-cell">
            <div class="status-label">Ops 调度服务（8788）</div>
            <div class="status-val">
              <NTag size="tiny" :type="opsReady ? 'success' : opsOnline ? 'warning' : 'error'" :bordered="false">
                {{ opsReady ? '已连接且令牌有效' : opsOnline ? '在线但未认证' : '未启动 / 不可达' }}
              </NTag>
              <NText depth="3" style="font-size: 11.5px; margin-left: 6px">
                {{ overview?.ops?.reason || overview?.ops?.url || 'http://127.0.0.1:8788' }}
              </NText>
            </div>
          </div>

          <div class="status-cell">
            <div class="status-label">Douyin Open CLI 服务（8120）</div>
            <div class="status-val">
              <NSpace :size="4" wrap>
                <NTag size="tiny" :type="douyinOnline ? 'success' : 'default'" :bordered="false">
                  auth: {{ overview?.douyin?.capabilities?.auth ?? 'offline' }}
                </NTag>
                <NTag size="tiny" :type="douyinOnline ? 'success' : 'default'" :bordered="false">
                  videosList: {{ overview?.douyin?.capabilities?.videosList ?? 'offline' }}
                </NTag>
                <NTag size="tiny" :type="douyinOnline ? 'success' : 'default'" :bordered="false">
                  favorites: {{ overview?.douyin?.capabilities?.favorites ?? 'offline' }}
                </NTag>
                <NTag size="tiny" type="error" :bordered="false">
                  publishConfirm: 501 不支持
                </NTag>
                <NTag size="tiny" type="error" :bordered="false">
                  search: 501 不支持
                </NTag>
              </NSpace>
            </div>
          </div>

          <div class="status-cell">
            <div class="status-label">Studio 运营台账统计</div>
            <div class="status-val">
              <NSpace :size="6">
                <NTag size="tiny" type="info" :bordered="false">线索 {{ overview?.counts?.leads ?? 0 }}</NTag>
                <NTag size="tiny" type="info" :bordered="false">发布台账 {{ overview?.counts?.publishLedger ?? 0 }}</NTag>
                <NTag size="tiny" type="info" :bordered="false">指标反馈 {{ overview?.counts?.metricsFeedback ?? 0 }}</NTag>
              </NSpace>
            </div>
          </div>
        </div>

        <NAlert type="warning" style="margin-top: 10px" :show-icon="true">
          {{ overview?.douyin?.limitationNote || 'douyin-open-cli 1.0.12 不支持 upload/publish 与全网 search（返回 501 UNSUPPORTED_CAPABILITY），发布须人工完成并回填台账' }}
        </NAlert>
      </NCard>
    </div>

    <NSpin :show="loading" class="fixed-spin">
      <NTabs v-model:value="activeTab" type="line" class="fixed-tabs">
        <NTabPane name="w0" tab="W0 选题线索池">
          <OpsTopicLeadsTab
            :w0-data="w0Data"
            :ops-ready="opsReady"
            @refresh="loadAll"
            @open-project="openProjectWorkbench"
            @lead-deleted="onLeadDeleted"
          />
        </NTabPane>

        <NTabPane name="schedules" tab="定时任务控制">
          <OpsSchedulesTab :schedules-data="schedulesData" @refresh="loadAll" />
        </NTabPane>

        <NTabPane name="w7" tab="W7 人工发布台账">
          <OpsPublishTab
            :w7-data="w7Data"
            :ops-ready="opsReady"
            :douyin-online="douyinOnline"
            :job-options="jobOptions"
            @refresh="loadAll"
            @publish-deleted="onPublishDeleted"
          />
        </NTabPane>

        <NTabPane name="w8" tab="W8 运营反馈指标">
          <OpsMetricsTab
            :w8-data="w8Data"
            :job-options="jobOptions"
            :ledger-options="ledgerOptions"
            @refresh="loadAll"
            @metrics-deleted="onMetricsDeleted"
          />
        </NTabPane>
      </NTabs>
    </NSpin>
  </div>
</template>

<style scoped>
.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0 0 2px;
  font-size: 18px;
  font-weight: 650;
}

.status-bar-card {
  border-color: #272c33;
}

.status-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
}

.status-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.status-label {
  font-size: 11.5px;
  color: var(--text-3);
}

.status-val {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
}
</style>
