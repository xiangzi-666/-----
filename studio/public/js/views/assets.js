/* 资产库：按类型浏览、搜索、缩略图、来源/许可/版本、能力与可用性 */
import { api } from '../api.js';
import { element, button, pill, card, field, input, form, submit, muted, group, kv, statePanel, shortId, fmtDate, toast } from '../ui.js';

const KIND_OPTIONS = [['', '全部类型'], ['character', '角色'], ['scene', '场景'], ['action', '动作'], ['prop', '道具'], ['参考文件', '参考文件'], ['其他', '其他']];
const AVAIL_LABELS = { ready: '可用', production_eligible: '可进生产', excluded: '受限', missing: '缺失', unknown: '未校验' };

export async function assetsView(ctx) {
  const assets = await api('/api/resources?include=all', undefined, ctx.signal).catch(error => {
    if (error?.name === 'AbortError') throw error;
    return [];
  });

  const search = input('keyword', { type: 'search', placeholder: '搜索名称或资产 ID', 'aria-label': '搜索资产' });
  const kind = element('select', { 'aria-label': '筛选资产类型' }, ...KIND_OPTIONS.map(([value, label]) => element('option', { value }, label)));
  const countNode = element('span', { class: 'muted' });
  const grid = element('div', { class: 'media-grid' });
  const detailHost = element('div', { class: 'stack' }, statePanel('info', '选择一个资产', '点击左侧卡片查看来源、许可、版本、动作能力与兼容性详情。'));

  function filtered() {
    const keyword = search.value.trim().toLowerCase();
    return assets.filter(item =>
      (!kind.value || item.kind === kind.value || (kind.value === '其他' && !['character', 'scene', 'action', 'prop', '参考文件'].includes(item.kind)))
      && (!keyword || `${item.name} ${item.id} ${item.kind}`.toLowerCase().includes(keyword)));
  }

  function renderGrid() {
    const rows = filtered();
    countNode.textContent = `共 ${assets.length} 项，显示 ${rows.length} 项`;
    grid.replaceChildren(...rows.map(item => assetCard(item, () => showDetail(item))));
    if (!rows.length) grid.append(statePanel('empty', '没有匹配的资产', '调整搜索词或类型筛选。'));
  }

  async function showDetail(item) {
    detailHost.replaceChildren(statePanel('loading', '加载详情…', item.name));
    let full = item;
    try {
      full = await api(`/api/resources/${encodeURIComponent(item.id)}?meta=1`).catch(() => item);
    } catch { full = item; }
    detailHost.replaceChildren(assetDetail(full, item));
  }

  search.addEventListener('input', renderGrid);
  kind.addEventListener('change', renderGrid);
  renderGrid();

  const upload = card(
    element('h2', {}, '上传参考文件'),
    form(submit('上传'), async data => {
      const file = data.get('file');
      if (!file.size || file.size > 8 * 1024 * 1024) throw new Error('请选择 8 MiB 以内的文件');
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const saved = await api('/api/resources', { filename: file.name, base64 });
      assets.unshift(saved);
      renderGrid();
      toast('参考文件已保存');
    }, field('文件（图片 / 音频 / 视频，≤8MiB）', input('file', { type: 'file', required: true, accept: 'image/png,image/jpeg,image/gif,image/webp,audio/wav,audio/mpeg,video/mp4' }))));

  return element('div', { class: 'stack' },
    card(element('h2', {}, '资产库'),
      muted('数据来自后端资产索引（Asset Service 描述符），来源 / 许可只展示已声明内容，缺失项会明确标注。'),
      element('div', { class: 'row' }, search, kind, countNode),
      grid),
    element('div', { class: 'grid', style: 'display:grid;grid-template-columns:2fr 1fr;gap:12px;align-items:start' },
      detailHost, upload));
}

function assetCard(item, onOpen) {
  const availability = item.availability ?? {};
  const media = thumbnailOf(item);
  return card(
    media,
    element('div', { class: 'row' },
      element('strong', { style: 'font-size:var(--fs-small)' }, item.name),
      pill(item.kindLabel ?? item.kind ?? '未分类', 'neutral')),
    element('div', { class: 'row' },
      pill(availability.state ? (AVAIL_LABELS[availability.state] ?? availability.state) : '未校验', availability.canUseInProduction ? 'ok' : 'warn'),
      item.version ? pill(`版本 ${item.version}`, 'info') : null,
      item.archived ? pill('已归档', 'neutral') : null),
    muted(shortId(item.id ?? '', 24)),
    button('查看详情', onOpen, 'item'));
}

function thumbnailOf(item) {
  if (item.thumbnail) return element('img', { class: 'thumb', src: item.thumbnail, alt: item.name, loading: 'lazy' });
  const url = `/api/resources/${encodeURIComponent(item.id)}`;
  if (/^\.(png|jpe?g|gif|webp)$/i.test(item.suffix ?? '')) return element('img', { class: 'thumb', src: url, alt: item.name, loading: 'lazy' });
  if (/^\.(wav|mp3)$/i.test(item.suffix ?? '')) return element('audio', { src: url, controls: true, preload: 'none', style: 'width:100%' });
  if (item.suffix === '.mp4') return element('video', { class: 'thumb', src: url, controls: true, preload: 'none' });
  return element('div', { class: 'thumb', style: 'display:flex;align-items:center;justify-content:center;color:var(--text-3);font-size:var(--fs-tiny)' }, '无缩略图');
}

function assetDetail(item, original) {
  const source = item.source ?? {};
  const license = item.license ?? {};
  const availability = item.availability ?? {};
  const actions = Array.isArray(item.actions) ? item.actions : item.descriptor?.actions ?? null;
  return card(
    element('div', { class: 'row' },
      element('h2', {}, item.name ?? original.name),
      pill(item.kindLabel ?? item.kind ?? '', 'neutral'),
      availability.canUseInProduction ? pill('可进生产', 'ok') : pill('不可进生产', 'warn')),
    thumbnailOf(item),
    kv([
      ['资产 ID', item.id ?? original.id],
      ['版本', item.version ?? '未登记'],
      ['可用性', availability.state ? (AVAIL_LABELS[availability.state] ?? availability.state) : '未校验'],
      ['内容哈希', item.hash?.content ? shortId(item.hash.content, 20) : item.sha256 ? shortId(item.sha256, 20) : '未登记'],
      ['来源', source.state === 'recorded' ? (source.text ?? '已声明') : '未声明（资产描述符缺失来源字段）'],
      ['许可', license.state ? (license.spdx ?? license.text ?? '已声明') : '未声明'],
      ['动作能力', Array.isArray(actions) ? (actions.join('、') || '—') : (actions != null ? String(actions) : '未登记')],
      ['锚点 / 画布', item.compatibility?.canvas ? String(item.compatibility.canvas) : '未登记'],
    ]),
    availability.reasons?.length ? element('div', { class: 'stack' }, ...availability.reasons.map(reason => element('div', { class: 'notice' }, reason))) : null,
    item.descriptorExcerpt ? element('details', { class: 'panel' }, element('summary', {}, '资产描述符摘录（高级）'), element('pre', {}, typeof item.descriptorExcerpt === 'string' ? item.descriptorExcerpt : JSON.stringify(item.descriptorExcerpt, null, 2))) : null,
    item.review?.state ? muted(`评审状态：${item.review.state}${item.review.reviewedAt ? ` · ${fmtDate(item.review.reviewedAt)}` : ''}`) : null,
    element('form', { class: 'stack', onsubmit: async event => {
      event.preventDefault();
      const data = new FormData(event.target);
      const saved = await api(`/api/resources/${encodeURIComponent(item.id)}`, {
        name: data.get('name'), notes: data.get('notes'), archived: data.has('archived'), voiceAllowed: data.has('voiceAllowed'),
      });
      Object.assign(original, saved);
      toast('资产信息已保存');
    } },
      element('div', { class: 'grid-2' },
        field('名称', input('name', { value: item.name ?? '', required: true })),
        field('标签与备注', input('notes', { value: item.notes ?? '' }))),
      element('div', { class: 'cap-row' },
        element('label', {}, input('archived', { type: 'checkbox', checked: item.archived ?? false }), '归档'),
        (item.suffix === '.wav' || original.suffix === '.wav') ? element('label', {}, input('voiceAllowed', { type: 'checkbox', checked: item.voiceAllowed ?? false }), '授权用于音色生成') : null),
      element('div', { class: 'actions' }, submit('保存'))));
}
