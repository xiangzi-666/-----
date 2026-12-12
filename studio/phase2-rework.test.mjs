import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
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
  transaction,
} from './db.mjs';
import { PROBE_SCHEMA, probeFingerprint } from './modelCapability.mjs';
import { projectApi } from './projects.mjs';
import { createStateModel } from './state.mjs';
import { buildManualDirectorPlan, canonicalSha256 } from './planSupport.mjs';
import { directorShotHashes, planDirectorShotRework } from './reviewDesk/reworkPlan.mjs';
import {
  buildShotReworkContext,
  buildShotReworkMessages,
  translateShotRework,
  resolveTranslatorModel,
} from './reviewDesk/nlRework.mjs';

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

function makeAssetIndex() {
  return {
    schema: 'asset-index/1',
    assets: {
      'scene/courtyard_day@1': {
        ref: 'scene/courtyard_day@1',
        asset_id: 'scene/courtyard_day',
        version: 1,
        kind: 'scene',
        display_name: '白天院落',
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
        descriptor_status: 'approved',
        production_eligible: true,
        quarantined: false,
      },
      'character/mira_elder@1': {
        ref: 'character/mira_elder@1',
        asset_id: 'character/mira_elder',
        version: 1,
        kind: 'character',
        display_name: '米拉奶奶',
        descriptor_status: 'approved',
        production_eligible: true,
        quarantined: false,
      },
      'effect/rain@1': {
        ref: 'effect/rain@1',
        asset_id: 'effect/rain',
        version: 1,
        kind: 'effect',
        display_name: '雨滴特效（不可生产）',
        descriptor_status: 'approved',
        production_eligible: false,
        quarantined: false,
      },
    },
  };
}

function makeMultiShotDirectorBundle(shotCount = 4) {
  const shots = [];
  for (let i = 1; i <= shotCount; i += 1) {
    const id = `S${String(i).padStart(2, '0')}`;
    shots.push({
      id,
      durationSeconds: 3,
      description: `第${i}镜：邮差在院子里执行动作 ${i} ${'细节'.repeat(8)}`,
      action: `动作_${i}`,
      cameraAction: 'fixed',
      ...(i === 1 ? { moveToX: 190 } : {}),
    });
  }
  return buildManualDirectorPlan({
    title: '最后一封信测试方案',
    brief: '测试局部返工',
    script: '邮差伊莱走进庭院送信',
    sceneRef: 'scene/courtyard_day@1',
    shots,
    dialogue: {
      lines: ['我来送信了。'],
      starts: [0.5],
      lineAnchors: ['S01'],
      voice: '温柔讲述',
    },
  });
}

function setupHarness(runtimeDir) {
  mkdirSync(join(runtimeDir, 'video', 'videos'), { recursive: true });
  mkdirSync(join(runtimeDir, 'jobs'), { recursive: true });
  writeFileSync(join(runtimeDir, 'asset-index.json'), JSON.stringify(makeAssetIndex(), null, 2));
  const keyHex = randomBytes(32).toString('hex');
  writeFileSync(join(runtimeDir, 'settings.key'), keyHex);
  const sealer = createSealer(Buffer.from(keyHex, 'hex'));
  const db = openDatabase(runtimeDir);
  const state = createStateModel({ db, runtime: runtimeDir, project: REPO_ROOT });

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

  const seedProjectPlanAndJob = async () => {
    const proj = await projectApi('POST', '/api/projects', { name: 'Phase2 返工项目', brief: '测试' }, { db });
    const projectId = proj.body.id;
    const bundle = makeMultiShotDirectorBundle(4);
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
    const mp4Bytes = Buffer.from(`fake-mp4-content-${jobId}`);
    const mp4Path = join(runtimeDir, 'video', 'videos', `${jobId}.mp4`);
    writeFileSync(mp4Path, mp4Bytes);
    const mp4Sha = createHash('sha256').update(mp4Bytes).digest('hex');
    mkdirSync(join(runtimeDir, 'jobs', jobId), { recursive: true });
    writeFileSync(join(runtimeDir, 'jobs', jobId, 'quality.json'), JSON.stringify({ status: 'pass', checks: [{ name: 'encode', status: 'pass' }] }));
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
      review: { technical_pass: true, semantic: 'blocked' },
    };
    insertVersioned(db, 'jobs', jobId, job);
    return { projectId, planRecord, jobId, mp4Sha };
  };

  return { db, sealer, state, readJob, commitJob, seedProjectPlanAndJob };
}

function seedVerifiedModel(db, sealer, { role = 'director', modelName = 'test-director-llm' } = {}) {
  const providerId = randomUUID();
  const modelId = randomUUID();
  const baseUrl = 'http://127.0.0.1:18080/v1';
  const protocol = 'openai-compatible';
  putRecord(db, 'providers', providerId, {
    id: providerId,
    name: `provider-${role}`,
    protocol,
    baseUrl,
    apiKeySealed: sealer.seal('sk-test-1234'),
    enabled: true,
    archived: false,
  });
  putRecord(db, 'models', modelId, {
    id: modelId,
    providerId,
    modelName,
    providerModelName: modelName,
    displayName: modelName,
    role,
    enabled: true,
    available: true,
    archived: false,
    capabilities: { text: true, structuredOutput: true, jsonPrompt: true, tools: true, toolResult: true },
    probe: {
      ok: true,
      probeSchema: PROBE_SCHEMA,
      fingerprint: probeFingerprint({ baseUrl, protocol, modelName, modelVersion: '' }),
      testedAt: new Date().toISOString(),
      items: [
        { id: 'text', status: 'supported' },
        { id: 'structuredOutput', status: 'supported' },
        { id: 'jsonPrompt', status: 'supported' },
        { id: 'tools', status: 'supported' },
        { id: 'toolResult', status: 'supported' },
      ],
    },
  });
  putRecord(db, 'agent_bindings', role, {
    id: role,
    agentKey: role,
    modelId,
    enabled: true,
    configVersion: 1,
  });
  return { providerId, modelId };
}

test('annotate() 支持 director-plan/1 镜头按 shotId 与时间点批注，并拒绝不存在的镜头', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p2-rework-ann-'));
  let db = null;
  try {
    const h = setupHarness(runtimeDir);
    db = h.db;
    const { state, readJob, commitJob, seedProjectPlanAndJob } = h;
    const { createReviewDesk } = await import('./reviewDesk/index.mjs');
    const deskApi = createReviewDesk({
      db,
      runtime: runtimeDir,
      project: REPO_ROOT,
      state,
      readJob,
      commitJob,
      startJob: async () => ({}),
      projectApi,
    });
    const { jobId } = await seedProjectPlanAndJob();

    const byShot = await deskApi.annotate(jobId, {
      shotId: 'S02',
      text: '第二镜需要切近景',
      category: 'visual',
      severity: 'major',
    });
    assert.equal(byShot.annotation.shotId, 'S02');
    assert.equal(byShot.annotation.frame, 90);
    assert.equal(byShot.annotation.timeSeconds, 3);

    const byTime = await deskApi.annotate(jobId, {
      timeSeconds: 6.5,
      text: '第三镜节奏偏慢',
      category: 'pace',
      severity: 'minor',
    });
    assert.equal(byTime.annotation.shotId, 'S03');
    assert.equal(byTime.annotation.frame, 195);

    await assert.rejects(
      () => deskApi.annotate(jobId, { shotId: 'S99', text: '不存在的镜头' }),
      err => err.code === 'SHOT_NOT_FOUND',
    );
  } finally {
    try { db?.close(); } catch {}
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('nlRework：构造紧凑上下文提示词（只含目标镜头与相邻镜头，排除远端镜头与非可执行资产）', () => {
  const bundle = makeMultiShotDirectorBundle(10);
  const planRecord = {
    planFormat: 'director-plan/1',
    plan: bundle.plan,
    binding: bundle.binding,
    timeline: bundle.timeline,
  };
  const ctx = buildShotReworkContext({
    plan: planRecord,
    shotId: 'S05',
    instruction: 'S05 延长到 120 帧并切特写',
    assetIndex: makeAssetIndex(),
  });

  assert.equal(ctx.targetShot.shotId, 'S05');
  assert.equal(ctx.neighbors.prev.shotId, 'S04');
  assert.equal(ctx.neighbors.next.shotId, 'S06');
  assert.ok(ctx.availableAssets.some(a => a.ref === 'character/mira_elder@1'));
  assert.ok(!ctx.availableAssets.some(a => a.ref === 'effect/rain@1'), '不可执行的 effect 资产不应进入可用列表');
  assert.equal(ctx.constraints.actorFacingSetState, false);

  const messages = buildShotReworkMessages(ctx);
  const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0);
  assert.ok(totalChars < 6000, `提示词应保持紧凑，实际 ${totalChars} 字符`);
  const userContent = messages[1].content;
  assert.ok(!userContent.includes('"S01"'), '远端镜头 S01 不应被塞进局部返工上下文');
  assert.ok(!userContent.includes('"S10"'), '远端镜头 S10 不应被塞进局部返工上下文');
});

test('nlRework：截断/畸形 JSON 触发 1 次紧凑修复重试并成功解析，遵守 maxTokens=1200', async () => {
  const bundle = makeMultiShotDirectorBundle(4);
  const planRecord = {
    planFormat: 'director-plan/1',
    plan: bundle.plan,
    binding: bundle.binding,
    timeline: bundle.timeline,
  };
  const calls = [];
  const chatFn = async ({ messages, maxTokens }) => {
    calls.push({ messages, maxTokens });
    if (calls.length === 1) {
      // 模拟截断 JSON
      return '{"targetShotId":"S02","changes":{"durationFrames":120,"camera":{"action":"close_up"';
    }
    return JSON.stringify({
      targetShotId: 'S02',
      changes: {
        durationFrames: 120,
        camera: { action: 'close_up', position: { x: 160, y: 90 }, zoom: 2 },
      },
      rationale: '将 S02 延长至 120 帧并切换 2x 特写',
    });
  };

  const translated = await translateShotRework({
    plan: planRecord,
    shotId: 'S02',
    instruction: 'S02 延长到 4 秒并切 2 倍特写',
    assetIndex: makeAssetIndex(),
    chatFn,
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].maxTokens, 1200);
  assert.equal(calls[1].maxTokens, 1200);
  assert.equal(translated.retried, true);
  assert.equal(translated.targetShotId, 'S02');
  assert.equal(translated.changes.durationFrames, 120);
  assert.equal(translated.changes.camera.action, 'close_up');
  assert.equal(translated.changes.camera.zoom, 2);

  // 两次都返回非法 JSON 时明确抛 NL_REWORK_PARSE_FAILED
  await assert.rejects(
    () => translateShotRework({
      plan: planRecord,
      shotId: 'S02',
      instruction: '修改 S02',
      chatFn: async () => 'not-json-at-all',
    }),
    err => err.code === 'NL_REWORK_PARSE_FAILED',
  );
});

test('requestRework() + compare()：自然语言驱动 director-plan/1 局部返工、下游帧对齐重排、其他镜头哈希不变、父版本未改', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p2-rework-e2e-'));
  let db = null;
  try {
    const h = setupHarness(runtimeDir);
    db = h.db;
    const { sealer, state, readJob, commitJob, seedProjectPlanAndJob } = h;
    seedVerifiedModel(db, sealer, { role: 'director', modelName: 'director-test-model' });
    const { createReviewDesk } = await import('./reviewDesk/index.mjs');

    let capturedRole = null;
    let capturedMaxTokens = null;
    const deskApi = createReviewDesk({
      db,
      runtime: runtimeDir,
      project: REPO_ROOT,
      state,
      readJob,
      commitJob,
      startJob: async () => ({}),
      projectApi,
      chatFn: async ({ config, maxTokens, role }) => {
        capturedRole = role;
        capturedMaxTokens = maxTokens;
        assert.equal(config.model, 'director-test-model');
        return '```json\n' + JSON.stringify({
          targetShotId: 'S02',
          changes: {
            durationFrames: 120,
            camera: { action: 'close_up', position: { x: 160, y: 88 }, zoom: 2 },
          },
          rationale: '把 S02 拉长 30 帧并切 2x 特写机位',
        }) + '\n```';
      },
    });

    const { planRecord, jobId } = await seedProjectPlanAndJob();
    const parentSnapshot = canonicalSha256({
      plan: planRecord.plan,
      binding: planRecord.binding,
      timeline: planRecord.timeline,
    });
    const beforeHashes = directorShotHashes(planRecord);

    const reworkRes = await deskApi.requestRework(jobId, {
      shotId: 'S02',
      instruction: '第二个镜头太短了，拉长到 4 秒并推近特写',
      mode: 'auto',
      author: 'human.reviewer',
    });

    assert.equal(capturedRole, 'director');
    assert.equal(capturedMaxTokens, 1200);
    assert.equal(reworkRes.reused, false);
    assert.equal(reworkRes.rework.source, 'nl-translator');
    assert.equal(reworkRes.rework.renderScope, 'full-film');
    assert.equal(reworkRes.rework.otherShotsUnchanged, true);
    assert.equal(reworkRes.rework.voiceReuse, 'per-line');
    assert.equal(reworkRes.plan.parentId, planRecord.id);

    // 验证父方案完全未被修改
    const parentFresh = getRecord(db, 'plan_versions', planRecord.id);
    assert.equal(
      canonicalSha256({ plan: parentFresh.plan, binding: parentFresh.binding, timeline: parentFresh.timeline }),
      parentSnapshot,
      '父方案记录必须逐字节不变',
    );

    // 验证下游帧区间重排准确无错位（原 4 镜各 90 帧 = 360 帧；S02 改为 120 帧 -> 总 390 帧）
    const childPlan = reworkRes.plan;
    assert.deepEqual(
      childPlan.timeline.shots.map(s => [s.shotId, s.startFrame, s.endFrame, s.durationFrames]),
      [
        ['S01', 0, 90, 90],
        ['S02', 90, 210, 120],
        ['S03', 210, 300, 90],
        ['S04', 300, 390, 90],
      ],
    );
    assert.equal(childPlan.timeline.totalFrames, 390);

    // 验证 S01/S03/S04 内容哈希与父版本完全一致
    const afterHashes = directorShotHashes(childPlan);
    assert.equal(afterHashes.content.S01, beforeHashes.content.S01);
    assert.notEqual(afterHashes.content.S02, beforeHashes.content.S02);
    assert.equal(afterHashes.content.S03, beforeHashes.content.S03);
    assert.equal(afterHashes.content.S04, beforeHashes.content.S04);

    // 验证重复请求幂等复用（不重复调用 LLM）
    const reused = await deskApi.requestRework(jobId, {
      shotId: 'S02',
      instruction: '第二个镜头太短了，拉长到 4 秒并推近特写',
      mode: 'auto',
    });
    assert.equal(reused.reused, true);
    assert.equal(reused.plan.id, childPlan.id);

    // 验证 GET /api/review/versions/:id/compare 口径
    const compared = await deskApi.compare(childPlan.id);
    assert.equal(compared.targetShotId, 'S02');
    assert.equal(compared.summary.frameDelta, 30);
    assert.equal(compared.summary.otherShotsUnchanged, true);
    assert.equal(compared.summary.parentUntouched, true);
    assert.deepEqual(compared.summary.shifted, ['S03', 'S04']);
    assert.equal(compared.shots.find(s => s.id === 'S01').role, 'unchanged');
    assert.equal(compared.shots.find(s => s.id === 'S02').role, 'target');
    assert.equal(compared.shots.find(s => s.id === 'S03').role, 'shifted');
    assert.equal(compared.shots.find(s => s.id === 'S04').role, 'shifted');
    const s02Diff = compared.shots.find(s => s.id === 'S02').fieldDiffs;
    assert.ok(s02Diff.some(d => d.field === 'durationFrames' && d.before === 90 && d.after === 120));
    assert.ok(s02Diff.some(d => d.field === 'camera'));
  } finally {
    try { db?.close(); } catch {}
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('resolveTranslatorModel：director 未绑定时回退到已就绪的 reviewer 模型', () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p2-rework-model-'));
  let db = null;
  try {
    const h = setupHarness(runtimeDir);
    db = h.db;
    const { sealer } = h;
    seedVerifiedModel(db, sealer, { role: 'reviewer', modelName: 'fallback-reviewer-model' });
    const resolved = resolveTranslatorModel({ db, runtime: runtimeDir, sealer });
    assert.equal(resolved.role, 'reviewer');
    assert.equal(resolved.config.model, 'fallback-reviewer-model');
    assert.equal(resolved.config.maxOutputTokens, 1200);
  } finally {
    try { db?.close(); } catch {}
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('importDirector() 支持导入 director-plan/1 导演任务产物', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p2-rework-import-'));
  const port = await freePort();
  const mockTaskId = 'task-dir-plan-001';
  const childBundle = makeMultiShotDirectorBundle(4);
  childBundle.timeline.shots[1].durationFrames = 120;
  childBundle.timeline.shots[1].endFrame = 210;
  childBundle.timeline.shots[2].startFrame = 210;
  childBundle.timeline.shots[2].endFrame = 300;
  childBundle.timeline.shots[3].startFrame = 300;
  childBundle.timeline.shots[3].endFrame = 390;
  childBundle.timeline.totalFrames = 390;
  childBundle.binding.camera_map.S02[0].duration = 120;
  childBundle.plan.shots[1].durationSeconds = 4;

  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === `/v1/tasks/${mockTaskId}`) {
      res.end(JSON.stringify({ task: { id: mockTaskId, state: 'succeeded', instruction: 'S02 加长到 4 秒' } }));
      return;
    }
    if (req.url === `/v1/tasks/${mockTaskId}/result`) {
      res.end(JSON.stringify({
        result: {
          plan: childBundle.plan,
          binding: childBundle.binding,
          timeline: childBundle.timeline,
          rework: { targetShotId: 'S02', frameShift: 30, otherShotsUnchanged: true },
        },
      }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: 'not found' } }));
  });

  await new Promise(resolveListen => server.listen(port, '127.0.0.1', resolveListen));
  try {
    const { db, planRecord } = await (async () => {
      const h = setupHarness(runtimeDir);
      const seeded = await h.seedProjectPlanAndJob();
      h.db.close();
      return seeded;
    })();
    void db;
    const childCode = `
      import assert from 'node:assert/strict';
      import { openDatabase, getRecord, saveVersioned, appendEvent, transaction } from './db.mjs';
      import { projectApi } from './projects.mjs';
      import { createStateModel } from './state.mjs';
      import { createReviewDesk } from './reviewDesk/index.mjs';
      const runtimeDir = process.env.TEST_RUNTIME_DIR;
      const projectRoot = process.env.TEST_PROJECT_ROOT;
      const planId = process.env.TEST_PLAN_ID;
      const db = openDatabase(runtimeDir);
      const state = createStateModel({ db, runtime: runtimeDir, project: projectRoot });
      const deskApi = createReviewDesk({
        db, runtime: runtimeDir, project: projectRoot, state,
        readJob: (id) => getRecord(db, 'jobs', id),
        commitJob: (job, rev, events = []) => transaction(db, () => {
          const r = saveVersioned(db, 'jobs', job.id, job, rev ?? job.rev ?? 0);
          job.rev = r;
          for (const e of events) appendEvent(db, typeof e === 'function' ? e(r) : e);
          return r;
        }),
        startJob: async () => ({}),
        projectApi,
      });
      const imported = await deskApi.importDirector(planId, { taskId: ${JSON.stringify(mockTaskId)}, shotId: 'S02' });
      assert.equal(imported.plan.planFormat, 'director-plan/1');
      assert.equal(imported.plan.parentId, planId);
      assert.equal(imported.plan.timeline.totalFrames, 390);
      assert.equal(imported.report.otherShotsUnchanged, true);
      db.close();
    `;
    const childResult = await new Promise((resolveChild, rejectChild) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', childCode], {
        cwd: join(REPO_ROOT, 'studio'),
        env: {
          ...process.env,
          DIRECTOR_AGENT_URL: `http://127.0.0.1:${port}`,
          TEST_RUNTIME_DIR: runtimeDir,
          TEST_PROJECT_ROOT: REPO_ROOT,
          TEST_PLAN_ID: planRecord.id,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', d => { stdout += d.toString(); });
      child.stderr.on('data', d => { stderr += d.toString(); });
      child.on('error', rejectChild);
      child.on('close', code => resolveChild({ code, stdout, stderr }));
    });
    assert.equal(childResult.code, 0, `importDirector 子进程失败:\n${childResult.stderr}\n${childResult.stdout}`);
  } finally {
    await new Promise(resolveClose => server.close(resolveClose));
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('planDirectorShotRework：修正下游帧不连续并支持 pacing 字段', () => {
  const bundle = makeMultiShotDirectorBundle(3);
  const record = { plan: bundle.plan, binding: bundle.binding, timeline: bundle.timeline };
  const res = planDirectorShotRework(record, {
    shotId: 'S01',
    changes: {
      durationFrames: 120,
      pacing: { eventId: 'S01-move-actor_1', durationFrames: 45 },
    },
  });
  assert.deepEqual(
    res.timeline.shots.map(s => [s.shotId, s.startFrame, s.endFrame]),
    [
      ['S01', 0, 120],
      ['S02', 120, 210],
      ['S03', 210, 300],
    ],
  );
  assert.equal(res.binding.event_map.S01[0].duration_frames, 45);
  assert.equal(res.report.otherShotsUnchanged, true);
});
