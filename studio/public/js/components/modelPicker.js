/*
 * 统一模型选择器（Sprint 4.3）
 *
 * 三个使用场景共用同一份交互：
 * - 角色配置：给业务角色选定默认模型与推理强度；
 * - 业务页面（任务级）：跟随全局默认，或为本次任务临时指定；
 * - 目录/诊断：只读展示模型与能力提示。
 *
 * 只展示真实字段：推理强度档位来自模型声明（豆包 CLI 目录 / paramSupport），
 * 未声明就不显示可选项，也不会把 effort 发出去。
 */
import { element, pill } from '../ui.js';

const EFFORT_LABELS = {
  none: '无', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最大',
};

export function effortLabel(level) {
  return EFFORT_LABELS[level] ?? level;
}

export function effortLevels(model) {
  if (!model) return { supported: false, levels: [], defaultLevel: null };
  if (model.efforts && typeof model.efforts === 'object') return model.efforts;
  const doubao = model.doubao ?? {};
  const declared = Array.isArray(model.paramSupport?.efforts)
    ? model.paramSupport.efforts
    : (Array.isArray(doubao.efforts) ? doubao.efforts : []);
  const supported = model.paramSupport?.reasoningEffort === true || declared.length > 0;
  const levels = declared.length ? [...declared] : (supported ? ['low', 'medium', 'high'] : []);
  return {
    supported,
    levels,
    defaultLevel: model.paramSupport?.defaultEffort ?? doubao.defaultEffort ?? levels[0] ?? null,
  };
}

export function capabilityHints(model) {
  const caps = model?.capabilities ?? {};
  const hints = [];
  if (model?.doubao) hints.push('MCP 智能体');
  if (caps.tools === true) hints.push('工具调用');
  if (caps.structuredOutput === true) hints.push('原生结构化');
  if (caps.imageInput === true) hints.push('图片理解');
  if (model?.category === 'tts') hints.push('语音');
  if (!hints.length || (!model?.doubao && caps.tools !== true && caps.imageInput !== true)) hints.push('文本生成');
  return [...new Set(hints)];
}

function availabilityText(model) {
  if (model.available === false) return '目录已下架';
  if (model.enabled === false) return '已停用';
  if (model.providerEnabled === false) return '供应商已停用';
  if (model.pool?.probe?.state === 'fresh') return '能力已实测';
  return '能力待验证';
}

function availabilityTone(model) {
  if (model.available === false || model.enabled === false || model.providerEnabled === false) return 'danger';
  return model.pool?.probe?.state === 'fresh' ? 'ok' : 'warn';
}

function selectable(model) {
  return model.available !== false && model.enabled !== false && model.providerEnabled !== false;
}

/**
 * @param {object} options
 * @param {Array} options.models 模型池（/api/model-pool 的 models）
 * @param {string|null} options.modelId 当前模型
 * @param {string|null} options.effort 当前推理强度
 * @param {boolean} options.allowGlobal 允许「跟随全局默认」（任务级使用）
 * @param {string} options.globalLabel 跟随全局默认时的说明
 * @param {string} options.ariaLabel
 * @param {Function} options.onChange ({modelId, reasoningEffort}) => void
 */
export function createModelPicker({
  models = [], modelId = null, effort = null,
  allowGlobal = false, globalLabel = '', ariaLabel = '选择模型', onChange = null,
} = {}) {
  const state = { modelId, effort, models };

  const search = element('input', { class: 'picker-search', placeholder: '搜索模型 / 供应商', 'aria-label': '搜索模型' });
  const list = element('div', { class: 'picker-list' });
  const pop = element('div', { class: 'picker-pop', hidden: true }, search, list);
  const current = element('span', { class: 'picker-current' });
  const sub = element('span', { class: 'picker-sub' });
  const trigger = element('button', {
    type: 'button', class: 'picker-trigger', 'aria-label': ariaLabel, 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
  }, current, sub, element('span', { class: 'picker-caret' }, '▾'));

  const effortSelect = element('select', { class: 'picker-effort', 'aria-label': '推理强度' });
  const effortNote = element('span', { class: 'picker-effort-note muted' });
  const effortField = element('label', { class: 'field picker-effort-field' }, element('span', {}, '推理强度'), effortSelect, effortNote);

  const node = element('div', { class: 'picker-field' }, trigger, pop, effortField);

  function modelOf(id) {
    return state.models.find(model => model.id === id) ?? null;
  }

  function currentLabel() {
    if (state.modelId) {
      const model = modelOf(state.modelId);
      return model?.displayName ?? model?.providerModelName ?? state.modelId;
    }
    if (allowGlobal) return `跟随全局默认${globalLabel ? `（${globalLabel}）` : ''}`;
    return '未绑定模型';
  }

  function renderEffort() {
    const model = modelOf(state.modelId);
    const info = state.modelId
      ? effortLevels(model)
      : { supported: false, levels: [], defaultLevel: null };
    effortSelect.replaceChildren();
    if (!state.modelId) {
      effortField.dataset.state = 'muted';
      effortSelect.hidden = true;
      effortNote.hidden = false;
      effortNote.textContent = allowGlobal ? '使用角色默认配置的推理强度' : '选择模型后显示可选档位';
      return;
    }
    if (!info.supported) {
      effortField.dataset.state = 'muted';
      effortSelect.hidden = true;
      effortNote.hidden = false;
      effortNote.textContent = '该模型不提供推理强度';
      state.effort = null;
      return;
    }
    effortField.dataset.state = 'ready';
    effortSelect.hidden = false;
    effortNote.hidden = true;
    const levels = info.levels.length ? info.levels : ['low', 'medium', 'high'];
    if (!levels.includes(state.effort)) state.effort = info.defaultLevel && levels.includes(info.defaultLevel) ? info.defaultLevel : levels[0];
    for (const level of levels) {
      effortSelect.append(element('option', { value: level, selected: level === state.effort }, effortLabel(level)));
    }
  }

  function renderTrigger() {
    current.textContent = currentLabel();
    const model = modelOf(state.modelId);
    sub.replaceChildren();
    if (!model) {
      sub.append(allowGlobal ? '角色默认模型 · 本次任务可用临时覆盖' : '尚未选择');
      return;
    }
    sub.append(
      element('span', {}, model.providerName ?? model.provider?.name ?? '供应商未知'),
      element('span', { class: 'picker-dot' }, '·'),
      pill(availabilityText(model), availabilityTone(model)),
    );
  }

  function renderList() {
    const keyword = String(search.value ?? '').trim().toLowerCase();
    const groups = new Map();
    for (const model of state.models) {
      const providerName = model.providerName ?? model.provider?.name ?? '未命名供应商';
      const haystack = `${model.displayName ?? ''} ${model.providerModelName ?? ''} ${providerName} ${model.doubao?.cliModelId ?? ''}`.toLowerCase();
      if (keyword && !haystack.includes(keyword)) continue;
      if (!groups.has(providerName)) groups.set(providerName, []);
      groups.get(providerName).push(model);
    }
    const nodes = [];
    if (allowGlobal) {
      nodes.push(element('button', {
        type: 'button', class: `picker-option${state.modelId ? '' : ' selected'}`, 'data-default': '1',
        onclick: () => choose(null),
      }, element('span', { class: 'picker-option-name' }, '跟随全局默认'), element('span', { class: 'picker-option-meta' }, globalLabel || '使用角色配置')));
    }
    for (const [providerName, items] of groups) {
      nodes.push(element('div', { class: 'picker-group' }, providerName));
      for (const model of items) {
        const disabled = !selectable(model);
        nodes.push(element('button', {
          type: 'button', class: `picker-option${model.id === state.modelId ? ' selected' : ''}${disabled ? ' disabled' : ''}`,
          'data-model': model.id, disabled,
          onclick: () => choose(model.id),
        },
          element('span', { class: 'picker-option-name' }, model.displayName ?? model.providerModelName),
          element('span', { class: 'picker-option-hints' }, ...capabilityHints(model).map(hint => element('span', { class: 'tag' }, hint))),
          element('span', { class: 'picker-option-meta' }, availabilityText(model))));
      }
    }
    if (!groups.size && !allowGlobal) {
      nodes.push(element('div', { class: 'picker-empty' }, '没有匹配的模型'));
    }
    list.replaceChildren(...nodes);
  }

  function close() {
    pop.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }

  function open() {
    pop.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    search.value = '';
    renderList();
    search.focus();
  }

  function choose(nextModelId) {
    state.modelId = nextModelId;
    if (!nextModelId) state.effort = null;
    renderEffort();
    renderTrigger();
    close();
    if (onChange) onChange({ modelId: state.modelId, reasoningEffort: state.effort });
  }

  trigger.addEventListener('click', () => {
    if (pop.hidden) open();
    else close();
  });
  search.addEventListener('input', renderList);
  search.addEventListener('keydown', event => {
    if (event.key === 'Escape') close();
    if (event.key === 'Enter') {
      const first = list.querySelector('.picker-option:not(.disabled)');
      if (first) first.click();
    }
  });
  effortSelect.addEventListener('change', () => {
    state.effort = effortSelect.value;
    if (onChange) onChange({ modelId: state.modelId, reasoningEffort: state.effort });
  });
  document.addEventListener('click', event => {
    if (!node.isConnected) return;
    if (!node.contains(event.target)) close();
  });

  renderTrigger();
  renderEffort();

  return {
    node,
    getValue: () => ({ modelId: state.modelId, reasoningEffort: state.modelId ? state.effort : null }),
    setValue: (nextModelId, nextEffort = null) => {
      state.modelId = nextModelId;
      state.effort = nextEffort;
      renderEffort();
      renderTrigger();
    },
    setModels: (nextModels) => {
      state.models = nextModels;
      renderTrigger();
      renderEffort();
    },
    refresh: () => { renderTrigger(); renderEffort(); },
  };
}
