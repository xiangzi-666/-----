<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCheckbox,
  NCollapse,
  NCollapseItem,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NSpace,
  NSpin,
  NSwitch,
  NTabPane,
  NTabs,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  approveGeneratedAsset,
  exportGeneratedAsset,
  fetchGeneratedAssets,
  gapAnalysisResources,
  generateAsset,
  generateAssetBatch,
  getGeneratedAssetPreviewUrl,
  type AssetKind,
  type GapAnalysisResult,
  type GapMissingItem,
  type GapReusableItem,
  type GenerateAssetPayload,
  type GenerateAssetResponse,
  type GeneratedAssetAttempt,
  type GeneratedAssetRecord,
} from '../../api/client';

const props = defineProps<{
  show: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'assets-updated'): void;
}>();

const message = useMessage();

const activeModeTab = ref<'gap' | 'manual'>('gap');
const loadingRecords = ref(false);
const generatedRecords = ref<GeneratedAssetRecord[]>([]);
const selectedRecordId = ref<string | null>(null);
const previewVariant = ref<'scaled' | 'primary' | 'sheet' | 'gif'>('scaled');
const approvingMap = reactive<Record<string, boolean>>({});
const exportingMap = reactive<Record<string, boolean>>({});

const KIND_LABELS: Record<string, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
};

function kindLabel(kind?: string | null) {
  if (!kind) return '未知';
  return KIND_LABELS[kind] ?? kind;
}

function recordIdOf(rec: GeneratedAssetRecord | Record<string, unknown>): string {
  const r = rec as Record<string, unknown>;
  return String(r.genId ?? r.id ?? '');
}

function recordFiles(rec: GeneratedAssetRecord): Record<string, string | undefined> {
  const r = rec as Record<string, unknown>;
  return (r.files && typeof r.files === 'object' ? r.files : {}) as Record<string, string | undefined>;
}

function recordPreviewUrls(rec: GeneratedAssetRecord): Record<string, string | null | undefined> {
  const r = rec as Record<string, unknown>;
  return (r.previewUrls && typeof r.previewUrls === 'object' ? r.previewUrls : {}) as Record<
    string,
    string | null | undefined
  >;
}

function hasVariant(rec: GeneratedAssetRecord, variant: 'scaled' | 'primary' | 'sheet' | 'gif'): boolean {
  const files = recordFiles(rec);
  const urls = recordPreviewUrls(rec);
  if (variant === 'scaled') {
    return Boolean(files.preview || files.primary || urls.scaled || rec.scaledPath || rec.primaryPath);
  }
  if (variant === 'primary') {
    return Boolean(files.primary || urls.primary || rec.primaryPath);
  }
  if (variant === 'sheet') {
    return Boolean(files.sheet || urls.sheet || rec.sheetPath);
  }
  return Boolean(files.gif || urls.gif || rec.gifPath);
}

function isRecordApproved(rec: GeneratedAssetRecord): boolean {
  return Boolean(rec.approved === true || rec.customAssetRef || rec.registeredRef);
}

function recordCustomRef(rec: GeneratedAssetRecord): string | null {
  const r = rec as Record<string, unknown>;
  const refVal = r.customAssetRef ?? rec.registeredRef;
  return typeof refVal === 'string' && refVal ? refVal : null;
}

function recordDelivery(rec: GeneratedAssetRecord): {
  bundleId?: string | null;
  manifestPath?: string | null;
  verifyOk?: boolean | null;
} | null {
  const r = rec as Record<string, unknown>;
  const del = (r.delivery && typeof r.delivery === 'object' ? r.delivery : null) as Record<
    string,
    unknown
  > | null;
  const bundleId = (del?.bundleId ?? rec.bundleId ?? null) as string | null;
  const manifestPath = (del?.manifestPath ?? rec.manifestPath ?? null) as string | null;
  const verify = (del?.verify ?? rec.verify ?? null) as Record<string, unknown> | null;
  if (!bundleId && !manifestPath) return null;
  return {
    bundleId,
    manifestPath,
    verifyOk: typeof verify?.ok === 'boolean' ? verify.ok : null,
  };
}

function recordCanvasText(rec: GeneratedAssetRecord): string {
  const c = rec.canvas;
  if (Array.isArray(c) && c.length === 2) return `${c[0]}×${c[1]}`;
  if (c && typeof c === 'object' && 'width' in c && 'height' in c) {
    return `${c.width}×${c.height}`;
  }
  return '—';
}

function validationSummary(rec: GeneratedAssetRecord): {
  passed: boolean;
  errors: number;
  warnings: number;
  checks: Array<Record<string, unknown>>;
} {
  const v = rec.validation as Record<string, unknown> | null | undefined;
  if (!v) {
    const ok = rec.status !== 'failed';
    return { passed: ok, errors: ok ? 0 : 1, warnings: 0, checks: [] };
  }
  const verdict = (v.verdict && typeof v.verdict === 'object' ? v.verdict : null) as Record<
    string,
    unknown
  > | null;
  const passed =
    typeof v.passed === 'boolean'
      ? v.passed
      : typeof verdict?.passed === 'boolean'
        ? verdict.passed
        : rec.status !== 'failed';
  const errors = Number(v.errors ?? verdict?.errors ?? 0);
  const warnings = Number(v.warnings ?? verdict?.warnings ?? 0);
  const checks = Array.isArray(v.checks) ? (v.checks as Array<Record<string, unknown>>) : [];
  return { passed, errors, warnings, checks };
}

function extractGeneratedRecord(res: GenerateAssetResponse | GeneratedAssetRecord | unknown): GeneratedAssetRecord | null {
  if (!res || typeof res !== 'object') return null;
  const obj = res as Record<string, unknown>;
  if (obj.record && typeof obj.record === 'object') {
    return obj.record as GeneratedAssetRecord;
  }
  if (obj.genId || obj.id) {
    return obj as unknown as GeneratedAssetRecord;
  }
  return null;
}

function normalizeRecordsList(res: unknown): GeneratedAssetRecord[] {
  if (Array.isArray(res)) return res as GeneratedAssetRecord[];
  if (res && typeof res === 'object' && Array.isArray((res as { items?: unknown }).items)) {
    return (res as { items: GeneratedAssetRecord[] }).items;
  }
  return [];
}

const selectedRecord = computed(
  () => generatedRecords.value.find((r) => recordIdOf(r) === selectedRecordId.value) ?? generatedRecords.value[0] ?? null,
);

function selectRecord(rec: GeneratedAssetRecord) {
  selectedRecordId.value = recordIdOf(rec);
  previewVariant.value = hasVariant(rec, 'scaled') ? 'scaled' : 'primary';
}

async function loadGeneratedRecords(preferId?: string | null) {
  loadingRecords.value = true;
  try {
    const res = await fetchGeneratedAssets();
    const list = normalizeRecordsList(res);
    generatedRecords.value = list;
    const targetId = preferId || selectedRecordId.value;
    const matched = targetId ? list.find((r) => recordIdOf(r) === targetId) : list[0];
    if (matched) {
      selectRecord(matched);
    } else if (list[0]) {
      selectRecord(list[0]);
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    loadingRecords.value = false;
  }
}

watch(
  () => props.show,
  (open) => {
    if (open) {
      void loadGeneratedRecords();
    }
  },
);

/* ==================== Mode 1: 剧本缺口检测与补齐 ==================== */
const gapForm = reactive({
  title: '',
  brief: '',
  script: '',
  source: 'template' as 'template' | 'build_script',
  autoApprove: false,
});
const analyzingGap = ref(false);
const gapResult = ref<GapAnalysisResult | null>(null);
const gapBatchGenerating = ref(false);
const gapGeneratingIds = reactive<Record<string, boolean>>({});
const gapGeneratedMap = reactive<Record<string, GeneratedAssetRecord>>({});

const reusableItems = computed<GapReusableItem[]>(() => {
  if (!gapResult.value?.reusable) return [];
  return [
    ...(gapResult.value.reusable.scenes ?? []),
    ...(gapResult.value.reusable.characters ?? []),
    ...(gapResult.value.reusable.props ?? []),
  ];
});

const missingItems = computed<GapMissingItem[]>(() => gapResult.value?.missing ?? []);

async function runGapAnalysis() {
  const scriptText = gapForm.script.trim();
  if (!scriptText) {
    message.warning('请先输入剧本或故事正文');
    return;
  }
  analyzingGap.value = true;
  try {
    gapResult.value = await gapAnalysisResources({
      script: scriptText,
      title: gapForm.title.trim() || undefined,
      brief: gapForm.brief.trim() || undefined,
      include: 'production',
    });
    if (!gapResult.value.hasGaps) {
      message.success(`检测完成：命中 ${gapResult.value.summary.reusableCount} 项可复用资产，无缺失缺口`);
    } else {
      message.info(`检测到 ${gapResult.value.summary.missingCount} 项缺失资产`);
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    analyzingGap.value = false;
  }
}

function buildPayloadFromGap(item: GapMissingItem): GenerateAssetPayload {
  const sug = item.suggestion ?? {};
  return {
    name: item.name,
    kind: item.kind,
    slug: item.slug,
    source: gapForm.source,
    template: sug.template || item.kind,
    params: sug.templateParams,
    prompt: sug.prompt || sug.appearance || item.name,
    appearance: sug.appearance,
    canvas: sug.canvas,
    autoRetry: true,
    fallbackToTemplate: true,
  };
}

async function generateGapSingle(item: GapMissingItem) {
  gapGeneratingIds[item.id] = true;
  try {
    const res = await generateAsset(buildPayloadFromGap(item));
    const rec = extractGeneratedRecord(res);
    if (rec) {
      gapGeneratedMap[item.id] = rec;
      const gid = recordIdOf(rec);
      await loadGeneratedRecords(gid);
      if (rec.status === 'failed') {
        message.warning(`「${item.name}」生成未通过质检，可在右侧查看重试日志`);
      } else {
        message.success(`已生成「${item.name}」，请在右侧预览并审批入库`);
      }
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    gapGeneratingIds[item.id] = false;
  }
}

async function generateGapBatch() {
  if (!missingItems.value.length) return;
  gapBatchGenerating.value = true;
  try {
    const res = await generateAssetBatch({
      items: missingItems.value.map(buildPayloadFromGap),
      autoApprove: gapForm.autoApprove,
    });

    let firstGenId: string | null = null;
    const recordsList: GeneratedAssetRecord[] = [];
    for (const r of res.results ?? []) {
      if (r.record) recordsList.push(r.record);
    }
    for (const rec of recordsList) {
      if (!firstGenId) firstGenId = recordIdOf(rec);
      const matched = missingItems.value.find(
        (m) => m.slug === rec.slug || (m.name === rec.name && m.kind === rec.kind),
      );
      if (matched) gapGeneratedMap[matched.id] = rec;
    }

    const okCount = res.summary?.succeeded ?? recordsList.filter((r) => r.status === 'succeeded').length;
    const failCount = res.summary?.failed ?? 0;
    if (failCount > 0) {
      message.warning(`批量补齐完成：成功 ${okCount} 项，失败 ${failCount} 项`);
    } else {
      message.success(`批量补齐完成：成功生成 ${okCount} 项资产`);
    }
    await loadGeneratedRecords(firstGenId);
    if (gapForm.autoApprove && okCount > 0) {
      emit('assets-updated');
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    gapBatchGenerating.value = false;
  }
}

/* ==================== Mode 2: 手动生成 ==================== */
const manualSubmitting = ref(false);
const sourceImageFile = ref<File | null>(null);
const sourceImageBase64 = ref('');

const manualForm = reactive({
  kind: 'character' as AssetKind,
  source: 'template' as 'template' | 'build_script' | 'source_image',
  name: '',
  slug: '',
  palettePreset: 'sweetie16',
  prompt: '',
  // template params
  charFrames: 4,
  sceneTheme: 'meadow',
  sceneWidth: 320,
  sceneHeight: 180,
  sceneTrees: 2,
  propType: 'crate',
  // build_script
  buildScript: '',
  fallbackToTemplate: true,
  // source_image
  sourceImagePath: '',
  cleanHardenAlpha: true,
  cleanStripChecker: false,
  cleanMaxColors: 16,
  // retry
  autoRetry: true,
  maxRetries: 2,
});

const kindOptions = [
  { label: '角色 (character · 32×32)', value: 'character' },
  { label: '场景 (scene · 默认 320×180)', value: 'scene' },
  { label: '道具 (prop · 16×16)', value: 'prop' },
];

const sourceOptions = [
  { label: 'template（像素模板快速生成）', value: 'template' },
  { label: 'build_script（pixelstudio Python 脚本 / AI 生成）', value: 'build_script' },
  { label: 'source_image（参考图片像素化清理）', value: 'source_image' },
];

const paletteOptions = [
  { label: 'sweetie16（明快通用）', value: 'sweetie16' },
  { label: 'pico8（冷夜/高对比）', value: 'pico8' },
  { label: 'endesga32（暖沙/丰富层次）', value: 'endesga32' },
  { label: 'gb（复古四阶绿）', value: 'gb' },
];

const sceneThemeOptions = [
  { label: 'meadow（草地白天）', value: 'meadow' },
  { label: 'night（夜晚街景）', value: 'night' },
  { label: 'desert（沙漠黄昏）', value: 'desert' },
];

const propTypeOptions = [
  { label: 'crate（木箱）', value: 'crate' },
  { label: 'potion（药水瓶）', value: 'potion' },
  { label: 'key（钥匙）', value: 'key' },
  { label: 'chest（宝箱）', value: 'chest' },
  { label: 'coin（金币）', value: 'coin' },
  { label: 'sword（剑）', value: 'sword' },
];

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result ?? '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

async function onSourceImageChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  sourceImageFile.value = file;
  if (!file) {
    sourceImageBase64.value = '';
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    message.error('源图片大小不能超过 8 MiB');
    sourceImageFile.value = null;
    sourceImageBase64.value = '';
    return;
  }
  sourceImageBase64.value = await readAsBase64(file);
  if (!manualForm.name.trim()) {
    manualForm.name = file.name.replace(/\.[^.]+$/, '');
  }
}

async function submitManualGenerate() {
  if (!manualForm.name.trim()) {
    message.warning('请填写资产名称');
    return;
  }
  if (manualForm.source === 'source_image' && !sourceImageBase64.value && !manualForm.sourceImagePath.trim()) {
    message.warning('请上传待清理的 PNG/GIF 图片或填写已有 sourceImagePath');
    return;
  }
  manualSubmitting.value = true;
  try {
    let params: Record<string, unknown> | undefined;
    if (manualForm.source === 'template') {
      if (manualForm.kind === 'character') {
        params = { size: 32, frames: manualForm.charFrames };
      } else if (manualForm.kind === 'scene') {
        params = {
          theme: manualForm.sceneTheme,
          width: manualForm.sceneWidth,
          height: manualForm.sceneHeight,
          trees: manualForm.sceneTrees,
        };
      } else {
        params = { size: 16, type: manualForm.propType };
      }
    }

    const payload: GenerateAssetPayload = {
      name: manualForm.name.trim(),
      kind: manualForm.kind,
      slug: manualForm.slug.trim() || undefined,
      source: manualForm.source,
      template: manualForm.source === 'template' ? manualForm.kind : undefined,
      params,
      palette: manualForm.palettePreset || undefined,
      prompt: manualForm.prompt.trim() || undefined,
      buildScript:
        manualForm.source === 'build_script' && manualForm.buildScript.trim()
          ? manualForm.buildScript
          : undefined,
      imageBase64:
        manualForm.source === 'source_image' && sourceImageBase64.value ? sourceImageBase64.value : undefined,
      sourceImagePath:
        manualForm.source === 'source_image' && manualForm.sourceImagePath.trim()
          ? manualForm.sourceImagePath.trim()
          : undefined,
      clean:
        manualForm.source === 'source_image'
          ? {
              harden_alpha: manualForm.cleanHardenAlpha,
              strip_checker: manualForm.cleanStripChecker,
              max_colors: manualForm.cleanMaxColors,
            }
          : undefined,
      autoRetry: manualForm.autoRetry,
      maxRetries: manualForm.maxRetries,
      fallbackToTemplate: manualForm.fallbackToTemplate,
    };

    const res = await generateAsset(payload);
    const rec = extractGeneratedRecord(res);
    if (rec) {
      await loadGeneratedRecords(recordIdOf(rec));
      if (rec.status === 'failed') {
        message.warning('生成失败或质检未通过，请在右侧查看错误与重试日志');
      } else {
        message.success(`已生成「${rec.name}」，请在右侧预览并审批入库`);
      }
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    manualSubmitting.value = false;
  }
}

/* ==================== 审批入库 & Godot 交付包导出 ==================== */
async function handleApproveRecord(rec: GeneratedAssetRecord) {
  const gid = recordIdOf(rec);
  if (!gid) return;
  approvingMap[gid] = true;
  try {
    const res = await approveGeneratedAsset(gid, { approved: true });
    const refStr = res.ref ?? res.registered?.ref ?? 'custom';
    message.success(`已审批入库到统一资产库（${refStr}）`);
    await loadGeneratedRecords(gid);
    emit('assets-updated');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    approvingMap[gid] = false;
  }
}

async function handleExportRecord(rec: GeneratedAssetRecord) {
  const gid = recordIdOf(rec);
  if (!gid) return;
  exportingMap[gid] = true;
  try {
    const res = await exportGeneratedAsset(gid, {
      reviewer: 'studio',
      targetProject: 'godot-asset-lab',
    });
    const bundleId = res.delivery?.bundleId ?? res.record?.delivery?.bundleId ?? '已生成';
    const manifestPath = res.delivery?.manifestPath ?? res.record?.delivery?.manifestPath ?? '';
    message.success(
      `已导出 Godot 交付包：${bundleId}` + (manifestPath ? `（${manifestPath}）` : ''),
    );
    await loadGeneratedRecords(gid);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    exportingMap[gid] = false;
  }
}

function attemptStatusType(attempt: GeneratedAssetAttempt): 'success' | 'error' | 'warning' {
  if (attempt.ok || attempt.status === 'succeeded') return 'success';
  if (attempt.status === 'validation_failed') return 'warning';
  return 'error';
}

function attemptErrorText(attempt: GeneratedAssetAttempt): string {
  const err = attempt.error as unknown;
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (typeof err === 'object') {
    const e = err as { code?: string; message?: string };
    return [e.code, e.message].filter(Boolean).join(': ');
  }
  return String(err);
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="AI 生成像素资产 / 缺口补齐（asset-service:8101）"
    style="width: 1120px; max-width: 96vw"
    @update:show="(v) => emit('update:show', v)"
  >
    <div class="gen-modal-grid">
      <!-- 左侧：剧本缺口导入 / 手动生成 -->
      <div class="gen-left-pane">
        <NTabs v-model:value="activeModeTab" type="line" animated>
          <NTabPane name="gap" tab="1. 剧本缺口导入">
            <NForm label-placement="top" size="small">
              <div class="two-col-mini">
                <NFormItem label="故事标题（可选）">
                  <NInput v-model:value="gapForm.title" placeholder="如：雨夜邮差" />
                </NFormItem>
                <NFormItem label="补齐生成方式">
                  <NSelect
                    v-model:value="gapForm.source"
                    :options="[
                      { label: 'template（快速确定性模板）', value: 'template' },
                      { label: 'build_script（AI 脚本 + 自动回退）', value: 'build_script' },
                    ]"
                  />
                </NFormItem>
              </div>
              <NFormItem label="剧本 / 故事正文（识别角色/场景/道具缺口）" required>
                <NInput
                  v-model:value="gapForm.script"
                  type="textarea"
                  :rows="4"
                  placeholder="场景：雨夜霓虹小巷&#10;角色：夜巡守卫、小橘猫&#10;夜巡守卫举起灯笼照向木箱..."
                />
              </NFormItem>
              <NSpace align="center" justify="space-between" style="margin-bottom: 10px">
                <NSpace align="center" :size="8">
                  <NCheckbox v-model:checked="gapForm.autoApprove">批量生成后自动审批入库</NCheckbox>
                </NSpace>
                <NButton type="primary" size="small" :loading="analyzingGap" @click="runGapAnalysis">
                  检测剧本资产缺口
                </NButton>
              </NSpace>
            </NForm>

            <template v-if="gapResult">
              <NSpace :size="6" style="margin-bottom: 8px">
                <NTag size="small" type="success" :bordered="false">
                  已有可复用 {{ gapResult.summary.reusableCount }}
                </NTag>
                <NTag size="small" :type="missingItems.length ? 'warning' : 'success'" :bordered="false">
                  缺失待补齐 {{ gapResult.summary.missingCount }}
                </NTag>
                <NButton
                  v-if="missingItems.length"
                  size="tiny"
                  type="primary"
                  secondary
                  :loading="gapBatchGenerating"
                  @click="generateGapBatch"
                >
                  批量补齐全部缺口 ({{ missingItems.length }})
                </NButton>
              </NSpace>

              <NAlert
                v-if="gapResult.hasGaps && gapResult.fallbackPreview?.fallbackUsed"
                type="warning"
                size="small"
                style="margin-bottom: 8px"
              >
                未补齐前规划将临时回退默认内置资产，建议先生成并审批入库。
              </NAlert>

              <div v-if="reusableItems.length" class="gap-section">
                <div class="gap-sec-title">已有可复用资产</div>
                <NSpace :size="6" wrap>
                  <NTag v-for="a in reusableItems" :key="`${a.kind}-${a.id}`" size="small" type="info" :bordered="false">
                    [{{ kindLabel(a.kind) }}] {{ a.name }}
                  </NTag>
                </NSpace>
              </div>

              <div class="gap-section">
                <div class="gap-sec-title">缺失待补齐（{{ missingItems.length }}）</div>
                <NEmpty v-if="!missingItems.length" size="small" description="所需资产均已覆盖，无缺口" />
                <div v-else class="gap-missing-list">
                  <div v-for="item in missingItems" :key="item.id" class="gap-missing-item">
                    <div class="gap-item-head">
                      <NSpace :size="6" align="center">
                        <NTag size="tiny" type="warning" :bordered="false">{{ kindLabel(item.kind) }}</NTag>
                        <strong>{{ item.name }}</strong>
                        <code class="mono-sm">{{ item.id }}</code>
                      </NSpace>
                      <NButton
                        size="tiny"
                        type="primary"
                        :loading="Boolean(gapGeneratingIds[item.id])"
                        @click="generateGapSingle(item)"
                      >
                        {{ gapGeneratedMap[item.id] ? '重新生成' : '生成' }}
                      </NButton>
                    </div>
                    <div v-if="item.suggestion?.appearance" class="gap-item-sub">
                      {{ item.suggestion.appearance }}
                    </div>
                    <div class="gap-item-meta">
                      <span v-if="item.suggestion?.canvas">
                        尺寸 {{ item.suggestion.canvas.width }}×{{ item.suggestion.canvas.height }}
                      </span>
                      <span v-if="item.suggestion?.palette">配色：{{ item.suggestion.palette }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </template>
            <NEmpty v-else size="small" description="粘贴剧本点击检测后，可直接单个或批量补齐缺失像素资产" style="margin-top: 20px" />
          </NTabPane>

          <NTabPane name="manual" tab="2. 手动生成">
            <NForm label-placement="top" size="small">
              <div class="two-col-mini">
                <NFormItem label="资产类型 (kind)" required>
                  <NSelect v-model:value="manualForm.kind" :options="kindOptions" />
                </NFormItem>
                <NFormItem label="生成模式 (source)" required>
                  <NSelect v-model:value="manualForm.source" :options="sourceOptions" />
                </NFormItem>
              </div>
              <div class="two-col-mini">
                <NFormItem label="显示名称 (name)" required>
                  <NInput v-model:value="manualForm.name" placeholder="如：夜巡守卫 / 雨夜小巷" />
                </NFormItem>
                <NFormItem label="Slug（全小写，可选）">
                  <NInput v-model:value="manualForm.slug" placeholder="留空自动生成确定性 slug" />
                </NFormItem>
              </div>
              <div class="two-col-mini">
                <NFormItem label="调色板预设 (palette)">
                  <NSelect v-model:value="manualForm.palettePreset" :options="paletteOptions" clearable />
                </NFormItem>
                <NFormItem label="外观 / 提示词 (prompt)">
                  <NInput v-model:value="manualForm.prompt" placeholder="描述造型、配色与动作特征" />
                </NFormItem>
              </div>

              <!-- template 参数 -->
              <template v-if="manualForm.source === 'template'">
                <div v-if="manualForm.kind === 'character'" class="three-col-mini">
                  <NFormItem label="待机帧数 (frames)">
                    <NInputNumber v-model:value="manualForm.charFrames" :min="1" :max="12" style="width: 100%" />
                  </NFormItem>
                </div>
                <div v-else-if="manualForm.kind === 'scene'" class="four-col-mini">
                  <NFormItem label="场景主题">
                    <NSelect v-model:value="manualForm.sceneTheme" :options="sceneThemeOptions" />
                  </NFormItem>
                  <NFormItem label="宽 (48..320)">
                    <NInputNumber v-model:value="manualForm.sceneWidth" :min="48" :max="320" style="width: 100%" />
                  </NFormItem>
                  <NFormItem label="高 (32..240)">
                    <NInputNumber v-model:value="manualForm.sceneHeight" :min="32" :max="240" style="width: 100%" />
                  </NFormItem>
                  <NFormItem label="树木数量">
                    <NInputNumber v-model:value="manualForm.sceneTrees" :min="0" :max="6" style="width: 100%" />
                  </NFormItem>
                </div>
                <div v-else class="two-col-mini">
                  <NFormItem label="道具模板类型">
                    <NSelect v-model:value="manualForm.propType" :options="propTypeOptions" />
                  </NFormItem>
                </div>
              </template>

              <!-- build_script 参数 -->
              <template v-else-if="manualForm.source === 'build_script'">
                <NFormItem label="pixelstudio Python 脚本（留空则由 asset_generator 模型自动编写并质检重试）">
                  <NInput
                    v-model:value="manualForm.buildScript"
                    type="textarea"
                    :rows="5"
                    style="font-family: monospace; font-size: 12px"
                    placeholder="from pixelstudio import Sprite, PALETTES&#10;# 留空将调用已绑定 asset_generator 自动生成"
                  />
                </NFormItem>
                <NFormItem label="脚本失败时允许回退模板 (fallbackToTemplate)">
                  <NSwitch v-model:value="manualForm.fallbackToTemplate" />
                </NFormItem>
              </template>

              <!-- source_image 参数 -->
              <template v-else>
                <NFormItem label="上传参考图片 (PNG / GIF ≤ 8 MiB)">
                  <input type="file" accept="image/png,image/gif" @change="onSourceImageChange" />
                </NFormItem>
                <NFormItem label="或填写 asset-service 已有图片路径 (sourceImagePath)">
                  <NInput v-model:value="manualForm.sourceImagePath" placeholder="如：uploads/xxx.png" />
                </NFormItem>
                <NSpace :size="12" align="center" style="margin-bottom: 8px">
                  <NCheckbox v-model:checked="manualForm.cleanHardenAlpha">二值硬透明通道</NCheckbox>
                  <NCheckbox v-model:checked="manualForm.cleanStripChecker">去除伪透明棋盘格</NCheckbox>
                  <NInputNumber v-model:value="manualForm.cleanMaxColors" :min="2" :max="256" size="tiny" style="width: 110px">
                    <template #prefix>色数</template>
                  </NInputNumber>
                </NSpace>
              </template>

              <NSpace align="center" justify="space-between">
                <NSpace align="center" :size="8">
                  <NCheckbox v-model:checked="manualForm.autoRetry">质检失败自动重试</NCheckbox>
                  <NText depth="3" style="font-size: 12px">最多 {{ manualForm.maxRetries }} 次</NText>
                </NSpace>
                <NButton type="primary" :loading="manualSubmitting" @click="submitManualGenerate">
                  开始生成并质检
                </NButton>
              </NSpace>
            </NForm>
          </NTabPane>
        </NTabs>
      </div>

      <!-- 右侧：生成记录列表 + 预览 + 质检/重试日志 + 审批/导出 -->
      <div class="gen-right-pane">
        <div class="gen-right-head">
          <NText strong style="font-size: 13px">已生成资产记录（{{ generatedRecords.length }}）</NText>
          <NButton size="tiny" secondary :loading="loadingRecords" @click="loadGeneratedRecords()">
            刷新记录
          </NButton>
        </div>

        <NSpin :show="loadingRecords">
          <div v-if="generatedRecords.length" class="gen-records-list">
            <button
              v-for="rec in generatedRecords"
              :key="recordIdOf(rec)"
              type="button"
              class="gen-rec-row"
              :class="{ active: selectedRecord && recordIdOf(selectedRecord) === recordIdOf(rec) }"
              @click="selectRecord(rec)"
            >
              <div class="gen-rec-title">
                <NTag size="tiny" :bordered="false" type="info">{{ kindLabel(rec.kind) }}</NTag>
                <span class="gen-rec-name">{{ rec.name }}</span>
                <code class="mono-sm">{{ rec.slug }}</code>
              </div>
              <NSpace :size="4">
                <NTag size="tiny" :bordered="false">{{ rec.source }}</NTag>
                <NTag size="tiny" :bordered="false" :type="rec.status === 'failed' ? 'error' : 'success'">
                  {{ rec.status }}
                </NTag>
                <NTag v-if="isRecordApproved(rec)" size="tiny" type="success" :bordered="false">已入库</NTag>
                <NTag v-if="recordDelivery(rec)" size="tiny" type="info" :bordered="false">已导出</NTag>
              </NSpace>
            </button>
          </div>
          <NEmpty v-else size="small" description="暂无生成记录" style="margin: 24px 0" />

          <NCard v-if="selectedRecord" size="small" style="margin-top: 10px">
            <template #header>
              <NSpace align="center" :size="6">
                <span>{{ selectedRecord.name }}</span>
                <code class="mono-sm">{{ selectedRecord.kind }}/{{ selectedRecord.slug }}</code>
                <NTag size="tiny" :bordered="false">{{ recordCanvasText(selectedRecord) }}</NTag>
              </NSpace>
            </template>
            <template #header-extra>
              <NTag
                size="tiny"
                :bordered="false"
                :type="validationSummary(selectedRecord).passed ? 'success' : 'error'"
              >
                {{
                  validationSummary(selectedRecord).passed
                    ? `质检通过 (${validationSummary(selectedRecord).warnings} 警告)`
                    : `质检失败 (${validationSummary(selectedRecord).errors} 错误)`
                }}
              </NTag>
            </template>

            <!-- 像素图预览 -->
            <div v-if="selectedRecord.status !== 'failed'" class="preview-stage">
              <img
                :src="getGeneratedAssetPreviewUrl(recordIdOf(selectedRecord), previewVariant)"
                :alt="selectedRecord.name"
                class="pixel-preview-img"
              />
              <NSpace :size="6" justify="center" style="margin-top: 6px">
                <NButton
                  size="tiny"
                  :type="previewVariant === 'scaled' ? 'primary' : 'default'"
                  secondary
                  :disabled="!hasVariant(selectedRecord, 'scaled')"
                  @click="previewVariant = 'scaled'"
                >
                  放大预览 (scaled)
                </NButton>
                <NButton
                  size="tiny"
                  :type="previewVariant === 'primary' ? 'primary' : 'default'"
                  secondary
                  :disabled="!hasVariant(selectedRecord, 'primary')"
                  @click="previewVariant = 'primary'"
                >
                  1x 原图 (primary)
                </NButton>
                <NButton
                  v-if="hasVariant(selectedRecord, 'sheet')"
                  size="tiny"
                  :type="previewVariant === 'sheet' ? 'primary' : 'default'"
                  secondary
                  @click="previewVariant = 'sheet'"
                >
                  精灵表 (sheet)
                </NButton>
                <NButton
                  v-if="hasVariant(selectedRecord, 'gif')"
                  size="tiny"
                  :type="previewVariant === 'gif' ? 'primary' : 'default'"
                  secondary
                  @click="previewVariant = 'gif'"
                >
                  动图 (gif)
                </NButton>
              </NSpace>
            </div>

            <!-- 入库 & 交付信息 -->
            <div class="action-status-box">
              <NSpace :size="8" wrap align="center">
                <NButton
                  size="small"
                  type="success"
                  :disabled="selectedRecord.status === 'failed'"
                  :loading="Boolean(approvingMap[recordIdOf(selectedRecord)])"
                  @click="handleApproveRecord(selectedRecord)"
                >
                  {{ isRecordApproved(selectedRecord) ? '重新审批覆盖入库' : '审批入库' }}
                </NButton>
                <NButton
                  size="small"
                  type="info"
                  secondary
                  :disabled="selectedRecord.status === 'failed'"
                  :loading="Boolean(exportingMap[recordIdOf(selectedRecord)])"
                  @click="handleExportRecord(selectedRecord)"
                >
                  导出 Godot 交付包
                </NButton>
              </NSpace>

              <div v-if="recordCustomRef(selectedRecord)" class="delivery-meta">
                已入库自定义资产：<code>{{ recordCustomRef(selectedRecord) }}</code>
              </div>
              <div v-if="recordDelivery(selectedRecord)" class="delivery-meta">
                <div>
                  交付包 ID：<code>{{ recordDelivery(selectedRecord)?.bundleId }}</code>
                  <NTag
                    v-if="recordDelivery(selectedRecord)?.verifyOk !== null"
                    size="tiny"
                    :type="recordDelivery(selectedRecord)?.verifyOk ? 'success' : 'warning'"
                    :bordered="false"
                    style="margin-left: 6px"
                  >
                    {{ recordDelivery(selectedRecord)?.verifyOk ? 'delivery/verify 通过' : 'verify 待核验' }}
                  </NTag>
                </div>
                <div v-if="recordDelivery(selectedRecord)?.manifestPath">
                  Manifest：<code>{{ recordDelivery(selectedRecord)?.manifestPath }}</code>
                </div>
              </div>
            </div>

            <!-- 质检明细与重试日志 -->
            <NCollapse style="margin-top: 8px">
              <NCollapseItem
                :title="`质检结果与重试日志（${selectedRecord.attempts?.length ?? 0} 次尝试）`"
                name="logs"
              >
                <div v-if="selectedRecord.attempts?.length" class="attempt-list">
                  <div v-for="att in selectedRecord.attempts" :key="att.attempt" class="attempt-row">
                    <NSpace :size="6" align="center">
                      <NTag size="tiny" :type="attemptStatusType(att)" :bordered="false">
                        #{{ att.attempt }} · {{ att.status }}
                      </NTag>
                      <span class="mono-sm">{{ att.source }}</span>
                      <span v-if="att.jobId" class="muted mono-sm">
                        job {{ String(att.jobId).slice(0, 8) }}
                      </span>
                    </NSpace>
                    <div v-if="attemptErrorText(att)" style="color: var(--danger); font-size: 11.5px; margin-top: 2px">
                      {{ attemptErrorText(att) }}
                    </div>
                  </div>
                </div>
                <div v-if="validationSummary(selectedRecord).checks.length" style="margin-top: 8px">
                  <div class="gap-sec-title">质检检查项</div>
                  <div
                    v-for="(chk, idx) in validationSummary(selectedRecord).checks"
                    :key="idx"
                    class="check-row"
                  >
                    <NTag size="tiny" :type="chk.passed !== false ? 'success' : 'error'" :bordered="false">
                      {{ chk.id ?? chk.name ?? `check_${idx}` }}
                    </NTag>
                    <span class="muted">{{ chk.message ?? chk.detail ?? (chk.passed !== false ? '通过' : '失败') }}</span>
                  </div>
                </div>
              </NCollapseItem>
            </NCollapse>
          </NCard>
        </NSpin>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.gen-modal-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

@media (max-width: 960px) {
  .gen-modal-grid {
    grid-template-columns: 1fr;
  }
}

.two-col-mini {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.three-col-mini {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}

.four-col-mini {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.gap-section {
  margin-top: 10px;
}

.gap-sec-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
  margin-bottom: 6px;
}

.gap-missing-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 290px;
  overflow-y: auto;
}

.gap-missing-item {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--line-soft);
  background: var(--raised);
}

.gap-item-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.gap-item-sub {
  font-size: 12px;
  color: var(--text-2);
  margin-top: 4px;
}

.gap-item-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 11px;
  color: var(--text-3);
  margin-top: 3px;
}

.gen-right-pane {
  border-left: 1px solid var(--line-soft);
  padding-left: 14px;
  min-width: 0;
}

@media (max-width: 960px) {
  .gen-right-pane {
    border-left: none;
    border-top: 1px solid var(--line-soft);
    padding-left: 0;
    padding-top: 14px;
  }
}

.gen-right-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.gen-records-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 185px;
  overflow-y: auto;
}

.gen-rec-row {
  width: 100%;
  text-align: left;
  padding: 7px 9px;
  border-radius: 6px;
  border: 1px solid var(--line-soft);
  background: var(--raised);
  color: var(--text);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.gen-rec-row.active {
  border-color: var(--accent);
  background: rgba(226, 169, 78, 0.1);
}

.gen-rec-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.gen-rec-name {
  font-weight: 600;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mono-sm {
  font-family: monospace;
  font-size: 11px;
}

.preview-stage {
  background: #0a0c0e;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 10px;
  text-align: center;
}

.pixel-preview-img {
  max-width: 100%;
  max-height: 180px;
  object-fit: contain;
  image-rendering: pixelated;
  background: repeating-conic-gradient(#1a1d24 0% 25%, #12151a 0% 50%) 50% / 16px 16px;
  border-radius: 4px;
}

.action-status-box {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.delivery-meta {
  font-size: 12px;
  color: var(--text-2);
  word-break: break-all;
}

.attempt-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.attempt-row,
.check-row {
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
</style>
