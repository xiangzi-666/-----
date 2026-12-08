import { writeFileSync } from 'node:fs';

export const stages = ['direct', 'review', 'compile', 'render', 'voice', 'compose', 'quality'];

export function workflow(token) {
  const webhook = { id: 'webhook', webhookId: 'douyin-studio-v1', name: '接收制作任务', type: 'n8n-nodes-base.webhook',
    typeVersion: 2, position: [0, 0], parameters: { httpMethod: 'POST', path: 'douyin-studio-v1', responseMode: 'onReceived' } };
  const nodes = [webhook, ...stages.map((stage, index) => ({
    id: stage, name: stage, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [250 * (index + 1), 0],
    parameters: { method: 'POST', url: `http://studio:8787/internal/stages/${stage}`, sendHeaders: true,
      headerParameters: { parameters: [{ name: 'x-studio-key', value: token }] }, sendBody: true,
      specifyBody: 'json', jsonBody: `={{ JSON.stringify({id: $('接收制作任务').first().json.body.id, dispatch: $('接收制作任务').first().json.body.dispatch, execution: $execution.id}) }}`,
      options: { timeout: 900000 } },
  }))];
  const connections = Object.fromEntries(nodes.slice(0, -1).map((node, index) =>
    [node.name, { main: [[{ node: nodes[index + 1].name, type: 'main', index: 0 }]] }]));
  return { id: 'DouyinStudioV1', name: '抖音制作台 · 生产 v1', nodes, connections, active: false,
    settings: { executionOrder: 'v1', saveDataErrorExecution: 'none', saveDataSuccessExecution: 'none' } };
}

if (process.argv[2]) {
  const { readFileSync } = await import('node:fs');
  const token = readFileSync(process.argv[2], 'utf8').trim();
  writeFileSync(process.argv[3], JSON.stringify(workflow(token), null, 2));
}
