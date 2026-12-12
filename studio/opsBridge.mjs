import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import {
  appendEvent,
  deleteRecord,
  fail,
  getRecord,
  listRecords,
  putRecord,
  transaction,
} from './db.mjs';

const LIMITATION_NOTE = 'douyin-open-cli 1.0.12 不支持 upload/publish 与全网 search（返回 501 UNSUPPORTED_CAPABILITY），发布须人工完成并回填台账';

function now() {
  return new Date().toISOString();
}

function coded(status, code, message, extra = {}) {
  return Object.assign(fail(status, message), { code, ...extra });
}

function cleanText(value, maxLen = 2000) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, maxLen);
}

function nullableText(value, maxLen = 2000) {
  const s = cleanText(value, maxLen);
  return s || null;
}

/**
 * 严禁把缺失指标（undefined / null / '' / 非数值）强转为 0；
 * 仅合法有限数字保留数值（含显式传入的 0），其余一律返回 null。
 */
export function nullableFiniteNumber(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function parseJsonSafe(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function sortDescByTime(items) {
  return items.slice().sort((a, b) =>
    String(b.updatedAt ?? b.createdAt ?? '').localeCompare(String(a.updatedAt ?? a.createdAt ?? '')));
}

function resolvePaths({ project, runtime, opsDbPath, opsTokenFile, publishJsonlPath, metricsJsonPath } = {}) {
  const resolvedOpsDb = opsDbPath
    ?? process.env.STUDIO_OPS_DB
    ?? join(project, '06_n8n调度', 'data', 'ops.sqlite');
  const explicitToken = opsTokenFile ?? process.env.STUDIO_OPS_TOKEN_FILE;
  const tokenCandidates = explicitToken
    ? [explicitToken]
    : process.env.STUDIO_OPS_DB
      ? [join(dirname(resolvedOpsDb), 'ops.token')]
      : [
          join(project, '06_n8n调度', 'data', 'ops.token'),
          runtime ? join(runtime, 'ops.token') : null,
        ].filter(Boolean);
  const resolvedPublishJsonl = publishJsonlPath
    ?? process.env.STUDIO_OPS_PUBLISH_JSONL
    ?? join(project, '06_n8n调度', 'data', 'publish', 'records.jsonl');
  const resolvedMetricsJson = metricsJsonPath
    ?? process.env.STUDIO_OPS_METRICS_JSON
    ?? join(project, '06_n8n调度', 'data', 'metrics', 'latest.json');

  const envOps = process.env.STUDIO_OPS;
  const envFallback = process.env.STUDIO_OPS_FALLBACK;
  const opsBases = envOps || envFallback
    ? [...new Set([envOps, envFallback].filter(Boolean).map(u => String(u).replace(/\/+$/, '')))]
    : ['http://127.0.0.1:8788'];

  const douyinUrl = String(
    process.env.STUDIO_DOUYIN
    ?? (process.env.STUDIO_IN_CONTAINER === '1' ? 'http://host.docker.internal:8120' : 'http://127.0.0.1:8120'),
  ).replace(/\/+$/, '');

  return {
    opsDb: resolvedOpsDb,
    tokenCandidates,
    publishJsonl: resolvedPublishJsonl,
    metricsJson: resolvedMetricsJson,
    opsBases,
    douyinUrl,
  };
}

function decodeOpsTaskRow(row) {
  if (!row?.id) return null;
  return {
    task_id: row.id,
    id: row.id,
    workflow_id: row.workflow_id,
    project_id: row.project_id ?? null,
    schedule_id: row.schedule_id ?? null,
    trigger_type: row.trigger_type,
    status: row.status,
    current_stage: row.current_stage ?? null,
    started_at: row.started_at ?? null,
    finished_at: row.finished_at ?? null,
    error_code: row.error_code ?? null,
    error: row.error ?? null,
    input: parseJsonSafe(row.input, {}),
    stages: parseJsonSafe(row.stages, {}),
    artifact_refs: parseJsonSafe(row.artifact_refs, []),
    warnings: parseJsonSafe(row.warnings, []),
    confirm: parseJsonSafe(row.confirm, {}),
    parent_task_id: row.parent_task_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function readOpsTasksFromDb(dbPath, workflowId, limit = 50) {
  if (!dbPath || !existsSync(dbPath)) return [];
  let opsDb;
  try {
    const source = `file:${dbPath.replaceAll('\\', '/')}?immutable=1`;
    opsDb = new DatabaseSync(source, { readOnly: true });
    const rows = workflowId
      ? opsDb.prepare(`SELECT id, workflow_id, project_id, schedule_id, trigger_type, status, current_stage,
          started_at, finished_at, error_code, error, input, stages, artifact_refs, warnings, confirm,
          parent_task_id, created_at, updated_at
          FROM tasks WHERE workflow_id=? ORDER BY created_at DESC LIMIT ?`).all(workflowId, limit)
      : opsDb.prepare(`SELECT id, workflow_id, project_id, schedule_id, trigger_type, status, current_stage,
          started_at, finished_at, error_code, error, input, stages, artifact_refs, warnings, confirm,
          parent_task_id, created_at, updated_at
          FROM tasks ORDER BY created_at DESC LIMIT ?`).all(limit);
    return rows.map(decodeOpsTaskRow).filter(Boolean);
  } catch {
    return [];
  } finally {
    try { opsDb?.close(); } catch { /* ignore */ }
  }
}

export function createOpsBridge({
  db,
  runtime,
  project = '.',
  projectApi,
  orchestrateStoryPlanFn = null,
  assetCatalogFn = null,
  resourceOverrides = null,
  readAssetIndexSafe = null,
  readCapabilitiesSafe = null,
  readSceneGeometry = null,
  requestPlanFn = null,
  directorModelConfigFn = null,
  ingestPlanModelCallsFn = null,
} = {}) {
  async function readOpsToken(tokenCandidates) {
    for (const candidate of tokenCandidates) {
      const text = await readFile(candidate, 'utf8').catch(() => '');
      if (text.trim()) return text.trim();
    }
    return '';
  }

  async function probeOpsHealth(opsBases, timeoutMs = 2000) {
    let lastError = null;
    for (const base of opsBases) {
      try {
        const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(timeoutMs) });
        const payload = await res.json().catch(() => null);
        if (res.ok) {
          return { online: true, url: base, payload };
        }
        lastError = new Error(`HTTP ${res.status}`);
      } catch (err) {
        lastError = err;
      }
    }
    return {
      online: false,
      url: opsBases[0],
      reason: String(lastError?.message ?? 'Ops 服务不可达').slice(0, 200),
      payload: null,
    };
  }

  async function opsFetch(method, path, payload, { timeoutMs = 15000 } = {}) {
    const paths = resolvePaths({ project, runtime });
    const token = await readOpsToken(paths.tokenCandidates);
    if (!token) {
      throw coded(503, 'OPS_TOKEN_MISSING', '调度适配器令牌不可用：请先在 06_n8n调度 启动调度适配器或配置 STUDIO_OPS_TOKEN_FILE');
    }
    let lastError = null;
    for (const base of paths.opsBases) {
      try {
        const res = await fetch(`${base}${path}`, {
          method,
          headers: {
            'content-type': 'application/json',
            'x-ops-key': token,
          },
          body: payload === undefined ? undefined : JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const rawText = await res.text();
        let data = {};
        try {
          data = rawText ? JSON.parse(rawText) : {};
        } catch {
          data = { error: rawText.slice(0, 300) };
        }
        if (!res.ok) {
          throw coded(res.status, data.code ?? `OPS_HTTP_${res.status}`, data.error ?? `Ops HTTP ${res.status}`, { detail: data });
        }
        return { base, data };
      } catch (err) {
        if (err?.status) throw err;
        lastError = err;
      }
    }
    throw coded(503, 'OPS_UNREACHABLE', `调度适配器不可达（${paths.opsBases[0]}）：${String(lastError?.message ?? '').slice(0, 200)}`);
  }

  async function listOpsTasks(workflowId, limit = 50) {
    const paths = resolvePaths({ project, runtime });
    try {
      const qs = new URLSearchParams();
      if (workflowId) qs.set('workflow_id', workflowId);
      qs.set('limit', String(limit));
      const { data } = await opsFetch('GET', `/internal/ops/tasks?${qs.toString()}`, undefined, { timeoutMs: 4000 });
      const tasks = Array.isArray(data?.tasks) ? data.tasks : [];
      return { tasks, opsAvailable: true, source: 'ops_http', reason: null };
    } catch (err) {
      const dbTasks = readOpsTasksFromDb(paths.opsDb, workflowId, limit);
      return {
        tasks: dbTasks,
        opsAvailable: false,
        source: dbTasks.length ? 'ops_sqlite_readonly' : 'offline',
        reason: err?.message ?? 'Ops 不可达',
      };
    }
  }

  async function douyinStatus() {
    const { douyinUrl } = resolvePaths({ project, runtime });
    let online = false;
    let ready = false;
    let cliVersion = '1.0.12';
    let detail = null;
    let error = null;

    try {
      const res = await fetch(`${douyinUrl}/health`, { signal: AbortSignal.timeout(2000) });
      const body = await res.json().catch(() => null);
      if (res.ok) {
        online = true;
        ready = body?.ready !== false && body?.ok !== false;
        cliVersion = body?.cli?.version ?? body?.cliVersion ?? '1.0.12';
        detail = body;
      } else {
        error = `HTTP ${res.status}`;
      }
    } catch (err) {
      error = String(err?.message ?? '连接失败').slice(0, 200);
    }

    return {
      online,
      ready,
      url: douyinUrl,
      cliVersion,
      capabilities: {
        auth: online ? 'available' : 'offline',
        videosList: online ? 'available' : 'offline',
        favorites: online ? 'available' : 'offline',
        publishConfirm: 'unsupported_501',
        search: 'unsupported_501',
      },
      limitationNote: LIMITATION_NOTE,
      ...(error ? { error } : {}),
      ...(detail ? { detail } : {}),
    };
  }

  async function overview() {
    const paths = resolvePaths({ project, runtime });
    const [healthProbe, douyin, token] = await Promise.all([
      probeOpsHealth(paths.opsBases, 2000),
      douyinStatus(),
      readOpsToken(paths.tokenCandidates),
    ]);

    let opsReady = false;
    let tokenValid = false;
    let opsReason = healthProbe.online ? null : (healthProbe.reason ?? 'Ops 服务离线');
    let opsCounts = {};
    let schedulesCount = 0;
    let activeTasks = [];

    if (healthProbe.online) {
      if (!token) {
        opsReason = 'Ops 在线，但缺少 ops.token';
      } else {
        try {
          const { data } = await opsFetch('GET', '/internal/ops/overview', undefined, { timeoutMs: 2500 });
          opsReady = true;
          tokenValid = true;
          opsCounts = data?.counts ?? {};
          schedulesCount = Array.isArray(data?.schedules) ? data.schedules.length : 0;
          activeTasks = Array.isArray(data?.active) ? data.active : [];
        } catch (err) {
          opsReason = err?.message ?? 'Ops overview 查询失败';
        }
      }
    }

    const leadsCount = listRecords(db, 'ops_topic_leads').length;
    const ledgerCount = listRecords(db, 'ops_publish_ledger').length;
    const metricsCount = listRecords(db, 'ops_metrics_feedback').length;

    return {
      ops: {
        online: healthProbe.online,
        ready: opsReady,
        url: healthProbe.url,
        tokenConfigured: Boolean(token),
        tokenValid,
        reason: opsReason,
        counts: opsCounts,
        schedulesCount,
        activeTasks,
        health: healthProbe.payload,
      },
      douyin,
      counts: {
        leads: leadsCount,
        publishLedger: ledgerCount,
        metricsFeedback: metricsCount,
      },
      checkedAt: now(),
    };
  }

  async function listTopicLeads() {
    const leads = sortDescByTime(listRecords(db, 'ops_topic_leads'));
    const { tasks, opsAvailable, source, reason } = await listOpsTasks('W0', 50);

    const w0Candidates = [];
    for (const task of tasks) {
      const taskId = task.task_id ?? task.id;
      const candidates = Array.isArray(task.stages?.ideate?.data?.candidates)
        ? task.stages.ideate.data.candidates
        : [];
      const createdProjectId = task.stages?.create_project?.data?.project_id ?? task.project_id ?? null;
      const planner = task.stages?.ideate?.data?.planner ?? null;
      for (let i = 0; i < candidates.length; i += 1) {
        const c = candidates[i] ?? {};
        w0Candidates.push({
          id: `${taskId}:${i}`,
          taskId,
          taskStatus: task.status,
          topic: c.topic ?? '',
          angle: c.angle ?? '',
          score: nullableFiniteNumber(c.score),
          provenance: c.provenance ?? planner?.provenance ?? 'w0',
          basedOn: Array.isArray(c.based_on) ? c.based_on : [],
          createdProjectId,
          createdAt: task.created_at ?? null,
        });
      }
    }

    return {
      leads,
      w0Candidates,
      w0Tasks: tasks,
      opsAvailable,
      opsSource: source,
      opsReason: reason,
    };
  }

  function addTopicLead(payload = {}) {
    const topic = cleanText(payload.topic ?? payload.title, 200);
    if (!topic) {
      throw coded(400, 'TOPIC_REQUIRED', '请填写选题主题（topic）');
    }
    const ts = now();
    const record = {
      id: randomUUID(),
      topic,
      angle: cleanText(payload.angle, 500),
      source: cleanText(payload.source, 80) || 'manual',
      score: nullableFiniteNumber(payload.score),
      notes: cleanText(payload.notes, 2000),
      itemId: nullableText(payload.itemId ?? payload.item_id, 120),
      adoptedProjectId: null,
      adoptedAt: null,
      createdAt: ts,
      updatedAt: ts,
    };

    transaction(db, () => {
      putRecord(db, 'ops_topic_leads', record.id, record);
      appendEvent(db, {
        type: 'ops.lead.added',
        actor: 'studio.opsBridge',
        detail: {
          leadId: record.id,
          topic: record.topic,
          source: record.source,
        },
      });
    });
    return record;
  }

  async function triggerW0Collection(payload = {}) {
    const input = payload.input && typeof payload.input === 'object'
      ? { ...payload.input }
      : {
          source: payload.source ?? 'douyin',
          count: payload.count ?? 10,
          ...(Array.isArray(payload.items) ? { items: payload.items } : {}),
          ...(Array.isArray(payload.topics) ? { topics: payload.topics } : {}),
          ...(payload.target ? { target: payload.target } : {}),
        };
    const created = await opsFetch('POST', '/internal/ops/tasks', {
      workflow_id: 'W0',
      trigger_type: 'manual',
      input,
      ...(payload.idempotency_key ? { idempotency_key: payload.idempotency_key } : {}),
    });
    const taskId = created.data?.task?.task_id ?? created.data?.task?.id;
    if (!taskId) {
      throw coded(502, 'OPS_TASK_MISSING', 'Ops 未返回 W0 任务编号');
    }
    const runRes = await opsFetch('POST', `/internal/ops/tasks/${encodeURIComponent(taskId)}/run`, {});
    return {
      reused: Boolean(created.data?.reused),
      task: runRes.data?.task ?? created.data?.task,
      results: runRes.data?.results ?? [],
    };
  }

  async function adoptTopicLead(payload = {}) {
    const leadId = nullableText(payload.leadId, 120);
    const existingLead = leadId ? getRecord(db, 'ops_topic_leads', leadId) : null;
    if (leadId && !existingLead) {
      throw coded(404, 'LEAD_NOT_FOUND', '选题线索不存在');
    }

    const topic = cleanText(payload.title ?? payload.topic ?? existingLead?.topic, 120);
    if (!topic) {
      throw coded(400, 'TOPIC_REQUIRED', '请提供选题名称或选择有效线索');
    }
    const angle = cleanText(payload.angle ?? existingLead?.angle, 500);
    const briefParts = [
      cleanText(payload.brief, 9000),
      !payload.brief && angle ? `切入角度：${angle}` : '',
      !payload.brief && existingLead?.notes ? `备注：${existingLead.notes}` : '',
      !payload.brief && existingLead?.source ? `来源：${existingLead.source}` : '',
    ].filter(Boolean);
    const brief = briefParts.join('\n').slice(0, 10000);
    const script = cleanText(payload.script, 20000);
    const autoPlan = payload.autoPlan === true && Boolean(script);

    let projectRecord = null;
    let scriptRecord = null;
    let planRecord = null;

    if (autoPlan && orchestrateStoryPlanFn) {
      const orchestrated = await orchestrateStoryPlanFn({
        title: topic,
        brief,
        script,
        planningMode: payload.planningMode ?? 'deterministic',
        autoPreview: payload.autoPreview === true,
        autoApprove: payload.autoApprove === true,
      }, {
        db,
        runtime,
        projectApi,
        assetCatalogFn,
        resourceOverrides,
        readAssetIndexSafe,
        readCapabilitiesSafe,
        readSceneGeometry,
        requestPlanFn,
        directorModelConfigFn,
        ingestPlanModelCallsFn,
      });
      projectRecord = orchestrated.project;
      scriptRecord = orchestrated.script;
      planRecord = orchestrated.plan;
    } else {
      const createdProj = await projectApi('POST', '/api/projects', { name: topic, brief }, { db });
      projectRecord = createdProj.body;
      if (script) {
        const createdScript = await projectApi('POST', `/api/projects/${projectRecord.id}/scripts`, {
          title: topic,
          body: script,
          source: 'manual',
        }, { db });
        scriptRecord = createdScript.body;
      }
    }

    let updatedLead = existingLead;
    const ts = now();
    transaction(db, () => {
      if (existingLead) {
        updatedLead = {
          ...existingLead,
          adoptedProjectId: projectRecord.id,
          adoptedAt: ts,
          updatedAt: ts,
        };
        putRecord(db, 'ops_topic_leads', existingLead.id, updatedLead);
      }
      appendEvent(db, {
        type: 'ops.lead.adopted',
        projectId: projectRecord.id,
        planId: planRecord?.id ?? null,
        versionId: scriptRecord?.id ?? null,
        actor: 'studio.opsBridge',
        detail: {
          leadId: existingLead?.id ?? null,
          topic,
          autoPlan,
        },
      });
    });

    return {
      project: projectRecord,
      script: scriptRecord,
      plan: planRecord,
      lead: updatedLead,
    };
  }

  async function listSchedules(workflowId) {
    try {
      const qs = workflowId ? `?workflow_id=${encodeURIComponent(workflowId)}` : '';
      const { data } = await opsFetch('GET', `/internal/ops/schedules${qs}`, undefined, { timeoutMs: 4000 });
      return {
        available: true,
        reason: null,
        schedules: Array.isArray(data?.schedules) ? data.schedules : [],
      };
    } catch (err) {
      return {
        available: false,
        code: err?.code ?? 'OPS_UNREACHABLE',
        reason: err?.message ?? 'Ops 调度服务不可达',
        schedules: [],
      };
    }
  }

  async function createSchedule(payload = {}) {
    const workflowId = cleanText(payload.workflow_id, 20);
    const cron = cleanText(payload.cron, 80);
    if (!workflowId || !cron) {
      throw coded(400, 'SCHEDULE_INVALID', '请提供 workflow_id 与 5 段 cron 表达式');
    }
    const { data } = await opsFetch('POST', '/internal/ops/schedules', {
      workflow_id: workflowId,
      name: cleanText(payload.name, 100) || `${workflowId} 定时`,
      cron,
      enabled: payload.enabled !== false,
      input: payload.input && typeof payload.input === 'object' ? payload.input : {},
    });
    return data;
  }

  async function controlSchedule(id, action) {
    if (!['pause', 'resume', 'run'].includes(action)) {
      throw coded(400, 'SCHEDULE_ACTION_INVALID', '定时控制动作仅支持 pause / resume / run');
    }
    const cleanId = cleanText(id, 120);
    if (!cleanId) {
      throw coded(400, 'SCHEDULE_ID_REQUIRED', '缺少定时任务编号');
    }
    const { data } = await opsFetch('POST', `/internal/ops/schedules/${encodeURIComponent(cleanId)}/${action}`, {});
    return data;
  }

  async function readPublishJsonl(jsonlPath) {
    const raw = await readFile(jsonlPath, 'utf8').catch(() => '');
    if (!raw.trim()) return [];
    const items = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parsed = parseJsonSafe(trimmed, null);
      if (parsed && typeof parsed === 'object') items.push(parsed);
    }
    return items.reverse();
  }

  async function listPublishLedger() {
    const paths = resolvePaths({ project, runtime });
    const entries = sortDescByTime(listRecords(db, 'ops_publish_ledger'));
    const [jsonlRecords, w7Result] = await Promise.all([
      readPublishJsonl(paths.publishJsonl),
      listOpsTasks('W7', 50),
    ]);
    return {
      entries,
      jsonlRecords,
      w7Tasks: w7Result.tasks,
      opsAvailable: w7Result.opsAvailable,
      opsSource: w7Result.source,
      opsReason: w7Result.reason,
      limitationNote: LIMITATION_NOTE,
    };
  }

  function recordManualPublish(payload = {}) {
    const jobId = cleanText(payload.jobId ?? payload.job_id, 120);
    if (!jobId) {
      throw coded(400, 'JOB_ID_REQUIRED', '请填写或选择作品任务编号（jobId）');
    }
    const job = getRecord(db, 'jobs', jobId);
    if (!job) {
      throw coded(404, 'JOB_NOT_FOUND', `任务 ${jobId} 不存在，无法登记发布台账`);
    }

    const status = cleanText(payload.status, 40) || 'published';
    if (!['published', 'pending_manual', 'cancelled', 'failed'].includes(status)) {
      throw coded(400, 'PUBLISH_STATUS_INVALID', '发布状态必须为 published / pending_manual / cancelled / failed');
    }

    const ts = now();
    const record = {
      id: randomUUID(),
      jobId,
      projectId: nullableText(payload.projectId, 120) ?? job.input?.projectId ?? null,
      title: cleanText(payload.title ?? job.input?.brief, 160) || `成片 ${jobId.slice(0, 8)}`,
      platformItemId: nullableText(payload.platformItemId ?? payload.itemId, 160),
      publishUrl: nullableText(payload.publishUrl, 500),
      publishedAt: nullableText(payload.publishedAt, 80) ?? ts,
      status,
      method: 'manual_backfill',
      cliAutoPublish: false,
      aiLabel: true,
      notes: cleanText(payload.notes, 2000),
      createdAt: ts,
      updatedAt: ts,
    };

    transaction(db, () => {
      putRecord(db, 'ops_publish_ledger', record.id, record);
      appendEvent(db, {
        type: 'ops.publish.recorded',
        projectId: record.projectId,
        jobId: record.jobId,
        status: record.status,
        actor: 'studio.opsBridge',
        detail: {
          ledgerId: record.id,
          platformItemId: record.platformItemId,
          publishUrl: record.publishUrl,
          method: record.method,
          cliAutoPublish: record.cliAutoPublish,
          aiLabel: record.aiLabel,
        },
      });
    });

    return record;
  }

  async function triggerW7Preflight(payload = {}) {
    const jobId = cleanText(payload.jobId ?? payload.job_id, 120);
    if (!jobId) {
      throw coded(400, 'JOB_ID_REQUIRED', '请填写或选择作品任务编号（jobId）');
    }

    const douyin = await douyinStatus();
    if (!douyin.online) {
      throw coded(503, 'DOUYIN_OFFLINE', `抖音 CLI 服务（${douyin.url}）离线，无法执行 W7 平台预检`);
    }

    const created = await opsFetch('POST', '/internal/ops/tasks', {
      workflow_id: 'W7',
      trigger_type: 'manual',
      input: {
        job_id: jobId,
        title: cleanText(payload.title, 100) || '像素动画短片',
        description: cleanText(payload.description, 500),
        tags: Array.isArray(payload.tags) ? payload.tags.slice(0, 20) : [],
      },
      ...(payload.idempotency_key ? { idempotency_key: payload.idempotency_key } : {}),
    });

    const taskId = created.data?.task?.task_id ?? created.data?.task?.id;
    if (!taskId) {
      throw coded(502, 'OPS_TASK_MISSING', 'Ops 未返回 W7 任务编号');
    }

    const runRes = await opsFetch('POST', `/internal/ops/tasks/${encodeURIComponent(taskId)}/run`, {});
    const task = runRes.data?.task ?? created.data?.task;
    if (task?.status === 'failed' && task?.error_code === 'UPSTREAM_UNAVAILABLE') {
      throw coded(503, 'DOUYIN_OFFLINE', task.error || 'W7 平台预检上游不可用');
    }
    return {
      reused: Boolean(created.data?.reused),
      task,
      results: runRes.data?.results ?? [],
    };
  }

  async function readMetricsSnapshot(metricsPath) {
    const raw = await readFile(metricsPath, 'utf8').catch(() => '');
    if (!raw.trim()) return null;
    return parseJsonSafe(raw, null);
  }

  async function listMetrics() {
    const paths = resolvePaths({ project, runtime });
    const entries = sortDescByTime(listRecords(db, 'ops_metrics_feedback'));
    const [latestSnapshot, w8Result] = await Promise.all([
      readMetricsSnapshot(paths.metricsJson),
      listOpsTasks('W8', 50),
    ]);
    return {
      entries,
      latestSnapshot,
      w8Tasks: w8Result.tasks,
      opsAvailable: w8Result.opsAvailable,
      opsSource: w8Result.source,
      opsReason: w8Result.reason,
    };
  }

  function recordMetrics(payload = {}) {
    const ledgerId = nullableText(payload.ledgerId, 120);
    const ledger = ledgerId ? getRecord(db, 'ops_publish_ledger', ledgerId) : null;
    if (ledgerId && !ledger) {
      throw coded(404, 'LEDGER_NOT_FOUND', '关联的发布台账记录不存在');
    }

    const jobId = nullableText(payload.jobId ?? payload.job_id, 120) ?? ledger?.jobId ?? null;
    const job = jobId ? getRecord(db, 'jobs', jobId) : null;
    const projectId = nullableText(payload.projectId, 120) ?? ledger?.projectId ?? job?.input?.projectId ?? null;
    const platformItemId = nullableText(payload.platformItemId ?? payload.itemId, 160) ?? ledger?.platformItemId ?? null;
    const note = cleanText(payload.note, 2000);

    if (!ledgerId && !jobId && !platformItemId && !note) {
      throw coded(400, 'METRICS_TARGET_REQUIRED', '请至少关联发布台账、任务编号（jobId）、平台作品 ID 或填写反馈备注');
    }

    const ts = now();
    const record = {
      id: randomUUID(),
      ledgerId,
      jobId,
      projectId,
      platformItemId,
      playCount: nullableFiniteNumber(payload.playCount),
      completionRate: nullableFiniteNumber(payload.completionRate),
      diggCount: nullableFiniteNumber(payload.diggCount),
      commentCount: nullableFiniteNumber(payload.commentCount),
      shareCount: nullableFiniteNumber(payload.shareCount),
      note,
      source: cleanText(payload.source, 60) || 'manual_backfill',
      recordedAt: nullableText(payload.recordedAt, 80) ?? ts,
      createdAt: ts,
      updatedAt: ts,
    };

    transaction(db, () => {
      putRecord(db, 'ops_metrics_feedback', record.id, record);
      appendEvent(db, {
        type: 'ops.metrics.recorded',
        projectId: record.projectId,
        jobId: record.jobId,
        actor: 'studio.opsBridge',
        detail: {
          metricsId: record.id,
          ledgerId: record.ledgerId,
          platformItemId: record.platformItemId,
          playCount: record.playCount,
          completionRate: record.completionRate,
        },
      });
    });

    return record;
  }

  function deleteTopicLead(id) {
    const existing = getRecord(db, 'ops_topic_leads', String(id));
    if (!existing) throw coded(404, 'TOPIC_LEAD_NOT_FOUND', '选题线索不存在');
    transaction(db, () => {
      deleteRecord(db, 'ops_topic_leads', existing.id);
      appendEvent(db, { type: 'ops.w0.lead_deleted', actor: 'studio.opsBridge', detail: { leadId: existing.id } });
    });
    return { ok: true, deleted: true, id: existing.id };
  }

  function deletePublishRecord(id) {
    const existing = getRecord(db, 'ops_publish_ledger', String(id));
    if (!existing) throw coded(404, 'PUBLISH_RECORD_NOT_FOUND', '发布台账记录不存在');
    transaction(db, () => {
      deleteRecord(db, 'ops_publish_ledger', existing.id);
      appendEvent(db, { type: 'ops.w7.deleted', actor: 'studio.opsBridge', detail: { ledgerId: existing.id } });
    });
    return { ok: true, deleted: true, id: existing.id };
  }

  function deleteMetricsRecord(id) {
    const existing = getRecord(db, 'ops_metrics_feedback', String(id));
    if (!existing) throw coded(404, 'METRICS_RECORD_NOT_FOUND', '运营数据记录不存在');
    transaction(db, () => {
      deleteRecord(db, 'ops_metrics_feedback', existing.id);
      appendEvent(db, { type: 'ops.w8.deleted', actor: 'studio.opsBridge', detail: { metricsId: existing.id } });
    });
    return { ok: true, deleted: true, id: existing.id };
  }

  return {
    douyinStatus,
    overview,
    listTopicLeads,
    addTopicLead,
    deleteTopicLead,
    triggerW0Collection,
    adoptTopicLead,
    listSchedules,
    createSchedule,
    controlSchedule,
    listPublishLedger,
    recordManualPublish,
    deletePublishRecord,
    triggerW7Preflight,
    listMetrics,
    recordMetrics,
    deleteMetricsRecord,
  };
}
