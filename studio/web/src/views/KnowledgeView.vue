<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  NAlert,
  NButton,
  NCard,
  NCheckbox,
  NCollapse,
  NCollapseItem,
  NEmpty,
  NInput,
  NPopconfirm,
  NSelect,
  NSpace,
  NSpin,
  NTabPane,
  NTabs,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  batchDeleteKnowledgeReferences,
  batchPromoteKnowledgeCandidates,
  batchReparseKnowledgeReferences,
  batchUpdateKnowledgeReferences,
  deleteKnowledgeReference,
  fetchAgentBindings,
  fetchJobs,
  fetchKnowledgeCases,
  fetchKnowledgeExperiments,
  fetchKnowledgeReferences,
  fetchKnowledgeRules,
  fetchKnowledgeSummary,
  fetchKnowledgeTaxonomy,
  fetchProjects,
  fetchResources,
  importLocalKnowledgePacks,
  reparseKnowledgeReference,
  type AgentBindingEntry,
  type JobRecord,
  type KnowledgeCaseItem,
  type KnowledgeExperimentItem,
  type KnowledgeRuleItem,
  type KnowledgeSummaryPayload,
  type KnowledgeTaxonomyPayload,
  type OptimizationSuggestionPayload,
  type ProjectSummary,
  type ReferenceAnalysisItem,
  type ResourceItem,
} from '../api/client';
import KnowledgePackImportModal from '../components/knowledge/KnowledgePackImportModal.vue';
import KnowledgeRefDrawer from '../components/knowledge/KnowledgeRefDrawer.vue';
import KnowledgeCasesTab from '../components/knowledge/KnowledgeCasesTab.vue';
import KnowledgeRulesTab from '../components/knowledge/KnowledgeRulesTab.vue';
import KnowledgeExperimentsTab from '../components/knowledge/KnowledgeExperimentsTab.vue';
import KnowledgeManualModals from '../components/knowledge/KnowledgeManualModals.vue';

const router = useRouter();
const message = useMessage();

const loading = ref(false);
const activeTab = ref<'references' | 'cases' | 'rules' | 'experiments'>('references');

const summary = ref<KnowledgeSummaryPayload | null>(null);
const agentBindings = ref<Record<string, AgentBindingEntry> | null>(null);
const references = ref<ReferenceAnalysisItem[]>([]);
const cases = ref<KnowledgeCaseItem[]>([]);
const rules = ref<KnowledgeRuleItem[]>([]);
const experiments = ref<KnowledgeExperimentItem[]>([]);
const imageResources = ref<ResourceItem[]>([]);
const recentJobs = ref<JobRecord[]>([]);
const projects = ref<ProjectSummary[]>([]);

const casesTabRef = ref<InstanceType<typeof KnowledgeCasesTab> | null>(null);
const rulesTabRef = ref<InstanceType<typeof KnowledgeRulesTab> | null>(null);

const taxonomy = ref<KnowledgeTaxonomyPayload>({
  categories: [
    { id: 'comedy_sketch', label: '喜剧/吐槽短剧' },
    { id: 'story_drama', label: '剧情/故事短片' },
    { id: 'knowledge_explainer', label: '科普/知识演绎' },
    { id: 'pixel_craft', label: '像素美术与动画工艺' },
    { id: 'cinematography', label: '导演运镜与分镜节奏' },
    { id: 'audio_rhythm', label: '声音/拟音与节拍设计' },
    { id: 'general', label: '综合参考' },
  ],
  statuses: ['inbox', 'curated', 'verified', 'archived'],
  dimensions: [
    { id: 'profile', label: '作品画像与指纹', prefixes: ['01_', '15_', '20_'] },
    { id: 'narrative', label: '编剧与叙事结构', prefixes: ['02_'] },
    { id: 'director', label: '导演与逐镜头拆解', prefixes: ['09_', '10_', '12_'] },
    { id: 'animation', label: '动作表演与视觉特效', prefixes: ['06_', '08_'] },
    { id: 'art_assets', label: '美术风格与资产规范', prefixes: ['03_', '04_', '05_', '07_'] },
    { id: 'audio', label: '声音设计与后期', prefixes: ['11_'] },
    { id: 'quality_engine', label: '候选知识 / 反例 / 引擎', prefixes: ['13_', '14_', '16_', '17_', '18_', '19_'] },
  ],
});

const optimizerBinding = computed<AgentBindingEntry | null>(
  () => agentBindings.value?.optimizer ?? summary.value?.optimizer ?? null,
);
const videoReviewerBinding = computed<AgentBindingEntry | null>(
  () => agentBindings.value?.video_reviewer ?? summary.value?.fallbackReviewer ?? null,
);

const optimizerReady = computed(() => Boolean(optimizerBinding.value?.ready));
const fallbackReviewerReady = computed(() => Boolean(videoReviewerBinding.value?.ready));

const roleHintItems = computed(() => {
  const items: Array<{ key: string; title: string; entry: AgentBindingEntry }> = [];
  const opt = optimizerBinding.value;
  const rev = videoReviewerBinding.value;
  if (opt && (!opt.ready || opt.status === 'unbound' || Boolean(opt.bindingHint))) {
    items.push({ key: 'optimizer', title: 'optimizer（导演优化）', entry: opt });
  }
  if (rev && (!rev.ready || rev.status === 'unbound' || Boolean(rev.bindingHint))) {
    items.push({ key: 'video_reviewer', title: 'video_reviewer（视频内容评审）', entry: rev });
  }
  return items;
});

const hasUnboundHintRole = computed(() =>
  roleHintItems.value.some((r) => !r.entry.ready || r.entry.status === 'unbound'),
);

const modelBannerType = computed<'success' | 'warning' | 'info'>(() => {
  if (hasUnboundHintRole.value) return optimizerReady.value || fallbackReviewerReady.value ? 'warning' : 'warning';
  if (optimizerReady.value) return 'success';
  if (fallbackReviewerReady.value) return 'info';
  return 'warning';
});

const modelBannerTitle = computed(() => {
  const opt = optimizerBinding.value;
  if (opt?.ready && fallbackReviewerReady.value) {
    return `optimizer 与 video_reviewer 模型均已就绪（optimizer：${opt.modelName ?? opt.modelId}）`;
  }
  if (opt?.ready) {
    return `optimizer 模型就绪：${opt.modelName ?? opt.modelId}（${opt.providerName ?? '已绑定'}）；video_reviewer 待绑定多模态模型`;
  }
  if (fallbackReviewerReady.value) {
    const rev = videoReviewerBinding.value;
    return `optimizer 未就绪，参考拆解将回退 video_reviewer（${rev?.modelName ?? rev?.modelId}）；优化建议当前使用确定性启发模式`;
  }
  return 'optimizer 与 video_reviewer 均未就绪 — 当前仅支持手动导入外部 Gemini 拆解笔记与启发式建议';
});

const modelBannerDetail = computed(() => {
  const opt = summary.value?.optimizer;
  if (opt?.ready) {
    return opt.imageInput
      ? '支持参考关键帧多模态拆解、结构化优化假设与按需规则检索。'
      : '当前 optimizer 为纯文本模式（无 imageInput）：关键帧图像拆解请改绑多模态模型或使用手动导入外部拆解。';
  }
  const reason = opt?.reasons?.join('；') || '未绑定或未通过能力探测';
  return `${reason}。注意：本工作台不会在无模型时伪造 AI 拆解结论，您仍可人工导入外部拆解、沉淀案例与规则并运行 A/B 对照实验。`;
});

async function loadAll() {
  loading.value = true;
  try {
    const [sum, bindings, tax, refs, cs, rls, exps, resList, jobList, projList] = await Promise.all([
      fetchKnowledgeSummary(),
      fetchAgentBindings().catch(() => null),
      fetchKnowledgeTaxonomy().catch(() => null),
      fetchKnowledgeReferences(),
      fetchKnowledgeCases(),
      fetchKnowledgeRules(),
      fetchKnowledgeExperiments(),
      fetchResources('all').catch(() => [] as ResourceItem[]),
      fetchJobs().catch(() => [] as JobRecord[]),
      fetchProjects().catch(() => [] as ProjectSummary[]),
    ]);
    summary.value = sum;
    agentBindings.value = bindings;
    if (tax) taxonomy.value = tax;
    references.value = refs;
    cases.value = cs;
    rules.value = rls;
    experiments.value = exps;
    imageResources.value = resList.filter(
      (r) => Boolean(r.uploaded) && Boolean(r.suffix && /\.(png|jpe?g|webp|gif)$/i.test(r.suffix)),
    );
    recentJobs.value = jobList;
    projects.value = projList;
    selectedRefIds.value = selectedRefIds.value.filter((id) => refs.some((r) => r.id === id));
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadAll();
});

/* ==================== Tab 1: 拆解归档库 ==================== */
const refKeyword = ref('');
const refFilterCategory = ref('all');
const refFilterStatus = ref('all');
const refFilterGenre = ref('all');

const refCategoryValueOptions = computed(() =>
  taxonomy.value.categories.map((c) => ({ label: c.label, value: c.id })),
);
const refCategoryFilterOptions = computed(() => [
  { label: '全部分类', value: 'all' },
  ...refCategoryValueOptions.value,
]);

function archiveStatusLabel(status?: string | null) {
  if (status === 'inbox') return '待整理';
  if (status === 'curated') return '已分类整理';
  if (status === 'verified') return '已用于优化导演';
  if (status === 'archived') return '已封存归档';
  return status || '待整理';
}

const refStatusValueOptions = computed(() =>
  taxonomy.value.statuses.map((s) => ({ label: archiveStatusLabel(s), value: s })),
);
const refStatusFilterOptions = computed(() => [
  { label: '全部状态', value: 'all' },
  ...refStatusValueOptions.value,
]);
const refGenreFilterOptions = computed(() => {
  const genres = Array.from(
    new Set(references.value.map((r) => (r.genre || '').trim()).filter(Boolean)),
  );
  return [{ label: '全部题材', value: 'all' }, ...genres.map((g) => ({ label: g, value: g }))];
});

const filteredReferences = computed(() => {
  const kw = refKeyword.value.trim().toLowerCase();
  return references.value.filter((item) => {
    if (refFilterCategory.value !== 'all' && (item.archiveCategory || 'general') !== refFilterCategory.value) {
      return false;
    }
    if (refFilterStatus.value !== 'all' && (item.archiveStatus || 'inbox') !== refFilterStatus.value) {
      return false;
    }
    if (refFilterGenre.value !== 'all' && (item.genre || '').trim() !== refFilterGenre.value) {
      return false;
    }
    if (!kw) return true;
    const hay = [
      item.title,
      item.genre,
      item.sourceLabel,
      item.packSummary?.filename,
      item.packSummary?.videoAlias,
      ...(item.tags || []),
      ...item.observations.slice(0, 4),
      ...item.transferableMethods.slice(0, 4),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(kw);
  });
});

function categoryLabel(id?: string | null) {
  if (!id) return '综合参考';
  return taxonomy.value.categories.find((c) => c.id === id)?.label || id;
}

function archiveStatusTagType(status?: string | null): 'default' | 'success' | 'warning' | 'info' {
  if (status === 'verified') return 'success';
  if (status === 'curated') return 'info';
  if (status === 'archived') return 'default';
  return 'warning';
}

function isPackReference(item: ReferenceAnalysisItem): boolean {
  return item.modality === 'gemini_research_pack' || Boolean(item.packFiles?.length);
}

/* ---------- 弹窗 & 抽屉状态 ---------- */
const packModal = ref(false);
const scanningLocalPacks = ref(false);
const reparsingAllPacks = ref(false);
const reparsingRefIds = reactive<Record<string, boolean>>({});
const manualRefModal = ref(false);
const analyzeModal = ref(false);

const refDrawerOpen = ref(false);
const activeRefId = ref<string | null>(null);
const activeRef = computed(() => references.value.find((r) => r.id === activeRefId.value) || null);

function openRefDrawer(item: ReferenceAnalysisItem) {
  activeRefId.value = item.id;
  refDrawerOpen.value = true;
}

async function onPackImported(created?: ReferenceAnalysisItem) {
  await loadAll();
  if (created) {
    openRefDrawer(created);
  }
}

async function handleImportLocalDir() {
  scanningLocalPacks.value = true;
  try {
    const res = await importLocalKnowledgePacks({
      archiveCategory: 'auto',
      archiveStatus: 'inbox',
      skipDuplicates: true,
    });
    if (!res.summary.total) {
      message.info('拆解素材/ 目录下未发现 .zip 拆解包');
      return;
    }
    if (res.summary.failedCount > 0) {
      message.warning(
        `扫描 拆解素材/：新导入 ${res.summary.importedCount} 个，跳过重复 ${res.summary.skippedCount} 个，失败 ${res.summary.failedCount} 个`,
      );
    } else {
      message.success(
        `扫描 拆解素材/ 完成：新导入 ${res.summary.importedCount} 个，跳过已存在 ${res.summary.skippedCount} 个`,
      );
    }
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    scanningLocalPacks.value = false;
  }
}

async function handleReparseAllPacks() {
  reparsingAllPacks.value = true;
  try {
    const res = await batchReparseKnowledgeReferences({ allPacks: true, syncLinked: true });
    if (!res.summary.total) {
      message.info('当前归档库暂无可重洗的拆解包');
      return;
    }
    const { reparsedCount, updatedCasesCount, updatedRulesCount } = res.summary;
    if (res.failed.length > 0) {
      message.warning(
        `重洗完成：成功 ${reparsedCount} 个拆解包，同步更新 ${updatedCasesCount} 个案例、${updatedRulesCount} 条规则（失败 ${res.failed.length} 个）`,
      );
    } else {
      message.success(
        `重洗全部拆解包完成：已重新解析 ${reparsedCount} 个包，同步修正 ${updatedCasesCount} 个案例、${updatedRulesCount} 条规则`,
      );
    }
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    reparsingAllPacks.value = false;
  }
}

async function handleReparseSingle(item: ReferenceAnalysisItem) {
  if (!isPackReference(item)) return;
  reparsingRefIds[item.id] = true;
  try {
    const res = await reparseKnowledgeReference(item.id, { syncLinked: true, forceReinfer: true });
    message.success(
      `已重新解析「${res.reference.title}」：同步修正 ${res.updatedCasesCount} 个案例、${res.updatedRulesCount} 条规则`,
    );
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    reparsingRefIds[item.id] = false;
  }
}

/* ---------- 拆解归档库多选批量操作 ---------- */
const selectedRefIds = ref<string[]>([]);
const batchRefWorking = ref(false);
const batchRefForm = reactive({
  archiveCategory: 'keep',
  archiveStatus: 'keep',
  rating: 0 as number,
});

const batchCategoryOptions = computed(() => [
  { label: '分类保持不变', value: 'keep' },
  ...refCategoryValueOptions.value,
]);
const batchStatusOptions = computed(() => [
  { label: '状态保持不变', value: 'keep' },
  ...refStatusValueOptions.value,
]);
const batchRatingOptions = [
  { label: '评分保持不变', value: 0 },
  { label: '★ 5 分', value: 5 },
  { label: '★ 4 分', value: 4 },
  { label: '★ 3 分', value: 3 },
  { label: '★ 2 分', value: 2 },
  { label: '★ 1 分', value: 1 },
];

const allFilteredRefsSelected = computed(
  () =>
    filteredReferences.value.length > 0 &&
    filteredReferences.value.every((r) => selectedRefIds.value.includes(r.id)),
);

function toggleRefSelected(id: string, checked: boolean) {
  if (checked) {
    if (!selectedRefIds.value.includes(id)) {
      selectedRefIds.value = [...selectedRefIds.value, id];
    }
  } else {
    selectedRefIds.value = selectedRefIds.value.filter((x) => x !== id);
  }
}

function toggleSelectAllRefs() {
  if (allFilteredRefsSelected.value) {
    const visible = new Set(filteredReferences.value.map((r) => r.id));
    selectedRefIds.value = selectedRefIds.value.filter((id) => !visible.has(id));
  } else {
    const merged = new Set([...selectedRefIds.value, ...filteredReferences.value.map((r) => r.id)]);
    selectedRefIds.value = Array.from(merged);
  }
}

async function handleBatchUpdateRefs() {
  if (!selectedRefIds.value.length) return;
  if (
    batchRefForm.archiveCategory === 'keep' &&
    batchRefForm.archiveStatus === 'keep' &&
    batchRefForm.rating <= 0
  ) {
    message.warning('请至少选择一项要批量修改的分类、状态或评分');
    return;
  }
  batchRefWorking.value = true;
  try {
    const res = await batchUpdateKnowledgeReferences({
      ids: selectedRefIds.value,
      archiveCategory: batchRefForm.archiveCategory,
      archiveStatus: batchRefForm.archiveStatus,
      rating: batchRefForm.rating > 0 ? batchRefForm.rating : null,
    });
    message.success(`已批量更新 ${res.updated.length} 条拆解归档`);
    batchRefForm.archiveCategory = 'keep';
    batchRefForm.archiveStatus = 'keep';
    batchRefForm.rating = 0;
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchRefWorking.value = false;
  }
}

async function handleBatchReparseRefs() {
  if (!selectedRefIds.value.length) return;
  batchRefWorking.value = true;
  try {
    const res = await batchReparseKnowledgeReferences({
      ids: selectedRefIds.value,
      syncLinked: true,
    });
    const { reparsedCount, updatedCasesCount, updatedRulesCount } = res.summary;
    const skippedNote = res.skipped.length ? `，跳过非拆解包 ${res.skipped.length} 条` : '';
    const failedNote = res.failed.length ? `，失败 ${res.failed.length} 条` : '';
    message.success(
      `批量重新解析完成：重洗 ${reparsedCount} 个包，更新 ${updatedCasesCount} 个案例、${updatedRulesCount} 条规则${skippedNote}${failedNote}`,
    );
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchRefWorking.value = false;
  }
}

async function handleBatchPromoteRefs() {
  if (!selectedRefIds.value.length) return;
  batchRefWorking.value = true;
  try {
    const res = await batchPromoteKnowledgeCandidates({
      referenceIds: selectedRefIds.value,
      stages: ['director'],
      saveAsCases: true,
      createRules: true,
      activateRules: true,
    });
    message.success(
      `跨包批量优化导演完成：处理 ${res.processedReferences.length} 个拆解包，新增 ${res.createdCases.length} 个案例、激活 ${res.createdRules.length} 条导演规则`,
    );
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchRefWorking.value = false;
  }
}

async function handleBatchDeleteRefs() {
  if (!selectedRefIds.value.length) return;
  batchRefWorking.value = true;
  try {
    const res = await batchDeleteKnowledgeReferences(selectedRefIds.value);
    if (activeRefId.value && res.deletedIds.includes(activeRefId.value)) {
      refDrawerOpen.value = false;
    }
    selectedRefIds.value = [];
    message.success(`已批量删除 ${res.deletedIds.length} 条拆解归档及磁盘文件`);
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchRefWorking.value = false;
  }
}

async function handleDeleteReference(id: string) {
  try {
    await deleteKnowledgeReference(id);
    if (activeRefId.value === id) refDrawerOpen.value = false;
    message.success('已删除参考拆解');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

function promoteReferenceToCase(refItem: ReferenceAnalysisItem) {
  activeTab.value = 'cases';
  casesTabRef.value?.openFromReference(refItem);
}

function handlePromoteCaseToRule(c: KnowledgeCaseItem) {
  activeTab.value = 'rules';
  rulesTabRef.value?.openFromCase(c);
}

function handleAdoptHypothesis(payload: {
  hypothesis: OptimizationSuggestionPayload['hypotheses'][number];
  genre?: string;
}) {
  activeTab.value = 'rules';
  rulesTabRef.value?.openFromHypothesis(payload.hypothesis, payload.genre);
}

function formatTime(iso?: string | null) {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}
</script>

<template>
  <div class="page-shell">
    <div class="fixed-page-header">
      <div class="page-head">
        <div>
          <h2 class="page-title">创作知识与导演进化工作区</h2>
          <NText depth="3" style="font-size: 12.5px">
            Gemini 多维拆解归档分类 → 候选知识批量晋升导演规则 → 按需检索注入 → A/B 对照与回滚
          </NText>
        </div>
        <NSpace>
          <NTag size="small" :bordered="false" type="info">
            项目 {{ projects.length }} · 归档 {{ summary?.counts.references ?? references.length }}
          </NTag>
          <NTag size="small" :bordered="false" type="success">
            已激活规则 {{ summary?.counts.activeRules ?? 0 }} / {{ summary?.counts.rules ?? 0 }}
          </NTag>
          <NButton size="small" secondary :loading="loading" @click="loadAll">刷新</NButton>
        </NSpace>
      </div>

      <NAlert :type="modelBannerType" :title="modelBannerTitle">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap">
          <div style="flex: 1; min-width: 260px">
            <div>{{ modelBannerDetail }}</div>
            <div v-if="roleHintItems.length" class="role-hint-list">
              <div v-for="item in roleHintItems" :key="item.key" class="role-hint-row">
                <NTag
                  size="tiny"
                  :bordered="false"
                  :type="item.entry.ready ? 'success' : 'warning'"
                >
                  {{ item.title }} · {{ item.entry.ready ? '已就绪' : item.entry.status || 'unbound' }}
                </NTag>
                <span v-if="item.entry.bindingHint" class="role-hint-text">{{ item.entry.bindingHint }}</span>
                <NSpace v-if="item.entry.recommendedCapabilities?.length" :size="4">
                  <NTag
                    v-for="cap in item.entry.recommendedCapabilities"
                    :key="cap"
                    size="tiny"
                    :bordered="false"
                  >
                    {{ cap }}
                  </NTag>
                </NSpace>
              </div>
            </div>
          </div>
          <NButton size="tiny" type="primary" secondary @click="router.push('/settings')">
            前往系统设置 → 角色配置
          </NButton>
        </div>
      </NAlert>
    </div>

    <NSpin :show="loading" class="fixed-spin">
      <NTabs v-model:value="activeTab" type="line" animated class="fixed-tabs">
        <!-- ==================== Tab 1: 拆解归档库 ==================== -->
        <NTabPane name="references" tab="拆解归档库">
          <div class="toolbar-row">
            <NSpace align="center" :wrap="true">
              <NButton type="primary" size="small" @click="packModal = true">
                + 批量导入 Gemini 拆解包 (.zip / .md / .json)
              </NButton>
              <NButton size="small" type="info" secondary :loading="scanningLocalPacks" @click="handleImportLocalDir">
                扫描导入 拆解素材/ 目录
              </NButton>
              <NButton
                size="small"
                type="warning"
                secondary
                :loading="reparsingAllPacks"
                @click="handleReparseAllPacks"
              >
                重洗全部拆解包
              </NButton>
              <NButton size="small" secondary @click="manualRefModal = true">
                + 文本笔记
              </NButton>
              <NButton size="small" secondary @click="analyzeModal = true">
                模型拆解关键帧
              </NButton>
            </NSpace>
            <NSpace align="center" :wrap="true" :size="8">
              <NInput
                v-model:value="refKeyword"
                size="small"
                placeholder="搜索作品/别名/标签/手法…"
                clearable
                style="width: 180px"
              />
              <NSelect v-model:value="refFilterCategory" size="small" :options="refCategoryFilterOptions" style="width: 142px" />
              <NSelect v-model:value="refFilterStatus" size="small" :options="refStatusFilterOptions" style="width: 128px" />
              <NSelect v-model:value="refFilterGenre" size="small" :options="refGenreFilterOptions" style="width: 120px" />
              <NButton v-if="filteredReferences.length" size="small" secondary @click="toggleSelectAllRefs">
                {{ allFilteredRefsSelected ? '取消全选' : `全选当前 (${filteredReferences.length})` }}
              </NButton>
            </NSpace>
          </div>

          <div v-if="selectedRefIds.length" class="batch-bar">
            <NSpace align="center" :wrap="true" :size="8">
              <NText strong style="font-size: 12.5px">已选 {{ selectedRefIds.length }} 个拆解归档</NText>
              <NSelect v-model:value="batchRefForm.archiveCategory" size="tiny" :options="batchCategoryOptions" style="width: 145px" />
              <NSelect v-model:value="batchRefForm.archiveStatus" size="tiny" :options="batchStatusOptions" style="width: 130px" />
              <NSelect v-model:value="batchRefForm.rating" size="tiny" :options="batchRatingOptions" style="width: 118px" />
              <NButton size="tiny" type="primary" secondary :loading="batchRefWorking" @click="handleBatchUpdateRefs">
                批量更新分类/状态
              </NButton>
            </NSpace>
            <NSpace align="center" :size="6">
              <NButton size="tiny" type="warning" secondary :loading="batchRefWorking" @click="handleBatchReparseRefs">
                批量重新解析
              </NButton>
              <NButton size="tiny" type="success" :loading="batchRefWorking" @click="handleBatchPromoteRefs">
                批量晋升导演规则并激活
              </NButton>
              <NPopconfirm @positive-click="handleBatchDeleteRefs">
                <template #trigger>
                  <NButton size="tiny" type="error" secondary :loading="batchRefWorking">
                    批量删除 ({{ selectedRefIds.length }})
                  </NButton>
                </template>
                确定永久删除选中的 {{ selectedRefIds.length }} 个参考拆解及其磁盘归档包？
              </NPopconfirm>
              <NButton size="tiny" quaternary @click="selectedRefIds = []">清空</NButton>
            </NSpace>
          </div>

          <NEmpty
            v-if="!filteredReferences.length"
            description="暂无匹配的拆解归档记录 — 可批量上传多个 Gemini .zip 拆解包或一键扫描「拆解素材/」"
            style="margin: 36px 0"
          />

          <div v-else class="card-stack">
            <NCard v-for="item in filteredReferences" :key="item.id" size="small">
              <template #header>
                <div class="card-check-title">
                  <NCheckbox
                    :checked="selectedRefIds.includes(item.id)"
                    @update:checked="(val) => toggleRefSelected(item.id, val)"
                  />
                  <span>{{ item.title }}</span>
                </div>
              </template>
              <template #header-extra>
                <NSpace :size="6" align="center" :wrap="true">
                  <NTag size="tiny" type="info" :bordered="false">
                    {{ categoryLabel(item.archiveCategory) }}
                  </NTag>
                  <NTag size="tiny" :type="archiveStatusTagType(item.archiveStatus)" :bordered="false">
                    {{ archiveStatusLabel(item.archiveStatus) }}
                  </NTag>
                  <NTag v-if="item.rating" size="tiny" type="warning" :bordered="false">
                    ★ {{ item.rating }}
                  </NTag>
                  <NTag v-if="item.packFiles?.length" size="tiny" :bordered="false">
                    归档 {{ item.packFiles.length }} 文件
                  </NTag>
                  <NTag v-if="item.candidates?.length" size="tiny" type="success" :bordered="false">
                    候选知识 {{ item.candidates.length }} 条
                  </NTag>
                  <NTag v-if="item.genre" size="tiny" :bordered="false">{{ item.genre }}</NTag>
                  <NButton size="tiny" type="primary" secondary @click="openRefDrawer(item)">
                    查看归档 / 优化导演
                  </NButton>
                  <NButton
                    v-if="isPackReference(item)"
                    size="tiny"
                    type="warning"
                    secondary
                    :loading="Boolean(reparsingRefIds[item.id])"
                    @click="handleReparseSingle(item)"
                  >
                    重新解析
                  </NButton>
                  <NButton size="tiny" secondary @click="promoteReferenceToCase(item)">
                    提炼案例
                  </NButton>
                  <NPopconfirm @positive-click="handleDeleteReference(item.id)">
                    <template #trigger>
                      <NButton size="tiny" quaternary type="error">删除</NButton>
                    </template>
                    确定删除该参考拆解及其归档文件？
                  </NPopconfirm>
                </NSpace>
              </template>

              <div class="ref-meta">
                <span v-if="item.packSummary?.filename">拆解包：{{ item.packSummary.filename }}</span>
                <span v-if="item.sourceLabel">来源：{{ item.sourceLabel }}</span>
                <span v-if="item.timeRange">时段：{{ item.timeRange }}</span>
                <span v-if="item.modelInfo?.modelName">模型：{{ item.modelInfo.modelName }}（{{ item.modelInfo.agentRole }}）</span>
                <span>更新：{{ formatTime(item.updatedAt) }}</span>
              </div>

              <div class="ref-grid">
                <div class="ref-col">
                  <div class="ref-col-title">实际观察（Observations）</div>
                  <ul v-if="item.observations.length" class="ref-list">
                    <li v-for="(obs, idx) in item.observations.slice(0, 6)" :key="idx">{{ obs }}</li>
                  </ul>
                  <NText v-else depth="3" style="font-size: 12px">未填写观察条目</NText>
                </div>

                <div class="ref-col">
                  <div class="ref-col-title">推断解释（Inferences）</div>
                  <ul v-if="item.inferences.length" class="ref-list">
                    <li v-for="(inf, idx) in item.inferences.slice(0, 6)" :key="idx">{{ inf }}</li>
                  </ul>
                  <NText v-else depth="3" style="font-size: 12px">未填写推断条目</NText>
                </div>

                <div class="ref-col">
                  <div class="ref-col-title">可迁移方法（Transferable）</div>
                  <ul v-if="item.transferableMethods.length" class="ref-list">
                    <li v-for="(m, idx) in item.transferableMethods.slice(0, 6)" :key="idx">{{ m }}</li>
                  </ul>
                  <NText v-else depth="3" style="font-size: 12px">未填写可迁移方法</NText>
                </div>

                <div class="ref-col">
                  <div class="ref-col-title">原作特有要素（避免照搬）</div>
                  <ul v-if="item.sourceSpecifics.length" class="ref-list">
                    <li v-for="(sp, idx) in item.sourceSpecifics.slice(0, 6)" :key="idx">{{ sp }}</li>
                  </ul>
                  <NText v-else depth="3" style="font-size: 12px">未标注原作特有要素</NText>
                </div>
              </div>

              <NSpace v-if="item.tags?.length" :size="4" style="margin-top: 8px">
                <NTag v-for="t in item.tags" :key="t" size="tiny" :bordered="false">#{{ t }}</NTag>
              </NSpace>

              <NCollapse v-if="item.rawNotes && !item.packFiles?.length" style="margin-top: 8px">
                <NCollapseItem title="查看原始拆解笔记" name="raw">
                  <pre>{{ item.rawNotes }}</pre>
                </NCollapseItem>
              </NCollapse>
            </NCard>
          </div>
        </NTabPane>

        <!-- ==================== Tab 2: 案例库 ==================== -->
        <NTabPane name="cases" tab="案例库">
          <KnowledgeCasesTab
            ref="casesTabRef"
            :cases="cases"
            @refresh="loadAll"
            @promote-to-rule="handlePromoteCaseToRule"
          />
        </NTabPane>

        <!-- ==================== Tab 3: 规则与按需检索 ==================== -->
        <NTabPane name="rules" tab="规则与按需检索">
          <KnowledgeRulesTab ref="rulesTabRef" :rules="rules" @refresh="loadAll" />
        </NTabPane>

        <!-- ==================== Tab 4: 对照实验与回滚 ==================== -->
        <NTabPane name="experiments" tab="对照实验与回滚">
          <KnowledgeExperimentsTab
            :experiments="experiments"
            :rules="rules"
            :recent-jobs="recentJobs"
            :optimizer-ready="optimizerReady"
            @refresh="loadAll"
            @adopt-hypothesis="handleAdoptHypothesis"
          />
        </NTabPane>
      </NTabs>
    </NSpin>

    <!-- 弹窗与抽屉 -->
    <KnowledgeManualModals
      v-model:manual-show="manualRefModal"
      v-model:analyze-show="analyzeModal"
      :image-resources="imageResources"
      @saved="loadAll"
    />

    <KnowledgePackImportModal
      v-model:show="packModal"
      :taxonomy="taxonomy"
      @imported="onPackImported"
    />

    <KnowledgeRefDrawer
      v-model:show="refDrawerOpen"
      :reference="activeRef"
      :taxonomy="taxonomy"
      @updated="loadAll"
    />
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

.role-hint-list {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.role-hint-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
}

.role-hint-text {
  color: var(--text-2);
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

.batch-bar {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: 6px;
  border: 1px solid var(--accent);
  background: rgba(124, 92, 255, 0.08);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.card-check-title {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
