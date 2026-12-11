import { randomUUID, createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, dataDir, projectRoot } from './config.mjs';
import {
  douyin, renderer, studio, studioInternal, agentRun, agentAvailable,
  directorSubmit, directorTask, directorResult,
  writeArtifact, sha256, hashFile, fileInfo, UpstreamError,
} from './clients.mjs';

/**
 * W0–W8 工作流阶段定义。
 * 只消费已冻结契约（工作台公开接口 / 内部阶段接口 / AI-6 douyin-service / AI-2 模型层约定入口）。
 */

export const WORKFLOWS = {
  W0: { name: '抖音内容采集与选题策划', trigger: 'schedule|manual', stages: ['auth_check', 'collect', 'normalize', 'dedupe', 'ideate', 'create_project'] },
  W1: { name: '剧本创作', trigger: 'manual', stages: ['script_input', 'script_review', 'script_save'] },
  W2: { name: '导演创作', trigger: 'manual', stages: ['asset_query', 'director_plan', 'plan_review', 'plan_save', 'dsl_validate', 'ir_compile', 'godot_preview', 'human_confirm'] },
  W4: { name: '动画生产', trigger: 'manual|dispatch', stages: ['prepare', 'monitor'] },
  W5: { name: '作品评审', trigger: 'manual', stages: ['tech_gate', 'ai_review', 'human_gate', 'feedback_save', 'rework'] },
  W6: { name: '导演优化', trigger: 'manual|event', stages: ['collect_signals', 'propose_updates', 'knowledge_save'] },
  W7: { name: '抖音作品发布', trigger: 'manual', stages: ['prepare_publish', 'platform_preflight', 'human_confirm', 'publish_cli', 'publish_record'] },
  W8: { name: '作品数据回收', trigger: 'schedule|manual', stages: ['query_published', 'collect_metrics', 'archive', 'handoff'] },
};

const GATES = { W2: 'human_confirm', W5: 'human_gate', W7: 'human_confirm' };
const BLOCKING = new Set(['AUTH_REQUIRED', 'UNSUPPORTED_CAPABILITY', 'MODEL_NOT_CONFIGURED', 'DEPENDENCY_UNAVAILABLE']);

function nowIso() { return new Date().toISOString(); }

function blocked(code, message, detail) {
  return { status: 'blocked', code, message, detail };
}

function skip(code, message) {
  return { status: 'skipped', code, message };
}

/** 统一产物登记：写文件 + 计算 sha256。 */
function artifact(task, name, value) {
  const entry = writeArtifact(task.id, name, value);
  return { name, ...entry };
}

function dslOf(task) {
  return task.stages?.director_plan?.data?.dsl ?? task.input?.dsl ?? null;
}

// ---------- W0 ----------
async function w0_auth_check(task) {
  if (task.input?.source === 'manual') {
    return { status: 'ok', data: { mode: 'manual', logged_in: null }, warnings: [{ code: 'AUTH_NOT_REQUIRED', message: '人工素材模式不依赖授权' }] };
  }
  const { payload } = await douyin('GET', '/api/douyin/v1/auth/status');
  const auth = payload.data ?? {};
  const record = artifact(task, 'auth-status.json', auth);
  if (auth.logged_in !== true) {
    return {
      status: 'blocked', code: 'AUTH_REQUIRED',
      message: `抖音授权未完成，缺少 scope：${(auth.missing_scopes ?? []).join(', ') || '未知'}；任务暂停，授权完成后可重试`,
      data: { logged_in: false, missing_scopes: auth.missing_scopes ?? [] }, artifacts: [record],
    };
  }
  return { status: 'ok', data: { logged_in: true, open_id_masked: auth.open_id_masked, expires_at: auth.expires_at }, artifacts: [record] };
}

async function w0_collect(task) {
  const input = task.input ?? {};
  if (input.source === 'manual') {
    if (!Array.isArray(input.items) || !input.items.length) throw Object.assign(new Error('人工素材模式必须提供至少 1 条 items'), { status: 400, code: 'INVALID_INPUT' });
    const record = artifact(task, 'collection-raw.json', { source: 'manual', provided_at: nowIso(), items: input.items });
    return { status: 'ok', data: { source: 'manual', count: input.items.length }, artifacts: [record] };
  }
  const range = input.time_range ?? {};
  const count = Math.min(Math.max(Number(input.count ?? 10), 1), 30);
  const own = await douyin('POST', '/api/douyin/v1/videos/list', { count, min_time: range.min_time ?? 0, max_time: range.max_time ?? Date.now() });
  const favorites = await douyin('POST', '/api/douyin/v1/favorites', { count, min_time: range.min_time_us ?? 0, max_time: range.max_time_us ?? Date.now() * 1000 });
  const record = artifact(task, 'collection-raw.json', {
    source: 'own+favorites', collected_at: nowIso(), count_window: { count, min_time: range.min_time ?? 0, max_time: range.max_time ?? null },
    own: own.payload, favorites: favorites.payload,
  });
  return {
    status: 'ok',
    data: { source: 'own+favorites', own_count: own.payload?.normalized_items?.length ?? 0, favorites_count: favorites.payload?.data?.items?.length ?? null },
    artifacts: [record],
  };
}

async function w0_normalize(task) {
  const raw = JSON.parse(readFileSync(join(dataDir, 'tasks', task.id, 'collection-raw.json'), 'utf8'));
  let items = [];
  if (raw.source === 'manual') {
    items = raw.items.map((item, index) => ({
      item_key: sha256(`${item.item_id ?? `manual-${index}`}|${item.desc ?? item.title ?? ''}`),
      item_id: item.item_id ?? null, title: item.title ?? item.desc ?? null,
      create_time: item.create_time ?? null, duration: item.duration ?? null,
      metrics: item.metrics ?? null, source: 'manual',
    }));
  } else {
    const own = raw.own?.normalized_items ?? [];
    const favorites = raw.favorites?.data?.items ?? raw.favorites?.normalized_items ?? [];
    const map = (item, source) => ({
      item_key: sha256(`${item.item_id ?? item.itemId ?? ''}|${item.desc ?? item.title ?? item.video_description ?? ''}`),
      item_id: item.item_id ?? item.itemId ?? null,
      title: item.desc ?? item.title ?? item.video_description ?? null,
      create_time: item.create_time ?? item.createTime ?? null,
      duration: item.duration ?? null,
      metrics: item.metrics ?? null,
      source,
    });
    items = [...own.map(item => map(item, 'own')), ...favorites.map(item => map(item, 'favorites'))];
  }
  const record = artifact(task, 'normalized-items.json', { normalized_at: nowIso(), items });
  return { status: 'ok', data: { count: items.length }, artifacts: [record] };
}

async function w0_dedupe(task) {
  const normalized = JSON.parse(readFileSync(join(dataDir, 'tasks', task.id, 'normalized-items.json'), 'utf8')).items;
  const { db } = await import('./db.mjs');
  const fresh = [];
  const duplicates = [];
  for (const item of normalized) {
    const exists = db.prepare('SELECT 1 FROM collected_items WHERE item_key=?').get(item.item_key);
    if (exists) duplicates.push(item.item_key);
    else {
      db.prepare('INSERT INTO collected_items (item_key, item_id, source, first_task_id, first_seen_at, payload) VALUES (?,?,?,?,?,?)')
        .run(item.item_key, item.item_id, item.source, task.id, nowIso(), JSON.stringify(item));
      fresh.push(item);
    }
  }
  const record = artifact(task, 'dedupe-result.json', {
    rule: '同一 item_key（item_id + 文案 sha256）在本项目历史采集中只计一次',
    input: normalized.length, fresh: fresh.length, duplicates: duplicates.length, fresh_items: fresh,
  });
  return { status: 'ok', data: { input: normalized.length, fresh: fresh.length, duplicates: duplicates.length, items: fresh }, artifacts: [record] };
}

function scoreCandidate(item, index, seenKeywords) {
  const metrics = item.metrics ?? {};
  const engagement = Number(metrics.digg_count ?? 0) + Number(metrics.comment_count ?? 0) * 2 + Number(metrics.share_count ?? 0) * 3;
  const recency = item.create_time ? Math.max(0, 1 - (Date.now() - Number(item.create_time)) / (30 * 86400000)) : 0.3;
  const novelty = seenKeywords.has(item.item_key) ? 0 : 1;
  return Number((engagement / 100 + recency * 3 + novelty * 2 - index * 0.05).toFixed(3));
}

async function w0_ideate(task) {
  const input = task.input ?? {};
  const dedupe = task.stages?.dedupe?.data ?? {};
  const items = (dedupe.items ?? []).slice(0, 12);
  const candidates = Array.isArray(input.topics) && input.topics.length
    ? input.topics.slice(0, 5).map((topic, index) => ({
        topic: String(topic).slice(0, 120), angle: '用户给定方向', score: 10 - index, based_on: [], provenance: 'user_topic',
      }))
    : items.slice(0, 5).map((item, index) => ({
        topic: (item.title ?? item.item_id ?? '未命名素材').slice(0, 80),
        angle: item.source === 'favorites' ? '收藏作品的叙事结构复用' : '本人已发作品的主题延展',
        score: scoreCandidate(item, index, new Set()), based_on: [item.item_key], provenance: 'rules-v1',
      }));

  let planner = { provenance: 'rules-v1', model: null, note: 'AI-2 模型层未绑定 planner/script_writer，本轮使用确定性规则打分；不冒充 AI 输出' };
  if (await agentAvailable('script_writer')) {
    try {
      const { payload } = await agentRun('script_writer', {
        task: '选题策划', material: items, target: input.target ?? '15-30 秒二维像素动画',
        requirement: '输出 {"candidates":[{"topic","angle","score"}]}，只能引用给定素材',
      }, { type: 'object' });
      const list = payload?.output?.candidates ?? payload?.candidates;
      if (Array.isArray(list) && list.length) {
        candidates.splice(0, candidates.length, ...list.slice(0, 5).map(item => ({ ...item, provenance: `agent:${payload.model ?? 'ai-2'}` })));
        planner = { provenance: 'ai-2', model: payload.model ?? null, note: null };
      }
    } catch (error) {
      planner = { provenance: 'rules-v1', model: null, note: `模型层调用失败，已回退规则打分：${error.code ?? error.message}` };
    }
  }
  const record = artifact(task, 'topic-candidates.json', { generated_at: nowIso(), planner, candidates });
  return { status: 'ok', data: { planner, candidates }, artifacts: [record] };
}

async function w0_create_project(task) {
  const input = task.input ?? {};
  const candidates = task.stages?.ideate?.data?.candidates ?? [];
  const chosen = input.topic ? { topic: input.topic, angle: input.angle ?? '用户指定' } : candidates[0];
  const fresh = task.stages?.dedupe?.data?.fresh;
  if (!chosen) {
    if (fresh === 0) {
      return {
        status: 'skipped', code: 'NO_NEW_MATERIAL',
        message: '本轮采集去重后没有新增素材，按幂等规则不创建新项目，避免重复生产',
        data: { fresh: 0, duplicates: task.stages?.dedupe?.data?.duplicates ?? null },
      };
    }
    throw Object.assign(new Error('没有可用选题，无法创建候选项目'), { status: 422, code: 'NO_CANDIDATE' });
  }
  const name = String(input.project_name ?? chosen.topic).slice(0, 100);
  const brief = String(input.brief ?? `${chosen.topic}\n角度：${chosen.angle}\n来源：W0 ${task.id}\n证据：topic-candidates.json`).slice(0, 8000);
  const { payload } = await studio('POST', '/api/projects', { name, brief });
  const record = artifact(task, 'project.json', payload);
  return { status: 'ok', data: { project_id: payload.id, name: payload.name, topic: chosen.topic }, artifacts: [record], project_id: payload.id };
}

// ---------- W1 ----------
async function w1_script_input(task) {
  const input = task.input ?? {};
  let body = String(input.script ?? '').trim();
  let source = 'manual';
  let model = null;
  if (!body) {
    if (!(await agentAvailable('script_writer'))) {
      return blocked('MODEL_NOT_CONFIGURED', '未提供人工剧本，且 AI-2 未绑定 script_writer 模型；剧本生成不可执行', { agent: 'script_writer' });
    }
    const { payload } = await agentRun('script_writer', {
      task: '短剧剧本', topic: input.topic, duration_seconds: input.duration ?? 20,
      assets: input.assets ?? [], requirement: '只输出台词正文，每行一句，共 3-6 句，每句不超过 30 字',
    }, { type: 'text' });
    body = String(payload?.output?.text ?? payload?.text ?? '').trim();
    source = 'ai'; model = payload?.model ?? null;
  }
  const lines = body.split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length < 1 || lines.length > 24) throw Object.assign(new Error('剧本需要 1-24 句台词'), { status: 422, code: 'SCRIPT_LINE_COUNT' });
  if (lines.some(line => line.length > 250)) throw Object.assign(new Error('单句台词不得超过 250 字'), { status: 422, code: 'SCRIPT_LINE_LENGTH' });
  const record = artifact(task, 'script.json', { title: input.title ?? '未命名剧本', body, lines, source, model });
  return { status: 'ok', data: { title: input.title ?? '未命名剧本', body, lines, source, model }, artifacts: [record] };
}

const BANNED = ['代刷', '赌博', '私彩', '枪支', '毒品'];

async function w1_script_review(task) {
  const script = task.stages?.script_input?.data;
  if (!script) throw new Error('缺少剧本输入');
  const issues = [];
  if (script.lines.length > 8) issues.push('台词句数超过 8 句，20 秒动画难以承载');
  for (const [index, line] of script.lines.entries()) {
    if (line.length > 30) issues.push(`第 ${index + 1} 句超过 30 字，配音时长会溢出`);
    if (BANNED.some(word => line.includes(word))) issues.push(`第 ${index + 1} 句包含平台风险词`);
  }
  const estimateSeconds = script.lines.reduce((sum, line) => sum + line.length / 4.2, 0);
  if (estimateSeconds > 30) issues.push(`按 4.2 字/秒估算配音 ${estimateSeconds.toFixed(1)} 秒，超过 30 秒`);
  const review = { reviewer: 'rules-v1', pass: issues.length === 0, issues, estimate_seconds: Number(estimateSeconds.toFixed(2)), reviewed_at: nowIso() };
  const record = artifact(task, 'script-review.json', review);
  if (!review.pass) {
    return { status: 'failed', code: 'SCRIPT_REVIEW_FAILED', message: `剧本审核未通过：${issues.join('；')}`, artifacts: [record], data: review };
  }
  return { status: 'ok', data: review, artifacts: [record] };
}

async function w1_script_save(task) {
  const projectId = task.project_id ?? task.input?.project_id;
  if (!projectId) throw Object.assign(new Error('缺少 project_id，无法保存剧本版本'), { status: 400, code: 'PROJECT_REQUIRED' });
  const script = task.stages?.script_input?.data;
  const { payload } = await studio('POST', `/api/projects/${projectId}/scripts`, {
    title: script.title, body: script.body, source: script.source === 'ai' ? 'ai' : 'manual',
  });
  const record = artifact(task, 'script-version.json', payload);
  return { status: 'ok', data: { script_version_id: payload.id, version_no: payload.versionNo }, artifacts: [record] };
}

// ---------- W2 ----------
const DIRECTOR_DONE = new Set(['succeeded', 'awaiting_review']);
const DIRECTOR_FAILED = new Set(['failed', 'timed_out', 'cancelled']);

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function w2_asset_query(task) {
  const { payload } = await studio('GET', '/api/resources');
  const production = (payload ?? []).filter(item => item.production === true && !item.archived);
  const requested = Array.isArray(task.input?.assets) ? task.input.assets : [];
  const missing = requested.filter(ref => !production.some(item => item.id === ref));
  if (missing.length) throw Object.assign(new Error(`资产不在生产白名单：${missing.join(', ')}`), { status: 422, code: 'ASSET_NOT_PRODUCTION' });
  const record = artifact(task, 'assets.json', { queried_at: nowIso(), requested, production });
  return { status: 'ok', data: { assets: production.map(({ id, name, kind, sha256 }) => ({ id, name, kind, sha256 })), requested }, artifacts: [record] };
}

/**
 * 导演方案：提交独立导演服务的异步 /v1/tasks，保存真实任务号后轮询。
 * - 已存在 director_task_id 时只续查原任务，不重复提交（n8n 重试 / 调度重启安全）。
 * - 轮询超过等待窗口返回 pending，任务下轮从同一导演任务继续。
 * - 结果同时保存“展示方案”与“可编译 DSL”，二者字段不同，后续 W4 只吃 DSL。
 */
async function w2_director_plan(task) {
  const input = task.input ?? {};
  if (input.dsl) {
    if (input.dsl.dsl !== 'director-dsl' || !Array.isArray(input.dsl.timeline)) {
      throw Object.assign(new Error('导入的 DSL 不是 director-dsl/0.1 文档'), { status: 422, code: 'DSL_INVALID' });
    }
    const record = artifact(task, 'dsl.json', input.dsl);
    return { status: 'ok', data: { dsl: input.dsl, source: 'human_import' }, artifacts: [record] };
  }

  let directorTaskId = task.stages?.director_plan?.data?.director_task_id ?? null;
  let binding = null;
  if (!directorTaskId) {
    const probe = await studioInternal('/internal/agents/director-config', {});
    binding = probe.payload;
    if (!binding?.configured) {
      return blocked('MODEL_NOT_CONFIGURED', '工作台未绑定 director 模型，AI 导演无法调用；请提供人工方案 DSL 或先完成模型绑定与能力测试', {
        agent: 'director', detail: binding?.error ?? null,
      });
    }
    const projectId = task.project_id ?? input.project_id ?? null;
    const brief = String(input.brief ?? '').trim();
    const fallback = `导演一条时长 15 至 30 秒的二维像素动画短片，项目 ${projectId ?? '未命名'}，竖屏构图，台词自然。`;
    const modelConfig = {
      providerId: binding.providerId ?? null,
      modelId: binding.modelId ?? null,
      baseUrl: binding.baseUrl,
      modelName: binding.modelName,
      params: binding.params ?? null,
      capabilities: binding.capabilities ?? null,
      apiKey: binding.apiKey ?? null,
    };
    const submitted = await directorSubmit({
      title: String(input.title ?? '导演方案').slice(0, 200),
      brief: (brief.length >= 10 ? brief : `${brief}${brief ? '。' : ''}${fallback}`).slice(0, 60000),
      script: input.script ? String(input.script) : null,
      productionId: projectId,
      mode: 'api',
      modelConfig,
      budget: { maxWallClockMs: 1200000, maxModelCalls: 20, maxToolCalls: 32 },
      reviewRequired: false,
      idempotencyKey: `W2:${task.id}:director`,
      tags: ['w2', task.id],
    });
    directorTaskId = submitted.payload?.task?.id;
    if (!directorTaskId) throw Object.assign(new Error('导演服务没有返回任务编号'), { status: 502, code: 'DIRECTOR_NO_TASK' });
    const record = artifact(task, 'director-task.json', {
      director_task_id: directorTaskId, production_id: submitted.payload.task.productionId,
      submitted_at: nowIso(), model: submitted.payload.task.modelSnapshot ?? null, idempotency_key: `W2:${task.id}:director`,
    });
    task.stages = task.stages ?? {};
    task.stages.director_plan = { status: 'running', data: { director_task_id: directorTaskId } };
    const deadline = Date.now() + Math.min(Math.max(Number(input.director_wait_ms ?? 480000), 5000), 1500000);
    let snapshot = submitted.payload.task;
    while (!DIRECTOR_DONE.has(snapshot.state) && !DIRECTOR_FAILED.has(snapshot.state)) {
      if (Date.now() > deadline) {
        return { status: 'pending', data: { director_task_id: directorTaskId, director_state: snapshot.state, workspace: snapshot.workspace },
          message: `导演任务 ${directorTaskId} 仍在运行（${snapshot.state}），下一轮从同一任务继续轮询`, artifacts: [record] };
      }
      await sleep(5000);
      snapshot = (await directorTask(directorTaskId)).payload.task;
    }
    if (DIRECTOR_FAILED.has(snapshot.state)) {
      return {
        status: 'failed', code: snapshot.failure?.code ?? 'DIRECTOR_FAILED',
        message: `导演任务 ${directorTaskId} ${snapshot.state}：${snapshot.failure?.message ?? '未返回失败原因'}`,
        data: { director_task_id: directorTaskId, director_state: snapshot.state, failure: snapshot.failure ?? null }, artifacts: [record],
      };
    }
  }

  // 续查：任务可能已结束，直接取结果；仍在跑则继续等。
  const deadline = Date.now() + Math.min(Math.max(Number(input.director_wait_ms ?? 480000), 5000), 1500000);
  let snapshot = (await directorTask(directorTaskId)).payload.task;
  while (!DIRECTOR_DONE.has(snapshot.state) && !DIRECTOR_FAILED.has(snapshot.state)) {
    if (Date.now() > deadline) {
      return { status: 'pending', data: { director_task_id: directorTaskId, director_state: snapshot.state, workspace: snapshot.workspace },
        message: `导演任务 ${directorTaskId} 仍在运行（${snapshot.state}），下一轮从同一任务继续轮询` };
    }
    await sleep(5000);
    snapshot = (await directorTask(directorTaskId)).payload.task;
  }
  if (DIRECTOR_FAILED.has(snapshot.state)) {
    return {
      status: 'failed', code: snapshot.failure?.code ?? 'DIRECTOR_FAILED',
      message: `导演任务 ${directorTaskId} ${snapshot.state}：${snapshot.failure?.message ?? '未返回失败原因'}`,
      data: { director_task_id: directorTaskId, director_state: snapshot.state, failure: snapshot.failure ?? null },
    };
  }

  const { payload } = await directorResult(directorTaskId);
  const result = payload.result ?? {};
  const workspace = result.artifacts?.workspace ?? snapshot.workspace;
  const dslFile = join(workspace, 'plan', 'dsl.json');
  if (!existsSync(dslFile)) throw Object.assign(new Error(`导演任务 ${directorTaskId} 没有产出可编译 DSL（plan/dsl.json 缺失）`), { status: 422, code: 'DSL_MISSING' });
  const dsl = JSON.parse(readFileSync(dslFile, 'utf8'));
  if (dsl.dsl !== 'director-dsl' || !Array.isArray(dsl.timeline) || !dsl.timeline.length) {
    throw Object.assign(new Error('导演 DSL 不是 director-dsl/0.1 文档'), { status: 422, code: 'DSL_INVALID' });
  }
  const artifacts = [
    artifact(task, 'director-task.json', { director_task_id: directorTaskId, state: snapshot.state, plan_version: snapshot.planVersion ?? null, updated_at: nowIso() }),
    artifact(task, 'director-result.json', result),
    artifact(task, 'dsl.json', dsl),
    artifact(task, 'plan.json', result.plan ?? {}),
    artifact(task, 'director-review.json', result.review ?? {}),
  ];
  return {
    status: 'ok',
    data: {
      dsl, plan: result.plan ?? null, plan_state: snapshot.planState ?? null, plan_version: snapshot.planVersion ?? null,
      director_task_id: directorTaskId, director_state: snapshot.state, production_id: snapshot.productionId,
      model_snapshot: snapshot.modelSnapshot ?? null, usage: snapshot.usage ?? null, preview: result.preview ?? null,
      simulated: result.simulated === true, artifacts: result.artifacts ?? {},
    },
    artifacts,
  };
}

function validateDsl(dsl, assetIds) {
  const issues = [];
  if (dsl?.dsl !== 'director-dsl') issues.push('缺少 dsl=director-dsl');
  if (!Array.isArray(dsl?.timeline) || !dsl.timeline.length) issues.push('timeline 为空');
  const project = dsl?.project ?? {};
  if (!Number.isFinite(project.fps) || project.fps <= 0) issues.push('project.fps 无效');
  const frames = (dsl?.timeline ?? []).reduce((max, shot) => Math.max(max, Number(shot.end ?? 0)), 0);
  if (frames <= 0 || frames > 1800) issues.push(`时间轴帧数 ${frames} 超出 1–1800`);
  const ids = new Set();
  for (const shot of dsl?.timeline ?? []) {
    if (!shot.id) issues.push('分镜缺少 id');
    if (ids.has(shot.id)) issues.push(`分镜 id 重复：${shot.id}`);
    ids.add(shot.id);
    const scene = dsl?.scenes?.find(item => item.id === shot.scene);
    for (const actor of scene?.actors ?? []) {
      const ref = `${actor.assetId}@${actor.assetVersion}`;
      if (assetIds && !assetIds.has(ref)) issues.push(`角色资产不在索引：${ref}`);
    }
    for (const prop of scene?.props ?? []) {
      const ref = `${prop.assetId}@${prop.assetVersion}`;
      if (assetIds && !assetIds.has(ref)) issues.push(`道具资产不在索引：${ref}`);
    }
  }
  return { issues, frames, fps: project.fps, duration: Number((frames / (project.fps || 30)).toFixed(3)) };
}

async function w2_plan_review(task) {
  const dsl = dslOf(task);
  const indexFile = join(config.runtime, 'asset-index.json');
  const index = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, 'utf8')) : { assets: {} };
  const result = validateDsl(dsl, new Set(Object.keys(index.assets ?? {})));
  const review = { reviewer: 'rules-v1', ...result, pass: result.issues.length === 0, reviewed_at: nowIso() };
  const record = artifact(task, 'plan-review.json', review);
  if (!review.pass) return { status: 'failed', code: 'PLAN_REVIEW_FAILED', message: review.issues.join('；'), artifacts: [record], data: review };
  return { status: 'ok', data: review, artifacts: [record] };
}

async function w2_plan_save(task) {
  const projectId = task.project_id ?? task.input?.project_id;
  if (!projectId) throw Object.assign(new Error('缺少 project_id'), { status: 400, code: 'PROJECT_REQUIRED' });
  const plan = task.stages?.director_plan?.data ?? {};
  const dsl = dslOf(task);
  const review = task.stages?.plan_review?.data ?? {};
  // 展示方案（plan）与可编译 DSL（dsl）分别保存；同时记录导演任务与生产项目关联。
  const previewStage = task.stages?.godot_preview?.data ?? {};
  const preview = previewStage.frames ? {
    job_id: task.id, frames: previewStage.frames, hash: previewStage.root_sha256,
    frames_dir: previewStage.frames_dir ?? null, real_godot: previewStage.real_godot === true,
  } : (plan.preview ?? null);
  const { payload } = await studio('POST', '/api/plans', {
    projectId, scriptVersionId: task.input?.script_version_id ?? null, dsl,
    plan: plan.plan ?? null,
    source: plan.source === 'human_import' ? 'import' : 'agent',
    status: 'submitted',
    reviewNotes: (review.issues ?? []).join('；').slice(0, 5000) || null,
    directorTaskId: plan.director_task_id ?? null,
    productionId: plan.production_id ?? null,
    preview,
    toolUsage: plan.plan?.toolUsage ?? [],
  });
  const record = artifact(task, 'plan-version.json', payload);
  return {
    status: 'ok',
    data: { plan_version_id: payload.id, version_no: payload.versionNo, dsl_sha256: payload.dslSha256, director_task_id: payload.directorTaskId },
    artifacts: [record],
  };
}

const previewDir = task => join(config.runtime, 'jobs', task.id);

async function w2_dsl_validate(task) {
  const dsl = dslOf(task);
  const dir = previewDir(task);
  mkdirSync(dir, { recursive: true });
  const dslFile = join(dir, 'dsl.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(dslFile, JSON.stringify(dsl, null, 2));
  const indexSrc = join(config.runtime, 'asset-index.json');
  if (existsSync(indexSrc)) copyFileSync(indexSrc, join(dir, 'asset-index.json'));
  const info = fileInfo(dslFile);
  const record = artifact(task, 'dsl-file.json', info);
  return { status: 'ok', data: { dsl_file: info.path, sha256: info.sha256, job_dir: dir }, artifacts: [record] };
}

async function w2_ir_compile(task) {
  const dir = previewDir(task);
  if (!existsSync(join(dir, 'dsl.json'))) throw new Error('缺少 dsl.json，无法编译');
  const { payload } = await renderer('POST', `/compile/${task.id}`, undefined);
  const irFile = join(dir, 'ir.json');
  if (!existsSync(irFile)) throw Object.assign(new Error('编译没有产出 ir.json'), { status: 422, code: 'IR_MISSING' });
  const artifacts = [artifact(task, 'compile-result.json', payload)];
  for (const [name, file] of [['ir.json', irFile], ['compile-report.json', join(dir, 'compile-report.json')], ['validate.log', join(dir, 'validate.log')], ['asset-refs.json', join(dir, 'assets.json')]]) {
    if (existsSync(file)) artifacts.push(artifact(task, name, readFileSync(file)));
  }
  return { status: 'ok', data: { ...payload, ir: irFile, ir_sha256: hashFile(irFile) }, artifacts };
}

async function w2_godot_preview(task) {
  const { payload } = await renderer('POST', `/render/${task.id}`, undefined);
  const dir = previewDir(task);
  const manifest = join(dir, 'render-manifest.json');
  const verify = join(dir, 'render-verify.json');
  const artifacts = [artifact(task, 'preview-result.json', payload)];
  if (existsSync(manifest)) artifacts.push(artifact(task, 'render-manifest.json', readFileSync(manifest)));
  if (existsSync(verify)) artifacts.push(artifact(task, 'render-verify.json', readFileSync(verify)));
  const frames = Number(payload.frames ?? 0);
  if (!frames) throw Object.assign(new Error('Godot 预演没有产出帧'), { status: 422, code: 'PREVIEW_NO_FRAMES' });
  // 预演帧信息回填到已保存的方案版本，工作台可据此展示真实 Godot 画面。
  const planVersionId = task.stages?.plan_save?.data?.plan_version_id;
  if (planVersionId) {
    try {
      await studio('PUT', `/api/plans/${planVersionId}`, {
        preview: { job_id: task.id, frames, hash: payload.hash, frames_dir: payload.directory, real_godot: true, simulated: false },
      });
    } catch { /* 预演帧回填失败不掩盖真实渲染结果，方案版本仍可人工核对 */ }
  }
  return {
    status: 'ok',
    data: { frames, root_sha256: payload.hash, frames_dir: payload.directory, real_godot: true, simulated: false },
    artifacts,
  };
}

async function w2_human_confirm() {
  return { status: 'gate', data: { prompt: '请确认导演方案与 Godot 预演帧，确认后才进入动画生产' } };
}

// ---------- W4 ----------
async function w4_prepare(task) {
  const input = task.input ?? {};
  const dsl = input.dsl ?? dslOf(task);
  if (!dsl) throw Object.assign(new Error('缺少已确认的导演 DSL'), { status: 400, code: 'PLAN_REQUIRED' });
  const lines = input.lines ?? (input.script ? String(input.script).split('\n').map(s => s.trim()).filter(Boolean) : task.input?.lines ?? []);
  const payload = {
    mode: 'import', brief: input.brief ?? 'AI-3 生产任务', dsl,
    script: (lines ?? []).join('\n'), assets: input.assets ?? [],
    projectId: task.project_id ?? input.project_id ?? undefined,
    planVersionId: input.plan_version_id ?? undefined,
    scriptVersionId: input.script_version_id ?? undefined,
    directorTaskId: input.director_task_id ?? undefined,
    outputLayout: input.output_layout === 'portrait' ? 'portrait' : 'native',
    voice: input.voice ?? '请以自然的普通话叙述。',
  };
  const { payload: job } = await studio('POST', '/api/jobs', payload);
  const record = artifact(task, 'studio-job.json', job);
  return { status: 'ok', data: { job_id: job.id, studio_status: job.status, dispatched_execution: job.execution ?? null }, artifacts: [record] };
}

async function w4_monitor(task) {
  const jobId = task.stages?.prepare?.data?.job_id ?? task.input?.job_id;
  if (!jobId) throw new Error('缺少 studio 任务编号');
  const windowSeconds = Math.min(Math.max(Number(task.input?.monitor_seconds ?? 120), 10), 600);
  const deadline = Date.now() + windowSeconds * 1000;
  let job = null;
  while (Date.now() < deadline) {
    const { payload } = await studio('GET', `/api/jobs/${jobId}`);
    job = payload;
    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.status)) break;
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  if (!['succeeded', 'failed', 'cancelled', 'interrupted'].includes(job?.status)) {
    return { status: 'pending', data: { job_id: jobId, studio_status: job?.status, polled_seconds: windowSeconds }, message: '生产仍在进行，下一轮继续轮询' };
  }
  if (job.status !== 'succeeded') {
    return {
      status: 'failed', code: job.error_code ?? 'STUDIO_JOB_FAILED',
      message: `studio 任务 ${job.status}：${job.error ?? '未返回错误信息'}`,
      data: { job_id: jobId, studio_status: job.status, stages: job.stages },
    };
  }
  const file = join(config.runtime, 'video', 'videos', `${jobId}.mp4`);
  const qualityFile = join(config.runtime, 'jobs', jobId, 'quality.json');
  const info = fileInfo(file);
  if (!info) throw Object.assign(new Error('成片文件不存在'), { status: 422, code: 'FINAL_MISSING' });
  const artifacts = [artifact(task, 'production-result.json', { job_id: jobId, stages: job.stages, quality: existsSync(qualityFile) ? JSON.parse(readFileSync(qualityFile, 'utf8')) : null, final: info })];
  return { status: 'ok', data: { job_id: jobId, final: info, quality_exists: existsSync(qualityFile) }, artifacts };
}

// ---------- W5 ----------
async function w5_tech_gate(task) {
  const jobId = task.input?.job_id ?? task.stages?.prepare?.data?.job_id;
  if (!jobId) throw Object.assign(new Error('缺少作品任务编号'), { status: 400, code: 'JOB_REQUIRED' });
  const jobDir = join(config.runtime, 'jobs', jobId);
  // legacy quality.json 是 video-service 技术 QC；Studio 现行质量阶段写 quality-review.json（L1 + 语义）。
  // 二者都代表“技术评审”，但前者只有 result.status，后者有 verdict.technical_pass。
  const candidates = ['quality.json', 'quality-review.json'].map(name => join(jobDir, name));
  const qualityFile = candidates.find(file => existsSync(file));
  if (!qualityFile) throw Object.assign(new Error('技术质检报告不存在'), { status: 422, code: 'QUALITY_MISSING' });
  const report = JSON.parse(readFileSync(qualityFile, 'utf8'));
  const overall = report.verdict?.result ?? report.result?.verdict ?? report.result?.status ?? null;
  const technicalPass = report.verdict?.technical_pass ?? report.result?.technical_pass
    ?? (report.result?.status === 'pass' || overall === 'pass');
  const blocking = (report.hard_fail?.items ?? []).map(item => item.basis ?? String(item));
  const final = fileInfo(join(config.runtime, 'video', 'videos', `${jobId}.mp4`));
  const record = artifact(task, 'tech-gate.json', { job_id: jobId, overall_verdict: overall, technical_pass: technicalPass, blocking, report, final });
  // 技术门只守“技术是否可过”：conditional_pass 表示技术可过、语义/艺术待人工，不能在此被误杀；
  // fail / technical_pass=false / 硬失败项必须停在人工门之前。
  if (technicalPass !== true || blocking.length) {
    return { status: 'failed', code: 'TECH_GATE_FAILED', message: `技术质检未通过：${overall ?? 'unknown'}`, artifacts: [record], data: { overall_verdict: overall, technical_pass: technicalPass, blocking, report } };
  }
  return { status: 'ok', data: { overall_verdict: overall, technical_pass: true, blocking: [], final, report }, artifacts: [record] };
}

async function w5_ai_review(task) {
  const jobId = task.input?.job_id;
  if (!(await agentAvailable('video_reviewer'))) {
    return skip('MODEL_NOT_CONFIGURED', 'AI-2 未绑定 video_reviewer 模型，AI 内容评审未执行；后续仅有人工审片');
  }
  const report = task.stages?.tech_gate?.data?.report ?? {};
  const { payload } = await agentRun('video_reviewer', { job_id: jobId, technical_report: report, criteria: '叙事完整、镜头可读、字幕无溢出、节奏' }, { type: 'object' });
  const record = artifact(task, 'ai-review.json', payload);
  return { status: 'ok', data: payload.output ?? payload, artifacts: [record] };
}

async function w5_human_gate() {
  return { status: 'gate', data: { prompt: '人工审片：通过则进入反馈归档；不通过请在意见中写清返工点' } };
}

async function w5_feedback_save(task) {
  const jobId = task.input?.job_id;
  const notes = String(task.confirm?.notes ?? task.input?.notes ?? '').trim();
  if (!jobId || !notes) return skip('NO_FEEDBACK', '没有人工审片意见，跳过反馈归档');
  const { payload } = await studio('POST', `/api/jobs/${jobId}/notes`, { text: notes, at: task.input?.at ?? '' });
  const record = artifact(task, 'feedback.json', { job_id: jobId, notes, at: nowIso() });
  return { status: 'ok', data: { job_id: jobId, notes }, artifacts: [record] };
}

async function w5_rework(task) {
  const input = task.input ?? {};
  if (!input.rework) return skip('NO_REWORK', '审片未要求返工');
  const jobId = input.job_id;
  const body = {
    script: String(input.rework.script ?? ''), voice: input.rework.voice,
    regenerate: Array.isArray(input.rework.regenerate) ? input.rework.regenerate : [],
  };
  const { payload } = await studio('POST', `/api/jobs/${jobId}/revise`, body);
  const record = artifact(task, 'rework-job.json', payload);
  return { status: 'ok', data: { job_id: payload.id, parent_job_id: jobId }, artifacts: [record] };
}

// ---------- W6 ----------
async function w6_collect_signals(task) {
  const { db } = await import('./db.mjs');
  const feedback = db.prepare(`SELECT id, workflow_id, project_id, input, confirm, stages, created_at FROM tasks WHERE workflow_id='W5' ORDER BY created_at DESC LIMIT 20`).all()
    .map(row => ({ task_id: row.id, project_id: row.project_id, confirm: JSON.parse(row.confirm || '{}'), created_at: row.created_at }));
  const metricsFile = join(dataDir, 'metrics', 'latest.json');
  const metrics = existsSync(metricsFile) ? JSON.parse(readFileSync(metricsFile, 'utf8')) : { items: [], note: '尚无 W8 回收数据' };
  const record = artifact(task, 'signals.json', { collected_at: nowIso(), feedback, metrics });
  return { status: 'ok', data: { feedback_count: feedback.length, metrics_count: metrics.items?.length ?? 0 }, artifacts: [record] };
}

async function w6_propose_updates(task) {
  const signals = task.stages?.collect_signals?.data ?? {};
  const proposals = [];
  if (signals.metrics_count === 0) proposals.push({ area: '数据回收', change: '先完成 W8 真实数据回收，再评估投放节奏', confidence: 'low', evidence: '无已发布作品数据' });
  const negative = (signals.feedback ?? []).filter(item => String(item.confirm?.notes ?? '').includes('返工'));
  if (negative.length) proposals.push({ area: '审片返工', change: `近 ${negative.length} 条审片意见含返工要求，建议把返工点纳入导演模板检查项`, confidence: 'medium' });
  proposals.push({ area: '节奏', change: '保持 10–30 秒单场景结构，字幕每句不超过 30 字', confidence: 'high', evidence: 'W1 规则审核与 W4 质检均以此为通过线' });
  const record = artifact(task, 'proposals.json', { generated_at: nowIso(), proposals, source: 'rules-v1', independent: true });
  return { status: 'ok', data: { proposals }, artifacts: [record] };
}

async function w6_knowledge_save(task) {
  const proposals = task.stages?.propose_updates?.data?.proposals ?? [];
  const dir = join(dataDir, 'knowledge');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `strategy-${new Date().toISOString().slice(0, 10)}.json`);
  const payload = { task_id: task.id, generated_at: nowIso(), proposals, note: '导演策略建议，不直接改动生产工作流' };
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, JSON.stringify(payload, null, 2));
  const record = artifact(task, 'knowledge-entry.json', payload);
  return { status: 'ok', data: { file }, artifacts: [record] };
}

// ---------- W7 ----------
async function w7_prepare_publish(task) {
  const jobId = task.input?.job_id;
  if (!jobId) throw Object.assign(new Error('缺少作品任务编号'), { status: 400, code: 'JOB_REQUIRED' });
  const source = join(config.runtime, 'video', 'videos', `${jobId}.mp4`);
  const info = fileInfo(source);
  if (!info) throw Object.assign(new Error('成片不存在，不能准备发布资料'), { status: 422, code: 'FINAL_MISSING' });
  const publishDir = join(projectRoot, '02_模块交付', '抖音CLI接入', 'runtime', 'publish');
  mkdirSync(publishDir, { recursive: true });
  const target = join(publishDir, `${jobId}.mp4`);
  copyFileSync(source, target);
  const pkg = {
    job_id: jobId, title: String(task.input?.title ?? '像素动画短片').slice(0, 100),
    description: String(task.input?.description ?? '').slice(0, 500), tags: task.input?.tags ?? [],
    publish_file: target, sha256: hashFile(target), ai_label: true,
  };
  const record = artifact(task, 'publish-package.json', pkg);
  return { status: 'ok', data: pkg, artifacts: [record] };
}

async function w7_platform_preflight(task) {
  const pkg = task.stages?.prepare_publish?.data;
  if (!pkg) throw new Error('缺少发布资料');
  const { payload } = await douyin('POST', '/api/douyin/v1/publish/preview', {
    video_path: pkg.publish_file, project_id: task.project_id, title: pkg.title, ai_generated_content_label: true,
  });
  const record = artifact(task, 'platform-preflight.json', payload.data);
  return { status: 'ok', data: payload.data, artifacts: [record] };
}

async function w7_human_confirm() {
  return { status: 'gate', data: { prompt: '人工确认发布：确认后只能执行平台预检与记录，官方 CLI 无投稿命令' } };
}

async function w7_publish_cli(task) {
  const preview = task.stages?.platform_preflight?.data;
  if (!preview?.preview_id) throw new Error('缺少预检结果');
  try {
    const { payload } = await douyin('POST', '/api/douyin/v1/publish/confirm', { preview_id: preview.preview_id, confirm: true });
    const record = artifact(task, 'publish-attempt.json', payload);
    return { status: 'ok', data: payload.data, artifacts: [record] };
  } catch (error) {
    if (error.code === 'UNSUPPORTED_CAPABILITY' && error.status === 501) {
      const record = artifact(task, 'publish-attempt.json', { attempted_at: nowIso(), result: 'unsupported', detail: error.detail });
      const ledger = await writePublishRecord(task, 'UNSUPPORTED_CAPABILITY');
      return {
        ...blocked('UNSUPPORTED_CAPABILITY', '官方 CLI 1.0.12 没有上传/发布命令，未执行任何投稿；需人工在官方渠道发布', { preview_id: preview.preview_id }),
        artifacts: [record, ledger],
      };
    }
    throw error;
  }
}

async function w7_publish_record(task) {
  const reason = task.stages?.publish_cli?.code ?? 'UNSUPPORTED_CAPABILITY';
  const saved = await writePublishRecord(task, reason);
  return { status: 'ok', data: saved.data, artifacts: [saved] };
}

// 发布结果台账：无论是否真正投稿，都记录一次可审计的结果（不写"已发布"除非确实发布成功）
async function writePublishRecord(task, reason) {
  const preview = task.stages?.platform_preflight?.data;
  const record = {
    task_id: task.id, job_id: task.input?.job_id, preview_id: preview?.preview_id ?? null,
    published: false, reason, at: nowIso(), next_action: '人工在抖音官方渠道发布后回填记录',
  };
  const saved = artifact(task, 'publish-record.json', record);
  const file = join(dataDir, 'publish', 'records.jsonl');
  mkdirSync(join(dataDir, 'publish'), { recursive: true });
  const { appendFileSync } = await import('node:fs');
  appendFileSync(file, JSON.stringify(record) + '\n');
  return saved;
}

// ---------- W8 ----------
async function w8_query_published(task) {
  const { payload } = await douyin('GET', '/api/douyin/v1/auth/status');
  if (payload.data?.logged_in !== true) {
    return blocked('AUTH_REQUIRED', `抖音授权未完成，无法查询已发布作品；缺少 ${(payload.data?.missing_scopes ?? []).join(', ')}`);
  }
  const { payload: list } = await douyin('POST', '/api/douyin/v1/videos/list', { count: 30, min_time: 0, max_time: Date.now() });
  const record = artifact(task, 'published-raw.json', list);
  return { status: 'ok', data: { count: list.normalized_items?.length ?? 0, items: list.normalized_items ?? [] }, artifacts: [record] };
}

async function w8_collect_metrics(task) {
  const items = (task.stages?.query_published?.data?.items ?? []).map(item => ({
    item_id: item.item_id ?? null, metrics: item.metrics ?? null,
    note: item.metrics ? null : '上游未返回统计字段，不补造数值',
  }));
  const available = items.filter(item => item.metrics);
  const record = artifact(task, 'metrics.json', { collected_at: nowIso(), available: available.length, total: items.length, items });
  return { status: 'ok', data: { available: available.length, total: items.length, items }, artifacts: [record] };
}

async function w8_archive(task) {
  const metrics = task.stages?.collect_metrics?.data;
  if (!metrics) throw new Error('缺少回收数据');
  const dir = join(dataDir, 'metrics');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'latest.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, JSON.stringify({ archived_at: nowIso(), task_id: task.id, ...metrics }, null, 2));
  const record = artifact(task, 'archive.json', { file, sha256: hashFile(file), items: metrics.total });
  return { status: 'ok', data: { file, sha256: hashFile(file) }, artifacts: [record] };
}

async function w8_handoff(task) {
  const { db } = await import('./db.mjs');
  const { payload } = await callLocal(task, '/internal/ops/tasks', {
    workflow_id: 'W6', trigger_type: 'event', parent_task_id: task.id,
    input: { source_task_id: task.id, metrics_file: join(dataDir, 'metrics', 'latest.json') },
    idempotency_key: `W8-handoff:${task.id}`,
  });
  const record = artifact(task, 'handoff.json', payload.task ?? payload);
  return { status: 'ok', data: { w6_task_id: payload.task?.id ?? payload.id }, artifacts: [record] };
}

async function callLocal(task, path, body) {
  const base = `http://127.0.0.1:${config.port}`;
  const { opsToken } = await import('./config.mjs');
  const response = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-ops-key': opsToken }, body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new UpstreamError(`本地调度接口 HTTP ${response.status}`, { status: response.status, code: payload?.code, detail: payload });
  return { payload };
}

export const HANDLERS = {
  W0: { auth_check: w0_auth_check, collect: w0_collect, normalize: w0_normalize, dedupe: w0_dedupe, ideate: w0_ideate, create_project: w0_create_project },
  W1: { script_input: w1_script_input, script_review: w1_script_review, script_save: w1_script_save },
  W2: { asset_query: w2_asset_query, director_plan: w2_director_plan, plan_review: w2_plan_review, plan_save: w2_plan_save, dsl_validate: w2_dsl_validate, ir_compile: w2_ir_compile, godot_preview: w2_godot_preview, human_confirm: w2_human_confirm },
  W4: { prepare: w4_prepare, monitor: w4_monitor },
  W5: { tech_gate: w5_tech_gate, ai_review: w5_ai_review, human_gate: w5_human_gate, feedback_save: w5_feedback_save, rework: w5_rework },
  W6: { collect_signals: w6_collect_signals, propose_updates: w6_propose_updates, knowledge_save: w6_knowledge_save },
  W7: { prepare_publish: w7_prepare_publish, platform_preflight: w7_platform_preflight, human_confirm: w7_human_confirm, publish_cli: w7_publish_cli, publish_record: w7_publish_record },
  W8: { query_published: w8_query_published, collect_metrics: w8_collect_metrics, archive: w8_archive, handoff: w8_handoff },
};

export { GATES, BLOCKING };

