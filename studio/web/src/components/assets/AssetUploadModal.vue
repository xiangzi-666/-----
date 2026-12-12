<script setup lang="ts">
import { reactive, ref } from 'vue';
import {
  NButton,
  NCheckbox,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NSelect,
  NSpace,
  useMessage,
} from 'naive-ui';
import { useAssetsStore } from '../../stores/assets';

defineProps<{
  show: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'uploaded'): void;
}>();

const message = useMessage();
const assetsStore = useAssetsStore();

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
      emit('update:show', false);
      selectedFiles.value = [];
      if (uploadFileInput.value) uploadFileInput.value.value = '';
      uploadForm.name = '';
      uploadForm.notes = '';
      uploadForm.voiceAllowed = false;
      uploadForm.registerForReview = false;
      message.success(`成功上传 ${succeeded} 个参考资产`);
      emit('uploaded');
    } else {
      message.warning(`上传完成：成功 ${succeeded} 个，失败 ${failed.length} 个（${failed[0]}）`);
    }
  } finally {
    uploading.value = false;
    uploadProgress.value = '';
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="上传参考素材"
    style="width: 520px; max-width: 92vw"
    :mask-closable="!uploading"
    @update:show="(v) => emit('update:show', v)"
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
        <NButton :disabled="uploading" @click="emit('update:show', false)">取消</NButton>
        <NButton type="primary" :loading="uploading" attr-type="submit">上传并保存</NButton>
      </NSpace>
    </NForm>
  </NModal>
</template>
