import { apiDelete, apiGet, apiPost } from './http';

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

/* ==================== Asset Gap Analysis & Generation Types ==================== */

export type AssetKind = 'character' | 'scene' | 'prop';

export interface GapReusableItem {
  id: string;
  ref?: string;
  name: string;
  kind: AssetKind | string;
  score?: number;
  matchedTerms?: string[];
  thumbnail?: string | null;
  [key: string]: unknown;
}

export interface GapMissingSuggestion {
  appearance?: string;
  palette?: string;
  template?: string;
  templateParams?: Record<string, unknown>;
  canvas?: { width: number; height: number };
  prompt?: string;
  [key: string]: unknown;
}

export interface GapMissingItem {
  id: string;
  kind: AssetKind | string;
  name: string;
  slug: string;
  reason: string;
  suggestion?: GapMissingSuggestion;
  [key: string]: unknown;
}

export type AssetGapItem = GapMissingItem;

export interface GapAnalysisPayload {
  script: string;
  title?: string;
  brief?: string;
  projectId?: string;
  include?: 'production' | 'all';
}

export interface GapAnalysisResult {
  hasGaps: boolean;
  reusable: {
    scenes: GapReusableItem[];
    characters: GapReusableItem[];
    props: GapReusableItem[];
  };
  missing: GapMissingItem[];
  fallbackPreview?: {
    sceneFallback?: boolean;
    characterFallback?: boolean;
    fallbackUsed?: boolean;
    scene?: unknown;
    characters?: unknown[];
    [key: string]: unknown;
  } | null;
  summary: {
    reusableCount: number;
    missingCount: number;
    charactersMissing: number;
    scenesMissing: number;
    propsMissing: number;
  };
}

export interface GenerateAssetPayload {
  name: string;
  kind: AssetKind | string;
  slug?: string;
  source?: 'template' | 'build_script' | 'source_image' | string;
  template?: string;
  params?: Record<string, unknown>;
  palette?: string;
  scale?: number;
  formats?: string[];
  buildScript?: string;
  prompt?: string;
  appearance?: string;
  imageBase64?: string;
  sourceImagePath?: string;
  clean?: Record<string, unknown>;
  autoRetry?: boolean;
  maxRetries?: number;
  fallbackToTemplate?: boolean;
  canvas?: { width: number; height: number };
}

export interface GenerateAssetBatchPayload {
  items: GenerateAssetPayload[];
  autoApprove?: boolean;
  exportBundle?: boolean;
}

export interface GeneratedAssetAttempt {
  attempt: number;
  source: string;
  startedAt?: string;
  jobId?: string | null;
  status?: 'pending' | 'succeeded' | 'failed' | 'validation_failed' | string;
  ok?: boolean;
  error?: string | { code?: string; message?: string; details?: unknown } | null;
  code?: string;
  stderr?: string;
  validation?: GeneratedAssetValidation | null;
  fallbackReason?: string;
  checks?: Array<Record<string, unknown>>;
  createdAt?: string;
  [key: string]: unknown;
}

export interface GeneratedAssetValidation {
  passed?: boolean;
  errors?: number | string[];
  warnings?: number | string[];
  image?: Record<string, unknown> | null;
  verdict?: {
    passed?: boolean;
    errors?: number;
    warnings?: number;
    [key: string]: unknown;
  };
  checks?: Array<Record<string, unknown>>;
  primary?: Record<string, unknown> | null;
  sheet?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface GeneratedAssetFiles {
  primary?: string;
  preview?: string;
  sheet?: string;
  sheetJson?: string;
  gif?: string;
  beforeAfter?: string;
  [key: string]: string | undefined;
}

export interface GeneratedAssetPreviewUrls {
  scaled?: string | null;
  primary?: string | null;
  sheet?: string | null;
  gif?: string | null;
  [key: string]: string | null | undefined;
}

export interface GeneratedAssetDelivery {
  assetId?: string;
  bundleId?: string | null;
  version?: string | number | null;
  reused?: boolean;
  duplicate?: boolean;
  manifestPath?: string | null;
  godot?: Record<string, unknown> | null;
  verify?: Record<string, unknown> | null;
  exportedAt?: string;
  [key: string]: unknown;
}

export interface GeneratedAssetRecord {
  genId: string;
  id?: string;
  ok?: boolean;
  kind: AssetKind | string;
  name: string;
  displayName?: string;
  slug: string;
  assetId?: string;
  source: string;
  requestedSource?: string;
  usedFallbackTemplate?: boolean;
  status: 'succeeded' | 'failed';
  files: GeneratedAssetFiles;
  previewUrls?: GeneratedAssetPreviewUrls;
  canvas?: [number, number] | { width: number; height: number } | null;
  frames?: number;
  durationsMs?: number[] | null;
  palette?: string | null;
  prompt?: string;
  tags?: string[];
  modelInfo?: Record<string, unknown> | null;
  attempts?: GeneratedAssetAttempt[];
  validation?: GeneratedAssetValidation | null;
  approved: boolean;
  customAssetRef?: string | null;
  descriptor?: Record<string, unknown> | null;
  delivery?: GeneratedAssetDelivery | null;
  error?: { code?: string; message?: string; details?: unknown } | string | null;
  createdAt?: string;
  updatedAt?: string;
  primaryPath?: string | null;
  scaledPath?: string | null;
  sheetPath?: string | null;
  sheetJsonPath?: string | null;
  gifPath?: string | null;
  registeredRef?: string | null;
  bundleId?: string | null;
  manifestPath?: string | null;
  godot?: Record<string, unknown> | null;
  verify?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export type GenerateAssetResponse = GeneratedAssetRecord;

export interface GenerateAssetBatchResultItem {
  ok: boolean;
  id?: string;
  genId?: string | null;
  kind?: string;
  name?: string;
  slug?: string;
  status?: string;
  approved?: boolean;
  customAssetRef?: string | null;
  delivery?: GeneratedAssetDelivery | null;
  error?: { code?: string; message?: string; details?: unknown } | string | null;
  code?: string | null;
  record?: GeneratedAssetRecord | null;
}

export interface GenerateAssetBatchResponse {
  ok?: boolean;
  results: GenerateAssetBatchResultItem[];
  summary: {
    total: number;
    succeeded: number;
    failed: number;
    approvedCount?: number;
    exportedCount?: number;
  };
}

export type GeneratedAssetsListResponse =
  | GeneratedAssetRecord[]
  | { items: GeneratedAssetRecord[]; count?: number };

export interface ApproveGeneratedAssetPayload {
  approved?: boolean;
  descriptor?: Record<string, unknown>;
  exportBundle?: boolean;
  reviewer?: string;
  note?: string;
}

export interface ExportGeneratedAssetPayload {
  reviewer?: string;
  note?: string;
  targetProject?: string;
}

export interface ExportGeneratedAssetResponse {
  ok: boolean;
  genId: string;
  record: GeneratedAssetRecord;
  delivery: GeneratedAssetDelivery;
  register?: Record<string, unknown> | null;
  approve?: Record<string, unknown> | null;
  export?: Record<string, unknown> | null;
  verify?: Record<string, unknown> | null;
}

export interface ApproveGeneratedAssetResponse {
  ok: boolean;
  genId: string;
  ref: string;
  record: GeneratedAssetRecord;
  registered?: RegisterCustomAssetResponse;
  registration?: RegisterCustomAssetResponse;
  delivery?: GeneratedAssetDelivery | null;
  export?: Record<string, unknown> | null;
}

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

export const gapAnalysisResources = (payload: GapAnalysisPayload) =>
  apiPost<GapAnalysisResult>('/api/resources/gap-analysis', payload);

export const generateAsset = (payload: GenerateAssetPayload) =>
  apiPost<GenerateAssetResponse>('/api/resources/generate', payload);

export const generateAssetBatch = (payload: GenerateAssetBatchPayload) =>
  apiPost<GenerateAssetBatchResponse>('/api/resources/generate-batch', payload);

export const fetchGeneratedAssets = (signal?: AbortSignal) =>
  apiGet<GeneratedAssetsListResponse>('/api/resources/generated', signal);

export const getGeneratedAssetPreviewUrl = (
  id: string,
  variant?: 'scaled' | 'primary' | 'sheet' | 'gif',
) =>
  `/api/resources/generated/${encodeURIComponent(id)}/preview${
    variant ? `?variant=${encodeURIComponent(variant)}` : ''
  }`;

export const approveGeneratedAsset = (id: string, payload: ApproveGeneratedAssetPayload = {}) =>
  apiPost<ApproveGeneratedAssetResponse>(
    `/api/resources/generated/${encodeURIComponent(id)}/approve`,
    payload,
  );

export const exportGeneratedAsset = (id: string, payload: ExportGeneratedAssetPayload = {}) =>
  apiPost<ExportGeneratedAssetResponse>(
    `/api/resources/generated/${encodeURIComponent(id)}/export`,
    payload,
  );
