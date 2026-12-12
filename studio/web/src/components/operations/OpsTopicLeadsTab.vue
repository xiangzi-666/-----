<script setup lang="ts">
import { reactive, ref } from 'vue';
import {
  NButton,
  NCard,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NPopconfirm,
  NSelect,
  NSpace,
  NSwitch,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  addOpsTopicLead,
  adoptOpsTopicLead,
  deleteOpsTopicLead,
  triggerOpsW0Collect,
  type OpsTopicLead,
  type OpsW0Candidate,
  type OpsW0Payload,
} from '../../api/client';

defineProps<{
  w0Data: OpsW0Payload | null;
  opsReady: boolean;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'open-project', projectId: string): void;
  (e: 'lead-deleted', id: string): void;
}>();

const message = useMessage();

function formatTime(iso?: string | null) {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}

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
    emit('refresh');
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
    emit('refresh');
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    adoptingLead.value = false;
  }
}

async function handleDeleteLead(id: string) {
  try {
    await deleteOpsTopicLead(id);
    emit('lead-deleted', id);
    message.success('选题线索已删除');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
  <div>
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
              @click="emit('open-project', lead.adoptedProjectId)"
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
              @click="emit('open-project', cand.createdProjectId)"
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
</style>
