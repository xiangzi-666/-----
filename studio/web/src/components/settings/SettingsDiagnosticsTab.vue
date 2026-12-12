<script setup lang="ts">
import { ref } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NDescriptions,
  NDescriptionsItem,
  NEmpty,
  NSpace,
  NSpin,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  applyMigration,
  exportGit,
  type ExecutionAdapterInfo,
  type HealthEntry,
  type HealthLayers,
  type MigrationReport,
  type ModelPoolPayload,
  type StateMetaInfo,
} from '../../api/client';

defineProps<{
  section: 'usage' | 'health' | 'advanced';
  pool: ModelPoolPayload | null;
  health: HealthEntry[];
  healthLayers: HealthLayers | null;
  adapters: ExecutionAdapterInfo[];
  migrationReport: MigrationReport | null;
  stateMeta: StateMetaInfo | null;
  gitStatus: { status?: string; history?: string; diff?: string } | null;
  diagnosticsLoading: boolean;
}>();

const emit = defineEmits<{
  (e: 'refresh-core'): void;
  (e: 'refresh-health'): void;
  (e: 'refresh-diagnostics'): void;
}>();

const message = useMessage();

const AGENT_LABELS: Record<string, string> = {
  director: '导演',
  reviewer: '复核',
  script_writer: '编剧',
  asset_generator: '资产生成',
  video_reviewer: '视频评审',
  optimizer: '优化',
  voice_tts: '配音',
};

const SERVICE_NAMES: Record<string, string> = {
  asset: '资产服务',
  video: '视频服务',
  render: '渲染服务',
  portrait: '竖屏安全区',
  tts: '配音服务',
};

function fmtDate(value?: string) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const migrationArmed = ref(false);

async function handleDryRunMigration() {
  try {
    const res = await applyMigration({ dryRun: true });
    message.info(`演练：将处理 ${res.plan?.length ?? 0} 个来源（未写库）`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleApplyMigration() {
  if (!migrationArmed.value) {
    migrationArmed.value = true;
    message.warning('迁移只新增供应商/模型与未绑定角色的绑定，不会删除旧配置。再次点击确认执行。');
    return;
  }
  try {
    const res = await applyMigration({ dryRun: false, apply: true, applyBindings: true });
    migrationArmed.value = false;
    message.success(
      `迁移完成：供应商 ${res.createdProviders?.length ?? 0}、模型 ${res.createdModels?.length ?? 0}、绑定 ${res.bindingsCreated?.length ?? 0}`,
    );
    emit('refresh-core');
    emit('refresh-diagnostics');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleExportGit() {
  try {
    const res = await exportGit();
    message.success(`已导出 ${res.files.length} 个索引文件到 studio/ 目录`);
    emit('refresh-diagnostics');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
  <!-- 调用统计 -->
  <NCard v-if="section === 'usage'" size="small" title="真实调用统计">
    <NSpace vertical :size="14">
      <div class="stat-grid">
        <div class="stat-box">
          <span class="stat-value">{{ pool?.usage?.aggregate?.calls ?? 0 }}</span>
          <span class="stat-label">调用次数</span>
        </div>
        <div class="stat-box">
          <span class="stat-value">{{ pool?.usage?.aggregate?.modelCalls ?? 0 }}</span>
          <span class="stat-label">模型调用</span>
        </div>
        <div class="stat-box">
          <span class="stat-value">
            {{
              pool?.usage?.aggregate?.totalTokens == null
                ? '未知'
                : pool.usage.aggregate.totalTokens
            }}
          </span>
          <span class="stat-label">Token</span>
        </div>
        <div class="stat-box">
          <span class="stat-value">
            {{
              pool?.usage?.aggregate?.costUsd == null
                ? '未知'
                : `$${pool.usage.aggregate.costUsd}`
            }}
          </span>
          <span class="stat-label">费用</span>
        </div>
      </div>

      <NText depth="3" style="font-size: 12px">
        {{
          pool?.usage?.aggregate?.unknownTokenRows
            ? `${pool.usage.aggregate.unknownTokenRows} 行未返回 token：未知不按 0 计算。`
            : 'Token 与费用均来自真实响应，未返回时明确标注未知。'
        }}
      </NText>

      <div v-if="pool?.usage?.rows?.length" class="usage-list">
        <div v-for="(row, idx) in pool.usage.rows.slice(0, 30)" :key="idx" class="usage-row">
          <strong>
            {{
              AGENT_LABELS[row.agentRole ?? row.agentKey ?? ''] ??
              row.agentRole ??
              row.agentKey ??
              '—'
            }}
          </strong>
          <span>{{ row.providerModelName ?? row.modelName ?? '—' }} · {{ row.providerName ?? '—' }}</span>
          <span>{{ row.calls ?? 1 }} 次 · {{ row.totalTokens ?? '未知' }} tokens</span>
          <NText depth="3">{{ row.recordedAt ? fmtDate(row.recordedAt) : '—' }}</NText>
        </div>
      </div>
      <NEmpty v-else description="暂无调用记录" />
    </NSpace>
  </NCard>

  <!-- 服务健康 -->
  <NCard v-else-if="section === 'health'" size="small" title="本地服务健康与层级状态">
    <template #header-extra>
      <NButton size="small" @click="emit('refresh-health')">重新检测</NButton>
    </template>

    <NSpace vertical :size="12">
      <NAlert v-if="healthLayers" :type="healthLayers.ready ? 'success' : 'warning'" size="small">
        工作台整体就绪：{{ healthLayers.ready ? '是' : '否' }} ·
        宿主层 {{ healthLayers.layers?.host ? '运行中' : '未运行' }} ·
        容器层 {{
          healthLayers.layers?.container
            ? '运行中'
            : healthLayers.layers?.not_configured
              ? '未配置'
              : '未运行'
        }}
      </NAlert>

      <div v-if="health.length" class="health-list">
        <div v-for="item in health" :key="item.name" class="health-row">
          <NSpace align="center">
            <strong>{{ SERVICE_NAMES[item.name] ?? item.name }}</strong>
            <NTag
              size="tiny"
              :type="item.ready ? 'success' : item.state === 'not_configured' ? 'default' : 'error'"
              :bordered="false"
            >
              {{ item.ready ? '就绪' : item.state === 'not_configured' ? '未配置' : '未就绪' }}
            </NTag>
          </NSpace>
          <NText depth="3" style="font-size: 12px">
            {{ item.state }}
            {{ item.latencyMs ? ` · ${item.latencyMs}ms` : '' }}
            {{ item.detail ? ` · ${item.detail}` : '' }}
          </NText>
        </div>
      </div>
      <NEmpty v-else description="无法读取服务健康状态" />

      <NText depth="3" style="font-size: 12px">
        未配置或未就绪的服务不会阻断浏览与编辑；执行对应制作阶段时会明确报错，绝不静默跳过。
      </NText>
    </NSpace>
  </NCard>

  <!-- 高级诊断 -->
  <NSpin v-else :show="diagnosticsLoading">
    <NSpace vertical :size="12">
      <NCard size="small" title="执行适配器">
        <NSpace vertical :size="8">
          <NText depth="3" style="font-size: 12px">
            适配器由后端注册；未实现或未安装的一律显示不可用，不伪造能力。
          </NText>
          <div v-for="ad in adapters" :key="ad.id" class="health-row">
            <NSpace align="center">
              <strong>{{ ad.label }}</strong>
              <NTag
                size="tiny"
                :type="ad.status === 'available' ? 'success' : 'warning'"
                :bordered="false"
              >
                {{
                  ad.status === 'available'
                    ? '可用'
                    : ad.status === 'not_installed'
                      ? '未安装'
                      : '不可用'
                }}
              </NTag>
              <NTag size="tiny" :bordered="false">
                {{ ad.semantics === 'agent' ? '智能体任务' : '模型请求' }}
              </NTag>
            </NSpace>
            <NText depth="3" style="font-size: 12px">
              {{ ad.id }} · 协议：{{ ad.protocols?.join('、') || '—' }}
            </NText>
          </div>
        </NSpace>
      </NCard>

      <NCard size="small" title="旧模型配置迁移">
        <NSpace vertical :size="8">
          <NText depth="3" style="font-size: 12px">
            供应商 {{ migrationReport?.inventory?.providers ?? 0 }} · 模型
            {{ migrationReport?.inventory?.models ?? 0 }} · 已绑定角色
            {{ migrationReport?.inventory?.bindings ?? 0 }}
          </NText>
          <NSpace>
            <NButton size="small" @click="handleDryRunMigration">演练迁移</NButton>
            <NButton
              size="small"
              :type="migrationArmed ? 'warning' : 'default'"
              @click="handleApplyMigration"
            >
              {{ migrationArmed ? '再次点击确认执行迁移' : '执行迁移（二次确认）' }}
            </NButton>
          </NSpace>
        </NSpace>
      </NCard>

      <NCard size="small" title="豆包 CLI 桥接">
        <NDescriptions :column="1" size="small" label-placement="left" bordered>
          <NDescriptionsItem label="状态">
            {{ pool?.doubaoCli?.connected ? '已连接' : '未连接' }}
          </NDescriptionsItem>
          <NDescriptionsItem label="CLI 版本">
            {{ pool?.doubaoCli?.cli?.version ?? '未知' }}
          </NDescriptionsItem>
          <NDescriptionsItem label="最近同步">
            {{
              pool?.doubaoCli?.catalogSync?.lastSuccessAt
                ? fmtDate(pool.doubaoCli.catalogSync.lastSuccessAt)
                : '从未同步'
            }}
          </NDescriptionsItem>
          <NDescriptionsItem label="执行协议">
            固定可执行文件 + argv 数组，经宿主桥接调用 -p，不使用 API Key
          </NDescriptionsItem>
        </NDescriptions>
      </NCard>

      <NCard size="small" title="状态读模型权威（State Read Model）">
        <NSpace v-if="stateMeta" vertical :size="8">
          <NText depth="3" style="font-size: 12px">
            Schema {{ stateMeta.schemaVersion }} · 已启用：
            {{ stateMeta.enabled ? '是' : '否（legacy 模式）' }}
            {{ stateMeta.testPipeline ? ' · 测试流水线模式' : '' }}
          </NText>
          <NDescriptions :column="1" size="small" label-placement="left" bordered>
            <NDescriptionsItem
              v-for="[k, v] in Object.entries(stateMeta.authority ?? {}).slice(0, 10)"
              :key="k"
              :label="k"
            >
              {{ typeof v === 'string' ? v : JSON.stringify(v) }}
            </NDescriptionsItem>
          </NDescriptions>
        </NSpace>
        <NText v-else depth="3">状态读模型接口不可用。</NText>
      </NCard>

      <NCard size="small" title="Git 索引导出与工作区状态">
        <NSpace vertical :size="10">
          <NSpace align="center" justify="space-between">
            <NText depth="3" style="font-size: 12px">
              把模型目录与素材索引导出为仓库文件（studio/project-models.json、studio-model-catalog.json 等）。
            </NText>
            <NButton size="small" @click="handleExportGit">导出索引到 studio/</NButton>
          </NSpace>
          <pre v-if="gitStatus?.status">{{ gitStatus.status }}</pre>
          <NText v-else depth="3" style="font-size: 12px">Git 索引路径当前无未提交变更。</NText>
        </NSpace>
      </NCard>
    </NSpace>
  </NSpin>
</template>

<style scoped>
.usage-list,
.health-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.usage-row {
  display: grid;
  grid-template-columns: 100px 1fr 160px 120px;
  gap: 10px;
  align-items: center;
  padding: 8px 10px;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  background: var(--raised);
  font-size: 12.5px;
}

.health-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  background: var(--raised);
}
</style>
