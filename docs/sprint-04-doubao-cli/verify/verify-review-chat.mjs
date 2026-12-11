#!/usr/bin/env node
/**
 * 真实链路校验：业务角色绑定 → 统一执行层 → 豆包 CLI 适配器 → 宿主桥接 → CLI。
 *
 * 这条脚本走的是 studio 自己的 resolveAgentConfig + pipeline.chat，不是模拟调用：
 * - 模型、适配器、地址、令牌全部来自运行时数据库（.studio-runtime/data.sqlite）；
 * - 会真实调用一次豆包 CLI（按账号积分计费，默认使用最短提示词）；
 * - 事后读取宿主桥接台账 doubao-runs.jsonl，核对“实际 argv 里的模型/强度”与绑定一致。
 *
 * 用法：
 *   node docs/sprint-04-doubao-cli/verify/verify-review-chat.mjs [--role reviewer] [--dry-run]
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openDatabase, createSealer } from '../../../studio/db.mjs';
import { resolveAgentConfig } from '../../../studio/models.mjs';
import { chat } from '../../../studio/pipeline.mjs';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const token = process.argv[index];
  if (token.startsWith('--')) args.set(token.slice(2), process.argv[index + 1] && !process.argv[index + 1].startsWith('--') ? process.argv[++index] : 'true');
}

const runtime = resolve(process.env.STUDIO_RUNTIME ?? '.studio-runtime');
const role = String(args.get('role') ?? 'reviewer');
const dryRun = args.get('dry-run') === 'true';
const ledgerFile = join(runtime, 'doubao-runs.jsonl');

const db = openDatabase(runtime);
// 与 studio/server.mjs 同一把密钥：.studio-runtime/settings.key（十六进制 32 字节）
const settingsKey = (await readFile(join(runtime, 'settings.key'), 'utf8')).trim();
const sealer = createSealer(Buffer.from(settingsKey, 'hex'));

const config = resolveAgentConfig(db, sealer, role, undefined, { requireReady: true });
const effectiveEffort = config.params?.reasoningEffort ?? null;

const report = {
  schema: 'studio.doubao.verify/1',
  role,
  resolved: {
    adapterId: config.adapterId,
    providerProtocol: config.providerProtocol,
    providerName: config.providerName,
    baseUrl: config.url,
    cliModelId: config.model,
    modelId: config.modelId,
    reasoningEffort: effectiveEffort,
    timeoutMs: config.params?.timeoutMs ?? null,
  },
  checks: [],
  call: null,
  ledger: null,
};

function check(name, ok, detail) {
  report.checks.push({ name, ok, detail });
}

check('适配器为豆包 CLI', config.adapterId === 'doubao-cli', String(config.adapterId));
check('供应商协议为 doubao-cli', config.providerProtocol === 'doubao-cli', String(config.providerProtocol));
check('Base URL 指向宿主桥接', /^http:\/\/(127\.0\.0\.1|localhost|host\.docker\.internal):\d+\/v1$/.test(String(config.url)), String(config.url));
check('模型名使用 CLI 模型 ID', typeof config.model === 'string' && config.model.length > 0, String(config.model));
check('令牌来自密封存储', Boolean(config.key), config.key ? `已解密（尾号 ${String(config.key).slice(-4)}）` : '缺失');

if (dryRun) {
  report.mode = 'dry-run';
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.checks.every(item => item.ok) ? 0 : 1);
}

const messages = [
  {
    role: 'system',
    content: '你是动画短片的复核员。只输出严格 JSON，不要解释，不要使用 Markdown 代码块。',
  },
  {
    role: 'user',
    content: '方案摘要：3 个镜头，人物从门口走到桌前坐下，镜头总时长 6 秒，无对白。请按 {"verdict":"pass|revise","score":0-100,"reasons":["..."]} 输出复核结论，最多两条理由。',
  },
];

const started = Date.now();
const result = await chat(config, messages, null, { stage: 'review', agentRole: role });
const elapsedMs = Date.now() - started;

const text = typeof result === 'string' ? result : (result?.text ?? result?.output?.text ?? '');
report.call = {
  ok: Boolean(result) && String(text).trim().length > 0,
  elapsedMs,
  textChars: String(text).length,
  textHead: String(text).slice(0, 400),
  usage: result?.usage ?? null,
  adapterId: result?.adapterId ?? null,
  meta: result?.meta ?? null,
};
check('业务调用返回文本', report.call.ok, `${report.call.textChars} 字符`);

// 台账核对：桥接记录的 requestedModel / effort 必须与业务绑定一致。
try {
  const lines = (await readFile(ledgerFile, 'utf8')).trim().split(/\r?\n/).filter(Boolean);
  const rows = lines.map(line => JSON.parse(line));
  const latest = rows[rows.length - 1] ?? null;
  const matched = rows.filter(row => row.requestedModel === config.model && row.effort === effectiveEffort).slice(-1)[0] ?? null;
  report.ledger = {
    runs: rows.length,
    latest: latest ? {
      runId: latest.runId, status: latest.status, requestedModel: latest.requestedModel,
      confirmedModel: latest.confirmedModel, effort: latest.effort, permissionMode: latest.permissionMode,
      durationMs: latest.durationMs, promptChars: latest.promptChars, toolCalls: latest.toolCalls,
      createdAt: latest.createdAt,
    } : null,
    matchedLastRun: matched ? matched.runId : null,
  };
  check('台账记录模型与绑定一致', Boolean(matched), matched ? `runId=${matched.runId}` : `没有匹配 requestedModel=${config.model} effort=${effectiveEffort} 的记录`);
  check('台账没有记录“已确认模型”（CLI 不返回）', latest?.confirmedModel === null, String(latest?.confirmedModel));
  check('执行使用受限权限模式', latest?.permissionMode === 'ask_risky', String(latest?.permissionMode));
} catch (error) {
  check('台账可读', false, String(error.message ?? error));
}

const ok = report.call.ok && report.checks.every(item => item.ok);
report.ok = ok;
console.log(JSON.stringify(report, null, 2));
process.exit(ok ? 0 : 1);
