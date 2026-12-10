/* 任务中心：队列、筛选、详情、阶段进度、取消/重试/续跑、产物与审片意见 */
import { api } from '../api.js';
import {
  element, button, pill, card, field, input, area, form, submit, muted, group, kv, statePanel,
  steps, STAGE_ORDER, statusLabel, businessLabel, businessTone, stageOf, jobProgress,
  shortId, fmtDate, fmtTime, toast,
} from '../ui.js';
import { navigate, routeValue, setContextMeta } from '../store.js';

export async function tasksView(ctx) {
  const route = routeValue();
  const [jobs, projects] = await Promise.all([
    api('/api/jobs', undefined, ctx.signal),
    api('/api/projects', undefined, ctx.signal),
  ]);
  const projectName = new Map(projects.map(item => [item.id, item.name]));

  if (route.job) {
    const job = jobs.find(item => item.id === route.job);
    if (!job) {
      return statePanel('error', '任务不存在', `没有找到任务 ${route.job}。`, [
        button('返回任务列表', () => navigate({ job: null }), 'primary'),
      ]);
    }
    setContextMeta({ projectName: projectName.get(job.input?.projectId) ?? null });
    return await taskDetail(ctx, job, projectName);
  }

  const queue = jobs.filter(job => job.status === 'queued');
  const running = jobs.filter(job => job.status === 'running');
  const failedJobs = jobs.filter(job => ['failed', 'interrupted'].includes(job.status));

  const statusFilter = element('select', { 'aria-label': '筛选任务状态' },
    element('option', { value: '' }, '全部状态'),
    ...Object.entries(statusLabel).filter(([value]) => ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted'].includes(value))
      .map(([value, label]) => element('option', { value, selected: route.status === value }, label)));
  const projectFilter = element('select', { 'aria-label': '筛选项目' },
    element('option', { value: '' }, '全部项目'),
    ...projects.map(item => element('option', { value: item.id, selected: route.project === item.id }, item.name)));
  const keyword = input('keyword', { type: 'search', placeholder: '搜索任务号或需求', 'aria-label': '搜索任务' });

  const summary = element('div', { class: 'row' },
    pill(`排队 ${queue.length}`, queue.length ? 'warn' : 'neutral'),
    pill(`运行中 ${running.length}`, running.length ? 'info' : 'neutral'),
    pill(`失败/中断 ${failedJobs.length}`, failedJobs.length ? 'danger' : 'neutral'),
    muted('任务在后台运行；本页面不会因任务执行而锁死。'));

  const list = element('div', { class: 'stack' });
  function renderList() {
    const keywordValue = keyword.value.trim().toLowerCase();
    const rows = jobs.filter(job =>
      (!statusFilter.value || job.status === statusFilter.value)
      && (!projectFilter.value || job.input?.projectId === projectFilter.value)
      && (!keywordValue || `${job.id} ${job.input?.brief ?? ''}`.toLowerCase().includes(keywordValue)));
    list.replaceChildren(...rows.map(job => jobCard(job, projectName)));
    if (!rows.length) list.append(statePanel('empty', '没有符合条件的任务', '调整筛选条件，或先在创作工作区提交制作任务。'));
  }
  statusFilter.addEventListener('change', renderList);
  projectFilter.addEventListener('change', renderList);
  keyword.addEventListener('input', renderList);
  renderList();

  /* 有运行中任务时轻量轮询刷新列表 */
  if (running.length || queue.length) {
    setTimeout(async () => {
      if (ctx.signal.aborted || ctx.version !== undefined) { /* 版本变化由 draw 取消 */ }
      try {
        const fresh = await api('/api/jobs', undefined, ctx.signal);
        const active = fresh.filter(job => ['queued', 'running'].includes(job.status)).length;
        const before = queue.length + running.length;
        if (active !== before && !ctx.signal.aborted) { navigate({ view: 'tasks' }); return; }
      } catch { /* 忽略轮询错误 */ }
    }, 4000);
  }

  return element('div', { class: 'stack' },
    card(element('h2', {}, '任务中心'), summary,
      element('div', { class: 'row' }, statusFilter, projectFilter, keyword),
      list));
}

function jobCard(job, projectName) {
  const progress = jobProgress(job);
  const stageText = stageOf(job);
  return card(
    element('div', { class: 'row' },
      element('strong', {}, (job.input?.brief || '制作任务').slice(0, 40)),
      pill(statusLabel[job.status] ?? job.status, job.status === 'succeeded' ? 'ok' : ['failed', 'interrupted'].includes(job.status) ? 'danger' : job.status === 'cancelled' ? 'neutral' : 'info'),
      element('span', { class: 'spacer' }),
      muted(`${projectName.get(job.input?.projectId) ?? '未关联项目'} · ${fmtDate(job.created)}`)),
    element('div', { class: 'progressbar', role: 'progressbar', 'aria-valuenow': progress, 'aria-valuemin': '0', 'aria-valuemax': '100' },
      element('i', { style: `width:${progress}%` })),
    muted(`${stageText.text} · ${shortId(job.id, 12)} · 完成阶段 ${progress}%`),
    job.error ? element('div', { class: 'notice notice-error' }, job.error.slice(0, 160)) : null,
    group(
      button('打开详情', () => navigate({ job: job.id, project: job.input?.projectId ?? null }), 'primary'),
      job.stages?.compose?.status === 'succeeded' ? button('播放成片（审片）', () => navigate({ view: 'review', job: job.id, project: job.input?.projectId ?? null })) : null,
      ['queued', 'running'].includes(job.status) ? button('取消', async () => {
        await api(`/api/jobs/${job.id}/cancel`, {});
        toast(`任务 ${shortId(job.id, 8)} 已请求取消`);
        navigate({ view: 'tasks' });
      }) : null,
      ['failed', 'interrupted'].includes(job.status) ? button(job.status === 'interrupted' ? '续跑' : '重试', async () => {
        await api(`/api/jobs/${job.id}/retry`, {});
        toast(`任务 ${shortId(job.id, 8)} 已重新排队`);
        navigate({ view: 'tasks' });
      }, 'primary') : null));
}

async function taskDetail(ctx, job, projectName) {
  const [state, files] = await Promise.all([
    api(`/api/state/jobs/${job.id}`, undefined, ctx.signal).catch(() => null),
    api(`/api/jobs/${job.id}/files`, undefined, ctx.signal).catch(() => []),
  ]);
  const business = state?.state?.job ?? null;
  const failedStage = STAGE_ORDER.find(name => ['failed', 'interrupted'].includes(job.stages?.[name]?.status));
  const active = ['queued', 'running'].includes(job.status);
  const progress = jobProgress(job);

  const player = job.stages?.compose?.status === 'succeeded'
    ? element('video', { class: 'media', controls: true, preload: 'metadata', playsinline: true, src: `/api/jobs/${job.id}/files/final.mp4`, style: 'max-height:420px' })
    : null;

  const stageStrip = element('div', { class: 'stage-strip' }, ...STAGE_ORDER.map(name => {
    const stage = job.stages?.[name];
    return element('div', { class: 'stage', 'data-state': stage?.status ?? 'pending' },
      element('b', {}, steps[name]),
      element('small', {}, statusLabel[stage?.status] ?? '待运行'),
      stage?.result?.tokens != null ? element('small', {}, `${stage.result.tokens} tokens`) : null);
  }));

  const diagnosis = await api(`/api/observability/jobs/${job.id}`, undefined, ctx.signal).catch(() => null);
  const diag = diagnosis?.diagnosis ?? null;

  const result = card(
    element('div', { class: 'row' },
      element('h2', {}, (job.input?.brief || '制作任务').slice(0, 40)),
      business ? pill(businessLabel[business] ?? business, businessTone(business)) : pill(statusLabel[job.status] ?? job.status, job.status === 'succeeded' ? 'ok' : 'warn'),
      element('span', { class: 'spacer' }),
      muted(`${projectName.get(job.input?.projectId) ?? '未关联项目'} · ${fmtDate(job.created)}`)),
    element('div', { class: 'progressbar' }, element('i', { style: `width:${progress}%` })),
    muted(`${stageOf(job).text} · 完成阶段 ${progress}% · ${active ? '后台运行中，可继续其他操作' : '已结束'}`),
    stageStrip,
    job.error ? element('div', { class: 'notice notice-error' }, `${failedStage ? `${steps[failedStage]}阶段：` : ''}${job.error}`) : null,
    job.review ? element('div', { class: 'notice' },
      `成片终审：${job.review.technical_pass ? '技术检查通过' : '技术检查未通过'} · ${job.review.status === 'fail' ? '命中硬失败' : '待人工终审'}${(job.review.blocking ?? []).length ? `｜拦截项 ${job.review.blocking.join('、')}` : ''}`) : null,
    state?.conflicts?.length ? element('div', { class: 'stack' }, ...state.conflicts.map(item => element('div', { class: 'notice notice-error' }, item.message ?? item.code))) : null,
    group(
      active ? button('取消任务', async () => {
        await api(`/api/jobs/${job.id}/cancel`, {});
        toast('取消请求已提交');
        navigate({ view: 'tasks', job: job.id });
      }, 'danger') : null,
      ['failed', 'interrupted'].includes(job.status) ? button(job.status === 'interrupted' ? '从中断处续跑' : '重试', async () => {
        await api(`/api/jobs/${job.id}/retry`, {});
        toast('任务已重新排队');
        navigate({ view: 'tasks', job: job.id });
      }, 'primary') : null,
      job.stages?.render?.status === 'succeeded' ? button('保留画面重新合成（局部返工）', () => {
        const form2 = document.querySelector('#revise-form');
        if (form2) form2.open = true;
      }) : null,
      button('回到创作工作区', () => navigate({ view: 'workbench', project: job.input?.projectId ?? null, plan: job.input?.planVersionId ?? null, job: job.id })),
      button('在审片中心打开', () => navigate({ view: 'review', job: job.id, project: job.input?.projectId ?? null }))),
    player,
    diag ? kv([
      ['诊断结论', diag.verdict ?? '—'],
      ['等待对象', diag.waitingOn ?? '—'],
      ['当前阶段', diag.currentStage ?? '—'],
      ['最近推进', diag.lastProgressAt ? fmtDate(diag.lastProgressAt) : '—'],
    ]) : null,
    files.length ? element('details', { class: 'panel' }, element('summary', {}, `产物与技术文件（${files.length}）`),
      element('div', { class: 'row' }, ...files.map(name => element('a', { href: `/api/jobs/${job.id}/files/${name}`, download: name, target: '_blank', rel: 'noopener' }, name)))) : null);

  /* 局部返工：保留画面重新合成 */
  const revise = job.stages?.render?.status === 'succeeded'
    ? element('details', { class: 'panel', id: 'revise-form' },
      element('summary', {}, '保留画面并重新合成（局部返工）'),
      form(submit('提交新任务'), async data => {
        const next = await api(`/api/jobs/${job.id}/revise`, { ...Object.fromEntries(data), id: crypto.randomUUID() });
        toast(`新任务 ${shortId(next.id, 8)} 已创建`);
        navigate({ job: next.id });
      }, field('修改台词（每行一句）', area('script', (job.input?.lines ?? []).join('\n'), 4))))
    : null;

  const notesCard = card(
    element('h2', {}, '审片意见'),
    ...(job.notes ?? []).map(note => element('div', { class: 'row' },
      pill(note.at || '整片', 'neutral'), muted(note.text))),
    !(job.notes ?? []).length ? muted('还没有审片意见。') : null,
    form(submit('保存意见'), async data => {
      const text = String(data.get('text') ?? '').trim();
      if (!text) throw new Error('请填写审片意见');
      await api(`/api/jobs/${job.id}/notes`, { at: data.get('at'), text });
      toast('审片意见已保存');
      navigate({ view: 'tasks', job: job.id });
    }, element('div', { class: 'grid-2' },
      field('时间段（可选，如 00:04.5）', input('at', { placeholder: '00:04.5' })),
      field('审片意见', input('text', { placeholder: '画面 / 配音 / 字幕问题' })))));

  if (active) {
    setTimeout(() => { if (!ctx.signal.aborted) navigate({ view: 'tasks', job: job.id }); }, 4000);
  }

  return element('div', { class: 'stack' }, result, revise, notesCard,
    muted(`任务 ID ${job.id} · 输出规格 ${job.input?.outputLayout === 'portrait' ? '竖屏' : '横屏 16:9'} · 模型快照 ${shortId(job.models?.director?.configSnapshotId ?? '—', 12)}`));
}
