/* 地址栏路由与上下文：刷新后恢复项目 / 版本 / 镜头 */
const KEYS = ['view', 'project', 'plan', 'shot', 'job', 'script', 'task', 'flow', 'at', 'status'];

function parseHash() {
  let raw = location.hash.replace(/^#\/?/, '');
  if (!raw) {
    try { raw = String(localStorage.getItem('wb:last-route') ?? '').replace(/^#\/?/, ''); } catch { raw = ''; }
  }
  const route = { view: 'projects' };
  for (const part of raw.split('&').filter(Boolean)) {
    const [key, value = ''] = part.split('=').map(decodeURIComponent);
    if (KEYS.includes(key) && value !== '') route[key] = value;
  }
  return route;
}

export function hashFor(route) {
  const parts = [`view=${route.view ?? 'projects'}`];
  for (const key of KEYS.slice(1)) if (route[key]) parts.push(`${key}=${encodeURIComponent(route[key])}`);
  return `#/${parts.join('&')}`;
}

let route = parseHash();
const listeners = new Set();

function remember() {
  const hash = hashFor(route);
  try {
    localStorage.setItem('wb:last-route', hash);
    if (route.project) localStorage.setItem(`wb:last-route:${route.project}`, hash);
  } catch { /* 隐私模式下忽略 */ }
}

export function navigate(patch, { push = true } = {}) {
  const next = { ...route, ...patch };
  for (const key of KEYS) if (next[key] == null || next[key] === '') delete next[key];
  if (!patch.project && route.project && next.view !== 'projects' && next.view !== 'tasks' && next.view !== 'review') {
    next.project = route.project;
  }
  const hash = hashFor(next);
  const changedView = next.view !== route.view;
  route = next;
  remember();
  if (push && location.hash !== hash) {
    suppress = true;
    location.hash = hash;
  }
  for (const listener of listeners) listener(route, { changedView });
}

let suppress = false;
function syncFromLocation() {
  if (suppress) { suppress = false; return; }
  const next = parseHash();
  if (hashFor(next) === hashFor(route)) return;
  route = next;
  remember();
  for (const listener of listeners) listener(route, { changedView: true });
}

export function setRouteSilently(patch) {
  navigate(patch, { push: false });
}

/** 仅更新内部 route（不写地址栏），供视图在恢复默认选中时使用 */
export function routeValue() {
  return { ...route };
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function routePatch(patch) {
  Object.assign(route, patch);
  remember();
}

window.addEventListener('hashchange', syncFromLocation);
window.addEventListener('popstate', syncFromLocation);

/* 上下文元数据（供顶栏显示，由视图写入） */
const contextMeta = { projectName: null, planLabel: null, planStatus: null, shotLabel: null };
export function setContextMeta(patch) {
  Object.assign(contextMeta, patch);
}
export function contextMetaValue() {
  return { ...contextMeta };
}

remember();
