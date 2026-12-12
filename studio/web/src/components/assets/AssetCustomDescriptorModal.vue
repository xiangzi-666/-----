<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCheckbox,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NSpace,
  useMessage,
} from 'naive-ui';
import {
  draftCustomAssetDescriptor,
  registerCustomAsset,
  validateCustomAssetDescriptor,
  type AssetDescriptorValidation,
  type CustomDescriptorDraftResponse,
} from '../../api/client';

const props = defineProps<{
  show: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'registered'): void;
}>();

const message = useMessage();

const draftingCustom = ref(false);
const validatingCustom = ref(false);
const registeringCustom = ref(false);
const customSpriteFile = ref<File | null>(null);
const customDraftMeta = ref<Pick<
  CustomDescriptorDraftResponse,
  'source' | 'modelEvaluated' | 'modelInfo' | 'modelStatus'
> | null>(null);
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
  const slugBase =
    customForm.slug.trim() ||
    customForm.displayName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') ||
    `custom_${safeKind}`;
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
      local:
        safeKind === 'scene'
          ? [0, 0]
          : [Math.round(customForm.canvasWidth / 2), Math.max(0, customForm.canvasHeight - 1)],
    },
    bounds:
      safeKind === 'scene'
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

watch(
  () => props.show,
  (open) => {
    if (!open) return;
    customValidation.value = null;
    customDraftMeta.value = null;
    customSpriteFile.value = null;
    if (!customForm.descriptorJson.trim()) {
      syncFormToJson();
    }
  },
);

function onCustomSpriteChange(event: Event) {
  const input = event.target as HTMLInputElement;
  customSpriteFile.value = input.files?.[0] ?? null;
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
    emit('update:show', false);
    customSpriteFile.value = null;
    customValidation.value = null;
    message.success(`已注册自定义资产 ${res.ref}`);
    emit('registered');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    registeringCustom.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="自建生产资产描述符（asset-descriptor/1）"
    style="width: 720px; max-width: 95vw"
    :mask-closable="!registeringCustom"
    @update:show="(v) => emit('update:show', v)"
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
          草稿来源：{{
            customDraftMeta.modelEvaluated
              ? `asset_generator 模型（${customDraftMeta.modelInfo?.modelName ?? '已绑定'}）`
              : '确定性模板（deterministic_template，未调用付费模型）'
          }}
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
          <NButton :disabled="registeringCustom" @click="emit('update:show', false)">取消</NButton>
          <NButton type="primary" :loading="registeringCustom" @click="handleRegisterCustom">
            注册自定义资产
          </NButton>
        </NSpace>
      </NSpace>
    </NSpace>
  </NModal>
</template>
