// 界面入口取证：新分支服务（生产库副本）打开模型页，确认执行适配器区与状态文案渲染。
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome, pageTarget, navigate, screenshot, waitFor, evaluate, sleep } from './cdp.mjs';

const base = process.env.SMOKE_BASE ?? 'http://127.0.0.1:18994';
const outDir = process.env.OUT_DIR ?? '.';
const profile = join(outDir, '.browser-profile');

const chrome = await launchChrome({ port: 9231, profile, headless: true });
try {
  const cdp = await pageTarget(chrome.port, `${base}/#/models`);
  await navigate(cdp, `${base}/#/models`);
  await waitFor(cdp, 'document.body.innerText.includes("执行适配器")', 20000);
  await sleep(800);
  const text = await evaluate(cdp, `(() => {
    const cards = [...document.querySelectorAll('.card')];
    const target = cards.find(card => card.innerText.includes('执行适配器'));
    return target ? target.innerText : document.body.innerText.slice(0, 2000);
  })()`);
  // 截「执行适配器」卡片本身，而不是默认视口——卡片在页面下方，视口截图看不到。
  await evaluate(cdp, `(() => {
    const cards = [...document.querySelectorAll('.card')];
    const target = cards.find(card => card.innerText.includes('执行适配器'));
    if (target) target.scrollIntoView({ block: 'start' });
    return true;
  })()`);
  await sleep(600);
  const rect = await evaluate(cdp, `(() => {
    const cards = [...document.querySelectorAll('.card')];
    const target = cards.find(card => card.innerText.includes('执行适配器'));
    if (!target) return null;
    const r = target.getBoundingClientRect();
    return { x: Math.max(0, r.x + window.scrollX - 8), y: Math.max(0, r.y + window.scrollY - 8), width: r.width + 16, height: r.height + 16 };
  })()`);
  if (rect) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...rect, scale: 1 } });
    writeFileSync(join(outDir, 'screenshots', 'models-execution-adapters.png'), Buffer.from(shot.data, 'base64'));
  } else {
    await screenshot(cdp, join(outDir, 'screenshots', 'models-execution-adapters.png'));
  }
  const rows = String(text).split('\n').map(line => line.trim()).filter(Boolean);
  writeFileSync(join(outDir, 'ui-models-adapters.txt'), rows.join('\n'));
  console.log(JSON.stringify({ ok: true, lines: rows.length, sample: rows.slice(0, 12) }, null, 2));
  cdp.close();
} finally {
  if (chrome?.child) { try { chrome.child.kill(); } catch { /* noop */ } }
}
