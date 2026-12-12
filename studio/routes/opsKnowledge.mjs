import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fail } from '../db.mjs';
import { request } from '../pipeline.mjs';
import {
  knowledgeSummary,
  listReferences, getReference, createManualReference, analyzeReferenceWithModel, deleteReference,
  listCases, saveCase, updateCase, deleteCase,
  listRules, saveRule, updateRule, activateRule, rollbackRule, deleteRule,
  retrieveKnowledgeForTask,
  listExperiments, createExperiment, decideExperiment,
  suggestOptimizations,
} from '../knowledge.mjs';
import {
  ARCHIVE_CATEGORIES,
  ARCHIVE_STATUSES,
  PACK_DIMENSIONS,
  importGeminiPack,
  importGeminiPackBatch,
  importLocalPacksDir,
  updateReferenceArchive,
  batchUpdateReferences,
  batchDeleteReferences,
  readPackFile,
  cleanupPackFiles,
  promotePackCandidates,
  batchPromoteCandidates,
  reparseKnowledgeReference,
  batchReparseKnowledgeReferences,
} from '../knowledgePack.mjs';

export function createOpsHelpers({ runtime, project }) {
  const OPS_BASE = process.env.STUDIO_OPS ?? 'http://host.docker.internal:8788';
  const OPS_FALLBACK = process.env.STUDIO_OPS_FALLBACK ?? 'http://127.0.0.1:8788';
  const W2_WEBHOOK = process.env.STUDIO_N8N_W2 ?? 'http://n8n:5678/webhook/ai3/w2';

  async function opsToken() {
    for (const candidate of [process.env.STUDIO_OPS_TOKEN_FILE, join(project, '06_n8n调度', 'data', 'ops.token'), join(runtime, 'ops.token')].filter(Boolean)) {
      const value = await readFile(candidate, 'utf8').catch(() => '');
      if (value.trim()) return value.trim();
    }
    throw fail(503, '调度适配器令牌不可用：请先在 06_n8n调度 启动调度适配器');
  }

  async function opsRequest(method, path, payload) {
    const token = await opsToken();
    let lastError;
    for (const base of [OPS_BASE, OPS_FALLBACK]) {
      try {
        const response = await fetch(`${base}${path}`, {
          method, headers: { 'content-type': 'application/json', 'x-ops-key': token },
          body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(30000),
        });
        const text = await response.text();
        let body = {};
        try { body = text ? JSON.parse(text) : {}; } catch { body = { error: text.slice(0, 300) }; }
        if (!response.ok) {
          const error = fail(response.status, body.error ?? `调度适配器 HTTP ${response.status}`);
          error.code = body.code ?? `OPS_HTTP_${response.status}`;
          throw error;
        }
        return body;
      } catch (error) {
        if (error.status) throw error;
        lastError = error;
      }
    }
    throw fail(503, `调度适配器不可达：${String(lastError?.message ?? '').slice(0, 200)}`);
  }

  return { opsRequest, W2_WEBHOOK };
}

export async function handleOpsRoutes(ctx, { method, path, payload, requestIn, reply }) {
  const { opsHelpers, opsBridge, planHelpers } = ctx;
  const { opsRequest, W2_WEBHOOK } = opsHelpers;
  const { triggerAutoPreview } = planHelpers;

  if (method === 'POST' && path === '/api/ops/tasks') {
    const workflow = String(payload.workflow_id ?? '');
    if (!['W2', 'W5'].includes(workflow)) throw fail(400, '工作台只允许提交 W2 导演创作与 W5 作品评审');
    const taskRequest = { workflow_id: workflow, trigger_type: 'manual', project_id: payload.project_id ?? null, input: payload.input ?? {} };
    const created = await opsRequest('POST', '/internal/ops/tasks', taskRequest);
    const webhook = workflow === 'W2' ? W2_WEBHOOK : (process.env.STUDIO_N8N_W5 ?? 'http://n8n:5678/webhook/ai3/w5');
    const trigger = await request(webhook, { data: taskRequest, timeout: 8000 }).then(() => 'triggered').catch(error => `trigger_failed: ${String(error.message).slice(0, 160)}`);
    return reply({ task: created.task, reused: Boolean(created.reused), n8n: trigger }, 202);
  }
  const opsTaskMatch = /^\/api\/ops\/tasks\/([a-f0-9-]{36})(?:\/(confirm|run|retry))?$/.exec(path);
  if (opsTaskMatch) {
    const [, id, action] = opsTaskMatch;
    if (method === 'GET' && !action) return reply(await opsRequest('GET', `/internal/ops/tasks/${id}`));
    if (method === 'POST' && action === 'confirm') {
      return reply(await opsRequest('POST', `/internal/ops/tasks/${id}/confirm`, { approve: payload.approve === true, notes: payload.notes ?? '', by: 'workbench' }));
    }
    if (method === 'POST' && action === 'run') return reply(await opsRequest('POST', `/internal/ops/tasks/${id}/run`, {}));
    if (method === 'POST' && action === 'retry') return reply(await opsRequest('POST', `/internal/ops/tasks/${id}/retry`, {}));
  }

  if (method === 'GET' && path === '/api/douyin/status') {
    return reply(await opsBridge.douyinStatus());
  }
  if (method === 'GET' && path === '/api/ops/overview') {
    return reply(await opsBridge.overview());
  }
  if (method === 'GET' && path === '/api/ops/w0') {
    return reply(await opsBridge.listTopicLeads());
  }
  if (method === 'POST' && path === '/api/ops/w0') {
    const action = payload?.action ? String(payload.action).trim() : 'lead';
    if (action === 'collect') {
      return reply(await opsBridge.triggerW0Collection(payload), 202);
    }
    if (action === 'lead') {
      return reply(opsBridge.addTopicLead(payload), 201);
    }
    throw fail(400, 'action 必须为 lead 或 collect');
  }
  const w0ItemMatch = /^\/api\/ops\/w0\/([^/]+)$/.exec(path);
  if (w0ItemMatch && method === 'DELETE') {
    return reply(opsBridge.deleteTopicLead(decodeURIComponent(w0ItemMatch[1])));
  }
  if (method === 'POST' && path === '/api/ops/w0/adopt') {
    const result = await opsBridge.adoptTopicLead(payload);
    if (result?.plan?.id && result.plan.validation?.status !== 'blocked' && payload?.autoPreview === true) {
      const queued = triggerAutoPreview(result.plan.id);
      if (queued?.plan) result.plan = queued.plan;
    }
    return reply(result, 201);
  }
  if (method === 'GET' && path === '/api/ops/schedules') {
    const workflowId = new URL(requestIn.url, 'http://localhost').searchParams.get('workflow_id') ?? undefined;
    return reply(await opsBridge.listSchedules(workflowId));
  }
  if (method === 'POST' && path === '/api/ops/schedules') {
    return reply(await opsBridge.createSchedule(payload), 201);
  }
  const opsScheduleActionMatch = /^\/api\/ops\/schedules\/([^/]+)\/(pause|resume|run)$/.exec(path);
  if (opsScheduleActionMatch && method === 'POST') {
    const [, schedId, schedAction] = opsScheduleActionMatch;
    return reply(await opsBridge.controlSchedule(decodeURIComponent(schedId), schedAction));
  }
  if (method === 'GET' && path === '/api/ops/w7') {
    return reply(await opsBridge.listPublishLedger());
  }
  if (method === 'POST' && path === '/api/ops/w7') {
    return reply(opsBridge.recordManualPublish(payload), 201);
  }
  const w7ItemMatch = /^\/api\/ops\/w7\/([^/]+)$/.exec(path);
  if (w7ItemMatch && method === 'DELETE') {
    return reply(opsBridge.deletePublishRecord(decodeURIComponent(w7ItemMatch[1])));
  }
  if (method === 'POST' && path === '/api/ops/w7/preflight') {
    return reply(await opsBridge.triggerW7Preflight(payload), 202);
  }
  if (method === 'GET' && path === '/api/ops/w8') {
    return reply(await opsBridge.listMetrics());
  }
  if (method === 'POST' && path === '/api/ops/w8') {
    return reply(opsBridge.recordMetrics(payload), 201);
  }
  const w8ItemMatch = /^\/api\/ops\/w8\/([^/]+)$/.exec(path);
  if (w8ItemMatch && method === 'DELETE') {
    return reply(opsBridge.deleteMetricsRecord(decodeURIComponent(w8ItemMatch[1])));
  }

  return undefined;
}

export async function handleKnowledgeRoutes(ctx, { method, path, payload, requestIn, reply }) {
  const { db, runtime, project, sealer } = ctx;
  if (!path.startsWith('/api/knowledge/')) return undefined;

  const kQuery = new URL(requestIn.url, 'http://localhost').searchParams;
  if (method === 'GET' && path === '/api/knowledge/summary') {
    const hasPreview = ['genre', 'stage', 'query', 'script', 'preview'].some(k => kQuery.get(k) !== null);
    const previewParams = hasPreview ? {
      genre: kQuery.get('genre') ?? '',
      stage: kQuery.get('stage') ?? '',
      query: kQuery.get('query') ?? '',
      script: kQuery.get('script') ?? '',
      maxRules: kQuery.get('maxRules') ?? 5,
      maxCases: kQuery.get('maxCases') ?? 3,
      maxChars: kQuery.get('maxChars') ?? 1800,
    } : null;
    return reply(await knowledgeSummary(db, sealer, previewParams));
  }
  if (method === 'GET' && path === '/api/knowledge/taxonomy') {
    return reply({
      categories: ARCHIVE_CATEGORIES,
      statuses: ARCHIVE_STATUSES,
      dimensions: PACK_DIMENSIONS,
    });
  }
  if (method === 'GET' && path === '/api/knowledge/references') {
    return reply(listReferences(db));
  }
  if (method === 'POST' && path === '/api/knowledge/references') {
    return reply(createManualReference(db, payload), 201);
  }
  if (method === 'POST' && path === '/api/knowledge/references/import-pack') {
    return reply(await importGeminiPack({ db, runtime, payload }), 201);
  }
  if (method === 'POST' && path === '/api/knowledge/references/import-pack-batch') {
    return reply(await importGeminiPackBatch({ db, runtime, payload }), 201);
  }
  if (method === 'POST' && path === '/api/knowledge/references/import-local') {
    return reply(await importLocalPacksDir({ db, runtime, project, payload }), 201);
  }
  if (method === 'POST' && path === '/api/knowledge/references/batch-update') {
    return reply(batchUpdateReferences(db, payload));
  }
  if (method === 'POST' && path === '/api/knowledge/references/batch-delete') {
    return reply(await batchDeleteReferences(db, runtime, payload));
  }
  if (method === 'POST' && path === '/api/knowledge/references/batch-promote') {
    return reply(batchPromoteCandidates(db, payload));
  }
  if (method === 'POST' && path === '/api/knowledge/references/batch-reparse') {
    return reply(await batchReparseKnowledgeReferences({ db, runtime, payload }));
  }
  const refFileMatch = /^\/api\/knowledge\/references\/([^/]+)\/files\/([^/]+)$/.exec(path);
  if (refFileMatch && method === 'GET') {
    return reply(await readPackFile({
      db,
      runtime,
      refId: decodeURIComponent(refFileMatch[1]),
      filename: decodeURIComponent(refFileMatch[2]),
    }));
  }
  const refPromoteMatch = /^\/api\/knowledge\/references\/([^/]+)\/promote-candidates$/.exec(path);
  if (refPromoteMatch && method === 'POST') {
    return reply(promotePackCandidates(db, decodeURIComponent(refPromoteMatch[1]), payload));
  }
  const refReparseMatch = /^\/api\/knowledge\/references\/([^/]+)\/reparse$/.exec(path);
  if (refReparseMatch && method === 'POST') {
    return reply(await reparseKnowledgeReference({
      db,
      runtime,
      id: decodeURIComponent(refReparseMatch[1]),
      payload,
    }));
  }
  const refMatch = /^\/api\/knowledge\/references\/([^/]+)$/.exec(path);
  if (refMatch) {
    const refId = decodeURIComponent(refMatch[1]);
    if (method === 'GET') {
      const rec = getReference(db, refId);
      if (!rec) throw fail(404, '参考拆解记录不存在');
      return reply(rec);
    }
    if (['PUT', 'PATCH'].includes(method)) {
      return reply(updateReferenceArchive(db, refId, payload));
    }
    if (method === 'DELETE') {
      const deleted = deleteReference(db, refId);
      await cleanupPackFiles(runtime, refId);
      return reply(deleted);
    }
  }
  if (method === 'POST' && path === '/api/knowledge/analyze') {
    return reply(await analyzeReferenceWithModel({ db, runtime, sealer, payload }), 201);
  }
  if (method === 'GET' && path === '/api/knowledge/cases') {
    return reply(listCases(db, {
      genre: kQuery.get('genre') ?? '',
      stage: kQuery.get('stage') ?? '',
      status: kQuery.get('status') ?? '',
      referenceId: kQuery.get('referenceId') ?? '',
      tag: kQuery.get('tag') ?? '',
      q: kQuery.get('q') ?? kQuery.get('query') ?? '',
    }));
  }
  if (method === 'POST' && path === '/api/knowledge/cases') {
    return reply(saveCase(db, payload), 201);
  }
  const caseMatch = /^\/api\/knowledge\/cases\/([^/]+)$/.exec(path);
  if (caseMatch) {
    const caseId = decodeURIComponent(caseMatch[1]);
    if (['PUT', 'PATCH'].includes(method)) return reply(updateCase(db, caseId, payload));
    if (method === 'DELETE') return reply(deleteCase(db, caseId));
  }
  if (method === 'GET' && path === '/api/knowledge/rules') {
    return reply(listRules(db, {
      stage: kQuery.get('stage') ?? '',
      genre: kQuery.get('genre') ?? '',
      status: kQuery.get('status') ?? '',
      q: kQuery.get('q') ?? kQuery.get('query') ?? '',
    }));
  }
  if (method === 'POST' && path === '/api/knowledge/rules') {
    return reply(saveRule(db, payload), 201);
  }
  const ruleActionMatch = /^\/api\/knowledge\/rules\/([^/]+)\/(activate|rollback)$/.exec(path);
  if (ruleActionMatch && method === 'POST') {
    const ruleId = decodeURIComponent(ruleActionMatch[1]);
    const action = ruleActionMatch[2];
    if (action === 'activate') return reply(activateRule(db, ruleId, payload));
    return reply(rollbackRule(db, ruleId, payload));
  }
  const ruleMatch = /^\/api\/knowledge\/rules\/([^/]+)$/.exec(path);
  if (ruleMatch) {
    const ruleId = decodeURIComponent(ruleMatch[1]);
    if (['PUT', 'PATCH'].includes(method)) return reply(updateRule(db, ruleId, payload));
    if (method === 'DELETE') return reply(deleteRule(db, ruleId));
  }
  if (method === 'POST' && path === '/api/knowledge/retrieve') {
    return reply(retrieveKnowledgeForTask(db, payload));
  }
  if (method === 'GET' && path === '/api/knowledge/experiments') {
    return reply(listExperiments(db));
  }
  if (method === 'POST' && path === '/api/knowledge/experiments') {
    return reply(createExperiment(db, payload), 201);
  }
  const expDecideMatch = /^\/api\/knowledge\/experiments\/([^/]+)\/decide$/.exec(path);
  if (expDecideMatch && method === 'POST') {
    return reply(decideExperiment(db, decodeURIComponent(expDecideMatch[1]), payload));
  }
  if (method === 'POST' && path === '/api/knowledge/optimize') {
    return reply(await suggestOptimizations({ db, sealer, payload }));
  }

  return undefined;
}
