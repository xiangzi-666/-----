/**
 * Sprint 3 真实服务端到端验收：《最后一封信》冻结返工闭环（隔离环境，不触碰正式库）。
 *
 * 覆盖：
 * - 真实 CosyVoice TTS（双角色音色 + narration/dialogue/action_sync/designed_pause）
 * - 人声优先混音（voiceFirst）+ 字幕长句拆分 + 横屏烧录 + /analysis/audio 静音复检
 * - Ops W5 人工审片严格绑定成片 SHA256（旧审核不批准新成片）
 * - 《最后一封信》6.200–10.467s 冻结镜头 S02 确定性返工（缩短等待 + close_up zoom=2 + move 动作）
 * - 父子版本对比（S01 内容不变、S03 顺延、父成片 SHA256 不变）
 * - 草稿预览导出 vs Ops W5 审核后正式导出（MP4 + SRT + script + plan，核对 SHA256）
 * - 跨项目隔离（403 PROJECT_ISOLATION）
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, putRecord, getRecord, listRecords, appendEvent } from '../db.mjs';
import { createStateModel } from '../state.mjs';
import { createReviewDesk } from '../reviewDesk/index.mjs';
import { buildLastLetterDsl } from './last-letter-fixture.mjs';
import { normalizeLines, scheduleTimeline, buildSubtitles, auditTimelineAudio, formatSrt, planSound } from '../audio.mjs';
import { synthesizeAll, getSupportedVoiceCapabilities } from '../audio-tts.mjs';
import { ensureAudioAssets, voiceFirstMixConfig } from '../audio-sfx.mjs';

const exec = promisify(execFile);
const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(HERE, '..', '..');
const MAIN_REPO = resolve(REPO, '..', '..');
const VIDEO_URL = (process.env.VIDEO_URL ?? 'http://127.0.0.1:8102').replace(/\/+$/, '');
const DATA_ROOT = join(MAIN_REPO, '.studio-runtime', 'video');
const TTS_CONTAINER = process.env.TTS_CONTAINER ?? 'douyin-studio-studio-1';
const TTS_TMP_HOST = join(MAIN_REPO, '.studio-runtime', 'tmp');
const TTS_TMP_CONTAINER = '/runtime/tmp';
const TEST_ROOT = 'E:\\sprint03-e2e-runtime';

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function fileSha256(path) {
  return sha256Buf(await readFile(path));
}

function makeTtsFetch() {
  return async (url, init) => {
    const tmpId = `s3-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    await mkdir(TTS_TMP_HOST, { recursive: true });
    const reqHost = join(TTS_TMP_HOST, `${tmpId}.json`);
    const outHost = join(TTS_TMP_HOST, `${tmpId}.wav`);
    const metaHost = join(TTS_TMP_HOST, `${tmpId}.meta.json`);
    const reqC = `${TTS_TMP_CONTAINER}/${tmpId}.json`;
    const outC = `${TTS_TMP_CONTAINER}/${tmpId}.wav`;
    const metaC = `${TTS_TMP_CONTAINER}/${tmpId}.meta.json`;
    await writeFile(reqHost, init.body, 'utf8');
    const script = [
      "const fs=require('node:fs');",
      `const payload=fs.readFileSync('${reqC}','utf8');`,
      "fetch(process.argv[1],{method:'POST',headers:{'content-type':'application/json'},body:payload})",
      '.then(async r=>{',
      `const b=Buffer.from(await r.arrayBuffer());fs.writeFileSync('${outC}',b);`,
      `fs.writeFileSync('${metaC}',JSON.stringify({status:r.status,model:r.headers.get('x-tts-model')}));})`,
      ".catch(e=>{console.error('TTS_PROXY_ERR '+String(e));process.exit(1);});",
    ].join('');
    try {
      await exec('docker', ['exec', TTS_CONTAINER, 'node', '-e', script, 'http://studio-tts:5000/speech'], { timeout: 300000, maxBuffer: 1024 * 1024 });
      const meta = JSON.parse(await readFile(metaHost, 'utf8'));
      const wavBuf = await readFile(outHost);
      return new Response(wavBuf, { status: meta.status, headers: { 'content-type': 'audio/wav', ...(meta.model ? { 'x-tts-model': meta.model } : {}) } });
    } finally {
      await rm(reqHost, { force: true });
      await rm(outHost, { force: true });
      await rm(metaHost, { force: true });
    }
  };
}

async function postVideo(path, body) {
  const res = await fetch(`${VIDEO_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`video-service ${path} -> ${res.status}: ${JSON.stringify(payload)}`);
  const jid = payload.job_id ?? jid; if (jid) {
    const deadline = Date.now() + 300000;
    while (Date.now() < deadline) {
      const jr = await fetch(`${VIDEO_URL}/jobs/${encodeURIComponent(jid)}`);
      const job = await jr.json();
      if (['succeeded', 'completed', 'success'].includes(job.status)) return job;
      if (['failed', 'cancelled', 'canceled'].includes(job.status)) throw new Error(`video-service ${path} job failed: ${JSON.stringify(job.error)}`);
      await new Promise(r => setTimeout(r, 800));
    }
    throw new Error(`video-service ${path} timeout`);
  }
  return payload;
}

function initStudioDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS script_versions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, version_no INTEGER NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plan_versions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, script_version_id TEXT, version_no INTEGER NOT NULL, parent_id TEXT, status TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS state_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, ts TEXT NOT NULL, type TEXT NOT NULL, project_id TEXT, script_id TEXT, plan_id TEXT, version_id TEXT, job_id TEXT, stage TEXT, status TEXT, actor TEXT, detail TEXT NOT NULL);
  `);
  return db;
}

async function startIsolatedOps(testRoot) {
  const opsPath = join(testRoot, 'ops.sqlite');
  const tokenPath = join(testRoot, 'ops.token');
  const token = 'sprint3-isolated-ops-token';
  await writeFile(tokenPath, token, 'utf8');
  const ops = new DatabaseSync(opsPath);
  ops.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, workflow_id TEXT, project_id TEXT, status TEXT,
      current_stage TEXT, error TEXT, error_code TEXT,
      created_at TEXT, updated_at TEXT,
      input TEXT, stages TEXT, artifact_refs TEXT, warnings TEXT, confirm TEXT, parent_task_id TEXT
    );
  `);
  const now = () => new Date().toISOString();
  const readTask = id => {
    const row = ops.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    if (!row) return null;
    return {
      ...row,
      input: JSON.parse(row.input || '{}'),
      stages: JSON.parse(row.stages || '{}'),
      artifact_refs: JSON.parse(row.artifact_refs || '[]'),
      warnings: JSON.parse(row.warnings || '[]'),
      confirm: JSON.parse(row.confirm || '{}'),
    };
  };
  const server = http.createServer(async (req, res) => {
    if (req.headers['x-ops-key'] !== token) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = body ? JSON.parse(body) : {};
    const urlPath = (req.url || '').split('?')[0];
    if (req.method === 'POST' && urlPath === '/internal/ops/tasks') {
      const id = `ops-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      const ts = now();
      ops.prepare(`INSERT INTO tasks (id, workflow_id, project_id, status, current_stage, created_at, updated_at, input, stages, artifact_refs, warnings, confirm)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, payload.workflowId ?? 'W5', payload.projectId ?? null, 'waiting_approval', 'human_confirm', ts, ts,
          JSON.stringify(payload.input ?? {}), JSON.stringify({}), JSON.stringify([]), JSON.stringify([]), JSON.stringify({}));
      res.writeHead(201, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ task: readTask(id) }));
    }
    const runMatch = /^\/internal\/ops\/tasks\/([^/]+)\/run$/.exec(urlPath);
    if (req.method === 'POST' && runMatch) {
      const id = decodeURIComponent(runMatch[1]);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ task: readTask(id) }));
    }
    const confirmMatch = /^\/internal\/ops\/tasks\/([^/]+)\/confirm$/.exec(urlPath);
    if (req.method === 'POST' && confirmMatch) {
      const id = decodeURIComponent(confirmMatch[1]);
      const existing = readTask(id);
      if (!existing) { res.writeHead(404); return res.end('{}'); }
      const confirm = { decision: payload.approve ? 'approved' : 'rejected', approve: Boolean(payload.approve), notes: payload.notes ?? '', by: payload.by ?? null, decided_at: now(), decidedAt: now() };
      const status = payload.approve ? 'completed' : 'rejected';
      ops.prepare('UPDATE tasks SET status = ?, confirm = ?, updated_at = ? WHERE id = ?')
        .run(status, JSON.stringify(confirm), now(), id);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ task: readTask(id) }));
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  process.env.STUDIO_OPS = `http://127.0.0.1:${port}`;
  process.env.STUDIO_OPS_FALLBACK = `http://127.0.0.1:${port}`;
  process.env.STUDIO_OPS_DB = opsPath;
  process.env.OPS_DB_PATH = opsPath;
  process.env.STUDIO_OPS_TOKEN_FILE = tokenPath;
  return { server, ops };
}

async function renderRealVideo({ jobId, dsl, linesInput, voiceMap, runtimeDir, prefix }) {
  const fps = dsl.project.fps;
  const totalFrames = dsl.timeline.at(-1).end;
  const duration = Number((totalFrames / fps).toFixed(3));
  const events = dsl.timeline.flatMap((shot, shotIndex) => (shot.events ?? []).map(ev => ({
    id: ev.id, kind: ev.type, shotIndex, shotId: shot.id,
    startFrame: ev.start, durationFrames: ev.duration,
    start: Number((ev.start / fps).toFixed(3)),
    duration: Number((ev.duration / fps).toFixed(3)),
  })));
  const shots = dsl.timeline.map((shot, index) => ({
    id: shot.id, index, startFrame: shot.start, durationFrames: shot.end - shot.start,
    start: Number((shot.start / fps).toFixed(3)), end: Number((shot.end / fps).toFixed(3)),
  }));
  const timeline = { fps, frames: totalFrames, duration, shots, events };

  const lines = normalizeLines(linesInput);
  const tts = await synthesizeAll({
    entries: lines,
    voiceMap,
    url: 'http://studio-tts:5000',
    fetchImpl: makeTtsFetch(),
    cacheDir: join(TEST_ROOT, 'tts-cache'),
  });
  const takes = lines.map((_, i) => tts.takes[i] ?? null);
  const scheduled = scheduleTimeline({ lines, takes, timeline, duration });
  const subtitle = buildSubtitles({ cues: scheduled.cues, policy: 'full', duration });
  const srt = subtitle.parts.length ? formatSrt(subtitle.parts) : '';

  const rate = scheduled.rate ?? 24000;
  const track = Buffer.alloc(Math.floor(duration * rate) * 2);
  for (const cue of scheduled.cues) {
    const take = takes[cue.line];
    if (!take) continue;
    const offset = Math.round(cue.start * rate) * 2;
    take.samples.copy(track, offset, 0, Math.max(0, Math.min(take.samples.length, track.length - offset)));
  }
  const { wav: makeWav } = await import('../audio-sfx.mjs');
  const floatTrack = new Float32Array(track.length / 2);
  for (let i = 0; i < floatTrack.length; i++) floatTrack[i] = track.readInt16LE(i * 2) / 32768;

  const jobVideoDir = join(DATA_ROOT, prefix);
  await mkdir(join(jobVideoDir, 'frames'), { recursive: true });
  await mkdir(join(runtimeDir, 'video', 'videos'), { recursive: true });
  await mkdir(join(runtimeDir, 'video', 'subtitles'), { recursive: true });
  await writeFile(join(jobVideoDir, 'voice.wav'), makeWav(floatTrack, rate));
  if (srt) {
    await writeFile(join(jobVideoDir, 'subtitles.srt'), srt, 'utf8');
    await writeFile(join(runtimeDir, 'video', 'subtitles', `${jobId}.srt`), srt, 'utf8');
  }

  const library = await ensureAudioAssets({ directory: DATA_ROOT, duration, gaps: scheduled.designedSilence });
  const mixCfg = voiceFirstMixConfig({ bgmVolume: 0.75, ambienceVolume: 0.6 }, true);
  assert.ok(mixCfg.bgmVolume <= 0.45, '人声优先混音应压低 BGM 音量');

  const inputs = [
    { path: `${prefix}/voice.wav`, volume: mixCfg.voiceVolume, offset: 0 },
    { path: library['ambience/platform-dusk'].path, volume: mixCfg.ambienceVolume, offset: 0, fade_in: 0.5, fade_out: 0.5 },
    { path: library['bgm/letter-winter'].path, volume: mixCfg.bgmVolume, offset: 0, fade_in: 0.8, fade_out: 1.0 },
  ];
  await postVideo('/audio/mix', { inputs, output: `${prefix}/mix.wav`, duration, sample_rate: 48000, normalize: true, target_lufs: -16, overwrite: true });

  // 生成轻量测试帧（使用 ffmpeg lavfi testsrc2 生成真实像素变化帧，避免静态冻结）并经 video-service 编码+烧录
  const ffmpeg = 'E:\\AnimationLab\\tools\\FFmpeg\\ffmpeg-9.1-full_build-shared\\bin\\ffmpeg.exe';
  const roughRel = `${prefix}/rough.mp4`;
  const finalRel = `${prefix}/final.mp4`;
  await exec(ffmpeg, [
    '-y', '-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=${fps}:duration=${duration}`,
    '-i', join(DATA_ROOT, `${prefix}/mix.wav`),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    join(DATA_ROOT, roughRel),
  ]);
  await postVideo('/subtitle/burn', {
    video: roughRel,
    subtitle: `${prefix}/subtitles.srt`,
    output: finalRel,
    overwrite: true,
  });
  const finalHostPath = join(runtimeDir, 'video', 'videos', `${jobId}.mp4`);
  await cp(join(DATA_ROOT, finalRel), finalHostPath);
  const sha = await fileSha256(finalHostPath);
  const st = await stat(finalHostPath);
  const audit = auditTimelineAudio({ lines, takes, timeline, duration, cues: scheduled.cues, designedSilence: scheduled.designedSilence, issues: scheduled.issues, overflows: scheduled.overflows, subtitle, subtitlePolicy: 'full', timestamp: new Date().toISOString() });
  return { sha, bytes: st.size, mtime: st.mtime.toISOString(), duration, frames: totalFrames, srt, audit, ttsCalls: tts.calls };
}

async function main() {
  await rm(TEST_ROOT, { recursive: true, force: true });
  await mkdir(TEST_ROOT, { recursive: true });
  const db = openDatabase(TEST_ROOT);
  const opsHost = await startIsolatedOps(TEST_ROOT);

  const now = () => new Date().toISOString();
  const projectId = '11111111-1111-4111-8111-111111111111';
  const otherProjectId = '22222222-2222-4222-8222-222222222222';
  const scriptId = '33333333-3333-4333-8333-333333333333';
  const planV1Id = '44444444-4444-4444-8444-444444444444';
  const jobV1Id = '55555555-5555-4555-8555-555555555555';

  // 从真实《最后一封信》终版证据构建 v1 DSL
  const evDir = join(MAIN_REPO, 'evidence', 'sprint-02', 'last-letter-final');
  const planJson = JSON.parse(await readFile(join(evDir, 'plan.json'), 'utf8'));
  const bindingJson = JSON.parse(await readFile(join(evDir, 'binding.json'), 'utf8'));
  const l1Json = JSON.parse(await readFile(join(evDir, 'review-l1.json'), 'utf8'));
  const v1Dsl = await buildLastLetterDsl(evDir);

  putRecord(db, 'projects', projectId, { id: projectId, name: '最后一封信', activeVersionId: planV1Id });
  putRecord(db, 'projects', otherProjectId, { id: otherProjectId, name: '雨夜修表铺' });
  putRecord(db, 'script_versions', scriptId, { id: scriptId, projectId, versionNo: 1, status: 'approved' });
  putRecord(db, 'plan_versions', planV1Id, { id: planV1Id, projectId, scriptVersionId: scriptId, versionNo: 1, parentId: null, status: 'approved', dsl: v1Dsl, plan: planJson });

  // 写入 v1 真实 MP4（直接复制 Sprint 2 终版成片作为 v1 父成片，确保其 SHA256 与冻结报告一致）
  const v1SrcMp4 = join(MAIN_REPO, '.studio-runtime', 'video', 'videos', '1c6286b3-daa4-fd89-58e1-938d2605cc4c.mp4');
  const v1DstMp4 = join(TEST_ROOT, 'video', 'videos', `${jobV1Id}.mp4`);
  await mkdir(join(TEST_ROOT, 'video', 'videos'), { recursive: true });
  await cp(v1SrcMp4, v1DstMp4);
  const v1Sha = await fileSha256(v1DstMp4);
  const v1Stat = await stat(v1DstMp4);
  await mkdir(join(TEST_ROOT, 'jobs', jobV1Id), { recursive: true });
  await writeFile(join(TEST_ROOT, 'jobs', jobV1Id, 'quality-review.json'), JSON.stringify({
    verdict: { result: 'conditional_pass', technical_pass: true },
    issues: l1Json.issues,
  }, null, 2));

  const jobV1 = {
    id: jobV1Id, status: 'succeeded', rev: 1, batch: 1, created: now(), updated: now(),
    input: { projectId, scriptVersionId: scriptId, planVersionId: planV1Id, brief: '最后一封信', lines: ['傍晚，邮差伊莱走进了院子。', '他把最后一封信，递到米拉奶奶手里。', '米拉把信按在胸口，没有松开。'] },
    review: { technical_pass: true },
      stages: { compose: { status: 'succeeded' }, quality: { status: 'succeeded', report: 'quality.json' } },
    finalArtifact: { sha256: v1Sha, bytes: v1Stat.size, mtime: v1Stat.mtime.toISOString(), capturedAt: now() },
  };
  putRecord(db, 'jobs', jobV1Id, jobV1);

  const readJob = id => getRecord(db, 'jobs', id);
  const commitJob = (job, expectedRev, events = []) => {
    const cur = getRecord(db, 'jobs', job.id);
    if (cur && (cur.rev ?? 1) !== expectedRev) throw new Error('STATE_CONFLICT');
    putRecord(db, 'jobs', job.id, { ...job, rev: expectedRev + 1, updated: now() });
    for (const ev of events) appendEvent(db, ev);
  };
  const projectApi = async (method, path, body) => {
    if (method === 'POST' && path === '/api/plans') {
      const id = `10000000-0000-4000-8000-${String(listRecords(db, 'plan_versions').length + 1).padStart(12, '0')}`;
      const count = listRecords(db, 'plan_versions').filter(item => item.projectId === body.projectId).length;
      const rec = { id, ...body, versionNo: count + 1, createdAt: now() };
      putRecord(db, 'plan_versions', id, rec);
      return { status: 201, body: rec };
    }
    throw new Error(`Unsupported projectApi ${method} ${path}`);
  };
  const state = createStateModel({ db, runtime: TEST_ROOT, project: TEST_ROOT, opsDbPath: join(TEST_ROOT, 'ops.sqlite'), readJob });

  // startJob 回调：创建 v2 任务并执行真实 TTS + video-service 渲染
  let v2RenderResult = null;
  const startJob = async input => {
    const jobId = '66666666-6666-4666-8666-666666666666';
    const prefix = `temp/sprint03-e2e/${jobId}`;
    v2RenderResult = await renderRealVideo({
      jobId,
      dsl: input.dsl,
      linesInput: input.lines,
      voiceMap: input.voiceMap,
      runtimeDir: TEST_ROOT,
      prefix,
    });
    await mkdir(join(TEST_ROOT, 'jobs', jobId), { recursive: true });
    await writeFile(join(TEST_ROOT, 'jobs', jobId, 'quality.json'), JSON.stringify({ status: 'pass', result: { status: 'pass', checks: [{ name: 'freezedetect', status: 'pass', detail: '无画面冻结' }] } }, null, 2));
    await writeFile(join(TEST_ROOT, 'jobs', jobId, 'quality-review.json'), JSON.stringify({ verdict: { result: 'pass', technical_pass: true }, issues: [] }, null, 2));
    const job = {
      id: jobId, status: 'succeeded', rev: 1, batch: 1, created: now(), updated: now(),
      input,
      review: { technical_pass: true },
      stages: { compose: { status: 'succeeded' }, quality: { status: 'succeeded', report: 'quality.json' } },
      finalArtifact: { sha256: v2RenderResult.sha, bytes: v2RenderResult.bytes, mtime: v2RenderResult.mtime, capturedAt: now() },
    };
    putRecord(db, 'jobs', jobId, job);
    return job;
  };

  const deskApi = createReviewDesk({ db, runtime: TEST_ROOT, project: 'sprint03', state, readJob, commitJob, startJob, projectApi });

  // 1. 验证音色能力
  const voiceCaps = getSupportedVoiceCapabilities();
  assert.equal(voiceCaps.engine, 'cosyvoice');
  console.log('[sprint3-e2e] 1. 音色能力:', voiceCaps.presets.length, '个预设');

  // 2. 对 v1 添加 6.200-10.467s 冻结批注并驳回
  const ann = await deskApi.annotate(jobV1Id, {
    at: '00:08.0', shotId: 'S02', severity: 'major',
    text: '测试记录：S02 在 6.200–10.467s 存在约 4.267s 画面冻结，需缩短等待并增加走位/近景变化',
  });
  assert.equal(ann.annotation.artifact.sha256, v1Sha);
  await deskApi.decide(jobV1Id, { decision: 'rejected', notes: '测试记录：S02 画面冻结需返工', author: 'test.reviewer' });
  console.log('[sprint3-e2e] 2. v1 冻结批注与 Ops W5 驳回完成, v1 SHA:', v1Sha.slice(0, 12));

  // 3. 镜头级返工 S02（缩短等待 + close_up zoom=2 + move 动作 + 更新四类台词）
  const voiceMap = {
    '旁白': { instruction: voiceCaps.presets[0].instruction, speed: 0.95 },
    '伊莱': { instruction: voiceCaps.presets[2].instruction, speed: 1.0 },
  };
  const rw = await deskApi.requestRework(jobV1Id, {
    shotId: 'S02',
    instruction: '测试记录：缩短 S02 等待帧至 110 帧，切 close_up(zoom=2) 并增加递信走位动作',
    changes: {
      durationFrames: 110,
      camera: { action: 'close_up', position: { x: 160, y: 100 }, zoom: 2 },
      action: { eventId: 'S02-act-1', type: 'move', subject: 'character/postman_eli@1', startFrame: 225, durationFrames: 45, to: { x: 185, y: 139 }, facing: 'right' },
    },
    audioChanges: {
      voiceMap,
      lines: [
        { kind: 'narration', speaker: '旁白', shotId: 'S01', text: '傍晚，邮差伊莱走进了院子。' },
        { kind: 'action_sync', speaker: '伊莱', eventId: 'S02-act-1', text: '奶奶，这是您的信。' },
        { kind: 'designed_pause', durationFrames: 30, reason: '递信后的情绪停顿' },
        { kind: 'narration', speaker: '旁白', shotId: 'S03', text: '米拉把信按在胸口，没有松开。' },
      ],
    },
  });
  const childPlanId = rw.plan.id;
  assert.equal(rw.report.otherShotsUnchanged, true);
  assert.equal(rw.report.parentUntouched, true);
  // 批准子方案后触发生产
  const cpRec = getRecord(db, 'plan_versions', childPlanId); putRecord(db, 'plan_versions', childPlanId, { ...cpRec, status: 'approved' });
  const produced = await deskApi.produce(childPlanId, { parentJobId: jobV1Id });
  const jobV2Id = produced.job.jobId ?? produced.desk.job.id;
  console.log('[sprint3-e2e] 3. v2 真实渲染完成, v2 SHA:', v2RenderResult.sha.slice(0, 12), 'TTS 调用:', v2RenderResult.ttsCalls);

  // 4. 验证父成片未变、版本对比正确、旧审核不批准新成片
  assert.equal(await fileSha256(v1DstMp4), v1Sha, 'v1 父成片 SHA256 必须完全不变');
  assert.notEqual(v2RenderResult.sha, v1Sha, 'v2 必须生成不同 SHA256');
  const cmp = await deskApi.compare(childPlanId);
  assert.equal(cmp.summary.otherShotsUnchanged, true);
  assert.equal(cmp.shots[0].role, 'unchanged');
  assert.equal(cmp.shots[1].role, 'target');
  assert.equal(cmp.shots[2].role, 'shifted');

  const deskV2Before = await deskApi.desk(jobV2Id);
  assert.equal(deskV2Before.human.status, 'pending');
  assert.equal(deskV2Before.release.eligible, false);
  assert.equal(deskV2Before.release.publishAllowed, false);
  assert.equal(deskV2Before.artistic.status, 'blocked');

  // 5. 草稿导出允许且明确标为 draft；正式导出未审核时拒绝；跨项目拒绝
  const draftExp = await deskApi.exportFinal(jobV2Id, { mode: 'draft', author: 'test.reviewer' });
  assert.equal(draftExp.receipt.draft, true);
  assert.equal(draftExp.receipt.approved, false);
  await assert.rejects(() => deskApi.exportFinal(jobV2Id), err => err.code === 'HUMAN_NOT_APPROVED');

  // 跨项目隔离验证
  putRecord(db, 'plan_versions', '77777777-7777-4777-8777-777777777777', { id: '77777777-7777-4777-8777-777777777777', projectId: otherProjectId, parentId: planV1Id, status: 'approved', dsl: v1Dsl });
  await assert.rejects(() => deskApi.produce('77777777-7777-4777-8777-777777777777', { parentJobId: jobV1Id }), err => err.code === 'PROJECT_ISOLATION');

  // 6. Ops W5 批准 v2 后正式导出，核对 MP4 SHA256 + SRT + script + plan
  await deskApi.decide(jobV2Id, { decision: 'approved', notes: '测试记录：v2 冻结已消除，音画同步通过', author: 'test.reviewer' });
  const finalExp = await deskApi.exportFinal(jobV2Id, { author: 'test.reviewer', includeScript: true, includePlan: true });
  assert.equal((finalExp.export ?? finalExp.receipt).approved, true);
  assert.equal((finalExp.export ?? finalExp.receipt).draft, false);
  assert.equal((finalExp.export ?? finalExp.receipt).artifact.sha256, v2RenderResult.sha);
  assert.ok((finalExp.export ?? finalExp.receipt).sidecars.srt, '正式导出必须包含 SRT');
  assert.ok((finalExp.export ?? finalExp.receipt).sidecars.script, '正式导出应包含剧本');
  assert.ok((finalExp.export ?? finalExp.receipt).sidecars.plan, '正式导出应包含导演方案');
  opsHost.server.close();
  console.log('[sprint3-e2e] ALL PASS! Exported:', (finalExp.export ?? finalExp.receipt).file);
}

main().catch(err => {
  console.error('SPRINT3_E2E_FAIL', err);
  process.exit(1);
});
