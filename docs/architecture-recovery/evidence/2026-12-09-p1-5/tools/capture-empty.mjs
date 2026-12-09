/* 空态截图：纸鸢尚未提交导演。 */
import { launchChrome, pageTarget, navigate, evaluate, screenshot, sleep, clickText } from './cdp.mjs';
const { child, port } = await launchChrome({ port: 9238, profile: 'E:/抖音流水线/.worktrees/T1-5/.browser-empty', headless: true });
let page;
try {
  page = await pageTarget(port);
  await navigate(page, 'http://127.0.0.1:8795/');
  await evaluate(page, 'localStorage.clear()');
  await navigate(page, 'http://127.0.0.1:8795/');
  await sleep(700);
  const tabClicked = await evaluate(page, `(() => { const tab=[...document.querySelectorAll('.tab')].find(n=>(n.innerText||'').includes('纸鸢')); if(!tab) return false; tab.click(); return true; })()`);
  await sleep(350);
  console.log('TAB CLICK', tabClicked, await evaluate(page, 'document.querySelector(".tab.active .tab-name")?.innerText'));
  const nav = await clickText(page, '导演方案');
  await sleep(400);
  console.log('NAV', nav, await evaluate(page, 'document.querySelector(".ws-title")?.innerText'));
  console.log('STATE', await evaluate(page, 'document.body.innerText.includes("把剧本交给 AI 导演")'));
  await screenshot(page, 'E:/抖音流水线/.worktrees/T1-5/docs/architecture-recovery/evidence/2026-12-09-p1-5/screenshots/flow-e-00-empty.png');
} finally {
  page?.close();
  child.kill();
  await sleep(300);
}
