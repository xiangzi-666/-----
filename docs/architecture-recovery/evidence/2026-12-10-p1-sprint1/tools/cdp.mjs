/* 极简 CDP 浏览器驱动：不依赖 npm 包，用于原型验收截图。 */
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

export async function launchChrome({ port = 9225, profile, url = 'about:blank', headless = true } = {}) {
  mkdirSync(dirname(profile), { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-features=Translate,MediaRouter',
    '--window-size=1600,1000',
    '--force-device-scale-factor=1',
  ];
  if (headless) args.push('--headless=new');
  if (url) args.push(url);
  const child = spawn(CHROME, args, { stdio: 'ignore', detached: false });
  const deadline = Date.now() + 12000;
  let version = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      version = await res.json();
      break;
    } catch { await sleep(250); }
  }
  if (!version) throw new Error('Chrome CDP 未启动');
  return { child, port, version };
}

export class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
        else resolve(message.result);
      } else if (message.method) {
        const handlers = this.events.get(message.method) || [];
        for (const handler of handlers) handler(message.params);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 30000);
    });
  }
  on(method, handler) {
    const list = this.events.get(method) || [];
    list.push(handler);
    this.events.set(method, list);
  }
  close() { try { this.ws.close(); } catch { /* noop */ } }
}

export async function pageTarget(port, url = null) {
  if (url) {
    const target = await createTarget(port, url);
    await sleep(500);
    return target;
  }
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find(item => item.type === 'page');
  if (!page) throw new Error('没有 page target');
  return connectTarget(page);
}

export async function createTarget(port, url) {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await res.json();
  await sleep(300);
  return connectTarget(target);
}

async function connectTarget(target) {
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  try { await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch { /* 旧版 Chrome 忽略 */ }
  try { await cdp.send('Page.setWebLifecycleState', { state: 'active' }); } catch { /* 忽略 */ }
  return cdp;
}

export async function evaluate(cdp, expression, { awaitPromise = true } = {}) {
  const result = await cdp.send('Runtime.evaluate', {
    expression, awaitPromise, returnByValue: true, userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(`页面脚本异常: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`);
  }
  return result.result?.value;
}

export async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await waitFor(cdp, 'document.readyState === "complete"', 15000);
}

export async function screenshot(cdp, path) {
  mkdirSync(dirname(path), { recursive: true });
  const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  writeFileSync(path, Buffer.from(result.data, 'base64'));
  return path;
}

export async function waitFor(cdp, expression, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await evaluate(cdp, expression)) return true;
    } catch { /* 页面切换中 */ }
    await sleep(300);
  }
  throw new Error(`等待超时: ${expression}`);
}

export function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

export async function clickText(cdp, text, { exact = false, scope = 'document' } = {}) {
  const expr = `(() => {
    const root = ${scope};
    const nodes = [...root.querySelectorAll('button, a, [role="tab"], [role="button"], label, .tab, .nav-item')];
    const hit = nodes.find(n => {
      const t = (n.innerText || '').trim();
      return ${exact ? 't === ' : 't.includes('}${JSON.stringify(text)});
    });
    if (!hit) return false;
    hit.click();
    return true;
  })()`;
  return evaluate(cdp, expr);
}

export async function clickSelector(cdp, selector) {
  return evaluate(cdp, `(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return false; node.click(); return true; })()`);
}

export async function typeInto(cdp, selector, text) {
  return evaluate(cdp, `(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return false;
    node.focus();
    const setter = Object.getOwnPropertyDescriptor(node.constructor.prototype, 'value')?.set;
    if (setter) setter.call(node, ${JSON.stringify(text)});
    else node.value = ${JSON.stringify(text)};
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

export async function pressKey(cdp, key, code = null, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: code || key, windowsVirtualKeyCode: 0, modifiers });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: code || key, windowsVirtualKeyCode: 0, modifiers });
}

export function cleanup(profile) {
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 2 }); } catch { /* noop */ }
}
