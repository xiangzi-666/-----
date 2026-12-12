import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createSealer, openDatabase, putRecord } from './db.mjs';
import { roleProfile } from './modelCapability.mjs';
import { bindingStatus } from './models/bindings.mjs';
import * as knowledgePackFacade from './knowledgePack.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitFor(fn, { timeout = 20000, interval = 150, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error(`${label} 超时${lastError ? `：${lastError.message}` : ''}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise(r => child.once('exit', r)),
    new Promise(r => setTimeout(r, 4000)),
  ]);
  if (child.exitCode === null && process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  }
}

async function api(base, method, path, data) {
  const headers = {};
  if (!['GET', 'HEAD'].includes(method)) headers['x-studio-request'] = '1';
  if (data !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body, text };
}

function seedMinimalRuntime(dir) {
  mkdirSync(join(dir, 'descriptors'), { recursive: true });
  writeFileSync(join(dir, 'asset-index.json'), JSON.stringify({ schema: 'asset-index/1', assets: {} }));
}

function startN8nAcceptStub() {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  return new Promise((resolveSrv, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolveSrv({ server, url: `http://127.0.0.1:${server.address().port}/webhook` });
    });
  });
}

// ─── R4-1: >100 条任务下 ?unlinked=1、batch-delete、cleanup-unlinked ─────────

test('R4 HTTP 契约：GET /api/jobs?unlinked=1（>100 行 SQL 过滤）、batch-delete 与 cleanup-unlinked', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p5-r4-jobs-'));
  seedMinimalRuntime(runtimeDir);
  const n8nStub = await startN8nAcceptStub();
  const studioPort = await freePort();

  const projId = 'proj-linked-1';
  const unlinkedIds = [];
  const linkedIds = [];

  // 先在 DB 种入 5 条较早的无归属终态任务（3 succeeded, 2 failed），再种入 115 条有归属任务，使无归属任务全部落在 LIMIT 100 之外
  const db = openDatabase(runtimeDir);
  try {
    putRecord(db, 'projects', projId, { id: projId, name: '已归属项目', brief: '测试', activeVersionId: null });
    for (let i = 0; i < 5; i += 1) {
      const id = randomUUID();
      unlinkedIds.push(id);
      putRecord(db, 'jobs', id, {
        id,
        status: i < 3 ? 'succeeded' : 'failed',
        created: '2026-12-01T00:00:00.000Z',
        updated: '2026-12-01T00:00:00.000Z',
        input: { mode: 'prompt', brief: `旧孤立任务 ${i}`, projectId: null },
        stages: {},
      });
    }
    for (let i = 0; i < 115; i += 1) {
      const id = randomUUID();
      linkedIds.push(id);
      putRecord(db, 'jobs', id, {
        id,
        status: 'succeeded',
        created: '2026-12-10T00:00:00.000Z',
        updated: '2026-12-10T00:00:00.000Z',
        input: { mode: 'prompt', brief: `归属任务 ${i}`, projectId: projId },
        stages: {},
      });
    }
  } finally {
    db.close();
  }

  const child = spawn(process.execPath, ['studio/server.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(studioPort),
      STUDIO_BIND: '127.0.0.1',
      STUDIO_RUNTIME: runtimeDir,
      STUDIO_PROJECT: REPO_ROOT,
      STUDIO_TEST_PIPELINE: 'fake',
      STUDIO_STATE_MODEL: 'v1',
      STUDIO_N8N: n8nStub.url,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await stopChild(child);
    n8nStub.server.close();
    n8nStub.server.closeAllConnections?.();
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => (await fetch(`${base}/api/state/meta`).catch(() => null))?.ok === true, {
    label: 'Studio server 启动 (R4)',
  });

  // 1. 默认 GET /api/jobs 保持 LIMIT 100（拿不到更早的 5 条孤立任务）
  const defaultJobs = await api(base, 'GET', '/api/jobs');
  assert.equal(defaultJobs.status, 200);
  assert.equal(defaultJobs.body.length, 100);
  assert.equal(defaultJobs.body.some(j => unlinkedIds.includes(j.id)), false);

  // 2. GET /api/jobs?unlinked=1 在 SQL WHERE 层过滤，即使总任务 >100 仍返回全部 5 条孤立任务
  const unlinkedRes = await api(base, 'GET', '/api/jobs?unlinked=1');
  assert.equal(unlinkedRes.status, 200);
  assert.equal(unlinkedRes.body.length, 5);
  for (const uid of unlinkedIds) {
    assert.equal(unlinkedRes.body.some(j => j.id === uid), true, `应返回孤立任务 ${uid}`);
  }

  // 3. 创建一个保持在 queued 状态的无归属活跃任务，验证 batch-delete 与 cleanup-unlinked 保护机制
  const activeUnlinkedRes = await api(base, 'POST', '/api/jobs', {
    mode: 'prompt',
    brief: '活跃无归属测试任务',
  });
  assert.equal(activeUnlinkedRes.status, 202, activeUnlinkedRes.text);
  const activeUnlinkedId = activeUnlinkedRes.body.id;
  assert.equal(activeUnlinkedRes.body.status, 'queued');

  // 4. POST /api/jobs/batch-delete：拒绝活跃任务，删除选定终态任务
  const targetDeleteId = unlinkedIds[0];
  const batchDelRes = await api(base, 'POST', '/api/jobs/batch-delete', {
    ids: [targetDeleteId, activeUnlinkedId],
  });
  assert.equal(batchDelRes.status, 200, batchDelRes.text);
  assert.deepEqual(batchDelRes.body.deletedIds, [targetDeleteId]);
  assert.equal(batchDelRes.body.skipped.length, 1);
  assert.equal(batchDelRes.body.skipped[0].id, activeUnlinkedId);
  assert.equal(batchDelRes.body.skipped[0].reason, 'ACTIVE_JOB');

  // 5. POST /api/jobs/cleanup-unlinked (dryRun: true)
  const dryRunRes = await api(base, 'POST', '/api/jobs/cleanup-unlinked', {
    dryRun: true,
    includeSucceeded: true,
  });
  assert.equal(dryRunRes.status, 200, dryRunRes.text);
  assert.equal(dryRunRes.body.dryRun, true);
  assert.equal(dryRunRes.body.counts.total, 4);
  assert.equal(dryRunRes.body.counts.succeeded, 2);
  assert.equal(dryRunRes.body.counts.failed, 2);
  assert.equal(dryRunRes.body.skippedIds.includes(activeUnlinkedId), true);

  // 6. POST /api/jobs/cleanup-unlinked (实际清理) -> 删除剩余 4 条终态孤立任务，保留活跃孤立任务与所有归属任务
  const cleanRes = await api(base, 'POST', '/api/jobs/cleanup-unlinked', {
    includeSucceeded: true,
  });
  assert.equal(cleanRes.status, 200, cleanRes.text);
  assert.equal(cleanRes.body.deletedIds.length, 4);
  assert.equal(cleanRes.body.skippedIds.includes(activeUnlinkedId), true);
  assert.equal(cleanRes.body.remainingUnlinked, 1);

  const afterCleanLinked = await api(base, 'GET', `/api/jobs?projectId=${projId}`);
  assert.equal(afterCleanLinked.body.length, 100);

  // 7. GET /api/agent-bindings 返回 video_reviewer 与 optimizer 的 recommendedCapabilities & bindingHint
  const bindingsRes = await api(base, 'GET', '/api/agent-bindings');
  assert.equal(bindingsRes.status, 200);
  assert.deepEqual(bindingsRes.body.video_reviewer.recommendedCapabilities, ['text', 'imageInput']);
  assert.match(bindingsRes.body.video_reviewer.bindingHint, /imageInput|多模态|blocked/);
  assert.deepEqual(bindingsRes.body.optimizer.recommendedCapabilities, ['text', 'structuredOutput', 'imageInput']);
  assert.match(bindingsRes.body.optimizer.bindingHint, /structuredOutput|imageInput|video_reviewer/);
});

// ─── R4-2: modelCapability & bindings 单元测试 ──────────────────────────────

test('R4 单元测试：roleProfile 与 bindingStatus 暴露 video_reviewer / optimizer 推荐能力与绑定提示', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p5-r4-cap-'));
  const db = openDatabase(dir);
  const sealer = createSealer(Buffer.alloc(32, 3));
  try {
    const vrProfile = roleProfile('video_reviewer');
    assert.deepEqual(vrProfile.recommendedCapabilities, ['text', 'imageInput']);
    assert.match(vrProfile.bindingHint, /imageInput/);

    const optProfile = roleProfile('optimizer');
    assert.deepEqual(optProfile.recommendedCapabilities, ['text', 'structuredOutput', 'imageInput']);
    assert.match(optProfile.bindingHint, /structuredOutput/);

    const vrStatus = bindingStatus(db, sealer, 'video_reviewer');
    assert.deepEqual(vrStatus.recommendedCapabilities, ['text', 'imageInput']);
    assert.equal(vrStatus.bindingHint, vrProfile.bindingHint);

    const optStatus = bindingStatus(db, sealer, 'optimizer');
    assert.deepEqual(optStatus.recommendedCapabilities, ['text', 'structuredOutput', 'imageInput']);
    assert.equal(optStatus.bindingHint, optProfile.bindingHint);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── R5: gate.mjs --help 与 knowledgePack.mjs 向后兼容门面导出 ──────────────

test('R5 契约测试：studio/scripts/gate.mjs --help 可执行且 studio/knowledgePack.mjs 保留完整向后兼容导出', () => {
  const helpRes = spawnSync(process.execPath, ['studio/scripts/gate.mjs', '--help'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /--only-syntax/);
  assert.match(helpRes.stdout, /--skip-build/);
  assert.match(helpRes.stdout, /--skip-health/);

  const expectedExports = [
    'ARCHIVE_CATEGORIES',
    'ARCHIVE_STATUSES',
    'PACK_DIMENSIONS',
    'extractZipEntries',
    'parsePackFiles',
    'inferArchiveCategory',
    'inferPackGenre',
    'extractSafeReuse',
    'normalizeFingerprintDimensions',
    'importGeminiPack',
    'updateReferenceArchive',
    'readPackFile',
    'cleanupPackFiles',
    'promotePackCandidates',
    'importGeminiPackBatch',
    'importLocalPacksDir',
    'batchUpdateReferences',
    'batchDeleteReferences',
    'batchPromoteCandidates',
    'reparseKnowledgeReference',
    'batchReparseKnowledgeReferences',
  ];
  for (const name of expectedExports) {
    assert.ok(name in knowledgePackFacade, `knowledgePack.mjs 门面缺少导出: ${name}`);
  }
});
