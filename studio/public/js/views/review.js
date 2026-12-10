/* 审片中心：直接嵌入 AI-2 审片台（时间点批注 / 镜头返工 / 父子版本 / 手动导出），保留独立窗口入口 */
import { api } from '../api.js';
import { element, button, pill, card, muted, statePanel, shortId, fmtDate } from '../ui.js';
import { navigate, routeValue, setContextMeta, setRouteSilently } from '../store.js';
import { mountReviewDesk } from '../../review/mount.js';

export async function reviewView(ctx) {
  const route = routeValue();
  const [projects, jobs] = await Promise.all([
    api('/api/projects', undefined, ctx.signal),
    api('/api/jobs', undefined, ctx.signal),
  ]);

  const project = projects.find(item => item.id === route.project) ?? projects[0] ?? null;
  if (project && project.id !== route.project) setRouteSilently({ project: project.id });
  if (project) setContextMeta({ projectName: project.name });

  const scoped = project ? jobs.filter(job => job.input?.projectId === project.id) : jobs;
  const reviewable = scoped.filter(job => job.stages?.compose?.status === 'succeeded');
  const job = reviewable.find(item => item.id === route.job) ?? reviewable[0] ?? null;
  if (job && job.id !== route.job) setRouteSilently({ job: job.id });

  const projectSelect = element('select', { 'aria-label': '选择项目' },
    ...projects.map(item => element('option', { value: item.id, selected: item.id === project?.id }, item.name)));
  projectSelect.addEventListener('change', () => navigate({ view: 'review', project: projectSelect.value, job: null }));

  const jobSelect = element('select', { 'aria-label': '选择待审任务' },
    ...(reviewable.length
      ? reviewable.map(item => element('option', { value: item.id, selected: item.id === job?.id },
        `${(item.input?.brief || '未命名任务').slice(0, 22)} · ${shortId(item.id, 8)} · ${fmtDate(item.created)}`))
      : [element('option', { value: '' }, '没有已完成合成的任务')]));
  jobSelect.disabled = !reviewable.length;
  jobSelect.addEventListener('change', () => {
    if (!jobSelect.value) return;
    navigate({ view: 'review', project: project?.id, job: jobSelect.value });
  });

  const standaloneHref = job ? `/review/?job=${encodeURIComponent(job.id)}${project ? `&project=${encodeURIComponent(project.id)}` : ''}` : '/review/';

  const header = card(
    element('div', { class: 'row' },
      element('h2', {}, '审片台'),
      pill('AI-2 审片组件内嵌', 'note'),
      job ? pill(`成片任务 ${shortId(job.id, 10)}`, 'ok') : pill('暂无待审成片', 'warn')),
    muted('队列、批注、镜头返工、父子版本对比与手动导出均来自后端真实接口；批注绑定当前成片 SHA，返工生成子版本且不覆盖父版本。'),
    element('div', { class: 'row' },
      element('label', { class: 'field', style: 'min-width:180px' }, '项目', projectSelect),
      element('label', { class: 'field', style: 'min-width:260px;flex:1' }, '待审任务', jobSelect),
      button('刷新', () => location.reload(), 'ghost'),
      button('独立窗口打开', () => window.open(standaloneHref, '_blank', 'noopener'), 'ghost')),
    !reviewable.length
      ? muted('当前项目没有已完成合成的任务。请先在创作工作区确认方案并提交制作，合成完成后会自动出现在这里。')
      : null);

  const stage = element('div', { class: 'stack', style: 'min-width:0' });
  if (job) {
    try {
      const handle = mountReviewDesk(stage, { jobId: job.id, projectId: project?.id });
      ctx.signal.addEventListener('abort', () => handle.destroy(), { once: true });
    } catch (error) {
      stage.append(statePanel('error', '审片台加载失败', error.message));
    }
  } else {
    stage.append(statePanel('empty', '还没有可审片的成片', '完成一次真实生产并合成后，这里会内嵌审片台。', [
      button('去创作工作区', () => navigate({ view: 'workbench', project: project?.id, job: null }), 'primary'),
    ]));
  }

  return element('div', { class: 'stack' }, header, stage);
}
