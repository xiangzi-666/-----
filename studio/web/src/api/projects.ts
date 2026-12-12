import { apiDelete, apiGet, apiPost, apiPut } from './http';

export interface AudioOverflowItem {
  line: number;
  position?: number;
  kind: string;
  speaker?: string | null;
  shotId?: string | null;
  recommendedFrames?: number | null;
  positionDetail?: string;
  actualDuration: number;
  available: number;
  recommendations: string[];
}

export interface JobStageInfo {
  status?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  result?: { tokens?: number; [key: string]: unknown };
  overflows?: AudioOverflowItem[];
  [key: string]: unknown;
}

export interface JobRecord {
  id: string;
  status: string;
  batch?: number;
  created?: string;
  updated?: string;
  error?: string | null;
  input?: {
    projectId?: string;
    scriptVersionId?: string;
    planVersionId?: string;
    brief?: string;
    lines?: string[];
    outputLayout?: string;
    [key: string]: unknown;
  };
  stages?: Record<string, JobStageInfo>;
  review?: Record<string, unknown>;
  models?: Record<string, { configSnapshotId?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface ScriptVersion {
  id: string;
  projectId: string;
  versionNo: number;
  title?: string;
  body: string;
  lines?: string[];
  source?: string;
  parentId?: string | null;
  createdAt?: string;
}

export interface PlanFinding {
  code?: string;
  severity?: 'error' | 'warning' | 'info' | string;
  message: string;
  path?: string;
}

export interface PlanPreviewInfo {
  status?: 'queued' | 'rendering' | 'ready' | 'failed';
  job_id?: string;
  frames?: number;
  hash?: string;
  real_godot?: boolean;
  simulated?: boolean;
  error?: string;
  updatedAt?: string;
}

export interface PlanVersion {
  id: string;
  projectId: string;
  scriptVersionId?: string | null;
  versionNo: number;
  status: string;
  source?: string;
  planOrigin?: string;
  planFormat?: string;
  parentId?: string | null;
  directorTaskId?: string | null;
  plan?: Record<string, unknown> & {
    title?: string;
    logline?: string;
    shots?: Array<Record<string, unknown>>;
    scenes?: Array<Record<string, unknown>>;
  };
  binding?: Record<string, unknown> & {
    scene_map?: Record<string, { scene_ref?: string; [key: string]: unknown }>;
    event_map?: Record<string, unknown[]>;
    camera_map?: Record<string, unknown[]>;
    transition_map?: Record<string, string>;
  };
  timeline?: Record<string, unknown> & {
    fps?: number;
    shots?: Array<Record<string, unknown>>;
  };
  dsl?: Record<string, unknown> & {
    project?: { fps?: number; title?: string };
    timeline?: Array<Record<string, unknown>>;
    scenes?: Array<Record<string, unknown>>;
  };
  dialogue?: {
    lines?: string[];
    starts?: number[];
    lineAnchors?: Array<string | null>;
    voice?: string;
    voiceMap?: Record<string, unknown>;
    voiceSample?: string;
    subtitlePolicy?: string;
  } | null;
  soundDesign?: Record<string, unknown> | null;
  validation?: { status?: string; counts?: { error?: number; warning?: number } };
  findings?: PlanFinding[];
  preview?: PlanPreviewInfo | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProjectSummary {
  id: string;
  projectId?: string;
  name: string;
  brief?: string;
  status?: string;
  businessStatus?: string;
  reviewStatus?: string;
  archived?: boolean;
  archivedAt?: string | null;
  activeVersionId?: string | null;
  latestVersionId?: string | null;
  activeVersionSource?: string | null;
  activeJobId?: string | null;
  rev?: number;
  createdAt?: string;
  updatedAt?: string;
  scriptCount?: number;
  versionCount?: number;
  planCount?: number;
  jobCount?: number;
  releasableCount?: number;
  scripts?: ScriptVersion[];
  plans?: PlanVersion[];
  jobs?: JobRecord[];
  [key: string]: unknown;
}

export interface StateProject {
  id?: string;
  projectId: string;
  name: string;
  archived?: boolean;
  status?: string;
  businessStatus?: string;
  reviewStatus?: string;
  activeVersionId?: string | null;
  latestVersionId?: string | null;
  activeVersionSource?: string | null;
  activeJobId?: string | null;
  releasableCount?: number;
  scriptCount?: number;
  versionCount?: number;
  jobCount?: number;
  latestVersion?: string | null;
  updatedAt?: string | null;
  [key: string]: unknown;
}

export interface ProjectDetail extends ProjectSummary {
  scripts: ScriptVersion[];
  plans: PlanVersion[];
  jobs: JobRecord[];
}

export interface StoryPlanRequest {
  projectId?: string;
  title?: string;
  brief?: string;
  script: string;
  planningMode?: 'ai' | 'deterministic';
  modelOverride?: { modelId: string; reasoningEffort?: string | null };
  durationTargetSeconds?: { min: number; max: number };
  autoApprove?: boolean;
  autoPreview?: boolean;
}

export interface StoryPlanResponse {
  project: ProjectSummary;
  script: ScriptVersion;
  plan: PlanVersion;
  matchedAssets?: {
    scene?: unknown;
    characters?: unknown[];
    props?: unknown[];
    fallbackUsed?: boolean;
    fallback?: { sceneFallback?: boolean; characterFallback?: boolean };
  };
  assetWarnings?: string[];
  planningModeUsed?: string;
}

export interface VoicePresetItem {
  id: string;
  label: string;
  instruction: string;
  defaultSpeed?: number;
}

export interface AudioVoicesCapabilities {
  engine: string;
  endpoint: string;
  speedRange: { min: number; max: number; step: number };
  supportsInstruction: boolean;
  supportsReferenceAudio: boolean;
  perCharacterConsistent: boolean;
  presets: VoicePresetItem[];
  [key: string]: unknown;
}

export interface AudioPreviewRequest {
  text: string;
  instruction?: string;
  speed?: number;
  voiceId?: string;
  voiceSampleId?: string | null;
  format?: 'json' | 'wav';
}

export interface AudioPreviewResponse {
  ok: boolean;
  durationSec: number;
  sampleRate: number;
  bytes: number;
  mime: string;
  audioBase64: string;
  fromCache?: boolean;
  model?: string | null;
}

export interface RecommendedShotExtension {
  shotId: string;
  currentFrames: number | null;
  recommendedFrames: number;
  deltaFrames: number | null;
  lines: number[];
}

export interface CheckPlanAudioResponse {
  ok: boolean;
  planId: string;
  totalDurationSec: number;
  fps: number;
  lineCount: number;
  cues: Array<Record<string, unknown>>;
  takes: Array<Record<string, unknown>>;
  overflows: AudioOverflowItem[];
  recommendedExtensions: RecommendedShotExtension[];
  issues: Array<Record<string, unknown>>;
  recommendations: string[];
}

export interface ExtendPlanForAudioResponse {
  ok: boolean;
  extended: boolean;
  parentPlanId?: string;
  plan: PlanVersion;
  extensions: RecommendedShotExtension[];
  editSummary?: string;
  message?: string;
}

export interface PreviewManifest {
  dir?: string;
  frames?: number;
  width?: number;
  height?: number;
  fps?: number;
  hash?: string;
  [key: string]: unknown;
}

export interface AudioJobSummary {
  jobId: string;
  audio?: {
    lines?: Array<Record<string, unknown>>;
    cues?: Array<Record<string, unknown>>;
    issues?: Array<Record<string, unknown>>;
    overflows?: Array<Record<string, unknown>>;
    duration?: number;
    [key: string]: unknown;
  };
  voices?: Record<string, unknown>;
}

export interface DirectorTaskEntry {
  id: string;
  state: string;
  title?: string;
  instruction?: string;
  createdAt?: string;
  updatedAt?: string;
  error?: string;
  [key: string]: unknown;
}

export interface ReviewShot {
  id: string;
  index: number;
  scene?: string | null;
  intent?: string | null;
  description?: string;
  action?: string;
  shotSize?: string;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
  timeStart: number;
  timeEnd: number;
  camera?: Array<Record<string, unknown>>;
  events?: Array<Record<string, unknown>>;
  contentHash?: string;
  annotationCount?: number;
  blockerCount?: number;
  reworkRole?: 'target' | 'shifted' | null;
}

export interface ReviewAnnotation {
  id: string;
  text: string;
  category: string;
  severity: 'blocker' | 'major' | 'minor' | 'info' | string;
  timeSeconds: number;
  frame: number;
  shotId?: string | null;
  author?: string;
  createdAt?: string;
  resolved?: boolean;
  resolvedAt?: string;
  stale?: boolean;
}

export interface ReviewQueueItem {
  jobId: string;
  projectId: string | null;
  projectName: string | null;
  versionId: string | null;
  versionLabel: string | null;
  businessStatus: string;
  batch: number;
  techStatus: string;
  technicalLabel: string;
  artStatus: string;
  humanStatus: string;
  humanAuthority: string;
  humanBound?: boolean;
  releaseEligible: boolean;
  final?: { sha256: string; bytes: number; url: string; [key: string]: unknown } | null;
  annotationCount: number;
  blockerCount: number;
  latestDecision?: { decision: string; at: string } | null;
  updatedAt?: string;
  createdAt?: string;
}

export interface ReviewDeskData {
  schema?: string;
  job: {
    id: string;
    status: string;
    businessStatus?: string;
    batch: number;
    created?: string;
    updated?: string;
    error?: string | null;
    errorCode?: string | null;
    [key: string]: unknown;
  };
  refs: {
    projectId: string | null;
    projectName: string | null;
    scriptVersionId?: string | null;
    versionId: string | null;
    versionNo: number | null;
    versionLabel: string | null;
    directorTaskId?: string | null;
  };
  artifact: {
    url: string;
    sha256: string;
    bytes: number;
    mtime?: string;
    batch?: number;
    reviewSha256?: string | null;
    matchesReview?: boolean | null;
  } | null;
  technical: {
    status: string;
    label: string;
    authority: string;
    executed?: boolean;
    executedAt?: string | null;
    summary?: string | null;
    checks?: Array<{ id?: string; status: string; detail?: string }>;
    issues?: Array<Record<string, unknown>>;
    notes?: string[];
    semantic?: { status?: string | null; countsAsMultimodal?: boolean; label?: string };
    [key: string]: unknown;
  };
  artistic: {
    status: string;
    label: string;
    authority: string;
    summary?: string | null;
    semantic?: { status?: string | null; countsAsMultimodal?: boolean; label?: string };
    scores?: Record<string, number | { score: number; comment?: string; anchor?: string }> | null;
    scoreDetails?: Record<string, { score: number; comment?: string; anchor?: string }> | null;
    weighted?: number | null;
    issues?: Array<Record<string, unknown>>;
    [key: string]: unknown;
  };
  human: {
    status: string;
    authority: string;
    taskId?: string | null;
    bound?: boolean;
    decidedAt?: string | null;
    by?: string | null;
    notes?: string | null;
    artifact?: { sha256?: string; batch?: number } | null;
    conflicts?: Array<Record<string, unknown>>;
  };
  release: {
    eligible: boolean;
    studioEligible?: boolean;
    blockers: string[];
    exportAllowed: boolean;
    publishAllowed?: boolean;
    publishReason?: string;
    note?: string;
  };
  plan: {
    id: string;
    versionNo: number;
    status: string;
    parentId?: string | null;
    dslSha256?: string | null;
    title?: string | null;
    rework?: Record<string, unknown> | null;
  } | null;
  parentVersion?: { id: string; versionNo: number; status: string } | null;
  childVersions?: Array<{ id: string; versionNo: number; status: string; targetShotId?: string | null }>;
  shots: ReviewShot[];
  annotations: ReviewAnnotation[];
  decisions: Array<Record<string, unknown>>;
  exports: Array<{
    exportId: string;
    exportKind?: string;
    draft?: boolean;
    approved?: boolean;
    exportedAt?: string;
    file?: string;
    download?: string;
    stale?: boolean;
    artifact?: { sha256?: string; bytes?: number };
    [key: string]: unknown;
  }>;
  capabilities?: { notes?: string[]; [key: string]: unknown };
}

export interface ReviewCompareResult {
  parent: { id: string; versionNo: number; status: string; jobs?: Array<Record<string, unknown> | null> };
  child: { id: string; versionNo: number; status: string; jobs?: Array<Record<string, unknown> | null> };
  targetShotId?: string | null;
  rework?: Record<string, unknown> | null;
  shots: Array<{
    id: string;
    index: number;
    parent: { startFrame: number; endFrame: number; durationFrames: number; contentHash?: string } | null;
    child: { startFrame: number; endFrame: number; durationFrames: number; contentHash?: string };
    startDelta: number | null;
    durationDelta: number | null;
    contentChanged: boolean;
    role: string;
  }>;
  summary: {
    frameDelta: number;
    contentChanged: string[];
    shifted: string[];
    otherShotsUnchanged?: boolean | null;
    parentUntouched?: boolean;
  };
}

export const fetchProjectsState = (signal?: AbortSignal) =>
  apiGet<{ projects: StateProject[]; schemaVersion?: string }>('/api/state/projects', signal);

export const fetchProjects = (signal?: AbortSignal) =>
  apiGet<ProjectSummary[]>('/api/projects', signal);

export const fetchProjectDetail = (id: string, signal?: AbortSignal) =>
  apiGet<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}`, signal);

export const createProject = (payload: { name: string; brief?: string }) =>
  apiPost<ProjectSummary>('/api/projects', payload);

export const updateProject = (
  id: string,
  payload: { name?: string; brief?: string; archived?: boolean; rev?: number },
) => apiPut<ProjectSummary>(`/api/projects/${encodeURIComponent(id)}`, payload);

export const deleteProject = (id: string, force = false) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string; counts?: Record<string, number> }>(
    `/api/projects/${encodeURIComponent(id)}${force ? '?force=1' : ''}`,
  );

export const createScriptVersion = (
  projectId: string,
  payload: { title: string; body: string; source?: string; parentId?: string | null },
) => apiPost<ScriptVersion>(`/api/projects/${encodeURIComponent(projectId)}/scripts`, payload);

export const deleteScriptVersion = (projectId: string, scriptId: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string }>(
    `/api/projects/${encodeURIComponent(projectId)}/scripts/${encodeURIComponent(scriptId)}`,
  );

export const setActiveProjectVersion = (projectId: string, versionId: string) =>
  apiPut(`/api/projects/${encodeURIComponent(projectId)}/active-version`, { versionId });

export const createStoryPlan = (payload: StoryPlanRequest) =>
  apiPost<StoryPlanResponse>('/api/plans/story', payload);

export const fetchPlan = (planId: string, signal?: AbortSignal) =>
  apiGet<PlanVersion>(`/api/plans/${encodeURIComponent(planId)}`, signal);

export const updatePlan = (planId: string, payload: Record<string, unknown>) =>
  apiPut<PlanVersion>(`/api/plans/${encodeURIComponent(planId)}`, payload);

export const deletePlanVersion = (planId: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string; nextActiveVersionId?: string | null }>(
    `/api/plans/${encodeURIComponent(planId)}`,
  );

export const validatePlan = (planId: string) =>
  apiPost<{ status: string; counts?: { error?: number; warning?: number }; findings?: PlanFinding[] }>(
    `/api/plans/${encodeURIComponent(planId)}/validate`,
    {},
  );

export const editPlan = (planId: string, payload: Record<string, unknown>) =>
  apiPost<PlanVersion>(`/api/plans/${encodeURIComponent(planId)}/edit`, payload);

export const generatePlan = (payload: Record<string, unknown>) =>
  apiPost<PlanVersion>('/api/plans/generate', payload);

export const createManualPlan = (payload: Record<string, unknown>) =>
  apiPost<PlanVersion>('/api/plans/manual', payload);

export const createPlanRecord = (payload: Record<string, unknown>) =>
  apiPost<PlanVersion>('/api/plans', payload);

export const triggerPlanPreview = (planId: string) =>
  apiPost<{ status: string; previewJobId?: string }>(`/api/plans/${encodeURIComponent(planId)}/preview`, {});

export const fetchReviewQueue = (projectId?: string, signal?: AbortSignal) =>
  apiGet<{ items: ReviewQueueItem[]; count?: number; generatedAt?: string }>(
    projectId ? `/api/review/queue?projectId=${encodeURIComponent(projectId)}` : '/api/review/queue',
    signal,
  );

export const fetchReviewDesk = (jobId: string, signal?: AbortSignal) =>
  apiGet<ReviewDeskData>(`/api/review/jobs/${encodeURIComponent(jobId)}`, signal);

export const fetchPlanDiff = (planId: string, signal?: AbortSignal) =>
  apiGet<{ added?: string[]; removed?: string[]; changed?: string[]; note?: string }>(
    `/api/plans/${encodeURIComponent(planId)}/diff`,
    signal,
  );

export const fetchVersionState = (planId: string, signal?: AbortSignal) =>
  apiGet<Record<string, unknown>>(`/api/state/versions/${encodeURIComponent(planId)}`, signal);

export const fetchPreviewManifest = (jobId: string, signal?: AbortSignal) =>
  apiGet<PreviewManifest>(`/api/preview/${encodeURIComponent(jobId)}/manifest`, signal);

export const fetchAudioVoices = (signal?: AbortSignal) =>
  apiGet<AudioVoicesCapabilities>('/api/audio/voices', signal);

export const fetchAudioLibrary = (signal?: AbortSignal) =>
  apiGet<{ items: Array<Record<string, unknown>> }>('/api/audio/library', signal);

export const fetchAudioJob = (jobId: string, signal?: AbortSignal) =>
  apiGet<AudioJobSummary>(`/api/audio/jobs/${encodeURIComponent(jobId)}`, signal);

export const previewAudio = (payload: AudioPreviewRequest) =>
  apiPost<AudioPreviewResponse>('/api/audio/preview', payload);

export const checkPlanAudio = (planId: string, payload: Record<string, unknown> = {}) =>
  apiPost<CheckPlanAudioResponse>(`/api/plans/${encodeURIComponent(planId)}/check-audio`, payload);

export const extendPlanForAudio = (planId: string, payload: Record<string, unknown> = {}) =>
  apiPost<ExtendPlanForAudioResponse>(`/api/plans/${encodeURIComponent(planId)}/extend-for-audio`, payload);

export const savePlanAudio = (
  planId: string,
  payload: { dialogue?: Record<string, unknown>; soundDesign?: Record<string, unknown> | null; rev?: number },
) => apiPut<PlanVersion>(`/api/plans/${encodeURIComponent(planId)}`, payload);

export const fetchDirectorTasks = (limit = 10, signal?: AbortSignal) =>
  apiGet<{ tasks?: DirectorTaskEntry[]; items?: DirectorTaskEntry[] }>(
    `/api/director/tasks?limit=${limit}`,
    signal,
  );

export const createDirectorTask = (payload: Record<string, unknown>) =>
  apiPost<{ task: DirectorTaskEntry }>('/api/director/tasks', payload);

export const fetchDirectorTask = (taskId: string, signal?: AbortSignal) =>
  apiGet<{ task: DirectorTaskEntry }>(`/api/director/tasks/${encodeURIComponent(taskId)}`, signal);

export const fetchDirectorTaskEvents = (taskId: string, signal?: AbortSignal) =>
  apiGet<{ events?: Array<Record<string, unknown>> }>(
    `/api/director/tasks/${encodeURIComponent(taskId)}/events`,
    signal,
  );

export const importPlanFromDirector = (payload: {
  directorTaskId: string;
  projectId: string;
  scriptVersionId?: string | null;
  parentPlanId?: string | null;
}) => apiPost<PlanVersion>('/api/plans/from-director', payload);

export const addReviewAnnotation = (
  jobId: string,
  payload: {
    timeSeconds?: number;
    frame?: number;
    text: string;
    category?: string;
    severity?: string;
    shotId?: string;
    author?: string;
  },
) =>
  apiPost<{ annotation: ReviewAnnotation; desk: ReviewDeskData }>(
    `/api/review/jobs/${encodeURIComponent(jobId)}/annotations`,
    payload,
  );

export const resolveReviewAnnotation = (
  jobId: string,
  annotationId: string,
  payload: { resolved?: boolean; author?: string; note?: string } = { resolved: true },
) =>
  apiPost<{ annotation: ReviewAnnotation; desk: ReviewDeskData }>(
    `/api/review/jobs/${encodeURIComponent(jobId)}/annotations/${encodeURIComponent(annotationId)}/resolve`,
    payload,
  );

export const submitReviewDecision = (
  jobId: string,
  payload: {
    decision: 'approved' | 'rejected';
    notes?: string;
    author?: string;
    acknowledgeBlockers?: boolean;
    localOffline?: boolean;
  },
) =>
  apiPost<{ decision: Record<string, unknown>; desk: ReviewDeskData }>(
    `/api/review/jobs/${encodeURIComponent(jobId)}/decision`,
    payload,
  );

export const submitReviewRework = (
  jobId: string,
  payload: {
    shotId: string;
    changes?: Record<string, unknown>;
    audioChanges?: Record<string, unknown>;
    instruction?: string;
    mode?: 'manual' | 'director' | 'auto';
    author?: string;
  },
) =>
  apiPost<{
    plan?: PlanVersion;
    report?: Record<string, unknown>;
    reused?: boolean;
    pending?: boolean;
    task?: { id: string; state?: string };
    note?: string;
    desk: ReviewDeskData;
  }>(`/api/review/jobs/${encodeURIComponent(jobId)}/rework`, payload);

export const compareReviewVersion = (planId: string, signal?: AbortSignal) =>
  apiGet<ReviewCompareResult>(`/api/review/versions/${encodeURIComponent(planId)}/compare`, signal);

export const produceReviewPlan = (
  planId: string,
  payload: { parentJobId?: string; author?: string } = {},
) =>
  apiPost<{ job: Record<string, unknown>; desk: ReviewDeskData }>(
    `/api/review/plans/${encodeURIComponent(planId)}/produce`,
    payload,
  );

export const exportReviewFinal = (
  jobId: string,
  payload: { mode?: 'approved' | 'draft'; author?: string; includeScript?: boolean; includePlan?: boolean } = {},
) =>
  apiPost<{
    export?: { exportId: string; download?: string; file?: string; [key: string]: unknown };
    receipt?: { exportId: string; file?: string; [key: string]: unknown };
    downloadUrl?: string;
    desk: ReviewDeskData;
  }>(`/api/review/jobs/${encodeURIComponent(jobId)}/export`, payload);
