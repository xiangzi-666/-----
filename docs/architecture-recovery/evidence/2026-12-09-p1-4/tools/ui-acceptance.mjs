/* T1-4 浏览器验收：新增供应商→测试连接→同步→选择模型→能力探测→角色绑定→保存→刷新复核。 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, pageTarget, navigate, evaluate, screenshot, waitFor, cleanup, sleep } from './cdp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'screenshots');
mkdirSync(out, { recursive: true });
const base = process.env.STUDIO_UI ?? 'http://127.0.0.1:8899';
const profile = join(here, '..', 'chrome-profile');
const chrome = await launchChrome({ port: 9231, profile, url: `${base}/#models`, headless: true });
const cdp = await pageTarget(9231);
const errors = [];
cdp.on('Runtime.exceptionThrown', event => errors.push(event.exceptionDetails?.text ?? 'runtime exception'));
cdp.on('Runtime.consoleAPICalled', event => {
  if (event.type === 'error') errors.push((event.args ?? []).map(arg => arg.value ?? arg.description ?? '').join(' '));
});

const waitText = (text, timeout = 15000) => waitFor(cdp, `document.body.innerText.includes(${JSON.stringify(text)})`, timeout);
const notice = () => evaluate(cdp, 'document.querySelector("#notice")?.textContent ?? ""');
const cardExpr = name => `[...document.querySelectorAll('section.card')].find(card => card.querySelector('h3, h2')?.textContent.trim() === ${JSON.stringify(name)})`;
const clickInCard = (name, text) => evaluate(cdp, `(() => {
  const card = ${cardExpr(name)};
  if (!card) return 'no-card';
  const hit = [...card.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(text)});
  if (!hit) return 'no-button';
  hit.click();
  return 'ok';
})()`);
const fillInCard = (name, selector, value) => evaluate(cdp, `(() => {
  const card = ${cardExpr(name)};
  const node = card?.querySelector(${JSON.stringify(selector)});
  if (!node) return false;
  const setter = Object.getOwnPropertyDescriptor(node.constructor.prototype, 'value')?.set;
  if (setter) setter.call(node, ${JSON.stringify(value)}); else node.value = ${JSON.stringify(value)};
  node.dispatchEvent(new Event('input', { bubbles: true }));
  node.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);
const submitInCard = name => evaluate(cdp, `(() => {
  const card = ${cardExpr(name)};
  const hit = card?.querySelector('button[type="submit"]');
  if (!hit) return false;
  hit.click();
  return true;
})()`);
const scrollTo = text => evaluate(cdp, `(() => {
  const card = [...document.querySelectorAll('section.card')].find(item => item.innerText.includes(${JSON.stringify(text)}));
  card?.scrollIntoView({ block: 'start' });
  return Boolean(card);
})()`);

try {
  await waitText('模型与 Agent 管理', 15000);
  await waitText('新增供应商', 15000);

  const addCard = '新增供应商';
  await fillInCard(addCard, 'input[name="name"]', 'UI验收供应商');
  await fillInCard(addCard, 'input[name="baseUrl"]', 'http://127.0.0.1:8901/v1');
  await submitInCard(addCard);
  await waitText('UI验收供应商', 15000);
  await waitFor(cdp, `${cardExpr('UI验收供应商')} !== undefined`, 15000);
  await screenshot(cdp, join(out, '01-provider-added.png'));

  await clickInCard('UI验收供应商', '测试连接');
  await waitFor(cdp, `document.body.innerText.includes('连接正常')`, 15000);
  await sleep(300);
  await screenshot(cdp, join(out, '02-connection-ok.png'));

  await clickInCard('UI验收供应商', '同步模型目录');
  await waitText('同步完成：新增 1 个', 15000);
  await waitFor(cdp, `${cardExpr('ui-model')} !== undefined`, 15000);
  await screenshot(cdp, join(out, '03-model-synced.png'));

  await clickInCard('ui-model', '探测全部能力');
  await waitText('能力探测完成', 20000);
  await waitFor(cdp, `${cardExpr('ui-model')}?.innerText.includes('实测支持')`, 15000);
  await scrollTo('模型目录、能力与探测状态');
  await screenshot(cdp, join(out, '04-model-probed.png'));

  await fillInCard('ui-model', 'select[name="role"]', 'reviewer');
  await submitInCard('ui-model');
  await waitText('模型配置已保存', 15000);
  await waitFor(cdp, `[...document.querySelectorAll('section.card')].some(card => card.innerText.includes('导演方案复核 Agent') && card.querySelector('select[aria-label="绑定 导演方案复核 Agent"]'))`, 15000);

  await evaluate(cdp, `(() => {
    const card = [...document.querySelectorAll('section.card')].find(item => item.querySelector('h3')?.textContent.trim() === '导演方案复核 Agent');
    const select = card.querySelector('select[aria-label="绑定 导演方案复核 Agent"]');
    const option = [...select.options].find(item => item.textContent.includes('ui-model'));
    if (!option) return false;
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await evaluate(cdp, `(() => {
    const card = [...document.querySelectorAll('section.card')].find(item => item.querySelector('h3')?.textContent.trim() === '导演方案复核 Agent');
    const hit = [...card.querySelectorAll('button')].find(button => button.textContent.trim() === '保存绑定');
    hit?.click();
    return Boolean(hit);
  })()`);
  await waitText('角色绑定已保存', 15000);
  await waitFor(cdp, `[...document.querySelectorAll('section.card')].some(card => card.innerText.includes('导演方案复核 Agent') && card.innerText.includes('当前：ui-model'))`, 15000);
  await scrollTo('业务角色绑定');
  await screenshot(cdp, join(out, '05-binding-saved.png'));

  await navigate(cdp, `${base}/#models`);
  await waitText('模型与 Agent 管理', 15000);
  await waitFor(cdp, `[...document.querySelectorAll('section.card')].some(card => card.innerText.includes('导演方案复核 Agent') && card.innerText.includes('当前：ui-model'))`, 15000);
  const state = await evaluate(cdp, `(() => ({
    binding: [...document.querySelectorAll('section.card')].find(item => item.querySelector('h3')?.textContent.trim() === '导演方案复核 Agent')?.innerText ?? '',
    provider: [...document.querySelectorAll('section.card')].find(item => item.querySelector('h3')?.textContent.trim() === 'UI验收供应商')?.innerText ?? '',
    model: [...document.querySelectorAll('section.card')].find(item => item.querySelector('h3')?.textContent.trim() === 'ui-model')?.innerText ?? '',
    notice: document.querySelector('#notice')?.textContent ?? ''
  }))()`);
  await scrollTo('业务角色绑定');
  await screenshot(cdp, join(out, '06-refreshed.png'));

  const result = {
    ok: state.binding.includes('当前：ui-model') && state.provider.includes('连接正常') && state.model.includes('实测支持'),
    binding: state.binding.split('\n').slice(0, 4),
    provider: state.provider.split('\n').slice(0, 5),
    model: state.model.split('\n').slice(0, 5),
    notice: state.notice,
    consoleErrors: errors,
  };
  console.log(JSON.stringify(result, null, 2));
  writeFileSync(join(out, 'ui-acceptance.json'), JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 2;
  if (errors.length) process.exitCode = 3;
} finally {
  cdp.close();
  chrome.child.kill();
  await sleep(600);
  cleanup(profile);
}
