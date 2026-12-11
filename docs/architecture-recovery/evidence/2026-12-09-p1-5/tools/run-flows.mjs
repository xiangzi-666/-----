/* 五条核心流程的浏览器走查：真实点击、真实等待模拟任务、逐步截图。 */
import { launchChrome, pageTarget, navigate, evaluate, screenshot, waitFor, sleep, clickText, pressKey } from './cdp.mjs';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const PORT = Number.parseInt(process.env.P1_CDP_PORT ?? '9234', 10);
// 默认落在本文件所在证据目录；集成复跑时用环境变量指到本轮证据目录，避免覆盖历史截图。
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = process.env.P1_SHOTS_DIR ?? resolve(HERE, '..', 'screenshots');
const FLOW_OUT = process.env.P1_FLOW_OUT ?? resolve(SHOTS, '..', 'flow-run.json');
const PROFILE = process.env.P1_BROWSER_PROFILE ?? resolve(HERE, '..', '..', '..', '..', '.browser-flows');
const FLOW_URL = process.env.P1_FLOW_URL ?? 'http://127.0.0.1:8795/';
const errors = [];
const steps = [];

const { child, port } = await launchChrome({ port: PORT, profile: PROFILE, headless: true });
const page = await pageTarget(port);
page.on('Runtime.exceptionThrown', params => {
  const d = params.exceptionDetails || {};
  errors.push(`${d.url}:${d.lineNumber}:${d.columnNumber} ${d.exception?.description || d.text}`);
});

async function shot(name) {
  const path = `${SHOTS}/${name}.png`;
  await screenshot(page, path);
  steps.push({ name, path, at: new Date().toISOString() });
  console.log('SHOT', name);
}
async function act(action, label = action) {
  const ok = await evaluate(page, `(() => {
    const nodes = [...document.querySelectorAll('[data-action="${action}"]')];
    const node = nodes.find(n => !n.disabled && n.getClientRects().length);
    if (!node) return false;
    node.click();
    return true;
  })()`);
  if (!ok) throw new Error(`动作不可点击: ${action} (${label})`);
  console.log('CLICK', action, label);
  await sleep(350);
}
async function fill(selector, value) {
  const ok = await evaluate(page, `(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return false;
    const proto = node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : node.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(node, ${JSON.stringify(value)}); else node.value = ${JSON.stringify(value)};
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`输入框不存在: ${selector}`);
  await sleep(150);
}
async function waitText(text, timeout = 15000) {
  await waitFor(page, `document.body.innerText.includes(${JSON.stringify(text)})`, timeout);
}
async function waitTaskDone(timeout = 30000) {
  await waitFor(page, `(() => {
    const drawer = document.querySelector('.task-drawer, .drawer');
    return document.body.innerText.includes('人工终审') || document.body.innerText.includes('等待你审片') || document.body.innerText.includes('任务已完成');
  })()`, timeout);
}
async function nav(text) {
  let ok = await clickText(page, text, { scope: "document.querySelector('.rail')" });
  if (!ok) ok = await clickText(page, text);
  if (!ok) throw new Error(`导航项不存在: ${text}`);
  await sleep(450);
  console.log('NAV', text);
}

try {
  await navigate(page, FLOW_URL);
  await evaluate(page, 'localStorage.clear()');
  await navigate(page, FLOW_URL);
  await waitFor(page, 'document.querySelector(".uk-shell") !== null', 15000);
  await sleep(500);
  await shot('flow-00-start');

  /* ---------- A 新建作品 ---------- */
  await act('open-new-work', '新建作品');
  await waitText('先说清楚要拍什么');
  await shot('flow-a-01-new-work');
  await fill('#nw-title', '雾港来信（走查）');
  await fill('#nw-direction', '雾港来信：一个邮差在雾里寻找一封没有地址的信。灯塔亮起时，收信人还在等。');
  await fill('#nw-duration', '18');
  await act('create-work', '建立剧本工作区');
  await waitText('剧本工作区');
  await sleep(500);
  await shot('flow-a-02-script');
  const scriptView = await evaluate(page, 'document.querySelector(".ws-title")?.textContent');
  console.log('SCRIPT VIEW', scriptView);

  /* ---------- B AI 导演 ---------- */
  await act('submit-director', '提交 AI 导演');
  await sleep(700);
  await shot('flow-b-01-director-running');
  console.log('DIRECTOR RUNNING', await evaluate(page, 'document.querySelector(".ws-title")?.textContent'));
  console.log('STAGES', await evaluate(page, '[...document.querySelectorAll(".rail-stage")].length'));
  await sleep(8500);
  await waitText('确认方案，进入预演', 12000);
  await shot('flow-b-02-director-ready');
  console.log('DIRECTOR READY TEXT', (await evaluate(page, 'document.body.innerText')).includes('确认方案，进入预演'));
  await act('confirm-plan', '确认方案');
  await sleep(400);
  await shot('flow-b-03-plan-confirmed');

  /* ---------- C 镜头级返工 ---------- */
  await nav('创作台');
  await sleep(400);
  await evaluate(page, '(() => { const items=[...document.querySelectorAll(".shot-item")]; items[2]?.click(); return items.length; })()');
  await sleep(400);
  await nav('镜头属性');
  await sleep(300);
  await shot('flow-c-01-select-shot');
  await fill('#rework-input', '第三个镜头节奏太慢，将角色走向门口的过程缩短，并让另外一个角色提前进入画面。');
  await sleep(350);
  await shot('flow-c-02-scope-preview');
  await act('submit-rework', '提交返工');
  await sleep(600);
  await shot('flow-c-03-rework-running');
  await sleep(5600);
  await waitFor(page, 'document.body.innerText.includes("修改前")', 12000);
  await shot('flow-c-04-compare');
  console.log('COMPARE', await evaluate(page, 'document.body.innerText.includes("修改前")'));
  await act('accept-child', '保留子版本');
  await sleep(400);
  await shot('flow-c-05-accepted');

  /* ---------- D 正式生产与审片 ---------- */
  await act('production-start', '开始正式生产');
  await sleep(300);
  await shot('flow-d-01-production-confirm');
  await act('confirm-production', '确认生产');
  await sleep(700);
  await shot('flow-d-02-production-running');
  await sleep(20500);
  await waitText('技术质检通过，等待人工审片', 12000);
  await shot('flow-d-03-production-ready');
  await nav('进入审片');
  await sleep(400);
  await shot('flow-d-04-review');
  const timepoint = await evaluate(page, `(() => {
    const tracks = document.querySelector('.review-timeline .tracks');
    if (!tracks) return null;
    const rect = tracks.getBoundingClientRect();
    const event = { bubbles: true, clientX: rect.left + rect.width * 0.55, clientY: rect.top + 20 };
    for (const type of ['pointerdown', 'pointerup']) tracks.dispatchEvent(new PointerEvent(type, event));
    return document.querySelector('.review-timeline .js-time-head')?.innerText || null;
  })()`);
  console.log('SEEK', timepoint);
  await sleep(250);
  await shot('flow-d-04b-at-timepoint');
  await fill('#comment-text', '结尾收信人的停顿可以再长半秒，让情绪落下来。');
  await act('add-comment', '添加意见');
  await sleep(300);
  await shot('flow-d-05-review-comment');
  await act('approve-review', '通过并要求发布');
  await sleep(400);
  await shot('flow-d-06-approved');
  await nav('去发布确认');
  await sleep(400);
  await shot('flow-d-07-release');

  /* ---------- E 空态、失败、取消、恢复 ---------- */
  const openProject = async projectId => {
    const ok = await evaluate(page, `(() => {
      const node = document.querySelector('[data-action="open-project"][data-project-id="${projectId}"]');
      if (!node) return false;
      node.click();
      return true;
    })()`);
    await sleep(500);
    console.log('OPEN PROJECT', projectId, ok);
  };
  await openProject('prj-kite');
  await evaluate(page, "document.querySelector('#toast-root')?.replaceChildren()");
  await nav('导演方案');
  await sleep(300);
  await shot('flow-e-00-empty');
  await openProject('prj-workshop');
  await shot('flow-e-01-partial');
  await act('toggle-task-drawer', '任务托盘');
  await sleep(300);
  await shot('flow-e-02-task-drawer');
  await evaluate(page, `(() => { const row = [...document.querySelectorAll('[data-action="open-task"]')].find(n => (n.innerText||'').includes('拾光者的房间')); row?.click(); return !!row; })()`);
  await sleep(350);
  await shot('flow-e-03-partial-detail');
  await act('retry-voice', '仅重跑配音');
  await sleep(500);
  await shot('flow-e-04-voice-running');
  await act('cancel-task', '取消配音任务');
  await sleep(350);
  await shot('flow-e-05-cancelled');
  await act('resume-task', '从断点继续');
  await sleep(500);
  await shot('flow-e-06-resumed');
  await sleep(8000);
  await shot('flow-e-07-recovered');

  await act('close-modal', '关闭任务详情');
  const drawerOpen = await evaluate(page, '!!document.querySelector(".task-drawer")');
  if (!drawerOpen) await act('toggle-task-drawer', '任务托盘');
  await sleep(250);
  await evaluate(page, `(() => { const row = [...document.querySelectorAll('[data-action="open-task"]')].find(n => (n.innerText||'').includes('递表动作')); row?.click(); return !!row; })()`);
  await sleep(350);
  await shot('flow-e-08-failed');
  await act('retry-workshop', '改为放在桌上重试');
  await sleep(500);
  await shot('flow-e-09-retry-running');
  await sleep(6500);
  await waitText('任务已完成', 8000);
  await shot('flow-e-10-retried');

  writeFileSync(FLOW_OUT, JSON.stringify({ steps, errors, shots: SHOTS, url: FLOW_URL }, null, 2));
  console.log('ERRORS', JSON.stringify(errors, null, 2));
} catch (error) {
  console.error('WALKTHROUGH FAILED:', error.message);
  console.log('BODY:', (await evaluate(page, 'document.body.innerText')).slice(0, 600));
  console.log('ERRORS', errors);
  await shot('flow-failure');
  writeFileSync(FLOW_OUT, JSON.stringify({ steps, errors, failure: error.message, shots: SHOTS, url: FLOW_URL }, null, 2));
  process.exitCode = 1;
} finally {
  page.close();
  child.kill();
  await sleep(400);
}
