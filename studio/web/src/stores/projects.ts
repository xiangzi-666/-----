import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  ApiError,
  fetchProjectsState,
  fetchProjects,
  createProject,
  updateProject,
  deleteProject,
  createStoryPlan,
  type JobRecord,
  type ProjectSummary,
  type StateProject,
  type StoryPlanRequest,
} from '../api/client';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveProjectId(entry: { id?: unknown; projectId?: unknown } | null | undefined): string {
  const candidates = [entry?.id, entry?.projectId];
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed && UUID_RE.test(trimmed)) return trimmed;
    }
  }
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function mergeProjectRecords(
  id: string,
  base?: ProjectSummary,
  state?: StateProject,
): ProjectSummary {
  return {
    ...base,
    ...state,
    id,
    projectId: (typeof state?.projectId === 'string' && state.projectId.trim()) || base?.projectId || id,
    name: state?.name ?? base?.name ?? '',
    brief: base?.brief ?? (typeof state?.brief === 'string' ? state.brief : undefined),
    archived: state?.archived ?? base?.archived ?? false,
    status: state?.status ?? base?.status,
    businessStatus: state?.businessStatus ?? base?.businessStatus,
    reviewStatus: state?.reviewStatus ?? base?.reviewStatus,
    activeVersionId: state?.activeVersionId ?? base?.activeVersionId ?? null,
    scriptCount: base?.scriptCount ?? state?.scriptCount,
    planCount: base?.planCount ?? state?.versionCount,
    versionCount: state?.versionCount ?? base?.versionCount ?? base?.planCount,
    jobCount: state?.jobCount ?? base?.jobCount ?? base?.jobs?.length,
    releasableCount: state?.releasableCount ?? base?.releasableCount,
    jobs: base?.jobs ?? (Array.isArray(state?.jobs) ? (state.jobs as JobRecord[]) : undefined),
    createdAt: base?.createdAt ?? (typeof state?.createdAt === 'string' ? state.createdAt : undefined),
    updatedAt: base?.updatedAt ?? (typeof state?.updatedAt === 'string' ? state.updatedAt : undefined),
  };
}

export const useProjectsStore = defineStore('projects', () => {
  const projects = ref<ProjectSummary[]>([]);
  const usingState = ref(true);
  const loading = ref(false);
  const error = ref<string | null>(null);

  async function load(silent = false) {
    if (!silent) loading.value = true;
    error.value = null;
    try {
      const [baseResult, stateResult] = await Promise.allSettled([
        fetchProjects(),
        fetchProjectsState(),
      ]);

      const baseOk = baseResult.status === 'fulfilled';
      const stateOk = stateResult.status === 'fulfilled';

      if (!baseOk && !stateOk) {
        const stateErr = stateResult.reason;
        const baseErr = baseResult.reason;
        if (
          stateErr instanceof ApiError &&
          (stateErr.code === 'BACKEND_UNAVAILABLE' || stateErr.code === 'NETWORK')
        ) {
          throw stateErr;
        }
        throw baseErr ?? stateErr;
      }

      if (!baseOk && stateResult.status === 'rejected') {
        throw stateResult.reason;
      }

      const rawBase = baseOk && Array.isArray(baseResult.value) ? baseResult.value : [];
      const rawState =
        stateOk && Array.isArray(stateResult.value?.projects) ? stateResult.value.projects : [];

      if (stateResult.status === 'rejected') {
        const err = stateResult.reason;
        if (
          err instanceof ApiError &&
          (err.code === 'BACKEND_UNAVAILABLE' || err.code === 'NETWORK') &&
          !baseOk
        ) {
          throw err;
        }
        usingState.value = false;
      } else if (rawState.length === 0 && rawBase.length > 0) {
        usingState.value = false;
      } else {
        usingState.value = stateOk;
      }

      const baseMap = new Map<string, ProjectSummary>();
      const orderedIds: string[] = [];
      for (const entry of rawBase) {
        const id = resolveProjectId(entry);
        if (!id) continue;
        if (!baseMap.has(id)) orderedIds.push(id);
        baseMap.set(id, { ...entry, id });
      }

      const stateMap = new Map<string, StateProject>();
      for (const entry of rawState) {
        const id = resolveProjectId(entry);
        if (!id) continue;
        const normalizedState: StateProject = { ...entry, id, projectId: entry.projectId || id };
        stateMap.set(id, normalizedState);
        if (!baseMap.has(id) && !orderedIds.includes(id)) {
          orderedIds.push(id);
        }
      }

      projects.value = orderedIds
        .map((id) => mergeProjectRecords(id, baseMap.get(id), stateMap.get(id)))
        .filter((p) => Boolean(p.id));
    } catch (err: unknown) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      loading.value = false;
    }
  }

  async function createBlank(name: string, brief: string) {
    const created = await createProject({ name, brief });
    await load(true);
    return created;
  }

  async function createFromStory(payload: StoryPlanRequest) {
    const res = await createStoryPlan(payload);
    await load(true);
    return res;
  }

  async function patchProject(
    id: string,
    patch: { name?: string; brief?: string; archived?: boolean; rev?: number },
  ) {
    const updated = await updateProject(id, patch);
    const idx = projects.value.findIndex((p) => p.id === id);
    if (idx >= 0) {
      projects.value[idx] = { ...projects.value[idx], ...updated };
    }
    await load(true);
    return updated;
  }

  async function removeProject(id: string, force = false) {
    const res = await deleteProject(id, force);
    projects.value = projects.value.filter((p) => p.id !== id);
    return res;
  }

  return {
    projects,
    usingState,
    loading,
    error,
    load,
    createBlank,
    createFromStory,
    patchProject,
    removeProject,
  };
});
