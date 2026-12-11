/* 发布确认：人工通过后的最后一步，发布记录只存本地原型。 */
import { el, icon, fmtRelative } from '../util.js';
import { api } from '../store.js';
import { btn, chip, statusChip, wsHeader, versionButton, versionTree, statePanel, shotThumb, sectionHead } from '../components.js';

export function renderRelease(ctx) {
  const { project, version, plan, review } = ctx;
  if (!project || !version) return { main: statePanel({ kind: 'empty', title: '没有打开的作品' }), inspector: null };
  const approved = version.status === 'approved_release' || review?.humanStatus === 'approved';
  const header = wsHeader({
    crumbs: [
      { label: project.name, action: 'open-project', data: { 'project-id': project.id } },
      { label: `创作版本 ${version.label}`, action: 'version-menu' },
      { label: '发布确认' },
    ],
    title: '发布确认',
    sub: approved ? '人工已通过；发布动作仍由你决定' : '发布前必须有人工审片通过',
    chips: [statusChip(version.status), approved ? chip('人工已通过', 'ok') : chip('未通过，不可发布', 'danger')],
    actions: [versionButton(version, project), btn('审片记录', { variant: 'secondary', size: 'small', action: 'nav-view', data: { view: 'review' } })],
  });

  if (!approved) {
    return {
      main: el('div', { class: 'release-view' }, header,
        statePanel({
          kind: 'empty', title: '还没有人工通过的成片', what: '技术通过不等于可以发布。需要你在审片里看过成片、给出人工通过。',
          impact: '不会生成发布记录，也不会调用抖音 CLI。',
          actions: [btn('去审片', { variant: 'primary', action: 'nav-view', data: { view: 'review' } })],
        }),
      ),
      inspector: releaseInspector(ctx, review, approved),
    };
  }

  return {
    main: el('div', { class: 'release-view' },
      header,
      el('div', { class: 'release-grid' },
        el('div', { class: 'release-main' },
          el('div', { class: 'release-poster' }, plan ? shotThumb(plan, plan.shots[0], 2.2) : null),
          el('div', { class: 'release-title-block' },
            el('div', { class: 'rt-label' }, '成片'),
            el('h2', {}, project.name),
            el('div', { class: 'rt-meta' }, `${plan?.total?.toFixed(1) || '—'} 秒 · 9:16 · 30fps · 原创二维像素`),
            el('div', { class: 'row' }, chip('技术质检通过', 'ok'), chip('艺术评审未执行', 'warn'), chip('人工已通过', 'ok')),
          ),
          el('div', { class: 'section-block' },
            sectionHead('发布检查'),
            check('成片已人工通过', true, '没有人工通过就不能出现在这里'),
            check('必出字幕齐全', true, '技术质检按 subtitle_policy 核对'),
            check('音画同步', true, '报告见任务详情'),
            check('封面与标题', true, '封面候选来自预演关键帧'),
            check('平台账号', false, '原型不连接真实抖音账号'),
          ),
          el('div', { class: 'section-block' },
            el('div', { class: 'spread' }, sectionHead('发布记录'), chip('仅本地原型', 'muted')),
            el('div', { class: 'publish-form' },
              el('div', { class: 'field' }, el('label', { for: 'publish-url' }, '发布链接（可留空）'), el('input', { class: 'input', id: 'publish-url', placeholder: 'https://... 或留空', value: project.publishRecord?.url || '' })),
              el('div', { class: 'field' }, el('label', { for: 'publish-note' }, '备注'), el('textarea', { class: 'textarea', id: 'publish-note', rows: 2, placeholder: '例如：待人工发布；封面用第 2 张候选。' }, project.publishRecord?.note || '')),
              el('div', { class: 'row' },
                btn('记录发布结果', { variant: 'primary', action: 'record-publish', iconName: 'check' }),
                el('span', { class: 'hint' }, '不会调用抖音 CLI，也不会真实发布。'),
              ),
            ),
            project.publishRecord ? el('div', { class: 'publish-record' },
              icon('check', 13),
              el('div', {}, el('div', { class: 'pr-title' }, '已记录发布'), el('div', { class: 'hint' }, `${project.publishRecord.note || '无备注'} · ${fmtRelative(project.publishRecord.at)}`), project.publishRecord.url ? el('div', { class: 'mono small' }, project.publishRecord.url) : null),
            ) : null,
          ),
        ),
        el('aside', { class: 'release-side' },
          el('div', { class: 'side-block' },
            el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '发布能力')),
            el('div', { class: 'capability-row' }, chip('抖音 CLI', 'warn'), el('span', {}, '设计预留，未接入')),
            el('div', { class: 'capability-row' }, chip('人工发布确认', 'ok'), el('span', {}, '始终需要你确认')),
            el('div', { class: 'capability-row' }, chip('定时发布', 'muted'), el('span', {}, '未实现')),
          ),
          el('div', { class: 'side-block' },
            el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '版本')),
            versionTree(project, version.id),
          ),
        ),
      ),
    ),
    inspector: releaseInspector(ctx, review, approved),
  };
}

function check(label, ok, note) {
  return el('div', { class: 'check-row' },
    el('span', { class: `check-dot ${ok ? 'ok' : 'warn'}` }, ok ? '✓' : '!'),
    el('span', { class: 'ck-name' }, label),
    el('span', { class: 'ck-value' }, ok ? '通过' : note),
  );
}

function releaseInspector(ctx, review, approved) {
  return el('div', { class: 'inspector' },
    el('div', { class: 'inspector-head' }, el('span', { class: 'panel-label' }, '发布上下文'), el('span', { class: 'grow' })),
    el('div', { class: 'inspector-body' },
      el('div', { class: 'side-block' },
        el('div', { class: 'kv' },
          el('dt', {}, '项目'), el('dd', {}, ctx.project.name),
          el('dt', {}, '版本'), el('dd', {}, ctx.version.label),
          el('dt', {}, '人工终审'), el('dd', {}, review?.humanStatus === 'approved' ? '已通过' : '未通过'),
          el('dt', {}, '技术'), el('dd', {}, review?.techStatus === 'pass' ? '通过' : '未知'),
        ),
      ),
      el('div', { class: 'side-block' },
        el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '未来接口依赖')),
        ...['抖音 CLI 发布与回执', '平台账号授权与素材合规检查', '封面候选确认', '发布后数据回流（真实数据）'].map(text => el('div', { class: 'side-line' }, icon('arrow', 11), text)),
        el('div', { class: 'hint' }, '这些能力未实现，原型只记录本地发布结果。'),
      ),
    ),
  );
}
