/* 轻量提示与确认。不依赖任何后端。 */
import { el, icon } from './util.js';

let root = null;
const queue = [];

export function setToastRoot(node) {
  root = node;
  flush();
}

export function notify(message, { tone = 'ok', actionLabel = null, onAction = null, timeout = 4200 } = {}) {
  const item = el('div', { class: `toast ${tone}`, role: 'status' },
    icon(tone === 'danger' ? 'alert' : tone === 'warn' ? 'info' : 'check', 13),
    el('span', { class: 'grow' }, message),
    actionLabel ? el('button', {
      class: 'toast-action', type: 'button', onclick: () => { onAction?.(); dismiss(item); },
    }, actionLabel) : null,
  );
  queue.push({ item, timeout });
  flush();
  return item;
}

function flush() {
  if (!root) return;
  while (queue.length) {
    const entry = queue.shift();
    root.append(entry.item);
    setTimeout(() => dismiss(entry.item), entry.timeout);
    while (root.children.length > 3) root.firstElementChild?.remove();
  }
}

export function dismiss(item) {
  if (!item || !item.parentNode) return;
  item.style.opacity = '0';
  item.style.transform = 'translateY(6px)';
  setTimeout(() => item.remove(), 160);
}
