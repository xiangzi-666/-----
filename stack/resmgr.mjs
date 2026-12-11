#!/usr/bin/env node
/**
 * MEM-P2 资源生命周期管理器（最小闭环）
 *
 * 设计约束（对应审阅 9 条）：
 * 1. 释放以「服务级租约」为准，不用全局 queued/running 保护；全局任务保护只作为可注入的
 *    isProtected 钩子，用于整栈停机那种场景。
 * 2. 租约按业务阶段申请/释放：phase 是必填字段，资源声明里列出允许的阶段；不允许一个
 *    W4 流程从剧本到成片一直攥着 TTS 和模型。
 * 3. 按任务启动的 Godot 渲染同样要过预算：渲染前 lease、进程退出后 release。
 * 4. TTL 到期只降级为 stale + 告警，绝不因为超时去杀还在干活的服务；真正停机前必须做
 *    安全确认（引用计数为 0、inflight 为 0、空闲达标、未被阶段保护）。
 * 5. 显存预算分四项：total / driver_reserved / safety_margin / actual_in_use，另加
 *    reserved（租约声明）与 pending_reservations（尚未实体化）。已实体化资源不再重复扣。
 * 6. 健康状态五态：dormant / starting / queued / ready / failed。dormant 是正常休眠，
 *    不得触发故障重启；只有 failed 才是故障。
 * 9. 阶段命名一律 MEM-P1/MEM-P2，与项目原有 P1/P2 架构阶段区分。
 *
 * 显式不做的事：不停 WSL、不碰 Defender、不改网络、不重建容器、不改 n8n 工作流。
 * 本模块是可选项（opt-in）：不进入 stack.ps1 的 up_order/down_order。
 */
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CONFIG_PATH = join(HERE, 'resources.json');

const TERMINAL_LEASE_STATES = new Set(['released']);

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** 统一用带本地时区偏移的时间串，避免报告里出现「UTC 时间被当本地时间读」的口径错。 */
export function isoLocal(ms) {
  const date = new Date(ms);
  const pad = value => String(Math.abs(value)).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

/** 串行化状态变更：单进程内所有 mutation 走同一把锁，避免并发申请把引用计数算错。 */
class Mutex {
  #tail = Promise.resolve();

  run(fn) {
    const next = this.#tail.then(fn, fn);
    this.#tail = next.then(() => undefined, () => undefined);
    return next;
  }
}

/** 跨进程文件锁：CLI 与 serve 同时改状态时互相让路；锁超过 15s 视为陈旧可清理。 */
async function withFileLock(lockPath, fn, { retries = 40, waitMs = 100, staleMs = 15000 } = {}) {
  let acquired = false;
  for (let attempt = 0; attempt <= retries && !acquired; attempt += 1) {
    let handle = null;
    try {
      handle = await open(lockPath, 'wx');
      await handle.writeFile(`${process.pid} ${Date.now()}`);
      acquired = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const info = await stat(lockPath).catch(() => null);
      if (info && Date.now() - info.mtimeMs > staleMs) {
        await unlink(lockPath).catch(() => {});
        continue;
      }
      if (attempt === retries) throw new Error(`状态文件被占用（${lockPath}）`);
      await sleep(waitMs);
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
  }
  if (!acquired) throw new Error(`未能取得状态文件锁（${lockPath}）`);
  try {
    return await fn();
  } finally {
    await unlink(lockPath).catch(() => {});
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function emptyState() {
  return {
    schema: 'stack-resmgr-state/1',
    version: 1,
    manager_id: null,
    updated_at: null,
    leases: {},
    resources: {},
  };
}

/**
 * 显存账本。两条硬规则：
 * 1. driver_reserved 已经包含在 nvidia-smi 的 actual_in_use 里，绝不再减一次（那是重复扣减）。
 * 2. headroom 只扣 actual 与「尚未实体化」的 pending 预约；已实体化资源的租约不重复扣。
 * safety_margin 只用于告警，硬性准入下限是 hard_floor，避免「模型清醒 + TTS 需求」互相饿死。
 */
export function computeBudget({ gpu, leases, resources, config, materializedStates = ['ready', 'starting', 'draining'] }) {
  const total = Number(gpu?.total_mib ?? config.gpu.total_mib);
  const driverReserved = Number(config.gpu.driver_reserved_mib ?? 0);
  const safetyMargin = Number(config.gpu.safety_margin_mib ?? 0);
  const hardFloor = Number(config.gpu.hard_floor_mib ?? 256);
  const actual = Number.isFinite(Number(gpu?.used_mib)) ? Number(gpu.used_mib) : null;

  const active = Object.values(leases).filter(lease => !TERMINAL_LEASE_STATES.has(lease.state));
  let reservedMaterialized = 0;
  let pendingReservations = 0;
  for (const lease of active) {
    const declared = Number(config.resources[lease.resource]?.vram_mib ?? 0);
    const state = resources[lease.resource]?.state ?? 'dormant';
    if (materializedStates.includes(state)) reservedMaterialized += declared;
    else pendingReservations += declared;
  }

  const headroom = actual === null ? null : total - actual - pendingReservations;

  return {
    total_mib: total,
    actual_in_use_mib: actual,
    driver_reserved_mib: driverReserved,
    driver_note: '驱动/上下文占用已包含在 actual_in_use 内，仅作透明性说明，不参与扣减',
    safety_margin_mib: safetyMargin,
    hard_floor_mib: hardFloor,
    reserved_materialized_mib: reservedMaterialized,
    pending_reservations_mib: pendingReservations,
    reserved_total_mib: reservedMaterialized + pendingReservations,
    headroom_mib: headroom,
    headroom_after_safety_mib: headroom === null ? null : headroom - safetyMargin,
    formula:
      'headroom = total − actual_in_use − pending_reservations（driver_reserved 不重复扣减；safety_margin 仅告警，准入硬下限 = hard_floor）',
  };
}

/** 准入判定：返回是否允许、是否紧张、以及原因，便于调用方和报告引用。 */
export function admissionFor(budget, needMib, { materialized = false } = {}) {
  const need = Number(needMib ?? 0);
  if (materialized) return { allowed: true, tight: false, remaining: budget.headroom_mib, reason: '资源已实体化，其占用已在 actual 内，不重复扣' };
  if (budget.headroom_mib === null) return { allowed: true, tight: true, remaining: null, reason: '显存无法测量，放行但标记为不可验证' };
  const remaining = budget.headroom_mib - need;
  if (remaining < budget.hard_floor_mib) {
    return { allowed: false, tight: true, remaining, reason: `需要 ${need}MiB，剩余 ${budget.headroom_mib}MiB，放行后会低于硬下限 ${budget.hard_floor_mib}MiB` };
  }
  return { allowed: true, tight: remaining < budget.safety_margin_mib, remaining, reason: remaining < budget.safety_margin_mib ? `放行但紧张：剩余 ${remaining}MiB < 安全余量 ${budget.safety_margin_mib}MiB` : null };
}

export function leaseStatus(lease, now) {
  if (lease.releasedAt) return 'released';
  if (now - lease.renewedAt > lease.ttlMs) return 'stale';
  return 'active';
}

/**
 * 健康状态五态。dormant 是「按设计没在跑」，healthy 为 true 且不可重启；
 * 只有 failed 才允许自动恢复。
 */
export function healthOf(resourceState, { queued = false } = {}) {
  const state = resourceState ?? 'dormant';
  if (queued) return { state: 'queued', healthy: false, restartEligible: false, note: '显存预算不足正在排队，不是故障' };
  switch (state) {
    case 'ready':
      return { state: 'ready', healthy: true, restartEligible: false, note: null };
    case 'starting':
      return { state: 'starting', healthy: false, restartEligible: false, note: '启动中（冷启动窗口内），不得判故障' };
    case 'draining':
      return { state: 'draining', healthy: false, restartEligible: false, note: '正在回收，属于计划内过渡' };
    case 'failed':
      return { state: 'failed', healthy: false, restartEligible: true, note: '启动超时或探测失败，允许恢复' };
    case 'dormant':
    default:
      return { state: 'dormant', healthy: true, restartEligible: false, note: '按设计休眠，不得触发重启' };
  }
}

export class ResourceManager {
  #lock = new Mutex();
  #starting = new Map();

  constructor({
    configPath = DEFAULT_CONFIG_PATH,
    statePath = null,
    now = () => Date.now(),
    probe = null,
    start = null,
    stop = null,
    gpuProbe = null,
    isProtected = () => false,
    logger = () => {},
  } = {}) {
    this.configPath = configPath;
    this.statePathOverride = statePath;
    this.now = now;
    this.logger = logger;
    this.isProtected = isProtected;
    this.probeImpl = probe;
    this.startImpl = start;
    this.stopImpl = stop;
    this.gpuProbeImpl = gpuProbe;
    this.config = null;
    this.state = emptyState();
    this.statePath = statePath;
    this.lockPath = null;
  }

  async init() {
    this.config = JSON.parse(await readFile(this.configPath, 'utf8'));
    this.statePath = this.statePathOverride ?? this.config.state_file ?? join(HERE, '..', '.studio-runtime', 'resmgr-state.json');
    this.lockPath = `${this.statePath}.lock`;
    await this.#load();
    await this.#recover();
    return this;
  }

  async #load() {
    try {
      const raw = await readFile(this.statePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.state = { ...emptyState(), ...parsed };
    } catch (error) {
      if (error.code !== 'ENOENT') this.logger(`状态文件不可读，按空状态处理：${error.message}`);
      this.state = emptyState();
    }
  }

  async #save() {
    this.state.updated_at = isoLocal(this.now());
    const payload = `${JSON.stringify(this.state, null, 2)}\n`;
    const tmp = `${this.statePath}.tmp-${process.pid}`;
    await writeFile(tmp, payload, 'utf8');
    await rename(tmp, this.statePath);
  }

  /** 崩溃恢复：上一进程留下的租约标 orphaned 并继续占用预算，绝不静默释放。 */
  async #recover() {
    const managerId = this.state.manager_id;
    const previousGone = managerId && managerId !== process.pid && !isPidAlive(managerId);
    if (previousGone && Object.keys(this.state.leases).length) {
      let touched = 0;
      for (const lease of Object.values(this.state.leases)) {
        if (!lease.releasedAt && !lease.orphaned) {
          lease.orphaned = true;
          lease.orphanedFrom = managerId;
          touched += 1;
        }
      }
      if (touched) this.logger(`崩溃恢复：${touched} 条遗留租约标记为 orphaned，继续占用预算等待显式释放`);
    }
    this.state.manager_id = process.pid;
    for (const [name, entry] of Object.entries(this.state.resources)) {
      if (entry.state === 'draining') {
        entry.state = 'ready';
        entry.lastError = null;
      }
    }
    await this.#save();
  }

  resourceConfig(name) {
    const resource = this.config.resources?.[name];
    if (!resource) throw new Error(`未声明的资源：${name}`);
    return resource;
  }

  #defaults() {
    return { poll_ms: 3000, start_timeout_ms: 360000, idle_stop_ms: 300000, lease_ttl_ms: 120000, max_lease_ttl_ms: 1800000, ...this.config.defaults };
  }

  #entry(name) {
    if (!this.state.resources[name]) {
      this.state.resources[name] = {
        state: 'dormant',
        ownedByResmgr: false,
        startedAt: null,
        lastActivityAt: null,
        lastError: null,
        inflight: 0,
      };
    }
    return this.state.resources[name];
  }

  #refcount(name, now = this.now()) {
    return Object.values(this.state.leases).filter(
      lease => lease.resource === name && !TERMINAL_LEASE_STATES.has(leaseStatus(lease, now)),
    ).length;
  }

  // ---------- 探针 / 动作 ----------

  async probe(name) {
    if (this.probeImpl) return this.probeImpl(name, this.resourceConfig(name));
    const resource = this.resourceConfig(name);
    const readiness = resource.readiness;

    if (readiness?.kind === 'docker-exec-http') {
      let status = null;
      let health = 'none';
      try {
        const { stdout } = await execFileAsync(readiness.inspect.command, readiness.inspect.arguments, { windowsHide: true });
        [status, health] = String(stdout).trim().split('|');
      } catch (error) {
        return { ready: false, detail: `容器不存在或 inspect 失败：${error.message}` };
      }
      if (status !== 'running') return { ready: false, detail: `容器状态 ${status}` };
      if (health !== 'none') {
        return { ready: health === 'healthy', detail: `healthcheck ${health}` };
      }
      try {
        await execFileAsync(readiness.probe.command, readiness.probe.arguments, { windowsHide: true, timeout: 10000 });
        return { ready: true, detail: '容器内 /health 通过（该实例无 healthcheck，用 exec 探测）' };
      } catch (error) {
        return { ready: false, detail: `容器在跑但 /health 未就绪：${String(error.message).split('\n')[0]}` };
      }
    }

    if (readiness?.kind === 'http+gpu-dedicated') {
      let detail = '';
      try {
        const response = await fetch(readiness.url, { signal: AbortSignal.timeout(5000) });
        detail = `HTTP ${response.status}`;
        if (!response.ok) return { ready: false, detail };
      } catch (error) {
        return { ready: false, detail: `HTTP 探测失败：${error.message}` };
      }
      if (!readiness.counter) return { ready: true, detail };
      try {
        const { stdout } = await execFileAsync(readiness.counter.shell, readiness.counter.arguments, { windowsHide: true, timeout: 20000 });
        const mib = Number(String(stdout).trim());
        const threshold = Number(readiness.sleep_below_mib ?? 500);
        if (Number.isFinite(mib) && mib < threshold) {
          return { ready: false, sleeping: true, detail: `${detail}，独占显存 ${mib}MiB < ${threshold}MiB（原生休眠中，属正常状态）` };
        }
        return { ready: true, detail: `${detail}，独占显存 ${Number.isFinite(mib) ? `${mib}MiB` : '未知'}` };
      } catch (error) {
        // fail-open：显存探针失败不能当成休眠，否则会误判成 dormant
        return { ready: true, detail: `${detail}，显存探针失败（${String(error.message).split('\n')[0]}），按已加载处理` };
      }
    }

    if (readiness?.kind === 'http') {
      try {
        const response = await fetch(readiness.url, { signal: AbortSignal.timeout(5000) });
        if (response.ok) return { ready: true, detail: `HTTP ${response.status}` };
        if (readiness.sleeping_status && response.status === Number(readiness.sleeping_status)) {
          return { ready: false, sleeping: true, detail: `HTTP ${response.status}（原生休眠中，属正常状态）` };
        }
        return { ready: false, detail: `HTTP ${response.status}` };
      } catch (error) {
        return { ready: false, detail: `HTTP 探测失败：${error.message}` };
      }
    }

    if (readiness?.kind === 'docker-health') {
      try {
        const { stdout } = await execFileAsync(readiness.command, readiness.arguments, { windowsHide: true });
        const [status, health] = String(stdout).trim().split('|');
        const ready = status === 'running' && (health === 'healthy' || health === 'none');
        return { ready, detail: `docker ${status}/${health}` };
      } catch (error) {
        return { ready: false, detail: `docker inspect 失败：${error.message}` };
      }
    }

    return { ready: false, detail: '该资源未声明 readiness 探针' };
  }

  async #runAction(step, name) {
    if (this.startImpl && step === 'start') return this.startImpl(name, this.resourceConfig(name));
    if (this.stopImpl && step === 'stop') return this.stopImpl(name, this.resourceConfig(name));
    const resource = this.resourceConfig(name);
    const spec = resource[step];
    if (!spec) throw new Error(`${name} 未声明 ${step} 命令`);
    const { stdout, stderr } = await execFileAsync(spec.command, spec.arguments, { windowsHide: true, timeout: 180000 });
    return { stdout, stderr };
  }

  async gpu() {
    if (this.gpuProbeImpl) return this.gpuProbeImpl(this.config.gpu);
    try {
      const { stdout } = await execFileAsync(this.config.gpu.probe.command, this.config.gpu.probe.arguments, { windowsHide: true });
      const [total, used, free] = String(stdout).trim().split(',').map(value => Number(value.trim()));
      return { total_mib: total, used_mib: used, free_mib: free };
    } catch (error) {
      this.logger(`显存探针失败，按未测量处理：${error.message}`);
      return { total_mib: this.config.gpu.total_mib, used_mib: null, free_mib: null };
    }
  }

  // ---------- 生命周期 ----------

  async #ensureReady(name, timeoutMs = null) {
    const config = this.resourceConfig(name);
    const defaults = this.#defaults();
    const budgetMs = Number(timeoutMs ?? defaults.start_timeout_ms);
    // 启动超时按真实墙钟算：内存里注入的 now() 只用于租约账本，不能让假时钟把轮询卡死。
    const deadline = Date.now() + budgetMs;
    const entry = this.#entry(name);
    const existing = await this.probe(name);
    if (existing.ready) {
      if (entry.state !== 'ready') {
        await this.#mutate(() => {
          entry.state = 'ready';
          entry.lastError = null;
          if (!entry.startedAt) entry.startedAt = this.now();
        });
      }
      return { ready: true, adopted: !entry.ownedByResmgr, detail: existing.detail };
    }

    if (this.#starting.has(name)) return this.#starting.get(name);

    const task = (async () => {
      await this.#mutate(() => {
        entry.state = 'starting';
        entry.ownedByResmgr = true;
        entry.startedAt = this.now();
        entry.lastError = null;
      });
      this.logger(`${name} 冷启动开始（预算 ${config.vram_mib}MiB / ${config.vram_source}）`);
      try {
        await this.#runAction('start', name);
      } catch (error) {
        await this.#mutate(() => {
          entry.state = 'failed';
          entry.lastError = `启动命令失败：${error.message}`;
        });
        return { ready: false, detail: entry.lastError };
      }

      const pollMs = defaults.poll_ms;
      while (Date.now() < deadline) {
        const check = await this.probe(name);
        if (check.ready) {
          await this.#mutate(() => {
            entry.state = 'ready';
            entry.lastError = null;
          });
          this.logger(`${name} 已就绪（${check.detail ?? 'probe ok'}）`);
          return { ready: true, adopted: false, detail: check.detail };
        }
        await sleep(pollMs);
      }

      await this.#mutate(() => {
        entry.state = 'failed';
        entry.lastError = `启动超时（${budgetMs}ms）`;
      });
      this.logger(`${name} 启动超时，标记 failed（不自动重启，等人工确认）`);
      return { ready: false, detail: entry.lastError };
    })().finally(() => this.#starting.delete(name));

    this.#starting.set(name, task);
    return task;
  }

  async #mutate(fn) {
    return this.#lock.run(async () => {
      fn();
      await this.#save();
    });
  }

  async status() {
    const now = this.now();
    const gpu = await this.gpu();
    const budget = computeBudget({ gpu, leases: this.state.leases, resources: this.state.resources, config: this.config });
    const resources = {};
    for (const [name, config] of Object.entries(this.config.resources)) {
      const entry = this.state.resources[name] ?? { state: 'dormant', inflight: 0, ownedByResmgr: false };
      const leases = Object.values(this.state.leases)
        .filter(lease => lease.resource === name && !TERMINAL_LEASE_STATES.has(leaseStatus(lease, now)))
        .map(lease => ({ id: lease.id, phase: lease.phase, owner: lease.owner, status: leaseStatus(lease, now), orphaned: Boolean(lease.orphaned) }));
      const stale = leases.filter(lease => lease.status === 'stale').length;
      resources[name] = {
        tier: config.tier,
        state: entry.state ?? 'dormant',
        health: healthOf(entry.state),
        ownedByResmgr: Boolean(entry.ownedByResmgr),
        inflight: entry.inflight ?? 0,
        refcount: leases.length,
        staleLeases: stale,
        leases,
        vram_mib: config.vram_mib,
        vram_source: config.vram_source,
        idle_stop_ms: config.stop_policy === 'on-idle' ? this.#defaults().idle_stop_ms : null,
        lastActivityAt: entry.lastActivityAt ? isoLocal(entry.lastActivityAt) : null,
        lastError: entry.lastError ?? null,
      };
    }
    return {
      schema: 'stack-resmgr-status/1',
      at: isoLocal(now),
      gpu: budget,
      resources,
      warnings: this.#warnings(resources),
    };
  }

  /**
   * 只读刷新：探测各资源真实状态并同步进状态文件。
   * 铁律：探测不通过只在「原本就 ready/dormant」时降级为 dormant，绝不判 failed——
   * 休眠、未启动、正在排队都不是故障，不能触发任何重启。
   */
  async refresh() {
    const updates = {};
    for (const name of Object.keys(this.config.resources)) {
      if (this.#starting.has(name)) {
        updates[name] = { before: this.state.resources[name]?.state ?? 'dormant', after: 'starting', detail: '冷启动进行中，跳过刷新' };
        continue;
      }
      const check = await this.probe(name);
      const entry = this.#entry(name);
      const before = entry.state;
      if (check.ready) {
        entry.state = 'ready';
        entry.lastError = null;
      } else if (check.sleeping) {
        entry.state = 'dormant';
        entry.lastError = null;
      } else if (before === 'ready' || before === 'dormant' || before === 'draining') {
        entry.state = 'dormant';
      }
      updates[name] = { before, after: entry.state, detail: check.detail ?? null };
    }
    await this.#mutate(() => {});
    return updates;
  }

  #warnings(resources) {
    const list = [];
    for (const [name, info] of Object.entries(resources)) {
      if (info.staleLeases) list.push(`${name}: ${info.staleLeases} 条租约 TTL 已过但未释放（不自动停机，需 owner 续约或释放）`);
      if (info.state === 'failed') list.push(`${name}: failed（${info.lastError ?? '未知原因'}），允许人工或恢复策略重启`);
      if (info.health.state === 'dormant' && info.refcount) list.push(`${name}: 有租约但服务处于休眠，租约与实体不一致`);
    }
    return list;
  }

  async lease({ resource, phase, owner = 'unknown', ttlMs = null, waitMs = 0 } = {}) {
    const config = this.resourceConfig(resource);
    const defaults = this.#defaults();
    if (!phase) throw new Error('lease 必须带业务阶段（phase），禁止整流程一把攥住资源');
    if (Array.isArray(config.phases) && config.phases.length && !config.phases.includes(phase)) {
      throw new Error(`${resource} 不接受阶段 ${phase}，允许：${config.phases.join('/')}`);
    }
    const ttl = Math.min(Number(ttlMs ?? defaults.lease_ttl_ms), defaults.max_lease_ttl_ms);

    const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
    for (;;) {
      const gpu = await this.gpu();
      const budget = computeBudget({ gpu, leases: this.state.leases, resources: this.state.resources, config: this.config });
      const entry = this.state.resources[resource];
      const materialized = Boolean(entry && ['ready', 'starting'].includes(entry.state));
      const need = Number(config.vram_mib ?? 0);
      const admission = admissionFor(budget, need, { materialized });

      if (!admission.allowed) {
        if (Date.now() >= deadline) {
          return {
            ok: false,
            state: 'queued',
            resource,
            health: healthOf(entry?.state, { queued: true }),
            budget,
            admission,
            retry_after_ms: 5000,
            detail: admission.reason,
          };
        }
        await sleep(1000);
        continue;
      }

      const active = Object.values(this.state.leases).filter(
        lease => lease.resource === resource && !TERMINAL_LEASE_STATES.has(leaseStatus(lease, this.now())),
      );
      if (config.max_leases && active.length >= config.max_leases) {
        return { ok: false, state: 'queued', resource, health: healthOf(entry?.state, { queued: true }), budget, retry_after_ms: 5000, detail: `${resource} 并发租约已达上限 ${config.max_leases}` };
      }

      if (config.always_on) {
        const check = await this.probe(resource);
        const entryNow = this.#entry(resource);
        await this.#mutate(() => {
          entryNow.state = check.ready ? 'ready' : check.sleeping ? 'dormant' : entryNow.state;
          entryNow.lastError = null;
        });
      }
      const readiness = config.always_on
        ? { ready: true, adopted: true, detail: 'always_on：资源常驻，释放走原生休眠而不是停进程' }
        : await this.#ensureReady(resource, defaults.start_timeout_ms);
      if (!readiness.ready) {
        return { ok: false, state: 'failed', resource, health: healthOf('failed'), budget, detail: readiness.detail };
      }

      const lease = await this.#lock.run(async () => {
        const now = this.now();
        const created = {
          id: randomUUID(),
          resource,
          phase,
          owner,
          ttlMs: ttl,
          createdAt: now,
          renewedAt: now,
          releasedAt: null,
          releaseReason: null,
          state: 'active',
          orphaned: false,
        };
        this.state.leases[created.id] = created;
        const entryNow = this.#entry(resource);
        entryNow.lastActivityAt = now;
        await this.#save();
        return created;
      });

      return {
        ok: true,
        state: 'ready',
        resource,
        lease: { id: lease.id, phase: lease.phase, ttl_ms: lease.ttlMs, expires_at: isoLocal(lease.renewedAt + lease.ttlMs) },
        health: healthOf(this.state.resources[resource]?.state),
        adopted: readiness.adopted ?? false,
        owned_by_resmgr: Boolean(this.state.resources[resource]?.ownedByResmgr),
        budget,
        admission,
        note: readiness.adopted ? '该实例不是 resmgr 启动的，只借用不回收' : null,
      };
    }
  }

  async renew({ leaseId, ttlMs = null } = {}) {
    const defaults = this.#defaults();
    return this.#lock.run(async () => {
      const lease = this.state.leases[leaseId];
      if (!lease) return { ok: false, code: 'unknown_lease', leaseId };
      if (lease.releasedAt) return { ok: false, code: 'lease_released', leaseId };
      const ttl = Math.min(Number(ttlMs ?? lease.ttlMs ?? defaults.lease_ttl_ms), defaults.max_lease_ttl_ms);
      const before = leaseStatus(lease, this.now());
      lease.ttlMs = ttl;
      lease.renewedAt = this.now();
      lease.orphaned = false;
      const entry = this.#entry(lease.resource);
      entry.lastActivityAt = this.now();
      await this.#save();
      return {
        ok: true,
        leaseId,
        was: before,
        now: 'active',
        expires_at: isoLocal(lease.renewedAt + lease.ttlMs),
        resource: lease.resource,
      };
    });
  }

  /** 幂等释放：重复释放、未知租约都返回 ok，调用方不需要处理状态分支。 */
  async release({ leaseId, reason = 'released' } = {}) {
    const result = await this.#lock.run(async () => {
      const lease = this.state.leases[leaseId];
      if (!lease) return { ok: true, idempotent: true, code: 'unknown_lease', leaseId };
      if (lease.releasedAt) return { ok: true, idempotent: true, code: 'already_released', leaseId, releasedAt: isoLocal(lease.releasedAt) };
      lease.releasedAt = this.now();
      lease.releaseReason = reason;
      lease.state = 'released';
      const entry = this.#entry(lease.resource);
      entry.lastActivityAt = this.now();
      await this.#save();
      return { ok: true, idempotent: false, leaseId, resource: lease.resource, refcount: this.#refcount(lease.resource) };
    });

    if (result.ok && !result.idempotent) {
      result.idle_check = await this.#maybeStop(result.resource, 'release');
    }
    return result;
  }

  beginRequest(resource) {
    const entry = this.#entry(resource);
    entry.inflight = (entry.inflight ?? 0) + 1;
    entry.lastActivityAt = this.now();
    return async () => {
      await this.#lock.run(async () => {
        entry.inflight = Math.max(0, (entry.inflight ?? 1) - 1);
        entry.lastActivityAt = this.now();
        await this.#save();
      });
    };
  }

  /**
   * 停机安全确认：引用计数、inflight、空闲时长、阶段保护、以及「必须由 resmgr 启动」
   * 全部通过才执行 stop。任何一项不满足都放弃，并说明原因。
   */
  async #maybeStop(resource, trigger) {
    const config = this.resourceConfig(resource);
    const defaults = this.#defaults();
    const entry = this.#entry(resource);
    const now = this.now();

    if (config.stop_policy !== 'on-idle') {
      return { stopped: false, reason: `stop_policy=${config.stop_policy}，不回收` };
    }
    if (!entry.ownedByResmgr) {
      return { stopped: false, reason: '实例不是 resmgr 启动的（adopted），只借用不回收' };
    }
    if (this.#refcount(resource, now) > 0) {
      return { stopped: false, reason: `仍有 ${this.#refcount(resource, now)} 条租约` };
    }
    if ((entry.inflight ?? 0) > 0) {
      return { stopped: false, reason: `仍有 ${entry.inflight} 个在途请求` };
    }
    if (this.isProtected(resource)) {
      return { stopped: false, reason: '处于受保护阶段/任务中' };
    }
    const idleFor = now - (entry.lastActivityAt ?? now);
    if (idleFor < defaults.idle_stop_ms) {
      return { stopped: false, reason: `空闲 ${idleFor}ms < ${defaults.idle_stop_ms}ms，等下一轮` };
    }

    await this.#mutate(() => {
      entry.state = 'draining';
    });
    try {
      await this.#runAction('stop', resource);
    } catch (error) {
      await this.#mutate(() => {
        entry.state = 'ready';
        entry.lastError = `停止失败：${error.message}`;
      });
      return { stopped: false, reason: `停止命令失败：${error.message}` };
    }
    const check = await this.probe(resource);
    await this.#mutate(() => {
      entry.state = check.ready ? 'ready' : 'dormant';
      entry.ownedByResmgr = check.ready;
      if (!check.ready) {
        entry.startedAt = null;
        entry.lastActivityAt = null;
      }
    });
    if (check.ready) return { stopped: false, reason: '停止命令已执行但探测仍就绪，保持 ready' };
    this.logger(`${resource} 空闲回收完成（触发点 ${trigger}）`);
    return { stopped: true, freed_vram_mib: Number(config.vram_mib ?? 0), freed_ram_mib: Number(config.ram_mib ?? 0), vram_source: config.vram_source, ram_source: config.ram_source };
  }

  /** TTL 扫描：只告警与降级，绝不因为超时停机。 */
  async sweep() {
    const now = this.now();
    const stale = [];
    await this.#lock.run(async () => {
      let dirty = false;
      for (const lease of Object.values(this.state.leases)) {
        if (lease.releasedAt) continue;
        if (leaseStatus(lease, now) === 'stale' && lease.state !== 'stale') {
          lease.state = 'stale';
          lease.staleSince = now;
          dirty = true;
          stale.push({ leaseId: lease.id, resource: lease.resource, phase: lease.phase, owner: lease.owner, staleFor: now - lease.renewedAt });
        }
      }
      if (dirty) await this.#save();
    });

    const idleStops = [];
    for (const name of Object.keys(this.config.resources)) {
      if (this.config.resources[name].stop_policy !== 'on-idle') continue;
      const entry = this.state.resources[name];
      if (!entry || entry.state !== 'ready') continue;
      if (!entry.ownedByResmgr) {
        idleStops.push({ resource: name, stopped: false, reason: '实例不是 resmgr 启动的（adopted），只借用不回收' });
        continue;
      }
      const outcome = await this.#maybeStop(name, 'sweep');
      if (outcome.stopped) idleStops.push({ resource: name, ...outcome });
      else if (outcome.reason) idleStops.push({ resource: name, stopped: false, reason: outcome.reason });
    }

    return {
      ok: true,
      at: isoLocal(now),
      policy: 'TTL 到期只降级为 stale 并告警，不执行停机；停机只在引用计数为 0、inflight 为 0、空闲达标且未受保护时发生',
      stale_leases: stale,
      idle_stop: idleStops,
    };
  }

  async close() {
    await this.#save();
  }
}

// ---------------------- HTTP ----------------------

export function createResmgrServer({ manager, authorize = () => true, logger = () => {} }) {
  return createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const send = (status, payload) => {
      const body = `${JSON.stringify(payload, null, 2)}\n`;
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      response.end(body);
    };
    const readJson = async () => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      if (!chunks.length) return {};
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    };

    try {
      if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/resource/health')) {
        const status = await manager.status();
        const failed = Object.values(status.resources).filter(info => info.health.state === 'failed').length;
        return send(failed ? 503 : 200, { status: failed ? 'degraded' : 'ok', failed, resources: Object.fromEntries(Object.entries(status.resources).map(([name, info]) => [name, info.health.state])) });
      }
      if (request.method === 'GET' && url.pathname === '/resource/status') {
        if (url.searchParams.get('refresh') === '1') await manager.refresh();
        return send(200, await manager.status());
      }
      if (request.method === 'POST' && url.pathname === '/resource/lease') {
        if (!authorize(request)) return send(401, { ok: false, error: 'unauthorized' });
        const body = await readJson();
        const result = await manager.lease(body);
        return send(result.ok ? 200 : result.state === 'queued' ? 409 : 500, result);
      }
      const leaseMatch = url.pathname.match(/^\/resource\/lease\/([^/]+)\/(renew|release)$/);
      if (request.method === 'POST' && leaseMatch) {
        if (!authorize(request)) return send(401, { ok: false, error: 'unauthorized' });
        const [, leaseId, action] = leaseMatch;
        const body = await readJson();
        const result = action === 'renew'
          ? await manager.renew({ leaseId, ...body })
          : await manager.release({ leaseId, ...body });
        return send(result.ok ? 200 : 409, result);
      }
      if (request.method === 'POST' && url.pathname === '/resource/sweep') {
        if (!authorize(request)) return send(401, { ok: false, error: 'unauthorized' });
        return send(200, await manager.sweep());
      }
      return send(404, { ok: false, error: 'not found' });
    } catch (error) {
      logger(`请求失败 ${request.method} ${url.pathname}: ${error.message}`);
      return send(500, { ok: false, error: error.message });
    }
  });
}

// ---------------------- CLI ----------------------

function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[index + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        index += 1;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const command = argv._[0] ?? 'status';
  const configPath = argv.config ?? DEFAULT_CONFIG_PATH;
  const statePath = argv.state ?? null;

  const makeManager = async () => {
    const manager = new ResourceManager({
      configPath,
      statePath,
      logger: message => console.error(`[resmgr] ${message}`),
      isProtected: () => false,
    });
    await manager.init();
    return manager;
  };

  if (command === 'serve') {
    const port = Number(argv.port ?? 8792);
    const token = argv.token ?? process.env.RESMGR_TOKEN ?? '';
    const manager = await makeManager();
    const server = createResmgrServer({
      manager,
      authorize: request => (!token ? true : request.headers['x-resmgr-token'] === token),
      logger: message => console.error(`[resmgr] ${message}`),
    });
    server.listen(port, '127.0.0.1', () => console.log(`[resmgr] listening http://127.0.0.1:${port}`));
    const tick = setInterval(() => {
      manager.sweep().catch(error => console.error(`[resmgr] sweep 失败：${error.message}`));
    }, Number(argv.interval ?? 30000));
    const shutdown = async () => {
      clearInterval(tick);
      server.close();
      await manager.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  const manager = await makeManager();
  const gated = fn => withFileLock(manager.lockPath, async () => { await manager.init(); return fn(); });

  if (command === 'status') {
    if (argv['no-refresh'] !== true) {
      await manager.refresh();
    }
    console.log(JSON.stringify(await manager.status(), null, 2));
  } else if (command === 'lease') {
    const result = await gated(() => manager.lease({ resource: argv.resource, phase: argv.phase, owner: argv.owner ?? 'cli', ttlMs: argv.ttl }));
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'renew') {
    const result = await gated(() => manager.renew({ leaseId: argv.id, ttlMs: argv.ttl }));
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'release') {
    const result = await gated(() => manager.release({ leaseId: argv.id, reason: argv.reason ?? 'cli' }));
    console.log(JSON.stringify(result, null, 2));
  } else if (command === 'sweep') {
    const result = await gated(() => manager.sweep());
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.error(`未知命令：${command}`);
    console.error('可用：serve | status | lease --resource <r> --phase <p> [--ttl ms] | renew --id <id> | release --id <id> | sweep');
    process.exitCode = 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    console.error(`[resmgr] 失败：${error.message}`);
    process.exit(1);
  });
}
