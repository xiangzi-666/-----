/* 视图数据整理：把状态转换为视图需要的上下文。 */
import { api } from './store.js';
import { layoutPlan, cueList, requiredLineStats, findShotAt, shotById } from './layout.js';

export function activeContext() {
  const tab = api.activeTab();
  const project = tab?.projectId ? api.project(tab.projectId) : null;
  const version = tab?.projectId ? api.activeVersion() : null;
  const script = version?.scriptId ? api.script(version.scriptId) : null;
  const rawPlan = version?.planId ? api.plan(version.planId) : null;
  const plan = rawPlan ? layoutPlan(rawPlan) : null;
  const policy = project?.subtitlePolicy || { mode: 'full', rationale: '' };
  const review = version?.reviewId ? api.review(version.reviewId) : null;
  const task = version?.taskId ? api.task(version.taskId) : null;
  return { tab, project, version, script, plan, policy, review, task };
}

export function displayPlanFor(ctx, ui = {}) {
  if (ui.compare && ui.compareSide === 'before' && ctx.version?.parentId) {
    const parentVersion = api.version(ctx.version.parentId);
    const parentPlan = parentVersion?.planId ? api.plan(parentVersion.planId) : null;
    if (parentPlan) return layoutPlan(parentPlan);
  }
  return ctx.plan;
}

export function timeframe(plan, mode = 'auto') {
  if (!plan) return [];
  let resolved = mode;
  if (mode === 'auto') {
    const project = api.project(plan.projectId);
    resolved = project?.subtitlePolicy?.mode || 'full';
  }
  return cueList(plan, resolved);
}

export function statsFor(plan, policy) {
  return requiredLineStats(plan, policy);
}

export function selectedShot(plan, shotId, time = null) {
  if (!plan) return null;
  if (shotId) {
    const shot = shotById(plan, shotId);
    if (shot) return shot;
  }
  if (time !== null) return findShotAt(plan, time);
  return plan.shots[0] || null;
}

export function versionTask(version, kind = null, state = null) {
  if (!version?.taskId) return null;
  const task = api.task(version.taskId);
  if (!task) return null;
  if (kind && task.kind !== kind) return null;
  if (state && task.status !== state) return null;
  return task;
}

export function latestTask(projectId, kind = null) {
  const tasks = api.tasksForProject(projectId);
  return tasks.find(task => !kind || task.kind === kind) || null;
}

export function reviewComments(review) {
  return review?.comments || [];
}

export function versionChildren(projectId, versionId) {
  return api.projectVersions(projectId).filter(version => version.parentId === versionId);
}

export function planLinesForShot(plan, shotId) {
  return plan?.lines?.filter(line => line.shotId === shotId) || [];
}

export function planEventsForShot(plan, shotId) {
  return plan?.events?.filter(event => event.shotId === shotId) || [];
}

export function scenesForPlan(plan) {
  return [...new Set(plan?.shots?.map(shot => shot.sceneKey || plan.sceneKey) || [])];
}

export function assetsUsed(plan) {
  const ids = new Set(plan?.assetRefs?.map(ref => ref.id) || []);
  for (const shot of plan?.shots || []) for (const id of shot.assets || []) ids.add(id);
  return [...ids].map(id => api.asset(id)).filter(Boolean);
}

export function statusText(version) {
  if (!version) return '—';
  return version.summary || '';
}
