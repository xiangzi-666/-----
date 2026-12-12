<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCollapse,
  NCollapseItem,
  NDescriptions,
  NDescriptionsItem,
  NDrawer,
  NDrawerContent,
  NForm,
  NFormItem,
  NInput,
  NPopconfirm,
  NSpace,
  NSpin,
  NSwitch,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import type { ResourceItem } from '../../api/client';
import { useAssetsStore } from '../../stores/assets';

const props = defineProps<{
  show: boolean;
  item: ResourceItem | null;
  detailLoading: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'restored', item: ResourceItem): void;
}>();

const message = useMessage();
const assetsStore = useAssetsStore();

const savingMeta = ref(false);
const registering = ref(false);
const failedThumbIds = ref<Set<string>>(new Set());

const editForm = reactive({
  id: '',
  name: '',
  category: '',
  notes: '',
  archived: false,
  voiceAllowed: false,
});

watch(
  () => props.item,
  (d) => {
    if (!d) return;
    editForm.id = d.id;
    editForm.name = d.name ?? '';
    editForm.category = d.category ?? d.kind ?? '';
    editForm.notes = d.notes ?? '';
    editForm.archived = Boolean(d.archived);
    editForm.voiceAllowed = Boolean(d.voiceAllowed);
  },
  { immediate: true },
);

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

function markThumbError(id: string) {
  const next = new Set(failedThumbIds.value);
  next.add(id);
  failedThumbIds.value = next;
}

function canHardDeleteItem(item: ResourceItem | null): boolean {
  if (!item) return false;
  return !item.ref || Boolean(item.uploaded) || Boolean(item.customAsset);
}

const canDeleteActive = computed(() => canHardDeleteItem(props.item));

function shortHash(val?: string) {
  return val ? val.slice(0, 16) : '未登记';
}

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
  if (!props.item) return;
  registering.value = true;
  try {
    await assetsStore.markForReview(props.item.id, {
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
  if (!props.item) return;
  const isHard = canHardDeleteItem(props.item);
  try {
    await assetsStore.remove(props.item.id, { soft: !isHard });
    if (isHard) {
      emit('update:show', false);
      message.success('资产已永久删除');
    } else {
      editForm.archived = true;
      message.success('已移出活跃资产库（可在「显示已归档」中恢复）');
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleRestoreActive() {
  if (!props.item) return;
  try {
    await assetsStore.restore(props.item.id);
    editForm.archived = false;
    message.success(`已恢复「${props.item.name}」到活跃库`);
    emit('restored', props.item);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
  <NDrawer :show="show" :width="480" placement="right" @update:show="(v) => emit('update:show', v)">
    <NDrawerContent :title="item?.name ?? '资产详情'" closable>
      <NSpin :show="detailLoading">
        <NSpace v-if="item" vertical :size="14">
          <NSpace :size="6">
            <NTag size="small" :bordered="false">
              {{ item.kindLabel ?? item.kind ?? '未分类' }}
            </NTag>
            <NTag size="small" :type="cardStatusTag(item).type" :bordered="false">
              {{ cardStatusTag(item).label }}
            </NTag>
            <NTag v-if="item.reviewStatus" size="small" type="info" :bordered="false">
              {{ item.reviewStatus }}
            </NTag>
          </NSpace>

          <div class="drawer-media">
            <img
              v-if="mediaType(item) === 'image' && !failedThumbIds.has(item.id)"
              :src="thumbnailUrl(item)!"
              :alt="item.name"
              class="thumb-img pixel-thumb"
              @error="markThumbError(item.id)"
            />
            <audio
              v-else-if="mediaType(item) === 'audio'"
              :src="`/api/resources/${encodeURIComponent(item.id)}`"
              controls
              style="width: 100%"
            />
            <video
              v-else-if="mediaType(item) === 'video'"
              :src="`/api/resources/${encodeURIComponent(item.id)}`"
              controls
              style="width: 100%; border-radius: 6px"
            />
            <div v-else class="thumb-fallback">无预览画面</div>
          </div>

          <NAlert
            v-if="item.availability?.state === 'non_executable'"
            type="error"
            size="small"
            title="不可执行（引擎未支持）"
          >
            该资产仅可用于浏览或参考，禁止直接绑定进导演生产方案。
          </NAlert>
          <NAlert
            v-else-if="item.availability?.reasons?.length"
            type="warning"
            size="small"
          >
            {{ item.availability.reasons.join('；') }}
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
                <NSpace v-if="item.suffix === '.wav'" align="center" :size="6">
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
                <NPopconfirm v-else-if="!isArchivedItem(item)" @positive-click="handleDeleteActive">
                  <template #trigger>
                    <NButton type="warning" quaternary>移出活跃库</NButton>
                  </template>
                  内置引擎索引资产将归档移出活跃选择，随时可恢复。
                </NPopconfirm>
                <NButton v-else type="success" quaternary @click="handleRestoreActive">
                  恢复到活跃库
                </NButton>
              </NSpace>
            </NForm>
          </NCard>

          <NCard v-if="item.actions?.length || item.states?.length" size="small" title="引擎动作与状态能力">
            <NSpace vertical :size="8">
              <div v-if="item.actions?.length">
                <NText depth="3" style="font-size: 12px">动作（{{ item.actions.length }}）</NText>
                <NSpace :size="6" style="margin-top: 6px">
                  <NTag v-for="act in item.actions" :key="act.id" size="small" type="info" :bordered="false">
                    {{ act.name ?? act.id }} · {{ act.frames ?? '—' }}帧{{ act.loop ? ' · 循环' : '' }}
                  </NTag>
                </NSpace>
              </div>
              <div v-if="item.states?.length">
                <NText depth="3" style="font-size: 12px">道具状态</NText>
                <NSpace :size="6" style="margin-top: 6px">
                  <NTag v-for="st in item.states" :key="st" size="small" :bordered="false">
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
                  <code>{{ item.ref ?? item.id }}</code>
                </NDescriptionsItem>
                <NDescriptionsItem label="版本">
                  {{ item.version != null ? item.version : '未登记' }}
                </NDescriptionsItem>
                <NDescriptionsItem label="内容哈希">
                  <code>{{ shortHash(item.hash?.content ?? item.sha256) }}</code>
                </NDescriptionsItem>
                <NDescriptionsItem label="描述符哈希">
                  <code>{{ shortHash(item.hash?.descriptor) }}</code>
                  <span v-if="item.hash?.descriptorVerified === true"> · 现场重算一致</span>
                  <span v-else-if="item.hash?.descriptorVerified === false"> · 不一致</span>
                </NDescriptionsItem>
                <NDescriptionsItem label="来源">
                  {{
                    item.source?.state === 'recorded'
                      ? item.source?.text ?? '已声明'
                      : '未声明'
                  }}
                </NDescriptionsItem>
                <NDescriptionsItem label="许可">
                  {{
                    item.license?.state === 'recorded'
                      ? item.license?.spdx ?? item.license?.text ?? '已声明'
                      : '未声明'
                  }}
                </NDescriptionsItem>
                <NDescriptionsItem label="画布 / 锚点">
                  {{
                    item.compatibility?.canvas
                      ? `${item.compatibility.canvas.width}×${item.compatibility.canvas.height} · ${item.compatibility.anchor?.anchor ?? '未定义'}`
                      : '未登记'
                  }}
                </NDescriptionsItem>
                <NDescriptionsItem v-if="item.legacy?.missing?.length" label="缺失字段">
                  {{ item.legacy.missing.join('、') }}
                </NDescriptionsItem>
              </NDescriptions>

              <pre v-if="item.descriptorExcerpt" style="margin-top: 10px">{{
                typeof item.descriptorExcerpt === 'string'
                  ? item.descriptorExcerpt
                  : JSON.stringify(item.descriptorExcerpt, null, 2)
              }}</pre>
            </NCollapseItem>
          </NCollapse>
        </NSpace>
      </NSpin>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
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
</style>
