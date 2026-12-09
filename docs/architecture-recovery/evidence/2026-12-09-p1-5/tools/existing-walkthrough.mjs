import { launchChrome, pageTarget, navigate, screenshot, evaluate, sleep } from './cdp.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';

const ROOT = 'E:/抖音流水线/.worktrees/T1-5/docs/architecture-recovery/evidence/2026-12-09-p1-5';
const SHOTS = `${ROOT}/screenshots`;
const PROJECT = '2ff1f6b8-8ffb-4b5c-8ad0-a048bccc6703';

mkdirSync(SHOTS, { recursive: true });
const browser = await launchChrome({
  port: 9231,
  profile: 'E:/抖音流水线/.worktrees/T1-5/.browser-existing',
  url: 'http://127.0.0.1:8787/#/projects',
  headless: true,
});
const page = await pageTarget(9231);
const log = [];
async function snap(name, label) {
  await sleep(1200);
  await screenshot(page, `${SHOTS}/${name}.png`);
  const text = await evaluate(page, `(document.querySelector('#page')?.innerText || document.body.innerText || '').slice(0, 1800)`);
  log.push({ name, label, url: await evaluate(page, 'location.href'), text });
}

await navigate(page, 'http://127.0.0.1:8787/#/projects');
await snap('existing-01-projects', '项目管理页');
await navigate(page, `http://127.0.0.1:8787/#/director?project=${PROJECT}`);
await snap('existing-02-director', '导演工作台');
await navigate(page, `http://127.0.0.1:8787/#/review?project=${PROJECT}`);
await snap('existing-03-review', '审片工作台');
await navigate(page, `http://127.0.0.1:8787/#/runs?project=${PROJECT}`);
await snap('existing-04-runs', '任务中心');

writeFileSync(`${ROOT}/existing-walkthrough-pages.json`, JSON.stringify(log, null, 2));
page.close();
browser.child.kill();
console.log('done', log.map(item => item.name));
