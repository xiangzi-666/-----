import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import {
  fetchProjectDetail,
  fetchPlan,
  fetchJobs,
  fetchJob,
  deleteScriptVersion,
  deletePlanVersion,
  deleteJob,
  type ProjectDetail,
  type PlanVersion,
  type ScriptVersion,
  type JobRecord,
} from '../api/client';

export interface NormalizedShot {
  id: string;
  index: number;
  scene: string;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  description: string;
  action: string;
  shotSize: string;
  movement: string;
  transition: string;
  events: Array<Record<string, unknown>>;
  camera: Array<Record<string, unknown>>;
}

export function extractShotsFromPlan(planRecord: PlanVersion | null): {
  fps: number;
  totalFrames: number;
  shots: NormalizedShot[];
  isDirectorPlan: boolean;
} {
  if (!planRecord) {
    return { fps: 30, totalFrames: 0, shots: [], isDirectorPlan: false };
  }
  const isDirectorPlan =
    planRecord.planFormat === 'director-plan/1' ||
    Boolean(planRecord.binding && planRecord.timeline && Array.isArray(planRecord.plan?.shots));

  if (isDirectorPlan) {
    const fps = Number(planRecord.timeline?.fps) || 30;
    const planShots = Array.isArray(planRecord.plan?.shots) ? planRecord.plan.shots : [];
    const tlShots = Array.isArray(planRecord.timeline?.shots) ? planRecord.timeline.shots : [];
    const byId = new Map(planShots.map((s) => [String(s.id ?? ''), s]));
    const binding = planRecord.binding ?? {};
    const defaultScene = Object.keys(binding.scene_map ?? {})[0] ?? 'SC1';

    let shots: NormalizedShot[] = [];
    if (tlShots.length) {
      shots = tlShots.map((tl, index) => {
        const id = String(tl.shotId ?? tl.id ?? `S${String(index + 1).padStart(2, '0')}`);
        const info = byId.get(id) ?? {};
        const startFrame = Number(tl.startFrame ?? tl.start ?? 0);
        const rawDur = Number(tl.durationFrames ?? 0);
        const endFrame = Number(tl.endFrame ?? tl.end ?? startFrame + rawDur);
        const durationFrames = Math.max(0, endFrame - startFrame);
        const events = Array.isArray(binding.event_map?.[id])
          ? (binding.event_map[id] as Array<Record<string, unknown>>)
          : [];
        const camera = Array.isArray(binding.camera_map?.[id])
          ? (binding.camera_map[id] as Array<Record<string, unknown>>)
          : [];
        return {
          id,
          index,
          scene: String(info.sceneId ?? defaultScene),
          startFrame,
          endFrame,
          durationFrames,
          startSeconds: Number((startFrame / fps).toFixed(3)),
          endSeconds: Number((endFrame / fps).toFixed(3)),
          durationSeconds: Number((durationFrames / fps).toFixed(3)),
          description: String(info.description ?? ''),
          action: String(info.action ?? ''),
          shotSize: String(info.shotSize ?? 'medium'),
          movement: String(info.movement ?? camera[0]?.action ?? 'fixed'),
          transition: String(info.transition ?? binding.transition_map?.[id] ?? 'cut'),
          events,
          camera,
        };
      });
    } else {
      let cursor = 0;
      shots = planShots.map((info, index) => {
        const id = String(info.id ?? `S${String(index + 1).padStart(2, '0')}`);
        const durationFrames = Math.max(1, Math.round((Number(info.durationSeconds) || 3) * fps));
        const startFrame = cursor;
        const endFrame = cursor + durationFrames;
        cursor = endFrame;
        const events = Array.isArray(binding.event_map?.[id])
          ? (binding.event_map[id] as Array<Record<string, unknown>>)
          : [];
        const camera = Array.isArray(binding.camera_map?.[id])
          ? (binding.camera_map[id] as Array<Record<string, unknown>>)
          : [];
        return {
          id,
          index,
          scene: String(info.sceneId ?? defaultScene),
          startFrame,
          endFrame,
          durationFrames,
          startSeconds: Number((startFrame / fps).toFixed(3)),
          endSeconds: Number((endFrame / fps).toFixed(3)),
          durationSeconds: Number((durationFrames / fps).toFixed(3)),
          description: String(info.description ?? ''),
          action: String(info.action ?? ''),
          shotSize: String(info.shotSize ?? 'medium'),
          movement: String(info.movement ?? camera[0]?.action ?? 'fixed'),
          transition: String(info.transition ?? binding.transition_map?.[id] ?? 'cut'),
          events,
          camera,
        };
      });
    }
    const totalFrames = Number(planRecord.timeline?.totalFrames) || (shots.at(-1)?.endFrame ?? 0);
    return { fps, totalFrames, shots, isDirectorPlan: true };
  }

  // Legacy DSL fallback
  const dsl = planRecord.dsl;
  const fps = Number(dsl?.project?.fps) || 30;
  const tl = Array.isArray(dsl?.timeline) ? dsl.timeline : [];
  const shots: NormalizedShot[] = tl.map((s, index) => {
    const startFrame = Number(s.start ?? 0);
    const endFrame = Number(s.end ?? startFrame);
    const durationFrames = Math.max(0, endFrame - startFrame);
    const camera = Array.isArray(s.camera) ? (s.camera as Array<Record<string, unknown>>) : [];
    const events = Array.isArray(s.events) ? (s.events as Array<Record<string, unknown>>) : [];
    return {
      id: String(s.id ?? `S${String(index + 1).padStart(2, '0')}`),
      index,
      scene: String(s.scene ?? 'SC1'),
      startFrame,
      endFrame,
      durationFrames,
      startSeconds: Number((startFrame / fps).toFixed(3)),
      endSeconds: Number((endFrame / fps).toFixed(3)),
      durationSeconds: Number((durationFrames / fps).toFixed(3)),
      description: String(s.intent ?? ''),
      action: String(s.intent ?? ''),
      shotSize: 'medium',
      movement: String(camera[0]?.action ?? 'fixed'),
      transition: 'cut',
      events,
      camera,
    };
  });
  const totalFrames = shots.at(-1)?.endFrame ?? 0;
  return { fps, totalFrames, shots, isDirectorPlan: false };
}

export const useWorkbenchStore = defineStore('workbench', () => {
  const project = ref<ProjectDetail | null>(null);
  const currentPlan = ref<PlanVersion | null>(null);
  const selectedShotId = ref<string | null>(null);
  const jobs = ref<JobRecord[]>([]);
  const activeJobId = ref<string | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);

  let pollTimer: number | null = null;
  let activeProjectId: string | null = null;

  const activeJobs = computed(() =>
    jobs.value.filter((j) => ['queued', 'running'].includes(j.status)),
  );

  const normalizedPlan = computed(() => extractShotsFromPlan(currentPlan.value));
  const shots = computed(() => normalizedPlan.value.shots);
  const selectedShot = computed(
    () => shots.value.find((s) => s.id === selectedShotId.value) ?? shots.value[0] ?? null,
  );

  async function loadProject(projectId: string, preferredPlanId?: string | null) {
    loading.value = true;
    error.value = null;
    activeProjectId = projectId;
    try {
      const [detail, projectJobs] = await Promise.all([
        fetchProjectDetail(projectId),
        fetchJobs(projectId).catch(() => [] as JobRecord[]),
      ]);
      project.value = detail;
      jobs.value = Array.isArray(projectJobs) ? projectJobs : [];

      const plans = detail.plans ?? [];
      const targetPlan =
        (preferredPlanId ? plans.find((p) => p.id === preferredPlanId) : null) ??
        (detail.activeVersionId ? plans.find((p) => p.id === detail.activeVersionId) : null) ??
        plans.find((p) => p.status === 'approved') ??
        plans[0] ??
        null;

      if (targetPlan) {
        currentPlan.value = await fetchPlan(targetPlan.id).catch(() => targetPlan);
        const extracted = extractShotsFromPlan(currentPlan.value);
        if (!extracted.shots.some((s) => s.id === selectedShotId.value)) {
          selectedShotId.value = extracted.shots[0]?.id ?? null;
        }
      } else {
        currentPlan.value = null;
        selectedShotId.value = null;
      }

      if (!activeJobId.value || !jobs.value.some((j) => j.id === activeJobId.value)) {
        const planJob = currentPlan.value
          ? jobs.value.find((j) => j.input?.planVersionId === currentPlan.value?.id)
          : null;
        activeJobId.value = planJob?.id ?? jobs.value[0]?.id ?? null;
      }
    } catch (err: unknown) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      loading.value = false;
    }
  }

  async function refreshProjectSilent() {
    if (!activeProjectId) return;
    try {
      const detail = await fetchProjectDetail(activeProjectId);
      project.value = detail;
    } catch {
      // Silent refresh
    }
  }

  async function selectPlan(planId: string) {
    const fresh = await fetchPlan(planId);
    applyPlanInPlace(fresh);
    return fresh;
  }

  function applyPlanInPlace(plan: PlanVersion) {
    currentPlan.value = plan;
    if (project.value) {
      const existing = project.value.plans ?? [];
      const idx = existing.findIndex((p) => p.id === plan.id);
      if (idx >= 0) {
        const nextPlans = [...existing];
        nextPlans[idx] = { ...nextPlans[idx], ...plan };
        project.value = { ...project.value, plans: nextPlans };
      } else {
        project.value = { ...project.value, plans: [plan, ...existing] };
      }
    }
    const extracted = extractShotsFromPlan(plan);
    if (!extracted.shots.some((s) => s.id === selectedShotId.value)) {
      selectedShotId.value = extracted.shots[0]?.id ?? null;
    }
  }

  function prependScript(script: ScriptVersion) {
    if (!project.value) return;
    const existing = project.value.scripts ?? [];
    if (!existing.some((s) => s.id === script.id)) {
      project.value = { ...project.value, scripts: [script, ...existing] };
    }
  }

  function prependJob(job: JobRecord) {
    const idx = jobs.value.findIndex((j) => j.id === job.id);
    if (idx >= 0) {
      const next = [...jobs.value];
      next[idx] = job;
      jobs.value = next;
    } else {
      jobs.value = [job, ...jobs.value];
    }
    activeJobId.value = job.id;
  }

  function selectShot(shotId: string | null) {
    selectedShotId.value = shotId;
  }

  function selectJob(jobId: string | null) {
    activeJobId.value = jobId;
  }

  async function removeScript(projectId: string, scriptId: string) {
    await deleteScriptVersion(projectId, scriptId);
    if (project.value) {
      project.value = {
        ...project.value,
        scripts: (project.value.scripts ?? []).filter((s) => s.id !== scriptId),
      };
    }
  }

  async function removePlan(planId: string) {
    const res = await deletePlanVersion(planId);
    if (project.value) {
      const nextPlans = (project.value.plans ?? []).filter((p) => p.id !== planId);
      const nextActive = res.nextActiveVersionId ?? nextPlans[0]?.id ?? null;
      project.value = {
        ...project.value,
        plans: nextPlans,
        activeVersionId: nextActive,
      };
      if (currentPlan.value?.id === planId) {
        const fallback = nextPlans.find((p) => p.id === nextActive) ?? nextPlans[0] ?? null;
        currentPlan.value = fallback ? await fetchPlan(fallback.id).catch(() => fallback) : null;
        const extracted = extractShotsFromPlan(currentPlan.value);
        selectedShotId.value = extracted.shots[0]?.id ?? null;
      }
    }
  }

  async function removeJob(jobId: string) {
    await deleteJob(jobId);
    jobs.value = jobs.value.filter((j) => j.id !== jobId);
    if (activeJobId.value === jobId) {
      activeJobId.value = jobs.value[0]?.id ?? null;
    }
  }

  async function pollSilent() {
    if (!activeProjectId) return;
    try {
      const latestJobs = await fetchJobs(activeProjectId);
      if (Array.isArray(latestJobs)) {
        const serializedPrev = JSON.stringify(
          jobs.value.map((j) => [j.id, j.status, j.updated, j.stages, j.review]),
        );
        const serializedNext = JSON.stringify(
          latestJobs.map((j) => [j.id, j.status, j.updated, j.stages, j.review]),
        );
        if (serializedPrev !== serializedNext) {
          jobs.value = latestJobs;
          if (!activeJobId.value && latestJobs[0]) {
            activeJobId.value = latestJobs[0].id;
          }
        }
      }
      if (activeJobId.value) {
        const currentTarget = jobs.value.find((j) => j.id === activeJobId.value);
        if (currentTarget && ['queued', 'running'].includes(currentTarget.status)) {
          const freshJob = await fetchJob(activeJobId.value).catch(() => null);
          if (freshJob) {
            const idx = jobs.value.findIndex((j) => j.id === freshJob.id);
            if (idx >= 0) {
              const prevSig = JSON.stringify([jobs.value[idx].status, jobs.value[idx].stages, jobs.value[idx].error]);
              const nextSig = JSON.stringify([freshJob.status, freshJob.stages, freshJob.error]);
              if (prevSig !== nextSig) {
                const next = [...jobs.value];
                next[idx] = freshJob;
                jobs.value = next;
              }
            }
          }
        }
      }
      if (
        currentPlan.value?.id &&
        (currentPlan.value.preview?.status === 'rendering' || currentPlan.value.preview?.status === 'queued')
      ) {
        const freshPlan = await fetchPlan(currentPlan.value.id);
        if (
          freshPlan.preview?.status !== currentPlan.value.preview?.status ||
          freshPlan.preview?.frames !== currentPlan.value.preview?.frames ||
          freshPlan.preview?.error !== currentPlan.value.preview?.error
        ) {
          applyPlanInPlace(freshPlan);
        }
      }
    } catch {
      // Silent background poll
    }
  }

  function startPolling(projectId: string) {
    activeProjectId = projectId;
    if (pollTimer !== null) return;
    pollTimer = window.setInterval(() => {
      void pollSilent();
    }, 3000);
  }

  function stopPolling() {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  return {
    project,
    currentPlan,
    selectedShotId,
    selectedShot,
    normalizedPlan,
    shots,
    jobs,
    activeJobId,
    loading,
    error,
    activeJobs,
    loadProject,
    refreshProjectSilent,
    selectPlan,
    applyPlanInPlace,
    prependScript,
    prependJob,
    selectShot,
    selectJob,
    removeScript,
    removePlan,
    removeJob,
    pollSilent,
    startPolling,
    stopPolling,
  };
});
