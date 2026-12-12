<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import {
  NButton,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NRate,
  NSelect,
  NSpace,
  NSwitch,
  NTag,
  useMessage,
} from 'naive-ui';
import {
  importKnowledgePack,
  importKnowledgePackBatch,
  type KnowledgeTaxonomyPayload,
  type ReferenceAnalysisItem,
} from '../../api/client';

const props = defineProps<{
  show: boolean;
  taxonomy: KnowledgeTaxonomyPayload;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'imported', created?: ReferenceAnalysisItem): void;
}>();

const message = useMessage();

const importingPack = ref(false);
const packFileInput = ref<HTMLInputElement | null>(null);
const packZipQueue = ref<Array<{ filename: string; sizeBytes: number; zipBase64: string }>>([]);
const packSkipDuplicates = ref(true);
const packBatchProgress = ref('');

const packForm = reactive({
  filename: '',
  zipBase64: '',
  files: [] as Array<{ filename: string; content: string }>,
  rawText: '',
  title: '',
  genre: '',
  archiveCategory: 'auto',
  archiveStatus: 'inbox',
  rating: 4 as number,
  sourceUrl: '',
  tagsText: '',
  notes: '',
});

function archiveStatusLabel(status?: string | null) {
  if (status === 'inbox') return '待整理';
  if (status === 'curated') return '已分类整理';
  if (status === 'verified') return '已用于优化导演';
  if (status === 'archived') return '已封存归档';
  return status || '待整理';
}

const refCategoryValueOptions = computed(() =>
  props.taxonomy.categories.map((c) => ({ label: c.label, value: c.id })),
);

const packCategoryOptions = computed(() => [
  { label: '自动按内容分类', value: 'auto' },
  ...refCategoryValueOptions.value,
]);

const refStatusValueOptions = computed(() =>
  props.taxonomy.statuses.map((s) => ({ label: archiveStatusLabel(s), value: s })),
);

function resetPackForm() {
  packZipQueue.value = [];
  packBatchProgress.value = '';
  packForm.filename = '';
  packForm.zipBase64 = '';
  packForm.files = [];
  packForm.rawText = '';
  packForm.title = '';
  packForm.genre = '';
  packForm.archiveCategory = 'auto';
  packForm.archiveStatus = 'inbox';
  packForm.rating = 4;
  packForm.sourceUrl = '';
  packForm.tagsText = '';
  packForm.notes = '';
  if (packFileInput.value) packFileInput.value.value = '';
}

function removePackFromQueue(filename: string) {
  packZipQueue.value = packZipQueue.value.filter((p) => p.filename !== filename);
  if (packZipQueue.value.length === 1) {
    packForm.filename = packZipQueue.value[0].filename;
    packForm.zipBase64 = packZipQueue.value[0].zipBase64;
  } else if (!packZipQueue.value.length) {
    packForm.filename = '';
    packForm.zipBase64 = '';
  }
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

async function onPackFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const list = Array.from(input.files || []);
  if (!list.length) return;
  try {
    const zipFiles = list.filter((f) => f.name.toLowerCase().endsWith('.zip'));
    if (zipFiles.length) {
      const loaded: Array<{ filename: string; sizeBytes: number; zipBase64: string }> = [];
      for (const zf of zipFiles) {
        loaded.push({
          filename: zf.name,
          sizeBytes: zf.size,
          zipBase64: await readAsBase64(zf),
        });
      }
      packZipQueue.value = loaded;
      packForm.files = [];
      packForm.filename = loaded.length === 1 ? loaded[0].filename : `${loaded.length} 个拆解 ZIP 包`;
      packForm.zipBase64 = loaded.length === 1 ? loaded[0].zipBase64 : '';
      if (loaded.length === 1 && !packForm.title) {
        packForm.title = loaded[0].filename.replace(/\.zip$/i, '');
      }
      return;
    }
    const textFiles: Array<{ filename: string; content: string }> = [];
    for (const f of list) {
      textFiles.push({
        filename: f.name,
        content: await f.text(),
      });
    }
    packZipQueue.value = [];
    packForm.zipBase64 = '';
    packForm.files = textFiles;
    packForm.filename = textFiles.length === 1 ? textFiles[0].filename : `${textFiles.length} 个拆解文件`;
    if (!packForm.title && textFiles[0]) {
      packForm.title = textFiles[0].filename.replace(/\.(md|txt|json)$/i, '');
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function submitImportPack() {
  if (!packZipQueue.value.length && !packForm.zipBase64 && !packForm.files.length && !packForm.rawText.trim()) {
    message.warning('请选择一个或多个 .zip / .md / .json 拆解包，或粘贴 Gemini 拆解文本');
    return;
  }
  importingPack.value = true;
  packBatchProgress.value = '';
  try {
    if (packZipQueue.value.length >= 1) {
      const chunks: Array<Array<{ filename: string; sizeBytes: number; zipBase64: string }>> = [];
      let current: Array<{ filename: string; sizeBytes: number; zipBase64: string }> = [];
      let currentBytes = 0;
      for (const item of packZipQueue.value) {
        if (current.length && (current.length >= 8 || currentBytes + item.zipBase64.length > 6 * 1024 * 1024)) {
          chunks.push(current);
          current = [];
          currentBytes = 0;
        }
        current.push(item);
        currentBytes += item.zipBase64.length;
      }
      if (current.length) chunks.push(current);

      let importedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      let firstCreated: ReferenceAnalysisItem | null = null;
      let processed = 0;

      for (const chunk of chunks) {
        packBatchProgress.value = `正在批量导入拆解包 (${processed + 1}~${processed + chunk.length} / ${packZipQueue.value.length})…`;
        const res = await importKnowledgePackBatch({
          items: chunk.map((z) => ({
            filename: z.filename,
            zipBase64: z.zipBase64,
            ...(packZipQueue.value.length === 1 && packForm.title.trim() ? { title: packForm.title.trim() } : {}),
            ...(packForm.sourceUrl.trim() ? { sourceUrl: packForm.sourceUrl.trim() } : {}),
            ...(packForm.notes.trim() ? { notes: packForm.notes.trim() } : {}),
          })),
          defaultCategory: packForm.archiveCategory,
          defaultStatus: packForm.archiveStatus,
          defaultGenre: packForm.genre.trim() || undefined,
          defaultRating: packForm.rating,
          defaultTags: packForm.tagsText,
          skipDuplicates: packSkipDuplicates.value,
        });
        importedCount += res.summary.importedCount;
        skippedCount += res.summary.skippedCount;
        failedCount += res.summary.failedCount;
        if (!firstCreated && res.imported.length) firstCreated = res.imported[0];
        processed += chunk.length;
      }

      const totalQueue = packZipQueue.value.length;
      emit('update:show', false);
      resetPackForm();
      if (failedCount > 0) {
        message.warning(`批量导入完成：成功 ${importedCount}，跳过重复 ${skippedCount}，失败 ${failedCount}`);
      } else {
        message.success(
          `批量导入完成：新入库 ${importedCount} 个拆解包` + (skippedCount ? `（跳过重复 ${skippedCount} 个）` : ''),
        );
      }
      emit('imported', totalQueue === 1 && firstCreated ? firstCreated : undefined);
      return;
    }

    const created = await importKnowledgePack({
      filename: packForm.filename || undefined,
      files: packForm.files.length ? packForm.files : undefined,
      rawText: packForm.rawText.trim() || undefined,
      title: packForm.title.trim() || undefined,
      genre: packForm.genre.trim() || undefined,
      archiveCategory: packForm.archiveCategory,
      archiveStatus: packForm.archiveStatus,
      rating: packForm.rating,
      sourceUrl: packForm.sourceUrl.trim() || undefined,
      tags: packForm.tagsText,
      notes: packForm.notes.trim() || undefined,
    });
    emit('update:show', false);
    resetPackForm();
    const fc = created.packFiles?.length || 0;
    const cc = created.candidates?.length || 0;
    message.success(`拆解包已导入归档（${fc} 个文件，识别 ${cc} 条知识候选）`);
    emit('imported', created);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    importingPack.value = false;
    packBatchProgress.value = '';
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="导入 Gemini 视频拆解研究包（支持多 .zip 批量 / .md / .json）"
    style="width: 700px; max-width: 95vw"
    @update:show="(v) => emit('update:show', v)"
  >
    <NForm label-placement="top" size="small">
      <NFormItem label="选择拆解文件（可同时多选多个 20 文件 research_pack.zip 批量导入）">
        <div class="pack-dropzone">
          <input
            ref="packFileInput"
            type="file"
            accept=".zip,.md,.txt,.json"
            multiple
            @change="onPackFileChange"
          />
          <div v-if="packZipQueue.length" style="margin-top: 8px">
            <div class="muted" style="font-size: 12px; margin-bottom: 6px">
              待导入 {{ packZipQueue.length }} 个 ZIP 拆解包（将自动解压并提取全部 20 模块与候选知识）：
            </div>
            <NSpace :size="6" wrap>
              <NTag
                v-for="z in packZipQueue"
                :key="z.filename"
                size="small"
                closable
                type="info"
                @close="removePackFromQueue(z.filename)"
              >
                {{ z.filename }} ({{ Math.max(1, Math.round(z.sizeBytes / 1024)) }}KB)
              </NTag>
            </NSpace>
          </div>
          <div v-else-if="packForm.files.length" class="muted" style="font-size: 12px; margin-top: 6px">
            已选择 {{ packForm.files.length }} 个文件：{{ packForm.files.map((f) => f.filename).join(', ') }}
          </div>
          <div v-else class="muted" style="font-size: 12px; margin-top: 6px">
            未选择文件时，也可在下方直接粘贴 Gemini 拆解正文（Markdown / JSON）
          </div>
          <div v-if="packBatchProgress" style="font-size: 12px; color: var(--accent); margin-top: 6px">
            {{ packBatchProgress }}
          </div>
        </div>
      </NFormItem>

      <div class="modal-two-col">
        <NFormItem label="归档标题（单包可自定义；多包批量导入将自动识别各自标题）">
          <NInput
            v-model:value="packForm.title"
            :disabled="packZipQueue.length > 1"
            :placeholder="packZipQueue.length > 1 ? '批量模式自动识别各视频标题' : '留空自动从 15/01/20 号文件识别'"
          />
        </NFormItem>
        <NFormItem label="默认题材 / 类型">
          <NInput v-model:value="packForm.genre" placeholder="像素动作 / 悬疑 / 科普" />
        </NFormItem>
      </div>

      <div class="modal-two-col">
        <NFormItem label="默认归档分类">
          <NSelect v-model:value="packForm.archiveCategory" :options="packCategoryOptions" />
        </NFormItem>
        <NFormItem label="默认处理状态">
          <NSelect v-model:value="packForm.archiveStatus" :options="refStatusValueOptions" />
        </NFormItem>
      </div>

      <div class="modal-two-col">
        <NFormItem label="参考价值评分">
          <NRate v-model:value="packForm.rating" />
        </NFormItem>
        <NFormItem label="统一标签（逗号分隔）">
          <NInput v-model:value="packForm.tagsText" placeholder="pixel, torch, pacing, hook" />
        </NFormItem>
      </div>

      <NFormItem v-if="packZipQueue.length > 0" label="重复包过滤（同名或同 SHA256 内容自动跳过）">
        <NSwitch v-model:value="packSkipDuplicates" />
      </NFormItem>

      <NFormItem v-if="packZipQueue.length <= 1" label="来源链接 / 视频出处（可选）">
        <NInput v-model:value="packForm.sourceUrl" placeholder="抖音链接或本地拆解目录说明" />
      </NFormItem>

      <NFormItem v-if="!packZipQueue.length" label="直接粘贴 Gemini 拆解文本 / JSON（可选）">
        <NInput
          v-model:value="packForm.rawText"
          type="textarea"
          :rows="3"
          placeholder="如果未选择文件，可直接粘贴 Gemini 的结构化拆解文本或 knowledge_candidates JSON…"
        />
      </NFormItem>

      <NFormItem label="个人拆解备注（可选）">
        <NInput v-model:value="packForm.notes" placeholder="记录为什么拆这批视频、准备复用哪一点" />
      </NFormItem>
    </NForm>
    <template #footer>
      <NSpace justify="end">
        <NButton @click="emit('update:show', false)">取消</NButton>
        <NButton type="primary" :loading="importingPack" @click="submitImportPack">
          {{ packZipQueue.length > 1 ? `批量导入并归档 ${packZipQueue.length} 个拆解包` : '导入并归档拆解包' }}
        </NButton>
      </NSpace>
    </template>
  </NModal>
</template>

<style scoped>
.modal-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.pack-dropzone {
  width: 100%;
  padding: 10px 12px;
  border: 1px dashed var(--line-soft);
  border-radius: 6px;
  background: var(--raised);
}
</style>
