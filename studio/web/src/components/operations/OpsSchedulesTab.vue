<script setup lang="ts">
import { reactive, ref } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NSelect,
  NSpace,
  NSwitch,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  controlOpsSchedule,
  createOpsSchedule,
  type OpsScheduleItem,
  type OpsSchedulesPayload,
} from '../../api/client';

defineProps<{
  schedulesData: OpsSchedulesPayload | null;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
}>();

const message = useMessage();

function formatTime(iso?: string | null) {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}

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
    emit('refresh');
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
    emit('refresh');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
  <div>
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

.meta-line {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: var(--text-3);
}
</style>
