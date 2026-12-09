/* 剧本：可编辑台词、四类台词、字幕策略与提交导演。 */
import { el, icon, fmtTime, kindLabel, policyLabel, policyDescription, estimateVoiceDuration } from '../util.js';
import { api } from '../store.js';
import { activeContext, statsFor } from '../viewmodel.js';
import { scriptLineStats } from '../layout.js';
import { btn, chip, statusChip, wsHeader, versionButton, versionTree, statePanel, sectionHead, advancedBox } from '../components.js';

const KIND_OPTIONS = [
  { value: 'dialogue', label: '对白' },
  { value: 'narration', label: '旁白' },
  { value: 'action_sync', label: '动作同步' },
  { value: 'designed_pause', label: '设计留白' },
];

const SUGGESTIONS = {
  'prj-harbor': [
    { speaker: '老人', text: '信上写的，不是我的名字。', why: '把“收信人是谁”的悬念留到灯塔亮起之后。' },
    { speaker: '', text: '雨声先停半秒。门铃响第二遍。', why: '用声音做一个停顿，让观众先于角色察觉。' },
    { speaker: '邮差', text: '那我就再送一次。', why: '给主角一个动作性的决定，而不是解释。' },
  ],
  'prj-street': [
    { speaker: '修灯人', text: '灯不亮，不代表门里没人。', why: '把主题压进一句日常话。' },
    { speaker: '', text: '雨落在铁皮上，像有人在楼上翻身。', why: '旁白只给环境，不替角色解释。' },
  ],
  'prj-workshop': [
    { speaker: '修表人', text: '这块表走得慢，但一直没停。', why: '用修表的动作说时间，不直接说孤独。' },
    { speaker: '', text: '齿轮咬住最后一格。窗外的天先亮了。', why: '把结尾交给画面与声音。' },
  ],
  'prj-kite': [
    { speaker: '孩子', text: '线断了，纸鸢会去哪里？', why: '用孩子的提问留下开放的结尾。' },
  ],
};

function anchorLabel(line) {
  if (line.kind === 'action_sync') return line.eventId ? '对齐事件' : '未绑定事件';
  if (line.kind === 'designed_pause') return `留白 ${line.pauseDuration || 0}s`;
  return line.shotId ? '已分配镜头' : '导演后分配';
}

export function renderScript(ctx, ui) {
  const { project, version, script, plan, policy } = ctx;
  if (!script) {
    return {
      main: el('div', { class: 'main' },
        wsHeader({ title: `${project?.name || '作品'} · 剧本`, crumbs: [{ label: project?.name || '—' }, { label: '剧本' }], actions: [btn('返回作品库', { action: 'nav-view', data: { view: 'library' } })] }),
        statePanel({ kind: 'empty', title: '这个版本还没有剧本', what: '从新建作品开始，或打开另一个版本。', actions: [btn('新建作品', { variant: 'primary', action: 'open-new-work' })] }),
      ),
      inspector: null,
    };
  }
  const stats = plan ? statsFor(plan, policy) : scriptLineStats(script.lines, policy.mode);
  const suggestions = SUGGESTIONS[project?.id] || [
    { speaker: '', text: '先让角色做一件事，再让他说话。', why: '动作比解释更容易被看见。' },
  ];
  const header = wsHeader({
    crumbs: [
      { label: project.name, action: 'open-project', data: { 'project-id': project.id } },
      { label: `创作版本 ${version.label}`, action: 'version-menu' },
      { label: '剧本' },
    ],
    title: '剧本工作区',
    sub: `可编辑 ${script.lines.length} 句 · 导演会按台词类型与字幕策略编排`,
    chips: [statusChip(version.status), chip(policyLabel(policy.mode), 'accent'), plan ? chip('已有导演方案', 'muted') : chip('尚未提交导演', 'muted')],
    actions: [
      versionButton(version, project),
      btn('保存草稿', { variant: 'secondary', size: 'small', action: 'save-script', iconName: 'save' }),
      btn('提交 AI 导演', { variant: 'primary', size: 'small', action: 'submit-director', iconName: 'spark' }),
    ],
  });

  const editor = el('div', { class: 'script-view' },
    header,
    el('div', { class: 'script-layout' },
      el('div', { class: 'script-main' },
        el('div', { class: 'editor-toolbar' },
          el('span', { class: 'panel-label' }, '剧本'),
          el('span', { class: 'grow' }),
          btn('新增对白', { variant: 'secondary', size: 'small', action: 'add-script-line', data: { kind: 'dialogue' }, iconName: 'plus' }),
          btn('新增旁白', { variant: 'secondary', size: 'small', action: 'add-script-line', data: { kind: 'narration' }, iconName: 'plus' }),
          btn('新增动作同步', { variant: 'secondary', size: 'small', action: 'add-script-line', data: { kind: 'action_sync' }, iconName: 'plus' }),
          btn('新增留白', { variant: 'secondary', size: 'small', action: 'add-script-line', data: { kind: 'designed_pause' }, iconName: 'plus' }),
        ),
        el('div', { class: 'line-editor' },
          ...script.lines.map((line, index) => lineRow(ctx, line, index)),
          script.lines.length === 0 ? el('div', { class: 'empty-inline' }, '还没有台词。用上面的按钮加一句，或粘贴已有剧本。') : null,
        ),
        el('div', { class: 'editor-foot' },
          el('span', { class: 'hint grow' }, '台词类型和字幕策略会直接进入导演约束。原型不会把字段名当作主要界面文案。'),
          btn('保存草稿', { variant: 'secondary', action: 'save-script' }),
          btn('提交 AI 导演', { variant: 'primary', action: 'submit-director', iconName: 'spark' }),
        ),
      ),
      el('aside', { class: 'script-side' },
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, 'AI 编剧'), chip('建议 · 未自动写入', 'muted')),
          el('div', { class: 'suggest-list' },
            ...suggestions.slice(0, 3).map(suggestion => el('div', { class: 'suggest-card' },
              el('div', { class: 'sg-why' }, suggestion.why),
              el('div', { class: 'sg-text' }, suggestion.speaker ? `${suggestion.speaker}：${suggestion.text}` : suggestion.text),
              el('div', { class: 'sg-actions' },
                btn('加入剧本', { variant: 'secondary', size: 'tiny', action: 'add-script-line', data: { kind: 'dialogue', text: suggestion.text, speaker: suggestion.speaker } }),
              ),
            )),
          ),
          el('div', { class: 'hint' }, 'AI 只给候选；写不写由你决定。原型不会自动调用模型。'),
        ),
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '字幕策略'), chip(policyLabel(policy.mode), 'accent')),
          el('div', { class: 'field' },
            el('label', { for: 'policy-mode' }, '什么内容必须有字幕'),
            el('select', { class: 'select', id: 'policy-mode' },
              ...['full', 'dialogue_only', 'intent_only', 'off'].map(mode => el('option', { value: mode, selected: policy.mode === mode ? 'selected' : null }, policyLabel(mode))),
            ),
          ),
          el('div', { class: 'field' },
            el('label', { for: 'policy-rationale' }, '为什么这样选'),
            el('textarea', { class: 'textarea', id: 'policy-rationale', rows: 3 }, policy.rationale),
          ),
          el('div', { class: 'policy-summary' },
            chip(`${stats.required} 条必出`, 'accent'),
            chip(`${stats.optional} 条可选`, 'muted'),
            chip(`${stats.excluded} 条不出`, 'muted'),
          ),
          el('div', { class: 'hint' }, policyDescription(policy.mode)),
        ),
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '导演会怎么用')),
          ...['对白：按角色声音与口型节奏排时间。', '旁白：可跨镜头，但字幕仍按策略。', '动作同步：台词跟事件对齐，不靠猜。', '设计留白：明确写进演出计划。'].map(text => el('div', { class: 'side-line' }, icon('check', 11), el('span', {}, text))),
        ),
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '版本' )),
          versionTree(project, version.id),
        ),
      ),
    ),
  );
  wireScript(editor, ctx);
  return { main: editor, inspector: null };
}

function lineRow(ctx, line, index) {
  const plan = ctx.plan;
  const shots = plan?.shots || [];
  const events = plan?.events || [];
  const isPause = line.kind === 'designed_pause';
  const isAction = line.kind === 'action_sync';
  return el('div', { class: 'line-row', 'data-line-id': line.id },
    el('div', { class: 'line-gutter' },
      el('span', { class: 'lg-no' }, String(index + 1).padStart(2, '0')),
      el('span', { class: 'lg-kind' }, kindLabel(line.kind)),
    ),
    el('div', { class: 'line-main' },
      el('div', { class: 'line-head' },
        el('label', { class: 'line-speaker' },
          el('span', {}, '谁在说'),
          el('input', { value: line.speaker || '', placeholder: isPause ? '无' : '角色', disabled: isPause ? 'disabled' : null }),
        ),
        el('label', { class: 'line-kind' },
          el('span', {}, '怎么处理'),
          el('select', {},
            ...KIND_OPTIONS.map(option => el('option', { value: option.value, selected: line.kind === option.value ? 'selected' : null }, option.label)),
          ),
        ),
        !isPause ? el('label', { class: 'line-anchor' },
          el('span', {}, '落在哪'),
          shots.length ? el('select', {},
            el('option', { value: '' }, '导演后分配'),
            ...shots.map(shot => el('option', { value: shot.id, selected: line.shotId === shot.id ? 'selected' : null }, `镜头 ${String(shot.no).padStart(2, '0')} · ${shot.title}`)),
          ) : el('span', { class: 'small muted' }, '导演后分配'),
        ) : null,
        isAction ? el('label', { class: 'line-event' },
          el('span', {}, '对齐事件'),
          events.length ? el('select', {},
            el('option', { value: '' }, '未绑定'),
            ...events.map(event => el('option', { value: event.id, selected: line.eventId === event.id ? 'selected' : null }, `${event.label} · ${fmtTime(event.start)}`)),
          ) : el('span', { class: 'small muted' }, '导演后才有事件'),
        ) : null,
        !isPause ? el('div', { class: 'line-sub' },
          el('span', {}, '字幕'),
          el('button', { class: `switch ${line.subtitleRequired ? 'on' : ''}`, type: 'button', role: 'switch', 'aria-checked': line.subtitleRequired ? 'true' : 'false', 'data-switch': 'subtitle' }, el('span', { class: 'knob' })),
        ) : null,
        btn('', { variant: 'ghost', size: 'small', action: 'delete-script-line', data: { lineId: line.id }, iconName: 'trash', title: '移除这一句' }),
      ),
      el('div', { class: 'line-text' },
        isPause
          ? el('div', { class: 'pause-note' }, icon('pause', 12), '这一句不显示文字，只保留表演与声音的停顿。')
          : el('textarea', { rows: 2, placeholder: isAction ? '描述动作，或写与动作同步的一句话' : '写台词。尽量短，能被说出来。' }, line.text || ''),
      ),
      isPause ? el('div', { class: 'line-pause' },
        el('label', {}, el('span', {}, '停多久'), el('input', { type: 'number', min: 0.1, max: 5, step: 0.1, value: line.pauseDuration || 0.8 }), el('span', { class: 'muted small' }, '秒')),
        el('label', { class: 'line-pause-reason' }, el('span', {}, '为什么停'), el('input', { value: line.pauseReason || '', placeholder: '例如：让门铃响完' })),
      ) : null,
      el('div', { class: 'line-foot' },
        el('span', { class: 'hint grow' }, line.note || (isAction ? '台词会绑定到具体事件，而不是固定秒数。' : isPause ? '留白是演出的一部分，不是空缺。' : `预计口播 ${estimateVoiceDuration(line.text || '', line.kind).toFixed(1)} 秒`)),
        el('span', { class: 'line-anchor-note' }, anchorLabel(line)),
      ),
    ),
  );
}

function wireScript(root, ctx) {
  root.querySelectorAll('.line-kind select').forEach(select => {
    select.addEventListener('change', () => {
      const row = select.closest('.line-row');
      const isPause = select.value === 'designed_pause';
      const isAction = select.value === 'action_sync';
      row.querySelector('.line-pause')?.remove();
      if (isPause && !row.querySelector('.line-pause')) {
        const block = el('div', { class: 'line-pause' },
          el('label', {}, el('span', {}, '停多久'), el('input', { type: 'number', min: 0.1, max: 5, step: 0.1, value: 0.8 }), el('span', { class: 'muted small' }, '秒')),
          el('label', { class: 'line-pause-reason' }, el('span', {}, '为什么停'), el('input', { value: '', placeholder: '例如：让门铃响完' })),
        );
        row.querySelector('.line-text').after(block);
        row.querySelector('.line-text textarea')?.setAttribute('disabled', 'disabled');
      }
      if (!isPause) row.querySelector('.line-text textarea')?.removeAttribute('disabled');
      row.querySelector('.line-kind')?.classList.toggle('action', isAction);
      const anchor = row.querySelector('.line-anchor');
      if (anchor) anchor.style.display = isPause ? 'none' : '';
      const event = row.querySelector('.line-event');
      if (event) event.style.display = isAction ? '' : 'none';
    });
  });
  root.querySelectorAll('.switch[data-switch="subtitle"]').forEach(button => {
    button.addEventListener('click', () => {
      button.classList.toggle('on');
      button.setAttribute('aria-checked', button.classList.contains('on') ? 'true' : 'false');
    });
  });
  root.querySelector('#policy-mode')?.addEventListener('change', () => {
    const mode = root.querySelector('#policy-mode').value;
    const label = root.querySelector('.side-block .block-head .chip');
    if (label) label.textContent = policyLabel(mode);
    const hint = root.querySelector('.policy-summary')?.nextElementSibling;
    if (hint) hint.textContent = policyDescription(mode);
  });
}
