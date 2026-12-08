import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = here;
const outDir = join(root, 'workflows');

const OPS = 'http://host.docker.internal:8788';
const CRED_OPS = { id: 'YV9NBExIGKxu43ya', name: 'AI3 OPS KEY' };
const CRED_WORKER = { id: 'bb5tBrIgudLLCjeA', name: 'AI3 STUDIO WORKER' };

const node = (type, version, name, position, parameters, extra = {}) => ({
  id: randomUUID(), name, type, typeVersion: version, position, parameters, ...extra,
});

const opsHeader = { credentials: { httpHeaderAuth: CRED_OPS } };
const workerHeader = { credentials: { httpHeaderAuth: CRED_WORKER } };

function ops(method, path, { json, name, position, timeout = 900000, body, extra = {} } = {}) {
  const parameters = {
    method,
    url: `=${OPS}${path}`,
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    options: { timeout, response: { response: { responseFormat: 'json' } } },
  };
  if (method !== 'GET') {
    parameters.sendBody = true;
    parameters.specifyBody = 'json';
    parameters.jsonBody = json;
  }
  return node('n8n-nodes-base.httpRequest', 4.2, name, position, parameters, { ...opsHeader, ...extra });
}

function ifNode(name, position, expression, extra = {}) {
  return node('n8n-nodes-base.if', 2.2, name, position, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [{
        id: randomUUID(), leftValue: expression, rightValue: '',
        operator: { type: 'boolean', operation: 'true', singleValue: true },
      }],
      combinator: 'and',
    },
    options: {},
  }, extra);
}

function schedule(name, position, minutes) {
  return node('n8n-nodes-base.scheduleTrigger', 1.2, name, position, {
    rule: { interval: [{ field: 'minutes', minutesInterval: minutes }] },
  });
}

function webhook(name, position, path, responseMode = 'onReceived') {
  return node('n8n-nodes-base.webhook', 2, name, position, {
    httpMethod: 'POST', path, responseMode, options: {},
  });
}

function noOp(name, position) {
  return node('n8n-nodes-base.noOp', 1, name, position, {});
}

const taskCreate = (wf, refName, position, inputExpression) => ops('POST', '/internal/ops/tasks', {
  name: refName, position, timeout: 30000,
  json: `={{ JSON.stringify({ workflow_id: '${wf}', trigger_type: 'manual', project_id: $json.body.project_id ?? null, input: (${inputExpression}) }) }}`,
});

const stageCall = (name, stage, taskRef, position, body = '{}') => ops('POST', `/internal/ops/tasks/{{ $('${taskRef}').first().json.task.task_id }}/stages/${stage}`, {
  name, position, json: `={{ JSON.stringify(${body}) }}`, timeout: 900000,
});

function chain(from, to) {
  return { [from]: { main: [[{ node: to, type: 'main', index: 0 }]] } };
}

function merge(...maps) {
  return Object.assign({}, ...maps);
}

function workflow(name, nodes, connections, description) {
  return {
    name, nodes, connections, active: false,
    settings: { executionOrder: 'v1', saveDataErrorExecution: 'all', saveDataSuccessExecution: 'all', saveManualExecutions: true, timezone: 'Asia/Shanghai' },
    description: description ?? '',
  };
}

// ---------------- W0 --------------
function w0() {
  const nodes = [
    schedule('每 5 分钟检查计划', [0, -60], 5),
    webhook('手动触发选题', [0, 260], 'ai3/w0'),
    ops('POST', '/internal/ops/schedules/claim', { name: '认领到期计划', position: [260, -60], timeout: 30000, json: '={{ JSON.stringify({ workflow_id: \'W0\' }) }}' }),
    taskCreate('W0', '创建选题任务', [260, 260], '$json.body.input ?? $json.body ?? {}'),
    ifNode('有任务可执行', [520, 100], '={{ Boolean($json.task) }}'),
  ];
  const stages = [
    ['认证检查', 'auth_check'], ['采集素材', 'collect'], ['标准化素材包', 'normalize'],
    ['去重', 'dedupe'], ['选题策划', 'ideate'], ['创建候选项目', 'create_project'],
  ];
  stages.forEach(([label, stage], index) => nodes.push(stageCall(label, stage, '有任务可执行', [760 + index * 220, 100])));
  let connections = merge(
    chain('每 5 分钟检查计划', '认领到期计划'),
    chain('手动触发选题', '创建选题任务'),
    chain('认领到期计划', '有任务可执行'),
    chain('创建选题任务', '有任务可执行'),
  );
  connections['有任务可执行'] = { main: [[{ node: '认证检查', type: 'main', index: 0 }], []] };
  for (let index = 0; index < stages.length - 1; index++) connections = merge(connections, chain(stages[index][0], stages[index + 1][0]));
  return workflow('W0 · 选题策划', nodes, connections, '定时/手动触发 → 授权检查 → AI-6 采集 → 标准化 → 去重 → 选题 → 候选项目');
}

// ---------------- W1 --------------
function w1() {
  const nodes = [
    webhook('手动触发剧本', [0, 0], 'ai3/w1'),
    taskCreate('W1', '创建剧本任务', [240, 0], '$json.body.input ?? $json.body ?? {}'),
    stageCall('剧本输入', 'script_input', '创建剧本任务', [500, 0]),
    stageCall('剧本审核', 'script_review', '创建剧本任务', [740, 0]),
    stageCall('保存剧本版本', 'script_save', '创建剧本任务', [980, 0]),
  ];
  const connections = merge(
    chain('手动触发剧本', '创建剧本任务'),
    chain('创建剧本任务', '剧本输入'), chain('剧本输入', '剧本审核'), chain('剧本审核', '保存剧本版本'),
  );
  return workflow('W1 · 剧本创作', nodes, connections, '人工剧本或 AI 剧本 → 规则审核 → 剧本版本落库');
}

// ---------------- W2 --------------
function w2() {
  const nodes = [
    webhook('手动触发导演', [0, 0], 'ai3/w2'),
    taskCreate('W2', '创建导演任务', [240, 0], '$json.body.input ?? $json.body ?? {}'),
    stageCall('资产查询', 'asset_query', '创建导演任务', [480, 0]),
    stageCall('导演方案', 'director_plan', '创建导演任务', [720, 0]),
    stageCall('方案复核', 'plan_review', '创建导演任务', [960, 0]),
    stageCall('保存方案版本', 'plan_save', '创建导演任务', [1200, 0]),
    stageCall('DSL 校验', 'dsl_validate', '创建导演任务', [1440, 0]),
    stageCall('IR 编译', 'ir_compile', '创建导演任务', [1680, 0]),
    stageCall('Godot 真实预演', 'godot_preview', '创建导演任务', [1920, 0]),
    stageCall('人工确认方案', 'human_confirm', '创建导演任务', [2160, 0]),
  ];
  const connections = merge(
    chain('手动触发导演', '创建导演任务'),
    chain('创建导演任务', '资产查询'), chain('资产查询', '导演方案'), chain('导演方案', '方案复核'),
    chain('方案复核', '保存方案版本'), chain('保存方案版本', 'DSL 校验'), chain('DSL 校验', 'IR 编译'),
    chain('IR 编译', 'Godot 真实预演'), chain('Godot 真实预演', '人工确认方案'),
  );
  return workflow('W2 · 导演创作', nodes, connections, '剧本 → 资产 → 导演方案 → 复核 → 版本 → DSL/IR → Godot 预演 → 人工确认');
}

// ---------------- W4（写入既有工作流 ID） --------------
function w4() {
  const dispatch = webhook('制作台派发', [0, -200], 'douyin-studio-v1');
  const tasks = [
    schedule('每 2 分钟接生产任务', [0, 120], 2),
    ops('POST', '/internal/ops/tasks/claim', { name: '认领生产任务', position: [260, 120], timeout: 30000, json: '={{ JSON.stringify({ workflow_id: \'W4\' }) }}' }),
    ifNode('有生产任务', [500, 120], '={{ Boolean($json.task) }}'),
    stageCall('生产准备', 'prepare', '有生产任务', [740, 80]),
    stageCall('生产监控', 'monitor', '有生产任务', [980, 80]),
  ];
  const stageNames = [['导演导入', 'direct', 0], ['方案复核', 'review', 1], ['DSL 编译', 'compile', 2], ['Godot 渲染', 'render', 3], ['配音', 'voice', 4], ['字幕合成', 'compose', 5], ['技术质检', 'quality', 6]];
  const stageNodes = stageNames.map(([label, stage, index]) => node('n8n-nodes-base.httpRequest', 4.2, label, [260 + index * 220, -200], {
    method: 'POST',
    url: `http://studio:8787/internal/stages/${stage}`,
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendBody: true,
    specifyBody: 'json',
    jsonBody: `={{ JSON.stringify({ id: $('制作台派发').first().json.body.id, dispatch: $('制作台派发').first().json.body.dispatch, execution: $execution.id }) }}`,
    options: { timeout: 900000 },
  }, workerHeader));
  const nodes = [dispatch, ...stageNodes, ...tasks];
  const connections = merge(
    chain('制作台派发', '导演导入'), chain('导演导入', '方案复核'), chain('方案复核', 'DSL 编译'),
    chain('DSL 编译', 'Godot 渲染'), chain('Godot 渲染', '配音'), chain('配音', '字幕合成'), chain('字幕合成', '技术质检'),
    chain('每 2 分钟接生产任务', '认领生产任务'), chain('认领生产任务', '有生产任务'),
  );
  connections['有生产任务'] = { main: [[{ node: '生产准备', type: 'main', index: 0 }], []] };
  connections['生产准备'] = { main: [[{ node: '生产监控', type: 'main', index: 0 }]] };
  return workflow('W4 · 动画生产', nodes, connections, '制作台派发执行 7 阶段；定时认领生产任务 → 准备 → 监控（阶段复用由 studio 保证）');
}

// ---------------- W5 --------------
function w5() {
  const nodes = [
    webhook('手动触发评审', [0, 0], 'ai3/w5'),
    taskCreate('W5', '创建评审任务', [240, 0], '$json.body.input ?? $json.body ?? {}'),
    stageCall('技术质检门禁', 'tech_gate', '创建评审任务', [500, 0]),
    stageCall('AI 内容评审', 'ai_review', '创建评审任务', [740, 0]),
    stageCall('人工审片', 'human_gate', '创建评审任务', [980, 0]),
    ifNode('需要等待人工', [1220, 0], '={{ $json.gate === true }}'),
    noOp('暂停等待审片', [1460, -80]),
    stageCall('反馈归档', 'feedback_save', '创建评审任务', [1460, 80]),
    stageCall('返工任务', 'rework', '创建评审任务', [1700, 80]),
  ];
  const connections = merge(
    chain('手动触发评审', '创建评审任务'), chain('创建评审任务', '技术质检门禁'),
    chain('技术质检门禁', 'AI 内容评审'), chain('AI 内容评审', '人工审片'),
    chain('人工审片', '需要等待人工'), chain('反馈归档', '返工任务'),
  );
  connections['需要等待人工'] = { main: [[{ node: '暂停等待审片', type: 'main', index: 0 }], [{ node: '反馈归档', type: 'main', index: 0 }]] };
  return workflow('W5 · 作品评审', nodes, connections, '技术质检 → AI 评审（未配模型则跳过）→ 人工审片门禁 → 意见归档 → 返工');
}

// ---------------- W6 --------------
function w6() {
  const nodes = [
    schedule('每 10 分钟检查优化任务', [0, -60], 10),
    webhook('手动触发优化', [0, 220], 'ai3/w6'),
    ops('POST', '/internal/ops/tasks/claim', { name: '认领优化任务', position: [260, -60], timeout: 30000, json: '={{ JSON.stringify({ workflow_id: \'W6\' }) }}' }),
    taskCreate('W6', '创建优化任务', [260, 220], '$json.body.input ?? $json.body ?? {}'),
    ifNode('有优化任务', [520, 80], '={{ Boolean($json.task) }}'),
    stageCall('收集评审与运营信号', 'collect_signals', '有优化任务', [760, 80]),
    stageCall('整理导演策略建议', 'propose_updates', '有优化任务', [1000, 80]),
    stageCall('写入策略知识库', 'knowledge_save', '有优化任务', [1240, 80]),
  ];
  const connections = merge(
    chain('每 10 分钟检查优化任务', '认领优化任务'), chain('手动触发优化', '创建优化任务'),
    chain('认领优化任务', '有优化任务'), chain('创建优化任务', '有优化任务'),
    chain('收集评审与运营信号', '整理导演策略建议'), chain('整理导演策略建议', '写入策略知识库'),
  );
  connections['有优化任务'] = { main: [[{ node: '收集评审与运营信号', type: 'main', index: 0 }], []] };
  return workflow('W6 · 导演优化（独立）', nodes, connections, '独立工作流：评审与运营反馈 → 策略建议 → 知识库；不改动日常生产工作流');
}

// ---------------- W7 --------------
function w7() {
  const nodes = [
    webhook('手动触发发布', [0, 0], 'ai3/w7'),
    taskCreate('W7', '创建发布任务', [240, 0], '$json.body.input ?? $json.body ?? {}'),
    stageCall('发布资料准备', 'prepare_publish', '创建发布任务', [500, 0]),
    stageCall('平台预检', 'platform_preflight', '创建发布任务', [740, 0]),
    stageCall('人工发布确认', 'human_confirm', '创建发布任务', [980, 0]),
    ifNode('等待人工确认', [1220, 0], '={{ $json.gate === true }}'),
    noOp('暂停等待确认', [1460, -80]),
    stageCall('CLI 投稿', 'publish_cli', '创建发布任务', [1460, 80]),
    stageCall('发布记录', 'publish_record', '创建发布任务', [1700, 80]),
  ];
  const connections = merge(
    chain('手动触发发布', '创建发布任务'), chain('创建发布任务', '发布资料准备'),
    chain('发布资料准备', '平台预检'), chain('平台预检', '人工发布确认'),
    chain('人工发布确认', '等待人工确认'), chain('CLI 投稿', '发布记录'),
  );
  connections['等待人工确认'] = { main: [[{ node: '暂停等待确认', type: 'main', index: 0 }], [{ node: 'CLI 投稿', type: 'main', index: 0 }]] };
  return workflow('W7 · 抖音发布', nodes, connections, '资料准备 → 平台预检 → 人工确认门禁 → CLI 投稿（501 阻断并记录）');
}

// ---------------- W8 --------------
function w8() {
  const nodes = [
    schedule('每小时回收数据', [0, -60], 60),
    webhook('手动触发回收', [0, 220], 'ai3/w8'),
    ops('POST', '/internal/ops/tasks/claim', { name: '认领回收任务', position: [260, -60], timeout: 30000, json: '={{ JSON.stringify({ workflow_id: \'W8\' }) }}' }),
    taskCreate('W8', '创建回收任务', [260, 220], '$json.body.input ?? $json.body ?? {}'),
    ifNode('有回收任务', [520, 80], '={{ Boolean($json.task) }}'),
    stageCall('查询已发布作品', 'query_published', '有回收任务', [760, 80]),
    stageCall('回收可用指标', 'collect_metrics', '有回收任务', [1000, 80]),
    stageCall('归档', 'archive', '有回收任务', [1240, 80]),
    stageCall('移交导演优化', 'handoff', '有回收任务', [1480, 80]),
  ];
  const connections = merge(
    chain('每小时回收数据', '认领回收任务'), chain('手动触发回收', '创建回收任务'),
    chain('认领回收任务', '有回收任务'), chain('创建回收任务', '有回收任务'),
    chain('查询已发布作品', '回收可用指标'), chain('回收可用指标', '归档'), chain('归档', '移交导演优化'),
  );
  connections['有回收任务'] = { main: [[{ node: '查询已发布作品', type: 'main', index: 0 }], []] };
  return workflow('W8 · 作品数据回收', nodes, connections, '定时查询本人作品 → 只取实际开放字段 → 归档 → 移交 W6');
}

// ---------------- 恢复 --------------
function resume() {
  const nodes = [
    schedule('每分钟检查恢复队列', [0, 0], 1),
    ops('POST', '/internal/ops/resume-all', { name: '续跑待恢复任务', position: [280, 0], timeout: 900000, json: '={{ JSON.stringify({ limit: 3 }) }}' }),
  ];
  return workflow('调度 · 恢复执行', nodes, merge(chain('每分钟检查恢复队列', '续跑待恢复任务')), '审批通过或重试后，从失败/未完成阶段续跑；已成功阶段与产物哈希先核对');
}

const build = { W0: w0(), W1: w1(), W2: w2(), W4: w4(), W5: w5(), W6: w6(), W7: w7(), W8: w8(), resume: resume() };

const apiKey = process.env.N8N_API_KEY ?? (existsSync(join(root, 'data', 'n8n.api.key')) ? readFileSync(join(root, 'data', 'n8n.api.key'), 'utf8').trim() : '');
const base = process.env.N8N_BASE ?? 'http://127.0.0.1:5678';
const fixedIds = { W4: 'DouyinStudioV1' };

async function push() {
  if (!apiKey) throw new Error('缺少 N8N_API_KEY');
  const list = await fetch(`${base}/api/v1/workflows?limit=100`, { headers: { 'X-N8N-API-KEY': apiKey } }).then(response => response.json());
  for (const [key, definition] of Object.entries(build)) {
    const existing = list.data.find(item => item.name === definition.name) ?? (fixedIds[key] ? list.data.find(item => item.id === fixedIds[key]) : null);
    const body = JSON.stringify({ name: definition.name, nodes: definition.nodes, connections: definition.connections, settings: definition.settings });
    let id = existing?.id;
    if (id) {
      await fetch(`${base}/api/v1/workflows/${id}`, { method: 'PUT', headers: { 'X-N8N-API-KEY': apiKey, 'content-type': 'application/json' }, body });
    } else {
      const created = await fetch(`${base}/api/v1/workflows`, { method: 'POST', headers: { 'X-N8N-API-KEY': apiKey, 'content-type': 'application/json' }, body }).then(response => response.json());
      id = created.id;
    }
    await fetch(`${base}/api/v1/workflows/${id}/activate`, { method: 'POST', headers: { 'X-N8N-API-KEY': apiKey } });
    const saved = await fetch(`${base}/api/v1/workflows/${id}`, { headers: { 'X-N8N-API-KEY': apiKey } }).then(response => response.json());
    writeFileSync(join(outDir, `${key}_${definition.name.replace(/[^\w\u4e00-\u9fa5]+/g, '_')}.json`), JSON.stringify(saved, null, 2));
    console.log(`[push] ${key} -> ${id} ${definition.name}`);
  }
}

for (const [key, definition] of Object.entries(build)) {
  writeFileSync(join(outDir, `${key}_plan.json`), JSON.stringify(definition, null, 2));
}

if (process.argv.includes('--push')) {
  await push();
} else {
  console.log('built', Object.keys(build).join(', '));
}
