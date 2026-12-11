/* 创作工作区：项目/剧本/创作版本/镜头导航，16:9 播放器，结构化检查器与真实音频时间轴。
 * Sprint-3 正式链路为 director-plan/1（plan + binding + timeline）；旧版 director-dsl 仅保留兼容入口。
 */
import { api, put } from '../api.js';
import {
  element, button, pill, field, input, area, form, submit, muted, group, kv, statePanel,
  steps, STAGE_ORDER, statusLabel, businessLabel, planStatusLabel, businessTone,
  stageOf, jobProgress, shortId, fmtTime, fmtDate, toast,
} from '../ui.js';
import { navigate, setRouteSilently, routeValue, setContextMeta, hashFor } from '../store.js';
import { createPlayer } from '../player.js';
import { createTimeline } from '../timeline.js';
import { createModelPicker } from '../components/modelPicker.js';

const LAYOUT_KEY = 'wb:layout';
const EXECUTABLE_KINDS = ['character', 'scene', 'prop'];

const ORIGIN_LABEL = { manual: '人工结构化', deterministic: '确定性规划', ai: 'AI 规划', import: '导入' };
const FORMAT_LABEL = { 'director-plan/1': 'director-plan/1', 'director-dsl/0.1': '旧版 DSL' };

export async function workbenchView(ctx) {
  const { route, signal } = ctx;
  const projects = await api('/api/projects', undefined, signal);
  if (!projects.length) {
    return statePanel('empty', '还没有项目', '请先创建项目，再进入创作工作区。', [
      button('前往项目管理', () => navigate({ view: 'projects' }), 'primary'),
    ]);
  }
  const project = projects.find(item => item.id === route.project) ?? projects[0];
  if (project.id !== route.project) setRouteSilently({ project: project.id, plan: null, shot: null, job: null, script: null });
  const detail = await api(`/api/projects/${project.id}`, undefined, signal);
  // 任务级模型选择复用统一模型池：AI 规划页只做「临时覆盖」，不改角色默认配置。
  const modelPool = await api('/api/model-pool', undefined, signal).catch(() => ({ models: [], roles: {} }));

  /* 解析当前创作版本：路由 > 项目激活版本 > 已确认 > 最新 */
  const plans = detail.plans ?? [];
  const planRecord = plans.find(item => item.id === route.plan)
    ?? plans.find(item => item.id === project.activeVersionId)
    ?? plans.find(item => item.status === 'approved')
    ?? plans[0] ?? null;
  if (planRecord && planRecord.id !== route.plan) setRouteSilently({ plan: planRecord.id, shot: route.shot });
  const scriptId = (detail.scripts ?? []).some(item => item.id === route.script) ? route.script
    : planRecord?.scriptVersionId ?? detail.scripts?.[0]?.id ?? null;
  if (scriptId && scriptId !== route.script) setRouteSilently({ script: scriptId });

  setContextMeta({
    projectName: project.name,
    planLabel: planRecord ? `v${planRecord.versionNo}` : null,
    planStatus: planRecord ? planStatusLabel[planRecord.status] : null,
    shotLabel: route.shot,
  });

  /* 周边数据：任务、素材、版本读模型 */
  const [allJobs, assets, stateVersion, stateMeta] = await Promise.all([
    api('/api/jobs', undefined, signal),
    api('/api/resources?include=all', undefined, signal).catch(() => []),
    planRecord ? api(`/api/state/versions/${planRecord.id}`, undefined, signal).catch(() => null) : Promise.resolve(null),
    api('/api/state/meta', undefined, signal).catch(() => null),
  ]);
  const jobsForPlan = allJobs.filter(job => !planRecord || job.input?.planVersionId === planRecord.id);
  const shots = planRecord ? shotsFromPlan(planRecord) : [];
  const fps = planFps(planRecord);
  const selectedShot = shots.find(shot => shot.id === route.shot) ?? null;
  if (shots.length && !selectedShot && route.shot) setRouteSilently({ shot: null });

  const currentJob = jobsForPlan.find(job => job.id === route.job) ?? jobsForPlan[0] ?? null;
  const finalJob = jobsForPlan.find(job => job.stages?.compose?.status === 'succeeded') ?? null;
  if (currentJob && currentJob.id !== route.job) setRouteSilently({ job: currentJob.id });

  /* 音频：只读任务音频汇总（台词 / 音色 / 字幕 / 混音 / 同步错误） */
  const audioJob = finalJob ?? currentJob;
  const audioSummary = audioJob
    ? await api(`/api/audio/jobs/${audioJob.id}`, undefined, signal).catch(() => null)
    : null;
  const srtEntries = finalJob ? await loadSubtitles(finalJob.id).catch(() => []) : [];
  const audio = audioTimelineData(audioSummary, srtEntries, finalJob, shots, fps);

  /* ---------------- 左侧面板 ---------------- */
  const left = element('div', { class: 'wb-left' },
    buildProjectSection(project),
    buildScriptSection(detail, scriptId, planRecord),
    buildPlanSection(project, detail, plans, planRecord, scriptId, assets, modelPool),
    planRecord ? buildSceneSection(planRecord, shots, selectedShot, fps) : null);

  /* ---------------- 中间：工具栏 + 播放器 ---------------- */
  const toolbar = buildToolbar(project, planRecord, detail, stateVersion, shots, audioSummary);
  const preview = planRecord?.preview?.job_id && Number(planRecord.preview.frames) > 0 ? planRecord.preview : null;
  const player = createPlayer({
    finalJob, preview, fps,
    at: selectedShot ? selectedShot.startSeconds : (Number(route.at) || 0),
    emptyText: '该版本还没有可播放的画面。确认方案并提交制作后，这里会播放真实成片；导演预演帧产出后也会自动出现。',
  });

  const center = element('div', { class: 'wb-center' },
    toolbar,
    planRecord ? null : statePanel('empty', '还没有创作版本',
      '在左侧「创作版本」中人工结构化建方案、发起确定性/AI 规划，或导入旧版导演方案。',
      [button('新建人工方案', () => document.querySelector('#manual-planner')?.scrollIntoView({ behavior: 'smooth' }), 'primary')]),
    planRecord ? player.node : null);

  /* ---------------- 右侧检查器 ---------------- */
  const right = element('div', { class: 'wb-right' });
  if (planRecord) {
    right.append(
      buildShotInspector(project, planRecord, shots, selectedShot, assets, fps, ctx),
      buildVersionInspector(planRecord, stateVersion, shots, stateMeta),
      currentJob ? buildJobInspector(currentJob, planRecord, project, ctx) : statePanel('info', '还没有制作任务',
        '确认方案后点击“提交制作”；任务进度会显示在这里，界面不会被锁死。'));
  } else {
    right.append(buildVersionInspector(null, null, [], stateMeta));
  }

  /* ---------------- 下方时间轴 ---------------- */
  const tlHost = element('div', { class: 'wb-timeline' });
  let timeline = null;
  if (planRecord) {
    timeline = createTimeline({
      duration: audio.duration,
      fps,
      shots: shots.map(shot => ({
        id: shot.id,
        startSeconds: shot.startSeconds, endSeconds: shot.endSeconds,
        label: shot.id, detail: `${shot.durationSeconds.toFixed(1)}s`,
      })),
      subtitles: audio.subtitles,
      audio: audio.audio,
      notes: {
        shots: '无镜头',
        subtitles: audio.summary ? '成片无字幕数据' : '字幕轨：配音产出后加载真实 SRT / 音频计划',
        audio: audio.summary ? '音频计划没有可用台词时间段' : '音频轨：任务产出配音后显示；当前无音频计划',
      },
      selectedId: selectedShot?.id ?? null,
      onSeek: seconds => player.seek(seconds),
      onSelect: id => selectShot(id, { play: false }),
    });
    tlHost.append(timeline.node);
  } else {
    tlHost.append(element('div', { class: 'muted', style: 'padding:10px 14px' }, '时间轴在创建方案后可用。'));
  }

  const stage = element('div', { class: 'wb-stage' }, center, resizerV('--wb-right', 324, 240, 560), right);
  const main = element('div', { class: 'wb-main' }, stage, resizerH('--wb-tl', 208, 120, 460), tlHost);
  const root = element('div', { class: 'wb' }, left, main);
  root.style.position = 'relative';

  const layoutApi = applyLayout(root);
  root.append(collapseButton(root, 'left', layoutApi), collapseButton(root, 'right', layoutApi));

  /* 镜头选中逻辑：更新时间轴 / 检查器 / 播放器 / 路由 */
  const timelineApi = timeline?.api ?? null;
  function selectShot(id, { play = false } = {}) {
    const shot = shots.find(item => item.id === id);
    if (!shot) return;
    setRouteSilently({ shot: shot.id, at: shot.startSeconds.toFixed(2) });
    const nextHash = hashFor(routeValue());
    if (location.hash !== nextHash) history.replaceState(null, '', nextHash);
    player.seek(shot.startSeconds);
    if (play) player.play();
    timelineApi?.setSelected(shot.id);
    const body = root.querySelector('#shot-inspector-body');
    if (body) body.replaceChildren(shotInspectorBody(planRecord, shot, assets, fps, project, ctx));
    for (const row of root.querySelectorAll('.shot-row')) row.classList.toggle('selected', row.dataset.shot === shot.id);
    setContextMeta({ shotLabel: shot.id });
  }
  if (selectedShot) {
    root.querySelectorAll('.shot-row').forEach(row => row.classList.toggle('selected', row.dataset.shot === selectedShot.id));
  }

  return root;
}

/* ================= 数据形状 ================= */

function planIsDirectorPlan(record) {
  return Boolean(record && (record.planFormat === 'director-plan/1'
    || (record.plan && record.binding && record.timeline)));
}

function planFps(record) {
  return Number(record?.timeline?.fps) || Number(record?.dsl?.project?.fps) || 30;
}

function planShotCount(record) {
  if (!record) return 0;
  if (Array.isArray(record.timeline?.shots) && record.timeline.shots.length) return record.timeline.shots.length;
  if (Array.isArray(record.dsl?.timeline)) return record.dsl.timeline.length;
  if (Array.isArray(record.plan?.shots)) return record.plan.shots.length;
  return 0;
}

/** 统一镜头投影：director-plan/1 优先，旧版 DSL 兼容。 */
function shotsFromPlan(planRecord) {
  if (!planRecord) return [];
  const plan = planRecord.plan ?? {};
  const binding = planRecord.binding ?? {};
  const timeline = planRecord.timeline;
  const fps = planFps(planRecord);

  if (timeline && Array.isArray(timeline.shots) && timeline.shots.length) {
    const planShots = Array.isArray(plan.shots) ? plan.shots : [];
    const byId = new Map(planShots.map(shot => [shot.id, shot]));
    return timeline.shots.map((tl, index) => {
      const id = String(tl.shotId ?? tl.id ?? `S${String(index + 1).padStart(2, '0')}`);
      const info = byId.get(id) ?? {};
      const start = Number(tl.startFrame ?? tl.start ?? 0);
      const end = Number(tl.endFrame ?? (start + Number(tl.durationFrames ?? 0)));
      const events = Array.isArray(binding.event_map?.[id]) ? binding.event_map[id] : [];
      const camera = Array.isArray(binding.camera_map?.[id]) ? binding.camera_map[id] : [];
      return {
        id, index, scene: info.sceneId ?? Object.keys(binding.scene_map ?? {})[0] ?? null,
        startFrame: start, endFrame: end, durationFrames: Math.max(0, end - start),
        start, end,
        startSeconds: Number((start / fps).toFixed(3)),
        endSeconds: Number((end / fps).toFixed(3)),
        durationSeconds: Number(((Math.max(0, end - start)) / fps).toFixed(3)),
        description: info.description ?? '（导演未提供画面描述）',
        action: info.action ?? '—',
        shotSize: info.shotSize ?? 'medium', angle: info.angle ?? 'eye-level', lensMm: info.lensMm ?? 50,
        movement: info.movement ?? camera[0]?.action ?? 'fixed',
        cameraMotivation: info.cameraMotivation ?? '—',
        transition: binding.transition_map?.[id] ?? info.transition ?? 'cut',
        intent: info.description ?? info.action ?? '',
        events, camera,
      };
    });
  }

  const dsl = planRecord.dsl ?? {};
  const entries = Array.isArray(dsl.timeline) ? dsl.timeline : [];
  const planShots = Array.isArray(plan.shots) ? plan.shots : [];
  if (entries.length) {
    return entries.map((entry, index) => {
      const info = planShots.find(shot => shot.id === entry.id) ?? {};
      const start = Number(entry.start) || 0;
      const end = Number(entry.end) || start;
      return {
        id: entry.id ?? `shot-${String(index + 1).padStart(2, '0')}`,
        start, end, startSeconds: start / fps, endSeconds: end / fps,
        durationSeconds: (end - start) / fps,
        description: info.description ?? entry.intent ?? '（导演未提供画面描述）',
        shotSize: info.shotSize ?? '—', angle: info.angle ?? '—', lensMm: info.lensMm ?? '—',
        movement: info.movement ?? entry.camera?.[0]?.action ?? '—',
        action: info.action ?? (Array.isArray(entry.events) ? entry.events.map(event => `${event.subject}:${event.type}`).join('；') : '—'),
        cameraMotivation: info.cameraMotivation ?? '—', transition: info.transition ?? '—',
        intent: entry.intent ?? '', events: entry.events ?? [], scene: entry.scene, camera: entry.camera ?? [],
        startFrame: start, endFrame: end, durationFrames: end - start,
      };
    });
  }
  let cursor = 0;
  return planShots.map((shot, index) => {
    const duration = Number(shot.durationSeconds) || 0;
    const result = {
      ...shot,
      id: shot.id ?? `shot-${String(index + 1).padStart(2, '0')}`,
      start: cursor, end: cursor + duration * fps,
      startFrame: cursor, endFrame: cursor + duration * fps,
      durationFrames: duration * fps,
      startSeconds: cursor / fps, endSeconds: cursor / fps + duration,
      durationSeconds: duration,
      description: shot.description ?? '（无描述）', intent: '', events: shot.events ?? [], scene: shot.scene,
    };
    cursor += duration * fps;
    return result;
  });
}

function assetForRef(assets, assetId) {
  if (!assetId) return null;
  return assets.find(item => item.id === assetId || item.ref === assetId
    || String(item.ref ?? '').startsWith(`${assetId}@`)
    || String(item.id ?? '').startsWith(`${assetId}@`)) ?? null;
}

function assetPill(asset) {
  if (!asset) return pill('资产缺失', 'danger');
  const state = asset.availability?.state;
  if (state === 'non_executable') return pill('不可执行（引擎未支持）', 'danger');
  if (asset.availability?.canUseInProduction) return pill('可进生产', 'ok');
  return pill('受限', 'warn');
}

function execAssets(assets, kind) {
  return assets.filter(item => item.kind === kind && item.availability?.canUseInProduction);
}

/* ================= 左侧面板分区 ================= */

function buildProjectSection(project) {
  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '项目'), button('切换', () => navigate({ view: 'projects' }), 'ghost')),
    element('div', { class: 'wb-section-body' },
      element('strong', {}, project.name),
      project.brief ? muted(project.brief) : null));
}

function buildScriptSection(detail, scriptId, planRecord) {
  const scripts = detail.scripts ?? [];
  const current = scripts.find(item => item.id === scriptId) ?? scripts[0] ?? null;
  const list = element('div', { class: 'shot-list' });
  for (const item of scripts) {
    const linked = planRecord?.scriptVersionId === item.id;
    list.append(element('button', {
      type: 'button', class: `shot-row${item.id === current?.id ? ' selected' : ''}`,
      onclick: () => navigate({ view: 'workbench', script: item.id, shot: null, at: null }),
    },
      element('div', { class: 'shot-head' }, element('b', {}, `剧本 v${item.versionNo}`),
        element('span', { class: 'shot-dur' }, `${item.lines?.length ?? 0} 句`)),
      element('div', { class: 'shot-desc' }, `${item.title || '（无标题）'}${linked ? ' · 当前方案使用' : ''}${item.source === 'ai' ? ' · AI' : ' · 人工'}`)));
  }
  if (!scripts.length) list.append(muted('还没有剧本版本，在下方写第一版。'));

  const editorTitle = input('title', { value: current ? `第 ${scripts.length + 1} 版` : '第一版剧本', maxlength: '200' });
  const editorBody = area('body', current?.body ?? '', 8);

  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '剧本'),
      current ? pill(`当前 v${current.versionNo}`, current.id === planRecord?.scriptVersionId ? 'ok' : 'info') : null),
    element('div', { class: 'wb-section-body' },
      list,
      current ? element('details', { class: 'panel' }, element('summary', {}, '查看当前剧本正文'), element('pre', {}, current.body)) : null,
      form(submit('保存为新剧本版本'), async data => {
        const body = String(data.get('body') ?? '').trim();
        if (!body) throw new Error('请填写剧本正文');
        const saved = await api(`/api/projects/${detail.id}/scripts`, {
          title: String(data.get('title') ?? '').trim() || `第 ${scripts.length + 1} 版`,
          body, source: 'manual', parentId: current?.id ?? null,
        });
        setRouteSilently({ script: saved.id });
        toast(`剧本 v${saved.versionNo} 已保存`);
        location.reload();
      }, field('版本标题', editorTitle), field('剧本正文（每行一句台词或场景说明）', editorBody))));
}

function buildPlanSection(project, detail, plans, planRecord, scriptId, assets, modelPool) {
  const list = element('div', { class: 'shot-list' });
  for (const item of plans) {
    const origin = item.planOrigin ?? (item.source === 'agent' ? 'ai' : item.source);
    list.append(element('button', {
      type: 'button', class: `shot-row${item.id === planRecord?.id ? ' selected' : ''}`,
      'data-shot': null,
      onclick: () => navigate({ plan: item.id, shot: null, job: null, at: null }),
    },
      element('div', { class: 'shot-head' },
        element('b', {}, `创作版本 v${item.versionNo}`),
        element('span', { class: 'shot-dur' }, `${planShotCount(item)} 镜头`)),
      element('div', { class: 'shot-desc' },
        `${planStatusLabel[item.status] ?? item.status} · ${ORIGIN_LABEL[origin] ?? origin ?? '未知来源'}${item.parentId ? ' · 子版本' : ''}`)));
  }
  if (!plans.length) list.append(muted('还没有创作版本。'));

  const manual = buildManualPlanner(project, detail, assets, scriptId);
  const generate = buildGeneratePlanner(project, detail, assets, scriptId, modelPool);
  const importForm = buildLegacyImport(project, scriptId);

  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '创作版本'), pill(`${plans.length} 个版本`, 'neutral')),
    element('div', { class: 'wb-section-body' },
      list,
      element('details', { class: 'panel', id: 'manual-planner', open: !plans.length },
        element('summary', {}, '人工结构化建 director-plan/1（无需模型）'), manual),
      element('details', { class: 'panel' },
        element('summary', {}, '确定性规划 / AI 规划（模型绑定）'), generate),
      element('details', { class: 'panel' },
        element('summary', {}, '导入方案 JSON（旧版 DSL 兼容）'), importForm)));
}

function originOf(record) {
  return record?.planOrigin ?? (record?.source === 'agent' ? 'ai' : record?.source) ?? 'unknown';
}

/* ---- 人工结构化建方案 ---- */

function buildManualPlanner(project, detail, assets, scriptId) {
  const scenes = execAssets(assets, 'scene');
  const characters = execAssets(assets, 'character');
  const props = execAssets(assets, 'prop');

  const title = input('title', { value: project.name, maxlength: '200' });
  const brief = input('brief', { value: detail.brief ?? '', maxlength: '2000', placeholder: '一句话主题' });
  const scene = assetSelect(scenes, scenes[0]?.ref ?? null, { emptyLabel: '（没有可执行场景）' });
  const sceneName = input('sceneName', { value: scenes[0]?.name ?? '默认场景' });
  const groundY = input('groundY', { type: 'number', min: '40', max: '176', value: '139' });

  const characterRows = [];
  const characterList = element('div', { class: 'stack' });
  const addCharacter = (value = {}) => {
    const role = input('', { value: value.role ?? (characterRows.length ? `角色${characterRows.length + 1}` : '主角'), placeholder: '角色名' });
    const asset = assetSelect(characters, value.assetRef ?? characters[0]?.ref ?? null, { emptyLabel: '（没有可执行角色）' });
    const x = input('', { type: 'number', min: '24', max: '296', value: String(value.x ?? 72) });
    const facing = selectOf([['right', '朝右'], ['left', '朝左']], value.facing ?? 'right');
    const action = input('', { value: value.action ?? 'idle', placeholder: '动作（idle / walk…）' });
    const node = element('div', { class: 'card', style: 'padding:8px;gap:6px' },
      element('div', { class: 'grid-2' }, field('角色名', role), field('角色资产', asset)),
      element('div', { class: 'grid-2' }, field('初始 X', x), field('朝向', facing)),
      field('动作', action),
      element('div', { class: 'actions' }, button('移除', () => {
        const index = characterRows.indexOf(row);
        if (index >= 0) characterRows.splice(index, 1);
        node.remove();
      }, 'ghost')));
    const row = { role, asset, x, facing, action, node };
    characterRows.push(row);
    characterList.append(node);
  };
  // 默认角色优先选描述符里真有 walk 的角色：镜头一旦设了「移动到 X」，引擎要求 walk 动作，
  // 否则 compile 期会以 ACTION_MISSING 拒绝（奶奶这类角色只有 idle/wait/react）。
  const walkCapable = characters.find(c => (c.actions ?? []).some(a => a.id === 'walk'));
  addCharacter({ role: '主角', assetRef: (walkCapable ?? characters[0])?.ref, x: 160, facing: 'right', action: 'idle' });

  const propRows = [];
  const propList = element('div', { class: 'stack' });
  const addProp = (value = {}) => {
    const role = input('', { value: value.role ?? `道具${propRows.length + 1}`, placeholder: '道具名' });
    const asset = assetSelect(props, value.assetRef ?? props[0]?.ref ?? null, { emptyLabel: '（不使用道具）' });
    const x = input('', { type: 'number', min: '24', max: '296', value: String(value.x ?? 180) });
    const mount = selectOf([['ground', '贴地'], ['hand', '手部']], value.mount ?? 'ground');
    const node = element('div', { class: 'card', style: 'padding:8px;gap:6px' },
      element('div', { class: 'grid-2' }, field('道具名', role), field('道具资产', asset)),
      element('div', { class: 'grid-2' }, field('初始 X', x), field('挂载', mount)),
      element('div', { class: 'actions' }, button('移除', () => {
        const index = propRows.indexOf(row);
        if (index >= 0) propRows.splice(index, 1);
        node.remove();
      }, 'ghost')));
    const row = { role, asset, x, mount, node };
    propRows.push(row);
    propList.append(node);
  };

  const shotRows = [];
  const shotList = element('div', { class: 'stack' });
  const addShot = (value = {}) => {
    const duration = input('', { type: 'number', min: '0.5', max: '60', step: '0.5', value: String(value.durationSeconds ?? 4) });
    const description = input('', { value: value.description ?? '', placeholder: '画面描述' });
    const camera = selectOf([['fixed', '固定机位'], ['close_up', '特写 close_up']], value.cameraAction ?? 'fixed');
    const zoom = input('', { type: 'number', min: '1', max: '2', step: '1', value: String(value.zoom ?? 2) });
    zoom.disabled = (value.cameraAction ?? 'fixed') !== 'close_up';
    camera.addEventListener('change', () => { zoom.disabled = camera.value !== 'close_up'; });
    const moveToX = input('', { type: 'number', min: '24', max: '296', step: '1', value: value.moveToX ?? '', placeholder: '终点 X（可空）' });
    const action = input('', { value: value.action ?? '', placeholder: '动作描述（可空）' });
    const node = element('div', { class: 'card', style: 'padding:8px;gap:6px' },
      element('div', { class: 'grid-2' }, field('时长（秒）', duration), field('相机', camera)),
      element('div', { class: 'grid-2' }, field('特写 zoom（1/2）', zoom), field('移动到 X', moveToX)),
      field('画面描述', description),
      field('动作', action),
      element('div', { class: 'actions' }, button('移除镜头', () => {
        const index = shotRows.indexOf(row);
        if (index >= 0) shotRows.splice(index, 1);
        node.remove();
      }, 'ghost')));
    const row = { duration, description, camera, zoom, moveToX, action, node };
    shotRows.push(row);
    shotList.append(node);
  };
  addShot({ durationSeconds: 4, description: '角色入场站定', cameraAction: 'fixed', action: '站立观察' });
  addShot({ durationSeconds: 4, description: '角色特写停顿', cameraAction: 'close_up', zoom: 2 });

  const lines = area('lines', '', 4);
  const anchors = area('anchors', '', 4);
  const voice = input('voice', { value: '请以自然的普通话叙述，语速适中。', maxlength: '140' });

  return form(submit('创建人工方案'), async data => {
    if (!scenes.length) throw new Error('资产索引里没有可执行场景（scene）：请先在资产库确认场景资产已通过审核');
    if (!characters.length) throw new Error('资产索引里没有可执行角色（character）');
    if (!shotRows.length) throw new Error('至少需要一个镜头');
    const shotValues = shotRows.map((row, index) => ({
      id: `S${String(index + 1).padStart(2, '0')}`,
      durationSeconds: Number(row.duration.value) || 4,
      description: row.description.value.trim() || `镜头 ${index + 1}`,
      action: row.action.value.trim() || undefined,
      cameraAction: row.camera.value,
      zoom: row.camera.value === 'close_up' ? Number(row.zoom.value) || 2 : 1,
      moveToX: row.moveToX.value === '' ? undefined : Number(row.moveToX.value),
    }));
    const lineTexts = lines.value.split('\n').map(text => text.trim()).filter(Boolean);
    const anchorValues = anchors.value.split('\n').map(text => text.trim()).map(text => text || null).slice(0, lineTexts.length);
    const created = await api('/api/plans/manual', {
      projectId: project.id,
      scriptVersionId: scriptId ?? null,
      title: title.value.trim() || project.name,
      brief: brief.value.trim(),
      sceneRef: scene.value || scenes[0].ref,
      sceneName: sceneName.value.trim() || scenes[0].name,
      groundY: Number(groundY.value) || 139,
      characters: characterRows.map(row => ({
        role: row.role.value.trim() || '主角',
        assetRef: row.asset.value,
        x: Number(row.x.value) || 72,
        facing: row.facing.value,
        action: row.action.value.trim() || 'idle',
      })),
      props: propRows.filter(row => row.asset.value).map(row => ({
        role: row.role.value.trim() || '道具',
        assetRef: row.asset.value,
        x: Number(row.x.value) || 180,
        mount: row.mount.value,
      })),
      shots: shotValues,
      dialogue: {
        lines: lineTexts,
        starts: [],
        lineAnchors: anchorValues,
        voice: voice.value.trim() || '请以自然的普通话叙述。',
      },
    });
    navigate({ plan: created.id, shot: null, job: null, at: null });
    toast(`人工方案 v${created.versionNo} 已创建${created.validation?.status === 'blocked' ? '（存在阻断项，请查看校验）' : ''}`);
  },
    element('div', { class: 'grid-2' }, field('方案标题', title), field('一句话梗概', brief)),
    element('div', { class: 'grid-2' }, field('场景资产', scene), field('场景名称', sceneName)),
    field('地面高度 Y（像素舞台 320×180）', groundY),
    element('div', { class: 'wb-divider' }),
    element('div', { class: 'row' }, element('b', { style: 'font-size:var(--fs-small)' }, '角色'), button('添加角色', () => addCharacter(), 'ghost')),
    characterList,
    element('div', { class: 'row' }, element('b', { style: 'font-size:var(--fs-small)' }, '道具'), button('添加道具', () => addProp(), 'ghost')),
    propList,
    element('div', { class: 'row' }, element('b', { style: 'font-size:var(--fs-small)' }, '镜头'), button('添加镜头', () => addShot(), 'ghost')),
    shotList,
    element('div', { class: 'wb-divider' }),
    field('台词（每行一句，可留空）', lines),
    field('视觉锚点（每行一个：镜头 ID 或事件 ID，可留空）', anchors),
    field('配音说明', voice),
    !scenes.length || !characters.length
      ? element('div', { class: 'asset-warning' }, `当前可执行资产不足：场景 ${scenes.length} 个、角色 ${characters.length} 个。人工方案需要至少一个可执行场景与角色。`)
      : muted('提交后由后端做确定性校验（帧连续、相机能力、事件范围、资产可执行性），通过后保存为草稿版本。'));
}

/* ---- 确定性 / AI 规划 ---- */

function buildGeneratePlanner(project, detail, assets, scriptId, modelPool = { models: [], roles: {} }) {
  const scenes = execAssets(assets, 'scene');
  const characters = execAssets(assets, 'character');
  const props = execAssets(assets, 'prop');
  const scripts = detail.scripts ?? [];
  const currentScript = scripts.find(item => item.id === scriptId) ?? scripts[0] ?? null;
  const directorBinding = modelPool.roles?.director ?? null;
  const taskPicker = createModelPicker({
    models: modelPool.models ?? [],
    modelId: null,
    effort: directorBinding?.effectiveEffort ?? null,
    allowGlobal: true,
    globalLabel: directorBinding?.modelName ?? '导演角色尚未绑定模型',
    ariaLabel: '本次规划导演模型',
  });

  const mode = selectOf([['deterministic', '确定性规划（不调用模型）'], ['ai', 'AI 规划（使用已绑定导演模型）']], 'deterministic');
  const title = input('title', { value: project.name, maxlength: '200' });
  const brief = input('brief', { value: detail.brief ?? '', maxlength: '2000' });
  const script = area('script', currentScript?.body ?? '', 6);
  const scene = assetSelect(scenes, scenes[0]?.ref ?? null, { emptyLabel: '（没有可执行场景）' });
  const space = selectOf([['outdoor', '室外'], ['indoor', '室内'], ['unknown', '未知']], 'outdoor');
  const minSeconds = input('minSeconds', { type: 'number', min: '2', max: '600', value: '10' });
  const maxSeconds = input('maxSeconds', { type: 'number', min: '2', max: '600', value: '20' });
  const adjustments = area('adjustments', '', 3);

  const castRows = [];
  const castList = element('div', { class: 'stack' });
  const addCast = (value = {}) => {
    const role = input('', { value: value.role ?? (castRows.length ? `角色${castRows.length + 1}` : '主角'), placeholder: '角色名（剧本里怎么称呼）' });
    const asset = assetSelect(characters, value.assetRef ?? characters[0]?.ref ?? null, { emptyLabel: '（没有可执行角色）' });
    const node = element('div', { class: 'card', style: 'padding:8px;gap:6px' },
      element('div', { class: 'grid-2' }, field('角色名', role), field('角色资产', asset)),
      element('div', { class: 'actions' }, button('移除', () => {
        const index = castRows.indexOf(row);
        if (index >= 0) castRows.splice(index, 1);
        node.remove();
      }, 'ghost')));
    const row = { role, asset, node };
    castRows.push(row);
    castList.append(node);
  };
  addCast({ role: '主角', assetRef: characters[0]?.ref });

  return form(submit('发起规划'), async data => {
    if (!castRows.length) throw new Error('至少需要一个角色（cast）');
    if (!scenes.length) throw new Error('资产索引里没有可执行场景（scene）');
    let parsedAdjustments = [];
    if (adjustments.value.trim()) {
      try { parsedAdjustments = JSON.parse(adjustments.value); } catch { throw new Error('调整项必须是合法 JSON 数组'); }
      if (!Array.isArray(parsedAdjustments)) throw new Error('调整项必须是 JSON 数组');
    }
    const sceneAsset = scenes.find(item => (item.ref ?? item.id) === scene.value) ?? scenes[0];
    const directorInput = {
      schema: 'director-input/1',
      title: title.value.trim() || project.name,
      brief: brief.value.trim() || title.value.trim() || project.name,
      script: script.value.trim() || currentScript?.body || '',
      scriptPath: null,
      cast: castRows.map((row, index) => {
        const asset = characters.find(item => (item.ref ?? item.id) === row.asset.value);
        return {
          id: `actor_${index + 1}`,
          role: row.role.value.trim() || `角色${index + 1}`,
          kind: 'character',
          requiresActions: Array.isArray(asset?.actions) && asset.actions.length ? asset.actions.map(action => action.id) : ['idle'],
          aliases: [],
        };
      }),
      props: [],
      locations: [{ key: 'SC1', name: sceneAsset?.name ?? '默认场景', space: space.value, features: [sceneAsset?.name ?? '默认场景'] }],
      durationTargetSeconds: {
        min: Math.max(2, Number(minSeconds.value) || 10),
        max: Math.max(2, Number(maxSeconds.value) || 20),
      },
      production: true,
      adjustments: parsedAdjustments,
    };
    const override = taskPicker.getValue();
    const created = await api('/api/plans/generate', {
      projectId: project.id,
      scriptVersionId: scriptId ?? null,
      planningMode: mode.value,
      directorInput,
      autoApprove: false,
      // 只在 AI 规划且显式临时指定模型时下发；确定性规划不会带模型参数。
      ...(mode.value === 'ai' && override.modelId
        ? { modelOverride: { modelId: override.modelId, reasoningEffort: override.reasoningEffort } }
        : {}),
    });
    navigate({ plan: created.id, shot: null, job: null, at: null });
    toast(`${ORIGIN_LABEL[originOf(created)] ?? '规划'}方案 v${created.versionNo} 已保存${created.validation?.status === 'blocked' ? '（存在阻断项）' : ''}`);
  },
    field('规划方式', mode),
    element('div', { class: 'grid-2' }, field('方案标题', title), field('一句话梗概', brief)),
    field('本次规划模型（仅 AI 规划使用；临时修改只影响这次）', taskPicker.node),
    field('剧本（按行写，导演服务会拆镜）', script),
    element('div', { class: 'grid-2' }, field('场景资产', scene), field('空间', space)),
    element('div', { class: 'grid-2' }, field('目标最短（秒）', minSeconds), field('目标最长（秒）', maxSeconds)),
    element('div', { class: 'row' }, element('b', { style: 'font-size:var(--fs-small)' }, '角色'), button('添加角色', () => addCast(), 'ghost')),
    castList,
    element('details', { class: 'panel' }, element('summary', {}, '人工批准项（高级，JSON 数组）'), adjustments),
    muted('确定性规划不调用任何模型；AI 规划必须使用已绑定且能力已实测的导演模型，失败会明确报错，不会把确定性结果冒充 AI。'));
}

/* ---- 旧版导入 ---- */

function buildLegacyImport(project, scriptId) {
  return form(submit('导入方案'), async data => {
    const file = data.get('planFile');
    if (!file?.size) throw new Error('请选择方案 JSON 文件');
    let json;
    try { json = JSON.parse(await file.text()); } catch { throw new Error('文件不是合法 JSON'); }
    if (json?.dsl === 'director-dsl' && Array.isArray(json.timeline) && json.timeline.length) {
      const saved = await api('/api/plans', {
        projectId: project.id, scriptVersionId: scriptId ?? null, dsl: json, source: 'import',
        plan: { logline: json.project?.title ?? '导入方案', visualThesis: '' },
      });
      navigate({ plan: saved.id, shot: null, job: null, at: null });
      toast(`旧版 DSL 已保存为 v${saved.versionNo}（提交制作会走兼容模式）`);
      return;
    }
    if (json?.plan && json?.binding && json?.timeline) {
      const saved = await api('/api/plans', {
        projectId: project.id, scriptVersionId: scriptId ?? null,
        plan: json.plan, binding: json.binding, timeline: json.timeline,
        dialogue: json.dialogue ?? null, source: 'import', planOrigin: 'import',
      });
      navigate({ plan: saved.id, shot: null, job: null, at: null });
      toast(`director-plan/1 已保存为 v${saved.versionNo}`);
      return;
    }
    throw new Error('无法识别：需要 director-dsl/0.1（dsl + timeline）或 director-plan/1（plan + binding + timeline）');
  },
    field('选择方案 JSON', input('planFile', { type: 'file', accept: 'application/json,.json', required: true })),
    muted('导入会创建新的创作版本；已有版本不会被覆盖。旧版 DSL 版本只能以 import 模式提交，建议重建为 director-plan/1。'));
}

function buildSceneSection(planRecord, shots, selectedShot, fps) {
  const list = element('div', { class: 'shot-list' });
  for (const shot of shots) {
    list.append(element('button', {
      type: 'button', class: `shot-row${shot.id === selectedShot?.id ? ' selected' : ''}`,
      'data-shot': shot.id,
      onclick: () => navigate({ view: 'workbench', shot: shot.id, at: shot.startSeconds.toFixed(2) }),
    },
      element('div', { class: 'shot-head' }, element('b', {}, shot.id),
        element('span', { class: 'shot-dur' }, `${shot.durationSeconds.toFixed(1)}s`)),
      element('div', { class: 'shot-desc' }, shot.description)));
  }
  if (!shots.length) list.append(muted('该方案没有镜头。'));

  const scenes = planIsDirectorPlan(planRecord)
    ? Object.entries(planRecord.binding?.scene_map ?? {}).map(([id, entry], index) => {
      const info = (planRecord.plan?.scenes ?? []).find(scene => scene.id === id) ?? {};
      return `${info.name ?? id}（${entry?.scene_ref ?? '未绑定'}）`;
    })
    : (planRecord.dsl?.scenes ?? []).map(scene => `${scene.name ?? scene.id}（${scene.width}×${scene.height} · 角色 ${scene.actors?.length ?? 0} · 道具 ${scene.props?.length ?? 0}）`);
  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '场景与镜头'), pill(`${shots.length} 镜头`, 'neutral')),
    element('div', { class: 'wb-section-body' },
      scenes.length ? muted(`场景：${scenes.join('；')}`) : muted('该方案没有场景定义。'),
      list));
}

/* ================= 中间工具栏 ================= */

function buildToolbar(project, planRecord, detail, stateVersion, shots, audioSummary) {
  const approved = planRecord?.status === 'approved';
  const isDirector = planIsDirectorPlan(planRecord);
  const validationNode = element('div', { class: 'plan-findings', id: 'plan-validation' },
    ...findingsNodes(planRecord?.findings ?? []));

  const validate = planRecord && isDirector ? button('校验方案', async () => {
    try {
      const result = await api(`/api/plans/${planRecord.id}/validate`, {});
      validationNode.replaceChildren(...findingsNodes(result.findings ?? []));
      toast(`校验结果：${result.status === 'pass' ? '通过' : result.status === 'warning' ? '有警告' : '存在阻断项'}（错误 ${result.counts?.error ?? 0} / 警告 ${result.counts?.warning ?? 0}）`);
    } catch (error) { toast(`校验失败：${error.message}`); }
  }, 'secondary') : null;

  const confirm = planRecord && planRecord.status !== 'approved' ? button('确认方案', async () => {
    try {
      await put(`/api/plans/${planRecord.id}`, { status: 'approved', reviewNotes: '工作台人工确认' });
      try { await put(`/api/projects/${project.id}/active-version`, { versionId: planRecord.id }); } catch { /* 激活版本失败不阻塞确认 */ }
      toast(`方案 v${planRecord.versionNo} 已确认，可提交制作`);
      location.reload();
    } catch (error) { toast(`确认失败：${error.message}`); }
  }, 'primary') : null;

  const submitProduction = approved ? button('提交制作', async () => {
    try {
      const fresh = await api(`/api/plans/${planRecord.id}`);
      const scriptBody = (detail.scripts ?? []).find(item => item.id === fresh.scriptVersionId)?.body ?? '';
      const dialogue = fresh.dialogue ?? {};
      let job;
      if (planIsDirectorPlan(fresh)) {
        job = await api('/api/jobs', {
          id: crypto.randomUUID(), mode: 'plan',
          projectId: fresh.projectId, scriptVersionId: fresh.scriptVersionId, planVersionId: fresh.id,
          outputLayout: 'native',
          brief: fresh.plan?.logline ?? fresh.plan?.title ?? project.name,
          script: dialogue.lines?.length ? dialogue.lines.join('\n') : scriptBody,
          starts: Array.isArray(dialogue.starts) ? dialogue.starts : [],
          lineAnchors: Array.isArray(dialogue.lineAnchors) ? dialogue.lineAnchors : [],
          voice: dialogue.voice ?? '请以自然的普通话叙述。',
          voiceMap: dialogue.voiceMap ?? undefined,
          subtitlePolicy: dialogue.subtitlePolicy ?? undefined,
          directorModel: 'none',
        });
      } else {
        if (!fresh.dsl?.timeline?.length) throw new Error('当前版本没有可编译 DSL');
        job = await api('/api/jobs', {
          id: crypto.randomUUID(), mode: 'import', dsl: fresh.dsl,
          projectId: fresh.projectId, scriptVersionId: fresh.scriptVersionId, planVersionId: fresh.id,
          directorTaskId: fresh.directorTaskId, outputLayout: 'native',
          brief: fresh.plan?.logline ?? project.name, script: scriptBody,
          voice: dialogue.voice ?? '请以自然的普通话叙述。',
        });
      }
      navigate({ job: job.id });
      toast(`制作任务 ${shortId(job.id, 8)} 已提交，正在后台运行`);
      location.reload();
    } catch (error) { toast(`提交失败：${error.message}`); }
  }, 'primary') : null;

  const review = button('进入审片', () => navigate({ view: 'review', project: project.id, job: null }), 'secondary');

  return element('div', { class: 'wb-toolbar' },
    element('span', { class: 'wb-title' }, planRecord ? `创作版本 v${planRecord.versionNo}` : detail.name),
    planRecord ? pill(planStatusLabel[planRecord.status] ?? planRecord.status, planRecord.status === 'approved' ? 'ok' : 'warn') : null,
    planRecord ? pill(`格式：${FORMAT_LABEL[planRecord.planFormat] ?? (planRecord.dsl ? '旧版 DSL' : '未知')}`, 'neutral') : null,
    planRecord ? pill(`来源：${ORIGIN_LABEL[originOf(planRecord)] ?? originOf(planRecord)}`, originOf(planRecord) === 'ai' ? 'accent' : 'neutral') : null,
    stateVersion?.version?.isLatest ? pill('最新版本', 'info') : null,
    planRecord?.validation?.status ? pill(`校验：${planRecord.validation.status}`, planRecord.validation.status === 'pass' ? 'ok' : planRecord.validation.status === 'warning' ? 'warn' : 'danger') : null,
    planRecord && !approved ? pill('未确认，提交制作会被门禁拒绝', 'warn') : null,
    element('span', { class: 'spacer' }),
    group(validate, confirm, submitProduction, review,
      audioSummary ? pill(`音频 ${audioSummary.audio?.lines?.length ?? 0} 句`, 'info') : null,
      button('刷新', () => location.reload(), 'ghost')),
    validationNode);
}

function findingsNodes(findings) {
  if (!Array.isArray(findings) || !findings.length) return [muted('校验：暂无 finding。')];
  return findings.map(item => element('div', { class: `finding ${item.severity ?? 'info'}` },
    `${item.severity === 'error' ? '阻断' : item.severity === 'warning' ? '警告' : '提示'} · ${item.code ?? ''} ${item.message ?? ''}`));
}

/* ================= 右侧检查器 ================= */

function buildShotInspector(project, planRecord, shots, selectedShot, assets, fps, ctx) {
  const body = element('div', { class: 'wb-section-body', id: 'shot-inspector-body' },
    shotInspectorBody(planRecord, selectedShot, assets, fps, project, ctx));
  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' },
      element('span', {}, '选中镜头'),
      selectedShot ? pill(selectedShot.id, 'accent') : pill('未选中', 'neutral')),
    body);
}

function shotInspectorBody(planRecord, shot, assets, fps, project, ctx) {
  if (!shot) return statePanel('empty', '未选中镜头', '在左侧镜头列表或时间轴中点击任意镜头。');
  return planIsDirectorPlan(planRecord)
    ? directorShotInspectorBody(planRecord, shot, assets, fps, project, ctx)
    : legacyShotInspectorBody(planRecord, shot, assets, fps, project, ctx);
}

async function applyPlanEdit(planRecord, payload, keepShotId = null) {
  const child = await api(`/api/plans/${planRecord.id}/edit`, payload);
  toast(`已保存为 v${child.versionNo}：${child.editSummary ?? '结构化修改'}（父版本未改动）`);
  navigate({ plan: child.id, shot: keepShotId, job: null, at: null });
}

function directorShotInspectorBody(planRecord, shot, assets, fps, project, ctx) {
  const binding = planRecord.binding ?? {};
  const sceneId = shot.scene ?? Object.keys(binding.scene_map ?? {})[0] ?? null;
  const sceneEntry = sceneId ? binding.scene_map?.[sceneId] : null;
  const sceneAsset = assetForRef(assets, sceneEntry?.scene_ref);
  const characters = Object.entries(binding.character_map ?? {});
  const props = Object.entries(binding.prop_map ?? {});
  const events = Array.isArray(shot.events) ? shot.events : [];
  const cameras = Array.isArray(shot.camera) ? shot.camera : [];

  const bindingRows = [
    element('div', { class: 'row' }, pill('场景', 'neutral'),
      element('strong', { style: 'font-size:var(--fs-small)' }, sceneId ?? '—'),
      muted(sceneEntry?.scene_ref ?? '未绑定'), assetPill(sceneAsset)),
    ...characters.map(([key, entry]) => element('div', { class: 'row' }, pill('角色', 'neutral'),
      element('strong', { style: 'font-size:var(--fs-small)' }, entry.instance_id ?? key),
      muted(entry.asset_ref ?? '未绑定'), assetPill(assetForRef(assets, entry.asset_ref)))),
    ...props.map(([key, entry]) => element('div', { class: 'row' }, pill('道具', 'neutral'),
      element('strong', { style: 'font-size:var(--fs-small)' }, entry.instance_id ?? key),
      muted(entry.asset_ref ?? '未绑定'), assetPill(assetForRef(assets, entry.asset_ref)))),
  ];

  /* 1. 时长 */
  const durationForm = form(submit('保存时长子版本'), async data => {
    const frames = Math.round(Number(data.get('durationFrames')));
    if (!Number.isInteger(frames) || frames < 15) throw new Error('时长至少 15 帧');
    await applyPlanEdit(planRecord, { shotId: shot.id, durationFrames: frames }, shot.id);
  }, field(`镜头时长（帧 · 30fps，当前 ${shot.durationFrames} 帧 / ${shot.durationSeconds.toFixed(2)}s）`,
    input('durationFrames', { type: 'number', min: '15', step: '1', value: String(shot.durationFrames) })));

  /* 2. 相机 */
  const cameraAction = selectOf([['fixed', '固定机位'], ['close_up', '特写 close_up']], cameras[0]?.action ?? 'fixed');
  const cameraZoom = input('zoom', { type: 'number', min: '1', max: '2', step: '1', value: String(cameras[0]?.zoom ?? 2) });
  const cameraX = input('x', { type: 'number', min: '40', max: '280', step: '1', value: String(cameras[0]?.position?.x ?? 160) });
  const cameraY = input('y', { type: 'number', min: '30', max: '150', step: '1', value: String(cameras[0]?.position?.y ?? 90) });
  cameraAction.addEventListener('change', () => { cameraZoom.disabled = cameraAction.value !== 'close_up'; });
  cameraZoom.disabled = cameraAction.value !== 'close_up';
  const cameraForm = form(submit('保存相机子版本'), async data => {
    await applyPlanEdit(planRecord, {
      shotId: shot.id,
      camera: {
        action: cameraAction.value,
        zoom: cameraAction.value === 'close_up' ? Number(data.get('zoom')) || 2 : 1,
        position: { x: Number(data.get('x')), y: Number(data.get('y')) },
      },
    }, shot.id);
  }, element('div', { class: 'grid-2' }, field('相机动作', cameraAction), field('zoom（仅特写 1/2）', cameraZoom)),
    element('div', { class: 'grid-2' }, field('机位 X', cameraX), field('机位 Y', cameraY)));

  /* 3. 资产绑定替换 */
  const bindingOptions = [
    ...Object.keys(binding.scene_map ?? {}).map(key => [`scene:${key}`, `场景 ${key}`]),
    ...Object.keys(binding.character_map ?? {}).map(key => [`character:${key}`, `角色 ${key}`]),
    ...Object.keys(binding.prop_map ?? {}).map(key => [`prop:${key}`, `道具 ${key}`]),
  ];
  const bindingSelect = element('select', { name: 'binding' },
    ...bindingOptions.map(([value, label]) => element('option', { value }, label)));
  const assetSelectNode = element('select', { name: 'assetRef' });
  const repopulate = () => {
    const [kind] = String(bindingSelect.value ?? '').split(':');
    const options = execAssets(assets, kind);
    assetSelectNode.replaceChildren(...(options.length
      ? options.map(item => element('option', { value: item.ref ?? item.id }, `${item.name}（${shortId(item.ref ?? item.id, 24)}）`))
      : [element('option', { value: '' }, '（该类型没有可执行资产）')]));
  };
  bindingSelect.addEventListener('change', repopulate);
  repopulate();
  const bindingForm = bindingOptions.length ? form(submit('替换并保存子版本'), async data => {
    const [kind, key] = String(data.get('binding')).split(':');
    const assetRef = String(data.get('assetRef') ?? '');
    if (!assetRef) throw new Error('请选择要替换的可执行资产');
    await applyPlanEdit(planRecord, { assetBinding: { kind, key, assetRef } }, shot.id);
  }, element('div', { class: 'grid-2' }, field('绑定对象', bindingSelect), field('替换为（仅可执行资产）', assetSelectNode)),
    muted('effect / expression 类资产不可选，后端也会二次拦截。')) : muted('该方案没有可编辑的资产绑定。');

  /* 4. 移动事件 */
  const moveEvents = events.filter(event => event.type === 'move');
  const moveForms = moveEvents.map(event => form(submit('保存移动终点'), async data => {
    await applyPlanEdit(planRecord, {
      shotId: shot.id,
      moveEvent: {
        eventId: event.id,
        to: { x: Number(data.get('toX')), y: Number(data.get('toY')) },
        durationFrames: Math.round(Number(data.get('durationFrames'))),
      },
    }, shot.id);
  }, element('div', { class: 'grid-2' },
    field('终点 X', input('toX', { type: 'number', min: '24', max: '296', value: String(event.to?.x ?? 160) })),
    field('终点 Y', input('toY', { type: 'number', min: '40', max: '176', value: String(event.to?.y ?? 139) }))),
    field('移动时长（帧）', input('durationFrames', { type: 'number', min: '1', step: '1', value: String(event.duration_frames ?? 30) })),
    muted(`事件 ${event.id} · 起始帧 ${event.start_frame ?? 0}`)));

  /* 5. 台词与锚点 */
  const dialogue = planRecord.dialogue ?? {};
  const dialogueForm = form(submit('保存台词子版本'), async data => {
    const lineTexts = String(data.get('lines') ?? '').split('\n').map(text => text.trim()).filter(Boolean);
    const anchorValues = String(data.get('anchors') ?? '').split('\n').map(text => text.trim()).map(text => text || null).slice(0, lineTexts.length);
    await applyPlanEdit(planRecord, {
      dialogue: {
        lines: lineTexts,
        starts: Array.isArray(dialogue.starts) ? dialogue.starts.slice(0, lineTexts.length) : [],
        lineAnchors: anchorValues,
        voice: String(data.get('voice') ?? '').trim() || '请以自然的普通话叙述。',
      },
    }, shot.id);
  }, field('台词（每行一句）', area('lines', (dialogue.lines ?? []).join('\n'), 4)),
    field('视觉锚点（每行一个镜头/事件 ID，可留空）', area('anchors', (dialogue.lineAnchors ?? []).map(item => item ?? '').join('\n'), 4)),
    field('配音说明', input('voice', { value: dialogue.voice ?? '请以自然的普通话叙述。', maxlength: '140' })));

  return element('div', { class: 'stack wb-kv-compact' },
    kv([
      ['时长', `${shot.durationSeconds.toFixed(2)} 秒（${shot.durationFrames} 帧 · ${shot.startFrame}–${shot.endFrame}）`],
      ['场景', sceneId ?? '—'],
      ['景别 / 角度', `${shot.shotSize} · ${shot.angle}`],
      ['运动 / 焦段', `${shot.movement} · ${shot.lensMm === '—' ? '—' : `${shot.lensMm}mm`}`],
      ['转场', shot.transition],
      ['描述', shot.description],
      ['动作', shot.action ?? '—'],
      ['相机动机', shot.cameraMotivation ?? '—'],
    ]),
    element('div', {}, element('strong', { style: 'font-size:var(--fs-small)' }, `资产绑定（${bindingRows.length}）`),
      element('div', { class: 'stack', style: 'margin-top:6px' }, ...bindingRows)),
    element('details', { class: 'panel', open: true }, element('summary', {}, `相机 cue（${cameras.length}）`),
      cameras.length
        ? element('div', { class: 'stack' }, ...cameras.map(cue => element('div', { class: 'row' },
          pill(cue.action ?? '—', 'info'),
          muted(`帧 ${cue.start ?? 0}+${cue.duration ?? 0} · (${cue.position?.x ?? '—'}, ${cue.position?.y ?? '—'})${cue.zoom ? ` · zoom ${cue.zoom}` : ''}`))))
        : muted('该镜头没有相机 cue。')),
    element('details', { class: 'panel', open: true }, element('summary', {}, `事件（${events.length}）`),
      events.length
        ? element('div', { class: 'stack' }, ...events.map(event => element('div', { class: 'row' },
          pill(event.type ?? '—', 'info'),
          muted(`${event.subject ?? '—'}${event.target ? ` → ${event.target}` : ''} · 帧 ${event.start_frame ?? 0}+${event.duration_frames ?? 0}`))))
        : muted('该镜头没有事件。')),
    element('details', { class: 'panel' }, element('summary', {}, '局部编辑：时长'), durationForm),
    element('details', { class: 'panel' }, element('summary', {}, '局部编辑：相机'), cameraForm),
    element('details', { class: 'panel' }, element('summary', {}, '局部编辑：资产绑定'), bindingForm),
    moveForms.length ? element('details', { class: 'panel' }, element('summary', {}, `局部编辑：移动事件（${moveForms.length}）`), ...moveForms) : null,
    element('details', { class: 'panel' }, element('summary', {}, '局部编辑：台词与锚点'), dialogueForm),
    muted('所有局部编辑都会生成新的子版本；父版本、父成片与已完成审片记录保持不变。'));
}

function legacyShotInspectorBody(planRecord, shot, assets, fps, project, ctx) {
  const scene = (planRecord.dsl?.scenes ?? []).find(item => item.id === shot.scene);
  const bindings = [...(scene?.actors ?? []).map(actor => ({ ...actor, roleType: '角色' })),
    ...(scene?.props ?? []).map(prop => ({ ...prop, roleType: '道具' }))];
  const bindingNodes = bindings.length ? bindings.map(binding => {
    const asset = assetForRef(assets, binding.assetId);
    return element('div', { class: 'row' }, pill(binding.roleType, 'neutral'),
      element('strong', { style: 'font-size:var(--fs-small)' }, binding.name ?? binding.id),
      muted(binding.assetId ?? '未绑定资产'), assetPill(asset));
  }) : [muted('该场景没有角色或道具绑定。')];

  return element('div', { class: 'stack' },
    element('div', { class: 'notice' }, '该版本是旧版 director-dsl，只能走 import 兼容生产；建议用左侧“人工结构化建 director-plan/1”重建后再确认。'),
    kv([
      ['时长', `${shot.durationSeconds.toFixed(1)} 秒（${shot.start}–${shot.end} 帧）`],
      ['场景', shot.scene ?? '—'],
      ['景别 / 角度', `${shot.shotSize} · ${shot.angle}`],
      ['运动 / 焦段', `${shot.movement} · ${shot.lensMm === '—' ? '—' : `${shot.lensMm}mm`}`],
      ['意图', shot.intent || shot.description],
      ['转场', shot.transition],
    ]),
    element('div', {}, element('strong', { style: 'font-size:var(--fs-small)' }, '资产绑定'),
      element('div', { class: 'stack', style: 'margin-top:6px' }, ...bindingNodes)),
    element('details', { class: 'panel' }, element('summary', {}, `事件（${shot.events.length}）`),
      shot.events.length
        ? element('div', { class: 'stack' }, ...shot.events.map(event => element('div', { class: 'row' },
          pill(event.type, 'info'), muted(`${event.subject}${event.target ? ` → ${event.target}` : ''} · 帧 ${event.start}+${event.duration}`))))
        : muted('该镜头没有事件。')));
}

function buildVersionInspector(planRecord, stateVersion, shots, stateMeta) {
  if (!planRecord) {
    return element('section', { class: 'wb-section' },
      element('div', { class: 'wb-section-head' }, element('span', {}, '版本状态')),
      element('div', { class: 'wb-section-body' },
        muted('尚未选择创作版本。')));
  }
  const v = stateVersion?.version ?? {};
  const conflicts = stateVersion?.conflicts ?? [];
  const reviews = stateVersion?.reviews ?? {};
  const model = planRecord.modelSummary ?? null;
  const validation = planRecord.validation ?? null;
  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '版本状态'),
      pill(stateVersion ? '读模型' : '兼容数据', stateVersion ? 'ok' : 'warn')),
    element('div', { class: 'wb-section-body' },
      kv([
        ['状态', `${planStatusLabel[planRecord.status] ?? planRecord.status}${v.status && v.status !== planRecord.status ? `（业务：${v.status}）` : ''}`],
        ['格式 / 来源', `${FORMAT_LABEL[planRecord.planFormat] ?? (planRecord.dsl ? '旧版 DSL' : '未知')} · ${ORIGIN_LABEL[originOf(planRecord)] ?? originOf(planRecord)}`],
        ['镜头数', String(shots.length)],
        ['父版本', v.parent ? `v${v.parent.versionNo ?? ''}` : planRecord.parentId ? shortId(planRecord.parentId, 10) : '首个版本'],
        ['导演任务', planRecord.directorTaskId ? shortId(planRecord.directorTaskId, 14) : '无（人工/确定性/导入）'],
        ['导演运行', planRecord.directorRunId ? shortId(planRecord.directorRunId, 18) : '—'],
        ['方案哈希', planRecord.planSha256 ? shortId(planRecord.planSha256, 20) : '—'],
        ['台词', `${planRecord.dialogue?.lines?.length ?? 0} 句${planRecord.dialogue?.lineAnchors?.filter(Boolean).length ? ` · ${planRecord.dialogue.lineAnchors.filter(Boolean).length} 个锚点` : ''}`],
        ['校验', validation ? `${validation.status ?? '—'}（错误 ${validation.counts?.error ?? 0} / 警告 ${validation.counts?.warning ?? 0} / 共 ${validation.totalFrames ?? 0} 帧）` : '尚未校验'],
        ['预演', planRecord.preview?.frames ? `${planRecord.preview.frames} 帧` : '无'],
      ]),
      model ? element('div', { class: 'stack' },
        element('strong', { style: 'font-size:var(--fs-small)' }, '规划模型'),
        muted(`${model.mode ?? '—'} · ${model.providerName ?? '—'} / ${model.modelName ?? '—'}${model.modelProducedArt ? ' · 真实模型产出' : ''} · 调用 ${model.calls?.length ?? 0} 次`)) : null,
      conflicts.length
        ? element('div', { class: 'stack' }, ...conflicts.map(item => element('div', { class: 'notice notice-error' }, `${item.message ?? item.code}（${item.severity ?? ''}）`)))
        : stateVersion ? muted('方案校验：无冲突。') : null,
      reviews?.tech ? element('div', { class: 'row' }, pill(`技术评审 ${reviews.tech.status ?? '—'}`, reviews.tech.status === 'pass' ? 'ok' : 'warn')) : null,
      planRecord.rework ? element('details', { class: 'panel' }, element('summary', {}, '返工元数据'),
        element('pre', {}, JSON.stringify(planRecord.rework, null, 2))) : null,
      planRecord.reviewNotes ? element('details', { class: 'panel' }, element('summary', {}, '复核意见 / 编辑摘要'), element('pre', {}, planRecord.reviewNotes)) : null,
      element('div', { class: 'plan-findings' }, ...findingsNodes(planRecord.findings ?? []))));
}

/* 任务面板：进度、阶段、错误、取消、重试、产物；后台轮询不锁界面 */
function buildJobInspector(job, planRecord, project, ctx) {
  const body = element('div', { class: 'wb-section-body' });
  const section = element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '制作任务'), pill(shortId(job.id, 10), 'neutral')),
    body);
  let stopped = false;

  async function refresh() {
    if (stopped) return true;
    let fresh = job;
    let state = null;
    let audio = null;
    try {
      fresh = await api(`/api/jobs/${job.id}`, undefined, ctx.signal);
      state = await api(`/api/state/jobs/${job.id}`, undefined, ctx.signal).catch(() => null);
      audio = await api(`/api/audio/jobs/${job.id}`, undefined, ctx.signal).catch(() => null);
    } catch (error) {
      if (error?.name === 'AbortError') return true;
      body.replaceChildren(statePanel('error', '任务状态读取失败', error.message, [button('重试', () => { void refresh(); })]));
      return true;
    }
    body.replaceChildren(jobInspectorBody(fresh, state, planRecord, project, ctx, audio));
    const active = ['queued', 'running'].includes(fresh.status);
    if (active) setTimeout(() => { void refresh(); }, 3000);
    return !active;
  }
  void refresh();
  ctx.signal.addEventListener('abort', () => { stopped = true; });
  return section;
}

function jobInspectorBody(job, state, planRecord, project, ctx, audio) {
  const business = state?.state?.job ?? null;
  const progress = jobProgress(job);
  const failedStage = STAGE_ORDER.find(name => ['failed', 'interrupted'].includes(job.stages?.[name]?.status));
  const active = ['queued', 'running'].includes(job.status);
  const stageStrip = element('div', { class: 'stage-strip' }, ...STAGE_ORDER.map(name => {
    const stage = job.stages?.[name];
    return element('div', { class: 'stage', 'data-state': stage?.status ?? 'pending' },
      element('b', {}, steps[name]),
      element('small', {}, statusLabel[stage?.status] ?? '待运行'));
  }));
  const actions = group(
    active ? button('取消任务', async () => {
      try { await api(`/api/jobs/${job.id}/cancel`, {}); toast('取消请求已提交，任务不会立刻中断'); location.reload(); } catch (error) { toast(`取消失败：${error.message}`); }
    }, 'danger') : null,
    ['failed', 'interrupted'].includes(job.status) ? button(job.status === 'interrupted' ? '从中断处续跑' : '重试任务', async () => {
      try { await api(`/api/jobs/${job.id}/retry`, {}); toast('任务已重新排队'); location.reload(); } catch (error) { toast(`重试失败：${error.message}`); }
    }, 'primary') : null,
    ['failed', 'interrupted'].includes(job.status) ? button('用最新模型设置重试', async () => {
      try { await api(`/api/jobs/${job.id}/retry`, { latest: true }); toast('已用最新模型设置重新排队'); location.reload(); } catch (error) { toast(`重试失败：${error.message}`); }
    }) : null,
    button('任务中心详情', () => navigate({ view: 'tasks', job: job.id, project: project.id })));

  const audioLines = audio?.audio?.lines ?? [];
  return element('div', { class: 'stack' },
    element('div', { class: 'row' },
      business ? pill(businessLabel[business] ?? business, businessTone(business)) : pill(statusLabel[job.status] ?? job.status, job.status === 'succeeded' ? 'ok' : ['failed', 'interrupted'].includes(job.status) ? 'danger' : 'info'),
      muted(`${stageOf(job).text} · 更新 ${fmtDate(job.updated ?? job.created)}`)),
    element('div', { class: 'progressbar', role: 'progressbar', 'aria-valuenow': progress, 'aria-valuemin': '0', 'aria-valuemax': '100' },
      element('i', { style: `width:${progress}%` })),
    muted(`完成阶段 ${progress}%${active ? ' · 任务在后台运行，可继续其他操作' : ''}`),
    stageStrip,
    job.error ? element('div', { class: 'notice notice-error' }, `${failedStage ? `${steps[failedStage]}阶段：` : ''}${job.error}`) : null,
    state?.conflicts?.length ? element('div', { class: 'stack' }, ...state.conflicts.map(item => element('div', { class: 'notice notice-error' }, item.message ?? item.code))) : null,
    actions,
    audio ? element('details', { class: 'panel' },
      element('summary', {}, `音频与字幕（${audioLines.length} 句 · ${audio.audio?.voiceModel ?? '音色未登记'}）`),
      element('div', { class: 'stack' },
        audio.audio?.syncErrors?.length
          ? element('div', { class: 'notice notice-error' }, `同步问题 ${audio.audio.syncErrors.length} 项：${audio.audio.syncErrors.slice(0, 3).map(item => item.message ?? item.code).join('；')}`)
          : muted(`字幕策略 ${audio.audio?.subtitlePolicy ?? '—'} · 语音生成 ${audio.audio?.ttsCalls ?? 0} 次 · 复用 ${audio.audio?.cacheHits ?? 0} 次`),
        ...audioLines.slice(0, 8).map(line => element('div', { class: 'audio-line' },
          pill(`L${line.index + 1}`, 'neutral'),
          muted(`${line.start != null ? `${line.start.toFixed(2)}s` : '—'} → ${line.end != null ? `${line.end.toFixed(2)}s` : '—'} · ${line.status}`),
          element('span', {}, (line.text ?? '').slice(0, 28)))))) : muted('该任务还没有音频计划。'),
    element('details', { class: 'panel' },
      element('summary', {}, '中间结果与调试（默认折叠）'),
      element('div', { class: 'stack' },
        muted(`任务 ${job.id}`),
        element('div', { class: 'row' },
          ...['final.mp4', 'dsl.json', 'plan.json', 'binding.json', 'timeline.json', 'director-validation.json', 'director-findings.json', 'audio-plan.json', 'audio-mix.json', 'subtitles.srt', 'quality-review.json', 'render-manifest.json']
            .map(name => element('a', { href: `/api/jobs/${job.id}/files/${name}`, target: '_blank', rel: 'noopener' }, name))),
        muted('全链路诊断见任务中心详情。'))));
}

/* ================= 时间轴与音频数据 ================= */

function audioTimelineData(summary, srtEntries, finalJob, shots, fps) {
  const audio = summary?.audio ?? null;
  const duration = Math.max(
    shots.length ? shots.at(-1).endSeconds : 0,
    ...(audio?.lines ?? []).map(line => Number(line.end) || 0),
    ...(audio?.subtitleIntervals ?? []).map(part => Number(part.end) || 0),
    ...srtEntries.map(entry => entry.end),
    audio?.duration ?? 0,
    finalJob ? 0.5 : 0,
  ) + 0.4;

  const subtitles = audio?.subtitleIntervals?.length
    ? audio.subtitleIntervals.map(part => ({
      startSeconds: Number(part.start) || 0,
      endSeconds: Number(part.end) || Number(part.start) || 0,
      label: (part.text ?? '').slice(0, 16), className: 'subtitle',
    }))
    : srtEntries.map(entry => ({
      startSeconds: entry.start, endSeconds: entry.end,
      label: entry.text.slice(0, 16), className: 'subtitle',
    }));

  const voiceBlocks = (audio?.lines ?? [])
    .filter(line => Number.isFinite(Number(line.start)) && Number.isFinite(Number(line.end)))
    .map(line => ({
      startSeconds: Number(line.start), endSeconds: Math.max(Number(line.end), Number(line.start) + 0.05),
      label: `L${line.index + 1}`, detail: (line.text ?? '').slice(0, 10), className: 'audio',
    }));
  const audioBlocks = voiceBlocks.length
    ? voiceBlocks
    : (finalJob ? [{ startSeconds: 0, endSeconds: Math.max(duration - 0.4, 0.1), label: '配音 / 混音', detail: '任务已产出', className: 'audio' }] : []);

  return { duration: Math.max(duration, 1), subtitles, audio: audioBlocks, summary: Boolean(audio) };
}

function loadSubtitles(jobId) {
  return (async () => {
    const files = await fetch(`/api/jobs/${jobId}/files`).then(res => res.ok ? res.json() : []).catch(() => []);
    if (!Array.isArray(files) || !files.includes('subtitles.srt')) return [];
    const res = await fetch(`/api/jobs/${jobId}/files/subtitles.srt`);
    if (!res.ok) return [];
    return parseSrt(await res.text());
  })();
}

function parseSrt(text) {
  const entries = [];
  const toSeconds = stamp => {
    const [hms, ms] = stamp.replace(',', '.').split('.');
    const [h, m, s] = hms.split(':').map(Number);
    return h * 3600 + m * 60 + s + Number(ms ?? 0) / 1000;
  };
  for (const block of text.replace(/\r/g, '').split('\n\n')) {
    const lines = block.split('\n').filter(Boolean);
    if (lines.length < 2) continue;
    const match = /(\d{2}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}[,.]\d{3})/.exec(lines[1]);
    if (!match) continue;
    entries.push({ start: toSeconds(match[1]), end: toSeconds(match[2]), text: lines.slice(2).join(' ') });
  }
  return entries;
}

/* ================= 布局：尺寸调整与折叠 ================= */

function applyLayout(root) {
  let layout = { left: 272, right: 324, tl: 208 };
  try { Object.assign(layout, JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}')); } catch { /* 忽略 */ }
  const apply = () => {
    root.style.setProperty('--wb-left', `${layout.left}px`);
    root.style.setProperty('--wb-right', `${layout.right}px`);
    root.style.setProperty('--wb-tl', `${layout.tl}px`);
  };
  apply();
  const save = () => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* 忽略 */ } };
  return {
    layout, apply, save,
    toggle(side) {
      const panel = root.querySelector(side === 'left' ? '.wb-left' : '.wb-right');
      panel.classList.toggle('collapsed');
      save();
    },
  };
}

function resizerV(cssVar, current, min, max) {
  const handle = element('div', { class: 'resizer-v', role: 'separator', 'aria-orientation': 'vertical', title: '拖动调整面板宽度' });
  handle.addEventListener('mousedown', event => {
    event.preventDefault();
    handle.classList.add('active');
    const root = handle.closest('.wb');
    const startWidth = parseFloat(getComputedStyle(root).getPropertyValue(cssVar)) || current;
    const startX = event.clientX;
    const onMove = moveEvent => {
      const delta = cssVar === '--wb-right' ? startX - moveEvent.clientX : moveEvent.clientX - startX;
      const width = Math.max(min, Math.min(max, startWidth + delta));
      root.style.setProperty(cssVar, `${width}px`);
    };
    const onUp = () => {
      handle.classList.remove('active');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try {
        const stored = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}');
        stored[cssVar === '--wb-right' ? 'right' : 'left'] = parseFloat(getComputedStyle(root).getPropertyValue(cssVar));
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(stored));
      } catch { /* 忽略 */ }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
  return handle;
}

function resizerH(cssVar, current, min, max) {
  const handle = element('div', { class: 'resizer-h', role: 'separator', 'aria-orientation': 'horizontal', title: '拖动调整时间轴高度' });
  handle.addEventListener('mousedown', event => {
    event.preventDefault();
    handle.classList.add('active');
    const root = handle.closest('.wb');
    const startHeight = parseFloat(getComputedStyle(root).getPropertyValue(cssVar)) || current;
    const startY = event.clientY;
    const onMove = moveEvent => {
      const height = Math.max(min, Math.min(max, startHeight - (moveEvent.clientY - startY)));
      root.style.setProperty(cssVar, `${height}px`);
    };
    const onUp = () => {
      handle.classList.remove('active');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try {
        const stored = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}');
        stored.tl = parseFloat(getComputedStyle(root).getPropertyValue(cssVar));
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(stored));
      } catch { /* 忽略 */ }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
  return handle;
}

function collapseButton(root, side, layoutApi) {
  const panelSelector = side === 'left' ? '.wb-left' : '.wb-right';
  const panel = root.querySelector(panelSelector);
  const isCollapsed = panel?.classList.contains('collapsed');
  const node = element('button', {
    type: 'button',
    class: `collapse-btn ${side}-${isCollapsed ? 'collapsed' : 'expanded'}`,
    title: side === 'left' ? '收起 / 展开左侧面板' : '收起 / 展开右侧检查器',
    'aria-label': side === 'left' ? '收起或展开左侧面板' : '收起或展开右侧检查器',
  }, side === 'left' ? (isCollapsed ? '▸' : '◂') : (isCollapsed ? '◂' : '▸'));
  node.addEventListener('click', () => {
    const nowCollapsed = panel.classList.toggle('collapsed');
    node.textContent = side === 'left' ? (nowCollapsed ? '▸' : '◂') : (nowCollapsed ? '◂' : '▸');
    node.classList.toggle(`${side}-collapsed`, nowCollapsed);
    node.classList.toggle(`${side}-expanded`, !nowCollapsed);
    layoutApi.save();
  });
  return node;
}

/* ================= 小组件 ================= */

function selectOf(options, current) {
  return element('select', {}, ...options.map(([value, label]) =>
    element('option', { value, selected: String(value) === String(current) }, label)));
}

function assetSelect(options, selected, { emptyLabel = '（不使用）' } = {}) {
  return element('select', {},
    ...(options.length ? [] : [element('option', { value: '' }, emptyLabel)]),
    ...options.map(item => element('option', {
      value: item.ref ?? item.id,
      selected: selected ? (item.ref ?? item.id) === selected : false,
    }, `${item.name}（${shortId(item.ref ?? item.id, 24)}）`)));
}
