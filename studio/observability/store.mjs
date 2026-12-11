/**
 * Model-call telemetry store (T1-3).
 *
 * Authority: this table is append-only TELEMETRY. It never writes job.status,
 * plan_versions or any business table (usage_log excepted, which is a ledger).
 * Business state remains authoritative in jobs/state_events (T1-2).
 *
 * Idempotency: `model_calls.id` is the producer-supplied callId. Replaying the
 * same call is ignored, so retries of the transport cannot double count.
 */
import { randomUUID } from 'node:crypto';

export const OBS_SCHEMA_VERSION = 'studio.observability.v1';

export const CALL_STATUSES = ['ok', 'error', 'timeout', 'cancelled', 'blocked', 'invalid_output'];
export const USAGE_SOURCES = ['provider', 'provider_partial', 'unknown', 'estimated'];

const SENSITIVE_KEYS = /^(api[-_]?key|authorization|x-studio-key|x-director-key|token|secret|password|access[-_]?key)$/i;

export function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS model_calls (
      id TEXT PRIMARY KEY,
      trace_id TEXT,
      parent_call_id TEXT,
      retry_of TEXT,
      project_id TEXT,
      version_id TEXT,
      plan_id TEXT,
      job_id TEXT,
      director_task_id TEXT,
      execution_id TEXT,
      dispatch TEXT,
      stage TEXT,
      attempt INTEGER,
      agent_role TEXT,
      provider_id TEXT,
      model_id TEXT,
      provider_model_name TEXT,
      config_snapshot_id TEXT,
      call_index INTEGER,
      attempt_index INTEGER,
      purpose TEXT,
      started_at TEXT,
      ended_at TEXT,
      duration_ms INTEGER,
      status TEXT NOT NULL,
      sent INTEGER NOT NULL DEFAULT 1,
      http_status INTEGER,
      error_code TEXT,
      error_message TEXT,
      retryable INTEGER,
      input_tokens INTEGER,
      output_tokens INTEGER,
      total_tokens INTEGER,
      cached_input_tokens INTEGER,
      reasoning_tokens INTEGER,
      usage_source TEXT NOT NULL DEFAULT 'unknown',
      finish_reason TEXT,
      tool_calls INTEGER,
      truncated INTEGER,
      simulated INTEGER NOT NULL DEFAULT 0,
      source TEXT,
      received_at TEXT NOT NULL,
      raw TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_model_calls_job ON model_calls(job_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_model_calls_plan ON model_calls(plan_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_model_calls_project ON model_calls(project_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_model_calls_director ON model_calls(director_task_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_model_calls_trace ON model_calls(trace_id);
    CREATE INDEX IF NOT EXISTS idx_model_calls_stage ON model_calls(job_id, stage, attempt);
    CREATE INDEX IF NOT EXISTS idx_model_calls_status ON model_calls(status, started_at);
    CREATE TABLE IF NOT EXISTS telemetry_ingest_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      source TEXT,
      accepted INTEGER NOT NULL,
      duplicates INTEGER NOT NULL,
      rejected INTEGER NOT NULL
    );
  `);
}

function text(value, max = 500) {
  if (value == null) return null;
  return String(value).slice(0, max);
}

/** Never persist credentials that an upstream error message may echo back. */
function redact(value, max = 800) {
  const raw = text(value, max);
  if (!raw) return null;
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted-auth]')
    .replace(/\b(sk|ak)-[A-Za-z0-9._-]{8,}\b/g, '[redacted-key]')
    .replace(/(api[-_]?key|access[-_]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
}

function intOrNull(value) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null;
}

function isoOrNull(value) {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function sanitizeDetail(value, depth = 0) {
  if (value == null || depth > 4) return null;
  if (Array.isArray(value)) return value.slice(0, 20).map(item => sanitizeDetail(item, depth + 1));
  if (typeof value !== 'object') {
    if (typeof value === 'string') return value.slice(0, 1000);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    return null;
  }
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEYS.test(key)) continue;
    result[key] = sanitizeDetail(item, depth + 1);
  }
  return result;
}

/**
 * Normalize one producer record. Unknown fields (including keys/secrets) are
 * dropped; only the explicit observability contract is persisted.
 */
export function normalizeCall(input = {}, defaults = {}) {
  const issues = [];
  const callId = text(input.callId ?? input.id, 200);
  if (!callId) {
    return { ok: false, issues: [{ field: 'callId', reason: 'missing_call_id' }] };
  }
  const status = CALL_STATUSES.includes(input.status) ? input.status : null;
  if (!status) issues.push({ field: 'status', reason: 'invalid_status', value: input.status ?? null });
  const sent = input.sent === false || status === 'blocked' ? 0 : 1;
  const startedAt = isoOrNull(input.startedAt ?? input.ts);
  let endedAt = isoOrNull(input.endedAt ?? (startedAt ? null : input.ts));
  if (!endedAt && startedAt && Number.isFinite(Number(input.durationMs ?? input.latencyMs))) {
    endedAt = new Date(Date.parse(startedAt) + Number(input.durationMs ?? input.latencyMs)).toISOString();
  }
  if (!startedAt && endedAt) {
    const duration = Number(input.durationMs ?? input.latencyMs);
    if (Number.isFinite(duration)) startedAt = new Date(Date.parse(endedAt) - duration).toISOString();
  }
  let durationMs = Number(input.durationMs ?? input.latencyMs);
  if (!Number.isFinite(durationMs) && startedAt && endedAt) durationMs = Date.parse(endedAt) - Date.parse(startedAt);
  if (!Number.isFinite(durationMs) || durationMs < 0) durationMs = null;

  const inputTokens = intOrNull(input.inputTokens);
  const outputTokens = intOrNull(input.outputTokens);
  const totalTokens = intOrNull(input.totalTokens);
  const cachedInputTokens = intOrNull(input.cachedInputTokens);
  const reasoningTokens = intOrNull(input.reasoningTokens);
  let usageSource = USAGE_SOURCES.includes(input.usageSource) ? input.usageSource : null;
  if (!usageSource) {
    const any = inputTokens !== null || outputTokens !== null || totalTokens !== null;
    usageSource = any ? 'provider' : 'unknown';
  }

  const jobId = text(input.jobId ?? defaults.jobId, 120);
  const directorTaskId = text(input.directorTaskId ?? defaults.directorTaskId, 160);
  const traceId = text(input.traceId, 200) ?? (jobId ? `job:${jobId}` : directorTaskId ? `director:${directorTaskId}` : `call:${callId}`);

  return {
    ok: true,
    issues,
    row: {
      id: callId,
      trace_id: traceId,
      parent_call_id: text(input.parentCallId, 200),
      retry_of: text(input.retryOf, 200),
      project_id: text(input.projectId ?? defaults.projectId, 120),
      version_id: text(input.versionId ?? input.planVersionId ?? defaults.versionId ?? defaults.planId, 120),
      plan_id: text(input.planId ?? input.planVersionId ?? defaults.planId, 120),
      job_id: jobId,
      director_task_id: directorTaskId,
      execution_id: text(input.executionId ?? defaults.executionId, 120),
      dispatch: text(input.dispatch ?? defaults.dispatch, 120),
      stage: text(input.stage ?? defaults.stage, 64),
      attempt: Math.max(1, Math.round(Number(input.attempt ?? defaults.attempt ?? 1)) || 1),
      agent_role: text(input.agentRole, 64),
      provider_id: text(input.providerId, 120),
      model_id: text(input.modelId, 120),
      provider_model_name: text(input.providerModelName ?? input.modelName, 200),
      config_snapshot_id: text(input.configSnapshotId ?? input.snapshotHash, 120),
      call_index: intOrNull(input.callIndex),
      attempt_index: intOrNull(input.attemptIndex),
      purpose: text(input.callPurpose ?? input.purpose, 64),
      started_at: startedAt,
      ended_at: endedAt,
      duration_ms: durationMs === null ? null : Math.round(durationMs),
      status: status ?? 'error',
      sent,
      http_status: intOrNull(input.httpStatus),
      error_code: text(input.errorCode, 80),
      error_message: redact(input.errorMessage ?? input.error),
      retryable: typeof input.retryable === 'boolean' ? (input.retryable ? 1 : 0) : null,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: totalTokens,
      cached_input_tokens: cachedInputTokens,
      reasoning_tokens: reasoningTokens,
      usage_source: usageSource,
      finish_reason: text(input.finishReason, 64),
      tool_calls: intOrNull(input.toolCalls),
      truncated: input.truncated === true ? 1 : 0,
      simulated: input.simulated === true ? 1 : 0,
      source: text(input.source ?? defaults.source ?? 'ingest', 64),
      received_at: new Date().toISOString(),
      raw: JSON.stringify(sanitizeDetail({
        budget: input.budget ?? null,
        detail: input.detail ?? null,
        contextWindowTokens: input.contextWindowTokens ?? null,
        estimatedInputTokens: input.estimatedInputTokens ?? null,
      })),
    },
  };
}

const INSERT_SQL = `
  INSERT INTO model_calls (
    id, trace_id, parent_call_id, retry_of, project_id, version_id, plan_id, job_id,
    director_task_id, execution_id, dispatch, stage, attempt, agent_role, provider_id,
    model_id, provider_model_name, config_snapshot_id, call_index, attempt_index, purpose,
    started_at, ended_at, duration_ms, status, sent, http_status, error_code, error_message,
    retryable, input_tokens, output_tokens, total_tokens, cached_input_tokens, reasoning_tokens,
    usage_source, finish_reason, tool_calls, truncated, simulated, source, received_at, raw
  ) VALUES (
    $id, $trace_id, $parent_call_id, $retry_of, $project_id, $version_id, $plan_id, $job_id,
    $director_task_id, $execution_id, $dispatch, $stage, $attempt, $agent_role, $provider_id,
    $model_id, $provider_model_name, $config_snapshot_id, $call_index, $attempt_index, $purpose,
    $started_at, $ended_at, $duration_ms, $status, $sent, $http_status, $error_code, $error_message,
    $retryable, $input_tokens, $output_tokens, $total_tokens, $cached_input_tokens, $reasoning_tokens,
    $usage_source, $finish_reason, $tool_calls, $truncated, $simulated, $source, $received_at, $raw
  ) ON CONFLICT(id) DO NOTHING`;

export function ingestCalls(db, calls, options = {}) {
  migrate(db);
  const statement = db.prepare(INSERT_SQL);
  const accepted = [];
  const duplicates = [];
  const rejected = [];
  const warnings = [];
  const list = Array.isArray(calls) ? calls : [calls];
  for (let index = 0; index < list.length; index += 1) {
    const normalized = normalizeCall(list[index], options);
    if (!normalized.ok) {
      rejected.push({ index, callId: null, issues: normalized.issues });
      continue;
    }
    const row = normalized.row;
    const result = statement.run(row);
    if (result.changes > 0) accepted.push(row.id);
    else duplicates.push(row.id);
    // A duplicate or an accepted row with benign issues must not be counted as rejected:
    // rejected means "not persisted".
    if (normalized.issues.length) warnings.push({ index, callId: row.id, issues: normalized.issues });
  }
  db.prepare('INSERT INTO telemetry_ingest_log (at, source, accepted, duplicates, rejected) VALUES (?,?,?,?,?)')
    .run(new Date().toISOString(), text(options.source ?? 'ingest', 64), accepted.length, duplicates.length, rejected.length);
  return { accepted, duplicates, rejected, warnings, schemaVersion: OBS_SCHEMA_VERSION };
}

export function getCall(db, callId) {
  migrate(db);
  const row = db.prepare('SELECT * FROM model_calls WHERE id=?').get(callId);
  return row ? decodeRow(row) : null;
}

/**
 * Mark a request whose HTTP response was OK but whose output was unusable
 * (invalid DSL / unparseable JSON). Only the telemetry row is touched; business
 * state is not.
 */
export function updateCallOutcome(db, callId, { status = 'invalid_output', errorCode = null, errorMessage = null } = {}) {
  migrate(db);
  const result = db.prepare('UPDATE model_calls SET status=?, error_code=?, error_message=? WHERE id=?')
    .run(status, errorCode, redact(errorMessage), callId);
  return Number(result.changes);
}

const FILTER_COLUMNS = {
  projectId: 'project_id', versionId: 'version_id', planId: 'plan_id', jobId: 'job_id',
  directorTaskId: 'director_task_id', executionId: 'execution_id', stage: 'stage',
  status: 'status', agentRole: 'agent_role', modelId: 'model_id', providerId: 'provider_id',
  traceId: 'trace_id', callId: 'id', attempt: 'attempt',
};

export function listCalls(db, filters = {}) {
  migrate(db);
  const where = [];
  const params = [];
  for (const [key, column] of Object.entries(FILTER_COLUMNS)) {
    if (filters[key] == null || filters[key] === '') continue;
    where.push(`${column} = ?`);
    params.push(filters[key]);
  }
  if (filters.from) { where.push('COALESCE(started_at, received_at) >= ?'); params.push(isoOrNull(filters.from) ?? filters.from); }
  if (filters.to) { where.push('COALESCE(started_at, received_at) <= ?'); params.push(isoOrNull(filters.to) ?? filters.to); }
  if (filters.sentOnly) where.push('sent = 1');
  const limit = Math.min(2000, Math.max(1, Number(filters.limit) || 200));
  const offset = Math.max(0, Number(filters.offset) || 0);
  const sql = `SELECT * FROM model_calls ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY COALESCE(started_at, received_at) DESC, received_at DESC LIMIT ? OFFSET ?`;
  const rows = db.prepare(sql).all(...params, limit, offset).map(decodeRow);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM model_calls ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`)
    .get(...params).n;
  return { rows, total, limit, offset };
}

export function decodeRow(row) {
  let raw = null;
  try { raw = row.raw ? JSON.parse(row.raw) : null; } catch { raw = null; }
  return {
    callId: row.id,
    traceId: row.trace_id,
    parentCallId: row.parent_call_id,
    retryOf: row.retry_of,
    projectId: row.project_id,
    versionId: row.version_id,
    planId: row.plan_id,
    jobId: row.job_id,
    directorTaskId: row.director_task_id,
    executionId: row.execution_id,
    dispatch: row.dispatch,
    stage: row.stage,
    attempt: row.attempt,
    agentRole: row.agent_role,
    providerId: row.provider_id,
    modelId: row.model_id,
    providerModelName: row.provider_model_name,
    configSnapshotId: row.config_snapshot_id,
    callIndex: row.call_index,
    attemptIndex: row.attempt_index,
    purpose: row.purpose,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationMs: row.duration_ms,
    status: row.status,
    sent: row.sent === 1,
    httpStatus: row.http_status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    retryable: row.retryable == null ? null : row.retryable === 1,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    totalTokens: row.total_tokens,
    cachedInputTokens: row.cached_input_tokens,
    reasoningTokens: row.reasoning_tokens,
    usageSource: row.usage_source,
    finishReason: row.finish_reason,
    toolCalls: row.tool_calls,
    truncated: row.truncated === 1,
    simulated: row.simulated === 1,
    source: row.source,
    receivedAt: row.received_at,
    detail: raw,
  };
}

export function createEmptyTotals() {
  return {
    calls: 0, sentCalls: 0, blockedCalls: 0, okCalls: 0, failedCalls: 0,
    timeoutCalls: 0, cancelledCalls: 0, invalidOutputCalls: 0,
    knownInputTokens: 0, knownOutputTokens: 0, knownTotalTokens: 0,
    tokenKnownCalls: 0, tokenUnknownCalls: 0, tokensComplete: null,
    durationMs: 0, maxDurationMs: 0,
    byStatus: {}, byStage: {}, byRole: {}, byModel: {},
    firstCallAt: null, lastCallAt: null, lastSentCallId: null,
  };
}

function bump(map, key) {
  const name = key ?? 'unknown';
  map[name] = (map[name] ?? 0) + 1;
}

/** Aggregate decoded call rows. Unknown tokens are excluded, never counted as 0. */
export function aggregateCalls(rows) {
  const totals = createEmptyTotals();
  for (const row of rows) {
    totals.calls += 1;
    if (row.sent === false || row.status === 'blocked') {
      totals.blockedCalls += 1;
      bump(totals.byStatus, row.status);
      continue;
    }
    totals.sentCalls += 1;
    bump(totals.byStatus, row.status);
    bump(totals.byStage, row.stage);
    bump(totals.byRole, row.agentRole);
    bump(totals.byModel, row.providerModelName ?? row.modelId);
    if (row.status === 'ok') totals.okCalls += 1;
    else if (row.status === 'timeout') totals.timeoutCalls += 1;
    else if (row.status === 'cancelled') totals.cancelledCalls += 1;
    else if (row.status === 'invalid_output') totals.invalidOutputCalls += 1;
    else totals.failedCalls += 1;

    const input = Number.isFinite(row.inputTokens) ? row.inputTokens : null;
    const output = Number.isFinite(row.outputTokens) ? row.outputTokens : null;
    const total = Number.isFinite(row.totalTokens)
      ? row.totalTokens
      : input !== null && output !== null ? input + output : null;
    if (input === null && output === null && total === null) totals.tokenUnknownCalls += 1;
    else {
      totals.tokenKnownCalls += 1;
      if (input !== null) totals.knownInputTokens += input;
      if (output !== null) totals.knownOutputTokens += output;
      if (total !== null) totals.knownTotalTokens += total;
    }
    const duration = Number.isFinite(row.durationMs) ? row.durationMs : 0;
    totals.durationMs += duration;
    totals.maxDurationMs = Math.max(totals.maxDurationMs, duration);
    const at = row.startedAt ?? row.receivedAt;
    if (at && (!totals.firstCallAt || at < totals.firstCallAt)) totals.firstCallAt = at;
    if (at && (!totals.lastCallAt || at >= totals.lastCallAt)) {
      totals.lastCallAt = at;
      totals.lastSentCallId = row.callId;
    }
  }
  totals.tokensComplete = totals.sentCalls === 0 ? null : totals.tokenUnknownCalls === 0;
  totals.avgDurationMs = totals.sentCalls ? Math.round(totals.durationMs / totals.sentCalls) : 0;
  return totals;
}

const GROUP_COLUMNS = {
  project: 'project_id', version: 'version_id', plan: 'plan_id', job: 'job_id',
  role: 'agent_role', model: 'model_id', provider: 'provider_id', stage: 'stage',
  status: 'status', day: "substr(COALESCE(started_at, received_at), 1, 10)",
};

export function summary(db, filters = {}) {
  migrate(db);
  const groupBy = GROUP_COLUMNS[filters.groupBy] ? filters.groupBy : 'job';
  const column = GROUP_COLUMNS[groupBy];
  const list = listCalls(db, { ...filters, limit: 2000 });
  const groups = new Map();
  for (const row of list.rows) {
    const key = groupBy === 'job' ? row.jobId
      : groupBy === 'project' ? row.projectId
        : groupBy === 'version' ? row.versionId
          : groupBy === 'plan' ? row.planId
            : groupBy === 'role' ? row.agentRole
              : groupBy === 'model' ? (row.modelId ?? row.providerModelName)
                : groupBy === 'provider' ? row.providerId
                  : groupBy === 'stage' ? row.stage
                    : groupBy === 'status' ? row.status
                      : (row.startedAt ?? row.receivedAt ?? '').slice(0, 10);
    const name = key ?? 'unknown';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(row);
  }
  return {
    schemaVersion: OBS_SCHEMA_VERSION,
    groupBy,
    column,
    scanned: list.total,
    truncated: list.total > list.rows.length,
    groups: [...groups.entries()]
      .map(([key, rows]) => ({ key, ...aggregateCalls(rows) }))
      .sort((a, b) => b.sentCalls - a.sentCalls || String(a.key).localeCompare(String(b.key))),
  };
}

export function telemetryMeta() {
  return {
    schemaVersion: OBS_SCHEMA_VERSION,
    authority: {
      modelCalls: 'append-only telemetry (model_calls); one row per real request; id = callId',
      businessState: 'jobs + state_events (T1-2) remain authoritative; telemetry never mutates them',
      usageLog: 'compatibility ledger per stage; written from the same call records, never used to derive job status',
    },
    idempotency: 'INSERT ... ON CONFLICT(id) DO NOTHING; duplicates are reported, never re-counted',
    tokenRule: 'provider usage copied verbatim; null = unknown (never 0); usageSource records provenance',
    statuses: CALL_STATUSES,
    usageSources: USAGE_SOURCES,
    generatedAt: new Date().toISOString(),
  };
}

export function newTelemetryCallId() {
  return `call-${randomUUID()}`;
}
