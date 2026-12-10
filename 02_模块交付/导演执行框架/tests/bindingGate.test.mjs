import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertBindingCompilable, Sprint1Error } from '../runner/sprint1Runner.mjs';

function binding(overrides = {}) {
  return {
    schema: 'plan-binding/1',
    scene_map: { '月台': 'scene/platform_dusk@1' },
    character_map: { '邮差': { ref: 'character/pilot_scout@1', position: { x: 102, y: 139 }, facing: 'right' } },
    prop_map: { '信件': { ref: 'prop/button_l@1', position: { x: 193, y: 139 }, state: 'idle' } },
    camera_map: { S01: [{ start: 0, duration: 120, action: 'fixed' }] },
    event_map: { S01: [{ type: 'move', start_frame: 0, duration_frames: 120, subject: 'courier' }] },
    transition_map: { S01: 'cut' },
    unbound: [],
    ...overrides,
  };
}

test('正常 binding 通过闸门', () => {
  assert.deepEqual(assertBindingCompilable(binding()), { ok: true, unbound: 0 });
});

test('unbound 非空时拒绝编译（错误资产引用不会被带进 IR）', () => {
  assert.throws(() => assertBindingCompilable(binding({ unbound: [{ key: '信件', kind: 'prop', reason: 'no asset' }] })), (error) => {
    assert.equal(error.code, 'BINDING_UNBOUND');
    assert.equal(error.detail.length, 1);
    return true;
  });
});

test('schema 不对、机位 cue 缺失字段/空数组、有事件无机位都会被拦下', () => {
  assert.throws(() => assertBindingCompilable(binding({ schema: 'plan-binding/2' })), /plan-binding\/1/);
  assert.throws(() => assertBindingCompilable(binding({ camera_map: { S01: [{ action: 'fixed' }] } })), /start\/duration/);
  assert.throws(() => assertBindingCompilable(binding({ camera_map: { S01: [{ start: -1, duration: 10 }] } })), /非法/);
  assert.throws(() => assertBindingCompilable(binding({ camera_map: { S01: [] } })), /非空数组/);
  assert.throws(
    () => assertBindingCompilable(binding({ camera_map: {}, event_map: { S02: [{ type: 'move', start_frame: 0, duration_frames: 10 }] } })),
    /空镜头/,
  );
});

test('转场非硬切时应由编译器拒绝——这里验证 binding 放行、语义交给编译器', () => {
  // transition_map 的取值域属于 dsl-compiler（只支持“硬切”），主仓 runner 不重复实现，
  // 但必须保证不会因为本地放过而静默改写成硬切。
  const doc = binding({ transition_map: { S01: '叠化' } });
  assert.equal(assertBindingCompilable(doc).ok, true);
  assert.equal(doc.transition_map.S01, '叠化');
});
