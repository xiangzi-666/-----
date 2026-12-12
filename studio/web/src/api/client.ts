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
  name: string;
  brief?: string;
  status?: string;
  archived?: boolean;
  archivedAt?: string | null;
  activeVersionId?: string | null;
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
  apiGet<{ projects: ProjectSummary[]; schemaVersion?: string }>('/api/state/projects', signal);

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

export const setActiveProjectVersion = (projectId: string, versionId: string) =>
  apiPut(`/api/projects/${encodeURIComponent(projectId)}/active-version`, { versionId });

export const createStoryPlan = (payload: StoryPlanRequest) =>
  apiPost<StoryPlanResponse>('/api/plans/story', payload);

/* ==================== Workbench / Plans / Jobs / Review API (shared with M1.3) ==================== */

export const fetchPlan = (planId: string, signal?: AbortSignal) =>
  apiGet<PlanVersion>(`/api/plans/${encodeURIComponent(planId)}`, signal);

export const updatePlan = (planId: string, payload: Record<string, unknown>) =>
  apiPut<PlanVersion>(`/api/plans/${encodeURIComponent(planId)}`, payload);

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

export const deleteResource = (id: string) =>
  apiDelete<{ ok: boolean; deleted: boolean; id: string }>(`/api/resources/${encodeURIComponent(id)}`);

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
