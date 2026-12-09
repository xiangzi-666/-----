/* 全局素材库：所有项目共用资产与补充能力（设计预留）。 */
import { el, icon } from '../util.js';
import { api } from '../store.js';
import { btn, chip, assetThumb } from '../components.js';

const KIND_NAMES = { character: '角色', scene: '场景', prop: '道具', effect: '效果', expression: '表情' };
const FILTERS = [{ key: 'all', name: '全部' }, ...Object.entries(KIND_NAMES).map(([key, name]) => ({ key, name }))];

export function renderAssetLib(ui) {
  const assets = Object.values(api.state.assets);
  const root = el('div', { class: 'global-view assetlib-view' },
    el('div', { class: 'global-head' },
      el('div', {},
        el('div', { class: 'global-eyebrow' }, '素材库'),
        el('h1', {}, '像素资产'),
        el('p', {}, '角色、场景、道具与效果。每个资产都带动作与分层信息；缺口会直接暴露在导演自检和生产任务里。'),
      ),
      el('div', { class: 'global-actions' },
        btn('查看能力进化', { variant: 'secondary', action: 'nav-view', data: { view: 'evolution' } }),
        btn('AI 像素资产补充', { variant: 'primary', action: 'open-asset-request', iconName: 'spark' }),
      ),
    ),
    el('div', { class: 'reserved-banner' },
      icon('info', 14),
      el('div', {}, 'AI 像素资产补充是设计预留：未来可以按缺口生成候选动作帧，经人工批准后入库。本轮不生成、不训练、不写生产资产库。'),
    ),
    el('div', { class: 'lib-toolbar' },
      el('input', { class: 'input search', id: 'asset-search', placeholder: '搜索资产名、标签或动作…', autocomplete: 'off' }),
      el('div', { class: 'segmented' }, ...FILTERS.map((filter, index) => el('button', {
        class: `filter ${index === 0 ? 'active' : ''}`, type: 'button', 'data-filter': filter.key,
      }, filter.name))),
      el('span', { class: 'grow' }),
      chip(`${assets.length} 个资产`, 'muted'),
    ),
    el('div', { class: 'assetlib-grid', id: 'assetlib-grid' },
      ...assets.map(asset => assetTile(asset)),
    ),
    el('div', { class: 'lib-footnote' }, '缺口资产（如小机器人缺少 receive）不会被悄悄替换成通用动作；导演任务会显式失败并给出下一步。'),
  );
  wireAssetLib(root);
  return root;
}

function assetTile(asset) {
  const query = `${asset.name} ${(asset.tags || []).join(' ')} ${(asset.actions || []).join(' ')} ${asset.desc}`.toLowerCase();
  return el('div', { class: `asset-tile ${asset.status === 'gap' ? 'gap' : ''}`, 'data-kind': asset.kind, 'data-query': query },
    el('div', { class: 'at-thumb' }, assetThumb(asset)),
    el('div', { class: 'at-body' },
      el('div', { class: 'at-top' }, el('div', { class: 'at-name' }, asset.name), chip(asset.status === 'gap' ? '缺口' : KIND_NAMES[asset.kind] || asset.kind, asset.status === 'gap' ? 'warn' : 'muted')),
      el('div', { class: 'at-desc' }, asset.desc),
      el('div', { class: 'at-meta' },
        chip(`v${asset.version}`, 'muted'),
        chip(`${asset.actions.length || 0} 动作`, 'muted'),
        chip(`${asset.layers.length || 0} 层`, 'muted'),
      ),
      el('div', { class: 'at-tags' }, ...(asset.tags || []).slice(0, 3).map(tag => chip(tag, 'muted'))),
    ),
  );
}

function wireAssetLib(root) {
  const search = root.querySelector('#asset-search');
  const filters = [...root.querySelectorAll('.filter')];
  const tiles = [...root.querySelectorAll('.asset-tile')];
  let kind = 'all';
  const apply = () => {
    const query = search.value.trim().toLowerCase();
    for (const tile of tiles) {
      const matchKind = kind === 'all' || tile.dataset.kind === kind;
      const matchQuery = !query || tile.dataset.query.includes(query);
      tile.style.display = matchKind && matchQuery ? '' : 'none';
    }
  };
  search.addEventListener('input', apply);
  filters.forEach(button => button.addEventListener('click', () => {
    filters.forEach(item => item.classList.remove('active'));
    button.classList.add('active');
    kind = button.dataset.filter;
    apply();
  }));
}
