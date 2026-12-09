// ENG-01 分层健康探测：进程端口 / 容器网络 / 业务调用可复用同一份矩阵。
// 默认只做前两层（快、无副作用）；业务探针见 business-probes.mjs。
// 用法：
//   node 06_n8n调度/verify/stack-health.mjs
//   node 06_n8n调度/verify/stack-health.mjs --json --out E:\D06_evidence\health.json
// 退出码：0 全部必需项通过；1 有必需项失败。
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const projectArg = (() => { const i = args.indexOf('--project'); return i >= 0 ? args[i + 1] : null; })();
const projectRoot = resolve(projectArg ?? resolve(here, '..', '..'));

const asJson = args.includes('--json');
const outIndex = args.indexOf('--out');
const outFile = outIndex >= 0 ? args[outIndex + 1] : null;
const allowMissing = args.includes('--allow-missing');
const requireTts = args.includes('--require-tts');

const STUDIO_CONTAINER = process.env.STUDIO_CONTAINER ?? 'douyin-studio-studio-1';
const N8N_CONTAINER = process.env.N8N_CONTAINER ?? 'n8n';

async function probeHttp(name, url, { headers = {}, expect = [200], timeout = 4000, requireField = null } = {}) {
  const started = Date.now();
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
    const statusOk = expect.includes(response.status);
    const fieldOk = requireField ? Boolean(body && body[requireField]) : true;
    return { name, layer: 'process', url, ok: statusOk && fieldOk, status: response.status, ms: Date.now() - started,
      body: typeof body === 'string' ? body : summarize(body) };
  } catch (error) {
    return { name, layer: 'process', url, ok: false, status: null, ms: Date.now() - started, error: describeError(error) };
  }
}

function describeError(error) {
  return error?.cause?.code ?? error?.code ?? error?.name ?? String(error?.message ?? error);
}

function summarize(value) {
  if (Array.isArray(value)) return value.map(item => summarize(item));
  if (!value || typeof value !== 'object') return value;
  const keep = ['name', 'status', 'ready', 'ok', 'version', 'service', 'model', 'engine_ready', 'busy', 'timezone', 'uptime_s'];
  const picked = {};
  for (const key of keep) if (key in value) picked[key] = value[key];
  return Object.keys(picked).length ? picked : Object.keys(value).slice(0, 8);
}

// 从容器内探测：studio 依赖的容器地址和宿主机端口，必须在容器网络里也成立。
function containerProbe(container, targets) {
  const script = `
const targets = ${JSON.stringify(targets)};
(async () => {
  const results = [];
  for (const [name, url] of Object.entries(targets)) {
    const started = Date.now();
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      const text = await r.text();
      let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 120); }
      results.push({ name, url, status: r.status, ok: r.ok, ms: Date.now() - started, body });
    } catch (e) {
      results.push({ name, url, status: null, ok: false, ms: Date.now() - started, error: (e && e.cause && (e.cause.code || e.cause.name)) || e.code || e.name || String(e.message) });
    }
  }
  console.log(JSON.stringify(results));
})();
`;
  const result = spawnSync('docker', ['exec', container, 'node', '-e', script], { encoding: 'utf8', timeout: 30000 });
  if (result.status !== 0) {
    return [{ name: `container:${container}`, layer: 'container', ok: false, error: (result.stderr || result.stdout || `exit ${result.status}`).trim().slice(-400) }];
  }
  try { return JSON.parse(result.stdout.trim().split('\n').at(-1)).map(item => ({ ...item, layer: 'container', container })); }
  catch (error) { return [{ name: `container:${container}`, layer: 'container', ok: false, error: `输出无法解析：${error.message}`, raw: result.stdout.slice(0, 300) }]; }
}

function dockerState(name) {
  const result = spawnSync('docker', ['inspect', '--format', '{{.State.Status}}', name], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

const hostChecks = await Promise.all([
  probeHttp('studio', 'http://127.0.0.1:8787/api/health', { headers: { 'x-studio-request': '1' }, requireField: null }),
  probeHttp('asset', 'http://127.0.0.1:8101/health'),
  probeHttp('video', 'http://127.0.0.1:8102/health'),
  probeHttp('renderer', 'http://127.0.0.1:18767/health', { expect: [200], requireField: 'ready' }),
  probeHttp('director', 'http://127.0.0.1:17861/healthz'),
  probeHttp('ops', 'http://127.0.0.1:8788/health'),
  probeHttp('n8n', 'http://127.0.0.1:5678/healthz'),
]);

// studio 自身对依赖的判断（容器内口径），与服务端 /api/health 一致。
const studioDetail = hostChecks.find(item => item.name === 'studio')?.body;
const studioFlags = Array.isArray(studioDetail) ? Object.fromEntries(studioDetail.map(item => [item.name, item.ready])) : {};

const containerChecks = [
  ...containerProbe(STUDIO_CONTAINER, {
    'asset-service:8101': 'http://asset-service:8101/health',
    'studio-video:8102': 'http://studio-video:8102/health',
    'studio-portrait:8110': 'http://studio-portrait:8110/health',
    'studio-tts:5000': 'http://studio-tts:5000/health',
    'host.renderer:18767': 'http://host.docker.internal:18767/health',
    'host.director:17861': 'http://host.docker.internal:17861/healthz',
    'host.ops:8788': 'http://host.docker.internal:8788/health',
  }),
  ...containerProbe(N8N_CONTAINER, {
    'host.ops:8788': 'http://host.docker.internal:8788/health',
  }),
];

const containers = Object.fromEntries(
  ['douyin-studio-studio-1', 'douyin-studio-studio-video-1', 'douyin-studio-studio-portrait-1', 'douyin-studio-studio-tts-1', 'asset-service', 'video-service', N8N_CONTAINER]
    .map(name => [name, dockerState(name)]),
);

// 必需项：studio / renderer / director / ops / n8n 端口在线；渲染与素材容器网络可达。
// 配音容器默认是警告项（voice profile 可选），-WithVoice 启动时加 --require-tts 升级为必需。
const required = ['studio', 'renderer', 'director', 'ops', 'n8n'];
const failedHost = hostChecks.filter(item => required.includes(item.name) && !item.ok);
const isTts = item => /studio-tts/.test(item.name ?? '') || /studio-tts/.test(item.url ?? '');
const failedContainer = containerChecks.filter(item => !item.ok && !isTts(item) && /host\.|studio-video|studio-portrait|asset-service/.test(item.name));
const failedOptional = containerChecks.filter(item => !item.ok && isTts(item) && requireTts);

const report = {
  at: new Date().toISOString(),
  projectRoot,
  layers: {
    process: hostChecks,
    container: containerChecks,
  },
  containers,
  studioFlags,
  summary: {
    ok: failedHost.length === 0 && failedContainer.length === 0 && failedOptional.length === 0,
    failed: [...failedHost.map(item => `process:${item.name}`), ...failedContainer.map(item => `container:${item.url ?? item.name}`), ...failedOptional.map(item => `container:${item.url ?? item.name}`)],
    warned: containerChecks.filter(item => !item.ok && isTts(item)).map(item => `container:${item.url ?? item.name}`),
    requireTts,
  },
};

if (outFile) {
  mkdirSync(dirname(resolve(outFile)), { recursive: true });
  writeFileSync(resolve(outFile), JSON.stringify(report, null, 2) + '\n', 'utf8');
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`# ENG-01 健康矩阵 ${report.at}`);
  console.log('\n[进程/宿主端口]');
  for (const item of hostChecks) console.log(` ${item.ok ? 'OK  ' : 'FAIL'} ${item.name.padEnd(9)} ${item.url} ${item.status ?? item.error ?? ''}`);
  console.log('\n[容器网络]');
  for (const item of containerChecks) console.log(` ${item.ok ? 'OK  ' : (report.summary.warned.includes(`container:${item.url ?? item.name}`) ? 'WARN' : 'FAIL')} ${String(item.container ?? '').padEnd(24)} ${item.name.padEnd(22)} ${item.status ?? item.error ?? ''}`);
  console.log('\n[容器状态]');
  for (const [name, state] of Object.entries(containers)) console.log(` ${state === 'running' ? 'OK  ' : 'FAIL'} ${name}: ${state ?? 'missing'}`);
  if (studioFlags.video !== undefined) console.log(`\n studio /api/health 口径：${JSON.stringify(studioFlags)}`);
  if (report.summary.warned.length) console.log(`警告项：${report.summary.warned.join(', ')}（配音容器未就绪，voice 阶段会失败并保留失败状态）`);
  console.log(`\n结论：${report.summary.ok ? '全部必需项通过' : `失败项 ${report.summary.failed.join(', ')}`}`);
}

process.exit(report.summary.ok || allowMissing ? 0 : 1);
