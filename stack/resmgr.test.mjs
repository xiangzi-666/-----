/**
 * MEM-P2 resmgr 行为测试。全部用假时钟 / 假探针，不碰真实服务与显存。
 * 覆盖审阅 9 条里可自动验证的部分：租约按阶段、幂等释放、TTL 不误杀、引用计数、
 * 预算不重复扣减、五态健康语义、崩溃恢复、并发原子性、停机安全确认。
 *
 * 运行：node --test stack/resmgr.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ResourceManager, admissionFor, computeBudget, healthOf, leaseStatus } from './resmgr.mjs';

const BASE_CONFIG = {
  schema: 'stack-resources/1',
  gpu: { total_mib: 8188, driver_reserved_mib: 384, safety_margin_mib: 768 },
  defaults: { poll_ms: 0, start_timeout_ms: 5000, idle_stop_ms: 1000, lease_ttl_ms: 60000, max_lease_ttl_ms: 600000 },
  resources: {
    tts: { tier: 'on-demand', vram_mib: 2713, vram_source: 'measured', ram_mib: 5400, max_leases: 4, phases: ['w4-audio', 'manual'], stop_policy: 'on-idle' },
    model: { tier: 'core', vram_mib: 4500, vram_source: 'measured', ram_mib: 5060, max_leases: 8, phases: ['w1', 'manual'], stop_policy: 'none' },
  },
};

async function harness({ readyInitially = false, usedWhenReady = 3100, usedWhenDown = 400, isProtected = () => false, config = BASE_CONFIG, seedState = null } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'resmgr-'));
  const configPath = join(dir, 'resources.json');
  const statePath = join(dir, 'state.json');
  await writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
  if (seedState) await writeFile(statePath, JSON.stringify(seedState, null, 2), 'utf8');

  const clock = { t: 1_700_000_000_000 };
  const svc = { ready: readyInitially, starts: 0, stops: 0 };
  const manager = new ResourceManager({
    configPath,
    statePath,
    now: () => clock.t,
    probe: () => ({ ready: svc.ready }),
    start: () => {
      svc.starts += 1;
      svc.ready = true;
      return { ok: true };
    },
    stop: () => {
      svc.stops += 1;
      svc.ready = false;
      return { ok: true };
    },
    gpuProbe: () => ({ total_mib: 8188, used_mib: svc.ready ? usedWhenReady : usedWhenDown, free_mib: 8188 - (svc.ready ? usedWhenReady : usedWhenDown) }),
    isProtected,
    logger: () => {},
  });
  await manager.init();
  return { manager, clock, svc, dir, statePath, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('租约必须带业务阶段，且阶段要在资源声明白名单内', async t => {
  const h = await harness();
  t.after(h.cleanup);
  await assert.rejects(() => h.manager.lease({ resource: 'tts', owner: 'x' }), /必须带业务阶段/);
  await assert.rejects(() => h.manager.lease({ resource: 'tts', phase: 'w1', owner: 'x' }), /不接受阶段 w1/);
});

test('首次租约会冷启动并标记 owned；空闲未达标不回收', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const leased = await h.manager.lease({ resource: 'tts', phase: 'w4-audio', owner: 'director' });
  assert.equal(leased.ok, true);
  assert.equal(h.svc.starts, 1);
  assert.equal(leased.owned_by_resmgr, true);

  const released = await h.manager.release({ leaseId: leased.lease.id });
  assert.equal(released.ok, true);
  assert.equal(h.svc.stops, 0, '空闲时长未达标不得停机');
  assert.match(released.idle_check.reason, /空闲/);

  h.clock.t += 1500;
  const swept = await h.manager.sweep();
  assert.equal(h.svc.stops, 1, '空闲达标后应回收');
  const stopped = swept.idle_stop.find(item => item.resource === 'tts');
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.freed_vram_mib, 2713);
});

test('释放幂等：重复释放与未知租约都返回 ok', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const leased = await h.manager.lease({ resource: 'model', phase: 'w1', owner: 'a' });
  const first = await h.manager.release({ leaseId: leased.lease.id });
  const second = await h.manager.release({ leaseId: leased.lease.id });
  const unknown = await h.manager.release({ leaseId: 'not-a-lease' });
  assert.deepEqual([first.idempotent, second.idempotent, unknown.idempotent], [false, true, true]);
  assert.equal(second.code, 'already_released');
  assert.equal(unknown.code, 'unknown_lease');
});

test('多租约引用计数：还有租约时绝不回收', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const a = await h.manager.lease({ resource: 'tts', phase: 'w4-audio', owner: 'a' });
  const b = await h.manager.lease({ resource: 'tts', phase: 'w4-audio', owner: 'b' });
  assert.notEqual(a.lease.id, b.lease.id);

  await h.manager.release({ leaseId: a.lease.id });
  h.clock.t += 5000;
  await h.manager.sweep();
  assert.equal(h.svc.stops, 0, 'b 还持有租约，不能停');

  const last = await h.manager.release({ leaseId: b.lease.id });
  assert.equal(last.refcount, 0);
  h.clock.t += 5000;
  await h.manager.sweep();
  assert.equal(h.svc.stops, 1);
});

test('TTL 到期只降级 stale，不停服务、不丢预算占用', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const leased = await h.manager.lease({ resource: 'tts', phase: 'w4-audio', owner: 'a', ttlMs: 1000 });
  h.clock.t += 5000; // 远超 TTL，也超过 idle_stop_ms
  const swept = await h.manager.sweep();
  assert.equal(h.svc.stops, 0, 'TTL 到期绝不能杀仍在执行任务的服务');
  assert.equal(swept.stale_leases.length, 1);
  assert.equal(swept.stale_leases[0].leaseId, leased.lease.id);

  const status = await h.manager.status();
  assert.equal(status.resources.tts.state, 'ready');
  assert.equal(status.resources.tts.staleLeases, 1);
  assert.equal(status.resources.tts.refcount, 1, 'stale 仍占预算，避免超发');
  assert.ok(status.warnings.some(line => line.includes('TTL 已过')));
});

test('renew 把 stale 拉回 active 并延长到期时间', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const leased = await h.manager.lease({ resource: 'tts', phase: 'w4-audio', owner: 'a', ttlMs: 1000 });
  h.clock.t += 2000;
  const renewed = await h.manager.renew({ leaseId: leased.lease.id, ttlMs: 60000 });
  assert.equal(renewed.ok, true);
  assert.equal(renewed.was, 'stale');
  assert.equal(renewed.now, 'active');
  await h.manager.sweep();
  assert.equal(h.svc.stops, 0);
  const released = await h.manager.release({ leaseId: leased.lease.id });
  assert.equal(released.ok, true);
});

test('非 resmgr 启动的实例只借用不回收', async t => {
  const h = await harness({ readyInitially: true });
  t.after(h.cleanup);
  const leased = await h.manager.lease({ resource: 'tts', phase: 'w4-audio', owner: 'a' });
  assert.equal(leased.adopted, true);
  assert.equal(leased.owned_by_resmgr, false);
  assert.equal(h.svc.starts, 0, '已经在跑就不该再启动');

  await h.manager.release({ leaseId: leased.lease.id });
  h.clock.t += 100000;
  const swept = await h.manager.sweep();
  assert.equal(h.svc.stops, 0, '历史手动启动的实例不得被自动停');
  assert.match(swept.idle_stop.find(item => item.resource === 'tts').reason, /adopted/);
});

test('显存不足进入 queued，而不是 failed', async t => {
  const h = await harness({ usedWhenDown: 8000 });
  t.after(h.cleanup);
  const leased = await h.manager.lease({ resource: 'tts', phase: 'w4-audio', owner: 'a', waitMs: 0 });
  assert.equal(leased.ok, false);
  assert.equal(leased.state, 'queued');
  assert.equal(leased.health.state, 'queued');
  assert.equal(leased.health.restartEligible, false);
  assert.equal(h.svc.starts, 0, '预算不足不得启动');
});

test('预算口径：已实体化资源不重复扣减，驱动占用不从 actual 里再减一次', () => {
  const resources = { tts: { state: 'ready' }, model: { state: 'dormant' } };
  const leases = {
    a: { resource: 'tts', state: 'active', renewedAt: 0, ttlMs: 999999, releasedAt: null },
    b: { resource: 'model', state: 'active', renewedAt: 0, ttlMs: 999999, releasedAt: null },
  };
  const budget = computeBudget({ gpu: { total_mib: 8188, used_mib: 5800 }, leases, resources, config: BASE_CONFIG });
  assert.equal(budget.reserved_materialized_mib, 2713, 'tts 已实体化，其声明量在 actual 里');
  assert.equal(budget.pending_reservations_mib, 4500, '模型没实体化，才进 pending');
  assert.equal(budget.headroom_mib, 8188 - 5800 - 4500, '只扣 actual 与 pending，驱动占用已含在 actual 内');
  assert.match(budget.formula, /driver_reserved 不重复扣减/);
});

test('准入判定：硬下限拒绝、安全余量只告警', () => {
  const budget = { headroom_mib: 3005, safety_margin_mib: 512, hard_floor_mib: 256 };
  const roomy = admissionFor(budget, 2435);
  assert.equal(roomy.allowed, true, '剩余 570MiB 高于安全余量，直接放行');
  assert.equal(roomy.tight, false);

  const tight = admissionFor({ ...budget, headroom_mib: 2700 }, 2435);
  assert.equal(tight.allowed, true, '剩余 265MiB 低于安全余量但仍高于硬下限，放行并告警');
  assert.equal(tight.tight, true);

  const denied = admissionFor({ ...budget, headroom_mib: 2600 }, 2435);
  assert.equal(denied.allowed, false, '放行后会低于硬下限，排队');
  assert.match(denied.reason, /硬下限/);

  assert.equal(admissionFor(budget, 2435, { materialized: true }).allowed, true, '已实体化不再核算');
  assert.equal(admissionFor({ ...budget, headroom_mib: null }, 2435).allowed, true, '无法测量时放行但标记紧张');
});

test('在途请求阻止停机', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const leased = await h.manager.lease({ resource: 'tts', phase: 'w4-audio', owner: 'a' });
  const end = h.manager.beginRequest('tts');
  await h.manager.release({ leaseId: leased.lease.id });
  h.clock.t += 100000;
  await h.manager.sweep();
  assert.equal(h.svc.stops, 0, 'inflight 未归零不能停');
  await end();
  h.clock.t += 100000;
  await h.manager.sweep();
  assert.equal(h.svc.stops, 1);
});

test('受保护阶段阻止停机', async t => {
  const h = await harness({ isProtected: resource => resource === 'tts' });
  t.after(h.cleanup);
  const leased = await h.manager.lease({ resource: 'tts', phase: 'w4-audio', owner: 'a' });
  await h.manager.release({ leaseId: leased.lease.id });
  h.clock.t += 100000;
  const swept = await h.manager.sweep();
  assert.equal(h.svc.stops, 0);
  assert.match(swept.idle_stop.find(item => item.resource === 'tts').reason, /受保护/);
});

test('崩溃恢复：上一进程的租约标 orphaned 且继续占预算', async t => {
  const deadPid = 999999;
  const seed = {
    schema: 'stack-resmgr-state/1',
    version: 1,
    manager_id: deadPid,
    updated_at: null,
    leases: {
      'legacy-1': { id: 'legacy-1', resource: 'tts', phase: 'w4-audio', owner: 'crashed', ttlMs: 600000, createdAt: 1, renewedAt: 1_700_000_000_000, releasedAt: null, state: 'active', orphaned: false },
    },
    resources: { tts: { state: 'ready', ownedByResmgr: true, startedAt: 1, lastActivityAt: 1, lastError: null, inflight: 0 } },
  };
  const h = await harness({ readyInitially: true, seedState: seed });
  t.after(h.cleanup);
  const status = await h.manager.status();
  assert.equal(status.resources.tts.leases[0].orphaned, true);
  assert.equal(status.resources.tts.refcount, 1);
  h.clock.t += 100000;
  await h.manager.sweep();
  assert.equal(h.svc.stops, 0, '恢复过程不得静默释放或停机');
});

test('并发申请原子：引用计数与租约 ID 不丢不重', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, index) => h.manager.lease({ resource: 'model', phase: 'w1', owner: `p${index}` })),
  );
  assert.equal(results.every(result => result.ok), true);
  const ids = new Set(results.map(result => result.lease.id));
  assert.equal(ids.size, 6);
  const status = await h.manager.status();
  assert.equal(status.resources.model.refcount, 6);
});

test('健康五态语义：dormant 正常、failed 才可重启', () => {
  assert.deepEqual(healthOf('dormant'), { state: 'dormant', healthy: true, restartEligible: false, note: '按设计休眠，不得触发重启' });
  assert.equal(healthOf('starting').restartEligible, false);
  assert.equal(healthOf('starting').healthy, false);
  assert.equal(healthOf('ready').healthy, true);
  assert.equal(healthOf('failed').restartEligible, true);
  assert.equal(healthOf('ready', { queued: true }).state, 'queued');
  assert.equal(healthOf('ready', { queued: true }).restartEligible, false);
});

test('leaseStatus 只由 renewedAt+ttl 决定', () => {
  const lease = { renewedAt: 1000, ttlMs: 500, releasedAt: null };
  assert.equal(leaseStatus(lease, 1400), 'active');
  assert.equal(leaseStatus(lease, 1600), 'stale');
  assert.equal(leaseStatus({ ...lease, releasedAt: 1200 }, 1300), 'released');
});

test('状态文件可读且带 schema 版本', async t => {
  const h = await harness();
  t.after(h.cleanup);
  await h.manager.lease({ resource: 'model', phase: 'w1', owner: 'a' });
  const saved = JSON.parse(await readFile(h.statePath, 'utf8'));
  assert.equal(saved.schema, 'stack-resmgr-state/1');
  assert.equal(saved.manager_id, process.pid);
  assert.equal(Object.keys(saved.leases).length, 1);
  const status = await h.manager.status();
  assert.equal(status.schema, 'stack-resmgr-status/1');
  assert.equal(status.gpu.formula.includes('pending_reservations'), true);
});
