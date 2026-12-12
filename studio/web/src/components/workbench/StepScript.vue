<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCollapse,
  NCollapseItem,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NPopconfirm,
  NRadioButton,
  NRadioGroup,
  NSelect,
  NSpace,
  NTag,
  NText,
  useMessage,
} from 'naive-ui';
import {
  createDirectorTask,
  createManualPlan,
  createScriptVersion,
  createStoryPlan,
  fetchDirectorTask,
  fetchDirectorTasks,
  fetchModelPool,
  fetchResources,
  generatePlan,
  importPlanFromDirector,
  type DirectorTaskEntry,
  type ModelPoolEntry,
  type PlanVersion,
  type ResourceItem,
  type ScriptVersion,
  type StoryPlanRequest,
} from '../../api/client';
import { useWorkbenchStore } from '../../stores/workbench';
import ModelPicker, { type ModelPickerValue } from '../ModelPicker.vue';
import AssetGapPanel from './AssetGapPanel.vue';

const emit = defineEmits<{
  (e: 'plan-created', plan: PlanVersion, autoAdvance?: boolean): void;
  (e: 'advance-step', step: 1 | 2 | 3): void;
}>();

const message = useMessage();
const workbenchStore = useWorkbenchStore();

const scriptTitle = ref('');
const scriptBody = ref('');
const selectedScriptId = ref<string | null>(null);
const savingScript = ref(false);
const planningStory = ref(false);

const planningMode = ref<'auto' | 'ai' | 'deterministic'>('auto');
const modelOverride = ref<ModelPickerValue>({ modelId: null, reasoningEffort: null });
const poolModels = ref<ModelPoolEntry[]>([]);
const directorDefaultLabel = ref('导演默认模型');

const resources = ref<ResourceItem[]>([]);
const directorTasks = ref<DirectorTaskEntry[]>([]);
const directorBusy = ref(false);
const manualBusy = ref(false);
const generateBusy = ref(false);

let directorPollTimer: number | null = null;

const advancedForm = reactive({
  sceneRef: 'scene/courtyard_day@1',
  characterRef: 'character/postman_eli@1',
  characterRole: '主角',
  minSeconds: 10,
  maxSeconds: 22,
  directorInstruction: '',
});

const scripts = computed(() => workbenchStore.project?.scripts ?? []);

const executableScenes = computed(() =>
  resources.value
    .filter((r) => r.kind === 'scene' && r.availability?.canUseInProduction && !r.archived)
    .map((r) => ({ label: `${r.name} (${r.id})`, value: r.ref ?? r.id })),
);

const executableCharacters = computed(() =>
  resources.value
    .filter((r) => r.kind === 'character' && r.availability?.canUseInProduction && !r.archived)
    .map((r) => ({ label: `${r.name} (${r.id})`, value: r.ref ?? r.id })),
);

watch(
  () => workbenchStore.project?.id,
  (pid) => {
    if (!pid) return;
    const latest = scripts.value[0];
    if (latest) {
      selectedScriptId.value = latest.id;
      scriptTitle.value = latest.title ?? workbenchStore.project?.name ?? '';
      scriptBody.value = latest.body ?? '';
    } else {
      selectedScriptId.value = null;
      scriptTitle.value = workbenchStore.project?.name ?? '';
      scriptBody.value = workbenchStore.project?.brief ?? '';
    }
  },
  { immediate: true },
);

async function loadMeta() {
  try {
    const [pool, resList, dTasks] = await Promise.all([
      fetchModelPool().catch(() => null),
      fetchResources('production').catch(() => [] as ResourceItem[]),
      fetchDirectorTasks(8).catch(() => null),
    ]);
    if (pool) {
      poolModels.value = pool.models ?? [];
      const dir = pool.roles?.director;
      directorDefaultLabel.value = dir?.modelName
        ? `${dir.modelName}`
        : '未绑定（自动回退确定性规划）';
    }
    if (Array.isArray(resList)) {
      resources.value = resList;
      if (executableScenes.value.length && !executableScenes.value.some((s) => s.value === advancedForm.sceneRef)) {
        advancedForm.sceneRef = executableScenes.value[0].value;
      }
      if (executableCharacters.value.length && !executableCharacters.value.some((c) => c.value === advancedForm.characterRef)) {
        advancedForm.characterRef = executableCharacters.value[0].value;
      }
    }
    if (dTasks) {
      directorTasks.value = dTasks.tasks ?? dTasks.items ?? [];
    }
  } catch {
    // Non-blocking
  }
}

onMounted(() => {
  void loadMeta();
  directorPollTimer = window.setInterval(async () => {
    const running = directorTasks.value.filter((t) =>
      ['queued', 'running', 'pending'].includes(String(t.state ?? '')),
    );
    if (!running.length) return;
    try {
      const updated = await Promise.all(
        running.slice(0, 4).map((t) => fetchDirectorTask(t.id).then((r) => r.task).catch(() => t)),
      );
      const map = new Map(updated.map((t) => [t.id, t]));
      directorTasks.value = directorTasks.value.map((t) => map.get(t.id) ?? t);
    } catch {
      // Silent poll
    }
  }, 4000);
});

onUnmounted(() => {
  if (directorPollTimer !== null) {
    window.clearInterval(directorPollTimer);
    directorPollTimer = null;
  }
});

function loadScriptIntoEditor(item: ScriptVersion) {
  selectedScriptId.value = item.id;
  scriptTitle.value = item.title ?? '';
  scriptBody.value = item.body ?? '';
  message.info(`已载入剧本 v${item.versionNo}`);
}

async function handleDeleteScript(item: ScriptVersion) {
  if (!workbenchStore.project) return;
  try {
    await workbenchStore.removeScript(workbenchStore.project.id, item.id);
    if (selectedScriptId.value === item.id) {
      selectedScriptId.value = null;
    }
    message.success(`剧本版本 v${item.versionNo} 已删除`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleSaveScript() {
  if (!workbenchStore.project) return;
  const body = scriptBody.value.trim();
  if (!body) {
    message.warning('请填写剧本内容');
    return;
  }
  savingScript.value = true;
  try {
    const saved = await createScriptVersion(workbenchStore.project.id, {
      title: scriptTitle.value.trim() || workbenchStore.project.name,
      body,
      source: 'manual',
      parentId: selectedScriptId.value,
    });
    workbenchStore.prependScript(saved);
    selectedScriptId.value = saved.id;
    message.success(`剧本版本 v${saved.versionNo} 已保存`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    savingScript.value = false;
  }
}

async function handleOneClickStoryPlan() {
  if (!workbenchStore.project) return;
  const body = scriptBody.value.trim();
  if (!body) {
    message.warning('请先填写故事或剧本正文');
    return;
  }
  planningStory.value = true;
  try {
    const payload: StoryPlanRequest = {
      projectId: workbenchStore.project.id,
      title: scriptTitle.value.trim() || workbenchStore.project.name,
      script: body,
      autoPreview: true,
    };
    if (planningMode.value !== 'auto') {
      payload.planningMode = planningMode.value;
    }
    if (planningMode.value !== 'deterministic' && modelOverride.value.modelId) {
      payload.modelOverride = {
        modelId: modelOverride.value.modelId,
        reasoningEffort: modelOverride.value.reasoningEffort,
      };
    }
    const res = await createStoryPlan(payload);
    if (res.script) workbenchStore.prependScript(res.script);
    workbenchStore.applyPlanInPlace(res.plan);
    if (res.assetWarnings?.length) {
      message.warning(`资产提示：${res.assetWarnings.join('；')}`);
    }
    message.success(
      `已生成分镜方案 v${res.plan.versionNo}（${res.planningModeUsed === 'ai' ? 'AI 导演规划' : '确定性规划'}），正在进入分镜与预演`,
    );
    emit('plan-created', res.plan, true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    planningStory.value = false;
  }
}

async function handleManualBuild() {
  if (!workbenchStore.project) return;
  manualBusy.value = true;
  try {
    const body = scriptBody.value.trim();
    const lines = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 24);
    const created = await createManualPlan({
      projectId: workbenchStore.project.id,
      scriptVersionId: selectedScriptId.value,
      title: scriptTitle.value.trim() || `${workbenchStore.project.name} · 手动方案`,
      script: body,
      sceneRef: advancedForm.sceneRef,
      characters: [
        {
          id: 'actor_1',
          role: advancedForm.characterRole || '主角',
          assetRef: advancedForm.characterRef,
          x: 160,
          facing: 'right',
          action: 'idle',
        },
      ],
      dialogue: lines.length ? { lines, voice: '请以自然的普通话叙述。' } : null,
    });
    workbenchStore.applyPlanInPlace(created);
    message.success(`手动结构化方案 v${created.versionNo} 已创建`);
    emit('plan-created', created, true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    manualBusy.value = false;
  }
}

async function handleStructuredGenerate(mode: 'ai' | 'deterministic') {
  if (!workbenchStore.project) return;
  const body = scriptBody.value.trim();
  if (!body) {
    message.warning('请先填写剧本正文');
    return;
  }
  generateBusy.value = true;
  try {
    const created = await generatePlan({
      projectId: workbenchStore.project.id,
      scriptVersionId: selectedScriptId.value,
      planningMode: mode,
      ...(mode === 'ai' && modelOverride.value.modelId
        ? {
            modelOverride: {
              modelId: modelOverride.value.modelId,
              reasoningEffort: modelOverride.value.reasoningEffort,
            },
          }
        : {}),
      directorInput: {
        schema: 'director-input/1',
        title: scriptTitle.value.trim() || workbenchStore.project.name,
        brief: workbenchStore.project.brief || scriptTitle.value.trim() || workbenchStore.project.name,
        script: body,
        cast: [
          {
            id: 'actor_1',
            role: advancedForm.characterRole || '主角',
            kind: 'character',
            assetRef: advancedForm.characterRef,
            requiresActions: ['walk', 'idle'],
            aliases: [],
          },
        ],
        props: [],
        locations: [
          {
            key: 'SC1',
            name: advancedForm.sceneRef,
            sceneRef: advancedForm.sceneRef,
            space: 'outdoor',
            features: [],
          },
        ],
        durationTargetSeconds: {
          min: advancedForm.minSeconds || 10,
          max: Math.max(advancedForm.minSeconds + 4, advancedForm.maxSeconds || 22),
        },
        production: true,
        adjustments: [],
      },
    });
    workbenchStore.applyPlanInPlace(created);
    message.success(`方案 v${created.versionNo} 已生成`);
    emit('plan-created', created, true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    generateBusy.value = false;
  }
}

async function handleCreateDirectorTask() {
  if (!workbenchStore.project) return;
  const body = scriptBody.value.trim() || advancedForm.directorInstruction.trim();
  if (!body) {
    message.warning('请填写剧本或导演任务要求');
    return;
  }
  directorBusy.value = true;
  try {
    const res = await createDirectorTask({
      title: scriptTitle.value.trim() || workbenchStore.project.name,
      script: body,
      instruction: advancedForm.directorInstruction.trim() || body.slice(0, 300),
      ...(modelOverride.value.modelId
        ? {
            modelOverrides: {
              director: {
                modelId: modelOverride.value.modelId,
                reasoningEffort: modelOverride.value.reasoningEffort,
              },
            },
          }
        : {}),
    });
    if (res.task) {
      directorTasks.value = [res.task, ...directorTasks.value];
      message.success(`导演任务 ${res.task.id} 已下发，后台轮询中`);
    }
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    directorBusy.value = false;
  }
}

async function handleImportDirector(taskId: string) {
  if (!workbenchStore.project) return;
  directorBusy.value = true;
  try {
    const plan = await importPlanFromDirector({
      directorTaskId: taskId,
      projectId: workbenchStore.project.id,
      scriptVersionId: selectedScriptId.value,
    });
    workbenchStore.applyPlanInPlace(plan);
    message.success(`已从导演任务导入方案 v${plan.versionNo}`);
    emit('plan-created', plan, true);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    directorBusy.value = false;
  }
}
</script>

<template>
  <div class="ss-layout">
    <!-- Left / Main: Story & Script Editor + One-Click AI Planning + Asset Gap Panel -->
    <div class="ss-main">
      <NCard title="① 故事与剧本编排" size="small">
      <template #header-extra>
        <NTag v-if="selectedScriptId" size="small" type="info" :bordered="false">
          当前基于剧本版本
        </NTag>
      </template>

      <NSpace vertical :size="12">
        <NForm label-placement="top" size="small" :show-feedback="false">
          <NFormItem label="作品 / 剧本标题">
            <NInput
              v-model:value="scriptTitle"
              placeholder="例如：黄昏庭院的最后一封信"
              maxlength="120"
            />
          </NFormItem>

          <NFormItem label="故事梗概或逐行剧本（支持「角色：台词」与自然段落）" style="margin-top: 8px">
            <NInput
              v-model:value="scriptBody"
              type="textarea"
              :rows="14"
              maxlength="20000"
              show-count
              placeholder="贴入完整故事或对白剧本。系统会自动匹配可执行场景与角色资产、拆解分镜并提取可配音台词，无需手写 JSON 或坐标。"
            />
          </NFormItem>
        </NForm>

        <div class="ss-plan-bar">
          <div class="ss-mode-row">
            <NText depth="2" style="font-size: 12px">规划模式：</NText>
            <NRadioGroup v-model:value="planningMode" size="small">
              <NRadioButton value="auto">智能（优先 AI）</NRadioButton>
              <NRadioButton value="ai">AI 导演规划</NRadioButton>
              <NRadioButton value="deterministic">确定性规划</NRadioButton>
            </NRadioGroup>
          </div>

          <div v-if="planningMode !== 'deterministic'" class="ss-picker-box">
            <NText depth="3" style="font-size: 11.5px; display: block; margin-bottom: 4px">
              导演模型覆盖（默认：{{ directorDefaultLabel }}）
            </NText>
            <ModelPicker
              v-model="modelOverride"
              :models="poolModels"
              allow-global
              :global-label="directorDefaultLabel"
            />
          </div>
        </div>

        <NSpace justify="space-between" align="center" wrap>
          <NSpace :size="8">
            <NButton
              secondary
              :loading="savingScript"
              @click="handleSaveScript"
            >
              保存为新剧本版本
            </NButton>
            <NButton
              v-if="workbenchStore.currentPlan"
              quaternary
              @click="emit('advance-step', 2)"
            >
              直接进入现有分镜 (v{{ workbenchStore.currentPlan.versionNo }}) →
            </NButton>
          </NSpace>

          <NButton
            type="primary"
            size="medium"
            :loading="planningStory"
            @click="handleOneClickStoryPlan"
          >
            一键 AI 规划并进入分镜
          </NButton>
        </NSpace>
      </NSpace>
    </NCard>

      <AssetGapPanel
        :script="scriptBody"
        :title="scriptTitle"
        :brief="workbenchStore.project?.brief ?? ''"
        :project-id="workbenchStore.project?.id"
        @assets-updated="loadMeta"
      />
    </div>

    <!-- Right / Sidebar: Script Version History & Advanced Director/Manual Mode -->
    <div class="ss-side">
      <NCard title="剧本版本历史" size="small">
        <template #header-extra>
          <NText depth="3" style="font-size: 12px">{{ scripts.length }} 个版本</NText>
        </template>

        <div v-if="scripts.length" class="ss-history-list">
          <div
            v-for="item in scripts"
            :key="item.id"
            class="ss-history-item"
            :class="{ active: selectedScriptId === item.id }"
            @click="loadScriptIntoEditor(item)"
          >
            <div class="ss-history-top">
              <strong>v{{ item.versionNo }} · {{ item.title || '未命名' }}</strong>
              <NSpace align="center" :size="4" @click.stop>
                <NTag size="tiny" :bordered="false">{{ item.source || 'manual' }}</NTag>
                <NPopconfirm @positive-click="handleDeleteScript(item)">
                  <template #trigger>
                    <NButton size="tiny" quaternary type="error">删除</NButton>
                  </template>
                  确定删除剧本版本 v{{ item.versionNo }}？
                </NPopconfirm>
              </NSpace>
            </div>
            <div class="ss-history-snippet">{{ item.body }}</div>
          </div>
        </div>
        <NEmpty v-else size="small" description="尚未保存剧本版本" />
      </NCard>

      <NCard size="small">
        <NCollapse>
          <NCollapseItem title="高级导演 / 手动构建模式" name="advanced">
            <NSpace vertical :size="12">
              <NAlert type="info" :bordered="false" style="padding: 6px 10px">
                适用于需要显式指定场景/角色资产或调用外部导演 Agent 异步任务的高级工作流。
              </NAlert>

              <NForm label-placement="top" size="small" :show-feedback="false">
                <NFormItem label="场景资产">
                  <NSelect
                    v-model:value="advancedForm.sceneRef"
                    :options="executableScenes"
                    placeholder="选择可执行场景"
                  />
                </NFormItem>
                <NFormItem label="主角资产" style="margin-top: 6px">
                  <NSelect
                    v-model:value="advancedForm.characterRef"
                    :options="executableCharacters"
                    placeholder="选择可执行角色"
                  />
                </NFormItem>
                <div class="ss-grid-2" style="margin-top: 6px">
                  <NFormItem label="角色称呼">
                    <NInput v-model:value="advancedForm.characterRole" />
                  </NFormItem>
                  <NFormItem label="目标时长（秒）">
                    <NSpace :size="4" :wrap="false">
                      <NInputNumber v-model:value="advancedForm.minSeconds" :min="4" :max="120" style="width: 72px" />
                      <NInputNumber v-model:value="advancedForm.maxSeconds" :min="6" :max="300" style="width: 72px" />
                    </NSpace>
                  </NFormItem>
                </div>
              </NForm>

              <NSpace :size="6" wrap>
                <NButton size="small" secondary :loading="manualBusy" @click="handleManualBuild">
                  手动构建默认骨架
                </NButton>
                <NButton size="small" secondary :loading="generateBusy" @click="handleStructuredGenerate('deterministic')">
                  结构化确定性规划
                </NButton>
                <NButton size="small" type="primary" secondary :loading="generateBusy" @click="handleStructuredGenerate('ai')">
                  结构化 AI 规划
                </NButton>
              </NSpace>

              <div class="ss-director-box">
                <NText strong style="font-size: 12px">外部导演 Agent 任务代理</NText>
                <NInput
                  v-model:value="advancedForm.directorInstruction"
                  size="small"
                  placeholder="导演任务附加说明（可选）"
                  style="margin: 6px 0"
                />
                <NButton size="tiny" type="primary" :loading="directorBusy" @click="handleCreateDirectorTask">
                  下发异步导演任务
                </NButton>

                <div v-if="directorTasks.length" class="ss-dt-list">
                  <div v-for="task in directorTasks.slice(0, 5)" :key="task.id" class="ss-dt-row">
                    <div class="ss-dt-info">
                      <code class="mono">{{ task.id.slice(0, 14) }}</code>
                      <NTag
                        size="tiny"
                        :type="task.state === 'succeeded' || task.state === 'completed' ? 'success' : task.state === 'failed' ? 'error' : 'info'"
                        :bordered="false"
                      >
                        {{ task.state }}
                      </NTag>
                    </div>
                    <NButton
                      v-if="task.state === 'succeeded' || task.state === 'completed'"
                      size="tiny"
                      type="primary"
                      secondary
                      :loading="directorBusy"
                      @click="handleImportDirector(task.id)"
                    >
                      导入方案
                    </NButton>
                  </div>
                </div>
              </div>
            </NSpace>
          </NCollapseItem>
        </NCollapse>
      </NCard>
    </div>
  </div>
</template>

<style scoped>
.ss-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(300px, 1fr);
  gap: 14px;
  align-items: start;
}

@media (max-width: 1024px) {
  .ss-layout {
    grid-template-columns: 1fr;
  }
}

.ss-side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.ss-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.ss-plan-bar {
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ss-mode-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.ss-picker-box {
  max-width: 440px;
}

.ss-history-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 300px;
  overflow-y: auto;
}

.ss-history-item {
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  color: var(--text);
  cursor: pointer;
}

.ss-history-item:hover {
  border-color: rgba(226, 169, 78, 0.45);
}

.ss-history-item.active {
  border-color: var(--accent);
  background: var(--accent-dim);
}

.ss-history-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
}

.ss-history-snippet {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ss-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.ss-director-box {
  border-top: 1px dashed var(--line);
  padding-top: 10px;
}

.ss-dt-list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ss-dt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  background: var(--raised);
  border-radius: 6px;
  font-size: 12px;
}

.ss-dt-info {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
