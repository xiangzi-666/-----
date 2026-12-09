/* 作品库：多项目、独立任务与最近活动。 */
import { el, icon, fmtRelative } from '../util.js';
import { api } from '../store.js';
import { taskProgress } from '../engine.js';
import { btn, chip, statusChip, statePanel, projectCover } from '../components.js';

export function renderLibrary() {
  const projects = Object.values(api.state.projects).filter(project => !project.archived);
  const tasks = api.allTasks();
  const running = tasks.filter(task => ['running', 'queued'].includes(task.status));
  const attention = tasks.filter(task => ['failed', 'partial', 'cancelled', 'needs_review'].includes(task.status));
  const needsReview = projects.filter(project => {
    const version = api.projectVersions(project.id).slice(-1)[0];
    return version?.status === 'needs_review';
  });
  return el('div', { class: 'global-view library-view' },
    el('div', { class: 'global-head' },
      el('div', {},
        el('div', { class: 'global-eyebrow' }, '逐帧 · AI 动画工作台'),
        el('h1', {}, '作品库'),
        el('p', {}, '同时推进多个作品。每个项目有自己的版本、镜头与后台任务；切换不会串联状态。'),
      ),
      el('div', { class: 'global-actions' },
        btn('验收导览', { variant: 'secondary', action: 'open-guide', iconName: 'info' }),
        btn('新建作品', { variant: 'primary', action: 'open-new-work', iconName: 'plus' }),
      ),
    ),
    el('div', { class: 'library-summary' },
      el('span', {}, `${projects.length} 个项目`),
      el('span', { class: 'dot-sep' }, '·'),
      el('span', {}, `${running.length} 个进行中`),
      el('span', { class: 'dot-sep' }, '·'),
      el('span', {}, `${attention.length} 个待处理`),
      el('span', { class: 'dot-sep' }, '·'),
      el('span', {}, `${needsReview.length} 个待审`),
      el('span', { class: 'grow' }),
      el('span', { class: 'mock-label' }, '原型 · 模拟数据'),
    ),
    el('div', { class: 'project-grid' },
      ...projects.map(project => projectCard(project)),
      el('button', { class: 'project-card new-project', type: 'button', 'data-action': 'open-new-work' },
        el('div', { class: 'new-cover' }, icon('plus', 24)),
        el('div', { class: 'nc-title' }, '新建作品'),
        el('div', { class: 'nc-sub' }, '一句话、一个方向，或一段已有剧本'),
      ),
    ),
    el('div', { class: 'library-foot' },
      el('div', { class: 'lf-copy' },
        el('div', { class: 'lf-title' }, '后台任务不跟随页面切换'),
        el('div', { class: 'hint' }, '每个项目独立排队、独立失败、独立重试。右上角任务托盘始终显示跨项目进度。'),
      ),
      el('div', { class: 'lf-tasks' }, ...running.slice(0, 3).map(task => el('div', { class: 'mini-task' },
        chip('', 'running', { dot: true }), el('span', {}, task.title), el('span', { class: 'mono muted' }, `${taskProgress(task)}%`),
      ))),
    ),
  );
}

function projectCard(project) {
  const versions = api.projectVersions(project.id);
  const version = versions.slice(-1)[0];
  const runningTask = api.tasksForProject(project.id).find(task => ['running', 'queued'].includes(task.status));
  const failedTask = api.tasksForProject(project.id).find(task => task.status === 'failed');
  const partialTask = api.tasksForProject(project.id).find(task => task.status === 'partial');
  const activity = (api.state.activity[project.id] || [])[0];
  return el('button', { class: 'project-card', type: 'button', 'data-action': 'open-project', 'data-project-id': project.id },
    el('div', { class: 'pc-cover' }, projectCover(project)),
    el('div', { class: 'pc-body' },
      el('div', { class: 'pc-top' },
        el('div', { class: 'pc-name' }, project.name),
        version ? statusChip(version.status) : chip('无版本', 'muted'),
      ),
      el('div', { class: 'pc-line' }, project.logline),
      el('div', { class: 'pc-meta' },
        chip(project.genre, 'muted'),
        chip(`${project.targetDuration}s`, 'muted'),
        chip(project.aspect, 'muted'),
        version ? chip(`版本 ${version.label}`, 'muted') : null,
      ),
      runningTask ? el('div', { class: 'pc-live' }, chip('', 'running', { dot: true, pulse: true }), el('span', {}, runningTask.title), el('span', { class: 'mono muted' }, `${taskProgress(runningTask)}%`)) : null,
      failedTask ? el('div', { class: 'pc-alert danger' }, icon('alert', 12), el('span', {}, `有任务失败：${failedTask.title}`)) : null,
      partialTask && !failedTask ? el('div', { class: 'pc-alert warn' }, icon('info', 12), el('span', {}, `部分完成：${partialTask.title}`)) : null,
      el('div', { class: 'pc-foot' },
        el('span', { class: 'hint' }, activity ? `${activity.actor} · ${fmtRelative(activity.at)}` : `创建于 ${fmtRelative(project.createdAt)}`),
        el('span', { class: 'pc-open' }, '打开工作区', icon('arrow', 12)),
      ),
    ),
  );
}
