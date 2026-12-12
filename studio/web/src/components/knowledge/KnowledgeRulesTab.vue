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
  activateKnowledgeRule,
  createKnowledgeRule,
  deleteKnowledgeRule,
  retrieveKnowledge,
  rollbackKnowledgeRule,
  type KnowledgeCaseItem,
  type KnowledgeRetrievalResult,
  type KnowledgeRuleItem,
  type KnowledgeStage,
  type OptimizationSuggestionPayload,
} from '../../api/client';

const props = defineProps<{
  rules: KnowledgeRuleItem[];
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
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

const ruleStatusOptions = [
  { label: '全部状态', value: 'all' },
  { label: '草稿 (draft)', value: 'draft' },
  { label: '已激活 (active)', value: 'active' },
  { label: '已回滚 (rolled_back)', value: 'rolled_back' },
];

const ruleFilterStage = ref('all');
const ruleFilterStatus = ref('all');
const ruleKeyword = ref('');

const filteredRules = computed(() => {
  const kw = ruleKeyword.value.trim().toLowerCase();
  return props.rules.filter((r) => {
    if (ruleFilterStage.value !== 'all' && r.stage !== ruleFilterStage.value) return false;
    if (ruleFilterStatus.value !== 'all' && r.status !== ruleFilterStatus.value) return false;
    if (!kw) return true;
    return `${r.title} ${r.content} ${r.genre} ${r.tags.join(' ')}`.toLowerCase().includes(kw);
  });
});

const selectedRuleIds = ref<string[]>([]);
const batchRuleWorking = ref(false);

watch(
  () => props.rules,
  (list) => {
    selectedRuleIds.value = selectedRuleIds.value.filter((id) => list.some((r) => r.id === id));
  },
);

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
    selectedRuleIds.value = Array.from(
      new Set([...selectedRuleIds.value, ...filteredRules.value.map((r) => r.id)]),
    );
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
    emit('refresh');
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchRuleWorking.value = false;
  }
}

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

function openFromCase(c: KnowledgeCaseItem) {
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

function openFromHypothesis(h: OptimizationSuggestionPayload['hypotheses'][number], genre?: string) {
  ruleForm.title = h.title;
  ruleForm.content = h.proposedRule || h.hypothesis;
  ruleForm.stage = h.targetStage || 'director';
  ruleForm.genre = genre || '通用';
  ruleForm.applicableWhen = h.expectedImpact;
  ruleForm.failureModes = '';
  ruleForm.tagsText = '';
  ruleForm.caseIds = [];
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
    emit('refresh');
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
    emit('refresh');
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleDeleteRule(id: string) {
  try {
    await deleteKnowledgeRule(id);
    message.success('规则已删除');
    emit('refresh');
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

function ruleStatusTagType(status: string): 'default' | 'success' | 'warning' | 'error' {
  if (status === 'active') return 'success';
  if (status === 'rolled_back') return 'error';
  return 'warning';
}

function formatTime(iso?: string | null) {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}

defineExpose({ openFromCase, openFromHypothesis });
</script>

<template>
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
