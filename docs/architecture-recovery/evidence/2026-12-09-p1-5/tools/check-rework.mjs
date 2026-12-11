/* 单点验证：镜头返工任务在浏览器中是否按时间完成。 */
import { launchChrome, pageTarget, navigate, evaluate, screenshot, sleep } from './cdp.mjs';
const { child, port } = await launchChrome({ port: 9237, profile: 'E:/抖音流水线/.worktrees/T1-5/.browser-rework', headless: true });
let page;
try {
  page = await pageTarget(port);
  await navigate(page, 'http://127.0.0.1:8795/');
  await evaluate(page, 'localStorage.clear()');
  await navigate(page, 'http://127.0.0.1:8795/');
  await sleep(700);
  await evaluate(page, `(() => { const items=[...document.querySelectorAll('.shot-item')]; items[2]?.click(); return items.length; })()`);
  await sleep(300);
  await evaluate(page, `(() => { const tabs=[...document.querySelectorAll('[data-action="set-inspector-tab"]')]; const t=tabs.find(n=>n.innerText.includes('镜头属性')); t?.click(); return !!t; })()`);
  await sleep(300);
  await evaluate(page, `(() => { const n=document.querySelector('#rework-input'); if(!n) return false; const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(n,'第三个镜头节奏太慢，将角色走向门口的过程缩短，并让另外一个角色提前进入画面。'); n.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await sleep(300);
  await evaluate(page, `(() => { const b=[...document.querySelectorAll('[data-action="submit-rework"]')].find(n=>n.getClientRects().length); b?.click(); return !!b; })()`);
  await sleep(900);
  console.log('AFTER SUBMIT', await evaluate(page, `(() => { const s=JSON.parse(localStorage.getItem('zhuzhen-workbench-prototype-v1')); return Object.values(s.tasks).filter(t=>t.kind==='rework').map(t=>t.status+':'+t.currentIndex).join(','); })()`));
  for (let i = 0; i < 5; i++) {
    await sleep(1500);
    console.log('T+' + ((i + 1) * 1.5), await evaluate(page, `(() => { const s=JSON.parse(localStorage.getItem('zhuzhen-workbench-prototype-v1')); return Object.values(s.tasks).filter(t=>t.kind==='rework').map(t=>t.status+':'+t.currentIndex).join(',') + ' | ' + Object.values(s.versions).filter(v=>v.status==='plan_review'||v.status==='rework').map(v=>v.status).join(','); })()`));
  }
  await screenshot(page, 'E:/抖音流水线/.worktrees/T1-5/docs/architecture-recovery/evidence/2026-12-09-p1-5/screenshots/check-rework.png');
  await evaluate(page, `(() => { const b=[...document.querySelectorAll('[data-action="accept-child"]')].find(n=>n.getClientRects().length); b?.click(); return !!b; })()`);
  await sleep(500);
  console.log('AFTER ACCEPT', await evaluate(page, `(() => {
    const s=JSON.parse(localStorage.getItem('zhuzhen-workbench-prototype-v1'));
    const v=Object.values(s.versions).find(x=>x.label==='v1.1');
    return JSON.stringify({status:v?.status, plan:s.plans[v?.planId]?.status, productionButton:[...document.querySelectorAll('[data-action="production-start"]')].filter(n=>n.getClientRects().length).length});
  })()`));
} finally {
  page?.close();
  child.kill();
  await sleep(300);
}
