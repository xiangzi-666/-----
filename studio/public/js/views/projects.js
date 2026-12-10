/* 项目管理：新建、打开历史项目、查看创作进度 */
import { api } from '../api.js';
import { element, button, pill, card, field, input, area, form, submit, muted, group, statePanel, fmtDate, stageOf, statusLabel, toast } from '../ui.js';
import { navigate, routeValue, setContextMeta } from '../store.js';

export async function projectsView(ctx) {
  let summary = null;
  let usingState = true;
  try {
    summary = await api('/api/state/projects', undefined, ctx.signal);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    if (error?.code === 'BACKEND_UNAVAILABLE' || error?.code === 'NETWORK') throw error;
    if (error?.status === 503 || error?.code === 'STATE_DISABLED') usingState = false;
    else summary = null;
  }
  const projects = summary?.projects ?? await api('/api/projects', undefined, ctx.signal).catch(error => {
    if (error?.code === 'BACKEND_UNAVAILABLE' || error?.code === 'NETWORK') throw error;
    return [];
  });

  const create = card(
    element('h2', {}, '新建项目'),
    muted('项目是创作的最外层容器：先建项目，再写剧本、建创作版本（导演方案）、进入制作。'),
    form(submit('创建项目'), async data => {
      const name = String(data.get('name') ?? '').trim();
      if (!name) throw new Error('请填写项目名称');
      const created = await api('/api/projects', { name, brief: String(data.get('brief') ?? '').trim() });
      setContextMeta({ projectName: created.name, planLabel: null, planStatus: null, shotLabel: null });
      navigate({ view: 'workbench', project: created.id, plan: null, shot: null, job: null, script: null });
      toast(`项目「${created.name}」已创建`);
    },
      field('项目名称', input('name', { required: true, maxlength: '120', placeholder: '例如：站台信号灯物语' })),
      field('创作要求 / 简介（可选）', area('brief', '', 3))));

  const list = element('div', { class: 'table-list' });
  for (const project of projects) {
    list.append(projectCard(project, usingState));
  }
  if (!projects.length) {
    list.append(statePanel('empty', '还没有项目', '先创建第一个动画项目，然后进入创作工作区开始写剧本。'));
  }

  return element('div', { class: 'stack' },
    create,
    card(element('h2', {}, usingState ? '项目列表' : '项目列表（状态读模型未启用，使用兼容接口）'), list));
}

function projectCard(project, usingState) {
  const activeVersionId = project.activeVersionId ?? null;
  const countLine = usingState
    ? `剧本 ${project.scriptCount ?? 0} · 创作版本 ${project.versionCount ?? 0} · 任务 ${project.jobCount ?? 0} · 可发布成片 ${project.releasableCount ?? 0}`
    : `剧本 ${project.scripts?.length ?? 0} · 方案 ${project.plans?.length ?? 0}`;
  const latestJob = (project.jobs ?? [])[0] ?? null;
  let lastRoute = null;
  try { lastRoute = localStorage.getItem(`wb:last-route:${project.id}`); } catch { lastRoute = null; }

  return card(
    element('div', { class: 'row' },
      element('h3', {}, project.name ?? project.id),
      project.status ? pill(projectStatusLabel(project.status), statusTone(project.status)) : null,
      project.archived ? pill('已归档', 'neutral') : null,
      element('span', { class: 'spacer' }),
      lastRoute ? element('a', { class: 'muted', href: lastRoute }, '继续上次位置') : null),
    project.brief ? muted(project.brief) : null,
    muted(countLine),
    activeVersionId && usingState ? muted(`当前创作版本：${activeVersionId.slice(0, 12)}…`) : null,
    latestJob ? element('div', { class: 'row' },
      pill(`${statusLabel[latestJob.status] ?? latestJob.status} · ${stageOf(latestJob).text}`, latestJob.status === 'succeeded' ? 'ok' : ['failed', 'interrupted'].includes(latestJob.status) ? 'danger' : 'info'),
      muted(`最近任务 · ${fmtDate(latestJob.created ?? latestJob.updated)}`)) : null,
    group(
      button('打开创作工作区', () => {
        setContextMeta({ projectName: project.name });
        navigate({ view: 'workbench', project: project.id, plan: activeVersionId ?? null, shot: null, job: null, script: null });
      }, 'primary'),
      latestJob ? button('查看任务详情', () => navigate({ view: 'tasks', project: project.id, job: latestJob.id })) : null));
}

function projectStatusLabel(status) {
  const labels = {
    draft: '草稿', scripting: '编写剧本', planning: '等待方案', producing: '制作中',
    review_pending: '待审片', needs_review: '待审片', releasable: '可发布', released: '已发布',
    archived: '已归档', blocked: '受阻', failed: '失败', partial: '部分完成', approved: '已确认',
  };
  return labels[status] ?? status;
}

function statusTone(status) {
  if (['releasable', 'released'].includes(status)) return 'ok';
  if (['blocked', 'failed'].includes(status)) return 'danger';
  if (['producing', 'scripting', 'planning'].includes(status)) return 'info';
  if (['review_pending', 'draft'].includes(status)) return 'warn';
  return 'neutral';
}
