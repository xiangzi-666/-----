/* 原型入口：装配四层上下文外壳、标签、任务托盘和播放循环。 */
import { el, icon, fmtTime, clamp, statusLabel } from './util.js';
import {
  loadState, subscribe, getState, api, tabLabel,
} from './store.js';
import { activeContext, displayPlanFor } from './viewmodel.js';
import { tick, onEngine, taskProgress, currentStage } from './engine.js';
import { playback } from './playback.js';
import { dispatch, updatePlayButtons } from './actions.js';
import { notify, setToastRoot } from './feedback.js';
import { buildOverlay, overlayKey } from './overlays.js';
import { taskRow, statusChip, versionTree, chip, btn } from './components.js';
import { renderCreative } from './views/creative.js';
import { renderScript } from './views/script.js';
import { renderDirector } from './views/director.js';
import { renderReview } from './views/review.js';
import { renderProduction } from './views/production.js';
import { renderAssets } from './views/assets.js';
import { renderRelease } from './views/release.js';
import { renderLibrary } from './views/library.js';
import { renderAssetLib } from './views/assetlib.js';
import { renderSchedule } from './views/schedule.js';
import { renderEvolution } from './views/evolution.js';
import { renderModels } from './views/models.js';
import { renderDiagnostics } from './views/diagnostics.js';
import { renderFrame } from './scene.js';
import { findShotAt } from './layout.js';
import { timeframe } from './viewmodel.js';

const VIEW_ICONS = {
  creative: 'play', script: 'task', director: 'layers', review: 'check', production: 'sliders',
  assets: 'folder', release: 'arrow', library: 'folder', assetlib: 'folder',
  schedule: 'clock', evolution: 'history', models: 'sliders', diagnostics: 'sliders',
};
const TASK_KIND_LABEL = {
  director: '导演创作', rework: '镜头返工', production: '正式生产', voice: '配音补跑', topic: '选题草案',
};

const GLOBAL_VIEWS = [
  ['library', '作品库'],
  ['assetlib', '素材库'],
  ['schedule', '计划与自动制作'],
  ['evolution', '能力进化'],
  ['models', '模型与角色'],
  ['diagnostics', '运行诊断'],
];

let appRoot = null;
let overlayRoot = null;
const completedNotices = new Set();
let currentOverlayKey = null;
let lastFrame = performance.now();

loadState();
installShell();
subscribe(() => renderApp());
onEngine(handleEngineEvent);
renderApp();
setInterval(() => { tick(); }, 300);
setInterval(() => tickUI(), 120);
requestAnimationFrame(() => tickUI());

function installShell() {
  const root = document.querySelector('#app');
  if (!root) throw new Error('缺少 #app');
  root.replaceChildren();
  appRoot = el('div', { class: 'app-root-inner' });
  overlayRoot = el('div', { id: 'overlay-root' });
  const toastRoot = el('div', { id: 'toast-root' });
  root.append(appRoot, overlayRoot, toastRoot);
  setToastRoot(toastRoot);
  window.addEventListener('prototype-close-modal', () => dispatch('close-modal'));
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('click', onClickAction);
}

function onClickAction(event) {
  const node = event.target.closest?.('[data-action]');
  if (!node) return;
  if (node.tagName === 'BUTTON' && node.disabled) return;
  const action = node.dataset.action;
  const data = { ...node.dataset };
  // HTML 属性大小写不敏感，data-versionId 会变成 dataset.versionid；补齐 dispatch 需要的驼峰键。
  Object.assign(data, {
    versionId: data.versionId ?? data.versionid,
    taskId: data.taskId ?? data.taskid,
    projectId: data.projectId ?? data.projectid,
    tabId: data.tabId ?? data.tabid,
    shotId: data.shotId ?? data.shotid,
    lineId: data.lineId ?? data.lineid,
    commentId: data.commentId ?? data.commentid,
  });
  if (action === 'version-menu' || action === 'step-second') {
    dispatch(action, data, { currentTarget: node, shiftKey: event.shiftKey });
    return;
  }
  dispatch(action, data, event);
}

/* ----------------------------- 外壳 ----------------------------- */

function renderApp() {
  const s = getState();
  const tab = api.activeTab();
  const view = tab?.view || 'library';
  const ctx = activeContext();
  const plan = view === 'creative' ? displayPlanFor(ctx, s.ui) : ctx.plan;
  syncPlayback(view, plan, ctx);
  const viewResult = renderView(view, ctx, s.ui);
  const shell = el('div', { class: 'uk-shell' },
    topbar(s, tab, ctx),
    tabsBar(s, tab),
    el('div', { class: `shell ${viewResult.inspector ? '' : 'no-inspector'}` },
      rail(s, tab, ctx),
      el('main', { class: 'main', id: 'main-view' }, viewResult.main),
      viewResult.inspector || null,
    ),
    statusbar(ctx, view),
  );
  appRoot.replaceChildren(shell);
  if (s.ui.taskDrawer) appRoot.append(taskDrawer());
  renderOverlay(s.ui.modal, ctx);
  tickUI();
}

function topbar(s, tab, ctx) {
  const allTasks = api.allTasks();
  const running = allTasks.filter(task => ['running', 'queued'].includes(task.status)).length;
  const attention = allTasks.filter(task => ['failed', 'partial', 'cancelled', 'needs_review'].includes(task.status)).length;
  const taskCount = running + attention;
  return el('header', { class: 'topbar' },
    el('div', { class: 'brand' },
      el('div', { class: 'logo' }, ...Array.from({ length: 8 }, () => el('i'))),
      el('div', { class: 'wordmark' }, '逐帧'),
      el('div', { class: 'brand-sub' }, 'AI 动画工作台'),
    ),
    el('div', { class: 'topbar-sep' }),
    el('button', { class: 'project-switch', type: 'button', 'data-action': 'nav-view', 'data-view': 'library' },
      el('span', { class: 'pdot' }),
      el('span', {}, ctx.project ? ctx.project.name : '所有作品'),
      icon('chevron', 11),
    ),
    el('span', { class: 'mock-badge' }, '原型 · 模拟数据'),
    el('div', { class: 'topbar-right' },
      el('button', { class: 'icon-button', type: 'button', 'data-action': 'open-command', title: '命令面板（Ctrl+K）' },
        icon('sliders', 14), el('span', { class: 'small' }, '命令'), el('span', { class: 'kbd' }, '⌘K'),
      ),
      el('button', { class: `icon-button task-button ${s.ui.taskDrawer ? 'active' : ''}`, type: 'button', 'data-action': 'toggle-task-drawer', title: `任务托盘（T）· ${taskCount} 项` },
        icon('task', 14), el('span', { class: 'small' }, '任务'),
        el('span', { class: `task-badge ${taskCount ? '' : 'quiet'}` }, String(taskCount)),
      ),
      el('button', { class: 'icon-button', type: 'button', 'data-action': 'open-guide', title: '验收导览' }, icon('info', 14), el('span', { class: 'small' }, '导览')),
      el('div', { class: 'topbar-sep' }),
      el('div', { class: 'avatar', title: '本地原型用户' }, '你'),
    ),
  );
}

function tabsBar(s, tab) {
  return el('div', { class: 'tabbar' },
    ...s.ui.tabs.map(item => el('button', {
      class: `tab ${item.id === tab?.id ? 'active' : ''}`, type: 'button', 'data-action': 'switch-tab', 'data-tab-id': item.id,
    },
      el('span', { class: 'tab-dot' }),
      el('span', { class: 'tab-name' }, tabLabel(item, s)),
      el('button', { class: 'tab-close', type: 'button', 'data-action': 'close-tab', 'data-tab-id': item.id, 'aria-label': '关闭标签' }, '×'),
    )),
    el('button', { class: 'tab-add', type: 'button', 'data-action': 'open-new-work', title: '新建作品' }, icon('plus', 14)),
    el('div', { class: 'grow' }),
    el('button', { class: 'tabbar-action', type: 'button', 'data-action': 'open-guide' }, '五条流程'),
  );
}

function rail(s, tab, ctx) {
  const projects = Object.values(s.projects).filter(project => !project.archived);
  const activeProject = ctx.project;
  return el('aside', { class: 'rail' },
    el('div', { class: 'rail-project' },
      el('div', { class: 'rp-label' }, '当前上下文'),
      el('div', { class: 'rp-name' }, activeProject ? activeProject.name : '所有作品'),
      el('div', { class: 'rp-meta' },
        activeProject ? chip(ctx.version?.label || '—', 'muted') : chip('跨项目', 'muted'),
        activeProject ? chip(`${activeProject.targetDuration}s`, 'muted') : null,
        activeProject ? chip(activeProject.aspect, 'muted') : null,
      ),
    ),
    el('div', { class: 'rail-scroll' },
      el('div', { class: 'nav-group' },
        el('div', { class: 'nav-group-title' }, '项目'),
        ...projects.map(project => projectNav(project, ctx)),
      ),
      activeProject ? el('div', { class: 'nav-group' },
        el('div', { class: 'nav-group-title' }, '创作版本'),
        ...api.projectVersions(activeProject.id).reverse().map(version => el('button', {
          class: `version-item ${version.id === ctx.version?.id ? 'active' : ''}`, type: 'button',
          'data-action': 'switch-version', 'data-version-id': version.id,
        },
          el('div', { class: 'vi-top' }, el('span', { class: 'vi-label' }, version.label), statusChip(version.status, { dot: false })),
          el('div', { class: 'vi-sub' }, version.summary || ''),
        )),
      ) : null,
      el('div', { class: 'nav-group' },
        el('div', { class: 'nav-group-title' }, '工作区'),
        navItem('creative', '创作台', ctx, 'play'),
        navItem('script', '剧本', ctx, 'task'),
        navItem('director', '导演方案', ctx, 'layers'),
        navItem('production', '生产监控', ctx, 'sliders'),
        navItem('review', '审片', ctx, 'check'),
        navItem('assets', '本项目素材', ctx, 'folder'),
        navItem('release', '发布确认', ctx, 'arrow'),
      ),
      el('div', { class: 'nav-group' },
        el('div', { class: 'nav-group-title' }, '全局'),
        ...GLOBAL_VIEWS.map(([view, label]) => navItem(view, label, ctx, VIEW_ICONS[view] || 'folder')),
      ),
    ),
    el('div', { class: 'rail-foot' },
      btn('验收导览', { variant: 'ghost', size: 'small', action: 'open-guide', iconName: 'info' }),
      btn('重置', { variant: 'ghost', size: 'small', action: 'reset-prototype', iconName: 'trash' }),
    ),
  );
}

function projectNav(project, ctx) {
  const version = api.projectVersions(project.id).slice(-1)[0];
  const running = api.tasksForProject(project.id).some(task => ['running', 'queued'].includes(task.status));
  return el('button', {
    class: `nav-item project-nav ${project.id === ctx.project?.id ? 'active' : ''}`, type: 'button',
    'data-action': 'open-project', 'data-project-id': project.id,
    title: project.logline,
  },
    el('span', { class: 'project-color', style: { background: project.palette?.[3] || project.palette?.[0] || '#8a867f' } }),
    el('span', { class: 'proj-name' }, project.name),
    running ? el('span', { class: 'nav-dot pulse' }) : el('span', { class: 'nav-badge' }, version?.label || '—'),
  );
}

function navItem(view, label, ctx, iconName) {
  const active = ctx.tab?.view === view;
  return el('button', {
    class: `nav-item ${active ? 'active' : ''} ${['evolution', 'schedule', 'models'].includes(view) ? 'reserved' : ''}`,
    type: 'button', 'data-action': 'nav-view', 'data-view': view,
  },
    icon(iconName, 14),
    el('span', {}, label),
    ['evolution', 'schedule'].includes(view) ? el('span', { class: 'nav-badge' }, '预留') : null,
  );
}

function statusbar(ctx, view) {
  const task = ctx.task;
  const ctxParts = [
    ctx.project ? ctx.project.name : '所有作品',
    ctx.version ? ctx.version.label : null,
    ctx.plan?.shots?.length ? `${ctx.plan.shots.length} 镜` : null,
    task ? `任务 · ${TASK_KIND_LABEL[task.kind] || '执行任务'}` : null,
  ].filter(Boolean);
  return el('footer', { class: 'statusbar' },
    el('div', { class: 'crumbs' }, ...ctxParts.flatMap((part, index) => [index ? el('span', { class: 'slash' }, '/') : null, el('span', {}, part)])),
    el('div', { class: 'status-right' },
      el('span', { class: 'autosave' }, el('span', { class: 'dot' }), '本地已保存'),
      el('span', { class: 'mono' }, 'localStorage'),
      el('span', {}, '原型 · 不连接生产 API'),
    ),
  );
}

/* ----------------------------- 任务托盘 ----------------------------- */

function taskDrawer() {
  const tasks = api.allTasks();
  const running = tasks.filter(task => ['running', 'queued'].includes(task.status));
  const attention = tasks.filter(task => ['failed', 'partial', 'cancelled', 'needs_review'].includes(task.status));
  return el('div', { class: 'overlay right drawer-overlay', 'data-overlay': 'task-drawer' },
    el('aside', { class: 'task-drawer' },
      el('div', { class: 'task-drawer-head' },
        el('div', {}, el('div', { class: 'block-title' }, '任务托盘'), el('div', { class: 'hint' }, '跨项目后台任务，独立排队与失败')),
        el('span', { class: 'grow' }),
        el('button', { class: 'icon-button', type: 'button', 'data-action': 'toggle-task-drawer' }, icon('close', 14)),
      ),
      el('div', { class: 'task-drawer-body' },
        el('div', { class: 'drawer-section' },
          el('div', { class: 'drawer-section-head' }, el('span', {}, '进行中'), chip(`${running.length}`, 'running')),
          ...(running.length ? running.map(task => drawerTask(task)) : [el('div', { class: 'hint' }, '没有正在运行的任务。')]),
        ),
        el('div', { class: 'drawer-section' },
          el('div', { class: 'drawer-section-head' }, el('span', {}, '需要处理'), chip(`${attention.length}`, attention.length ? 'warn' : 'muted')),
          ...(attention.length ? attention.map(task => drawerTask(task)) : [el('div', { class: 'hint' }, '没有待处理任务。')]),
        ),
        el('div', { class: 'drawer-section' },
          el('div', { class: 'drawer-section-head' }, el('span', {}, '最近完成'), chip('', 'muted')),
          ...tasks.filter(task => ['done', 'approved'].includes(task.status)).slice(0, 6).map(task => drawerTask(task)),
        ),
        el('div', { class: 'drawer-foot' }, '任务进度按真实时间推进；切换标签页不会中断。'),
      ),
    ),
  );
}

function drawerTask(task) {
  const project = api.project(task.projectId);
  return el('div', { class: 'drawer-task', 'data-action': 'open-task', 'data-task-id': task.id },
    el('div', { class: 'dt-head' },
      statusChip(task.status, { dot: false }),
      el('span', { class: 'dt-project' }, project?.name || '未关联项目'),
      el('span', { class: 'grow' }),
    ),
    el('div', { class: 'dt-title' }, task.title),
    ['running', 'queued'].includes(task.status) ? el('div', { class: 'dt-progress' },
      el('div', { class: 'progress-bar' }, el('i', { style: { width: `${taskProgress(task)}%` }, 'data-task-progress': task.id })),
      el('span', { class: 'progress-num' }, `${taskProgress(task)}%`),
    ) : null,
    el('div', { class: 'dt-foot' },
      el('span', { class: 'hint' }, currentStage(task)?.label || statusLabel(task.status)),
      ['failed', 'partial'].includes(task.status) ? el('span', { class: 'dt-link' }, '处理') : null,
    ),
  );
}

/* ----------------------------- 渲染路由 ----------------------------- */

function renderView(view, ctx, ui) {
  switch (view) {
    case 'creative': return renderCreative(ctx, ui);
    case 'script': return renderScript(ctx, ui);
    case 'director': return renderDirector(ctx, ui);
    case 'review': return renderReview(ctx, ui);
    case 'production': return renderProduction(ctx, ui);
    case 'assets': return renderAssets(ctx);
    case 'release': return renderRelease(ctx);
    case 'library': return { main: renderLibrary(), inspector: null };
    case 'assetlib': return { main: renderAssetLib(ui), inspector: null };
    case 'schedule': return { main: renderSchedule(), inspector: null };
    case 'evolution': return { main: renderEvolution(), inspector: null };
    case 'models': return { main: renderModels(), inspector: null };
    case 'diagnostics': return { main: renderDiagnostics(), inspector: null };
    default: return { main: el('div', { class: 'global-view' }, '未知页面'), inspector: null };
  }
}

function renderOverlay(modal, ctx) {
  const key = overlayKey(modal);
  if (key === currentOverlayKey) return;
  currentOverlayKey = key;
  overlayRoot.replaceChildren();
  if (!modal) return;
  const overlay = buildOverlay(modal, ctx);
  if (overlay) overlayRoot.append(overlay);
}

/* ----------------------------- 播放与时钟 ----------------------------- */

function syncPlayback(view, plan, ctx) {
  if (view === 'creative' && plan) {
    if (playback.planId !== plan.id) {
      playback.planId = plan.id;
      playback.time = clamp(playback.time, 0, plan.total);
    }
    playback.versionId = ctx.version?.id || null;
    playback.final = false;
  } else if (view === 'review' && plan) {
    if (!playback.final || playback.versionId !== ctx.version?.id || playback.planId !== plan.id) {
      playback.time = 0;
    }
    playback.planId = plan.id;
    playback.versionId = ctx.version?.id || null;
    playback.final = true;
  } else {
    playback.playing = false;
    playback.final = false;
  }
}

function tickUI() {
  const now = performance.now();
  const delta = Math.max(0, (now - lastFrame) / 1000);
  lastFrame = now;
  const s = getState();
  const tab = api.activeTab();
  const view = tab?.view;
  const ctx = activeContext();
  const plan = view === 'creative' ? displayPlanFor(ctx, s.ui) : ctx.plan;
  if (playback.playing && plan && (view === 'creative' || view === 'review')) {
    playback.time += delta;
    if (playback.time >= plan.total) {
      if (playback.loop) playback.time = 0;
      else { playback.time = plan.total; playback.playing = false; updatePlayButtons(); }
    }
  }
  if (plan && (view === 'creative' || view === 'review')) {
    const canvas = view === 'review' ? document.querySelector('#review-canvas') : document.querySelector('#player-canvas');
    if (canvas) {
      const shot = findShotAt(plan, playback.time);
      renderFrame(canvas, { plan, shot, time: playback.time, final: view === 'review' });
      updateSubtitle(plan, view);
      updateShotTag(plan, view);
      updatePlayhead(plan);
    }
  }
  updateTimes(plan);
  updateTaskBars();
  updatePlayButtons();
}

function updateSubtitle(plan, view) {
  const nodes = document.querySelectorAll('.js-subtitle');
  if (!nodes.length) return;
  const cues = timeframe(plan, 'auto');
  const cue = cues.find(item => playback.time >= item.start && playback.time < item.end && item.text);
  const text = cue && playback.showSubtitles ? cue.text : '';
  for (const node of nodes) {
    node.innerHTML = '';
    if (text) node.append(el('span', {}, text));
  }
}

function updateShotTag(plan, view) {
  if (view !== 'creative') return;
  const shot = findShotAt(plan, playback.time);
  const tag = document.querySelector('.js-shot-tag');
  if (tag && shot) tag.textContent = `SHOT ${String(shot.no).padStart(2, '0')} · ${shot.size}`;
  document.querySelectorAll('.js-shot-item').forEach(item => {
    item.classList.toggle('active', item.dataset.shotId === shot?.id);
  });
}

function updatePlayhead(plan) {
  const ratio = plan.total ? clamp(playback.time / plan.total, 0, 1) : 0;
  document.querySelectorAll('.js-playhead').forEach(node => { node.style.left = `${ratio * 100}%`; });
  document.querySelectorAll('.js-time-head').forEach(node => { node.textContent = `${fmtTime(playback.time)} / ${fmtTime(plan.total)}`; });
}

function updateTimes(plan) {
  document.querySelectorAll('.js-time-current').forEach(node => { node.textContent = fmtTime(playback.time); });
  if (plan) document.querySelectorAll('.js-time-current').forEach(node => { node.textContent = fmtTime(Math.min(playback.time, plan.total)); });
}

function updateTaskBars() {
  document.querySelectorAll('[data-task-progress]').forEach(node => {
    const task = api.task(node.dataset.taskProgress);
    if (!task) return;
    const value = taskProgress(task);
    node.style.width = `${value}%`;
    const parent = node.closest('.monitor-progress, .dt-progress, .task-row');
    parent?.querySelector('.progress-num')?.replaceChildren(String(value) + '%');
  });
}

/* ----------------------------- 键盘 ----------------------------- */

function onKeyDown(event) {
  const target = event.target;
  const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
  if (event.key === 'Escape') {
    const s = getState();
    if (s.ui.modal) { dispatch('close-modal'); return; }
    if (s.ui.taskDrawer) { dispatch('toggle-task-drawer'); return; }
    if (s.ui.compare) { dispatch('back-parent'); return; }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    dispatch('open-command');
    return;
  }
  if (typing) return;
  const s = getState();
  const view = api.activeTab()?.view;
  if (event.key === ' ' && !event.repeat) {
    if (view === 'creative' || view === 'review') { event.preventDefault(); dispatch('play-pause'); }
    return;
  }
  if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && (view === 'creative' || view === 'review')) {
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? -1 : 1;
    dispatch(event.shiftKey ? 'step-seconds' : direction < 0 ? 'step-back' : 'step-fwd', { seconds: direction });
    return;
  }
  if (/^[1-9]$/.test(event.key) && (view === 'creative' || view === 'review')) {
    event.preventDefault();
    dispatch('jump-shot', { index: Number(event.key) - 1 });
    return;
  }
  if (event.key.toLowerCase() === 's') { dispatch('toggle-subs'); return; }
  if (event.key.toLowerCase() === 'g') { dispatch('toggle-safe'); return; }
  if (event.key.toLowerCase() === 'r') { document.querySelector('#rework-input')?.focus(); return; }
  if (event.key.toLowerCase() === 't') { dispatch('toggle-task-drawer'); return; }
  if (event.key === '?') { dispatch('open-shortcuts'); return; }
}

/* ----------------------------- 引擎事件 ----------------------------- */

function handleEngineEvent(event) {
  if (event.type === 'task-complete' && event.kind === 'rework') {
    const s = getState();
    const tab = api.activeTab();
    const task = api.task(event.taskId);
    if (task && !completedNotices.has(`rework:${task.id}`) && tab?.versionId === task.versionId) {
      const version = api.version(task.versionId);
      if (version?.parentId) {
        completedNotices.add(`rework:${task.id}`);
        setTimeout(() => {
          dispatch('nav-view', { view: 'creative' });
        }, 120);
        notifyCompare(version);
      }
    }
  }
  if (event.type === 'task-complete' && event.reviewReady) {
    const task = api.task(event.taskId);
    if (task && !completedNotices.has(`review:${task.id}`)) {
      completedNotices.add(`review:${task.id}`);
      setTimeout(() => notifyReview(task), 200);
    }
  }
}

function notifyCompare(version) {
  notify('镜头级返工已完成。可以左右切换查看修改前后。', { tone: 'ok' });
}

function notifyReview(task) {
  notify('成片已生成。技术质检通过，等待你审片。', { tone: 'ok' });
}
