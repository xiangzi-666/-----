import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyCrossShot } from './audio.mjs';
import { getSupportedVoiceCapabilities } from './audio-tts.mjs';
import { listLocalAudioLibrary, resolveLocalAudioAsset, voiceFirstMixConfig } from './audio-sfx.mjs';
import { planShotRework } from './reviewDesk/reworkPlan.mjs';

function sampleDsl() {
  return {
    dsl: 'director-dsl',
    schemaVersion: '0.1',
    project: { id: 'last-letter', title: '最后一封信', fps: 30, width: 320, height: 180 },
    scenes: [{ id: 'SC1', name: '庭院', width: 320, height: 180, bounds: { left: 0, right: 320 } }],
    actors: [{ id: 'eli', asset: 'character/postman_eli@1' }],
    props: [{ id: 'letter', asset: 'prop/letter_env@1' }],
    timeline: [
      {
        id: 'S01', scene: 'SC1', start: 0, end: 195, intent: '邮差走进院子',
        camera: [{ id: 'S01-cam', start: 0, duration: 195, action: 'fixed', position: { x: 160, y: 90 }, zoom: 1 }],
        events: [{ id: 'S01-move', type: 'move', subject: 'eli', start: 10, duration: 90, to: { x: 160, y: 139 }, facing: 'right' }],
      },
      {
        id: 'S02', scene: 'SC1', start: 195, end: 322, intent: '递交信件（原定格段）',
        camera: [{ id: 'S02-cam', start: 195, duration: 127, action: 'fixed', position: { x: 160, y: 90 }, zoom: 1 }],
        events: [{ id: 'S02-interact', type: 'interact', subject: 'eli', start: 210, duration: 20, target: 'letter', point: 'hand' }],
      },
      {
        id: 'S03', scene: 'SC1', start: 322, end: 450, intent: '米拉接过信件',
        camera: [{ id: 'S03-cam', start: 322, duration: 128, action: 'fixed', position: { x: 160, y: 90 }, zoom: 1 }],
        events: [],
      },
    ],
  };
}

test('classifyCrossShot：旁白允许跨镜衔接，对话区分容差内与超差，action_sync 禁止错位', () => {
  const shot = { id: 'S02', start: 6.5, end: 10.733 };
  const narr = classifyCrossShot({ index: 1, kind: 'narration', start: 6.2, end: 10.44, shot });
  assert.equal(narr.code, 'CROSS_SHOT');
  assert.equal(narr.allowed, true);
  assert.equal(narr.crossShotType, 'narration_bridge');

  const dlgOk = classifyCrossShot({ index: 1, kind: 'dialogue', start: 6.5, end: 11.1, shot, shotTolerance: 0.7 });
  assert.equal(dlgOk.code, 'CROSS_SHOT');
  assert.equal(dlgOk.allowed, true);

  const dlgBad = classifyCrossShot({ index: 1, kind: 'dialogue', start: 6.5, end: 12.5, shot, shotTolerance: 0.7 });
  assert.equal(dlgBad.code, 'CROSS_SHOT_DIALOGUE');
  assert.equal(dlgBad.allowed, false);
  assert.ok(dlgBad.recommendations.length >= 1);

  const actBad = classifyCrossShot({ index: 1, kind: 'action_sync', start: 6.5, end: 11.5, shot });
  assert.equal(actBad.code, 'CROSS_SHOT_ACTION_ERROR');
  assert.equal(actBad.severity, 'fail');
  assert.equal(actBad.allowed, false);
});

test('getSupportedVoiceCapabilities：只返回已验证的 CosyVoice 音色预设与语速范围', () => {
  const caps = getSupportedVoiceCapabilities();
  assert.equal(caps.engine, 'cosyvoice');
  assert.equal(caps.perCharacterConsistent, true);
  assert.equal(caps.speedRange.min, 0.7);
  assert.equal(caps.speedRange.max, 1.4);
  assert.ok(caps.presets.length >= 4);
});

test('本地合法音频库、路径穿越拦截与人声优先混音', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sprint3-audio-lib-'));
  try {
    await mkdir(join(dir, 'audio', 'library'), { recursive: true });
    await writeFile(join(dir, 'audio', 'library', 'warm-bgm.wav'), Buffer.from('RIFF0000WAVE'));
    const lib = await listLocalAudioLibrary(dir);
    assert.ok(lib.some(item => item.id === 'local/warm-bgm.wav' && item.source === 'local-library'));
    const resolved = await resolveLocalAudioAsset(dir, 'local/warm-bgm.wav');
    assert.equal(resolved.path, 'audio/library/warm-bgm.wav');
    await assert.rejects(() => resolveLocalAudioAsset(dir, '../secret.wav'), /禁止越出本地音频目录/);
    const mix = voiceFirstMixConfig({ bgmVolume: 0.9, ambienceVolume: 0.8 }, true);
    assert.equal(mix.voiceFirst, true);
    assert.ok(mix.bgmVolume <= 0.45);
    assert.ok(mix.ambienceVolume <= 0.35);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('镜头级返工：支持引擎已验证动作与已批准资产替换，拒绝不支持动作与未批准资产', () => {
  const parent = sampleDsl();
  const res = planShotRework(parent, {
    shotId: 'S02',
    changes: {
      durationFrames: 110,
      camera: { action: 'close_up', position: { x: 160, y: 110 }, zoom: 2 },
      action: { type: 'move', subject: 'eli', startFrame: 235, durationFrames: 40, to: { x: 185, y: 139 }, facing: 'right' },
    },
    instruction: '缩短 S02 并增加近景推镜与走位动作消除冻结',
  });
  assert.equal(res.dsl.timeline[1].end - res.dsl.timeline[1].start, 110);
  assert.equal(res.dsl.timeline[1].camera[0].action, 'close_up');
  assert.equal(res.dsl.timeline[1].events.length, 2);
  assert.equal(res.report.otherShotsUnchanged, true);

  assert.throws(() => planShotRework(parent, {
    shotId: 'S02',
    changes: { action: { type: 'teleport', subject: 'eli' } },
  }), err => err.code === 'ENGINE_ACTION_UNSUPPORTED');

  assert.throws(() => planShotRework(parent, {
    shotId: 'S02',
    changes: { action: { type: 'set_state', subject: 'eli', state: { facing: 'left' } } },
  }), err => err.code === 'ENGINE_ACTION_UNSUPPORTED');

  const assetIndex = [
    { ref: 'character/mira_elder@1', status: 'approved', producible: true },
    { ref: 'character/draft_npc@1', status: 'draft', descriptorOnly: true },
  ];
  const replaced = planShotRework(parent, {
    shotId: 'S02',
    changes: { assetReplace: { fromRef: 'character/postman_eli@1', toRef: 'character/mira_elder@1' } },
    assetIndex,
  });
  assert.equal(replaced.dsl.actors[0].asset, 'character/mira_elder@1');

  assert.throws(() => planShotRework(parent, {
    shotId: 'S02',
    changes: { assetReplace: { fromRef: 'character/postman_eli@1', toRef: 'character/draft_npc@1' } },
    assetIndex,
  }), err => err.code === 'ASSET_NOT_APPROVED');
});
