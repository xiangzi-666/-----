import { apiDelete, apiGet, apiPost, apiPut } from './http';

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
  recommendedCapabilities?: string[];
  bindingHint?: string | null;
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
