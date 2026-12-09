/* 审片：成片播放器、时间点意见、技术/艺术/人工三态与通过/驳回。 */
import { el, icon, fmtTime, fmtRelative, statusLabel, severityLabel, clamp } from '../util.js';
import { api } from '../store.js';
import { btn, chip, statusChip, wsHeader, versionButton, versionTree, statePanel, timeline, sectionHead } from '../components.js';
import { playback } from '../playback.js';

export function renderReview(ctx, ui) {
  const { project, version, plan, review, policy } = ctx;
  if (!project || !version) return { main: statePanel({ kind: 'empty', title: '没有打开的作品' }), inspector: null };
  const header = wsHeader({
    crumbs: [
      { label: project.name, action: 'open-project', data: { 'project-id': project.id } },
      { label: `创作版本 ${version.label}`, action: 'version-menu' },
      { label: '审片' },
    ],
    title: '审片工作台',
    sub: plan ? `成片 ${plan.total.toFixed(1)} 秒 · 9:16 · 原型静音播放` : '等待成片',
    chips: [
      statusChip(version.status),
      review ? chip(review.techStatus === 'pass' ? '技术通过' : '技术未通过', review.techStatus === 'pass' ? 'ok' : 'danger') : null,
      review ? chip(review.artStatus === 'blocked' ? '艺术评审未执行' : '艺术评审已执行', 'warn') : null,
      review ? chip(review.humanStatus === 'pending' ? '待人工终审' : review.humanStatus === 'approved' ? '人工已通过' : '人工已驳回', review.humanStatus === 'pending' ? 'warn' : review.humanStatus === 'approved' ? 'ok' : 'danger') : null,
    ],
    actions: [
      versionButton(version, project),
      btn('导演方案', { variant: 'secondary', size: 'small', action: 'nav-view', data: { view: 'director' } }),
      btn('验收导览', { variant: 'ghost', size: 'small', action: 'open-guide', iconName: 'info' }),
    ],
  });

  if (!review) {
    return {
      main: el('div', { class: 'review-view' }, header,
        statePanel({
          kind: 'empty', title: '这个版本还没有可审的成片', what: '审片只针对正式生产后的成片；预演和导演方案不能当作“通过”。',
          impact: '你可以先看预演，或开始正式生产。', iconName: 'info',
          actions: version.status === 'approved'
            ? [btn('开始正式生产', { variant: 'primary', action: 'production-start', data: { versionId: version.id } })]
            : [btn('打开导演方案', { variant: 'secondary', action: 'nav-view', data: { view: 'director' } })],
        }),
      ),
      inspector: null,
    };
  }

  const comments = review.comments || [];
  const finalReady = review.techStatus === 'pass';
  const main = el('div', { class: 'review-view' },
    header,
    el('div', { class: 'review-grid' },
      el('div', { class: 'review-main' },
        el('div', { class: 'final-player-wrap' },
          el('div', { class: 'final-player' },
            el('canvas', { id: 'review-canvas', width: 216, height: 384 }),
            el('div', { class: 'subtitle js-subtitle' }),
            el('div', { class: 'final-tag' }, chip('成片 · 原型静音', 'ok')),
            el('div', { class: 'safe-overlay hidden' }, el('div', { class: 'safe-line top' }), el('div', { class: 'safe-line bottom' })),
          ),
          transport(plan),
        ),
        el('div', { class: 'timeline-wrap review-timeline' },
          el('div', { class: 'timeline-head' },
            el('span', { class: 'timeline-title' }, '审片时间轴'),
            el('span', { class: 'timeline-time js-time-head' }, `${fmtTime(playback.time)} / ${fmtTime(plan.total)}`),
            el('div', { class: 'timeline-actions' },
              chip(`${comments.length} 条意见`, 'muted'),
              chip('点击时间点定位', 'muted'),
            ),
          ),
          timeline(plan, { mode: 'review', comments, activeShotId: null, showSubtitles: true }),
        ),
        el('div', { class: 'comment-composer' },
          el('div', { class: 'cc-head' },
            el('span', { class: 'block-title' }, '在当前时间点写意见'),
            chip(`T ${fmtTime(playback.time, true)}`, 'accent'),
          ),
          el('textarea', { class: 'textarea', id: 'comment-text', rows: 3, placeholder: '例如：这里的接信动作太快，情绪还没落下来。' }),
          el('div', { class: 'cc-row' },
            el('select', { class: 'select', id: 'comment-category' },
              el('option', { value: 'artistic' }, '艺术问题'),
              el('option', { value: 'technical' }, '技术问题'),
            ),
            el('select', { class: 'select', id: 'comment-severity' },
              el('option', { value: 'suggestion' }, '建议'),
              el('option', { value: 'must_fix' }, '必须修'),
              el('option', { value: 'blocker' }, '阻塞发布'),
            ),
            btn('添加意见', { variant: 'primary', size: 'small', action: 'add-comment', iconName: 'plus' }),
            el('span', { class: 'hint' }, '意见挂在当前时间点，不打断播放。'),
          ),
        ),
      ),
      el('aside', { class: 'review-side' },
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '质量状态')),
          el('div', { class: 'review-status-grid single' },
            statusCard('技术质检', review.techStatus === 'pass' ? '通过' : '未通过', review.techStatus === 'pass' ? 'ok' : 'danger', '解码 / 帧率 / 音画同步 / 必出字幕'),
            statusCard('艺术评审', review.artStatus === 'blocked' ? '未执行' : review.artStatus === 'pass' ? '通过' : '待定', 'warn', review.artStatus === 'blocked' ? '未配置视觉评审模型，不能伪造通过' : '人工判断优先'),
            statusCard('人工终审', review.humanStatus === 'approved' ? '已通过' : review.humanStatus === 'rejected' ? '已驳回' : '待你确认', review.humanStatus === 'approved' ? 'ok' : review.humanStatus === 'rejected' ? 'danger' : 'warn', '唯一可以给出“通过”的角色'),
          ),
          el('div', { class: 'hint' }, '技术通过 ≠ 艺术通过。艺术评审未执行时，状态保持“未执行”。'),
        ),
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, `审片意见`), chip(`${comments.length}`, 'muted')),
          comments.length ? el('div', { class: 'comment-list' },
            ...comments.slice().sort((a, b) => a.time - b.time).map(comment => el('div', {
              class: `comment-item ${comment.severity}`, 'data-action': 'seek-comment', 'data-time': comment.time, title: '跳到这个时间点',
            },
              el('div', { class: 'ci-head' },
                el('span', { class: 'ci-time' }, fmtTime(comment.time, true)),
                chip(comment.category === 'technical' ? '技术' : '艺术', comment.category === 'technical' ? 'muted' : 'violet'),
                chip(severityLabel(comment.severity), comment.severity === 'blocker' ? 'danger' : comment.severity === 'must_fix' ? 'warn' : 'muted'),
              ),
              el('div', { class: 'ci-text' }, comment.text),
              el('div', { class: 'ci-meta' }, `${comment.author || '你'} · ${fmtRelative(comment.createdAt)}`),
            )),
          ) : el('div', { class: 'empty-inline' }, '还没有意见。播放到具体时间点，写下你看到的问题。'),
        ),
        el('div', { class: 'side-block sticky-actions' },
          finalReady && review.humanStatus === 'pending' ? el('div', { class: 'decision-note' }, '你看完片了吗？通过会进入发布确认；驳回会创建镜头返工子版本。') : null,
          review.humanStatus === 'approved' ? el('div', { class: 'approved-stamp' }, icon('check', 16), '人工已通过') : null,
          review.humanStatus === 'rejected' ? el('div', { class: 'rejected-stamp' }, icon('alert', 16), '已驳回，返工中') : null,
          el('div', { class: 'row', style: { gap: '6px' } },
            review.humanStatus === 'pending' ? btn('通过并要求发布', { variant: 'primary', action: 'approve-review', iconName: 'check' }) : null,
            review.humanStatus === 'pending' ? btn('驳回', { variant: 'danger', action: 'reject-review' }) : null,
            review.humanStatus === 'approved' ? btn('去发布确认', { variant: 'primary', action: 'nav-view', data: { view: 'release' }, iconName: 'arrow' }) : null,
            review.humanStatus === 'rejected' ? btn('查看返工子版本', { variant: 'secondary', action: 'nav-view', data: { view: 'creative' } }) : null,
          ),
        ),
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '版本')),
          versionTree(project, version.id),
        ),
      ),
    ),
  );
  wireReview(main, review, plan);
  return { main, inspector: null };
}

function statusCard(label, value, tone, note) {
  return el('div', { class: `status-card ${tone}` },
    el('div', { class: 'sc-label' }, label),
    el('div', { class: 'sc-value' }, value),
    el('div', { class: 'sc-note' }, note),
  );
}

function transport(plan) {
  return el('div', { class: 'transport' },
    btn('', { variant: 'ghost', size: 'small', action: 'jump-shot', data: { index: 0 }, iconName: 'stepBack', title: '回到开头' }),
    btn('', { variant: 'ghost', size: 'small', action: 'step-back', iconName: 'stepBack', title: '后退 1 帧（←）' }),
    el('button', { class: 'tbtn play', type: 'button', 'data-action': 'play-pause', title: '播放 / 暂停（Space）' },
      el('span', { 'data-play-icon': '', style: { display: 'flex' } }, icon(playback.playing ? 'pause' : 'play', 15)),
    ),
    btn('', { variant: 'ghost', size: 'small', action: 'step-fwd', iconName: 'stepFwd', title: '前进 1 帧（→）' }),
    el('div', { class: 'time' }, el('span', { class: 'js-time-current' }, fmtTime(playback.time)), ' / ', el('span', { class: 'total' }, fmtTime(plan.total))),
    el('div', { class: 'spacer' }),
    btn('', { variant: 'ghost', size: 'small', action: 'toggle-loop', iconName: 'loop', title: '循环播放' }),
    el('span', { class: 'hint' }, '原型静音'),
  );
}

function wireReview(root, review, plan) {
  const tracks = root.querySelector('.tracks');
  const head = root.querySelector('.js-time-head');
  const chipLabel = root.querySelector('.comment-composer .cc-head .chip');
  const apply = event => {
    const rect = tracks.getBoundingClientRect();
    const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    playback.time = ratio * plan.total;
    playback.planId = plan.id;
    if (head) head.textContent = `${fmtTime(playback.time)} / ${fmtTime(plan.total)}`;
    if (chipLabel) chipLabel.textContent = `T ${fmtTime(playback.time, true)}`;
    const playhead = tracks.querySelector('.js-playhead');
    if (playhead) playhead.style.left = `${ratio * 100}%`;
  };
  tracks?.addEventListener('pointerdown', event => {
    if (event.target.closest('[data-action]')) return;
    apply(event);
  });
  // 点击时间轴后把意见时间标签同步到当前时间点；主循环也会刷新播放头
  tracks?.addEventListener('pointerup', event => {
    if (event.target.closest('[data-action]')) return;
    apply(event);
  });
  root.querySelectorAll('.comment-item').forEach(item => {
    item.addEventListener('click', () => {
      if (chipLabel) chipLabel.textContent = `T ${fmtTime(Number(item.dataset.time), true)}`;
    });
  });
}
