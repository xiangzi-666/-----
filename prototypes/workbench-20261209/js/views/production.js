/* 正式生产：动画、配音、音效、字幕、合成与质检的进度和异常。 */
import { el, icon, fmtTime, fmtRelative, statusLabel } from '../util.js';
import { api } from '../store.js';
import { taskProgress, currentStage } from '../engine.js';
import { btn, chip, statusChip, wsHeader, versionButton, versionTree, statePanel, shotThumb, sectionHead, advancedBox } from '../components.js';

export function renderProduction(ctx, ui) {
  const { project, version, plan, task, review } = ctx;
  if (!project || !version) {
    return { main: statePanel({ kind: 'empty', title: '没有打开的作品' }), inspector: null };
  }
  const header = wsHeader({
    crumbs: [
      { label: project.name, action: 'open-project', data: { 'project-id': project.id } },
      { label: `创作版本 ${version.label}`, action: 'version-menu' },
      { label: '正式生产' },
    ],
    title: '生产监控',
    sub: plan ? `${plan.shots.length} 镜 · ${plan.total.toFixed(1)}s · 动画 / 配音 / 音效 / 字幕 / 合成` : '尚无导演方案',
    chips: [statusChip(version.status), review ? chip(review.techStatus === 'pass' ? '技术通过' : '技术未通过', review.techStatus === 'pass' ? 'ok' : 'danger') : null, review ? chip(review.artStatus === 'blocked' ? '艺术未执行' : '艺术已执行', 'warn') : null],
    actions: [
      versionButton(version, project),
      btn('导演方案', { variant: 'secondary', size: 'small', action: 'nav-view', data: { view: 'director' } }),
      btn('打开预演', { variant: 'ghost', size: 'small', action: 'nav-view', data: { view: 'creative' }, iconName: 'play' }),
    ],
  });

  if (!plan) {
    return {
      main: el('div', { class: 'production-view' }, header,
        statePanel({ kind: 'empty', title: '还没有可生产的方案', what: '正式生产从已确认的导演方案开始。', impact: '没有方案时不会启动渲染与配音。', actions: [btn('去导演方案', { variant: 'primary', action: 'nav-view', data: { view: 'director' } })] }),
      ),
      inspector: null,
    };
  }

  const main = el('div', { class: 'production-view' },
    header,
    !task ? startState(version) : productionBody(ctx, task, plan),
  );
  return { main, inspector: productionInspector(ctx, task, review) };
}

function startState(version) {
  return el('div', { class: 'production-start-state' },
    el('div', { class: 'ps-icon' }, icon('play', 20)),
    el('h2', {}, '方案已确认，可以开始正式生产'),
    el('p', {}, '原型会模拟动画、配音、音效与字幕、合成、技术质检和人工终审。不会调用真实渲染与 TTS 服务。'),
    el('div', { class: 'chain' },
      ...['动画渲染', '配音', '音效 / 字幕', '合成', '技术质检', '艺术评审', '人工终审'].map((text, index) => el('div', { class: 'chain-step' }, el('span', { class: 'cs-no' }, String(index + 1).padStart(2, '0')), text)),
    ),
    btn('开始正式生产', { variant: 'primary', action: 'production-start', data: { versionId: version.id }, iconName: 'play' }),
    el('div', { class: 'hint' }, '正式生产前可在预演里继续改镜头；一旦开始，仍可取消并保留已完成阶段。'),
  );
}

function productionBody(ctx, task, plan) {
  const running = task.status === 'running' || task.status === 'queued';
  const stage = currentStage(task);
  const progress = taskProgress(task);
  return el('div', { class: 'production-body' },
    el('div', { class: 'monitor-card' },
      el('div', { class: 'monitor-head' },
        el('div', {},
          el('div', { class: 'monitor-title' }, task.title),
          el('div', { class: 'hint' }, running ? `${stage?.label || '准备'} · 预计剩余 ${Math.max(1, Math.round((task.etaSeconds || 10) * (100 - progress) / 100))} 秒` : statusLabel(task.status)),
        ),
        running ? btn('取消生产', { variant: 'danger', size: 'small', action: 'cancel-task', data: { 'task-id': task.id } }) : null,
        !running && task.status === 'partial' ? btn('只重跑配音', { variant: 'primary', size: 'small', action: 'retry-voice', data: { 'task-id': task.id } }) : null,
        task.status === 'cancelled' ? btn('从断点继续', { variant: 'primary', size: 'small', action: 'resume-task', data: { 'task-id': task.id } }) : null,
      ),
      el('div', { class: 'monitor-progress' },
        el('div', { class: 'progress-bar' }, el('i', { style: { width: `${progress}%` }, 'data-task-progress': task.id })),
        el('span', { class: 'progress-num' }, `${progress}%`),
      ),
      el('div', { class: 'stage-flow' }, ...task.stages.map(stage => el('div', { class: `stage-pill ${stage.status}` },
        el('span', { class: 'stage-pill-dot' }, stage.status === 'done' ? '✓' : stage.status === 'running' ? '·' : stage.status === 'failed' ? '!' : ''),
        stage.label,
      ))),
    ),
    task.status === 'failed' && task.error ? statePanel({
      kind: 'error', title: task.error.title, what: task.error.what, impact: task.error.impact,
      actions: [btn('重试生产', { variant: 'primary', action: 'retry-task', data: { 'task-id': task.id } }), btn('打开导演方案', { variant: 'secondary', action: 'nav-view', data: { view: 'director' } })],
    }) : null,
    task.status === 'partial' ? statePanel({
      kind: 'partial', title: '画面已完成，配音没有通过', what: task.partial?.what || '配音轨为空，成片还不能审。',
      impact: task.partial?.impact || '已完成的动画画面和音效会保留；只重跑配音即可。',
      actions: [btn('只重跑配音', { variant: 'primary', action: 'retry-voice', data: { 'task-id': task.id } }), btn('打开预演', { variant: 'secondary', action: 'nav-view', data: { view: 'creative' } })],
    }) : null,
    task.status === 'cancelled' ? statePanel({
      kind: 'cancelled', title: '生产已取消', what: task.cancelled?.what || '你取消了正式生产。已完成的阶段会保留。',
      impact: '画面、配音、字幕、合成等已完成的产物不会丢失；可以从断点继续，或回到预演改镜头。',
      actions: [btn('从断点继续', { variant: 'primary', action: 'resume-task', data: { 'task-id': task.id } }), btn('打开预演', { variant: 'secondary', action: 'nav-view', data: { view: 'creative' } })],
    }) : null,
    task.status === 'needs_review' || task.status === 'done' || task.status === 'approved' ? finalReady(task, plan, ctx) : null,
    el('div', { class: 'outputs-grid' },
      outputCard('动画画面', `${plan.shots.length} 镜 / ${Math.round(plan.total * (plan.fps || 30))} 帧`, task.stages.find(item => item.key === 'render')?.status === 'done'),
      outputCard('配音', `${plan.lines.filter(line => line.text).length} 句`, task.stages.find(item => item.key === 'voice')?.status === 'done'),
      outputCard('音效与字幕', '环境音 / 事件音 / 字幕轨', task.stages.find(item => item.key === 'sound')?.status === 'done'),
      outputCard('合成成片', '9:16 · 30fps · 静音原型', task.stages.find(item => item.key === 'compose')?.status === 'done'),
    ),
    el('div', { class: 'section-block' },
      sectionHead('生产阶段'),
      el('div', { class: 'stage-list' }, ...task.stages.map(stage => el('div', { class: `stage-row ${stage.status}` },
        el('div', { class: `stage-dot ${stage.status}` }, stage.status === 'done' ? '✓' : stage.status === 'failed' ? '!' : stage.status === 'running' ? '·' : ''),
        el('div', {}, el('div', { class: 'stage-name' }, stage.label), el('div', { class: 'stage-detail' }, stage.detail || '')),
        el('div', { class: 'stage-status' }, statusLabel(stage.status)),
      ))),
    ),
    task.tech ? el('div', { class: 'section-block' },
      sectionHead('技术质检'),
      el('div', { class: 'tech-grid' }, ...task.tech.metrics.map(metric => el('div', { class: 'tech-cell' }, el('div', { class: 'tc-label' }, metric.label), el('div', { class: 'tc-value' }, metric.value)))),
      el('div', { class: 'hint' }, task.tech.note),
    ) : null,
  );
}

function outputCard(name, value, done) {
  return el('div', { class: `output-card ${done ? 'done' : ''}` },
    el('div', { class: 'oc-icon' }, icon(done ? 'check' : 'clock', 13)),
    el('div', {}, el('div', { class: 'oc-name' }, name), el('div', { class: 'oc-value' }, value)),
    chip(done ? '已有' : '等待', done ? 'ok' : 'muted'),
  );
}

function finalReady(task, plan, ctx) {
  const review = ctx.review;
  return el('div', { class: 'final-ready' },
    el('div', { class: 'fr-copy' },
      el('div', { class: 'fr-label' }, icon('check', 14), '成片已生成'),
      el('h2', {}, '技术质检通过，等待人工审片'),
      el('p', {}, '艺术评审未执行（未配置视觉评审模型），不会被自动判为通过。你需要看片、标时间点、决定通过或驳回。'),
      el('div', { class: 'row' },
        review ? chip(`人工终审：${review.humanStatus === 'pending' ? '待你确认' : review.humanStatus === 'approved' ? '已通过' : '已驳回'}`, review.humanStatus === 'pending' ? 'warn' : review.humanStatus === 'approved' ? 'ok' : 'danger') : null,
        review ? chip(`审片意见 ${review.comments.length} 条`, 'muted') : null,
      ),
    ),
    el('div', { class: 'fr-actions' },
      btn('进入审片', { variant: 'primary', action: 'nav-view', data: { view: 'review' }, iconName: 'play' }),
      btn('查看成片信息', { variant: 'secondary', action: 'open-task', data: { taskId: task.id } }),
    ),
  );
}

function productionInspector(ctx, task, review) {
  return el('div', { class: 'inspector' },
    el('div', { class: 'inspector-head' }, el('span', { class: 'panel-label' }, '生产信息'), el('span', { class: 'grow' })),
    el('div', { class: 'inspector-body' },
      task ? el('div', { class: 'side-block' },
        el('div', { class: 'kv' },
          el('dt', {}, '任务'), el('dd', {}, '成片制作 · 本轮'),
          el('dt', {}, '开始'), el('dd', {}, fmtRelative(task.startedAt || task.createdAt)),
          el('dt', {}, '状态'), el('dd', {}, statusLabel(task.status)),
          el('dt', {}, '当前阶段'), el('dd', {}, currentStage(task)?.label || '—'),
        ),
        btn('打开任务详情', { variant: 'secondary', size: 'small', action: 'open-task', data: { taskId: task.id } }),
      ) : null,
      review ? el('div', { class: 'side-block' },
        el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '质量状态'), chip('技术 ≠ 艺术', 'muted')),
        el('div', { class: 'review-status-grid single' },
          el('div', { class: 'status-card ok' }, el('div', { class: 'sc-label' }, '技术质检'), el('div', { class: 'sc-value' }, review.techStatus === 'pass' ? '通过' : '未通过'), el('div', { class: 'sc-note' }, '解码 / 帧率 / 音画 / 必出字幕')),
          el('div', { class: 'status-card warn' }, el('div', { class: 'sc-label' }, '艺术评审'), el('div', { class: 'sc-value' }, review.artStatus === 'blocked' ? '未执行' : '待人工'), el('div', { class: 'sc-note' }, '未配置视觉评审模型，不会伪造通过')),
          el('div', { class: 'status-card warn' }, el('div', { class: 'sc-label' }, '人工终审'), el('div', { class: 'sc-value' }, review.humanStatus === 'pending' ? '待确认' : review.humanStatus), el('div', { class: 'sc-note' }, '只有你能签字')),
        ),
      ) : null,
      el('div', { class: 'side-block' },
        el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '产物')),
        ...(task?.artifacts || []).map(item => el('div', { class: 'output-line' }, icon('check', 11), el('span', {}, item.label), chip(item.kind, 'muted'))),
        !task?.artifacts?.length ? el('div', { class: 'hint' }, '生产开始后，产物会逐步出现在这里。') : null,
      ),
      el('div', { class: 'side-block' },
        el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '版本')),
        versionTree(ctx.project, ctx.version.id),
      ),
    ),
  );
}
