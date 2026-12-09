/* 模型与角色：把模型绑定成创作角色，而不是让用户填 API 参数。 */
import { el, icon } from '../util.js';
import { btn, chip, statusChip, sectionHead } from '../components.js';

const ROLES = [
  { role: '编剧', duty: '研究资料、写剧本、给候选台词', model: '本地编剧模型（示意）', provider: 'local / mock', status: 'ready', note: '原型不调用真实模型。' },
  { role: '导演', duty: '读剧本、分镜、表演与事件编排', model: '导演 Agent（本地）', provider: 'director-agent', status: 'ready', note: '与 8787 生产导演分离；原型展示绑定方式。' },
  { role: '评审', duty: '技术与艺术评审', model: '视觉评审模型', provider: '未配置', status: 'blocked', note: '未配置时艺术评审保持“未执行”，不伪造通过。' },
  { role: '配音', duty: '按角色声线合成台词', model: 'TTS（本地）', provider: 'studio-tts', status: 'ready', note: '生产环境可达时可用；原型仍用模拟任务展示配音失败与重试。' },
];

export function renderModels() {
  return el('div', { class: 'global-view models-view' },
    el('div', { class: 'global-head' },
      el('div', {},
        el('div', { class: 'global-eyebrow' }, '系统设置'),
        el('h1', {}, '模型与角色'),
        el('p', {}, '用户看到“谁在写、谁在导、谁在评”，而不是一串供应商字段。'),
      ),
      el('div', { class: 'global-actions' }, btn('运行诊断', { variant: 'secondary', action: 'nav-view', data: { view: 'diagnostics' } })),
    ),
    el('div', { class: 'reserved-banner' },
      icon('info', 14),
      el('div', {}, '模型供应商配置与角色绑定是设计预留，本轮不读写真实密钥、不修改生产配置。高级详情里只展示示意字段。'),
    ),
    el('div', { class: 'models-grid' },
      ...ROLES.map(role => el('div', { class: `role-card ${role.status}` },
        el('div', { class: 'role-head' },
          el('div', { class: 'role-title' }, role.role),
          statusChip(role.status),
        ),
        el('div', { class: 'role-duty' }, role.duty),
        el('div', { class: 'role-binding' },
          el('div', { class: 'rb-row' }, el('span', { class: 'k' }, '模型'), el('span', { class: 'v' }, role.model)),
          el('div', { class: 'rb-row' }, el('span', { class: 'k' }, '提供方'), el('span', { class: 'v mono' }, role.provider)),
        ),
        el('div', { class: 'role-note' }, role.note),
        btn('更换绑定', { variant: 'secondary', size: 'small', disabled: 'disabled', title: '设计预留' }),
      )),
    ),
    el('div', { class: 'models-foot' },
      el('div', { class: 'block-head' }, el('span', { class: 'block-title' }, '角色绑定的产品原则')),
      ...['模型是角色，不是 API 表单。', '未配置的角色要显式“未执行”，不能默认通过。', '供应商故障只影响对应角色，不影响已完成的版本。'].map(text => el('div', { class: 'side-line' }, icon('check', 11), text)),
    ),
  );
}
