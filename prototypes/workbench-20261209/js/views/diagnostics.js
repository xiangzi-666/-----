/* 系统运行诊断：队列、失败、服务可达性与证据入口；技术信息集中处。 */
import { el, icon, fmtRelative, statusLabel } from '../util.js';
import { api } from '../store.js';
import { taskProgress } from '../engine.js';
import { btn, chip, statusChip, sectionHead, taskRow } from '../components.js';

export function renderDiagnostics() {
  const tasks = api.allTasks();
  const running = tasks.filter(task => ['running', 'queued'].includes(task.status));
  const failed = tasks.filter(task => ['failed', 'partial'].includes(task.status));
  const cancelled = tasks.filter(task => task.status === 'cancelled');
  return el('div', { class: 'global-view diagnostics-view' },
    el('div', { class: 'global-head' },
      el('div', {},
        el('div', { class: 'global-eyebrow' }, '系统诊断 · 高级'),
        el('h1', {}, '运行诊断'),
        el('p', {}, '这里才放技术细节。创作用户可以不看；出问题时，它要能说清楚影响哪个项目、哪个版本、哪个镜头。'),
      ),
      el('div', { class: 'global-actions' },
        btn('打开任务托盘', { variant: 'secondary', action: 'toggle-task-drawer' }),
        btn('模型与角色', { variant: 'secondary', action: 'nav-view', data: { view: 'models' } }),
      ),
    ),
    el('div', { class: 'diagnostic-summary' },
      el('div', { class: 'diag-stat' }, el('div', { class: 'ds-value' }, String(running.length)), el('div', { class: 'ds-label' }, '进行中')),
      el('div', { class: 'diag-stat' }, el('div', { class: 'ds-value warn' }, String(failed.length)), el('div', { class: 'ds-label' }, '失败 / 部分')),
      el('div', { class: 'diag-stat' }, el('div', { class: 'ds-value' }, String(cancelled.length)), el('div', { class: 'ds-label' }, '已取消')),
      el('div', { class: 'diag-stat' }, el('div', { class: 'ds-value' }, String(tasks.length)), el('div', { class: 'ds-label' }, '任务总数')),
    ),
    el('div', { class: 'diag-grid' },
      el('div', { class: 'diag-main' },
        el('div', { class: 'section-block' },
          el('div', { class: 'spread' }, sectionHead('服务可达性'), chip('原型示意', 'muted')),
          el('div', { class: 'service-table' },
            serviceRow('studio', '8787 工作台', 'ready', '现有生产工作台；本轮只读走查'),
            serviceRow('asset-service', '素材服务', 'ready', '容器运行中'),
            serviceRow('video-service', '视频服务', 'ready', '容器运行中'),
            serviceRow('render-service', '渲染服务', 'blocked', '不可达（走查时）'),
            serviceRow('tts', '配音服务', 'ready', '容器运行中；B 项目配音失败为模拟用例'),
            serviceRow('portrait', '竖屏服务', 'ready', '容器运行中'),
          ),
          el('div', { class: 'hint' }, '原型自身不依赖以上服务；这是对现有 8787 环境的只读观察，不是本轮生产能力。'),
        ),
        el('div', { class: 'section-block' },
          el('div', { class: 'spread' }, sectionHead('任务'), chip(`${tasks.length} 条`, 'muted')),
          el('div', { class: 'task-embed-list' }, ...tasks.map(task => taskRow(task))),
        ),
      ),
      el('aside', { class: 'diag-side' },
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '四层定位')),
          el('div', { class: 'hint' }, '每条任务都可回溯到项目 / 版本 / 镜头。点任务行打开详情，不要在日志里猜。'),
          el('div', { class: 'side-line' }, icon('check', 11), '项目'),
          el('div', { class: 'side-line' }, icon('check', 11), '创作版本'),
          el('div', { class: 'side-line' }, icon('check', 11), '镜头'),
          el('div', { class: 'side-line' }, icon('check', 11), '执行任务'),
        ),
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '失败处理')),
          failed.length ? failed.map(task => el('div', { class: 'failure-row' },
            el('div', { class: 'fr-name' }, task.title),
            el('div', { class: 'hint' }, task.error?.title || task.partial?.title || '部分完成'),
            btn('打开任务', { variant: 'secondary', size: 'tiny', action: 'open-task', data: { taskId: task.id } }),
          )) : el('div', { class: 'hint' }, '没有失败任务。'),
        ),
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '证据与边界')),
          el('div', { class: 'hint' }, '现有工作台只读走查截图在 docs/architecture-recovery/evidence/2026-12-09-p1-5/screenshots。原型状态只存 localStorage，不写生产库。'),
        ),
      ),
    ),
  );
}

function serviceRow(key, name, status, note) {
  return el('div', { class: 'service-row' },
    el('span', { class: `service-dot ${status}` }),
    el('span', { class: 'sr-name' }, name),
    el('span', { class: 'mono small muted' }, key),
    chip(statusLabel(status), status === 'ready' ? 'ok' : status === 'blocked' ? 'danger' : 'warn'),
    el('span', { class: 'hint' }, note),
  );
}
