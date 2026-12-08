const page = document.querySelector('#page');
const notice = document.querySelector('#notice');
const steps = { direct: '导演', review: '独立复核', compile: '编译', render: 'Godot 渲染', voice: '配音', compose: '合成与字幕', quality: '质检' };
const statusLabel = { queued: '已排队', running: '运行中', failed: '失败', succeeded: '完成', cancelled: '已取消', interrupted: '已中断' };
const titles = {
  projects: '项目管理', script: '剧本工作台', director: '导演工作台', resources: '素材工作台',
  review: '审片工作台', training: '导演训练与优化', models: '模型与 Agent 管理', runs: '生产记录',
  settings: '系统管理', git: 'Git 版本',
};
const AGENT_LABELS = {
  director: '导演 Agent', reviewer: '导演方案复核 Agent', script_writer: '剧本创作 Agent',
  asset_generator: '素材生成 Agent', video_reviewer: '视频内容评审 Agent', optimizer: '导演优化 Agent', voice_tts: '配音 TTS Agent',
};
const runLink = /^#run\/([a-f0-9-]{36})$/.exec(location.hash);
let selected = runLink?.[1] ?? null;
const queryView = new URLSearchParams(location.search).get('view');
let view = selected ? 'runs' : (queryView || 'projects');
let pageVersion = 0;
let busy = false;
let draft;
try { draft = JSON.parse(sessionStorage.getItem('studio-production-draft') || 'null'); } catch { draft = null; }
let runRefresh = null;
let directorRefresh = null;

const state = { projectId: null, scriptId: null, planId: null, selectedShot: null, taskId: null, result: null };

function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== false && value != null) node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat().filter(child => child != null));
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
function form(submit, ...children) {
  const result = element('form', { class: 'stack' }, ...children);
  result.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(result);
    act(() => submit(data));
  });
  return result;
}
function submit(text) { return element('button', { class: 'primary', type: 'submit' }, text); }

async function api(path, data) {
  const response = await fetch(path, data === undefined ? {} : { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

async function get(path) {
  const response = await fetch(path, { headers: { 'X-Studio-Request': '1' } });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

function tell(message) { notice.textContent = message; notice.hidden = !message; }

async function act(callback) {
  if (busy) return;
  busy = true;
  tell('');
  try { await callback(); } catch (error) { tell(error.message); } finally { busy = false; }
}

async function openRun(id) { selected = id; await show('runs'); }

/* ---------------- 项目管理 ---------------- */

async function projects() {
  const records = await api('/api/projects');
  const create = card(element('h2', {}, '新建动画项目'), form(async data => {
    await api('/api/projects', { name: data.get('name'), brief: data.get('brief') });
    await show('projects');
    tell('项目已创建');
  }, field('项目名称', input('name', { required: true, maxlength: '120' })),
    field('项目简介与创作要求', area('brief', '', 4)), group(submit('创建项目'))));

  const list = element('div', { class: 'table-list' });
  for (const p of records) {
    const recent = (p.jobs ?? []).slice(0, 5);
    list.append(card(
      element('div', { class: 'actions' }, element('h3', {}, p.name),
        element('span', { class: 'pill' }, `剧本 ${p.scriptCount} · 方案 ${p.planCount}`)),
      p.brief ? element('p', { class: 'muted' }, p.brief) : null,
      recent.length ? element('div', { class: 'table-list' }, ...recent.map(job =>
        button(`${statusLabel[job.status] ?? job.status} · ${(job.brief || '生产任务').slice(0, 28)}`, () => openRun(job.id), 'item'))) : null,
      group(
        button('剧本工作台', () => { state.projectId = p.id; show('script'); }),
        button('导演工作台', () => { state.projectId = p.id; show('director'); }),
        button('生产记录', () => show('runs')))));
  }
  if (!records.length) list.append(element('p', { class: 'muted' }, '还没有项目。先创建一个动画项目，再进入剧本与导演工作台。'));
  return element('div', { class: 'stack' }, create, list);
}

/* ---------------- 剧本工作台 ---------------- */

async function scriptPage() {
  const projectsList = await api('/api/projects');
  if (!projectsList.length) return card(element('h2', {}, '暂无项目'), element('p', { class: 'muted' }, '请先在项目管理中创建项目。'),
    group(button('前往项目管理', () => show('projects'))));
  if (!state.projectId || !projectsList.some(p => p.id === state.projectId)) state.projectId = projectsList[0].id;
  const projectSelect = element('select', { 'aria-label': '选择项目' },
    ...projectsList.map(p => element('option', { value: p.id, selected: p.id === state.projectId }, p.name)));
  projectSelect.addEventListener('change', () => { state.projectId = projectSelect.value; state.scriptId = null; show('script'); });

  const detail = await api(`/api/projects/${state.projectId}`);
  state.scriptId = detail.scripts.some(s => s.id === state.scriptId) ? state.scriptId : detail.scripts[0]?.id ?? null;

  const versionList = element('div', { class: 'table-list' });
  for (const s of detail.scripts) {
    versionList.append(card(
      element('div', { class: 'actions' }, element('h3', {}, `剧本 v${s.versionNo} · ${s.title}`),
        element('span', { class: 'pill' }, `${s.lines.length} 句台词 · ${s.status}`)),
      element('pre', {}, s.body),
      group(button('在导演工作台使用', () => { state.scriptId = s.id; show('director'); }),
        s.id === state.scriptId ? element('span', { class: 'pill' }, '当前选中') : null)));
  }
  if (!detail.scripts.length) versionList.append(element('p', { class: 'muted' }, '该项目还没有剧本版本。在下方新建第一版剧本。'));

  const create = card(element('h2', {}, '新建剧本版本'), form(async data => {
    const saved = await api(`/api/projects/${state.projectId}/scripts`, {
      title: data.get('title'), body: data.get('body'), source: 'manual', parentId: state.scriptId,
    });
    state.scriptId = saved.id;
    await show('script');
    tell('剧本版本已保存');
  }, field('剧本标题', input('title', { maxlength: '200' })),
    field('剧本正文 / 创作要求（每行一句台词可留空）', area('body', '', 6)), group(submit('保存剧本版本'))));

  return element('div', { class: 'stack' },
    card(element('h2', {}, '选择项目'), projectSelect), create, versionList);
}

/* ---------------- 导演工作台 ---------------- */

async function loadDirectorContext() {
  const projectsList = await api('/api/projects');
  if (!projectsList.length) throw new Error('请先在项目管理中创建项目');
  if (!state.projectId || !projectsList.some(p => p.id === state.projectId)) state.projectId = projectsList[0].id;
  const detail = await api(`/api/projects/${state.projectId}`);
  state.scriptId = detail.scripts.some(s => s.id === state.scriptId) ? state.scriptId : detail.scripts[0]?.id ?? null;
  state.planId = detail.plans.some(p => p.id === state.planId) ? state.planId : detail.plans[0]?.id ?? null;
  return { detail, projectsList };
}

function planPanel(plan, planRecord = null) {
  const shots = plan?.shots ?? [];
  const scenes = plan?.scenes ?? [];
  state.selectedShot = shots.some(s => s.id === state.selectedShot) ? state.selectedShot : shots[0]?.id ?? null;
  const selectedShot = shots.find(s => s.id === state.selectedShot);

  const shotButtons = shots.map(shot => button(
    element('div', {}, element('h3', {}, `${shot.id} · ${shot.shotSize}`),
      element('small', { class: 'muted' }, `${shot.durationSeconds}s · ${shot.movement}`)),
    () => { state.selectedShot = shot.id; show('director'); },
    shot.id === state.selectedShot ? 'shot-row selected' : 'shot-row'));

  const sceneList = scenes.map(scene => card(
    element('h3', {}, scene.name),
    element('p', { class: 'muted' }, scene.dramaticPurpose),
    element('dl', { class: 'kv' }, element('dt', {}, '角色'), element('dd', {}, (scene.characters ?? []).join('、') || '—'),
      element('dt', {}, '道具'), element('dd', {}, (scene.props ?? []).join('、') || '—'))));

  const timeline = element('div', { class: 'timeline' },
    element('div', { class: 'muted' }, '底部时间轴（只读展示与定位；返工以选中镜头为准）'),
    element('div', { class: 'timeline-track' }, ...shots.map(shot =>
      element('div', { class: 'timeline-item', 'data-shot': shot.id },
        element('strong', {}, `${shot.durationSeconds}s`),
        element('span', {}, `${shot.id} · ${shot.description}`)))));

  const dsl = planRecord?.dsl;
  const dslInfo = dsl ? element('dl', { class: 'kv' },
    element('dt', {}, '可编译 DSL'), element('dd', {}, `director-dsl · ${dsl.timeline?.length ?? 0} 段 · ${(planRecord.dslSha256 ?? '').slice(0, 12)}`),
    element('dt', {}, '方案版本'), element('dd', {}, `v${planRecord.versionNo} · ${planRecord.status}`),
    element('dt', {}, '导演任务'), element('dd', {}, planRecord.directorTaskId ?? '—'),
    element('dt', {}, '父版本'), element('dd', {}, planRecord.parentId ? `v${planRecord.parentId}` : '首个版本')) : element('p', { class: 'muted' }, '该版本没有保存可编译 DSL。');

  const preview = planRecord?.preview;
  const previewBlock = preview?.job_id ? element('div', { class: 'stack' },
    element('p', { class: 'muted' }, `Godot 预演：${preview.frames ?? '?'} 帧 · root ${String(preview.hash ?? preview.frames_sha256_root ?? '').slice(0, 12)}`),
    element('div', { class: 'media-grid' }, ...[0, Math.floor((preview.frames ?? 1) / 2), (preview.frames ?? 1) - 1].filter((v, i, a) => a.indexOf(v) === i).map(index =>
      element('img', { src: `/api/preview/${preview.job_id}/frame/${index}`, alt: `预演帧 ${index}`, loading: 'lazy', class: 'media' })))) : null;

  const middle = element('div', { class: 'preview-stage' },
    selectedShot ? element('div', { class: 'stack' },
      element('h3', {}, `${selectedShot.id} · ${selectedShot.angle} / ${selectedShot.lensMm}mm`),
      element('p', {}, selectedShot.description),
      element('p', { class: 'muted' }, `动作：${selectedShot.action}；机位动机：${selectedShot.cameraMotivation}；转场：${selectedShot.transition}`)
    ) : element('span', {}, '导演方案生成后，分镜与预演信息将显示在这里。'),
    previewBlock);

  const shotDetail = selectedShot ? element('dl', { class: 'kv' },
    element('dt', {}, '镜头景别'), element('dd', {}, selectedShot.shotSize),
    element('dt', {}, '角度 / 焦段'), element('dd', {}, `${selectedShot.angle} · ${selectedShot.lensMm}mm`),
    element('dt', {}, '运动'), element('dd', {}, selectedShot.movement),
    element('dt', {}, '时长'), element('dd', {}, `${selectedShot.durationSeconds} 秒`),
    element('dt', {}, '动作'), element('dd', {}, selectedShot.action)) : null;

  const left = element('div', { class: 'bench-col' },
    card(element('h2', {}, '分镜列表'), ...shotButtons),
    card(element('h2', {}, '场景与资产'), ...sceneList));
  const right = element('div', { class: 'bench-col' },
    card(element('h2', {}, '方案概要'),
      element('p', {}, plan?.logline ?? '（没有展示方案）'), element('p', { class: 'muted' }, plan?.visualThesis ?? ''),
      plan?.risks?.length ? element('p', { class: 'muted' }, `风险：${plan.risks.join('；')}`) : null),
    card(element('h2', {}, '版本与 DSL'), dslInfo),
    card(element('h2', {}, '选中镜头属性'), shotDetail));

  return element('div', { class: 'stack' },
    element('div', { class: 'bench' }, left, middle, right), timeline);
}

const STATUS_TEXT = { queued: '排队', running: '运行中', waiting_approval: '等待人工确认', succeeded: '已完成', failed: '失败', blocked: '被阻断', interrupted: '已中断', cancelled: '已取消' };

function flowPanel(detail) {
  const job = state.flow?.task;
  const stages = job?.stages ?? {};
  const gate = job?.status === 'waiting_approval' ? job : null;
  const planVersionId = stages.plan_save?.data?.plan_version_id ?? null;
  const directorTaskId = stages.director_plan?.data?.director_task_id ?? null;
  const chainTaskId = state.chainTaskId ?? null;
  const startForm = form(async data => {
    const script = data.get('script') ?? '';
    const lines = script.split('\n').map(line => line.trim()).filter(Boolean);
    if (!data.get('brief').trim() && !lines.length) throw new Error('请填写创作需求或台词');
    const started = await api('/api/ops/tasks', {
      workflow_id: 'W2', project_id: state.projectId,
      input: {
        title: data.get('title') || detail.name,
        brief: data.get('brief'), script, lines,
        script_version_id: state.scriptId, assets: [],
        output_layout: 'portrait', voice: data.get('voice'),
      },
    });
    state.flowTaskId = started.task.task_id;
    state.chainTaskId = null;
    state.flow = { task: started.task };
    tell(`W2 已提交：${started.task.task_id}（n8n ${started.n8n}）`);
    await show('director');
    watchFlow();
  },
    field('方案标题', input('title', { value: detail.name, maxlength: '200' })),
    field('创作需求（15–30 秒竖屏）', area('brief', detail.brief ?? '', 5)),
    field('台词（每行一句，可留空）', area('script', detail.scripts.find(s => s.id === state.scriptId)?.body ?? '', 4)),
    field('配音指导', input('voice', { value: '自然的普通话，语速适中，情绪克制。' })),
    group(submit('提交到 n8n 导演创作（W2）')));

  const stageStrip = job ? element('div', { class: 'stage-strip' }, ...Object.entries(stages).map(([name, stage]) =>
    element('div', { class: 'stage', 'data-state': stage.status }, name, element('small', {}, STATUS_TEXT[stage.status] ?? stage.status)))) : null;

  const gateBlock = gate ? card(element('h3', {}, '人工确认方案'),
    element('p', {}, gate.confirm?.prompt ?? '请确认导演方案与 Godot 预演帧。'),
    planVersionId ? element('p', { class: 'muted' }, `方案版本 ${planVersionId} · 导演任务 ${directorTaskId ?? '—'}`) : null,
    form(async data => {
      const result = await api(`/api/ops/tasks/${state.flowTaskId}/confirm`, { approve: true, notes: data.get('notes') ?? '' });
      state.chainTaskId = result.side_effect?.chain_task_id ?? null;
      if (state.chainTaskId) state.flowTaskId = state.chainTaskId;
      tell(`方案已确认，生产任务 ${state.chainTaskId ?? '未创建'}`);
      await show('director');
      watchFlow();
    }, field('确认备注', input('notes', { placeholder: '例如：预演帧通过，按此版本生产' })), group(submit('确认并进入生产'))),
    form(async data => {
      await api(`/api/ops/tasks/${job.task_id}/confirm`, { approve: false, notes: data.get('notes') || '方案未通过' });
      await show('director');
    }, field('驳回意见', input('notes', { required: true })), submit('驳回方案'))) : null;

  const chainInfo = chainTaskId && state.flow?.task?.task_id === chainTaskId ? state.flow.task : null;
  const studioJobId = chainInfo?.stages?.prepare?.data?.job_id ?? null;
  const chainBlock = chainInfo ? card(element('h3', {}, '生产任务'),
    element('p', { class: 'muted' }, `W4 ${chainTaskId} · ${STATUS_TEXT[chainInfo.status] ?? chainInfo.status}`),
    studioJobId ? group(button('打开生产记录与成片', () => openRun(studioJobId))) : null) : null;

  const errorBlock = job && ['failed', 'blocked', 'interrupted'].includes(job.status) ? element('div', { class: 'stack' },
    element('p', { class: 'notice' }, `${job.error_code ?? ''} ${job.error ?? ''}`),
    group(button('从失败阶段重试', async () => { await api(`/api/ops/tasks/${job.task_id}/retry`, {}); await api(`/api/ops/tasks/${job.task_id}/run`, {}); await show('director'); watchFlow(); }))) : null;

  return card(element('h2', {}, '制作流程（n8n · 真实导演 Agent）'),
    element('p', { class: 'muted' }, '工作台只提交需求；W2 由 n8n 调调度适配器，再调独立导演服务的异步任务。导演任务号会保存，重试沿原任务续查。'),
    startForm,
    job ? element('div', { class: 'stack' },
      element('p', {}, `W2 ${job.task_id} · ${STATUS_TEXT[job.status] ?? job.status} · 当前阶段 ${job.current_stage ?? '—'}`), stageStrip,
      directorTaskId ? element('p', { class: 'muted' }, `导演任务 ${directorTaskId}`) : null,
      planVersionId ? group(button('载入已保存方案', async () => { state.planId = planVersionId; state.result = null; await show('director'); })) : null,
      gateBlock, chainBlock, errorBlock,
      group(button('刷新流程状态', () => show('director')))) : null);
}

async function watchFlow() {
  const version = pageVersion;
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    if (pageVersion !== version || !state.flowTaskId) return;
    try {
      const current = await api(`/api/ops/tasks/${state.flowTaskId}`);
      state.flow = current;
      await show('director');
      if (['succeeded', 'failed', 'blocked', 'interrupted', 'cancelled', 'waiting_approval'].includes(current.task.status)) return;
    } catch (error) { tell(error.message); return; }
  }
}

async function savePlanFromDirector(directorTaskId, parentPlanId) {
  const saved = await api('/api/plans/from-director', {
    directorTaskId, projectId: state.projectId, scriptVersionId: state.scriptId, parentPlanId: parentPlanId ?? null,
  });
  state.planId = saved.id;
  return saved;
}

async function director() {
  const { detail, projectsList } = await loadDirectorContext();
  const projectSelect = element('select', { 'aria-label': '选择项目' },
    ...projectsList.map(p => element('option', { value: p.id, selected: p.id === state.projectId }, p.name)));
  projectSelect.addEventListener('change', () => { state.projectId = projectSelect.value; state.scriptId = null; state.planId = null; state.result = null; state.flow = null; state.flowTaskId = null; show('director'); });

  const scriptOptions = detail.scripts.map(s => element('option', { value: s.id, selected: s.id === state.scriptId }, `剧本 v${s.versionNo} · ${s.title}`));
  const scriptSelect = element('select', { 'aria-label': '选择剧本版本' }, ...scriptOptions);
  scriptSelect.addEventListener('change', () => { state.scriptId = scriptSelect.value || null; show('director'); });

  const planOptions = detail.plans.map(p => element('option', { value: p.id, selected: p.id === state.planId }, `方案 v${p.versionNo} · ${p.source}${p.status === 'approved' ? ' · 已确认' : ''}`));
  const planSelect = element('select', { 'aria-label': '选择导演方案版本' }, ...planOptions);
  planSelect.addEventListener('change', () => { state.planId = planSelect.value || null; state.result = null; show('director'); });

  const contextCard = card(element('h2', {}, '项目与版本'),
    element('div', { class: 'asset-fields' },
      field('项目', projectSelect), field('剧本版本', scriptSelect), field('方案版本', planSelect)));

  // 已持久化方案版本载入：展示方案取 plan，编译文档取 dsl，两者分开。
  if (!state.result && state.planId) {
    const planRecord = await api(`/api/plans/${state.planId}`);
    state.result = { plan: planRecord.plan, planRecord };
  }

  const agentCard = card(element('h2', {}, '单次导演任务（工作台直连导演服务）'),
    element('p', { class: 'muted' }, '用于快速试验一条方案；正式生产请用下方 n8n 制作流程。模型绑定来自“模型与 Agent 管理”，未绑定会如实报错。'),
    form(async data => {
      const payload = {
        title: data.get('title') || detail.name, brief: data.get('brief'), script: data.get('script') || null,
        mode: 'api', reviewRequired: false, productionId: state.projectId,
        tags: ['workbench', state.projectId], idempotencyKey: `studio:${state.projectId}:${crypto.randomUUID()}`,
      };
      const started = await api('/api/director/tasks', payload);
      if (started.available === false) { tell(started.error ?? '导演 Agent 暂不可用'); return; }
      state.taskId = started.task.id;
      state.basePlanId = state.planId;
      await pollDirectorTask();
    },
      field('方案标题', input('title', { maxlength: '200' })),
      field('创作需求 / 剧本要点', area('brief', detail.brief ?? '', 5)),
      field('台词（每行一句，可留空）', area('script', detail.scripts.find(s => s.id === state.scriptId)?.body ?? '', 4)),
      group(submit('发起导演方案'))));

  const revisionCard = card(element('h2', {}, '镜头级返工（导演服务 /rework）'),
    element('p', { class: 'muted' }, `选中镜头：${state.selectedShot ?? '（方案载入后可选）'}。意见会作为新任务提交，保留父版本，不覆盖旧画面。`),
    form(async data => {
      if (!state.taskId) throw new Error('请先发起一次导演方案任务，或在制作流程中等待方案产出');
      if (!state.selectedShot) throw new Error('请先在左侧分镜列表选中一个镜头');
      const started = await api(`/api/director/tasks/${state.taskId}/rework`, { shotId: state.selectedShot, instruction: data.get('feedback') });
      if (started.available === false) throw new Error(started.error);
      state.basePlanId = state.planId;
      state.taskId = started.task.id;
      tell(`返工任务 ${state.taskId} 已创建（父任务 ${started.parentTaskId}）`);
      await pollDirectorTask();
    }, field('针对选中镜头的修改意见', area('feedback', '', 4)), group(submit('提交镜头返工'))));

  const newCut = state.result?.planRecord?.dsl ? button('按当前方案重新出片', async () => {
    const plan = await api(`/api/plans/${state.planId}`);
    if (!plan.dsl?.timeline?.length) throw new Error('当前版本没有可编译 DSL');
    const scriptBody = detail.scripts.find(s => s.id === plan.scriptVersionId)?.body ?? '';
    const job = await api('/api/jobs', {
      id: crypto.randomUUID(), mode: 'import', dsl: plan.dsl,
      projectId: plan.projectId, scriptVersionId: plan.scriptVersionId, planVersionId: plan.id,
      directorTaskId: plan.directorTaskId, outputLayout: 'portrait',
      brief: plan.plan?.logline ?? '镜头返工版本', script: scriptBody,
      voice: '自然的普通话，语速适中。',
    });
    await openRun(job.id);
  }, 'primary') : null;

  const planBody = state.result?.plan || state.result?.planRecord
    ? planPanel(state.result.plan, state.result.planRecord)
    : element('div', { class: 'placeholder' }, state.taskId ? '导演任务运行中，请稍候刷新。' : '当前没有载入方案版本。发起导演方案，或选择上方已保存的方案版本。');

  return element('div', { class: 'stack' }, contextCard, flowPanel(detail), planBody, agentCard, revisionCard, newCut ? group(newCut) : null);
}

async function pollDirectorTask() {
  clearInterval(directorRefresh);
  await new Promise(resolve => {
    const version = pageVersion;
    directorRefresh = setInterval(async () => {
      if (pageVersion !== version || !state.taskId) return resolve();
      try {
        const current = await api(`/api/director/tasks/${state.taskId}`);
        if (current.available === false) { clearInterval(directorRefresh); tell(current.error); return resolve(); }
        const task = current.task;
        if (['awaiting_review', 'succeeded'].includes(task.state)) {
          const result = await api(`/api/director/tasks/${state.taskId}/result`);
          const plan = result.result?.plan ?? null;
          if (task.state === 'awaiting_review') {
            // 导演服务要求人工评审时，工作台显式通过，避免任务长期悬空。
            await api(`/api/director/tasks/${state.taskId}/review`, { decision: 'approve', notes: '工作台确认方案', reviewer: 'workbench' });
          }
          const saved = await savePlanFromDirector(state.taskId, state.basePlanId ?? null);
          state.result = { plan, planRecord: saved, director: result.result ?? null };
          clearInterval(directorRefresh);
          await show('director');
          resolve();
        } else if (['failed', 'cancelled', 'timed_out'].includes(task.state)) {
          clearInterval(directorRefresh);
          tell(`导演任务 ${task.id} ${task.state}：${task.failure?.message ?? '未返回原因'}${task.failure?.retryable ? '（可重新提交）' : ''}`);
          resolve();
        }
      } catch (error) { clearInterval(directorRefresh); tell(error.message); resolve(); }
    }, 2000);
  });
}

/* ---------------- 素材工作台（沿用现有实现） ---------------- */

async function resourceLibrary() {
  const records = await api('/api/resources');
  const search = input('keyword', { placeholder: '搜索名称、类别或资产 ID', type: 'search', 'aria-label': '搜索素材' });
  const kind = element('select', { 'aria-label': '筛选素材类别' }, element('option', { value: '' }, '全部类别'),
    ...Object.entries({ character: '角色', prop: '道具', scene: '场景', action: '动作', 参考文件: '参考文件' }).map(([value, label]) => element('option', { value }, label)));
  const list = element('div', { class: 'media-grid' });
  function renderList() {
    const value = search.value.trim().toLowerCase();
    const filtered = records.filter(item => (!kind.value || item.kind === kind.value) && `${item.name} ${item.id} ${item.kind}`.toLowerCase().includes(value));
    list.replaceChildren(...filtered.map(item => {
      const url = '/api/resources/' + encodeURIComponent(item.id);
      let media;
      if (item.thumbnail) media = element('img', { src: item.thumbnail, alt: item.name, class: 'media asset-preview', loading: 'lazy' });
      if (/^\.(png|jpe?g|gif|webp)$/.test(item.suffix)) media = element('img', { src: url, alt: item.name, class: 'media', loading: 'lazy' });
      if (/^\.(wav|mp3)$/.test(item.suffix)) media = element('audio', { src: url, controls: true, preload: 'none' });
      if (item.suffix === '.mp4') media = element('video', { src: url, controls: true, preload: 'none', class: 'media' });
      return card(media, element('h3', {}, item.name), element('small', { class: 'muted' }, item.id),
        element('span', { class: 'pill' }, item.archived ? '已归档' : item.production ? '可用版本' : '参考文件'),
        form(async data => {
          const result = await api(url, { ...Object.fromEntries(data), archived: data.has('archived'), voiceAllowed: data.has('voiceAllowed') });
          Object.assign(item, result);
          renderList();
        }, field('名称', input('name', { value: item.name, required: true })), field('标签与备注', input('notes', { value: item.notes ?? '' })),
        field('归档', input('archived', { type: 'checkbox', checked: item.archived })),
        item.suffix === '.wav' ? field('我有权将此录音用于生成音色', input('voiceAllowed', { type: 'checkbox', checked: item.voiceAllowed })) : null,
        submit('保存')));
    }));
    if (!filtered.length) list.append(element('p', { class: 'muted' }, '没有匹配的素材。'));
  }
  search.addEventListener('input', renderList);
  kind.addEventListener('change', renderList);
  renderList();
  return element('div', { class: 'stack' }, card(form(async data => {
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
  }, group(input('file', { type: 'file', required: true, accept: 'image/png,image/jpeg,image/gif,image/webp,audio/wav,audio/mpeg,video/mp4' }), submit('上传参考文件')))),
  element('div', { class: 'asset-fields' }, search, kind), list);
}

/* ---------------- 审片工作台 ---------------- */

async function reviewPage() {
  const jobs = await api('/api/jobs');
  const list = element('div', { class: 'table-list' });
  for (const job of jobs) {
    list.append(card(
      element('div', { class: 'actions' }, element('h3', {}, (job.input.brief || '生产任务').slice(0, 32)),
        element('span', { class: 'pill' }, statusLabel[job.status] ?? job.status),
        element('span', { class: 'pill' }, `${(job.notes ?? []).length} 条意见`)),
      group(button('打开任务与审片记录', () => openRun(job.id)))));
  }
  return element('div', { class: 'stack' },
    card(element('h2', {}, '人工审片'),
      element('p', {}, '选中生产任务后，可在任务详情中查看画面、配音与字幕，保存时间段审片意见。'),
      element('p', { class: 'muted' }, '多模态艺术评审 Agent 属于后续阶段；当前工作台不展示为已实现。')),
    list.length ? list : element('p', { class: 'muted' }, '暂无生产任务记录。'));
}

/* ---------------- 训练与优化（规划占位） ---------------- */

function trainingPage() {
  return element('div', { class: 'stack' },
    card(element('h2', {}, '导演训练与优化（规划中 · 第一阶段未实现）'),
      element('p', { class: 'muted' }, '规划内容：导演优化 Agent、评审结论回写、案例库沉淀与独立优化工作流。'),
      element('ul', {},
        element('li', {}, '导演优化工作流与日常视频生产工作流相互独立，不混入生产流水线。'),
        element('li', {}, '素材生成 Agent、视频内容评审 Agent 在本阶段仅保留扩展接口，未接入工作台。'),
        element('li', {}, '自动发布、复杂时间轴拖拽编辑不在第一阶段范围内。'))));
}

/* ---------------- 模型与 Agent 管理 ---------------- */

const PROVIDER_KINDS = [['language', '通用语言模型'], ['vision', '视觉模型'], ['image', '图像生成模型'], ['tts', 'TTS 模型']];
const PROVIDER_PROTOCOLS = [['openai-compatible', 'OpenAI Compatible'], ['cosyvoice-local', 'CosyVoice 本地'], ['image-generic', '图像生成通用']];

async function modelsPage() {
  const [providers, models, bindings, usage] = await Promise.all([
    api('/api/providers'), api('/api/models'), api('/api/agent-bindings'), api('/api/usage'),
  ]);
  const modelsByProvider = new Map(providers.map(p => [p.id, models.filter(m => m.providerId === p.id)]));

  const providerCards = element('div', { class: 'table-list' });
  for (const provider of providers) {
    const bound = modelsByProvider.get(provider.id) ?? [];
    const testResult = element('div', { class: 'muted' });
    const editForm = form(async data => {
      await api(`/api/providers/${provider.id}`, {
        name: data.get('name'), baseUrl: data.get('baseUrl'), enabled: data.has('enabled'),
        note: data.get('note'), apiKey: data.get('apiKey') || undefined, clearKey: data.has('clearKey'),
      });
      await show('models');
    },
      field('名称', input('name', { value: provider.name, required: true })),
      field('Base URL', input('baseUrl', { type: 'url', value: provider.baseUrl, required: true })),
      field('API Key（留空保留已保存密钥）', input('apiKey', { type: 'password', autocomplete: 'new-password' })),
      field('清除已保存密钥', input('clearKey', { type: 'checkbox' })),
      field('备注', input('note', { value: provider.note ?? '' })),
      field('启用', input('enabled', { type: 'checkbox', checked: provider.enabled })),
      group(button('删除供应商', async () => {
        await api(`/api/providers/${provider.id}`, {});
        await show('models');
      }, 'secondary'), submit('保存供应商')));
    providerCards.append(card(
      element('div', { class: 'actions' }, element('h3', {}, provider.name),
        element('span', { class: 'pill' }, PROVIDER_KINDS.find(k => k[0] === provider.kind)?.[1] ?? provider.kind),
        element('span', { class: 'pill' }, provider.enabled ? '启用' : '停用'),
        element('span', { class: 'pill' }, provider.configured ? `密钥尾号 ${provider.keyLast4}` : '未配置密钥')),
      element('dl', { class: 'kv' },
        element('dt', {}, '协议'), element('dd', {}, PROVIDER_PROTOCOLS.find(k => k[0] === provider.protocol)?.[1] ?? provider.protocol),
        element('dt', {}, 'Base URL'), element('dd', {}, provider.baseUrl),
        element('dt', {}, '模型数'), element('dd', {}, String(bound.length))),
      group(button('测试连接', async () => {
        const report = await api(`/api/providers/${provider.id}/test`, {});
        testResult.textContent = `延迟 ${report.latencyMs}ms · ${report.ok ? '探测成功' : '探测未通过'}${report.modelsError ? ` · ${report.modelsError}` : ''}`;
      }), button('拉取模型列表', async () => {
        const list = await get(`/api/providers/${provider.id}/models`);
        tell(list.available ? `可用模型：${(list.models ?? []).join('、') || '（空）'}` : list.note ?? '模型列表接口不可用');
      })), testResult, editForm));
  }
  if (!providers.length) providerCards.append(element('p', { class: 'muted' }, '尚未配置自定义 API 供应商。'));

  const providerSelect = element('select', { name: 'providerId' },
    ...providers.map(p => element('option', { value: p.id }, p.name)));
  const addModel = card(element('h2', {}, '添加模型（支持手工录入模型名称）'), form(async data => {
    const capabilities = {
      text: data.has('cap_text'), image: data.has('cap_image'), multimodal: data.has('cap_multi'),
      tools: data.has('cap_tools'), structuredOutput: data.has('cap_structured'),
    };
    await api('/api/models', {
      providerId: data.get('providerId'), modelName: data.get('modelName'), role: data.get('role'),
      capabilities, enabled: data.has('enabled'),
      params: {
        temperature: Number(data.get('temperature') || 0.7), topP: Number(data.get('topP') || 1),
        maxTokens: Number(data.get('maxTokens') || 2048), timeoutMs: Number(data.get('timeoutMs') || 30000),
        retries: Number(data.get('retries') || 1),
      },
    });
    await show('models');
  },
    field('所属供应商', providerSelect),
    field('模型名称（手工录入）', input('modelName', { required: true, maxlength: '160' })),
    field('模型角色 / 绑定 Agent', element('select', { name: 'role' },
      ...Object.entries(AGENT_LABELS).map(([key, label]) => element('option', { value: key }, label)))),
    element('div', { class: 'cap-row' },
      labelCap('cap_text', '文本'), labelCap('cap_image', '图片输入'), labelCap('cap_multi', '多模态'),
      labelCap('cap_tools', '工具调用'), labelCap('cap_structured', '结构化输出')),
    element('div', { class: 'asset-fields' },
      field('temperature', input('temperature', { type: 'number', step: '0.1', value: '0.7', min: '0', max: '2' })),
      field('top_p', input('topP', { type: 'number', step: '0.1', value: '1', min: '0', max: '1' })),
      field('最大输出长度', input('maxTokens', { type: 'number', value: '2048', min: '64' })),
      field('超时 ms', input('timeoutMs', { type: 'number', value: '30000', min: '1000' })),
      field('重试次数', input('retries', { type: 'number', value: '1', min: '0' }))),
    field('启用', input('enabled', { type: 'checkbox', checked: true })),
    group(submit('添加模型'))));

  function labelCap(name, text) {
    return element('label', {}, input(name, { type: 'checkbox', name, checked: name === 'cap_text' || name === 'cap_structured' }), text);
  }

  const modelList = element('div', { class: 'table-list' });
  for (const model of models) {
    const provider = providers.find(p => p.id === model.providerId);
    modelList.append(card(
      element('div', { class: 'actions' }, element('h3', {}, model.modelName),
        element('span', { class: 'pill' }, AGENT_LABELS[model.role] ?? model.role),
        element('span', { class: 'pill' }, model.enabled ? '启用' : '停用')),
      element('p', { class: 'muted' }, `供应商：${provider?.name ?? '—'}`),
      element('p', { class: 'muted' }, `参数：temperature ${model.params.temperature} · top_p ${model.params.topP} · 最大 ${model.params.maxTokens} tokens · 超时 ${model.params.timeoutMs}ms · 重试 ${model.params.retries}`),
      element('p', { class: 'muted' }, `能力：文本 ${cap(model.capabilities.text)} · 图片 ${cap(model.capabilities.image)} · 多模态 ${cap(model.capabilities.multimodal)} · 工具 ${cap(model.capabilities.tools)} · 结构化 ${cap(model.capabilities.structuredOutput)}`),
      group(button('删除模型', async () => { await api(`/api/models/${model.id}`, {}); await show('models'); }))));
  }

  const bindingCards = element('div', { class: 'table-list' });
  for (const [agentKey, binding] of Object.entries(bindings)) {
    const roleModels = models.filter(m => m.role === agentKey && m.enabled);
    const select = element('select', { 'aria-label': `绑定 ${AGENT_LABELS[agentKey]}` },
      element('option', { value: '' }, '未绑定模型'),
      ...roleModels.map(m => element('option', { value: m.id, selected: m.id === binding.modelId }, `${m.modelName}（${providers.find(p => p.id === m.providerId)?.name ?? '—'}）`)));
    bindingCards.append(card(
      element('h3', {}, AGENT_LABELS[agentKey]),
      element('p', { class: 'muted' }, binding.modelId ? `当前：${binding.modelName ?? binding.modelId}` : '未绑定；该 Agent 将无法调用模型。'),
      group(select, button('保存绑定', async () => {
        await api(`/api/agent-bindings/${agentKey}`, { modelId: select.value || null });
        await show('models');
        tell('Agent 模型绑定已保存');
      }))));
  }

  const usageRows = usage.rows.slice(0, 50).map(row => card(
    element('dl', { class: 'kv' },
      element('dt', {}, 'Agent'), element('dd', {}, AGENT_LABELS[row.agentKey] ?? row.agentKey),
      element('dt', {}, '调用次数'), element('dd', {}, String(row.calls)),
      element('dt', {}, 'Token'), element('dd', {}, String(row.totalTokens)),
      element('dt', {}, '耗时'), element('dd', {}, `${row.durationMs} ms`),
      element('dt', {}, '状态'), element('dd', {}, row.status),
      element('dt', {}, '记录时间'), element('dd', {}, row.recordedAt))));

  return element('div', { class: 'stack' },
    card(element('h2', {}, '自定义 API 供应商'), addProviderForm(providers)),
    providerCards, addModel,
    card(element('h2', {}, '模型清单'), modelList.length ? modelList : element('p', { class: 'muted' }, '暂无模型。')),
    card(element('h2', {}, 'Agent 模型绑定'), bindingCards),
    card(element('h2', {}, '调用台账与预算用量'),
      element('p', { class: 'muted' }, `累计调用 ${usage.aggregate.calls} 次 · ${usage.aggregate.totalTokens} tokens · ${usage.aggregate.durationMs} ms`),
      usageRows.length ? element('div', { class: 'table-list' }, ...usageRows) : element('p', { class: 'muted' }, '暂无模型调用记录。')));
}

function cap(value) { return value ? '支持' : '—'; }

function addProviderForm(providers) {
  return form(async data => {
    await api('/api/providers', {
      name: data.get('name'), kind: data.get('kind'), protocol: data.get('protocol'),
      baseUrl: data.get('baseUrl'), apiKey: data.get('apiKey'), enabled: data.has('enabled'), note: data.get('note'),
    });
    await show('models');
  },
    field('供应商名称', input('name', { required: true, maxlength: '120' })),
    element('div', { class: 'asset-fields' },
      field('类别', element('select', { name: 'kind' }, ...PROVIDER_KINDS.map(([v, l]) => element('option', { value: v }, l)))),
      field('协议', element('select', { name: 'protocol' }, ...PROVIDER_PROTOCOLS.map(([v, l]) => element('option', { value: v }, l))))),
    field('Base URL', input('baseUrl', { type: 'url', required: true })),
    field('API Key', input('apiKey', { type: 'password', autocomplete: 'new-password' })),
    field('备注', input('note', { maxlength: '500' })),
    field('启用', input('enabled', { type: 'checkbox', checked: true })),
    group(submit('添加供应商')));
}

/* ---------------- 生产记录（沿用现有实现） ---------------- */

async function runs() {
  const jobs = await api('/api/jobs');
  const filter = element('select', { 'aria-label': '筛选运行状态' }, element('option', { value: '' }, '全部状态'),
    ...Object.entries(statusLabel).map(([value, label]) => element('option', { value }, label)));
  const jobList = element('div', { class: 'stack' });
  const filterJobs = () => jobList.replaceChildren(...jobs.filter(job => !filter.value || job.status === filter.value).map(job => button(
    `${statusLabel[job.status] ?? job.status} · ${(job.input.brief || '项目试镜').slice(0, 28)}`, () => openRun(job.id),
    job.id === selected ? 'item selected' : 'item')));
  filter.addEventListener('change', filterJobs);
  filterJobs();
  const list = card(element('h2', {}, '最近运行'), filter, jobList,
    jobs.length ? null : element('p', { class: 'muted' }, '提交第一条制作任务后，进度和成片会出现在这里。'));
  if (!selected) return list;
  const job = await api(`/api/jobs/${selected}`);
  const root = `/api/jobs/${job.id}`;
  const fileRoot = `${root}/files`;
  const files = await api(fileRoot).catch(() => []);
  const video = job.stages.compose?.status === 'succeeded' ? element('video', { controls: true, class: 'media', src: `${fileRoot}/final.mp4` }) : null;
  const savedTime = input('at', { placeholder: '00:04–00:05' });
  const navigation = [...(job.stages.voice?.result?.cues ?? [])].map((cue, index) => {
    const lineIndex = Number.isInteger(cue.line) ? cue.line : index;
    const player = element('audio', { controls: true, preload: 'none', src: `${fileRoot}/voice-${lineIndex + 1}.wav` });
    return element('div', { class: 'take' }, element('p', {}, `${index + 1}. ${cue.text}`),
      group(video ? button(`${cue.start.toFixed(2)} 秒`, () => { video.currentTime = cue.start; }) : null, player),
      job.input.lines[lineIndex] === cue.text ? element('details', {}, element('summary', {}, '改这句'), form(async data => {
          const text = data.get('line').trim();
          if (!text) throw new Error('请填写台词');
          const script = job.input.lines.map((line, cursor) => cursor === lineIndex ? text.trim() : line).join('\n');
          const next = await api(`${root}/revise`, { script, regenerate: [lineIndex], id: crypto.randomUUID() });
          await openRun(next.id);
        }, field('新台词', input('line', { value: cue.text, maxlength: '250', required: true })), submit('重新生成这一句'))) : null);
  });
  const status = element('div', { class: 'stack', 'aria-live': 'polite' });
  function drawStatus(current) {
    const stopped = ['failed', 'interrupted'].includes(current.status);
    const failedStep = stopped && Object.keys(steps).find(name => ['failed', 'interrupted'].includes(current.stages[name]?.status));
    let nextAction;
    if (failedStep === 'quality' && current.stages.compose?.status === 'succeeded') {
      nextAction = '合成结果已保留，可先查看技术日志。';
    } else if (failedStep === 'voice' && current.stages.render?.status === 'succeeded') {
      nextAction = '画面已保留。可修改台词，或修复配音服务后继续。';
    } else if (['direct', 'review'].includes(failedStep)) {
      nextAction = '可检查模型连接，或复制输入修改后重新提交。';
    } else if (failedStep === 'compile') {
      nextAction = '可查看编译日志，或复制输入修改后重新提交。';
    }
    status.replaceChildren(...[element('div', { class: 'stage-strip' }, ...Object.entries(steps).map(([name, label]) => {
      const stage = current.stages[name];
      const value = stage?.status;
      return element('div', { class: 'stage', 'data-state': value }, label, element('small', {}, statusLabel[value] ?? '待运行'),
        stage?.result?.model ? element('small', {}, stage.result.model) : null,
        stage?.result?.tokens != null ? element('small', {}, `${stage.result.tokens} tokens`) : null,
        stage?.result?.calls != null ? element('small', {}, `${stage.result.calls} 句重新生成`) : null);
    })), stopped ? element('strong', {}, `${failedStep ? steps[failedStep] + '阶段' : '任务'}${statusLabel[current.status]}`) : null,
    current.error ? element('p', { class: 'notice' }, current.error) : null,
    nextAction ? element('small', { class: 'muted' }, nextAction) : null].filter(Boolean));
  }
  drawStatus(job);
  if (['queued', 'running'].includes(job.status)) {
    const version = pageVersion;
    runRefresh = setInterval(async () => {
      if (pageVersion !== version || busy) return;
      try {
        const current = await api(root);
        if (pageVersion !== version) return;
        if (['queued', 'running'].includes(current.status)) drawStatus(current);
        else if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) show('runs');
        else drawStatus(current);
      } catch { /* The manual refresh remains available during service restarts. */ }
    }, 2500);
  }
  const detail = card(element('h2', {}, job.input.brief || '项目试镜'), element('small', { class: 'muted' }, job.id),
    status, video,
    job.parent ? button('查看上一版', () => openRun(job.parent.id)) : null,
    group(button('刷新状态', () => show('runs')),
      button('复制输入到制作', () => { draft = job.input; return show('director'); }),
      ...(['queued', 'running'].includes(job.status) ? [button('取消', async () => { await api(`${root}/cancel`, {}); await show('runs'); })] : []),
      ...(['failed', 'interrupted', 'cancelled'].includes(job.status) ? [button('沿用原模型设置继续', async () => { await api(`${root}/retry`, {}); await show('runs'); }, 'primary'),
        element('details', {}, element('summary', {}, '更换模型后继续'),
          button('对未完成阶段使用最新模型设置', async () => { await api(`${root}/retry`, { latest: true }); await show('runs'); }))] : [])),
    ...navigation,
    files.length ? element('details', {}, element('summary', {}, '产物与技术日志'), element('div', { class: 'files' }, ...files.map(name => element('a', { href: `${fileRoot}/${name}`, download: name }, name)))) : null,
    ...(job.notes ?? []).map(note => element('p', {}, `${note.at || '整片'} · ${note.text}`)),
    form(async data => { await api(`${root}/notes`, Object.fromEntries(data)); await show('runs'); },
      group(field('时间段', savedTime), video ? button('使用播放位置', () => { savedTime.value = `${video.currentTime.toFixed(2)} 秒`; }) : null),
      field('审片意见', area('text', '', 2)), submit('保存意见')),
    job.stages.render?.status === 'succeeded' ? form(async data => {
      const next = await api(`${root}/revise`, { ...Object.fromEntries(data), id: crypto.randomUUID() });
      await openRun(next.id);
    }, field('台词局部返工', area('script', job.input.lines.join('\n'))), submit('保留画面并重新合成')) : null);
  return element('div', { class: 'grid' }, list, detail);
}

/* ---------------- 系统管理（沿用现有实现） ---------------- */

async function settings() {
  const [settings, services] = await Promise.all([api('/api/settings'), api('/api/health')]);
  const names = { director: '导演（旧节点配置）', reviewer: '独立复核（旧节点配置）', voice: '配音服务' };
  return element('div', { class: 'stack' }, card(element('h2', {}, '服务状态'), group(...services.map(service =>
    element('span', { class: 'pill' }, `${service.name} · ${service.ready ? '就绪' : '暂不可用'}`)))),
  ...Object.entries(settings).map(([name, config]) => card(element('h2', {}, names[name]),
    form(async data => { await api(`/api/settings/${name}`, { ...Object.fromEntries(data), clear: data.has('clear') }); await show('settings'); tell('设置已保存'); },
      field('Base URL', input('url', { type: 'url', value: config.url ?? '', placeholder: name === 'voice' ? '留空使用本地 CosyVoice 服务' : 'https://服务地址/v1' })),
      field('模型', input('model', { value: config.model ?? '', placeholder: name === 'voice' ? '留空使用本地默认配音模型' : '输入提供方模型名' })),
      field('API 密钥', input('key', { type: 'password', autocomplete: 'new-password', placeholder: config.configured ? '已保存，留空保留' : name === 'voice' ? '本地配音无需密钥' : '输入密钥' })),
      field('清除密钥', input('clear', { type: 'checkbox' })),
      group(submit('保存'), button('测试当前连接', async () => { await api(`/api/settings/${name}/test`, {}); tell(`${names[name]}连接正常`); }))))),
  card(element('h2', {}, 'Git 版本'), group(button('查看 Git 状态', () => show('git')))));
}

async function gitPage() {
  const data = await api('/api/git');
  const files = data.status.trimEnd().split('\n').filter(Boolean).map(line => line.slice(3).trim());
  return element('div', { class: 'stack' }, card(element('h2', {}, '本地变更'),
    group(button('导出模型与素材索引', async () => { await api('/api/git/export', {}); await show('git'); })),
    element('pre', {}, data.status || '没有待提交的管理文件。'),
    ...(files.length ? [form(async data => { await api('/api/git', { ...Object.fromEntries(data), files: data.getAll('files') }); await show('git'); },
      ...files.map(file => field(file, input('files', { type: 'checkbox', value: file }))),
      field('提交说明', input('message', { required: true })),
      element('details', {}, element('summary', {}, 'Git 作者信息'), field('作者名', input('author')), field('邮箱', input('email', { type: 'email' }))),
      submit('提交选定文件'))] : []), element('pre', {}, data.diff)),
  card(element('h2', {}, '提交历史'), element('pre', {}, data.history)));
}

/* ---------------- 旧流水线提交面板（嵌入导演工作台） ---------------- */

async function production() {
  const [resources, configs, services] = await Promise.all([
    api('/api/resources'), api('/api/settings'), api('/api/health').catch(() => []),
  ]);
  const initial = draft;
  const ready = ['director', 'reviewer'].every(name => configs[name].url && configs[name].model);
  const localVoiceUnavailable = !configs.voice?.url && services.some(service => service.name === 'tts' && !service.ready);
  const mode = element('select', { name: 'mode' }, element('option', { value: 'production', disabled: !ready }, '自定义制作'),
    element('option', { value: 'pilot' }, '项目试镜 · 10 秒按键'), element('option', { value: 'import' }, '导入导演 DSL'));
  const selectors = Object.entries({ character: '角色', prop: '道具', scene: '场景', action: '动作补充' }).map(([kind, label]) => {
    const choices = resources.filter(asset => asset.kind === kind && asset.production && !asset.archived);
    return field(label, element('select', { name: 'assets' }, element('option', { value: '' }, '暂不指定'),
      ...choices.map(asset => element('option', { value: asset.id, selected: initial?.assets.includes(asset.id) }, `${asset.name} · ${asset.id.split('@').at(-1)} 版`))));
  });
  mode.value = initial?.mode === 'production' && !ready ? 'pilot' : initial?.mode ?? (ready ? 'production' : 'pilot');
  const assetFields = element('div', { class: 'asset-fields' }, selectors);
  const brief = field('剧本与镜头需求', area('brief', initial?.brief ?? '', 6));
  const importField = field('director-dsl/0.1 JSON 文件', input('dslFile', { type: 'file', accept: 'application/json,.json' }));
  const voiceSample = element('select', { name: 'voiceSample' }, element('option', { value: '' }, '默认试听音色'),
    ...resources.filter(item => item.voiceAllowed && !item.archived).map(item => element('option', { value: item.id,
      selected: item.id === (initial?.voiceSample?.id ?? initial?.voiceSample) }, item.name)));
  const layout = element('select', { name: 'outputLayout' }, element('option', { value: 'native' }, '原画幅'),
    element('option', { value: 'portrait', selected: initial?.outputLayout === 'portrait' }, '竖屏 9:16 · 居中裁切'));
  const modeHelp = element('p', { class: 'muted' });
  const updateMode = () => {
    const pilot = mode.value === 'pilot';
    const imported = mode.value === 'import';
    assetFields.hidden = brief.hidden = pilot || imported;
    importField.hidden = !imported;
    modeHelp.textContent = pilot ? '复用项目的按键镜头。台词留空可先核对渲染，填写台词后会调用配音。' : imported ? '使用导入文档的镜头和素材，提交后执行编译校验。' : '提交后依次运行导演、复核、渲染与质检。';
  };
  mode.addEventListener('change', updateMode);
  updateMode();
  const requestId = crypto.randomUUID();
  const editor = form(async data => {
    if (data.get('mode') === 'production' && !ready) throw new Error('请先配置导演和复核节点（或在模型与 Agent 管理中绑定模型）');
    const dslFile = data.get('dslFile');
    const dsl = data.get('mode') === 'import' ? (dslFile.size ? JSON.parse(await dslFile.text()) : initial?.dsl) : undefined;
    const result = await api('/api/jobs', {
      ...Object.fromEntries(data), id: requestId, dsl, assets: data.getAll('assets').filter(Boolean),
      projectId: state.projectId, scriptVersionId: state.scriptId, planVersionId: state.planId,
    });
    draft = null;
    sessionStorage.removeItem('studio-production-draft');
    await openRun(result.id);
  }, field('流程', mode), modeHelp, brief, importField, assetFields, field('输出画幅', layout),
  field('中文台词（每行一句，可留空）', area('script', initial?.lines.join('\n') ?? '', 4)),
  localVoiceUnavailable ? group(element('small', { class: 'muted' }, '本地配音暂未就绪。台词留空可先出无声试镜。'),
    button('查看系统服务', () => show('settings'))) : null,
  field('音色', voiceSample), field('配音指导', input('voice', { value: initial?.voice ?? '自然的普通话，语速适中。' })),
  group(submit('提交生产任务')));
  for (const event of ['input', 'change']) editor.addEventListener(event, () => {
    const data = new FormData(editor);
    draft = { id: requestId, mode: data.get('mode'), brief: data.get('brief'), voice: data.get('voice'), voiceSample: data.get('voiceSample'),
      outputLayout: data.get('outputLayout'),
      assets: data.getAll('assets').filter(Boolean), lines: data.get('script').split('\n'), dsl: initial?.dsl };
    sessionStorage.setItem('studio-production-draft', JSON.stringify(draft));
  });
  return element('div', { class: 'stack' }, !ready ? card(element('p', {}, '自定义制作需要先配置导演和独立复核。项目试镜可直接运行。'),
    group(button('配置模型与 Agent', () => show('models')))) : null, editor);
}

const pages = { projects, script: scriptPage, director, resources: resourceLibrary, review: reviewPage, training: trainingPage, models: modelsPage, runs, settings, git: gitPage };
async function show(name) {
  const version = ++pageVersion;
  clearInterval(runRefresh);
  clearInterval(directorRefresh);
  view = name;
  history.replaceState(null, '', name === 'runs' && selected ? `#run/${selected}` : location.pathname);
  const header = element('header', { class: 'page-header' }, element('h1', {}, titles[name] ?? name));
  page.replaceChildren(header, element('p', { class: 'muted' }, '加载中…'));
  for (const item of document.querySelectorAll('.nav-button')) item.setAttribute('aria-current', item.dataset.view === name ? 'page' : 'false');
  try {
    const content = await pages[name]();
    if (version === pageVersion) page.replaceChildren(header, content);
  } catch (error) { if (version === pageVersion) page.replaceChildren(header, element('p', { class: 'notice' }, error.message)); }
}

for (const item of document.querySelectorAll('.nav-button')) item.addEventListener('click', () => { tell(''); show(item.dataset.view); });
show(pages[view] ? view : 'projects');
