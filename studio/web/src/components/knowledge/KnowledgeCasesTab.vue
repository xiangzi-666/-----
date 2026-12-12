<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  NButton,
  NCard,
  NCheckbox,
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
  createKnowledgeCase,
  deleteKnowledgeCase,
  updateKnowledgeCase,
  type KnowledgeCaseItem,
  type KnowledgeStage,
  type ReferenceAnalysisItem,
} from '../../api/client';

const props = defineProps<{
  cases: KnowledgeCaseItem[];
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'promote-to-rule', item: KnowledgeCaseItem): void;
}>();

const message = useMessage();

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

const caseFilterStage = ref('all');
const caseFilterStatus = ref('all');
const caseKeyword = ref('');

const filteredCases = computed(() => {
  const kw = caseKeyword.value.trim().toLowerCase();
  return props.cases.filter((c) => {
    if (caseFilterStage.value !== 'all' && c.stage !== caseFilterStage.value) return false;
    if (caseFilterStatus.value !== 'all' && c.status !== caseFilterStatus.value) return false;
    if (!kw) return true;
    return `${c.title} ${c.genre} ${c.goal} ${c.technique} ${c.effect} ${c.tags.join(' ')}`
      .toLowerCase()
      .includes(kw);
  });
});

const selectedCaseIds = ref<string[]>([]);
const batchCaseWorking = ref(false);

watch(
  () => props.cases,
  (list) => {
    selectedCaseIds.value = selectedCaseIds.value.filter((id) => list.some((c) => c.id === id));
  },
);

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
    selectedCaseIds.value = Array.from(
      new Set([...selectedCaseIds.value, ...filteredCases.value.map((c) => c.id)]),
    );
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
    emit('refresh');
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchCaseWorking.value = false;
  }
}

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

function openFromReference(refItem: ReferenceAnalysisItem) {
  caseForm.referenceId = refItem.id;
  caseForm.title = `${refItem.title} — 导演手法提炼`;
  caseForm.genre = refItem.genre || '通用';
  caseForm.stage = 'director';
  caseForm.goal = refItem.inferences[0] ?? '';
  caseForm.technique = refItem.transferableMethods.join('；') || refItem.observations[0] || '';
  caseForm.effect = '';
  caseForm.applicableWhen = '';
  caseForm.failureModes = refItem.sourceSpecifics.length
    ? `避免照搬原作特有元素：${refItem.sourceSpecifics.join('、')}`
    : '';
  caseForm.engineConstraints = '';
  caseForm.tagsText = (refItem.tags ?? []).join(', ');
  caseForm.status = 'draft';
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
    emit('refresh');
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleDeleteCase(id: string) {
  try {
    await deleteKnowledgeCase(id);
    message.success('案例已删除');
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

defineExpose({ openFromReference });
</script>

<template>
  <div>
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
            <NButton size="tiny" type="primary" secondary @click="emit('promote-to-rule', c)">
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

.case-fields {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  color: var(--text-2);
}

.modal-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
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
