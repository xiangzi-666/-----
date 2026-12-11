import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  fetchModelPool,
  fetchHealth,
  fetchHealthLayers,
  fetchExecutionAdapters,
  fetchMigrationReport,
  fetchStateMeta,
  fetchGitStatus,
  fetchLegacySettings,
  type ModelPoolPayload,
  type HealthEntry,
  type HealthLayers,
  type ExecutionAdapterInfo,
  type MigrationReport,
  type StateMetaInfo,
  type VoiceSettingInfo,
} from '../api/client';

export const useSettingsStore = defineStore('settings', () => {
  const pool = ref<ModelPoolPayload | null>(null);
  const health = ref<HealthEntry[]>([]);
  const healthLayers = ref<HealthLayers | null>(null);
  const adapters = ref<ExecutionAdapterInfo[]>([]);
  const migrationReport = ref<MigrationReport | null>(null);
  const stateMeta = ref<StateMetaInfo | null>(null);
  const gitStatus = ref<{ status?: string; history?: string; diff?: string } | null>(null);
  const voiceSetting = ref<VoiceSettingInfo | null>(null);

  const loading = ref(false);
  const diagnosticsLoading = ref(false);
  const error = ref<string | null>(null);

  async function loadCore(silent = false) {
    if (!silent) loading.value = true;
    error.value = null;
    try {
      const [poolRes, healthRes, layersRes, settingsRes] = await Promise.all([
        fetchModelPool(),
        fetchHealth().catch(() => [] as HealthEntry[]),
        fetchHealthLayers().catch(() => null),
        fetchLegacySettings().catch(() => null),
      ]);
      pool.value = poolRes;
      health.value = Array.isArray(healthRes) ? healthRes : [];
      healthLayers.value = layersRes;
      voiceSetting.value = settingsRes?.voice ?? null;
    } catch (err: unknown) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      loading.value = false;
    }
  }

  async function loadHealth() {
    const [healthRes, layersRes] = await Promise.all([
      fetchHealth().catch(() => [] as HealthEntry[]),
      fetchHealthLayers().catch(() => null),
    ]);
    health.value = Array.isArray(healthRes) ? healthRes : [];
    healthLayers.value = layersRes;
  }

  async function loadDiagnostics() {
    diagnosticsLoading.value = true;
    try {
      const [adaptersRes, migrationRes, metaRes, gitRes] = await Promise.all([
        fetchExecutionAdapters().catch(() => ({ adapters: [] })),
        fetchMigrationReport().catch(() => null),
        fetchStateMeta().catch(() => null),
        fetchGitStatus().catch(() => null),
      ]);
      adapters.value = adaptersRes?.adapters ?? [];
      migrationReport.value = migrationRes;
      stateMeta.value = metaRes;
      gitStatus.value = gitRes;
    } finally {
      diagnosticsLoading.value = false;
    }
  }

  return {
    pool,
    health,
    healthLayers,
    adapters,
    migrationReport,
    stateMeta,
    gitStatus,
    voiceSetting,
    loading,
    diagnosticsLoading,
    error,
    loadCore,
    loadHealth,
    loadDiagnostics,
  };
});
