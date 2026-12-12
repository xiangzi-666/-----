<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NEmpty,
  NSelect,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  approveGeneratedAsset,
  gapAnalysisResources,
  generateAsset,
  generateAssetBatch,
  getGeneratedAssetPreviewUrl,
  type GapAnalysisResult,
  type GapMissingItem,
  type GapReusableItem,
  type GenerateAssetPayload,
  type GeneratedAssetRecord,
} from '../../api/client';

const props = defineProps<{
  script: string;
  title?: string;
  brief?: string;
  projectId?: string;
}>();

const emit = defineEmits<{
  (e: 'assets-updated'): void;
}>();

const message = useMessage();

const analyzing = ref(false);
const batchBusy = ref(false);
const generateSource = ref<'template' | 'build_script'>('template');
const gapResult = ref<GapAnalysisResult | null>(null);
const gapError = ref<string | null>(null);

const sourceOptions = [
  { label: 'template（快速模板）', value: 'template' },
  { label: 'build_script（AI 脚本）', value: 'build_script' },
];

const generatingIds = reactive<Record<string, boolean>>({});
const approvingIds = reactive<Record<string, boolean>>({});
const generatedByGapId = reactive<Record<string, GeneratedAssetRecord>>({});
const previewVariants = reactive<Record<string, 'scaled' | 'primary' | 'sheet'>>({});

const KIND_LABELS: Record<string, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
};

function kindLabel(kind: string) {
  return KIND_LABELS[kind] ?? kind;
}

const reusableItems = computed<GapReusableItem[]>(() => {
  if (!gapResult.value?.reusable) return [];
  return [
    ...(gapResult.value.reusable.scenes ?? []),
    ...(gapResult.value.reusable.characters ?? []),
    ...(gapResult.value.reusable.props ?? []),
  ];
});

const missingItems = computed<GapMissingItem[]>(() => gapResult.value?.missing ?? []);

function isRecordApproved(rec?: GeneratedAssetRecord | null): boolean {
  if (!rec) return false;
  return rec.approved === true || Boolean(rec.customAssetRef);
}

const hasPendingMissing = computed(() =>
  missingItems.value.some((item) => !isRecordApproved(generatedByGapId[item.id])),
);

async function runGapAnalysis() {
  const scriptText = props.script.trim();
  if (!scriptText) {
    message.warning('请先填写剧本或故事正文后再检测资产缺口');
    return;
  }
  analyzing.value = true;
  gapError.value = null;
  try {
    const res = await gapAnalysisResources({
      script: scriptText,
      title: props.title?.trim() || undefined,
      brief: props.brief?.trim() || undefined,
      projectId: props.projectId || undefined,
      include: 'production',
    });
    gapResult.value = res;
    if (!res.hasGaps) {
      message.success(`检测完成：已有 ${res.summary?.reusableCount ?? reusableItems.value.length} 项可复用资产，无缺失缺口`);
    } else {
      message.info(`检测到 ${res.summary?.missingCount ?? res.missing.length} 项缺失资产待补齐`);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    gapError.value = msg;
    message.error(msg);
  } finally {
    analyzing.value = false;
  }
}

function resolveValidPaletteName(rawPalette?: string): string | undefined {
  if (typeof rawPalette !== 'string') return undefined;
  const trimmed = rawPalette.trim();
  return /^[a-z0-9_-]{2,32}$/i.test(trimmed) ? trimmed : undefined;
}

function extractPaletteColors(palette?: string): string[] {
  if (typeof palette !== 'string' || !palette) return [];
  const matches = palette.match(/#[0-9a-fA-F]{6}/g) ?? [];
  return [...new Set(matches.map((c) => c.toLowerCase()))].slice(0, 6);
}

function buildGeneratePayload(item: GapMissingItem): GenerateAssetPayload {
  const sug = item.suggestion ?? {};
  const palette = resolveValidPaletteName(sug.palette);
  return {
    name: item.name,
    kind: item.kind,
    slug: item.slug,
    source: generateSource.value,
    template: sug.template || item.kind,
    params: sug.templateParams,
    ...(palette ? { palette } : {}),
    prompt: sug.prompt || sug.appearance || item.name,
    appearance: sug.appearance,
    canvas: sug.canvas,
    autoRetry: true,
    fallbackToTemplate: true,
  };
}

function hasPreviewVariant(rec: GeneratedAssetRecord, variant: 'scaled' | 'primary' | 'sheet'): boolean {
  if (variant === 'scaled') {
    return Boolean(rec.files?.preview || rec.files?.primary || rec.previewUrls?.scaled);
  }
  if (variant === 'primary') {
    return Boolean(rec.files?.primary || rec.previewUrls?.primary);
  }
  return Boolean(rec.files?.sheet || rec.previewUrls?.sheet);
}

async function handleGenerateSingle(item: GapMissingItem) {
  generatingIds[item.id] = true;
  try {
    const rec = await generateAsset(buildGeneratePayload(item));
    if (rec && rec.genId) {
      generatedByGapId[item.id] = rec;
      previewVariants[item.id] = hasPreviewVariant(rec, 'scaled') ? 'scaled' : 'primary';
      if (rec.status === 'failed') {
        const errMsg = typeof rec.error === 'string'
          ? rec.error
          : (rec.error?.message ?? '像素质检未通过');
        message.warning(`「${item.name}」生成未通过质检：${errMsg}`);
      } else {
        message.success(`已生成「${item.name}」像素资产，请预览并确认入库`);
      }
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    generatingIds[item.id] = false;
  }
}

async function handleGenerateBatch() {
  const targets = missingItems.value.filter((item) => {
    const rec = generatedByGapId[item.id];
    return !rec || rec.status === 'failed';
  });
  if (!targets.length) {
    message.info('当前所有缺口均已生成，可直接预览与审批入库');
    return;
  }
  batchBusy.value = true;
  try {
    const res = await generateAssetBatch({
      items: targets.map(buildGeneratePayload),
      autoApprove: false,
    });
    const results = Array.isArray(res.results) ? res.results : [];
    for (const entry of results) {
      const rec = entry.record;
      if (!rec) continue;
      const matched = targets.find(
        (t) => t.id === entry.id || t.slug === rec.slug || (t.name === rec.name && t.kind === rec.kind),
      );
      if (matched) {
        generatedByGapId[matched.id] = rec;
        previewVariants[matched.id] = hasPreviewVariant(rec, 'scaled') ? 'scaled' : 'primary';
      }
    }
    const okCount = res.summary?.succeeded ?? results.filter((r) => r.ok).length;
    const failCount = res.summary?.failed ?? results.filter((r) => !r.ok).length;
    if (failCount > 0) {
      message.warning(`批量生成完成：成功 ${okCount} 项，失败 ${failCount} 项`);
    } else {
      message.success(`批量生成完成：共生成 ${okCount} 项像素资产`);
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    batchBusy.value = false;
  }
}

async function handleApprove(item: GapMissingItem) {
  const rec = generatedByGapId[item.id];
  const genId = rec?.genId ?? rec?.id;
  if (!rec || !genId) return;
  approvingIds[item.id] = true;
  try {
    const res = await approveGeneratedAsset(genId, { approved: true });
    const refStr = res.ref ?? res.registered?.ref ?? res.record?.customAssetRef ?? null;
    generatedByGapId[item.id] = {
      ...rec,
      ...(res.record ?? {}),
      approved: res.record?.approved ?? true,
      customAssetRef: refStr,
    };
    message.success(`「${item.name}」已审批入库（${refStr ?? 'custom'}），可直接参与 AI 规划`);
    emit('assets-updated');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    approvingIds[item.id] = false;
  }
}

function previewSrc(item: GapMissingItem, rec: GeneratedAssetRecord) {
  const variant = previewVariants[item.id] ?? (hasPreviewVariant(rec, 'scaled') ? 'scaled' : 'primary');
  if (rec.previewUrls?.[variant]) {
    return rec.previewUrls[variant] as string;
  }
  const genId = rec.genId ?? rec.id ?? '';
  return getGeneratedAssetPreviewUrl(genId, variant);
}

function validationPassed(rec: GeneratedAssetRecord) {
  if (typeof rec.validation?.passed === 'boolean') return rec.validation.passed;
  if (rec.validation?.verdict?.passed === true) return true;
  if (rec.validation?.verdict?.passed === false) return false;
  return rec.status !== 'failed';
}
</script>

<template>
  <NCard size="small" title="资产缺口检测与缺啥补啥">
    <template #header-extra>
      <NSpace :size="8" align="center">
        <template v-if="gapResult">
          <NTag size="tiny" type="success" :bordered="false">
            已有可复用 {{ gapResult.summary?.reusableCount ?? reusableItems.length }}
          </NTag>
          <NTag
            size="tiny"
            :type="missingItems.length > 0 ? 'warning' : 'success'"
            :bordered="false"
          >
            缺失待补齐 {{ gapResult.summary?.missingCount ?? missingItems.length }}
          </NTag>
        </template>
        <NButton
          size="small"
          secondary
          type="primary"
          :loading="analyzing"
          @click="runGapAnalysis"
        >
          检测资产缺口
        </NButton>
      </NSpace>
    </template>

    <NSpace vertical :size="10">
      <NAlert v-if="gapError" type="error" :bordered="false">
        {{ gapError }}
      </NAlert>

      <template v-if="gapResult">
        <NAlert
          v-if="
            gapResult.hasGaps &&
            (gapResult.fallbackPreview?.fallbackUsed ||
              gapResult.fallbackPreview?.sceneFallback ||
              gapResult.fallbackPreview?.characterFallback)
          "
          type="warning"
          :bordered="false"
        >
          当前剧本存在未补齐资产：若直接规划，系统将临时回退使用默认内置资产（建议先下方生成并审批入库）。
        </NAlert>

        <div class="agp-section">
          <div class="agp-section-head">
            <NText strong style="font-size: 12.5px">已有可复用资产（{{ reusableItems.length }}）</NText>
          </div>
          <div v-if="reusableItems.length" class="agp-reusable-list">
            <div v-for="asset in reusableItems" :key="`${asset.kind}-${asset.id}`" class="agp-reusable-chip">
              <NTag size="tiny" type="info" :bordered="false">{{ kindLabel(asset.kind) }}</NTag>
              <span class="agp-reusable-name">{{ asset.name }}</span>
              <code class="mono agp-id">{{ asset.ref ?? asset.id }}</code>
              <NText v-if="asset.matchedTerms?.length" depth="3" style="font-size: 11px">
                命中: {{ asset.matchedTerms.join(' / ') }}
              </NText>
            </div>
          </div>
          <NText v-else depth="3" style="font-size: 12px">未命中可直接复用的现有生产资产</NText>
        </div>

        <div class="agp-section">
          <div class="agp-section-head">
            <NText strong style="font-size: 12.5px">缺失待补齐（{{ missingItems.length }}）</NText>
            <NSpace v-if="missingItems.length > 0" :size="8" align="center">
              <NSelect
                v-model:value="generateSource"
                size="tiny"
                :options="sourceOptions"
                style="width: 175px"
              />
              <NButton
                v-if="hasPendingMissing"
                size="tiny"
                type="primary"
                secondary
                :loading="batchBusy"
                @click="handleGenerateBatch"
              >
                批量生成全部缺口 ({{ missingItems.length }})
              </NButton>
            </NSpace>
          </div>

          <div v-if="missingItems.length" class="agp-missing-list">
            <div v-for="item in missingItems" :key="item.id" class="agp-missing-card">
              <div class="agp-missing-main">
                <div class="agp-missing-top">
                  <NSpace :size="6" align="center">
                    <NTag size="tiny" type="warning" :bordered="false">{{ kindLabel(item.kind) }}</NTag>
                    <strong>{{ item.name }}</strong>
                    <code class="mono agp-id">{{ item.id }}</code>
                  </NSpace>
                  <NSpace :size="6" align="center">
                    <NButton
                      v-if="!generatedByGapId[item.id] || generatedByGapId[item.id].status === 'failed'"
                      size="tiny"
                      type="primary"
                      :loading="Boolean(generatingIds[item.id])"
                      @click="handleGenerateSingle(item)"
                    >
                      生成资产
                    </NButton>
                    <NButton
                      v-else
                      size="tiny"
                      secondary
                      :loading="Boolean(generatingIds[item.id])"
                      @click="handleGenerateSingle(item)"
                    >
                      重新生成
                    </NButton>
                    <NButton
                      v-if="generatedByGapId[item.id] && generatedByGapId[item.id].status !== 'failed' && !isRecordApproved(generatedByGapId[item.id])"
                      size="tiny"
                      type="success"
                      :loading="Boolean(approvingIds[item.id])"
                      @click="handleApprove(item)"
                    >
                      一键审批入库
                    </NButton>
                    <NTag
                      v-else-if="isRecordApproved(generatedByGapId[item.id])"
                      size="tiny"
                      type="success"
                      :bordered="false"
                    >
                      已入库 {{ generatedByGapId[item.id].customAssetRef || '' }}
                    </NTag>
                  </NSpace>
                </div>

                <NText depth="3" style="font-size: 11.5px; display: block; margin-top: 4px">
                  {{ item.reason }}
                </NText>

                <div v-if="item.suggestion" class="agp-suggestion">
                  <div v-if="item.suggestion.appearance" class="agp-sug-line">
                    <NText depth="3">外观建议：</NText>
                    <span>{{ item.suggestion.appearance }}</span>
                  </div>
                  <div class="agp-sug-meta">
                    <span v-if="item.suggestion.canvas">
                      尺寸建议：<code class="mono">{{ item.suggestion.canvas.width }}×{{ item.suggestion.canvas.height }}</code>
                    </span>
                    <span v-if="item.suggestion.template">
                      模板：<code class="mono">{{ item.suggestion.template }}</code>
                    </span>
                    <span v-if="item.suggestion.palette" class="agp-palette">
                      <span>配色：{{ item.suggestion.palette }}</span>
                      <span
                        v-for="hex in extractPaletteColors(item.suggestion.palette)"
                        :key="hex"
                        class="agp-swatch"
                        :title="hex"
                      >
                        <i :style="{ background: hex }" />
                        <code class="mono">{{ hex }}</code>
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              <div v-if="generatedByGapId[item.id]" class="agp-preview-box">
                <img
                  v-if="generatedByGapId[item.id].status !== 'failed'"
                  :src="previewSrc(item, generatedByGapId[item.id])"
                  :alt="item.name"
                  class="agp-preview-img"
                />
                <div class="agp-preview-meta">
                  <NTag
                    size="tiny"
                    :type="validationPassed(generatedByGapId[item.id]) ? 'success' : 'error'"
                    :bordered="false"
                  >
                    {{ validationPassed(generatedByGapId[item.id]) ? '质检通过' : '质检异常' }}
                  </NTag>
                  <NSpace v-if="generatedByGapId[item.id].status !== 'failed'" :size="4">
                    <NButton
                      size="tiny"
                      quaternary
                      :type="(previewVariants[item.id] ?? 'scaled') === 'scaled' ? 'primary' : 'default'"
                      @click="previewVariants[item.id] = 'scaled'"
                    >
                      预览
                    </NButton>
                    <NButton
                      size="tiny"
                      quaternary
                      :type="previewVariants[item.id] === 'primary' ? 'primary' : 'default'"
                      @click="previewVariants[item.id] = 'primary'"
                    >
                      原图
                    </NButton>
                    <NButton
                      v-if="hasPreviewVariant(generatedByGapId[item.id], 'sheet')"
                      size="tiny"
                      quaternary
                      :type="previewVariants[item.id] === 'sheet' ? 'primary' : 'default'"
                      @click="previewVariants[item.id] = 'sheet'"
                    >
                      精灵表
                    </NButton>
                  </NSpace>
                </div>
              </div>
            </div>
          </div>

          <NAlert v-else type="success" :bordered="false">
            当前剧本所需场景、角色与道具均已覆盖，可直接点击「一键 AI 规划并进入分镜」。
          </NAlert>
        </div>
      </template>

      <NEmpty
        v-else
        size="small"
        description="点击右上角「检测资产缺口」，识别剧本中缺少的角色、场景或道具并生成像素资产"
      />
    </NSpace>
  </NCard>
</template>

<style scoped>
.agp-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.agp-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.agp-reusable-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.agp-reusable-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--raised);
  border: 1px solid var(--line-soft);
  font-size: 12px;
}

.agp-reusable-name {
  font-weight: 500;
}

.agp-id {
  font-size: 11px;
  color: var(--text-3);
}

.agp-missing-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.agp-missing-card {
  display: flex;
  gap: 12px;
  justify-content: space-between;
  align-items: flex-start;
  padding: 10px;
  border-radius: 7px;
  background: var(--raised);
  border: 1px solid var(--line-soft);
}

.agp-missing-main {
  flex: 1;
  min-width: 0;
}

.agp-missing-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.agp-suggestion {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.agp-sug-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  color: var(--text-3);
}

.agp-palette {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.agp-swatch {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.agp-swatch i {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  border: 1px solid rgba(255, 255, 255, 0.2);
}

.agp-preview-box {
  width: 128px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 6px;
  border-radius: 6px;
  background: var(--panel);
  border: 1px solid var(--line-soft);
}

.agp-preview-img {
  width: 96px;
  height: 96px;
  object-fit: contain;
  image-rendering: pixelated;
  background: rgba(0, 0, 0, 0.25);
  border-radius: 4px;
}

.agp-preview-meta {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
</style>
