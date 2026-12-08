import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { assetCatalog, assetDetail, assetView, referenceView, sha256 } from './resourceMeta.mjs';
import { checkReplacement } from './assetCompat.mjs';

function descriptor(overrides = {}) {
  return {
    schema: 'asset-descriptor/1', asset_id: 'character/hero', version: 1, kind: 'character', status: 'approved',
    display_name: '英雄', tags: ['fixture'],
    provenance: { source: '手工像素绘制', legacy_ref: null, created_at: '2026-12-07T21:45:00+08:00', migrated_by: 'fixture' },
    canvas: { width: 32, height: 32, pixels_per_unit: 1, scale: 1 },
    origin: { anchor: 'foot_anchor', local: [16, 31] },
    bounds: { left: -7, top: -31, right: 13, bottom: 0 },
    facing: { default: 'right', supported: ['left', 'right'], mirror: true },
    contact_points: { 'hand:press': [11, -15] },
    actions: [
      { id: 'idle', display_name: '待机', frames: 32, fps: 30, loop: true, contact_frame: null, requirements: { postures: ['stand'], facing: { mode: 'any' } } },
      { id: 'press', display_name: '按压', frames: 26, fps: 30, loop: false, contact_frame: 8, start_state: 'idle', end_state: 'idle', requirements: { postures: ['stand'], facing: { mode: 'face_target' } }, clip: { sheet_png: 'res://a.png', frame_count: 8 } },
    ],
    ...overrides,
  };
}

async function fixture({ assets, descriptors = {} }) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-assets-'));
  const descriptorDir = join(dir, 'descriptors');
  await mkdir(descriptorDir, { recursive: true });
  const index = { generated_at: '2026-12-09', assets: {} };
  for (const [ref, entry] of Object.entries(assets)) {
    let path = null;
    let descriptorSha = null;
    if (entry.withDescriptor) {
      const name = ref.replace(/[@/]/g, '_');
      path = join(descriptorDir, `${name}.json`);
      const text = JSON.stringify(descriptors[ref] ?? descriptor(), null, 2);
      await writeFile(path, text);
      descriptorSha = sha256(Buffer.from(text));
    }
    index.assets[ref] = {
      ref, asset_id: ref.split('@')[0], version: Number(ref.split('@')[1]), kind: ref.split('/')[0],
      display_name: entry.displayName ?? null, content_hash: entry.hash ?? 'a'.repeat(64),
      frames: 4, durations_ms: null, sheet_png: `res://${ref}.png`,
      descriptor_path: path, descriptor_status: entry.status ?? (entry.withDescriptor ? 'approved' : null),
      descriptor_sha256: entry.tamperDescriptor ? '0'.repeat(64) : descriptorSha,
      descriptor_missing: !entry.withDescriptor, quarantined: Boolean(entry.quarantined),
      production_eligible: entry.eligible ?? false, production_block_reason: entry.block ?? null,
      exclusion_reasons: entry.reasons ?? [], interaction: null, ...entry.extra,
    };
  }
  await writeFile(join(dir, 'asset-index.json'), JSON.stringify(index, null, 2));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('生产目录只列 approved 且可进生产的资产，并透出来源/许可/哈希/预览/审核', async () => {
  const fx = await fixture({ assets: { 'character/hero@1': { withDescriptor: true, eligible: true } } });
  try {
    const list = await assetCatalog({ runtimeDir: fx.dir });
    assert.equal(list.length, 1);
    const view = list[0];
    assert.equal(view.id, 'character/hero@1');
    assert.equal(view.name, '英雄');
    assert.equal(view.kind, 'character');
    assert.equal(view.production, true);
    assert.equal(view.sha256, 'a'.repeat(64));
    assert.equal(view.thumbnail, `/api/thumbnails/${'a'.repeat(64)}.png`);

    assert.equal(view.source.state, 'recorded');
    assert.equal(view.source.verified, false, '描述符里的来源只是作者声明');
    assert.match(view.source.text, /手工像素绘制/);

    assert.equal(view.license.state, 'missing');
    assert.match(view.license.note, /没有许可字段/);

    assert.equal(view.hash.descriptorVerified, true);
    assert.deepEqual(view.actions.map(a => a.id), ['idle', 'press']);
    assert.equal(view.actions[1].contactFrame, 8);
    assert.equal(view.review.state, 'approved');
    assert.equal(view.review.reviewedAt, null);
    assert.deepEqual(view.legacy.missing, ['license', 'review.reviewedAt', 'review.reviewer']);
  } finally {
    await fx.cleanup();
  }
});

test('描述符哈希被篡改时明确标 false，不假装核对通过', async () => {
  const fx = await fixture({ assets: { 'character/hero@1': { withDescriptor: true, eligible: true, tamperDescriptor: true } } });
  try {
    const list = await assetCatalog({ runtimeDir: fx.dir, include: 'all' });
    assert.equal(list[0].hash.descriptorVerified, false);
    assert.equal(list[0].descriptor.state, 'loaded');
  } finally {
    await fx.cleanup();
  }
});

test('老资产没有描述符：来源、许可、动作都标缺失，且保留旧字段', async () => {
  const fx = await fixture({ assets: { 'action/knight_walk@1': { withDescriptor: false, hash: 'b'.repeat(64) } } });
  try {
    const list = await assetCatalog({ runtimeDir: fx.dir, include: 'all' });
    const view = list[0];
    assert.equal(view.availability.state, 'missing_descriptor');
    assert.equal(view.production, false);
    assert.equal(view.source.state, 'missing');
    assert.equal(view.license.state, 'missing');
    assert.deepEqual(view.actions, []);
    assert.equal(view.hash.descriptorVerified, null);
    assert.equal(view.review.state, 'unknown');
    assert.ok(view.legacy.missing.includes('descriptor'));
    assert.equal(view.thumbnail, `/api/thumbnails/${'b'.repeat(64)}.png`, '没有描述符也能用内容哈希出缩略图');
    // 旧字段仍在，前端旧引用不断
    for (const key of ['id', 'name', 'kind', 'production', 'archived', 'sha256', 'thumbnail']) assert.ok(key in view, key);
  } finally {
    await fx.cleanup();
  }
});

test('隔离/测试残留资产带排除原因，include=all 才出现', async () => {
  const fx = await fixture({
    assets: {
      'character/hero@1': { withDescriptor: true, eligible: true },
      'character/e2e@2': { withDescriptor: false, quarantined: true, block: 'test_residue', reasons: ['test_residue'] },
    },
  });
  try {
    const production = await assetCatalog({ runtimeDir: fx.dir });
    assert.equal(production.length, 1);
    const all = await assetCatalog({ runtimeDir: fx.dir, include: 'all' });
    assert.equal(all.length, 2);
    const quarantined = all.find(item => item.id === 'character/e2e@2');
    assert.equal(quarantined.availability.state, 'quarantined');
    assert.deepEqual(quarantined.availability.reasons, ['test_residue']);
    assert.equal(quarantined.production, false);
  } finally {
    await fx.cleanup();
  }
});

test('道具详情给出可用状态与交互点', async () => {
  const propDescriptor = descriptor({
    asset_id: 'prop/button', kind: 'prop', display_name: '按钮', rig: null,
    origin: { anchor: 'base_center', local: [8, 23] },
    bounds: { left: -7, top: -17, right: 7, bottom: 0 },
    actions: [],
    prop: {
      interaction_points: [{ id: 'press', kind: 'press', world_offset: [0, -15], facing: 'left', state: 'pressed' }],
      interaction_types: ['press'],
      states: [{ id: 'idle' }, { id: 'pressed' }],
    },
  });
  const fx = await fixture({
    assets: { 'prop/button@1': { withDescriptor: true, eligible: true } },
    descriptors: { 'prop/button@1': propDescriptor },
  });
  try {
    const detail = await assetDetail({ runtimeDir: fx.dir, id: 'prop/button@1' });
    assert.deepEqual(detail.states, ['idle', 'pressed']);
    assert.equal(detail.interaction.capable, true);
    assert.equal(detail.interaction.basis, 'prop.interaction_points');
    assert.equal(detail.descriptorExcerpt.propPoints[0].state, 'pressed');
  } finally {
    await fx.cleanup();
  }
});

test('参考文件记录：来源/许可/审核显式缺失，预览走原始文件', () => {
  const view = referenceView({ id: 'uuid-1', name: '参考.png', suffix: '.png', sha256: 'c'.repeat(64), archived: false, notes: '样张', voiceAllowed: false, kind: '参考文件' });
  assert.equal(view.source.state, 'missing');
  assert.equal(view.license.state, 'missing');
  assert.equal(view.review.state, 'unreviewed');
  assert.equal(view.preview.url, '/api/resources/uuid-1');
  assert.equal(view.production, false);
  assert.deepEqual(view.legacy.missing, ['source', 'license', 'review.state']);
});

// ---- 替换回归校验 ----

const dsl = {
  scenes: [{
    id: 's', width: 320, height: 180,
    actors: [{ id: 'hero', assetId: 'character/hero', position: { x: 100, y: 139 }, facing: 'right', state: { action: 'idle' } }],
    props: [{ id: 'button', assetId: 'prop/button', position: { x: 200, y: 139 }, state: { signal: 'off' } }],
  }],
  timeline: [
    { id: 'shot-1', scene: 's', start: 0, end: 100, events: [{ id: 'e-move', subject: 'hero', start: 5, duration: 50, type: 'move' }] },
    {
      id: 'shot-2', scene: 's', start: 100, end: 300, events: [
        { id: 'e-press', subject: 'hero', start: 150, duration: 45, type: 'interact', target: 'button', point: 'press', kind: 'press' },
        { id: 'e-signal', subject: 'button', start: 158, duration: 0, type: 'set_state', state: { signal: 'on' }, target: 'button' },
      ],
    },
  ],
};

function entry(overrides = {}) {
  return { ref: 'character/hero@1', production_eligible: true, quarantined: false, descriptor_status: 'approved', ...overrides };
}

test('角色原位替换：锚点时序（事件起点 + contact_frame）落在镜头窗口内', () => {
  const result = checkReplacement({ dsl, entry: entry(), descriptor: descriptor(), slot: { type: 'character', sceneId: 's', subjectId: 'hero' }, ref: 'character/hero@1' });
  assert.equal(result.ok, true);
  assert.equal(result.impact.untouched.length, 0, '两个镜头都有该角色的事件，没有「未受影响」镜头');
  assert.ok(result.impact.changed.some(item => item.shot === 'shot-2'));
  const signal = result.checks.find(item => item.id === 'signal-after-contact-e-signal');
  assert.equal(signal.actual, 0, '状态切换与接触同帧');
});

test('接触帧超出镜头窗口时拦截', () => {
  const late = descriptor({ actions: [{ id: 'slow', contact_frame: 200, fps: 30, frames: 300, requirements: { postures: ['stand'], facing: { mode: 'any' } } }] });
  const result = checkReplacement({ dsl, entry: entry(), descriptor: late, slot: { type: 'character', sceneId: 's', subjectId: 'hero' }, ref: 'character/hero@1' });
  assert.equal(result.ok, false);
  assert.ok(result.checks.find(item => item.id === 'contact-window-e-press' && !item.ok));
});

test('状态切换早于接触帧时拦截', () => {
  const early = JSON.parse(JSON.stringify(dsl));
  early.timeline[1].events[1].start = 120;
  const result = checkReplacement({ dsl: early, entry: entry(), descriptor: descriptor(), slot: { type: 'character', sceneId: 's', subjectId: 'hero' }, ref: 'character/hero@1' });
  assert.equal(result.ok, false);
  assert.ok(result.checks.find(item => item.id === 'signal-after-contact-e-signal' && !item.ok));
});

test('未审核资产 / 缺描述符资产不能替换进生产', () => {
  const rejected = checkReplacement({ dsl, entry: entry({ production_eligible: false, quarantined: true }), descriptor: descriptor({ status: 'draft' }), slot: { type: 'character', sceneId: 's', subjectId: 'hero' }, ref: 'character/hero@1' });
  assert.equal(rejected.ok, false);
  assert.ok(rejected.issues.some(issue => issue.startsWith('production-eligible')));
  assert.ok(rejected.issues.some(issue => issue.startsWith('descriptor-approved')));
});

test('道具未声明交互点时拦截', () => {
  const propDescriptor = descriptor({
    asset_id: 'prop/button', kind: 'prop', actions: [], origins: undefined,
    origin: { anchor: 'base_center', local: [8, 23] }, bounds: { left: -7, top: -17, right: 7, bottom: 0 },
    prop: { interaction_points: [{ id: 'press', kind: 'press', state: 'pressed' }], states: [{ id: 'idle' }, { id: 'pressed' }] },
  });
  const okResult = checkReplacement({ dsl, entry: entry(), descriptor: propDescriptor, slot: { type: 'prop', sceneId: 's', subjectId: 'button', point: 'press' }, ref: 'prop/button@1' });
  assert.equal(okResult.ok, true);
  const bad = checkReplacement({ dsl, entry: entry(), descriptor: propDescriptor, slot: { type: 'prop', sceneId: 's', subjectId: 'button', point: 'toggle' }, ref: 'prop/button@1' });
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some(issue => issue.startsWith('interaction-point')));
});
