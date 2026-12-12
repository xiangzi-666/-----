<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  NAlert,
  NButton,
  NCard,
  NPopconfirm,
  NResult,
  NSelect,
  NSpace,
  NSpin,
  NStep,
  NSteps,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import { setActiveProjectVersion, type PlanVersion } from '../api/client';
import { useAppStore } from '../stores/app';
import { useWorkbenchStore } from '../stores/workbench';
import StepScript from '../components/workbench/StepScript.vue';
import StepStoryboard from '../components/workbench/StepStoryboard.vue';
import StepProduction from '../components/workbench/StepProduction.vue';

const route = useRoute();
const router = useRouter();
const appStore = useAppStore();
const workbenchStore = useWorkbenchStore();
const message = useMessage();

function parseStep(val: unknown): 1 | 2 | 3 {
  const n = Number(val);
  if (n === 2) return 2;
  if (n === 3) return 3;
  return 1;
}

const currentStep = ref<1 | 2 | 3>(parseStep(route.query.step));

function syncAppBreadcrumb() {
  if (!workbenchStore.project) return;
  appStore.setContext({
    projectId: workbenchStore.project.id,
    projectName: workbenchStore.project.name,
    planId: workbenchStore.currentPlan?.id ?? null,
    planLabel: workbenchStore.currentPlan ? `v${workbenchStore.currentPlan.versionNo}` : null,
    planStatus: workbenchStore.currentPlan?.status ?? null,
    shotLabel: workbenchStore.selectedShotId ?? null,
  });
}

async function initForProject(projectId: string, preferredPlanId: string | null) {
  await workbenchStore.loadProject(projectId, preferredPlanId);
  workbenchStore.startPolling(projectId);
  syncAppBreadcrumb();
  if (!route.query.step) {
    if (workbenchStore.jobs.some((j) => ['queued', 'running'].includes(j.status))) {
      currentStep.value = 3;
    } else if (workbenchStore.currentPlan) {
      currentStep.value = 2;
    } else {
      currentStep.value = 1;
    }
  }
}

onMounted(() => {
  const pid = String(route.params.id ?? '');
  const planId = typeof route.query.plan === 'string' ? route.query.plan : null;
  if (pid) {
    void initForProject(pid, planId);
  }
});

onUnmounted(() => {
  workbenchStore.stopPolling();
});

watch(
  () => route.params.id,
  (newId, oldId) => {
    const pid = String(newId ?? '');
    if (pid && pid !== oldId) {
      const planId = typeof route.query.plan === 'string' ? route.query.plan : null;
      currentStep.value = parseStep(route.query.step);
      void initForProject(pid, planId);
    }
  },
);

watch(
  () => route.query.step,
  (val) => {
    if (val !== undefined) {
      currentStep.value = parseStep(val);
    }
  },
);

watch(
  () => route.query.plan,
  (val) => {
    const planId = typeof val === 'string' ? val : null;
    if (planId && workbenchStore.currentPlan?.id !== planId) {
      void workbenchStore.selectPlan(planId).then(() => {
        syncAppBreadcrumb();
      });
    }
  },
);

watch(
  () => [
    workbenchStore.project?.id,
    workbenchStore.currentPlan?.id,
    workbenchStore.currentPlan?.status,
    workbenchStore.selectedShotId,
  ],
  () => {
    syncAppBreadcrumb();
  },
);

function setStep(step: 1 | 2 | 3) {
  currentStep.value = step;
  void router.replace({
    query: {
      ...route.query,
      step: String(step),
      ...(workbenchStore.currentPlan?.id ? { plan: workbenchStore.currentPlan.id } : {}),
    },
  });
}

async function handleSelectPlan(planId: string) {
  const plan = await workbenchStore.selectPlan(planId);
  if (workbenchStore.project) {
    await setActiveProjectVersion(workbenchStore.project.id, plan.id).catch(() => null);
  }
  await router.replace({
    query: {
      ...route.query,
      step: String(currentStep.value),
      plan: plan.id,
    },
  });
  syncAppBreadcrumb();
}

function handlePlanUpdated(plan: PlanVersion, autoAdvance = false) {
  workbenchStore.applyPlanInPlace(plan);
  if (autoAdvance) {
    setStep(2);
  } else {
    void router.replace({
      query: {
        ...route.query,
        step: String(currentStep.value),
        plan: plan.id,
      },
    });
  }
  syncAppBreadcrumb();
}

function handleProductionStarted(jobId: string) {
  workbenchStore.selectJob(jobId);
  setStep(3);
}

function handlePlanChangedFromReview(planId: string) {
  void workbenchStore.selectPlan(planId).then(() => {
    void workbenchStore.refreshProjectSilent();
    syncAppBreadcrumb();
  });
}

async function handleDeleteCurrentPlan() {
  const plan = workbenchStore.currentPlan;
  if (!plan) return;
  try {
    await workbenchStore.removePlan(plan.id);
    message.success(`方案 v${plan.versionNo} 已删除`);
    await router.replace({
      query: {
        ...route.query,
        step: String(currentStep.value),
        ...(workbenchStore.currentPlan?.id ? { plan: workbenchStore.currentPlan.id } : {}),
      },
    });
    syncAppBreadcrumb();
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

const planOptions = computed(() =>
  (workbenchStore.project?.plans ?? []).map((p) => ({
    label: `v${p.versionNo} · ${p.status} (${p.planOrigin ?? p.source ?? 'manual'})`,
    value: p.id,
  })),
);

function planStatusType(status?: string): 'success' | 'warning' | 'info' | 'default' {
  if (status === 'approved') return 'success';
  if (status === 'submitted') return 'info';
  if (status === 'revised' || status === 'draft') return 'warning';
  return 'default';
}
</script>

<template>
  <div class="page-shell-wide wb-root">
    <!-- Top Workbench Context Header -->
    <NCard size="small" class="wb-header-card">
      <div class="wb-header">
        <div class="wb-header-left">
          <NButton size="small" quaternary @click="router.push('/projects')">
            ← 项目中心
          </NButton>
          <div class="wb-project-title">
            <strong>{{ workbenchStore.project?.name ?? '加载项目中…' }}</strong>
            <NTag
              v-if="workbenchStore.currentPlan"
              size="small"
              :type="planStatusType(workbenchStore.currentPlan.status)"
              :bordered="false"
            >
              {{ workbenchStore.currentPlan.status }}
            </NTag>
          </div>
        </div>

        <div class="wb-stepper-wrap">
          <NSteps
            size="small"
            :current="currentStep"
            @update:current="(v: number) => setStep((v === 2 ? 2 : v === 3 ? 3 : 1))"
          >
            <NStep title="故事与剧本" description="写剧本 / 一键规划" style="cursor: pointer" />
            <NStep title="分镜与预演" description="舞台 / 多轨 / 确认" style="cursor: pointer" />
            <NStep title="成片与审片" description="生产 / 批注 / 导出" style="cursor: pointer" />
          </NSteps>
        </div>

        <NSpace align="center" :size="8" :wrap="false">
          <NText depth="3" style="font-size: 12px; white-space: nowrap">方案版本</NText>
          <NSelect
            size="small"
            style="width: 220px"
            :value="workbenchStore.currentPlan?.id ?? null"
            :options="planOptions"
            placeholder="暂无方案版本"
            @update:value="handleSelectPlan"
          />
          <NPopconfirm v-if="workbenchStore.currentPlan" @positive-click="handleDeleteCurrentPlan">
            <template #trigger>
              <NButton size="small" quaternary type="error">删除版本</NButton>
            </template>
            确定删除方案版本 v{{ workbenchStore.currentPlan.versionNo }}？
          </NPopconfirm>
        </NSpace>
      </div>
    </NCard>

    <div class="fixed-page-scroll">
    <NResult
      v-if="workbenchStore.error"
      status="error"
      title="读取项目失败"
      :description="workbenchStore.error"
    >
      <template #footer>
        <NButton @click="router.push('/projects')">返回项目中心</NButton>
      </template>
    </NResult>

    <NSpin v-else :show="workbenchStore.loading" style="min-height: 100%">
      <NAlert
        v-if="workbenchStore.activeJobs.length > 0 && currentStep !== 3"
        type="info"
        :bordered="false"
        style="margin-bottom: 10px; padding: 6px 12px"
      >
        <NSpace align="center" justify="space-between">
          <span>当前有 {{ workbenchStore.activeJobs.length }} 个后台制作任务正在运行。</span>
          <NButton size="tiny" type="primary" secondary @click="setStep(3)">
            前往 Step ③ 查看进度
          </NButton>
        </NSpace>
      </NAlert>

      <div v-show="currentStep === 1">
        <StepScript
          @plan-created="handlePlanUpdated"
          @advance-step="setStep"
        />
      </div>

      <div v-show="currentStep === 2">
        <StepStoryboard
          @go-step="setStep"
          @plan-updated="(p) => handlePlanUpdated(p, false)"
          @production-started="handleProductionStarted"
        />
      </div>

      <div v-show="currentStep === 3">
        <StepProduction
          @go-step="setStep"
          @plan-changed="handlePlanChangedFromReview"
        />
      </div>
    </NSpin>
    </div>
  </div>
</template>

<style scoped>
.wb-root {
  gap: 12px;
}

.wb-header-card {
  flex-shrink: 0;
}

.wb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.wb-header-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.wb-project-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14.5px;
}

.wb-stepper-wrap {
  flex: 1;
  min-width: 360px;
  max-width: 560px;
}
</style>
