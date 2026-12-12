import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './http';
import type { AgentBindingEntry } from './settings';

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
  analysisSource:
    | 'manual_import'
    | 'model_dissection'
    | 'gemini_pack_import'
    | 'gemini_files_import'
    | 'gemini_text_import'
    | string;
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
  modelStatus?: {
    ready: boolean;
    code?: string;
    message?: string;
    modelName?: string;
    providerName?: string;
  } | null;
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

export interface ReparseReferencePayload {
  archiveCategory?: string;
  genre?: string;
  syncLinked?: boolean;
  forceReinfer?: boolean;
}

export interface ReparseReferenceResult {
  reference: ReferenceAnalysisItem;
  updatedCasesCount: number;
  updatedRulesCount: number;
}

export interface BatchReparsePayload {
  ids?: string[];
  allPacks?: boolean;
  syncLinked?: boolean;
}

export interface BatchReparseResult {
  reparsed: ReferenceAnalysisItem[];
  skipped: Array<{ id: string; reason: string }>;
  failed: Array<{ id: string; error: string }>;
  summary: {
    total: number;
    reparsedCount: number;
    updatedCasesCount: number;
    updatedRulesCount: number;
  };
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

export const importKnowledgePackBatch = (payload: {
  items: PackBatchImportItem[];
  defaultCategory?: string;
  defaultStatus?: string;
  defaultGenre?: string;
  defaultRating?: number | null;
  defaultTags?: string | string[];
  skipDuplicates?: boolean;
}) => apiPost<PackBatchImportResult>('/api/knowledge/references/import-pack-batch', payload);

export const importLocalKnowledgePacks = (
  payload: {
    archiveCategory?: string;
    archiveStatus?: string;
    genre?: string;
    rating?: number | null;
    tags?: string | string[];
    skipDuplicates?: boolean;
  } = {},
) => apiPost<PackBatchImportResult>('/api/knowledge/references/import-local', payload);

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

export const reparseKnowledgeReference = (id: string, payload: ReparseReferencePayload = {}) =>
  apiPost<ReparseReferenceResult>(
    `/api/knowledge/references/${encodeURIComponent(id)}/reparse`,
    payload,
  );

export const batchReparseKnowledgeReferences = (payload: BatchReparsePayload = {}) =>
  apiPost<BatchReparseResult>('/api/knowledge/references/batch-reparse', payload);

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
) =>
  apiPost<{ experiment: KnowledgeExperimentItem; rule: KnowledgeRuleItem | null }>(
    `/api/knowledge/experiments/${encodeURIComponent(id)}/decide`,
    payload,
  );

export const optimizeKnowledge = (payload: Record<string, unknown>) =>
  apiPost<OptimizationSuggestionPayload>('/api/knowledge/optimize', payload);
