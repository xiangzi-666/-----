/* 本项目素材：资产、动作、缺口与补充入口。 */
import { el, icon } from '../util.js';
import { api } from '../store.js';
import { btn, chip, wsHeader, statusChip, assetThumb, statePanel } from '../components.js';

const KIND_NAMES = { character: '角色', scene: '场景', prop: '道具', effect: '效果', expression: '表情' };

export function renderAssets(ctx) {
  const { project } = ctx;
  if (!project) return { main: statePanel({ kind: 'empty', title: '没有打开的项目' }), inspector: null };
  const assets = (project.assetIds || []).map(id => api.asset(id)).filter(Boolean);
  const byKind = Object.keys(KIND_NAMES).map(kind => ({ kind, list: assets.filter(asset => asset.kind === kind) })).filter(group => group.list.length);
  return {
    main: el('div', { class: 'main assets-view' },
      wsHeader({
        crumbs: [{ label: project.name, action: 'open-project', data: { 'project-id': project.id } }, { label: '本项目素材' }],
        title: '本项目素材',
        sub: `${assets.length} 个资产 · ${assets.filter(asset => asset.status === 'gap').length} 个缺口`,
        chips: [chip(project.style, 'muted'), chip('素材复用', 'accent')],
        actions: [
          btn('素材库', { variant: 'secondary', size: 'small', action: 'nav-view', data: { view: 'assetlib' } }),
          btn('AI 像素资产补充', { variant: 'primary', size: 'small', action: 'open-asset-request', iconName: 'spark' }),
        ],
      }),
      el('div', { class: 'assets-body' },
        el('div', { class: 'reserved-banner' },
          icon('info', 14),
          el('div', {}, '“AI 像素资产补充”是设计预留：本轮原型不训练、不生成新资产，也不会写入真实资产库。缺口会显示在任务与导演自检里。'),
        ),
        ...byKind.map(group => el('section', { class: 'asset-section' },
          el('div', { class: 'asset-section-head' },
            el('span', { class: 'panel-label' }, `${KIND_NAMES[group.kind]} · ${group.list.length}`),
            el('span', { class: 'grow' }),
            chip(group.list.filter(asset => asset.status === 'gap').length ? `${group.list.filter(asset => asset.status === 'gap').length} 个缺口` : '可用', group.list.some(asset => asset.status === 'gap') ? 'warn' : 'muted'),
          ),
          el('div', { class: 'asset-grid' },
            ...group.list.map(asset => assetCard(asset, project)),
          ),
        )),
      ),
    ),
    inspector: null,
  };
}

function assetCard(asset, project) {
  return el('div', { class: `asset-card ${asset.status === 'gap' ? 'gap' : ''}` },
    el('div', { class: 'ac-thumb' }, assetThumb(asset)),
    el('div', { class: 'ac-body' },
      el('div', { class: 'ac-top' },
        el('div', { class: 'ac-name' }, asset.name),
        chip(asset.status === 'gap' ? '缺动作' : `v${asset.version}`, asset.status === 'gap' ? 'warn' : 'muted'),
      ),
      el('div', { class: 'ac-desc' }, asset.desc),
      el('div', { class: 'ac-tags' }, ...(asset.tags || []).slice(0, 3).map(tag => chip(tag, 'muted'))),
      el('div', { class: 'ac-actions' },
        el('span', { class: 'small muted' }, asset.actions.length ? `${asset.actions.length} 个动作 · ${asset.actions.slice(0, 3).join(' / ')}` : '静态资产'),
        el('span', { class: 'grow' }),
        chip('本项目', 'muted'),
      ),
      asset.note ? el('div', { class: 'ac-note' }, icon('alert', 11), asset.note) : null,
    ),
  );
}
