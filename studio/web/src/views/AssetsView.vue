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
import type { ResourceItem } from '../api/client';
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
const canDeleteActive = computed(() => {
  const item = activeItem.value;
  if (!item) return false;
  return !item.ref || Boolean(item.uploaded);
});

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
  try {
    await assetsStore.remove(activeItem.value.id);
    drawerOpen.value = false;
    message.success('参考资产已删除');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

/* ==================== 1-Click Upload Modal ==================== */
const uploadModalOpen = ref(false);
const uploading = ref(false);
const selectedFile = ref<File | null>(null);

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
  const file = input.files?.[0] ?? null;
  selectedFile.value = file;
  if (file && !uploadForm.name.trim()) {
    uploadForm.name = file.name.replace(/\.[^.]+$/, '');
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
  const file = selectedFile.value;
  if (!file) {
    message.warning('请先选择文件');
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    message.error('请选择 8 MiB 以内的文件');
    return;
  }
  uploading.value = true;
  try {
    const base64 = await readAsBase64(file);
    await assetsStore.upload({
      filename: file.name,
      base64,
      name: uploadForm.name.trim() || file.name,
      kind: uploadForm.kind,
      category: uploadForm.category.trim() || undefined,
      notes: uploadForm.notes.trim(),
      voiceAllowed: /\.wav$/i.test(file.name) ? uploadForm.voiceAllowed : false,
      registerForReview: uploadForm.registerForReview,
    });
    uploadModalOpen.value = false;
    selectedFile.value = null;
    uploadForm.name = '';
    uploadForm.notes = '';
    uploadForm.voiceAllowed = false;
    uploadForm.registerForReview = false;
    message.success('资产已上传');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    uploading.value = false;
  }
}

function shortHash(val?: string) {
  return val ? val.slice(0, 16) : '未登记';
}

onMounted(() => {
  void assetsStore.load();
});
</script>

<template>
  <div class="page-shell">
    <NCard size="small">
      <div class="assets-header">
        <div>
          <h2 style="margin: 0; font-size: 18px">统一资产库</h2>
          <NText depth="3" style="font-size: 12px">
            区分「可执行生产」资产与「仅参考」上传素材；点击任意卡片在右侧抽屉查看/编辑或归档。
          </NText>
        </div>
        <NSpace>
          <NButton @click="assetsStore.load()">刷新</NButton>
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
        <div style="flex: 1" />
        <NText depth="3" style="font-size: 12px">
          共 {{ assetsStore.items.length }} 项，显示 {{ filteredItems.length }} 项
        </NText>
      </div>
    </NCard>

    <NAlert v-if="assetsStore.error" type="error" :title="assetsStore.error" closable />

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
              <strong class="asset-name">{{ item.name }}</strong>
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
                    确定从磁盘和数据库删除此上传素材？
                  </NPopconfirm>
                  <NText v-else depth="3" style="font-size: 11.5px">
                    生产索引资产请使用「归档」
                  </NText>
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
        <NFormItem label="选择文件（PNG/JPG/GIF/WebP/WAV/MP3/MP4，≤ 8 MiB）" required>
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp,audio/wav,audio/mpeg,video/mp4"
            @change="onFileChange"
          />
        </NFormItem>
        <NFormItem label="显示名称">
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
            v-if="selectedFile && /\.wav$/i.test(selectedFile.name)"
            v-model:checked="uploadForm.voiceAllowed"
          >
            授权该 .wav 文件用于音色生成
          </NCheckbox>
        </NSpace>
        <NSpace justify="end">
          <NButton :disabled="uploading" @click="uploadModalOpen = false">取消</NButton>
          <NButton type="primary" :loading="uploading" attr-type="submit">上传并保存</NButton>
        </NSpace>
      </NForm>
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
</style>
