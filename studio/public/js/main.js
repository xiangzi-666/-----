/* 工作台入口：导航、上下文条、后端状态、视图分发 */
import { api, ApiError } from './api.js';
import { element, toast, fmtTime, muted, statePanel, pill } from './ui.js';
import { navigate, subscribe, routeValue, setContextMeta, contextMetaValue, hashFor } from './store.js';

import { projectsView } from './views/projects.js';
import { workbenchView } from './views/workbench.js';
import { assetsView } from './views/assets.js';
import { tasksView } from './views/tasks.js';
import { directorView } from './views/director.js';
import { reviewView } from './views/review.js';
import { modelsView } from './views/models.js';
import { settingsView } from './views/settings.js';

const pages = {
  projects: { render: projectsView, title: '项目管理' },
  workbench: { render: workbenchView, title: '创作工作区', wide: true },
  assets: { render: assetsView, title: '资产库' },
  tasks: { render: tasksView, title: '任务中心', wide: true },
  director: { render: directorView, title: '导演任务', wide: true },
  review: { render: reviewView, title: '审片中心', wide: true },
  models: { render: modelsView, title: '模型与系统设置' },
  settings: { render: settingsView, title: '系统设置' },
};

const mainView = document.querySelector('#view');
let pageVersion = 0;
let activeController = null;
const timers = new Set();

export function schedule(callback, ms) {
  const id = setTimeout(() => {
    timers.delete(id);
    callback();
  }, ms);
  timers.add(id);
}

export function clearTimers() {
  for (const id of timers) clearTimeout(id);
  timers.clear();
}

/* ---------------- 顶栏上下文 ---------------- */

function renderContext() {
  const meta = contextMetaValue();
  const node = document.querySelector('#context');
  const route = routeValue();
  const items = [
    route.project ? element('span', { class: 'ctx-item' }, `项目：${meta.projectName ?? route.project.slice(0, 8)}`) : null,
    route.plan ? element('span', { class: 'ctx-sep' }, '·') : null,
    route.plan ? element('span', { class: 'ctx-item' }, `创作版本：${meta.planLabel ?? route.plan.slice(0, 8)}${meta.planStatus ? `（${meta.planStatus}）` : ''}`) : null,
    route.shot ? element('span', { class: 'ctx-sep' }, '·') : null,
    route.shot ? element('span', { class: 'ctx-item' }, `镜头：${route.shot}`) : null,
    route.job ? element('span', { class: 'ctx-sep' }, '·') : null,
    route.job ? element('span', { class: 'ctx-item' }, `任务：${route.job.slice(0, 8)}`) : null,
    !route.project && !route.plan ? element('span', { class: 'ctx-item muted' }, '未选择项目 — 在“项目”页新建或打开') : null,
  ].filter(Boolean);
  node.replaceChildren(...items);
}

/* ---------------- 后端状态与任务徽标 ---------------- */

let backendDown = false;

async function pollBackend() {
  const node = document.querySelector('#backend');
  try {
    const health = await api('/api/health');
    const ready = health.filter(item => item.ready).length;
    const notConfigured = health.filter(item => item.state === 'not_configured').length;
    backendDown = false;
    node.dataset.state = ready ? 'ok' : (health.every(item => item.state === 'not_configured') ? 'degraded' : 'ok');
    node.textContent = `后端服务 ${ready}/${health.length} 就绪${notConfigured ? ` · ${notConfigured} 项未配置` : ''}`;
  } catch (error) {
    backendDown = true;
    node.dataset.state = 'down';
    node.textContent = '后端不可用';
  }
}

async function pollTasks() {
  const badge = document.querySelector('#task-badge');
  if (backendDown) { badge.hidden = true; return; }
  try {
    const jobs = await api('/api/jobs');
    const active = jobs.filter(job => ['queued', 'running'].includes(job.status)).length;
    badge.hidden = !active;
    badge.textContent = active ? `后台任务 ${active}` : '';
  } catch { badge.hidden = true; }
}

document.querySelector('#task-badge').addEventListener('click', () => navigate({ view: 'tasks' }));

/* ---------------- 导航 ---------------- */

for (const item of document.querySelectorAll('.nav-item')) {
  item.addEventListener('click', () => {
    const view = item.dataset.view;
    const route = routeValue();
    const keep = { view };
    for (const key of ['project', 'plan', 'shot', 'script']) if (route[key] && view !== 'projects') keep[key] = route[key];
    navigate(keep);
  });
}

function syncNav(view) {
  for (const item of document.querySelectorAll('.nav-item')) {
    item.setAttribute('aria-current', item.dataset.view === view ? 'page' : 'false');
  }
}

/* ---------------- 渲染 ---------------- */

async function draw() {
  const version = ++pageVersion;
  if (activeController) activeController.abort();
  const controller = new AbortController();
  activeController = controller;
  clearTimers();
  const route = routeValue();
  const page = pages[route.view] ?? pages.projects;
  document.title = `${page.title} · 像素动画创作工作台`;
  syncNav(route.view);
  mainView.className = `main-view${page.wide ? ' wide' : ''}`;
  mainView.replaceChildren(statePanel('loading', '加载中…', `${page.title}数据正在读取。`));
  try {
    const content = await page.render({ route, signal: controller.signal, version, rerender: draw, schedule });
    if (version === pageVersion && !controller.signal.aborted) mainView.replaceChildren(content);
  } catch (error) {
    if (controller.signal.aborted || version !== pageVersion) return;
    if (error instanceof ApiError && (error.code === 'NETWORK' || error.code === 'BACKEND_UNAVAILABLE')) {
      mainView.replaceChildren(statePanel('error', '后端服务不可用', error.message, [
        element('button', { class: 'primary', onclick: () => draw() }, '重试'),
      ]));
    } else {
      mainView.replaceChildren(statePanel('error', '页面加载失败', error.message, [
        element('button', { class: 'primary', onclick: () => draw() }, '重试'),
      ]));
    }
  }
}

subscribe((route) => {
  renderContext();
  draw();
});

/* 启动 */
renderContext();
draw();
pollBackend();
pollTasks();
setInterval(pollBackend, 12000);
setInterval(pollTasks, 6000);

/* 首次进入：把地址栏补成规范化 hash */
if (!location.hash) history.replaceState(null, '', hashFor(routeValue()));
