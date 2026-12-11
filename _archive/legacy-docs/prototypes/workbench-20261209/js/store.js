/* 原型状态存储：localStorage + BroadcastChannel，仅用于原型演示。 */
import { buildSeedState, harborProjectShell, harborPlan } from './seed.js';
import { layoutPlan } from './layout.js';
import { uid } from './util.js';

const KEY = 'zhuzhen-workbench-prototype-v1';
const CHANNEL = 'zhuzhen-workbench-prototype';
const listeners = new Set();
let channel = null;
let state = null;
let lastRevision = 0;

function freshState() {
  const seed = buildSeedState();
  seed.revision = 1;
  return seed;
}

export function loadState() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.schema === 1) {
        state = parsed;
        lastRevision = parsed.revision || 1;
        return state;
      }
    }
  } catch (error) {
    console.warn('[prototype] 读取本地状态失败，使用种子数据', error);
  }
  state = freshState();
  persist();
  return state;
}

export function getState() {
  if (!state) loadState();
  return state;
}

function persist() {
  if (!state) return;
  state.revision = (state.revision || 0) + 1;
  lastRevision = state.revision;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (error) {
    console.warn('[prototype] 保存失败', error);
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emit(detail = null) {
  for (const fn of listeners) {
    try { fn(state, detail); } catch (error) { console.error(error); }
  }
}

export function mutate(fn, { broadcast = true } = {}) {
  const current = getState();
  const result = fn(current);
  persist();
  emit();
  if (broadcast) post({ type: 'state', revision: current.revision });
  return result;
}

export function replaceState(next) {
  state = next;
  persist();
  emit();
  post({ type: 'state', revision: state.revision });
}

export function resetState() {
  state = freshState();
  persist();
  emit();
  post({ type: 'state', revision: state.revision, reset: true });
}

function post(message) {
  try {
    channel?.postMessage(message);
  } catch (error) { /* BroadcastChannel 不可用时退化为单页 */ }
}

export function initSync() {
  loadState();
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.addEventListener('message', event => {
      const message = event.data || {};
      if (message.type !== 'state') return;
      if ((message.revision || 0) <= lastRevision) return;
      try {
        const raw = localStorage.getItem(KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.schema !== 1) return;
        state = parsed;
        lastRevision = parsed.revision || 0;
        emit(state, { external: true });
      } catch (error) { console.warn(error); }
    });
  } catch (error) {
    console.warn('[prototype] BroadcastChannel 不可用', error);
  }
  return state;
}

/* ----------------------------- 查询与上下文 ----------------------------- */

export const api = {
  get state() { return getState(); },
  project(id) { return getState().projects[id] || null; },
  version(id) { return getState().versions[id] || null; },
  script(id) { return getState().scripts[id] || null; },
  plan(id) { return getState().plans[id] || null; },
  task(id) { return getState().tasks[id] || null; },
  review(id) { return getState().reviews[id] || null; },
  asset(id) { return getState().assets[id] || null; },
  projectVersions(projectId) {
    const project = api.project(projectId);
    if (!project) return [];
    return project.versionIds.map(id => api.version(id)).filter(Boolean);
  },
  versionScript(version) {
    return version?.scriptId ? api.script(version.scriptId) : null;
  },
  versionPlan(version) {
    return version?.planId ? api.plan(version.planId) : null;
  },
  versionLayout(version) {
    const plan = api.versionPlan(version);
    return plan ? layoutPlan(plan) : null;
  },
  projectLayout(projectId, versionId = null) {
    const project = api.project(projectId);
    if (!project) return null;
    const version = versionId ? api.version(versionId)
      : api.version(project.versionIds[project.versionIds.length - 1]);
    return api.versionLayout(version);
  },
  projectTaskIds(projectId) {
    const project = api.project(projectId);
    return project ? project.taskIds.filter(id => getState().tasks[id]).slice().reverse() : [];
  },
  tasksForProject(projectId) {
    return api.projectTaskIds(projectId).map(id => api.task(id));
  },
  allTasks() {
    return Object.values(getState().tasks).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },
  activeTab() {
    const s = getState();
    return s.ui.tabs.find(tab => tab.id === s.ui.activeTabId) || s.ui.tabs[0] || null;
  },
  activeProject() {
    const tab = api.activeTab();
    return tab?.projectId ? api.project(tab.projectId) : null;
  },
  activeVersion() {
    const tab = api.activeTab();
    if (!tab?.projectId) return null;
    const project = api.project(tab.projectId);
    if (!project) return null;
    if (tab.versionId && api.version(tab.versionId)) return api.version(tab.versionId);
    return api.version(project.versionIds[project.versionIds.length - 1]);
  },
  policy(projectId = null) {
    const project = projectId ? api.project(projectId) : api.activeProject();
    return project?.subtitlePolicy || { mode: 'full', rationale: '' };
  },
};

export function tabLabel(tab, s = getState()) {
  const viewLabels = {
    creative: '创作台', script: '剧本', director: '导演方案', review: '审片',
    assets: '本项目素材', release: '发布确认', production: '生产监控',
    library: '作品库', assetlib: '素材库', evolution: '能力进化', schedule: '计划与自动制作',
    models: '模型与角色', diagnostics: '运行诊断',
  };
  const project = tab.projectId ? s.projects[tab.projectId] : null;
  const label = project ? `${project.short || project.name} · ${viewLabels[tab.view] || '工作区'}` : (viewLabels[tab.view] || '工作区');
  return label;
}

export function openTab(patch) {
  const s = getState();
  const current = api.activeTab();
  const next = { ...(current || {}), ...patch };
  if (!next.id) next.id = uid('tab');
  const existing = s.ui.tabs.find(tab => tab.projectId && tab.projectId === next.projectId && tab.view === next.view);
  if (existing && existing.id !== s.ui.activeTabId) {
    s.ui.activeTabId = existing.id;
  } else {
    // 不同项目 / 全局视图新开标签，避免覆盖当前项目上下文
    next.id = uid('tab');
    s.ui.tabs.push(next);
    s.ui.activeTabId = next.id;
  }
  persist();
  emit();
  post({ type: 'state', revision: s.revision });
  return api.activeTab();
}

export function switchTab(tabId) {
  mutate(s => { s.ui.activeTabId = tabId; });
}

export function closeTab(tabId) {
  mutate(s => {
    const index = s.ui.tabs.findIndex(tab => tab.id === tabId);
    if (index < 0) return;
    s.ui.tabs.splice(index, 1);
    if (!s.ui.tabs.length) {
      s.ui.tabs.push({ id: uid('tab'), view: 'library', projectId: null, versionId: null, shotId: null });
    }
    if (s.ui.activeTabId === tabId) {
      s.ui.activeTabId = s.ui.tabs[Math.max(0, index - 1)].id;
    }
  });
}

export function updateActiveTab(patch) {
  mutate(s => {
    const tab = s.ui.tabs.find(item => item.id === s.ui.activeTabId);
    if (tab) Object.assign(tab, patch);
  });
}

export function ensureHarbor() {
  const s = getState();
  if (s.projects['prj-harbor']) return s.projects['prj-harbor'];
  const bundle = harborProjectShell();
  s.projects[bundle.project.id] = bundle.project;
  s.versions[bundle.version.id] = bundle.version;
  s.scripts[bundle.script.id] = bundle.script;
  s.activity[bundle.project.id] = [];
  persist();
  emit();
  post({ type: 'state', revision: s.revision });
  return bundle.project;
}

export function createHarborForFlow() {
  ensureHarbor();
  const s = getState();
  s.projects['prj-harbor'].source = '新建作品（流程 A）';
  const draft = s.scripts['scr-harbor-1'];
  if (draft) {
    draft.status = 'draft';
    draft.createdAt = new Date().toISOString();
  }
  const version = s.versions['ver-harbor-1'];
  version.status = 'script';
  version.createdAt = new Date().toISOString();
  version.summary = '新建 · 剧本草稿';
  openTab({ view: 'script', projectId: 'prj-harbor', versionId: 'ver-harbor-1', shotId: null });
  return s.projects['prj-harbor'];
}

export function attachHarborPlan(versionId, plan) {
  mutate(s => {
    const version = s.versions[versionId];
    if (!version) return;
    s.plans[plan.id] = plan;
    version.planId = plan.id;
    version.status = 'plan_review';
    version.summary = 'AI 导演已完成 · 方案待确认';
    const project = s.projects[version.projectId];
    if (project && !project.versionIds.includes(versionId)) project.versionIds.push(versionId);
  });
}

export function updateVersion(versionId, patch) {
  mutate(s => {
    const version = s.versions[versionId];
    if (version) Object.assign(version, patch);
  });
}

export function addTask(task) {
  mutate(s => {
    s.tasks[task.id] = task;
    const project = s.projects[task.projectId];
    if (project && !project.taskIds.includes(task.id)) project.taskIds.unshift(task.id);
    const version = s.versions[task.versionId];
    if (version) {
      if (version.statusBeforeTask === undefined) version.statusBeforeTask = version.status;
      version.taskId = task.id;
    }
  });
}

export function removeTask(taskId) {
  mutate(s => {
    delete s.tasks[taskId];
    for (const project of Object.values(s.projects)) {
      project.taskIds = project.taskIds.filter(id => id !== taskId);
    }
  });
}

export function logActivity(projectId, text, tone = 'neutral') {
  mutate(s => {
    if (!s.activity[projectId]) s.activity[projectId] = [];
    s.activity[projectId].unshift({ id: uid('act'), at: new Date().toISOString(), text, tone });
    s.activity[projectId] = s.activity[projectId].slice(0, 40);
  });
}

export function saveScriptDraft(scriptId, lines, policy) {
  mutate(s => {
    const script = s.scripts[scriptId];
    if (!script) return;
    script.lines = lines;
    script.updatedAt = new Date().toISOString();
    const project = s.projects[script.projectId];
    if (project && policy) project.subtitlePolicy = policy;
  });
}

export function setPolicy(projectId, policy) {
  mutate(s => {
    const project = s.projects[projectId];
    if (project) project.subtitlePolicy = { ...policy };
  });
}

export { harborPlan, uid };
