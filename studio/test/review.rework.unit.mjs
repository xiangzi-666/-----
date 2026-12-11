import test from 'node:test';
import assert from 'node:assert/strict';
import { planShotRework, shotHashes, validateTimeline, canonical } from '../reviewDesk/reworkPlan.mjs';

function fixture() {
  return {
    dsl: 'director-dsl', schemaVersion: '0.1',
    project: { fps: 30, width: 320, height: 180 },
    scenes: [{
      id: 'platform_dusk', bounds: { left: 8, right: 306 }, groundY: 139,
      actors: [{ id: 'courier', x: 102, y: 139 }, { id: 'waiter', x: 217, y: 139 }],
      props: [{ id: 'letter', x: 193, y: 139 }],
    }],
    timeline: [
      { id: 'shot-01', scene: 'platform_dusk', start: 0, end: 123, intent: '邮差走进月台',
        camera: [{ id: 'shot-01-cam', start: 0, duration: 123, action: 'fixed', position: { x: 160, y: 90 }, zoom: 1 }],
        events: [{ id: 'shot-01-move', type: 'move', subject: 'courier', start: 0, duration: 56, to: { x: 158, y: 139 }, facing: 'right' }] },
      { id: 'shot-02', scene: 'platform_dusk', start: 123, end: 250, intent: '递交信件',
        camera: [{ id: 'shot-02-cam', start: 123, duration: 127, action: 'fixed', position: { x: 160, y: 90 }, zoom: 1 }],
        events: [
          { id: 'shot-02-move', type: 'move', subject: 'courier', start: 123, duration: 24, to: { x: 182, y: 139 }, facing: 'right' },
          { id: 'shot-02-press', type: 'interact', subject: 'courier', start: 155, duration: 26, target: 'letter', point: 'press', kind: 'press', pose: 'press_stand' },
          { id: 'shot-02-signal', type: 'set_state', subject: 'letter', start: 163, duration: 0, state: { signal: 'on' } },
        ] },
      { id: 'shot-03', scene: 'platform_dusk', start: 250, end: 360, intent: '等待者看向信件',
        camera: [{ id: 'shot-03-cam', start: 250, duration: 110, action: 'close_up', position: { x: 217, y: 119 }, zoom: 2 }],
        events: [{ id: 'shot-03-turn', type: 'move', subject: 'waiter', start: 254, duration: 6, to: { x: 216, y: 139 }, facing: 'left' }] },
    ],
  };
}

test('加长目标镜头：总帧数、后移镜头、事件与相机全部按帧差平移，父 DSL 不变', () => {
  const parent = fixture();
  const snapshot = canonical(parent);
  const { dsl, report } = planShotRework(parent, {
    shotId: 'shot-02', changes: { durationFrames: 140 }, instruction: '第二镜头多停 13 帧', requestedBy: 'human.reviewer',
  });
  assert.equal(report.frameDelta, 13);
  assert.equal(report.framesBefore, 360);
  assert.equal(report.framesAfter, 373);
  assert.equal(dsl.timeline[1].end, 263);
  assert.equal(dsl.timeline[1].camera[0].duration, 140, '加长镜头时相机 cue 必须覆盖到新末尾');
  assert.equal(dsl.timeline[2].start, 263);
  assert.equal(dsl.timeline[2].end, 373);
  assert.equal(dsl.timeline[2].events[0].start, 267);
  assert.equal(dsl.timeline[2].camera[0].start, 263);
  assert.equal(report.otherShotsUnchanged, true);
  assert.deepEqual(report.changedShots, ['shot-02', 'shot-03']);
  assert.deepEqual(report.shiftedShots, ['shot-03']);
  assert.equal(canonical(parent), snapshot, '父 DSL 必须逐字节不变');
  assert.equal(validateTimeline(dsl).frames, 373);
});

test('缩短目标镜头会夹紧目标镜头相机，但不越过事件边界', () => {
  const parent = fixture();
  const { dsl, report } = planShotRework(parent, { shotId: 'shot-01', changes: { durationFrames: 100 } });
  assert.equal(report.frameDelta, -23);
  assert.equal(dsl.timeline[0].end, 100);
  assert.equal(dsl.timeline[0].camera[0].duration, 100);
  assert.equal(dsl.timeline[1].start, 100);
  assert.equal(dsl.timeline[1].camera[0].start, 100);
  assert.equal(report.otherShotsUnchanged, true);
});

test('改走位只改目标镜头内容；其它镜头内容哈希不变', () => {
  const parent = fixture();
  const before = shotHashes(parent);
  const { dsl, report } = planShotRework(parent, {
    shotId: 'shot-01', changes: { move: { eventId: 'shot-01-move', to: { x: 170, y: 139 } } },
  });
  assert.equal(report.frameDelta, 0);
  assert.equal(dsl.timeline[0].events[0].to.x, 170);
  assert.equal(report.otherShotsUnchanged, true);
  assert.deepEqual(report.changedShots, ['shot-01']);
  const after = shotHashes(dsl);
  assert.equal(after.content['shot-02'], before.content['shot-02']);
  assert.notEqual(after.content['shot-01'], before.content['shot-01']);
});

test('改固定机位/特写：只允许单 cue 镜头，close_up 必须给合法 zoom', () => {
  const parent = fixture();
  const { dsl, report } = planShotRework(parent, {
    shotId: 'shot-01', changes: { camera: { action: 'fixed', position: { x: 150, y: 88 } } },
  });
  assert.deepEqual(dsl.timeline[0].camera[0].position, { x: 150, y: 88 });
  assert.equal(report.otherShotsUnchanged, true);
  const closeUp = planShotRework(parent, {
    shotId: 'shot-01', changes: { camera: { action: 'close_up', position: { x: 220, y: 120 }, zoom: 2.5 } },
  });
  assert.equal(closeUp.dsl.timeline[0].camera[0].action, 'close_up');
  assert.equal(closeUp.dsl.timeline[0].camera[0].zoom, 2.5);
  assert.throws(() => planShotRework(parent, {
    shotId: 'shot-01', changes: { camera: { action: 'close_up', position: { x: 220, y: 120 }, zoom: 0 } },
  }), error => error.code === 'REWORK_CAMERA_ZOOM');
});

test('不认识的返工字段直接拒绝，不做静默忽略', () => {
  const parent = fixture();
  assert.throws(() => planShotRework(parent, { shotId: 'shot-01', changes: { addShot: true } }),
    error => error.code === 'ENGINE_UNSUPPORTED_CHANGE');
  assert.throws(() => planShotRework(parent, { shotId: 'shot-09', changes: { durationFrames: 100 } }),
    error => error.code === 'REWORK_SHOT_NOT_FOUND');
  assert.throws(() => planShotRework(parent, { shotId: 'shot-01', changes: {} }),
    error => error.code === 'REWORK_NO_CHANGE');
});

test('缩短到事件越界时拒绝，不生成半截子方案', () => {
  const parent = fixture();
  assert.throws(() => planShotRework(parent, { shotId: 'shot-02', changes: { durationFrames: 30 } }),
    error => error.code === 'EVENT_OUT_OF_SHOT');
});

test('走位目标超出场景边界时拒绝', () => {
  const parent = fixture();
  assert.throws(() => planShotRework(parent, {
    shotId: 'shot-01', changes: { move: { eventId: 'shot-01-move', to: { x: 999, y: 139 } } },
  }), error => error.code === 'REWORK_TARGET_OUT_OF_SCENE');
});

test('时间轴不连续的 DSL 不会被返工写入', () => {
  const broken = fixture();
  broken.timeline[1].start = 124;
  assert.throws(() => validateTimeline(broken), error => error.code === 'DSL_TIMELINE_GAP');
});
