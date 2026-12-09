// 版本/镜像/配置/工作流漂移唯一检查器。声明值来自 stack/versions.json，实际值来自运行中的进程与容器。
// 用法：node 06_n8n调度/verify/stack-versions.mjs [--json] [--out <file>] [--allow-drift]
// 退出码：0 全部检查通过；1 任一检查失败。
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync, mkdirSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const allowDrift = args.includes('--allow-drift');
const outIndex = args.indexOf('--out');
const outFile = outIndex >= 0 ? args[outIndex + 1] : null;

const versions = JSON.parse(readFileSync(resolve(repoRoot, 'stack/versions.json'), 'utf8'));
const ports = JSON.parse(readFileSync(resolve(repoRoot, 'stack/ports.json'), 'utf8'));

const checks = [];
function add(name, ok, expected, actual, error = null) {
  checks.push({ name, ok: Boolean(ok), expected, actual, error });
}
function normalizeVersion(text) {
  return String(text ?? '').trim().replace(/^v/i, '').split(/\s+/)[0];
}
function normalizePath(text) {
  return String(text ?? '').replace(/\\/g, '/').toLowerCase();
}
function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', timeout: options.timeout ?? 20000, shell: false });
  if (result.status !== 0) {
    return { ok: false, stdout: '', stderr: (result.stderr || result.stdout || `exit ${result.status}`).trim() };
  }
  return { ok: true, stdout: result.stdout.trim(), stderr: '' };
}
function injected(envName) {
  return process.env[envName] ? String(process.env[envName]) : null;
}

// 1. 宿主 Node：绝对路径 + 锁定版本；注入值用于错误注入测试。
const hostNodePath = versions.host_node.path_windows ?? versions.host_node.path;
const hostNodeVersion = normalizeVersion(injected('T1_INJECT_HOST_NODE_VERSION') ?? run(hostNodePath, ['--version']).stdout);
add('host_node_path', existsSync(hostNodePath), hostNodePath, existsSync(hostNodePath) ? hostNodePath : 'missing');
add('host_node_version', hostNodeVersion === versions.host_node.version, versions.host_node.version, hostNodeVersion);

// 2. 容器 Node：两个容器都必须为锁定版本。
const studioContainer = ports.services.studio.container;
const n8nContainer = ports.services.n8n.container;
for (const container of [studioContainer, n8nContainer]) {
  const result = run('docker', ['exec', container, 'node', '--version']);
  const actual = normalizeVersion(injected('T1_INJECT_CONTAINER_NODE_VERSION') ?? result.stdout);
  add(`container_node:${container}`, result.ok && actual === versions.container_node.version,
    versions.container_node.version, result.ok ? actual : result.stderr);
}

// 3. n8n 版本与镜像摘要。
const n8nVersionResult = run('docker', ['exec', n8nContainer, 'n8n', '--version']);
const n8nVersion = normalizeVersion(injected('T1_INJECT_N8N_VERSION') ?? n8nVersionResult.stdout);
add('n8n_version', n8nVersionResult.ok && n8nVersion === versions.n8n.version,
  versions.n8n.version, n8nVersionResult.ok ? n8nVersion : n8nVersionResult.stderr);

// 镜像摘要必须按镜像引用查（容器名不是镜像名），并同时核对运行中容器的镜像 ID。
const n8nImageRef = versions.n8n.image.split('@')[0];
const digestResult = run('docker', ['image', 'inspect', n8nImageRef, '--format', '{{index .RepoDigests 0}}']);
const digestText = injected('T1_INJECT_N8N_DIGEST') ?? digestResult.stdout;
const digestOk = digestResult.ok && digestText.includes(versions.n8n.expected_digest.replace('sha256:', ''));
add('n8n_image_digest', digestOk, versions.n8n.expected_digest, digestResult.ok ? digestText : digestResult.stderr);

const runningImage = run('docker', ['inspect', '--format', '{{.Image}}', n8nContainer]);
const runningImageId = runningImage.ok ? runningImage.stdout.trim().replace('sha256:', '') : runningImage.stderr;
add('n8n_running_image', runningImage.ok && runningImageId === versions.n8n.expected_digest.replace('sha256:', ''),
  versions.n8n.expected_digest, runningImageId);

// 4. Python 实际版本。
const pythonResult = run(versions.python.path, ['--version']);
const pythonRaw = injected('T1_INJECT_PYTHON_VERSION') ?? pythonResult.stdout;
const pythonVersion = String(pythonRaw).trim().replace(/^Python\s*/i, '').split(/\s+/)[0];
add('python_version', pythonResult.ok && pythonVersion === versions.python.version,
  versions.python.version, pythonResult.ok ? pythonVersion : pythonResult.stderr);

// 5. studio/studio-video 容器挂载与官方 runtime 一致。
for (const [container, expected] of Object.entries(versions.expected_mounts ?? {})) {
  const mountsResult = run('docker', ['inspect', '--format', '{{json .Mounts}}', container]);
  let mountOk = mountsResult.ok;
  let mountActual = mountsResult.ok ? mountsResult.stdout : mountsResult.stderr;
  if (mountsResult.ok) {
    try {
      const mounts = JSON.parse(mountsResult.stdout);
      const byDestination = Object.fromEntries(mounts.map(item => [item.Destination, item.Source]));
      const mismatches = [];
      for (const [destination, expectedSource] of Object.entries(expected)) {
        const actualSource = byDestination[destination];
        if (!actualSource || normalizePath(actualSource) !== normalizePath(expectedSource)) {
          mismatches.push(`${destination}:${actualSource ?? 'missing'}`);
        }
      }
      mountOk = mismatches.length === 0;
      mountActual = mountOk ? byDestination : mismatches.join(', ');
    } catch (error) {
      mountOk = false;
      mountActual = `mount JSON parse failed: ${error.message}`;
    }
  }
  add(`container_mounts:${container}`, mountOk, expected, mountActual);
}

// 5.1 宿主 8102 必须由正式 studio-video 发布；legacy 必须停用。
const videoDefinition = ports.services['studio-video'];
const binding = `${videoDefinition.host_bind ?? '127.0.0.1'}:${videoDefinition.host_port}`;
const publishedResult = run('docker', ['port', videoDefinition.container, `${videoDefinition.internal_port}/tcp`]);
add('studio_video_published_port',
  publishedResult.ok && publishedResult.stdout.split(/\s+/).includes(binding),
  binding, publishedResult.ok ? publishedResult.stdout : publishedResult.stderr);

const legacyContainer = ports.services['video-service'].container;
const legacyStateResult = run('docker', ['inspect', '--format', '{{.State.Status}}', legacyContainer]);
add('legacy_video_service_stopped', legacyStateResult.ok && legacyStateResult.stdout === 'exited',
  'exited', legacyStateResult.ok ? legacyStateResult.stdout : legacyStateResult.stderr);
const legacyRestartResult = run('docker', ['inspect', '--format', '{{.HostConfig.RestartPolicy.Name}}', legacyContainer]);
add('legacy_video_service_restart_no', legacyRestartResult.ok && legacyRestartResult.stdout === 'no',
  'no', legacyRestartResult.ok ? legacyRestartResult.stdout : legacyRestartResult.stderr);

// 5.2 8790 验证实例最终停用（exited + restart=no），不得成为第二套生产。
const validationContainer = ports.services['studio-integ-20261209'].container;
const validationStateResult = run('docker', ['inspect', '--format', '{{.State.Status}}', validationContainer]);
add('validation_instance_stopped', validationStateResult.ok && validationStateResult.stdout !== 'running',
  'exited', validationStateResult.ok ? validationStateResult.stdout : validationStateResult.stderr);
const validationRestartResult = run('docker', ['inspect', '--format', '{{.HostConfig.RestartPolicy.Name}}', validationContainer]);
add('validation_instance_restart_no', validationRestartResult.ok && validationRestartResult.stdout === 'no',
  'no', validationRestartResult.ok ? validationRestartResult.stdout : validationRestartResult.stderr);

// 5.3 运行使用的官方 compose 必须与 Git 代码根中的 compose.yaml 字节语义一致：
// 防止再次出现"本机改了但没有提交"的配置漂移（8102 端口映射就是这样漏掉的）。
const officialCompose = ports.official_compose_file;
const gitCompose = resolve(repoRoot, 'compose.yaml');
const normalizeCompose = text => String(text).replace(/\r\n/g, '\n').replace(/\s+$/, '');
let composeConsistent = false;
let composeActual = 'missing';
if (existsSync(officialCompose) && existsSync(gitCompose)) {
  try {
    const officialText = normalizeCompose(readFileSync(officialCompose, 'utf8'));
    const gitText = normalizeCompose(readFileSync(gitCompose, 'utf8'));
    composeConsistent = officialText === gitText;
    composeActual = composeConsistent ? 'identical' : 'differs';
  } catch (error) {
    composeActual = `read failed: ${error.message}`;
  }
}
add('official_compose_matches_git', composeConsistent, 'identical', composeActual);


// 6. 8791 运行器 runtime/project 必须指向正式项目，不得是 C 盘或验收目录。
let runnerOk = false;
let runnerActual = null;
try {
  const response = await fetch(ports.services['review-runner-8791'].health, { signal: AbortSignal.timeout(4000) });
  const body = await response.json();
  runnerActual = { runtime: body.runtime, project: body.project, hasToken: body.hasToken };
  const forbidden = versions.expected_runtime.forbidden_runtime_prefixes.map(normalizePath);
  runnerOk = response.ok && Boolean(body.ready) && body.hasToken
    && normalizePath(body.runtime) === normalizePath(versions.expected_runtime.review_runner)
    && normalizePath(body.project) === normalizePath(versions.expected_runtime.runtime_root)
    && !forbidden.some(prefix => normalizePath(body.runtime).startsWith(prefix) || normalizePath(body.project).startsWith(prefix));
} catch (error) {
  runnerActual = error?.cause?.code ?? error?.message ?? String(error);
}
add('review_runner_runtime', runnerOk, versions.expected_runtime, runnerActual);

// 7. 工作流漂移：manifest 数量与 n8n DB 数量、字段摘要一致。
const manifestPath = resolve(repoRoot, '06_n8n调度/workflows/export/2026-12-09/manifest.json');
let manifest = null;
if (existsSync(manifestPath)) {
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); }
  catch (error) { add('workflow_manifest_parse', false, 'valid JSON', error.message); }
} else {
  add('workflow_manifest_exists', false, manifestPath, 'missing');
}

async function databaseWorkflows() {
  const tmp = mkdtempSync(join(tmpdir(), 't11-n8n-db-'));
  try {
    const dbPath = join(tmp, 'database.sqlite');
    const copy = run('docker', ['cp', `${n8nContainer}:/home/node/.n8n/database.sqlite`, dbPath]);
    if (!copy.ok) throw new Error(copy.stderr);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('SELECT id, name, active, updatedAt FROM workflow_entity ORDER BY id').all();
    db.close();
    return rows;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (manifest) {
  const expectedCount = Number(injected('T1_INJECT_WORKFLOW_COUNT') ?? manifest.count ?? 0);
  let dbRows = [];
  let dbError = null;
  try { dbRows = await databaseWorkflows(); } catch (error) { dbError = error.message; }
  const actualCount = dbRows.length;
  const countOk = actualCount === expectedCount;
  add('workflow_count', countOk, expectedCount, dbError ? `db-error: ${dbError}` : actualCount);

  const index = new Map(manifest.workflows?.map(item => [String(item.id), item]) ?? []);
  const drift = [];
  // 清单里 active 是布尔值，SQLite 里是 0/1，比较前统一成布尔语义。
  const asBool = value => (value === true || value === 1 || value === '1' || value === 'true');
  for (const row of dbRows) {
    const entry = index.get(String(row.id));
    if (!entry) { drift.push(`${row.id}:missing-in-manifest`); continue; }
    if (String(entry.name) !== String(row.name)) drift.push(`${row.id}:name`);
    if (asBool(entry.active) !== asBool(row.active)) drift.push(`${row.id}:active`);
  }
  add('workflow_fields', drift.length === 0 && !dbError, 'no drift', dbError ? `db-error: ${dbError}` : (drift.join(', ') || 'no drift'));
  if (!countOk || drift.length || dbError) {
    checks.push({ name: 'workflow_drift', ok: allowDrift, expected: 'no drift',
      actual: dbError ? `db-error: ${dbError}` : drift.join(', ') || 'no drift',
      error: allowDrift ? 'allowed by --allow-drift' : null });
  } else {
    add('workflow_drift', true, 'no drift', 'no drift');
  }
}

const ok = checks.every(item => item.ok || item.name === 'workflow_drift');
const report = {
  at: new Date().toISOString(),
  versions_file: 'stack/versions.json',
  allowDrift,
  ok,
  checks,
  failures: checks.filter(item => !item.ok).map(item => item.name),
};
const output = JSON.stringify(report, null, 2) + '\n';
if (outFile) {
  const target = resolve(repoRoot, outFile);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, output, 'utf8');
}
if (asJson || true) console.log(output);
process.exit(ok ? 0 : 1);
