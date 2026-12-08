/**
 * 生产评审命令入口（pipeline 之外的手工/回归入口）。
 *
 *   node studio/review/cli.mjs --request review-request.json
 *   node studio/review/cli.mjs --job <jobId> --runtime <studio runtime> --out <证据目录> [--anchors <json>] [--mirror <任务目录>]
 *
 * 退出码：0 技术通过（仍待人工终审）；2 命中硬失败；3 运行/配置错误。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { reviewProduction, buildReviewRequest } from './index.mjs';

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next == null || next.startsWith('--')) args[key] = true;
    else { args[key] = next; index += 1; }
  }
  return args;
}

function loadJson(path, label) {
  if (!existsSync(path)) throw new Error(`${label}不存在：${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

async function jobRequest(args) {
  if (!args.runtime || !args.out) throw new Error('--job 模式需要 --runtime 与 --out');
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(join(resolve(args.runtime), 'studio.sqlite'));
  const row = database.prepare('SELECT record FROM jobs WHERE id=?').get(args.job);
  database.close();
  if (!row) throw new Error(`任务不存在：${args.job}`);
  const job = JSON.parse(row.record);
  let model = null;
  if (args.model) {
    model = loadJson(args.model, '模型配置');
    if (process.env.REVIEW_MODEL_KEY) model.key = process.env.REVIEW_MODEL_KEY;
  }
  return buildReviewRequest(job, {
    runtimeDir: resolve(args.runtime),
    outDir: resolve(args.out),
    mirrorDir: args.mirror ? resolve(args.mirror) : null,
    anchorsPath: args.anchors ? resolve(args.anchors) : null,
    model,
    projectId: args.project ?? null,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let request;
  if (args.request) request = loadJson(resolve(args.request), '评审请求');
  else if (args.job) request = await jobRequest(args);
  else throw new Error('用法：--request <json> 或 --job <id> --runtime <dir> --out <dir>');

  mkdirSync(request.out_dir, { recursive: true });
  const sanitized = {
    ...request,
    model: request.model ? { url: request.model.url, model: request.model.model, capabilities: request.model.capabilities ?? null } : null,
  };
  writeFileSync(join(request.out_dir, 'review-request.json'), JSON.stringify(sanitized, null, 2));

  const result = await reviewProduction(request);
  const summary = {
    job_id: result.report.job_id,
    report: result.reportPath,
    evidence: result.indexPath,
    result: result.report.verdict.result,
    technical_pass: result.report.verdict.technical_pass,
    final_state: result.report.verdict.final_state,
    gate_decision: result.report.verdict.gate_decision,
    blocking_count: result.report.workbench.blocking_count,
    issue_count: result.report.workbench.issue_count,
    semantic: result.report.layers.semantic.status,
    aesthetic_weighted: result.report.aesthetic_weighted,
  };
  console.log(JSON.stringify(summary, null, 2));
  return result.report.verdict.technical_pass ? 0 : 2;
}

main().then(code => { process.exitCode = code; }).catch(error => {
  console.error(`ERROR: ${error?.message ?? error}`);
  process.exitCode = 3;
});
