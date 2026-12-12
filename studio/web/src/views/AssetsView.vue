<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCheckbox,
  NCollapse,
  NCollapseItem,
  NEmpty,
  NInput,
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
  fetchEngineCapabilities,
  type EngineCapabilitiesPayload,
  type ResourceItem,
} from '../api/client';
import { useAssetsStore } from '../stores/assets';
import AssetDetailDrawer from '../components/assets/AssetDetailDrawer.vue';
import AssetUploadModal from '../components/assets/AssetUploadModal.vue';
import AssetCustomDescriptorModal from '../components/assets/AssetCustomDescriptorModal.vue';
import AssetGenerateModal from '../components/assets/AssetGenerateModal.vue';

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

/* ==================== Modals & Drawer ==================== */
const drawerOpen = ref(false);
const uploadModalOpen = ref(false);
const customModalOpen = ref(false);
const generateModalOpen = ref(false);

function openDetail(item: ResourceItem) {
  drawerOpen.value = true;
  void assetsStore.loadDetail(item);
}

const activeItem = computed(() => assetsStore.selectedDetail);

function canHardDeleteItem(item: ResourceItem | null): boolean {
  if (!item) return false;
  return !item.ref || Boolean(item.uploaded) || Boolean(item.customAsset);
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
    message.success(`已恢复「${item.name}」到活跃库`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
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

/* ==================== Engine Capabilities ==================== */
const engineCapabilities = ref<EngineCapabilitiesPayload | null>(null);

async function loadCapabilities() {
  try {
    engineCapabilities.value = await fetchEngineCapabilities();
  } catch {
    engineCapabilities.value = null;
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
            <NButton type="warning" secondary @click="generateModalOpen = true">
              AI 生成像素资产 / 缺口补齐
            </NButton>
            <NButton secondary type="info" @click="customModalOpen = true">自建生产资产描述符</NButton>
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

    <AssetDetailDrawer
      v-model:show="drawerOpen"
      :item="activeItem"
      :detail-loading="assetsStore.detailLoading"
    />

    <AssetUploadModal v-model:show="uploadModalOpen" />

    <AssetCustomDescriptorModal
      v-model:show="customModalOpen"
      @registered="assetsStore.load()"
    />

    <AssetGenerateModal
      v-model:show="generateModalOpen"
      @assets-updated="assetsStore.load()"
    />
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
