import { launchChrome, pageTarget, navigate, evaluate, sleep } from './cdp.mjs';
const { child, port } = await launchChrome({ port: 9235, profile: 'E:/抖音流水线/.worktrees/T1-5/.browser-flows', headless: true });
const page = await pageTarget(port);
await navigate(page, 'http://127.0.0.1:8795/');
await sleep(800);
console.log(await evaluate(page, `(() => {
  const raw = localStorage.getItem('zhuzhen-workbench-prototype-v1');
  if (!raw) return 'NO STATE';
  const s = JSON.parse(raw);
  return JSON.stringify(Object.values(s.tasks).map(t => ({id:t.id,kind:t.kind,status:t.status,idx:t.currentIndex,stages:t.stages.map(x=>({k:x.key,s:x.status,d:x.durationMs,start:x.startedAt})),meta:t.meta})), null, 2);
})()`));
child.kill();
