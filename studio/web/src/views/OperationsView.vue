<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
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
  NSpin,
  NSwitch,
  NTabPane,
  NTabs,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  addOpsTopicLead,
  adoptOpsTopicLead,
  controlOpsSchedule,
  createOpsSchedule,
  deleteOpsMetricsRecord,
  deleteOpsPublishRecord,
  deleteOpsTopicLead,
  fetchJobs,
  fetchOpsOverview,
  fetchOpsSchedules,
  fetchOpsW0,
  fetchOpsW7,
  fetchOpsW8,
  recordManualPublish,
  recordOpsMetrics,
  triggerOpsW0Collect,
  triggerOpsW7Preflight,
  type JobRecord,
  type OpsMetricsEntry,
  type OpsOverviewPayload,
  type OpsPublishEntry,
  type OpsScheduleItem,
  type OpsSchedulesPayload,
  type OpsTopicLead,
  type OpsW0Candidate,
  type OpsW0Payload,
  type OpsW7Payload,
  type OpsW8Payload,
} from '../api/client';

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

onMounted(() => {
  void loadAll();
});

/* ==================== Tab 1: W0 选题线索池 ==================== */
const leadModal = ref(false);
const savingLead = ref(false);
const leadForm = reactive({
  topic: '',
  angle: '',
  source: 'manual',
  score: null as number | null,
  itemId: '',
  notes: '',
});

async function submitLead() {
  savingLead.value = true;
  try {
    await addOpsTopicLead({
      topic: leadForm.topic,
      angle: leadForm.angle,
      source: leadForm.source,
      score: leadForm.score,
      itemId: leadForm.itemId || undefined,
      notes: leadForm.notes,
    });
    leadModal.value = false;
    leadForm.topic = '';
    leadForm.angle = '';
    leadForm.source = 'manual';
    leadForm.score = null;
    leadForm.itemId = '';
    leadForm.notes = '';
    message.success('已添加选题线索');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingLead.value = false;
  }
}

const collectModal = ref(false);
const collectingW0 = ref(false);
const collectForm = reactive({
  source: 'manual' as 'douyin' | 'manual',
  count: 10,
  manualItemsText: '',
});

async function submitCollectW0() {
  collectingW0.value = true;
  try {
    const payload: Record<string, unknown> = {
      source: collectForm.source,
      count: collectForm.count,
    };
    if (collectForm.source === 'manual') {
      const lines = collectForm.manualItemsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      payload.items = lines.map((line, i) => ({ item_id: `manual-${Date.now()}-${i}`, title: line }));
    }
    const res = await triggerOpsW0Collect(payload);
    collectModal.value = false;
    message.success(`W0 采集任务已触发（状态：${String(res.task?.status ?? 'queued')}）`);
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    collectingW0.value = false;
  }
}

const adoptModal = ref(false);
const adoptingLead = ref(false);
const adoptForm = reactive({
  leadId: '' as string,
  title: '',
  angle: '',
  brief: '',
  script: '',
  autoPlan: false,
  planningMode: 'deterministic' as 'deterministic' | 'ai',
});

function openAdoptFromLead(lead: OpsTopicLead) {
  adoptForm.leadId = lead.id;
  adoptForm.title = lead.topic;
  adoptForm.angle = lead.angle ?? '';
  adoptForm.brief = lead.notes || (lead.angle ? `切入角度：${lead.angle}` : '');
  adoptForm.script = '';
  adoptForm.autoPlan = false;
  adoptModal.value = true;
}

function openAdoptFromCandidate(cand: OpsW0Candidate) {
  adoptForm.leadId = '';
  adoptForm.title = cand.topic;
  adoptForm.angle = cand.angle ?? '';
  adoptForm.brief = cand.angle ? `切入角度：${cand.angle}` : '';
  adoptForm.script = '';
  adoptForm.autoPlan = false;
  adoptModal.value = true;
}

async function submitAdopt() {
  adoptingLead.value = true;
  try {
    const res = await adoptOpsTopicLead({
      leadId: adoptForm.leadId || undefined,
      title: adoptForm.title,
      angle: adoptForm.angle,
      brief: adoptForm.brief,
      script: adoptForm.script || undefined,
      autoPlan: adoptForm.autoPlan && Boolean(adoptForm.script.trim()),
      planningMode: adoptForm.planningMode,
    });
    adoptModal.value = false;
    message.success(
      res.plan
        ? `已立项「${res.project.name}」并生成导演方案 v${res.plan.versionNo}`
        : `已采纳选题并创建项目「${res.project.name}」`,
    );
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    adoptingLead.value = false;
  }
}

/* ==================== Tab 2: 定时任务控制 ==================== */
const schedModal = ref(false);
const savingSched = ref(false);
const schedForm = reactive({
  workflow_id: 'W0',
  name: '每日 W0 选题采集',
  cron: '0 9 * * *',
  enabled: true,
});

const workflowOptions = [
  { label: 'W0 · 抖音采集与选题', value: 'W0' },
  { label: 'W8 · 作品数据回收', value: 'W8' },
  { label: 'W6 · 导演进化分析', value: 'W6' },
];

async function submitSchedule() {
  savingSched.value = true;
  try {
    await createOpsSchedule({
      workflow_id: schedForm.workflow_id,
      name: schedForm.name,
      cron: schedForm.cron,
      enabled: schedForm.enabled,
    });
    schedModal.value = false;
    message.success('已创建 Ops 定时任务');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingSched.value = false;
  }
}

async function handleScheduleAction(sched: OpsScheduleItem, action: 'pause' | 'resume' | 'run') {
  try {
    await controlOpsSchedule(sched.id, action);
    const label = action === 'pause' ? '已暂停' : action === 'resume' ? '已恢复' : '已触发立即执行';
    message.success(`定时任务「${sched.name}」${label}`);
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

/* ==================== Tab 3: W7 人工发布台账 ==================== */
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
    await loadAll();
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
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    runningPreflight.value = false;
  }
}

/* ==================== Tab 4: W8 运营反馈指标 ==================== */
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
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingMetrics.value = false;
  }
}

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

function openProjectWorkbench(projectId: string) {
  void router.push(`/projects/${encodeURIComponent(projectId)}/workbench`);
}

function publishTagType(status: string): 'default' | 'success' | 'warning' | 'error' {
  if (status === 'published') return 'success';
  if (status === 'pending_manual') return 'warning';
  if (status === 'failed' || status === 'cancelled') return 'error';
  return 'default';
}

async function handleDeleteLead(id: string) {
  try {
    await deleteOpsTopicLead(id);
    if (w0Data.value) {
      w0Data.value = { ...w0Data.value, leads: w0Data.value.leads.filter((x) => x.id !== id) };
    }
    message.success('选题线索已删除');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleDeletePublish(id: string) {
  try {
    await deleteOpsPublishRecord(id);
    if (w7Data.value) {
      w7Data.value = { ...w7Data.value, entries: w7Data.value.entries.filter((x) => x.id !== id) };
    }
    message.success('发布台账记录已删除');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleDeleteMetrics(id: string) {
  try {
    await deleteOpsMetricsRecord(id);
    if (w8Data.value) {
      w8Data.value = { ...w8Data.value, entries: w8Data.value.entries.filter((x) => x.id !== id) };
    }
    message.success('运营指标记录已删除');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}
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
        <!-- ==================== Tab 1: W0 选题线索池 ==================== -->
        <NTabPane name="w0" tab="W0 选题线索池">
          <div class="toolbar-row">
            <NSpace>
              <NButton type="primary" size="small" @click="leadModal = true">+ 新增选题线索</NButton>
              <NButton size="small" secondary :disabled="!opsReady" @click="collectModal = true">
                触发 Ops W0 采集
              </NButton>
            </NSpace>
            <NText depth="3" style="font-size: 12px">
              {{ w0Data?.opsAvailable ? '已同步 Ops W0 采集结果' : `Ops W0 读取来源：${w0Data?.opsSource ?? 'offline'}（本地 Studio 线索始终可用）` }}
            </NText>
          </div>

          <div class="section-heading">Studio 选题线索（ops_topic_leads）</div>
          <NEmpty
            v-if="!w0Data?.leads?.length"
            description="暂无本地选题线索 — 点击「新增选题线索」记录灵感或外部采集选题"
            style="margin: 24px 0"
          />
          <div v-else class="card-stack">
            <NCard v-for="lead in w0Data.leads" :key="lead.id" size="small" :title="lead.topic">
              <template #header-extra>
                <NSpace :size="6">
                  <NTag size="tiny" :bordered="false" type="info">{{ lead.source }}</NTag>
                  <NTag v-if="lead.score !== null && lead.score !== undefined" size="tiny" :bordered="false">
                    评分 {{ lead.score }}
                  </NTag>
                  <NButton
                    v-if="lead.adoptedProjectId"
                    size="tiny"
                    type="success"
                    secondary
                    @click="openProjectWorkbench(lead.adoptedProjectId)"
                  >
                    打开已立项工作台
                  </NButton>
                  <NButton v-else size="tiny" type="primary" secondary @click="openAdoptFromLead(lead)">
                    采纳立项
                  </NButton>
                  <NPopconfirm @positive-click="handleDeleteLead(lead.id)">
                    <template #trigger>
                      <NButton size="tiny" quaternary type="error">删除</NButton>
                    </template>
                    确定删除此选题线索？
                  </NPopconfirm>
                </NSpace>
              </template>
              <div class="meta-line">
                <span v-if="lead.angle">切入角度：{{ lead.angle }}</span>
                <span v-if="lead.itemId">关联视频 ID：{{ lead.itemId }}</span>
                <span>更新：{{ formatTime(lead.updatedAt) }}</span>
              </div>
              <NText v-if="lead.notes" depth="2" style="font-size: 12.5px; display: block; margin-top: 6px">
                {{ lead.notes }}
              </NText>
            </NCard>
          </div>

          <div class="section-heading" style="margin-top: 18px">Ops W0 候选选题（06_n8n调度）</div>
          <NEmpty
            v-if="!w0Data?.w0Candidates?.length"
            description="暂无 Ops W0 候选记录"
            style="margin: 18px 0"
          />
          <div v-else class="card-stack">
            <NCard v-for="cand in w0Data.w0Candidates" :key="cand.id" size="small" :title="cand.topic || '未命名候选'">
              <template #header-extra>
                <NSpace :size="6">
                  <NTag size="tiny" :bordered="false">{{ cand.provenance }}</NTag>
                  <NTag v-if="cand.score !== null" size="tiny" type="info" :bordered="false">评分 {{ cand.score }}</NTag>
                  <NButton
                    v-if="cand.createdProjectId"
                    size="tiny"
                    type="success"
                    secondary
                    @click="openProjectWorkbench(cand.createdProjectId)"
                  >
                    查看 W0 项目
                  </NButton>
                  <NButton size="tiny" type="primary" secondary @click="openAdoptFromCandidate(cand)">
                    采纳为 Studio 项目
                  </NButton>
                </NSpace>
              </template>
              <div class="meta-line">
                <span>W0 任务：{{ cand.taskId.slice(0, 8) }}（{{ cand.taskStatus }}）</span>
                <span v-if="cand.angle">角度：{{ cand.angle }}</span>
                <span>时间：{{ formatTime(cand.createdAt) }}</span>
              </div>
            </NCard>
          </div>
        </NTabPane>

        <!-- ==================== Tab 2: 定时任务控制 ==================== -->
        <NTabPane name="schedules" tab="定时任务控制">
          <NAlert
            v-if="schedulesData && !schedulesData.available"
            type="warning"
            title="Ops 定时调度服务当前不可达"
            style="margin-bottom: 12px"
          >
            {{ schedulesData.reason || '请确认 06_n8n调度/orchestrator/server.mjs 已在 8788 启动且 ops.token 可读。' }}
          </NAlert>

          <div class="toolbar-row">
            <NButton type="primary" size="small" :disabled="!schedulesData?.available" @click="schedModal = true">
              + 新建定时任务
            </NButton>
            <NText depth="3" style="font-size: 12px">
              定时开关直接代理 Ops 8788（/internal/ops/schedules），不在 Studio 另存第二套调度状态
            </NText>
          </div>

          <NEmpty
            v-if="!schedulesData?.schedules?.length"
            description="暂无定时任务"
            style="margin: 28px 0"
          />
          <div v-else class="card-stack">
            <NCard v-for="sched in schedulesData.schedules" :key="sched.id" size="small" :title="sched.name">
              <template #header-extra>
                <NSpace :size="6">
                  <NTag size="tiny" type="info" :bordered="false">{{ sched.workflow_id }}</NTag>
                  <NTag size="tiny" :type="sched.enabled ? 'success' : 'warning'" :bordered="false">
                    {{ sched.enabled ? '已启用' : '已暂停' }}
                  </NTag>
                  <NButton
                    v-if="sched.enabled"
                    size="tiny"
                    secondary
                    @click="handleScheduleAction(sched, 'pause')"
                  >
                    暂停
                  </NButton>
                  <NButton
                    v-else
                    size="tiny"
                    type="primary"
                    secondary
                    @click="handleScheduleAction(sched, 'resume')"
                  >
                    恢复
                  </NButton>
                  <NButton size="tiny" type="info" secondary @click="handleScheduleAction(sched, 'run')">
                    立即触发
                  </NButton>
                </NSpace>
              </template>
              <div class="meta-line">
                <span>Cron：<code>{{ sched.cron }}</code></span>
                <span>时区：{{ sched.timezone ?? 'Asia/Shanghai' }}</span>
                <span>上次运行：{{ formatTime(sched.last_run_at) }}</span>
                <span>下次运行：{{ formatTime(sched.next_run_at) }}</span>
              </div>
            </NCard>
          </div>
        </NTabPane>

        <!-- ==================== Tab 3: W7 人工发布台账 ==================== -->
        <NTabPane name="w7" tab="W7 人工发布台账">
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
        </NTabPane>

        <!-- ==================== Tab 4: W8 运营反馈指标 ==================== -->
        <NTabPane name="w8" tab="W8 运营反馈指标">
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
        </NTabPane>
      </NTabs>
    </NSpin>

    <!-- ==================== Modals ==================== -->
    <NModal v-model:show="leadModal" preset="card" title="新增选题线索" style="width: 520px; max-width: 94vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="选题主题（必填）">
          <NInput v-model:value="leadForm.topic" placeholder="如：下雨天邮差把伞借给流浪猫" />
        </NFormItem>
        <NFormItem label="切入角度 / 叙事方向">
          <NInput v-model:value="leadForm.angle" placeholder="如：无对白微动作转折，突出像素雨景层次" />
        </NFormItem>
        <NSpace>
          <NFormItem label="来源" style="width: 180px">
            <NInput v-model:value="leadForm.source" placeholder="manual / douyin_fav" />
          </NFormItem>
          <NFormItem label="参考评分（可选）" style="width: 160px">
            <NInputNumber v-model:value="leadForm.score" clearable style="width: 100%" />
          </NFormItem>
          <NFormItem label="视频 ID（可选）" style="width: 140px">
            <NInput v-model:value="leadForm.itemId" placeholder="item_id" />
          </NFormItem>
        </NSpace>
        <NFormItem label="备注">
          <NInput v-model:value="leadForm.notes" type="textarea" :rows="3" placeholder="选题观察、对标作品细节…" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton size="small" @click="leadModal = false">取消</NButton>
          <NButton size="small" type="primary" :loading="savingLead" @click="submitLead">保存线索</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="collectModal" preset="card" title="触发 Ops W0 采集" style="width: 520px; max-width: 94vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="采集模式">
          <NSelect
            v-model:value="collectForm.source"
            :options="[
              { label: '抖音本人作品+收藏（需 8120 已登录）', value: 'douyin' },
              { label: '人工素材清单注入 W0（不依赖 8120 登录）', value: 'manual' },
            ]"
          />
        </NFormItem>
        <NFormItem v-if="collectForm.source === 'douyin'" label="采集条数上限">
          <NInputNumber v-model:value="collectForm.count" :min="1" :max="30" />
        </NFormItem>
        <NFormItem v-else label="人工素材条目（每行一条主题）">
          <NInput
            v-model:value="collectForm.manualItemsText"
            type="textarea"
            :rows="4"
            placeholder="巷口老面馆清晨出摊&#10;失物招领箱里的旧怀表"
          />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton size="small" @click="collectModal = false">取消</NButton>
          <NButton size="small" type="primary" :loading="collectingW0" @click="submitCollectW0">触发 W0</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="adoptModal" preset="card" title="采纳选题并立项" style="width: 560px; max-width: 94vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="项目名称">
          <NInput v-model:value="adoptForm.title" />
        </NFormItem>
        <NFormItem label="立项简介">
          <NInput v-model:value="adoptForm.brief" type="textarea" :rows="2" />
        </NFormItem>
        <NFormItem label="初始剧本/故事（可选，填写后可一键自动生成导演方案）">
          <NInput
            v-model:value="adoptForm.script"
            type="textarea"
            :rows="4"
            placeholder="例如：邮差伊莱走进清晨的院落，停下脚步把信放进信箱。"
          />
        </NFormItem>
        <NFormItem v-if="adoptForm.script.trim()" label="同时自动编排导演方案（orchestrateStoryPlan）">
          <NSpace align="center">
            <NSwitch v-model:value="adoptForm.autoPlan" />
            <NSelect
              v-if="adoptForm.autoPlan"
              v-model:value="adoptForm.planningMode"
              size="tiny"
              style="width: 180px"
              :options="[
                { label: '确定性规则规划', value: 'deterministic' },
                { label: '绑定 AI 导演规划', value: 'ai' },
              ]"
            />
          </NSpace>
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton size="small" @click="adoptModal = false">取消</NButton>
          <NButton size="small" type="primary" :loading="adoptingLead" @click="submitAdopt">确认立项</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="schedModal" preset="card" title="新建 Ops 定时任务" style="width: 480px; max-width: 94vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="工作流">
          <NSelect v-model:value="schedForm.workflow_id" :options="workflowOptions" />
        </NFormItem>
        <NFormItem label="任务名称">
          <NInput v-model:value="schedForm.name" />
        </NFormItem>
        <NFormItem label="5 段 Cron 表达式（分 时 日 月 周，Asia/Shanghai）">
          <NInput v-model:value="schedForm.cron" placeholder="0 9 * * *" />
        </NFormItem>
        <NFormItem label="创建后立即启用">
          <NSwitch v-model:value="schedForm.enabled" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton size="small" @click="schedModal = false">取消</NButton>
          <NButton size="small" type="primary" :loading="savingSched" @click="submitSchedule">创建定时</NButton>
        </NSpace>
      </template>
    </NModal>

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
