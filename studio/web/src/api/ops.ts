import { apiDelete, apiGet, apiPost } from './http';
import type { JobRecord, PlanVersion, ProjectSummary, ScriptVersion } from './projects';

/* ==================== Jobs & Cleanup API ==================== */

export interface FetchJobsOptions {
  projectId?: string;
  unlinked?: boolean;
}

export interface BatchDeleteJobsResult {
  ok: boolean;
  deletedIds: string[];
  skipped?: Array<{ id: string; reason: string; status?: string }>;
  notFound?: string[];
}

export interface CleanupUnlinkedPayload {
  includeSucceeded?: boolean;
  dryRun?: boolean;
}

export interface CleanupUnlinkedResult {
  ok: boolean;
  dryRun?: boolean;
  candidateIds?: string[];
  deletedIds?: string[];
  skippedIds?: Array<{ id: string; reason: string }> | string[];
  remainingUnlinked?: number;
  counts?: {
    total: number;
    succeeded: number;
    failed: number;
    other: number;
  };
}

export const fetchJobs = (
  projectIdOrOptions?: string | FetchJobsOptions,
  signal?: AbortSignal,
) => {
  const qs = new URLSearchParams();
  if (typeof projectIdOrOptions === 'string') {
    if (projectIdOrOptions) qs.set('projectId', projectIdOrOptions);
  } else if (projectIdOrOptions && typeof projectIdOrOptions === 'object') {
    if (projectIdOrOptions.projectId) qs.set('projectId', projectIdOrOptions.projectId);
    if (projectIdOrOptions.unlinked) qs.set('unlinked', '1');
  }
  const query = qs.toString();
  return apiGet<JobRecord[]>(query ? `/api/jobs?${query}` : '/api/jobs', signal);
};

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

export const batchDeleteJobs = (ids: string[]) =>
  apiPost<BatchDeleteJobsResult>('/api/jobs/batch-delete', { ids });

export const cleanupUnlinkedJobs = (payload: CleanupUnlinkedPayload = {}) =>
  apiPost<CleanupUnlinkedResult>('/api/jobs/cleanup-unlinked', payload);

export const fetchJobState = (jobId: string, signal?: AbortSignal) =>
  apiGet<Record<string, unknown>>(`/api/state/jobs/${encodeURIComponent(jobId)}`, signal);

export const fetchJobObservability = (jobId: string, signal?: AbortSignal) =>
  apiGet<Record<string, unknown>>(`/api/observability/jobs/${encodeURIComponent(jobId)}`, signal);

export const fetchJobFiles = (jobId: string, signal?: AbortSignal) =>
  apiGet<string[]>(`/api/jobs/${encodeURIComponent(jobId)}/files`, signal);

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
