/* 模拟任务引擎：按真实时间推进阶段，跨标签页共享状态。仅原型使用。 */
import { getState, mutate, api, addTask, logActivity, harborPlan, attachHarborPlan, uid } from './store.js';
import { estimateVoiceDuration } from './util.js';

const listeners = new Set();

export function onEngine(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(event) {
  for (const fn of listeners) {
    try { fn(event); } catch (error) { console.error(error); }
  }
}

function now() { return Date.now(); }

function makeStages(defs, startAt = now()) {
  let cursor = startAt;
  return defs.map(def => {
    const duration = Math.max(0, Number(def.durationMs) || 0);
    const item = {
      key: def.key, label: def.label, detail: def.detail || '', durationMs: duration,
      status: duration === 0 ? 'waiting' : 'waiting', startedAt: cursor, endedAt: cursor + duration,
    };
    cursor += duration;
    return item;
  });
}

export function stageDefsFor(kind, meta = {}) {
  if (kind === 'director') {
    return [
      { key: 'read', label: '读剧本与创作约束', detail: '确认台词、角色、留白与画幅', durationMs: 1200 },
      { key: 'reference', label: '检索导演知识', detail: '查找同题材的调度与节奏参考', durationMs: 900 },
      { key: 'assets', label: '查可用资产', detail: '核对角色动作、场景层与道具', durationMs: 1000 },
      { key: 'engine', label: '核对引擎能力', detail: '竖屏安全区、遮挡、接触点', durationMs: 800 },
      { key: 'board', label: '设计分镜', detail: '定景别、机位与镜头时长', durationMs: 1600 },
      { key: 'performance', label: '编排表演与事件', detail: '把台词绑到动作与事件锚点', durationMs: 1400 },
      { key: 'assembly', label: '装配镜头与时间轴', detail: '生成方案草稿', durationMs: 900 },
      { key: 'validate', label: '校验可执行性', detail: '锚点、安全区、接触点', durationMs: 800 },
      { key: 'preview', label: '编译并生成预演', detail: '渲染预演帧，写入导演说明', durationMs: 1700 },
    ];
  }
  if (kind === 'rework') {
    return [
      { key: 'lock', label: '锁定父版本', detail: `父版本 ${meta.parentLabel || 'v1'} · 目标镜头`, durationMs: 400 },
      { key: 'parse', label: '解析修改意见', detail: '拆成可执行的时长、入画、锚点变化', durationMs: 900 },
      { key: 'rebuild', label: '重编目标镜头', detail: '只改目标镜头，子版本继承父版本', durationMs: 1300 },
      { key: 'sync', label: '重锚台词与字幕', detail: '动作同步台词跟着事件走', durationMs: 1000 },
      { key: 'preview', label: '编译局部预演', detail: '重渲染目标镜头并拼接', durationMs: 1500 },
      { key: 'compare', label: '生成前后对比', detail: '父版本保持不变', durationMs: 600 },
    ];
  }
  if (kind === 'production') {
    return [
      { key: 'render', label: '动画渲染', detail: '逐帧渲染画面，写入帧序列', durationMs: 5200 },
      { key: 'voice', label: '配音', detail: '按台词逐句生成配音', durationMs: 4200 },
      { key: 'sound', label: '音效与字幕', detail: '环境音、音效点、字幕轨', durationMs: 2600 },
      { key: 'compose', label: '画面合成', detail: '画面 + 音轨 + 字幕编码', durationMs: 3600 },
      { key: 'tech', label: '技术质检', detail: '解码、帧率、音画同步、字幕匹配', durationMs: 3000 },
      { key: 'art', label: '艺术评审', detail: '视觉评审模型未配置，转人工', durationMs: 1200 },
      { key: 'human', label: '人工终审', detail: '等待你确认', durationMs: 0 },
    ];
  }
  if (kind === 'voice') {
    return [
      { key: 'load', label: '读取已完成的画面', detail: '复用 408 帧，不重新渲染', durationMs: 800 },
      { key: 'voice', label: '逐句配音', detail: '4 句台词，含 1 句旁白', durationMs: 2400 },
      { key: 'subtitle', label: '字幕对齐', detail: '按字幕策略生成 2 条必出字幕', durationMs: 1300 },
      { key: 'compose', label: '合成成片', detail: '使用已完成的画面轨', durationMs: 1600 },
      { key: 'tech', label: '技术质检', detail: '音画同步与字幕匹配', durationMs: 1200 },
    ];
  }
  if (kind === 'topic') {
    return [
      { key: 'load', label: '读取已保留资料', detail: '24 条候选资料与摘要', durationMs: 1000 },
      { key: 'draft', label: '续写选题草案', detail: '从“风筝线缠住屋檐”继续', durationMs: 2000 },
      { key: 'review', label: '整理待确认问题', detail: '给出可拍 / 不可拍的判断', durationMs: 1000 },
    ];
  }
  return [{ key: 'do', label: '执行', detail: '', durationMs: 2000 }];
}

export function startTask({ projectId, versionId, kind, title, meta = {}, stages = null }) {
  const s = getState();
  const project = s.projects[projectId];
  const version = s.versions[versionId];
  if (!project || !version) return null;
  const defs = stages || stageDefsFor(kind, meta);
  const startedAt = now();
  const task = {
    id: `tsk-${kind}-${uid('t')}`,
    projectId, versionId, kind, title, status: 'running', mock: true,
    createdAt: new Date(startedAt).toISOString(), startedAt: new Date(startedAt).toISOString(),
    stages: makeStages(defs, startedAt), currentIndex: 0,
    meta, parentTaskId: meta.parentTaskId || null, retryOf: meta.retryOf || null,
    statusBeforeTask: version.status, etaSeconds: Math.round(defs.reduce((sum, item) => sum + (item.durationMs || 0), 0) / 1000),
    artifacts: [], error: null, cancelled: null, partial: null,
  };
  task.stages[0].status = 'running';
  addTask(task);
  mutate(st => {
    const v = st.versions[versionId];
    if (!v) return;
    if (v.statusBeforeTask === undefined) v.statusBeforeTask = v.status;
    if (kind === 'director') v.status = 'directing';
    else if (kind === 'rework') v.status = 'rework';
    else if (kind === 'production' || kind === 'voice') v.status = 'producing';
    v.taskId = task.id;
  });
  logActivity(projectId, `${title} 已开始`, 'running');
  emit({ type: 'task-start', taskId: task.id, projectId });
  return task;
}

function advanceStage(task, index) {
  const stage = task.stages[index];
  if (!stage) return;
  stage.status = 'done';
  stage.endedAt = new Date().toISOString();
  task.currentIndex = index + 1;
  if (task.currentIndex < task.stages.length) {
    const next = task.stages[task.currentIndex];
    next.status = 'running';
    next.startedAt = new Date().toISOString();
  } else {
    task.finishedAt = new Date().toISOString();
    if (task.kind === 'production') {
      task.status = 'needs_review';
      task.stages[task.stages.length - 1].status = 'waiting';
      onProductionComplete(task);
    } else {
      task.status = 'done';
      task.endedAt = new Date().toISOString();
      onTaskComplete(task);
    }
  }
}

function onTaskComplete(task) {
  if (task.kind === 'director') completeDirector(task);
  else if (task.kind === 'rework') completeRework(task);
  else if (task.kind === 'voice') completeVoice(task);
  else if (task.kind === 'topic') completeTopic(task);
  else if (task.kind === 'production') onProductionComplete(task);
}

function completeDirector(task) {
  const s = getState();
  const version = s.versions[task.versionId];
  const project = s.projects[task.projectId];
  if (!version || !project) return;
  if (version.planId) return; // 幂等：另一个标签页可能先完成
  let plan = null;
  if (project.id === 'prj-harbor') {
    const script = s.scripts[version.scriptId];
    plan = harborPlan(script, version.id, { id: `plan-harbor-${Date.now().toString(36)}` });
    plan.directorTaskId = task.id;
    plan.preview = { status: 'ready', frames: plan.shots.reduce((sum, item) => sum + item.duration, 0) * 30, fps: 30, at: new Date().toISOString(), note: '原型实时像素预演' };
  } else if (project.id === 'prj-rainbell') {
    plan = clonePlanForVersion(s.plans['plan-rainbell-1'], version, task);
  } else if (project.id === 'prj-workshop') {
    plan = clonePlanForVersion(s.plans['plan-workshop-1'], version, task);
  }
  if (!plan) {
    mutate(st => {
      const t = st.tasks[task.id];
      if (t) {
        t.status = 'failed';
        t.error = {
          code: 'PROTOTYPE_SAMPLE_MISSING',
          title: '这个演示项目没有预置导演样例',
          what: '本原型只为《雾港来信》《雨夜门铃》《拾光者的房间》准备了完整的导演方案样例；《纸鸢》只用于空态与定时策划展示。',
          impact: '不会影响其他项目；这次任务没有写入方案。',
          detail: '原型边界：不调用真实导演 Agent。',
          actions: [{ id: 'go', label: '去《雾港来信》体验完整导演流程', primary: true }],
        };
      }
    });
    emit({ type: 'task-failed', taskId: task.id });
    return;
  }
  s.plans[plan.id] = plan;
  mutate(st => {
    st.plans[plan.id] = plan;
    const v = st.versions[task.versionId];
    if (!v) return;
    v.planId = plan.id;
    v.status = 'plan_review';
    v.summary = 'AI 导演已完成 · 方案待确认';
    v.taskId = task.id;
    const t = st.tasks[task.id];
    if (t) {
      t.artifacts = [
        { label: `${plan.shots.length} 个镜头 / ${plan.shots.reduce((sum, item) => sum + item.duration, 0).toFixed(1)} 秒`, kind: 'plan' },
        { label: '分镜缩略图', kind: 'image' },
        { label: '导演说明', kind: 'doc' },
      ];
    }
  });
  logActivity(task.projectId, '导演方案已生成，等待确认', 'done');
  emit({ type: 'task-complete', taskId: task.id, kind: task.kind });
}

function clonePlanForVersion(source, version, task) {
  if (!source) return null;
  const clone = JSON.parse(JSON.stringify(source));
  clone.id = `plan-${version.projectId}-${Date.now().toString(36)}`;
  clone.versionId = version.id;
  clone.versionNo = version.number;
  clone.status = 'draft';
  clone.title = `${source.title.replace(' · 初版', '')} · 重导`;
  clone.directorTaskId = task.id;
  clone.parentPlanId = source.id;
  return clone;
}

function completeRework(task) {
  if (task.meta?.workshopRetry) {
    completeWorkshopRetry(task);
    return;
  }
  const s = getState();
  const version = s.versions[task.versionId];
  if (!version) return;
  if (s.plans[version.planId]) {
    const plan = s.plans[version.planId];
    if (!plan.reworkScope) plan.reworkScope = task.meta.scope || null;
    mutate(st => {
      const v = st.versions[task.versionId];
      if (v) {
        v.status = 'plan_review';
        v.summary = '镜头返工完成 · 对比待确认';
      }
      if (version.parentId) {
        st.ui.compare = { parentVersionId: version.parentId, childVersionId: version.id, at: Date.now() };
        st.ui.compareSide = 'after';
      }
      const t = st.tasks[task.id];
      if (t) {
        t.artifacts = [
          { label: '子版本预演', kind: 'preview' },
          { label: '前后对比', kind: 'compare' },
          { label: '父版本（未修改）', kind: 'plan' },
        ];
      }
    });
    logActivity(task.projectId, `镜头返工完成：${task.meta.targetLabel || '目标镜头'}`, 'done');
    emit({ type: 'task-complete', taskId: task.id, kind: task.kind });
  }
}

function completeVoice(task) {
  const s = getState();
  const parentId = task.meta.parentTaskId;
  mutate(st => {
    const parent = st.tasks[parentId];
    if (parent) {
      parent.status = 'needs_review';
      parent.stages = parent.stages.map(stage => {
        if (stage.key === 'voice' && stage.status === 'failed') return { ...stage, status: 'done', detail: '配音已补齐（原型模拟）' };
        if (['sound', 'compose', 'tech'].includes(stage.key)) return { ...stage, status: 'done', detail: '随配音补齐' };
        return stage;
      });
      parent.artifacts = [
        { label: '动画帧 408 张', kind: 'frames' },
        { label: '成片 13.6s', kind: 'final' },
        { label: '配音 4 条', kind: 'audio' },
      ];
      parent.partial = null;
    }
    const v = st.versions[task.versionId];
    if (v) {
      v.status = 'needs_review';
      v.summary = '成片已补齐 · 待人工审片';
    }
    ensureReview(st, task.projectId, task.versionId, parentId);
  });
  logActivity(task.projectId, '配音补齐，成片已生成', 'done');
  emit({ type: 'task-complete', taskId: task.id, kind: task.kind, reviewReady: true });
}

function completeTopic(task) {
  mutate(st => {
    const v = st.versions[task.versionId];
    if (v) { v.status = 'script'; v.summary = '选题草案已续写 · 等待确认'; }
    const t = st.tasks[task.id];
    if (t) t.artifacts = [{ label: '选题草案 v2', kind: 'doc' }, { label: '候选资料 24 条', kind: 'data' }];
  });
  logActivity(task.projectId, '选题草案已续写完成', 'done');
  emit({ type: 'task-complete', taskId: task.id, kind: task.kind });
}

function onProductionComplete(task) {
  const s = getState();
  if (s.reviews[`rev-${task.id}`]) return;
  mutate(st => {
    const v = st.versions[task.versionId];
    if (v) {
      v.status = 'needs_review';
      v.summary = '成片已生成 · 待人工审片';
    }
    const t = st.tasks[task.id];
    if (t) {
      t.status = 'needs_review';
      t.artifacts = [
        { label: '成片 810×1440 / 30fps', kind: 'final' },
        { label: '音频与字幕轨', kind: 'audio' },
        { label: '技术质检报告', kind: 'report' },
      ];
      t.tech = buildTechReport(st, task);
      t.stages = t.stages.map(stage => {
        if (stage.key === 'art') return { ...stage, status: 'blocked', detail: '未配置视觉评审模型，这一阶段未执行' };
        if (stage.key === 'human') return { ...stage, status: 'waiting', detail: '等待你审片并签字' };
        return stage;
      });
      t.art = {
        status: 'blocked',
        label: '未执行',
        reason: '未配置视觉评审模型',
        note: '原型不模拟 AI 艺术评分；艺术质量需要人工判断。',
      };
    }
    ensureReview(st, task.projectId, task.versionId, task.id);
  });
  logActivity(task.projectId, '正式生产完成，等待人工审片', 'warn');
  emit({ type: 'task-complete', taskId: task.id, kind: task.kind, reviewReady: true });
}

export function buildTechReport(state, task) {
  const version = state.versions[task.versionId];
  const plan = state.plans[version?.planId];
  if (!plan) return null;
  const total = plan.shots.reduce((sum, shot) => sum + shot.duration, 0);
  const policy = state.projects[task.projectId]?.subtitlePolicy || { mode: 'full' };
  const frames = Math.round(total * 30);
  return {
    status: 'pass',
    checkedAt: new Date().toISOString(),
    metrics: [
      { label: '画面', value: '810×1440 · 30fps', ok: true },
      { label: '时长', value: `${total.toFixed(1)} 秒 · ${frames} 帧`, ok: true },
      { label: '音画同步', value: '最大偏移 0.22 秒（阈值 0.50 秒）', ok: true },
      { label: '字幕必出', value: policy.mode === 'off' ? '策略为关闭' : '2 / 2 条匹配', ok: true },
      { label: '字幕异常', value: '0 条错位 / 0 条重复 / 0 条对不上', ok: true },
    ],
    note: '技术质检只证明文件可解码、时序一致、必出字幕齐全，不证明艺术质量。',
  };
}

function ensureReview(state, projectId, versionId, taskId) {
  const version = state.versions[versionId];
  if (!version) return;
  const plan = state.plans[version.planId];
  if (!plan) return;
  const id = `rev-${versionId}`;
  if (state.reviews[id]) {
    version.reviewId = id;
    return;
  }
  state.reviews[id] = {
    id, projectId, versionId, taskId, status: 'pending', comments: [],
    createdAt: new Date().toISOString(),
    techStatus: 'pass', artStatus: 'blocked', humanStatus: 'pending',
    decidedAt: null, decidedBy: null,
  };
  version.reviewId = id;
}

export function tick() {
  const s = getState();
  const current = now();
  let changed = false;
  let completed = null;
  const running = Object.values(s.tasks).filter(task => task.status === 'running');
  for (const task of running) {
    let guard = 0;
    while (task.status === 'running' && guard < 20) {
      guard += 1;
      const stage = task.stages[task.currentIndex];
      if (!stage) { advanceStage(task, task.currentIndex - 1); changed = true; break; }
      if (current < new Date(stage.startedAt).getTime() + (stage.durationMs || 0)) break;
      advanceStage(task, task.currentIndex);
      changed = true;
      if (task.status !== 'running') { completed = task; break; }
    }
  }
  if (changed) {
    mutate(st => {
      for (const task of Object.values(st.tasks)) {
        const live = s.tasks[task.id];
        if (!live) continue;
        task.stages = live.stages;
        task.status = live.status;
        task.currentIndex = live.currentIndex;
        task.endedAt = live.endedAt;
        task.finishedAt = live.finishedAt;
      }
    });
  }
  if (completed) emit({ type: 'task-complete', taskId: completed.id, kind: completed.kind });
  return changed;
}

export function taskProgress(task) {
  if (!task) return 0;
  if (['done', 'needs_review', 'approved'].includes(task.status)) return 100;
  const total = task.stages.reduce((sum, stage) => sum + (stage.durationMs || 0), 0);
  if (!total) return 100;
  const started = new Date(task.startedAt).getTime();
  const elapsed = Math.max(0, now() - started);
  return Math.min(99, Math.round((elapsed / total) * 100));
}

export function currentStage(task) {
  if (!task) return null;
  return task.stages.find(stage => stage.status === 'running')
    || task.stages.find(stage => stage.status === 'failed')
    || task.stages.find(stage => stage.status === 'waiting')
    || task.stages[task.stages.length - 1];
}

export function cancelTask(taskId) {
  const s = getState();
  const task = s.tasks[taskId];
  if (!task || !['running', 'queued'].includes(task.status)) return;
  mutate(st => {
    const t = st.tasks[taskId];
    if (!t) return;
    t.status = 'cancelled';
    t.endedAt = new Date().toISOString();
    t.cancelled = {
      title: '你取消了这次任务',
      what: `停在“${currentStage(t)?.label || '执行'}”阶段；已经完成的阶段和产物都保留。`,
      impact: '不会继续占用后台；父版本和已生成内容不受影响。',
    };
    for (const stage of t.stages) {
      if (stage.status === 'running') stage.status = 'cancelled';
      if (stage.status === 'waiting') stage.status = 'waiting';
    }
    const v = st.versions[t.versionId];
    if (v) {
      if (t.kind === 'production' || t.kind === 'voice') v.status = t.statusBeforeTask || 'approved';
      else if (t.kind === 'rework') v.status = t.statusBeforeTask || 'approved';
      else v.status = t.statusBeforeTask || 'script';
      v.summary = '任务已取消 · 可恢复';
    }
  });
  logActivity(task.projectId, `${task.title} 已取消`, 'muted');
  emit({ type: 'task-cancelled', taskId });
}

export function resumeTask(taskId) {
  const s = getState();
  const task = s.tasks[taskId];
  if (!task) return;
  const remaining = task.stages.filter(stage => !['done'].includes(stage.status));
  if (!remaining.length) return;
  const start = now();
  let cursor = start;
  mutate(st => {
    const t = st.tasks[taskId];
    if (!t) return;
    t.status = 'running';
    t.cancelled = null;
    t.error = null;
    t.endedAt = null;
    const current = t.stages.findIndex(stage => stage.status !== 'done');
    t.currentIndex = current >= 0 ? current : 0;
    for (let i = 0; i < t.stages.length; i++) {
      const stage = t.stages[i];
      if (stage.status === 'done') continue;
      stage.status = i === t.currentIndex ? 'running' : 'waiting';
      stage.startedAt = new Date(cursor).toISOString();
      stage.endedAt = new Date(cursor + (stage.durationMs || 0)).toISOString();
      cursor += stage.durationMs || 0;
    }
    const v = st.versions[t.versionId];
    if (v) {
      if (t.statusBeforeTask === undefined) v.statusBeforeTask = v.status;
      if (t.kind === 'production' || t.kind === 'voice') v.status = 'producing';
      else if (t.kind === 'rework') v.status = 'rework';
      else v.status = 'directing';
      v.summary = '从断点继续';
    }
  });
  logActivity(task.projectId, `${task.title} 从断点继续`, 'running');
  emit({ type: 'task-resume', taskId });
}

/* ----------------------------- 具体业务动作 ----------------------------- */

export function startDirector(projectId, versionId, note = '') {
  return startTask({
    projectId, versionId, kind: 'director',
    title: 'AI 导演创作',
    meta: { note, fromScript: getState().versions[versionId]?.scriptId },
  });
}

export function startRework(projectId, versionId, meta) {
  return startTask({
    projectId, versionId, kind: 'rework',
    title: `镜头 ${meta.shotNo} 返工 · ${meta.title || ''}`,
    meta,
  });
}

export function createReworkVersion(projectId, versionId, scope) {
  const s = getState();
  const parent = s.versions[versionId];
  const parentPlan = s.plans[parent?.planId];
  if (!parent || !parentPlan) return null;
  const childId = `ver-${projectId}-${parent.number}.1-${Date.now().toString(36).slice(-3)}`;
  const plan = harborPlan(s.scripts[parent.scriptId], childId, { child: true, id: `plan-${projectId}-${Date.now().toString(36)}` });
  plan.versionId = childId;
  plan.versionNo = parent.number + 1;
  plan.parentPlanId = parentPlan.id;
  plan.reworkScope = scope;
  plan.preview = { status: 'ready', frames: Math.round(plan.shots.reduce((sum, item) => sum + item.duration, 0) * 30), fps: 30, at: new Date().toISOString(), note: '原型实时像素预演' };
  plan.lines = parentPlan.lines.map(item => {
    if (item.id === 'ln-h3' || item.id === 'ln-h5' || item.id === 'ln-h4') return { ...item };
    return { ...item };
  });
  const child = {
    id: childId, projectId, label: `${parent.label}.1`, number: parent.number + 1, parentId: parent.id,
    status: 'rework', createdAt: new Date().toISOString(), scriptId: parent.scriptId, planId: plan.id,
    taskId: null, reviewId: null, summary: '镜头返工子版本', rework: scope,
  };
  mutate(st => {
    st.versions[childId] = child;
    st.plans[plan.id] = plan;
    const project = st.projects[projectId];
    if (project) project.versionIds.push(childId);
    const pv = st.versions[versionId];
    if (pv) pv.summary = `父版本 · 镜头 ${scope.shotNo} 返工中`;
  });
  return { child, plan };
}

export function retryWorkshop(option = 'table') {
  const taskId = 'tsk-workshop-rework-failed';
  const s = getState();
  const failed = s.tasks[taskId];
  if (!failed) return null;
  const projectId = failed.projectId;
  const versionId = failed.versionId;
  const parent = s.versions[versionId];
  const parentPlan = s.plans[parent?.planId];
  const meta = {
    parentTaskId: taskId, retryOf: taskId, option, workshopRetry: true,
    targetShot: 'shot-w2', shotNo: 2, title: '修理怀表', parentLabel: 'v1',
    instruction: option === 'table'
      ? '把怀表放在桌面，机器人只抬头看，不接住。'
      : '让导演换一种表演：钟表匠把怀表推到桌边，机器人转头看。',
    scope: {
      shotNo: 2, title: '修理怀表', instruction: option === 'table'
        ? '把怀表放在桌面，机器人只抬头看，不接住。'
        : '让导演换一种表演：钟表匠把怀表推到桌边，机器人转头看。',
      affected: ['镜头 02 的收尾动作', '怀表最终位置：手中 → 桌面', '机器人只做 tilt_head，不做 receive'],
      unchanged: ['镜头 01', '镜头 03'],
    },
  };
  const task = startTask({ projectId, versionId, kind: 'rework', title: '镜头 02 返工 · 改为放在桌上', meta });
  return task;
}

export function completeWorkshopRetry(task) {
  const s = getState();
  const parent = s.versions[task.versionId];
  const parentPlan = s.plans[parent?.planId];
  if (!parent || !parentPlan) return;
  if (s.plans[`plan-workshop-child`]) return;
  const childId = 'ver-workshop-1-1';
  const plan = JSON.parse(JSON.stringify(parentPlan));
  plan.id = 'plan-workshop-child';
  plan.versionId = childId;
  plan.parentPlanId = parentPlan.id;
  plan.status = 'draft';
  plan.title = '拾光者的房间 · 第二镜返工';
  plan.reworkScope = task.meta.scope;
  plan.directorNotes = '按你的要求，镜头 02 不处理递物接触：怀表放在桌面，机器人只抬头。其余两个镜头不变。';
  const child = {
    id: childId, projectId: task.projectId, label: 'v1.1', number: 2, parentId: parent.id,
    status: 'plan_review', createdAt: new Date().toISOString(), scriptId: parent.scriptId, planId: plan.id,
    taskId: task.id, reviewId: null, summary: '镜头 02 返工 · 待确认', rework: task.meta.scope,
  };
  mutate(st => {
    st.plans[plan.id] = plan;
    st.versions[childId] = child;
    const project = st.projects[task.projectId];
    if (project && !project.versionIds.includes(childId)) project.versionIds.push(childId);
    const t = st.tasks[task.id];
    if (t) t.artifacts = [{ label: '子版本预演（2 镜变更）', kind: 'preview' }];
  });
  logActivity(task.projectId, '镜头 02 已改为放在桌上，返工完成', 'done');
}

export function retryPartialVoice(taskId = 'tsk-workshop-partial') {
  const s = getState();
  const parent = s.tasks[taskId];
  if (!parent) return null;
  return startTask({
    projectId: parent.projectId, versionId: parent.versionId, kind: 'voice',
    title: '仅重跑配音 · 复用已渲染画面',
    meta: { parentTaskId: taskId, reuseFrames: 408 },
  });
}

export function resumeTopic(taskId = 'tsk-kite-cancelled') {
  const s = getState();
  const task = s.tasks[taskId];
  if (!task) return null;
  return startTask({
    projectId: task.projectId, versionId: task.versionId, kind: 'topic',
    title: '继续选题草案 · 老屋檐下的风筝线',
    meta: { parentTaskId: taskId },
  });
}

export function startProduction(projectId, versionId) {
  return startTask({
    projectId, versionId, kind: 'production', title: '正式生产 · 成片制作',
    meta: { planId: getState().versions[versionId]?.planId },
  });
}
