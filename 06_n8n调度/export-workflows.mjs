// 从真实 n8n 容器导出全部工作流并生成版本清单。
// 用法：node 06_n8n调度/export-workflows.mjs [--date 2026-12-09] [--out-dir 06_n8n调度/workflows/export/<date>]
// 导出物只允许 credential id/name 引用；发现真实凭据值立即失败，不写入仓库。
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { scanWorkflowObject } from './verify/verify-workflow-export.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const args = process.argv.slice(2);
const dateArg = (() => { const i = args.indexOf('--date'); return i >= 0 ? args[i + 1] : '2026-12-09'; })();
const outArg = (() => { const i = args.indexOf('--out-dir'); return i >= 0 ? args[i + 1] : `06_n8n调度/workflows/export/${dateArg}`; })();
const exportDir = resolve(repoRoot, outArg);
const versions = JSON.parse(readFileSync(resolve(repoRoot, 'stack/versions.json'), 'utf8'));
const ports = JSON.parse(readFileSync(resolve(repoRoot, 'stack/ports.json'), 'utf8'));
const n8nContainer = ports.services.n8n.container;
const containerExportDir = '/tmp/t1-1-workflow-export';

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', timeout: options.timeout ?? 120000 });
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(' ')} 失败: ${(result.stderr || result.stdout || `exit ${result.status}`).trim().slice(-600)}`);
  }
  return result.stdout.trim();
}

function sanitizeFileName(name) {
  return String(name ?? 'workflow').replace(/[^\w\u4e00-\u9fa5-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'workflow';
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

run('docker', ['exec', n8nContainer, 'sh', '-c', `rm -rf ${containerExportDir} && mkdir -p ${containerExportDir}`]);
run('docker', ['exec', n8nContainer, 'n8n', 'export:workflow', '--all', '--separate', '--pretty', `--output=${containerExportDir}`]);

const n8nVersion = run('docker', ['exec', n8nContainer, 'n8n', '--version']).split(/\s+/).at(-1);
// 摘要按镜像引用查；容器名不是镜像名。
const n8nImageRef = versions.n8n.image.split('@')[0];
const digest = run('docker', ['image', 'inspect', n8nImageRef, '--format', '{{index .RepoDigests 0}}']);
const source = `n8n:${n8nContainer}:/home/node/.n8n/database.sqlite`;

const tempDir = mkdtempSync(join(tmpdir(), 't11-n8n-export-'));
let rawFiles = [];
try {
  run('docker', ['cp', `${n8nContainer}:${containerExportDir}/.`, tempDir]);
  rawFiles = readdirSync(tempDir).filter(file => file.toLowerCase().endsWith('.json')).sort();
  if (!rawFiles.length) throw new Error('n8n 导出目录中没有 JSON 工作流');

  const findings = [];
  const workflows = [];
  for (const file of rawFiles) {
    const raw = readFileSync(join(tempDir, file));
    let json;
    try { json = JSON.parse(raw.toString('utf8')); }
    catch (error) { throw new Error(`${file} 不是合法 JSON: ${error.message}`); }
    findings.push(...scanWorkflowObject(json, String(json.id ?? file)).map(item => ({ ...item, file })));
    const id = String(json.id ?? json.workflowId ?? `wf-${workflows.length + 1}`);
    const name = String(json.name ?? 'unnamed');
    const fileName = `${id}-${sanitizeFileName(name)}.json`;
    const content = Buffer.from(JSON.stringify(json, null, 2) + '\n', 'utf8');
    workflows.push({
      id,
      name,
      active: Boolean(json.active),
      updatedAt: json.updatedAt ?? json.updated_at ?? null,
      file: fileName,
      sha256: sha256(content),
      source,
      n8n_version: n8nVersion,
      _content: content,
    });
  }
  if (findings.length) {
    const detail = findings.slice(0, 20).map(item => `${item.file}:${item.path}:${item.reason}`).join('\n');
    throw new Error(`导出物包含疑似凭据值，已中止写入 Git：\n${detail}`);
  }

  workflows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  mkdirSync(exportDir, { recursive: true });
  for (const item of workflows) {
    writeFileSync(join(exportDir, item.file), item._content, 'utf8');
    delete item._content;
  }
  const manifest = {
    schema: 'n8n-workflow-manifest/1',
    exported_at: new Date().toISOString(),
    n8n_version: n8nVersion,
    image_digest: digest,
    source,
    count: workflows.length,
    expected_count: 19,
    credential_policy: '仅允许 credential id/name 引用；禁止密码/Cookie/Token/JWT/PEM 值；允许普通 value/data 业务字段。',
    workflows,
  };
  writeFileSync(join(exportDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ result: 'OK', exportDir: exportDir.replace(/\\/g, '/'), count: workflows.length, n8nVersion, digest, source }, null, 2));
  if (workflows.length !== 19) {
    console.error(`警告：导出 ${workflows.length} 条，计划基线为 19 条；请核对 DB 与清单。`);
    process.exitCode = 1;
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
  try { run('docker', ['exec', n8nContainer, 'sh', '-c', `rm -rf ${containerExportDir}`]); } catch { }
}
