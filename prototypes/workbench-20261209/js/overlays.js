/* 弹层：新建作品、验收导览、任务详情、生产确认、驳回、快捷键、命令面板。 */
import { el, icon, statusLabel, statusTone, fmtTime, fmtDuration, fmtRelative, kindLabel } from './util.js';
import { api, getState } from './store.js';
import { taskProgress, currentStage } from './engine.js';
import { btn, chip, statusChip, statePanel, versionTree, sectionHead } from './components.js';
import { activeContext } from './viewmodel.js';

export function overlayKey(modal) {
  if (!modal) return null;
  const base = modal.type;
  if (base === 'task-detail') {
    const task = api.task(modal.payload?.taskId);
    return `${base}:${modal.payload?.taskId}:${task?.status}:${currentStage(task)?.status}:${task?.currentIndex}`;
  }
  if (base === 'reject-review') return `${base}:${modal.payload?.reviewId}:${modal.payload?.versionId}`;
  return base;
}

export function buildOverlay(modal, ctx) {
  if (!modal) return null;
  const root = el('div', { class: `overlay ${modal.type === 'command' ? 'top' : modal.type === 'new-work' ? 'right' : ''}`, 'data-overlay': modal.type });
  root.addEventListener('pointerdown', event => {
    if (event.target === root && modal.type !== 'command') {
      // 点击遮罩关闭；新建作品保留输入，需要显式取消
      if (modal.type !== 'new-work') dispatchClose();
    }
  });
  let panel;
  if (modal.type === 'new-work') panel = newWorkSheet(modal);
  else if (modal.type === 'guide') panel = guideSheet(modal, ctx);
  else if (modal.type === 'task-detail') panel = taskDetailSheet(modal);
  else if (modal.type === 'production-start') panel = productionSheet(modal);
  else if (modal.type === 'reject-review') panel = rejectSheet(modal);
  else if (modal.type === 'confirm-reset') panel = resetSheet();
  else if (modal.type === 'shortcuts') panel = shortcutsSheet();
  else if (modal.type === 'command') panel = commandSheet();
  else panel = el('div', { class: 'sheet' }, el('div', { class: 'sheet-head' }, '未知面板'));
  root.append(panel);
  mountLocal(root, modal);
  return root;
}

function dispatchClose() {
  const event = new CustomEvent('prototype-close-modal');
  window.dispatchEvent(event);
}

function closeButton() {
  return el('button', { class: 'icon-button', type: 'button', 'data-action': 'close-modal', 'aria-label': '关闭' }, icon('close', 14));
}

/* ----------------------------- 新建作品 ----------------------------- */

function newWorkSheet() {
  const styleOptions = [
    { key: 'harbor', name: '雾夜港口', sub: '低饱和青灰 / 灯塔暖光 / 三层纵深', colors: ['#1d2a33', '#43606a', '#c9d6d6', '#e6c27a'] },
    { key: 'street', name: '雨夜街道', sub: '湿街反光 / 旧楼窗光 / 雨幕', colors: ['#151a24', '#2c3548', '#5d6f86', '#e0a75a'] },
    { key: 'workshop', name: '室内暖光', sub: '木色 / 桌灯 / 窗外冷光', colors: ['#241b18', '#5a4032', '#d9c8a4', '#efb45f'] },
  ];
  return el('div', { class: 'sheet side', role: 'dialog', 'aria-label': '新建作品' },
    el('div', { class: 'sheet-head' },
      el('div', { class: 'grow' },
        el('div', { class: 'sheet-title' }, '新建作品'),
        el('div', { class: 'sheet-sub' }, '先说清楚要拍什么。模型与内部参数不在这里。'),
      ),
      closeButton(),
    ),
    el('div', { class: 'sheet-body' },
      el('div', { class: 'new-work-grid' },
        el('div', { class: 'field full' },
          el('label', { for: 'nw-title' }, '作品名'),
          el('input', { class: 'input', id: 'nw-title', value: '雾港来信', autocomplete: 'off' }),
        ),
        el('div', { class: 'field full' },
          el('label', { for: 'nw-direction' }, '一句话创作方向'),
          el('textarea', { class: 'textarea', id: 'nw-direction', rows: 3 }, '雾港来信：一个邮差在雾里寻找一封没有地址的信。灯塔亮起时，收信人还在等。'),
          el('div', { class: 'idea-chips' },
            el('button', { class: 'idea-chip', type: 'button', 'data-idea': '雨夜门铃：一个修灯的人，在雨里等一扇门开。' }, '雨夜门铃'),
            el('button', { class: 'idea-chip', type: 'button', 'data-idea': '拾光者的房间：一个修表的人，把夜晚修到只剩最后一盏灯。' }, '拾光者'),
            el('button', { class: 'idea-chip', type: 'button', 'data-idea': '纸鸢：屋顶上的风，比巷子里早一步醒。' }, '纸鸢'),
          ),
          el('div', { class: 'hint' }, '也可以直接粘贴一段已有剧本；原型会建立一个可编辑剧本工作区。'),
        ),
        el('div', { class: 'field' },
          el('label', { for: 'nw-genre' }, '作品类型'),
          el('select', { class: 'select', id: 'nw-genre' },
            el('option', {}, '故事短片'),
            el('option', {}, '系列剧情'),
            el('option', {}, '科普寓言'),
          ),
        ),
        el('div', { class: 'field' },
          el('label', {}, '目标时长'),
          el('div', { class: 'duration-input' },
            el('input', { class: 'input', id: 'nw-duration', type: 'number', min: 8, max: 90, value: 18 }),
            el('span', { class: 'muted small' }, '秒'),
          ),
          el('div', { class: 'hint' }, '原型按 18 秒样例生成；可在剧本里继续调。'),
        ),
        el('div', { class: 'field full' },
          el('label', {}, '画幅'),
          el('div', { class: 'row' },
            el('span', { class: 'chip accent' }, '9:16 原生竖屏'),
            el('span', { class: 'chip muted' }, '16:9 横屏 · 后续预留'),
            el('span', { class: 'hint' }, '首批只做原生竖屏，避免裁切损失。'),
          ),
        ),
        el('div', { class: 'field full' },
          el('label', {}, '风格方向'),
          el('div', { class: 'row', style: { gap: '7px', alignItems: 'stretch' } },
            ...styleOptions.map((style, index) => el('label', { class: 'style-option grow', style: { flex: '1 1 0' } },
              el('input', { type: 'radio', name: 'nw-style-radio', value: style.key, checked: index === 0 ? 'checked' : null, style: { display: 'none' } }),
              el('div', { class: 'style-swatch' }, ...style.colors.map(color => el('i', { style: { background: color } }))),
              el('div', { class: 'style-copy' },
                el('div', { class: 'sc-name' }, style.name),
                el('div', { class: 'sc-sub' }, style.sub),
              ),
            )),
          ),
        ),
        el('div', { class: 'field full', style: { display: 'none' } },
          el('select', { class: 'select', id: 'nw-style' },
            el('option', { value: 'harbor' }, '雾夜港口'),
            el('option', { value: 'street' }, '雨夜街道'),
            el('option', { value: 'workshop' }, '室内暖光'),
          ),
        ),
        el('div', { class: 'field full' },
          el('details', {},
            el('summary', { class: 'advanced-toggle' }, '已有剧本？粘贴进来（可选）'),
            el('textarea', { class: 'textarea', id: 'nw-script', rows: 5, placeholder: '每行一句，可用“角色：台词”格式。' }),
            el('div', { class: 'hint' }, '原型边界：自定义剧本只建立剧本工作区，未预置分镜样例。'),
          ),
        ),
      ),
      el('div', { class: 'form-note', style: { marginTop: '12px' } }, '创建后进入剧本工作区：台词、说话方式、字幕策略都可编辑；不会调用真实模型，也不会写入生产库。'),
    ),
    el('div', { class: 'sheet-foot' },
      el('span', { class: 'foot-note' }, '原型 · 模拟数据'),
      btn('取消', { variant: 'secondary', action: 'close-modal' }),
      btn('建立剧本工作区', { variant: 'primary', action: 'create-work', iconName: 'arrow' }),
    ),
  );
}

/* ----------------------------- 验收导览 ----------------------------- */

function guideState() {
  const s = getState();
  const harbor = s.projects['prj-harbor'];
  const hv = s.versions['ver-harbor-1'];
  const child = harbor
    ? harbor.versionIds.map(id => s.versions[id]).find(v => v?.parentId === 'ver-harbor-1')
    : null;
  const review = hv?.reviewId ? s.reviews[hv.reviewId] : null;
  const workshop = s.projects['prj-workshop'];
  const retryDone = workshop ? workshop.taskIds.some(id => s.tasks[id]?.kind === 'rework' && s.tasks[id]?.meta?.workshopRetry && s.tasks[id]?.status === 'done') : false;
  return [
    { id: 'A', title: '新建作品', sub: harbor ? '《雾港来信》已建立剧本' : '从一句话建立剧本工作区', state: harbor ? 'done' : 'open', label: harbor ? '已完成' : '可开始' },
    { id: 'B', title: 'AI 导演创作', sub: hv?.planId ? '导演方案已生成' : harbor ? '提交剧本，查看导演阶段与分镜' : '需先完成 A', state: hv?.planId ? 'done' : harbor ? 'open' : 'locked', label: hv?.planId ? '已完成' : harbor ? '可开始' : '需先 A' },
    { id: 'C', title: '预演与镜头级返工', sub: child ? '已有子版本，可逐镜对比' : hv?.planId ? '选镜头，写一句修改意见' : '需先完成 B', state: child ? 'done' : hv?.planId ? 'open' : 'locked', label: child ? '已完成' : hv?.planId ? '可开始' : '需先 B' },
    { id: 'D', title: '正式生产与人工审片', sub: review?.status === 'approved' ? '人工已通过' : hv?.status === 'needs_review' ? '成片待审' : hv?.status === 'approved' ? '可开始正式生产' : '需先确认方案', state: review?.status === 'approved' ? 'done' : hv?.status === 'needs_review' ? 'open' : hv?.status === 'approved' ? 'open' : 'locked', label: review?.status === 'approved' ? '已完成' : hv?.status === 'needs_review' ? '待审片' : hv?.status === 'approved' ? '可开始' : '需先 B' },
    { id: 'E', title: '失败、取消、重试与恢复', sub: retryDone ? '已完成一次恢复' : '《拾光者的房间》有失败与部分完成的任务', state: retryDone ? 'done' : 'open', label: retryDone ? '已完成' : '可开始' },
  ];
}

function guideSheet(modal, ctx) {
  const rows = guideState();
  return el('div', { class: 'sheet wide', role: 'dialog', 'aria-label': '验收导览' },
    el('div', { class: 'sheet-head' },
      el('div', { class: 'grow' },
        el('div', { class: 'sheet-title' }, '验收导览'),
        el('div', { class: 'sheet-sub' }, '原型专用。按 A → E 操作，或在任意步骤查看当前状态。'),
      ),
      closeButton(),
    ),
    el('div', { class: 'sheet-body' },
      el('div', { class: 'reserved-banner' },
        icon('info', 14),
        el('div', {}, '导览只负责把上下文带到正确位置，不替代你的判断。AI 自检不等于用户签字；涉及产品决策的项会在设计文档中标记“待人工批准”。'),
      ),
      el('div', { class: 'guide-list' },
        ...rows.map(row => el('div', { class: `guide-row ${row.state}` },
          el('div', { class: 'gr-no' }, row.id),
          el('div', {},
            el('div', { class: 'gr-title' }, row.title),
            el('div', { class: 'gr-sub' }, row.sub),
          ),
          row.state === 'locked'
            ? el('button', { class: 'btn tiny secondary', disabled: 'disabled' }, row.label)
            : btn(row.id === 'E' ? '打开任务' : '开始', { variant: row.state === 'done' ? 'secondary' : 'primary', size: 'tiny', action: 'guide-start', data: { flow: row.id } }),
        )),
      ),
      el('div', { class: 'guide-foot' },
        el('span', { class: 'hint grow' }, '所有状态均为原型模拟；任务进度跨标签页共享，但不会写入生产库。'),
        btn('重置原型数据', { variant: 'secondary', size: 'small', action: 'reset-prototype', iconName: 'trash' }),
        el('span', { class: 'mono tiny dim' }, 'v1 · 2026-12-09'),
      ),
    ),
  );
}

/* ----------------------------- 任务详情 ----------------------------- */

function stageList(task) {
  return el('div', { class: 'stage-list' },
    ...task.stages.map((stage, index) => el('div', { class: `stage-row ${stage.status}` },
      el('div', { class: `stage-dot ${stage.status}` }, stage.status === 'done' ? '✓' : stage.status === 'failed' ? '!' : stage.status === 'running' ? '·' : ''),
      el('div', {},
        el('div', { class: 'stage-name' }, stage.label),
        el('div', { class: 'stage-detail' }, stage.detail || ''),
      ),
      el('div', { class: 'stage-status' }, statusLabel(stage.status)),
    )),
  );
}

function taskContext(task, modal) {
  const project = api.project(task.projectId);
  const version = api.version(task.versionId);
  const plan = version?.planId ? api.plan(version.planId) : null;
  const shot = task.meta?.targetShot && plan ? plan.shots.find(item => item.id === task.meta.targetShot) : null;
  return el('div', { class: 'task-detail-context' },
    chip(`项目 · ${project?.name || '未关联'}`, '', { title: 'projectId: ' + task.projectId }),
    chip(`版本 · ${version?.label || '—'}`, 'accent'),
    shot ? chip(`镜头 · ${String(shot.no).padStart(2, '0')} ${shot.title}`) : null,
    chip(`任务 · ${task.title.split(' · ')[0]}`, 'muted'),
  );
}

function taskDetailSheet(modal) {
  const task = api.task(modal.payload?.taskId);
  if (!task) return el('div', { class: 'sheet narrow' }, el('div', { class: 'sheet-head' }, '任务不存在'));
  const project = api.project(task.projectId);
  const version = api.version(task.versionId);
  const stage = currentStage(task);
  const progress = taskProgress(task);
  return el('div', { class: 'sheet wide', role: 'dialog', 'aria-label': '任务详情' },
    el('div', { class: 'sheet-head' },
      el('div', { class: 'grow' },
        el('div', { class: 'sheet-sub' }, `${project?.name || '未关联项目'} · 任务详情`),
        el('div', { class: 'task-detail-title' }, task.title),
        taskContext(task, modal),
      ),
      statusChip(task.status),
      closeButton(),
    ),
    el('div', { class: 'sheet-body' },
      task.status === 'running' ? el('div', { class: 'state-panel long' },
        el('div', { class: 'sp-icon' }, icon('clock', 17)),
        el('h3', {}, `正在${stage?.label || '执行'}`),
        el('div', { class: 'sp-what' }, `${stage?.detail || '任务正在后台推进。'} 当前 ${progress}%，预计还需 ${Math.max(1, Math.round((task.etaSeconds || 10) * (100 - progress) / 100))} 秒。`),
        el('div', { class: 'sp-impact' }, '可以离开此页，任务会在后台继续；其他项目的任务不受影响。'),
        el('div', { class: 'monitor-progress', style: { marginTop: '9px' } }, el('div', { class: 'progress-bar' }, el('i', { style: { width: `${progress}%` }, 'data-task-progress': task.id })), el('span', { class: 'progress-num' }, `${progress}%`)),
      ) : null,
      task.error ? statePanel({
        kind: 'error', title: task.error.title, what: task.error.what, impact: task.error.impact, iconName: 'alert',
        actions: (task.error.actions || []).map(action => btn(action.label, {
          variant: action.primary ? 'primary' : 'secondary', size: 'small',
          action: action.id === 'go' ? 'open-project' : 'retry-workshop',
          data: action.id === 'go' ? { 'project-id': 'prj-harbor' } : { option: action.id },
        })),
      }) : null,
      task.partial ? statePanel({
        kind: 'partial', title: task.partial.title, what: task.partial.what, impact: task.partial.impact, iconName: 'info',
        actions: (task.partial.actions || []).map(action => btn(action.label, {
          variant: action.primary ? 'primary' : 'secondary', size: 'small',
          action: action.id === 'voice' ? 'retry-voice' : action.id === 'preview' ? 'nav-view' : 'cancel-task',
          data: action.id === 'voice' ? { 'task-id': task.id } : action.id === 'preview' ? { view: 'creative' } : { 'task-id': task.id },
        })),
      }) : null,
      task.cancelled ? statePanel({
        kind: 'cancelled', title: task.cancelled.title, what: task.cancelled.what, impact: task.cancelled.impact, iconName: 'clock',
        actions: [
          btn('从断点继续', { variant: 'primary', size: 'small', action: 'resume-task', data: { 'task-id': task.id } }),
          btn('查看已保留内容', { variant: 'secondary', size: 'small', action: 'nav-view', data: { view: task.projectId === 'prj-kite' ? 'schedule' : 'creative' } }),
        ],
      }) : null,
      task.status === 'needs_review' ? el('div', { class: 'state-panel long' },
        el('div', { class: 'sp-icon' }, icon('check', 17)),
        el('h3', {}, '成片已生成，等待人工审片'),
        el('div', { class: 'sp-what' }, '技术质检已通过；艺术评审未执行（未配置视觉评审模型），不会自动判为通过。'),
        el('div', { class: 'sp-actions' }, btn('进入审片', { variant: 'primary', size: 'small', action: 'nav-view', data: { view: 'review' } })),
      ) : null,
      task.status === 'approved' ? el('div', { class: 'state-panel' },
        el('div', { class: 'sp-icon' }, icon('check', 17)),
        el('h3', {}, '人工已通过'),
        el('div', { class: 'sp-what' }, '成片已通过人工终审，可以进入发布确认。发布动作仍由你手动完成。'),
        el('div', { class: 'sp-actions' }, btn('去发布确认', { variant: 'primary', size: 'small', action: 'nav-view', data: { view: 'release' } })),
      ) : null,
      task.status === 'done' ? el('div', { class: 'state-panel' },
        el('div', { class: 'sp-icon' }, icon('check', 17)),
        el('h3', {}, '任务已完成'),
        el('div', { class: 'sp-what' }, task.kind === 'topic' ? '选题草案已续写，等待你确认。' : '产物已写入当前版本。'),
        el('div', { class: 'sp-actions' }, btn('查看产物', { variant: 'secondary', size: 'small', action: 'nav-view', data: { view: task.kind === 'topic' ? 'schedule' : 'creative' } })),
      ) : null,
      el('div', { style: { marginTop: '14px' } }, sectionHead('阶段')),
      stageList(task),
      (task.artifacts || []).length ? el('div', { style: { marginTop: '12px' } },
        sectionHead('产物'),
        el('div', { class: 'asset-chip-row' }, ...task.artifacts.map(item => chip(`${item.label}`, item.kind === 'final' ? 'ok' : 'muted'))),
      ) : null,
      task.error?.detail ? el('div', { class: 'advanced-box' }, el('pre', {}, task.error.detail)) : null,
      task.tech ? el('div', { style: { marginTop: '12px' } },
        sectionHead('技术质检'),
        el('div', { class: 'tech-metrics' }, ...task.tech.metrics.map(metric => el('div', { class: 'metric-row' }, el('span', {}, metric.label), el('span', { class: 'mv' }, metric.value)))),
        el('div', { class: 'hint' }, task.tech.note),
      ) : null,
      el('div', { class: 'hint', style: { marginTop: '12px' } }, `任务 ID：${task.id} · 原型模拟，不会写入生产库`),
    ),
    el('div', { class: 'sheet-foot' },
      el('span', { class: 'foot-note' }, `项目 / 版本 / 镜头 / 任务 四层上下文已绑定`),
      task.status === 'running' ? btn('取消任务', { variant: 'danger', action: 'cancel-task', data: { 'task-id': task.id } }) : null,
      task.status === 'failed' ? btn('重试（改为放在桌上）', { variant: 'primary', action: 'retry-workshop', data: { option: 'table' } }) : null,
      task.status === 'partial' ? btn('仅重跑配音', { variant: 'primary', action: 'retry-voice', data: { 'task-id': task.id } }) : null,
      task.status === 'cancelled' ? btn('从断点继续', { variant: 'primary', action: 'resume-task', data: { 'task-id': task.id } }) : null,
      btn('关闭', { variant: 'secondary', action: 'close-modal' }),
    ),
  );
}

/* ----------------------------- 正式生产确认 ----------------------------- */

function productionSheet(modal) {
  const versionId = modal.payload?.versionId;
  const version = api.version(versionId);
  const plan = version?.planId ? api.versionLayout(version) : null;
  if (!plan) return el('div', { class: 'sheet narrow' }, el('div', { class: 'sheet-head' }, '没有可生产的方案'));
  return el('div', { class: 'sheet narrow', role: 'dialog', 'aria-label': '正式生产' },
    el('div', { class: 'sheet-head' },
      el('div', { class: 'grow' },
        el('div', { class: 'sheet-title' }, '开始正式生产'),
        el('div', { class: 'sheet-sub' }, `${api.project(version.projectId)?.name} · ${version.label} · ${plan.shots.length} 个镜头 / ${plan.total.toFixed(1)} 秒`),
      ),
      closeButton(),
    ),
    el('div', { class: 'sheet-body' },
      el('div', { class: 'reserved-banner' },
        icon('info', 14),
        el('div', {}, '正式生产会依次执行动画、配音、音效与字幕、合成、技术质检；艺术评审未配置模型时转人工。原型为模拟任务，不调用真实渲染/配音服务。'),
      ),
      ...['动画渲染：逐帧画面', '配音：按台词与声音设计合成', '音效与字幕：环境音、事件音、字幕轨', '合成：画面 + 音轨 + 字幕', '技术质检：解码 / 帧率 / 音画同步 / 必出字幕'].map((text, index) =>
        el('div', { class: 'check-row' }, chip(String(index + 1), 'muted', { dot: false }), el('div', { class: 'ck-name' }, text), chip('将执行', 'muted')),
      ),
      el('div', { class: 'panel-block', style: { marginTop: '12px' } },
        el('div', { class: 'block-body' },
          el('div', { class: 'row' }, chip('预计约 20 秒（原型）', 'accent'), chip('可后台运行', 'muted'), chip('产物保留', 'muted')),
          el('div', { class: 'hint', style: { marginTop: '6px' } }, '生产中可取消；已完成的阶段会保留，恢复时从断点继续。'),
        ),
      ),
      el('div', { class: 'form-note', style: { marginTop: '12px' } }, '正式生产前不会要求你填写模型参数。模型角色绑定在“模型与角色”里统一配置，属于设计预留。'),
    ),
    el('div', { class: 'sheet-foot' },
      el('span', { class: 'foot-note' }, '原型 · 模拟数据'),
      btn('再想想', { variant: 'secondary', action: 'close-modal' }),
      btn('开始生产', { variant: 'primary', action: 'confirm-production', data: { versionId }, iconName: 'play' }),
    ),
  );
}

/* ----------------------------- 驳回审片 ----------------------------- */

function rejectSheet(modal) {
  return el('div', { class: 'sheet narrow', role: 'dialog', 'aria-label': '驳回成片' },
    el('div', { class: 'sheet-head' },
      el('div', { class: 'grow' },
        el('div', { class: 'sheet-title' }, '驳回并发起返工'),
        el('div', { class: 'sheet-sub' }, '会创建子版本与镜头返工任务；父版本和成片都保留。'),
      ),
      closeButton(),
    ),
    el('div', { class: 'sheet-body' },
      el('div', { class: 'field' },
        el('label', { for: 'reject-reason' }, '说清楚哪一点不能过'),
        el('textarea', { class: 'textarea', id: 'reject-reason', rows: 4, placeholder: '例如：第三个镜头里老人接信的动作太快，情绪没有落下来。' }),
        el('div', { class: 'hint' }, '这条原因会作为返工任务的目标镜头说明；可以在返工前再去创作台调整。'),
      ),
      el('div', { class: 'reserved-banner', style: { marginTop: '12px' } },
        icon('alert', 14),
        el('div', {}, '驳回不等于删除。成片仍可回看，审片意见会挂在时间点上。'),
      ),
    ),
    el('div', { class: 'sheet-foot' },
      el('span', { class: 'foot-note' }, '人工决定，不做 AI 代替'),
      btn('取消', { variant: 'secondary', action: 'close-modal' }),
      btn('确认驳回', { variant: 'danger-solid', action: 'confirm-reject' }),
    ),
  );
}

/* ----------------------------- 重置 / 快捷键 / 命令 ----------------------------- */

function resetSheet() {
  return el('div', { class: 'sheet narrow', role: 'dialog', 'aria-label': '重置原型' },
    el('div', { class: 'sheet-head' }, el('div', { class: 'grow' }, el('div', { class: 'sheet-title' }, '重置原型数据'), el('div', { class: 'sheet-sub' }, '仅清空本浏览器的原型 localStorage')), closeButton()),
    el('div', { class: 'sheet-body' },
      el('div', { class: 'state-panel error' },
        el('div', { class: 'sp-icon' }, icon('trash', 17)),
        el('h3', {}, '会回到初始演示状态'),
        el('div', { class: 'sp-what' }, '所有新建作品、任务进度、审片意见和返工子版本都会丢失。不会影响 8787 的真实工作台或生产数据库。'),
        el('div', { class: 'sp-impact' }, '只会清除 localStorage 键 zhuzhen-workbench-prototype-v1；刷新后重新载入种子数据。'),
      ),
    ),
    el('div', { class: 'sheet-foot' },
      el('span', { class: 'foot-note' }, '不可撤销'),
      btn('取消', { variant: 'secondary', action: 'close-modal' }),
      btn('重置并刷新', { variant: 'danger-solid', action: 'confirm-reset' }),
    ),
  );
}

function shortcutsSheet() {
  const rows = [
    ['播放 / 暂停', ['Space']],
    ['后退 / 前进 1 帧', ['←', '→']],
    ['后退 / 前进 1 秒', ['Shift', '←/→']],
    ['跳到第 1–9 镜', ['1', '…', '9']],
    ['显示 / 隐藏字幕', ['S']],
    ['安全区参考线', ['G']],
    ['聚焦返工输入', ['R']],
    ['命令面板', ['Ctrl', 'K']],
    ['关闭弹层', ['Esc']],
    ['提交当前输入', ['Ctrl', 'Enter']],
  ];
  return el('div', { class: 'sheet narrow', role: 'dialog', 'aria-label': '快捷键' },
    el('div', { class: 'sheet-head' }, el('div', { class: 'grow' }, el('div', { class: 'sheet-title' }, '键盘与快捷操作'), el('div', { class: 'sheet-sub' }, '桌面端优先；所有按钮都有可见焦点。')), closeButton()),
    el('div', { class: 'sheet-body' },
      el('div', { class: 'shortcut-grid' },
        ...rows.map(([name, keys]) => el('div', { class: 'shortcut-row' },
          el('span', {}, name),
          el('div', { class: 'keys' }, ...keys.map(key => el('span', { class: 'kbd' }, key))),
        )),
      ),
      el('div', { class: 'reserved-banner', style: { marginTop: '12px' } }, icon('info', 14), el('div', {}, '原型没有音轨，播放器是静音的；字幕、镜头与时间码会真实跟随。')),
    ),
  );
}

function commandSheet() {
  const commands = [
    { label: '新建作品', action: 'open-new-work', hint: 'N' },
    { label: '打开创作台', action: 'nav-view', view: 'creative', hint: '1' },
    { label: '打开剧本', action: 'nav-view', view: 'script', hint: '2' },
    { label: '打开导演方案', action: 'nav-view', view: 'director', hint: '3' },
    { label: '打开审片', action: 'nav-view', view: 'review', hint: '4' },
    { label: '打开任务抽屉', action: 'toggle-task-drawer', hint: 'T' },
    { label: '验收导览', action: 'open-guide', hint: 'G' },
    { label: '快捷键', action: 'open-shortcuts', hint: '?' },
  ];
  return el('div', { class: 'cmd-box', role: 'dialog', 'aria-label': '命令面板' },
    el('input', { class: 'cmd-input', id: 'cmd-input', placeholder: '搜索页面、动作或快捷键…', autocomplete: 'off' }),
    el('div', { class: 'cmd-list' },
      ...commands.map((command, index) => el('button', {
        class: `cmd-item ${index === 0 ? 'active' : ''}`, type: 'button',
        'data-action': command.action, ...(command.view ? { 'data-view': command.view } : {}),
      }, icon(index === 0 ? 'plus' : 'arrow', 13), command.label, el('span', { class: 'cmd-kbd' }, command.hint))),
    ),
  );
}

/* ----------------------------- 局部交互 ----------------------------- */

function mountLocal(root, modal) {
  root.querySelectorAll('[data-idea]').forEach(node => {
    node.addEventListener('click', () => {
      const input = root.querySelector('#nw-direction');
      const title = root.querySelector('#nw-title');
      if (input) input.value = node.dataset.idea;
      if (title && node.dataset.idea.includes('：')) title.value = node.dataset.idea.split('：')[0];
    });
  });
  root.querySelectorAll('input[name="nw-style-radio"]').forEach(node => {
    node.addEventListener('change', () => {
      const select = root.querySelector('#nw-style');
      if (select) select.value = node.value;
      root.querySelectorAll('.style-option').forEach(option => option.classList.remove('active'));
      node.closest('.style-option')?.classList.add('active');
    });
    if (node.checked) node.closest('.style-option')?.classList.add('active');
  });
  if (modal.type === 'command') {
    const input = root.querySelector('#cmd-input');
    const items = [...root.querySelectorAll('.cmd-item')];
    const activate = () => items.forEach((item, index) => item.classList.toggle('active', index === 0));
    input?.addEventListener('input', () => {
      const query = input.value.trim().toLowerCase();
      for (const item of items) {
        const text = item.innerText.toLowerCase();
        item.style.display = !query || text.includes(query) ? '' : 'none';
      }
      const visible = items.filter(item => item.style.display !== 'none');
      visible.forEach((item, index) => item.classList.toggle('active', index === 0));
    });
    input?.addEventListener('keydown', event => {
      const visible = items.filter(item => item.style.display !== 'none');
      const active = visible.findIndex(item => item.classList.contains('active'));
      if (event.key === 'Enter') {
        event.preventDefault();
        visible[active >= 0 ? active : 0]?.click();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        visible[Math.min(visible.length - 1, active + 1)]?.classList.add('active');
        visible[active]?.classList.remove('active');
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        visible[Math.max(0, active - 1)]?.classList.add('active');
        visible[active]?.classList.remove('active');
      }
    });
    setTimeout(() => input?.focus(), 30);
  }
}

export function taskStageText(task) {
  const stage = currentStage(task);
  if (!stage) return '—';
  return `${stage.label} · ${taskProgress(task)}%`;
}
