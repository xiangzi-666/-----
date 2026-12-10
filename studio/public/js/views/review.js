/* 审片中心：审片队列、成片播放、时间点批注；镜头返工 / 版本对比 / 音频字幕为 AI 4 / AI 2 预留接入区 */
import { api } from '../api.js';
import { element, button, pill, card, field, input, area, form, submit, muted, group, kv, statePanel, statusLabel, shortId, fmtDate, fmtTime, toast } from '../ui.js';
import { navigate, routeValue, setContextMeta, setRouteSilently } from '../store.js';

export async function reviewView(ctx) {
  const route = routeValue();
  const [projects, jobs] = await Promise.all([
    api('/api/projects', undefined, ctx.signal),
    api('/api/jobs', undefined, ctx.signal),
  ]);

  /* 审片队列：读模型（后端权威），不可用时退化为本地筛选 */
  let queue = null;
  let queueSource = '权威队列';
  try {
    queue = await api('/api/state/reviews?status=pending', undefined, ctx.signal);
  } catch {
    queue = null;
    queueSource = '兼容模式';
  }
  const pendingLocal = jobs.filter(job => job.stages?.compose?.status === 'succeeded');

  /* 选中任务：路由 > 有成片的任务 */
  const candidates = jobs.filter(job => job.stages?.compose?.status === 'succeeded');
  const job = jobs.find(item => item.id === route.job) ?? candidates[0] ?? null;
  const project = projects.find(item => item.id === (job?.input?.projectId ?? route.project)) ?? projects[0] ?? null;
  if (job && job.id !== route.job) setRouteSilently({ job: job.id, project: job.input?.projectId ?? null });
  if (project && project.id !== route.project) setRouteSilently({ project: project.id });
  if (project) setContextMeta({ projectName: project.name });

  const queueCard = card(
    element('div', { class: 'row' },
      element('h2', {}, '审片队列'),
      pill(queueSource, queue ? 'ok' : 'warn')),
    queue
      ? (queue.count
        ? element('div', { class: 'table-list' }, ...queue.items.slice(0, 12).map(item => element('button', {
          class: 'item', type: 'button',
          onclick: () => navigate({ job: item.jobId ?? item.job?.id, project: item.projectId ?? item.refs?.projectId ?? null }),
        },
          element('strong', {}, item.projectName ?? item.project?.name ?? '未命名项目'),
          muted(`${item.summary ?? ''} · ${shortId(item.jobId ?? '', 10)}`))))
        : muted('当前没有待审片的任务。'))
      : muted('状态读模型未启用：以下按有成片的任务列出。' + (pendingLocal.length ? ` 共 ${pendingLocal.length} 个。` : '')),
    !queue && pendingLocal.length ? element('div', { class: 'row' }, ...pendingLocal.slice(0, 6).map(item => button(
      `${(item.input?.brief || '任务').slice(0, 16)} · ${shortId(item.id, 6)}`,
      () => navigate({ job: item.id, project: item.input?.projectId ?? null })))) : null);

  if (!job) {
    return element('div', { class: 'stack' }, queueCard,
      statePanel('empty', '还没有可审片的成片', '在创作工作区提交制作并等待合成完成后，这里会播放真实成片并支持时间点批注。'));
  }

  const player = buildReviewPlayer(job);
  const notesList = (job.notes ?? []).map(note => {
    const seconds = parseSeconds(note.at);
    return element('div', { class: 'card' },
      element('div', { class: 'row' },
        pill(note.at || '整片', 'neutral'),
        note.shot ? pill(`镜头 ${note.shot}`, 'info') : null,
        muted(fmtDate(note.created))),
      element('p', {}, note.text),
      Number.isFinite(seconds) ? button(`定位到 ${note.at}`, () => player.seek(seconds), 'item') : null);
  });

  const annotate = card(
    element('h2', {}, '时间点批注'),
    player ? button('使用当前播放位置', () => {
      const at = document.querySelector('#review-at');
      if (at) at.value = fmtTime(player.currentTime());
    }) : null,
    form(submit('保存批注'), async data => {
      const text = String(data.get('text') ?? '').trim();
      if (!text) throw new Error('请填写批注内容');
      await api(`/api/jobs/${job.id}/notes`, { at: data.get('at'), text, shot: data.get('shot') || undefined });
      toast('批注已保存');
      navigate({ view: 'review', job: job.id });
    },
      element('div', { class: 'grid-2' },
        field('时间点（如 00:04.5）', input('at', { id: 'review-at', placeholder: '00:04.5' })),
        field('关联镜头（可选）', input('shot', { placeholder: 'shot-02' }))),
      field('批注内容', area('text', '', 3))),
    element('div', { class: 'stack' }, ...notesList.length ? notesList : [muted('还没有批注。播放成片后按时间点记录，供返工与版本对比使用。')]));

  return element('div', { class: 'stack' },
    queueCard,
    card(
      element('div', { class: 'row' },
        element('h2', {}, '成片审片'),
        pill(statusLabel[job.status] ?? job.status, job.status === 'succeeded' ? 'ok' : 'neutral'),
        muted(`${job.id} · ${(job.input?.brief || '').slice(0, 32)}`)),
      player.node,
      muted('画面为后端产出的真实成片文件；批注会保存到任务记录，返工流程由审片返工模块（AI 4）消费。')),
    annotate,
    await reworkZone(job),
    await compareZone(job),
    await audioZone(job));
}

function buildReviewPlayer(job) {
  let video = null;
  const stage = element('div', { class: 'player-stage' });
  const position = element('div', { class: 'player-position' }, '—');
  video = element('video', { controls: true, preload: 'metadata', playsinline: true, src: `/api/jobs/${job.id}/files/final.mp4` });
  video.addEventListener('timeupdate', () => {
    position.textContent = `${fmtTime(video.currentTime)} / ${video.duration ? fmtTime(video.duration) : '—'}`;
  });
  stage.append(video);
  return {
    node: element('div', { class: 'player' }, stage, position),
    seek: seconds => { video.currentTime = Math.max(0, Number(seconds) || 0); },
    play: () => video.play().catch(() => {}),
    currentTime: () => video.currentTime,
  };
}

/* AI 4 接入区：镜头返工列表（读模型 reworkRequests，只读展示 + 明确标注） */
async function reworkZone(job) {
  const planId = job.input?.planVersionId;
  let requests = null;
  if (planId) {
    const version = await api(`/api/state/versions/${planId}`, undefined).catch(() => null);
    requests = version?.reworkRequests ?? null;
  }
  const host = element('div', { class: 'wb-section-body' });
  if (requests?.length) {
    host.append(...requests.map(item => element('div', { class: 'row' },
      pill(item.shotId ?? item.shot ?? '整片', 'info'),
      muted(`${item.instruction ?? item.instructionText ?? ''} · ${fmtDate(item.createdAt ?? item.at)}`))));
  } else {
    host.append(muted('当前版本还没有返工请求记录。'));
  }
  return card(
    element('div', { class: 'row' },
      element('h2', {}, '镜头返工'),
      pill('AI 4 接入区', 'note')),
    muted('返工业务接口由审片返工模块（AI 4）开发；本区域提供正式 UI 插槽。当前展示后端已有的返工请求只读数据，组件边界已约定：返工列表、时间点批注转返工指令、返工任务跟踪。'),
    host);
}

/* AI 4 接入区：版本对比（有父版本时展示 diff 只读数据） */
async function compareZone(job) {
  const planId = job.input?.planVersionId;
  if (!planId) {
    return card(element('div', { class: 'row' }, element('h2', {}, '版本对比'), pill('AI 4 接入区', 'note')),
      muted('该任务未关联创作版本；关联后此处展示父/子版本差异（新增 / 删除 / 修改镜头），对比组件由 AI 4 接入。'));
  }
  const detail = await api(`/api/plans/${planId}/diff`, undefined).catch(() => null);
  return card(
    element('div', { class: 'row' }, element('h2', {}, '版本对比'), pill('AI 4 接入区', 'note')),
    detail
      ? element('div', { class: 'stack' },
        muted(`与父版本差异：新增 ${detail.added.length} · 删除 ${detail.removed.length} · 修改 ${detail.changed.length}${detail.note ? ` · ${detail.note}` : ''}`),
        detail.changed.length ? muted(`变化镜头：${detail.changed.join('、')}`) : null)
      : muted('该版本没有父版本，或对比接口暂不可用。'),
    muted('完整对比 UI（双版本并排播放、逐镜头差异）由 AI 4 接入。'));
}

/* AI 2 接入区：音频与字幕（成片 SRT 只读展示） */
async function audioZone(job) {
  let subtitleText = '';
  try {
    const files = await fetch(`/api/jobs/${job.id}/files`).then(res => res.ok ? res.json() : []).catch(() => []);
    if (Array.isArray(files) && files.includes('subtitles.srt')) {
      subtitleText = await fetch(`/api/jobs/${job.id}/files/subtitles.srt`).then(res => res.ok ? res.text() : '');
    }
  } catch { /* 忽略 */ }
  return card(
    element('div', { class: 'row' }, element('h2', {}, '音频与字幕'), pill('AI 2 接入区', 'note')),
    muted('音轨与字幕数据契约已约定：audio-plan/1（锚点、混音、提示点）+ subtitles.srt。音频字幕模块（AI 2）接入后，此处展示波形、字幕编辑与配音试听。'),
    subtitleText
      ? element('details', { class: 'panel' }, element('summary', {}, '当前成片字幕（SRT，只读）'), element('pre', {}, subtitleText))
      : muted('该任务还没有字幕文件。'));
}

function parseSeconds(value) {
  const text = String(value ?? '').trim();
  if (!text) return NaN;
  if (text.includes(':')) {
    const parts = text.split(':').map(Number);
    if (parts.some(part => !Number.isFinite(part))) return NaN;
    return parts.reduce((total, part) => total * 60 + part, 0);
  }
  return Number.parseFloat(text);
}
