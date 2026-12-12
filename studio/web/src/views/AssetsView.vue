<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCheckbox,
  NCollapse,
  NCollapseItem,
  NDescriptions,
  NDescriptionsItem,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NPopconfirm,
  NSelect,
  NSpace,
  NSpin,
  NSwitch,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  draftCustomAssetDescriptor,
  fetchEngineCapabilities,
  registerCustomAsset,
  validateCustomAssetDescriptor,
  type AssetDescriptorValidation,
  type CustomDescriptorDraftResponse,
  type EngineCapabilitiesPayload,
  type ResourceItem,
} from '../api/client';
import { useAssetsStore } from '../stores/assets';

const message = useMessage();
const assetsStore = useAssetsStore();

const keyword = ref('');
const kindFilter = ref<string>('all');
const onlyExecutable = ref(false);
const showArchived = ref(false);

const kindOptions = [
  { label: '全部类型', value: 'all' },
  { label: '角色', value: 'character' },
  { label: '场景', value: 'scene' },
  { label: '道具', value: 'prop' },
  { label: '特效（不可执行）', value: 'effect' },
  { label: '表情（不可执行）', value: 'expression' },
  { label: '动作', value: 'action' },
  { label: '参考文件', value: 'reference' },
  { label: '其他', value: 'other' },
];

const KNOWN_KINDS = ['character', 'scene', 'prop', 'effect', 'expression', 'action', '参考文件', 'reference'];

function isArchivedItem(item: ResourceItem): boolean {
  return Boolean(item.archived) || item.availability?.state === 'archived';
}

function isProductionItem(item: ResourceItem): boolean {
  return Boolean(item.availability?.canUseInProduction) && !isArchivedItem(item);
}

function cardStatusTag(item: ResourceItem): {
  label: string;
  type: 'success' | 'warning' | 'error' | 'default';
} {
  if (isArchivedItem(item)) return { label: '已归档', type: 'default' };
  if (isProductionItem(item)) return { label: '可执行生产', type: 'success' };
  if (item.availability?.state === 'non_executable') return { label: '不可执行', type: 'error' };
  return { label: '仅参考', type: 'warning' };
}

function thumbnailUrl(item: ResourceItem): string | null {
  const src = item.thumbnail ?? item.preview?.thumbnail ?? null;
  if (src) return src;
  if (item.suffix && /^\.(png|jpe?g|gif|webp)$/i.test(item.suffix)) {
    return `/api/resources/${encodeURIComponent(item.id)}`;
  }
  return null;
}

function mediaType(item: ResourceItem): 'image' | 'audio' | 'video' | 'none' {
  if (thumbnailUrl(item)) return 'image';
  if (item.suffix && /^\.(wav|mp3)$/i.test(item.suffix)) return 'audio';
  if (item.suffix === '.mp4') return 'video';
  return 'none';
}

const failedThumbIds = ref<Set<string>>(new Set());
function markThumbError(id: string) {
  const next = new Set(failedThumbIds.value);
  next.add(id);
  failedThumbIds.value = next;
}

const filteredItems = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return assetsStore.items.filter((item) => {
    const archived = isArchivedItem(item);
    if (!showArchived.value && archived) return false;
    if (onlyExecutable.value && !isProductionItem(item)) return false;

    if (kindFilter.value !== 'all') {
      if (kindFilter.value === 'reference') {
        if (!['参考文件', 'reference'].includes(item.kind ?? '') && item.category !== 'reference') {
          return false;
        }
      } else if (kindFilter.value === 'other') {
        if (KNOWN_KINDS.includes(item.kind ?? '')) return false;
      } else if (item.kind !== kindFilter.value) {
        return false;
      }
    }

    if (!kw) return true;
    return `${item.name ?? ''} ${item.id ?? ''} ${item.kind ?? ''} ${item.kindLabel ?? ''} ${item.notes ?? ''}`
      .toLowerCase()
      .includes(kw);
  });
});

/* ==================== Slide-over NDrawer ==================== */
const drawerOpen = ref(false);
const savingMeta = ref(false);
const registering = ref(false);

const editForm = reactive({
  id: '',
  name: '',
  category: '',
  notes: '',
  archived: false,
  voiceAllowed: false,
});

function openDetail(item: ResourceItem) {
  editForm.id = item.id;
  editForm.name = item.name ?? '';
  editForm.category = item.category ?? item.kind ?? '';
  editForm.notes = item.notes ?? '';
  editForm.archived = Boolean(item.archived);
  editForm.voiceAllowed = Boolean(item.voiceAllowed);
  drawerOpen.value = true;
  void assetsStore.loadDetail(item).then(() => {
    const d = assetsStore.selectedDetail;
    if (d && d.id === editForm.id) {
      editForm.name = d.name ?? editForm.name;
      editForm.category = d.category ?? d.kind ?? editForm.category;
      editForm.notes = d.notes ?? editForm.notes;
      editForm.archived = Boolean(d.archived);
      editForm.voiceAllowed = Boolean(d.voiceAllowed);
    }
  });
}

const activeItem = computed(() => assetsStore.selectedDetail);
function canHardDeleteItem(item: ResourceItem | null): boolean {
  if (!item) return false;
  return !item.ref || Boolean(item.uploaded) || Boolean(item.customAsset);
}
const canDeleteActive = computed(() => canHardDeleteItem(activeItem.value));

async function submitEditMeta() {
  if (!editForm.id || !editForm.name.trim()) {
    message.warning('资产名称不能为空');
    return;
  }
  savingMeta.value = true;
  try {
    await assetsStore.saveMeta(editForm.id, {
      name: editForm.name.trim(),
      category: editForm.category.trim() || undefined,
      notes: editForm.notes,
      archived: editForm.archived,
      voiceAllowed: editForm.voiceAllowed,
    });
    message.success('资产信息已保存（刷新不会丢失）');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingMeta.value = false;
  }
}

async function handleRegisterReview() {
  if (!activeItem.value) return;
  registering.value = true;
  try {
    await assetsStore.markForReview(activeItem.value.id, {
      reviewStatus: 'pending_review',
      name: editForm.name.trim() || undefined,
      category: editForm.category.trim() || undefined,
      notes: editForm.notes,
    });
    message.success('已登记为待审核参考资产');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    registering.value = false;
  }
}

async function handleDeleteActive() {
  if (!activeItem.value) return;
  const isHard = canHardDeleteItem(activeItem.value);
  try {
    await assetsStore.remove(activeItem.value.id, { soft: !isHard });
    if (isHard) {
      drawerOpen.value = false;
      message.success('资产已永久删除');
    } else {
      editForm.archived = true;
      message.success('已移出活跃资产库（可在「显示已归档」中恢复）');
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleCardRemove(item: ResourceItem) {
  const isHard = canHardDeleteItem(item);
  try {
    await assetsStore.remove(item.id, { soft: !isHard });
    message.success(isHard ? `已删除「${item.name}」` : `已将「${item.name}」移出活跃资产库`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleCardRestore(item: ResourceItem) {
  try {
    await assetsStore.restore(item.id);
    if (editForm.id === item.id) editForm.archived = false;
    message.success(`已恢复「${item.name}」到活跃库`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

/* ==================== Multi-File Upload Modal ==================== */
const uploadModalOpen = ref(false);
const uploading = ref(false);
const selectedFiles = ref<File[]>([]);
const uploadFileInput = ref<HTMLInputElement | null>(null);
const uploadProgress = ref('');

const uploadForm = reactive({
  name: '',
  kind: '参考文件',
  category: 'reference',
  notes: '',
  voiceAllowed: false,
  registerForReview: false,
});

const uploadKindOptions = [
  { label: '参考文件', value: '参考文件' },
  { label: '参考图', value: '参考图' },
  { label: '音频样本', value: '音频样本' },
  { label: '参考视频', value: '参考视频' },
];

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  selectedFiles.value = files;
  if (files.length === 1 && !uploadForm.name.trim()) {
    uploadForm.name = files[0].name.replace(/\.[^.]+$/, '');
  } else if (files.length > 1) {
    uploadForm.name = '';
  }
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result ?? '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error ?? new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

async function submitUpload() {
  const files = selectedFiles.value;
  if (!files.length) {
    message.warning('请先选择至少一个文件');
    return;
  }
  const oversized = files.filter((f) => f.size > 8 * 1024 * 1024);
  if (oversized.length) {
    message.error(`以下文件超过 8 MiB 上限：${oversized.map((f) => f.name).join('、')}`);
    return;
  }
  uploading.value = true;
  uploadProgress.value = '';
  let succeeded = 0;
  const failed: string[] = [];
  try {
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      uploadProgress.value = `正在上传 ${i + 1} / ${files.length}：${file.name}`;
      try {
        const base64 = await readAsBase64(file);
        await assetsStore.upload({
          filename: file.name,
          base64,
          name: files.length === 1 && uploadForm.name.trim() ? uploadForm.name.trim() : file.name,
          kind: uploadForm.kind,
          category: uploadForm.category.trim() || undefined,
          notes: uploadForm.notes.trim(),
          voiceAllowed: /\.wav$/i.test(file.name) ? uploadForm.voiceAllowed : false,
          registerForReview: uploadForm.registerForReview,
        });
        succeeded += 1;
      } catch (err: unknown) {
        failed.push(`${file.name}(${err instanceof Error ? err.message : String(err)})`);
      }
    }
    if (!failed.length) {
      uploadModalOpen.value = false;
      selectedFiles.value = [];
      if (uploadFileInput.value) uploadFileInput.value.value = '';
      uploadForm.name = '';
      uploadForm.notes = '';
      uploadForm.voiceAllowed = false;
      uploadForm.registerForReview = false;
      message.success(`成功上传 ${succeeded} 个参考资产`);
    } else {
      message.warning(`上传完成：成功 ${succeeded} 个，失败 ${failed.length} 个（${failed[0]}）`);
    }
  } finally {
    uploading.value = false;
    uploadProgress.value = '';
  }
}

/* ==================== Batch Selection & Actions ==================== */
const selectedAssetIds = ref<string[]>([]);
const batchAssetWorking = ref(false);

const selectedAssetItems = computed(() =>
  assetsStore.items.filter((item) => selectedAssetIds.value.includes(item.id)),
);
const selectedArchivedCount = computed(
  () => selectedAssetItems.value.filter((item) => isArchivedItem(item)).length,
);
const allFilteredAssetsSelected = computed(
  () =>
    filteredItems.value.length > 0 &&
    filteredItems.value.every((item) => selectedAssetIds.value.includes(item.id)),
);

function toggleAssetSelected(id: string, checked: boolean) {
  if (checked) {
    if (!selectedAssetIds.value.includes(id)) {
      selectedAssetIds.value = [...selectedAssetIds.value, id];
    }
  } else {
    selectedAssetIds.value = selectedAssetIds.value.filter((x) => x !== id);
  }
}

function toggleSelectAllAssets() {
  if (allFilteredAssetsSelected.value) {
    const visible = new Set(filteredItems.value.map((x) => x.id));
    selectedAssetIds.value = selectedAssetIds.value.filter((id) => !visible.has(id));
  } else {
    const merged = new Set([...selectedAssetIds.value, ...filteredItems.value.map((x) => x.id)]);
    selectedAssetIds.value = Array.from(merged);
  }
}

async function handleBatchRemoveAssets() {
  if (!selectedAssetItems.value.length) return;
  batchAssetWorking.value = true;
  try {
    const targets = selectedAssetItems.value.map((item) => ({
      id: item.id,
      soft: !canHardDeleteItem(item),
    }));
    const res = await assetsStore.batchRemove(targets);
    selectedAssetIds.value = [];
    message.success(
      `批量处理完成：物理删除 ${res.hardDeleted} 项，软移出 ${res.softArchived} 项` +
        (res.failed.length ? `，失败 ${res.failed.length} 项` : ''),
    );
  } finally {
    batchAssetWorking.value = false;
  }
}

async function handleBatchRestoreAssets() {
  const archivedIds = selectedAssetItems.value.filter((item) => isArchivedItem(item)).map((item) => item.id);
  if (!archivedIds.length) return;
  batchAssetWorking.value = true;
  try {
    const res = await assetsStore.batchRestore(archivedIds);
    selectedAssetIds.value = [];
    message.success(
      `已恢复 ${res.restored} 项资产到活跃库` +
        (res.failed.length ? `，失败 ${res.failed.length} 项` : ''),
    );
  } finally {
    batchAssetWorking.value = false;
  }
}

function shortHash(val?: string) {
  return val ? val.slice(0, 16) : '未登记';
}

/* ==================== Engine Capabilities (P3-1) ==================== */
const engineCapabilities = ref<EngineCapabilitiesPayload | null>(null);
const capabilitiesLoading = ref(false);

async function loadCapabilities() {
  capabilitiesLoading.value = true;
  try {
    engineCapabilities.value = await fetchEngineCapabilities();
  } catch {
    engineCapabilities.value = null;
  } finally {
    capabilitiesLoading.value = false;
  }
}

/* ==================== Custom Production Asset Descriptor Modal (P3-1) ==================== */
const customModalOpen = ref(false);
const draftingCustom = ref(false);
const validatingCustom = ref(false);
const registeringCustom = ref(false);
const customSpriteFile = ref<File | null>(null);
const customDraftMeta = ref<Pick<CustomDescriptorDraftResponse, 'source' | 'modelEvaluated' | 'modelInfo' | 'modelStatus'> | null>(null);
const customValidation = ref<AssetDescriptorValidation | null>(null);

const customKindOptions = [
  { label: '角色 (character)', value: 'character' },
  { label: '场景 (scene)', value: 'scene' },
  { label: '道具 (prop)', value: 'prop' },
];

const customForm = reactive<{
  kind: 'character' | 'scene' | 'prop';
  displayName: string;
  slug: string;
  prompt: string;
  canvasWidth: number;
  canvasHeight: number;
  anchor: string;
  facingDefault: 'left' | 'right';
  groundY: number;
  walkLeft: number;
  walkRight: number;
  primaryActionId: string;
  primaryActionFrames: number;
  descriptorJson: string;
  approved: boolean;
  allowNoSprite: boolean;
}>({
  kind: 'character',
  displayName: '',
  slug: '',
  prompt: '',
  canvasWidth: 32,
  canvasHeight: 32,
  anchor: 'foot_anchor',
  facingDefault: 'right',
  groundY: 139,
  walkLeft: 16,
  walkRight: 304,
  primaryActionId: 'idle',
  primaryActionFrames: 16,
  descriptorJson: '',
  approved: false,
  allowNoSprite: false,
});

function buildDescriptorFromForm(): Record<string, unknown> {
  const safeKind = customForm.kind;
  const slugBase = customForm.slug.trim()
    || customForm.displayName.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
    || `custom_${safeKind}`;
  const cleanSlug = /^[a-z0-9][a-z0-9_-]*$/.test(slugBase) ? slugBase : `custom_${safeKind}`;
  const displayName = customForm.displayName.trim() || cleanSlug;
  const base: Record<string, unknown> = {
    schema: 'asset-descriptor/1',
    asset_id: `${safeKind}/${cleanSlug}`,
    version: 1,
    kind: safeKind,
    status: customForm.approved ? 'approved' : 'pending_review',
    display_name: displayName,
    tags: ['custom', safeKind],
    canvas: {
      width: customForm.canvasWidth,
      height: customForm.canvasHeight,
      pixels_per_unit: 1,
      scale: 1,
    },
    origin: {
      anchor: customForm.anchor.trim() || 'foot_anchor',
      local: safeKind === 'scene'
        ? [0, 0]
        : [Math.round(customForm.canvasWidth / 2), Math.max(0, customForm.canvasHeight - 1)],
    },
    bounds: safeKind === 'scene'
      ? { left: 0, top: 0, right: customForm.canvasWidth, bottom: customForm.canvasHeight }
      : {
          left: -Math.max(4, Math.round(customForm.canvasWidth / 4)),
          top: -Math.max(8, customForm.canvasHeight - 2),
          right: Math.max(4, Math.round(customForm.canvasWidth / 4)),
          bottom: 0,
        },
    facing: {
      default: customForm.facingDefault,
      supported: safeKind === 'scene' ? [customForm.facingDefault] : ['left', 'right'],
      mirror: safeKind !== 'scene',
    },
  };
  if (safeKind === 'character') {
    base.actions = [
      {
        id: customForm.primaryActionId.trim() || 'idle',
        display_name: '待机',
        frames: customForm.primaryActionFrames || 16,
        fps: 30,
        loop: true,
      },
    ];
  } else if (safeKind === 'scene') {
    base.scene = {
      ground_y: customForm.groundY,
      walk_bounds: { left: customForm.walkLeft, right: customForm.walkRight },
      obstacles: [],
    };
  } else {
    base.prop = {
      states: [{ id: 'idle' }, { id: 'active' }],
      interaction_points: [{ id: 'use', kind: 'press', world_offset: [0, -12], facing: 'left', state: 'active' }],
    };
  }
  return base;
}

function syncFormToJson() {
  customForm.descriptorJson = JSON.stringify(buildDescriptorFromForm(), null, 2);
}

function onCustomKindChange(val: 'character' | 'scene' | 'prop') {
  customForm.kind = val;
  if (val === 'scene') {
    customForm.canvasWidth = 320;
    customForm.canvasHeight = 180;
    customForm.anchor = 'top_left';
  } else if (val === 'prop') {
    customForm.canvasWidth = 24;
    customForm.canvasHeight = 24;
    customForm.anchor = 'base_center';
  } else {
    customForm.canvasWidth = 32;
    customForm.canvasHeight = 32;
    customForm.anchor = 'foot_anchor';
  }
  syncFormToJson();
}

function openCustomModal() {
  customValidation.value = null;
  customDraftMeta.value = null;
  customSpriteFile.value = null;
  if (!customForm.descriptorJson.trim()) {
    syncFormToJson();
  }
  customModalOpen.value = true;
}

function onCustomSpriteChange(event: Event) {
  const input = event.target as HTMLInputElement;
  customSpriteFile.value = input.files?.[0] ?? null;
}

async function handleGenerateDraft() {
  if (!customForm.displayName.trim()) {
    message.warning('请先填写资产显示名称再生成草稿');
    return;
  }
  draftingCustom.value = true;
  try {
    const res = await draftCustomAssetDescriptor({
      name: customForm.displayName.trim(),
      kind: customForm.kind,
      slug: customForm.slug.trim() || undefined,
      prompt: customForm.prompt.trim() || undefined,
    });
    customForm.descriptorJson = JSON.stringify(res.descriptor, null, 2);
    customValidation.value = res.validation;
    customDraftMeta.value = {
      source: res.source,
      modelEvaluated: res.modelEvaluated,
      modelInfo: res.modelInfo,
      modelStatus: res.modelStatus,
    };
    message.success(
      res.modelEvaluated
        ? `已由 asset_generator 模型（${res.modelInfo?.modelName ?? '已绑定'}）生成描述符草稿`
        : '已生成确定性 asset-descriptor/1 模板草稿',
    );
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    draftingCustom.value = false;
  }
}

async function handleValidateCustom() {
  let parsed: unknown;
  try {
    parsed = JSON.parse(customForm.descriptorJson);
  } catch {
    customValidation.value = { ok: false, errors: ['JSON 解析失败，请检查语法'], warnings: [], normalized: null };
    return;
  }
  validatingCustom.value = true;
  try {
    customValidation.value = await validateCustomAssetDescriptor(parsed);
    if (customValidation.value.ok) {
      message.success('asset-descriptor/1 校验通过');
    } else {
      message.warning(`校验未通过：${customValidation.value.errors.length} 项错误`);
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    validatingCustom.value = false;
  }
}

async function handleRegisterCustom() {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(customForm.descriptorJson) as Record<string, unknown>;
  } catch {
    message.error('描述符 JSON 语法无效');
    return;
  }
  if (customSpriteFile.value && customSpriteFile.value.size > 8 * 1024 * 1024) {
    message.error('精灵图大小不能超过 8 MiB');
    return;
  }
  registeringCustom.value = true;
  try {
    const spriteBase64 = customSpriteFile.value ? await readAsBase64(customSpriteFile.value) : null;
    const res = await registerCustomAsset({
      descriptor: parsed,
      spriteBase64,
      spriteFilename: customSpriteFile.value?.name,
      approved: customForm.approved,
      allowNoSprite: customForm.allowNoSprite,
    });
    customModalOpen.value = false;
    customSpriteFile.value = null;
    customValidation.value = null;
    await assetsStore.load();
    message.success(`已注册自定义资产 ${res.ref}`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    registeringCustom.value = false;
  }
}

onMounted(() => {
  void assetsStore.load();
  void loadCapabilities();
});
</script>

<template>
  <div class="page-shell">
    <div class="fixed-page-header">
      <NCard size="small">
        <div class="assets-header">
          <div>
            <h2 style="margin: 0; font-size: 18px">统一资产库</h2>
            <NText depth="3" style="font-size: 12px">
              区分「可执行生产」资产与「仅参考」上传素材；点击任意卡片在右侧抽屉查看/编辑、移出或删除。
            </NText>
          </div>
          <NSpace>
            <NButton @click="assetsStore.load()">刷新</NButton>
            <NButton secondary type="info" @click="openCustomModal">自建生产资产描述符</NButton>
            <NButton type="primary" @click="uploadModalOpen = true">上传参考素材</NButton>
          </NSpace>
        </div>

        <div class="assets-filters">
          <NInput
            v-model:value="keyword"
            clearable
            placeholder="搜索资产名称、类别或备注"
            style="max-width: 260px"
          />
          <NSelect v-model:value="kindFilter" :options="kindOptions" style="width: 170px" />
          <NSpace align="center" :size="6">
            <NSwitch v-model:value="onlyExecutable" size="small" />
            <NText depth="2" style="font-size: 12.5px">只看可执行生产</NText>
          </NSpace>
          <NSpace align="center" :size="6">
            <NSwitch v-model:value="showArchived" size="small" />
            <NText depth="2" style="font-size: 12.5px">显示已归档</NText>
          </NSpace>
          <NButton v-if="filteredItems.length" size="small" secondary @click="toggleSelectAllAssets">
            {{ allFilteredAssetsSelected ? '取消全选' : `全选当前 (${filteredItems.length})` }}
          </NButton>
          <div style="flex: 1" />
          <NText depth="3" style="font-size: 12px">
            共 {{ assetsStore.items.length }} 项，显示 {{ filteredItems.length }} 项
          </NText>
        </div>

        <div v-if="selectedAssetIds.length" class="batch-bar">
          <NText strong style="font-size: 12.5px">已选 {{ selectedAssetIds.length }} 项资产</NText>
          <NSpace :size="8">
            <NPopconfirm @positive-click="handleBatchRemoveAssets">
              <template #trigger>
                <NButton size="tiny" type="error" secondary :loading="batchAssetWorking">
                  批量删除 / 移出活跃库 ({{ selectedAssetIds.length }})
                </NButton>
              </template>
              将对自定义/上传资产执行永久删除，对内置索引资产执行软归档移出。确定继续？
            </NPopconfirm>
            <NButton
              v-if="selectedArchivedCount > 0"
              size="tiny"
              type="success"
              secondary
              :loading="batchAssetWorking"
              @click="handleBatchRestoreAssets"
            >
              批量恢复 ({{ selectedArchivedCount }})
            </NButton>
            <NButton size="tiny" quaternary @click="selectedAssetIds = []">清空选择</NButton>
          </NSpace>
        </div>
      </NCard>

      <NAlert v-if="assetsStore.error" type="error" :title="assetsStore.error" closable />
    </div>

    <div class="fixed-page-scroll">
      <NCard v-if="engineCapabilities" size="small" style="margin-bottom: 12px">
      <NCollapse>
        <NCollapseItem
          :title="`引擎能力边界（${engineCapabilities.schema ?? 'engine-capabilities'} v${engineCapabilities.contractVersion ?? '—'} · ${engineCapabilities.unsupported.length} 项不支持）`"
          name="engine-boundaries"
        >
          <NSpace vertical :size="10">
            <NAlert v-if="!engineCapabilities.available" type="warning" size="small">
              未读取到 engine-capabilities.json，无法确认引擎能力边界。
            </NAlert>
            <template v-else>
              <div>
                <NText depth="2" style="font-size: 12.5px; display: block; margin-bottom: 6px">
                  不支持能力（禁止写进剧本与资产动作）：
                </NText>
                <NSpace :size="6" wrap>
                  <NTag
                    v-for="item in engineCapabilities.unsupported"
                    :key="item"
                    size="small"
                    type="error"
                    :bordered="false"
                  >
                    {{ item }}
                  </NTag>
                </NSpace>
              </div>
              <div v-if="engineCapabilities.limited.length">
                <NText depth="2" style="font-size: 12.5px; display: block; margin-bottom: 6px">
                  受限能力（{{ engineCapabilities.limited.length }}）：
                </NText>
                <NSpace vertical :size="4">
                  <NText v-for="lim in engineCapabilities.limited" :key="lim.id" depth="3" style="font-size: 12px">
                    <code>{{ lim.id }}</code>：{{ (lim.limits ?? []).join('；') }}
                  </NText>
                </NSpace>
              </div>
              <NText depth="3" style="font-size: 12px">
                已验证能力 {{ engineCapabilities.verified.length }} 项 · 逻辑画布
                {{ engineCapabilities.canvas ? `${engineCapabilities.canvas.width}×${engineCapabilities.canvas.height} @ ${engineCapabilities.canvas.fps}fps` : '未声明' }}
              </NText>
            </template>
          </NSpace>
        </NCollapseItem>
      </NCollapse>
    </NCard>

    <NSpin :show="assetsStore.loading">
      <div v-if="filteredItems.length" class="asset-grid">
        <NCard
          v-for="item in filteredItems"
          :key="item.id"
          size="small"
          hoverable
          class="asset-card"
          @click="openDetail(item)"
        >
          <div class="thumb-box">
            <img
              v-if="mediaType(item) === 'image' && !failedThumbIds.has(item.id)"
              :src="thumbnailUrl(item)!"
              :alt="item.name"
              loading="lazy"
              class="thumb-img pixel-thumb"
              @error="markThumbError(item.id)"
            />
            <div v-else-if="mediaType(item) === 'audio'" class="thumb-fallback">
              音频素材（{{ item.suffix }}）
            </div>
            <div v-else-if="mediaType(item) === 'video'" class="thumb-fallback">
              视频素材（{{ item.suffix }}）
            </div>
            <div v-else class="thumb-fallback">暂无缩略图</div>
          </div>

          <div class="asset-card-body">
            <div class="asset-title-row">
              <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1" @click.stop>
                <NCheckbox
                  :checked="selectedAssetIds.includes(item.id)"
                  @update:checked="(val) => toggleAssetSelected(item.id, val)"
                />
                <strong class="asset-name">{{ item.name }}</strong>
              </div>
            </div>

            <NSpace :size="6" style="margin-top: 6px">
              <NTag size="tiny" :bordered="false">
                {{ item.kindLabel ?? item.kind ?? '未分类' }}
              </NTag>
              <NTag size="tiny" :type="cardStatusTag(item).type" :bordered="false">
                {{ cardStatusTag(item).label }}
              </NTag>
            </NSpace>

            <NText v-if="item.notes" depth="3" class="asset-note">
              {{ item.notes }}
            </NText>

            <div class="asset-card-actions" @click.stop>
              <NButton size="tiny" quaternary @click="openDetail(item)">详情</NButton>
              <NPopconfirm v-if="canHardDeleteItem(item)" @positive-click="handleCardRemove(item)">
                <template #trigger>
                  <NButton size="tiny" quaternary type="error">删除</NButton>
                </template>
                确定永久删除资产「{{ item.name }}」？
              </NPopconfirm>
              <NPopconfirm v-else-if="!isArchivedItem(item)" @positive-click="handleCardRemove(item)">
                <template #trigger>
                  <NButton size="tiny" quaternary type="warning">移出</NButton>
                </template>
                将内置资产「{{ item.name }}」移出活跃生产库？（可在「显示已归档」中恢复）
              </NPopconfirm>
              <NButton v-else size="tiny" quaternary type="success" @click="handleCardRestore(item)">
                恢复
              </NButton>
            </div>
          </div>
        </NCard>
      </div>

      <NCard v-else-if="!assetsStore.loading" size="large">
        <NEmpty description="没有匹配的资产">
          <template #extra>
            <NButton @click="() => { keyword = ''; kindFilter = 'all'; onlyExecutable = false; showArchived = true; }">
              重置筛选条件
            </NButton>
          </template>
        </NEmpty>
      </NCard>
    </NSpin>
    </div>

    <!-- 右侧详情与编辑抽屉 -->
    <NDrawer v-model:show="drawerOpen" :width="480" placement="right">
      <NDrawerContent :title="activeItem?.name ?? '资产详情'" closable>
        <NSpin :show="assetsStore.detailLoading">
          <NSpace v-if="activeItem" vertical :size="14">
            <NSpace :size="6">
              <NTag size="small" :bordered="false">
                {{ activeItem.kindLabel ?? activeItem.kind ?? '未分类' }}
              </NTag>
              <NTag size="small" :type="cardStatusTag(activeItem).type" :bordered="false">
                {{ cardStatusTag(activeItem).label }}
              </NTag>
              <NTag v-if="activeItem.reviewStatus" size="small" type="info" :bordered="false">
                {{ activeItem.reviewStatus }}
              </NTag>
            </NSpace>

            <div class="drawer-media">
              <img
                v-if="mediaType(activeItem) === 'image' && !failedThumbIds.has(activeItem.id)"
                :src="thumbnailUrl(activeItem)!"
                :alt="activeItem.name"
                class="thumb-img pixel-thumb"
                @error="markThumbError(activeItem.id)"
              />
              <audio
                v-else-if="mediaType(activeItem) === 'audio'"
                :src="`/api/resources/${encodeURIComponent(activeItem.id)}`"
                controls
                style="width: 100%"
              />
              <video
                v-else-if="mediaType(activeItem) === 'video'"
                :src="`/api/resources/${encodeURIComponent(activeItem.id)}`"
                controls
                style="width: 100%; border-radius: 6px"
              />
              <div v-else class="thumb-fallback">无预览画面</div>
            </div>

            <NAlert
              v-if="activeItem.availability?.state === 'non_executable'"
              type="error"
              size="small"
              title="不可执行（引擎未支持）"
            >
              该资产仅可用于浏览或参考，禁止直接绑定进导演生产方案。
            </NAlert>
            <NAlert
              v-else-if="activeItem.availability?.reasons?.length"
              type="warning"
              size="small"
            >
              {{ activeItem.availability.reasons.join('；') }}
            </NAlert>

            <NCard size="small" title="编辑与状态管理">
              <NForm label-placement="top" @submit.prevent="submitEditMeta">
                <NFormItem label="显示名称" required>
                  <NInput v-model:value="editForm.name" maxlength="150" />
                </NFormItem>
                <NFormItem label="分类 / 用途">
                  <NInput v-model:value="editForm.category" placeholder="如 reference / character / scene" />
                </NFormItem>
                <NFormItem label="标签与备注">
                  <NInput v-model:value="editForm.notes" type="textarea" :rows="2" maxlength="1000" />
                </NFormItem>
                <NSpace :size="16" style="margin-bottom: 12px">
                  <NSpace align="center" :size="6">
                    <NSwitch v-model:value="editForm.archived" size="small" />
                    <NText depth="2" style="font-size: 12.5px">归档（移出生产选择）</NText>
                  </NSpace>
                  <NSpace v-if="activeItem.suffix === '.wav'" align="center" :size="6">
                    <NSwitch v-model:value="editForm.voiceAllowed" size="small" />
                    <NText depth="2" style="font-size: 12.5px">授权用于 CosyVoice 音色克隆</NText>
                  </NSpace>
                </NSpace>

                <NSpace justify="space-between" align="center">
                  <NSpace>
                    <NButton type="primary" :loading="savingMeta" attr-type="submit">保存</NButton>
                    <NButton
                      v-if="canDeleteActive"
                      secondary
                      type="info"
                      :loading="registering"
                      @click="handleRegisterReview"
                    >
                      登记待审参考
                    </NButton>
                  </NSpace>

                  <NPopconfirm v-if="canDeleteActive" @positive-click="handleDeleteActive">
                    <template #trigger>
                      <NButton type="error" quaternary>物理删除</NButton>
                    </template>
                    确定从磁盘和数据库删除此资产？
                  </NPopconfirm>
                  <NPopconfirm v-else-if="!isArchivedItem(activeItem)" @positive-click="handleDeleteActive">
                    <template #trigger>
                      <NButton type="warning" quaternary>移出活跃库</NButton>
                    </template>
                    内置引擎索引资产将归档移出活跃选择，随时可恢复。
                  </NPopconfirm>
                  <NButton v-else type="success" quaternary @click="handleCardRestore(activeItem)">
                    恢复到活跃库
                  </NButton>
                </NSpace>
              </NForm>
            </NCard>

            <NCard v-if="activeItem.actions?.length || activeItem.states?.length" size="small" title="引擎动作与状态能力">
              <NSpace vertical :size="8">
                <div v-if="activeItem.actions?.length">
                  <NText depth="3" style="font-size: 12px">动作（{{ activeItem.actions.length }}）</NText>
                  <NSpace :size="6" style="margin-top: 6px">
                    <NTag v-for="act in activeItem.actions" :key="act.id" size="small" type="info" :bordered="false">
                      {{ act.name ?? act.id }} · {{ act.frames ?? '—' }}帧{{ act.loop ? ' · 循环' : '' }}
                    </NTag>
                  </NSpace>
                </div>
                <div v-if="activeItem.states?.length">
                  <NText depth="3" style="font-size: 12px">道具状态</NText>
                  <NSpace :size="6" style="margin-top: 6px">
                    <NTag v-for="st in activeItem.states" :key="st" size="small" :bordered="false">
                      {{ st }}
                    </NTag>
                  </NSpace>
                </div>
              </NSpace>
            </NCard>

            <NCollapse>
              <NCollapseItem title="高级工程信息（仅诊断参考）" name="engineering">
                <NDescriptions :column="1" size="small" label-placement="left" bordered>
                  <NDescriptionsItem label="资产 ID">
                    <code>{{ activeItem.ref ?? activeItem.id }}</code>
                  </NDescriptionsItem>
                  <NDescriptionsItem label="版本">
                    {{ activeItem.version != null ? activeItem.version : '未登记' }}
                  </NDescriptionsItem>
                  <NDescriptionsItem label="内容哈希">
                    <code>{{ shortHash(activeItem.hash?.content ?? activeItem.sha256) }}</code>
                  </NDescriptionsItem>
                  <NDescriptionsItem label="描述符哈希">
                    <code>{{ shortHash(activeItem.hash?.descriptor) }}</code>
                    <span v-if="activeItem.hash?.descriptorVerified === true"> · 现场重算一致</span>
                    <span v-else-if="activeItem.hash?.descriptorVerified === false"> · 不一致</span>
                  </NDescriptionsItem>
                  <NDescriptionsItem label="来源">
                    {{
                      activeItem.source?.state === 'recorded'
                        ? activeItem.source?.text ?? '已声明'
                        : '未声明'
                    }}
                  </NDescriptionsItem>
                  <NDescriptionsItem label="许可">
                    {{
                      activeItem.license?.state === 'recorded'
                        ? activeItem.license?.spdx ?? activeItem.license?.text ?? '已声明'
                        : '未声明'
                    }}
                  </NDescriptionsItem>
                  <NDescriptionsItem label="画布 / 锚点">
                    {{
                      activeItem.compatibility?.canvas
                        ? `${activeItem.compatibility.canvas.width}×${activeItem.compatibility.canvas.height} · ${activeItem.compatibility.anchor?.anchor ?? '未定义'}`
                        : '未登记'
                    }}
                  </NDescriptionsItem>
                  <NDescriptionsItem v-if="activeItem.legacy?.missing?.length" label="缺失字段">
                    {{ activeItem.legacy.missing.join('、') }}
                  </NDescriptionsItem>
                </NDescriptions>

                <pre v-if="activeItem.descriptorExcerpt" style="margin-top: 10px">{{
                  typeof activeItem.descriptorExcerpt === 'string'
                    ? activeItem.descriptorExcerpt
                    : JSON.stringify(activeItem.descriptorExcerpt, null, 2)
                }}</pre>
              </NCollapseItem>
            </NCollapse>
          </NSpace>
        </NSpin>
      </NDrawerContent>
    </NDrawer>

    <!-- 一键上传参考素材 Modal -->
    <NModal
      v-model:show="uploadModalOpen"
      preset="card"
      title="上传参考素材"
      style="width: 520px; max-width: 92vw"
      :mask-closable="!uploading"
    >
      <NForm label-placement="top" @submit.prevent="submitUpload">
        <NFormItem label="选择文件（支持多选批量上传，单文件 ≤ 8 MiB：PNG/JPG/GIF/WebP/WAV/MP3/MP4）" required>
          <div>
            <input
              ref="uploadFileInput"
              type="file"
              multiple
              accept="image/png,image/jpeg,image/gif,image/webp,audio/wav,audio/mpeg,video/mp4"
              @change="onFileChange"
            />
            <div v-if="selectedFiles.length" class="muted" style="font-size: 12px; margin-top: 6px">
              已选 {{ selectedFiles.length }} 个文件：{{ selectedFiles.map((f) => f.name).join('、') }}
            </div>
            <div v-if="uploadProgress" style="font-size: 12px; color: var(--accent); margin-top: 4px">
              {{ uploadProgress }}
            </div>
          </div>
        </NFormItem>
        <NFormItem v-if="selectedFiles.length <= 1" label="显示名称">
          <NInput v-model:value="uploadForm.name" maxlength="150" placeholder="留空默认使用文件名" />
        </NFormItem>
        <NSpace :size="12" style="width: 100%">
          <NFormItem label="类型" style="flex: 1; min-width: 160px">
            <NSelect v-model:value="uploadForm.kind" :options="uploadKindOptions" />
          </NFormItem>
          <NFormItem label="分类标签" style="flex: 1; min-width: 160px">
            <NInput v-model:value="uploadForm.category" placeholder="reference" />
          </NFormItem>
        </NSpace>
        <NFormItem label="备注说明">
          <NInput v-model:value="uploadForm.notes" type="textarea" :rows="2" maxlength="1000" />
        </NFormItem>
        <NSpace vertical :size="6" style="margin-bottom: 14px">
          <NCheckbox v-model:checked="uploadForm.registerForReview">
            上传后登记为待审核参考（pending_review）
          </NCheckbox>
          <NCheckbox
            v-if="selectedFiles.some((f) => /\.wav$/i.test(f.name))"
            v-model:checked="uploadForm.voiceAllowed"
          >
            授权选中的 .wav 文件用于音色生成
          </NCheckbox>
        </NSpace>
        <NSpace justify="end">
          <NButton :disabled="uploading" @click="uploadModalOpen = false">取消</NButton>
          <NButton type="primary" :loading="uploading" attr-type="submit">上传并保存</NButton>
        </NSpace>
      </NForm>
    </NModal>

    <!-- 自建生产资产描述符 Modal (P3-1) -->
    <NModal
      v-model:show="customModalOpen"
      preset="card"
      title="自建生产资产描述符（asset-descriptor/1）"
      style="width: 720px; max-width: 95vw"
      :mask-closable="!registeringCustom"
    >
      <NSpace vertical :size="12">
        <NAlert type="info" size="small">
          自定义资产会登记到 <code>.studio-runtime/custom-assets/catalog.json</code>，不会改写内置 <code>asset-index.json</code>。
          需通过 <code>asset-descriptor/1</code> 校验并经批准后才可进入生产。
        </NAlert>

        <NForm label-placement="top">
          <NSpace :size="12" style="width: 100%">
            <NFormItem label="资产类型" style="width: 180px">
              <NSelect
                :value="customForm.kind"
                :options="customKindOptions"
                @update:value="onCustomKindChange"
              />
            </NFormItem>
            <NFormItem label="显示名称" required style="flex: 1; min-width: 180px">
              <NInput
                v-model:value="customForm.displayName"
                placeholder="如：夜巡守卫"
                @update:value="syncFormToJson"
              />
            </NFormItem>
            <NFormItem label="英文 Slug（可选）" style="width: 180px">
              <NInput
                v-model:value="customForm.slug"
                placeholder="night_guard"
                @update:value="syncFormToJson"
              />
            </NFormItem>
          </NSpace>

          <NFormItem label="AI / 模板生成提示（可选）">
            <NSpace style="width: 100%" align="start">
              <NInput
                v-model:value="customForm.prompt"
                placeholder="描述角色动作、场景地面线或道具交互点"
                style="flex: 1; min-width: 360px"
              />
              <NButton
                secondary
                type="info"
                :loading="draftingCustom"
                @click="handleGenerateDraft"
              >
                生成草稿（asset_generator）
              </NButton>
            </NSpace>
          </NFormItem>

          <NAlert
            v-if="customDraftMeta"
            :type="customDraftMeta.modelEvaluated ? 'success' : 'default'"
            size="small"
            style="margin-bottom: 10px"
          >
            草稿来源：{{ customDraftMeta.modelEvaluated
              ? `asset_generator 模型（${customDraftMeta.modelInfo?.modelName ?? '已绑定'}）`
              : '确定性模板（deterministic_template，未调用付费模型）' }}
          </NAlert>

          <NSpace :size="12" wrap>
            <NFormItem label="画布宽" style="width: 110px">
              <NInputNumber v-model:value="customForm.canvasWidth" :min="1" @update:value="syncFormToJson" />
            </NFormItem>
            <NFormItem label="画布高" style="width: 110px">
              <NInputNumber v-model:value="customForm.canvasHeight" :min="1" @update:value="syncFormToJson" />
            </NFormItem>
            <NFormItem label="锚点 (anchor)" style="width: 150px">
              <NInput v-model:value="customForm.anchor" @update:value="syncFormToJson" />
            </NFormItem>
            <NFormItem label="默认朝向" style="width: 120px">
              <NSelect
                v-model:value="customForm.facingDefault"
                :options="[{ label: 'right', value: 'right' }, { label: 'left', value: 'left' }]"
                @update:value="syncFormToJson"
              />
            </NFormItem>
            <template v-if="customForm.kind === 'scene'">
              <NFormItem label="ground_y" style="width: 110px">
                <NInputNumber v-model:value="customForm.groundY" @update:value="syncFormToJson" />
              </NFormItem>
              <NFormItem label="可行走左界" style="width: 110px">
                <NInputNumber v-model:value="customForm.walkLeft" @update:value="syncFormToJson" />
              </NFormItem>
              <NFormItem label="可行走右界" style="width: 110px">
                <NInputNumber v-model:value="customForm.walkRight" @update:value="syncFormToJson" />
              </NFormItem>
            </template>
            <template v-else-if="customForm.kind === 'character'">
              <NFormItem label="默认动作 ID" style="width: 140px">
                <NInput v-model:value="customForm.primaryActionId" @update:value="syncFormToJson" />
              </NFormItem>
              <NFormItem label="动作帧数" style="width: 110px">
                <NInputNumber v-model:value="customForm.primaryActionFrames" :min="1" @update:value="syncFormToJson" />
              </NFormItem>
            </template>
          </NSpace>

          <NFormItem label="asset-descriptor/1 JSON（可直接微调）" required>
            <NInput
              v-model:value="customForm.descriptorJson"
              type="textarea"
              :rows="9"
              style="font-family: monospace; font-size: 12px"
            />
          </NFormItem>

          <NFormItem label="可选精灵图（PNG / WebP，≤ 8 MiB）">
            <input type="file" accept="image/png,image/webp" @change="onCustomSpriteChange" />
          </NFormItem>

          <NSpace vertical :size="6" style="margin-bottom: 10px">
            <NCheckbox v-model:checked="customForm.approved">
              立即批准进入可执行生产目录（approved）
            </NCheckbox>
            <NCheckbox v-if="customForm.approved && !customSpriteFile" v-model:checked="customForm.allowNoSprite">
              无精灵图仍允许批准（适用于场景或纯描述符测试）
            </NCheckbox>
          </NSpace>

          <NAlert
            v-if="customValidation"
            :type="customValidation.ok ? 'success' : 'error'"
            size="small"
            :title="customValidation.ok ? '描述符校验通过' : '描述符校验失败'"
            style="margin-bottom: 10px"
          >
            <div v-if="customValidation.errors.length">
              错误：{{ customValidation.errors.join('；') }}
            </div>
            <div v-if="customValidation.warnings.length">
              提示：{{ customValidation.warnings.join('；') }}
            </div>
          </NAlert>
        </NForm>

        <NSpace justify="space-between">
          <NButton :loading="validatingCustom" @click="handleValidateCustom">校验描述符</NButton>
          <NSpace>
            <NButton :disabled="registeringCustom" @click="customModalOpen = false">取消</NButton>
            <NButton type="primary" :loading="registeringCustom" @click="handleRegisterCustom">
              注册自定义资产
            </NButton>
          </NSpace>
        </NSpace>
      </NSpace>
    </NModal>
  </div>
</template>

<style scoped>
.assets-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.assets-filters {
  margin-top: 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.asset-card {
  cursor: pointer;
}

.thumb-box {
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #0a0c0e;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.drawer-media {
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #0a0c0e;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.thumb-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.thumb-fallback {
  color: var(--text-3);
  font-size: 11.5px;
  padding: 12px;
  text-align: center;
}

.asset-card-body {
  margin-top: 8px;
}

.asset-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.asset-name {
  font-size: 13.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-note {
  display: block;
  margin-top: 6px;
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-card-actions {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.batch-bar {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--accent);
  background: rgba(124, 92, 255, 0.08);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
</style>
