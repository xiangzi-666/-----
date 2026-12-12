<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import {
  NAlert,
  NButton,
  NCard,
  NCheckbox,
  NCollapse,
  NCollapseItem,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NPopconfirm,
  NRate,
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
  batchDeleteKnowledgeReferences,
  batchPromoteKnowledgeCandidates,
  batchUpdateKnowledgeReferences,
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
  fetchKnowledgePackFile,
  fetchKnowledgeReferences,
  fetchKnowledgeRules,
  fetchKnowledgeSummary,
  fetchKnowledgeTaxonomy,
  fetchProjects,
  fetchResources,
  importKnowledgePack,
  importKnowledgePackBatch,
  importLocalKnowledgePacks,
  optimizeKnowledge,
  promoteKnowledgeCandidates,
  retrieveKnowledge,
  rollbackKnowledgeRule,
  updateKnowledgeCase,
  updateKnowledgeReference,
  type JobRecord,
  type KnowledgeCaseItem,
  type KnowledgeExperimentItem,
  type KnowledgeRetrievalResult,
  type KnowledgeRuleItem,
  type KnowledgeStage,
  type KnowledgeSummaryPayload,
  type KnowledgeTaxonomyPayload,
  type OptimizationSuggestionPayload,
  type PackCandidateItem,
  type PackFileItem,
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

async function loadAll() {
  loading.value = true;
  try {
    const [sum, tax, refs, cs, rls, exps, resList, jobList, projList] = await Promise.all([
      fetchKnowledgeSummary(),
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
    selectedCaseIds.value = selectedCaseIds.value.filter((id) => cs.some((c) => c.id === id));
    selectedRuleIds.value = selectedRuleIds.value.filter((id) => rls.some((r) => r.id === id));
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadAll();
});

/* ==================== Tab 1: 参考拆解与 Gemini 拆解归档库 ==================== */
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

/* ---------- Gemini 拆解包导入（支持单包/多 ZIP 批量/扫描本地 拆解素材/） ---------- */
const packModal = ref(false);
const importingPack = ref(false);
const scanningLocalPacks = ref(false);
const packFileInput = ref<HTMLInputElement | null>(null);
const packZipQueue = ref<Array<{ filename: string; sizeBytes: number; zipBase64: string }>>([]);
const packSkipDuplicates = ref(true);
const packBatchProgress = ref('');
const packForm = reactive({
  filename: '',
  zipBase64: '',
  files: [] as Array<{ filename: string; content: string }>,
  rawText: '',
  title: '',
  genre: '',
  archiveCategory: 'auto',
  archiveStatus: 'inbox',
  rating: 4 as number,
  sourceUrl: '',
  tagsText: '',
  notes: '',
});

const packCategoryOptions = computed(() => [
  { label: '自动按内容分类', value: 'auto' },
  ...refCategoryValueOptions.value,
]);

function resetPackForm() {
  packZipQueue.value = [];
  packBatchProgress.value = '';
  packForm.filename = '';
  packForm.zipBase64 = '';
  packForm.files = [];
  packForm.rawText = '';
  packForm.title = '';
  packForm.genre = '';
  packForm.archiveCategory = 'auto';
  packForm.archiveStatus = 'inbox';
  packForm.rating = 4;
  packForm.sourceUrl = '';
  packForm.tagsText = '';
  packForm.notes = '';
  if (packFileInput.value) packFileInput.value.value = '';
}

function removePackFromQueue(filename: string) {
  packZipQueue.value = packZipQueue.value.filter((p) => p.filename !== filename);
  if (packZipQueue.value.length === 1) {
    packForm.filename = packZipQueue.value[0].filename;
    packForm.zipBase64 = packZipQueue.value[0].zipBase64;
  } else if (!packZipQueue.value.length) {
    packForm.filename = '';
    packForm.zipBase64 = '';
  }
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

async function onPackFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const list = Array.from(input.files || []);
  if (!list.length) return;
  try {
    const zipFiles = list.filter((f) => f.name.toLowerCase().endsWith('.zip'));
    if (zipFiles.length) {
      const loaded: Array<{ filename: string; sizeBytes: number; zipBase64: string }> = [];
      for (const zf of zipFiles) {
        loaded.push({
          filename: zf.name,
          sizeBytes: zf.size,
          zipBase64: await readAsBase64(zf),
        });
      }
      packZipQueue.value = loaded;
      packForm.files = [];
      packForm.filename = loaded.length === 1 ? loaded[0].filename : `${loaded.length} 个拆解 ZIP 包`;
      packForm.zipBase64 = loaded.length === 1 ? loaded[0].zipBase64 : '';
      if (loaded.length === 1 && !packForm.title) {
        packForm.title = loaded[0].filename.replace(/\.zip$/i, '');
      }
      return;
    }
    const textFiles: Array<{ filename: string; content: string }> = [];
    for (const f of list) {
      textFiles.push({
        filename: f.name,
        content: await f.text(),
      });
    }
    packZipQueue.value = [];
    packForm.zipBase64 = '';
    packForm.files = textFiles;
    packForm.filename = textFiles.length === 1 ? textFiles[0].filename : `${textFiles.length} 个拆解文件`;
    if (!packForm.title && textFiles[0]) {
      packForm.title = textFiles[0].filename.replace(/\.(md|txt|json)$/i, '');
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function submitImportPack() {
  if (!packZipQueue.value.length && !packForm.zipBase64 && !packForm.files.length && !packForm.rawText.trim()) {
    message.warning('请选择一个或多个 .zip / .md / .json 拆解包，或粘贴 Gemini 拆解文本');
    return;
  }
  importingPack.value = true;
  packBatchProgress.value = '';
  try {
    if (packZipQueue.value.length >= 1) {
      // 分片批量发送，单批控制 <= 6MB base64 且 <= 8 个包
      const chunks: Array<Array<{ filename: string; sizeBytes: number; zipBase64: string }>> = [];
      let current: Array<{ filename: string; sizeBytes: number; zipBase64: string }> = [];
      let currentBytes = 0;
      for (const item of packZipQueue.value) {
        if (current.length && (current.length >= 8 || currentBytes + item.zipBase64.length > 6 * 1024 * 1024)) {
          chunks.push(current);
          current = [];
          currentBytes = 0;
        }
        current.push(item);
        currentBytes += item.zipBase64.length;
      }
      if (current.length) chunks.push(current);

      let importedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      let firstCreated: ReferenceAnalysisItem | null = null;
      let processed = 0;

      for (const chunk of chunks) {
        packBatchProgress.value = `正在批量导入拆解包 (${processed + 1}~${processed + chunk.length} / ${packZipQueue.value.length})…`;
        const res = await importKnowledgePackBatch({
          items: chunk.map((z) => ({
            filename: z.filename,
            zipBase64: z.zipBase64,
            ...(packZipQueue.value.length === 1 && packForm.title.trim() ? { title: packForm.title.trim() } : {}),
            ...(packForm.sourceUrl.trim() ? { sourceUrl: packForm.sourceUrl.trim() } : {}),
            ...(packForm.notes.trim() ? { notes: packForm.notes.trim() } : {}),
          })),
          defaultCategory: packForm.archiveCategory,
          defaultStatus: packForm.archiveStatus,
          defaultGenre: packForm.genre.trim() || undefined,
          defaultRating: packForm.rating,
          defaultTags: packForm.tagsText,
          skipDuplicates: packSkipDuplicates.value,
        });
        importedCount += res.summary.importedCount;
        skippedCount += res.summary.skippedCount;
        failedCount += res.summary.failedCount;
        if (!firstCreated && res.imported.length) firstCreated = res.imported[0];
        processed += chunk.length;
      }

      packModal.value = false;
      const totalQueue = packZipQueue.value.length;
      resetPackForm();
      if (failedCount > 0) {
        message.warning(`批量导入完成：成功 ${importedCount}，跳过重复 ${skippedCount}，失败 ${failedCount}`);
      } else {
        message.success(`批量导入完成：新入库 ${importedCount} 个拆解包` + (skippedCount ? `（跳过重复 ${skippedCount} 个）` : ''));
      }
      await loadAll();
      if (totalQueue === 1 && firstCreated) {
        openRefDrawer(firstCreated);
      }
      return;
    }

    const created = await importKnowledgePack({
      filename: packForm.filename || undefined,
      files: packForm.files.length ? packForm.files : undefined,
      rawText: packForm.rawText.trim() || undefined,
      title: packForm.title.trim() || undefined,
      genre: packForm.genre.trim() || undefined,
      archiveCategory: packForm.archiveCategory,
      archiveStatus: packForm.archiveStatus,
      rating: packForm.rating,
      sourceUrl: packForm.sourceUrl.trim() || undefined,
      tags: packForm.tagsText,
      notes: packForm.notes.trim() || undefined,
    });
    packModal.value = false;
    resetPackForm();
    const fc = created.packFiles?.length || 0;
    const cc = created.candidates?.length || 0;
    message.success(`拆解包已导入归档（${fc} 个文件，识别 ${cc} 条知识候选）`);
    await loadAll();
    openRefDrawer(created);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    importingPack.value = false;
    packBatchProgress.value = '';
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

/* ---------- 案例库 / 规则库多选批量操作 ---------- */
const selectedCaseIds = ref<string[]>([]);
const batchCaseWorking = ref(false);
const allFilteredCasesSelected = computed(
  () =>
    filteredCases.value.length > 0 &&
    filteredCases.value.every((c) => selectedCaseIds.value.includes(c.id)),
);

function toggleCaseSelected(id: string, checked: boolean) {
  if (checked) {
    if (!selectedCaseIds.value.includes(id)) selectedCaseIds.value = [...selectedCaseIds.value, id];
  } else {
    selectedCaseIds.value = selectedCaseIds.value.filter((x) => x !== id);
  }
}

function toggleSelectAllCases() {
  if (allFilteredCasesSelected.value) {
    const visible = new Set(filteredCases.value.map((c) => c.id));
    selectedCaseIds.value = selectedCaseIds.value.filter((id) => !visible.has(id));
  } else {
    selectedCaseIds.value = Array.from(new Set([...selectedCaseIds.value, ...filteredCases.value.map((c) => c.id)]));
  }
}

async function handleBatchCaseStatus(status: 'verified' | 'archived') {
  if (!selectedCaseIds.value.length) return;
  batchCaseWorking.value = true;
  let ok = 0;
  try {
    for (const id of selectedCaseIds.value) {
      await updateKnowledgeCase(id, { status });
      ok += 1;
    }
    selectedCaseIds.value = [];
    message.success(`已批量将 ${ok} 个案例更新为 ${status}`);
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchCaseWorking.value = false;
  }
}

async function handleBatchDeleteCases() {
  if (!selectedCaseIds.value.length) return;
  batchCaseWorking.value = true;
  let ok = 0;
  try {
    for (const id of selectedCaseIds.value) {
      await deleteKnowledgeCase(id);
      ok += 1;
    }
    selectedCaseIds.value = [];
    message.success(`已批量删除 ${ok} 个案例`);
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchCaseWorking.value = false;
  }
}

const selectedRuleIds = ref<string[]>([]);
const batchRuleWorking = ref(false);
const allFilteredRulesSelected = computed(
  () =>
    filteredRules.value.length > 0 &&
    filteredRules.value.every((r) => selectedRuleIds.value.includes(r.id)),
);

function toggleRuleSelected(id: string, checked: boolean) {
  if (checked) {
    if (!selectedRuleIds.value.includes(id)) selectedRuleIds.value = [...selectedRuleIds.value, id];
  } else {
    selectedRuleIds.value = selectedRuleIds.value.filter((x) => x !== id);
  }
}

function toggleSelectAllRules() {
  if (allFilteredRulesSelected.value) {
    const visible = new Set(filteredRules.value.map((r) => r.id));
    selectedRuleIds.value = selectedRuleIds.value.filter((id) => !visible.has(id));
  } else {
    selectedRuleIds.value = Array.from(new Set([...selectedRuleIds.value, ...filteredRules.value.map((r) => r.id)]));
  }
}

async function handleBatchActivateRules() {
  if (!selectedRuleIds.value.length) return;
  batchRuleWorking.value = true;
  let ok = 0;
  try {
    for (const id of selectedRuleIds.value) {
      await activateKnowledgeRule(id, { notes: '工作台批量激活' });
      ok += 1;
    }
    selectedRuleIds.value = [];
    message.success(`已批量激活 ${ok} 条创作规则`);
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchRuleWorking.value = false;
  }
}

async function handleBatchDeleteRules() {
  if (!selectedRuleIds.value.length) return;
  batchRuleWorking.value = true;
  let ok = 0;
  try {
    for (const id of selectedRuleIds.value) {
      await deleteKnowledgeRule(id);
      ok += 1;
    }
    selectedRuleIds.value = [];
    message.success(`已批量删除 ${ok} 条创作规则`);
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchRuleWorking.value = false;
  }
}

/* ---------- 拆解归档详情抽屉 & 导演批量晋升 ---------- */
const refDrawerOpen = ref(false);
const activeRefId = ref<string | null>(null);
const drawerSubTab = ref<'candidates' | 'files' | 'fingerprint'>('candidates');
const activeRef = computed(
  () => references.value.find((r) => r.id === activeRefId.value) || null,
);

const drawerEditForm = reactive({
  archiveCategory: 'general',
  archiveStatus: 'inbox',
  genre: '',
  rating: 0,
  tagsText: '',
});
const savingArchiveMeta = ref(false);

const candidateStageFilter = ref<'all' | KnowledgeStage>('all');
const selectedCandidateIds = ref<string[]>([]);
const promoteSaveCases = ref(true);
const promoteActivateRules = ref(true);
const promotingCandidates = ref(false);

const selectedFileName = ref<string | null>(null);
const fileContentLoading = ref(false);
const fileContentCache = reactive<Record<string, { content: string; format: string; sizeBytes: number }>>({});

function openRefDrawer(item: ReferenceAnalysisItem) {
  activeRefId.value = item.id;
  drawerEditForm.archiveCategory = item.archiveCategory || 'general';
  drawerEditForm.archiveStatus = item.archiveStatus || 'inbox';
  drawerEditForm.genre = item.genre || '';
  drawerEditForm.rating = Number(item.rating || 0);
  drawerEditForm.tagsText = (item.tags || []).join(', ');
  candidateStageFilter.value = 'all';
  const directorUnpromoted = (item.candidates || [])
    .filter((c) => c.stage === 'director' && !c.promotedRuleId)
    .map((c) => c.knowledgeId);
  selectedCandidateIds.value = directorUnpromoted.length
    ? directorUnpromoted
    : (item.candidates || []).filter((c) => !c.promotedRuleId).map((c) => c.knowledgeId);
  drawerSubTab.value = (item.candidates?.length || 0) > 0 ? 'candidates' : (item.packFiles?.length || 0) > 0 ? 'files' : 'fingerprint';
  selectedFileName.value = null;
  refDrawerOpen.value = true;
  if (item.packFiles?.length) {
    void selectPackFile(item.id, item.packFiles[0].filename);
  }
}

async function saveArchiveMeta() {
  if (!activeRef.value) return;
  savingArchiveMeta.value = true;
  try {
    await updateKnowledgeReference(activeRef.value.id, {
      archiveCategory: drawerEditForm.archiveCategory,
      archiveStatus: drawerEditForm.archiveStatus,
      genre: drawerEditForm.genre,
      rating: drawerEditForm.rating || null,
      tags: drawerEditForm.tagsText,
    });
    message.success('归档分类与状态已更新');
    await loadAll();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingArchiveMeta.value = false;
  }
}

const filteredDrawerCandidates = computed(() => {
  const list = activeRef.value?.candidates || [];
  if (candidateStageFilter.value === 'all') return list;
  return list.filter((c) => c.stage === candidateStageFilter.value);
});

const groupedDrawerFiles = computed(() => {
  const files = activeRef.value?.packFiles || [];
  const groups: Array<{ id: string; label: string; files: PackFileItem[] }> = [];
  const dims = taxonomy.value.dimensions || [];
  const placed = new Set<string>();
  for (const dim of dims) {
    const items = files.filter((f) => f.dimension === dim.id);
    if (items.length) {
      items.forEach((f) => placed.add(f.filename));
      groups.push({ id: dim.id, label: dim.label, files: items });
    }
  }
  const rest = files.filter((f) => !placed.has(f.filename));
  if (rest.length) {
    groups.push({ id: 'other', label: '其他归档文件', files: rest });
  }
  return groups;
});

function toggleCandidate(id: string, checked: boolean) {
  if (checked) {
    if (!selectedCandidateIds.value.includes(id)) {
      selectedCandidateIds.value = [...selectedCandidateIds.value, id];
    }
  } else {
    selectedCandidateIds.value = selectedCandidateIds.value.filter((x) => x !== id);
  }
}

function selectDirectorCandidates() {
  if (!activeRef.value) return;
  candidateStageFilter.value = 'director';
  selectedCandidateIds.value = (activeRef.value.candidates || [])
    .filter((c) => c.stage === 'director' && !c.promotedRuleId)
    .map((c) => c.knowledgeId);
}

function selectAllUnpromotedCandidates() {
  if (!activeRef.value) return;
  selectedCandidateIds.value = filteredDrawerCandidates.value
    .filter((c) => !c.promotedRuleId)
    .map((c) => c.knowledgeId);
}

async function handlePromoteSelectedCandidates() {
  if (!activeRef.value) return;
  if (!selectedCandidateIds.value.length) {
    message.warning('请先勾选要转化为规则的候选知识条');
    return;
  }
  promotingCandidates.value = true;
  try {
    const res = await promoteKnowledgeCandidates(activeRef.value.id, {
      candidateIds: selectedCandidateIds.value,
      saveAsCases: promoteSaveCases.value,
      createRules: true,
      activateRules: promoteActivateRules.value,
    });
    message.success(
      `已写入 ${res.createdCases.length} 个案例、${res.createdRules.length} 条规则` +
        (promoteActivateRules.value ? '（已激活生效，导演阶段将自动按需检索）' : ''),
    );
    await loadAll();
    const updated = references.value.find((r) => r.id === activeRef.value?.id);
    if (updated) {
      drawerEditForm.archiveStatus = updated.archiveStatus || drawerEditForm.archiveStatus;
      selectedCandidateIds.value = (updated.candidates || [])
        .filter((c) => !c.promotedRuleId)
        .map((c) => c.knowledgeId);
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    promotingCandidates.value = false;
  }
}

async function selectPackFile(refId: string, filename: string) {
  selectedFileName.value = filename;
  const cacheKey = `${refId}::${filename}`;
  if (fileContentCache[cacheKey]) return;
  fileContentLoading.value = true;
  try {
    const data = await fetchKnowledgePackFile(refId, filename);
    fileContentCache[cacheKey] = {
      content: data.content,
      format: data.format,
      sizeBytes: data.sizeBytes,
    };
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    fileContentLoading.value = false;
  }
}

const activePackFileContent = computed(() => {
  if (!activeRef.value || !selectedFileName.value) return null;
  return fileContentCache[`${activeRef.value.id}::${selectedFileName.value}`] || null;
});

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
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap">
          <span>{{ modelBannerDetail }}</span>
          <NButton size="tiny" secondary @click="router.push('/settings')">前往模型与角色绑定</NButton>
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
          <div class="toolbar-row">
            <NSpace>
              <NButton type="primary" size="small" @click="openNewCaseModal">+ 新建结构化案例</NButton>
              <NInput v-model:value="caseKeyword" size="small" placeholder="搜索案例标题/手法/标签…" clearable style="width: 200px" />
              <NSelect v-model:value="caseFilterStage" size="small" :options="stageOptions" style="width: 150px" />
              <NSelect v-model:value="caseFilterStatus" size="small" :options="caseStatusOptions" style="width: 145px" />
              <NButton v-if="filteredCases.length" size="small" secondary @click="toggleSelectAllCases">
                {{ allFilteredCasesSelected ? '取消全选' : `全选当前 (${filteredCases.length})` }}
              </NButton>
            </NSpace>
          </div>

          <div v-if="selectedCaseIds.length" class="batch-bar">
            <NText strong style="font-size: 12.5px">已选 {{ selectedCaseIds.length }} 个案例</NText>
            <NSpace :size="6">
              <NButton size="tiny" type="success" secondary :loading="batchCaseWorking" @click="handleBatchCaseStatus('verified')">
                批量标记已验证
              </NButton>
              <NButton size="tiny" secondary :loading="batchCaseWorking" @click="handleBatchCaseStatus('archived')">
                批量归档
              </NButton>
              <NPopconfirm @positive-click="handleBatchDeleteCases">
                <template #trigger>
                  <NButton size="tiny" type="error" secondary :loading="batchCaseWorking">
                    批量删除 ({{ selectedCaseIds.length }})
                  </NButton>
                </template>
                确定删除选中的 {{ selectedCaseIds.length }} 个结构化案例？
              </NPopconfirm>
              <NButton size="tiny" quaternary @click="selectedCaseIds = []">清空</NButton>
            </NSpace>
          </div>

          <NEmpty v-if="!filteredCases.length" description="暂无匹配的结构化案例" style="margin: 36px 0" />

          <div v-else class="card-stack">
            <NCard v-for="c in filteredCases" :key="c.id" size="small">
              <template #header>
                <div class="card-check-title">
                  <NCheckbox
                    :checked="selectedCaseIds.includes(c.id)"
                    @update:checked="(val) => toggleCaseSelected(c.id, val)"
                  />
                  <span>{{ c.title }}</span>
                </div>
              </template>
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
                  <NButton v-if="filteredRules.length" size="small" secondary @click="toggleSelectAllRules">
                    {{ allFilteredRulesSelected ? '取消全选' : `全选当前 (${filteredRules.length})` }}
                  </NButton>
                </NSpace>
              </div>

              <div v-if="selectedRuleIds.length" class="batch-bar">
                <NText strong style="font-size: 12.5px">已选 {{ selectedRuleIds.length }} 条规则</NText>
                <NSpace :size="6">
                  <NButton size="tiny" type="success" secondary :loading="batchRuleWorking" @click="handleBatchActivateRules">
                    批量激活生效
                  </NButton>
                  <NPopconfirm @positive-click="handleBatchDeleteRules">
                    <template #trigger>
                      <NButton size="tiny" type="error" secondary :loading="batchRuleWorking">
                        批量删除 ({{ selectedRuleIds.length }})
                      </NButton>
                    </template>
                    确定删除选中的 {{ selectedRuleIds.length }} 条创作规则？
                  </NPopconfirm>
                  <NButton size="tiny" quaternary @click="selectedRuleIds = []">清空</NButton>
                </NSpace>
              </div>

              <NEmpty v-if="!filteredRules.length" description="暂无符合条件的创作规则" style="margin: 36px 0" />

              <div v-else class="card-stack">
                <NCard v-for="rule in filteredRules" :key="rule.id" size="small">
                  <template #header>
                    <div class="card-check-title">
                      <NCheckbox
                        :checked="selectedRuleIds.includes(rule.id)"
                        @update:checked="(val) => toggleRuleSelected(rule.id, val)"
                      />
                      <span>{{ rule.title }}</span>
                    </div>
                  </template>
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

    <!-- Gemini 拆解包批量导入弹窗 -->
    <NModal v-model:show="packModal" preset="card" title="导入 Gemini 视频拆解研究包（支持多 .zip 批量 / .md / .json）" style="width: 700px; max-width: 95vw">
      <NForm label-placement="top" size="small">
        <NFormItem label="选择拆解文件（可同时多选多个 20 文件 research_pack.zip 批量导入）">
          <div class="pack-dropzone">
            <input
              ref="packFileInput"
              type="file"
              accept=".zip,.md,.txt,.json"
              multiple
              @change="onPackFileChange"
            />
            <div v-if="packZipQueue.length" style="margin-top: 8px">
              <div class="muted" style="font-size: 12px; margin-bottom: 6px">
                待导入 {{ packZipQueue.length }} 个 ZIP 拆解包（将自动解压并提取全部 20 模块与候选知识）：
              </div>
              <NSpace :size="6" wrap>
                <NTag
                  v-for="z in packZipQueue"
                  :key="z.filename"
                  size="small"
                  closable
                  type="info"
                  @close="removePackFromQueue(z.filename)"
                >
                  {{ z.filename }} ({{ Math.max(1, Math.round(z.sizeBytes / 1024)) }}KB)
                </NTag>
              </NSpace>
            </div>
            <div v-else-if="packForm.files.length" class="muted" style="font-size: 12px; margin-top: 6px">
              已选择 {{ packForm.files.length }} 个文件：{{ packForm.files.map((f) => f.filename).join(', ') }}
            </div>
            <div v-else class="muted" style="font-size: 12px; margin-top: 6px">
              未选择文件时，也可在下方直接粘贴 Gemini 拆解正文（Markdown / JSON）
            </div>
            <div v-if="packBatchProgress" style="font-size: 12px; color: var(--accent); margin-top: 6px">
              {{ packBatchProgress }}
            </div>
          </div>
        </NFormItem>

        <div class="modal-two-col">
          <NFormItem label="归档标题（单包可自定义；多包批量导入将自动识别各自标题）">
            <NInput
              v-model:value="packForm.title"
              :disabled="packZipQueue.length > 1"
              :placeholder="packZipQueue.length > 1 ? '批量模式自动识别各视频标题' : '留空自动从 15/01/20 号文件识别'"
            />
          </NFormItem>
          <NFormItem label="默认题材 / 类型">
            <NInput v-model:value="packForm.genre" placeholder="像素动作 / 悬疑 / 科普" />
          </NFormItem>
        </div>

        <div class="modal-two-col">
          <NFormItem label="默认归档分类">
            <NSelect v-model:value="packForm.archiveCategory" :options="packCategoryOptions" />
          </NFormItem>
          <NFormItem label="默认处理状态">
            <NSelect v-model:value="packForm.archiveStatus" :options="refStatusValueOptions" />
          </NFormItem>
        </div>

        <div class="modal-two-col">
          <NFormItem label="参考价值评分">
            <NRate v-model:value="packForm.rating" />
          </NFormItem>
          <NFormItem label="统一标签（逗号分隔）">
            <NInput v-model:value="packForm.tagsText" placeholder="pixel, torch, pacing, hook" />
          </NFormItem>
        </div>

        <NFormItem v-if="packZipQueue.length > 0" label="重复包过滤（同名或同 SHA256 内容自动跳过）">
          <NSwitch v-model:value="packSkipDuplicates" />
        </NFormItem>

        <NFormItem v-if="packZipQueue.length <= 1" label="来源链接 / 视频出处（可选）">
          <NInput v-model:value="packForm.sourceUrl" placeholder="抖音链接或本地拆解目录说明" />
        </NFormItem>

        <NFormItem v-if="!packZipQueue.length" label="直接粘贴 Gemini 拆解文本 / JSON（可选）">
          <NInput
            v-model:value="packForm.rawText"
            type="textarea"
            :rows="3"
            placeholder="如果未选择文件，可直接粘贴 Gemini 的结构化拆解文本或 knowledge_candidates JSON…"
          />
        </NFormItem>

        <NFormItem label="个人拆解备注（可选）">
          <NInput v-model:value="packForm.notes" placeholder="记录为什么拆这批视频、准备复用哪一点" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="packModal = false">取消</NButton>
          <NButton type="primary" :loading="importingPack" @click="submitImportPack">
            {{ packZipQueue.length > 1 ? `批量导入并归档 ${packZipQueue.length} 个拆解包` : '导入并归档拆解包' }}
          </NButton>
        </NSpace>
      </template>
    </NModal>

    <!-- 拆解归档详情与导演优化抽屉 -->
    <NDrawer v-model:show="refDrawerOpen" width="840" style="max-width: 96vw">
      <NDrawerContent v-if="activeRef" :title="activeRef.title" closable>
        <div class="drawer-meta-bar">
          <div class="drawer-meta-grid">
            <NSelect v-model:value="drawerEditForm.archiveCategory" size="small" :options="refCategoryValueOptions" />
            <NSelect v-model:value="drawerEditForm.archiveStatus" size="small" :options="refStatusValueOptions" />
            <NInput v-model:value="drawerEditForm.genre" size="small" placeholder="题材" />
            <NRate v-model:value="drawerEditForm.rating" size="small" />
            <NInput v-model:value="drawerEditForm.tagsText" size="small" placeholder="标签（逗号分隔）" />
            <NButton size="small" type="primary" secondary :loading="savingArchiveMeta" @click="saveArchiveMeta">
              保存归档分类
            </NButton>
          </div>
          <div v-if="activeRef.packSummary?.filename" class="muted" style="font-size: 12px; margin-top: 6px">
            归档包：{{ activeRef.packSummary.filename }}
            <span v-if="activeRef.packSummary.videoAlias"> · 别名：{{ activeRef.packSummary.videoAlias }}</span>
            <span v-if="activeRef.packSummary.confidence"> · 置信度：{{ activeRef.packSummary.confidence }}</span>
          </div>
        </div>

        <NTabs v-model:value="drawerSubTab" type="line" animated style="margin-top: 8px">
          <NTabPane name="candidates" :tab="`候选知识与导演优化 (${activeRef.candidates?.length || 0})`">
            <div class="toolbar-row">
              <NSpace align="center" :wrap="true" :size="6">
                <NSelect
                  v-model:value="candidateStageFilter"
                  size="small"
                  :options="[
                    { label: '全部阶段', value: 'all' },
                    { label: '导演 (director)', value: 'director' },
                    { label: '编剧 (script)', value: 'script' },
                    { label: '美术 (visual)', value: 'visual' },
                    { label: '声音 (audio)', value: 'audio' },
                    { label: '评审 (review)', value: 'review' },
                  ]"
                  style="width: 145px"
                />
                <NButton size="tiny" secondary @click="selectDirectorCandidates">仅选导演类</NButton>
                <NButton size="tiny" secondary @click="selectAllUnpromotedCandidates">全选未晋升</NButton>
                <NButton size="tiny" quaternary @click="selectedCandidateIds = []">清空</NButton>
              </NSpace>
              <NSpace align="center" :size="8">
                <span style="font-size: 12px">入案例库</span>
                <NSwitch v-model:value="promoteSaveCases" size="small" />
                <span style="font-size: 12px">立即激活规则</span>
                <NSwitch v-model:value="promoteActivateRules" size="small" />
                <NButton
                  size="small"
                  type="primary"
                  :loading="promotingCandidates"
                  :disabled="!selectedCandidateIds.length"
                  @click="handlePromoteSelectedCandidates"
                >
                  批量晋升为导演规则并激活 ({{ selectedCandidateIds.length }})
                </NButton>
              </NSpace>
            </div>

            <NEmpty
              v-if="!filteredDrawerCandidates.length"
              description="当前筛选条件下没有知识候选条"
              style="margin: 24px 0"
            />
            <div v-else class="card-stack">
              <div v-for="cand in filteredDrawerCandidates" :key="cand.knowledgeId" class="cand-card">
                <div class="cand-head">
                  <NCheckbox
                    :checked="selectedCandidateIds.includes(cand.knowledgeId)"
                    @update:checked="(val) => toggleCandidate(cand.knowledgeId, val)"
                  >
                    <b>{{ cand.knowledgeId }} · {{ cand.name }}</b>
                  </NCheckbox>
                  <NSpace :size="4">
                    <NTag size="tiny" type="info" :bordered="false">{{ cand.stage }}</NTag>
                    <NTag size="tiny" :bordered="false">{{ cand.targetModule || cand.category }}</NTag>
                    <NTag v-if="cand.confidence" size="tiny" :bordered="false">{{ cand.confidence }}</NTag>
                    <NTag v-if="cand.promotedRuleId" size="tiny" type="success" :bordered="false">已激活/入规则</NTag>
                  </NSpace>
                </div>
                <div class="cand-body">
                  <div><b>核心原则：</b>{{ cand.principle }}</div>
                  <div v-if="cand.applicableWhen" class="muted"><b>适用条件：</b>{{ cand.applicableWhen }}</div>
                  <div v-if="cand.reviewCriteria?.length" class="muted">
                    <b>验收标准：</b>{{ cand.reviewCriteria.join('；') }}
                  </div>
                  <div v-if="cand.antiPatterns?.length" class="muted">
                    <b>反例警示：</b>{{ cand.antiPatterns.join('；') }}
                  </div>
                </div>
              </div>
            </div>
          </NTabPane>

          <NTabPane name="files" :tab="`20模块文件归档 (${activeRef.packFiles?.length || 0})`">
            <NEmpty
              v-if="!activeRef.packFiles?.length"
              description="该记录未包含附加的多文件拆解包"
              style="margin: 24px 0"
            />
            <div v-else class="pack-files-layout">
              <div class="pack-files-nav">
                <div v-for="grp in groupedDrawerFiles" :key="grp.id" class="pack-file-group">
                  <div class="pack-file-group-title">{{ grp.label }}</div>
                  <button
                    v-for="f in grp.files"
                    :key="f.filename"
                    type="button"
                    class="pack-file-btn"
                    :class="{ active: selectedFileName === f.filename }"
                    @click="selectPackFile(activeRef.id, f.filename)"
                  >
                    <span>{{ f.filename }}</span>
                    <span class="muted">{{ Math.max(1, Math.round(f.sizeBytes / 1024)) }}KB</span>
                  </button>
                </div>
              </div>
              <div class="pack-file-viewer">
                <NSpin :show="fileContentLoading">
                  <div v-if="selectedFileName" class="pack-file-header">
                    <b>{{ selectedFileName }}</b>
                    <NTag v-if="activePackFileContent" size="tiny" :bordered="false">
                      {{ activePackFileContent.format }} · {{ activePackFileContent.sizeBytes }} B
                    </NTag>
                  </div>
                  <pre v-if="activePackFileContent" class="pack-file-pre">{{ activePackFileContent.content }}</pre>
                  <NEmpty v-else description="点击左侧任意拆解文件查看正文" style="margin: 32px 0" />
                </NSpin>
              </div>
            </div>
          </NTabPane>

          <NTabPane name="fingerprint" tab="创作指纹与反例">
            <div v-if="activeRef.packSummary?.fingerprint" style="margin-bottom: 14px">
              <div class="ref-col-title">14 维视频创作指纹</div>
              <div class="fingerprint-grid">
                <div v-for="(val, key) in activeRef.packSummary.fingerprint" :key="key" class="fp-item">
                  <span class="muted">{{ key }}</span>
                  <span>{{ val }}</span>
                </div>
              </div>
            </div>

            <div class="ref-grid" style="margin-bottom: 14px">
              <div class="ref-col">
                <div class="ref-col-title">可安全复用方法（Safe Reuse）</div>
                <ul v-if="activeRef.packSummary?.safeReuse?.length" class="ref-list">
                  <li v-for="(s, idx) in activeRef.packSummary.safeReuse" :key="idx">{{ s }}</li>
                </ul>
                <ul v-else-if="activeRef.transferableMethods.length" class="ref-list">
                  <li v-for="(m, idx) in activeRef.transferableMethods" :key="idx">{{ m }}</li>
                </ul>
                <NText v-else depth="3" style="font-size: 12px">暂无记录</NText>
              </div>
              <div class="ref-col">
                <div class="ref-col-title">严禁照搬 / 反例（Negative Cases）</div>
                <ul v-if="activeRef.packSummary?.negativeCases?.length" class="ref-list">
                  <li v-for="(n, idx) in activeRef.packSummary.negativeCases" :key="idx">{{ n }}</li>
                </ul>
                <ul v-else-if="activeRef.sourceSpecifics.length" class="ref-list">
                  <li v-for="(sp, idx) in activeRef.sourceSpecifics" :key="idx">{{ sp }}</li>
                </ul>
                <NText v-else depth="3" style="font-size: 12px">暂无记录</NText>
              </div>
            </div>

            <div v-if="activeRef.rawNotes">
              <div class="ref-col-title">原始拆解摘要</div>
              <pre>{{ activeRef.rawNotes }}</pre>
            </div>
          </NTabPane>
        </NTabs>
      </NDrawerContent>
    </NDrawer>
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

.pack-dropzone {
  width: 100%;
  padding: 10px 12px;
  border: 1px dashed var(--line-soft);
  border-radius: 6px;
  background: var(--raised);
}

.drawer-meta-bar {
  padding: 10px 12px;
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
}

.drawer-meta-grid {
  display: grid;
  grid-template-columns: 150px 135px 110px auto 1fr auto;
  gap: 8px;
  align-items: center;
}

.cand-card {
  padding: 10px 12px;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  background: var(--raised);
}

.cand-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}

.cand-body {
  font-size: 12.5px;
  color: var(--text-2);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.pack-files-layout {
  display: grid;
  grid-template-columns: 230px 1fr;
  gap: 12px;
  min-height: 420px;
}

.pack-files-nav {
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  background: var(--raised);
  padding: 8px;
  max-height: 540px;
  overflow-y: auto;
}

.pack-file-group + .pack-file-group {
  margin-top: 10px;
}

.pack-file-group-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--accent);
  margin-bottom: 4px;
}

.pack-file-btn {
  width: 100%;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
  margin-bottom: 2px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.pack-file-btn:hover {
  background: rgba(255, 255, 255, 0.04);
}

.pack-file-btn.active {
  border-color: var(--accent);
  background: rgba(124, 92, 255, 0.12);
  color: var(--text-1);
}

.pack-file-viewer {
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  background: var(--raised);
  padding: 10px;
  min-width: 0;
}

.pack-file-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.pack-file-pre {
  max-height: 490px;
  overflow: auto;
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  line-height: 1.5;
}

.fingerprint-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 8px;
}

.fp-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 9px;
  border-radius: 6px;
  border: 1px solid var(--line-soft);
  background: var(--raised);
  font-size: 12px;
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
