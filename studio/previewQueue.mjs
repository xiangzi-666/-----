import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fail, saveVersioned, transaction } from './db.mjs';
import { request } from './execution/http.mjs';
import { isDirectorPlanRecord } from './planSupport.mjs';
import { loadAssetIndex } from './resourceMeta.mjs';

function nowIso() {
  return new Date().toISOString();
}

/**
 * 并发安全的 plan.preview 局部写入原语：
 * 每次写入前都从 SQLite 重读最新 record 与 rev，只更新 preview 与 updatedAt，
 * 绝不覆盖并发写入的 status（例如 draft -> approved）；遇 STATE_CONFLICT 自动重试。
 */
export function patchPlanPreview(db, planId, previewPatch, options = {}) {
  const maxRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 6;
  const onBeforeSave = typeof options.onBeforeSave === 'function' ? options.onBeforeSave : null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let row;
    try {
      row = db.prepare('SELECT record, rev FROM plan_versions WHERE id=?').get(planId);
    } catch (error) {
      if (options.throwIfMissing) throw error;
      return null;
    }
    if (!row) {
      if (options.throwIfMissing) throw fail(404, '方案版本不存在');
      return null;
    }
    const latest = JSON.parse(row.record);
    const currentRev = Number(row.rev ?? 0);
    if (onBeforeSave) onBeforeSave(attempt, latest, currentRev);

    const next = {
      ...latest,
      preview: previewPatch,
      updatedAt: nowIso(),
    };
    try {
      const savedRev = transaction(db, () => saveVersioned(db, 'plan_versions', planId, next, currentRev));
      return { ...next, rev: savedRev };
    } catch (error) {
      if (error?.code === 'STATE_CONFLICT' && attempt < maxRetries) {
        continue;
      }
      if (error?.status === 404 && !options.throwIfMissing) {
        return null;
      }
      throw error;
    }
  }
  return null;
}

/**
 * 校验并识别方案的 Godot 编译路径：
 * - director-plan/1（含 plan.schema === 'director-plan/1'）：走 /compile-plan/:id + plan.json + binding.json
 * - 历史 DSL（含 plan.dsl）：走 /compile/:id + dsl.json
 * - 两者皆无：拒绝 400 PREVIEW_UNSUPPORTED_PLAN
 */
export function inspectPreviewTarget(plan) {
  if (!plan || typeof plan !== 'object') {
    const err = fail(404, '方案版本不存在');
    err.code = 'PLAN_NOT_FOUND';
    throw err;
  }
  const isDirector = isDirectorPlanRecord(plan) || plan.schema === 'director-plan/1';
  if (isDirector) {
    const planDoc = plan.plan && typeof plan.plan === 'object'
      ? plan.plan
      : (Array.isArray(plan.shots) ? plan : null);
    const bindingDoc = plan.binding && typeof plan.binding === 'object' ? plan.binding : null;
    if (!planDoc || !bindingDoc) {
      const err = fail(400, '该 director-plan/1 方案缺少 plan 或 binding，无法触发 Godot 预演');
      err.code = 'PREVIEW_UNSUPPORTED_PLAN';
      throw err;
    }
    return { mode: 'director-plan', planDoc, bindingDoc };
  }
  if (plan.dsl && typeof plan.dsl === 'object' && !Array.isArray(plan.dsl)) {
    return { mode: 'legacy-dsl', dslDoc: plan.dsl };
  }
  const err = fail(400, '方案缺少 director-plan/1（plan + binding）与 legacy dsl，无法触发 Godot 预演');
  err.code = 'PREVIEW_UNSUPPORTED_PLAN';
  throw err;
}

/**
 * 创建串行 FIFO 的 Godot 预演队列（renderer.mjs 单机只允许 1 个并发渲染）。
 */
export function createPreviewQueue({
  db,
  runtime,
  getRenderUrl,
  key = '',
  requestFn = request,
  requestTimeoutMs = 660000,
  busyRetries = 3,
  busyRetryDelayMs = 2000,
} = {}) {
  const queue = [];
  let activeItem = null;
  let draining = false;
  let closed = false;

  const resolveRenderUrl = () => {
    const raw = typeof getRenderUrl === 'function' ? getRenderUrl() : getRenderUrl;
    return String(raw ?? '').trim().replace(/\/+$/, '');
  };

  async function postRenderer(url, timeoutMs) {
    const response = await requestFn(url, {
      method: 'POST',
      headers: key ? { 'x-studio-key': key } : {},
      timeout: timeoutMs,
    });
    if (response && typeof response.json === 'function') {
      return response.json();
    }
    return response;
  }

  async function renderWithBusyRetry(renderUrl, previewJobId) {
    for (let attempt = 0; attempt <= busyRetries; attempt++) {
      try {
        return await postRenderer(`${renderUrl}/render/${previewJobId}`, requestTimeoutMs);
      } catch (error) {
        const isBusy = error?.upstreamStatus === 422 && /正在渲染/.test(String(error?.message ?? ''));
        if (isBusy && attempt < busyRetries && !closed) {
          await delay(busyRetryDelayMs);
          continue;
        }
        throw error;
      }
    }
    throw new Error('Godot 渲染忙，请稍后重试');
  }

  async function runItem(item) {
    if (closed) return { status: 'cancelled', previewJobId: item.previewJobId, planId: item.planId };
    let currentPlan = null;
    try {
      const row = db.prepare('SELECT record FROM plan_versions WHERE id=?').get(item.planId);
      currentPlan = row ? JSON.parse(row.record) : null;
    } catch {
      currentPlan = null;
    }
    if (!currentPlan) {
      return { status: 'skipped', previewJobId: item.previewJobId, planId: item.planId };
    }

    const renderingPatch = {
      status: 'rendering',
      job_id: item.previewJobId,
      frames: 0,
      real_godot: true,
      updatedAt: nowIso(),
    };
    const updatedToRendering = patchPlanPreview(db, item.planId, renderingPatch);
    if (!updatedToRendering) {
      return { status: 'skipped', previewJobId: item.previewJobId, planId: item.planId };
    }

    try {
      const target = inspectPreviewTarget(updatedToRendering);
      const renderUrl = resolveRenderUrl();
      if (!renderUrl) {
        throw new Error('未配置宿主 Godot 渲染器（STUDIO_RENDER）');
      }

      const jobDir = join(runtime, 'jobs', item.previewJobId);
      await mkdir(jobDir, { recursive: true });
      const mergedIndex = await loadAssetIndex(runtime);
      if (mergedIndex?.assets && Object.keys(mergedIndex.assets).length > 0) {
        const outIndex = {
          schema: mergedIndex.schema ?? 'asset-index/1',
          ...mergedIndex,
        };
        await writeFile(join(jobDir, 'asset-index.json'), JSON.stringify(outIndex, null, 2), 'utf8');
      } else if (mergedIndex?.schema) {
        await writeFile(join(jobDir, 'asset-index.json'), JSON.stringify(mergedIndex, null, 2), 'utf8');
      }

      if (target.mode === 'director-plan') {
        await writeFile(join(jobDir, 'plan.json'), JSON.stringify(target.planDoc, null, 2));
        await writeFile(join(jobDir, 'binding.json'), JSON.stringify(target.bindingDoc, null, 2));
        await postRenderer(`${renderUrl}/compile-plan/${item.previewJobId}`, requestTimeoutMs);
      } else {
        await writeFile(join(jobDir, 'dsl.json'), JSON.stringify(target.dslDoc, null, 2));
        await postRenderer(`${renderUrl}/compile/${item.previewJobId}`, requestTimeoutMs);
      }

      const rendered = await renderWithBusyRetry(renderUrl, item.previewJobId);
      const frames = Number(rendered?.frames ?? 0);
      if (!Number.isFinite(frames) || frames <= 0) {
        throw new Error('Godot 渲染未返回有效帧数');
      }

      const readyPatch = {
        status: 'ready',
        job_id: item.previewJobId,
        frames,
        hash: rendered?.hash ?? null,
        frames_dir: rendered?.directory ?? null,
        real_godot: true,
        simulated: false,
        updatedAt: nowIso(),
      };
      const saved = patchPlanPreview(db, item.planId, readyPatch);
      return { status: 'ready', previewJobId: item.previewJobId, planId: item.planId, preview: readyPatch, plan: saved };
    } catch (error) {
      const message = String(error?.message ?? error ?? 'Godot 预演失败').slice(0, 1200);
      const failedPatch = {
        status: 'failed',
        job_id: item.previewJobId,
        error: message,
        real_godot: true,
        updatedAt: nowIso(),
      };
      try {
        patchPlanPreview(db, item.planId, failedPatch);
      } catch {
        // 测试清理/数据库关闭期间忽略回写失败，杜绝未捕获异常
      }
      return { status: 'failed', previewJobId: item.previewJobId, planId: item.planId, error: message, preview: failedPatch };
    }
  }

  async function drain() {
    if (draining || closed) return;
    draining = true;
    try {
      while (queue.length > 0 && !closed) {
        const item = queue.shift();
        activeItem = item;
        try {
          const outcome = await runItem(item);
          item.resolve(outcome);
        } catch (error) {
          item.resolve({
            status: 'failed',
            previewJobId: item.previewJobId,
            planId: item.planId,
            error: String(error?.message ?? error),
          });
        } finally {
          activeItem = null;
        }
      }
    } finally {
      draining = false;
      if (queue.length > 0 && !closed) {
        queueMicrotask(() => { void drain(); });
      }
    }
  }

  function findInFlight(planId) {
    if (activeItem?.planId === planId) return { item: activeItem, status: 'rendering' };
    const queued = queue.find(entry => entry.planId === planId);
    if (queued) return { item: queued, status: 'queued' };
    return null;
  }

  function enqueue(planId) {
    const row = db.prepare('SELECT record FROM plan_versions WHERE id=?').get(planId);
    if (!row) {
      const err = fail(404, '方案版本不存在');
      err.code = 'PLAN_NOT_FOUND';
      throw err;
    }
    const plan = JSON.parse(row.record);
    inspectPreviewTarget(plan);

    const existing = findInFlight(planId);
    if (existing) {
      return {
        status: existing.status,
        previewJobId: existing.item.previewJobId,
        planId,
        plan,
        promise: existing.item.promise,
      };
    }

    const previewJobId = randomUUID();
    const queuedPatch = {
      status: 'queued',
      job_id: previewJobId,
      frames: 0,
      real_godot: true,
      updatedAt: nowIso(),
    };
    const updatedPlan = patchPlanPreview(db, planId, queuedPatch, { throwIfMissing: true });

    let resolvePromise;
    const promise = new Promise(resolve => {
      resolvePromise = resolve;
    });
    const item = {
      planId,
      previewJobId,
      promise,
      resolve: resolvePromise,
    };
    queue.push(item);
    queueMicrotask(() => { void drain(); });

    return {
      status: 'queued',
      previewJobId,
      planId,
      plan: updatedPlan,
      promise,
    };
  }

  function status() {
    return {
      active: activeItem ? { planId: activeItem.planId, previewJobId: activeItem.previewJobId } : null,
      queued: queue.map(item => ({ planId: item.planId, previewJobId: item.previewJobId })),
      pendingCount: queue.length + (activeItem ? 1 : 0),
    };
  }

  async function waitIdle() {
    while (activeItem || queue.length > 0) {
      const target = activeItem?.promise ?? queue[0]?.promise;
      if (target) await target;
      else await delay(10);
    }
  }

  function close() {
    closed = true;
    while (queue.length > 0) {
      const item = queue.shift();
      item.resolve({ status: 'cancelled', previewJobId: item.previewJobId, planId: item.planId });
    }
  }

  return {
    enqueue,
    status,
    waitIdle,
    close,
  };
}
