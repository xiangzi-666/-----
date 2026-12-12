<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  NButton,
  NCheckbox,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NInput,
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
  fetchKnowledgePackFile,
  promoteKnowledgeCandidates,
  reparseKnowledgeReference,
  updateKnowledgeReference,
  type KnowledgeStage,
  type KnowledgeTaxonomyPayload,
  type PackFileItem,
  type ReferenceAnalysisItem,
} from '../../api/client';

const props = defineProps<{
  show: boolean;
  reference: ReferenceAnalysisItem | null;
  taxonomy: KnowledgeTaxonomyPayload;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'updated'): void;
}>();

const message = useMessage();

const drawerSubTab = ref<'candidates' | 'files' | 'fingerprint'>('candidates');
const drawerEditForm = reactive({
  archiveCategory: 'general',
  archiveStatus: 'inbox',
  genre: '',
  rating: 0,
  tagsText: '',
});
const savingArchiveMeta = ref(false);
const reparsing = ref(false);

const candidateStageFilter = ref<'all' | KnowledgeStage>('all');
const selectedCandidateIds = ref<string[]>([]);
const promoteSaveCases = ref(true);
const promoteActivateRules = ref(true);
const promotingCandidates = ref(false);

const selectedFileName = ref<string | null>(null);
const fileContentLoading = ref(false);
const fileContentCache = reactive<Record<string, { content: string; format: string; sizeBytes: number }>>({});

function archiveStatusLabel(status?: string | null) {
  if (status === 'inbox') return '待整理';
  if (status === 'curated') return '已分类整理';
  if (status === 'verified') return '已用于优化导演';
  if (status === 'archived') return '已封存归档';
  return status || '待整理';
}

const refCategoryValueOptions = computed(() =>
  props.taxonomy.categories.map((c) => ({ label: c.label, value: c.id })),
);
const refStatusValueOptions = computed(() =>
  props.taxonomy.statuses.map((s) => ({ label: archiveStatusLabel(s), value: s })),
);

const isPackItem = computed(() =>
  Boolean(
    props.reference &&
      (props.reference.modality === 'gemini_research_pack' || (props.reference.packFiles?.length ?? 0) > 0),
  ),
);

function syncFromReference(item: ReferenceAnalysisItem) {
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
  drawerSubTab.value =
    (item.candidates?.length || 0) > 0
      ? 'candidates'
      : (item.packFiles?.length || 0) > 0
        ? 'files'
        : 'fingerprint';
  selectedFileName.value = null;
  if (item.packFiles?.length) {
    void selectPackFile(item.id, item.packFiles[0].filename);
  }
}

watch(
  () => [props.show, props.reference?.id] as const,
  ([open, id], prev) => {
    if (open && props.reference && (id !== prev?.[1] || !prev?.[0])) {
      syncFromReference(props.reference);
    }
  },
  { immediate: true },
);

watch(
  () => props.reference,
  (item) => {
    if (!item || !props.show) return;
    drawerEditForm.archiveCategory = item.archiveCategory || 'general';
    drawerEditForm.archiveStatus = item.archiveStatus || 'inbox';
    drawerEditForm.genre = item.genre || '';
    drawerEditForm.rating = Number(item.rating || 0);
    drawerEditForm.tagsText = (item.tags || []).join(', ');
    selectedCandidateIds.value = (item.candidates || [])
      .filter((c) => !c.promotedRuleId)
      .map((c) => c.knowledgeId);
  },
);

async function saveArchiveMeta() {
  if (!props.reference) return;
  savingArchiveMeta.value = true;
  try {
    await updateKnowledgeReference(props.reference.id, {
      archiveCategory: drawerEditForm.archiveCategory,
      archiveStatus: drawerEditForm.archiveStatus,
      genre: drawerEditForm.genre,
      rating: drawerEditForm.rating || null,
      tags: drawerEditForm.tagsText,
    });
    message.success('归档分类与状态已更新');
    emit('updated');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingArchiveMeta.value = false;
  }
}

async function handleReparse() {
  if (!props.reference || !isPackItem.value) return;
  reparsing.value = true;
  try {
    const res = await reparseKnowledgeReference(props.reference.id, {
      syncLinked: true,
      forceReinfer: true,
    });
    message.success(
      `已重新解析「${res.reference.title}」：同步修正 ${res.updatedCasesCount} 个案例、${res.updatedRulesCount} 条规则`,
    );
    emit('updated');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    reparsing.value = false;
  }
}

const filteredDrawerCandidates = computed(() => {
  const list = props.reference?.candidates || [];
  if (candidateStageFilter.value === 'all') return list;
  return list.filter((c) => c.stage === candidateStageFilter.value);
});

const groupedDrawerFiles = computed(() => {
  const files = props.reference?.packFiles || [];
  const groups: Array<{ id: string; label: string; files: PackFileItem[] }> = [];
  const dims = props.taxonomy.dimensions || [];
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
  if (!props.reference) return;
  candidateStageFilter.value = 'director';
  selectedCandidateIds.value = (props.reference.candidates || [])
    .filter((c) => c.stage === 'director' && !c.promotedRuleId)
    .map((c) => c.knowledgeId);
}

function selectAllUnpromotedCandidates() {
  if (!props.reference) return;
  selectedCandidateIds.value = filteredDrawerCandidates.value
    .filter((c) => !c.promotedRuleId)
    .map((c) => c.knowledgeId);
}

async function handlePromoteSelectedCandidates() {
  if (!props.reference) return;
  if (!selectedCandidateIds.value.length) {
    message.warning('请先勾选要转化为规则的候选知识条');
    return;
  }
  promotingCandidates.value = true;
  try {
    const res = await promoteKnowledgeCandidates(props.reference.id, {
      candidateIds: selectedCandidateIds.value,
      saveAsCases: promoteSaveCases.value,
      createRules: true,
      activateRules: promoteActivateRules.value,
    });
    message.success(
      `已写入 ${res.createdCases.length} 个案例、${res.createdRules.length} 条规则` +
        (promoteActivateRules.value ? '（已激活生效，导演阶段将自动按需检索）' : ''),
    );
    emit('updated');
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
  if (!props.reference || !selectedFileName.value) return null;
  return fileContentCache[`${props.reference.id}::${selectedFileName.value}`] || null;
});
</script>

<template>
  <NDrawer :show="show" width="840" style="max-width: 96vw" @update:show="(v) => emit('update:show', v)">
    <NDrawerContent v-if="reference" :title="reference.title" closable>
      <div class="drawer-meta-bar">
        <div class="drawer-meta-grid">
          <NSelect v-model:value="drawerEditForm.archiveCategory" size="small" :options="refCategoryValueOptions" />
          <NSelect v-model:value="drawerEditForm.archiveStatus" size="small" :options="refStatusValueOptions" />
          <NInput v-model:value="drawerEditForm.genre" size="small" placeholder="题材" />
          <NRate v-model:value="drawerEditForm.rating" size="small" />
          <NInput v-model:value="drawerEditForm.tagsText" size="small" placeholder="标签（逗号分隔）" />
          <NSpace :size="6" :wrap="false">
            <NButton size="small" type="primary" secondary :loading="savingArchiveMeta" @click="saveArchiveMeta">
              保存归档分类
            </NButton>
            <NButton
              v-if="isPackItem"
              size="small"
              type="warning"
              secondary
              :loading="reparsing"
              @click="handleReparse"
            >
              重新解析
            </NButton>
          </NSpace>
        </div>
        <div v-if="reference.packSummary?.filename" class="muted" style="font-size: 12px; margin-top: 6px">
          归档包：{{ reference.packSummary.filename }}
          <span v-if="reference.packSummary.videoAlias"> · 别名：{{ reference.packSummary.videoAlias }}</span>
          <span v-if="reference.packSummary.confidence"> · 置信度：{{ reference.packSummary.confidence }}</span>
        </div>
      </div>

      <NTabs v-model:value="drawerSubTab" type="line" animated style="margin-top: 8px">
        <NTabPane name="candidates" :tab="`候选知识与导演优化 (${reference.candidates?.length || 0})`">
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

        <NTabPane name="files" :tab="`20模块文件归档 (${reference.packFiles?.length || 0})`">
          <NEmpty
            v-if="!reference.packFiles?.length"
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
                  @click="selectPackFile(reference.id, f.filename)"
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
          <div v-if="reference.packSummary?.fingerprint" style="margin-bottom: 14px">
            <div class="ref-col-title">14 维视频创作指纹</div>
            <div class="fingerprint-grid">
              <div v-for="(val, key) in reference.packSummary.fingerprint" :key="key" class="fp-item">
                <span class="muted">{{ key }}</span>
                <span>{{ val }}</span>
              </div>
            </div>
          </div>

          <div class="ref-grid" style="margin-bottom: 14px">
            <div class="ref-col">
              <div class="ref-col-title">可安全复用方法（Safe Reuse）</div>
              <ul v-if="reference.packSummary?.safeReuse?.length" class="ref-list">
                <li v-for="(s, idx) in reference.packSummary.safeReuse" :key="idx">{{ s }}</li>
              </ul>
              <ul v-else-if="reference.transferableMethods.length" class="ref-list">
                <li v-for="(m, idx) in reference.transferableMethods" :key="idx">{{ m }}</li>
              </ul>
              <NText v-else depth="3" style="font-size: 12px">暂无记录</NText>
            </div>
            <div class="ref-col">
              <div class="ref-col-title">严禁照搬 / 反例（Negative Cases）</div>
              <ul v-if="reference.packSummary?.negativeCases?.length" class="ref-list">
                <li v-for="(n, idx) in reference.packSummary.negativeCases" :key="idx">{{ n }}</li>
              </ul>
              <ul v-else-if="reference.sourceSpecifics.length" class="ref-list">
                <li v-for="(sp, idx) in reference.sourceSpecifics" :key="idx">{{ sp }}</li>
              </ul>
              <NText v-else depth="3" style="font-size: 12px">暂无记录</NText>
            </div>
          </div>

          <div v-if="reference.rawNotes">
            <div class="ref-col-title">原始拆解摘要</div>
            <pre>{{ reference.rawNotes }}</pre>
          </div>
        </NTabPane>
      </NTabs>
    </NDrawerContent>
  </NDrawer>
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
</style>
