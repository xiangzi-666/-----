/* 全局页面走查截图：作品库、素材库、定时策划、能力进化、模型与角色、运行诊断。 */
import { launchChrome, pageTarget, navigate, evaluate, screenshot, sleep } from './cdp.mjs';
const { child, port } = await launchChrome({ port: 9239, profile: 'E:/抖音流水线/.worktrees/T1-5/.browser-global', headless: true });
let page;
try {
  page = await pageTarget(port);
  await navigate(page, 'http://127.0.0.1:8795/');
  await evaluate(page, 'localStorage.clear()');
  await navigate(page, 'http://127.0.0.1:8795/');
  await sleep(800);
  const views = [
    ['library', 'global-library'],
    ['assetlib', 'global-assets'],
    ['schedule', 'global-schedule'],
    ['evolution', 'global-evolution'],
    ['models', 'global-models'],
    ['diagnostics', 'global-diagnostics'],
  ];
  for (const [view, name] of views) {
    const ok = await evaluate(page, `(() => { const n=document.querySelector('[data-action="nav-view"][data-view="${view}"]'); if(!n) return false; n.click(); return true; })()`);
    await sleep(350);
    console.log(view, ok, await evaluate(page, 'document.querySelector(".ws-title")?.innerText'));
    await screenshot(page, `E:/抖音流水线/.worktrees/T1-5/docs/architecture-recovery/evidence/2026-12-09-p1-5/screenshots/${name}.png`);
  }
} finally {
  page?.close();
  child.kill();
  await sleep(300);
}
