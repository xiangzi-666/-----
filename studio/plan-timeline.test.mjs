import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineAnchorsFromPlan } from './audio.mjs';

const timeline = {
  schema: 'director-timeline/1', fps: 30, totalFrames: 120,
  shots: [
    { shotId: 'S01', startFrame: 0, durationFrames: 60 },
    { shotId: 'S02', startFrame: 60, durationFrames: 60 },
  ],
};

const plan = {
  shots: [
    { id: 'S01', events: [{ id: 'S01-move-courier', type: 'move', subject: 'courier', startFrame: 4, durationFrames: 20 }] },
    { id: 'S02', events: [
      { id: 'S02-interact-letter', type: 'interact', subject: 'courier', target: 'letter', point: 'take', kind: 'pull', startFrame: 8, durationFrames: 22 },
      { id: 'S02-state-letter', type: 'set_state', subject: 'letter', state: { state: 'in_hand' }, startFrame: 18, durationFrames: 0 },
    ] },
  ],
};

test('plan 时间锚点：镜头内相对帧换算为整片绝对帧', () => {
  const anchors = timelineAnchorsFromPlan(plan, timeline, { fps: 30 });
  assert.equal(anchors.frames, 120);
  assert.equal(anchors.duration, 4);
  assert.equal(anchors.shots.length, 2);
  assert.equal(anchors.shots[1].startFrame, 60);
  const interact = anchors.events.find(event => event.id === 'S02-interact-letter');
  assert.equal(interact.startFrame, 68);
  assert.equal(interact.endFrame, 90);
  assert.equal(interact.start, 68 / 30);
  assert.equal(interact.kind, 'contact');
  const state = anchors.events.find(event => event.id === 'S02-state-letter');
  assert.equal(state.startFrame, 78);
  assert.equal(state.kind, 'state');
});

test('plan 时间锚点：缺 shots 时拒绝，不返回空锚点', () => {
  assert.throws(() => timelineAnchorsFromPlan({ shots: [] }, timeline), /缺少 shots/);
  assert.throws(() => timelineAnchorsFromPlan(plan, { shots: [] }), /缺少 shots/);
});

test('plan 时间锚点：正式链路从 binding.event_map 取事件（下划线字段）', () => {
  const binding = { event_map: {
    S01: [{ id: 'move-1', type: 'move', subject: 'courier', start_frame: 2, duration_frames: 20 }],
    S02: [{ id: 'interact-1', type: 'interact', subject: 'courier', target: 'letter', point: 'take', kind: 'pull', start_frame: 8, duration_frames: 22 }],
  } };
  const anchors = timelineAnchorsFromPlan(plan, timeline, { fps: 30, binding });
  assert.equal(anchors.events.length, 2);
  assert.equal(anchors.events[0].startFrame, 2);
  assert.equal(anchors.events[1].startFrame, 68);
  assert.equal(anchors.events[1].kind, 'contact');
});
