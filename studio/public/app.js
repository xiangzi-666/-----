const page = document.querySelector('#page');
const notice = document.querySelector('#notice');
const steps = { direct: '导演', review: '独立复核', compile: '编译', render: 'Godot 渲染', voice: '配音', compose: '合成与字幕', quality: '质检' };
const statusLabel = { queued: '已排队', running: '运行中', failed: '失败', succeeded: '完成', cancelled: '已取消', interrupted: '已中断' };
const titles = {
  projects: '项目管理', script: '剧本工作台', director: '导演工作台', resources: '素材工作台',
  review: '审片工作台', training: '导演训练与优化', models: '模型与 Agent 管理', runs: '任务中心',
  settings: '系统管理', git: 'Git 版本',
};
const AGENT_LABELS = {
  director: '导演 Agent', reviewer: '导演方案复核 Agent', script_writer: '剧本创作 Agent',
  asset_generator: '素材生成 Agent', video_reviewer: '视频内容评审 Agent', optimizer: '导演优化 Agent', voice_tts: '配音 TTS Agent',
};
const STATUS_TEXT = {
  queued: '排队', running: '运行中', waiting_approval: '等待人工确认', succeeded: '已完成',
  failed: '失败', blocked: '被阻断', interrupted: '已中断', cancelled: '已取消',
};

/* ---------------- 路由：项目 / 方案 / 镜头 / 任务 / 路由标识统一绑定地址栏 ---------------- */
// 地址栏是唯一状态源：刷新、切页、关页重开、同一任务跨页都以 URL 中的标识恢复。
// 不再把项目/方案放到全局缓存，避免页面读到另一个项目的旧响应。

const ROUTE_PARAMS = ['project', 'script', 'plan', 'shot', 'task', 'job', 'flow', 'at', 'media', 'status'];
// 每个页面只保留自己需要的标识，切页时清掉上一页的镜头/播放位置等残留。
const VIEW_PARAMS = {
  projects: ['project'], script: ['project', 'script'],
  director: ['project', 'script', 'plan', 'shot', 'task', 'job', 'flow', 'at', 'media'],
  resources: ['project', 'plan', 'shot'], models: ['project', 'plan', 'shot'],
  review: ['project', 'plan', 'shot', 'job', 'at'], training: ['project'],
  runs: ['project', 'plan', 'job', 'status'], settings: [], git: [],
};

function parseRoute() {
  let raw = String(location.hash || '').replace(/^#\/?/, '');
  // 关页再开：没有显式路由时回到上次离开的项目/方案/任务，地址栏会同步补全。
  if (!raw) {
    try { raw = String(localStorage.getItem('studio:last-route') ?? '').replace(/^#\/?/, ''); } catch { raw = ''; }
  }
  const legacy = /^run\/([a-f0-9-]{36})$/.exec(raw);
  if (legacy) return { view: 'runs', job: legacy[1] };
  const [pathPart = '', query = ''] = raw.split('?');
  const queryView = new URLSearchParams(location.search).get('view');
  const view = titles[pathPart] ? pathPart : (titles[queryView] ? queryView : 'projects');
  const params = new URLSearchParams(query);
  const result = { view };
  for (const key of ROUTE_PARAMS) {
    const value = params.get(key);
    if (value) result[key] = value;
  }
  return result;
}

function hashFor(value) {
  const params = new URLSearchParams();
  for (const key of ROUTE_PARAMS) {
    if (value[key] != null && value[key] !== '') params.set(key, String(value[key]));
  }
  const query = params.toString();
  return `#/${value.view}${query ? `?${query}` : ''}`;
}

let route = parseRoute();
let pageVersion = 0;
let busy = false;
let activeController = null;
const timers = new Set();

function schedule(callback, ms) {
  const id = setTimeout(() => { timers.delete(id); callback(); }, ms);
  timers.add(id);
  return id;
}

function clearTimers() {
  for (const id of timers) clearTimeout(id);
  timers.clear();
}

function remember(value) {
  if (!value.project) return;
  try {
    localStorage.setItem(`studio:last-route:${value.project}`, hashFor(value));
    localStorage.setItem('studio:last-route', hashFor(value));
  } catch { /* 私密模式忽略 */ }
}

function navigate(patch, { push = true } = {}) {
  const next = { ...route, ...patch };
  for (const key of ROUTE_PARAMS) {
    if (next[key] == null || next[key] === '') delete next[key];
  }
  // 换项目时清掉旧项目下的方案/镜头/任务，避免地址里残留另一个项目的标识。
  if (patch.project && patch.project !== route.project) {
    for (const key of ['script', 'plan', 'shot', 'task', 'job', 'flow', 'at', 'media']) {
      if (!(key in patch)) delete next[key];
    }
  }
  const allowed = VIEW_PARAMS[next.view] ?? ROUTE_PARAMS;
  for (const key of ROUTE_PARAMS) {
    if (next[key] != null && !allowed.includes(key)) delete next[key];
  }
  const target = hashFor(next);
  route = next;
  if (push) history.pushState(null, '', target);
  else history.replaceState(null, '', target);
  remember(next);
  return draw();
}

/** 仅更新地址栏，不重新渲染（用于选中镜头后保持播放器连续）。 */
function setRouteSilently(patch) {
  const next = { ...route, ...patch };
  for (const key of ROUTE_PARAMS) {
    if (next[key] == null || next[key] === '') delete next[key];
  }
  route = next;
  history.replaceState(null, '', hashFor(next));
  remember(next);
}

function syncFromLocation() {
  const next = parseRoute();
  if (hashFor(next) === hashFor(route)) return;
  route = next;
  return draw();
}

/* ---------------- 基础组件 ---------------- */

function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== false && value != null) node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat().filter(child => child != null && child !== false));
  return node;
}

function button(text, onClick, style = 'secondary') {
  const result = element('button', { type: 'button', class: style }, text);
  result.addEventListener('click', () => act(onClick));
  return result;
}

function field(label, control) { return element('label', { class: 'field' }, label, control); }
function card(...children) { return element('section', { class: 'card stack' }, ...children); }
function group(...children) { return element('div', { class: 'actions' }, ...children); }
function input(name, attrs = {}) { return element('input', { name, ...attrs }); }
function area(name, value, rows = 4) { return element('textarea', { name, rows }, value); }
function submit(text) { return element('button', { class: 'primary', type: 'submit' }, text); }
function pill(text, tone) { return element('span', { class: tone ? `pill pill-${tone}` : 'pill' }, text); }
function muted(...children) { return element('p', { class: 'muted' }, ...children); }
function shortId(value, size = 8) { return value ? String(value).slice(0, size) : '—'; }
function textValue(value) {
  if (value == null) return '—';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  try { return JSON.stringify(value); } catch { return String(value); }
}
function fmtTime(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return '—';
  const minute = Math.floor(value / 60);
  const second = Math.floor(value % 60);
  const tenth = Math.floor((value % 1) * 10);
  return `${minute}:${String(second).padStart(2, '0')}.${tenth}`;
}
function fmtDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

function form(submitControl, submitHandler, ...children) {
  const result = element('form', { class: 'stack' }, ...children);
  result.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const control = result.querySelector('button[type=submit]');
    if (control) control.disabled = true;
    const data = new FormData(result);
    act(() => submitHandler(data)).finally(() => { if (control) control.disabled = false; });
  });
  if (submitControl) result.append(element('div', { class: 'actions' }, submitControl));
  return result;
}

async function apiRequest(method, path, data, signal) {
  const options = {
    method,
    headers: { 'X-Studio-Request': '1', ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal,
  };
  const response = await fetch(path, options);
  const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

async function api(path, data, signal) {
  return apiRequest(data === undefined ? 'GET' : 'POST', path, data, signal);
}

function tell(message) { notice.textContent = message; notice.hidden = !message; }

async function act(callback) {
  if (busy) return;
  busy = true;
  tell('');
  try { await callback(); } catch (error) {
    if (error?.name !== 'AbortError') tell(error.message ?? String(error));
  } finally { busy = false; }
}

/** 稳定幂等键：同一方案、同一镜头、同一意见文本在重复点击时得到同一个键。 */
function hashText(text) {
  let hash = 0x811c9dc5;
  for (const char of String(text)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/* ---------------- 项目上下文 ---------------- */

async function resolveProject(ctx) {
  const projects = await api('/api/projects', undefined, ctx.signal);
  if (!projects.length) return { projects: [], project: null, detail: null };
  const project = projects.find(item => item.id === route.project) ?? projects[0];
  if (route.project !== project.id) setRouteSilently({ project: project.id, script: null, plan: null, shot: null, task: null, job: null, flow: null, at: null, media: null });
  const detail = await api(`/api/projects/${project.id}`, undefined, ctx.signal);
  return { projects, project, detail };
}

function projectJobMap(jobs) { return new Map(jobs.map(job => [job.id, job])); }

function finalJobFor(jobs, planId) {
  return jobs.find(job => job.input?.planVersionId === planId && job.stages?.compose?.status === 'succeeded') ?? null;
}

function jobStage(job) {
  if (!job) return '—';
  if (['queued', 'running'].includes(job.status)) {
    const running = Object.keys(steps).find(name => job.stages?.[name]?.status === 'running');
    return running ? steps[running] : (job.status === 'queued' ? '排队' : '准备');
  }
  if (['failed', 'interrupted'].includes(job.status)) {
    const failed = Object.keys(steps).find(name => ['failed', 'interrupted'].includes(job.stages?.[name]?.status));
    return failed ? `${steps[failed]}失败` : statusLabel[job.status];
  }
  if (job.status === 'succeeded') return job.stages?.compose?.status === 'succeeded' ? '成片完成' : '已完成';
  return statusLabel[job.status] ?? job.status;
}

/** 项目阶段：从剧本 / 方案状态 / 最新任务推导“卡在哪一步 + 下一步能做什么”。 */
function deriveProjectStage(detail, jobs) {
  const ownJobs = detail.jobs ?? [];
  const latestJob = ownJobs[0] ? jobs.get(ownJobs[0].id) ?? ownJobs[0] : null;
  const plans = detail.plans ?? [];
  const latestPlan = plans[0] ?? null;
  const approved = plans.find(plan => plan.status === 'approved') ?? null;
  const finished = ownJobs.find(item => {
    const job = jobs.get(item.id);
    return job?.status === 'succeeded' && job.stages?.compose?.status === 'succeeded';
  });
  const finishedJob = finished ? (jobs.get(finished.id) ?? finished) : null;
  if (!detail.scripts?.length) {
    return { key: 'script', label: '等待剧本', hint: '先新建一版原创剧本，再进入导演创作。', tone: 'warn' };
  }
  if (!plans.length) {
    return { key: 'director', label: '等待导演方案', hint: '剧本已有，下一步发起导演创作或从 W2 生成方案。', tone: 'warn' };
  }
  if (latestJob && ['failed', 'interrupted'].includes(latestJob.status)) {
    return { key: 'failed', label: '任务失败待处理', hint: `最新任务 ${shortId(latestJob.id)} ${jobStage(latestJob)}，先查看失败原因再重试或续跑。`, tone: 'danger', job: latestJob };
  }
  if (latestJob && ['queued', 'running'].includes(latestJob.status)) {
    return { key: 'running', label: '生产中', hint: `任务 ${shortId(latestJob.id)} 正在 ${jobStage(latestJob)}。`, tone: 'info', job: latestJob };
  }
  if (latestPlan && latestPlan.status !== 'approved') {
    return { key: 'confirm', label: '等待确认方案', hint: `最新方案 v${latestPlan.versionNo} 为 ${latestPlan.status}，确认后才允许正式生产。${finishedJob ? `已有成片 ${shortId(finishedJob.id)} 仍可播放与审片。` : ''}`, tone: 'warn', plan: latestPlan, finished: finishedJob };
  }
  if (!approved) {
    return { key: 'confirm', label: '等待确认方案', hint: '没有已确认的方案版本，正式生产会被门禁拦截。', tone: 'warn', finished: finishedJob };
  }
  if (!finished) {
    return { key: 'produce', label: '等待正式生产', hint: `方案 v${approved.versionNo} 已确认，下一步按该版本进入正式生产。`, tone: 'info', plan: approved };
  }
  return { key: 'review', label: '等待人工审片', hint: '已有成片，下一步播放成片、记录带时间点的审片意见。', tone: 'ok', job: jobs.get(finished.id) ?? finished };
}

function artifactRows(detail, jobs) {
  const rows = [];
  const latestScript = detail.scripts?.[0];
  if (latestScript) rows.push({
    label: `剧本 v${latestScript.versionNo}`, detail: `${latestScript.lines.length} 句台词 · ${latestScript.status}`,
    action: '打开剧本', run: () => navigate({ view: 'script', project: detail.id, script: latestScript.id }),
  });
  const latestPlan = detail.plans?.[0];
  if (latestPlan) rows.push({
    label: `方案 v${latestPlan.versionNo}`, detail: `${(latestPlan.dsl?.timeline ?? []).length} 镜头 · ${latestPlan.status}`,
    action: '打开方案', run: () => navigate({ view: 'director', project: detail.id, plan: latestPlan.id, shot: null, at: null }),
  });
  const finished = (detail.jobs ?? []).map(item => jobs.get(item.id)).find(job => job?.stages?.compose?.status === 'succeeded');
  if (finished) rows.push({
    label: `成片 ${shortId(finished.id)}`, detail: `${jobStage(finished)} · ${fmtDate(finished.updated)}`,
    action: '播放成片', run: () => navigate({ view: 'runs', project: detail.id, plan: finished.input?.planVersionId ?? null, job: finished.id }),
  });
  const preview = detail.plans?.find(plan => plan.preview?.job_id);
  if (preview) rows.push({
    label: `Godot 预演 ${preview.preview.frames ?? '?'} 帧`, detail: `方案 v${preview.versionNo} · 真实帧`,
    action: '播放预演', run: () => navigate({ view: 'director', project: detail.id, plan: preview.id, media: 'preview', shot: null, at: null }),
  });
  if (!rows.length) rows.push({ label: '尚无产物', detail: '从剧本开始，依次生成方案与成片。', action: null });
  return rows;
}

/* ---------------- 上下文条（所有页面复用） ---------------- */

function contextBar({ projects, project, detail, activeView }) {
  const projectSelect = element('select', { 'aria-label': '切换项目' },
    ...projects.map(item => element('option', { value: item.id, selected: item.id === project?.id }, item.name)));
  projectSelect.addEventListener('change', () => navigate({ view: activeView, project: projectSelect.value, script: null, plan: null, shot: null, task: null, job: null, flow: null, at: null, media: null }));
  const plans = detail?.plans ?? [];
  const currentPlan = plans.find(plan => plan.id === route.plan) ?? plans.find(plan => plan.status === 'approved') ?? plans[0] ?? null;
  const planSelect = element('select', { 'aria-label': '切换方案版本', disabled: !plans.length },
    element('option', { value: '' }, plans.length ? '选择方案版本' : '暂无方案版本'),
    ...plans.map(plan => element('option', { value: plan.id, selected: plan.id === currentPlan?.id },
      `方案 v${plan.versionNo} · ${plan.status}${plan.parentId ? ' · 子版本' : ''}`)));
  planSelect.addEventListener('change', () => navigate({ view: activeView, project: project?.id, plan: planSelect.value || null, shot: null, task: null, at: null, media: null }));
  const links = [
    ['director', '导演台'], ['resources', '素材'], ['models', '模型'], ['review', '审片'], ['runs', '任务中心'],
  ];
  const navGroups = links.map(([view, label]) => element('a', {
    class: 'context-link', href: hashFor({ view, project: project?.id, script: route.script, plan: currentPlan?.id, shot: null, job: view === 'review' ? route.job : null }),
    'aria-current': view === activeView ? 'page' : null,
  }, label));
  return element('section', { class: 'context-bar', 'aria-label': '当前项目与版本上下文' },
    element('div', { class: 'context-fields' },
      field('项目', projectSelect),
      field('方案版本', planSelect)),
    element('div', { class: 'context-state' },
      element('strong', {}, project?.name ?? '未选择项目'),
      currentPlan ? pill(`方案 v${currentPlan.versionNo} · ${currentPlan.status}`, currentPlan.status === 'approved' ? 'ok' : 'warn') : pill('未选择方案', 'warn'),
      route.task ? pill(`子任务 ${shortId(route.task, 14)}`, 'info') : null,
      route.job ? pill(`任务 ${shortId(route.job, 14)}`, 'info') : null,
      route.flow ? pill(`W2 ${shortId(route.flow, 14)}`, 'info') : null,
      element('nav', { class: 'context-links', 'aria-label': '带上下文的页面切换' }, ...navGroups)));
}

/* ---------------- 项目管理 ---------------- */

async function projectsPage(ctx) {
  const records = await api('/api/projects', undefined, ctx.signal);
  const jobs = await api('/api/jobs', undefined, ctx.signal);
  const jobMap = projectJobMap(jobs);
  const details = await Promise.all(records.map(async item => {
    try { return await api(`/api/projects/${item.id}`, undefined, ctx.signal); } catch (error) {
      if (error.name === 'AbortError') throw error;
      return { ...item, scripts: [], plans: [], jobs: item.jobs ?? [] };
    }
  }));

  const create = card(element('h2', {}, '新建动画项目'), form(submit('创建项目'), async data => {
    await api('/api/projects', { name: data.get('name'), brief: data.get('brief') });
    navigate({ view: 'projects', project: null, script: null, plan: null, shot: null, task: null, job: null, flow: null }, { push: false });
    tell('项目已创建');
  }, field('项目名称', input('name', { required: true, maxlength: '120' })),
    field('项目简介与创作要求', area('brief', '', 4))));

  const list = element('div', { class: 'table-list' });
  for (const [index, project] of records.entries()) {
    const detail = details[index] ?? { ...project, scripts: [], plans: [], jobs: [] };
    const stage = deriveProjectStage(detail, jobMap);
    const artifacts = artifactRows(detail, jobMap, stage);
    let lastRoute = null;
    try { lastRoute = localStorage.getItem(`studio:last-route:${project.id}`); } catch { lastRoute = null; }
    const recent = (detail.jobs ?? []).slice(0, 3).map(item => jobMap.get(item.id) ?? item);
    list.append(card(
      element('div', { class: 'project-head' },
        element('div', { class: 'stack' },
          element('div', { class: 'actions' }, element('h3', {}, project.name),
            pill(`剧本 ${detail.scripts?.length ?? 0} · 方案 ${detail.plans?.length ?? 0}`, 'neutral'),
            pill(stage.label, stage.tone)),
          project.brief ? muted(project.brief) : null),
        lastRoute ? element('a', { class: 'context-link', href: lastRoute }, '继续上次位置') : null),
      element('div', { class: 'stage-summary' },
        element('div', { class: 'stage-block' }, element('small', {}, '当前阶段'), element('strong', {}, stage.label), muted(stage.hint)),
        element('div', { class: 'stage-block' }, element('small', {}, '下一步动作'), stageActions(stage, detail)),
        element('div', { class: 'stage-block wide' }, element('small', {}, '最新产物'), artifactList(artifacts))),
      recent.length ? element('details', { class: 'records' }, element('summary', {}, `最近 ${recent.length} 条任务`),
        element('div', { class: 'table-list' }, ...recent.map(job => button(
          `${statusLabel[job.status] ?? job.status} · ${jobStage(job)} · ${shortId(job.id)} · ${fmtDate(job.created)}`,
          () => navigate({ view: 'runs', project: project.id, plan: job.input?.planVersionId ?? null, job: job.id }), 'item')))) : null));
  }
  if (!records.length) list.append(card(muted('还没有项目。先创建一个动画项目，再进入剧本与导演工作台。')));
  return element('div', { class: 'stack' }, create, list);
}

function stageActions(stage, detail) {
  const actions = [];
  const projectId = detail.id;
  if (stage.key === 'script') actions.push(button('新建剧本版本', () => navigate({ view: 'script', project: projectId }), 'primary'));
  if (stage.key === 'director') actions.push(button('发起导演创作', () => navigate({ view: 'director', project: projectId, plan: null, shot: null }), 'primary'));
  if (stage.plan) actions.push(button(`打开方案 v${stage.plan.versionNo}`, () => navigate({ view: 'director', project: projectId, plan: stage.plan.id, shot: null, at: null }), 'primary'));
  if (stage.job) actions.push(button(stage.key === 'failed' ? '查看失败原因' : '打开任务详情', () => navigate({ view: 'runs', project: projectId, plan: stage.job.input?.planVersionId ?? null, job: stage.job.id }), stage.key === 'failed' ? 'primary' : 'secondary'));
  if (stage.key === 'produce') actions.push(button('按已确认方案生产', () => navigate({ view: 'director', project: projectId, plan: stage.plan?.id, shot: null }), 'primary'));
  if (stage.key === 'review') actions.push(button('播放并审片', () => navigate({ view: 'review', project: projectId, plan: stage.job?.input?.planVersionId ?? null, job: stage.job?.id }), 'primary'));
  if (stage.key !== 'review' && stage.finished) actions.push(button('播放已有成片', () => navigate({ view: 'review', project: projectId, plan: stage.finished.input?.planVersionId ?? null, job: stage.finished.id })));
  actions.push(button('剧本工作台', () => navigate({ view: 'script', project: projectId })));
  return group(...actions);
}

function artifactList(rows) {
  return element('ul', { class: 'artifact-list' }, ...rows.map(row => element('li', {},
    row.action ? button(`${row.label} · ${row.action}`, row.run, 'artifact-button') : element('strong', {}, row.label),
    element('small', { class: 'muted' }, row.detail))));
}

/* ---------------- 剧本工作台 ---------------- */

async function scriptPage(ctx) {
  const { projects, project, detail } = await resolveProject(ctx);
  if (!detail) return card(element('h2', {}, '暂无项目'), muted('请先在项目管理中创建项目。'), group(button('前往项目管理', () => navigate({ view: 'projects' }))));
  const scriptId = detail.scripts.some(item => item.id === route.script) ? route.script : detail.scripts[0]?.id ?? null;
  if (scriptId !== route.script) setRouteSilently({ script: scriptId });

  const versionList = element('div', { class: 'table-list' });
  for (const item of detail.scripts) {
    versionList.append(card(
      element('div', { class: 'actions' }, element('h3', {}, `剧本 v${item.versionNo} · ${item.title}`),
        pill(`${item.lines.length} 句台词 · ${item.status}`, item.status === 'draft' ? 'warn' : 'neutral'),
        item.id === scriptId ? pill('当前选中', 'info') : null),
      element('pre', {}, item.body),
      group(button('在导演工作台使用', () => navigate({ view: 'director', project: project.id, script: item.id, plan: null, shot: null }), 'primary'),
        button('复制正文', () => { navigator.clipboard?.writeText(item.body); tell('剧本正文已复制'); }))));
  }
  if (!detail.scripts.length) versionList.append(muted('该项目还没有剧本版本。在下方新建第一版剧本。'));

  const create = card(element('h2', {}, '新建剧本版本'), form(submit('保存剧本版本'), async data => {
    const saved = await api(`/api/projects/${project.id}/scripts`, {
      title: data.get('title'), body: data.get('body'), source: 'manual', parentId: scriptId,
    });
    navigate({ view: 'script', project: project.id, script: saved.id }, { push: false });
    tell('剧本版本已保存');
  }, field('剧本标题', input('title', { maxlength: '200' })),
    field('剧本正文 / 创作要求（每行一句台词可留空）', area('body', '', 6))));

  return element('div', { class: 'stack' }, contextBar({ projects, project, detail, activeView: 'script' }), create, versionList);
}

/* ---------------- 导演工作台 ---------------- */

function shotsFromPlan(planRecord) {
  const plan = planRecord.plan ?? {};
  const dsl = planRecord.dsl ?? {};
  const fps = Number(dsl.project?.fps) || 30;
  const timeline = Array.isArray(dsl.timeline) ? dsl.timeline : [];
  const planShots = Array.isArray(plan.shots) ? plan.shots : [];
  if (timeline.length) {
    return timeline.map((entry, index) => {
      const info = planShots.find(shot => shot.id === entry.id) ?? {};
      const start = Number(entry.start) || 0;
      const end = Number(entry.end) || start;
      return {
        id: entry.id ?? `shot-${String(index + 1).padStart(2, '0')}`,
        start, end, startSeconds: start / fps, endSeconds: end / fps,
        durationSeconds: (end - start) / fps || Number(info.durationSeconds) || 0,
        description: info.description ?? entry.intent ?? '（导演未提供画面描述）',
        shotSize: info.shotSize ?? '—', angle: info.angle ?? '—', lensMm: info.lensMm ?? '—',
        movement: info.movement ?? entry.camera?.[0]?.action ?? '—',
        action: info.action ?? (Array.isArray(entry.events) ? entry.events.map(event => `${event.subject}:${event.type}`).join('；') : '—'),
        cameraMotivation: info.cameraMotivation ?? '—', transition: info.transition ?? '—',
        intent: entry.intent ?? '', events: entry.events ?? [],
      };
    });
  }
  let cursor = 0;
  return planShots.map((shot, index) => {
    const duration = Number(shot.durationSeconds) || 0;
    const result = {
      ...shot, id: shot.id ?? `shot-${String(index + 1).padStart(2, '0')}`,
      start: cursor, end: cursor + duration * fps, startSeconds: cursor / fps, endSeconds: cursor / fps + duration,
      durationSeconds: duration, description: shot.description ?? '（无描述）', intent: '',
      events: shot.events ?? [],
    };
    cursor += duration * fps;
    return result;
  });
}

function buildPlayer({ finalJob, preview, fps, at = 0, positionLabel, onTime = () => {} }) {
  const wrap = element('div', { class: 'player' });
  let mode = finalJob ? 'final' : (preview ? 'preview' : 'none');
  let video = null;
  let image = null;
  let range = null;
  let frameLabel = null;
  let playButton = null;
  const frames = Number(preview?.frames) || 0;
  let frame = 0;
  let previewTimer = null;
  let lastSeconds = Number(at) || 0;
  let finalFailed = false;
  let decodeTimer = null;
  const toggles = [];
  let showPreview = null;

  const finalBox = element('div', { class: 'player-media' });
  const previewBox = element('div', { class: 'player-media' });
  const fallback = element('div', { class: 'notice', hidden: true });

  if (finalJob) {
    video = element('video', { id: 'studio-player', class: 'media', controls: true, preload: 'metadata', playsinline: true, src: `/api/jobs/${finalJob.id}/files/final.mp4` });
    const finalLink = element('a', { class: 'muted', href: `/api/jobs/${finalJob.id}/files/final.mp4`, target: '_blank', rel: 'noopener' }, '在新标签打开成片文件');
    video.addEventListener('loadedmetadata', () => {
      if (decodeTimer) { clearTimeout(decodeTimer); decodeTimer = null; }
      if (Number(at) > 0) video.currentTime = Math.min(Number(at), Math.max(0, video.duration - 0.05));
      if (mode === 'final' && positionLabel) positionLabel.textContent = `${fmtTime(video.currentTime)} · ${finalJob.input?.outputLayout === 'portrait' ? '竖屏成片' : '成片'}`;
    }, { once: true });
    video.addEventListener('error', () => {
      finalFailed = true;
      if (frames) switchMode('preview', { notice: '本机 Chrome 无法解码该成片，已切换到 Godot 预演帧；成片文件仍可直接打开。' });
    });
    video.addEventListener('timeupdate', () => {
      lastSeconds = video.currentTime;
      if (mode !== 'final') return;
      if (positionLabel) positionLabel.textContent = `${fmtTime(video.currentTime)} · ${finalJob.input?.outputLayout === 'portrait' ? '竖屏成片' : '成片'}`;
      onTime(video.currentTime);
    });
    finalBox.append(video, finalLink);
    wrap.append(finalBox);
    if (frames) {
      decodeTimer = setTimeout(() => {
        decodeTimer = null;
        if (mode !== 'final' || video.readyState >= 1 || document.visibilityState !== 'visible') return;
        finalFailed = true;
        switchMode('preview', { notice: '本机 Chrome 暂未解码成片（video.readyState=0），已切换到 Godot 预演帧；可点“成片”重试，或直接打开成片文件。' });
      }, 5000);
    }
  }

  if (preview && frames) {
    image = element('img', { id: 'preview-frame', class: 'media preview-frame', alt: 'Godot 真实预演帧', loading: 'eager' });
    const showFrame = () => {
      frame = Math.max(0, Math.min(frames - 1, Math.round(frame)));
      image.src = `/api/preview/${preview.job_id}/frame/${frame}`;
      if (range) range.value = String(frame);
      const seconds = frame / fps;
      if (mode === 'preview') {
        lastSeconds = seconds;
        if (positionLabel) positionLabel.textContent = `${fmtTime(seconds)} · Godot 预演`;
        onTime(seconds);
      }
      if (frameLabel) frameLabel.textContent = `帧 ${frame} / ${frames} · ${fmtTime(seconds)} / ${fmtTime(frames / fps)}`;
    };
    showPreview = () => {
      if (previewTimer) { clearInterval(previewTimer); previewTimer = null; if (playButton) playButton.textContent = '播放预演'; }
      frame = Math.round(lastSeconds * fps);
      showFrame();
    };
    playButton = element('button', { type: 'button', class: 'primary' }, '播放预演');
    const playPreview = () => {
      if (previewTimer) {
        clearInterval(previewTimer); previewTimer = null; playButton.textContent = '播放预演'; return;
      }
      playButton.textContent = '暂停预演';
      previewTimer = setInterval(() => {
        frame += 1;
        if (frame >= frames) frame = 0;
        showFrame();
      }, 1000 / fps);
    };
    playButton.addEventListener('click', playPreview);
    range = element('input', { type: 'range', min: '0', max: String(Math.max(0, frames - 1)), value: '0', step: '1', 'aria-label': '预演帧位置' });
    range.addEventListener('input', () => {
      if (previewTimer) { clearInterval(previewTimer); previewTimer = null; playButton.textContent = '播放预演'; }
      frame = Number(range.value); showFrame();
    });
    frameLabel = element('small', { class: 'muted' }, '');
    previewBox.append(image, element('div', { class: 'player-controls' }, playButton, range), frameLabel);
    wrap.append(previewBox);
    frame = Math.round((Number(at) || 0) * fps);
    showFrame();
  }

  const switchMode = (target, { notice = '' } = {}) => {
    mode = target;
    finalBox.hidden = target !== 'final';
    previewBox.hidden = target !== 'preview';
    fallback.hidden = !notice;
    if (notice) fallback.textContent = notice;
    if (target !== 'final' && video) video.pause();
    if (target === 'preview' && showPreview) showPreview();
    if (target === 'final' && video) {
      finalFailed = false;
      video.currentTime = lastSeconds;
      video.play().catch(() => {});
    }
    for (const item of toggles) item.setAttribute('aria-pressed', String(item.dataset.mode === target));
  };

  if (finalJob && preview && frames) {
    const makeToggle = (target, text) => {
      const control = element('button', { type: 'button', class: 'secondary', 'aria-pressed': mode === target }, text);
      control.dataset.mode = target;
      control.addEventListener('click', () => switchMode(target));
      toggles.push(control);
      return control;
    };
    wrap.prepend(element('div', { class: 'player-tabs' }, makeToggle('final', '成片'), makeToggle('preview', 'Godot 预演帧')));
    previewBox.hidden = mode !== 'preview';
    wrap.append(fallback);
  }
  const position = element('div', { class: 'player-position', role: 'status' }, positionLabel ?? '');
  wrap.append(position);

  if (!finalJob && !(preview && frames)) {
    wrap.append(element('div', { class: 'placeholder' }, '该方案还没有可播放的成片或预演。可先正式生产，或在方案版本里查看 Godot 预演帧。'));
  }

  const seek = seconds => {
    const value = Math.max(0, Number(seconds) || 0);
    lastSeconds = value;
    if (mode === 'final' && video) {
      video.currentTime = Math.max(0, Math.min(value, video.duration || value));
      if (positionLabel) positionLabel.textContent = `${fmtTime(value)} · 成片`;
      onTime(value);
      return;
    }
    if (preview && frames && showPreview) {
      if (mode !== 'preview') switchMode('preview');
      frame = Math.round(value * fps);
      showPreview();
    }
  };
  const play = () => {
    if (mode === 'final' && video) return video.play().catch(() => {});
    if (preview && frames && playButton && !previewTimer) playButton.click();
    return null;
  };
  const pause = () => {
    if (video) video.pause();
    if (previewTimer) { clearInterval(previewTimer); previewTimer = null; if (playButton) playButton.textContent = '播放预演'; }
  };
  const currentTime = () => (mode === 'final' && video ? video.currentTime : lastSeconds);
  return { node: wrap, seek, play, pause, currentTime, mode: () => mode };
}

function shotDetailNode(shot) {
  if (!shot) return muted('方案载入后可选择镜头。');
  return element('dl', { class: 'kv' },
    element('dt', {}, '镜头'), element('dd', {}, `${shot.id} · ${fmtTime(shot.startSeconds)}–${fmtTime(shot.endSeconds)}`),
    element('dt', {}, '景别 / 角度'), element('dd', {}, `${shot.shotSize} · ${shot.angle}`),
    element('dt', {}, '焦段 / 运动'), element('dd', {}, `${shot.lensMm}mm · ${shot.movement}`),
    element('dt', {}, '时长'), element('dd', {}, `${Number(shot.durationSeconds).toFixed(1)} 秒`),
    element('dt', {}, '动作'), element('dd', {}, shot.action),
    element('dt', {}, '机位动机'), element('dd', {}, shot.cameraMotivation),
    element('dt', {}, '转场'), element('dd', {}, shot.transition),
    shot.events?.length ? element('dt', {}, '事件') : null,
    shot.events?.length ? element('dd', {}, ...shot.events.map(event => element('div', {}, `${event.id ?? event.type} · ${event.type}${event.target ? ` → ${event.target}` : ''}`))) : null);
}

async function directorPage(ctx) {
  const { projects, project, detail } = await resolveProject(ctx);
  if (!detail) return card(element('h2', {}, '暂无项目'), muted('请先在项目管理中创建项目。'), group(button('前往项目管理', () => navigate({ view: 'projects' }))));
  const jobs = await api('/api/jobs', undefined, ctx.signal);
  const plans = detail.plans ?? [];
  const planId = plans.some(plan => plan.id === route.plan) ? route.plan : (plans.find(plan => plan.status === 'approved')?.id ?? plans[0]?.id ?? null);
  if (planId !== route.plan && planId) setRouteSilently({ plan: planId, shot: null, task: null, at: null, media: null });

  const context = contextBar({ projects, project, detail, activeView: 'director' });
  const flow = await flowPanel(ctx, { project, detail });
  if (!planId) {
    return element('div', { class: 'stack' }, context,
      card(element('h2', {}, '还没有导演方案'),
        muted('剧本已就绪后，可从 W2 制作流程发起导演创作，或直接使用导演服务做一次方案试验。'),
        group(button('前往剧本工作台', () => navigate({ view: 'script', project: project.id })))),
      flow,
      directTaskCard(ctx, { project, detail, planRecord: null }));
  }

  const planRecord = await api(`/api/plans/${planId}`, undefined, ctx.signal);
  const shots = shotsFromPlan(planRecord);
  let selectedShot = shots.find(shot => shot.id === route.shot) ?? shots[0] ?? null;
  if (selectedShot && selectedShot.id !== route.shot) setRouteSilently({ shot: selectedShot.id, at: selectedShot.startSeconds.toFixed(2) });

  const finalJob = finalJobFor(jobs, planId) ?? (route.job ? jobs.find(job => job.id === route.job && job.input?.planVersionId === planId) ?? null : null);
  const preview = planRecord.preview?.job_id && Number(planRecord.preview.frames) > 0 ? planRecord.preview : null;
  const fps = Number(planRecord.dsl?.project?.fps) || 30;

  const positionLabel = element('span', { class: 'player-position-text' }, '选择镜头或拖动播放器定位');
  let timelineItems = [];
  const player = buildPlayer({
    finalJob, preview, fps,
    at: Number(route.at) > 0 ? Number(route.at) : (selectedShot?.startSeconds ?? 0),
    positionLabel,
    onTime: seconds => {
      for (const item of timelineItems) {
        item.node.classList.toggle('active', seconds >= item.shot.startSeconds && seconds < Math.max(item.shot.endSeconds, item.shot.startSeconds + 0.01));
      }
    },
  });

  const shotList = element('div', { class: 'shot-list' });
  const shotRows = new Map();
  for (const shot of shots) {
    const row = button(element('div', { class: 'stack' },
      element('h3', {}, `${shot.id} · ${shot.shotSize}`),
      element('small', { class: 'muted' }, `${Number(shot.durationSeconds).toFixed(1)}s · ${shot.movement}`),
      element('small', {}, shot.description)),
    () => selectShot(shot, { play: true }), 'shot-row');
    row.dataset.shot = shot.id;
    shotRows.set(shot.id, row);
    shotList.append(row);
  }

  const detailBox = element('div', { id: 'shot-detail', class: 'stack' }, shotDetailNode(selectedShot));
  const reworkShotLabel = element('strong', {}, selectedShot?.id ?? '—');
  const reworkShotInput = element('input', { type: 'hidden', name: 'shotId', value: selectedShot?.id ?? '' });
  const reworkCard = buildReworkCard({ planRecord, shotLabel: reworkShotLabel, shotInput: reworkShotInput });
  const productionCard = buildProductionCard({ project, detail, planRecord });

  const timeline = element('div', { class: 'timeline' },
    element('div', { class: 'timeline-head' },
      element('strong', {}, '时间轴 · 点击镜头定位播放位置'),
      positionLabel),
    element('div', { class: 'timeline-track' }, ...shots.map(shot => {
      const item = element('button', { type: 'button', class: 'timeline-item', 'data-shot': shot.id },
        element('strong', {}, fmtTime(shot.startSeconds)),
        element('span', { class: 'timeline-label' }, `${shot.id} · ${Number(shot.durationSeconds).toFixed(1)}s · ${shot.shotSize}`),
        element('small', {}, shot.description));
      item.addEventListener('click', () => selectShot(shot, { play: true }));
      timelineItems.push({ shot, node: item });
      return item;
    })));

  function selectShot(shot, { play = false } = {}) {
    selectedShot = shot;
    for (const [id, row] of shotRows) row.classList.toggle('selected', id === shot.id);
    for (const item of timelineItems) item.node.classList.toggle('selected', item.shot.id === shot.id);
    detailBox.replaceChildren(shotDetailNode(shot));
    reworkShotLabel.textContent = shot.id;
    reworkShotInput.value = shot.id;
    player.seek(shot.startSeconds);
    if (play) player.play();
    setRouteSilently({ shot: shot.id, at: shot.startSeconds.toFixed(2) });
    tell(`已定位 ${shot.id} · ${fmtTime(shot.startSeconds)}`);
  }
  for (const [id, row] of shotRows) row.classList.toggle('selected', id === selectedShot?.id);
  for (const item of timelineItems) item.node.classList.toggle('selected', item.shot.id === selectedShot?.id);

  const versionPanel = await buildVersionPanel(ctx, { planRecord, plans, project, selectedShotId: selectedShot?.id });
  const subtask = await buildSubtaskPanel(ctx, { planRecord, project, plans });

  const mediaTitle = finalJob ? `成片 ${shortId(finalJob.id)}` : preview ? `Godot 预演 · ${preview.frames} 帧` : '无可播放产物';
  const bench = element('div', { class: 'bench' },
    element('div', { class: 'bench-col' }, card(element('h2', {}, `分镜 · ${shots.length} 个镜头`), shotList)),
    element('div', { class: 'bench-col' },
      card(element('h2', {}, mediaTitle), player.node,
        finalJob ? group(button('打开成片任务与审片', () => navigate({ view: 'review', project: project.id, plan: planId, job: finalJob.id }))) : null),
      timeline),
    element('div', { class: 'bench-col' },
      card(element('h2', {}, '选中镜头'), detailBox),
      reworkCard,
      productionCard,
      subtask));

  return element('div', { class: 'stack' },
    context,
    planSummary({ planRecord, plan: planRecord.plan, project, finalJob, preview }),
    bench,
    versionPanel,
    flow,
    directTaskCard(ctx, { project, detail, planRecord }));
}

function planSummary({ planRecord, plan, project, finalJob, preview }) {
  return card(element('div', { class: 'stack' },
    element('div', { class: 'actions' },
      element('h2', {}, `方案 v${planRecord.versionNo}`),
      pill(planRecord.status, planRecord.status === 'approved' ? 'ok' : 'warn'),
      pill(`来源 ${planRecord.source}`, 'neutral'),
      planRecord.parentId ? pill('子方案', 'info') : null,
      finalJob ? pill('已有成片', 'ok') : pill('无成片', 'warn')),
    element('p', {}, plan?.logline ?? '（该版本只有可编译 DSL，没有导演展示方案）'),
    plan?.visualThesis ? muted(plan.visualThesis) : null,
    element('dl', { class: 'kv' },
      element('dt', {}, '导演任务'), element('dd', {}, planRecord.directorTaskId ?? '—'),
      element('dt', {}, 'DSL'), element('dd', {}, `${planRecord.dsl?.timeline?.length ?? 0} 段 · ${shortId(planRecord.dslSha256 ?? '', 12)}`),
      element('dt', {}, '预演'), element('dd', {}, preview ? `${preview.frames} 帧 · 真实 Godot · ${shortId(preview.hash ?? '', 12)}` : '无预演记录'),
      element('dt', {}, '成片'), element('dd', {}, finalJob ? `${shortId(finalJob.id)} · ${jobStage(finalJob)}` : '尚未生成成片'))));
}

function buildProductionCard({ project, detail, planRecord }) {
  if (planRecord.status !== 'approved') {
    return card(element('h2', {}, '正式生产'),
      element('p', { class: 'notice' }, '该方案尚未确认。正式生产门禁会拒绝草稿方案；请先在 W2 人工确认处通过方案。'));
  }
  return card(element('h2', {}, '正式生产'),
    muted('使用当前已确认方案版本的 DSL 生产；后端会再次校验方案归属与 DSL 一致性。'),
    group(button('按当前方案正式生产', async () => {
      const plan = await api(`/api/plans/${planRecord.id}`);
      if (!plan.dsl?.timeline?.length) throw new Error('当前版本没有可编译 DSL');
      const scriptBody = detail.scripts.find(script => script.id === plan.scriptVersionId)?.body ?? '';
      const job = await api('/api/jobs', {
        id: crypto.randomUUID(), mode: 'import', dsl: plan.dsl,
        projectId: plan.projectId, scriptVersionId: plan.scriptVersionId, planVersionId: plan.id,
        directorTaskId: plan.directorTaskId, outputLayout: 'portrait',
        brief: plan.plan?.logline ?? '方案生产', script: scriptBody,
        voice: '自然的普通话，语速适中。',
      });
      navigate({ view: 'runs', project: project.id, plan: plan.id, job: job.id });
      tell(`生产任务 ${job.id} 已提交`);
    }, 'primary')));
}

function buildReworkCard({ planRecord, shotLabel, shotInput }) {
  const parentTask = planRecord.directorTaskId;
  const note = parentTask
    ? muted(`父任务 ${parentTask}。提交后生成子任务，再从子任务保存子方案；父方案 v${planRecord.versionNo} 保留可切回。`)
    : element('p', { class: 'notice' }, '该方案没有关联导演任务，无法从工作台提交镜头返工。请先发起导演任务或 W2 制作流程。');
  return card(element('h2', {}, '镜头级返工'),
    element('p', {}, '选中镜头：', shotLabel, element('span', { class: 'muted' }, '（点击左侧分镜或时间轴切换）')),
    note,
    form(submit('提交镜头返工'), async data => {
      if (!parentTask) throw new Error('该方案没有关联导演任务');
      const shotId = String(data.get('shotId') ?? '').trim();
      const feedback = String(data.get('feedback') ?? '').trim();
      if (shotId.length < 4) throw new Error('请先选择一个镜头');
      if (feedback.length < 4) throw new Error('返工意见至少 4 个字');
      const idempotencyKey = `rework:${planRecord.id}:${shotId}:${hashText(feedback)}`;
      const started = await api(`/api/director/tasks/${parentTask}/rework`, {
        shotId, instruction: feedback, idempotencyKey, parentPlanId: planRecord.id, title: `返工 ${shotId}`,
      });
      if (started.available === false) throw new Error(started.error);
      const childTaskId = started.task.id;
      navigate({ view: 'director', project: planRecord.projectId, plan: planRecord.id, shot: shotId, task: childTaskId });
      tell(`返工子任务 ${childTaskId} 已创建（父任务 ${parentTask}）`);
    }, shotInput,
      field('返工意见（自然语言，可指定时长 / 景别 / 动作）', area('feedback', '', 4)),
      element('small', { class: 'muted' }, '重复点击会用同一个幂等键提交；后端按幂等键复用同一子任务（待 H 落地后验收）。')));
}

async function buildSubtaskPanel(ctx, { planRecord, project, plans }) {
  const taskId = route.task;
  if (!taskId) {
    const children = (plans ?? []).filter(plan => plan.parentId === planRecord.id);
    if (!children.length) return null;
    return card(element('h2', {}, '子方案'),
      muted('由返工产生，父方案仍保留。'),
      element('div', { class: 'table-list' }, ...children.map(child => button(
        `子方案 v${child.versionNo} · ${child.status} · 父任务 ${shortId(child.directorTaskId ?? '')}`,
        () => navigate({ view: 'director', project: planRecord.projectId, plan: child.id, shot: null, at: null, task: null }), 'item'))));
  }
  const stateLabel = element('strong', {}, '加载中…');
  const stateDetail = element('small', { class: 'muted' }, taskId);
  const saveButton = button('保存为子方案', async () => {
    const saved = await api('/api/plans/from-director', {
      directorTaskId: taskId, projectId: planRecord.projectId, scriptVersionId: planRecord.scriptVersionId ?? null, parentPlanId: planRecord.id,
    });
    navigate({ view: 'director', project: planRecord.projectId, plan: saved.id, shot: route.shot, task: null, at: route.at });
    tell(`子方案 v${saved.versionNo} 已保存；父方案 v${planRecord.versionNo} 仍可切回`);
  }, 'primary');
  saveButton.disabled = true;
  const cancelButton = button('取消子任务', async () => {
    await api(`/api/director/tasks/${taskId}/cancel`, {});
    tell('子任务取消请求已提交');
  });
  let approved = false;
  async function refresh() {
    try {
      const current = await api(`/api/director/tasks/${taskId}`, undefined, ctx.signal);
      if (current.available === false) {
        stateLabel.textContent = '导演服务不可用';
        stateDetail.textContent = current.error ?? '导演 Agent 未启动';
        return true;
      }
      const task = current.task;
      stateLabel.textContent = `${task.state} · ${task.phase ?? ''}`;
      stateDetail.textContent = `父任务 ${task.parentTaskId ?? '—'} · 方案 v${task.planVersion ?? '—'} · 更新 ${fmtDate(task.updatedAt)}`;
      if (task.state === 'awaiting_review' && !approved) {
        await api(`/api/director/tasks/${taskId}/review`, { decision: 'approve', notes: '工作台确认返工方案', reviewer: 'workbench' });
        approved = true;
        tell('返工方案已提交导演复核通过，等待结果产物');
      }
      saveButton.disabled = !['succeeded', 'awaiting_review'].includes(task.state);
      return !['queued', 'running', 'awaiting_review'].includes(task.state);
    } catch (error) {
      if (error.name === 'AbortError') return true;
      stateLabel.textContent = '读取失败';
      stateDetail.textContent = error.message;
      return true;
    }
  }
  const finished = await refresh();
  if (!finished) {
    const tick = async () => {
      if (ctx.version !== pageVersion) return;
      const done = await refresh();
      if (!done) schedule(tick, 3000);
    };
    schedule(tick, 3000);
  }
  return card(element('h2', {}, '返工子任务跟踪'),
    element('div', { class: 'subtask-line' }, element('span', {}, '状态'), stateLabel),
    stateDetail,
    group(button('刷新子任务', () => refresh()), saveButton, cancelButton));
}

async function buildVersionPanel(ctx, { planRecord, plans, project, selectedShotId }) {
  let parent = planRecord.parentId ? plans.find(plan => plan.id === planRecord.parentId) : null;
  if (planRecord.parentId && !parent) parent = await api(`/api/plans/${planRecord.parentId}`, undefined, ctx.signal).catch(() => null);
  const children = plans.filter(plan => plan.parentId === planRecord.id);
  const diff = planRecord.parentId ? await api(`/api/plans/${planRecord.id}/diff`, undefined, ctx.signal).catch(() => null) : null;
  const noteShots = [...new Set(String(planRecord.reviewNotes ?? '').match(/shot-[0-9a-z-]+/g) ?? [])];

  return card(element('h2', {}, '方案版本、父子关系与复核意见'),
    element('dl', { class: 'kv' },
      element('dt', {}, '当前版本'), element('dd', {}, `v${planRecord.versionNo} · ${planRecord.status} · ${planRecord.source}`),
      element('dt', {}, '父方案'), element('dd', {}, parent ? `v${parent.versionNo} · ${parent.status}` : '首个版本'),
      element('dt', {}, '子方案'), element('dd', {}, children.length ? children.map(child => `v${child.versionNo}(${child.status})`).join('、') : '无')),
    group(parent ? button(`查看父方案 v${parent.versionNo}`, () => navigate({ view: 'director', project: project.id, plan: parent.id, shot: null, at: null, task: null }), 'primary') : null,
      ...children.map(child => button(`查看子方案 v${child.versionNo}`, () => navigate({ view: 'director', project: project.id, plan: child.id, shot: null, at: null, task: null }))),
      button('按当前方案重新出片', () => navigate({ view: 'director', project: project.id, plan: planRecord.id, shot: null, at: null, job: null }))),
    diff ? element('div', { class: 'diff-list' },
      element('strong', {}, '与父版本的差异'),
      element('p', { class: 'muted' }, `新增 ${diff.added.length} · 删除 ${diff.removed.length} · 修改 ${diff.changed.length}。${diff.note ?? ''}`),
      diff.changed.length ? element('p', {}, `修改条目：${diff.changed.join('、')}`) : null,
      selectedShotId && diff.changed.includes(selectedShotId) ? pill(`当前选中 ${selectedShotId} 已变化`, 'info') : null) : null,
    planRecord.reviewNotes ? element('div', { class: 'stack' },
      element('strong', {}, '独立复核意见'),
      element('pre', {}, planRecord.reviewNotes),
      noteShots.length ? group(...noteShots.map(shotId => button(`定位 ${shotId}`, () => {
        const target = shotsFromPlan(planRecord).find(shot => shot.id === shotId);
        if (!target) { tell(`当前 DSL 中没有 ${shotId}`); return; }
        navigate({ view: 'director', project: project.id, plan: planRecord.id, shot: shotId, at: target.startSeconds.toFixed(2) });
      }))) : null) : muted('该版本没有保存复核意见。'));
}

async function flowPanel(ctx, { project, detail }) {
  const flowTaskId = route.flow ?? null;
  const startForm = form(submit('提交到 n8n 导演创作（W2）'), async data => {
    const script = data.get('script') ?? '';
    const lines = script.split('\n').map(line => line.trim()).filter(Boolean);
    if (!data.get('brief').trim() && !lines.length) throw new Error('请填写创作需求或台词');
    const started = await api('/api/ops/tasks', {
      workflow_id: 'W2', project_id: project.id,
      input: {
        title: data.get('title') || detail.name, brief: data.get('brief'), script, lines,
        script_version_id: route.script ?? detail.scripts[0]?.id ?? null, assets: [],
        output_layout: 'portrait', voice: data.get('voice'),
      },
    });
    navigate({ view: 'director', project: project.id, plan: null, shot: null, flow: started.task.task_id });
    tell(`W2 已提交：${started.task.task_id}（n8n ${started.n8n}）`);
  },
    field('方案标题', input('title', { value: detail.name, maxlength: '200' })),
    field('创作需求（15–30 秒竖屏）', area('brief', detail.brief ?? '', 5)),
    field('台词（每行一句，可留空）', area('script', detail.scripts.find(item => item.id === (route.script ?? detail.scripts[0]?.id))?.body ?? '', 4)),
    field('配音指导', input('voice', { value: '自然的普通话，语速适中，情绪克制。' })));

  if (!flowTaskId) {
    return card(element('h2', {}, '从剧本发起导演创作（n8n W2）'),
      muted('工作台只提交需求；W2 由 n8n 调调度适配器，再调独立导演服务的异步任务。'),
      element('details', {}, element('summary', {}, '展开 W2 提交表单'), startForm));
  }

  let flow = null;
  try { flow = await api(`/api/ops/tasks/${flowTaskId}`, undefined, ctx.signal); } catch (error) {
    if (error.name === 'AbortError') throw error;
    return card(element('h2', {}, 'W2 制作流程'), element('p', { class: 'notice' }, `调度适配器不可用：${error.message}`), group(button('重试读取', () => draw())));
  }
  const task = flow.task;
  const stageStrip = element('div', { class: 'stage-strip' }, ...Object.entries(task.stages ?? {}).map(([name, stage]) =>
    element('div', { class: 'stage', 'data-state': stage.status }, name, element('small', {}, STATUS_TEXT[stage.status] ?? stage.status))));
  const planVersionId = task.stages?.plan_save?.data?.plan_version_id ?? null;
  const directorTaskId = task.stages?.director_plan?.data?.director_task_id ?? null;
  const gate = task.status === 'waiting_approval' ? task : null;
  const chainTaskId = task.stages?.confirm?.data?.chain_task_id ?? task.side_effect?.chain_task_id ?? null;
  const studioJobId = task.stages?.prepare?.data?.job_id ?? null;

  const confirmBlock = gate ? card(element('h3', {}, '人工确认方案'),
    element('p', {}, gate.confirm?.prompt ?? '请确认导演方案与 Godot 预演帧。'),
    planVersionId ? muted(`方案版本 ${planVersionId}${directorTaskId ? ` · 导演任务 ${directorTaskId}` : ''}`) : null,
    form(submit('确认并进入生产'), async data => {
      const result = await api(`/api/ops/tasks/${flowTaskId}/confirm`, { approve: true, notes: data.get('notes') ?? '' });
      const chain = result.side_effect?.chain_task_id ?? null;
      navigate({ view: 'director', project: project.id, plan: planVersionId, shot: null, flow: chain ?? flowTaskId });
      tell(`方案已确认${chain ? `，生产任务 ${chain}` : ''}`);
    }, field('确认备注', input('notes', { placeholder: '例如：预演帧通过，按此版本生产' }))),
    form(submit('驳回方案'), async data => {
      await api(`/api/ops/tasks/${flowTaskId}/confirm`, { approve: false, notes: data.get('notes') || '方案未通过' });
      navigate({ view: 'director', project: project.id, plan: planVersionId, shot: null, flow: flowTaskId });
    }, field('驳回意见', input('notes', { required: true })))) : null;

  const errorBlock = ['failed', 'blocked', 'interrupted'].includes(task.status) ? element('div', { class: 'stack' },
    element('p', { class: 'notice' }, `${task.error_code ?? ''} ${task.error ?? ''}`),
    group(button('从失败阶段重试', async () => {
      await api(`/api/ops/tasks/${flowTaskId}/retry`, {});
      await api(`/api/ops/tasks/${flowTaskId}/run`, {});
      draw();
    }))) : null;

  const tick = async () => {
    if (ctx.version !== pageVersion) return;
    try {
      const current = await api(`/api/ops/tasks/${flowTaskId}`, undefined, ctx.signal);
      if (current.task.status !== task.status || current.task.current_stage !== task.current_stage) { draw(); return; }
    } catch { /* 保留手动刷新 */ }
    schedule(tick, 4000);
  };
  schedule(tick, 4000);

  return card(element('h2', {}, 'W2 制作流程'),
    element('p', {}, `W2 ${task.task_id} · ${STATUS_TEXT[task.status] ?? task.status} · 当前阶段 ${task.current_stage ?? '—'}`),
    stageStrip,
    directorTaskId ? muted(`导演任务 ${directorTaskId}`) : null,
    planVersionId ? group(button('载入已保存方案', () => navigate({ view: 'director', project: project.id, plan: planVersionId, shot: null, flow: null }))) : null,
    chainTaskId ? group(button('打开生产任务', () => navigate({ view: 'runs', project: project.id, plan: planVersionId, job: studioJobId }))) : null,
    confirmBlock, errorBlock,
    group(button('刷新流程状态', () => draw())));
}

function directTaskCard(ctx, { project, detail, planRecord }) {
  const taskId = route.task && !planRecord ? route.task : null;
  const cardNode = card(element('h2', {}, '单次导演任务（直连导演服务）'),
    muted(taskId ? `任务 ${taskId} 运行中；成功后会保存为方案版本。` : '用于快速试验一条方案；正式生产请用 W2 制作流程或方案版本。'),
    form(submit('发起导演方案'), async data => {
      const payload = {
        title: data.get('title') || detail.name, brief: data.get('brief'), script: data.get('script') || null,
        mode: 'api', reviewRequired: false, productionId: project.id,
        tags: ['workbench', project.id], idempotencyKey: `studio:${project.id}:${hashText(`${data.get('brief')}|${data.get('script')}`)}`,
      };
      const started = await api('/api/director/tasks', payload);
      if (started.available === false) throw new Error(started.error);
      navigate({ view: 'director', project: project.id, plan: null, shot: null, task: started.task.id });
      tell(`导演任务 ${started.task.id} 已提交`);
    },
      field('方案标题', input('title', { value: detail.name, maxlength: '200' })),
      field('创作需求 / 剧本要点', area('brief', detail.brief ?? '', 5)),
      field('台词（每行一句，可留空）', area('script', detail.scripts.find(item => item.id === (route.script ?? detail.scripts[0]?.id))?.body ?? '', 4))));

  if (taskId) {
    const state = element('strong', {}, '加载中…');
    const detailLine = element('small', { class: 'muted' }, '');
    const poll = async () => {
      try {
        const current = await api(`/api/director/tasks/${taskId}`, undefined, ctx.signal);
        if (current.available === false) { state.textContent = '导演服务不可用'; detailLine.textContent = current.error ?? ''; return true; }
        const task = current.task;
        state.textContent = `${task.state} · ${task.phase ?? ''}`;
        detailLine.textContent = `父任务 ${task.parentTaskId ?? '—'} · 方案 v${task.planVersion ?? '—'} · ${fmtDate(task.updatedAt)}`;
        if (['awaiting_review', 'succeeded'].includes(task.state)) {
          await api(`/api/director/tasks/${taskId}/result`, undefined, ctx.signal);
          const saved = await api('/api/plans/from-director', {
            directorTaskId: taskId, projectId: project.id, scriptVersionId: route.script ?? detail.scripts[0]?.id ?? null,
            parentPlanId: planRecord?.id ?? null,
          });
          navigate({ view: 'director', project: project.id, plan: saved.id, shot: null, task: null });
          tell(`方案 v${saved.versionNo} 已保存`);
          return true;
        }
        if (['failed', 'cancelled', 'timed_out'].includes(task.state)) {
          tell(`导演任务 ${task.id} ${task.state}：${task.failure?.message ?? '未返回原因'}`);
          return true;
        }
      } catch (error) {
        if (error.name === 'AbortError') return true;
        state.textContent = '读取失败'; detailLine.textContent = error.message; return true;
      }
      schedule(poll, 2500);
      return false;
    };
    cardNode.append(element('div', { class: 'stack' }, element('div', { class: 'subtask-line' }, element('span', {}, '状态'), state),
      detailLine, group(button('刷新导演任务', () => poll()), button('取消任务', async () => { await api(`/api/director/tasks/${taskId}/cancel`, {}); tell('取消请求已提交'); }))));
    poll();
  }
  return cardNode;
}

/* ---------------- 素材工作台 ---------------- */

function assetMetaRows(item) {
  const source = item.source ?? item.origin ?? item.provenance ?? null;
  const license = item.license ?? item.rights ?? null;
  const actions = item.actions ?? item.descriptor?.actions ?? item.capabilities?.actions ?? null;
  const rows = [
    ['来源', source != null ? textValue(source) : '未登记（待 G 素材字段合入 /api/resources）'],
    ['许可', license != null ? textValue(license) : '未登记（待 G 素材字段合入）'],
    ['可用动作', Array.isArray(actions) ? (actions.join('、') || '—') : (actions != null ? textValue(actions) : '未登记（待 G 合入）')],
  ];
  if (item.descriptorStatus || item.descriptor_status) rows.push(['描述符', item.descriptorStatus ?? item.descriptor_status]);
  if (item.blockReason || item.production_block_reason) rows.push(['阻断原因', item.production_block_reason]);
  if (item.sha256) rows.push(['哈希', shortId(item.sha256, 16)]);
  if (item.frames != null) rows.push(['帧数', String(item.frames)]);
  return rows;
}

async function resourcesPage(ctx) {
  const { projects, project, detail } = await resolveProject(ctx);
  const records = await api('/api/resources', undefined, ctx.signal);
  const search = input('keyword', { placeholder: '搜索名称、类别或资产 ID', type: 'search', 'aria-label': '搜索素材' });
  const kind = element('select', { 'aria-label': '筛选素材类别' }, element('option', { value: '' }, '全部类别'),
    ...Object.entries({ character: '角色', prop: '道具', scene: '场景', action: '动作', 参考文件: '参考文件' }).map(([value, label]) => element('option', { value }, label)));
  const list = element('div', { class: 'media-grid' });
  function renderList() {
    const keyword = search.value.trim().toLowerCase();
    const filtered = records.filter(item => (!kind.value || item.kind === kind.value) && `${item.name} ${item.id} ${item.kind}`.toLowerCase().includes(keyword));
    list.replaceChildren(...filtered.map(item => {
      const url = '/api/resources/' + encodeURIComponent(item.id);
      const meta = assetMetaRows(item);
      let media = null;
      if (item.thumbnail) media = element('img', { src: item.thumbnail, alt: item.name, class: 'media asset-preview', loading: 'lazy' });
      if (/^\.(png|jpe?g|gif|webp)$/.test(item.suffix)) media = element('img', { src: url, alt: item.name, class: 'media', loading: 'lazy' });
      if (/^\.(wav|mp3)$/.test(item.suffix)) media = element('audio', { src: url, controls: true, preload: 'none' });
      if (item.suffix === '.mp4') media = element('video', { src: url, controls: true, preload: 'none', class: 'media' });
      return card(media, element('h3', {}, item.name), element('small', { class: 'muted' }, item.id),
        element('div', { class: 'actions' }, pill(item.archived ? '已归档' : item.production ? '可用版本' : '参考文件', item.archived ? 'neutral' : item.production ? 'ok' : 'warn'),
          item.kind ? pill(item.kind, 'neutral') : null),
        element('dl', { class: 'kv' }, ...meta.map(([label, value]) => [element('dt', {}, label), element('dd', {}, value)])),
        form(submit('保存'), async data => {
          const result = await api(url, { ...Object.fromEntries(data), archived: data.has('archived'), voiceAllowed: data.has('voiceAllowed') });
          Object.assign(item, result);
          renderList();
          tell('素材信息已保存');
        }, field('名称', input('name', { value: item.name, required: true })), field('标签与备注', input('notes', { value: item.notes ?? '' })),
        field('归档', input('archived', { type: 'checkbox', checked: item.archived })),
        item.suffix === '.wav' ? field('我有权将此录音用于生成音色', input('voiceAllowed', { type: 'checkbox', checked: item.voiceAllowed })) : null));
    }));
    if (!filtered.length) list.append(muted('没有匹配的素材。'));
  }
  search.addEventListener('input', renderList);
  kind.addEventListener('change', renderList);
  renderList();
  return element('div', { class: 'stack' },
    contextBar({ projects, project, detail, activeView: 'resources' }),
    card(element('h2', {}, '上传参考文件'), form(submit('上传参考文件'), async data => {
      const file = data.get('file');
      if (!file.size || file.size > 8 * 1024 * 1024) throw new Error('请选择 8 MiB 以内的文件');
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      records.unshift(await api('/api/resources', { filename: file.name, base64 }));
      renderList();
      tell('参考文件已保存');
    }, group(input('file', { type: 'file', required: true, accept: 'image/png,image/jpeg,image/gif,image/webp,audio/wav,audio/mpeg,audio/mp4,image/png' })))),
    element('div', { class: 'asset-fields' }, search, kind), list);
}

/* ---------------- 审片工作台 ---------------- */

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

async function reviewPage(ctx) {
  const projects = await api('/api/projects', undefined, ctx.signal);
  const jobs = await api('/api/jobs', undefined, ctx.signal);
  if (!projects.length) return card(muted('暂无项目。'));
  const planJobs = jobs.filter(job => job.input?.planVersionId === route.plan);
  let jobId = jobs.some(job => job.id === route.job) ? route.job
    : (planJobs.find(job => job.stages?.compose?.status === 'succeeded')?.id ?? planJobs[0]?.id ?? jobs[0]?.id ?? null);
  const job = jobs.find(item => item.id === jobId) ?? null;
  const projectId = job?.input?.projectId ?? route.project ?? projects[0].id;
  const project = projects.find(item => item.id === projectId) ?? projects[0];
  if (route.project !== project.id) setRouteSilently({ project: project.id });
  const detail = await api(`/api/projects/${project.id}`, undefined, ctx.signal).catch(() => null);
  if (jobId !== route.job) setRouteSilently({ job: jobId });
  const context = contextBar({ projects, project, detail, activeView: 'review' });
  const projectName = new Map(projects.map(item => [item.id, item.name]));

  const list = element('div', { class: 'table-list' });
  for (const item of jobs) {
    list.append(card(
      element('div', { class: 'actions' }, element('h3', {}, (item.input?.brief || '生产任务').slice(0, 40)),
        pill(statusLabel[item.status] ?? item.status, item.status === 'succeeded' ? 'ok' : item.status === 'failed' ? 'danger' : 'neutral'),
        pill(`${(item.notes ?? []).length} 条意见`, 'neutral')),
      muted(`${projectName.get(item.input?.projectId) ?? '未关联项目'} · ${shortId(item.id)} · ${fmtDate(item.created)}`),
      group(button('打开任务与审片', () => navigate({ view: 'review', project: item.input?.projectId ?? project.id, plan: item.input?.planVersionId ?? null, job: item.id }), 'primary'))));
  }

  if (!job) {
    return element('div', { class: 'stack' }, context,
      card(element('h2', {}, '人工审片'), muted('暂无生产任务。')),
      list);
  }

  const plan = job.input?.planVersionId && detail ? detail.plans.find(item => item.id === job.input.planVersionId) : null;
  const player = jobMedia(job, { timeline: true });
  const notesBox = element('div', { class: 'table-list' });
  for (const note of job.notes ?? []) {
    const seconds = parseSeconds(note.at);
    notesBox.append(element('div', { class: 'note-row' },
      element('div', { class: 'actions' }, pill(note.at || '整片', 'neutral'), element('small', { class: 'muted' }, fmtDate(note.created)),
        note.severity ? pill(`严重度 ${note.severity}`, note.severity === 'critical' ? 'danger' : 'warn') : null,
        note.status ? pill(note.status, 'neutral') : null,
        note.shot ? pill(`镜头 ${note.shot}`, 'info') : null),
      element('p', {}, note.text),
      element('div', { class: 'actions' },
        Number.isFinite(seconds) && player ? button(`定位 ${note.at} 秒`, () => { player.seek(seconds); player.play(); }) : null)));
  }
  if (!(job.notes ?? []).length) notesBox.append(muted('还没有审片意见。播放成片后按时间点记录。'));

  return element('div', { class: 'grid' },
    element('div', { class: 'stack' }, context,
      card(element('h2', {}, '人工审片'),
        element('p', {}, '选中生产任务后，可在任务详情中查看画面、配音与字幕，保存带时间点的审片意见。'),
        muted('多模态艺术评审 Agent 属于后续阶段；当前工作台不展示为已实现。')),
      list),
    card(element('h2', {}, `审片 · ${(job.input?.brief || '生产任务').slice(0, 32)}`),
      element('div', { class: 'actions' }, pill(statusLabel[job.status] ?? job.status, 'neutral'),
        plan ? pill(`方案 v${plan.versionNo} · ${plan.status}`, plan.status === 'approved' ? 'ok' : 'warn') : null,
        element('small', { class: 'muted' }, `${projectName.get(job.input?.projectId) ?? project.name} · ${job.id}`)),
      player?.node ?? muted('该任务还没有可播放的成片。'),
      group(button('返回任务中心', () => navigate({ view: 'runs', project: project.id, plan: job.input?.planVersionId, job: job.id })),
        job.input?.planVersionId ? button('回到对应方案版本', () => navigate({ view: 'director', project: project.id, plan: job.input.planVersionId, job: job.id, shot: null, at: null })) : null),
      form(submit('保存审片意见'), async data => {
        const text = String(data.get('text') ?? '').trim();
        if (!text) throw new Error('请填写审片意见');
        await api(`/api/jobs/${job.id}/notes`, { at: data.get('at'), text, shot: data.get('shot') || undefined });
        navigate({ view: 'review', project: project.id, plan: job.input?.planVersionId, job: job.id }, { push: false });
        tell('审片意见已保存');
      }, group(field('时间段', input('at', { placeholder: '00:04.5' })), player ? button('使用播放位置', () => {
        const at = page.querySelector('input[name=at]');
        if (at) at.value = player.currentTime().toFixed(2);
      }) : null),
        field('关联镜头（可选）', input('shot', { placeholder: 'shot-02' })),
        field('审片意见', area('text', '', 3))),
      notesBox));
}

/** 任务的成片 + 镜头时间轴（任务中心与审片共用）。 */
function jobMedia(job, { timeline = false } = {}) {
  if (!job || job.stages?.compose?.status !== 'succeeded') return null;
  const video = element('video', { class: 'media', controls: true, preload: 'metadata', playsinline: true, src: `/api/jobs/${job.id}/files/final.mp4` });
  const shots = job.input?.dsl?.timeline ? shotsFromPlan({ dsl: job.input.dsl, plan: {} }) : [];
  const position = element('div', { class: 'player-position', role: 'status' }, '—');
  const items = [];
  const player = {
    node: element('div', { class: 'player' }, video),
    seek: seconds => { video.currentTime = Math.max(0, Number(seconds) || 0); },
    play: () => video.play().catch(() => {}),
    currentTime: () => video.currentTime,
  };
  video.addEventListener('timeupdate', () => {
    position.textContent = `${fmtTime(video.currentTime)} · ${video.duration ? fmtTime(video.duration) : '—'}`;
    for (const item of items) item.node.classList.toggle('active', video.currentTime >= item.shot.startSeconds && video.currentTime < item.shot.endSeconds);
  });
  player.node.append(position);
  if (timeline && shots.length) {
    const track = element('div', { class: 'timeline-track compact' }, ...shots.map(shot => {
      const item = element('button', { type: 'button', class: 'timeline-item', 'data-shot': shot.id },
        element('strong', {}, fmtTime(shot.startSeconds)), element('span', {}, `${shot.id} · ${Number(shot.durationSeconds).toFixed(1)}s`));
      item.addEventListener('click', () => { player.seek(shot.startSeconds); player.play(); tell(`已定位 ${shot.id}`); });
      items.push({ shot, node: item });
      return item;
    }));
    player.node.append(element('div', { class: 'timeline' }, element('strong', {}, '镜头时间轴'), track));
  }
  return player;
}

/* ---------------- 任务中心 ---------------- */

function failedStageOf(job) {
  const explicit = Object.keys(steps).find(name => ['failed', 'interrupted'].includes(job.stages?.[name]?.status));
  if (explicit) return explicit;
  if (job.status === 'interrupted') {
    return Object.keys(steps).find(name => job.stages?.[name]?.status === 'running') ?? null;
  }
  return null;
}

function nextActionText(job) {
  const running = Object.keys(steps).find(name => job.stages?.[name]?.status === 'running');
  if (job.status === 'queued') return '排队中，等待 n8n 推进；可取消或等待。';
  if (job.status === 'running') return `正在${steps[running] ?? '执行'}，可取消。`;
  if (job.status === 'interrupted') return '任务长时间没有推进，已完成阶段已保留；可从中断处续跑，或先取消再排查 n8n。';
  const failed = failedStageOf(job);
  if (failed === 'voice') return '画面已保留。可修复配音服务后重试，或改台词后续跑。';
  if (failed === 'quality') return '合成结果已保留，可先查看技术日志。';
  if (['direct', 'review'].includes(failed)) return '检查模型连接，或更换模型后继续。';
  if (failed === 'render') return '可查看渲染日志，修复后从中断处续跑。';
  if (failed === 'compile') return '可查看编译日志，或回到方案版本修改 DSL。';
  if (job.status === 'cancelled') return '任务已取消；已完成阶段与旧成片仍保留。';
  return '—';
}

async function runsPage(ctx) {
  const [jobs, projects] = await Promise.all([api('/api/jobs', undefined, ctx.signal), api('/api/projects', undefined, ctx.signal)]);
  const projectName = new Map(projects.map(item => [item.id, item.name]));
  const projectsById = new Map(projects.map(item => [item.id, item]));
  const status = element('select', { 'aria-label': '筛选运行状态' }, element('option', { value: '' }, '全部状态'),
    ...Object.entries(statusLabel).map(([value, label]) => element('option', { value, selected: route.status === value }, label)));
  const projectFilter = element('select', { 'aria-label': '筛选项目' }, element('option', { value: '' }, '全部项目'),
    ...projects.map(item => element('option', { value: item.id, selected: route.project === item.id }, item.name)));
  const keyword = input('keyword', { type: 'search', placeholder: '搜索任务号或需求', 'aria-label': '搜索任务' });

  const queue = jobs.filter(job => job.status === 'queued');
  const failed = jobs.filter(job => ['failed', 'interrupted'].includes(job.status));
  const queueRows = queue.map((job, index) => {
    const cancel = button('取消排队', async () => { await api(`/api/jobs/${job.id}/cancel`, {}); tell(`任务 ${shortId(job.id)} 已取消`); draw(); });
    return element('div', { class: 'queue-row' },
      element('strong', {}, `第 ${index + 1} 位 · ${shortId(job.id)}`),
      element('span', { class: 'muted' }, `${projectName.get(job.input?.projectId) ?? '未关联项目'} · ${jobStage(job)} · ${fmtDate(job.created)}`),
      group(cancel));
  });
  const queueCard = card(element('h2', {}, '排队与待处理'),
    element('div', { class: 'queue-summary' },
      pill(`排队 ${queue.length}`, queue.length ? 'warn' : 'neutral'),
      pill(`失败/中断 ${failed.length}`, failed.length ? 'danger' : 'neutral'),
      pill(`运行中 ${jobs.filter(job => job.status === 'running').length}`, 'info')),
    queue.length ? element('div', { class: 'table-list' }, ...queueRows) : muted('当前没有排队任务。'));

  const list = element('div', { class: 'stack' });
  const filtered = () => jobs.filter(job =>
    (!status.value || job.status === status.value)
    && (!projectFilter.value || job.input?.projectId === projectFilter.value)
    && (!keyword.value.trim() || `${job.id} ${job.input?.brief ?? ''}`.toLowerCase().includes(keyword.value.trim().toLowerCase())));
  function renderList() {
    const rows = filtered();
    list.replaceChildren(...rows.map(job => {
      const failedStage = failedStageOf(job);
      return card(
        element('div', { class: 'actions' }, element('h3', {}, (job.input?.brief || '项目试镜').slice(0, 36)),
          pill(statusLabel[job.status] ?? job.status, job.status === 'succeeded' ? 'ok' : job.status === 'failed' ? 'danger' : 'warn'),
          element('small', { class: 'muted' }, shortId(job.id))),
        muted(`${projectName.get(job.input?.projectId) ?? '未关联项目'} · ${jobStage(job)} · ${fmtDate(job.created)}`),
        job.error ? element('p', { class: 'notice' }, `${failedStage ? steps[failedStage] + '阶段 · ' : ''}${job.error}`) : null,
        muted(nextActionText(job)),
        group(button('打开详情与产物', () => navigate({ view: 'runs', project: job.input?.projectId ?? null, plan: job.input?.planVersionId ?? null, job: job.id }), 'primary'),
          job.stages?.compose?.status === 'succeeded' ? button('播放成片', () => navigate({ view: 'runs', project: job.input?.projectId ?? null, plan: job.input?.planVersionId ?? null, job: job.id })) : null,
          ['queued', 'running'].includes(job.status) ? button('取消', async () => { await api(`/api/jobs/${job.id}/cancel`, {}); tell(`任务 ${shortId(job.id)} 已取消`); draw(); }) : null,
          ['failed', 'interrupted'].includes(job.status) ? button(job.status === 'interrupted' ? '从中断处续跑' : '重试', async () => {
            await api(`/api/jobs/${job.id}/retry`, {});
            tell(`任务 ${shortId(job.id)} 已重新排队`);
            draw();
          }, 'primary') : null));
    }));
    if (!rows.length) list.append(muted('没有符合条件的任务。'));
  }
  status.addEventListener('change', () => { setRouteSilently({ status: status.value || null }); renderList(); });
  projectFilter.addEventListener('change', () => { setRouteSilently({ project: projectFilter.value || null }); renderList(); });
  keyword.addEventListener('input', renderList);
  renderList();

  if (!route.job) {
    return element('div', { class: 'stack' }, queueCard,
      card(element('h2', {}, '任务列表'), element('div', { class: 'asset-fields' }, status, projectFilter, keyword), list));
  }

  const job = jobs.find(item => item.id === route.job);
  if (!job) return element('div', { class: 'stack' }, queueCard, card(element('h2', {}, '任务不存在'), muted(`没有找到任务 ${route.job}。`), group(button('返回任务列表', () => navigate({ view: 'runs', job: null })))));
  const project = projectsById.get(job.input?.projectId) ?? null;
  const detail = project ? await api(`/api/projects/${project.id}`, undefined, ctx.signal).catch(() => null) : null;
  const plan = job.input?.planVersionId && detail ? detail.plans.find(item => item.id === job.input.planVersionId) : null;
  const stagePanel = element('div', { class: 'stage-strip' }, ...Object.entries(steps).map(([name, label]) => {
    const stage = job.stages?.[name];
    return element('div', { class: 'stage', 'data-state': stage?.status }, label, element('small', {}, statusLabel[stage?.status] ?? '待运行'),
      stage?.result?.model ? element('small', {}, stage.result.model) : null,
      stage?.result?.tokens != null ? element('small', {}, `${stage.result.tokens} tokens`) : null);
  }));

  const files = await api(`/api/jobs/${job.id}/files`, undefined, ctx.signal).catch(() => []);
  const player = jobMedia(job, { timeline: true });
  if (['queued', 'running'].includes(job.status)) schedule(() => draw(), 3000);

  const detailCard = card(
    element('div', { class: 'actions' }, element('h2', {}, (job.input?.brief || '项目试镜').slice(0, 40)),
      pill(statusLabel[job.status] ?? job.status, job.status === 'succeeded' ? 'ok' : job.status === 'failed' ? 'danger' : 'warn')),
    element('dl', { class: 'kv' },
      element('dt', {}, '任务'), element('dd', {}, job.id),
      element('dt', {}, '项目'), element('dd', {}, project ? project.name : '未关联项目'),
      element('dt', {}, '方案版本'), element('dd', {}, plan ? `v${plan.versionNo} · ${plan.status}` : '未关联方案'),
      element('dt', {}, '剧本版本'), element('dd', {}, job.input?.scriptVersionId ? shortId(job.input.scriptVersionId, 12) : '—'),
      element('dt', {}, '创建 / 更新'), element('dd', {}, `${fmtDate(job.created)} / ${fmtDate(job.updated)}`),
      element('dt', {}, '导演模型（当时快照）'), element('dd', {}, job.models?.director
        ? `${job.models.director.providerModelName ?? job.models.director.modelId} · ${job.models.director.providerName ?? '—'} · 快照 ${shortId(job.models.director.configSnapshotId ?? '—')} · v${job.models.director.configVersion ?? '—'}`
        : '未记录（旧任务没有模型快照）'),
      element('dt', {}, '复核模型（当时快照）'), element('dd', {}, job.models?.reviewer
        ? `${job.models.reviewer.providerModelName ?? job.models.reviewer.modelId} · ${job.models.reviewer.providerName ?? '—'} · 快照 ${shortId(job.models.reviewer.configSnapshotId ?? '—')} · v${job.models.reviewer.configVersion ?? '—'}`
        : '未记录或未绑定'),
      element('dt', {}, '参数摘要'), element('dd', {}, job.models?.director?.params
        ? `temperature ${job.models.director.params.temperature ?? '—'} · maxTokens ${job.models.director.params.maxTokens ?? '—'} · timeout ${job.models.director.params.timeoutMs ?? '—'}ms${job.models.director.paramsSkipped?.length ? ` · 未发送：${job.models.director.paramsSkipped.map(item => item.key).join('、')}` : ''}`
        : '—')),
    stagePanel,
    job.error ? element('p', { class: 'notice' }, `${failedStageOf(job) ? steps[failedStageOf(job)] + '阶段 · ' : ''}${job.error}`) : null,
    job.review ? element('p', { class: 'notice' }, `成片终审：${job.review.technical_pass ? '技术检查通过' : '技术检查未通过'} · `
      + `${job.review.status === 'fail' ? '命中硬失败，阻止通过' : '待人工终审'}`
      + `${job.review.semantic ? `（语义评审：${job.review.semantic}）` : ''}`
      + `${(job.review.blocking ?? []).length ? `｜拦截项 ${job.review.blocking.join('、')}` : ''}`) : null,
    muted(nextActionText(job)),
    player?.node ?? null,
    group(
      ['queued', 'running'].includes(job.status) ? button('取消任务', async () => { await api(`/api/jobs/${job.id}/cancel`, {}); tell('已取消；旧任务与成片仍可打开'); draw(); }) : null,
      ['failed', 'interrupted', 'cancelled'].includes(job.status) ? button(job.status === 'interrupted' ? '从中断处续跑' : '重试', async () => { await api(`/api/jobs/${job.id}/retry`, {}); tell('已重新排队'); draw(); }, 'primary') : null,
      ['failed', 'interrupted', 'cancelled'].includes(job.status) ? element('details', {}, element('summary', {}, '更换模型后继续'),
        button('对未完成阶段使用最新模型设置', async () => { await api(`/api/jobs/${job.id}/retry`, { latest: true }); tell('已用最新模型设置重新排队'); draw(); })) : null,
      job.parent ? button('查看上一版', () => navigate({ view: 'runs', project: job.input?.projectId ?? null, job: job.parent.id })) : null,
      button('回到对应方案版本', () => navigate({ view: 'director', project: job.input?.projectId ?? null, plan: job.input?.planVersionId ?? null, job: job.id, shot: null }))),
    files.length ? element('details', {}, element('summary', {}, '产物与技术日志'), element('div', { class: 'files' }, ...files.map(name => element('a', { href: `/api/jobs/${job.id}/files/${name}`, download: name }, name)))) : null,
    (job.notes ?? []).length ? element('details', {}, element('summary', {}, '审片意见'), ...(job.notes ?? []).map(note => element('p', {}, `${note.at || '整片'} · ${note.text}`))) : null,
    form(submit('保存审片意见'), async data => {
      const text = String(data.get('text') ?? '').trim();
      if (!text) throw new Error('请填写审片意见');
      await api(`/api/jobs/${job.id}/notes`, { at: data.get('at'), text });
      navigate({ view: 'runs', project: job.input?.projectId ?? null, job: job.id }, { push: false });
      tell('审片意见已保存');
    }, group(field('时间段', input('at', { placeholder: '00:04.5' })), player ? button('使用播放位置', () => {
      const at = page.querySelector('input[name=at]');
      if (at) at.value = player.currentTime().toFixed(2);
    }) : null),
      field('审片意见', area('text', '', 2))),
    job.stages?.render?.status === 'succeeded' ? form(submit('保留画面并重新合成'), async data => {
      const next = await api(`/api/jobs/${job.id}/revise`, { ...Object.fromEntries(data), id: crypto.randomUUID() });
      navigate({ view: 'runs', project: job.input?.projectId ?? null, job: next.id });
    }, field('台词局部返工', area('script', (job.input?.lines ?? []).join('\n')))) : null);

  return element('div', { class: 'grid' }, element('div', { class: 'stack' }, queueCard, card(element('h2', {}, '任务列表'), list)), detailCard);
}

/* ---------------- 模型与 Agent 管理 ---------------- */

const PROVIDER_KINDS = [['language', '通用语言模型'], ['vision', '视觉模型'], ['image', '图像生成模型'], ['tts', 'TTS 模型']];
const PROVIDER_PROTOCOLS = [['openai-compatible', 'OpenAI Compatible'], ['llama-cpp', 'llama.cpp 本地'], ['custom-endpoint', '自定义第三方兼容端点'], ['cosyvoice-local', 'CosyVoice 本地'], ['image-generic', '图像生成通用']];
const ADAPTER_STATUS_TEXT = { available: '可用', not_installed: '未安装', unavailable: '不可用' };
const MODEL_CATEGORIES = [['language', '语言'], ['vision', '视觉理解'], ['image', '图像生成'], ['tts', '语音'], ['embedding', '向量'], ['other', '其他']];
const CAP_LABELS = {
  text: '文本生成', tools: '工具调用', toolResult: '工具结果回填', structuredOutput: '原生结构化输出',
  jsonPrompt: '提示词 JSON', imageInput: '图片输入理解', videoInput: '视频输入理解', streaming: '流式输出',
  image: '图片（旧字段）', multimodal: '多模态（旧字段）',
};
const PROBE_TONE = { verified: 'ok', 'probe-only': 'ok', 'declared-only': 'warn', stale: 'warn', unknown: 'info', unsupported: 'danger', conflict: 'danger', error: 'danger' };
const ROLE_STATUS_TEXT = {
  ready: '可用', configured_not_wired: '已配置，未接入执行', unbound: '未绑定', disabled: '模型/供应商不可用',
  capability_gap: '能力未验证或不满足', error: '配置异常',
};

function toneForStatus(status) {
  if (status === 'ready') return 'ok';
  if (status === 'configured_not_wired') return 'warn';
  if (status === 'unbound') return 'info';
  return 'danger';
}

function connectionBadge(provider) {
  const connection = provider.connection ?? {};
  if (connection.status === 'ok') return pill(`连接正常${connection.modelsCount == null ? '' : ` · ${connection.modelsCount} 个模型`}`, 'ok');
  if (!connection.status || connection.status === 'unknown') return pill('未检测连接', 'info');
  if (connection.status === 'auth_failed') return pill('认证失败', 'danger');
  if (connection.status === 'timeout') return pill('连接超时', 'danger');
  if (connection.status === 'dns_error' || connection.status === 'refused') return pill('无法连接', 'danger');
  if (connection.status === 'invalid_response') return pill('接口格式不兼容', 'danger');
  return pill(`连接失败：${connection.status}`, 'danger');
}

function capabilityLine(row) {
  const declared = row.declared === null ? '未声明' : (row.declared ? '声明支持' : '声明不支持');
  const probed = row.probed === null ? '未实测' : (row.probed ? '实测支持' : '实测不支持');
  return element('div', { class: 'actions' },
    element('strong', {}, row.label),
    pill(declared, row.declared === true ? 'neutral' : 'info'),
    pill(probed, row.probed === true ? 'ok' : row.probed === false ? 'danger' : 'info'),
    pill(row.statusLabel, PROBE_TONE[row.status] ?? 'info'));
}

function capabilityPanel(matrix) {
  if (!matrix) return muted('没有能力矩阵');
  const rows = matrix.items.filter(row => row.probeable || row.requiredForRole || row.optionalForRole || row.declared !== null);
  return element('div', { class: 'stack' },
    element('div', { class: 'actions' },
      pill(`实测通过 ${matrix.summary.verified}`, matrix.summary.verified ? 'ok' : 'info'),
      pill(`不支持 ${matrix.summary.unsupported}`, matrix.summary.unsupported ? 'danger' : 'neutral'),
      pill(`未知 ${matrix.summary.unknown}`, 'info'),
      pill(`探测异常 ${matrix.summary.error}`, matrix.summary.error ? 'danger' : 'neutral'),
      matrix.probe.state === 'fresh' ? pill('探测有效', 'ok') : pill(matrix.probe.state === 'stale' ? '探测已失效' : '未探测', 'warn')),
    ...rows.map(capabilityLine),
    matrix.gaps.length ? element('p', { class: 'notice' }, `该角色仍缺：${matrix.gaps.map(gap => `${gap.label}（${gap.statusLabel}）`).join('、')}`) : null,
    matrix.probe.reasons?.length ? muted(`探测失效原因：${matrix.probe.reasons.join('；')}`) : null,
    matrix.conflicts.length ? element('p', { class: 'notice' }, `声明与实测冲突：${matrix.conflicts.map(item => `${item.label} ${item.note}`).join('；')}`) : null);
}

function numericOrNull(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function modelOptionLabel(model, providers) {
  const provider = providers.find(item => item.id === model.providerId);
  const probe = model.capabilityMatrix?.probe?.state === 'fresh' ? '已探测' : '未探测/失效';
  return `${model.displayName || model.providerModelName}（${provider?.name ?? '—'} · ${probe}）`;
}
async function modelsPage(ctx) {
  const { projects, project, detail } = await resolveProject(ctx);
  const [providers, models, bindings, usage, readiness, migration, executionCatalog] = await Promise.all([
    api('/api/providers', undefined, ctx.signal), api('/api/models', undefined, ctx.signal),
    api('/api/agent-bindings', undefined, ctx.signal), api('/api/usage', undefined, ctx.signal),
    api('/api/model-readiness', undefined, ctx.signal), api('/api/model-migration/report', undefined, ctx.signal),
    api('/api/execution/adapters', undefined, ctx.signal),
  ]);
  const adapters = executionCatalog.adapters ?? [];
  const modelsByProvider = new Map(providers.map(item => [item.id, models.filter(model => model.providerId === item.id)]));

  const readinessCard = card(
    element('h2', {}, '配置是否实际可用'),
    muted(`角色 ${readiness.summary.roles} 个 · 已绑定且能力通过 ${readiness.summary.ready} 个 · 已接入执行 ${readiness.summary.wired} 个 · 当前可直接执行：${readiness.summary.executable.map(key => AGENT_LABELS[key] ?? key).join('、') || '无'}`),
    element('div', { class: 'table-list' }, ...Object.values(readiness.roles).map(role => card(
      element('div', { class: 'actions' }, element('h3', {}, role.label),
        pill(ROLE_STATUS_TEXT[role.status] ?? role.status, toneForStatus(role.status)),
        role.wired ? pill('已接入执行层', 'ok') : pill('仅配置，未接入', 'warn')),
      role.modelId ? muted(`模型：${role.modelName ?? role.modelId} · 供应商：${role.providerName ?? '—'} · 配置版本 v${role.configVersion}`) : muted('当前角色没有绑定模型。'),
      role.reasons?.length ? element('p', { class: 'notice' }, role.reasons.join('；')) : null,
      muted(`下一步：${role.nextAction}`)))));

  const providerCards = element('div', { class: 'table-list' });
  for (const provider of providers) {
    const bound = modelsByProvider.get(provider.id) ?? [];
    const testResult = element('div', { class: 'muted' }, provider.connection?.error ? `最近错误：${provider.connection.error}` : '');
    providerCards.append(card(
      element('div', { class: 'actions' }, element('h3', {}, provider.name),
        pill(PROVIDER_KINDS.find(kind => kind[0] === provider.providerType)?.[1] ?? provider.providerType, 'neutral'),
        connectionBadge(provider),
        pill(provider.enabled ? '启用' : '已停用', provider.enabled ? 'ok' : 'warn'),
        pill(provider.credential?.configured ? `密钥已配置 · 尾号 ${provider.keyLast4}` : '无密钥（允许本地服务）', 'neutral')),
      element('dl', { class: 'kv' },
        element('dt', {}, '协议'), element('dd', {}, PROVIDER_PROTOCOLS.find(kind => kind[0] === provider.protocol)?.[1] ?? provider.protocol),
        element('dt', {}, 'Base URL'), element('dd', {}, provider.baseUrl),
        element('dt', {}, '支持接口'), element('dd', {}, (provider.supportedInterfaces ?? []).join(' / ') || '未声明'),
        element('dt', {}, '模型数'), element('dd', {}, String(bound.length)),
        element('dt', {}, '最近检测'), element('dd', {}, provider.connection?.checkedAt ? `${fmtDate(provider.connection.checkedAt)} · ${provider.connection.latencyMs ?? '—'}ms` : '从未检测'),
        element('dt', {}, '配置版本'), element('dd', {}, `v${provider.configVersion ?? 1}`)),
      group(
        button('测试连接', async () => {
          const report = await api(`/api/providers/${provider.id}/test`, {});
          tell(report.ok
            ? `连接成功：${report.modelsCount ?? 0} 个模型（${report.shape ?? '—'}，${report.latencyMs}ms）`
            : `连接失败：${report.error ?? report.status}${report.errorKind ? `（${report.errorKind}）` : ''}`);
          draw();
        }),
        button('查看可用模型', async () => {
          const list = await api(`/api/providers/${provider.id}/models`);
          tell(list.available ? `可用模型：${(list.models ?? []).map(model => model.name).join('、') || '（空列表）'}` : `模型列表不可用：${list.note ?? '未知原因'}`);
        }),
        button('同步模型目录', async () => {
          const result = await api(`/api/providers/${provider.id}/models/sync`, { defaultRole: 'script_writer' });
          tell(`同步完成：新增 ${result.created.length} 个，已存在 ${result.unchanged.length + result.updated.length} 个，供应商未返回 ${result.missing.length} 个（未删除、未改名）`);
          draw();
        }),
        button(provider.enabled ? '停用供应商' : '启用供应商', async () => {
          await apiRequest('PUT', `/api/providers/${provider.id}`, { enabled: !provider.enabled });
          tell(provider.enabled ? '供应商已停用；历史任务快照不受影响' : '供应商已启用');
          draw();
        }),
        button('归档供应商', async () => {
          await apiRequest('DELETE', `/api/providers/${provider.id}`);
          tell('供应商已归档停用；历史任务与台账引用保留');
          draw();
        })),
      testResult,
      form(submit('保存供应商'), async data => {
        await apiRequest('PUT', `/api/providers/${provider.id}`, {
          name: data.get('name'), baseUrl: data.get('baseUrl'), enabled: data.has('enabled'),
          note: data.get('note'), apiKey: data.get('apiKey') || undefined, clearKey: data.has('clearKey'),
        });
        draw();
      }, field('名称', input('name', { value: provider.name, required: true })),
        field('Base URL', input('baseUrl', { type: 'url', value: provider.baseUrl, required: true })),
        field('API Key（留空保留已保存密钥）', input('apiKey', { type: 'password', autocomplete: 'new-password' })),
        field('清除已保存密钥', input('clearKey', { type: 'checkbox' })),
        field('备注', input('note', { value: provider.note ?? '' })),
        field('启用', input('enabled', { type: 'checkbox', checked: provider.enabled })))));
  }
  if (!providers.length) providerCards.append(muted('尚未配置供应商。本地 llama.cpp 可以不填密钥，Base URL 填 http://127.0.0.1:18080/v1。'));

  const enabledProviders = providers.filter(provider => provider.enabled && !provider.archived);
  const providerSelect = element('select', { name: 'providerId' },
    ...enabledProviders.map(item => element('option', { value: item.id }, item.name)));
  const addModel = card(element('h2', {}, '手工添加模型'),
    enabledProviders.length ? form(submit('添加模型'), async data => {
      await api('/api/models', {
        providerId: data.get('providerId'), modelName: data.get('modelName'), displayName: data.get('displayName'),
        role: data.get('role'), category: data.get('category'), modelVersion: data.get('modelVersion'),
        contextWindowTokens: numericOrNull(data.get('contextWindowTokens')),
        maxOutputTokens: numericOrNull(data.get('maxOutputTokens')),
        capabilities: {
          text: data.has('cap_text'),
          tools: data.has('cap_tools') ? true : null,
          structuredOutput: data.has('cap_structured') ? true : null,
          imageInput: data.has('cap_image') ? true : null,
        },
        paramSupport: { reasoningEffort: data.has('param_reasoning') },
        enabled: data.has('enabled'),
        params: {
          temperature: Number(data.get('temperature') || 0.7), topP: Number(data.get('topP') || 1),
          maxTokens: Number(data.get('maxTokens') || 2048), timeoutMs: Number(data.get('timeoutMs') || 30000),
          retries: Number(data.get('retries') || 1),
        },
      });
      draw();
    },
      field('所属供应商', providerSelect),
      field('供应商实际模型名', input('modelName', { required: true, maxlength: '160', placeholder: '例如 qwen3-4b-instruct' })),
      field('界面显示名', input('displayName', { maxlength: '120', placeholder: '留空则同实际模型名' })),
      field('模型角色 / 业务绑定', element('select', { name: 'role' }, ...Object.entries(AGENT_LABELS).map(([key, label]) => element('option', { value: key }, label)))),
      field('模型类别', element('select', { name: 'category' }, ...MODEL_CATEGORIES.map(([value, label]) => element('option', { value }, label)))),
      field('模型版本（可选）', input('modelVersion', { maxlength: '120', placeholder: '例如 2507-Q4_K_M' })),
      element('div', { class: 'asset-fields' },
        field('已知上下文长度（未知留空）', input('contextWindowTokens', { type: 'number', min: '1', placeholder: '未知不要填' })),
        field('已知最大输出', input('maxOutputTokens', { type: 'number', min: '1', placeholder: '未知留空' })),
        field('temperature', input('temperature', { type: 'number', step: '0.1', value: '0.7', min: '0', max: '2' })),
        field('top_p', input('topP', { type: 'number', step: '0.1', value: '1', min: '0', max: '1' })),
        field('最大输出', input('maxTokens', { type: 'number', value: '2048', min: '64' })),
        field('超时 ms', input('timeoutMs', { type: 'number', value: '30000', min: '1000' })),
        field('重试次数', input('retries', { type: 'number', value: '1', min: '0' }))),
      element('div', { class: 'cap-row' },
        labelCap('cap_text', '文本生成', true),
        labelCap('cap_image', '声明图片输入'),
        labelCap('cap_tools', '声明工具调用'),
        labelCap('cap_structured', '声明原生结构化')),
      field('声明支持 reasoningEffort（仅确认支持时勾选）', input('param_reasoning', { type: 'checkbox' })),
      field('启用', input('enabled', { type: 'checkbox', checked: true }))) : muted('没有启用的供应商，请先新增供应商。'));

  const modelList = element('div', { class: 'table-list' });
  for (const model of models) {
    const provider = providers.find(item => item.id === model.providerId);
    const matrix = model.capabilityMatrix;
    const boundRole = Object.entries(bindings).find(([, binding]) => binding.modelId === model.id)?.[0] ?? null;
    modelList.append(card(
      element('div', { class: 'actions' }, element('h3', {}, model.displayName || model.providerModelName),
        pill(AGENT_LABELS[model.role] ?? model.role, 'neutral'),
        pill(model.enabled ? '启用' : '已停用', model.enabled ? 'ok' : 'warn'),
        pill(model.source === 'provider-sync' ? '目录同步' : model.source === 'legacy-migration' ? '迁移导入' : '手工录入', 'neutral'),
        matrix.probe.state === 'fresh' ? pill('探测有效', 'ok') : pill(matrix.probe.state === 'stale' ? '探测失效' : '未探测', 'warn')),
      muted(`供应商：${provider?.name ?? '—'} · 实际模型名：${model.providerModelName} · 类别：${MODEL_CATEGORIES.find(item => item[0] === model.category)?.[1] ?? model.category} · 配置版本 v${model.configVersion}`),
      muted(`上下文：${model.contextWindowTokens ?? '未知（未伪造）'} · 最大输出：${model.maxOutputTokens ?? '未知'} · 模型版本：${model.modelVersion ?? '未登记'} · 绑定角色：${boundRole ? AGENT_LABELS[boundRole] : '未绑定'}`),
      muted(`参数：temperature ${model.params.temperature} · top_p ${model.params.topP} · 最大 ${model.params.maxTokens} tokens · 超时 ${model.params.timeoutMs}ms · 重试 ${model.params.retries}${model.paramSupport?.reasoningEffort ? ' · reasoningEffort 已声明支持' : ' · reasoningEffort 未声明（不会发送）'}`),
      capabilityPanel(matrix),
      model.probe?.detail ? muted(`最近探测：${fmtDate(model.probe.testedAt)} · ${model.probe.detail}`) : null,
      group(
        button('探测全部能力', async () => {
          await api(`/api/models/${model.id}/test`, { scope: 'full' });
          tell('能力探测完成；请查看逐项状态，未验证能力不会显示为通过');
          draw();
        }),
        button('按角色探测', async () => {
          await api(`/api/models/${model.id}/test`, { scope: 'role' });
          tell('已按该角色必需能力探测');
          draw();
        }),
        button(model.enabled ? '停用模型' : '启用模型', async () => {
          await apiRequest('PUT', `/api/models/${model.id}`, { enabled: !model.enabled });
          draw();
        }),
        button('归档模型', async () => {
          await apiRequest('DELETE', `/api/models/${model.id}`);
          tell('模型已归档停用；历史任务快照与台账保留');
          draw();
        })),
      form(submit('保存模型配置'), async data => {
        await apiRequest('PUT', `/api/models/${model.id}`, {
          displayName: data.get('displayName'), role: data.get('role'), category: data.get('category'),
          modelVersion: data.get('modelVersion'),
          contextWindowTokens: numericOrNull(data.get('contextWindowTokens')),
          maxOutputTokens: numericOrNull(data.get('maxOutputTokens')),
          enabled: data.has('enabled'),
          paramSupport: { reasoningEffort: data.has('param_reasoning') },
          capabilities: {
            text: data.has('cap_text'),
            tools: triState(data.get('cap_tools')),
            structuredOutput: triState(data.get('cap_structured')),
            imageInput: triState(data.get('cap_image')),
          },
          params: {
            temperature: Number(data.get('temperature') || 0.7), topP: Number(data.get('topP') || 1),
            maxTokens: Number(data.get('maxTokens') || 2048), timeoutMs: Number(data.get('timeoutMs') || 30000),
            retries: Number(data.get('retries') || 1),
          },
        });
        tell('模型配置已保存；模型名/地址/版本变化会使旧探测自动失效');
        draw();
      },
        element('div', { class: 'asset-fields' },
          field('界面显示名', input('displayName', { value: model.displayName ?? '' })),
          field('模型角色', element('select', { name: 'role' }, ...Object.entries(AGENT_LABELS).map(([key, label]) => element('option', { value: key, selected: key === model.role }, label)))),
          field('模型类别', element('select', { name: 'category' }, ...MODEL_CATEGORIES.map(([value, label]) => element('option', { value, selected: value === model.category }, label)))),
          field('模型版本', input('modelVersion', { value: model.modelVersion ?? '' }))),
        element('div', { class: 'asset-fields' },
          field('上下文长度', input('contextWindowTokens', { type: 'number', min: '1', value: model.contextWindowTokens ?? '' })),
          field('最大输出', input('maxOutputTokens', { type: 'number', min: '1', value: model.maxOutputTokens ?? '' })),
          field('temperature', input('temperature', { type: 'number', step: '0.1', value: model.params?.temperature ?? 0.7 })),
          field('top_p', input('topP', { type: 'number', step: '0.1', value: model.params?.topP ?? 1 })),
          field('最大 tokens', input('maxTokens', { type: 'number', value: model.params?.maxTokens ?? 2048 })),
          field('超时 ms', input('timeoutMs', { type: 'number', value: model.params?.timeoutMs ?? 30000 })),
          field('重试', input('retries', { type: 'number', value: model.params?.retries ?? 1 }))),
        element('div', { class: 'cap-row' },
          labelCap('cap_text', '声明文本', model.capabilities?.text === true),
          capSelect('cap_image', '图片输入', model.capabilities?.imageInput),
          capSelect('cap_tools', '工具调用', model.capabilities?.tools),
          capSelect('cap_structured', '原生结构化', model.capabilities?.structuredOutput)),
        field('声明支持 reasoningEffort', input('param_reasoning', { type: 'checkbox', checked: model.paramSupport?.reasoningEffort === true })),
        field('启用', input('enabled', { type: 'checkbox', checked: model.enabled })))));
  }
  if (!models.length) modelList.append(muted('暂无模型。可先同步供应商模型目录，或手工添加。'));

  const bindingCards = element('div', { class: 'table-list' });
  for (const [agentKey, binding] of Object.entries(bindings)) {
    const roleModels = models.filter(model => model.role === agentKey && model.enabled);
    const select = element('select', { 'aria-label': `绑定 ${AGENT_LABELS[agentKey]}` },
      element('option', { value: '' }, '未绑定模型'),
      ...roleModels.map(model => element('option', { value: model.id, selected: model.id === binding.modelId }, modelOptionLabel(model, providers))));
    const params = binding.params ?? {};
    const budget = binding.budget ?? {};
    const paramFields = element('div', { class: 'asset-fields' },
      field('temperature 覆盖（留空用模型值）', input('temperature', { type: 'number', step: '0.1', value: params.temperature ?? '' })),
      field('maxTokens 覆盖', input('maxTokens', { type: 'number', value: params.maxTokens ?? '' })),
      field('timeoutMs 覆盖', input('timeoutMs', { type: 'number', value: params.timeoutMs ?? '' })),
      field('reasoningEffort', element('select', { name: 'reasoningEffort' },
        element('option', { value: '', selected: !params.reasoningEffort }, '不发送'),
        ...['low', 'medium', 'high'].map(level => element('option', { value: level, selected: params.reasoningEffort === level }, level)))),
      field('调用次数预算', input('maxCalls', { type: 'number', min: '1', value: budget.maxCalls ?? '' })),
      field('Token 预算', input('maxTokensBudget', { type: 'number', min: '1', value: budget.maxTokens ?? '' })));
    const saveBinding = async () => {
      const paramsNext = {};
      for (const [key, name] of [['temperature', 'temperature'], ['maxTokens', 'maxTokens'], ['timeoutMs', 'timeoutMs']]) {
        const value = numericOrNull(paramFields.querySelector(`input[name="${name}"]`)?.value);
        if (value !== null) paramsNext[key] = value;
      }
      const effort = paramFields.querySelector('select[name="reasoningEffort"]')?.value;
      if (effort) paramsNext.reasoningEffort = effort;
      const maxCalls = numericOrNull(paramFields.querySelector('input[name="maxCalls"]')?.value);
      const maxTokensBudget = numericOrNull(paramFields.querySelector('input[name="maxTokensBudget"]')?.value);
      await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, {
        modelId: select.value || null,
        params: paramsNext,
        budget: (maxCalls || maxTokensBudget) ? { maxCalls, maxTokens: maxTokensBudget } : null,
      });
      tell('角色绑定已保存；只影响新任务，已开始任务使用自己的快照');
      draw();
    };
    bindingCards.append(card(
      element('div', { class: 'actions' }, element('h3', {}, AGENT_LABELS[agentKey]),
        pill(ROLE_STATUS_TEXT[binding.status] ?? binding.status, toneForStatus(binding.status)),
        binding.wired ? pill('已接入执行层', 'ok') : pill('仅配置，未接入', 'warn')),
      muted(binding.modelId ? `当前：${binding.modelName ?? binding.modelId} · ${binding.providerName ?? '—'} · 配置版本 v${binding.configVersion}` : '未绑定；该角色执行时会明确报错，不会静默换模型。'),
      muted(`角色必需能力：${(binding.requiredCapabilities ?? []).map(id => CAP_LABELS[id] ?? id).join('、') || '无'}。可选：${(binding.optionalCapabilities ?? []).map(id => CAP_LABELS[id] ?? id).join('、') || '无'}`),
      binding.reasons?.length ? element('p', { class: 'notice' }, binding.reasons.join('；')) : null,
      muted(`下一步：${binding.nextAction ?? '—'}`),
      group(select,
        button('保存绑定', saveBinding),
        button('解绑', async () => {
          await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, { modelId: null });
          draw();
        }),
        button(binding.enabled === false ? '启用绑定' : '停用绑定', async () => {
          await apiRequest('PUT', `/api/agent-bindings/${agentKey}`, { enabled: binding.enabled === false });
          draw();
        })),
      paramFields));
  }

  const legacyCards = (migration.legacySources ?? []).length
    ? (migration.legacySources ?? []).map(source => card(
      element('div', { class: 'actions' }, element('h3', {}, source.source),
        pill(source.origin === 'settings' ? '旧 settings' : '进程环境变量', 'warn'),
        pill(source.mappable ? '可增量迁移' : '信息不完整', source.mappable ? 'ok' : 'danger')),
      element('dl', { class: 'kv' },
        element('dt', {}, '角色'), element('dd', {}, source.roleLabel ?? source.agentRole),
        element('dt', {}, 'Base URL'), element('dd', {}, source.baseUrl || '缺失'),
        element('dt', {}, '模型名'), element('dd', {}, source.modelName || '缺失'),
        element('dt', {}, '凭据'), element('dd', {}, source.credential?.configured ? '已配置（不显示）' : '未配置')),
      source.issues?.length ? element('p', { class: 'notice' }, source.issues.join('；')) : null))
    : [muted('没有发现旧版导演/复核模型配置（settings 或进程环境变量）。')];

  let migrationArmed = false;
  const migrationButton = button('执行迁移（需二次确认）', async () => {
    if (!migrationArmed) {
      migrationArmed = true;
      migrationButton.textContent = '再次点击确认执行迁移';
      tell('迁移将新增供应商/模型，并在未绑定角色上建立绑定；不会删除任何旧配置。再次点击确认。');
      return;
    }
    const result = await api('/api/model-migration/apply', { dryRun: false, apply: true, applyBindings: true });
    tell(`迁移完成：新增供应商 ${result.createdProviders.length}、模型 ${result.createdModels.length}、绑定 ${result.bindingsCreated.length}；复用供应商 ${result.reusedProviders.length}、模型 ${result.reusedModels.length}`);
    draw();
  });

  const migrationCard = card(
    element('h2', {}, '旧模型配置兼容与迁移'),
    muted(`供应商 ${migration.inventory.providers} · 模型 ${migration.inventory.models} · 已绑定角色 ${migration.inventory.bindings} · 任务 ${migration.inventory.jobs}；旧 settings 仍保留：${migration.legacySettingsStillPresent ? '是' : '否'}`),
    muted(`未绑定角色：${(migration.rolesWithoutBinding ?? []).map(key => AGENT_LABELS[key] ?? key).join('、') || '无'}；绑定指向停用模型：${(migration.bindingsWithDisabled ?? []).map(key => AGENT_LABELS[key] ?? key).join('、') || '无'}`),
    element('p', { class: 'notice' }, `历史任务缺少完整快照：${migration.jobsWithoutSnapshot.length} 个；本轮不回填、不改历史模型名，只在报告中列出。`),
    ...legacyCards,
    group(
      button('只读检查', () => draw()),
      button('演练迁移', async () => {
        const result = await api('/api/model-migration/apply', { dryRun: true });
        tell(`演练：将处理 ${result.plan.length} 个来源；未写库`);
      }),
      migrationButton),
    element('details', {}, element('summary', {}, '迁移规则'),
      element('ul', {}, ...(migration.rules ?? []).map(rule => element('li', {}, rule)))));

  const usageRows = usage.rows.slice(0, 50).map(row => card(element('dl', { class: 'kv' },
    element('dt', {}, '角色'), element('dd', {}, AGENT_LABELS[row.agentRole ?? row.agentKey] ?? row.agentRole ?? row.agentKey),
    element('dt', {}, '模型'), element('dd', {}, `${row.providerModelName ?? row.modelName ?? '—'} · ${row.providerName ?? '—'}`),
    element('dt', {}, '快照'), element('dd', {}, row.configSnapshotId ? shortId(row.configSnapshotId) : '缺快照'),
    element('dt', {}, '调用 / Token'), element('dd', {}, `${row.calls} 次 · ${row.totalTokens} tokens`),
    element('dt', {}, '耗时 / 状态'), element('dd', {}, `${row.durationMs} ms · ${row.status}`),
    element('dt', {}, '记录时间'), element('dd', {}, row.recordedAt))));

  return element('div', { class: 'stack' },
    contextBar({ projects, project, detail, activeView: 'models' }),
    readinessCard,
    card(element('h2', {}, '执行适配器'),
      muted(`已注册 ${adapters.length} 个执行适配器。未实现的适配器显示“未安装 / 不可用”，不会出现在可选来源里。`),
      element('div', { class: 'table-list' }, ...adapters.map(adapter => card(
        element('div', { class: 'actions' }, element('h3', {}, adapter.label),
          pill(ADAPTER_STATUS_TEXT[adapter.status] ?? adapter.status, adapter.status === 'available' ? 'ok' : 'warn'),
          pill(adapter.semantics === 'agent' ? '智能体任务' : '模型请求', 'neutral')),
        muted(`${adapter.id} · 协议：${adapter.protocols.join('、') || '—'} · 配置项：${adapter.configFields.map(item => item.label).join('、') || '—'}`),
        adapter.notes ? muted(adapter.notes) : null)))),
    card(element('h2', {}, '新增供应商'), addProviderForm(adapters)),
    card(element('h2', {}, '供应商'), providerCards),
    addModel,
    card(element('h2', {}, '模型目录、能力与探测状态'), modelList),
    card(element('h2', {}, '业务角色绑定'), bindingCards),
    migrationCard,
    card(element('h2', {}, '调用台账与预算用量'),
      muted(`累计调用 ${usage.aggregate.calls} 次 · ${usage.aggregate.totalTokens == null ? `token 未知（${usage.aggregate.unknownTokenRows} 行未记录）` : `${usage.aggregate.totalTokens} tokens`} · ${usage.aggregate.durationMs} ms · 未知费用行 ${usage.aggregate.unknownCostRows}`),
      usageRows.length ? element('div', { class: 'table-list' }, ...usageRows) : muted('暂无模型调用记录。')));
}

function labelCap(name, text, checked = false) {
  return element('label', {}, input(name, { type: 'checkbox', name, checked }), text);
}

// 能力声明是三态：未声明（不臆测）、声明支持、声明不支持。未声明保存后仍是 null。
function capSelect(name, text, value) {
  const selected = value === true ? 'true' : value === false ? 'false' : '';
  return field(text, element('select', { name },
    element('option', { value: '', selected: selected === '' }, '未声明'),
    element('option', { value: 'true', selected: selected === 'true' }, '声明支持'),
    element('option', { value: 'false', selected: selected === 'false' }, '声明不支持')));
}

function triState(value) {
  return value === 'true' ? true : value === 'false' ? false : null;
}

function adapterConfigValue(field, raw) {
  const text = String(raw ?? '').trim();
  if (!text) return undefined;
  if (field.type === 'number') {
    const value = Number(text);
    if (!Number.isFinite(value)) throw new Error(`${field.label} 必须是数字`);
    return value;
  }
  if (field.type === 'boolean') return text === 'true';
  if (field.type === 'json') {
    try { return JSON.parse(text); } catch { throw new Error(`${field.label} 不是合法 JSON`); }
  }
  return text;
}

function addProviderForm(adapters = []) {
  const available = adapters.filter(adapter => adapter.status === 'available' && adapter.semantics === 'model');
  const extra = element('div', { class: 'asset-fields' });
  const adapterOptions = adapters.map(adapter => {
    const status = adapter.status === 'available' ? '' : `（${ADAPTER_STATUS_TEXT[adapter.status] ?? adapter.status}）`;
    return element('option', { value: adapter.id, disabled: adapter.status !== 'available' }, `${adapter.label}${status}`);
  });
  const adapterSelect = element('select', { name: 'adapterId' },
    element('option', { value: '' }, '按协议自动选择'),
    ...adapterOptions);

  // 适配器决定扩展配置项：只渲染服务端声明的、属于该适配器的字段，不在前端硬编码。
  function renderFields() {
    extra.replaceChildren();
    const descriptor = adapters.find(adapter => adapter.id === adapterSelect.value);
    if (!descriptor) return;
    const fields = descriptor.configFields.filter(field => !['baseUrl', 'apiKey'].includes(field.key));
    if (!fields.length) return;
    extra.append(muted(`${descriptor.label} 扩展配置`));
    for (const field of fields) {
      const attrs = { 'data-adapter-field': field.key, placeholder: field.placeholder ?? '' };
      const control = field.type === 'select'
        ? element('select', { name: `cfg.${field.key}` }, ...(field.options ?? []).map(option => element('option', { value: option.value ?? option }, option.label ?? option)))
        : input(`cfg.${field.key}`, { ...attrs, type: field.type === 'password' ? 'password' : field.type === 'number' ? 'number' : 'text', value: field.default ?? '' });
      extra.append(field(field.label + (field.help ? `（${field.help}）` : ''), control));
    }
  }
  adapterSelect.addEventListener('change', renderFields);

  return form(submit('添加供应商'), async data => {
    const descriptor = adapters.find(adapter => adapter.id === data.get('adapterId'));
    const adapterConfig = {};
    if (descriptor) {
      for (const field of descriptor.configFields) {
        if (['baseUrl', 'apiKey'].includes(field.key)) continue;
        const value = adapterConfigValue(field, data.get(`cfg.${field.key}`));
        if (value !== undefined) adapterConfig[field.key] = value;
      }
    }
    await api('/api/providers', {
      name: data.get('name'), kind: data.get('kind'), protocol: data.get('protocol'),
      adapterId: data.get('adapterId') || undefined,
      adapterConfig: Object.keys(adapterConfig).length ? adapterConfig : undefined,
      baseUrl: data.get('baseUrl'), apiKey: data.get('apiKey') || '', enabled: data.has('enabled'), note: data.get('note'),
    });
    draw();
  },
    field('供应商名称', input('name', { required: true, maxlength: '120' })),
    element('div', { class: 'asset-fields' },
      field('类别', element('select', { name: 'kind' }, ...PROVIDER_KINDS.map(([value, label]) => element('option', { value }, label)))),
      field('协议', element('select', { name: 'protocol' }, ...PROVIDER_PROTOCOLS.map(([value, label]) => element('option', { value }, label))))),
    field('执行适配器', adapterSelect),
    extra,
    field('Base URL', input('baseUrl', { type: 'url', required: true, placeholder: 'http://127.0.0.1:18080/v1' })),
    field('API Key（本地无密钥服务可留空）', input('apiKey', { type: 'password', autocomplete: 'new-password' })),
    field('备注', input('note', { maxlength: '500' })),
    field('启用', input('enabled', { type: 'checkbox', checked: true })),
    available.length ? null : muted('当前没有可用的模型执行适配器：请先确认本地服务或调整适配器状态。'));
}

/* ---------------- 训练 / 系统 / Git ---------------- */

function trainingPage() {
  return element('div', { class: 'stack' },
    card(element('h2', {}, '导演训练与优化（规划中 · 第一阶段未实现）'),
      muted('规划内容：导演优化 Agent、评审结论回写、案例库沉淀与独立优化工作流。'),
      element('ul', {},
        element('li', {}, '导演优化工作流与日常视频生产工作流相互独立，不混入生产流水线。'),
        element('li', {}, '素材生成 Agent、视频内容评审 Agent 在本阶段仅保留扩展接口，未接入工作台。'),
        element('li', {}, '自动发布、复杂时间轴拖拽编辑不在第一阶段范围内。'))));
}

async function settingsPage(ctx) {
  const [settings, services] = await Promise.all([api('/api/settings', undefined, ctx.signal), api('/api/health', undefined, ctx.signal).catch(() => [])]);
  const names = { director: '导演（旧节点配置）', reviewer: '独立复核（旧节点配置）', voice: '配音服务' };
  const serviceCard = card(element('h2', {}, '服务状态'), group(...services.map(service =>
    element('span', { class: 'pill' }, `${service.name} · ${service.ready ? '就绪' : '暂不可用'}`))));
  const settingCards = Object.entries(settings).map(([name, config]) => {
    const legacy = name === 'director' || name === 'reviewer';
    const saveForm = legacy ? element('div', { class: 'stack' },
      element('p', { class: 'notice' }, '该旧节点配置只读保留：导演与复核的运行时模型已改由“模型与 Agent 管理”中的角色绑定和任务快照决定，不再从这里静默兜底。'),
      muted(`旧值：${config.url || '未配置 URL'} · ${config.model || '未配置模型'} · ${config.configured ? '已保存密钥' : '未保存密钥'}`),
      group(button('前往模型与 Agent 管理', () => navigate({ view: 'models' })))) : form(submit('保存'), async data => {
      await api(`/api/settings/${name}`, { ...Object.fromEntries(data), clear: data.has('clear') });
      tell('设置已保存');
      draw();
    },
      field('Base URL', input('url', { type: 'url', value: config.url ?? '', placeholder: name === 'voice' ? '留空使用本地 CosyVoice 服务' : 'https://服务地址/v1' })),
      field('模型', input('model', { value: config.model ?? '', placeholder: name === 'voice' ? '留空使用本地默认配音模型' : '输入提供方模型名' })),
      field('API 密钥', input('key', { type: 'password', autocomplete: 'new-password', placeholder: config.configured ? '已保存，留空保留' : name === 'voice' ? '本地配音无需密钥' : '输入密钥' })),
      field('清除密钥', input('clear', { type: 'checkbox' })));
    return card(element('h2', {}, names[name]), saveForm,
      group(button('测试当前连接', async () => { await api(`/api/settings/${name}/test`, {}); tell(`${names[name]}连接正常`); })));
  });
  const gitCard = card(element('h2', {}, 'Git 版本'), group(button('查看 Git 状态', () => navigate({ view: 'git' }))));
  return element('div', { class: 'stack' }, serviceCard, ...settingCards, gitCard);
}

async function gitPage(ctx) {
  const data = await api('/api/git', undefined, ctx.signal);
  const files = data.status.trimEnd().split('\n').filter(Boolean).map(line => line.slice(3).trim());
  return element('div', { class: 'stack' }, card(element('h2', {}, '本地变更'),
    group(button('导出模型与素材索引', async () => { await api('/api/git/export', {}); tell('索引已导出'); draw(); })),
    element('pre', {}, data.status || '没有待提交的管理文件。'),
    ...(files.length ? [form(submit('提交选定文件'), async data => {
      await api('/api/git', { ...Object.fromEntries(data), files: data.getAll('files') });
      tell('已提交选定文件');
      draw();
    }, ...files.map(file => field(file, input('files', { type: 'checkbox', value: file }))),
      field('提交说明', input('message', { required: true })),
      element('details', {}, element('summary', {}, 'Git 作者信息'), field('作者名', input('author')), field('邮箱', input('email', { type: 'email' }))))] : []),
    element('pre', {}, data.diff)),
  card(element('h2', {}, '提交历史'), element('pre', {}, data.history)));
}

/* ---------------- 渲染入口 ---------------- */

const pages = {
  projects: projectsPage, script: scriptPage, director: directorPage, resources: resourcesPage,
  review: reviewPage, training: trainingPage, models: modelsPage, runs: runsPage,
  settings: settingsPage, git: gitPage,
};

async function draw() {
  const version = ++pageVersion;
  if (activeController) activeController.abort();
  const controller = new AbortController();
  activeController = controller;
  clearTimers();
  const view = pages[route.view] ? route.view : 'projects';
  const title = titles[view] ?? view;
  const header = element('header', { class: 'page-header' }, element('h1', {}, title));
  page.replaceChildren(header, element('p', { class: 'muted' }, '加载中…'));
  for (const item of document.querySelectorAll('.nav-button')) item.setAttribute('aria-current', item.dataset.view === view ? 'page' : 'false');
  try {
    const content = await pages[view]({ route: { ...route }, signal: controller.signal, version });
    if (version === pageVersion && !controller.signal.aborted) page.replaceChildren(header, content);
  } catch (error) {
    if (controller.signal.aborted || version !== pageVersion) return;
    page.replaceChildren(header, element('div', { class: 'stack' }, element('p', { class: 'notice' }, error.message),
      group(button('重试', () => draw()))));
  }
}

for (const item of document.querySelectorAll('.nav-button')) {
  item.addEventListener('click', () => {
    tell('');
    const view = item.dataset.view;
    const keep = { view };
    if (['director', 'resources', 'models', 'review'].includes(view)) {
      for (const key of ['project', 'script', 'plan', 'shot']) if (route[key]) keep[key] = route[key];
    }
    if (view === 'review' && route.job) keep.job = route.job;
    navigate(keep);
  });
}
window.addEventListener('popstate', syncFromLocation);
window.addEventListener('hashchange', syncFromLocation);
remember(route);
if (!location.hash && route.project) history.replaceState(null, '', hashFor(route));
draw();
