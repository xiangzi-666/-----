/* 导演方案：真实业务阶段、分镜、表演计划、可执行性检查与确认。 */
import { el, icon, fmtTime, kindLabel, policyLabel, statusLabel } from '../util.js';
import { api } from '../store.js';
import { activeContext, statsFor, scenesForPlan } from '../viewmodel.js';
import { taskProgress, currentStage } from '../engine.js';
import {
  btn, chip, statusChip, wsHeader, versionButton, versionTree, statePanel,
  shotThumb, assetChip, assetThumb, sectionHead, advancedBox,
} from '../components.js';

export function renderDirector(ctx, ui) {
  const { project, version, plan, task, policy, script } = ctx;
  if (!project || !version) {
    return { main: statePanel({ kind: 'empty', title: '没有打开的作品' }), inspector: null };
  }
  const header = wsHeader({
    crumbs: [
      { label: project.name, action: 'open-project', data: { 'project-id': project.id } },
      { label: `创作版本 ${version.label}`, action: 'version-menu' },
      { label: '导演方案' },
    ],
    title: plan ? `${plan.title}` : '导演工作台',
    sub: plan ? `${plan.shots.length} 个镜头 · ${plan.total?.toFixed(1) || '—'} 秒 · ${plan.fps || 30}fps` : '从剧本到可执行的演出方案',
    chips: [statusChip(version.status), plan ? chip(plan.status === 'approved' ? '方案已确认' : '方案待确认', plan.status === 'approved' ? 'ok' : 'warn') : null, chip(policyLabel(policy.mode), 'accent')],
    actions: [
      versionButton(version, project),
      btn('剧本', { variant: 'secondary', size: 'small', action: 'nav-view', data: { view: 'script' } }),
      plan ? btn('打开预演', { variant: 'primary', size: 'small', action: 'nav-view', data: { view: 'creative' }, iconName: 'play' }) : null,
    ],
  });

  if (!plan) {
    return {
      main: el('div', { class: 'director-view' }, header, emptyDirector(ctx)),
      inspector: noPlanInspector(ctx),
    };
  }

  const stats = statsFor(plan, policy);
  const characters = [...new Set(plan.shots.flatMap(shot => shot.characters || []))].map(id => api.asset(`character/${id}@1`)).filter(Boolean);
  const sceneIds = [...new Set(plan.shots.map(shot => shot.sceneKey || plan.sceneKey))];
  const scenes = sceneIds.map(key => Object.values(api.state?.assets || {}).find(asset => asset.kind === 'scene' && asset.sprite === key)).filter(Boolean);
  const props = (plan.assetRefs || []).map(ref => api.asset(ref.id)).filter(asset => asset?.kind === 'prop' || asset?.kind === 'effect');
  const main = el('div', { class: 'director-view' },
    header,
    directorRail(task, plan),
    el('div', { class: 'treatment-hero' },
      el('div', { class: 'th-main' },
        el('div', { class: 'th-eyebrow' }, '导演方案 · 可编辑'),
        el('h2', {}, plan.logline || '—'),
        el('div', { class: 'th-notes' }, plan.directorNotes || ''),
      ),
      el('div', { class: 'th-stats' },
        stat(`${plan.shots.length}`, '镜头'),
        stat(`${(plan.total || 0).toFixed(1)}s`, '总时长'),
        stat(`${stats.required}`, '必出字幕'),
        stat(`${plan.events?.length || 0}`, '事件锚点'),
      ),
    ),
    el('div', { class: 'treatment-grid' },
      el('div', { class: 'treatment-left' },
        el('div', { class: 'section-block' },
          sectionHead('叙事节拍'),
          el('div', { class: 'beats' }, ...(plan.beats || []).map((beat, index) => el('div', { class: 'beat' },
            el('div', { class: 'beat-no' }, `0${index + 1}`),
            el('div', {}, el('div', { class: 'beat-label' }, beat.label), el('div', { class: 'beat-text' }, beat.text)),
          ))),
        ),
        el('div', { class: 'section-block' },
          el('div', { class: 'spread' }, sectionHead('分镜板'), chip('点击镜头进入预演', 'muted')),
          el('div', { class: 'storyboard-grid' },
            ...plan.shots.map(shot => el('button', {
              class: 'story-card', type: 'button',
              'data-action': 'select-shot', 'data-shot-id': shot.id, 'data-time': shot.start.toFixed(2), 'data-open': 'true',
            },
              el('div', { class: 'story-thumb' }, shotThumb(plan, shot)),
              el('div', { class: 'story-body' },
                el('div', { class: 'story-top' }, el('span', { class: 'story-no' }, `SHOT ${String(shot.no).padStart(2, '0')}`), el('span', { class: 'mono small muted' }, `${shot.duration.toFixed(1)}s`)),
                el('div', { class: 'story-title' }, shot.title),
                el('div', { class: 'story-spec' }, `${shot.size} · ${shot.angle} · ${shot.movement}`),
                el('div', { class: 'story-intent' }, shot.intent),
                el('div', { class: 'story-counts' },
                  chip(`${plan.lines.filter(line => line.shotId === shot.id).length} 句`, 'muted'),
                  chip(`${plan.events.filter(event => event.shotId === shot.id).length} 事件`, 'muted'),
                ),
              ),
            )),
          ),
        ),
        el('div', { class: 'section-block' },
          sectionHead('演出计划'),
          el('div', { class: 'performance-table' },
            el('div', { class: 'perf-head' },
              el('span', {}, '镜头'), el('span', {}, '表演与动作'), el('span', {}, '台词锚点'), el('span', {}, '字幕'),
            ),
            ...plan.shots.map(shot => {
              const lines = plan.lines.filter(line => line.shotId === shot.id);
              const events = plan.events.filter(event => event.shotId === shot.id);
              return el('div', { class: 'perf-row' },
                el('span', { class: 'mono' }, `S${String(shot.no).padStart(2, '0')}`),
                el('span', {}, events.length ? events.map(event => event.label).join(' / ') : shot.blocking ? Object.entries(shot.blocking).map(([who, data]) => `${who} ${data.enterAt === 0 ? '在画内' : `第 ${data.enterAt}s 入画`}`).join('；') : '场面调度'),
                el('span', {}, lines.length ? lines.map(line => kindLabel(line.kind)).join(' / ') : '无台词'),
                el('span', {}, `${lines.filter(line => line.subtitleRequired).length} 必出 / ${lines.filter(line => !line.subtitleRequired).length} 可选`),
              );
            }),
          ),
        ),
      ),
      el('aside', { class: 'treatment-side' },
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '可执行性自检'), chip('AI 预检', 'muted')),
          checkRow('画幅与安全区', '9:16 · 字幕避开底 12%', true),
          checkRow('台词锚点', `${plan.lines.filter(line => line.kind === 'action_sync').length} 句对齐事件`, plan.lines.filter(line => line.kind === 'action_sync').every(line => line.eventId)),
          checkRow('必出字幕', `${stats.required} 条由技术质检核对`, true),
          checkRow('角色动作', characters.some(asset => asset.status === 'gap') ? '有 1 个角色缺动作' : '全部命中', !characters.some(asset => asset.status === 'gap')),
          checkRow('接触点', plan.shots.some(shot => shot.continuity?.includes('递')) ? '递物接触需人工确认' : '无高风险接触', !plan.shots.some(shot => shot.continuity?.includes('递'))),
          el('div', { class: 'hint', style: { marginTop: '6px' } }, '自检不是通过；真正的技术质检在正式生产后。'),
        ),
        characters.length ? el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '角色'), chip(`${characters.length}`, 'muted')),
          el('div', { class: 'mini-assets' }, ...characters.map(asset => el('div', { class: 'mini-asset' },
            el('div', { class: 'ma-thumb' }, assetThumb(asset)),
            el('div', {}, el('div', { class: 'ma-name' }, asset.name), el('div', { class: 'ma-sub' }, `${asset.actions.length} 个动作 · ${asset.status === 'gap' ? '有缺口' : '可用'}`)),
          ))),
        ) : null,
        scenes.length ? el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '场景'), chip(`${scenes.length}`, 'muted')),
          el('div', { class: 'mini-assets' }, ...scenes.map(asset => el('div', { class: 'mini-asset' },
            el('div', { class: 'ma-thumb wide' }, assetThumb(asset)),
            el('div', {}, el('div', { class: 'ma-name' }, asset.name), el('div', { class: 'ma-sub' }, asset.desc)),
          ))),
        ) : null,
        props.length ? el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '关键道具'), chip(`${props.length}`, 'muted')),
          el('div', { class: 'asset-chip-row' }, ...props.map(asset => assetChip(asset))),
        ) : null,
        (plan.risks || []).length ? el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, 'AI 看到的风险'), chip('需要你判断', 'warn')),
          ...plan.risks.map(risk => el('div', { class: 'risk-item' }, icon('alert', 12), el('span', {}, risk))),
        ) : null,
        (plan.questions || []).length ? el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '需要你确认'), chip(`${plan.questions.length}`, 'accent')),
          ...plan.questions.map((question, index) => el('div', { class: 'question-item' }, el('span', { class: 'q-no' }, `Q${index + 1}`), el('span', {}, question))),
        ) : null,
        el('div', { class: 'side-block sticky-actions' },
          plan.status === 'draft' ? btn('确认方案，进入预演', { variant: 'primary', action: 'confirm-plan', data: { versionId: version.id }, iconName: 'check' }) : null,
          plan.status === 'approved' ? btn('开始正式生产', { variant: 'primary', action: 'production-start', data: { versionId: version.id }, iconName: 'play' }) : null,
          btn('打开预演', { variant: 'secondary', action: 'nav-view', data: { view: 'creative' }, iconName: 'play' }),
          plan.dslSha ? el('div', { class: 'hint mono' }, `DSL ${plan.dslSha}`) : null,
        ),
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '版本')),
          versionTree(project, version.id),
        ),
      ),
    ),
  );
  return { main, inspector: null };
}

function stat(value, label) {
  return el('div', { class: 'th-stat' }, el('div', { class: 'ts-value' }, value), el('div', { class: 'ts-label' }, label));
}

function checkRow(label, value, ok) {
  return el('div', { class: 'check-row' },
    el('span', { class: `check-dot ${ok ? 'ok' : 'warn'}` }, ok ? '✓' : '!'),
    el('span', { class: 'ck-name' }, label),
    el('span', { class: 'ck-value' }, value),
  );
}

function directorRail(task, plan) {
  const stages = task?.stages || [
    { key: 'read', label: '读剧本与创作约束', status: 'done' },
    { key: 'reference', label: '检索导演知识', status: 'done' },
    { key: 'assets', label: '查可用资产', status: 'done' },
    { key: 'engine', label: '核对引擎能力', status: 'done' },
    { key: 'board', label: '设计分镜', status: 'done' },
    { key: 'performance', label: '编排表演与事件', status: 'done' },
    { key: 'assembly', label: '装配镜头与时间轴', status: 'done' },
    { key: 'validate', label: '校验可执行性', status: 'done' },
    { key: 'preview', label: '编译并生成预演', status: 'done' },
  ];
  const done = task ? task.status === 'done' : true;
  return el('div', { class: 'director-rail' },
    el('div', { class: 'rail-label' }, plan ? icon('check', 13) : icon('clock', 13), plan ? '导演链路已完成' : '导演链路'),
    el('div', { class: 'rail-stages' },
      ...stages.map((stage, index) => el('div', { class: `rail-stage ${done || stage.status === 'done' ? 'done' : stage.status === 'running' ? 'running' : ''}` },
        el('span', { class: 'rs-no' }, String(index + 1).padStart(2, '0')),
        el('span', {}, stage.label),
      )),
    ),
    task ? el('span', { class: 'rail-task' }, `${task.title} · ${statusLabel(task.status)}`) : null,
  );
}

function emptyDirector(ctx) {
  const { project, script, task } = ctx;
  if (task && ['running', 'queued'].includes(task.status)) {
    return el('div', { class: 'director-empty director-loading' },
      el('div', { class: 'monitor-card' },
        el('div', { class: 'monitor-head' },
          el('div', {}, el('div', { class: 'monitor-title' }, task.title), el('div', { class: 'hint' }, `${task.stages[0]?.label || '准备'} → ${task.stages[task.stages.length - 1]?.label || '预演'}`)),
          btn('取消', { variant: 'danger', size: 'small', action: 'cancel-task', data: { 'task-id': task.id } }),
        ),
        el('div', { class: 'monitor-progress' }, el('div', { class: 'progress-bar' }, el('i', { style: { width: `${taskProgress(task)}%` }, 'data-task-progress': task.id })), el('span', { class: 'progress-num' }, `${taskProgress(task)}%`)),
        el('div', { class: 'stage-flow' }, ...task.stages.map(stage => el('div', { class: `stage-pill ${stage.status}` },
          el('span', { class: 'stage-pill-dot' }, stage.status === 'done' ? '✓' : stage.status === 'running' ? '·' : ''),
          stage.label,
        ))),
        el('div', { class: 'hint' }, `${currentStage(task)?.detail || '正在推进'}；可以离开此页，任务会在后台继续。`),
      ),
      el('div', { class: 'skeleton-head' },
        el('span', { class: 'block-title' }, '分镜板正在成形'),
        el('span', { class: 'hint' }, '每个镜头都会有画面、景别和一句可执行的动作说明'),
      ),
      el('div', { class: 'storyboard-grid skeleton-grid' },
        ...Array.from({ length: 4 }, (_, index) => el('div', { class: 'sk-card' },
          el('div', { class: 'sk-cover' }, el('span', { class: 'sk-no' }, `SHOT ${String(index + 1).padStart(2, '0')}`)),
          el('div', { class: 'sk-line wide' }),
          el('div', { class: 'sk-line' }),
          el('div', { class: 'sk-line short' }),
        )),
      ),
      el('div', { class: 'monitor-note' },
        icon('info', 14),
        el('div', {}, '导演任务完成后会出现分镜、角色、场景与演出计划。你可以在预演里逐镜检查，再决定是否确认。'),
      ),
    );
  }
  if (task?.error) {
    return el('div', { class: 'director-empty' },
      statePanel({
        kind: 'error', title: task.error.title, what: task.error.what, impact: task.error.impact,
        actions: [btn('重试导演', { variant: 'primary', action: 'retry-task', data: { 'task-id': task.id } }), btn('打开剧本', { variant: 'secondary', action: 'nav-view', data: { view: 'script' } })],
      }),
    );
  }
  return el('div', { class: 'director-empty' },
    el('div', { class: 'empty-director-card' },
      el('div', { class: 'edc-icon' }, icon('layers', 22)),
      el('h2', {}, '把剧本交给 AI 导演'),
      el('p', {}, script?.lines?.length
        ? `当前剧本有 ${script.lines.length} 句。导演会读台词类型、字幕策略与角色，产出分镜、场景、资产和演出计划。`
        : '剧本还没有内容。先写一句，再提交导演。'),
      el('div', { class: 'edc-stages' },
        ...['读剧本', '查资产', '核对引擎', '设计分镜', '编排表演', '装配时间轴', '校验', '预演'].map((text, index) => el('div', { class: 'edc-stage' }, el('span', {}, String(index + 1).padStart(2, '0')), text)),
      ),
      el('div', { class: 'row', style: { gap: '8px' } },
        btn('提交 AI 导演', { variant: 'primary', action: 'submit-director', iconName: 'spark' }),
        btn('打开剧本', { variant: 'secondary', action: 'nav-view', data: { view: 'script' } }),
      ),
      el('div', { class: 'hint', style: { marginTop: '7px' } }, project?.id === 'prj-harbor'
        ? '原型内置《雾港来信》导演样例，可直接体验。'
        : project?.id === 'prj-kite'
          ? '《纸鸢》用于空态与定时策划展示；剧本可编辑，但这个演示项目没有预置导演方案。'
          : '自定义剧本没有预置导演样例，提交后会明确提示原型边界。'),
    ),
  );
}

function noPlanInspector(ctx) {
  return el('div', { class: 'inspector' },
    el('div', { class: 'inspector-head' }, el('span', { class: 'panel-label' }, '导演约束'), el('span', { class: 'grow' })),
    el('div', { class: 'inspector-body' },
      el('div', { class: 'side-block' },
        el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '这个角色会看什么')),
        ...['台词类型：对白 / 旁白 / 动作同步 / 设计留白', '字幕策略：哪些必须有字幕', '角色动作是否够用', '场景层与纵深是否够用', '9:16 安全区与遮挡'].map(text => el('div', { class: 'side-line' }, icon('check', 11), text)),
      ),
      el('div', { class: 'hint' }, '原型不把模型参数暴露给用户；这些约束来自剧本与项目设置。'),
      el('div', { style: { marginTop: '14px' } }, sectionHead('版本'), versionTree(api.project(ctx.project.id), ctx.version.id)),
    ),
  );
}
