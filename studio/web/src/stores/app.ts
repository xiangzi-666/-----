import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import {
  fetchHealth,
  fetchJobs,
  type HealthEntry,
  type JobRecord,
} from '../api/client';

export interface ActiveContext {
  projectId: string | null;
  projectName: string | null;
  planId: string | null;
  planLabel: string | null;
  planStatus: string | null;
  shotLabel: string | null;
}

export const useAppStore = defineStore('app', () => {
  const health = ref<HealthEntry[]>([]);
  const backendDown = ref(false);
  const lastHealthCheckAt = ref<string | null>(null);
  const activeJobs = ref<JobRecord[]>([]);
  const context = ref<ActiveContext>({
    projectId: null,
    projectName: null,
    planId: null,
    planLabel: null,
    planStatus: null,
    shotLabel: null,
  });

  let healthTimer: number | null = null;
  let jobsTimer: number | null = null;

  const readyCount = computed(() => health.value.filter((item) => item.ready).length);
  const notConfiguredCount = computed(
    () => health.value.filter((item) => item.state === 'not_configured').length,
  );
  const healthState = computed<'ok' | 'degraded' | 'down'>(() => {
    if (backendDown.value) return 'down';
    if (!health.value.length) return 'degraded';
    if (readyCount.value === 0) return 'degraded';
    return 'ok';
  });
  const activeJobCount = computed(
    () => activeJobs.value.filter((job) => ['queued', 'running'].includes(job.status)).length,
  );

  function setContext(patch: Partial<ActiveContext>) {
    context.value = { ...context.value, ...patch };
  }

  function clearContext() {
    context.value = {
      projectId: null,
      projectName: null,
      planId: null,
      planLabel: null,
      planStatus: null,
      shotLabel: null,
    };
  }

  async function refreshHealth() {
    try {
      const list = await fetchHealth();
      health.value = Array.isArray(list) ? list : [];
      backendDown.value = false;
      lastHealthCheckAt.value = new Date().toISOString();
    } catch {
      backendDown.value = true;
    }
  }

  async function refreshJobs() {
    if (backendDown.value) return;
    try {
      const list = await fetchJobs();
      activeJobs.value = Array.isArray(list) ? list : [];
    } catch {
      // Silent background poll failure
    }
  }

  function startPolling() {
    if (healthTimer === null) {
      void refreshHealth();
      healthTimer = window.setInterval(() => {
        void refreshHealth();
      }, 15000);
    }
    if (jobsTimer === null) {
      void refreshJobs();
      jobsTimer = window.setInterval(() => {
        void refreshJobs();
      }, 8000);
    }
  }

  function stopPolling() {
    if (healthTimer !== null) {
      window.clearInterval(healthTimer);
      healthTimer = null;
    }
    if (jobsTimer !== null) {
      window.clearInterval(jobsTimer);
      jobsTimer = null;
    }
  }

  return {
    health,
    backendDown,
    lastHealthCheckAt,
    activeJobs,
    context,
    readyCount,
    notConfiguredCount,
    healthState,
    activeJobCount,
    setContext,
    clearContext,
    refreshHealth,
    refreshJobs,
    startPolling,
    stopPolling,
  };
});
