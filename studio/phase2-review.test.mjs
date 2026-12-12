import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import {
  openDatabase,
  createSealer,
  getRecord,
  readRev,
  putRecord,
  insertVersioned,
  saveVersioned,
  appendEvent,
  listStateEvents,
  transaction,
} from './db.mjs';
import { ROLE_PROFILES, PROBE_SCHEMA, probeFingerprint } from './modelCapability.mjs';
import { ALLOWED_HUMAN_AUTHORITIES, reviewView, jobStatusView } from './businessState.mjs';
import { probeModel, buildBundle, runSemanticReview, EFFECTIVE_RULES } from './review/semantic.mjs';
import { createPipeline } from './pipeline.mjs';
import { createReviewDesk } from './reviewDesk/index.mjs';
import { projectApi } from './projects.mjs';
import { createStateModel } from './state.mjs';
import { buildManualDirectorPlan } from './planSupport.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const NINE_SCORES = Object.fromEntries(
  Object.keys(EFFECTIVE_RULES.weights).map(k => [
    k,
    { score: 4.5, anchor: '4 镜头叙事清晰', comment: '画面与节奏匹配' },
  ]),
);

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
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastError = err;
    }
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error(`等待 ${label} 超时${lastError ? `: ${lastError.message}` : ''}`);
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

async function cleanupDir(dir) {
  for (let i = 0; i < 6; i += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if ((err?.code === 'EPERM' || err?.code === 'EBUSY') && i < 5) {
        await new Promise(r => setTimeout(r, 150));
        continue;
      }
      throw err;
    }
  }
}

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(!['GET', 'HEAD'].includes(method) ? { 'x-studio-request': '1' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: res.status, body: parsed, text };
}

function startVisionStub({ mode = 'multimodal' } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'stub-video-vl' }] }));
    }
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(body); } catch { /* ignore */ }
      calls.push({ url: req.url, payload });
      const hasImage = (payload.messages ?? []).some(
        msg => Array.isArray(msg.content) && msg.content.some(p => p.type === 'image_url'),
      );
      const content = mode === 'multimodal' && hasImage
        ? JSON.stringify({
            dimensions: NINE_SCORES,
            issues: [
              {
                shot_id: 'S01',
                time_start_ms: 500,
                time_end_ms: 1500,
                severity: 'minor',
                dimension: 'cinematography',
                description: '开场景别偏平',
                suggestion: '可考虑近景推进',
                confidence: 0.85,
              },
            ],
          })
        : JSON.stringify({
            issues: [
              {
                shot_id: 'S01',
                time_start_ms: 500,
                severity: 'minor',
                dimension: 'dubbing_sync',
                description: '仅文本检查',
                suggestion: '人工核对',
              },
            ],
            notes: 'text_only',
          });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'stub-video-vl', choices: [{ message: { content } }] }));
    });
  });
  return new Promise(resolveSrv => server.listen(0, '127.0.0.1', () => {
    resolveSrv({ server, calls, url: `http://127.0.0.1:${server.address().port}/v1` });
  }));
}

function makeAssetIndex(runtimeDir = null) {
  let sceneDescPath = 'descriptors/courtyard_day.json';
  let charDescPath = 'descriptors/postman_eli.json';
  if (runtimeDir) {
    const descDir = join(runtimeDir, 'descriptors');
    mkdirSync(descDir, { recursive: true });
    sceneDescPath = join(descDir, 'courtyard_day.json');
    charDescPath = join(descDir, 'postman_eli.json');
    writeFileSync(sceneDescPath, JSON.stringify({
      schema: 'asset-descriptor/1',
      asset_id: 'scene/courtyard_day',
      version: 1,
      kind: 'scene',
      status: 'approved',
      display_name: '白天院落',
      scene: { ground_y: 139 },
    }));
    writeFileSync(charDescPath, JSON.stringify({
      schema: 'asset-descriptor/1',
      asset_id: 'character/postman_eli',
      version: 1,
      kind: 'character',
      status: 'approved',
      display_name: '邮差伊莱',
      actions: [{ id: 'idle', frames: 16, fps: 30, loop: true }],
    }));
  }
  return {
    schema: 'asset-index/1',
    assets: {
      'scene/courtyard_day@1': {
        ref: 'scene/courtyard_day@1',
        asset_id: 'scene/courtyard_day',
        version: 1,
        kind: 'scene',
        display_name: '白天院落',
        descriptor_path: sceneDescPath,
        descriptor_status: 'approved',
        production_eligible: true,
        quarantined: false,
      },
      'character/postman_eli@1': {
        ref: 'character/postman_eli@1',
        asset_id: 'character/postman_eli',
        version: 1,
        kind: 'character',
        display_name: '邮差伊莱',
        descriptor_path: charDescPath,
        descriptor_status: 'approved',
        production_eligible: true,
        quarantined: false,
      },
    },
  };
}

function setupReviewDeskHarness(runtimeDir, { opsUrl = 'http://127.0.0.1:9', opsToken = 'test-ops-token' } = {}) {
  mkdirSync(join(runtimeDir, 'video', 'videos'), { recursive: true });
  mkdirSync(join(runtimeDir, 'jobs'), { recursive: true });
  writeFileSync(join(runtimeDir, 'asset-index.json'), JSON.stringify(makeAssetIndex(runtimeDir), null, 2));
  writeFileSync(join(runtimeDir, 'ops.token'), opsToken);

  const keyHex = randomBytes(32).toString('hex');
  writeFileSync(join(runtimeDir, 'settings.key'), keyHex);
  const sealer = createSealer(Buffer.from(keyHex, 'hex'));
  const db = openDatabase(runtimeDir);
  const state = createStateModel({ db, runtime: runtimeDir, project: REPO_ROOT, env: { ...process.env, STUDIO_OPS: opsUrl, STUDIO_OPS_FALLBACK: opsUrl, STUDIO_OPS_DB: join(runtimeDir, 'missing-ops.sqlite') } });

  const readJob = (id) => {
    const job = getRecord(db, 'jobs', id);
    if (!job) return null;
    job.rev = Number(readRev(db, 'jobs', id) ?? 0);
    return job;
  };
  const commitJob = (job, expectedRev, events = []) => transaction(db, () => {
    const rev = saveVersioned(db, 'jobs', job.id, job, expectedRev ?? job.rev ?? 0);
    job.rev = rev;
    for (const ev of events) appendEvent(db, typeof ev === 'function' ? ev(rev) : ev);
    return rev;
  });

  const seedJob = async ({ withSemanticScores = true } = {}) => {
    const proj = await projectApi('POST', '/api/projects', { name: 'P2-4 审片项目', brief: '离线终审测试' }, { db });
    const projectId = proj.body.id;
    const bundle = buildManualDirectorPlan({
      title: 'P2-4 测试成片',
      brief: '测试',
      script: '邮差送信',
      sceneRef: 'scene/courtyard_day@1',
      shots: [{ id: 'S01', durationSeconds: 3, description: '邮差进入院子', action: '走进院子', cameraAction: 'fixed' }],
      dialogue: { lines: ['你好。'], starts: [0.5], lineAnchors: ['S01'], voice: '自然' },
    });
    const planRes = await projectApi('POST', '/api/plans', {
      projectId,
      plan: bundle.plan,
      binding: bundle.binding,
      timeline: bundle.timeline,
      directorInput: bundle.directorInput,
      dialogue: bundle.dialogue,
      status: 'approved',
      source: 'manual',
      planOrigin: 'manual',
    }, { db });
    const planRecord = planRes.body;
    const jobId = randomUUID();
    const mp4Bytes = Buffer.from(`mp4-payload-${jobId}-batch1`);
    writeFileSync(join(runtimeDir, 'video', 'videos', `${jobId}.mp4`), mp4Bytes);
    const mp4Sha = createHash('sha256').update(mp4Bytes).digest('hex');
    const jobDir = join(runtimeDir, 'jobs', jobId);
    mkdirSync(jobDir, { recursive: true });
    writeFileSync(join(jobDir, 'quality.json'), JSON.stringify({ status: 'pass', checks: [{ name: 'encode', status: 'pass' }] }));
    if (withSemanticScores) {
      writeFileSync(join(jobDir, 'quality-review.json'), JSON.stringify({
        schema_version: 'production-review/1.0',
        verdict: { result: 'pass', technical_pass: true, final_state: 'pending_human_final', gate_decision: 'hold_for_human' },
        layers: {
          semantic: {
            status: 'scored',
            counts_as_multimodal: true,
            scores: NINE_SCORES,
            weighted: 4.5,
            issues: [{ severity: 'minor', description: '镜头节奏可更紧凑', suggestion: '缩短 5 帧', location: { shot_id: 'S01', time_start_ms: 500 } }],
          },
        },
        aesthetic_scores: NINE_SCORES,
        aesthetic_weighted: 4.5,
      }));
    }
    const job = {
      id: jobId,
      status: 'succeeded',
      batch: 1,
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
      input: {
        mode: 'plan',
        projectId,
        planVersionId: planRecord.id,
        lines: bundle.dialogue.lines,
        starts: bundle.dialogue.starts,
        lineAnchors: bundle.dialogue.lineAnchors,
        voice: bundle.dialogue.voice,
      },
      stages: {
        compose: { status: 'succeeded' },
        quality: { status: 'succeeded', ended: new Date().toISOString() },
      },
      finalArtifact: { sha256: mp4Sha, bytes: mp4Bytes.length, capturedAt: new Date().toISOString() },
      review: {
        technical_pass: true,
        semantic: withSemanticScores ? 'scored' : 'blocked',
        aesthetic_weighted: withSemanticScores ? 4.5 : null,
        verdict: withSemanticScores ? 'pass' : 'conditional_pass',
      },
    };
    insertVersioned(db, 'jobs', jobId, job);
    return { projectId, planRecord, jobId, mp4Sha };
  };

  return { db, sealer, state, readJob, commitJob, seedJob };
}

test('P2-4 1. modelCapability.mjs: video_reviewer 已接通执行链路', () => {
  assert.equal(ROLE_PROFILES.video_reviewer.wired, true);
  assert.ok(ROLE_PROFILES.video_reviewer.wiring.includes('wired'));
  assert.deepEqual(ROLE_PROFILES.video_reviewer.required, ['text', 'imageInput']);
});

test('P2-4 2. semantic.mjs probeModel 识别 probe.items imageInput=supported 并输出九维评分', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p24-sem-'));
  const stub = await startVisionStub({ mode: 'multimodal' });
  try {
    const frame = join(dir, 'kf.png');
    writeFileSync(frame, TINY_PNG);
    const srt = join(dir, 'subtitles.srt');
    writeFileSync(srt, '1\n00:00:00,500 --> 00:00:01,500\n你好。\n');
    const mp4 = join(dir, 'final.mp4');
    writeFileSync(mp4, Buffer.from('mp4'));

    // /models 不返回 modalities，capabilities 未声明 imageInput，仅 probe.items 实测 imageInput='supported'
    const probed = await probeModel({
      url: stub.url,
      model: 'stub-video-vl',
      capabilities: { text: true },
      probe: { items: [{ id: 'text', status: 'supported' }, { id: 'imageInput', status: 'supported' }] },
    });
    assert.equal(probed.reachable, true);
    assert.equal(probed.multimodal, true);

    const probedTextOnly = await probeModel({
      url: stub.url,
      model: 'stub-video-vl',
      capabilities: { text: true, imageInput: false },
    });
    assert.equal(probedTextOnly.reachable, true);
    assert.equal(probedTextOnly.multimodal, false);

    const bundle = buildBundle({
      videoPath: mp4,
      subtitlePath: srt,
      sidecar: { evidence: [{ role: 'keyframe', windows_path: frame }] },
      shots: [{ id: 'S01', start: 0, end: 3, intent: '开场' }],
      lines: ['你好。'],
      outDir: dir,
    });
    const result = await runSemanticReview({
      bundle,
      model: {
        url: stub.url,
        model: 'stub-video-vl',
        capabilities: { text: true },
        probe: { items: [{ id: 'imageInput', status: 'supported' }] },
      },
      outDir: dir,
    });
    assert.equal(result.status, 'scored');
    assert.equal(result.counts_as_multimodal, true);
    assert.equal(Object.keys(result.scores).length, 9);
    assert.ok(Math.abs(result.weighted - 4.5) < 1e-9);
    assert.equal(result.issues.length, 1);
    assert.equal(stub.calls.length, 1);
  } finally {
    stub.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-4 3. pipeline.mjs quality() 优先选择 video_reviewer 并回退 reviewer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p24-pipe-'));
  const prevRunner = process.env.REVIEW_RUNNER_URL;
  delete process.env.REVIEW_RUNNER_URL;
  const captured = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      captured.push(JSON.parse(body || '{}'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        report: {
          verdict: { result: 'pass', technical_pass: true, final_state: 'pending_human_final', gate_decision: 'hold_for_human' },
          hard_fail: { failed: false, items: [] },
          layers: { semantic: { status: 'scored' } },
          aesthetic_weighted: 4.5,
        },
      }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const runnerUrl = `http://127.0.0.1:${srv.address().port}`;
  process.env.REVIEW_RUNNER_URL = runnerUrl;
  try {
    const jobId = randomUUID();
    mkdirSync(join(dir, 'jobs', jobId), { recursive: true });
    mkdirSync(join(dir, 'video', 'videos'), { recursive: true });
    mkdirSync(join(dir, 'video', 'subtitles'), { recursive: true });
    writeFileSync(join(dir, 'video', 'videos', `${jobId}.mp4`), Buffer.from('mp4'));
    writeFileSync(join(dir, 'video', 'subtitles', `${jobId}.srt`), '1\n00:00:00,000 --> 00:00:01,000\nhi\n');
    writeFileSync(join(dir, 'jobs', jobId, 'render-manifest.json'), JSON.stringify({ total_frames: 90 }));

    const pipeline = createPipeline({
      runtime: dir,
      project: REPO_ROOT,
      urls: {},
      key: 'k',
      lookup(job, node) {
        return job.config?.[node] ?? null;
      },
    });

    const jobBase = {
      id: jobId,
      input: { lines: ['hi'], projectId: 'p1' },
      stages: {
        compile: { result: { frames: 90, fps: 30, canvas: { width: 1920, height: 1080 } } },
        voice: { result: { subtitle: `subtitles/${jobId}.srt` } },
        compose: { result: { output: `videos/${jobId}.mp4` } },
      },
      config: {
        reviewer: { url: 'http://127.0.0.1:1/v1', model: 'text-reviewer', key: 'r', capabilities: { text: true, image: false } },
        video_reviewer: { url: 'http://127.0.0.1:2/v1', model: 'vl-reviewer', key: 'vr', capabilities: { text: true, image: true }, probe: { items: [{ id: 'imageInput', status: 'supported' }] } },
      },
    };
    const res1 = await pipeline.quality(jobBase);
    assert.equal(res1.semantic, 'scored');
    assert.equal(captured[0].request.model.model, 'vl-reviewer');
    assert.equal(captured[0].request.model.capabilities.imageInput, true);
    assert.equal(captured[0].request.model.probe.items[0].status, 'supported');

    // 无 video_reviewer 时回退 reviewer
    const jobFallback = {
      ...jobBase,
      config: {
        reviewer: { url: 'http://127.0.0.1:1/v1', model: 'text-reviewer', key: 'r', capabilities: { text: true, image: false } },
      },
    };
    await pipeline.quality(jobFallback);
    assert.equal(captured[1].request.model.model, 'text-reviewer');

    // 均未绑定时 model 为 null
    await pipeline.quality({ ...jobBase, config: {} });
    assert.equal(captured[2].request.model, null);
  } finally {
    if (prevRunner === undefined) delete process.env.REVIEW_RUNNER_URL;
    else process.env.REVIEW_RUNNER_URL = prevRunner;
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-4 4. businessState.mjs: 本地离线权威、防陈旧冲突、SHA256 绑定与 video_reviewer 视觉感知', () => {
  assert.ok(ALLOWED_HUMAN_AUTHORITIES.has('ops.w5.confirm'));
  assert.ok(ALLOWED_HUMAN_AUTHORITIES.has('studio.reviewDesk.local'));

  const final = { kind: 'final_video', name: 'final.mp4', exists: true, bytes: 100, mtime: '2026-12-11T00:00:00Z', sha256: 'a'.repeat(64) };

  // 4a. quality 未跑前，仅配置 video_reviewer imageInput='supported' 时 artStatus 为 pending（非 blocked）
  const preQualityJob = {
    id: 'job-pre',
    status: 'running',
    batch: 1,
    config: { video_reviewer: { capabilities: { imageInput: 'supported' } } },
  };
  const preView = reviewView(preQualityJob, { final: { exists: false } }, {});
  assert.equal(preView.artStatus, 'pending');
  assert.equal(preView.artAuthority, 'binding.pending');

  // 4b. 存在陈旧 opsReview.conflicts（如其他任务/旧批次）时，不阻断合法且 SHA256 匹配的 studio.reviewDesk.local
  const localJob = {
    id: 'job-local-ok',
    status: 'succeeded',
    rev: 2,
    batch: 1,
    input: { projectId: 'p1', planVersionId: 'plan-1' },
    stages: { compose: { status: 'succeeded', attempt: 1 }, quality: { status: 'succeeded', attempt: 1 } },
    review: {
      technical_pass: true,
      semantic: 'scored',
      humanStatus: 'approved',
      humanAuthority: 'studio.reviewDesk.local',
      humanAt: '2026-12-11T01:00:00Z',
      humanBy: 'local.reviewer',
      artifact_sha256: final.sha256,
      batch: 1,
    },
  };
  const staleOpsReview = {
    taskId: 'old-w5',
    decision: 'approved',
    bound: false,
    conflicts: [{ code: 'REVIEW_HUMAN_OTHER_JOB', severity: 'warn', message: '旧任务冲突' }],
  };
  const localState = jobStatusView(localJob, { final }, { opsReview: staleOpsReview });
  assert.equal(localState.businessStatus, 'approved');
  assert.equal(localState.review.artStatus, 'pass');
  assert.equal(localState.review.humanStatus, 'approved');
  assert.equal(localState.review.humanAuthority, 'studio.reviewDesk.local');
  assert.equal(localState.review.releaseEligible, true);
  assert.deepEqual(localState.review.humanEvidence, {
    taskId: null,
    bound: true,
    artifact: { sha256: final.sha256, batch: 1 },
    decidedAt: '2026-12-11T01:00:00Z',
    by: 'local.reviewer',
  });

  // 4c. SHA256 不匹配时，studio.reviewDesk.local 必须被拦截（不可发布）
  const mismatchJob = {
    ...localJob,
    review: { ...localJob.review, artifact_sha256: 'b'.repeat(64) },
  };
  const mismatchView = reviewView(mismatchJob, { final }, {});
  assert.equal(mismatchView.releaseEligible, false);
  assert.ok(mismatchView.conflicts.some(c => c.code === 'REVIEW_HUMAN_STALE_ARTIFACT'));
});

test('P2-4 5. reviewDesk 离线终审：Ops 503/不可达时自动回退 studio.reviewDesk.local、desk/queue 绑定并可正式导出', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p24-desk-offline-'));
  // 启动一个始终返回 503 的 Ops stub
  const ops503 = http.createServer((req, res) => {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Ops offline', code: 'OPS_UNAVAILABLE' }));
  });
  await new Promise(r => ops503.listen(0, '127.0.0.1', r));
  const opsUrl = `http://127.0.0.1:${ops503.address().port}`;
  const prevOps = process.env.STUDIO_OPS;
  const prevFallback = process.env.STUDIO_OPS_FALLBACK;
  const prevOpsDb = process.env.STUDIO_OPS_DB;
  process.env.STUDIO_OPS = opsUrl;
  process.env.STUDIO_OPS_FALLBACK = opsUrl;
  process.env.STUDIO_OPS_DB = join(runtimeDir, 'missing-ops.sqlite');

  const harness = setupReviewDeskHarness(runtimeDir, { opsUrl });
  try {
    const { projectId, jobId, mp4Sha } = await harness.seedJob({ withSemanticScores: true });
    const deskApi = createReviewDesk({
      db: harness.db,
      runtime: runtimeDir,
      project: REPO_ROOT,
      state: harness.state,
      readJob: harness.readJob,
      commitJob: harness.commitJob,
      startJob: async () => { throw new Error('unused'); },
      projectApi,
    });

    // Ops 返回 503 时 decide() 不得抛 503/409，应自动落本地 studio.reviewDesk.local
    const decided = await deskApi.decide(jobId, {
      decision: 'approved',
      notes: '离线终审通过',
      author: 'offline.director',
    });
    assert.equal(decided.decision.humanAuthority, 'studio.reviewDesk.local');
    assert.equal(decided.desk.human.status, 'approved');
    assert.equal(decided.desk.human.authority, 'studio.reviewDesk.local');
    assert.equal(decided.desk.human.bound, true);
    assert.equal(decided.desk.human.by, 'offline.director');
    assert.ok(decided.desk.human.decidedAt);
    assert.equal(decided.desk.human.artifact.sha256, mp4Sha);
    assert.equal(decided.desk.release.eligible, true);
    assert.equal(decided.desk.release.exportAllowed, true);

    // desk().artistic 透出九维分数、加权分与 issues
    assert.equal(decided.desk.artistic.status, 'pass');
    assert.equal(decided.desk.artistic.weighted, 4.5);
    assert.equal(Object.keys(decided.desk.artistic.scores).length, 9);
    assert.equal(decided.desk.artistic.issues.length, 1);

    // 验证 review-human.json 与 state_events 落盘
    const humanFile = JSON.parse(readFileSync(join(runtimeDir, 'jobs', jobId, 'review-human.json'), 'utf8'));
    assert.equal(humanFile.decision, 'approved');
    assert.equal(humanFile.authority, 'studio.reviewDesk.local');
    assert.equal(humanFile.artifact_sha256, mp4Sha);
    const events = listStateEvents(harness.db, { jobId });
    assert.ok(events.some(ev => ev.type === 'review.decision.recorded'));

    // queue() 也返回 humanBound=true 与 releaseEligible=true
    const q = await deskApi.queue({ projectId });
    assert.equal(q.items.length, 1);
    assert.equal(q.items[0].humanStatus, 'approved');
    assert.equal(q.items[0].humanAuthority, 'studio.reviewDesk.local');
    assert.equal(q.items[0].humanBound, true);
    assert.equal(q.items[0].releaseEligible, true);

    // 正式导出成功
    const exported = await deskApi.exportFinal(jobId, { author: 'offline.director', includeScript: true, includePlan: true });
    assert.equal(exported.export.approved, true);
    assert.equal(exported.export.artifact.sha256, mp4Sha);
    assert.equal(exported.export.review.authority, 'studio.reviewDesk.local');
    assert.equal(existsSync(join(runtimeDir, exported.export.file)), true);

    // 篡改 final.mp4 后 SHA 不一致，必须拒绝导出
    writeFileSync(join(runtimeDir, 'video', 'videos', `${jobId}.mp4`), Buffer.from('mutated-mp4'));
    await assert.rejects(
      () => deskApi.exportFinal(jobId, { author: 'offline.director' }),
      err => err.status === 409 && ['RELEASE_BLOCKED', 'HUMAN_NOT_APPROVED', 'SHA_MISMATCH'].includes(err.code),
    );
  } finally {
    harness.db.close();
    ops503.close();
    if (prevOps === undefined) delete process.env.STUDIO_OPS; else process.env.STUDIO_OPS = prevOps;
    if (prevFallback === undefined) delete process.env.STUDIO_OPS_FALLBACK; else process.env.STUDIO_OPS_FALLBACK = prevFallback;
    if (prevOpsDb === undefined) delete process.env.STUDIO_OPS_DB; else process.env.STUDIO_OPS_DB = prevOpsDb;
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('P2-4 6. reviewDesk localOffline=true 显式离线开关直接走本地终审而不调用 Ops', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p24-desk-explicit-'));
  let opsHits = 0;
  const opsSpy = http.createServer((req, res) => {
    opsHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ tasks: [] }));
  });
  await new Promise(r => opsSpy.listen(0, '127.0.0.1', r));
  const opsUrl = `http://127.0.0.1:${opsSpy.address().port}`;
  const prevOps = process.env.STUDIO_OPS;
  const prevFallback = process.env.STUDIO_OPS_FALLBACK;
  const prevOpsDb = process.env.STUDIO_OPS_DB;
  process.env.STUDIO_OPS = opsUrl;
  process.env.STUDIO_OPS_FALLBACK = opsUrl;
  process.env.STUDIO_OPS_DB = join(runtimeDir, 'missing-ops.sqlite');

  const harness = setupReviewDeskHarness(runtimeDir, { opsUrl });
  try {
    const { jobId } = await harness.seedJob({ withSemanticScores: false });
    const deskApi = createReviewDesk({
      db: harness.db,
      runtime: runtimeDir,
      project: REPO_ROOT,
      state: harness.state,
      readJob: harness.readJob,
      commitJob: harness.commitJob,
      startJob: async () => { throw new Error('unused'); },
      projectApi,
    });
    const hitsBefore = opsHits;
    const res = await deskApi.decide(jobId, {
      decision: 'approved',
      notes: '显式离线终审',
      author: 'explicit.local',
      localOffline: true,
    });
    assert.equal(res.decision.humanAuthority, 'studio.reviewDesk.local');
    assert.equal(res.desk.human.bound, true);
    // decide() 阶段本身不得向 Ops 发请求；desk() 查询列表时才可能读取
    assert.ok(opsHits - hitsBefore <= 1);
  } finally {
    harness.db.close();
    opsSpy.close();
    if (prevOps === undefined) delete process.env.STUDIO_OPS; else process.env.STUDIO_OPS = prevOps;
    if (prevFallback === undefined) delete process.env.STUDIO_OPS_FALLBACK; else process.env.STUDIO_OPS_FALLBACK = prevFallback;
    if (prevOpsDb === undefined) delete process.env.STUDIO_OPS_DB; else process.env.STUDIO_OPS_DB = prevOpsDb;
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('P2-4 7. server.mjs HTTP 集成：agent-bindings 暴露 video_reviewer=live，createJob 可选解析与保留 capabilities', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p24-srv-'));
  mkdirSync(join(runtimeDir, 'video', 'videos'), { recursive: true });
  writeFileSync(join(runtimeDir, 'asset-index.json'), JSON.stringify(makeAssetIndex(runtimeDir), null, 2));
  writeFileSync(join(runtimeDir, 'settings.key'), randomBytes(32).toString('hex'));

  const studioPort = await freePort();
  const n8nStub = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise(r => n8nStub.listen(0, '127.0.0.1', r));
  const n8nUrl = `http://127.0.0.1:${n8nStub.address().port}/webhook`;

  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: join(REPO_ROOT, 'studio'),
    env: {
      ...process.env,
      PORT: String(studioPort),
      STUDIO_BIND: '127.0.0.1',
      STUDIO_RUNTIME: runtimeDir,
      STUDIO_PROJECT: REPO_ROOT,
      STUDIO_TEST_PIPELINE: 'fake',
      STUDIO_N8N: n8nUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  proc.stdout?.on('data', d => logs.push(String(d)));
  proc.stderr?.on('data', d => logs.push(String(d)));
  const base = `http://127.0.0.1:${studioPort}`;
  try {
    await waitFor(async () => {
      if (proc.exitCode !== null) throw new Error(`Studio 提前退出(${proc.exitCode}): ${logs.join('')}`);
      const r = await fetch(`${base}/api/state/meta`).catch(() => null);
      return r?.ok === true;
    }, { label: 'Studio 启动' });

    // 7a. /api/agent-bindings 中 video_reviewer wired=true, roleCategory='live'
    const bindings = await api(base, 'GET', '/api/agent-bindings');
    assert.equal(bindings.status, 200);
    assert.equal(bindings.body.video_reviewer.wired, true);
    assert.equal(bindings.body.video_reviewer.roleCategory, 'live');

    // 7b. video_reviewer 未绑定时，POST /api/jobs 正常成功，不阻断创建
    const jobNoVr = await api(base, 'POST', '/api/jobs', {
      brief: '无 video_reviewer 测试',
      script: '一行台词。',
      assets: ['scene/courtyard_day@1'],
    });
    assert.equal(jobNoVr.status, 202, jobNoVr.text);
    assert.equal(jobNoVr.body.models.video_reviewer, undefined);

    // 7c. 绑定一个「未探测（unready）」的 video_reviewer，POST /api/jobs 仍不阻断创建
    const prov = await api(base, 'POST', '/api/providers', {
      name: 'VL Provider',
      protocol: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:19999/v1',
      apiKey: 'test-key',
      enabled: true,
    });
    assert.equal(prov.status, 201, prov.text);
    const modelRes = await api(base, 'POST', '/api/models', {
      providerId: prov.body.id,
      modelName: 'vl-check-model',
      displayName: 'VL Check',
      role: 'video_reviewer',
      capabilities: { text: true, imageInput: true },
    });
    assert.equal(modelRes.status, 201, modelRes.text);
    const bindRes = await api(base, 'PUT', '/api/agent-bindings/video_reviewer', {
      modelId: modelRes.body.id,
      enabled: true,
    });
    assert.equal(bindRes.status, 200, bindRes.text);

    const jobUnreadyVr = await api(base, 'POST', '/api/jobs', {
      brief: '未就绪 video_reviewer 不阻断测试',
      script: '第二行台词。',
      assets: ['scene/courtyard_day@1'],
    });
    assert.equal(jobUnreadyVr.status, 202, jobUnreadyVr.text);
    assert.equal(jobUnreadyVr.body.models.video_reviewer, undefined);

    // 7d. 写入有效探测结果后，POST /api/jobs 在 models.video_reviewer 中暴露绑定与 capabilities.imageInput
    const dbDirect = openDatabase(runtimeDir);
    const storedModel = getRecord(dbDirect, 'models', modelRes.body.id);
    storedModel.probe = {
      ok: true,
      testedAt: new Date().toISOString(),
      probeSchema: PROBE_SCHEMA,
      fingerprint: probeFingerprint({
        baseUrl: 'http://127.0.0.1:19999/v1',
        protocol: 'openai-compatible',
        modelName: 'vl-check-model',
        modelVersion: null,
      }),
      capabilities: { text: true, imageInput: true },
      items: [
        { id: 'text', status: 'supported', detail: 'ok' },
        { id: 'imageInput', status: 'supported', detail: 'ok' },
      ],
    };
    putRecord(dbDirect, 'models', modelRes.body.id, storedModel);
    dbDirect.close();

    const jobReadyVr = await api(base, 'POST', '/api/jobs', {
      brief: '已就绪 video_reviewer 透传测试',
      script: '第三行台词。',
      assets: ['scene/courtyard_day@1'],
    });
    assert.equal(jobReadyVr.status, 202, jobReadyVr.text);
    assert.ok(jobReadyVr.body.models.video_reviewer);
    assert.equal(jobReadyVr.body.models.video_reviewer.providerModelName, 'vl-check-model');
    assert.equal(jobReadyVr.body.models.video_reviewer.capabilities.imageInput, true);
  } finally {
    await stopChild(proc);
    n8nStub.close();
    n8nStub.closeAllConnections?.();
    await cleanupDir(runtimeDir);
  }
});
