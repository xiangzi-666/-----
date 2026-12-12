<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  NAlert,
  NButton,
  NCard,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NPopconfirm,
  NRadioButton,
  NRadioGroup,
  NSelect,
  NSpace,
  NSpin,
  NSwitch,
  NTabPane,
  NTabs,
  NTag,
  NText,
  useDialog,
  useMessage,
} from 'naive-ui';
import {
  ApiError,
  fetchModelPool,
  type ModelPoolEntry,
  type ProjectSummary,
  type StoryPlanRequest,
} from '../api/client';
import { useAppStore } from '../stores/app';
import { useProjectsStore } from '../stores/projects';
import ModelPicker, { type ModelPickerValue } from '../components/ModelPicker.vue';

type StatusFilter =
  | 'all'
  | 'active'
  | 'producing'
  | 'needs_review'
  | 'approved_release'
  | 'attention'
  | 'archived';

const router = useRouter();
const message = useMessage();
const dialog = useDialog();
const appStore = useAppStore();
const projectsStore = useProjectsStore();

const keyword = ref('');
const statusFilter = ref<StatusFilter>('all');
const showArchived = ref(false);

const statusOptions: Array<{ label: string; value: StatusFilter }> = [
  { label: '全部状态', value: 'all' },
  { label: '进行中 / 活跃', value: 'active' },
  { label: '制作中', value: 'producing' },
  { label: '待审片', value: 'needs_review' },
  { label: '可发布 / 已通过', value: 'approved_release' },
  { label: '异常 / 需关注', value: 'attention' },
  { label: '已归档', value: 'archived' },
];

const STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  scripting: '编写剧本',
  planning: '规划中',
  producing: '制作中',
  review_pending: '待审片',
  needs_review: '待审片',
  releasable: '可发布',
  released: '已发布',
  archived: '已归档',
  blocked: '受阻',
  failed: '失败',
  partial: '部分完成',
  approved: '已确认',
};

function statusTagType(status?: string): 'default' | 'success' | 'warning' | 'error' | 'info' {
  if (!status) return 'default';
  if (['releasable', 'released', 'approved'].includes(status)) return 'success';
  if (['blocked', 'failed'].includes(status)) return 'error';
  if (['producing', 'scripting', 'planning'].includes(status)) return 'info';
  if (['review_pending', 'needs_review', 'partial', 'draft'].includes(status)) return 'warning';
  return 'default';
}

function matchesStatus(project: ProjectSummary, filter: StatusFilter): boolean {
  const s = project.status ?? '';
  const isArchived = Boolean(project.archived) || s === 'archived';
  if (filter === 'archived') return isArchived;
  if (filter === 'all') return showArchived.value || !isArchived;
  if (isArchived && !showArchived.value) return false;

  const latestJob = (project.jobs ?? [])[0];
  if (filter === 'active') {
    return !isArchived && !['released', 'archived'].includes(s);
  }
  if (filter === 'producing') {
    return (
      ['producing', 'scripting', 'planning'].includes(s) ||
      Boolean(latestJob && ['queued', 'running'].includes(latestJob.status))
    );
  }
  if (filter === 'needs_review') {
    return ['needs_review', 'review_pending'].includes(s);
  }
  if (filter === 'approved_release') {
    return ['releasable', 'released', 'approved'].includes(s);
  }
  if (filter === 'attention') {
    return (
      ['blocked', 'failed', 'partial'].includes(s) ||
      Boolean(latestJob && ['failed', 'interrupted'].includes(latestJob.status))
    );
  }
  return true;
}

const filteredProjects = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return projectsStore.projects.filter((project) => {
    if (!matchesStatus(project, statusFilter.value)) return false;
    if (!kw) return true;
    return `${project.name ?? ''} ${project.brief ?? ''} ${project.id}`.toLowerCase().includes(kw);
  });
});

function fmtDate(value?: string) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function openWorkbench(project: ProjectSummary) {
  appStore.setContext({
    projectId: project.id,
    projectName: project.name,
    planId: project.activeVersionId ?? null,
  });
  void router.push(`/projects/${encodeURIComponent(project.id)}/workbench`);
}

/* ==================== 新建作品 / 贴故事自动创建 Modal ==================== */
const createModalOpen = ref(false);
const createTab = ref<'story' | 'blank'>('story');
const creating = ref(false);
const poolModels = ref<ModelPoolEntry[]>([]);
const directorLabel = ref('默认导演模型');

const storyForm = reactive({
  title: '',
  script: '',
  planningMode: 'auto' as 'auto' | 'ai' | 'deterministic',
  model: { modelId: null, reasoningEffort: null } as ModelPickerValue,
});

const blankForm = reactive({
  name: '',
  brief: '',
});

async function openCreateModal(tab: 'story' | 'blank' = 'story') {
  createTab.value = tab;
  createModalOpen.value = true;
  if (!poolModels.value.length) {
    try {
      const pool = await fetchModelPool();
      poolModels.value = pool.models ?? [];
      const dir = pool.roles?.director;
      directorLabel.value = dir?.modelName
        ? `${dir.modelName}`
        : '导演角色尚未绑定模型（自动回退确定性规划）';
    } catch {
      // Non-blocking
    }
  }
}

async function submitStoryCreate() {
  const scriptText = storyForm.script.trim();
  if (!scriptText) {
    message.warning('请先输入故事梗概或剧本文本');
    return;
  }
  creating.value = true;
  try {
    const payload: StoryPlanRequest = {
      script: scriptText,
      autoPreview: true,
    };
    if (storyForm.title.trim()) {
      payload.title = storyForm.title.trim();
    }
    if (storyForm.planningMode !== 'auto') {
      payload.planningMode = storyForm.planningMode;
    }
    if (storyForm.planningMode !== 'deterministic' && storyForm.model.modelId) {
      payload.modelOverride = {
        modelId: storyForm.model.modelId,
        reasoningEffort: storyForm.model.reasoningEffort,
      };
    }
    const res = await projectsStore.createFromStory(payload);
    createModalOpen.value = false;
    storyForm.title = '';
    storyForm.script = '';
    storyForm.model = { modelId: null, reasoningEffort: null };

    appStore.setContext({
      projectId: res.project.id,
      projectName: res.project.name,
      planId: res.plan.id,
      planLabel: `v${res.plan.versionNo}`,
      planStatus: res.plan.status,
    });
    message.success(`作品「${res.project.name}」与分镜方案已生成，正在进入 Step ② 分镜与预演`);
    await router.push({
      path: `/projects/${encodeURIComponent(res.project.id)}/workbench`,
      query: { step: '2', plan: res.plan.id },
    });
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    creating.value = false;
  }
}

async function submitBlankCreate() {
  const name = blankForm.name.trim();
  if (!name) {
    message.warning('请填写项目名称');
    return;
  }
  creating.value = true;
  try {
    const created = await projectsStore.createBlank(name, blankForm.brief.trim());
    createModalOpen.value = false;
    blankForm.name = '';
    blankForm.brief = '';
    appStore.setContext({
      projectId: created.id,
      projectName: created.name,
      planId: null,
      planLabel: null,
      planStatus: null,
    });
    message.success(`项目「${created.name}」已创建`);
    await router.push(`/projects/${encodeURIComponent(created.id)}/workbench`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    creating.value = false;
  }
}

/* ==================== 重命名 / 归档 / 删除 ==================== */
const renameModalOpen = ref(false);
const renaming = ref(false);
const renameForm = reactive({
  id: '',
  name: '',
  brief: '',
  rev: undefined as number | undefined,
});

function openRename(project: ProjectSummary) {
  renameForm.id = project.id;
  renameForm.name = project.name ?? '';
  renameForm.brief = project.brief ?? '';
  renameForm.rev = typeof project.rev === 'number' ? project.rev : undefined;
  renameModalOpen.value = true;
}

async function submitRename() {
  const name = renameForm.name.trim();
  if (!name) {
    message.warning('项目名称不能为空');
    return;
  }
  renaming.value = true;
  try {
    await projectsStore.patchProject(renameForm.id, {
      name,
      brief: renameForm.brief.trim(),
      rev: renameForm.rev,
    });
    if (appStore.context.projectId === renameForm.id) {
      appStore.setContext({ projectName: name });
    }
    renameModalOpen.value = false;
    message.success('项目信息已更新');
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  } finally {
    renaming.value = false;
  }
}

async function toggleArchive(project: ProjectSummary) {
  const nextArchived = !project.archived;
  try {
    await projectsStore.patchProject(project.id, {
      archived: nextArchived,
      rev: typeof project.rev === 'number' ? project.rev : undefined,
    });
    message.success(nextArchived ? `项目「${project.name}」已归档` : `项目「${project.name}」已恢复活跃`);
  } catch (err: unknown) {
    message.error(err instanceof Error ? err.message : String(err));
  }
}

async function handleDelete(project: ProjectSummary) {
  try {
    await projectsStore.removeProject(project.id, false);
    if (appStore.context.projectId === project.id) {
      appStore.clearContext();
    }
    message.success(`项目「${project.name}」已删除`);
  } catch (err: unknown) {
    if (
      err instanceof ApiError &&
      err.status === 409 &&
      (err.code === 'PROJECT_ARCHIVE_REQUIRED' || /ARCHIVE_REQUIRED|归档|force/.test(err.message))
    ) {
      dialog.warning({
        title: '项目包含已确认方案或成片产物',
        content: `「${project.name}」包含已确认方案或成片产物。你可以先归档保留记录，或直接强制删除该作品及关联脚本/版本/任务记录。`,
        positiveText: '强制删除',
        negativeText: '取消',
        onPositiveClick: async () => {
          try {
            await projectsStore.removeProject(project.id, true);
            if (appStore.context.projectId === project.id) {
              appStore.clearContext();
            }
            message.success(`项目「${project.name}」已强制删除`);
          } catch (forceErr: unknown) {
            message.error(forceErr instanceof Error ? forceErr.message : String(forceErr));
          }
        },
      });
      return;
    }
    message.error(err instanceof Error ? err.message : String(err));
  }
}

onMounted(() => {
  void projectsStore.load();
});
</script>

<template>
  <div class="page-shell">
    <div class="fixed-page-header">
      <NCard size="small">
        <div class="projects-header">
          <div>
            <h2 style="margin: 0; font-size: 18px">项目中心</h2>
            <NText depth="3" style="font-size: 12px">
              贴一段故事即可自动匹配生产资产并拆镜进入制作台，或创建空白项目逐步编排。
            </NText>
          </div>
          <NSpace>
            <NButton @click="projectsStore.load()">刷新</NButton>
            <NButton type="primary" @click="openCreateModal('story')">
              新建作品 / 贴故事自动创建
            </NButton>
          </NSpace>
        </div>

        <div class="projects-filters">
          <NInput
            v-model:value="keyword"
            clearable
            placeholder="搜索项目名称、简介或 ID"
            style="max-width: 280px"
          />
          <NSelect
            v-model:value="statusFilter"
            :options="statusOptions"
            style="width: 180px"
          />
          <NSpace align="center" :size="6">
            <NSwitch v-model:value="showArchived" size="small" />
            <NText depth="2" style="font-size: 12.5px">显示已归档</NText>
          </NSpace>
          <div style="flex: 1" />
          <NText depth="3" style="font-size: 12px">
            共 {{ projectsStore.projects.length }} 个，当前显示 {{ filteredProjects.length }} 个
          </NText>
        </div>
      </NCard>

      <NAlert v-if="projectsStore.error" type="error" :title="projectsStore.error" closable />

      <NAlert v-if="!projectsStore.usingState" type="warning" size="small">
        当前后端处于兼容模式（状态读模型未启用），部分统计数字使用基础项目接口估算。
      </NAlert>
    </div>

    <div class="fixed-page-scroll">
      <NSpin :show="projectsStore.loading">
        <div v-if="filteredProjects.length" class="card-grid">
        <NCard
          v-for="project in filteredProjects"
          :key="project.id"
          size="small"
          hoverable
          class="project-card"
        >
          <template #header>
            <div class="project-card-title">
              <span class="title-text">{{ project.name || project.id }}</span>
              <NSpace :size="4">
                <NTag
                  v-if="project.status"
                  size="tiny"
                  :type="statusTagType(project.status)"
                  :bordered="false"
                >
                  {{ STATUS_LABELS[project.status] ?? project.status }}
                </NTag>
                <NTag v-if="project.archived" size="tiny" :bordered="false">已归档</NTag>
              </NSpace>
            </div>
          </template>

          <NSpace vertical :size="8">
            <NText v-if="project.brief" depth="2" class="brief-clamp">
              {{ project.brief }}
            </NText>
            <NText v-else depth="3" style="font-size: 12px">暂无一句话简介</NText>

            <div class="project-stats">
              <template v-if="projectsStore.usingState">
                <span>剧本 {{ project.scriptCount ?? 0 }}</span>
                <span>·</span>
                <span>版本 {{ project.versionCount ?? 0 }}</span>
                <span>·</span>
                <span>任务 {{ project.jobCount ?? 0 }}</span>
                <span>·</span>
                <span>可发布 {{ project.releasableCount ?? 0 }}</span>
              </template>
              <template v-else>
                <span>剧本 {{ project.scripts?.length ?? 0 }}</span>
                <span>·</span>
                <span>方案 {{ project.plans?.length ?? 0 }}</span>
              </template>
            </div>

            <div v-if="(project.jobs ?? []).length" class="latest-job">
              <NTag
                size="tiny"
                :bordered="false"
                :type="
                  project.jobs![0].status === 'succeeded'
                    ? 'success'
                    : ['failed', 'interrupted'].includes(project.jobs![0].status)
                      ? 'error'
                      : 'info'
                "
              >
                最近任务：{{ project.jobs![0].status }}
              </NTag>
              <NText depth="3" style="font-size: 11px">
                {{ fmtDate(project.jobs![0].created ?? project.jobs![0].updated) }}
              </NText>
            </div>
          </NSpace>

          <template #action>
            <NSpace justify="space-between" align="center" :size="6">
              <NButton type="primary" size="small" @click="openWorkbench(project)">
                打开制作台
              </NButton>
              <NSpace :size="4">
                <NButton size="small" quaternary @click="openRename(project)">重命名</NButton>
                <NButton size="small" quaternary @click="toggleArchive(project)">
                  {{ project.archived ? '恢复' : '归档' }}
                </NButton>
                <NPopconfirm @positive-click="handleDelete(project)">
                  <template #trigger>
                    <NButton size="small" quaternary type="error">删除</NButton>
                  </template>
                  确定删除项目「{{ project.name }}」？草稿脚本与方案将一并清理。
                </NPopconfirm>
              </NSpace>
            </NSpace>
          </template>
        </NCard>
      </div>

      <NCard v-else-if="!projectsStore.loading" size="large">
        <NEmpty description="没有符合条件的项目">
          <template #extra>
            <NButton type="primary" @click="openCreateModal('story')">
              贴故事一键创建第一部作品
            </NButton>
          </template>
        </NEmpty>
      </NCard>
    </NSpin>
    </div>

    <!-- 新建作品 / 贴故事自动创建 Modal -->
    <NModal
      v-model:show="createModalOpen"
      preset="card"
      title="新建作品"
      style="width: 640px; max-width: 94vw"
      :mask-closable="!creating"
    >
      <NTabs v-model:value="createTab" type="line" animated>
        <NTabPane name="story" tab="贴故事 / 剧本一键创建">
          <NForm label-placement="top" @submit.prevent="submitStoryCreate">
            <NFormItem label="作品标题（可选，留空自动提取）">
              <NInput
                v-model:value="storyForm.title"
                maxlength="120"
                placeholder="例如：雨夜站台的旧信箱"
              />
            </NFormItem>

            <NFormItem label="故事梗概 / 剧本正文" required>
              <NInput
                v-model:value="storyForm.script"
                type="textarea"
                :rows="7"
                maxlength="20000"
                show-count
                placeholder="直接粘贴一段故事或逐行台词：系统会自动匹配可执行角色/场景资产、抽取合规对白并生成首版分镜，随后直达制作台 Step ②。"
              />
            </NFormItem>

            <NFormItem label="规划模式">
              <NRadioGroup v-model:value="storyForm.planningMode">
                <NRadioButton value="auto">自动（导演就绪用 AI，否则确定性）</NRadioButton>
                <NRadioButton value="ai">强制 AI 规划</NRadioButton>
                <NRadioButton value="deterministic">确定性规划（无模型调用）</NRadioButton>
              </NRadioGroup>
            </NFormItem>

            <NFormItem
              v-if="storyForm.planningMode !== 'deterministic'"
              label="本次规划模型（可选覆盖，默认跟随导演角色）"
            >
              <div style="width: 100%">
                <ModelPicker
                  v-model="storyForm.model"
                  :models="poolModels"
                  allow-global
                  :global-label="directorLabel"
                />
              </div>
            </NFormItem>

            <NSpace justify="end">
              <NButton :disabled="creating" @click="createModalOpen = false">取消</NButton>
              <NButton type="primary" :loading="creating" attr-type="submit">
                一键生成作品与分镜
              </NButton>
            </NSpace>
          </NForm>
        </NTabPane>

        <NTabPane name="blank" tab="空白项目">
          <NForm label-placement="top" @submit.prevent="submitBlankCreate">
            <NFormItem label="项目名称" required>
              <NInput
                v-model:value="blankForm.name"
                maxlength="120"
                placeholder="例如：站台信号灯物语"
              />
            </NFormItem>
            <NFormItem label="创作要求 / 简介（可选）">
              <NInput
                v-model:value="blankForm.brief"
                type="textarea"
                :rows="4"
                maxlength="2000"
                placeholder="一句话主题或风格说明"
              />
            </NFormItem>
            <NSpace justify="end">
              <NButton :disabled="creating" @click="createModalOpen = false">取消</NButton>
              <NButton type="primary" :loading="creating" attr-type="submit">
                创建空白项目
              </NButton>
            </NSpace>
          </NForm>
        </NTabPane>
      </NTabs>
    </NModal>

    <!-- 重命名 Modal -->
    <NModal
      v-model:show="renameModalOpen"
      preset="card"
      title="编辑项目信息"
      style="width: 480px; max-width: 92vw"
    >
      <NForm label-placement="top" @submit.prevent="submitRename">
        <NFormItem label="项目名称" required>
          <NInput v-model:value="renameForm.name" maxlength="120" />
        </NFormItem>
        <NFormItem label="简介">
          <NInput v-model:value="renameForm.brief" type="textarea" :rows="3" maxlength="2000" />
        </NFormItem>
        <NSpace justify="end">
          <NButton :disabled="renaming" @click="renameModalOpen = false">取消</NButton>
          <NButton type="primary" :loading="renaming" attr-type="submit">保存</NButton>
        </NSpace>
      </NForm>
    </NModal>
  </div>
</template>

<style scoped>
.projects-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.projects-filters {
  margin-top: 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.project-card-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.title-text {
  font-size: 14.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.brief-clamp {
  font-size: 12.5px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 36px;
}

.project-stats {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-3);
}

.latest-job {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
</style>
