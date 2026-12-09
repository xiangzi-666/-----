/* 原型自检：加载页面、收集脚本异常、截取首屏。 */
import { launchChrome, pageTarget, navigate, evaluate, screenshot, waitFor, sleep } from './cdp.mjs';

const PORT = 9232;
const PROFILE = 'E:/抖音流水线/.worktrees/T1-5/.browser-prototype';
const errors = [];
const logs = [];

const { child, port } = await launchChrome({ port: PORT, profile: PROFILE, headless: true });
try {
  const page = await pageTarget(port);
  await page.send('Log.enable');
  page.on('Log.entryAdded', params => {
    logs.push(`log ${params.entry?.level}: ${params.entry?.text} @ ${params.entry?.url || ''}:${params.entry?.lineNumber ?? ''}`);
  });
  page.on('Runtime.exceptionThrown', params => {
    const detail = params.exceptionDetails || {};
    errors.push({
      text: detail.text,
      url: detail.url,
      line: detail.lineNumber,
      column: detail.columnNumber,
      exception: detail.exception?.description,
      stack: detail.stackTrace?.callFrames?.slice(0, 5).map(frame => `${frame.url}:${frame.lineNumber}:${frame.columnNumber}`),
    });
  });
  page.on('Runtime.consoleAPICalled', params => {
    logs.push(`${params.type}: ${params.args?.map(arg => arg.value ?? arg.description ?? '').join(' ')}`);
  });
  await navigate(page, 'http://127.0.0.1:8795/');
  await sleep(1200);
  console.log('TITLE:', await evaluate(page, 'document.title'));
  console.log('APP HTML:', (await evaluate(page, 'document.querySelector("#app")?.innerHTML || "EMPTY"')).slice(0, 600));
  console.log('READY:', await evaluate(page, 'document.readyState'));
  console.log('SCRIPTS:', await evaluate(page, '[...document.querySelectorAll("script")].map(s => s.src).join(" | ")'));
  console.log('RESOURCES:', await evaluate(page, 'performance.getEntriesByType("resource").map(r => `${r.name.split("/").pop()} ${r.responseStatus ?? ""}`).join(" | ")').catch(error => error.message));
  console.log('TABS:', await evaluate(page, 'document.querySelectorAll(".tab").length'));
  console.log('PROJECTS:', await evaluate(page, 'document.querySelectorAll(".project-nav").length'));
  console.log('VIEW:', await evaluate(page, 'document.querySelector(".ws-title")?.textContent'));
  console.log('ERRORS:', JSON.stringify(errors, null, 2));
  console.log('LOGS:', JSON.stringify(logs.slice(0, 30), null, 2));
  await screenshot(page, 'E:/抖音流水线/.worktrees/T1-5/docs/architecture-recovery/evidence/2026-12-09-p1-5/screenshots/proto-check.png');
} finally {
  child.kill();
}
