/* 资产库：真实缩略图、版本与哈希核对、动作/状态能力、可执行性（effect/expression 明确阻断） */
import { api } from '../api.js';
import { element, button, pill, card, field, input, form, submit, muted, kv, statePanel, shortId, fmtDate, toast } from '../ui.js';

const KIND_OPTIONS = [
  ['', '全部类型'],
  ['character', '角色'],
  ['scene', '场景'],
  ['prop', '道具'],
  ['effect', '特效（不可执行）'],
  ['expression', '表情（不可执行）'],
  ['action', '动作'],
  ['参考文件', '参考文件'],
  ['其他', '其他'],
];

const AVAIL_LABELS = {
  production: '可进生产',
  non_executable: '不可执行（引擎未支持）',
  pending_review: '待审核',
  missing_descriptor: '缺少描述符',
  quarantined: '已隔离',
  archived: '已归档',
  excluded: '未通过生产索引',
  reference: '参考文件',
  unknown: '未校验',
};

const AVAIL_TONE = {
  production: 'ok',
  non_executable: 'danger',
  quarantined: 'danger',
  pending_review: 'warn',
  missing_descriptor: 'warn',
  excluded: 'warn',
  archived: 'neutral',
  reference: 'neutral',
  unknown: 'neutral',
};

export async function assetsView(ctx) {
  const assets = await api('/api/resources?include=all', undefined, ctx.signal).catch(error => {
    if (error?.name === 'AbortError') throw error;
    return [];
  });

  const search = input('keyword', { type: 'search', placeholder: '搜索名称或资产 ID', 'aria-label': '搜索资产' });
  const kind = element('select', { 'aria-label': '筛选资产类型' }, ...KIND_OPTIONS.map(([value, label]) => element('option', { value }, label)));
  const onlyExecutable = element('input', { type: 'checkbox', id: 'only-executable' });
  const countNode = element('span', { class: 'muted' });
  const grid = element('div', { class: 'media-grid' });
  const detailHost = element('div', { class: 'stack' }, statePanel('info', '选择一个资产', '点击左侧卡片查看来源、许可、版本、哈希、动作能力与可用性详情。'));

  function filtered() {
    const keyword = search.value.trim().toLowerCase();
    return assets.filter(item => {
      const knownKinds = ['character', 'scene', 'prop', 'effect', 'expression', 'action', '参考文件'];
      const kindOk = !kind.value
        || item.kind === kind.value
        || (kind.value === '参考文件' && (item.kind === 'reference' || item.category === 'reference'))
        || (kind.value === '其他' && !knownKinds.includes(item.kind));
      if (!kindOk) return false;
      if (onlyExecutable.checked && !item.availability?.canUseInProduction) return false;
      return !keyword || `${item.name} ${item.id} ${item.kind} ${item.kindLabel}`.toLowerCase().includes(keyword);
    });
  }

  function renderGrid() {
    const rows = filtered();
    countNode.textContent = `共 ${assets.length} 项，显示 ${rows.length} 项`;
    grid.replaceChildren(...rows.map(item => assetCard(item, () => showDetail(item))));
    if (!rows.length) grid.append(statePanel('empty', '没有匹配的资产', '调整搜索词、类型筛选或“只看可进生产”。'));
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
  onlyExecutable.addEventListener('change', renderGrid);
  renderGrid();

  const upload = card(
    element('h2', {}, '上传参考文件'),
    form(submit('上传'), async data => {
      const file = data.get('file');
      if (!file?.size || file.size > 8 * 1024 * 1024) throw new Error('请选择 8 MiB 以内的文件');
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
      muted('数据来自后端资产索引（asset-descriptor/1）。缩略图按内容哈希实时生成；来源、许可、哈希、审核缺失时明确标注，不填充猜测值。'),
      element('div', { class: 'row' }, search, kind,
        element('label', { class: 'row', style: 'font-size:var(--fs-small);color:var(--text-2)' }, onlyExecutable, '只看可进生产'),
        countNode),
      grid),
    element('div', { style: 'display:grid;grid-template-columns:minmax(0,2fr) minmax(260px,1fr);gap:12px;align-items:start' },
      detailHost, upload));
}

function assetCard(item, onOpen) {
  const availability = item.availability ?? {};
  const blocked = availability.state === 'non_executable' || availability.executable === false;
  return card(
    thumbnailOf(item),
    element('div', { class: 'row' },
      element('strong', { style: 'font-size:var(--fs-small)' }, item.name),
      pill(item.kindLabel ?? item.kind ?? '未分类', 'neutral')),
    element('div', { class: 'row' },
      pill(AVAIL_LABELS[availability.state] ?? availability.state ?? '未校验', AVAIL_TONE[availability.state] ?? 'neutral'),
      item.version != null ? pill(`版本 ${item.version}`, 'info') : pill('版本未登记', 'neutral'),
      item.archived ? pill('已归档', 'neutral') : null),
    blocked && availability.state === 'non_executable'
      ? element('div', { class: 'asset-warning' }, '不可执行（引擎未支持）：可浏览，但禁止绑定进导演方案')
      : null,
    element('div', { class: 'asset-meta' },
      element('span', {}, shortId(item.ref ?? item.id ?? '', 26)),
      descriptorHashNode(item),
      Array.isArray(item.actions) && item.actions.length ? element('span', {}, `${item.actions.length} 个动作`) : null,
      Array.isArray(item.states) && item.states.length ? element('span', {}, `${item.states.length} 个状态`) : null),
    muted(blocked && availability.reasons?.length ? availability.reasons[0] : '点击查看来源、许可与能力详情。'),
    button('查看详情', onOpen, 'item'));
}

function descriptorHashNode(item) {
  const verified = item.hash?.descriptorVerified;
  if (verified === true) return element('span', { style: 'color:var(--ok)' }, '描述符哈希一致');
  if (verified === false) return element('span', { style: 'color:var(--danger)' }, '描述符哈希不一致');
  return element('span', {}, '描述符哈希未登记');
}

function thumbnailOf(item) {
  const src = item.thumbnail ?? item.preview?.thumbnail ?? null;
  const fallbackUrl = /^\.(png|jpe?g|gif|webp)$/i.test(item.suffix ?? '') ? `/api/resources/${encodeURIComponent(item.id)}` : null;
  const url = src ?? fallbackUrl;
  if (!url) {
    if (/^\.(wav|mp3)$/i.test(item.suffix ?? '')) return element('audio', { src: `/api/resources/${encodeURIComponent(item.id)}`, controls: true, preload: 'none', style: 'width:100%' });
    if (item.suffix === '.mp4') return element('video', { class: 'thumb', src: `/api/resources/${encodeURIComponent(item.id)}`, controls: true, preload: 'none' });
    return element('div', { class: 'thumb-placeholder' }, '没有内容哈希，无法生成缩略图');
  }
  const image = element('img', { class: 'thumb', src: url, alt: item.name, loading: 'lazy' });
  image.addEventListener('error', () => {
    const placeholder = element('div', { class: 'thumb-placeholder' }, '缩略图暂不可用（文件未生成）');
    image.replaceWith(placeholder);
  });
  return image;
}

function assetDetail(item, original) {
  const source = item.source ?? {};
  const license = item.license ?? {};
  const availability = item.availability ?? {};
  const actions = Array.isArray(item.actions) ? item.actions : [];
  const states = Array.isArray(item.states) ? item.states : [];
  const compatibility = item.compatibility ?? {};
  const canvas = compatibility.canvas;
  const nonExecutable = availability.state === 'non_executable';
  return card(
    element('div', { class: 'row' },
      element('h2', {}, item.name ?? original.name),
      pill(item.kindLabel ?? item.kind ?? '', 'neutral'),
      pill(AVAIL_LABELS[availability.state] ?? availability.state ?? '未校验', AVAIL_TONE[availability.state] ?? 'neutral')),
    thumbnailOf(item),
    nonExecutable || availability.reasons?.length
      ? element('div', { class: 'stack' }, ...(availability.reasons ?? []).map(reason => element('div', { class: nonExecutable ? 'asset-warning' : 'notice' }, reason)))
      : null,
    kv([
      ['资产 ID', item.ref ?? item.id ?? original.id],
      ['版本', item.version != null ? String(item.version) : '未登记'],
      ['可进生产', availability.canUseInProduction ? '是（已通过审核）' : '否'],
      ['内容哈希', item.hash?.content ? shortId(item.hash.content, 24) : '未登记'],
      ['描述符哈希', item.hash?.descriptor
        ? `${shortId(item.hash.descriptor, 18)} ${item.hash.descriptorVerified === true ? '· 现场重算一致' : item.hash.descriptorVerified === false ? '· 现场重算不一致' : '· 未重算'}`
        : '未登记'],
      ['来源', source.state === 'recorded' ? (source.text ?? '已声明') : '未声明（描述符缺少 provenance.source）'],
      ['许可', license.state === 'recorded' ? (license.spdx ?? license.text ?? '已声明') : '未声明'],
      ['画布 / 锚点', canvas ? `${canvas.width}×${canvas.height} · ${compatibility.anchor?.anchor ?? '锚点未定义'}` : '未登记'],
      ['审核', item.review?.state ? `${item.review.state}${item.review.reviewedAt ? ` · ${fmtDate(item.review.reviewedAt)}` : ''}` : '未登记'],
    ]),
    actions.length
      ? element('details', { class: 'panel', open: true },
        element('summary', {}, `动作能力（${actions.length}）`),
        element('div', { class: 'stack' }, ...actions.map(action => element('div', { class: 'row' },
          pill(action.id, 'info'),
          element('span', { style: 'font-size:var(--fs-tiny);color:var(--text-2)' },
            `${action.name ?? action.id} · ${action.frames ?? '—'} 帧 @${action.fps ?? 30}fps${action.loop ? ' · 循环' : ''}${action.contactFrame != null ? ` · 接触帧 ${action.contactFrame}` : ''}`)))))
      : muted('描述符没有动作定义。'),
    states.length
      ? element('div', { class: 'row' }, element('span', { class: 'muted' }, '道具状态：'), ...states.map(state => pill(state, 'neutral')))
      : null,
    element('div', { class: 'asset-meta' },
      item.legacy?.missing?.length ? element('span', {}, `缺失字段：${item.legacy.missing.join('、')}`) : element('span', {}, '证据字段完整'),
      item.descriptor?.state ? element('span', {}, `描述符：${item.descriptor.state}${item.descriptor.schema ? ` · ${item.descriptor.schema}` : ''}`) : null),
    item.descriptorExcerpt ? element('details', { class: 'panel' }, element('summary', {}, '资产描述符摘录（高级）'), element('pre', {}, typeof item.descriptorExcerpt === 'string' ? item.descriptorExcerpt : JSON.stringify(item.descriptorExcerpt, null, 2))) : null,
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
