<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import {
  NAlert,
  NButton,
  NCard,
  NSpace,
  NSpin,
  NTabPane,
  NTabs,
  NTag,
  useMessage,
} from 'naive-ui';
import {
  connectDoubaoCli,
  syncModelPool,
  testModel,
  testModelMcp,
  type ModelPoolEntry,
} from '../api/client';
import { useSettingsStore } from '../stores/settings';
import SettingsProvidersTab from '../components/settings/SettingsProvidersTab.vue';
import SettingsModelsTab from '../components/settings/SettingsModelsTab.vue';
import SettingsRolesTab from '../components/settings/SettingsRolesTab.vue';
import SettingsDiagnosticsTab from '../components/settings/SettingsDiagnosticsTab.vue';

const route = useRoute();
const message = useMessage();
const settingsStore = useSettingsStore();

const VALID_TABS = new Set(['providers', 'pool', 'roles', 'usage', 'health', 'advanced']);
const queryTab = typeof route.query.tab === 'string' && VALID_TABS.has(route.query.tab) ? route.query.tab : '';
const activeTab = ref(queryTab || sessionStorage.getItem('studio.settings.tab') || 'providers');

watch(
  () => route.query.tab,
  (tab) => {
    if (typeof tab === 'string' && VALID_TABS.has(tab)) {
      activeTab.value = tab;
    }
  },
);

watch(activeTab, (tab) => {
  sessionStorage.setItem('studio.settings.tab', tab);
  if (tab === 'health') void settingsStore.loadHealth();
  if (tab === 'advanced') void settingsStore.loadDiagnostics();
});

const AGENT_LABELS: Record<string, string> = {
  director: '导演',
  reviewer: '复核',
  script_writer: '编剧',
  asset_generator: '资产生成',
  video_reviewer: '视频评审',
  optimizer: '优化',
  voice_tts: '配音',
};

const pool = computed(() => settingsStore.pool);
const models = computed(() => pool.value?.models ?? []);

const syncingPool = ref(false);
async function handleSyncPool() {
  syncingPool.value = true;
  try {
    const res = await syncModelPool();
    message.success(`目录已刷新：${res.count} 个模型，新增 ${res.created.length}，下架 ${res.unavailable.length}`);
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    syncingPool.value = false;
  }
}

async function handleConnectDoubao() {
  syncingPool.value = true;
  try {
    const res = await connectDoubaoCli();
    message.success(`已连接：新增 ${res.sync.created.length} 个模型，更新 ${res.sync.updated.length} 个`);
    await settingsStore.loadCore(true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    syncingPool.value = false;
  }
}

async function verifyModel(model: ModelPoolEntry, agentKey: string | null) {
  const role = agentKey ?? model.boundRoles?.[0]?.agentKey ?? null;
  const efforts = model.efforts;
  const effort = efforts?.defaultLevel ?? efforts?.levels?.[0] ?? null;
  const isDoubao = Boolean(model.doubao);
  try {
    let summary = '';
    if (isDoubao && agentKey !== 'director') {
      const res = await testModel(model.id, { scope: 'role', agentKey: role ?? undefined });
      summary = `文本探测${res?.probe?.ok ? '通过' : '未通过'}`;
    } else if (isDoubao) {
      const res = await testModelMcp(model.id, { effort, withToolCall: true });
      const caps = res?.directorProbe?.capabilities ?? {};
      summary = `MCP 连接 ${caps.mcpClient ? '✓' : '✗'} · 工具发现 ${caps.mcpTools ? '✓' : '✗'} · 工具调用 ${caps.mcpToolCall ? '✓' : '✗'}`;
    } else {
      await testModel(model.id, { scope: 'role', agentKey: role ?? undefined });
      summary = '按角色必需能力探测完成';
    }
    await settingsStore.loadCore(true);
    if (!agentKey) {
      message.info(summary);
      return;
    }
    const status = settingsStore.pool?.roles?.[agentKey];
    if (status?.ready) {
      message.success(`${AGENT_LABELS[agentKey] ?? agentKey}：检测通过，已可用（${summary}）`);
    } else {
      message.warning(
        `${AGENT_LABELS[agentKey] ?? agentKey}：${summary}；仍为待验证：${(status?.reasons ?? []).join('；') || '能力未全部通过'}`,
      );
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

onMounted(async () => {
  await settingsStore.loadCore();
  if (activeTab.value === 'health') await settingsStore.loadHealth();
  if (activeTab.value === 'advanced') await settingsStore.loadDiagnostics();
});
</script>

<template>
  <div class="page-shell">
    <!-- 顶部模型池总览 -->
    <div class="fixed-page-header">
      <NCard size="small">
        <NSpace vertical :size="12">
          <div class="settings-head">
            <NSpace align="center">
              <h2 style="margin: 0; font-size: 18px">系统设置与模型池</h2>
              <NTag
                size="small"
                :type="pool?.doubaoCli?.connected ? 'success' : 'warning'"
                :bordered="false"
              >
                {{
                  pool?.doubaoCli?.connected
                    ? `豆包 CLI 已连接${pool?.doubaoCli?.cli?.version ? ` · v${pool.doubaoCli.cli.version}` : ''}`
                    : '豆包 CLI 未连接'
                }}
              </NTag>
            </NSpace>
            <NSpace>
              <NButton
                v-if="pool?.doubaoCli?.connected"
                :loading="syncingPool"
                @click="handleSyncPool"
              >
                刷新模型目录
              </NButton>
              <NButton v-else type="primary" :loading="syncingPool" @click="handleConnectDoubao">
                连接豆包 CLI
              </NButton>
              <NButton quaternary @click="settingsStore.loadCore()">刷新</NButton>
            </NSpace>
          </div>

          <div class="stat-grid">
            <div class="stat-box">
              <span class="stat-value">{{ pool?.stats?.providers ?? 0 }}</span>
              <span class="stat-label">供应商</span>
            </div>
            <div class="stat-box">
              <span class="stat-value">{{ pool?.stats?.models ?? 0 }}</span>
              <span class="stat-label">模型池</span>
            </div>
            <div class="stat-box">
              <span class="stat-value">{{ pool?.stats?.available ?? 0 }}</span>
              <span class="stat-label">可用模型</span>
            </div>
            <div class="stat-box">
              <span class="stat-value" style="color: var(--ok)">{{ pool?.stats?.verified ?? 0 }}</span>
              <span class="stat-label">已实测</span>
            </div>
            <div class="stat-box">
              <span class="stat-value" style="color: var(--warn)">{{ pool?.stats?.pending ?? 0 }}</span>
              <span class="stat-label">待验证</span>
            </div>
            <div class="stat-box">
              <span class="stat-value" style="color: var(--ok)">{{ pool?.stats?.readyRoles ?? 0 }}</span>
              <span class="stat-label">可执行角色</span>
            </div>
          </div>
        </NSpace>
      </NCard>

      <NAlert v-if="settingsStore.error" type="error" :title="settingsStore.error" closable />
    </div>

    <NSpin :show="settingsStore.loading" class="fixed-spin">
      <NTabs v-model:value="activeTab" type="line" class="fixed-tabs">
        <NTabPane name="providers" tab="供应商管理">
          <SettingsProvidersTab
            :providers="pool?.providers ?? []"
            :models="models"
            @refresh="settingsStore.loadCore(true)"
          />
        </NTabPane>

        <NTabPane name="pool" tab="模型目录">
          <SettingsModelsTab
            :models="models"
            :providers="pool?.providers ?? []"
            :verify-model="verifyModel"
            @refresh="settingsStore.loadCore(true)"
          />
        </NTabPane>

        <NTabPane name="roles" tab="角色配置">
          <SettingsRolesTab
            :roles="pool?.roles ?? {}"
            :models="models"
            :voice-setting="settingsStore.voiceSetting"
            :verify-model="verifyModel"
            @refresh="settingsStore.loadCore(true)"
          />
        </NTabPane>

        <NTabPane name="usage" tab="调用统计">
          <SettingsDiagnosticsTab
            section="usage"
            :pool="pool"
            :health="settingsStore.health"
            :health-layers="settingsStore.healthLayers"
            :adapters="settingsStore.adapters"
            :migration-report="settingsStore.migrationReport"
            :state-meta="settingsStore.stateMeta"
            :git-status="settingsStore.gitStatus"
            :diagnostics-loading="settingsStore.diagnosticsLoading"
            @refresh-core="settingsStore.loadCore(true)"
            @refresh-health="settingsStore.loadHealth()"
            @refresh-diagnostics="settingsStore.loadDiagnostics()"
          />
        </NTabPane>

        <NTabPane name="health" tab="服务健康">
          <SettingsDiagnosticsTab
            section="health"
            :pool="pool"
            :health="settingsStore.health"
            :health-layers="settingsStore.healthLayers"
            :adapters="settingsStore.adapters"
            :migration-report="settingsStore.migrationReport"
            :state-meta="settingsStore.stateMeta"
            :git-status="settingsStore.gitStatus"
            :diagnostics-loading="settingsStore.diagnosticsLoading"
            @refresh-core="settingsStore.loadCore(true)"
            @refresh-health="settingsStore.loadHealth()"
            @refresh-diagnostics="settingsStore.loadDiagnostics()"
          />
        </NTabPane>

        <NTabPane name="advanced" tab="高级诊断">
          <SettingsDiagnosticsTab
            section="advanced"
            :pool="pool"
            :health="settingsStore.health"
            :health-layers="settingsStore.healthLayers"
            :adapters="settingsStore.adapters"
            :migration-report="settingsStore.migrationReport"
            :state-meta="settingsStore.stateMeta"
            :git-status="settingsStore.gitStatus"
            :diagnostics-loading="settingsStore.diagnosticsLoading"
            @refresh-core="settingsStore.loadCore(true)"
            @refresh-health="settingsStore.loadHealth()"
            @refresh-diagnostics="settingsStore.loadDiagnostics()"
          />
        </NTabPane>
      </NTabs>
    </NSpin>
  </div>
</template>

<style scoped>
.settings-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
</style>
