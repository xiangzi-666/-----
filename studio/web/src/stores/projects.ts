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
  type ProjectSummary,
  type StoryPlanRequest,
} from '../api/client';

export const useProjectsStore = defineStore('projects', () => {
  const projects = ref<ProjectSummary[]>([]);
  const usingState = ref(true);
  const loading = ref(false);
  const error = ref<string | null>(null);

  async function load(silent = false) {
    if (!silent) loading.value = true;
    error.value = null;
    try {
      let loadedFromState = false;
      try {
        const stateRes = await fetchProjectsState();
        projects.value = stateRes?.projects ?? [];
        usingState.value = true;
        loadedFromState = true;
      } catch (err: unknown) {
        if (err instanceof ApiError && (err.code === 'BACKEND_UNAVAILABLE' || err.code === 'NETWORK')) {
          throw err;
        }
        if (err instanceof ApiError && (err.status === 503 || err.code === 'STATE_DISABLED')) {
          usingState.value = false;
        }
      }

      if (!loadedFromState) {
        const fallback = await fetchProjects();
        projects.value = Array.isArray(fallback) ? fallback : [];
      }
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
