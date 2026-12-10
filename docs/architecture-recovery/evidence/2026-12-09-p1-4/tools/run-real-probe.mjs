/* 对隔离 smoke 服务执行一次真实能力探测，证据写入 real-probe.json。 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const base = process.env.STUDIO_API ?? 'http://127.0.0.1:8899';
const headers = { 'X-Studio-Request': '1', 'Content-Type': 'application/json' };
const models = await (await fetch(`${base}/api/models`, { headers })).json();
const model = models.find(item => item.modelName === 'qwen3-4b-instruct');
if (!model) throw new Error('未找到 qwen3-4b-instruct；请先启动隔离 smoke 服务');
const started = Date.now();
const response = await fetch(`${base}/api/models/${model.id}/test`, {
  method: 'POST', headers, body: JSON.stringify({ scope: 'full' }),
});
const body = await response.json();
const evidence = {
  generatedAt: new Date().toISOString(),
  api: `${base}/api/models/${model.id}/test`,
  modelId: model.id,
  providerId: model.providerId,
  providerModelName: model.providerModelName,
  status: response.status,
  elapsedMs: Date.now() - started,
  probe: body.probe,
  capabilityMatrix: body.capabilityMatrix,
};
writeFileSync(join(here, '..', 'real-probe.json'), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({
  status: response.status,
  elapsedMs: evidence.elapsedMs,
  summary: body.capabilityMatrix?.summary,
  protocols: body.probe?.protocols,
}, null, 2));
