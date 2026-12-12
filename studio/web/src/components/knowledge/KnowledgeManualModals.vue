<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import {
  NButton,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NSelect,
  NSpace,
  NSwitch,
  useMessage,
} from 'naive-ui';
import {
  analyzeKnowledgeReference,
  createManualKnowledgeReference,
  type ResourceItem,
} from '../../api/client';

const props = defineProps<{
  manualShow: boolean;
  analyzeShow: boolean;
  imageResources: ResourceItem[];
}>();

const emit = defineEmits<{
  (e: 'update:manualShow', value: boolean): void;
  (e: 'update:analyzeShow', value: boolean): void;
  (e: 'saved'): void;
}>();

const message = useMessage();

const savingRef = ref(false);
const manualRefForm = reactive({
  title: '',
  sourceUrl: '',
  sourceLabel: '外部 Gemini 多模态拆解导入',
  genre: '',
  timeRange: '',
  tagsText: '',
  observationsText: '',
  inferencesText: '',
  transferableMethodsText: '',
  sourceSpecificsText: '',
  rawNotes: '',
});

async function submitManualRef() {
  savingRef.value = true;
  try {
    await createManualKnowledgeReference({
      title: manualRefForm.title,
      sourceUrl: manualRefForm.sourceUrl,
      sourceLabel: manualRefForm.sourceLabel,
      genre: manualRefForm.genre,
      timeRange: manualRefForm.timeRange,
      tags: manualRefForm.tagsText,
      observations: manualRefForm.observationsText,
      inferences: manualRefForm.inferencesText,
      transferableMethods: manualRefForm.transferableMethodsText,
      sourceSpecifics: manualRefForm.sourceSpecificsText,
      rawNotes: manualRefForm.rawNotes,
    });
    emit('update:manualShow', false);
    manualRefForm.title = '';
    manualRefForm.sourceUrl = '';
    manualRefForm.genre = '';
    manualRefForm.timeRange = '';
    manualRefForm.tagsText = '';
    manualRefForm.observationsText = '';
    manualRefForm.inferencesText = '';
    manualRefForm.transferableMethodsText = '';
    manualRefForm.sourceSpecificsText = '';
    manualRefForm.rawNotes = '';
    message.success('已保存参考拆解（严格区分观察与推断）');
    emit('saved');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingRef.value = false;
  }
}

const analyzingRef = ref(false);
const analyzeForm = reactive({
  title: '',
  genre: '',
  sourceUrl: '',
  resourceIds: [] as string[],
  transcript: '',
  notes: '',
  allowTextOnly: false,
});

const resourceImageOptions = computed(() =>
  props.imageResources.map((r) => ({
    label: `${r.name} (${r.suffix ?? ''})`,
    value: r.id,
  })),
);

async function submitAnalyzeRef() {
  analyzingRef.value = true;
  try {
    await analyzeKnowledgeReference({
      title: analyzeForm.title,
      genre: analyzeForm.genre,
      sourceUrl: analyzeForm.sourceUrl,
      resourceIds: analyzeForm.resourceIds,
      transcript: analyzeForm.transcript,
      notes: analyzeForm.notes,
      allowTextOnly: analyzeForm.allowTextOnly,
    });
    emit('update:analyzeShow', false);
    analyzeForm.title = '';
    analyzeForm.genre = '';
    analyzeForm.sourceUrl = '';
    analyzeForm.resourceIds = [];
    analyzeForm.transcript = '';
    analyzeForm.notes = '';
    analyzeForm.allowTextOnly = false;
    message.success('模型参考拆解已保存');
    emit('saved');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    analyzingRef.value = false;
  }
}
</script>

<template>
  <div>
    <NModal
      :show="manualShow"
      preset="card"
      title="导入外部参考拆解（如 Gemini 多模态分析笔记）"
      style="width: 680px; max-width: 95vw"
      @update:show="(v) => emit('update:manualShow', v)"
    >
      <NForm label-placement="top" size="small">
        <NFormItem label="参考作品标题" required>
          <NInput v-model:value="manualRefForm.title" placeholder="例如：像素悬疑短片《雨夜来信》前15秒拆解" />
        </NFormItem>
        <div class="modal-two-col">
          <NFormItem label="题材 / 类型">
            <NInput v-model:value="manualRefForm.genre" placeholder="悬疑 / 科普 / 日常" />
          </NFormItem>
          <NFormItem label="片段时段">
            <NInput v-model:value="manualRefForm.timeRange" placeholder="00:00 - 00:15" />
          </NFormItem>
        </div>
        <NFormItem label="来源链接 / 标注">
          <NInput v-model:value="manualRefForm.sourceUrl" placeholder="可选：参考视频 URL 或本地路径说明" />
        </NFormItem>
        <NFormItem label="实际观察 Observations（每行一条：只写画面/声音事实）">
          <NInput v-model:value="manualRefForm.observationsText" type="textarea" :rows="3" placeholder="0-2s 远景交代雨夜街道&#10;2-4s 切中景邮差推门停顿 0.8s" />
        </NFormItem>
        <NFormItem label="推断解释 Inferences（每行一条：与事实分离）">
          <NInput v-model:value="manualRefForm.inferencesText" type="textarea" :rows="2" placeholder="推门前停顿建立悬念，引导观众关注门后线索" />
        </NFormItem>
        <div class="modal-two-col">
          <NFormItem label="可迁移方法（每行一条）">
            <NInput v-model:value="manualRefForm.transferableMethodsText" type="textarea" :rows="2" placeholder="人物交互前加 0.5-1s 停顿与视线引导" />
          </NFormItem>
          <NFormItem label="原作特有要素（避免照搬）">
            <NInput v-model:value="manualRefForm.sourceSpecificsText" type="textarea" :rows="2" placeholder="原作复杂光影粒子（当前像素引擎未实现）" />
          </NFormItem>
        </div>
        <NFormItem label="原始 Gemini / 外部拆解笔记（可选，不主动注入导演提示词）">
          <NInput v-model:value="manualRefForm.rawNotes" type="textarea" :rows="2" placeholder="完整外部笔记存档…" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="emit('update:manualShow', false)">取消</NButton>
          <NButton type="primary" :loading="savingRef" @click="submitManualRef">保存参考拆解</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal
      :show="analyzeShow"
      preset="card"
      title="调用已绑定模型拆解参考素材"
      style="width: 620px; max-width: 95vw"
      @update:show="(v) => emit('update:analyzeShow', v)"
    >
      <NForm label-placement="top" size="small">
        <NFormItem label="拆解标题">
          <NInput v-model:value="analyzeForm.title" placeholder="例如：参考关键帧拆解" />
        </NFormItem>
        <NFormItem label="题材">
          <NInput v-model:value="analyzeForm.genre" placeholder="如：悬疑 / 故事" />
        </NFormItem>
        <NFormItem label="选择已上传的关键帧图片（需要模型支持 imageInput）">
          <NSelect v-model:value="analyzeForm.resourceIds" multiple :options="resourceImageOptions" placeholder="选择统一资产库中的参考图" />
        </NFormItem>
        <NFormItem label="台词 / 字幕文本（可选）">
          <NInput v-model:value="analyzeForm.transcript" type="textarea" :rows="3" placeholder="粘贴参考片段字幕或台词…" />
        </NFormItem>
        <NFormItem label="补充观察笔记（可选）">
          <NInput v-model:value="analyzeForm.notes" type="textarea" :rows="2" placeholder="人工记录的关键镜头描述…" />
        </NFormItem>
        <NFormItem label="当模型为纯文本时允许回退 text_only（必须提供字幕或笔记）">
          <NSwitch v-model:value="analyzeForm.allowTextOnly" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="emit('update:analyzeShow', false)">取消</NButton>
          <NButton type="primary" :loading="analyzingRef" @click="submitAnalyzeRef">开始模型拆解</NButton>
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.modal-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
</style>
