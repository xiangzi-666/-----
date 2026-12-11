#!/usr/bin/env node
/**
 * 用无头 Chrome + CDP 抓取“模型与 Agent 管理”页面截图（Sprint-4 证据）。
 *
 * 为什么不用普通 --screenshot：豆包 CLI 模型目录在 <details> 里，默认折叠，需要
 * 先展开再整页截图。这里只用只读/展示性操作（展开面板、滚动到顶部），不改业务数据。
 *
 * 用法：node docs/sprint-04-doubao-cli/verify/capture-ui.mjs <url> <输出png> [--open]
 */
import { spawn } from 'node:child_process';
import { writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:8792/#/view=models';
const out = resolve(process.argv[3] ?? 'docs/sprint-04-doubao-cli/evidence/ui-models.png');
const openDetails = process.argv.includes('--open');

const candidates = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const chrome = candidates.find(path => existsSync(path));
if (!chrome) {
  console.error('没有找到 Chrome / Edge，可改用系统自带截图');
  process.exit(2);
}

const port = 9333;
const child = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  `--remote-debugging-port=${port}`, '--window-size=1680,2000', 'about:blank',
], { stdio: 'ignore', detached: false });

const sleep = ms => new Promise(done => setTimeout(done, ms));

async function target() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find(item => item.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* Chrome 还没就绪 */ }
    await sleep(250);
  }
  throw new Error('Chrome 调试端口未就绪');
}

const wsUrl = await target();
const socket = new WebSocket(wsUrl);
let seq = 0;
const pending = new Map();
socket.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  const waiter = pending.get(message.id);
  if (!waiter) return;
  pending.delete(message.id);
  if (message.error) waiter.reject(new Error(message.error.message));
  else waiter.resolve(message.result);
});
await new Promise((ready, failed) => {
  socket.addEventListener('open', ready, { once: true });
  socket.addEventListener('error', () => failed(new Error('CDP 连接失败')), { once: true });
});

function send(method, params = {}) {
  seq += 1;
  const id = seq;
  return new Promise((res, rej) => {
    pending.set(id, { resolve: res, reject: rej });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url });
  await sleep(6000);
  if (openDetails) {
    await send('Runtime.evaluate', {
      expression: `(() => { const d = document.querySelectorAll('details'); d.forEach(item => { item.open = true; }); return d.length; })()`,
      returnByValue: true,
    });
    await sleep(1500);
  }
  const metrics = await send('Runtime.evaluate', {
    expression: `JSON.stringify({ width: document.documentElement.scrollWidth, height: Math.min(document.documentElement.scrollHeight, 12000) })`,
    returnByValue: true,
  });
  const size = JSON.parse(metrics.result.value);
  await send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(JSON.stringify({ ok: true, out, width: size.width, height: size.height, detailsOpened: openDetails }, null, 1));
} finally {
  socket.close();
  child.kill();
}
