/* DOM 构建助手与通用组件、领域文案映射 */

export function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
}

export function button(text, onClick, style = 'secondary') {
  // 按钮里的异步动作失败必须变成可见提示，不能变成静默的 unhandled rejection。
  return element('button', {
    type: 'button', class: style,
    onclick: (event) => {
      try {
        const result = onClick?.(event);
        if (result && typeof result.then === 'function') {
          result.catch(error => toast(error?.message ?? String(error)));
        }
      } catch (error) {
        toast(error?.message ?? String(error));
      }
    },
  }, text);
}

export function pill(text, tone) {
  return element('span', { class: tone ? `pill pill-${tone}` : 'pill' }, text);
}

export function muted(...children) {
  const node = element('p', { class: 'muted' });
  appendChildren(node, children);
  return node;
}

export function group(...children) {
  return element('div', { class: 'actions' }, ...children);
}

export function card(...children) {
  return element('section', { class: 'card' }, ...children);
}

export function field(label, control) {
  return element('label', { class: 'field' }, label, control);
}

export function input(name, attrs = {}) {
  return element('input', { name, ...attrs });
}

export function area(name, value, rows = 4) {
  return element('textarea', { name, rows }, value);
}

export function selectEl(name, options, current) {
  return element('select', { name }, ...options.map(([value, label]) =>
    element('option', { value, selected: String(value) === String(current) }, label)));
}

export function kv(pairs) {
  return element('dl', { class: 'kv' }, ...pairs.flatMap(([label, value]) =>
    [element('dt', {}, label), element('dd', {}, value)]));
}

/**
 * 表单：提交时禁用按钮、捕获错误并就地显示。
 * handler 接收 FormData。
 */
export function form(submitControl, submitHandler, ...children) {
  const errorBox = element('div', { class: 'notice notice-error form-error', role: 'alert' });
  const node = element('form', {},
    ...children, errorBox,
    element('div', { class: 'actions' }, submitControl));
  node.addEventListener('submit', async event => {
    event.preventDefault();
    errorBox.classList.remove('show');
    const data = new FormData(node);
    submitControl.disabled = true;
    try {
      await submitHandler(data);
    } catch (error) {
      if (error?.name === 'AbortError') return;
      errorBox.textContent = error.message ?? String(error);
      errorBox.classList.add('show');
    } finally {
      submitControl.disabled = false;
    }
  });
  return node;
}

export function submit(text) {
  return element('button', { class: 'primary', type: 'submit' }, text);
}

/** 统一状态面板：loading / empty / error / partial / cancelled / info */
export function statePanel(kind, title, detail, actions = []) {
  return element('div', { class: `state-panel ${kind}` },
    element('div', { class: 'state-title' }, title),
    detail ? element('div', { class: 'muted' }, detail) : null,
    actions.length ? element('div', { class: 'actions' }, ...actions) : null);
}

/* ---------------- 文案映射 ---------------- */

export const steps = { direct: '导演', review: '独立复核', compile: '编译', render: '渲染', voice: '配音', compose: '合成', quality: '质检' };
export const STAGE_ORDER = ['direct', 'review', 'compile', 'render', 'voice', 'compose', 'quality'];
export const statusLabel = { queued: '已排队', running: '运行中', failed: '失败', succeeded: '完成', cancelled: '已取消', interrupted: '已中断', pending: '待运行', skipped: '已跳过' };
export const businessLabel = { queued: '排队中', running: '制作中', needs_review: '待审片', done: '已完成', approved: '已通过', failed: '失败', partial: '部分完成', cancelled: '已取消', rejected: '未通过' };
export const planStatusLabel = { draft: '草稿', submitted: '已提交', approved: '已确认', revised: '已修订' };
export const AGENT_LABELS = { director: '导演', reviewer: '复核', script_writer: '编剧', asset_generator: '资产生成', video_reviewer: '视频评审', optimizer: '优化', voice_tts: '配音' };

export function businessTone(status) {
  if (['done', 'approved'].includes(status)) return 'ok';
  if (['failed', 'rejected'].includes(status)) return 'danger';
  if (['queued', 'running'].includes(status)) return 'info';
  if (['needs_review', 'partial'].includes(status)) return 'warn';
  return 'neutral';
}

export function stageOf(job) {
  if (!job) return { key: null, text: '—' };
  if (['queued', 'running'].includes(job.status)) {
    const running = STAGE_ORDER.find(name => job.stages?.[name]?.status === 'running');
    return { key: running, text: running ? `正在${steps[running]}` : (job.status === 'queued' ? '排队中' : '准备中') };
  }
  if (['failed', 'interrupted'].includes(job.status)) {
    const failed = STAGE_ORDER.find(name => ['failed', 'interrupted'].includes(job.stages?.[name]?.status));
    return { key: failed, text: failed ? `${steps[failed]}阶段失败` : statusLabel[job.status] };
  }
  if (job.status === 'succeeded') return { key: 'compose', text: job.stages?.compose?.status === 'succeeded' ? '成片完成' : '已完成' };
  return { key: null, text: statusLabel[job.status] ?? job.status };
}

export function jobProgress(job) {
  if (!job?.stages) return 0;
  const done = STAGE_ORDER.filter(name => ['succeeded', 'skipped'].includes(job.stages[name]?.status)).length;
  return Math.round((done / STAGE_ORDER.length) * 100);
}

/* ---------------- 格式化 ---------------- */

export function shortId(value, size = 8) {
  return value ? String(value).slice(0, size) : '—';
}

export function fmtTime(seconds) {
  const value = Number(seconds) || 0;
  const m = Math.floor(value / 60);
  const s = Math.floor(value % 60);
  const cs = Math.floor((value % 1) * 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${cs}`;
}

export function fmtDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/* ---------------- 轻提示 ---------------- */

let toastTimer = null;
export function toast(message) {
  const node = document.querySelector('#toast');
  if (!node) return;
  node.textContent = message;
  clearTimeout(toastTimer);
  if (message) toastTimer = setTimeout(() => { node.textContent = ''; }, 4200);
}

/** 状态文案：技术状态 → 中文（时间轴/详情等复用） */
export function techStatusText(value) {
  return statusLabel[value] ?? value ?? '—';
}
