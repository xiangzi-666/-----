// 真实本地 llama.cpp 请求验收：走统一执行层 → llama-cpp 适配器 → 本机 18080。
// 只读调用，不写生产库；用于证明“配置的模型能真实返回、参数真实下发、usage 真实记录”。
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const { createExecutionLayer } = await import(pathToFileURL(join(repo, 'studio', 'execution', 'index.mjs')).href);

const base = process.env.LLAMA_BASE ?? 'http://127.0.0.1:18080/v1';
const modelName = process.env.LLAMA_MODEL ?? 'qwen3-4b-instruct';
const runtime = mkdtempSync(join(tmpdir(), 'llama-accept-'));
const execution = createExecutionLayer();

const started = Date.now();
const result = await execution.executeModel({
  adapterId: 'llama-cpp',
  model: { providerId: 'local-llama', modelId: 'local-qwen3', modelName, baseUrl: base },
  messages: [
    { role: 'system', content: '只输出 JSON，不要 Markdown。' },
    { role: 'user', content: '返回 {"ok":true,"n":3}' },
  ],
  responseFormat: { type: 'json_object' },
  context: { jobId: 'acceptance-local', stage: 'acceptance', attempt: 1, timeoutMs: 60000 },
  modelCapabilities: null,
});
const report = {
  checkedAt: new Date().toISOString(),
  adapterId: 'llama-cpp',
  baseUrl: base,
  model: modelName,
  durationMs: Date.now() - started,
  ok: result.ok,
  status: result.status,
  text: result.output?.text?.slice(0, 200) ?? null,
  usage: result.usage,
  error: result.error,
  runtime,
};
writeFileSync(join(runtime, 'result.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!result.ok) process.exit(1);
