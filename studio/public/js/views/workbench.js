/* 创作工作区：左侧项目/剧本/版本/镜头导航，中间 16:9 播放器，右侧检查器，下方多轨时间轴 */
import { api, put, ApiError } from '../api.js';
import {
  element, button, pill, card, field, input, area, form, submit, muted, group, kv, statePanel,
  steps, STAGE_ORDER, statusLabel, businessLabel, planStatusLabel, businessTone,
  stageOf, jobProgress, shortId, fmtTime, fmtDate, toast,
} from '../ui.js';
import { navigate, setRouteSilently, routeValue, setContextMeta } from '../store.js';
import { createPlayer } from '../player.js';
import { createTimeline } from '../timeline.js';

const LAYOUT_KEY = 'wb:layout';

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

  setContextMeta({ projectName: project.name, planLabel: planRecord ? `v${planRecord.versionNo}` : null, planStatus: planRecord ? planStatusLabel[planRecord.status] : null, shotLabel: route.shot });

  /* 周边数据：任务、素材可用性、版本权威状态（读模型，可选） */
  const [allJobs, assets, stateVersion, stateMeta] = await Promise.all([
    api('/api/jobs', undefined, signal),
    api('/api/resources', undefined, signal).catch(() => []),
    planRecord ? api(`/api/state/versions/${planRecord.id}`, undefined, signal).catch(() => null) : Promise.resolve(null),
    api('/api/state/meta', undefined, signal).catch(() => null),
  ]);
  const jobsForPlan = allJobs.filter(job => !planRecord || job.input?.planVersionId === planRecord.id);

  const shots = planRecord ? shotsFromPlan(planRecord) : [];
  const fps = Number(planRecord?.dsl?.project?.fps) || 30;
  const selectedShot = shots.find(shot => shot.id === route.shot) ?? null;
  if (shots.length && !selectedShot && route.shot) setRouteSilently({ shot: null });

  const currentJob = jobsForPlan.find(job => job.id === route.job) ?? jobsForPlan[0] ?? null;
  const finalJob = jobsForPlan.find(job => job.stages?.compose?.status === 'succeeded') ?? null;
  if (currentJob && currentJob.id !== route.job) setRouteSilently({ job: currentJob.id });

  /* ---------------- 左侧面板 ---------------- */
  const left = element('div', { class: 'wb-left' },
    buildProjectSection(project),
    buildScriptSection(detail, scriptId, planRecord),
    buildPlanSection(project, detail, plans, planRecord, scriptId),
    planRecord ? buildSceneSection(planRecord, shots, selectedShot, fps) : null);

  /* ---------------- 中间：工具栏 + 播放器 ---------------- */
  const toolbar = buildToolbar(project, planRecord, detail, stateVersion);
  const preview = planRecord?.preview?.job_id && Number(planRecord.preview.frames) > 0 ? planRecord.preview : null;
  const player = createPlayer({
    finalJob, preview, fps,
    at: selectedShot ? selectedShot.startSeconds : (Number(route.at) || 0),
    emptyText: '该版本还没有可播放的画面。可先完成方案并提交制作；预演帧会在导演/渲染流程产出后自动出现。',
  });

  const center = element('div', { class: 'wb-center' },
    toolbar,
    planRecord ? null : statePanel('empty', '还没有创作版本', '先在左侧“创作版本”中新建手动方案、导入导演方案 JSON，或发起导演生成。'),
    planRecord ? player.node : null);

  /* ---------------- 右侧检查器 ---------------- */
  const right = element('div', { class: 'wb-right' });
  if (planRecord) {
    right.append(
      buildShotInspector(project, planRecord, shots, selectedShot, assets, fps, ctx),
      buildVersionInspector(planRecord, stateVersion, shots),
      currentJob ? buildJobInspector(currentJob, planRecord, project, ctx) : statePanel('info', '还没有制作任务', '确认方案后点击“提交制作”；任务进度会显示在这里，界面不会被锁死。'));
  } else {
    right.append(buildVersionInspector(planRecord, null, []));
  }

  /* ---------------- 下方时间轴 ---------------- */
  const tlHost = element('div', { style: 'display:contents' });
  let timeline = null;
  let subtitles = [];
  if (finalJob) {
    subtitles = await loadSubtitles(finalJob.id).catch(() => []);
  }
  if (planRecord) {
    const tlDuration = shots.length ? shots.at(-1).endSeconds : 0;
    timeline = createTimeline({
      duration: tlDuration,
      fps,
      shots: shots.map(shot => ({
        id: shot.id,
        startSeconds: shot.startSeconds, endSeconds: shot.endSeconds,
        label: shot.id, detail: `${shot.durationSeconds.toFixed(1)}s`,
      })),
      subtitles: subtitles.map(entry => ({
        startSeconds: entry.start, endSeconds: entry.end,
        label: entry.text.slice(0, 18), className: 'subtitle',
      })),
      audio: finalJob ? [{ startSeconds: 0, endSeconds: Math.max(tlDuration, 0.1), label: '配音 / 混音', className: 'audio', detail: '任务已产出' }] : [],
      notes: {
        shots: '无镜头',
        subtitles: finalJob ? '成片无字幕文件' : '字幕轨：成片产出后自动加载真实 SRT',
        audio: finalJob ? '' : '音频轨：任务产出配音后显示；音频字幕模块（AI 2）接入区',
      },
      selectedId: selectedShot?.id ?? null,
      onSeek: seconds => player.seek(seconds),
      onSelect: id => selectShot(id, { play: false }),
    });
    tlHost.append(timeline.node);
  } else {
    tlHost.append(element('div', { class: 'muted', style: 'padding:8px 14px' }, '时间轴在创建方案后可用。'));
  }

  const stage = element('div', { class: 'wb-stage' }, center, resizerV('--wb-right', 324, 240, 520), right);
  const main = element('div', { class: 'wb-main' }, stage, resizerH('--wb-tl', 208, 120, 420), tlHost);
  const root = element('div', { class: 'wb' }, left, main);
  root.style.position = 'relative';

  const layoutApi = applyLayout(root);
  root.append(
    collapseButton(root, 'left', layoutApi),
    collapseButton(root, 'right', layoutApi));

  /* 镜头选中逻辑：更新时间轴 / 检查器 / 播放器 / 路由 */
  const timelineApi = timeline?.api ?? null;
  function selectShot(id, { play = false } = {}) {
    const shot = shots.find(item => item.id === id);
    if (!shot) return;
    setRouteSilently({ shot: shot.id, at: shot.startSeconds.toFixed(2) });
    player.seek(shot.startSeconds);
    if (play) player.play();
    timelineApi?.setSelected(shot.id);
    const body = root.querySelector('#shot-inspector-body');
    if (body) body.replaceChildren(shotInspectorBody(planRecord, shot, assets, fps, project, ctx));
    const rows = root.querySelectorAll('.shot-row');
    for (const row of rows) row.classList.toggle('selected', row.dataset.shot === shot.id);
    setContextMeta({ shotLabel: shot.id });
  }
  if (selectedShot) {
    root.querySelectorAll('.shot-row').forEach(row => row.classList.toggle('selected', row.dataset.shot === selectedShot.id));
  }

  return root;
}

/* ================= 数据形状 ================= */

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
        durationSeconds: (end - start) / fps,
        description: info.description ?? entry.intent ?? '（导演未提供画面描述）',
        shotSize: info.shotSize ?? '—', angle: info.angle ?? '—', lensMm: info.lensMm ?? '—',
        movement: info.movement ?? entry.camera?.[0]?.action ?? '—',
        action: info.action ?? (Array.isArray(entry.events) ? entry.events.map(event => `${event.subject}:${event.type}`).join('；') : '—'),
        cameraMotivation: info.cameraMotivation ?? '—', transition: info.transition ?? '—',
        intent: entry.intent ?? '', events: entry.events ?? [],
        scene: entry.scene, camera: entry.camera ?? [],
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
      startSeconds: cursor / fps, endSeconds: cursor / fps + duration,
      durationSeconds: duration,
      description: shot.description ?? '（无描述）', intent: '', events: shot.events ?? [],
      scene: shot.scene,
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
  const editorBody = area('body', '', 8);
  const aiNote = element('details', { class: 'panel' },
    element('summary', {}, 'AI 编剧（未接入）'),
    muted('AI 编剧 Skill 尚未接入工作台。入口预留于此，接口由后端统一协调后开放；当前请人工撰写剧本。'));

  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '剧本'),
      current ? pill(`当前 v${current.versionNo}`, current.id === planRecord?.scriptVersionId ? 'ok' : 'info') : null),
    element('div', { class: 'wb-section-body' },
      list,
      current ? element('details', { class: 'panel' }, element('summary', {}, '查看当前剧本正文'), element('pre', {}, current.body)) : null,
      aiNote,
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

function buildPlanSection(project, detail, plans, planRecord, scriptId) {
  const list = element('div', { class: 'shot-list' });
  for (const item of plans) {
    list.append(element('button', {
      type: 'button', class: `shot-row${item.id === planRecord?.id ? ' selected' : ''}`,
      onclick: () => navigate({ plan: item.id, shot: null, job: null, at: null }),
    },
      element('div', { class: 'shot-head' },
        element('b', {}, `创作版本 v${item.versionNo}`),
        element('span', { class: 'shot-dur' }, `${item.dsl?.timeline?.length ?? 0} 镜头`)),
      element('div', { class: 'shot-desc' },
        `${planStatusLabel[item.status] ?? item.status} · 来源${sourceLabel(item.source)}${item.parentId ? ' · 子版本' : ''}`)));
  }
  if (!plans.length) list.append(muted('还没有创作版本（导演方案）。'));

  /* 手动方案构建器：无云端 API 也可人工制作 */
  const manualForm = form(submit('生成手动方案'), async data => {
    const rows = String(data.get('shots') ?? '').split('\n').map(line => line.trim()).filter(Boolean);
    if (!rows.length) throw new Error('请至少写一行镜头（格式：时长秒|画面描述）');
    const dsl = buildManualDsl(project, detail, data, rows, scriptId);
    const saved = await api('/api/plans', {
      projectId: project.id, scriptVersionId: scriptId ?? null, dsl,
      plan: { logline: String(data.get('logline') ?? '').trim() || '手动构建方案', visualThesis: '' },
      source: 'manual',
    });
    navigate({ plan: saved.id, shot: null, job: null, at: null });
    toast(`手动方案 v${saved.versionNo} 已创建`);
  },
    field('一句话主题', input('logline', { maxlength: '200', placeholder: '例如：黄昏站台上，检修员点亮信号灯' })),
    field('镜头列表（每行：时长秒|画面描述）', area('shots', '5|角色从站台左侧走入\n6|角色操作按钮点亮信号灯\n5|角色离开画面', 5)),
    element('div', { class: 'grid-2' },
      field('角色资产 ID', input('actorAsset', { value: 'character/pilot_scout', placeholder: 'character/xxx，可在资产库查找' })),
      field('角色显示名', input('actorName', { value: '主角' })),
      field('背景色', input('backdrop', { value: '#151433' })),
      field('地面高度 y', input('groundY', { type: 'number', value: '139', min: '40', max: '176' }))),
    muted('生成 320×180 横屏 DSL；镜头事件可后续在右侧检查器中调整资产绑定。'));

  /* 导入导演方案 JSON */
  const importInput = input('dslFile', { type: 'file', accept: 'application/json,.json', required: true });
  const importForm = form(submit('导入方案'), async data => {
    const file = data.get('dslFile');
    if (!file?.size) throw new Error('请选择导演方案 JSON 文件');
    let dsl;
    try { dsl = JSON.parse(await file.text()); } catch { throw new Error('文件不是合法 JSON'); }
    if (dsl?.dsl !== 'director-dsl' || !Array.isArray(dsl.timeline) || !dsl.timeline.length) {
      throw new Error('这不是 director-dsl/0.1 方案（缺少 dsl 标识或 timeline）');
    }
    const saved = await api('/api/plans', {
      projectId: project.id, scriptVersionId: scriptId ?? null, dsl, source: 'import',
      plan: { logline: dsl.project?.title ?? '导入方案', visualThesis: '' },
    });
    navigate({ plan: saved.id, shot: null, job: null, at: null });
    toast(`导入方案已保存为 v${saved.versionNo}`);
  }, field('选择导演方案 JSON', importInput),
    muted('导入会创建新的创作版本；已有版本不会被覆盖。'));

  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '创作版本'), pill(`${plans.length} 个版本`, 'neutral')),
    element('div', { class: 'wb-section-body' },
      list,
      element('details', { class: 'panel' }, element('summary', {}, '新建手动方案（无需云端 API）'), manualForm),
      element('details', { class: 'panel' }, element('summary', {}, '导入导演方案 JSON'), importForm),
      element('details', { class: 'panel' }, element('summary', {}, '发起导演生成（需要已绑定导演模型）'),
        buildDirectorTrigger(project, detail, scriptId))));
}

function sourceLabel(source) {
  return { agent: '导演 AI', import: '导入', manual: '手动' }[source] ?? source ?? '未知';
}

function buildManualDsl(project, detail, data, rows, scriptId) {
  const fps = 30;
  const width = 320;
  const height = 180;
  const groundY = Math.max(40, Math.min(176, Number(data.get('groundY')) || 139));
  const backdrop = /^#[0-9a-fA-F]{6}$/.test(String(data.get('backdrop'))) ? String(data.get('backdrop')) : '#151433';
  const actorAsset = String(data.get('actorAsset') ?? '').trim() || 'character/pilot_scout';
  const actorName = String(data.get('actorName') ?? '').trim() || '主角';
  let cursor = 0;
  const timeline = rows.map((row, index) => {
    const [durationText, ...rest] = row.split('|');
    const durationFrames = Math.max(15, Math.round((Number(durationText) || 5) * fps));
    const intent = rest.join('|').trim() || `镜头 ${index + 1}`;
    const start = cursor;
    const end = cursor + durationFrames;
    cursor = end;
    return {
      id: `shot-${String(index + 1).padStart(2, '0')}`,
      scene: 'scene-01', start, end,
      intent: `${intent} · ${(durationFrames / fps).toFixed(1)}s`,
      emotion: '平实',
      camera: [{ id: `cam-shot-${String(index + 1).padStart(2, '0')}`, start, duration: durationFrames, action: 'fixed', position: { x: width / 2, y: height / 2 } }],
      events: [],
    };
  });
  return {
    dsl: 'director-dsl', schemaVersion: '0.1', kind: 'document',
    project: {
      id: project.id, title: project.name, fps, width, height,
      script: { title: project.name, summary: String(data.get('logline') ?? detail.brief ?? ''), beats: rows.map(row => row.split('|').pop().trim()) },
    },
    scenes: [{
      id: 'scene-01', name: '默认场景', width, height, groundY,
      bounds: { left: 8, right: width - 8 }, backdrop,
      actors: [{ id: 'actor-01', name: actorName, assetId: actorAsset, assetVersion: '1', position: { x: 60, y: groundY }, facing: 'right', state: { action: 'idle' } }],
      props: [],
    }],
    timeline,
  };
}

/* 导演生成：直连导演服务任务 + 轮询 + 保存方案 */
function buildDirectorTrigger(project, detail, scriptId) {
  const status = element('div', { class: 'muted' }, '尚未发起。');
  let taskId = null;
  let cancelled = false;

  const node = form(submit('发起导演生成'), async data => {
    const brief = String(data.get('brief') ?? '').trim();
    if (!brief) throw new Error('请填写创作需求');
    const scriptBody = String(data.get('script') ?? '').trim();
    const started = await api('/api/director/tasks', {
      title: String(data.get('title') ?? '').trim() || project.name,
      brief, script: scriptBody || null, mode: 'api', reviewRequired: false,
      productionId: project.id, tags: ['workbench', project.id],
      idempotencyKey: `studio:${project.id}:${Math.abs(hashText(`${brief}|${scriptBody}`))}`,
    });
    if (started.available === false) throw new Error(started.error);
    taskId = started.task.id;
    status.textContent = `导演任务 ${shortId(taskId, 12)} 已提交，轮询中…`;
    pollDirector();
  },
    field('创作需求', area('brief', detail.brief ?? '', 3)),
    field('剧本台词（每行一句，可留空）', area('script', (detail.scripts ?? []).find(item => item.id === scriptId)?.body ?? '', 4)),
    field('方案标题', input('title', { value: project.name, maxlength: '200' })),
    status,
    button('取消导演任务', async () => {
      if (!taskId) return;
      cancelled = true;
      await api(`/api/director/tasks/${taskId}/cancel`, {}).catch(error => toast(`取消失败：${error.message}`));
      status.textContent = '取消请求已提交。';
    }));

  async function pollDirector() {
    if (!taskId || cancelled) return;
    try {
      const current = await api(`/api/director/tasks/${taskId}`);
      if (current.available === false) { status.textContent = `导演服务不可用：${current.error}`; return; }
      const task = current.task;
      status.textContent = `状态 ${task.state} · ${task.phase ?? ''} · 更新 ${fmtDate(task.updatedAt)}`;
      if (['awaiting_review', 'succeeded'].includes(task.state)) {
        await api(`/api/director/tasks/${taskId}/review`, { decision: 'approve', notes: '工作台确认方案', reviewer: 'workbench' }).catch(() => {});
        const saved = await api('/api/plans/from-director', {
          directorTaskId: taskId, projectId: project.id, scriptVersionId: scriptId ?? null,
        });
        navigate({ plan: saved.id, shot: null, job: null, task: null, at: null });
        toast(`导演方案已保存为创作版本 v${saved.versionNo}`);
        return;
      }
      if (['failed', 'cancelled', 'timed_out'].includes(task.state)) {
        status.textContent = `导演任务${{ failed: '失败', cancelled: '已取消', timed_out: '超时' }[task.state]}：${task.failure?.message ?? '未返回原因'}`;
        return;
      }
      setTimeout(() => { void pollDirector(); }, 2500);
    } catch (error) {
      if (error?.name === 'AbortError') return;
      status.textContent = `读取导演任务失败：${error.message}`;
    }
  }
  return node;
}

function buildSceneSection(planRecord, shots, selectedShot, fps) {
  const scenes = planRecord.dsl?.scenes ?? [];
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
  const sceneLine = scenes.length
    ? muted(`场景：${scenes.map(scene => `${scene.name ?? scene.id}（${scene.width}×${scene.height} · 角色 ${scene.actors?.length ?? 0} · 道具 ${scene.props?.length ?? 0}）`).join('；')}`)
    : muted('该方案没有场景定义。');
  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '场景与镜头'), pill(`${shots.length} 镜头`, 'neutral')),
    element('div', { class: 'wb-section-body' }, sceneLine, list));
}

/* ================= 中间工具栏 ================= */

function buildToolbar(project, planRecord, detail, stateVersion) {
  const approved = planRecord?.status === 'approved';
  const actions = group(
    planRecord && planRecord.status === 'draft' ? button('确认方案', async () => {
      try {
        await put(`/api/plans/${planRecord.id}`, { status: 'approved', reviewNotes: '工作台人工确认' });
        toast(`方案 v${planRecord.versionNo} 已确认，可提交制作`);
        location.reload();
      } catch (error) { toast(`确认失败：${error.message}`); }
    }, 'primary') : null,
    approved ? button('提交制作', async () => {
      try {
        const fresh = await api(`/api/plans/${planRecord.id}`);
        if (!fresh.dsl?.timeline?.length) throw new Error('当前版本没有可编译 DSL');
        const scriptBody = (detail.scripts ?? []).find(item => item.id === fresh.scriptVersionId)?.body ?? '';
        const job = await api('/api/jobs', {
          id: crypto.randomUUID(), mode: 'import', dsl: fresh.dsl,
          projectId: fresh.projectId, scriptVersionId: fresh.scriptVersionId, planVersionId: fresh.id,
          directorTaskId: fresh.directorTaskId, outputLayout: 'native',
          brief: fresh.plan?.logline ?? project.name, script: scriptBody,
          voice: '自然的普通话，语速适中。',
        });
        navigate({ job: job.id });
        toast(`制作任务 ${shortId(job.id, 8)} 已提交，正在后台运行`);
        location.reload();
      } catch (error) { toast(`提交失败：${error.message}`); }
    }, 'primary') : null,
    planRecord && !approved ? pill('方案未确认，提交制作会被门禁拒绝', 'warn') : null,
    button('刷新', () => location.reload(), 'ghost'));
  return element('div', { class: 'wb-toolbar' },
    element('span', { class: 'wb-title' }, planRecord ? `创作版本 v${planRecord.versionNo}` : detail.name),
    planRecord ? pill(planStatusLabel[planRecord.status] ?? planRecord.status, planRecord.status === 'approved' ? 'ok' : 'warn') : null,
    planRecord ? pill(`来源：${sourceLabel(planRecord.source)}`, 'neutral') : null,
    stateVersion?.version?.isLatest ? pill('最新版本', 'info') : null,
    stateVersion?.conflicts?.length ? pill(`校验问题 ${stateVersion.conflicts.length}`, 'danger') : null,
    element('span', { class: 'spacer' }),
    actions);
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
  if (!shot) {
    return statePanel('empty', '未选中镜头', '在左侧镜头列表或时间轴中点击任意镜头。');
  }
  const scene = (planRecord.dsl?.scenes ?? []).find(item => item.id === shot.scene);
  const bindings = [...(scene?.actors ?? []).map(actor => ({ ...actor, roleType: '角色' })),
    ...(scene?.props ?? []).map(prop => ({ ...prop, roleType: '道具' }))];
  const bindingNodes = bindings.length ? bindings.map(binding => {
    const asset = assetForRef(assets, binding.assetId);
    const usable = asset?.availability?.canUseInProduction;
    return element('div', { class: 'row' },
      pill(binding.roleType, 'neutral'),
      element('strong', { style: 'font-size:var(--fs-small)' }, binding.name ?? binding.id),
      muted(binding.assetId ?? '未绑定资产'),
      asset ? pill(usable ? '可进生产' : '受限', usable ? 'ok' : 'warn') : pill('资产缺失', 'danger'));
  }) : [muted('该场景没有角色或道具绑定。')];

  /* 资产替换：保存为新创作版本 */
  const categories = [...new Set(bindings.map(item => String(item.assetId ?? '').split('/')[0]).filter(Boolean))];
  const replaceOptions = assets.filter(item => categories.some(category => String(item.id ?? item.ref ?? '').startsWith(`${category}/`) || String(item.ref ?? '').startsWith(`${category}/`)));
  const replaceForm = bindings.length && replaceOptions.length
    ? form(submit('替换并保存为新版本'), async data => {
      const bindingId = String(data.get('binding') ?? '');
      const assetId = String(data.get('asset') ?? '');
      if (!bindingId || !assetId) throw new Error('请选择绑定对象与资产');
      const nextDsl = structuredClone(planRecord.dsl);
      const nextScene = (nextDsl.scenes ?? []).find(item => item.id === scene?.id);
      const target = [...(nextScene?.actors ?? []), ...(nextScene?.props ?? [])].find(item => item.id === bindingId);
      if (!target) throw new Error('绑定对象不存在');
      target.assetId = assetId;
      const saved = await api('/api/plans', {
        projectId: planRecord.projectId, scriptVersionId: planRecord.scriptVersionId ?? null,
        parentId: planRecord.id, dsl: nextDsl,
        plan: { logline: planRecord.plan?.logline ?? '', visualThesis: planRecord.plan?.visualThesis ?? '' },
        source: 'manual',
      });
      navigate({ plan: saved.id, shot: shot.id, job: null, at: null });
      toast(`已替换 ${bindingId} 的资产，保存为新版本 v${saved.versionNo}`);
    },
      element('div', { class: 'grid-2' },
        field('绑定对象', element('select', { name: 'binding' },
          ...bindings.map(item => element('option', { value: item.id }, `${item.roleType}：${item.name ?? item.id}`)))),
        field('替换为', element('select', { name: 'asset' },
          ...replaceOptions.map(item => element('option', { value: String(item.id ?? '').replace(/@\d+$/, '') },
            `${item.name}（${item.kindLabel ?? item.kind ?? ''}${item.availability?.canUseInProduction ? '' : ' · 受限'}）`))))),
      muted('替换只影响新建子版本；当前版本保留不变。'))
    : null;

  const reworkCard = planRecord.directorTaskId
    ? form(submit('提交镜头返工'), async data => {
      const feedback = String(data.get('feedback') ?? '').trim();
      if (feedback.length < 4) throw new Error('返工意见至少 4 个字');
      const started = await api(`/api/director/tasks/${planRecord.directorTaskId}/rework`, {
        shotId: shot.id, instruction: feedback,
        idempotencyKey: `rework:${planRecord.id}:${shot.id}:${Math.abs(hashText(feedback))}`,
        parentPlanId: planRecord.id, title: `返工 ${shot.id}`,
      });
      if (started.available === false) throw new Error(started.error);
      setRouteSilently({ task: started.task.id });
      toast(`返工子任务 ${shortId(started.task.id, 8)} 已创建`);
    }, field('返工意见（自然语言，可指定时长 / 景别 / 动作）', area('feedback', '', 3)),
      muted(`父任务 ${shortId(planRecord.directorTaskId, 10)}；返工会生成子任务与子版本，父版本保留。`))
    : null;

  return element('div', { class: 'stack' },
    kv([
      ['时长', `${shot.durationSeconds.toFixed(1)} 秒（${shot.start}–${shot.end} 帧）`],
      ['场景', shot.scene ?? '—'],
      ['景别 / 角度', `${shot.shotSize} · ${shot.angle}`],
      ['运动 / 焦段', `${shot.movement} · ${shot.lensMm === '—' ? '—' : `${shot.lensMm}mm`}`],
      ['意图', shot.intent || shot.description],
      ['转场', shot.transition],
    ]),
    element('div', {}, element('strong', { style: 'font-size:var(--fs-small)' }, '资产绑定'), element('div', { class: 'stack', style: 'margin-top:6px' }, ...bindingNodes)),
    replaceForm,
    element('details', { class: 'panel' },
      element('summary', {}, `事件（${shot.events.length}）与镜头级返工`),
      shot.events.length
        ? element('div', { class: 'stack' }, ...shot.events.map(event => element('div', { class: 'row' },
          pill(event.type, 'info'),
          muted(`${event.subject}${event.target ? ` → ${event.target}` : ''} · 帧 ${event.start}+${event.duration}`))))
        : muted('该镜头没有事件。'),
      reworkCard ?? muted('该方案没有关联导演任务，无法使用镜头级 AI 返工；可手动替换资产或新建版本。')));
}

function buildVersionInspector(planRecord, stateVersion, shots) {
  if (!planRecord) {
    return element('section', { class: 'wb-section' },
      element('div', { class: 'wb-section-head' }, element('span', {}, '版本状态')),
      element('div', { class: 'wb-section-body' }, muted('尚未选择创作版本。')));
  }
  const v = stateVersion?.version ?? {};
  const conflicts = stateVersion?.conflicts ?? [];
  const reviews = stateVersion?.reviews ?? {};
  return element('section', { class: 'wb-section' },
    element('div', { class: 'wb-section-head' }, element('span', {}, '版本状态'), pill(stateVersion ? '读模型' : '兼容数据', stateVersion ? 'ok' : 'warn')),
    element('div', { class: 'wb-section-body' },
      kv([
        ['状态', `${planStatusLabel[planRecord.status] ?? planRecord.status}${v.status && v.status !== planRecord.status ? `（业务：${v.status}）` : ''}`],
        ['镜头数', String(shots.length)],
        ['父版本', v.parent ? `v${v.parent.versionNo ?? ''}` : planRecord.parentId ? shortId(planRecord.parentId, 10) : '首个版本'],
        ['导演任务', planRecord.directorTaskId ? shortId(planRecord.directorTaskId, 14) : '无（手动/导入）'],
        ['预演', planRecord.preview?.frames ? `${planRecord.preview.frames} 帧` : '无'],
      ]),
      conflicts.length
        ? element('div', { class: 'stack' }, ...conflicts.map(item => element('div', { class: 'notice notice-error' }, `${item.message ?? item.code}（${item.severity ?? ''}）`)))
        : stateVersion ? muted('方案校验：无冲突。') : null,
      reviews?.tech ? element('div', { class: 'row' },
        pill(`技术评审 ${reviews.tech.status ?? '—'}`, reviews.tech.status === 'pass' ? 'ok' : 'warn')) : null,
      planRecord.reviewNotes ? element('details', { class: 'panel' }, element('summary', {}, '复核意见'), element('pre', {}, planRecord.reviewNotes)) : null));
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
    try {
      fresh = await api(`/api/jobs/${job.id}`, undefined, ctx.signal);
      state = await api(`/api/state/jobs/${job.id}`, undefined, ctx.signal).catch(() => null);
    } catch (error) {
      if (error?.name === 'AbortError') return true;
      body.replaceChildren(statePanel('error', '任务状态读取失败', error.message, [button('重试', () => { void refresh(); })]));
      return true;
    }
    body.replaceChildren(jobInspectorBody(fresh, state, planRecord, project, ctx));
    const active = ['queued', 'running'].includes(fresh.status);
    if (active) setTimeout(() => { void refresh(); }, 3000);
    return !active;
  }
  void refresh();
  ctx.signal.addEventListener('abort', () => { stopped = true; });
  return section;
}

function jobInspectorBody(job, state, planRecord, project, ctx) {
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
    element('details', { class: 'panel' },
      element('summary', {}, '中间结果与调试（默认折叠）'),
      element('div', { class: 'stack' },
        muted(`任务 ${job.id}`),
        element('div', { class: 'row' }, element('a', { href: `/api/jobs/${job.id}/files/final.mp4`, target: '_blank', rel: 'noopener' }, '成片文件'), element('a', { href: `/api/jobs/${job.id}/files/dsl.json`, target: '_blank', rel: 'noopener' }, 'DSL'), element('a', { href: `/api/jobs/${job.id}/files/render-manifest.json`, target: '_blank', rel: 'noopener' }, '渲染清单'), element('a', { href: `/api/jobs/${job.id}/files/quality-review.json`, target: '_blank', rel: 'noopener' }, '质检报告')),
        muted('全链路诊断见任务中心详情。'))));
}

/* ================= 时间轴 ================= */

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

function hashText(text) {
  let hash = 0x811c9dc5;
  for (const char of String(text)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
