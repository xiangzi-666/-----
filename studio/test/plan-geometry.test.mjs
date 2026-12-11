import test from 'node:test';
import assert from 'node:assert/strict';
import { buildManualDirectorPlan, validateDirectorPlan } from '../planSupport.mjs';

const geometry = {
  scenes: {
    'scene/test_stage@1': {
      groundY: 139,
      walkBounds: { left: 8, right: 300 },
      obstacles: [{ id: 'crate', rect: [56, 121, 82, 139], blocking: true }],
    },
  },
  characters: {
    'character/walker@1': { left: -9, top: -29, right: 5, bottom: 0, actions: ['idle', 'walk'] },
    'character/sitter@1': { left: -9, top: -29, right: 5, bottom: 0, actions: ['idle', 'wait'] },
  },
};

function build({ x = 160, assetRef = 'character/walker@1', move = false } = {}) {
  return buildManualDirectorPlan({
    title: '几何校验',
    sceneRef: 'scene/test_stage@1',
    sceneName: '测试舞台',
    groundY: 139,
    characters: [{ role: '主角', assetRef, x, facing: 'right', action: 'idle' }],
    props: [],
    shots: [
      { durationSeconds: 4, description: 'A', action: 'walk', movement: 'fixed', moveToX: move ? 200 : null },
      { durationSeconds: 4, description: 'B', shotSize: 'close_up', zoom: 2 },
    ],
    dialogue: { lines: ['一', '二'], anchors: ['S01', 'S02'], voice: '旁白' },
  });
}

test('中文角色名不再直接当 instance_id，而是生成 ASCII 标识', () => {
  const built = build();
  const entry = built.binding.character_map['主角'];
  assert.equal(entry.instance_id, 'actor1');
  assert.match(entry.instance_id, /^[A-Za-z][A-Za-z0-9_]*$/);
});

test('站位撞上 blocking 障碍物时校验必须阻断（引擎编译期同口径）', () => {
  const built = build({ x: 72 });
  const check = validateDirectorPlan({ plan: built.plan, binding: built.binding, timeline: built.timeline, geometry });
  assert.equal(check.status, 'blocked');
  assert.ok(check.findings.some(item => item.code === 'ACTOR_POSITION_BLOCKED'));
});

test('默认站位 x=160 在带障碍物的场景里通过几何校验', () => {
  const built = build();
  const check = validateDirectorPlan({ plan: built.plan, binding: built.binding, timeline: built.timeline, geometry });
  assert.equal(check.findings.filter(item => item.code === 'ACTOR_POSITION_BLOCKED').length, 0);
});

test('move 事件遇到没有 walk 动作的角色要阻断，而不是等到编译期失败', () => {
  const built = build({ assetRef: 'character/sitter@1', move: true });
  const check = validateDirectorPlan({ plan: built.plan, binding: built.binding, timeline: built.timeline, geometry });
  assert.ok(check.findings.some(item => item.code === 'MOVE_ACTION_UNSUPPORTED'));
});

test('move 事件 + 有 walk 动作的角色不报动作缺失', () => {
  const built = build({ move: true });
  const check = validateDirectorPlan({ plan: built.plan, binding: built.binding, timeline: built.timeline, geometry });
  assert.equal(check.findings.filter(item => item.code === 'MOVE_ACTION_UNSUPPORTED').length, 0);
});
