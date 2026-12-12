export class ApiError extends Error {
  status: number;
  code: string;
  payload: unknown;

  constructor(message: string, status = 0, code = '', payload: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export async function apiRequest<T = unknown>(
  method: HttpMethod,
  path: string,
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const isMutating = !['GET', 'HEAD'].includes(method);
  const hasBody = data !== undefined && isMutating;

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        ...(isMutating ? { 'x-studio-request': '1' } : {}),
      },
      body: hasBody ? JSON.stringify(data) : undefined,
      signal,
    });
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(
      '无法连接工作台服务（127.0.0.1:8787）。请确认本地服务已启动（stack.ps1 up 或 Start-Studio.ps1）。',
      0,
      'NETWORK',
    );
  }

  if (!res.ok) {
    const contentType = res.headers.get('content-type') ?? '';
    let payload: Record<string, unknown> | null = null;
    let fallbackText = '';
    if (contentType.includes('application/json')) {
      payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    } else {
      const rawText = await res.text().catch(() => '');
      try {
        payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
      } catch {
        fallbackText = rawText.slice(0, 300).trim();
      }
    }

    const rawErr = payload?.error;
    const rawObj = typeof rawErr === 'object' && rawErr !== null ? (rawErr as Record<string, unknown>) : null;
    const message =
      typeof rawErr === 'string'
        ? rawErr
        : typeof rawObj?.message === 'string'
          ? rawObj.message
          : typeof payload?.message === 'string'
            ? payload.message
            : fallbackText || `请求失败（HTTP ${res.status}）`;

    const code =
      typeof payload?.code === 'string'
        ? payload.code
        : typeof rawObj?.code === 'string'
          ? rawObj.code
          : '';

    const backendDown = res.status === 503 && !/读模型|legacy/.test(String(message));
    throw new ApiError(
      code ? `${message}（${code}）` : message,
      res.status,
      backendDown ? 'BACKEND_UNAVAILABLE' : code,
      payload,
    );
  }

  if (res.status === 204) {
    return null as T;
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json') || contentType === '') {
    return (await res.json().catch(() => null)) as T;
  }
  return (await res.blob()) as unknown as T;
}

export const apiGet = <T = unknown>(path: string, signal?: AbortSignal) =>
  apiRequest<T>('GET', path, undefined, signal);
export const apiPost = <T = unknown>(path: string, data: unknown = {}, signal?: AbortSignal) =>
  apiRequest<T>('POST', path, data, signal);
export const apiPut = <T = unknown>(path: string, data: unknown = {}, signal?: AbortSignal) =>
  apiRequest<T>('PUT', path, data, signal);
export const apiPatch = <T = unknown>(path: string, data: unknown = {}, signal?: AbortSignal) =>
  apiRequest<T>('PATCH', path, data, signal);
export const apiDelete = <T = unknown>(path: string, signal?: AbortSignal) =>
  apiRequest<T>('DELETE', path, undefined, signal);

/* ==================== Shared Types ==================== */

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
  matchedAssets?: { scene?: unknown; characters?: unknown[]; props?: unknown[] };
  planningModeUsed?: string;
}

export interface AssetAction {
  id: string;
  name?: string;
  frames?: number;
  fps?: number;
  loop?: boolean;
  contactFrame?: number | null;
}

export interface AssetAvailability {
  state?: string;
  executable?: boolean;
  canUseInProduction?: boolean;
  reasons?: string[];
}

export interface ResourceItem {
  id: string;
  ref?: string;
  name: string;
  displayName?: string;
  kind?: string;
  kindLabel?: string;
  category?: string;
  suffix?: string;
  version?: string | number | null;
  notes?: string;
  tags?: string[];
  archived?: boolean;
  production?: boolean;
  customAsset?: boolean;
  uploaded?: boolean;
  voiceAllowed?: boolean;
  reviewStatus?: string;
  thumbnail?: string | null;
  preview?: { thumbnail?: string | null };
  availability?: AssetAvailability;
  actions?: AssetAction[];
  states?: string[];
  sha256?: string;
  hash?: {
    content?: string;
    descriptor?: string;
    descriptorVerified?: boolean;
  };
  source?: { state?: string; text?: string };
  license?: { state?: string; spdx?: string; text?: string };
  compatibility?: {
    canvas?: { width: number; height: number };
    anchor?: { anchor?: string };
  };
  review?: { state?: string; reviewedAt?: string };
  legacy?: { missing?: string[] };
  descriptor?: { state?: string; schema?: string };
  descriptorExcerpt?: unknown;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface ModelCapabilities {
  text?: boolean;
  tools?: boolean | null;
  structuredOutput?: boolean | null;
  imageInput?: boolean | null;
  videoInput?: boolean | null;
  [key: string]: unknown;
}

export interface CapabilityMatrixItem {
  key?: string;
  label: string;
  declared: boolean | null;
  probeable?: boolean;
  status: string;
  statusLabel: string;
}

export interface ModelPoolEntry {
  id: string;
  providerId: string;
  providerName?: string;
  providerEnabled?: boolean;
  provider?: { name?: string };
  displayName?: string;
  providerModelName?: string;
  modelName?: string;
  category?: string;
  available?: boolean;
  enabled?: boolean;
  contextWindowTokens?: number | null;
  maxOutputTokens?: number | null;
  doubao?: {
    cliModelId?: string;
    efforts?: string[];
    defaultEffort?: string;
  } | null;
  efforts?: {
    supported: boolean;
    levels: string[];
    defaultLevel: string | null;
  };
  paramSupport?: {
    reasoningEffort?: boolean;
    efforts?: string[];
    defaultEffort?: string;
  };
  params?: {
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    timeoutMs?: number;
    retries?: number;
  };
  capabilities?: ModelCapabilities;
  boundRoles?: Array<{ agentKey: string; label: string; wired?: boolean }>;
  pool?: {
    probe?: {
      state?: string;
      testedAt?: string;
      reasons?: string[];
    };
    summary?: {
      verified: number;
      unsupported: number;
    };
    items?: CapabilityMatrixItem[];
  };
}

export interface ProviderEntry {
  id: string;
  name: string;
  kind?: string;
  protocol: string;
  baseUrl?: string;
  enabled: boolean;
  archived?: boolean;
  note?: string;
  keyLast4?: string;
  credential?: { configured?: boolean; last4?: string };
  connection?: {
    status?: string;
    modelsCount?: number;
    checkedAt?: string;
    error?: string;
  };
  cli?: { version?: string; accountHint?: string };
}

export interface AgentBindingEntry {
  id?: string;
  agentKey: string;
  label?: string;
  modelId: string | null;
  modelName?: string | null;
  providerName?: string | null;
  enabled?: boolean;
  ready?: boolean;
  wired?: boolean;
  wiring?: string;
  roleCategory?: 'live' | 'extended' | string;
  status?: string;
  effectiveEffort?: string | null;
  activeStrategy?: string | null;
  reasons?: string[];
  params?: Record<string, unknown>;
  budget?: { maxCalls?: number | null; maxTokens?: number | null } | null;
  probe?: { state?: string };
}

export interface ModelPoolPayload {
  providers: ProviderEntry[];
  models: ModelPoolEntry[];
  roles: Record<string, AgentBindingEntry>;
  stats?: {
    providers?: number;
    models?: number;
    available?: number;
    verified?: number;
    pending?: number;
    readyRoles?: number;
  };
  doubaoCli?: {
    connected?: boolean;
    modelCount?: number;
    cli?: { version?: string };
    catalogSync?: { lastSuccessAt?: string };
    connection?: { error?: string };
  };
  usage?: {
    aggregate?: {
      calls?: number;
      modelCalls?: number;
      totalTokens?: number | null;
      costUsd?: number | null;
      unknownTokenRows?: number;
    };
    rows?: Array<{
      agentRole?: string;
      agentKey?: string;
      providerModelName?: string;
      modelName?: string;
      providerName?: string;
      calls?: number;
      totalTokens?: number | null;
      recordedAt?: string;
    }>;
  };
}

export interface HealthEntry {
  name: string;
  ready: boolean;
  state: string;
  latencyMs?: number;
  detail?: string;
}

export interface HealthLayers {
  ready: boolean;
  layers?: {
    host?: boolean;
    container?: boolean;
    not_configured?: boolean;
  };
}

export interface ExecutionAdapterInfo {
  id: string;
  label: string;
  status: string;
  semantics: string;
  protocols?: string[];
}

export interface MigrationReport {
  inventory?: { providers?: number; models?: number; bindings?: number };
  plan?: unknown[];
}

export interface StateMetaInfo {
  schemaVersion?: string;
  enabled?: boolean;
  testPipeline?: boolean;
  authority?: Record<string, unknown>;
  entities?: string[];
}

export interface VoiceSettingInfo {
  url?: string;
  model?: string;
  configured?: boolean;
}

/* ==================== Projects API ==================== */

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

/* ==================== Workbench / Plans / Jobs / Review API (shared with M1.3) ==================== */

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

export const fetchJobs = (projectId?: string, signal?: AbortSignal) =>
  apiGet<JobRecord[]>(
    projectId ? `/api/jobs?projectId=${encodeURIComponent(projectId)}` : '/api/jobs',
    signal,
  );

export const fetchJob = (jobId: string, signal?: AbortSignal) =>
  apiGet<JobRecord>(`/api/jobs/${encodeURIComponent(jobId)}`, signal);

export const createJob = (payload: Record<string, unknown>) =>
  apiPost<JobRecord>('/api/jobs', payload);

export const cancelJob = (jobId: string) =>
  apiPost(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {});

export const retryJob = (jobId: string) =>
  apiPost(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {});

export const deleteJob = (jobId: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string }>(`/api/jobs/${encodeURIComponent(jobId)}`);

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

export const fetchJobState = (jobId: string, signal?: AbortSignal) =>
  apiGet<Record<string, unknown>>(`/api/state/jobs/${encodeURIComponent(jobId)}`, signal);

export const fetchJobObservability = (jobId: string, signal?: AbortSignal) =>
  apiGet<Record<string, unknown>>(`/api/observability/jobs/${encodeURIComponent(jobId)}`, signal);

export const fetchJobFiles = (jobId: string, signal?: AbortSignal) =>
  apiGet<string[]>(`/api/jobs/${encodeURIComponent(jobId)}/files`, signal);

export const fetchPreviewManifest = (jobId: string, signal?: AbortSignal) =>
  apiGet<PreviewManifest>(`/api/preview/${encodeURIComponent(jobId)}/manifest`, signal);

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

/* ==================== Assets API ==================== */

export const fetchResources = (include: 'all' | 'production' = 'all', signal?: AbortSignal) =>
  apiGet<ResourceItem[]>(`/api/resources?include=${include}`, signal);

export const fetchResourceDetail = (id: string, signal?: AbortSignal) =>
  apiGet<ResourceItem>(`/api/resources/${encodeURIComponent(id)}?meta=1`, signal);

export const uploadResource = (payload: {
  filename: string;
  base64: string;
  name?: string;
  kind?: string;
  category?: string;
  notes?: string;
  voiceAllowed?: boolean;
  registerForReview?: boolean;
}) => apiPost<ResourceItem>('/api/resources', payload);

export const updateResource = (
  id: string,
  payload: {
    name?: string;
    notes?: string;
    archived?: boolean;
    voiceAllowed?: boolean;
    kind?: string;
    category?: string;
    tags?: string[];
    reviewStatus?: string;
  },
) => apiPost<ResourceItem>(`/api/resources/${encodeURIComponent(id)}`, payload);

export const registerResource = (
  id: string,
  payload: { reviewStatus?: string; category?: string; notes?: string; name?: string } = {},
) => apiPost<ResourceItem>(`/api/resources/${encodeURIComponent(id)}/register`, payload);

export const deleteResource = (id: string, options: { soft?: boolean } = {}) =>
  apiDelete<{ ok: boolean; deleted?: boolean; archived?: boolean; softDeleted?: boolean; id: string }>(
    `/api/resources/${encodeURIComponent(id)}${options.soft ? '?soft=1' : ''}`,
  );

export interface EngineCapabilityEntry {
  id: string;
  status: string;
  params?: Record<string, unknown>;
  ranges?: Record<string, unknown>;
  limits?: string[];
  ir?: string;
  evidence?: string[];
}

export interface EngineCapabilitiesPayload {
  available: boolean;
  schema: string | null;
  contractVersion: string | null;
  status?: string | null;
  verified: EngineCapabilityEntry[];
  limited: EngineCapabilityEntry[];
  unsupported: string[];
  canvas?: { width: number; height: number; fps: number; groundY?: number } | null;
  defaults?: Record<string, unknown> | null;
  notes?: string[];
  raw?: Record<string, unknown> | null;
}

export interface AssetDescriptorValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  normalized: Record<string, unknown> | null;
}

export interface CustomDescriptorDraftResponse {
  descriptor: Record<string, unknown>;
  validation: AssetDescriptorValidation;
  source: 'asset_generator_model' | 'deterministic_template' | string;
  modelEvaluated: boolean;
  modelInfo?: {
    agentRole?: string;
    modelId?: string | null;
    modelName?: string | null;
    providerName?: string | null;
  } | null;
  modelStatus?: {
    ready?: boolean;
    code?: string;
    message?: string;
    fallback?: boolean;
  } | null;
}

export interface RegisterCustomAssetPayload {
  descriptor: Record<string, unknown>;
  spriteBase64?: string | null;
  spriteFilename?: string;
  approved?: boolean;
  allowNoSprite?: boolean;
}

export interface RegisterCustomAssetResponse {
  ref: string;
  entry: Record<string, unknown>;
  descriptor: Record<string, unknown>;
  validation: AssetDescriptorValidation;
  view: ResourceItem;
  catalogPath: string;
  descriptorPath: string;
  spritePath: string | null;
}

export const fetchEngineCapabilities = (signal?: AbortSignal) =>
  apiGet<EngineCapabilitiesPayload>('/api/engine/capabilities', signal);

export const validateCustomAssetDescriptor = (descriptor: unknown) =>
  apiPost<AssetDescriptorValidation>('/api/resources/custom/validate', { descriptor });

export const draftCustomAssetDescriptor = (payload: {
  name: string;
  kind: 'character' | 'scene' | 'prop';
  slug?: string;
  prompt?: string;
  requireModel?: boolean;
}) => apiPost<CustomDescriptorDraftResponse>('/api/resources/custom/draft', payload);

export const registerCustomAsset = (payload: RegisterCustomAssetPayload) =>
  apiPost<RegisterCustomAssetResponse>('/api/resources/custom', payload);

/* ==================== Settings, Model Pool & Diagnostics API ==================== */

export const fetchModelPool = (signal?: AbortSignal) =>
  apiGet<ModelPoolPayload>('/api/model-pool', signal);

export const syncModelPool = () =>
  apiPost<{ count: number; created: unknown[]; unavailable: unknown[] }>('/api/model-pool/sync', {});

export const previewModelConfig = (query: Record<string, string>, signal?: AbortSignal) => {
  const qs = new URLSearchParams(query).toString();
  return apiGet<Record<string, unknown>>(`/api/model-config/preview?${qs}`, signal);
};

export const fetchProviders = (signal?: AbortSignal) =>
  apiGet<ProviderEntry[]>('/api/providers', signal);

export const createProvider = (payload: Record<string, unknown>) =>
  apiPost<ProviderEntry>('/api/providers', payload);

export const updateProvider = (id: string, payload: Record<string, unknown>) =>
  apiPut<ProviderEntry>(`/api/providers/${encodeURIComponent(id)}`, payload);

export const deleteProvider = (id: string) =>
  apiDelete(`/api/providers/${encodeURIComponent(id)}`);

export const testProvider = (id: string) =>
  apiPost<{ ok: boolean; modelsCount?: number; error?: string; status?: string }>(
    `/api/providers/${encodeURIComponent(id)}/test`,
    {},
  );

export const syncProviderModels = (id: string, defaultRole = 'reviewer') =>
  apiPost<{ created: unknown[]; updated: unknown[]; missing?: unknown[] }>(
    `/api/providers/${encodeURIComponent(id)}/models/sync`,
    { defaultRole },
  );

export const updateModel = (id: string, payload: Record<string, unknown>) =>
  apiPut<ModelPoolEntry>(`/api/models/${encodeURIComponent(id)}`, payload);

export const deleteModel = (id: string) =>
  apiDelete(`/api/models/${encodeURIComponent(id)}`);

export const testModel = (id: string, payload: Record<string, unknown> = {}) =>
  apiPost<{ probe?: { ok?: boolean } }>(`/api/models/${encodeURIComponent(id)}/test`, payload);

export const testModelMcp = (id: string, payload: Record<string, unknown> = {}) =>
  apiPost<{ directorProbe?: { capabilities?: Record<string, boolean> } }>(
    `/api/models/${encodeURIComponent(id)}/mcp-test`,
    payload,
  );

export const fetchAgentBindings = (signal?: AbortSignal) =>
  apiGet<Record<string, AgentBindingEntry>>('/api/agent-bindings', signal);

export const updateAgentBinding = (agentKey: string, payload: Record<string, unknown>) =>
  apiPut<{ ready?: boolean; [key: string]: unknown }>(
    `/api/agent-bindings/${encodeURIComponent(agentKey)}`,
    payload,
  );

export const fetchModelReadiness = (signal?: AbortSignal) =>
  apiGet<Record<string, unknown>>('/api/model-readiness', signal);

export const fetchUsage = (signal?: AbortSignal) =>
  apiGet<ModelPoolPayload['usage']>('/api/usage', signal);

export const connectDoubaoCli = () =>
  apiPost<{ sync: { created: unknown[]; updated: unknown[] } }>('/api/doubao-cli/connect', {});

export const refreshDoubaoCli = () =>
  apiPost<{ sync: { created: unknown[]; updated: unknown[] } }>('/api/doubao-cli/refresh', {});

export const fetchHealth = (signal?: AbortSignal) =>
  apiGet<HealthEntry[]>('/api/health', signal);

export const fetchHealthLayers = (signal?: AbortSignal) =>
  apiGet<HealthLayers>('/api/health/layers', signal);

export const fetchExecutionAdapters = (signal?: AbortSignal) =>
  apiGet<{ adapters: ExecutionAdapterInfo[]; note?: string }>('/api/execution/adapters', signal);

export const fetchMigrationReport = (signal?: AbortSignal) =>
  apiGet<MigrationReport>('/api/model-migration/report', signal);

export const applyMigration = (payload: { dryRun: boolean; apply?: boolean; applyBindings?: boolean }) =>
  apiPost<{
    plan?: unknown[];
    createdProviders?: unknown[];
    createdModels?: unknown[];
    bindingsCreated?: unknown[];
  }>('/api/model-migration/apply', payload);

export const fetchStateMeta = (signal?: AbortSignal) =>
  apiGet<StateMetaInfo>('/api/state/meta', signal);

export const fetchGitStatus = (signal?: AbortSignal) =>
  apiGet<{ status?: string; history?: string; diff?: string }>('/api/git', signal);

export const commitGit = (payload: { message: string; files: string[]; author?: string; email?: string }) =>
  apiPost<{ commit?: string }>('/api/git', payload);

export const exportGit = () =>
  apiPost<{ files: string[] }>('/api/git/export', {});

export const fetchLegacySettings = (signal?: AbortSignal) =>
  apiGet<{ voice?: VoiceSettingInfo; director?: unknown; reviewer?: unknown }>('/api/settings', signal);

export const saveVoiceSettings = (payload: { url?: string; model?: string; key?: string; clear?: boolean }) =>
  apiPost('/api/settings/voice', payload);

export const testVoiceSettings = () =>
  apiPost('/api/settings/voice/test', {});

/* ==================== Knowledge & Evolution API (P3-2) ==================== */

export type KnowledgeStage = 'script' | 'director' | 'visual' | 'audio' | 'review';
export type KnowledgeCaseStatus = 'draft' | 'verified' | 'archived';
export type KnowledgeRuleStatus = 'draft' | 'active' | 'rolled_back';

export interface PackFileItem {
  filename: string;
  dimension: string;
  format: 'json' | 'markdown' | 'text' | string;
  sizeBytes: number;
  description?: string;
}

export interface PackCandidateItem {
  knowledgeId: string;
  name: string;
  category: string;
  targetModule: string;
  stage: KnowledgeStage;
  principle: string;
  applicableWhen?: string;
  reviewCriteria?: string[];
  antiPatterns?: string[];
  validationExperiment?: string;
  confidence?: string;
  status: string;
  promotedCaseId?: string | null;
  promotedRuleId?: string | null;
}

export interface KnowledgeTaxonomyPayload {
  categories: Array<{ id: string; label: string }>;
  statuses: string[];
  dimensions: Array<{ id: string; label: string; prefixes: string[] }>;
}

export interface ReferenceAnalysisItem {
  id: string;
  title: string;
  sourceUrl?: string | null;
  sourceLabel?: string;
  genre?: string;
  archiveCategory?: string;
  archiveStatus?: string;
  rating?: number | null;
  timeRange?: string | null;
  tags?: string[];
  resourceIds?: string[];
  observations: string[];
  inferences: string[];
  transferableMethods: string[];
  sourceSpecifics: string[];
  suggestedCases?: Array<Record<string, unknown>>;
  rawNotes?: string | null;
  modality?: string;
  analysisSource: 'manual_import' | 'model_dissection' | 'gemini_pack_import' | 'gemini_files_import' | 'gemini_text_import' | string;
  modelEvaluated: boolean;
  modelInfo?: {
    agentRole?: string;
    modelId?: string | null;
    modelName?: string | null;
    providerName?: string | null;
  } | null;
  packSummary?: {
    filename?: string | null;
    fileCount?: number;
    videoAlias?: string | null;
    measuredSpecs?: Record<string, unknown> | null;
    confidence?: string | null;
    fingerprint?: Record<string, string> | null;
    safeReuse?: string[];
    negativeCases?: string[];
  } | null;
  packFiles?: PackFileItem[];
  candidates?: PackCandidateItem[];
  createdAt?: string;
  updatedAt?: string;
}

export interface KnowledgeCaseItem {
  id: string;
  referenceId?: string | null;
  title: string;
  genre: string;
  stage: KnowledgeStage;
  goal: string;
  technique: string;
  effect: string;
  applicableWhen: string;
  failureModes: string;
  engineConstraints: string;
  tags: string[];
  status: KnowledgeCaseStatus;
  createdAt?: string;
  updatedAt?: string;
}

export interface KnowledgeRuleItem {
  id: string;
  title: string;
  content: string;
  stage: KnowledgeStage | 'all';
  genre: string;
  tags: string[];
  caseIds?: string[];
  applicableWhen?: string;
  failureModes?: string;
  status: KnowledgeRuleStatus;
  version: number;
  previousStatus?: string | null;
  rollbackReason?: string | null;
  activatedAt?: string | null;
  rolledBackAt?: string | null;
  experimentId?: string | null;
  activationNotes?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface KnowledgeRetrievalResult {
  rules: KnowledgeRuleItem[];
  cases: KnowledgeCaseItem[];
  promptInjection: string;
  totalChars: number;
  truncated: boolean;
}

export interface KnowledgeExperimentItem {
  id: string;
  title: string;
  hypothesis?: string;
  ruleId?: string | null;
  caseId?: string | null;
  baselinePlanId?: string | null;
  candidatePlanId?: string | null;
  baselineJobId?: string | null;
  candidateJobId?: string | null;
  metricsBefore?: Record<string, unknown>;
  metricsAfter?: Record<string, unknown>;
  delta?: {
    findingCountDelta?: number | null;
    errorCountDelta?: number | null;
    aestheticWeightedDelta?: number | null;
    technicalPassDelta?: number | null;
  };
  verdict: 'improved' | 'neutral' | 'regressed' | 'pending' | string;
  status: 'open' | 'decided' | string;
  decision?: 'approve_rule' | 'rollback_rule' | null;
  decisionReason?: string | null;
  decidedAt?: string | null;
  notes?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface KnowledgeSummaryPayload {
  counts: {
    references: number;
    cases: number;
    verifiedCases: number;
    rules: number;
    activeRules: number;
    draftRules: number;
    rolledBackRules: number;
    experiments: number;
    openExperiments: number;
  };
  optimizer: AgentBindingEntry & { imageInput?: boolean };
  fallbackReviewer?: AgentBindingEntry;
  preview?: KnowledgeRetrievalResult | null;
}

export interface OptimizationSuggestionPayload {
  source: 'optimizer_model' | 'rule_heuristic' | string;
  modelEvaluated: boolean;
  modelStatus?: { ready: boolean; code?: string; message?: string; modelName?: string; providerName?: string } | null;
  summary: string;
  hypotheses: Array<{
    title: string;
    targetStage: KnowledgeStage;
    hypothesis: string;
    proposedRule: string;
    expectedImpact: string;
    evidenceRefs: string[];
  }>;
  retrievedKnowledge?: { ruleIds: string[]; caseIds: string[]; totalChars: number };
}

export const fetchKnowledgeSummary = (signal?: AbortSignal) =>
  apiGet<KnowledgeSummaryPayload>('/api/knowledge/summary', signal);

export const fetchKnowledgeTaxonomy = (signal?: AbortSignal) =>
  apiGet<KnowledgeTaxonomyPayload>('/api/knowledge/taxonomy', signal);

export const fetchKnowledgeReferences = (signal?: AbortSignal) =>
  apiGet<ReferenceAnalysisItem[]>('/api/knowledge/references', signal);

export const createManualKnowledgeReference = (payload: Record<string, unknown>) =>
  apiPost<ReferenceAnalysisItem>('/api/knowledge/references', payload);

export const importKnowledgePack = (payload: {
  filename?: string;
  zipBase64?: string;
  files?: Array<{ filename: string; content?: string; base64?: string }>;
  rawText?: string;
  title?: string;
  genre?: string;
  archiveCategory?: string;
  archiveStatus?: string;
  rating?: number | null;
  sourceUrl?: string;
  tags?: string | string[];
  notes?: string;
}) => apiPost<ReferenceAnalysisItem>('/api/knowledge/references/import-pack', payload);

export interface PackBatchImportItem {
  filename?: string;
  zipBase64?: string;
  files?: Array<{ filename: string; content?: string; base64?: string }>;
  rawText?: string;
  title?: string;
  genre?: string;
  archiveCategory?: string;
  archiveStatus?: string;
  rating?: number | null;
  sourceUrl?: string;
  tags?: string | string[];
  notes?: string;
}

export interface PackBatchImportResult {
  directory?: string;
  imported: ReferenceAnalysisItem[];
  skipped: Array<{ filename: string; reason: string }>;
  failed: Array<{ filename: string; error: string; code?: string }>;
  summary: {
    total: number;
    importedCount: number;
    skippedCount: number;
    failedCount: number;
  };
}

export const importKnowledgePackBatch = (payload: {
  items: PackBatchImportItem[];
  defaultCategory?: string;
  defaultStatus?: string;
  defaultGenre?: string;
  defaultRating?: number | null;
  defaultTags?: string | string[];
  skipDuplicates?: boolean;
}) => apiPost<PackBatchImportResult>('/api/knowledge/references/import-pack-batch', payload);

export const importLocalKnowledgePacks = (payload: {
  archiveCategory?: string;
  archiveStatus?: string;
  genre?: string;
  rating?: number | null;
  tags?: string | string[];
  skipDuplicates?: boolean;
} = {}) => apiPost<PackBatchImportResult>('/api/knowledge/references/import-local', payload);

export const batchUpdateKnowledgeReferences = (payload: {
  ids: string[];
  archiveCategory?: string;
  archiveStatus?: string;
  genre?: string;
  rating?: number | null;
  tags?: string | string[];
  mergeTags?: boolean;
}) => apiPost<{ updated: ReferenceAnalysisItem[]; notFound: string[] }>('/api/knowledge/references/batch-update', payload);

export const batchDeleteKnowledgeReferences = (ids: string[]) =>
  apiPost<{ ok: boolean; deletedIds: string[]; notFound: string[] }>('/api/knowledge/references/batch-delete', { ids });

export const batchPromoteKnowledgeCandidates = (payload: {
  referenceIds: string[];
  stages?: string[];
  saveAsCases?: boolean;
  createRules?: boolean;
  activateRules?: boolean;
}) =>
  apiPost<{
    processedReferences: ReferenceAnalysisItem[];
    createdCases: KnowledgeCaseItem[];
    createdRules: KnowledgeRuleItem[];
    skipped: Array<{ referenceId: string; knowledgeId?: string; reason: string }>;
  }>('/api/knowledge/references/batch-promote', payload);

export const updateKnowledgeReference = (
  id: string,
  payload: {
    title?: string;
    genre?: string;
    sourceUrl?: string | null;
    archiveCategory?: string;
    archiveStatus?: string;
    rating?: number | null;
    tags?: string | string[];
    rawNotes?: string | null;
  },
) => apiPatch<ReferenceAnalysisItem>(`/api/knowledge/references/${encodeURIComponent(id)}`, payload);

export const fetchKnowledgePackFile = (refId: string, filename: string, signal?: AbortSignal) =>
  apiGet<{
    referenceId: string;
    filename: string;
    dimension: string;
    format: string;
    sizeBytes: number;
    description?: string;
    content: string;
    parsedJson?: unknown;
  }>(`/api/knowledge/references/${encodeURIComponent(refId)}/files/${encodeURIComponent(filename)}`, signal);

export const promoteKnowledgeCandidates = (
  refId: string,
  payload: {
    candidateIds?: string[];
    saveAsCases?: boolean;
    createRules?: boolean;
    activateRules?: boolean;
  } = {},
) =>
  apiPost<{
    reference: ReferenceAnalysisItem;
    createdCases: KnowledgeCaseItem[];
    createdRules: KnowledgeRuleItem[];
    skipped: string[];
  }>(`/api/knowledge/references/${encodeURIComponent(refId)}/promote-candidates`, payload);

export const analyzeKnowledgeReference = (payload: Record<string, unknown>) =>
  apiPost<ReferenceAnalysisItem>('/api/knowledge/analyze', payload);

export const deleteKnowledgeReference = (id: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string }>(`/api/knowledge/references/${encodeURIComponent(id)}`);

export const fetchKnowledgeCases = (filters: Record<string, string> = {}, signal?: AbortSignal) => {
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  return apiGet<KnowledgeCaseItem[]>(`/api/knowledge/cases${qs ? `?${qs}` : ''}`, signal);
};

export const createKnowledgeCase = (payload: Record<string, unknown>) =>
  apiPost<KnowledgeCaseItem>('/api/knowledge/cases', payload);

export const updateKnowledgeCase = (id: string, payload: Record<string, unknown>) =>
  apiPut<KnowledgeCaseItem>(`/api/knowledge/cases/${encodeURIComponent(id)}`, payload);

export const deleteKnowledgeCase = (id: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string }>(`/api/knowledge/cases/${encodeURIComponent(id)}`);

export const fetchKnowledgeRules = (filters: Record<string, string> = {}, signal?: AbortSignal) => {
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  return apiGet<KnowledgeRuleItem[]>(`/api/knowledge/rules${qs ? `?${qs}` : ''}`, signal);
};

export const createKnowledgeRule = (payload: Record<string, unknown>) =>
  apiPost<KnowledgeRuleItem>('/api/knowledge/rules', payload);

export const updateKnowledgeRule = (id: string, payload: Record<string, unknown>) =>
  apiPut<KnowledgeRuleItem>(`/api/knowledge/rules/${encodeURIComponent(id)}`, payload);

export const activateKnowledgeRule = (id: string, payload: { experimentId?: string; notes?: string } = {}) =>
  apiPost<KnowledgeRuleItem>(`/api/knowledge/rules/${encodeURIComponent(id)}/activate`, payload);

export const rollbackKnowledgeRule = (id: string, payload: { reason: string }) =>
  apiPost<KnowledgeRuleItem>(`/api/knowledge/rules/${encodeURIComponent(id)}/rollback`, payload);

export const deleteKnowledgeRule = (id: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string }>(`/api/knowledge/rules/${encodeURIComponent(id)}`);

export const retrieveKnowledge = (payload: {
  genre?: string;
  stage?: string;
  query?: string;
  script?: string;
  maxRules?: number;
  maxCases?: number;
  maxChars?: number;
}) => apiPost<KnowledgeRetrievalResult>('/api/knowledge/retrieve', payload);

export const fetchKnowledgeExperiments = (signal?: AbortSignal) =>
  apiGet<KnowledgeExperimentItem[]>('/api/knowledge/experiments', signal);

export const createKnowledgeExperiment = (payload: Record<string, unknown>) =>
  apiPost<KnowledgeExperimentItem>('/api/knowledge/experiments', payload);

export const decideKnowledgeExperiment = (
  id: string,
  payload: { decision: 'approve_rule' | 'rollback_rule'; reason?: string },
) => apiPost<{ experiment: KnowledgeExperimentItem; rule: KnowledgeRuleItem | null }>(
  `/api/knowledge/experiments/${encodeURIComponent(id)}/decide`,
  payload,
);

export const optimizeKnowledge = (payload: Record<string, unknown>) =>
  apiPost<OptimizationSuggestionPayload>('/api/knowledge/optimize', payload);

/* ==================== Douyin CLI & Ops Bridge API (P3-3) ==================== */

export interface DouyinStatusPayload {
  online: boolean;
  ready: boolean;
  url: string;
  cliVersion: string;
  capabilities: {
    auth: 'available' | 'offline' | string;
    videosList: 'available' | 'offline' | string;
    favorites: 'available' | 'offline' | string;
    publishConfirm: 'unsupported_501' | string;
    search: 'unsupported_501' | string;
  };
  limitationNote: string;
  error?: string;
}

export interface OpsOverviewPayload {
  ops: {
    online: boolean;
    ready: boolean;
    url: string;
    tokenConfigured: boolean;
    tokenValid: boolean;
    reason?: string | null;
    counts?: Record<string, Record<string, number>>;
    schedulesCount?: number;
    activeTasks?: unknown[];
  };
  douyin: DouyinStatusPayload;
  counts: {
    leads: number;
    publishLedger: number;
    metricsFeedback: number;
  };
  checkedAt: string;
}

export interface OpsTopicLead {
  id: string;
  topic: string;
  angle?: string;
  source: string;
  score: number | null;
  notes?: string;
  itemId?: string | null;
  adoptedProjectId?: string | null;
  adoptedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface OpsW0Candidate {
  id: string;
  taskId: string;
  taskStatus: string;
  topic: string;
  angle: string;
  score: number | null;
  provenance: string;
  basedOn: string[];
  createdProjectId: string | null;
  createdAt: string | null;
}

export interface OpsW0Payload {
  leads: OpsTopicLead[];
  w0Candidates: OpsW0Candidate[];
  w0Tasks: Array<Record<string, unknown>>;
  opsAvailable: boolean;
  opsSource: string;
  opsReason?: string | null;
}

export interface OpsScheduleItem {
  id: string;
  name: string;
  workflow_id: string;
  cron: string;
  timezone?: string;
  enabled: boolean;
  input?: Record<string, unknown>;
  last_run_at?: string | null;
  next_run_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface OpsSchedulesPayload {
  available: boolean;
  code?: string;
  reason?: string | null;
  schedules: OpsScheduleItem[];
}

export interface OpsPublishEntry {
  id: string;
  jobId: string;
  projectId?: string | null;
  title: string;
  platformItemId?: string | null;
  publishUrl?: string | null;
  publishedAt?: string | null;
  status: string;
  method: string;
  cliAutoPublish: boolean;
  aiLabel: boolean;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface OpsW7Payload {
  entries: OpsPublishEntry[];
  jsonlRecords: Array<Record<string, unknown>>;
  w7Tasks: Array<Record<string, unknown>>;
  opsAvailable: boolean;
  opsSource: string;
  opsReason?: string | null;
  limitationNote: string;
}

export interface OpsMetricsEntry {
  id: string;
  ledgerId?: string | null;
  jobId?: string | null;
  projectId?: string | null;
  platformItemId?: string | null;
  playCount: number | null;
  completionRate: number | null;
  diggCount: number | null;
  commentCount: number | null;
  shareCount: number | null;
  note?: string;
  source: string;
  recordedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface OpsW8Payload {
  entries: OpsMetricsEntry[];
  latestSnapshot: Record<string, unknown> | null;
  w8Tasks: Array<Record<string, unknown>>;
  opsAvailable: boolean;
  opsSource: string;
  opsReason?: string | null;
}

export const fetchDouyinStatus = (signal?: AbortSignal) =>
  apiGet<DouyinStatusPayload>('/api/douyin/status', signal);

export const fetchOpsOverview = (signal?: AbortSignal) =>
  apiGet<OpsOverviewPayload>('/api/ops/overview', signal);

export const fetchOpsW0 = (signal?: AbortSignal) =>
  apiGet<OpsW0Payload>('/api/ops/w0', signal);

export const addOpsTopicLead = (payload: {
  topic: string;
  angle?: string;
  source?: string;
  score?: number | null;
  notes?: string;
  itemId?: string;
}) => apiPost<OpsTopicLead>('/api/ops/w0', { action: 'lead', ...payload });

export const triggerOpsW0Collect = (payload: Record<string, unknown> = {}) =>
  apiPost<{ reused: boolean; task: Record<string, unknown>; results: unknown[] }>(
    '/api/ops/w0',
    { action: 'collect', ...payload },
  );

export const adoptOpsTopicLead = (payload: {
  leadId?: string;
  topic?: string;
  angle?: string;
  title?: string;
  brief?: string;
  script?: string;
  autoPlan?: boolean;
  planningMode?: 'ai' | 'deterministic';
}) =>
  apiPost<{
    project: ProjectSummary;
    script: ScriptVersion | null;
    plan: PlanVersion | null;
    lead: OpsTopicLead | null;
  }>('/api/ops/w0/adopt', payload);

export const fetchOpsSchedules = (workflowId?: string, signal?: AbortSignal) =>
  apiGet<OpsSchedulesPayload>(
    workflowId ? `/api/ops/schedules?workflow_id=${encodeURIComponent(workflowId)}` : '/api/ops/schedules',
    signal,
  );

export const createOpsSchedule = (payload: {
  workflow_id: string;
  name?: string;
  cron: string;
  enabled?: boolean;
  input?: Record<string, unknown>;
}) => apiPost<{ schedule: OpsScheduleItem }>('/api/ops/schedules', payload);

export const controlOpsSchedule = (id: string, action: 'pause' | 'resume' | 'run') =>
  apiPost<{ schedule?: OpsScheduleItem; task?: Record<string, unknown>; reused?: boolean }>(
    `/api/ops/schedules/${encodeURIComponent(id)}/${action}`,
    {},
  );

export const fetchOpsW7 = (signal?: AbortSignal) =>
  apiGet<OpsW7Payload>('/api/ops/w7', signal);

export const recordManualPublish = (payload: {
  jobId: string;
  projectId?: string;
  title?: string;
  platformItemId?: string;
  publishUrl?: string;
  publishedAt?: string;
  status?: string;
  notes?: string;
}) => apiPost<OpsPublishEntry>('/api/ops/w7', payload);

export const triggerOpsW7Preflight = (payload: {
  jobId: string;
  title?: string;
  description?: string;
  tags?: string[];
}) => apiPost<{ reused: boolean; task: Record<string, unknown>; results: unknown[] }>('/api/ops/w7/preflight', payload);

export const fetchOpsW8 = (signal?: AbortSignal) =>
  apiGet<OpsW8Payload>('/api/ops/w8', signal);

export const recordOpsMetrics = (payload: {
  ledgerId?: string;
  jobId?: string;
  platformItemId?: string;
  playCount?: number | null;
  completionRate?: number | null;
  diggCount?: number | null;
  commentCount?: number | null;
  shareCount?: number | null;
  note?: string;
}) => apiPost<OpsMetricsEntry>('/api/ops/w8', payload);

export const deleteOpsTopicLead = (id: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string }>(`/api/ops/w0/${encodeURIComponent(id)}`);

export const deleteOpsPublishRecord = (id: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string }>(`/api/ops/w7/${encodeURIComponent(id)}`);

export const deleteOpsMetricsRecord = (id: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string }>(`/api/ops/w8/${encodeURIComponent(id)}`);
