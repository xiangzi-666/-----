<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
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
  activateKnowledgeRule,
  analyzeKnowledgeReference,
  createKnowledgeCase,
  createKnowledgeExperiment,
  createKnowledgeRule,
  createManualKnowledgeReference,
  decideKnowledgeExperiment,
  deleteKnowledgeCase,
  deleteKnowledgeReference,
  deleteKnowledgeRule,
  fetchJobs,
  fetchKnowledgeCases,
  fetchKnowledgeExperiments,
  fetchKnowledgeReferences,
  fetchKnowledgeRules,
  fetchKnowledgeSummary,
  fetchProjects,
  fetchResources,
  optimizeKnowledge,
  retrieveKnowledge,
  rollbackKnowledgeRule,
  updateKnowledgeCase,
  type JobRecord,
  type KnowledgeCaseItem,
  type KnowledgeExperimentItem,
  type KnowledgeRetrievalResult,
  type KnowledgeRuleItem,
  type KnowledgeStage,
  type KnowledgeSummaryPayload,
  type OptimizationSuggestionPayload,
  type ProjectSummary,
  type ReferenceAnalysisItem,
  type ResourceItem,
} from '../api/client';

const router = useRouter();
const message = useMessage();

const loading = ref(false);
const activeTab = ref<'references' | 'cases' | 'rules' | 'experiments'>('references');

const summary = ref<KnowledgeSummaryPayload | null>(null);
const references = ref<ReferenceAnalysisItem[]>([]);
const cases = ref<KnowledgeCaseItem[]>([]);
const rules = ref<KnowledgeRuleItem[]>([]);
const experiments = ref<KnowledgeExperimentItem[]>([]);
const imageResources = ref<ResourceItem[]>([]);
const recentJobs = ref<JobRecord[]>([]);
const projects = ref<ProjectSummary[]>([]);

const stageOptions = [
  { label: '全部阶段', value: 'all' },
  { label: '编剧 (script)', value: 'script' },
  { label: '导演 (director)', value: 'director' },
  { label: '美术视觉 (visual)', value: 'visual' },
  { label: '声音配音 (audio)', value: 'audio' },
  { label: '评审质检 (review)', value: 'review' },
];

const stageValueOptions = stageOptions.filter((o) => o.value !== 'all');

const caseStatusOptions = [
  { label: '全部状态', value: 'all' },
  { label: '草稿 (draft)', value: 'draft' },
  { label: '已验证 (verified)', value: 'verified' },
  { label: '已归档 (archived)', value: 'archived' },
];

const ruleStatusOptions = [
  { label: '全部状态', value: 'all' },
  { label: '草稿 (draft)', value: 'draft' },
  { label: '已激活 (active)', value: 'active' },
  { label: '已回滚 (rolled_back)', value: 'rolled_back' },
];

const optimizerReady = computed(() => Boolean(summary.value?.optimizer?.ready));
const fallbackReviewerReady = computed(() => Boolean(summary.value?.fallbackReviewer?.ready));

const modelBannerType = computed<'success' | 'warning' | 'info'>(() => {
  if (optimizerReady.value) return 'success';
  if (fallbackReviewerReady.value) return 'info';
  return 'warning';
});

const modelBannerTitle = computed(() => {
  const opt = summary.value?.optimizer;
  if (opt?.ready) {
    return `optimizer 模型就绪：${opt.modelName ?? opt.modelId}（${opt.providerName ?? '已绑定'}）`;
  }
  if (fallbackReviewerReady.value) {
    const rev = summary.value?.fallbackReviewer;
    return `optimizer 未就绪，参考拆解将回退 video_reviewer（${rev?.modelName ?? rev?.modelId}）；优化建议当前使用确定性启发模式`;
  }
  return 'optimizer 与 video_reviewer 均未就绪 — 当前仅支持手动导入外部 Gemini 拆解笔记与启发式建议';
});

const modelBannerDetail = computed(() => {
  const opt = summary.value?.optimizer;
  if (opt?.ready) {
    return opt.imageInput
      ? '支持参考关键帧多模态拆解、结构化优化假设与按需规则检索。'
      : '当前模型为纯文本模式（无 imageInput）：关键帧图像拆解请先改绑多模态模型，或使用手动导入外部拆解。';
  }
  const reason = opt?.reasons?.join('；') || '未绑定或未通过能力探测';
  return `${reason}。注意：本工作台不会在无模型时伪造 AI 拆解结论，您仍可人工导入外部拆解、沉淀案例与规则并运行 A/B 对照实验。`;
});

async function loadAll() {
  loading.value = true;
  try {
    const [sum, refs, cs, rls, exps, resList, jobList, projList] = await Promise.all([
      fetchKnowledgeSummary(),
      fetchKnowledgeReferences(),
      fetchKnowledgeCases(),
      fetchKnowledgeRules(),
      fetchKnowledgeExperiments(),
      fetchResources('all').catch(() => [] as ResourceItem[]),
      fetchJobs().catch(() => [] as JobRecord[]),
      fetchProjects().catch(() => [] as ProjectSummary[]),
    ]);
    summary.value = sum;
    references.value = refs;
    cases.value = cs;
    rules.value = rls;
    experiments.value = exps;
    imageResources.value = resList.filter(
      (r) => Boolean(r.uploaded) && Boolean(r.suffix && /\.(png|jpe?g|webp|gif)$/i.test(r.suffix)),
    );
    recentJobs.value = jobList;
    projects.value = projList;
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadAll();
});

/* ==================== Tab 1: 参考拆解 ==================== */
const manualRefModal = ref(false);
const savingRef = ref(false);
const manualRefForm = reactive({
  title: '',
  sourceUrl: '',
  sourceLabel: '外部 Gemini 多模态拆解导入',
  genre: '',
  timeRange: '',
  tagsText: '',
  observationsText: '',
  inferencesText: '',
  transferableMethodsText: '',
  sourceSpecificsText: '',
  rawNotes: '',
});

async function submitManualRef() {
  savingRef.value = true;
  try {
    await createManualKnowledgeReference({
      title: manualRefForm.title,
      sourceUrl: manualRefForm.sourceUrl,
      sourceLabel: manualRefForm.sourceLabel,
      genre: manualRefForm.genre,
      timeRange: manualRefForm.timeRange,
      tags: manualRefForm.tagsText,
      observations: manualRefForm.observationsText,
      inferences: manualRefForm.inferencesText,
      transferableMethods: manualRefForm.transferableMethodsText,
      sourceSpecifics: manualRefForm.sourceSpecificsText,
      rawNotes: manualRefForm.rawNotes,
    });
    manualRefModal.value = false;
    manualRefForm.title = '';
    manualRefForm.sourceUrl = '';
    manualRefForm.genre = '';
    manualRefForm.timeRange = '';
    manualRefForm.tagsText = '';
    manualRefForm.observationsText = '';
    manualRefForm.inferencesText = '';
    manualRefForm.transferableMethodsText = '';
    manualRefForm.sourceSpecificsText = '';
    manualRefForm.rawNotes = '';
    message.success('已保存参考拆解（严格区分观察与推断）');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingRef.value = false;
  }
}

const analyzeModal = ref(false);
const analyzingRef = ref(false);
const analyzeForm = reactive({
  title: '',
  genre: '',
  sourceUrl: '',
  resourceIds: [] as string[],
  transcript: '',
  notes: '',
  allowTextOnly: false,
});

const resourceImageOptions = computed(() =>
  imageResources.value.map((r) => ({
    label: `${r.name} (${r.suffix ?? ''})`,
    value: r.id,
  })),
);

async function submitAnalyzeRef() {
  analyzingRef.value = true;
  try {
    await analyzeKnowledgeReference({
      title: analyzeForm.title,
      genre: analyzeForm.genre,
      sourceUrl: analyzeForm.sourceUrl,
      resourceIds: analyzeForm.resourceIds,
      transcript: analyzeForm.transcript,
      notes: analyzeForm.notes,
      allowTextOnly: analyzeForm.allowTextOnly,
    });
    analyzeModal.value = false;
    analyzeForm.title = '';
    analyzeForm.genre = '';
    analyzeForm.sourceUrl = '';
    analyzeForm.resourceIds = [];
    analyzeForm.transcript = '';
    analyzeForm.notes = '';
    analyzeForm.allowTextOnly = false;
    message.success('模型参考拆解已保存');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    analyzingRef.value = false;
  }
}

async function handleDeleteReference(id: string) {
  try {
    await deleteKnowledgeReference(id);
    message.success('已删除参考拆解');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

function promoteReferenceToCase(refItem: ReferenceAnalysisItem) {
  caseForm.referenceId = refItem.id;
  caseForm.title = `${refItem.title} — 导演手法提炼`;
  caseForm.genre = refItem.genre || '通用';
  caseForm.stage = 'director';
  caseForm.goal = refItem.inferences[0] ?? '';
  caseForm.technique = refItem.transferableMethods.join('；') || refItem.observations[0] || '';
  caseForm.effect = '';
  caseForm.applicableWhen = '';
  caseForm.failureModes = refItem.sourceSpecifics.length ? `避免照搬原作特有元素：${refItem.sourceSpecifics.join('、')}` : '';
  caseForm.engineConstraints = '';
  caseForm.tagsText = (refItem.tags ?? []).join(', ');
  caseForm.status = 'draft';
  caseModal.value = true;
}

/* ==================== Tab 2: 案例库 ==================== */
const caseFilterStage = ref('all');
const caseFilterStatus = ref('all');
const caseKeyword = ref('');

const filteredCases = computed(() => {
  const kw = caseKeyword.value.trim().toLowerCase();
  return cases.value.filter((c) => {
    if (caseFilterStage.value !== 'all' && c.stage !== caseFilterStage.value) return false;
    if (caseFilterStatus.value !== 'all' && c.status !== caseFilterStatus.value) return false;
    if (!kw) return true;
    return `${c.title} ${c.genre} ${c.goal} ${c.technique} ${c.effect} ${c.tags.join(' ')}`.toLowerCase().includes(kw);
  });
});

const caseModal = ref(false);
const savingCase = ref(false);
const caseForm = reactive({
  referenceId: null as string | null,
  title: '',
  genre: '通用',
  stage: 'director' as KnowledgeStage,
  goal: '',
  technique: '',
  effect: '',
  applicableWhen: '',
  failureModes: '',
  engineConstraints: '',
  tagsText: '',
  status: 'draft' as 'draft' | 'verified' | 'archived',
});

function resetCaseForm() {
  caseForm.referenceId = null;
  caseForm.title = '';
  caseForm.genre = '通用';
  caseForm.stage = 'director';
  caseForm.goal = '';
  caseForm.technique = '';
  caseForm.effect = '';
  caseForm.applicableWhen = '';
  caseForm.failureModes = '';
  caseForm.engineConstraints = '';
  caseForm.tagsText = '';
  caseForm.status = 'draft';
}

function openNewCaseModal() {
  resetCaseForm();
  caseModal.value = true;
}

watch(caseModal, (open) => {
  if (!open) resetCaseForm();
});

async function submitCase() {
  savingCase.value = true;
  try {
    await createKnowledgeCase({
      referenceId: caseForm.referenceId || null,
      title: caseForm.title,
      genre: caseForm.genre,
      stage: caseForm.stage,
      goal: caseForm.goal,
      technique: caseForm.technique,
      effect: caseForm.effect,
      applicableWhen: caseForm.applicableWhen,
      failureModes: caseForm.failureModes,
      engineConstraints: caseForm.engineConstraints,
      tags: caseForm.tagsText,
      status: caseForm.status,
    });
    caseModal.value = false;
    resetCaseForm();
    message.success('结构化案例已保存');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingCase.value = false;
  }
}

async function setCaseStatus(item: KnowledgeCaseItem, status: 'draft' | 'verified' | 'archived') {
  try {
    await updateKnowledgeCase(item.id, { status });
    message.success(`案例已更新为 ${status}`);
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleDeleteCase(id: string) {
  try {
    await deleteKnowledgeCase(id);
    message.success('案例已删除');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

function promoteCaseToRule(c: KnowledgeCaseItem) {
  ruleForm.title = c.title;
  ruleForm.content = `${c.technique}${c.effect ? `（预期效果：${c.effect}）` : ''}`;
  ruleForm.stage = c.stage;
  ruleForm.genre = c.genre || '通用';
  ruleForm.applicableWhen = c.applicableWhen;
  ruleForm.failureModes = c.failureModes;
  ruleForm.tagsText = c.tags.join(', ');
  ruleForm.caseIds = [c.id];
  ruleModal.value = true;
}

/* ==================== Tab 3: 规则与按需检索 ==================== */
const ruleFilterStage = ref('all');
const ruleFilterStatus = ref('all');
const ruleKeyword = ref('');

const filteredRules = computed(() => {
  const kw = ruleKeyword.value.trim().toLowerCase();
  return rules.value.filter((r) => {
    if (ruleFilterStage.value !== 'all' && r.stage !== ruleFilterStage.value) return false;
    if (ruleFilterStatus.value !== 'all' && r.status !== ruleFilterStatus.value) return false;
    if (!kw) return true;
    return `${r.title} ${r.content} ${r.genre} ${r.tags.join(' ')}`.toLowerCase().includes(kw);
  });
});

const ruleModal = ref(false);
const savingRule = ref(false);
const ruleForm = reactive({
  title: '',
  content: '',
  stage: 'director' as KnowledgeStage,
  genre: '通用',
  applicableWhen: '',
  failureModes: '',
  tagsText: '',
  caseIds: [] as string[],
});

function resetRuleForm() {
  ruleForm.title = '';
  ruleForm.content = '';
  ruleForm.stage = 'director';
  ruleForm.genre = '通用';
  ruleForm.applicableWhen = '';
  ruleForm.failureModes = '';
  ruleForm.tagsText = '';
  ruleForm.caseIds = [];
}

function openNewRuleModal() {
  resetRuleForm();
  ruleModal.value = true;
}

watch(ruleModal, (open) => {
  if (!open) resetRuleForm();
});

async function submitRule() {
  savingRule.value = true;
  try {
    await createKnowledgeRule({
      title: ruleForm.title,
      content: ruleForm.content,
      stage: ruleForm.stage,
      genre: ruleForm.genre,
      applicableWhen: ruleForm.applicableWhen,
      failureModes: ruleForm.failureModes,
      tags: ruleForm.tagsText,
      caseIds: ruleForm.caseIds,
    });
    ruleModal.value = false;
    resetRuleForm();
    message.success('规则已创建（初始状态为 draft，验证后可激活）');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingRule.value = false;
  }
}

async function handleActivateRule(rule: KnowledgeRuleItem) {
  try {
    await activateKnowledgeRule(rule.id, { notes: '工作台人工确认激活' });
    message.success(`规则「${rule.title}」已激活，将按需注入对应阶段规划`);
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

const rollbackModal = ref(false);
const rollbackTarget = ref<KnowledgeRuleItem | null>(null);
const rollbackReason = ref('');

function openRollbackModal(rule: KnowledgeRuleItem) {
  rollbackTarget.value = rule;
  rollbackReason.value = '';
  rollbackModal.value = true;
}

async function submitRollback() {
  if (!rollbackTarget.value) return;
  try {
    await rollbackKnowledgeRule(rollbackTarget.value.id, {
      reason: rollbackReason.value.trim() || '效果不佳，人工回滚',
    });
    rollbackModal.value = false;
    message.success('规则已回滚，不再参与后续检索注入');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleDeleteRule(id: string) {
  try {
    await deleteKnowledgeRule(id);
    message.success('规则已删除');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

const retrieveForm = reactive({
  stage: 'director',
  genre: '',
  query: '',
  script: '',
  maxRules: 5,
  maxCases: 3,
  maxChars: 1200,
});
const retrieving = ref(false);
const retrievalResult = ref<KnowledgeRetrievalResult | null>(null);

async function runRetrievalPreview() {
  retrieving.value = true;
  try {
    retrievalResult.value = await retrieveKnowledge({
      stage: retrieveForm.stage === 'all' ? '' : retrieveForm.stage,
      genre: retrieveForm.genre,
      query: retrieveForm.query,
      script: retrieveForm.script,
      maxRules: retrieveForm.maxRules,
      maxCases: retrieveForm.maxCases,
      maxChars: retrieveForm.maxChars,
    });
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    retrieving.value = false;
  }
}

/* ==================== Tab 4: 对照实验与 optimizer ==================== */
const optForm = reactive({
  jobId: null as string | null,
  planId: '',
  stage: 'director',
  genre: '',
  feedback: '',
});
const optimizing = ref(false);
const optResult = ref<OptimizationSuggestionPayload | null>(null);

const jobOptions = computed(() =>
  recentJobs.value.map((j) => ({
    label: `${j.id.slice(0, 8)} · ${j.status} · ${j.input?.brief?.slice(0, 24) || '无简介'}`,
    value: j.id,
  })),
);

async function runOptimizer() {
  optimizing.value = true;
  try {
    optResult.value = await optimizeKnowledge({
      jobId: optForm.jobId || undefined,
      planId: optForm.planId.trim() || undefined,
      stage: optForm.stage,
      genre: optForm.genre,
      feedback: optForm.feedback,
    });
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    optimizing.value = false;
  }
}

function adoptHypothesisAsRule(h: OptimizationSuggestionPayload['hypotheses'][number]) {
  ruleForm.title = h.title;
  ruleForm.content = h.proposedRule || h.hypothesis;
  ruleForm.stage = h.targetStage || 'director';
  ruleForm.genre = optForm.genre || '通用';
  ruleForm.applicableWhen = h.expectedImpact;
  ruleForm.failureModes = '';
  ruleForm.tagsText = '';
  ruleForm.caseIds = [];
  ruleModal.value = true;
}

const expModal = ref(false);
const savingExp = ref(false);
const expForm = reactive({
  title: '',
  hypothesis: '',
  ruleId: null as string | null,
  baselinePlanId: '',
  candidatePlanId: '',
  baselineJobId: null as string | null,
  candidateJobId: null as string | null,
  beforeFindings: null as number | null,
  afterFindings: null as number | null,
  beforeAesthetic: null as number | null,
  afterAesthetic: null as number | null,
});

const ruleSelectOptions = computed(() =>
  rules.value.map((r) => ({
    label: `[${r.status}] ${r.title}`,
    value: r.id,
  })),
);

async function submitExperiment() {
  savingExp.value = true;
  try {
    const metricsBefore: Record<string, unknown> = {};
    const metricsAfter: Record<string, unknown> = {};
    if (expForm.beforeFindings !== null) metricsBefore.findingCount = expForm.beforeFindings;
    if (expForm.afterFindings !== null) metricsAfter.findingCount = expForm.afterFindings;
    if (expForm.beforeAesthetic !== null) metricsBefore.aestheticWeighted = expForm.beforeAesthetic;
    if (expForm.afterAesthetic !== null) metricsAfter.aestheticWeighted = expForm.afterAesthetic;

    await createKnowledgeExperiment({
      title: expForm.title,
      hypothesis: expForm.hypothesis,
      ruleId: expForm.ruleId || null,
      baselinePlanId: expForm.baselinePlanId.trim() || null,
      candidatePlanId: expForm.candidatePlanId.trim() || null,
      baselineJobId: expForm.baselineJobId || null,
      candidateJobId: expForm.candidateJobId || null,
      metricsBefore: Object.keys(metricsBefore).length ? metricsBefore : undefined,
      metricsAfter: Object.keys(metricsAfter).length ? metricsAfter : undefined,
    });
    expModal.value = false;
    expForm.title = '';
    expForm.hypothesis = '';
    expForm.ruleId = null;
    expForm.baselinePlanId = '';
    expForm.candidatePlanId = '';
    expForm.baselineJobId = null;
    expForm.candidateJobId = null;
    expForm.beforeFindings = null;
    expForm.afterFindings = null;
    expForm.beforeAesthetic = null;
    expForm.afterAesthetic = null;
    message.success('对照实验已记录并计算差异');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingExp.value = false;
  }
}

async function handleDecideExperiment(exp: KnowledgeExperimentItem, decision: 'approve_rule' | 'rollback_rule') {
  try {
    await decideKnowledgeExperiment(exp.id, {
      decision,
      reason: decision === 'approve_rule' ? '对照实验效果提升，批准规则生效' : '对照实验出现回退或未改善，执行回滚',
    });
    message.success(decision === 'approve_rule' ? '实验已裁决：规则已激活' : '实验已裁决：规则已回滚');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

function ruleStatusTagType(status: string): 'default' | 'success' | 'warning' | 'error' {
  if (status === 'active') return 'success';
  if (status === 'rolled_back') return 'error';
  return 'warning';
}

function verdictTagType(verdict: string): 'default' | 'success' | 'warning' | 'error' | 'info' {
  if (verdict === 'improved') return 'success';
  if (verdict === 'regressed') return 'error';
  if (verdict === 'neutral') return 'info';
  return 'warning';
}

function formatTime(iso?: string | null) {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}
</script>

<template>
  <div class="page-shell">
    <div class="page-head">
      <div>
        <h2 class="page-title">创作知识与进化工作区</h2>
        <NText depth="3" style="font-size: 12.5px">
          参考视频结构化拆解（观察 vs 推断）→ 案例沉淀 → 导演规则按需注入（预算可控）→ A/B 对照与回滚
        </NText>
      </div>
      <NSpace>
        <NTag size="small" :bordered="false" type="info">
          项目 {{ projects.length }} · 参考 {{ summary?.counts.references ?? references.length }}
        </NTag>
        <NTag size="small" :bordered="false" type="success">
          已激活规则 {{ summary?.counts.activeRules ?? 0 }} / {{ summary?.counts.rules ?? 0 }}
        </NTag>
        <NButton size="small" secondary :loading="loading" @click="loadAll">刷新</NButton>
      </NSpace>
    </div>

    <NAlert :type="modelBannerType" :title="modelBannerTitle">
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap">
        <span>{{ modelBannerDetail }}</span>
        <NButton size="tiny" secondary @click="router.push('/settings')">前往模型与角色绑定</NButton>
      </div>
    </NAlert>

    <NSpin :show="loading">
      <NTabs v-model:value="activeTab" type="line" animated>
        <!-- ==================== Tab 1: 参考拆解 ==================== -->
        <NTabPane name="references" tab="参考拆解">
          <div class="toolbar-row">
            <NSpace>
              <NButton type="primary" size="small" @click="manualRefModal = true">
                + 导入外部 Gemini / 人工拆解
              </NButton>
              <NButton size="small" secondary @click="analyzeModal = true">
                调用模型拆解关键帧 / 文本
              </NButton>
            </NSpace>
            <NText depth="3" style="font-size: 12px">
              所有参考资料仅供研究方法，不会直接作为成片素材；AI 拆解严格标注 modelEvaluated 与输入模态。
            </NText>
          </div>

          <NEmpty
            v-if="!references.length"
            description="暂无参考拆解记录 — 可导入外部 Gemini 拆解笔记，或使用已绑定多模态模型分析关键帧"
            style="margin: 36px 0"
          />

          <div v-else class="card-stack">
            <NCard v-for="item in references" :key="item.id" size="small" :title="item.title">
              <template #header-extra>
                <NSpace :size="6">
                  <NTag size="tiny" :type="item.modelEvaluated ? 'success' : 'warning'" :bordered="false">
                    {{ item.analysisSource === 'model_dissection' ? 'AI 模型拆解' : '人工外部导入' }}
                  </NTag>
                  <NTag v-if="item.modality" size="tiny" :bordered="false">{{ item.modality }}</NTag>
                  <NTag v-if="item.genre" size="tiny" type="info" :bordered="false">{{ item.genre }}</NTag>
                  <NButton size="tiny" type="primary" secondary @click="promoteReferenceToCase(item)">
                    提炼为案例
                  </NButton>
                  <NPopconfirm @positive-click="handleDeleteReference(item.id)">
                    <template #trigger>
                      <NButton size="tiny" quaternary type="error">删除</NButton>
                    </template>
                    确定删除该参考拆解？
                  </NPopconfirm>
                </NSpace>
              </template>

              <div class="ref-meta">
                <span v-if="item.sourceLabel">来源：{{ item.sourceLabel }}</span>
                <span v-if="item.timeRange">时段：{{ item.timeRange }}</span>
                <span v-if="item.modelInfo?.modelName">模型：{{ item.modelInfo.modelName }}（{{ item.modelInfo.agentRole }}）</span>
                <span>更新：{{ formatTime(item.updatedAt) }}</span>
              </div>

              <div class="ref-grid">
                <div class="ref-col">
                  <div class="ref-col-title">实际观察（Observations）</div>
                  <ul v-if="item.observations.length" class="ref-list">
                    <li v-for="(obs, idx) in item.observations" :key="idx">{{ obs }}</li>
                  </ul>
                  <NText v-else depth="3" style="font-size: 12px">未填写观察条目</NText>
                </div>

                <div class="ref-col">
                  <div class="ref-col-title">推断解释（Inferences）</div>
                  <ul v-if="item.inferences.length" class="ref-list">
                    <li v-for="(inf, idx) in item.inferences" :key="idx">{{ inf }}</li>
                  </ul>
                  <NText v-else depth="3" style="font-size: 12px">未填写推断条目</NText>
                </div>

                <div class="ref-col">
                  <div class="ref-col-title">可迁移方法（Transferable）</div>
                  <ul v-if="item.transferableMethods.length" class="ref-list">
                    <li v-for="(m, idx) in item.transferableMethods" :key="idx">{{ m }}</li>
                  </ul>
                  <NText v-else depth="3" style="font-size: 12px">未填写可迁移方法</NText>
                </div>

                <div class="ref-col">
                  <div class="ref-col-title">原作特有要素（避免照搬）</div>
                  <ul v-if="item.sourceSpecifics.length" class="ref-list">
                    <li v-for="(sp, idx) in item.sourceSpecifics" :key="idx">{{ sp }}</li>
                  </ul>
                  <NText v-else depth="3" style="font-size: 12px">未标注原作特有要素</NText>
                </div>
              </div>

              <NCollapse v-if="item.rawNotes" style="margin-top: 8px">
                <NCollapseItem title="查看原始拆解笔记" name="raw">
                  <pre>{{ item.rawNotes }}</pre>
                </NCollapseItem>
              </NCollapse>
            </NCard>
          </div>
        </NTabPane>

        <!-- ==================== Tab 2: 案例库 ==================== -->
        <NTabPane name="cases" tab="案例库">
          <div class="toolbar-row">
            <NSpace>
              <NButton type="primary" size="small" @click="openNewCaseModal">+ 新建结构化案例</NButton>
              <NInput v-model:value="caseKeyword" size="small" placeholder="搜索案例标题/手法/标签…" clearable style="width: 200px" />
              <NSelect v-model:value="caseFilterStage" size="small" :options="stageOptions" style="width: 150px" />
              <NSelect v-model:value="caseFilterStatus" size="small" :options="caseStatusOptions" style="width: 145px" />
            </NSpace>
          </div>

          <NEmpty v-if="!filteredCases.length" description="暂无匹配的结构化案例" style="margin: 36px 0" />

          <div v-else class="card-stack">
            <NCard v-for="c in filteredCases" :key="c.id" size="small" :title="c.title">
              <template #header-extra>
                <NSpace :size="6">
                  <NTag size="tiny" :bordered="false" type="info">{{ c.stage }}</NTag>
                  <NTag size="tiny" :bordered="false">{{ c.genre }}</NTag>
                  <NTag
                    size="tiny"
                    :bordered="false"
                    :type="c.status === 'verified' ? 'success' : c.status === 'archived' ? 'default' : 'warning'"
                  >
                    {{ c.status }}
                  </NTag>
                  <NButton v-if="c.status !== 'verified'" size="tiny" type="success" secondary @click="setCaseStatus(c, 'verified')">
                    标记已验证
                  </NButton>
                  <NButton v-if="c.status !== 'archived'" size="tiny" secondary @click="setCaseStatus(c, 'archived')">
                    归档
                  </NButton>
                  <NButton size="tiny" type="primary" secondary @click="promoteCaseToRule(c)">
                    提炼为规则
                  </NButton>
                  <NPopconfirm @positive-click="handleDeleteCase(c.id)">
                    <template #trigger>
                      <NButton size="tiny" quaternary type="error">删除</NButton>
                    </template>
                    确定删除该案例？
                  </NPopconfirm>
                </NSpace>
              </template>

              <div class="case-fields">
                <div v-if="c.goal"><b>目标：</b>{{ c.goal }}</div>
                <div v-if="c.technique"><b>手法：</b>{{ c.technique }}</div>
                <div v-if="c.effect"><b>效果：</b>{{ c.effect }}</div>
                <div v-if="c.applicableWhen"><b>适用条件：</b>{{ c.applicableWhen }}</div>
                <div v-if="c.failureModes"><b>失效/模板感条件：</b>{{ c.failureModes }}</div>
                <div v-if="c.engineConstraints"><b>引擎约束：</b>{{ c.engineConstraints }}</div>
              </div>
              <NSpace v-if="c.tags.length" :size="4" style="margin-top: 8px">
                <NTag v-for="t in c.tags" :key="t" size="tiny" :bordered="false">#{{ t }}</NTag>
              </NSpace>
            </NCard>
          </div>
        </NTabPane>

        <!-- ==================== Tab 3: 规则与按需检索 ==================== -->
        <NTabPane name="rules" tab="规则与按需检索">
          <div class="two-col-layout">
            <div class="col-main">
              <div class="toolbar-row">
                <NSpace>
                  <NButton type="primary" size="small" @click="openNewRuleModal">+ 新建规则（draft）</NButton>
                  <NInput v-model:value="ruleKeyword" size="small" placeholder="筛选规则…" clearable style="width: 170px" />
                  <NSelect v-model:value="ruleFilterStage" size="small" :options="stageOptions" style="width: 145px" />
                  <NSelect v-model:value="ruleFilterStatus" size="small" :options="ruleStatusOptions" style="width: 150px" />
                </NSpace>
              </div>

              <NEmpty v-if="!filteredRules.length" description="暂无符合条件的创作规则" style="margin: 36px 0" />

              <div v-else class="card-stack">
                <NCard v-for="rule in filteredRules" :key="rule.id" size="small" :title="rule.title">
                  <template #header-extra>
                    <NSpace :size="6">
                      <NTag size="tiny" :bordered="false" type="info">{{ rule.stage }}</NTag>
                      <NTag size="tiny" :bordered="false">{{ rule.genre }}</NTag>
                      <NTag size="tiny" :bordered="false" :type="ruleStatusTagType(rule.status)">
                        {{ rule.status }} · v{{ rule.version }}
                      </NTag>
                      <NButton
                        v-if="rule.status !== 'active'"
                        size="tiny"
                        type="success"
                        secondary
                        @click="handleActivateRule(rule)"
                      >
                        激活生效
                      </NButton>
                      <NButton
                        v-if="rule.status === 'active'"
                        size="tiny"
                        type="warning"
                        secondary
                        @click="openRollbackModal(rule)"
                      >
                        回滚
                      </NButton>
                      <NPopconfirm @positive-click="handleDeleteRule(rule.id)">
                        <template #trigger>
                          <NButton size="tiny" quaternary type="error">删除</NButton>
                        </template>
                        确定删除该规则？
                      </NPopconfirm>
                    </NSpace>
                  </template>

                  <div style="margin-bottom: 6px">{{ rule.content }}</div>
                  <div class="muted" style="font-size: 12px">
                    <span v-if="rule.applicableWhen">适用：{{ rule.applicableWhen }} · </span>
                    <span v-if="rule.rollbackReason" style="color: var(--danger)">
                      回滚原因：{{ rule.rollbackReason }} ·
                    </span>
                    <span>更新：{{ formatTime(rule.updatedAt) }}</span>
                  </div>
                </NCard>
              </div>
            </div>

            <div class="col-side">
              <NCard size="small" title="按需检索与提示词预算模拟">
                <NForm label-placement="top" size="small">
                  <NFormItem label="目标阶段">
                    <NSelect v-model:value="retrieveForm.stage" :options="stageOptions" />
                  </NFormItem>
                  <NFormItem label="题材 / 类型">
                    <NInput v-model:value="retrieveForm.genre" placeholder="如：悬疑 / 科普 / 日常" />
                  </NFormItem>
                  <NFormItem label="检索关键词 / 导演需求">
                    <NInput v-model:value="retrieveForm.query" placeholder="如：开场钩子、特写、节奏" />
                  </NFormItem>
                  <NFormItem label="剧本片段（可选）">
                    <NInput v-model:value="retrieveForm.script" type="textarea" :rows="2" placeholder="粘贴剧本片段用于匹配…" />
                  </NFormItem>
                  <NFormItem label="字符预算上限 (maxChars)">
                    <NInputNumber v-model:value="retrieveForm.maxChars" :min="100" :max="4000" :step="100" style="width: 100%" />
                  </NFormItem>
                  <NButton type="primary" block :loading="retrieving" @click="runRetrievalPreview">
                    执行按需检索（仅 active 规则 / verified 案例）
                  </NButton>
                </NForm>

                <div v-if="retrievalResult" style="margin-top: 12px">
                  <NSpace :size="6" style="margin-bottom: 8px">
                    <NTag size="tiny" type="success" :bordered="false">
                      命中规则 {{ retrievalResult.rules.length }}
                    </NTag>
                    <NTag size="tiny" type="info" :bordered="false">
                      命中案例 {{ retrievalResult.cases.length }}
                    </NTag>
                    <NTag size="tiny" :type="retrievalResult.truncated ? 'warning' : 'default'" :bordered="false">
                      {{ retrievalResult.totalChars }} / {{ retrieveForm.maxChars }} 字符
                      {{ retrievalResult.truncated ? '（已截断）' : '' }}
                    </NTag>
                  </NSpace>
                  <pre>{{ retrievalResult.promptInjection || '（未命中任何 active 规则或 verified 案例）' }}</pre>
                </div>
              </NCard>
            </div>
          </div>
        </NTabPane>

        <!-- ==================== Tab 4: 对照实验与回滚 ==================== -->
        <NTabPane name="experiments" tab="对照实验与回滚">
          <div class="two-col-layout">
            <div class="col-main">
              <div class="toolbar-row">
                <NButton type="primary" size="small" @click="expModal = true">+ 新建 A/B 对照实验</NButton>
                <NText depth="3" style="font-size: 12px">
                  对比基线与候选方案/任务的真实校验发现与评审分数，未改善或回退时一键回滚关联规则。
                </NText>
              </div>

              <NEmpty v-if="!experiments.length" description="暂无 A/B 对照实验记录" style="margin: 36px 0" />

              <div v-else class="card-stack">
                <NCard v-for="exp in experiments" :key="exp.id" size="small" :title="exp.title">
                  <template #header-extra>
                    <NSpace :size="6">
                      <NTag size="tiny" :bordered="false" :type="verdictTagType(exp.verdict)">
                        判定：{{ exp.verdict }}
                      </NTag>
                      <NTag size="tiny" :bordered="false">
                        {{ exp.status === 'decided' ? `已裁决 (${exp.decision})` : '待裁决' }}
                      </NTag>
                      <NButton
                        v-if="exp.status !== 'decided'"
                        size="tiny"
                        type="success"
                        secondary
                        @click="handleDecideExperiment(exp, 'approve_rule')"
                      >
                        批准规则
                      </NButton>
                      <NButton
                        v-if="exp.status !== 'decided'"
                        size="tiny"
                        type="error"
                        secondary
                        @click="handleDecideExperiment(exp, 'rollback_rule')"
                      >
                        回滚规则
                      </NButton>
                    </NSpace>
                  </template>

                  <div v-if="exp.hypothesis" style="margin-bottom: 8px">
                    <b>假设：</b>{{ exp.hypothesis }}
                  </div>
                  <div class="exp-metrics">
                    <span>校验发现变化：<b>{{ exp.delta?.findingCountDelta ?? '—' }}</b></span>
                    <span>错误数变化：<b>{{ exp.delta?.errorCountDelta ?? '—' }}</b></span>
                    <span>审美加权变化：<b>{{ exp.delta?.aestheticWeightedDelta ?? '—' }}</b></span>
                    <span>技术通过变化：<b>{{ exp.delta?.technicalPassDelta ?? '—' }}</b></span>
                  </div>
                  <div v-if="exp.decisionReason" class="muted" style="margin-top: 6px; font-size: 12px">
                    裁决说明：{{ exp.decisionReason }}（{{ formatTime(exp.decidedAt) }}）
                  </div>
                </NCard>
              </div>
            </div>

            <div class="col-side">
              <NCard size="small" title="Optimizer 改进假设生成">
                <NForm label-placement="top" size="small">
                  <NFormItem label="关联任务（可选）">
                    <NSelect
                      v-model:value="optForm.jobId"
                      :options="jobOptions"
                      clearable
                      filterable
                      placeholder="选择有审片/批注的任务"
                    />
                  </NFormItem>
                  <NFormItem label="关联方案 ID（可选）">
                    <NInput v-model:value="optForm.planId" placeholder="plan_versions UUID" />
                  </NFormItem>
                  <NFormItem label="目标阶段">
                    <NSelect v-model:value="optForm.stage" :options="stageValueOptions" />
                  </NFormItem>
                  <NFormItem label="人工反馈 / 优化目标">
                    <NInput
                      v-model:value="optForm.feedback"
                      type="textarea"
                      :rows="3"
                      placeholder="例：开场镜头切换太快，需要留出角色反应停顿…"
                    />
                  </NFormItem>
                  <NButton type="primary" block :loading="optimizing" @click="runOptimizer">
                    {{ optimizerReady ? '调用 optimizer 模型分析' : '生成启发式改进假设' }}
                  </NButton>
                </NForm>

                <div v-if="optResult" style="margin-top: 12px">
                  <NAlert :type="optResult.modelEvaluated ? 'success' : 'info'" style="margin-bottom: 10px">
                    <template #header>
                      {{ optResult.modelEvaluated ? '模型推理建议' : '确定性启发建议（未调用模型）' }}
                    </template>
                    {{ optResult.summary }}
                  </NAlert>
                  <div class="card-stack">
                    <NCard v-for="(h, idx) in optResult.hypotheses" :key="idx" size="small" :title="h.title">
                      <template #header-extra>
                        <NButton size="tiny" type="primary" secondary @click="adoptHypothesisAsRule(h)">
                          转为草稿规则
                        </NButton>
                      </template>
                      <div style="font-size: 12px; margin-bottom: 4px"><b>假设：</b>{{ h.hypothesis }}</div>
                      <div style="font-size: 12px"><b>建议规则：</b>{{ h.proposedRule }}</div>
                    </NCard>
                  </div>
                </div>
              </NCard>
            </div>
          </div>
        </NTabPane>
      </NTabs>
    </NSpin>

    <!-- ==================== Modals ==================== -->
    <NModal v-model:show="manualRefModal" preset="card" title="导入外部参考拆解（如 Gemini 多模态分析笔记）" style="width: 680px; max-width: 95vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="参考作品标题" required>
          <NInput v-model:value="manualRefForm.title" placeholder="例如：像素悬疑短片《雨夜来信》前15秒拆解" />
        </NFormItem>
        <div class="modal-two-col">
          <NFormItem label="题材 / 类型">
            <NInput v-model:value="manualRefForm.genre" placeholder="悬疑 / 科普 / 日常" />
          </NFormItem>
          <NFormItem label="片段时段">
            <NInput v-model:value="manualRefForm.timeRange" placeholder="00:00 - 00:15" />
          </NFormItem>
        </div>
        <NFormItem label="来源链接 / 标注">
          <NInput v-model:value="manualRefForm.sourceUrl" placeholder="可选：参考视频 URL 或本地路径说明" />
        </NFormItem>
        <NFormItem label="实际观察 Observations（每行一条：只写画面/声音事实）">
          <NInput v-model:value="manualRefForm.observationsText" type="textarea" :rows="3" placeholder="0-2s 远景交代雨夜街道&#10;2-4s 切中景邮差推门停顿 0.8s" />
        </NFormItem>
        <NFormItem label="推断解释 Inferences（每行一条：与事实分离）">
          <NInput v-model:value="manualRefForm.inferencesText" type="textarea" :rows="2" placeholder="推门前停顿建立悬念，引导观众关注门后线索" />
        </NFormItem>
        <div class="modal-two-col">
          <NFormItem label="可迁移方法（每行一条）">
            <NInput v-model:value="manualRefForm.transferableMethodsText" type="textarea" :rows="2" placeholder="人物交互前加 0.5-1s 停顿与视线引导" />
          </NFormItem>
          <NFormItem label="原作特有要素（避免照搬）">
            <NInput v-model:value="manualRefForm.sourceSpecificsText" type="textarea" :rows="2" placeholder="原作复杂光影粒子（当前像素引擎未实现）" />
          </NFormItem>
        </div>
        <NFormItem label="原始 Gemini / 外部拆解笔记（可选，不主动注入导演提示词）">
          <NInput v-model:value="manualRefForm.rawNotes" type="textarea" :rows="2" placeholder="完整外部笔记存档…" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="manualRefModal = false">取消</NButton>
          <NButton type="primary" :loading="savingRef" @click="submitManualRef">保存参考拆解</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="analyzeModal" preset="card" title="调用已绑定模型拆解参考素材" style="width: 620px; max-width: 95vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="拆解标题">
          <NInput v-model:value="analyzeForm.title" placeholder="例如：参考关键帧拆解" />
        </NFormItem>
        <NFormItem label="题材">
          <NInput v-model:value="analyzeForm.genre" placeholder="如：悬疑 / 故事" />
        </NFormItem>
        <NFormItem label="选择已上传的关键帧图片（需要模型支持 imageInput）">
          <NSelect v-model:value="analyzeForm.resourceIds" multiple :options="resourceImageOptions" placeholder="选择统一资产库中的参考图" />
        </NFormItem>
        <NFormItem label="台词 / 字幕文本（可选）">
          <NInput v-model:value="analyzeForm.transcript" type="textarea" :rows="3" placeholder="粘贴参考片段字幕或台词…" />
        </NFormItem>
        <NFormItem label="补充观察笔记（可选）">
          <NInput v-model:value="analyzeForm.notes" type="textarea" :rows="2" placeholder="人工记录的关键镜头描述…" />
        </NFormItem>
        <NFormItem label="当模型为纯文本时允许回退 text_only（必须提供字幕或笔记）">
          <NSwitch v-model:value="analyzeForm.allowTextOnly" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="analyzeModal = false">取消</NButton>
          <NButton type="primary" :loading="analyzingRef" @click="submitAnalyzeRef">开始模型拆解</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="caseModal" preset="card" title="新建结构化案例" style="width: 620px; max-width: 95vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="案例标题" required>
          <NInput v-model:value="caseForm.title" placeholder="例如：发现线索前的三段式镜头调度" />
        </NFormItem>
        <div class="modal-two-col">
          <NFormItem label="适用阶段">
            <NSelect v-model:value="caseForm.stage" :options="stageValueOptions" />
          </NFormItem>
          <NFormItem label="题材">
            <NInput v-model:value="caseForm.genre" placeholder="通用 / 悬疑 / 科普" />
          </NFormItem>
        </div>
        <NFormItem label="创作目标">
          <NInput v-model:value="caseForm.goal" placeholder="用画面交代角色发现关键道具的过程" />
        </NFormItem>
        <NFormItem label="具体手法" required>
          <NInput v-model:value="caseForm.technique" type="textarea" :rows="2" placeholder="走近 -> 停顿/视线转向 -> 特写道具 -> 切回角色反应" />
        </NFormItem>
        <NFormItem label="预期效果">
          <NInput v-model:value="caseForm.effect" placeholder="观众无需旁白即可理解因果关系" />
        </NFormItem>
        <div class="modal-two-col">
          <NFormItem label="适用条件">
            <NInput v-model:value="caseForm.applicableWhen" placeholder="存在关键道具交互时" />
          </NFormItem>
          <NFormItem label="失效条件 / 引擎约束">
            <NInput v-model:value="caseForm.failureModes" placeholder="高频使用会显得套路化" />
          </NFormItem>
        </div>
        <NFormItem label="标签（逗号分隔）">
          <NInput v-model:value="caseForm.tagsText" placeholder="线索, 特写, 停顿" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="caseModal = false">取消</NButton>
          <NButton type="primary" :loading="savingCase" @click="submitCase">保存案例</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="ruleModal" preset="card" title="新建创作规则（草稿）" style="width: 580px; max-width: 95vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="规则标题" required>
          <NInput v-model:value="ruleForm.title" placeholder="例如：发现关键道具需配合特写与反应停顿" />
        </NFormItem>
        <div class="modal-two-col">
          <NFormItem label="生效阶段">
            <NSelect v-model:value="ruleForm.stage" :options="stageValueOptions" />
          </NFormItem>
          <NFormItem label="适用题材">
            <NInput v-model:value="ruleForm.genre" placeholder="通用 / 悬疑 / 科普" />
          </NFormItem>
        </div>
        <NFormItem label="可执行规则内容" required>
          <NInput v-model:value="ruleForm.content" type="textarea" :rows="3" placeholder="当剧本出现角色发现线索时，拆为接近镜头、道具 close_up 与反应镜头，避免仅靠字幕说明。" />
        </NFormItem>
        <NFormItem label="适用边界">
          <NInput v-model:value="ruleForm.applicableWhen" placeholder="叙事关键转折镜头" />
        </NFormItem>
        <NFormItem label="标签（逗号分隔）">
          <NInput v-model:value="ruleForm.tagsText" placeholder="特写, 镜头调度, 反应" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="ruleModal = false">取消</NButton>
          <NButton type="primary" :loading="savingRule" @click="submitRule">保存为草稿</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="rollbackModal" preset="card" title="回滚创作规则" style="width: 460px; max-width: 95vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="回滚原因">
          <NInput v-model:value="rollbackReason" type="textarea" :rows="3" placeholder="说明为何回滚该规则（将写入状态事件留痕）" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="rollbackModal = false">取消</NButton>
          <NButton type="error" @click="submitRollback">确认回滚</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="expModal" preset="card" title="新建 A/B 对照实验" style="width: 600px; max-width: 95vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="实验名称" required>
          <NInput v-model:value="expForm.title" placeholder="例如：验证反应停顿规则对叙事评分的影响" />
        </NFormItem>
        <NFormItem label="待验证规则（可选）">
          <NSelect v-model:value="expForm.ruleId" :options="ruleSelectOptions" clearable placeholder="关联规则后可直接批准或回滚" />
        </NFormItem>
        <NFormItem label="改进假设">
          <NInput v-model:value="expForm.hypothesis" type="textarea" :rows="2" placeholder="启用该规则后，校验告警减少且审片评分提升" />
        </NFormItem>
        <div class="modal-two-col">
          <NFormItem label="基线方案 ID（可选）">
            <NInput v-model:value="expForm.baselinePlanId" placeholder="plan_versions UUID" />
          </NFormItem>
          <NFormItem label="候选方案 ID（可选）">
            <NInput v-model:value="expForm.candidatePlanId" placeholder="plan_versions UUID" />
          </NFormItem>
        </div>
        <div class="modal-two-col">
          <NFormItem label="基线校验发现数（可选覆盖）">
            <NInputNumber v-model:value="expForm.beforeFindings" :min="0" style="width: 100%" />
          </NFormItem>
          <NFormItem label="候选校验发现数（可选覆盖）">
            <NInputNumber v-model:value="expForm.afterFindings" :min="0" style="width: 100%" />
          </NFormItem>
        </div>
        <div class="modal-two-col">
          <NFormItem label="基线审美加权分（可选）">
            <NInputNumber v-model:value="expForm.beforeAesthetic" :min="0" :max="5" :step="0.1" style="width: 100%" />
          </NFormItem>
          <NFormItem label="候选审美加权分（可选）">
            <NInputNumber v-model:value="expForm.afterAesthetic" :min="0" :max="5" :step="0.1" style="width: 100%" />
          </NFormItem>
        </div>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="expModal = false">取消</NButton>
          <NButton type="primary" :loading="savingExp" @click="submitExperiment">保存并计算对照差异</NButton>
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

.ref-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  font-size: 12px;
  color: var(--text-3);
  margin-bottom: 10px;
}

.ref-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}

.ref-col {
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 8px 10px;
}

.ref-col-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
  margin-bottom: 4px;
}

.ref-list {
  margin: 0;
  padding-left: 16px;
  font-size: 12.5px;
  color: var(--text-2);
}

.case-fields {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  color: var(--text-2);
}

.two-col-layout {
  display: grid;
  grid-template-columns: 1fr 380px;
  gap: 14px;
  align-items: start;
}

@media (max-width: 980px) {
  .two-col-layout {
    grid-template-columns: 1fr;
  }
}

.exp-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  font-size: 12.5px;
  color: var(--text-2);
}

.modal-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
</style>
