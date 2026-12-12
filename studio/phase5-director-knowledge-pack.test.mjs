import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createSealer, fail, listRecords, openDatabase, putRecord } from './db.mjs';
import { PROBE_SCHEMA, probeFingerprint } from './modelCapability.mjs';
import { projectApi } from './projects.mjs';
import { orchestrateStoryPlan } from './storyOrchestrator.mjs';
import { assetCatalog, sha256 } from './resourceMeta.mjs';
import { injectKnowledgeIntoBrief } from './shared/utils.mjs';
import { activateRule, createManualReference, saveCase, saveRule } from './knowledge.mjs';
import {
  extractSafeReuse,
  extractZipEntries,
  importGeminiPack,
  inferArchiveCategory,
  inferPackGenre,
  normalizeFingerprintDimensions,
  parsePackFiles,
  reparseKnowledgeReference,
  batchReparseKnowledgeReferences,
} from './knowledgePack.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PACKS_DIR = join(REPO_ROOT, '拆解素材');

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

function makeDescriptor(ref, kind, extra = {}) {
  const assetId = ref.split('@')[0];
  return {
    schema: 'asset-descriptor/1',
    asset_id: assetId,
    version: 1,
    kind,
    status: 'approved',
    display_name: extra.display_name ?? assetId,
    tags: extra.tags ?? [kind],
    provenance: { source: 'phase5-director-kp-test', created_at: '2026-12-12T00:00:00Z' },
    canvas: { width: 32, height: 32, pixels_per_unit: 1, scale: 1 },
    origin: { anchor: 'foot_anchor', local: [16, 31] },
    bounds: { left: -8, top: -30, right: 8, bottom: 0 },
    facing: { default: 'right', supported: ['left', 'right'], mirror: true },
    actions: kind === 'character'
      ? [
          { id: 'idle', display_name: '待机', frames: 16, fps: 30, loop: true },
          { id: 'walk', display_name: '行走', frames: 24, fps: 30, loop: true },
        ]
      : [],
    ...(kind === 'scene'
      ? { scene: { ground_y: 139, walk_bounds: { left: 16, right: 304 }, obstacles: [] } }
      : {}),
    ...extra,
  };
}

function seedRuntime(dir) {
  const descDir = join(dir, 'descriptors');
  mkdirSync(descDir, { recursive: true });
  const assets = {};
  for (const spec of [
    { ref: 'scene/courtyard_day@1', kind: 'scene', display_name: '白天院落', tags: ['院落', '白天', '室外'] },
    { ref: 'character/postman_eli@1', kind: 'character', display_name: '邮差伊莱', tags: ['邮差', '送信'] },
  ]) {
    const desc = makeDescriptor(spec.ref, spec.kind, { display_name: spec.display_name, tags: spec.tags });
    const descPath = join(descDir, `${spec.ref.replace(/[@/]/g, '_')}.json`);
    const descText = JSON.stringify(desc, null, 2);
    writeFileSync(descPath, descText);
    assets[spec.ref] = {
      ref: spec.ref,
      asset_id: spec.ref.split('@')[0],
      version: 1,
      kind: spec.kind,
      display_name: spec.display_name,
      content_hash: sha256(Buffer.from(spec.ref)),
      descriptor_path: descPath,
      descriptor_sha256: sha256(Buffer.from(descText)),
      descriptor_status: 'approved',
      descriptor_missing: false,
      production_eligible: true,
      quarantined: false,
    };
  }
  writeFileSync(join(dir, 'asset-index.json'), JSON.stringify({ schema: 'asset-index/1', assets }, null, 2));
}

async function startDirectorStub() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const body = text ? JSON.parse(text) : {};
      calls.push({ method: req.method, url: req.url, body });
      if (req.method === 'POST' && req.url === '/v1/plans') {
        const directorInput = body.input ?? {};
        const sceneRef = directorInput?.locations?.[0]?.sceneRef ?? 'scene/courtyard_day@1';
        const primaryChar = directorInput?.cast?.[0] ?? { role: '邮差', assetRef: 'character/postman_eli@1' };
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          runId: 'run-p5-stub',
          status: 'pass',
          findings: [],
          provenance: { modelProducedArt: false },
          modelCalls: [],
          plan: {
            title: directorInput.title || '导演知识注入测试',
            logline: directorInput.brief || '测试',
            shots: [{ id: 'S01', sceneId: 'SC1', durationSeconds: 4, description: '角色入场', action: '站立' }],
          },
          binding: {
            schema: 'plan-binding/1',
            scene_map: { SC1: { scene_ref: sceneRef } },
            character_map: {
              [primaryChar.role ?? '邮差']: {
                instance_id: 'actor1',
                asset_ref: primaryChar.assetRef ?? 'character/postman_eli@1',
                position: { x: 160, y: 139 },
                facing: 'right',
                action: 'idle',
              },
            },
            prop_map: {},
            event_map: { S01: [] },
            camera_map: { S01: [{ id: 'cam-S01', start: 0, duration: 120, action: 'fixed', position: { x: 160, y: 90 } }] },
            transition_map: { S01: 'cut' },
          },
          timeline: {
            schema: 'director-timeline/1',
            fps: 30,
            totalFrames: 120,
            shots: [{ shotId: 'S01', startFrame: 0, endFrame: 120, durationFrames: 120, events: [] }],
          },
        }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, calls, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

// ─── R1: injectKnowledgeIntoBrief 单元测试 ───────────────────────────────────

test('R1 单元测试：injectKnowledgeIntoBrief 覆盖空/非空 brief、近 10000 预算保护与防重复拼接', () => {
  const snippet = '1. [规则] 推门前保留 0.8s 停顿并切近景特写。\n2. [规则] 声音先入画 6 帧再切镜头。';

  // 空注入原样返回
  assert.equal(injectKnowledgeIntoBrief('原始简述', ''), '原始简述');
  assert.equal(injectKnowledgeIntoBrief('原始简述', '   \n  '), '原始简述');

  // 空 brief 无前导换行
  const fromEmpty = injectKnowledgeIntoBrief('', snippet);
  assert.equal(fromEmpty.startsWith('【导演知识注入】\n'), true, '空 brief 不应带前导换行');
  assert.equal(fromEmpty.includes(snippet), true);

  // 非空 brief 使用 \n\n 分隔拼接
  const fromBrief = injectKnowledgeIntoBrief('邮差送急件到院落', snippet);
  assert.equal(fromBrief, `邮差送急件到院落\n\n【导演知识注入】\n${snippet}`);

  // 防重复拼接（命中 marker 或前 80 字片段）
  assert.equal(injectKnowledgeIntoBrief(fromBrief, snippet), fromBrief);
  const longRule = '这是一条用于验证前八十字去重探测的导演规则正文，角色进入院落前需要先建立空间锚点，再给手持信件的特写镜头，最后才允许推门进入室内展开对白与反应镜头。';
  const withoutMarkerButContainsPrefix = `前置故事：${longRule}`;
  assert.equal(injectKnowledgeIntoBrief(withoutMarkerButContainsPrefix, longRule), withoutMarkerButContainsPrefix);

  // 近 10000 预算保护：剩余空间 < 40 字符时跳过拼接，绝不溢出或输出空 marker
  const nearLimitBrief = 'A'.repeat(9970);
  const skipped = injectKnowledgeIntoBrief(nearLimitBrief, snippet);
  assert.equal(skipped, nearLimitBrief);
  assert.equal(skipped.includes('【导演知识注入】'), false);
  assert.ok(skipped.length <= 10000);

  // 预算足以容纳部分内容时优雅截断且严格 <= 10000
  const mediumBrief = 'B'.repeat(9000);
  const hugeInjection = Array.from({ length: 40 }, (_, i) => `规则${i + 1}：保持镜头节奏与空间连续性。`).join('\n');
  const clipped = injectKnowledgeIntoBrief(mediumBrief, hugeInjection);
  assert.equal(clipped.includes('【导演知识注入】'), true);
  assert.ok(clipped.length <= 10000, `总长度 ${clipped.length} 不得超过 10000`);
});

// ─── R1: HTTP /api/plans/story 与 /api/plans/generate 知识注入与防重 ─────────

test('R1 HTTP 契约：/api/plans/story 与 /api/plans/generate 注入规则到 brief、保留 knowledgeHints 且重调不重复', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p5-r1-http-'));
  seedRuntime(runtimeDir);
  const directorStub = await startDirectorStub();
  const studioPort = await freePort();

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
      DIRECTOR_AGENT_URL: directorStub.baseUrl,
      DIRECTOR_API_TOKEN: 'phase5-r1-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await stopChild(child);
    directorStub.server.close();
    directorStub.server.closeAllConnections?.();
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => (await fetch(`${base}/api/state/meta`).catch(() => null))?.ok === true, {
    label: 'Studio server 启动 (R1)',
  });

  const ruleContent = '邮差推门前保留 0.8 秒停顿并给手部信封特写，以建立悬疑期待感。';
  const createdRule = await api(base, 'POST', '/api/knowledge/rules', {
    title: '邮差悬念停顿规则',
    stage: 'director',
    genre: '通用',
    content: ruleContent,
    tags: ['邮差', '院落', '停顿'],
  });
  assert.equal(createdRule.status, 201, createdRule.text);
  const activated = await api(base, 'POST', `/api/knowledge/rules/${createdRule.body.id}/activate`, {});
  assert.equal(activated.status, 200);

  // 1. POST /api/plans/story
  const storyRes = await api(base, 'POST', '/api/plans/story', {
    title: 'R1 导演注入故事',
    brief: '邮差伊莱深夜来到院落送信',
    script: '邮差伊莱走进院落，在木门前停顿后敲门。',
    planningMode: 'deterministic',
    autoPreview: false,
  });
  assert.equal(storyRes.status, 201, storyRes.text);
  const storyInput = storyRes.body.plan.directorInput;
  assert.ok(storyInput.knowledgeHints?.includes('邮差悬念停顿规则'), '应保留 directorInput.knowledgeHints');
  assert.ok(storyInput.brief.includes('【导演知识注入】'), 'directorInput.brief 必须包含注入标记');
  assert.ok(storyInput.brief.includes(ruleContent), 'directorInput.brief 必须包含规则正文');

  const stubInputAfterStory = directorStub.calls.at(-1)?.body?.input;
  assert.ok(stubInputAfterStory.brief.includes('【导演知识注入】'));
  assert.ok(stubInputAfterStory.knowledgeHints.includes('邮差悬念停顿规则'));

  // 2. POST /api/plans/generate
  const genRes = await api(base, 'POST', '/api/plans/generate', {
    projectId: storyRes.body.project.id,
    planningMode: 'deterministic',
    autoPreview: false,
    directorInput: {
      schema: 'director-input/1',
      title: 'R1 生成注入测试',
      brief: '邮差在院落送达关键信件',
      script: '邮差走进院落敲门。',
      cast: [{ id: 'eli', role: '邮差', kind: 'character', assetRef: 'character/postman_eli@1', requiresActions: ['idle'] }],
      locations: [{ key: 'SC1', name: '院落', sceneRef: 'scene/courtyard_day@1' }],
    },
  });
  assert.equal(genRes.status, 201, genRes.text);
  assert.ok(genRes.body.directorInput.knowledgeHints.includes('邮差悬念停顿规则'));
  assert.ok(genRes.body.directorInput.brief.includes('【导演知识注入】'));
  assert.ok(genRes.body.directorInput.brief.includes(ruleContent));

  // 3. Re-calling /api/plans/generate with already-injected directorInput MUST NOT duplicate marker
  const genRepeatRes = await api(base, 'POST', '/api/plans/generate', {
    projectId: storyRes.body.project.id,
    planningMode: 'deterministic',
    autoPreview: false,
    directorInput: genRes.body.directorInput,
  });
  assert.equal(genRepeatRes.status, 201, genRepeatRes.text);
  const markerMatches = genRepeatRes.body.directorInput.brief.match(/【导演知识注入】/g) ?? [];
  assert.equal(markerMatches.length, 1, '重复传入已注入的 directorInput 时不得重复拼接标记');
});

// ─── R2: 拆解包解析器脏数据变体 + 9 个真实 ZIP 回归 ──────────────────────────

test('R2 单元测试：packParser 覆盖对象标识、通用头跳过、编号/别名 fpDims、正向分类、无硬编码 genre 与 safeReuse', () => {
  // 1. 对象 video_identifier / source_video / analysis_source + 通用头/通用 task_name + 编号/别名 fpDims
  const filesVariant = [
    {
      filename: '20_manifest.json',
      text: JSON.stringify({
        task_name: '精品动画作品逆向研究与全生产链知识提取任务',
        video_identifier: {
          uploaded_name: 'video_1.mp4',
          on_screen_title: '理性财富课 Ep03',
          fps: 24,
          duration_seconds: 120.5,
          frame_count: 2892,
          resolution: '1920×1080',
        },
        source_video: {
          identified_series: '理财通识',
          episode: 'EP03',
        },
      }),
    },
    {
      filename: '01_video_profile.md',
      text: [
        '# 01 作品整体画像与研究价值（Video Profile）',
        '',
        '| 字段 | 值 |',
        '| --- | --- |',
        '| 内容类型 | 知识科普与理财认知纠偏 |',
        '| 实测规格 | 1920x1080 · 24fps |',
      ].join('\n'),
    },
    {
      filename: '15_creative_fingerprint.json',
      text: JSON.stringify({
        creative_fingerprint_14_dimensions: {
          '1_topic_angle': '年轻人防消费陷阱与复利科普',
          '2_opening_hook': '开场 1 秒抛出反常识储蓄账单对比',
          '3_narrative_structure': '痛点提问 -> 拆解原理 -> 实操清单',
          '5_core_emotion': '清醒通透、避免焦虑',
          '7_art_style': '扁平矢量信息卡，非喜剧夸张表情',
          '12_camera_language': '节奏明快的缩放推镜与信息卡片横移',
          '14_audio_strategy': '清晰人声讲解配合轻量提示音',
        },
        anti_homogenization_governance: {
          overuse_templatization_warnings: [
            '避免强行喜剧搞笑化、切勿滥用低俗吐槽音效',
          ],
          safe_for_long_term_brand_dna: [
            '保留高对比数据卡片排版',
            '保留 3 段式认知纠偏结构',
          ],
        },
      }),
    },
    {
      filename: '18_knowledge_candidates.json',
      text: JSON.stringify({
        knowledge_candidates: [
          {
            knowledge_id: 'KN_001',
            name: '反常识账单开场',
            category: '科普信息卡',
            target_module: '导演系统',
            principle: '开场用具体账单数字锚定观众注意力',
          },
        ],
      }),
    },
  ];

  const parsed = parsePackFiles(filesVariant, { sourceFilename: 'variant_test.zip' });
  assert.equal(parsed.title.includes('[object Object]'), false, 'title 不得包含 [object Object]');
  assert.equal(String(parsed.videoAlias ?? '').includes('[object Object]'), false, 'videoAlias 不得包含 [object Object]');
  assert.equal(parsed.title.includes('作品整体画像与研究价值'), false, '不应抓取通用 01_video_profile.md 文档头');
  assert.equal(parsed.videoAlias?.includes('精品动画作品逆向研究'), false, '不应抓取通用 task_name');
  assert.equal(parsed.archiveCategory, 'knowledge_explainer', '反例中的「避免强行喜剧搞笑」不应误判为 comedy_sketch');
  assert.equal(parsed.genre, '科普知识动画');
  assert.notEqual(parsed.genre, '像素喜剧短片');
  assert.ok(parsed.observations.length >= 4, '编号 fpDims 归一后 observations 不应为空');
  assert.ok(parsed.safeReuse.length >= 2, '应从 anti_homogenization_governance 提取 safeReuse');
  assert.equal(parsed.measuredSpecs?.durationSec, 120.5);
  assert.equal(parsed.measuredSpecs?.totalFrames, 2892);
  assert.equal(parsed.measuredSpecs?.resolution, '1920x1080');

  // 2. 别名字段测试：normalizeFingerprintDimensions + extractSafeReuse + inferArchiveCategory + inferPackGenre
  const aliasDims = normalizeFingerprintDimensions({
    creative_fingerprint: {
      opening_hook: '首帧特写倒影',
      cinematography_signature: '推轨长镜头',
      audio_signature: '雨夜环境音主导',
      ending_pattern: '留白远景收尾',
      topic_angle: '都市情侣雨夜重逢情感短片',
    },
  });
  assert.equal(aliasDims.first_frame_hook, '首帧特写倒影');
  assert.equal(aliasDims.camera_language, '推轨长镜头');
  assert.equal(aliasDims.audio_strategy, '雨夜环境音主导');
  assert.equal(aliasDims.ending_style, '留白远景收尾');

  const reuseFromString = extractSafeReuse({
    reusability_governance_matrix: {
      brand_consistency_definition: '固定 16:9 像素景别比例尺与低饱和夜色锚点',
      safe_to_reuse: ['镜头节奏分段框架', '统一色板约束'],
    },
  });
  assert.equal(reuseFromString.length, 3);

  assert.equal(
    inferArchiveCategory({
      observedTitle: '冬夜告别',
      fpDims: { topic_angle: '都市失恋情感短片', art_style: '非喜剧、切勿搞笑处理的抒情画面' },
    }),
    'story_drama',
  );

  assert.equal(inferPackGenre({ requestedGenre: '自定义悬疑', archiveCategory: 'comedy_sketch' }), '自定义悬疑');
  assert.equal(inferPackGenre({ archiveCategory: 'pixel_craft' }), '像素艺术短片');
  assert.equal(inferPackGenre({ archiveCategory: 'story_drama', observedTitle: '夜雨 MV 歌词版' }), '抒情音乐动画');
});

test('R2 真实包全量回归：拆解素材/*.zip 9 个包全部无 [object Object]、无通用头、无硬编码像素喜剧短片、safeReuse 与 observations 有效', () => {
  const zipNames = readdirSync(PACKS_DIR).filter(n => n.endsWith('.zip')).sort();
  assert.equal(zipNames.length, 9, '拆解素材/ 应包含 9 个真实拆解包');

  let comedyCount = 0;
  for (const name of zipNames) {
    const entries = extractZipEntries(readFileSync(join(PACKS_DIR, name)));
    const parsed = parsePackFiles(entries, { sourceFilename: name });

    assert.equal(parsed.title.includes('[object Object]'), false, `${name} title 不得出现 [object Object]`);
    assert.equal(String(parsed.videoAlias ?? '').includes('[object Object]'), false, `${name} videoAlias 不得出现 [object Object]`);
    assert.equal(parsed.title.includes('作品整体画像与研究价值'), false, `${name} 不得抓通用文档头`);
    assert.equal(String(parsed.videoAlias ?? '').startsWith('精品动画作品逆向研究'), false, `${name} 不得抓通用 task_name`);
    assert.notEqual(parsed.genre, '像素喜剧短片', `${name} 不得被硬编码 genre='像素喜剧短片' 污染`);
    assert.ok(parsed.observations.length >= 3, `${name} observations 应 >= 3 条，实际 ${parsed.observations.length}`);
    assert.ok(parsed.safeReuse.length >= 1, `${name} safeReuse 应 >= 1 条，实际 ${parsed.safeReuse.length}`);

    if (parsed.archiveCategory === 'comedy_sketch') comedyCount += 1;
  }

  assert.ok(comedyCount <= 2, `不应出现 7/9 误判为 comedy_sketch，实际命中 ${comedyCount}/9`);
});

// ─── R2: HTTP reparse & batch-reparse + syncLinked + NOT_A_KNOWLEDGE_PACK ───

test('R2 HTTP 契约：POST /api/knowledge/references/:id/reparse 与 batch-reparse（守卫/保留晋升/清洗关联案例规则）', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p5-r2-reparse-'));
  seedRuntime(runtimeDir);
  const studioPort = await freePort();

  // 先用 DB 直接种一个“被旧版解析器污染”的拆解包 + 关联案例/规则，验证服务端重启后 HTTP reparse 清洗闭环
  const db = openDatabase(runtimeDir);
  let pollutedPackId = null;
  let linkedCaseId = null;
  let linkedRuleId = null;
  let manualRefId = null;

  try {
    const manual = createManualReference(db, {
      title: '手工笔记不可重洗',
      genre: '悬疑',
      observations: ['手工观察条目'],
      inferences: ['手工推断'],
      transferableMethods: ['手工方法'],
    });
    manualRefId = manual.id;

    // 导入真实包：video_1_reverse_engineering_20files.zip（原脏数据：通用头+误判comedy+硬编码genre）
    const zipBuf = readFileSync(join(PACKS_DIR, 'video_1_reverse_engineering_20files.zip'));
    const imported = await importGeminiPack({
      db,
      runtime: runtimeDir,
      payload: {
        filename: 'video_1_reverse_engineering_20files.zip',
        zipBase64: zipBuf.toString('base64'),
      },
    });
    pollutedPackId = imported.id;

    const firstCand = imported.candidates[0];
    const savedCase = saveCase(db, {
      referenceId: pollutedPackId,
      title: `[${firstCand.knowledgeId}] ${firstCand.name}`,
      genre: '像素喜剧短片',
      stage: firstCand.stage || 'director',
      goal: '测试 syncLinked',
      technique: firstCand.principle,
      applicableWhen: '像素喜剧短片 / 情绪表达',
      tags: [firstCand.knowledgeId, '像素喜剧短片', 'comedy_sketch'],
      status: 'verified',
    });
    linkedCaseId = savedCase.id;

    const savedRule = saveRule(db, {
      title: `[${firstCand.knowledgeId}] ${firstCand.name}`,
      stage: firstCand.stage || 'director',
      genre: '像素喜剧短片',
      content: firstCand.principle,
      applicableWhen: '像素喜剧短片 / 导演节奏',
      caseIds: [linkedCaseId],
      tags: [firstCand.knowledgeId, '像素喜剧短片', 'comedy_sketch'],
    });
    activateRule(db, savedRule.id);
    linkedRuleId = savedRule.id;

    // 人为将 reference 记录污染回旧版脏数据，同时挂上 promotedCaseId / promotedRuleId / status
    const pollutedCandidates = imported.candidates.map((c, idx) => (
      idx === 0
        ? { ...c, status: 'active_rule', promotedCaseId: linkedCaseId, promotedRuleId: linkedRuleId }
        : c
    ));
    putRecord(db, 'reference_analyses', pollutedPackId, {
      ...imported,
      title: '[object Object] · 作品整体画像与研究价值（Video Profile）',
      genre: '像素喜剧短片',
      archiveCategory: 'comedy_sketch',
      tags: ['像素喜剧短片', 'comedy_sketch', '保留自定义标签'],
      observations: [],
      candidates: pollutedCandidates,
      packSummary: {
        ...imported.packSummary,
        safeReuse: [],
      },
    });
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await stopChild(child);
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => (await fetch(`${base}/api/state/meta`).catch(() => null))?.ok === true, {
    label: 'Studio server 启动 (R2)',
  });

  // 1. 手工笔记调用 /:id/reparse 必须返回 400 NOT_A_KNOWLEDGE_PACK
  const badReparse = await api(base, 'POST', `/api/knowledge/references/${manualRefId}/reparse`, {});
  assert.equal(badReparse.status, 400, badReparse.text);
  assert.equal(badReparse.body.code, 'NOT_A_KNOWLEDGE_PACK');

  // 2. 单个拆解包重洗 + syncLinked 清洗关联案例/规则 + 保留晋升引用
  const reparsed = await api(base, 'POST', `/api/knowledge/references/${pollutedPackId}/reparse`, {
    syncLinked: true,
    forceReinfer: true,
  });
  assert.equal(reparsed.status, 200, reparsed.text);
  assert.equal(reparsed.body.updatedCasesCount, 1);
  assert.equal(reparsed.body.updatedRulesCount, 1);

  const nextRef = reparsed.body.reference;
  assert.equal(nextRef.title.includes('[object Object]'), false);
  assert.equal(nextRef.title.includes('作品整体画像与研究价值'), false);
  assert.equal(nextRef.archiveCategory, 'story_drama');
  assert.notEqual(nextRef.genre, '像素喜剧短片');
  assert.ok(nextRef.observations.length >= 4);
  assert.ok(nextRef.packSummary.safeReuse.length >= 4);
  assert.equal(nextRef.tags.includes('像素喜剧短片'), false);
  assert.equal(nextRef.tags.includes('comedy_sketch'), false);
  assert.equal(nextRef.tags.includes('保留自定义标签'), true);

  const keptCand = nextRef.candidates[0];
  assert.equal(keptCand.promotedCaseId, linkedCaseId);
  assert.equal(keptCand.promotedRuleId, linkedRuleId);
  assert.equal(keptCand.status, 'active_rule');

  // 校验关联案例与规则已被同步清洗
  const casesRes = await api(base, 'GET', `/api/knowledge/cases?referenceId=${pollutedPackId}`);
  assert.equal(casesRes.status, 200);
  const cleanedCase = casesRes.body.find(c => c.id === linkedCaseId);
  assert.equal(cleanedCase.genre, nextRef.genre);
  assert.equal(cleanedCase.applicableWhen.startsWith(`${nextRef.genre} / `), true);
  assert.equal(cleanedCase.tags.includes('像素喜剧短片'), false);
  assert.equal(cleanedCase.tags.includes('comedy_sketch'), false);
  assert.equal(cleanedCase.tags.includes('story_drama'), true);

  const rulesRes = await api(base, 'GET', '/api/knowledge/rules');
  assert.equal(rulesRes.status, 200);
  const cleanedRule = rulesRes.body.find(r => r.id === linkedRuleId);
  assert.equal(cleanedRule.genre, nextRef.genre);
  assert.equal(cleanedRule.applicableWhen.startsWith(`${nextRef.genre} / `), true);
  assert.equal(cleanedRule.tags.includes('像素喜剧短片'), false);
  assert.equal(cleanedRule.tags.includes('story_drama'), true);

  // 3. 批量重洗 batch-reparse：重洗 pack、跳过 manualRef
  const batchRes = await api(base, 'POST', '/api/knowledge/references/batch-reparse', {
    allPacks: true,
    syncLinked: true,
  });
  assert.equal(batchRes.status, 200, batchRes.text);
  assert.equal(batchRes.body.summary.total, 2);
  assert.equal(batchRes.body.summary.reparsedCount, 1);
  assert.equal(batchRes.body.reparsed[0].id, pollutedPackId);
  assert.equal(batchRes.body.skipped.length, 1);
  assert.equal(batchRes.body.skipped[0].id, manualRefId);
  assert.equal(batchRes.body.failed.length, 0);
});

test('R2 单元测试：reparseKnowledgeReference 磁盘缺失时优雅回退记录内数据，syncLinked=false 不修改关联规则', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p5-r2-fallback-'));
  const db = openDatabase(dir);
  try {
    const zipBuf = readFileSync(join(PACKS_DIR, 'pixel_economics_ep17_research_pack.zip'));
    const imported = await importGeminiPack({
      db,
      runtime: dir,
      payload: { filename: 'pixel_economics_ep17_research_pack.zip', zipBase64: zipBuf.toString('base64') },
    });
    const savedCase = saveCase(db, {
      referenceId: imported.id,
      title: '不联动测试案例',
      genre: '像素喜剧短片',
      stage: 'director',
      goal: '保持原样',
      technique: '测试',
    });

    // 删除磁盘拆解目录模拟回退
    rmSync(join(dir, 'knowledge-packs', imported.id), { recursive: true, force: true });

    const res = await reparseKnowledgeReference({
      db,
      runtime: dir,
      id: imported.id,
      payload: { syncLinked: false },
    });
    assert.equal(res.updatedCasesCount, 0);
    assert.equal(res.reference.archiveCategory, 'knowledge_explainer');
    assert.equal(listRecords(db, 'knowledge_cases').find(c => c.id === savedCase.id)?.genre, '像素喜剧短片');

    const batch = await batchReparseKnowledgeReferences({ db, runtime: dir, payload: { ids: ['missing-id', imported.id] } });
    assert.equal(batch.reparsed.length, 1);
    assert.equal(batch.skipped.some(s => s.id === 'missing-id'), true);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Gate 2 回归：directorClient 404 回退 /v1/tasks、/api/director/tasks 知识注入与孤儿项目清理 ─

function seedDirectorModel(db, sealer) {
  const providerId = 'prov-director-p5';
  const modelId = 'model-director-p5';
  const baseUrl = 'http://127.0.0.1:9999/v1';
  const modelName = 'deepseek-v4-flash';
  putRecord(db, 'providers', providerId, {
    id: providerId,
    name: 'Director Stub Provider',
    kind: 'language',
    protocol: 'openai-compatible',
    baseUrl,
    enabled: true,
    archived: false,
    apiKeySealed: sealer.seal('director-test-key'),
    keyLast4: '-key',
  });
  putRecord(db, 'models', modelId, {
    id: modelId,
    providerId,
    modelName,
    providerModelName: modelName,
    displayName: modelName,
    enabled: true,
    archived: false,
    available: true,
    capabilities: { text: true, tools: true, toolResult: true, structuredOutput: true },
    probe: {
      testedAt: new Date().toISOString(),
      probeSchema: PROBE_SCHEMA,
      fingerprint: probeFingerprint({ baseUrl, protocol: 'openai-compatible', modelName, modelVersion: '' }),
      items: [
        { id: 'text', status: 'supported', at: new Date().toISOString() },
        { id: 'tools', status: 'supported', at: new Date().toISOString() },
        { id: 'toolResult', status: 'supported', at: new Date().toISOString() },
        { id: 'structuredOutput', status: 'supported', at: new Date().toISOString() },
      ],
    },
  });
  putRecord(db, 'agent_bindings', 'director', {
    id: 'director',
    agentKey: 'director',
    modelId,
    enabled: true,
    configVersion: 1,
    params: {},
    requiredCapabilities: [],
    optionalCapabilities: [],
  });
}

async function startDirectorTasksOnlyStub() {
  const calls = [];
  const tasks = new Map();
  let seq = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const body = text ? JSON.parse(text) : null;
      calls.push({ method: req.method, pathname: url.pathname, query: url.search, body });

      const send = (status, data) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(data));
      };

      if (req.method === 'POST' && url.pathname === '/v1/plans') {
        return send(404, { error: { code: 'not_found', message: '/v1/plans not supported' } });
      }

      if (req.method === 'POST' && url.pathname === '/v1/tasks') {
        seq += 1;
        const taskId = `task-p5-fb-${seq}`;
        tasks.set(taskId, {
          polls: 0,
          title: body?.title ?? '导演任务',
          brief: body?.brief ?? '',
        });
        return send(202, {
          task: {
            id: taskId,
            state: 'queued',
            modelSnapshot: { providerId: 'prov-director-p5', modelId: 'model-director-p5', modelName: 'deepseek-v4-flash', hash: 'snap-p5' },
          },
        });
      }

      const taskPollMatch = /^\/v1\/tasks\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && taskPollMatch) {
        const entry = tasks.get(taskPollMatch[1]);
        if (!entry) return send(404, { error: { code: 'not_found', message: 'task not found' } });
        entry.polls += 1;
        return send(200, {
          task: {
            id: taskPollMatch[1],
            state: entry.polls >= 2 ? 'succeeded' : 'running',
            modelSnapshot: { providerId: 'prov-director-p5', modelId: 'model-director-p5', modelName: 'deepseek-v4-flash', hash: 'snap-p5' },
          },
        });
      }

      const taskSubMatch = /^\/v1\/tasks\/([^/]+)\/(result|usage|dsl)$/.exec(url.pathname);
      if (req.method === 'GET' && taskSubMatch) {
        const [, taskId, sub] = taskSubMatch;
        const entry = tasks.get(taskId);
        if (!entry) return send(404, { error: { code: 'not_found', message: 'task not found' } });
        if (sub === 'result') {
          return send(200, {
            task: {
              id: taskId,
              state: 'succeeded',
              usage: { modelCalls: 1, inputTokens: 150, outputTokens: 90, totalTokens: 240, wallClockMs: 120 },
              modelSnapshot: { providerId: 'prov-director-p5', modelId: 'model-director-p5', modelName: 'deepseek-v4-flash', hash: 'snap-p5' },
            },
            result: {
              simulated: false,
              plan: {
                title: entry.title,
                logline: entry.brief,
                shots: [{ id: 'S01', durationSeconds: 3, description: '邮差伊莱推门进入院落' }],
              },
              dsl: {
                assetRefs: ['scene/courtyard_day@1', 'character/postman_eli@1'],
              },
            },
          });
        }
        if (sub === 'usage') {
          return send(200, {
            calls: [{
              callId: 'call-p5-1',
              status: 'ok',
              sent: true,
              inputTokens: 150,
              outputTokens: 90,
              totalTokens: 240,
              latencyMs: 120,
            }],
          });
        }
        if (sub === 'dsl') {
          return send(200, {
            dsl: {
              scenes: [{
                id: 'SC1',
                groundY: 139,
                actors: [{ id: 'actor1', assetId: 'character/postman_eli', assetVersion: 1, position: { x: 140 } }],
              }],
              timeline: [{ id: 'S01', start: 0, end: 90, intent: '邮差入场' }],
            },
          });
        }
      }

      return send(404, { error: { code: 'not_found', message: 'unknown route' } });
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, calls, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test('R1/Gate2 回归：directorClient 404 /v1/plans 回退 /v1/tasks + POST /api/director/tasks 知识注入', { timeout: 60000 }, async (t) => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'p5-r1-tasks-fb-'));
  seedRuntime(runtimeDir);
  const keyBuf = Buffer.alloc(32, 8);
  writeFileSync(join(runtimeDir, 'settings.key'), keyBuf.toString('hex'));
  const db = openDatabase(runtimeDir);
  const sealer = createSealer(keyBuf);
  let ruleContent = '邮差进入院落时先以中景建立门框空间，再切近景特写。';
  try {
    seedDirectorModel(db, sealer);
    const rule = saveRule(db, {
      title: '院落空间建立法则',
      stage: 'director',
      genre: '通用',
      content: ruleContent,
      tags: ['邮差', '院落'],
    });
    activateRule(db, rule.id);
  } finally {
    db.close();
  }

  const tasksStub = await startDirectorTasksOnlyStub();
  const studioPort = await freePort();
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
      DIRECTOR_AGENT_URL: tasksStub.baseUrl,
      DIRECTOR_API_TOKEN: 'phase5-fb-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await stopChild(child);
    tasksStub.server.close();
    tasksStub.server.closeAllConnections?.();
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${studioPort}`;
  await waitFor(async () => (await fetch(`${base}/api/state/meta`).catch(() => null))?.ok === true, {
    label: 'Studio server 启动 (tasks fallback)',
  });

  // 1. POST /api/plans/story -> /v1/plans 404 -> 自动回退 /v1/tasks 并轮询产片
  const storyRes = await api(base, 'POST', '/api/plans/story', {
    title: '任务回退测试',
    brief: '邮差伊莱在院落送信',
    script: '邮差伊莱走进院落，敲响木门。',
    planningMode: 'ai',
    autoPreview: false,
  });
  assert.equal(storyRes.status, 201, storyRes.text);
  assert.equal(storyRes.body.plan.validation.status, 'pass');
  assert.equal(storyRes.body.plan.modelSummary.modelProducedArt, true);
  assert.equal(storyRes.body.plan.binding?.scene_map?.courtyard_day?.scene_ref, 'scene/courtyard_day@1');
  assert.equal(storyRes.body.plan.timeline?.totalFrames, 90);

  assert.equal(tasksStub.calls.some(c => c.method === 'POST' && c.pathname === '/v1/plans'), true);
  const taskCreateCall = tasksStub.calls.find(c => c.method === 'POST' && c.pathname === '/v1/tasks');
  assert.ok(taskCreateCall, '404 /v1/plans 后应回退调用 POST /v1/tasks');
  assert.equal(taskCreateCall.body.brief.includes('【导演知识注入】'), true);
  assert.equal(taskCreateCall.body.brief.includes(ruleContent), true);
  assert.equal(tasksStub.calls.some(c => c.method === 'GET' && /^\/v1\/tasks\/task-p5-fb-\d+$/.test(c.pathname)), true);
  assert.equal(tasksStub.calls.some(c => c.method === 'GET' && c.pathname.endsWith('/result')), true);
  assert.equal(tasksStub.calls.some(c => c.method === 'GET' && c.pathname.endsWith('/usage')), true);

  // 2. POST /api/director/tasks 注入知识到 brief（默认开启，useKnowledge=false 时不注入）
  const taskRes = await api(base, 'POST', '/api/director/tasks', {
    title: '直接导演任务知识注入',
    brief: '邮差伊莱傍晚来到院落',
    script: '邮差伊莱走进院落。',
  });
  assert.equal(taskRes.status, 202, taskRes.text);
  const directTaskCall = tasksStub.calls.filter(c => c.method === 'POST' && c.pathname === '/v1/tasks').at(-1);
  assert.equal(directTaskCall.body.brief.includes('【导演知识注入】'), true);
  assert.equal(directTaskCall.body.brief.includes(ruleContent), true);

  const noKnowRes = await api(base, 'POST', '/api/director/tasks', {
    title: '禁用知识注入任务',
    brief: '邮差伊莱傍晚来到院落',
    script: '邮差伊莱走进院落。',
    useKnowledge: false,
  });
  assert.equal(noKnowRes.status, 202, noKnowRes.text);
  const noKnowCall = tasksStub.calls.filter(c => c.method === 'POST' && c.pathname === '/v1/tasks').at(-1);
  assert.equal(noKnowCall.body.brief.includes('【导演知识注入】'), false);
});

test('R1/Gate2 回归：orchestrateStoryPlan 自动建项目后若 requestPlanFn 失败，应回滚清理孤儿项目与剧本', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p5-r1-cleanup-'));
  seedRuntime(dir);
  const db = openDatabase(dir);
  try {
    await assert.rejects(
      () => orchestrateStoryPlan({
        title: '失败回滚测试故事',
        script: '邮差伊莱走进院落。',
        planningMode: 'deterministic',
        useKnowledge: false,
      }, {
        db,
        runtime: dir,
        projectApi,
        assetCatalogFn: async () => assetCatalog({ runtimeDir: dir, include: 'production' }),
        resourceOverrides: () => new Map(),
        readAssetIndexSafe: async () => JSON.parse(readFileSync(join(dir, 'asset-index.json'), 'utf8')),
        readCapabilitiesSafe: async () => null,
        readSceneGeometry: async () => ({ scenes: {}, characters: {} }),
        requestPlanFn: async () => {
          throw fail(502, '模拟导演规划上游异常');
        },
        directorModelConfigFn: () => null,
        ingestPlanModelCallsFn: () => {},
      }),
      err => err.status === 502,
    );

    assert.equal(listRecords(db, 'projects').length, 0, '失败后不应留下孤儿 project');
    assert.equal(listRecords(db, 'script_versions').length, 0, '失败后不应留下孤儿 script_version');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
