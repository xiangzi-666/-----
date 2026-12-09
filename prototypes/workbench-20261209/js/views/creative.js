/* 创作台：9:16 预演播放器、镜头条、时间轴、检查器与镜头级返工。 */
import { el, icon, fmtTime, kindLabel, policyLabel } from '../util.js';
import {
  api, updateActiveTab,
} from '../store.js';
import { activeContext, displayPlanFor, selectedShot, statsFor, planLinesForShot, planEventsForShot } from '../viewmodel.js';
import { analyzeRework, seekTo } from '../actions.js';
import { playback } from '../playback.js';
import { clamp } from '../util.js';
import {
  btn, chip, statusChip, wsHeader, versionButton, versionTree, statePanel,
  shotThumb, timeline, assetChip, sectionHead,
} from '../components.js';

export function renderCreative(ctx, ui) {
  const { project, version, plan, policy, script } = ctx;
  if (!project || !version) {
    return { main: el('div', { class: 'global-view' }, statePanel({ kind: 'empty', title: '没有打开的作品', what: '从作品库打开一个项目。', actions: [btn('作品库', { action: 'nav-view', data: { view: 'library' } })] })), inspector: null };
  }
  const display = displayPlanFor(ctx, ui);
  const activeShot = selectedShot(display, ctx.tab?.shotId) || display?.shots?.[0] || null;
  if (ctx.tab?.shotId && activeShot && ctx.tab.shotId !== activeShot.id) {
    // 只在有效镜头存在时纠正；不在这里写状态，避免渲染期抖动
  }
  const header = wsHeader({
    crumbs: [
      { label: project.name, action: 'open-project', data: { 'project-id': project.id } },
      { label: `创作版本 ${version.label}`, action: 'version-menu' },
      { label: activeShot ? `镜头 ${String(activeShot.no).padStart(2, '0')} ${activeShot.title}` : '预演' },
    ],
    title: plan ? (version.parentId ? `第三镜返工 · ${version.label}` : `${project.name} · ${version.label}`) : `${project.name} · 剧本`,
    sub: plan ? `${plan.shots.length} 镜 · ${plan.total.toFixed(1)} 秒 · 9:16` : '还没有导演方案',
    chips: [
      statusChip(version.status),
      plan ? chip(`${policyLabel(policy.mode)}`, 'accent') : null,
      version.rework ? chip('镜头级返工', 'violet') : null,
    ],
    actions: [
      versionButton(version, project),
      plan ? btn('导演方案', { variant: 'secondary', size: 'small', action: 'nav-view', data: { view: 'director' }, iconName: 'layers' }) : null,
      btn('验收导览', { variant: 'ghost', size: 'small', action: 'open-guide', iconName: 'info' }),
    ],
  });

  if (!plan) {
    return {
      main: el('div', { class: 'main' }, header, noPlanState(ctx)),
      inspector: renderNotesInspector(ctx, ui),
    };
  }

  const compare = ui.compare && version.parentId ? {
    parent: api.version(ui.compare.parentVersionId),
    child: api.version(ui.compare.childVersionId),
  } : null;

  const main = el('div', { class: 'creative-view' },
    header,
    compare ? compareBar(compare, ui) : null,
    el('div', { class: 'stage-row' },
      el('div', { class: 'player-column' },
        el('div', { class: 'player-wrap', id: 'player-wrap' },
          el('canvas', { id: 'player-canvas', width: 216, height: 384 }),
          el('div', { class: `safe-overlay ${playback.safe ? '' : 'hidden'}` },
            el('div', { class: 'safe-line top' }),
            el('div', { class: 'safe-line bottom' }),
            el('div', { class: 'safe-label' }, '字幕安全区'),
          ),
          el('div', { class: 'shot-tag js-shot-tag' }, activeShot ? `SHOT ${String(activeShot.no).padStart(2, '0')} · ${activeShot.size}` : ''),
          el('div', { class: 'subtitle js-subtitle' }),
          el('div', { class: 'mock-tag' }, '原型像素预演'),
        ),
        transport(display, activeShot, ui),
      ),
      shotStrip(display, activeShot, version, ui),
    ),
    el('div', { class: 'timeline-wrap' },
      el('div', { class: 'timeline-head' },
        el('span', { class: 'timeline-title' }, '镜头时间轴'),
        el('span', { class: 'timeline-time js-time-head' }, `${fmtTime(playback.time)} / ${fmtTime(display.total)}`),
        el('div', { class: 'timeline-actions' },
          chip(`${display.shots.length} 镜`, 'muted'),
          chip('台词按说话方式着色', 'muted'),
          btn('放大', { variant: 'ghost', size: 'small', iconName: 'expand', action: 'toggle-safe', title: '切换安全区参考线' }),
        ),
      ),
      timeline(display, { mode: 'preview', activeShotId: activeShot?.id, showSubtitles: playback.showSubtitles }),
    ),
  );
  wireTimeline(main, display);
  wireReworkPreview(main, display, activeShot, version);
  wirePlayback(main, display);

  return {
    main,
    inspector: renderInspector(ctx, ui, display, activeShot, compare),
  };
}

function transport(plan, shot, ui) {
  return el('div', { class: 'transport' },
    btn('', { variant: 'ghost', size: 'small', action: 'jump-shot', data: { index: 0 }, iconName: 'stepBack', title: '回到第 1 镜' }),
    btn('', { variant: 'ghost', size: 'small', action: 'step-back', iconName: 'stepBack', title: '后退 1 帧（←）' }),
    el('button', { class: 'tbtn play', type: 'button', 'data-action': 'play-pause', title: '播放 / 暂停（Space）' },
      el('span', { 'data-play-icon': '', style: { display: 'flex' } }, icon(playback.playing ? 'pause' : 'play', 14)),
    ),
    btn('', { variant: 'ghost', size: 'small', action: 'step-fwd', iconName: 'stepFwd', title: '前进 1 帧（→）' }),
    el('div', { class: 'time' }, el('span', { class: 'js-time-current' }, fmtTime(playback.time)), ' / ', el('span', { class: 'total' }, fmtTime(plan.total))),
    el('div', { class: 'spacer' }),
    btn('', { variant: 'ghost', size: 'small', action: 'toggle-loop', iconName: 'loop', title: '循环播放' }),
    btn('', { variant: 'ghost', size: 'small', action: 'toggle-subs', iconName: 'subtitles', title: '字幕显示（S）' }),
    btn('', { variant: 'ghost', size: 'small', action: 'toggle-safe', iconName: 'safe', title: '安全区（G）' }),
  );
}

function shotStrip(plan, activeShot, version, ui) {
  return el('aside', { class: 'shot-strip' },
    el('div', { class: 'strip-head' },
      el('span', { class: 'panel-label' }, '镜头条'),
      el('span', { class: 'grow' }),
      chip(version.rework ? '子版本' : '方案', version.rework ? 'violet' : 'muted'),
    ),
    el('div', { class: 'shot-list' },
      ...plan.shots.map(shot => el('button', {
        class: `shot-item ${shot.id === activeShot?.id ? 'active' : ''} js-shot-item`,
        type: 'button', 'data-action': 'select-shot', 'data-shot-id': shot.id, 'data-time': shot.start.toFixed(2),
      },
        el('div', { class: 'shot-thumb' }, shotThumb(plan, shot)),
        el('div', { class: 'shot-meta' },
          el('div', { class: 'shot-no' }, `SHOT ${String(shot.no).padStart(2, '0')} · ${shot.duration.toFixed(1)}s`),
          el('div', { class: 'shot-name' }, shot.title),
          el('div', { class: 'shot-spec' }, `${shot.size} · ${shot.movement}`),
          el('div', { class: 'shot-intent' }, shot.intent),
        ),
      )),
    ),
    el('div', { class: 'storyboard-summary' },
      el('span', {}, `${plan.shots.length} 个镜头`),
      el('span', {}, `${plan.total.toFixed(1)}s`),
    ),
  );
}

function compareBar(compare, ui) {
  const side = ui.compareSide || 'after';
  const parent = compare.parent;
  const child = compare.child;
  const scope = child?.reworkScope || child?.rework;
  const from = scope?.from ?? 0;
  const to = scope?.to ?? 0;
  const earlier = scope?.earlier ? '，看守提前入画' : '';
  const beforeText = `父版本：镜头 ${String(scope?.shotNo || 3).padStart(2, '0')} · ${from.toFixed(1)} 秒`;
  const afterText = `子版本：镜头 ${String(scope?.shotNo || 3).padStart(2, '0')} · ${to.toFixed(1)} 秒${earlier}`;
  return el('div', { class: 'compare-bar' },
    el('div', { class: 'cb-label' }, icon('layers', 13), '镜头级对比'),
    el('div', { class: 'segmented' },
      el('button', { class: side === 'before' ? 'active' : '', type: 'button', 'data-action': 'compare-side', 'data-side': 'before' }, `修改前 · ${parent?.label}`),
      el('button', { class: side === 'after' ? 'active' : '', type: 'button', 'data-action': 'compare-side', 'data-side': 'after' }, `修改后 · ${child?.label}`),
    ),
    el('div', { class: 'cb-sum' }, side === 'before' ? beforeText : afterText),
    el('div', { class: 'cb-actions' },
      btn('保留子版本', { variant: 'primary', size: 'small', action: 'accept-child', data: { versionId: child?.id } }),
      btn('继续修改', { variant: 'secondary', size: 'small', action: 'focus-rework' }),
      btn('回到父版本', { variant: 'ghost', size: 'small', action: 'back-parent', data: { versionId: child?.id } }),
    ),
  );
}

function noPlanState(ctx) {
  const { version, script, task } = ctx;
  const running = task && ['running', 'queued'].includes(task.status);
  if (running) {
    return el('div', { class: 'empty-canvas' },
      el('div', { style: { width: '520px', maxWidth: '90%' } },
        statePanel({
          kind: 'long', title: 'AI 导演正在准备方案', iconName: 'clock',
          what: '正在读剧本、查资产、编排镜头。方案完成后，这里会出现 9:16 预演和时间轴。',
          impact: '可以先去剧本页继续修改，或打开任务看每个阶段。',
          actions: [
            btn('查看导演任务', { variant: 'primary', action: 'nav-view', data: { view: 'director' } }),
            btn('打开剧本', { variant: 'secondary', action: 'nav-view', data: { view: 'script' } }),
          ],
        }),
      ),
    );
  }
  return el('div', { class: 'empty-canvas' },
    el('div', { style: { width: '560px', maxWidth: '90%' } },
      statePanel({
        kind: 'empty', title: '这个版本还没有导演方案', iconName: 'layers',
        what: script?.lines?.length
          ? `剧本已有 ${script.lines.length} 句内容。交给 AI 导演后，会得到分镜、角色、场景与预演。`
          : '先写剧本，或给一个创作方向。',
        impact: '没有方案时不会生成成片，也不会启动正式生产。',
        actions: [
          btn('提交 AI 导演', { variant: 'primary', action: 'submit-director' }),
          btn('打开剧本', { variant: 'secondary', action: 'nav-view', data: { view: 'script' } }),
        ],
      }),
    ),
  );
}

function renderInspector(ctx, ui, display, activeShot, compare) {
  const tab = ui.inspectorTab || 'notes';
  const tabs = [
    { id: 'notes', label: '导演笔记' },
    { id: 'shot', label: '镜头属性' },
    { id: 'review', label: '审核' },
  ];
  return el('div', { class: 'inspector' },
    el('div', { class: 'inspector-head' },
      ...tabs.map(item => el('button', {
        class: `inspector-tab ${tab === item.id ? 'active' : ''}`, type: 'button',
        'data-action': 'set-inspector-tab', 'data-tab': item.id,
      }, item.label)),
      el('span', { class: 'grow' }),
      btn('', { variant: 'ghost', size: 'small', action: 'open-guide', iconName: 'info', title: '验收导览' }),
    ),
    el('div', { class: 'inspector-body' },
      tab === 'notes' ? notesBody(ctx, display, compare) : tab === 'shot' ? shotBody(ctx, display, activeShot, compare) : reviewBody(ctx, ui),
      el('div', { style: { marginTop: '16px' } },
        sectionHead('版本'),
        versionTree(api.project(ctx.project.id), ctx.version.id),
      ),
    ),
  );
}

function notesBody(ctx, plan, compare) {
  const { version, project, policy } = ctx;
  return el('div', {},
    el('div', { class: 'inspector-section' },
      el('h4', {}, '导演一句话'),
      el('div', { class: 'body-text' }, plan.logline || '—'),
    ),
    el('div', { class: 'inspector-section' },
      el('h4', {}, '叙事节拍'),
      el('div', { class: 'beats' }, ...(plan.beats || []).map(beat => el('div', { class: 'beat' }, el('b', {}, beat.label), el('span', {}, beat.text)))),
    ),
    el('div', { class: 'inspector-section' },
      el('h4', {}, '导演说明'),
      el('div', { class: 'note-card accent' }, plan.directorNotes || '—'),
    ),
    (plan.questions || []).length ? el('div', { class: 'inspector-section' },
      el('h4', {}, '需要你确认'),
      el('div', { class: 'question-list' }, ...plan.questions.map((question, index) => el('div', { class: 'question-item' }, el('span', { class: 'q-no' }, `Q${index + 1}`), el('span', {}, question)))),
    ) : null,
    (plan.risks || []).length ? el('div', { class: 'inspector-section' },
      el('h4', {}, 'AI 看到的风险'),
      ...plan.risks.map(risk => el('div', { class: 'risk-item' }, icon('alert', 12), el('span', {}, risk))),
    ) : null,
    el('div', { class: 'inspector-section' },
      el('h4', {}, '选用的资产'),
      el('div', { class: 'asset-chip-row' }, ...(plan.assetRefs || []).slice(0, 4).map(ref => {
        const asset = api.asset(ref.id);
        return asset ? assetChip(asset, ref.why) : null;
      })),
    ),
    el('div', { class: 'inspector-section' },
      el('div', { class: 'spread' },
        chip(`字幕：${policyLabel(policy.mode)}`, 'accent'),
        chip(`${statsFor(plan, policy).required} 条必出`, 'muted'),
      ),
      el('div', { class: 'hint', style: { marginTop: '5px' } }, policy.rationale),
    ),
    plan.status === 'draft' ? el('div', { class: 'inspector-section', style: { marginTop: '4px' } },
      btn('确认方案', { variant: 'primary', action: 'confirm-plan', data: { versionId: version.id }, iconName: 'check' }),
      el('div', { class: 'hint', style: { marginTop: '4px' } }, '确认后才能进入正式生产。'),
    ) : null,
    plan.status === 'approved' && version.status === 'approved' ? el('div', { class: 'inspector-section', style: { marginTop: '4px' } },
      el('div', { class: 'row', style: { gap: '6px' } },
        btn('开始正式生产', { variant: 'primary', action: 'production-start', data: { versionId: version.id }, iconName: 'play' }),
      ),
      el('div', { class: 'hint', style: { marginTop: '4px' } }, '正式生产会生成成片；完成后进入人工审片。'),
    ) : null,
    compare ? el('div', { class: 'inspector-section' },
      el('h4', {}, '对比摘要'),
      diffSummary(plan),
      el('div', { class: 'row', style: { gap: '5px', marginTop: '7px' } },
        btn('保留子版本', { variant: 'primary', size: 'small', action: 'accept-child', data: { versionId: version.id } }),
        btn('回到父版本', { variant: 'secondary', size: 'small', action: 'back-parent', data: { versionId: version.id } }),
      ),
    ) : null,
  );
}

function diffSummary(plan) {
  const scope = plan.reworkScope;
  if (!scope) return el('div', { class: 'hint' }, '没有返工范围信息。');
  return el('div', { class: 'scope-preview' },
    ...(scope.affected || []).map(text => el('div', { class: 'scope-row' }, el('span', {}, text))),
    el('div', { class: 'scope-note' }, scope.note || '父版本保持不变。'),
  );
}

function shotBody(ctx, plan, shot, compare) {
  if (!shot) return statePanel({ kind: 'empty', title: '还没有选择镜头', what: '在镜头条或时间轴里点一个镜头。' });
  const lines = planLinesForShot(plan, shot.id);
  const events = planEventsForShot(plan, shot.id);
  const isChild = !!ctx.version.rework;
  return el('div', {},
    el('div', { class: 'inspector-section' },
      el('div', { class: 'spread' },
        el('div', { class: 'row' }, chip(`SHOT ${String(shot.no).padStart(2, '0')}`, 'accent'), el('strong', { style: { fontSize: '12px' } }, shot.title)),
        el('span', { class: 'mono small muted' }, `${shot.start.toFixed(1)}–${shot.end.toFixed(1)}s`),
      ),
      el('div', { class: 'kv', style: { marginTop: '7px' } },
        el('dt', {}, '时长'), el('dd', { class: 'mono' }, `${shot.duration.toFixed(1)} 秒`),
        el('dt', {}, '景别 / 角度'), el('dd', {}, `${shot.size} · ${shot.angle}`),
        el('dt', {}, '机位运动'), el('dd', {}, shot.movement),
        el('dt', {}, '画面意图'), el('dd', {}, shot.intent),
      ),
    ),
    el('div', { class: 'inspector-section' },
      el('h4', {}, '画面'),
      el('div', { class: 'body-text' }, shot.description || '—'),
    ),
    events.length ? el('div', { class: 'inspector-section' },
      el('h4', {}, '事件'),
      ...events.map(event => el('div', { class: 'row', style: { marginBottom: '4px' } },
        chip(fmtTime(event.start), 'muted'), el('span', { class: 'small muted' }, event.label),
      )),
    ) : null,
    el('div', { class: 'inspector-section' },
      el('h4', {}, '台词与声音'),
      ...(lines.length ? lines.map(line => el('div', { class: 'line-readout' },
        el('div', { class: 'row' },
          chip(kindLabel(line.kind), line.kind === 'action_sync' ? 'ok' : line.kind === 'designed_pause' ? 'violet' : 'muted'),
          el('span', { class: 'small muted grow' }, line.speaker),
          line.kind !== 'designed_pause' ? chip(line.subtitleRequired ? '必出字幕' : '按策略', line.subtitleRequired ? 'accent' : 'muted') : null,
        ),
        el('div', { class: 'body-text', style: { marginTop: '3px' } }, line.kind === 'designed_pause' ? `留白 ${line.pauseDuration}s：${line.pauseReason}` : line.text),
        el('div', { class: 'hint' }, anchorLabel(plan, line)),
      )) : el('div', { class: 'hint' }, '这个镜头没有台词，靠画面和音效承担。')),
    ),
    (shot.assets || []).length ? el('div', { class: 'inspector-section' },
      el('h4', {}, '本镜资产'),
      el('div', { class: 'asset-chip-row' }, ...shot.assets.map(id => api.asset(id)).filter(Boolean).map(asset => assetChip(asset))),
    ) : null,
    shot.continuity ? el('div', { class: 'inspector-section' },
      el('h4', {}, '连续性'),
      el('div', { class: 'note-card' }, shot.continuity),
    ) : null,
    !isChild && !compare ? el('div', { class: 'inspector-section' },
      el('div', { class: 'rework-box' },
        el('div', { class: 'rb-head' }, icon('spark', 13), el('span', { class: 'block-title' }, '镜头级返工'), el('span', { class: 'grow' }), chip('只改这一镜', 'violet')),
        el('div', { class: 'rb-body' },
          el('textarea', { class: 'rework-input', id: 'rework-input', rows: 3, placeholder: '用一句话说明怎么改。例如：第三个镜头节奏太慢，将角色走向门口的过程缩短，并让另外一个角色提前进入画面。' }),
          el('div', { class: 'row', style: { gap: '4px', marginTop: '6px', flexWrap: 'wrap' } },
            ...['节奏太慢，缩短行走过程，让另一个角色提前入画', '结尾多留半秒，接信动作放慢', '雾压暗一点，让灯更亮'].map(text => el('button', {
              class: 'idea-chip', type: 'button', 'data-example': text,
            }, text)),
          ),
          el('div', { id: 'scope-preview', style: { marginTop: '7px' } },
            el('div', { class: 'scope-note' }, '写一句修改意见后，这里会显示返工范围。不会重新生成整部作品。'),
          ),
          el('div', { class: 'row', style: { marginTop: '8px', gap: '6px' } },
            btn('提交返工', { variant: 'primary', action: 'submit-rework', data: { versionId: ctx.version.id, shotId: shot.id }, iconName: 'spark' }),
            el('span', { class: 'hint' }, '创建子版本，父版本保留'),
          ),
        ),
      ),
    ) : null,
    isChild ? el('div', { class: 'inspector-section' },
      el('div', { class: 'reserved-banner' }, icon('history', 13), el('div', {}, `这是 ${ctx.version.label} 镜头返工子版本。父版本 ${ctx.version.parentId ? api.version(ctx.version.parentId)?.label : '—'} 的预演仍可切换查看。`)),
      btn('回到父版本看对比', { variant: 'secondary', size: 'small', action: 'back-parent', data: { versionId: ctx.version.id } }),
    ) : null,
    el('details', { class: 'advanced-box' },
      el('summary', { class: 'advanced-toggle' }, '高级详情（draft 字段）'),
      el('pre', {}, JSON.stringify({
        shot_id: shot.id, duration: shot.duration, start: Number(shot.start.toFixed(2)),
        camera: shot.camera, blocking: shot.blocking,
        line_kinds: lines.map(line => ({ line_id: line.id, kind: line.kind, anchor: line.kind === 'action_sync' ? { event_id: line.eventId } : { shot_id: line.shotId, at: line.at }, subtitle_required: line.subtitleRequired })),
      }, null, 2)),
    ),
  );
}

function anchorLabel(plan, line) {
  if (line.kind === 'action_sync') {
    const event = plan.events.find(item => item.id === line.eventId);
    return `对齐事件：${event?.label || '未绑定'}${event ? ` · ${fmtTime(event.start)}` : ''}`;
  }
  if (line.kind === 'designed_pause') return `设计留白 ${line.pauseDuration}s · ${line.pauseReason || ''}`;
  const shot = plan.shots.find(item => item.id === line.shotId);
  return `对齐：${shot ? `镜头 ${String(shot.no).padStart(2, '0')}` : '未分配'} · ${fmtTime(line.start)}`;
}

function reviewBody(ctx, ui) {
  const { version, review } = ctx;
  if (!review) {
    return el('div', { class: 'inspector-section' },
      statePanel({
        kind: 'empty', title: '还没有成片可审', iconName: 'info',
        what: '审片在正式生产完成后开始。预演只能看画面与节奏，不代表成片通过。',
        impact: '现在可以继续改镜头，或先开始正式生产。',
        actions: version.status === 'approved'
          ? [btn('开始正式生产', { variant: 'primary', size: 'small', action: 'production-start', data: { versionId: version.id } })]
          : [btn('查看导演方案', { variant: 'secondary', size: 'small', action: 'nav-view', data: { view: 'director' } })],
      }),
    );
  }
  return el('div', {},
    el('div', { class: 'review-status-grid' },
      statusCard('技术质检', review.techStatus === 'pass' ? '通过' : '未通过', review.techStatus === 'pass' ? 'ok' : 'danger', '文件、帧率、音画、必出字幕'),
      statusCard('艺术评审', review.artStatus === 'blocked' ? '未执行' : review.artStatus === 'pass' ? '通过' : '待定', 'warn', review.artStatus === 'blocked' ? '未配置视觉评审模型' : '人工判断优先'),
      statusCard('人工终审', review.humanStatus === 'approved' ? '已通过' : review.humanStatus === 'rejected' ? '已驳回' : '待你确认', review.humanStatus === 'approved' ? 'ok' : 'warn', '唯一可以给出“通过”的角色'),
      statusCard('审片意见', `${review.comments?.length || 0} 条`, 'muted', '按时间点挂载'),
    ),
    el('div', { class: 'hint', style: { marginBottom: '8px' } }, '技术通过不等于艺术通过；艺术评审未执行时，不会显示为通过。'),
    btn('进入审片工作台', { variant: 'primary', size: 'small', action: 'nav-view', data: { view: 'review' } }),
  );
}

function statusCard(label, value, tone, note) {
  return el('div', { class: `status-card ${tone}` },
    el('div', { class: 'sc-label' }, label),
    el('div', { class: 'sc-value' }, value),
    el('div', { class: 'sc-note' }, note),
  );
}

/* ----------------------------- 交互绑定 ----------------------------- */

function wireTimeline(main, plan) {
  const tracks = main.querySelector('.tracks');
  if (!tracks) return;
  let dragging = false;
  const seekFrom = event => {
    const rect = tracks.getBoundingClientRect();
    const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const time = ratio * plan.total;
    seekTo(time);
    const playhead = tracks.querySelector('.js-playhead');
    if (playhead) playhead.style.left = `${ratio * 100}%`;
    const head = main.querySelector('.js-time-head');
    if (head) head.textContent = `${fmtTime(time)} / ${fmtTime(plan.total)}`;
  };
  tracks.addEventListener('pointerdown', event => {
    if (event.target.closest('[data-action]')) return;
    dragging = true;
    tracks.setPointerCapture?.(event.pointerId);
    seekFrom(event);
  });
  tracks.addEventListener('pointermove', event => {
    if (dragging) seekFrom(event);
  });
  tracks.addEventListener('pointerup', event => {
    if (!dragging) return;
    dragging = false;
    const shot = selectedShot(plan, null, playback.time);
    if (shot) updateActiveTab({ shotId: shot.id });
  });
  tracks.addEventListener('pointercancel', () => { dragging = false; });
}

function wireReworkPreview(main, plan, shot, version) {
  const input = main.querySelector('#rework-input');
  const preview = main.querySelector('#scope-preview');
  if (!input || !preview || !shot) return;
  const render = () => {
    const text = input.value.trim();
    if (!text) {
      preview.innerHTML = '<div class="scope-note">写一句修改意见后，这里会显示返工范围。不会重新生成整部作品。</div>';
      return;
    }
    const scope = analyzeRework(plan, shot, text);
    preview.innerHTML = '';
    preview.append(
      el('div', { class: 'scope-row' }, el('span', {}, `目标 · 镜头 ${String(shot.no).padStart(2, '0')}《${shot.title}》`), el('span', { class: 'delta' }, `${scope.from.toFixed(1)}→${scope.to.toFixed(1)}s`)),
      el('div', { class: 'scope-row' }, el('span', {}, `受影响的台词 ${scope.affectedLines} 条 · 后续镜头 ${scope.laterShots.length} 个`)),
      el('div', { class: 'scope-row' }, el('span', {}, '创建子版本'), el('span', { class: 'delta' }, `${version.label}.1`)),
      el('div', { class: 'scope-note' }, '父版本与其余镜头保持不变；只重编目标镜头与相关锚点。'),
    );
  };
  input.addEventListener('input', render);
  main.querySelectorAll('[data-example]').forEach(button => {
    button.addEventListener('click', () => {
      input.value = button.dataset.example;
      input.focus();
      render();
    });
  });
}

function wirePlayback(main, plan) {
  // 播放按钮状态由主循环维护；这里只处理画布上下文初始化
  const canvas = main.querySelector('#player-canvas');
  if (canvas && !playback.planId) {
    playback.planId = plan.id;
    playback.time = 0;
  }
}
