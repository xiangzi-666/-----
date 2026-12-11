/* 无浏览器模拟：验证模拟任务引擎是否会按时完成返工。 */
const store = new Map();
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
  clear: () => store.clear(),
};
globalThis.BroadcastChannel = class {
  constructor() {}
  addEventListener() {}
  postMessage() {}
  close() {}
};

const { getState, loadState } = await import('../../../../../prototypes/workbench-20261209/js/store.js');
const { startRework, tick } = await import('../../../../../prototypes/workbench-20261209/js/engine.js');

loadState();
const s = getState();
const version = s.versions['ver-rainbell-1'];
console.log('VERSION', version?.id, version?.status, version?.planId);
const task = startRework('prj-rainbell', 'ver-rainbell-1', {
  shotId: 'shot-r3', shotNo: 3, title: '门内灯亮', from: 3.8, to: 2.2, instruction: 'test', earlier: true,
});
console.log('TASK', task.id, task.stages.length, task.stages.reduce((n, x) => n + x.durationMs, 0));
for (let i = 0; i < 24; i++) {
  await new Promise(resolve => setTimeout(resolve, 500));
  tick();
  const t = getState().tasks[task.id];
  const v = getState().versions['ver-rainbell-1'];
  console.log((i + 1) * 0.5, t.status, t.currentIndex, v.status, (t.stages.find(x => x.status === 'running') || {}).key);
  if (t.status !== 'running') break;
}
console.log('FINAL', JSON.stringify({ status: getState().tasks[task.id].status, version: getState().versions['ver-rainbell-1'].status, compare: getState().ui.compare }));
