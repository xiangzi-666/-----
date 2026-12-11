/**
 * 豆包 CLI 能力探针（ACP 侧）。
 *
 * 目的：只验证「CLI 能否把外部自定义 MCP 工具交给模型并回传真实结果」，
 * 不参与生产逻辑，不修改任何 CLI 配置。
 *
 * 两种模式：
 *   node acp-capability-probe.mjs                 # 只做 initialize + session/new，不产生模型调用
 *   node acp-capability-probe.mjs --call          # 追加一次极短 session/prompt，验证真实工具调用
 *
 * 依赖：
 *   <BASE>/server.json   ACP session/new 的 mcpServers 数组（stdio / http / sse）
 *   <BASE>/mcp-probe-server.py  最小 MCP stdio 服务
 *
 * 用法：node acp-capability-probe.mjs [--call] [--out <file>]
 * 环境变量：DBV_BASE（测试目录，默认 C:\dbv）、DOUBAO_CLI_PATH（CLI 路径）
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.DBV_BASE ?? 'C:\\dbv';
const WORK = path.join(BASE, 'work');
const CLIENT_NAME = 'doubao-capability-probe';

function resolveCli() {
  if (process.env.DOUBAO_CLI_PATH) return process.env.DOUBAO_CLI_PATH;
  const candidates = [
    path.join(process.env.LOCALAPPDATA ?? '', 'doubao_cli', 'app', 'current', 'doubao.exe'),
  ];
  return candidates.find((item) => item && existsSync(item)) ?? 'doubao';
}

const CLI = resolveCli();
const MODE = process.argv.includes('--call') ? 'call' : 'handshake';
const OUT = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : path.join(BASE, 'evidence.json');

mkdirSync(WORK, { recursive: true });

class MiniAcp {
  constructor(args, cwd) {
    this.child = spawn(CLI, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.pending = new Map();
    this.nextId = 1;
    this.updates = [];
    this.inbound = [];
    this.stderr = [];
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) return;
      let message;
      try { message = JSON.parse(trimmed); } catch { return; }

      // 通知（无 id）
      if (message.method && (message.id === undefined || message.id === null)) {
        this.updates.push({ method: message.method, params: message.params });
        return;
      }
      // 服务端 -> 客户端请求（权限、fs、terminal）；必须应答，否则会话会挂住
      if (message.method && message.id !== undefined && message.id !== null) {
        this.inbound.push({ method: message.method, params: message.params });
        let result = {};
        if (message.method === 'session/request_permission') {
          const options = message.params?.options ?? [];
          const pick = options.find((option) => /allow/i.test(option.optionId ?? '')) ?? options[0];
          result = { outcome: { outcome: 'selected', optionId: pick?.optionId ?? 'allow_once' } };
        }
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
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
      if (line.trim() && this.stderr.length < 80) this.stderr.push(line.trim().slice(0, 400));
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
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  close() {
    try { this.child.stdin.end(); } catch { /* 已退出 */ }
    const pid = this.child.pid;
    if (pid) {
      try { spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); }
      catch { /* 已退出 */ }
    }
  }
}

const evidence = { schema: 'cli-capability-probe/1', mode: MODE, startedAt: new Date().toISOString() };
const acp = new MiniAcp(['acp', 'serve', '--permission-mode', 'default', '--effort', 'low', '-C', WORK], WORK);

try {
  const init = await acp.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: CLIENT_NAME, version: '1.0.0' },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  }, 45000);
  evidence.initialize = init.result ?? init;

  const servers = JSON.parse(readFileSync(path.join(BASE, 'server.json'), 'utf8'));
  evidence.mcpServers = servers;

  const session = await acp.request('session/new', {
    cwd: WORK,
    additionalDirectories: [],
    mcpServers: servers,
  }, 90000);

  evidence.sessionNew = session.result
    ? { ok: true, sessionId: session.result.sessionId ?? null, raw: session.result }
    : { ok: false, error: session.error ?? session };

  if (MODE === 'call' && session.result?.sessionId) {
    const prompt = await acp.request('session/prompt', {
      sessionId: session.result.sessionId,
      prompt: [{ type: 'text', text: 'Call the tool get_engine_capabilities and reply with its canvas width and fps only.' }],
    }, 180000);
    evidence.prompt = prompt.result ?? prompt.error ?? prompt;
    for (let i = 0; i < 40; i += 1) {
      if (acp.updates.some((update) => update.params?.update?.sessionUpdate)) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    evidence.toolUpdates = acp.updates
      .filter((update) => /tool/i.test(JSON.stringify(update.params ?? {}).slice(0, 400)))
      .slice(0, 20)
      .map((update) => ({
        method: update.method,
        update: update.params?.update?.sessionUpdate ?? '',
        body: JSON.stringify(update.params).slice(0, 700),
      }));
  }
} catch (error) {
  evidence.error = String(error?.stack ?? error);
} finally {
  acp.close();
}

evidence.permissionRequests = acp.inbound.slice(0, 15);
evidence.sessionUpdates = acp.updates
  .map((update) => update.params?.update?.sessionUpdate ?? update.method)
  .slice(0, 40);
evidence.stderrSample = acp.stderr.slice(0, 15);
evidence.finishedAt = new Date().toISOString();
writeFileSync(OUT, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({
  out: OUT,
  sessionNew: evidence.sessionNew?.ok ? { ok: true } : evidence.sessionNew,
  sessionUpdates: evidence.sessionUpdates,
}, null, 2));
