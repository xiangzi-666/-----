/* 原型基础工具：DOM、格式化、图标。无外部依赖。 */

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function fmtTime(seconds, withFrames = false, fps = 30) {
  const s = Math.max(0, Number(seconds) || 0);
  const min = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const frame = Math.floor((s - Math.floor(s)) * fps);
  const base = `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return withFrames ? `${base}:${String(frame).padStart(2, '0')}` : `${base}.${String(Math.floor((s % 1) * 10))}`;
}

export function fmtDuration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s >= 60) {
    const m = Math.floor(s / 60);
    return `${m} 分 ${String(Math.floor(s % 60)).padStart(2, '0')} 秒`;
  }
  return `${s.toFixed(s < 10 ? 1 : 0)} 秒`;
}

export function fmtRelative(iso, now = Date.now()) {
  if (!iso) return '—';
  const diff = Math.max(0, now - new Date(iso).getTime());
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

export function fmtClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number(value) || 0));
}

export function uid(prefix = 'id') {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;
}

export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function truncate(text, max = 40) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function debounce(fn, wait = 250) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function icon(name, size = 14) {
  const paths = {
    play: '<path d="M5 3.5v9l8-4.5-8-4.5Z" fill="currentColor"/>',
    pause: '<path d="M5 3.5h3v9H5zM10 3.5h3v9h-3z" fill="currentColor"/>',
    stepBack: '<path d="M6 3.5v9M13 3.5 7.5 8 13 12.5Z" fill="currentColor"/>',
    stepFwd: '<path d="M12 3.5v9M5 3.5 10.5 8 5 12.5Z" fill="currentColor"/>',
    loop: '<path d="M4 7a4 4 0 0 1 4-4h5M13 1.5 15 3l-2 1.5M14 9a4 4 0 0 1-4 4H5M5 14.5 3 13l2-1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
    layers: '<path d="m8 2 6 3-6 3-6-3 6-3Zm-6 7 6 3 6-3M2 12l6 3 6-3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    subtitles: '<rect x="2.5" y="4" width="11" height="8" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4.5 7h7M4.5 9.5h4.5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>',
    safe: '<path d="M3 3h10v10H3zM5.3 5.3h5.4v5.4H5.3z" fill="none" stroke="currentColor" stroke-width="1.1"/>',
    expand: '<path d="M3 6V3h3M13 3v3h-3M3 10v3h3M13 13h-3v-3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
    task: '<path d="M4 2.5h8v11H4zM6 5.5h4M6 8h4M6 10.5h2.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
    plus: '<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
    close: '<path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
    chevron: '<path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    arrow: '<path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
    check: '<path d="m3 8 3.4 3.4L13 4.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    alert: '<path d="M8 2.5 14.5 13.5h-13L8 2.5Z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 6v3.5M8 11.5v.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
    info: '<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 7.2v3.6M8 5v.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
    lock: '<rect x="3.5" y="7" width="9" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="currentColor" stroke-width="1.2"/>',
    history: '<path d="M3 8a5 5 0 1 1 1.5 3.5M3 8V4.5M3 8h3.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M8 6v2.5l1.6 1" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>',
    spark: '<path d="M8 2.5 9.3 6.7 13.5 8l-4.2 1.3L8 13.5 6.7 9.3 2.5 8l4.2-1.3L8 2.5Z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>',
    folder: '<path d="M2.5 4h4l1.2 1.5h5.8v7h-11z" fill="none" stroke="currentColor" stroke-width="1.2"/>',
    clock: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 4.5V8l2.4 1.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
    sliders: '<path d="M3 4.5h10M3 8h10M3 11.5h10" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/><circle cx="6" cy="4.5" r="1.5" fill="currentColor"/><circle cx="10.5" cy="8" r="1.5" fill="currentColor"/><circle cx="5" cy="11.5" r="1.5" fill="currentColor"/>',
    trash: '<path d="M4 5h8M6 5V3.5h4V5M5.5 5l.5 8h4l.5-8" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
  };
  return el('svg', {
    class: 'icon', width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true',
    html: paths[name] || '',
  });
}

export function statusTone(status) {
  return ({
    running: 'running', directing: 'running', producing: 'running', queued: 'queued',
    plan_review: 'warn', needs_review: 'warn', waiting: 'warn', blocked: 'blocked',
    approved: 'ok', approved_release: 'ok', done: 'ok', pass: 'ok',
    failed: 'danger', rejected: 'danger', error: 'danger',
    partial: 'info', cancelled: 'muted', script: 'neutral', draft: 'neutral',
  })[status] || 'neutral';
}

export const STATUS_LABELS = {
  script: '剧本草稿', directing: '导演创作中', plan_review: '方案待确认', approved: '方案已确认',
  producing: '正式生产中', needs_review: '待人工审片', approved_release: '已通过 · 待发布',
  rework: '返工中', failed: '失败', cancelled: '已取消', partial: '部分完成',
  queued: '排队中', running: '进行中', waiting: '等待中', done: '已完成',
  returned: '已退回', rejected: '已驳回',
  blocked: '未执行', draft: '草稿',
};

export function statusLabel(status) {
  return STATUS_LABELS[status] || status || '—';
}

export function kindLabel(kind) {
  return { dialogue: '对白', narration: '旁白', action_sync: '动作同步', designed_pause: '设计留白' }[kind] || kind;
}

export function severityLabel(severity) {
  return { suggestion: '建议', must_fix: '必须修', blocker: '阻塞发布' }[severity] || severity || '—';
}

export function policyLabel(mode) {
  return { full: '全部语音', dialogue_only: '仅对白与动作台词', intent_only: '仅标记必出', off: '关闭字幕' }[mode] || mode;
}

export function policyDescription(mode) {
  return {
    full: '所有实际有语音的台词都要有字幕，包括旁白。',
    dialogue_only: '对话和随动作同步的台词要字幕；旁白可以按画面意图省略。',
    intent_only: '只有标了“必出字幕”的台词才生成字幕，其余按画面留白。',
    off: '不生成字幕；已有字幕只检查是否错位、重复或对不上台词。',
  }[mode] || '';
}

export function estimateVoiceDuration(text, kind = 'dialogue') {
  const count = String(text || '').replace(/[，。！？、；：“”‘’…,.!?;:'"()（）\s]/g, '').length;
  if (!count) return 1.2;
  const rate = kind === 'narration' ? 4.0 : 4.4;
  return Math.max(0.9, Number((count / rate + 0.35).toFixed(2)));
}

export function nowIso(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

export function downloadJson(name, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
