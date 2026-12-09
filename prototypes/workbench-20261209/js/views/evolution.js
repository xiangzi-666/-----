/* 能力进化：候选策略对照实验、人工批准与版本回滚（设计预留）。 */
import { el, icon } from '../util.js';
import { btn, chip, statusChip, sectionHead } from '../components.js';

export function renderEvolution() {
  const experiments = [
    { id: 'exp-1', title: '竖屏纵深调度 A/B', candidateA: '前景遮挡 + 角色错层', candidateB: '平面横向调度', metric: '观众在 3 秒内认出主角', status: 'pending', note: '等待人工批准；不会自动切换生产策略。' },
    { id: 'exp-2', title: '字幕策略：必出 vs 全量', candidateA: '仅意图必出', candidateB: '全部语音', metric: '完播率与可读性', status: 'approved', note: '已在《雾港来信》采用 intent_only；仍可回滚。' },
    { id: 'exp-3', title: '配音节奏：快 vs 慢', candidateA: '紧凑 1.0×', candidateB: '留白 0.9×', metric: '情绪落点', status: 'blocked', note: '未配置可对照的配音样本，暂不执行。' },
  ];
  return el('div', { class: 'global-view evolution-view' },
    el('div', { class: 'global-head' },
      el('div', {},
        el('div', { class: 'global-eyebrow' }, '能力进化'),
        el('h1', {}, '创作能力进化'),
        el('p', {}, '把“怎么拍更好”变成可对照、可批准、可回滚的实验，而不是悄悄改提示词。'),
      ),
      el('div', { class: 'global-actions' }, btn('运行诊断', { variant: 'secondary', action: 'nav-view', data: { view: 'diagnostics' } })),
    ),
    el('div', { class: 'reserved-banner' },
      icon('info', 14),
      el('div', {}, '候选实验、自动评估与版本回滚是设计预留。本轮不运行真实实验，也没有自动改写生产策略；所有切换都需要人工批准。'),
    ),
    el('div', { class: 'evolution-layout' },
      el('div', { class: 'evo-main' },
        el('div', { class: 'spread' }, sectionHead('实验队列'), chip('3 个候选 · 1 个待批', 'muted')),
        ...experiments.map(experiment => el('div', { class: 'experiment-card' },
          el('div', { class: 'exp-head' },
            el('div', {}, el('div', { class: 'exp-title' }, experiment.title), el('div', { class: 'hint' }, experiment.metric)),
            statusChip(experiment.status),
          ),
          el('div', { class: 'candidate-grid' },
            candidate('A', experiment.candidateA, experiment.status === 'approved'),
            candidate('B', experiment.candidateB, false),
          ),
          el('div', { class: 'exp-foot' },
            el('span', { class: 'hint grow' }, experiment.note),
            btn('批准 A', { variant: 'primary', size: 'small', disabled: 'disabled', title: '设计预留，待人工在真实实验里批准' }),
            btn('回滚', { variant: 'secondary', size: 'small', disabled: 'disabled' }),
          ),
        )),
      ),
      el('aside', { class: 'evo-side' },
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '当前采用的策略')),
          kv('导演调度', '竖屏三层纵深 · 前景遮挡'),
          kv('字幕', '仅标记必出'),
          kv('配音', '角色声线 + 环境音'),
          kv('像素资产', '人工资产优先，缺口显式失败'),
        ),
        el('div', { class: 'side-block' },
          el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '人工闸门')),
          el('div', { class: 'side-line' }, icon('check', 11), '实验只能提出候选，不能直接上线。'),
          el('div', { class: 'side-line' }, icon('check', 11), '批准记录与回滚点必须可追溯。'),
          el('div', { class: 'side-line' }, icon('check', 11), 'AI 自评不能替代人工批准。'),
        ),
      ),
    ),
  );
}

function candidate(letter, text, active) {
  return el('div', { class: `candidate ${active ? 'active' : ''}` },
    el('div', { class: 'cand-letter' }, letter),
    el('div', { class: 'cand-text' }, text),
    active ? chip('当前采用', 'ok') : chip('候选', 'muted'),
  );
}

function kv(label, value) {
  return el('div', { class: 'kv-row' }, el('span', { class: 'k' }, label), el('span', { class: 'v' }, value));
}
