/* 业务动作：把界面点击翻译成原型状态变化。 */
import {
  api, getState, mutate, resetState, openTab, updateActiveTab, switchTab, closeTab,
  ensureHarbor, createHarborForFlow, saveScriptDraft, setPolicy, logActivity,
} from './store.js';
import { PALETTES, harborPlan } from './seed.js';
import {
  startDirector, startRework, startProduction, cancelTask, resumeTask,
  retryWorkshop, retryPartialVoice, resumeTopic, currentStage,
} from './engine.js';
import { layoutPlan, shotById, findShotAt } from './layout.js';
import { playback } from './playback.js';
import { notify } from './feedback.js';
import { showVersionMenu, closePopover } from './popover.js';
import { uid, estimateVoiceDuration, nowIso, fmtTime, clamp } from './util.js';
import { activeContext, selectedShot, displayPlanFor } from './viewmodel.js';

const GLOBAL_VIEWS = new Set(['library', 'assetlib', 'evolution', 'schedule', 'models', 'diagnostics']);

export function openModal(type, payload = {}) {
  mutate(s => { s.ui.modal = { type, payload, at: Date.now() }; });
}

export function closeModal() {
  mutate(s => { s.ui.modal = null; });
}

export function go(view, patch = {}) {
  closePopover();
  const current = api.activeTab();
  if (GLOBAL_VIEWS.has(view)) {
    updateActiveTab({ view, projectId: null, versionId: null, shotId: null });
    return;
  }
  const projectId = patch.projectId || current?.projectId;
  if (!projectId) {
    updateActiveTab({ view: 'library', projectId: null, versionId: null, shotId: null });
    return;
  }
  const project = api.project(projectId);
  if (!project) return;
  const versionId = patch.versionId
    || (current?.projectId === projectId && current?.versionId && api.version(current.versionId) ? current.versionId : null)
    || project.versionIds[project.versionIds.length - 1];
  const version = api.version(versionId);
  const plan = version?.planId ? api.versionLayout(version) : null;
  const shotId = patch.shotId !== undefined ? patch.shotId : (version?.planId && current?.shotId ? current.shotId : plan?.shots?.[0]?.id || null);
  if (current?.projectId !== projectId) {
    openTab({ view, projectId, versionId, shotId });
  } else {
    updateActiveTab({ view, versionId, shotId });
  }
}

export function openProject(projectId) {
  const project = api.project(projectId);
  if (!project) return;
  const versions = api.projectVersions(projectId);
  const version = versions.slice(-1)[0];
  if (!version) { go('script', { projectId }); return; }
  const view = defaultView(version);
  go(view, { projectId, versionId: version.id, shotId: view === 'creative' ? firstShotId(version) : null });
}

export function defaultView(version) {
  if (!version) return 'library';
  if (version.reviewId) {
    const review = api.review(version.reviewId);
    if (review && !['approved', 'rejected'].includes(review.status)) return 'review';
    if (review?.status === 'approved') return 'release';
    if (review?.status === 'rejected' || version.status === 'rework') return 'creative';
  }
  if (version.status === 'needs_review') return 'review';
  if (version.status === 'approved_release') return 'release';
  if (version.status === 'producing' || version.status === 'partial') return 'production';
  if (version.status === 'directing') return 'director';
  if (version.status === 'plan_review') return 'director';
  if (version.status === 'script') return 'script';
  if (version.planId) return 'creative';
  return 'script';
}

function firstShotId(version) {
  const plan = version?.planId ? api.versionLayout(version) : null;
  return plan?.shots?.[0]?.id || null;
}

export function switchVersion(versionId) {
  const version = api.version(versionId);
  if (!version) return;
  updateActiveTab({ versionId, shotId: firstShotId(version) });
  const plan = version.planId ? api.versionLayout(version) : null;
  playback.planId = plan?.id || null;
  playback.time = 0;
  playback.playing = false;
  mutate(s => { s.ui.compare = null; s.ui.compareSide = 'after'; });
}

export function openVersionMenu(anchorRect) {
  showVersionMenu(anchorRect);
}

export function openNewWork() {
  openModal('new-work');
}

export function createNewWork(payload) {
  const title = (payload.title || '').trim() || '未命名作品';
  const direction = (payload.direction || '').trim();
  const styleKey = payload.styleKey || 'harbor';
  const duration = Number(payload.duration) || 18;
  const scriptText = (payload.scriptText || '').trim();
  if (scriptText) {
    createCustomProject({ title, direction, styleKey, duration, scriptText });
    return;
  }
  const existing = api.project('prj-harbor');
  const existingVersion = api.version('ver-harbor-1');
  if (existing && existingVersion && (existingVersion.planId || existingVersion.status !== 'script')) {
    closeModal();
    notify('《雾港来信》已经有后续版本，已直接打开。新建作品会创建新的演示项目。', { tone: 'warn' });
    go('script', { projectId: 'prj-harbor', versionId: 'ver-harbor-1' });
    return;
  }
  ensureHarbor();
  mutate(s => {
    const project = s.projects['prj-harbor'];
    const script = s.scripts['scr-harbor-1'];
    const version = s.versions['ver-harbor-1'];
    if (!project || !script) return;
    project.name = title;
    project.logline = direction || project.logline;
    project.targetDuration = duration;
    project.styleKey = styleKey;
    project.style = styleKey === 'street' ? '原创二维像素 · 雨夜街道' : styleKey === 'workshop' ? '原创二维像素 · 室内暖光' : '原创二维像素 · 雾夜港口';
    project.sceneKey = styleKey;
    project.palette = PALETTES[styleKey] || PALETTES.harbor;
    project.notes = '从流程 A 建立；剧本为原型预置样例，可直接编辑。';
    script.title = title;
    script.source = '流程 A · 一句话创作方向';
    if (version) {
      version.status = 'script';
      version.summary = '新建 · 剧本草稿';
    }
    s.ui.guideProgress = { ...(s.ui.guideProgress || {}), A: true };
  });
  closeModal();
  createHarborForFlow();
  notify('剧本工作区已建立。可以先改剧本，或直接提交导演。', { tone: 'ok', actionLabel: '看剧本', onAction: () => go('script', { projectId: 'prj-harbor' }) });
}

function createCustomProject({ title, direction, styleKey, duration, scriptText }) {
  const id = `prj-custom-${Date.now().toString(36)}`;
  const versionId = `ver-${id}-1`;
  const scriptId = `scr-${id}-1`;
  const lines = scriptText.split(/\r?\n/).filter(Boolean).slice(0, 30).map((raw, index) => {
    const text = raw.trim();
    const match = text.match(/^([^：:]{1,10})[：:]\s*(.+)$/);
    const speaker = match ? match[1].trim() : '旁白';
    const body = match ? match[2].trim() : text;
    const kind = ['旁白', '画外音', '字幕'].includes(speaker) ? 'narration' : 'dialogue';
    return {
      id: `ln-${id}-${index + 1}`, kind, speaker, text: body, shotId: null, at: 0,
      eventId: null, subtitleRequired: kind !== 'narration', pauseDuration: null, pauseReason: null,
      tone: '', voiceDuration: estimateVoiceDuration(body, kind), note: '',
    };
  });
  mutate(s => {
    s.projects[id] = {
      id, name: title, short: title.slice(0, 4),
      logline: direction || '自定义剧本', genre: '故事短片', targetDuration: duration,
      aspect: '9:16', style: styleKey === 'street' ? '原创二维像素 · 雨夜街道' : styleKey === 'workshop' ? '原创二维像素 · 室内暖光' : '原创二维像素 · 雾夜港口',
      sceneKey: styleKey, palette: PALETTES[styleKey] || PALETTES.harbor, source: '流程 A · 已有剧本',
      createdAt: nowIso(), archived: false, versionIds: [versionId], taskIds: [], assetIds: [],
      subtitlePolicy: { mode: 'dialogue_only', rationale: '自定义剧本先按对白生成字幕，旁白可后续再定。' },
      notes: '原型边界：自定义剧本只建立剧本工作区，未预置分镜样例。',
    };
    s.scripts[scriptId] = {
      id: scriptId, projectId: id, versionNo: 1, title, status: 'draft', createdAt: nowIso(),
      source: '已有剧本', policy: { mode: 'dialogue_only', rationale: '自定义剧本先按对白生成字幕，旁白可后续再定。' }, lines,
    };
    s.versions[versionId] = {
      id: versionId, projectId: id, label: 'v1', number: 1, parentId: null, status: 'script',
      createdAt: nowIso(), scriptId, planId: null, taskId: null, reviewId: null,
      summary: '已有剧本 · 等待导演', rework: null,
    };
    s.ui.guideProgress = { ...(s.ui.guideProgress || {}), A: true };
  });
  closeModal();
  openTab({ view: 'script', projectId: id, versionId, shotId: null });
  notify('已建立自定义剧本工作区。原型未为该剧本预置分镜样例。', { tone: 'warn' });
}

export function collectScriptFromDom() {
  const ctx = activeContext();
  const script = ctx.script;
  if (!script) return null;
  const rows = [...document.querySelectorAll('.line-row[data-line-id]')];
  const byId = new Map(script.lines.map(line => [line.id, line]));
  const lines = rows.map(row => {
    const id = row.dataset.lineId;
    const base = byId.get(id);
    if (!base) return null;
    const speaker = row.querySelector('.line-speaker input')?.value ?? base.speaker;
    const text = row.querySelector('.line-text textarea')?.value ?? base.text;
    const kind = row.querySelector('.line-kind select')?.value ?? base.kind;
    const sub = row.querySelector('.line-sub .switch')?.classList.contains('on') ?? base.subtitleRequired;
    const shotId = row.querySelector('.line-anchor select')?.value || base.shotId || null;
    const eventId = row.querySelector('.line-event select')?.value || base.eventId || null;
    const pauseDuration = Number(row.querySelector('.line-pause input')?.value ?? base.pauseDuration ?? 0) || null;
    const pauseReason = row.querySelector('.line-pause-reason input')?.value ?? base.pauseReason ?? '';
    return { ...base, speaker, text, kind, subtitleRequired: sub, shotId, eventId, pauseDuration, pauseReason };
  }).filter(Boolean);
  return { lines, script };
}

export function collectPolicyFromDom() {
  const mode = document.querySelector('#policy-mode')?.value || 'full';
  const rationale = document.querySelector('#policy-rationale')?.value || '';
  return { mode, rationale };
}

export function saveScript() {
  const collected = collectScriptFromDom();
  if (!collected) return;
  saveScriptDraft(collected.script.id, collected.lines, collectPolicyFromDom());
  notify('剧本已保存到当前版本。', { tone: 'ok' });
}

export function addScriptLine({ kind = 'dialogue', text = '', speaker = '', } = {}) {
  const ctx = activeContext();
  if (!ctx.script) return;
  const plan = ctx.plan;
  const firstShot = plan?.shots?.[0] || null;
  const firstEvent = plan?.events?.[0] || null;
  const line = {
    id: uid('ln'),
    kind,
    speaker: speaker || (kind === 'designed_pause' ? '' : '角色'),
    text: kind === 'designed_pause' ? '' : text,
    subtitleRequired: kind === 'dialogue' || kind === 'narration',
    shotId: firstShot?.id || null,
    at: firstShot ? Number((firstShot.start + 0.2).toFixed(2)) : null,
    duration: kind === 'designed_pause' ? 0.8 : estimateVoiceDuration(text || ' ', kind),
    pauseDuration: kind === 'designed_pause' ? 0.8 : null,
    pauseReason: kind === 'designed_pause' ? '让画面呼吸' : '',
    eventId: kind === 'action_sync' ? firstEvent?.id || null : null,
    note: '',
  };
  mutate(s => {
    const script = s.scripts[ctx.script.id];
    if (script) script.lines.push(line);
    const project = s.projects[ctx.project.id];
    if (project) {
      const version = s.versions[ctx.version.id];
      if (version) version.status = 'script';
    }
    logActivity(s, ctx.project.id, '编剧', `在剧本里新增一句${kind === 'designed_pause' ? '设计留白' : '台词'}`, line.id);
  });
  notify('已加入剧本。保存后提交导演。', { tone: 'ok' });
}

export function deleteScriptLine(lineId) {
  const ctx = activeContext();
  if (!ctx.script || !lineId) return;
  mutate(s => {
    const script = s.scripts[ctx.script.id];
    if (!script) return;
    script.lines = script.lines.filter(line => line.id !== lineId);
    const version = s.versions[ctx.version.id];
    if (version && script.lines.length) version.status = 'script';
  });
  notify('已从剧本移除这一句。', { tone: 'neutral' });
}

export function submitDirector(extra = {}) {
  const collected = extra.lines ? { lines: extra.lines, script: extra.script } : collectScriptFromDom();
  const policy = extra.policy || collectPolicyFromDom();
  const ctx = activeContext();
  if (!ctx.version || !ctx.script) return;
  if (!collected?.lines?.length) {
    notify('剧本还没有台词。至少写一句再提交导演。', { tone: 'warn' });
    return;
  }
  saveScriptDraft(ctx.script.id, collected.lines, policy);
  mutate(s => {
    const script = s.scripts[ctx.script.id];
    if (script) script.status = 'confirmed';
  });
  const version = api.version(ctx.version.id);
  const plan = version?.planId ? api.plan(version.planId) : null;
  if (plan) {
    if (plan.status === 'draft') {
      go('director', { projectId: ctx.project.id, versionId: version.id });
      return;
    }
    notify('这个版本已经有确认的方案。要重做导演，请先创建新的创作版本。', { tone: 'warn' });
    return;
  }
  if (ctx.project.id.startsWith('prj-custom-')) {
    notify('原型边界：自定义剧本未预置导演样例。请用《雾港来信》体验完整导演流程。', { tone: 'warn' });
    return;
  }
  const task = startDirector(ctx.project.id, ctx.version.id);
  if (!task) { notify('导演任务没有启动。', { tone: 'danger' }); return; }
  mutate(s => { s.ui.guideProgress = { ...(s.ui.guideProgress || {}), B: true }; });
  go('director', { projectId: ctx.project.id, versionId: ctx.version.id });
  notify('AI 导演已开始工作。预计 10 秒左右，可离开此页。', { tone: 'ok', actionLabel: '看任务', onAction: () => openTask(task.id) });
}

export function confirmPlan(versionId = null) {
  const ctx = activeContext();
  const version = versionId ? api.version(versionId) : ctx.version;
  if (!version?.planId) return;
  const plan = api.plan(version.planId);
  if (!plan) return;
  if (plan.status === 'approved') { notify('方案已经是确认状态。', { tone: 'warn' }); return; }
  mutate(s => {
    const v = s.versions[version.id];
    const p = s.plans[version.planId];
    if (p) p.status = 'approved';
    if (v) {
      v.status = 'approved';
      v.summary = v.parentId ? '返工已采纳 · 方案已确认' : '方案已确认 · 可预演';
      v.statusBeforeTask = undefined;
    }
    s.ui.compare = null;
    s.ui.compareSide = 'after';
    s.ui.guideProgress = { ...(s.ui.guideProgress || {}), B: true };
  });
  logActivity(version.projectId, `方案 ${version.label} 已确认`, 'done');
  notify('方案已确认。可以开始正式生产，或先在创作台继续看预演。', { tone: 'ok', actionLabel: '开始生产', onAction: () => openProductionStart(version.id) });
}

export function openProductionStart(versionId = null) {
  const ctx = activeContext();
  const version = versionId ? api.version(versionId) : ctx.version;
  if (!version?.planId) return;
  const plan = api.plan(version.planId);
  if (!plan || plan.status !== 'approved') {
    notify('方案还没有确认。先确认方案，再进入正式生产。', { tone: 'warn' });
    return;
  }
  if (version.reviewId || version.status === 'needs_review') {
    go('review', { projectId: version.projectId, versionId: version.id });
    return;
  }
  openModal('production-start', { versionId: version.id });
}

export function startProductionNow(versionId) {
  const version = api.version(versionId);
  if (!version) return;
  closeModal();
  const task = startProduction(version.projectId, version.id);
  if (!task) { notify('生产任务没有启动。', { tone: 'danger' }); return; }
  mutate(s => { s.ui.guideProgress = { ...(s.ui.guideProgress || {}), D: true }; });
  go('production', { projectId: version.projectId, versionId: version.id });
  notify('正式生产已开始。动画、配音、字幕与合成会依次执行，可离开此页。', { tone: 'ok' });
}

export function analyzeRework(plan, shot, text) {
  const from = Number(shot?.duration || 0);
  let to = from - 1.6;
  const target = String(text || '');
  const explicit = target.match(/(?:到|成|为|改成|压到|缩短到)\s*(\d+(?:\.\d+)?)\s*秒/);
  if (explicit) to = Number(explicit[1]);
  else if (/延长|放慢|太赶|太快/.test(target)) to = from + 1.2;
  to = clamp(Number(to.toFixed(2)), 1.4, from + 3);
  const delta = Number((to - from).toFixed(2));
  const earlier = /提前|另一个角色|看守|入画/.test(target);
  const later = plan.shots.filter(item => item.start >= shot.end);
  const lines = plan.lines.filter(line => line.start >= shot.start - 0.01);
  return {
    targetShot: shot.id, shotNo: shot.no, title: shot.title, from, to, delta,
    earlier, laterShots: later.map(item => item.title), affectedLines: lines.length,
    affected: [
      `镜头 ${String(shot.no).padStart(2, '0')}《${shot.title}》时长 ${from.toFixed(1)}s → ${to.toFixed(1)}s`,
      earlier ? '另一个角色提前入画（原型按提前约 1.8 秒处理）' : null,
      '动作同步台词随事件重新锚定',
      later.length ? `后续 ${later.length} 个镜头起点整体前移 ${Math.abs(delta).toFixed(1)}s，内容不变` : null,
    ].filter(Boolean),
    unchanged: plan.shots.filter(item => item.id !== shot.id && item.start < shot.end).map(item => `镜头 ${String(item.no).padStart(2, '0')}`),
    instruction: target,
    note: '只重编目标镜头与相关锚点；父版本、其他镜头内容与已确认方案保持不变。',
  };
}

export function submitRework(versionId = null, shotId = null, text = '') {
  const ctx = activeContext();
  const version = versionId ? api.version(versionId) : ctx.version;
  if (!version?.planId) { notify('当前版本还没有可返工的方案。', { tone: 'warn' }); return; }
  const plan = api.versionLayout(version);
  const shot = selectedShot(plan, shotId || ctx.tab?.shotId);
  if (!shot) { notify('请先选择一个镜头。', { tone: 'warn' }); return; }
  if (!String(text || '').trim()) { notify('用一句话说明你想怎么改，再提交镜头返工。', { tone: 'warn' }); return; }
  const scope = analyzeRework(plan, shot, text);
  const created = makeReworkChild(version, shot, scope);
  if (!created) return;
  mutate(s => {
    s.ui.compare = null;
    s.ui.compareSide = 'after';
    s.ui.guideProgress = { ...(s.ui.guideProgress || {}), C: true };
    s.ui.inspectorTab = 'shot';
  });
  go('creative', { projectId: version.projectId, versionId: created.child.id, shotId: shot.id });
  notify('镜头返工已提交。父版本保持不变，完成后可以逐镜对比。', { tone: 'ok', actionLabel: '看任务', onAction: () => openTask(created.task.id) });
}

function makeReworkChild(parentVersion, targetShot, scope, options = {}) {
  const s = getState();
  const parentPlan = s.plans[parentVersion.planId];
  if (!parentPlan) return null;
  const project = s.projects[parentVersion.projectId];
  const siblingCount = project.versionIds
    .map(id => s.versions[id])
    .filter(v => v?.parentId === parentVersion.id).length;
  const childId = `ver-${parentVersion.projectId}-${parentVersion.label.replace('.', '-')}-${siblingCount + 1}-${Date.now().toString(36).slice(-2)}`;
  const childPlanId = `plan-${parentVersion.projectId}-${Date.now().toString(36)}`;
  let childPlan;
  if (parentVersion.projectId === 'prj-harbor') {
    childPlan = harborPlan(s.scripts[parentVersion.scriptId], childId, { child: true, id: childPlanId });
  } else {
    childPlan = JSON.parse(JSON.stringify(parentPlan));
    childPlan.id = childPlanId;
    childPlan.versionId = childId;
    childPlan.parentPlanId = parentPlan.id;
    childPlan.status = 'draft';
    childPlan.title = `${parentPlan.title.replace(' · 初版', '')} · 镜头 ${String(targetShot.no).padStart(2, '0')} 返工`;
  }
  const childShot = childPlan.shots.find(item => item.id === targetShot.id);
  if (childShot) {
    childShot.duration = scope.to;
    childShot.notes = `按你的意见调整：${scope.instruction}`;
    if (scope.earlier && childShot.blocking?.guard) {
      childShot.blocking.guard.enterAt = Number((scope.to * 0.5).toFixed(2));
      childShot.blocking.guard.from = 252;
      childShot.blocking.guard.to = 212;
    }
    if (scope.earlier && childShot.blocking?.postman) {
      childShot.blocking.postman.from = 86;
    }
  }
  const lampEvent = childPlan.events.find(event => event.id === 'evt-lamp');
  if (lampEvent) lampEvent.at = Number((scope.to * 0.5).toFixed(2));
  const guardEvent = childPlan.events.find(event => event.id === 'evt-guard-in');
  if (guardEvent) guardEvent.at = Number((scope.to * 0.5).toFixed(2));
  childPlan.reworkScope = {
    ...scope,
    parentVersionId: parentVersion.id,
    parentLabel: parentVersion.label,
    childLabel: `${parentVersion.label}.${siblingCount + 1}`,
  };
  childPlan.preview = {
    status: 'ready', frames: Math.round(childPlan.shots.reduce((sum, item) => sum + item.duration, 0) * 30),
    fps: 30, at: nowIso(), note: '原型实时像素预演',
  };
  childPlan.directorTaskId = null;
  const childVersion = {
    id: childId, projectId: parentVersion.projectId, label: `${parentVersion.label}.${siblingCount + 1}`,
    number: parentVersion.number + 1, parentId: parentVersion.id,
    status: 'rework', createdAt: nowIso(), scriptId: parentVersion.scriptId, planId: childPlan.id,
    taskId: null, reviewId: null, summary: `镜头 ${String(targetShot.no).padStart(2, '0')} 返工中`, rework: childPlan.reworkScope,
  };
  let task = null;
  mutate(st => {
    st.versions[childId] = childVersion;
    st.plans[childPlan.id] = childPlan;
    const proj = st.projects[parentVersion.projectId];
    if (proj && !proj.versionIds.includes(childId)) proj.versionIds.push(childId);
    const pv = st.versions[parentVersion.id];
    if (pv) pv.summary = `父版本 · 镜头 ${String(targetShot.no).padStart(2, '0')} 返工中`;
  });
  task = startRework(parentVersion.projectId, childId, {
    parentTaskId: null, parentVersionId: parentVersion.id, parentLabel: parentVersion.label,
    targetShot: targetShot.id, shotNo: targetShot.no, title: targetShot.title,
    instruction: scope.instruction, scope,
  });
  if (task) {
    mutate(st => {
      const cv = st.versions[childId];
      if (cv) cv.taskId = task.id;
    });
  }
  return { child: childVersion, plan: childPlan, task };
}

export function acceptChild(versionId) {
  const version = api.version(versionId);
  if (!version) return;
  mutate(s => {
    const v = s.versions[versionId];
    if (v) { v.status = 'approved'; v.summary = '返工已采纳 · 方案已确认'; }
    if (v?.parentId && s.versions[v.parentId]) {
      s.versions[v.parentId].summary = `父版本 · ${v.label} 已采纳`;
    }
    if (v?.planId && s.plans[v.planId]) s.plans[v.planId].status = 'approved';
    s.ui.compare = null;
    s.ui.compareSide = 'after';
    s.ui.inspectorTab = 'notes';
  });
  notify('已保留返工版本。父版本仍然可回看。', { tone: 'ok' });
}

export function rejectChild(versionId) {
  const version = api.version(versionId);
  if (!version) return;
  mutate(s => {
    const v = s.versions[versionId];
    if (v) { v.status = 'returned'; v.summary = '已退回父版本'; }
    s.ui.compare = null;
  });
  if (version.parentId) go('creative', { projectId: version.projectId, versionId: version.parentId });
  notify('已退回父版本。返工记录保留在版本记录里。', { tone: 'warn' });
}

export function backToParent(versionId) {
  const version = api.version(versionId);
  if (!version?.parentId) return;
  mutate(s => { s.ui.compare = null; });
  go('creative', { projectId: version.projectId, versionId: version.parentId });
}

export function setCompareSide(side) {
  mutate(s => { s.ui.compareSide = side; });
}

export function focusRework() {
  mutate(s => { s.ui.inspectorTab = 'shot'; });
  setTimeout(() => {
    const input = document.querySelector('#rework-input');
    input?.focus();
    input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, 60);
}

export function addComment(text, severity = 'suggestion', category = 'artistic') {
  const ctx = activeContext();
  if (!ctx.review) { notify('还没有可审片的成片。', { tone: 'warn' }); return; }
  if (!String(text || '').trim()) { notify('先写一条具体意见。', { tone: 'warn' }); return; }
  const plan = ctx.version?.planId ? api.versionLayout(ctx.version) : null;
  const time = plan ? clamp(playback.time, 0, plan.total - 0.01) : 0;
  const shot = plan ? findShotAt(plan, time) : null;
  mutate(s => {
    const review = s.reviews[ctx.review.id];
    if (!review) return;
    review.comments.push({
      id: uid('cm'), time, shotId: shot?.id || null, shotNo: shot?.no || null,
      text: String(text).trim(), severity, category, status: 'open',
      author: '你', createdAt: nowIso(),
    });
  });
  notify(`意见已记录在 ${fmtTime(time, true)}。`, { tone: 'ok' });
}

export function seekComment(time) {
  playback.time = Number(time) || 0;
  const ctx = activeContext();
  if (ctx.version?.reviewId) {
    const review = api.review(ctx.version.reviewId);
    void review;
  }
}

export function approveReview() {
  const ctx = activeContext();
  const review = ctx.review;
  if (!review) { notify('还没有审片记录。', { tone: 'warn' }); return; }
  if (review.techStatus !== 'pass') { notify('技术质检未通过，不能给出人工通过。', { tone: 'danger' }); return; }
  const blockers = (review.comments || []).filter(comment => comment.severity === 'blocker' && comment.status !== 'resolved');
  if (blockers.length) {
    notify(`还有 ${blockers.length} 条阻断意见没有解决。先处理，再通过。`, { tone: 'warn' });
    return;
  }
  mutate(s => {
    const r = s.reviews[review.id];
    if (r) {
      r.status = 'approved'; r.humanStatus = 'approved'; r.decidedAt = nowIso(); r.decidedBy = '你（原型）';
    }
    const v = s.versions[ctx.version.id];
    if (v) { v.status = 'approved_release'; v.summary = '人工已通过 · 待发布确认'; }
    const t = s.tasks[review.taskId];
    if (t) t.status = 'approved';
    s.ui.guideProgress = { ...(s.ui.guideProgress || {}), D: true };
  });
  logActivity(ctx.project.id, `${ctx.version.label} 人工审片通过`, 'done');
  notify('人工已通过。现在可以进入发布确认；发布本身仍需你手动完成。', { tone: 'ok', actionLabel: '去发布确认', onAction: () => go('release', { projectId: ctx.project.id, versionId: ctx.version.id }) });
}

export function openReject() {
  const ctx = activeContext();
  if (!ctx.review) return;
  openModal('reject-review', { reviewId: ctx.review.id, versionId: ctx.version.id });
}

export function confirmReject(reason) {
  const ctx = activeContext();
  const review = ctx.review;
  if (!review) return;
  const text = String(reason || '').trim();
  if (!text) { notify('驳回需要写清楚原因。', { tone: 'warn' }); return; }
  const plan = api.versionLayout(ctx.version);
  if (!plan) return;
  const comment = (review.comments || []).slice().reverse().find(item => item.status !== 'resolved');
  const shot = plan.shots.find(item => item.id === comment?.shotId) || plan.shots[2] || plan.shots[0];
  const scope = analyzeRework(plan, shot, text);
  scope.instruction = `按审片意见返工：${text}`;
  const created = makeReworkChild(ctx.version, shot, scope);
  mutate(s => {
    const r = s.reviews[review.id];
    if (r) { r.status = 'rejected'; r.humanStatus = 'rejected'; r.decidedAt = nowIso(); r.decidedBy = '你（原型）'; }
    const v = s.versions[ctx.version.id];
    if (v) { v.status = 'rework'; v.summary = '已驳回 · 返工中'; }
    s.ui.compare = null;
    s.ui.modal = null;
    s.ui.guideProgress = { ...(s.ui.guideProgress || {}), D: true };
  });
  if (created) {
    go('creative', { projectId: ctx.project.id, versionId: created.child.id, shotId: shot.id });
    notify('已驳回，返工任务已创建。父版本与成片都保留。', { tone: 'warn', actionLabel: '看任务', onAction: () => openTask(created.task.id) });
  }
}

export function recordPublish(url, note) {
  const ctx = activeContext();
  if (!ctx.version || ctx.version.status !== 'approved_release') {
    notify('成片还没有人工通过，不能记录发布。', { tone: 'warn' });
    return;
  }
  mutate(s => {
    const project = s.projects[ctx.project.id];
    if (!project) return;
    project.publishRecord = { url: String(url || '').trim(), note: String(note || '').trim(), at: nowIso(), by: '你（原型）' };
  });
  notify('已记录发布结果（本地原型记录，不代表平台真实发布）。', { tone: 'ok' });
}

export function retryWorkshopTask(option = 'table') {
  if (option === 'asset') {
    notify('“补充资产”是设计预留：本轮原型不生成新资产，也不会写生产库。可以改为放在桌上重试。', { tone: 'warn' });
    return;
  }
  const task = retryWorkshop(option);
  if (!task) return;
  mutate(s => { s.ui.modal = { type: 'task-detail', payload: { taskId: task.id }, at: Date.now() }; });
  notify('已创建新的返工任务；原失败任务与父方案保留。', { tone: 'ok' });
}

export function cancelTaskAction(taskId) {
  cancelTask(taskId);
  notify('任务已取消。已完成的阶段和产物保留，可从断点继续。', { tone: 'warn' });
}

export function resumeTaskAction(taskId) {
  resumeTask(taskId);
  notify('任务已从断点继续。', { tone: 'ok' });
}

export function retryVoiceTask(taskId = 'tsk-workshop-partial') {
  const task = retryPartialVoice(taskId);
  if (!task) return;
  mutate(s => { s.ui.modal = { type: 'task-detail', payload: { taskId: task.id }, at: Date.now() }; });
  notify('只重跑配音：已渲染的 408 帧会复用，不重新渲染。', { tone: 'ok' });
}

export function resumeTopicTask(taskId = 'tsk-kite-cancelled') {
  const task = resumeTopic(taskId);
  if (!task) return;
  mutate(s => { s.ui.modal = { type: 'task-detail', payload: { taskId: task.id }, at: Date.now() }; });
  notify('选题草案从断点继续，已采集资料不会丢失。', { tone: 'ok' });
}

export function retryTask(taskId) {
  const task = api.task(taskId);
  if (!task) return;
  if (task.error) {
    if (task.projectId === 'prj-workshop') retryWorkshopTask('table');
    else notify('这个失败任务在原型中没有可用的重试路径。', { tone: 'warn' });
  } else if (task.status === 'cancelled') resumeTaskAction(taskId);
  else if (task.status === 'partial') retryVoiceTask(taskId);
  else notify('这个任务不需要重试。', { tone: 'warn' });
}

export function openTask(taskId) {
  mutate(s => { s.ui.modal = { type: 'task-detail', payload: { taskId }, at: Date.now() }; });
}

export function toggleTaskDrawer() {
  mutate(s => { s.ui.taskDrawer = !s.ui.taskDrawer; });
}

export function setInspectorTab(tab) {
  mutate(s => { s.ui.inspectorTab = tab; });
}

export function openGuide() {
  openModal('guide');
}

export function guideStart(flow) {
  const s = getState();
  const harbor = s.projects['prj-harbor'];
  const harborVersion = s.versions['ver-harbor-1'];
  mutate(st => { st.ui.guideProgress = { ...(st.ui.guideProgress || {}), [flow]: true }; });
  closeModal();
  if (flow === 'A') { openNewWork(); return; }
  if (flow === 'B') {
    if (!harbor) { notify('先完成流程 A：建立《雾港来信》的剧本。', { tone: 'warn' }); openNewWork(); return; }
    if (!harborVersion?.planId) go('script', { projectId: 'prj-harbor', versionId: 'ver-harbor-1' });
    else go('director', { projectId: 'prj-harbor', versionId: harborVersion.id });
    return;
  }
  if (flow === 'C') {
    if (!harborVersion?.planId) { notify('先完成流程 B：让 AI 导演产出方案。', { tone: 'warn' }); return; }
    const child = api.projectVersions('prj-harbor').find(version => version.parentId === 'ver-harbor-1');
    if (child && child.status === 'plan_review') {
      mutate(st => { st.ui.compare = { parentVersionId: 'ver-harbor-1', childVersionId: child.id }; st.ui.compareSide = 'after'; });
      go('creative', { projectId: 'prj-harbor', versionId: child.id, shotId: 'shot-h3' });
    } else {
      go('creative', { projectId: 'prj-harbor', versionId: 'ver-harbor-1', shotId: 'shot-h3' });
      mutate(st => { st.ui.inspectorTab = 'shot'; });
      setTimeout(focusRework, 100);
    }
    return;
  }
  if (flow === 'D') {
    if (!harborVersion?.planId) { notify('先完成流程 B。', { tone: 'warn' }); return; }
    if (harborVersion.reviewId || harborVersion.status === 'needs_review') {
      go('review', { projectId: 'prj-harbor', versionId: harborVersion.id }); return;
    }
    if (harborVersion.status === 'approved') { openProductionStart(harborVersion.id); return; }
    if (harborVersion.status === 'producing') { go('production', { projectId: 'prj-harbor', versionId: harborVersion.id }); return; }
    notify('方案还未确认。先在导演方案页确认。', { tone: 'warn' });
    go('director', { projectId: 'prj-harbor', versionId: harborVersion.id });
    return;
  }
  if (flow === 'E') {
    openTask('tsk-workshop-rework-failed');
    mutate(st => { st.ui.taskDrawer = true; });
  }
}

export function resetPrototype() {
  openModal('confirm-reset');
}

export function confirmReset() {
  resetState();
  closeModal();
  setTimeout(() => window.location.reload(), 50);
}

export function toggleSubtitles() {
  playback.showSubtitles = !playback.showSubtitles;
  const node = document.querySelector('.player-wrap');
  node?.classList.toggle('subs-off', !playback.showSubtitles);
  notify(playback.showSubtitles ? '字幕已打开' : '字幕已隐藏（只影响预览显示，不改变字幕策略）', { tone: 'ok' });
}

export function toggleSafe() {
  playback.safe = !playback.safe;
  document.querySelectorAll('.safe-overlay').forEach(node => node.classList.toggle('hidden', !playback.safe));
}

export function toggleLoop() {
  playback.loop = !playback.loop;
  document.querySelectorAll('[data-action="toggle-loop"]').forEach(node => node.classList.toggle('active', playback.loop));
  notify(playback.loop ? '循环播放已打开' : '循环播放已关闭', { tone: 'ok' });
}

export function playPause() {
  const ctx = activeContext();
  const plan = displayPlanFor(ctx, getState().ui);
  if (!plan) return;
  if (!playback.planId || playback.planId !== plan.id) {
    playback.planId = plan.id;
    playback.time = 0;
  }
  if (playback.time >= plan.total - 0.02) playback.time = 0;
  playback.playing = !playback.playing;
  updatePlayButtons();
}

export function updatePlayButtons() {
  document.querySelectorAll('[data-play-icon]').forEach(node => {
    node.innerHTML = '';
    const iconName = playback.playing ? 'pause' : 'play';
    // 直接替换 path，避免重新引入图标函数造成循环
    node.innerHTML = iconName === 'pause'
      ? '<svg class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5h3v9H5zM10 3.5h3v9h-3z" fill="currentColor"/></svg>'
      : '<svg class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5v9l8-4.5-8-4.5Z" fill="currentColor"/></svg>';
  });
}

export function stepFrames(frames = 1) {
  const plan = displayPlanFor(activeContext(), getState().ui);
  if (!plan) return;
  playback.playing = false;
  playback.time = clamp(playback.time + frames / (plan.fps || 30), 0, plan.total);
  updatePlayButtons();
}

export function stepSeconds(seconds = 1) {
  const plan = displayPlanFor(activeContext(), getState().ui);
  if (!plan) return;
  playback.playing = false;
  playback.time = clamp(playback.time + seconds, 0, plan.total);
  updatePlayButtons();
}

export function jumpShot(index = 0) {
  const plan = displayPlanFor(activeContext(), getState().ui);
  if (!plan) return;
  const shot = plan.shots[clamp(index, 0, plan.shots.length - 1)];
  playback.time = shot.start;
  playback.playing = false;
  updatePlayButtons();
  updateActiveTab({ shotId: shot.id });
}

export function selectShot(shotId, time = null, { open = false } = {}) {
  const ctx = activeContext();
  if (open && !['creative', 'review'].includes(ctx.tab?.view)) {
    go('creative', { projectId: ctx.project?.id, versionId: ctx.version?.id, shotId });
  } else {
    updateActiveTab({ shotId });
  }
  const plan = displayPlanFor(ctx, getState().ui) || api.projectLayout(ctx.project?.id);
  const shot = shotById(plan, shotId);
  if (shot) playback.time = time !== null ? Number(time) : shot.start;
  playback.playing = false;
  updatePlayButtons();
}

export function seekTo(time) {
  const plan = displayPlanFor(activeContext(), getState().ui);
  if (!plan) return;
  playback.time = clamp(Number(time), 0, plan.total);
  playback.playing = false;
  updatePlayButtons();
}

export function openAssetRequest() {
  notify('“AI 补充像素资产”是设计预留：本轮不调用图像模型、不写资产库。可以先记录缺口，或让导演换一种表演。', { tone: 'warn' });
}

export function openModelReserved() {
  go('models');
}

export function dispatch(action, data = {}, event = null) {
  switch (action) {
    case 'open-new-work': case 'new-work': openNewWork(); break;
    case 'create-work': {
      const payload = {
        title: document.querySelector('#nw-title')?.value,
        direction: document.querySelector('#nw-direction')?.value,
        duration: document.querySelector('#nw-duration')?.value,
        styleKey: document.querySelector('#nw-style')?.value,
        scriptText: document.querySelector('#nw-script')?.value,
      };
      createNewWork(payload);
      break;
    }
    case 'close-modal': closeModal(); break;
    case 'submit-director': submitDirector(); break;
    case 'save-script': saveScript(); break;
    case 'add-script-line': addScriptLine({ kind: data.kind || 'dialogue', text: data.text || '', speaker: data.speaker || '' }); break;
    case 'delete-script-line': deleteScriptLine(data.lineId); break;
    case 'confirm-plan': confirmPlan(data.versionId || null); break;
    case 'production-start': openProductionStart(data.versionId || null); break;
    case 'confirm-production': startProductionNow(data.versionId); break;
    case 'submit-rework': {
      const text = document.querySelector('#rework-input')?.value || '';
      submitRework(data.versionId || null, data.shotId || null, text);
      break;
    }
    case 'focus-rework': focusRework(); break;
    case 'accept-child': acceptChild(data.versionId); break;
    case 'reject-child': rejectChild(data.versionId); break;
    case 'back-parent': backToParent(data.versionId); break;
    case 'compare-side': setCompareSide(data.side); break;
    case 'add-comment': {
      const text = document.querySelector('#comment-text')?.value || '';
      const severity = document.querySelector('#comment-severity')?.value || 'suggestion';
      const category = document.querySelector('#comment-category')?.value || 'artistic';
      addComment(text, severity, category);
      break;
    }
    case 'approve-review': approveReview(); break;
    case 'reject-review': openReject(); break;
    case 'confirm-reject': {
      const reason = document.querySelector('#reject-reason')?.value || '';
      confirmReject(reason);
      break;
    }
    case 'retry-workshop': retryWorkshopTask(data.option || 'table'); break;
    case 'retry-voice': retryVoiceTask(data.taskId || 'tsk-workshop-partial'); break;
    case 'resume-topic': resumeTopicTask(data.taskId || 'tsk-kite-cancelled'); break;
    case 'cancel-task': cancelTaskAction(data.taskId); break;
    case 'resume-task': resumeTaskAction(data.taskId); break;
    case 'retry-task': retryTask(data.taskId); break;
    case 'open-task': openTask(data.taskId); break;
    case 'toggle-task-drawer': toggleTaskDrawer(); break;
    case 'record-publish': {
      const url = document.querySelector('#publish-url')?.value || '';
      const note = document.querySelector('#publish-note')?.value || '';
      recordPublish(url, note);
      break;
    }
    case 'open-guide': openGuide(); break;
    case 'open-shortcuts': openModal('shortcuts'); break;
    case 'open-command': openModal('command'); break;
    case 'guide-start': guideStart(data.flow); break;
    case 'reset-prototype': resetPrototype(); break;
    case 'confirm-reset': confirmReset(); break;
    case 'switch-version': switchVersion(data.versionId); break;
    case 'version-menu': openVersionMenu(event?.currentTarget?.getBoundingClientRect()); break;
    case 'select-shot': selectShot(data.shotId, data.time !== undefined ? Number(data.time) : null, { open: data.open === 'true' }); break;
    case 'seek-comment': seekComment(Number(data.time)); break;
    case 'nav-view': go(data.view); break;
    case 'open-project': openProject(data.projectId); break;
    case 'switch-tab': switchTab(data.tabId); break;
    case 'close-tab': closeTab(data.tabId); break;
    case 'set-inspector-tab': setInspectorTab(data.tab); break;
    case 'open-asset-request': openAssetRequest(); break;
    case 'play-pause': playPause(); break;
    case 'step-back': stepFrames(-1); break;
    case 'step-fwd': stepFrames(1); break;
    case 'step-second': stepSeconds(event?.shiftKey ? -1 : 1); break;
    case 'step-seconds': stepSeconds(Number(data.seconds) || 1); break;
    case 'toggle-subs': toggleSubtitles(); break;
    case 'toggle-safe': toggleSafe(); break;
    case 'toggle-loop': toggleLoop(); break;
    case 'jump-shot': jumpShot(Number(data.index)); break;
    case 'open-diagnostics': go('diagnostics'); break;
    case 'open-models': go('models'); break;
    default: break;
  }
}

export { nowIso, fmtTime, currentStage };
