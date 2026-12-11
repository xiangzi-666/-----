/* 通用 UI 组件。所有文案为用户语言，技术字段只放在高级详情。 */
import { el, icon, statusLabel, statusTone, kindLabel, policyLabel, fmtTime, fmtDuration, fmtRelative } from './util.js';
import { api } from './store.js';
import { taskProgress, currentStage } from './engine.js';
import { drawShotThumb, drawAssetThumb } from './scene.js';
import { timeframe } from './viewmodel.js';

export function btn(label, { variant = '', action = null, data = {}, iconName = null, disabled = false, title = '', size = '' } = {}) {
  const attrs = { class: `btn ${variant} ${size}`.trim(), type: 'button', title };
  if (action) attrs['data-action'] = action;
  for (const [key, value] of Object.entries(data || {})) {
    if (value !== undefined && value !== null) attrs[`data-${key}`] = value;
  }
  if (disabled) attrs.disabled = 'disabled';
  return el('button', attrs, iconName ? icon(iconName, 13) : null, label);
}

export function chip(label, tone = '', { dot = false, pulse = false, title = '' } = {}) {
  return el('span', { class: `chip ${tone} ${pulse ? 'pulse' : ''}`, title },
    dot ? el('i', { class: 'dot' }) : null, label);
}

export function statusChip(status, { label = null, dot = true } = {}) {
  const tone = statusTone(status);
  const pulse = ['running', 'directing', 'producing'].includes(status);
  return el('span', { class: `chip ${tone}` },
    dot ? el('i', { class: 'dot' }) : null,
    label || statusLabel(status),
  );
}

export function shotSizeLabel(size) { return size || '—'; }

export function wsHeader({ crumbs = [], title, sub = '', chips = [], actions = [] }) {
  return el('div', { class: 'ws-header' },
    el('div', { class: 'ws-crumbs' },
      crumbs.flatMap((item, index) => [
        index ? el('span', { class: 'slash' }, '/') : null,
        item.action
          ? el('button', { type: 'button', 'data-action': item.action, ...(item.data || {}) }, item.label)
          : el('span', {}, item.label),
      ]),
    ),
    el('div', { class: 'ws-title-row' },
      el('div', { class: 'ws-title' }, title),
      sub ? el('div', { class: 'ws-sub' }, sub) : null,
      ...chips,
      el('div', { class: 'ws-actions' }, ...actions),
    ),
  );
}

export function versionButton(version, project) {
  return el('button', { class: 'version-button', type: 'button', 'data-action': 'version-menu' },
    icon('history', 12),
    el('span', { class: 'v-label' }, version?.label || 'v—'),
    el('span', { class: 'v-status' }, statusLabel(version?.status || 'script')),
    icon('chevron', 11),
  );
}

export function versionTree(project, activeVersionId, { compact = false } = {}) {
  if (!project) return el('div', { class: 'muted small' }, '没有可用版本');
  const versions = api.projectVersions(project.id);
  return el('div', { class: 'version-tree' },
    ...versions.slice().reverse().map(version => el('button', {
      class: `version-node ${version.id === activeVersionId ? 'active' : ''} ${version.parentId ? 'child' : ''}`,
      type: 'button', 'data-action': 'switch-version', 'data-version-id': version.id,
    },
      el('div', { class: 'vn-main' },
        el('div', { class: 'vn-label' }, version.label, version.parentId ? ' · 子版本' : ''),
        el('div', { class: 'vn-sum' }, version.summary || '—'),
      ),
      el('div', { class: 'vn-status' }, statusLabel(version.status)),
    )),
  );
}

export function statePanel({ kind = 'empty', title, what, impact = '', actions = [], iconName = 'info' }) {
  return el('div', { class: `state-panel ${kind}` },
    el('div', { class: 'sp-icon' }, icon(iconName, 17)),
    el('h3', {}, title),
    el('div', { class: 'sp-what' }, what),
    impact ? el('div', { class: 'sp-impact' }, impact) : null,
    actions.length ? el('div', { class: 'sp-actions' }, ...actions) : null,
  );
}

export function sectionHead(title, extra = null) {
  return el('div', { class: 'section-head' }, el('h3', {}, title), el('span', { class: 'line' }), extra);
}

export function advancedBox(data, label = '高级详情（draft 字段）') {
  return el('details', { class: 'advanced-box' },
    el('summary', { class: 'advanced-toggle' }, label),
    el('pre', {}, JSON.stringify(data, null, 2)),
  );
}

export function assetThumb(asset) {
  const canvas = el('canvas', { width: 96, height: 96 });
  drawAssetThumb(canvas, asset);
  return canvas;
}

export function assetChip(asset, why = '') {
  return el('div', { class: 'asset-chip', title: why },
    assetThumb(asset),
    el('div', {},
      el('div', { class: 'ac-name' }, asset.name),
      why ? el('div', { class: 'ac-why' }, why) : el('div', { class: 'ac-why' }, `${asset.kind === 'character' ? '角色' : asset.kind === 'scene' ? '场景' : asset.kind === 'prop' ? '道具' : asset.kind === 'effect' ? '特效' : '表情'} · v${asset.version}`),
    ),
  );
}

export function shotThumb(plan, shot, time = null) {
  const canvas = el('canvas', { width: 132, height: 235 });
  drawShotThumb(canvas, plan, shot, time ?? (shot.start + shot.duration * 0.36));
  return canvas;
}

export function taskProgressBar(task) {
  const value = taskProgress(task);
  return el('div', { class: 'progress-bar' }, el('i', { style: { width: `${value}%` }, 'data-task-progress': task.id }));
}

export function taskDot(task) {
  const tone = statusTone(task.status);
  return el('span', { class: `dot-status ${tone}` });
}

export function taskRow(task, { compact = false } = {}) {
  const project = api.project(task.projectId);
  const stage = currentStage(task);
  const progress = taskProgress(task);
  const running = task.status === 'running';
  return el('button', { class: 'task-row', type: 'button', 'data-action': 'open-task', 'data-task-id': task.id },
    el('div', { class: 'tr-top' }, taskDot(task), el('span', { class: 'tr-project' }, project?.name || '未关联项目'), statusChip(task.status, { dot: false })),
    el('div', { class: 'tr-title' }, task.title),
    el('div', { class: 'tr-stage' }, running ? `${stage?.label || '准备中'} · ${progress}%` : (task.error?.title || task.partial?.title || task.cancelled?.title || task.summary || stage?.label || '')),
    running ? el('div', { class: 'tr-progress' }, el('i', { style: { width: `${progress}%` }, 'data-task-progress': task.id })) : null,
    el('div', { class: 'tr-foot' },
      el('span', { class: 'mono' }, fmtRelative(task.createdAt)),
      el('span', {}, task.error ? '需要处理' : task.status === 'needs_review' ? '等待你审片' : task.status === 'partial' ? '部分完成' : ''),
    ),
  );
}

export function taskStatusLine(task) {
  const stage = currentStage(task);
  if (!task) return '—';
  if (task.status === 'running') return `${stage?.label || '准备中'} · ${taskProgress(task)}%`;
  if (task.status === 'needs_review') return '待人工审片';
  if (task.status === 'partial') return '部分完成 · 成片未生成';
  if (task.status === 'failed') return task.error?.title || '失败';
  if (task.status === 'cancelled') return task.cancelled?.title || '已取消';
  if (task.status === 'done') return '已完成';
  return statusLabel(task.status);
}

export function taskListForProject(projectId) {
  return api.tasksForProject(projectId);
}

export function timeline(plan, { mode = 'preview', comments = [], activeShotId = null, showSubtitles = true } = {}) {
  const total = plan?.total || 1;
  const tracks = el('div', { class: 'tracks', 'data-timeline-total': total });
  const ruler = el('div', { class: 'ruler' });
  const step = total <= 20 ? 1 : 2;
  for (let t = 0; t <= Math.ceil(total); t += step) {
    ruler.append(el('div', { class: `tick ${t % 5 === 0 ? 'major' : ''}`, style: { left: `${(t / total) * 100}%` } }));
    if (t % (step * 2) === 0 || total <= 20) {
      ruler.append(el('div', { class: 'tick-label', style: { left: `${(t / total) * 100}%` } }, `${t}s`));
    }
  }
  tracks.append(ruler);

  const shotTrack = el('div', { class: 'track', 'data-track': 'shots' });
  for (const shot of plan.shots) {
    shotTrack.append(el('div', {
      class: `shot-block ${shot.id === activeShotId ? 'active' : ''}`,
      style: { left: `${(shot.start / total) * 100}%`, width: `${(shot.duration / total) * 100}%` },
      'data-action': 'select-shot', 'data-shot-id': shot.id, 'data-time': shot.start.toFixed(2),
      title: `${shot.title} · ${shot.duration.toFixed(1)}s`,
    }, el('span', { class: 'sb-no' }, String(shot.no).padStart(2, '0')), shot.title));
  }

  const lineTrack = el('div', { class: 'track', 'data-track': 'lines' });
  for (const line of plan.lines) {
    if (line.kind === 'designed_pause') {
      lineTrack.append(el('div', {
        class: 'line-marker designed_pause',
        style: { left: `${(line.start / total) * 100}%`, width: `${Math.max(0.002, line.end - line.start) / total * 100}%` },
        title: `设计留白 ${line.pauseDuration}s：${line.pauseReason}`,
      }));
    } else {
      lineTrack.append(el('div', {
        class: `line-marker ${line.kind}`,
        style: { left: `${(line.start / total) * 100}%`, width: `${Math.max(0.002, line.end - line.start) / total * 100}%` },
        title: `${kindLabel(line.kind)} · ${line.speaker}：${line.text}`,
      }));
    }
  }

  const eventTrack = el('div', { class: 'track', 'data-track': 'events' });
  for (const event of plan.events) {
    eventTrack.append(el('div', {
      class: `event-marker ${event.kind}`,
      style: { left: `${(event.start / total) * 100}%` },
      title: `${event.label} · ${fmtTime(event.start)}`,
    }));
  }

  const sfxTrack = el('div', { class: 'track', 'data-track': 'sfx' });
  for (const shot of plan.shots) {
    sfxTrack.append(el('div', {
      class: 'sfx-block',
      style: { left: `${(shot.start / total) * 100}%`, width: `${(shot.duration / total) * 100}%` },
      title: `${shot.title} · 环境音`,
    }));
  }

  const cueTrack = el('div', { class: 'track', 'data-track': 'subtitles' });
  const cues = timeframe(plan, showSubtitles ? 'auto' : 'off');
  for (const cue of cues) {
    cueTrack.append(el('div', {
      class: 'sub-cue',
      style: { left: `${(cue.start / total) * 100}%`, width: `${Math.max(0.004, cue.end - cue.start) / total * 100}%` },
      title: cue.text,
    }));
  }

  tracks.append(shotTrack, lineTrack, eventTrack, sfxTrack, cueTrack);
  if (mode === 'review') {
    for (const comment of comments) {
      tracks.append(el('div', {
        class: `comment-pin ${comment.severity}`,
        style: { left: `${(comment.time / total) * 100}%` },
        title: `${fmtTime(comment.time, true)} ${comment.text}`,
        'data-action': 'seek-comment', 'data-time': comment.time,
      }));
    }
  }
  tracks.append(el('div', { class: 'playhead js-playhead', style: { left: '0%' } }));

  return el('div', { class: 'timeline-body' },
    el('div', { class: 'track-labels' },
      ...['镜头', '台词', '事件', '音效', '字幕'].map(name => el('div', { class: 'track-label' }, name)),
    ),
    tracks,
  );
}

export function projectCover(project, { height = null } = {}) {
  const version = api.projectVersions(project.id).slice(-1)[0];
  const plan = version?.planId ? api.versionLayout(version) : null;
  const canvas = el('canvas', { width: 270, height: 480 });
  if (plan) {
    drawShotThumb(canvas, plan, plan.shots[0], plan.shots[0].start + plan.shots[0].duration * 0.4);
  } else {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#14171b'; ctx.fillRect(0, 0, 270, 480);
    if (project.id === 'prj-kite') {
      ctx.fillStyle = '#202633'; ctx.fillRect(0, 0, 270, 260);
      ctx.fillStyle = '#252b38'; ctx.fillRect(0, 260, 270, 40);
      ctx.fillStyle = '#11151b'; ctx.fillRect(0, 300, 270, 180);
      ctx.fillStyle = '#1b2029';
      ctx.fillRect(24, 250, 74, 60); ctx.fillRect(110, 238, 62, 72); ctx.fillRect(184, 254, 62, 56);
      ctx.fillStyle = '#d6a65c'; ctx.fillRect(58, 266, 7, 6); ctx.fillRect(140, 256, 6, 6);
      ctx.strokeStyle = '#727a84'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(168, 190); ctx.lineTo(138, 330); ctx.stroke();
      ctx.fillStyle = '#d9b26c';
      ctx.beginPath(); ctx.moveTo(168, 96); ctx.lineTo(198, 138); ctx.lineTo(168, 190); ctx.lineTo(138, 138); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#8e6b3d'; ctx.beginPath(); ctx.moveTo(168, 96); ctx.lineTo(168, 190); ctx.moveTo(138, 138); ctx.lineTo(198, 138); ctx.stroke();
    } else {
      ctx.fillStyle = '#24282e'; ctx.fillRect(0, 300, 270, 180);
      ctx.fillStyle = '#3a4048'; ctx.fillRect(80, 210, 110, 90);
      ctx.fillStyle = '#e2a94e'; ctx.fillRect(128, 250, 14, 6);
    }
  }
  return canvas;
}

export function relativeTime(iso) { return fmtRelative(iso); }

export function policyChip(mode) {
  return chip(policyLabel(mode), mode === 'off' ? '' : 'accent');
}
