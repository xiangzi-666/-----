// 唯一健康探测引擎。所有 URL/容器名/PID 路径均来自 stack/ports.json。
// 用法：node 06_n8n调度/verify/stack-health.mjs [--json] [--out <file>] [--require-tts] [--allow-missing]
// 退出码：0 必需项通过；1 有必需项失败。
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const args = process.argv.slice(2);
const projectArg = (() => { const i = args.indexOf('--project'); return i >= 0 ? args[i + 1] : null; })();
const asJson = args.includes('--json');
const outIndex = args.indexOf('--out');
const outFile = outIndex >= 0 ? args[outIndex + 1] : null;
const allowMissing = args.includes('--allow-missing');
const requireTts = args.includes('--require-tts');

const ports = JSON.parse(readFileSync(resolve(repoRoot, 'stack/ports.json'), 'utf8'));
const services = ports.services;
const runtimeRoot = ports.runtime_root;

const hostHeaders = {
  studio: { 'x-studio-request': '1' },
};

function isTimeoutError(error) {
  const name = error?.name ?? '';
  return name === 'TimeoutError' || name === 'AbortError';
}

// 探测失败分两类：连接被拒/进程不存在是确定性故障，立即判定；
// 超时往往是级联抖动（例如 tts 停止后 studio 变慢、ops /health 被拖到阈值边缘），
// 因此对超时类错误重试一次并放宽阈值，避免把噪声报成故障。
async function probeHttp(name, url, { headers = {}, expect = [200], timeout = 6000, retries = 1, requireField = null } = {}) {
  const started = Date.now();
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
      const text = await response.text();
      let body = null;
      try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
      const statusOk = expect.includes(response.status);
      const fieldOk = requireField ? Boolean(body && body[requireField]) : true;
      return { name, layer: 'process', url, ok: statusOk && fieldOk, status: response.status, ms: Date.now() - started,
        attempts: attempt + 1, body: typeof body === 'string' ? body : summarize(body) };
    } catch (error) {
      last = { name, layer: 'process', url, ok: false, status: null, ms: Date.now() - started, error: describeError(error), attempts: attempt + 1 };
      if (!isTimeoutError(error)) break;
    }
  }
  return last;
}

function describeError(error) {
  return error?.cause?.code ?? error?.code ?? error?.name ?? String(error?.message ?? error);
}

function summarize(value) {
  if (Array.isArray(value)) return value.map(item => summarize(item));
  if (!value || typeof value !== 'object') return value;
  const keep = ['name', 'status', 'ready', 'ok', 'version', 'runtime', 'project', 'service', 'model', 'engine_ready', 'busy', 'hasToken', 'timezone', 'uptime_s'];
  const picked = {};
  for (const key of keep) if (key in value) picked[key] = value[key];
  return Object.keys(picked).length ? picked : Object.keys(value).slice(0, 8);
}

function containerProbe(container, targets) {
  const script = `
const targets = ${JSON.stringify(targets)};
const TIMEOUT = 4500;
const isTimeout = (e) => {
  const n = e && e.name;
  return n === 'TimeoutError' || n === 'AbortError';
};
(async () => {
  const results = [];
  for (const [name, url] of Object.entries(targets)) {
    const started = Date.now();
    let item = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
        const text = await r.text();
        let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 120); }
        item = { name, url, status: r.status, ok: r.ok, ms: Date.now() - started, body, attempts: attempt + 1 };
        break;
      } catch (e) {
        item = { name, url, status: null, ok: false, ms: Date.now() - started,
          error: (e && e.cause && (e.cause.code || e.cause.name)) || e.code || e.name || String(e.message), attempts: attempt + 1 };
        if (!isTimeout(e) || attempt === 1) break;
      }
    }
    results.push(item);
  }
  console.log(JSON.stringify(results));
})();
`;
  const result = spawnSync('docker', ['exec', container, 'node', '-e', script], { encoding: 'utf8', timeout: 30000 });
  if (result.status !== 0) {
    return [{ name: `container:${container}`, layer: 'container', container, ok: false,
      error: (result.stderr || result.stdout || `exit ${result.status}`).trim().slice(-400) }];
  }
  try {
    return JSON.parse(result.stdout.trim().split('\n').at(-1)).map(item => ({ ...item, layer: 'container', container }));
  } catch (error) {
    return [{ name: `container:${container}`, layer: 'container', container, ok: false,
      error: `输出无法解析：${error.message}`, raw: result.stdout.slice(0, 300) }];
  }
}

function dockerState(name) {
  const result = spawnSync('docker', ['inspect', '--format', '{{.State.Status}}', name], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

const processServices = Object.entries(services).filter(([, def]) => def.health_layer === 'process' && def.health);
const hostChecks = await Promise.all(processServices.map(([name, def]) =>
  probeHttp(name, def.health, { headers: hostHeaders[name] ?? {} })));

// 宿主 8102 属于 legacy，不作为生产健康项；正式视频服务只在容器网络内探测。
// 容器网络内访问宿主服务时必须用 host.docker.internal；ports.json 里的 health 是宿主口径（127.0.0.1），
// 直接在容器里用 127.0.0.1 会指向容器自身，必然 ECONNREFUSED。
function containerHostUrl(definition) {
  const url = new URL(definition.health);
  url.hostname = 'host.docker.internal';
  return url.toString();
}

const containerTargets = {};
for (const [name, def] of Object.entries(services)) {
  if (def.health_layer === 'container' && def.health) containerTargets[name] = def.health;
}
for (const name of ['studio-renderer', 'director', 'ops', 'review-runner-8791']) {
  containerTargets[`host.${name}`] = containerHostUrl(services[name]);
}

const studioContainer = services.studio.container;
const n8nContainer = services.n8n.container;
const containerChecks = [
  ...containerProbe(studioContainer, containerTargets),
  ...containerProbe(n8nContainer, { 'host.ops': containerHostUrl(services.ops) }),
];

const containers = Object.fromEntries(
  Object.entries(services)
    .filter(([, def]) => def.container)
    .map(([name, def]) => [name, { state: dockerState(def.container), managed: def.managed, group: def.group }])
);

// ---- 宿主视频端口归属（8102）----
// 评审运行器在宿主用 http://127.0.0.1:8102；该端口必须由正式 studio-video 发布，
// legacy video-service 必须处于停用状态，否则会出现第二个写入口并抢端口。
function dockerPortPublished(definition) {
  const dockerPort = definition.docker_port ?? `${definition.internal_port}/tcp`;
  const result = spawnSync('docker', ['port', definition.container, dockerPort], { encoding: 'utf8', timeout: 15000 });
  if (result.status !== 0) return { ok: false, raw: (result.stderr || result.stdout || `exit ${result.status}`).trim() };
  return { ok: true, raw: result.stdout.trim() };
}

const videoDefinition = services['studio-video'];
const published = dockerPortPublished(videoDefinition);
const expectedBinding = `${videoDefinition.host_bind ?? '127.0.0.1'}:${videoDefinition.host_port}`;
const bindingOk = published.ok && published.raw.split(/\s+/).includes(expectedBinding);

const hostVideoCheck = await probeHttp('studio-video-host', videoDefinition.host_health, { expect: [200], timeout: 6000 });
const hostVideoIdentityOk = hostVideoCheck.ok && hostVideoCheck.body
  && (typeof hostVideoCheck.body === 'object')
  && (hostVideoCheck.body.service === 'video-service');

const legacyDefinition = services['video-service'];
const legacyState = legacyDefinition?.container ? dockerState(legacyDefinition.container) : null;
const legacyStopped = legacyState !== 'running';

const portChecks = [
  { name: 'port:studio-video-host', layer: 'port', container: videoDefinition.container,
    expected: expectedBinding, actual: published.ok ? published.raw : published.raw, ok: bindingOk },
  { ...hostVideoCheck, name: 'host.studio-video', ok: hostVideoIdentityOk, layer: 'port',
    actual: hostVideoCheck.status ?? hostVideoCheck.error ?? null },
  { name: 'legacy:video-service', layer: 'port', container: legacyDefinition?.container ?? 'video-service',
    expected: 'not-running', actual: legacyState ?? 'missing', ok: legacyStopped },
];

const requiredHost = new Set(
  Object.entries(services)
    .filter(([, def]) => def.group === 'production' && def.health_layer === 'process' && def.health)
    .map(([name]) => name)
);
requiredHost.add('n8n');
const requiredContainerNames = new Set(['studio-video', 'studio-portrait', 'host.studio-renderer', 'host.director', 'host.ops', 'host.review-runner-8791']);

const failedHost = hostChecks.filter(item => requiredHost.has(item.name) && !item.ok);
const isTts = item => /studio-tts/.test(item.name ?? '') || /studio-tts/.test(item.url ?? '');
const failedContainer = containerChecks.filter(item =>
  item.name && requiredContainerNames.has(item.name) && !item.ok && !isTts(item));
const failedOptional = containerChecks.filter(item => isTts(item) && !item.ok && requireTts);

const failedPort = portChecks.filter(item => !item.ok);

const report = {
  at: new Date().toISOString(),
  projectRoot: projectArg ?? repoRoot,
  repoRoot,
  runtimeRoot,
  ports_schema: ports.schema,
  layers: {
    process: hostChecks,
    container: containerChecks,
    port: portChecks,
  },
  containers,
  required: { host: [...requiredHost], container: [...requiredContainerNames], port: portChecks.map(item => item.name) },
  summary: {
    ok: failedHost.length === 0 && failedContainer.length === 0 && failedOptional.length === 0 && failedPort.length === 0,
    failed: [
      ...failedHost.map(item => `process:${item.name}`),
      ...failedContainer.map(item => `container:${item.name ?? item.url}`),
      ...failedOptional.map(item => `container:${item.name ?? item.url}`),
      ...failedPort.map(item => item.name),
    ],
    warned: containerChecks.filter(item => isTts(item) && !item.ok).map(item => `container:${item.name ?? item.url}`),
    requireTts,
  },
};

if (outFile) {
  const target = resolve(repoRoot, outFile);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(report, null, 2) + '\n', 'utf8');
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`# 健康矩阵 ${report.at}（runtime=${runtimeRoot}）`);
  console.log('\n[进程/宿主端口]');
  for (const item of hostChecks) console.log(` ${item.ok ? 'OK  ' : 'FAIL'} ${item.name.padEnd(24)} ${item.url} ${item.status ?? item.error ?? ''}`);
  console.log('\n[容器网络]');
  for (const item of containerChecks) {
    const label = report.summary.warned.includes(`container:${item.name ?? item.url}`) ? 'WARN' : (item.ok ? 'OK  ' : 'FAIL');
    console.log(` ${label} ${String(item.container ?? '').padEnd(26)} ${String(item.name ?? '').padEnd(28)} ${item.status ?? item.error ?? ''}`);
  }
  console.log('\n[容器状态]');
  for (const [name, info] of Object.entries(containers)) console.log(` ${info.state === 'running' ? 'OK  ' : 'INFO'} ${name}: ${info.state ?? 'missing'} (managed=${info.managed}, group=${info.group})`);
  console.log('\n[宿主视频端口 8102]');
  for (const item of portChecks) console.log(` ${item.ok ? 'OK  ' : 'FAIL'} ${item.name.padEnd(28)} ${String(item.actual ?? item.expected ?? '')}`);
  if (report.summary.warned.length) console.log(`警告项：${report.summary.warned.join(', ')}`);
  console.log(`\n结论：${report.summary.ok ? '全部必需项通过' : `失败项 ${report.summary.failed.join(', ')}`}`);
}

process.exit(report.summary.ok || allowMissing ? 0 : 1);
