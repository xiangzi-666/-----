/* 导演任务：豆包 CLI（ACP + MCP）驱动的真实创作流程
 *
 * 这里刻意只做四件事：发起任务、看过程、看方案、入库/取消。
 * 不给模型加任何"看起来在工作"的假进度：阶段与工具调用全部来自导演服务的事件流。
 */
import { api, ApiError } from '../api.js';
import { element, button, pill, muted, card, field, input, area, toast, shortId } from '../ui.js';
import { navigate } from '../store.js';

const STATE_TEXT = {
  queued: '排队中', running: '创作中', awaiting_review: '待确认',
  succeeded: '已完成', failed: '失败', cancelled: '已取消', timed_out: '超时',
};
const PHASE_TEXT = {
  prepare: '准备', analyze: '分析', plan: '规划', draft: '成稿', revise: '修订', finalize: '收尾',
};

export async function directorView({ route, signal, rerender }) {
  const projects = await api('/api/projects', undefined, signal);
  const bindings = await api('/api/agent-bindings', undefined, signal).catch(() => ({ director: null }));
  const director = bindings.director ?? null;

  const wrap = element('div', { class: 'stack' });
  wrap.append(card(
    element('div', { class: 'row' },
      element('h2', {}, '豆包导演'),
      director?.ready ? pill('导演已绑定', 'ok') : pill('导演未就绪', 'warn'),
      director?.activeStrategy ? pill(`策略 ${director.activeStrategy}`, 'neutral') : null),
    director?.modelName
      ? muted(`模型：${director.modelName} · ${director.providerName ?? '—'} · 推理强度 ${director.strategyEffort ?? '默认'} · ${director.ready ? '能力已实测' : (director.reasons ?? []).join('；')}`)
      : muted('尚未绑定导演模型：先到「模型」页完成 MCP 能力检测并绑定导演。'),
    element('div', { class: 'actions' },
      button('去模型页', () => navigate({ view: 'models' }), 'ghost'))));

  /* ---- 发起任务 ---- */
  const projectSelect = element('select', { name: 'projectId' },
    element('option', { value: '' }, '（不归属项目）'),
    ...projects.map(project => element('option', { value: project.id, selected: project.id === route.project }, project.name)));
  const titleInput = input('title', { value: '', maxlength: '200', placeholder: '例如：雨夜公交站' });
  const brief = input('brief', { value: '', maxlength: '2000', placeholder: '一句话说清要拍什么' });
  const script = area('script', '', 8);
  const taskList = element('div', { class: 'table-list' });
  const tasks = [];
  // 刷新页面后仍能看到最近的真实导演任务：列表来自导演服务，不靠前端内存，也不伪造状态。
  const recent = await api('/api/director/tasks?limit=8').catch(() => null);
  for (const task of recent?.tasks ?? []) {
    if (task?.id && !tasks.some(item => item.id === task.id)) tasks.push({ id: task.id, title: task.title, state: task.state });
  }

  wrap.append(card(
    element('h3', {}, '发起导演任务'),
    element('div', { class: 'grid-2' },
      field('项目', projectSelect),
      field('标题', titleInput),
      field('创作要求', brief)),
    field('剧本（短片即可，导演会自己拆镜）', script),
    element('div', { class: 'actions' },
      button('开始创作', async () => {
        if (!script.value.trim()) throw new Error('请先写一段剧本：导演需要一个真实输入');
        const created = await api('/api/director/tasks', {
          title: titleInput.value.trim() || '未命名导演任务',
          brief: brief.value.trim() || titleInput.value.trim() || '未命名导演任务',
          script: script.value,
          projectId: projectSelect.value || null,
        });
        const task = created?.task ?? created;
        if (!task?.id) throw new Error('导演服务没有返回任务号');
        toast(`导演任务已创建：${shortId(task.id, 10)}（真实模型调用，按账号积分计费）`);
        tasks.unshift({ id: task.id, title: task.title ?? titleInput.value });
        renderTasks();
        refresh(task.id);
      }, 'primary')),
    muted('发起后由绑定的豆包模型自主调用工具完成资产/引擎查询与方案校验；一次任务至少一次真实模型调用。')));

  /* ---- 任务卡 ---- */
  function renderTasks() {
    taskList.replaceChildren();
    if (!tasks.length) {
      taskList.append(muted('还没有本次会话创建的导演任务。'));
      return;
    }
    for (const entry of tasks) taskList.append(taskCard(entry));
  }

  function taskCard(entry) {
    const head = element('div', { class: 'row' }, element('h3', {}, entry.title || '导演任务'), pill(shortId(entry.id, 10), 'neutral'));
    const statePill = element('span', {});
    const phaseLine = muted('等待导演服务…');
    const toolList = element('div', { class: 'stack', style: 'gap:2px' });
    const planBox = element('div', { class: 'stack' });
    const actions = element('div', { class: 'actions' });
    const cardNode = card(head, element('div', { class: 'row' }, statePill), phaseLine,
      element('details', { class: 'panel' }, element('summary', {}, '工具调用与阶段（事件流）'), toolList),
      planBox, actions);

    const seen = new Set();
    let timer = null;
    let stopped = false;

    async function tick() {
      if (stopped) return;
      try {
        const detail = await api(`/api/director/tasks/${entry.id}`);
        const task = detail?.task ?? detail;
        const state = task?.state ?? 'running';
        statePill.replaceChildren(pill(STATE_TEXT[state] ?? state, state === 'succeeded' ? 'ok' : state === 'failed' ? 'danger' : state === 'awaiting_review' ? 'warn' : 'neutral'));
        phaseLine.textContent = [
          `阶段：${PHASE_TEXT[task?.phase] ?? task?.phase ?? '—'}`,
          task?.usage?.modelCalls ? `模型调用 ${task.usage.modelCalls} 次` : null,
          task?.usage?.toolCalls ? `工具 ${task.usage.toolCalls} 次` : null,
          task?.usage?.wallClockMs ? `耗时 ${Math.round(task.usage.wallClockMs / 1000)}s` : null,
          task?.failure?.message ? `失败：${task.failure.message}` : null,
        ].filter(Boolean).join(' · ');

        const events = await api(`/api/director/tasks/${entry.id}/events?since=0&limit=400`).catch(() => ({ events: [] }));
        for (const event of events.events ?? []) {
          if (seen.has(event.seq)) continue;
          seen.add(event.seq);
          toolList.append(element('div', { class: 'row', style: 'gap:6px' },
            pill(PHASE_TEXT[event.phase] ?? event.phase ?? '—', 'neutral'),
            element('span', { style: 'font-size:var(--fs-small)' }, `${event.type} · ${event.message}`)));
        }

        if (['succeeded', 'failed', 'cancelled', 'timed_out'].includes(state)) {
          stopped = true;
          if (timer) clearInterval(timer);
          if (state === 'succeeded') await showResult(entry.id, planBox, actions);
          else actions.replaceChildren(button('重试（新建任务）', () => toast('请修改输入后重新发起：失败任务不复用会话'), 'ghost'));
          return;
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          phaseLine.textContent = '导演服务找不到该任务：可能已被清理';
        } else {
          phaseLine.textContent = `读取进度失败：${error.message}`;
        }
      }
    }

    actions.append(button('取消任务', async () => {
      await api(`/api/director/tasks/${entry.id}/cancel`, {});
      toast('已请求取消：CLI 会话会中止，不会留下孤儿进程');
      tick();
    }, 'ghost'));

    timer = setInterval(tick, 2500);
    tick();
    return cardNode;
  }

  async function showResult(taskId, planBox, actions) {
    const payload = await api(`/api/director/tasks/${taskId}/result`).catch(error => ({ error }));
    if (payload?.error) {
      planBox.append(muted(`读取结果失败：${payload.error.message}`));
      return;
    }
    // 导演服务返回 { task, result }；result 里才是方案/DSL/预演/复核，这里不猜字段直接取。
    const result = payload.result ?? payload;
    const plan = result.plan ?? null;
    const preview = result.preview ?? null;
    const review = result.review ?? null;
    planBox.replaceChildren(
      element('h4', {}, plan?.title ?? '导演方案'),
      muted(plan?.logline ?? ''),
      muted(`场景 ${plan?.scenes?.length ?? 0} · 镜头 ${plan?.shots?.length ?? 0} · DSL ${result.dsl?.valid ? `已产出（${result.dsl.frames ?? '?'} 帧）` : '未产出'}${preview?.frames ? ` · 真实预演 ${preview.frames} 帧` : ' · 未产生预演'}`),
      review?.aiReview?.summary
        ? element('div', { class: 'notice' }, `AI 复核：${review.aiReview.status}${review.aiReview.score != null ? `（${review.aiReview.score} 分）` : ''} · ${review.aiReview.summary}`)
        : null,
      Array.isArray(plan?.toolUsage) && plan.toolUsage.length
        ? element('details', { class: 'panel' }, element('summary', {}, `工具调用记录（${plan.toolUsage.length}）`),
          element('pre', {}, plan.toolUsage.map(item => `${item.tool}：${item.purpose ?? ''} → ${String(item.result ?? '').slice(0, 160)}`).join('\n')))
        : muted('本次没有工具调用记录。'),
      result.warnings?.length ? element('div', { class: 'notice' }, result.warnings.join('；')) : null);
    actions.replaceChildren(button('方案入库（转为创作版本）', async () => {
      const projectId = projectSelect.value || route.project;
      if (!projectId) throw new Error('方案入库需要归属项目：请在上方选择项目');
      const saved = await api('/api/plans/from-director', { directorTaskId: taskId, projectId });
      toast(`已入库为创作版本 v${saved.versionNo}，请人工确认后提交制作`);
      navigate({ view: 'workbench', plan: saved.id, project: projectId });
    }, 'primary'));
  }

  wrap.append(card(element('h3', {}, '本次会话的导演任务'), taskList));
  renderTasks();
  return wrap;
}
