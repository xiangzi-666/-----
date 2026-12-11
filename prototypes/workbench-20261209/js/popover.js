/* 轻量 popover：版本菜单等锚定浮层。 */
import { el, icon } from './util.js';
import { versionTree } from './components.js';
import { api } from './store.js';

let current = null;

export function closePopover() {
  current?.remove();
  current = null;
}

export function showVersionMenu(anchorRect) {
  closePopover();
  const tab = api.activeTab();
  const project = tab?.projectId ? api.project(tab.projectId) : null;
  const version = api.activeVersion();
  if (!project) return;
  const pop = el('div', { class: 'popover', role: 'dialog', 'aria-label': '创作版本' },
    el('div', { class: 'popover-head' }, `创作版本 · ${project.name}`),
    el('div', { class: 'popover-body' },
      versionTree(project, version?.id),
      el('div', { class: 'menu-sep' }),
      el('button', { class: 'menu-item', type: 'button', 'data-action': 'open-guide' }, icon('history', 12), '版本记录与对比规则'),
    ),
  );
  document.body.append(pop);
  const width = 280;
  const left = Math.min(window.innerWidth - width - 12, Math.max(12, (anchorRect?.right || 200) - width));
  const top = Math.min(window.innerHeight - 360, (anchorRect?.bottom || 60) + 6);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.style.width = `${width}px`;
  current = pop;
  setTimeout(() => {
    const away = event => {
      if (!pop.contains(event.target)) {
        closePopover();
        document.removeEventListener('pointerdown', away, true);
      }
    };
    document.addEventListener('pointerdown', away, true);
  }, 0);
}
