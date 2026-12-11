/**
 * 统一 MCP 业务工具服务的协议级验收（不依赖 CLI、不消耗积分）。
 *
 * 启动 Director Agent 编译产物里的 stdio MCP 服务，按 MCP 标准跑
 * initialize → tools/list → tools/call，并把结果与真实能力文件逐字段对照。
 *
 * 这验证的是「MCP 服务 + 业务工具」这一层；CLI 侧能否调用由
 * verify/mcp-handshake-probe.mjs 单独取证。
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const outIndex = process.argv.indexOf('--out');
const OUT = path.resolve(HERE, outIndex > 0 ? process.argv[outIndex + 1] : '../evidence/mcp-tool-call.json');
mkdirSync(path.dirname(OUT), { recursive: true });

const AGENT_ROOT = process.env.DIRECTOR_AGENT_ROOT ?? 'E:\\AnimationLab\\director-agent';
const SERVER = path.join(AGENT_ROOT, 'dist', 'tools', 'mcpServer.js');
const CAPABILITIES = process.env.DIRECTOR_ENGINE_CAPABILITIES_PATH ?? 'E:\\AnimationLab\\engine\\engine-capabilities.json';
// 每次验收用独立任务目录：工具调用预算按任务目录累计（tools.jsonl），
// 复用旧目录会让计数直接超预算，看起来像工具坏了。
const RUN = path.join(HERE, '.tool-run', new Date().toISOString().replace(/[:.]/g, '-'));

if (!existsSync(SERVER)) {
  console.error(`未找到 MCP 服务编译产物：${SERVER}（先 npm run build）`);
  process.exit(1);
}
mkdirSync(RUN, { recursive: true });

const policy = {
  allowedTools: ['get_engine_capabilities', 'asset_query'],
  maxToolCalls: 4,
  maxArtifactBytes: 262144,
  toolTimeoutMs: 20000,
  godotDryRun: true,
  godotEndpoint: null,
  assetCatalogPath: null,
  dslSpecPath: 'E:\\AnimationLab\\director-spec',
  pythonPath: 'python',
  knowledgeDir: path.join(AGENT_ROOT, 'knowledge'),
  casesDir: path.join(AGENT_ROOT, 'cases'),
  workspaceDir: path.join(AGENT_ROOT, 'workspace'),
  projectRoot: AGENT_ROOT,
  engineCapabilitiesPath: CAPABILITIES,
  assetIndexPath: 'E:\\抖音流水线\\.studio-runtime\\asset-index.json',
};

const child = spawn(process.execPath, [SERVER], {
  cwd: RUN,
  env: {
    ...process.env,
    DIRECTOR_POLICY: JSON.stringify(policy),
    DIRECTOR_TASK_ID: 'mcp-tool-verify',
    DIRECTOR_TASK_DATA_DIR: path.join(RUN, 'task'),
    DIRECTOR_RUN_DIR: RUN,
    DIRECTOR_PRODUCTION_DIR: path.join(RUN, 'prod'),
  },
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});

const pending = new Map();
let nextId = 1;
const stderr = [];
const requests = [];

createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return;
  const message = JSON.parse(trimmed);
  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  entry(message);
});
createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', (line) => {
  if (line.trim()) stderr.push(line.trim().slice(0, 300));
});

function call(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    requests.push({ id, method, params });
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        resolve({ timedOut: true, method });
      }
    }, 30000);
  });
}

const evidence = { schema: 'mcp-tool-call-verify/1', startedAt: new Date().toISOString(), server: SERVER };

try {
  evidence.initialize = (await call('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'studio-verify', version: '0.1.0' },
  })).result;

  const list = await call('tools/list', {});
  evidence.tools = (list.result?.tools ?? []).map((tool) => ({
    name: tool.name,
    mutating: tool.mutating ?? null,
    required: tool.inputSchema?.required ?? [],
    descriptionHead: String(tool.description ?? '').slice(0, 140),
  }));
  evidence.toolCount = evidence.tools.length;

  const summary = await call('tools/call', {
    name: 'get_engine_capabilities',
    arguments: { summaryOnly: true },
  });
  const summaryPayload = JSON.parse(summary.result?.content?.[0]?.text ?? '{}');
  evidence.callSummary = summaryPayload;

  const verified = await call('tools/call', {
    name: 'get_engine_capabilities',
    arguments: { status: 'verified' },
  });
  const verifiedPayload = JSON.parse(verified.result?.content?.[0]?.text ?? '{}');
  evidence.callVerified = {
    statusCounts: verifiedPayload.statusCounts,
    matched: verifiedPayload.matched,
    ids: (verifiedPayload.capabilities ?? []).map(item => item.id),
    sample: (verifiedPayload.capabilities ?? []).slice(0, 2),
  };

  const denied = await call('tools/call', { name: 'build_dsl', arguments: { shots: [] } });
  evidence.deniedTool = {
    isError: denied.result?.isError === true,
    text: denied.result?.content?.[0]?.text ?? null,
  };

  const manifest = JSON.parse(readFileSync(CAPABILITIES, 'utf8'));
  const counts = { verified: 0, limited: 0, unverified: 0, unsupported: 0 };
  for (const item of manifest.capabilities ?? []) counts[item.status] = (counts[item.status] ?? 0) + 1;
  evidence.manifest = { path: CAPABILITIES, schema: manifest.schema, counts };
  const returnedCounts = summaryPayload.statusCounts ?? {};
  evidence.crossCheck = {
    canvasMatches: JSON.stringify(manifest.canvas) === JSON.stringify(summaryPayload.canvas),
    statusCountsMatch: Object.keys(counts).every(key => counts[key] === returnedCounts[key]),
    statusCounts: { manifest: counts, tool: returnedCounts },
    verifiedIdCount: counts.verified ?? 0,
    returnedVerifiedIdCount: evidence.callVerified.ids.length,
  };
  evidence.verdict = {
    serviceStarted: Boolean(evidence.initialize?.serverInfo?.name),
    toolsDiscovered: evidence.toolCount > 0,
    realEngineData: evidence.crossCheck.canvasMatches && evidence.crossCheck.statusCountsMatch,
    unauthorizedToolDenied: evidence.deniedTool.isError === true,
  };
} catch (error) {
  evidence.error = { message: error.message };
} finally {
  evidence.stderrSample = stderr.slice(0, 6);
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  try {
    child.stdin.end();
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } catch {
    /* 已退出 */
  }
  console.log(JSON.stringify({ out: OUT, verdict: evidence.verdict, crossCheck: evidence.crossCheck, error: evidence.error ?? null }, null, 2));
}
