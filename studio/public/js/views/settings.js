/* 系统设置：服务健康、导演/复核/配音服务配置、Git 导出 */
import { api, put } from '../api.js';
import { element, button, pill, card, field, input, form, submit, muted, group, kv, statePanel, fmtDate, toast } from '../ui.js';

export async function settingsView(ctx) {
  const [layers, health, settings, stateMeta] = await Promise.all([
    api('/api/health/layers', undefined, ctx.signal).catch(() => null),
    api('/api/health', undefined, ctx.signal).catch(() => []),
    api('/api/settings', undefined, ctx.signal).catch(() => ({})),
    api('/api/state/meta', undefined, ctx.signal).catch(() => null),
  ]);

  const serviceNames = { asset: '资产服务', video: '视频服务', render: '渲染服务', portrait: '竖屏安全区', tts: '配音服务' };
  const healthCard = card(
    element('h2', {}, '服务健康'),
    layers ? muted(`工作台就绪：${layers.ready ? '是' : '否'} · 宿主层 ${layers.layers?.host ? '在运行' : '未运行'} · 容器层 ${layers.layers?.container ? '在运行' : layers.layers?.not_configured ? '未配置' : '未运行'}`) : null,
    element('div', { class: 'table-list' }, ...health.map(item => element('div', { class: 'row' },
      element('strong', { style: 'font-size:var(--fs-small)' }, serviceNames[item.name] ?? item.name),
      pill(item.ready ? '就绪' : item.state === 'not_configured' ? '未配置' : '未就绪', item.ready ? 'ok' : item.state === 'not_configured' ? 'neutral' : 'danger'),
      muted(`${item.state}${item.latencyMs ? ` · ${item.latencyMs}ms` : ''}${item.detail ? ` · ${item.detail}` : ''}`)))),
    !health.length ? statePanel('error', '无法读取服务健康', '后端可能未启动。') : null,
    muted('未配置的服务不影响界面使用；对应阶段（如配音）执行时会明确报错，不会静默跳过。'));

  const authorityCard = card(
    element('h2', {}, '数据权威与读取接口'),
    stateMeta
      ? element('div', { class: 'stack' },
        muted(`状态读模型 ${stateMeta.schemaVersion} · 已启用：${stateMeta.enabled ? '是' : '否（legacy 模式）'}${stateMeta.testPipeline ? ' · 后端测试流水线模式' : ''}`),
        kv(Object.entries(stateMeta.authority ?? {}).slice(0, 10).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])),
        muted(`支持实体：${(stateMeta.entities ?? []).join('、') || '—'}`))
      : muted('状态读模型接口不可用（可能处于 legacy 模式）。'),
    muted('任务状态以前端轮询后端权威数据为准；界面不会自行猜测任务成功。'));

  const settingNames = { director: '导演服务', reviewer: '复核服务', voice: '配音（CosyVoice）' };
  const settingCards = Object.entries(settingNames).map(([name, label]) => {
    const config = settings?.[name] ?? {};
    return card(
      element('h2', {}, label),
      kv([
        ['地址', config.url || '未配置'],
        ['模型', config.model || '未配置'],
        ['密钥', config.configured ? '已保存（不显示）' : '未配置'],
      ]),
      form(submit('保存'), async data => {
        await api(`/api/settings/${name}`, { ...Object.fromEntries(data), clear: data.has('clear') });
        toast(`${label}设置已保存`);
        location.reload();
      },
        field('Base URL', input('url', { type: 'url', value: config.url ?? '', placeholder: name === 'voice' ? '留空使用本地 CosyVoice 服务' : 'https://服务地址/v1' })),
        field('模型', input('model', { value: config.model ?? '' })),
        field('API 密钥（留空保留已保存）', input('key', { type: 'password', autocomplete: 'new-password' })),
        element('div', { class: 'cap-row' }, element('label', {}, input('clear', { type: 'checkbox' }), '清除密钥'))),
      button('测试当前连接', async () => {
        await api(`/api/settings/${name}/test`, {});
        toast(`${label}连接正常`);
      }));
  });

  const gitCard = card(
    element('h2', {}, 'Git 索引导出'),
    muted('把工作台内的模型目录与素材索引导出为仓库文件（studio/project-models.json 等），便于版本管理。'),
    button('导出索引', async () => {
      await api('/api/git/export', {});
      toast('索引已导出到仓库 studio/ 目录');
    }));

  return element('div', { class: 'stack' }, healthCard, authorityCard, ...settingCards, gitCard);
}
