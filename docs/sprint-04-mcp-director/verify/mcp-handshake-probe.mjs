/**
 * 豆包 CLI 的 MCP 接入能力取证脚本（不消耗账号积分）。
 *
 * 只做三件事：
 *  1. 记录 `doubao --help` / `doubao acp --help` 里与 MCP 相关的真实文本；
 *  2. 建立一次 ACP 会话，记录 agentInfo.mcpCapabilities；
 *  3. 分别用 http 与 stdio 两种 mcpServers 调 session/new，记录真实返回，
 *     并用 spy 服务判断 MCP 子进程是否真的被启动过。
 *
 * 全部在 session/new 阶段失败即止，不会发起 session/prompt，因此不产生模型调用。
 * 用法：node verify/mcp-handshake-probe.mjs [--out evidence/some.json]
 */
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const outArgIndex = process.argv.indexOf('--out');
const OUT = path.resolve(HERE, outArgIndex > 0 ? process.argv[outArgIndex + 1] : '../evidence/mcp-handshake.json');
mkdirSync(path.dirname(OUT), { recursive: true });
const SPY_LOG = path.join(HERE, '.mcp-spy.log');

function resolveCli() {
  if (process.env.DOUBAO_CLI_PATH) return process.env.DOUBAO_CLI_PATH;
  const candidates = [
    path.join(process.env.LOCALAPPDATA ?? '', 'doubao_cli', 'app', 'current', 'doubao.exe'),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs', 'doubao.cmd'),
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

function helpText(cli, args) {
  try {
    return execFileSync(cli, args, { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    return String(error.stdout ?? error.message ?? '');
  }
}

/** 极简 ACP 客户端：逐行 JSON-RPC，只够完成 initialize 与 session/new。 */
class MiniAcp {
  constructor(cli, args, cwd) {
    this.child = spawn(cli, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.pending = new Map();
    this.nextId = 1;
    this.notifications = [];
    this.stderr = [];
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) return;
      let message;
      try {
        message = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (message.method && (message.id === undefined || message.id === null)) {
        this.notifications.push(message.method);
        return;
      }
      if (message.id === undefined || message.id === null) return;
      const entry = this.pending.get(Number(message.id));
      if (!entry) return;
      this.pending.delete(Number(message.id));
      clearTimeout(entry.timer);
      entry.resolve(message);
    });
    createInterface({ input: this.child.stderr, crlfDelay: Infinity }).on('line', (line) => {
      if (line.trim() && this.stderr.length < 60) this.stderr.push(line.trim().slice(0, 300));
    });
  }

  request(method, params, timeoutMs = 60000) {
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ timedOut: true, method });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  close() {
    try {
      this.child.stdin.end();
    } catch {
      /* 已退出 */
    }
    const pid = this.child.pid;
    if (pid) {
      try {
        spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } catch {
        /* 已退出 */
      }
    }
  }
}

function tailNativeLog(pattern, limit = 6) {
  const dir = path.join(process.env.LOCALAPPDATA ?? '', 'doubao_cli', 'logs', 'native');
  if (!existsSync(dir)) return { note: '未找到 native 日志目录', lines: [] };
  const files = execFileSync('powershell', [
    '-NoProfile', '-Command',
    `Get-ChildItem -LiteralPath '${dir}' -Filter *.log | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName`,
  ], { encoding: 'utf8' }).trim();
  if (!files || !existsSync(files)) return { note: '未找到 native 日志文件', lines: [] };
  const all = readFileSync(files, 'utf8').split(/\r?\n/);
  const matched = all.filter((line) => pattern.test(line)).slice(-limit);
  return { file: files, lines: matched.map((line) => line.slice(0, 900)) };
}

const evidence = { schema: 'mcp-handshake-probe/1', startedAt: new Date().toISOString() };

const cli = resolveCli();
evidence.cli = { path: cli, version: cli ? helpText(cli, ['--version']).trim() : null };
if (!cli) {
  evidence.verdict = { mcpUsable: false, reason: 'CLI 未安装或未找到' };
  writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  process.exit(0);
}

const topHelp = helpText(cli, ['--help']);
const acpHelp = helpText(cli, ['acp', '--help']);
evidence.help = {
  topLevelMentionsMcp: /mcp/i.test(topHelp),
  topLevelMcpLines: topHelp.split(/\r?\n/).filter((line) => /mcp|acp/i.test(line)).map((line) => line.trim()),
  acpMentionsMcp: /mcp/i.test(acpHelp),
  acpHelp: acpHelp.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
  unknownSubcommandMcp: helpText(cli, ['mcp', '--help']).trim().slice(0, 200),
};

const workdir = path.join(HERE, '.probe-run');
mkdirSync(workdir, { recursive: true });
const acp = new MiniAcp(cli, ['acp', 'serve', '--permission-mode', 'default', '-C', workdir], workdir);
try {
  const init = await acp.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'animationlab-mcp-probe', version: '0.1.0' },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  });
  evidence.initialize = init.result ?? init;

  const httpAttempt = await acp.request('session/new', {
    cwd: workdir,
    additionalDirectories: [],
    mcpServers: [{ name: 'probe-http', type: 'http', url: 'http://127.0.0.1:18991/mcp', headers: [] }],
  }, 30000);
  evidence.transports = { http: httpAttempt.error ?? { accepted: true } };

  rmSync(SPY_LOG, { force: true });
  const stdioAttempt = await acp.request('session/new', {
    cwd: workdir,
    additionalDirectories: [],
    mcpServers: [{
      name: 'probe-stdio',
      command: process.execPath,
      args: [path.join(HERE, 'mcp-spy-server.mjs')],
      env: [{ name: 'MCP_SPY_LOG', value: SPY_LOG }],
    }],
  }, 90000);
  evidence.transports.stdio = stdioAttempt.error ?? { accepted: true };
  evidence.spy = {
    logCreated: existsSync(SPY_LOG),
    content: existsSync(SPY_LOG) ? readFileSync(SPY_LOG, 'utf8').split(/\r?\n/).filter(Boolean) : [],
  };
} finally {
  acp.close();
}

evidence.nativeDiagnostics = tailNativeLog(/MANAGER_DIAGNOSTIC|MCP_DIAGNOSTIC|MCP_STATE|initialize failed/, 8);
evidence.stderrSample = acp.stderr.slice(0, 12);
evidence.verdict = {
  mcpUsable: false,
  sessionNewAccepted: Boolean(evidence.transports?.stdio?.accepted),
  childSpawned: evidence.spy?.logCreated === true,
  reason: evidence.transports?.stdio?.accepted
    ? 'session/new 接受 MCP 配置'
    : 'session/new 在 MCP 启动阶段失败（见 transports.stdio 与 nativeDiagnostics）',
};
evidence.finishedAt = new Date().toISOString();
writeFileSync(OUT, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ out: OUT, verdict: evidence.verdict, stdio: evidence.transports?.stdio, spyCreated: evidence.spy.logCreated }, null, 2));
