/**
 * 豆包 CLI 的本机调用封装（Sprint-4）。
 *
 * 设计边界（与 02_模块交付 中的执行契约一致）：
 * - 只调用「固定可执行文件 + argv 数组」，不经过 shell，不拼接提示词；
 * - 只使用 CLI 官方帮助中列出的参数（--help / auth status / model list / -p /
 *   --model / --effort / --output-format / --permission-mode / -C）；
 * - 不读取、不复制、不外传账号 Cookie / 会话密钥，登录状态完全交给 CLI 自己；
 * - 未知信息保持 null，不从横幅或日志里猜模型、倍率、积分。
 *
 * 本模块在 Windows 宿主机上运行（宿主桥接进程），不在容器内执行 CLI。
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export const CLI_DISCOVERY_VERSION = 'doubao-cli-discovery/1';

/** 官方帮助里模型目录支持的推理强度取值。 */
export const CLI_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const CLI_PERMISSION_MODES = ['ask_always', 'ask_risky', 'always_allow'];

const MAX_STDOUT = 4 * 1024 * 1024;
const MAX_STDERR = 512 * 1024;

function coded(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

/**
 * 定位本机豆包 CLI。
 *
 * 优先原生入口（%LOCALAPPDATA%\doubao_cli\app\current\doubao.exe）：它不会触发
 * npm 包装脚本的「发现新版本 → 询问是否退出实例」交互，非交互调用更可靠。
 * 找不到原生入口时退回 npm 包装脚本入口（node + run.cjs，argv 同样固定）。
 */
export function resolveCli({ configuredPath = '', env = process.env } = {}) {
  const candidates = [];
  if (configuredPath) candidates.push({ kind: 'configured', path: configuredPath });
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    candidates.push({
      kind: 'native',
      path: join(localAppData, 'doubao_cli', 'app', 'current', 'doubao.exe'),
      appRoot: join(localAppData, 'doubao_cli', 'app'),
    });
    candidates.push({ kind: 'shim', path: join(env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'doubao.cmd') });
  } else {
    candidates.push({ kind: 'native', path: join(homedir(), '.local', 'share', 'doubao_cli', 'app', 'current', 'doubao') });
    candidates.push({ kind: 'shim', path: '/usr/local/bin/doubao' });
  }

  for (const candidate of candidates) {
    if (!candidate.path || !existsSync(candidate.path)) continue;
    if (candidate.kind === 'shim' && process.platform === 'win32') {
      // .cmd 需要 shell 才能启动；改成 node + run.cjs，保持「固定可执行文件 + argv」。
      const npmRoot = join(candidate.path, '..', 'node_modules', '@bytedance', 'doubao-cli', 'scripts', 'run.cjs');
      const nodeExe = join(candidate.path, '..', 'node.exe');
      if (existsSync(npmRoot) && existsSync(nodeExe)) {
        return { found: true, kind: 'npm-shim', exe: nodeExe, prefixArgs: [npmRoot], shimPath: candidate.path, appRoot: null };
      }
      continue;
    }
    return { found: true, kind: candidate.kind, exe: candidate.path, prefixArgs: [], shimPath: null, appRoot: candidate.appRoot ?? null };
  }

  return {
    found: false,
    kind: null,
    exe: null,
    prefixArgs: [],
    shimPath: null,
    appRoot: null,
    searched: candidates.map(item => item.path).filter(Boolean),
  };
}

/** 原生运行清单里的版本号（只读 manifest，不启动进程）。 */
export function installedVersion(cli) {
  if (!cli?.appRoot) return null;
  try {
    const manifest = JSON.parse(readFileSync(join(cli.appRoot, 'current', 'manifest.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

/**
 * 执行一次 CLI，返回 { code, stdout, stderr, timedOut, cancelled, durationMs }。
 * 超时/取消时先 taskkill 整棵进程树，避免 sandbox 子进程泄漏。
 */
export function runCli(cli, args, {
  cwd = null,
  timeoutMs = 120000,
  signal = null,
  env = process.env,
  stdin = null,
} = {}) {
  if (!cli?.found || !cli.exe) {
    return Promise.reject(coded('CLI_NOT_INSTALLED', '本机没有找到豆包 CLI 可执行文件，请先完成安装与登录'));
  }
  const argv = [...cli.prefixArgs, ...args];
  const started = Date.now();
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(cli.exe, argv, {
        cwd: cwd ?? undefined,
        windowsHide: true,
        stdio: [stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        env: { ...env, NO_COLOR: '1' },
      });
    } catch (error) {
      rejectPromise(coded('CLI_SPAWN_FAILED', `无法启动豆包 CLI：${error.message}`));
      return;
    }
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let cancelled = false;

    const killTree = () => {
      if (process.platform === 'win32') {
        // 固定系统工具 + 数字 PID，不涉及用户输入。
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => { try { child.kill('SIGKILL'); } catch { /* 已退出 */ } });
      } else {
        try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
      }
    };
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener?.('abort', onAbort);
      resolvePromise({
        code: child.exitCode,
        stdout,
        stderr,
        timedOut,
        cancelled,
        durationMs: Date.now() - started,
        ...extra,
      });
    };
    const onAbort = () => { cancelled = true; killTree(); };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, Math.max(1000, Number(timeoutMs) || 120000));
    if (signal) {
      if (signal.aborted) { cancelled = true; killTree(); }
      else signal.addEventListener?.('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', chunk => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= MAX_STDOUT) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', chunk => {
      stderrBytes += chunk.length;
      if (stderrBytes <= MAX_STDERR) stderr += chunk.toString('utf8');
    });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(coded('CLI_SPAWN_FAILED', `豆包 CLI 启动失败：${error.message}`));
    });
    child.on('exit', () => finish({}));
    if (stdin !== null && child.stdin) {
      child.stdin.end(stdin, 'utf8');
    }
  });
}

/** 从任意日志文本里识别 CLI 返回的错误码（官方输出形如 `service_unavailable: ...`）。 */
export function classifyCliFailure({ code = null, stdout = '', stderr = '', timedOut = false, cancelled = false } = {}) {
  if (cancelled) return { code: 'TASK_CANCELLED', retryable: false, kind: 'cancelled', message: '任务已取消，豆包 CLI 进程已终止' };
  if (timedOut) return { code: 'CLI_TIMEOUT', retryable: true, kind: 'timeout', message: '豆包 CLI 执行超时，进程已终止' };
  const text = `${stderr}\n${stdout}`;
  const official = /(?:^|\n)([a-z_]+):\s*([^\n]+)/.exec(text.replace(/\r/g, ''));
  if (official) {
    const [, officialCode, officialMessage] = official;
    const table = {
      service_unavailable: { code: 'CLI_SERVICE_UNAVAILABLE', retryable: true, kind: 'service_unavailable' },
      invalid_arguments: { code: 'CLI_INVALID_ARGUMENTS', retryable: false, kind: 'invalid_arguments' },
      not_logged_in: { code: 'CLI_NOT_LOGGED_IN', retryable: false, kind: 'auth' },
      auth_required: { code: 'CLI_NOT_LOGGED_IN', retryable: false, kind: 'auth' },
      model_unavailable: { code: 'CLI_MODEL_UNAVAILABLE', retryable: false, kind: 'model' },
      model_not_found: { code: 'CLI_MODEL_UNAVAILABLE', retryable: false, kind: 'model' },
    };
    const mapped = table[officialCode] ?? { code: `CLI_${officialCode.toUpperCase()}`, retryable: false, kind: 'cli_error' };
    return { ...mapped, message: officialMessage.trim().slice(0, 300), officialCode };
  }
  if (/未登录|请先登录|login required/i.test(text)) {
    return { code: 'CLI_NOT_LOGGED_IN', retryable: false, kind: 'auth', message: '豆包 CLI 未登录，需要用户本人扫码登录' };
  }
  if (code !== null && code !== 0) {
    return { code: `CLI_EXIT_${code}`, retryable: false, kind: 'cli_error', message: `豆包 CLI 退出码 ${code}` };
  }
  return null;
}

/** 从 stdout 里取出最后一条机器可读结果（CLI 的日志走 stderr，结果走 stdout）。 */
export function extractJsonResult(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.startsWith('{') && !line.startsWith('[')) continue;
    try { return JSON.parse(line); } catch { /* 继续向前找 */ }
  }
  return null;
}

export async function readCliVersion(cli, options = {}) {
  const result = await runCli(cli, ['--version'], { timeoutMs: 20000, ...options });
  const failure = classifyCliFailure(result);
  if (failure) return { ok: false, version: null, failure, raw: result };
  const match = /(\d+\.\d+\.\d+)/.exec(result.stdout);
  return {
    ok: Boolean(match),
    version: match ? match[1] : (installedVersion(cli) ?? null),
    manifestVersion: installedVersion(cli),
    raw: { code: result.code, stdout: result.stdout.trim().slice(0, 200) },
  };
}

/**
 * 登录状态：只读 CLI 自己的 auth status，不接触任何凭据文件。
 * 输出里有账号/设备 ID，落库前只保留脱敏摘要（后 4 位），不做账号指纹。
 */
export async function readAuthStatus(cli, options = {}) {
  const result = await runCli(cli, ['auth', 'status', '--verify'], { timeoutMs: 30000, ...options });
  const failure = classifyCliFailure(result);
  if (failure) {
    return { ok: false, loggedIn: false, failure, checkedAt: new Date().toISOString(), raw: result.stdout.trim().slice(0, 400) };
  }
  const loggedIn = /登录成功|已登录|logged in/i.test(result.stdout);
  const userId = /用户\s*ID[：:]\s*([\w-]+)/.exec(result.stdout)?.[1] ?? null;
  const deviceId = /设备\s*ID[：:]\s*([\w-]+)/.exec(result.stdout)?.[1] ?? null;
  return {
    ok: loggedIn,
    loggedIn,
    accountHint: userId ? `…${userId.slice(-4)}` : null,
    deviceHint: deviceId ? `…${deviceId.slice(-4)}` : null,
    checkedAt: new Date().toISOString(),
    failure: null,
    note: loggedIn ? '登录成功（账号由 CLI 自行维护，系统未读取任何凭据）' : '未检测到有效登录状态',
    raw: result.stdout.trim().slice(0, 400),
  };
}

/**
 * 模型目录：`doubao model list --json`。
 * 返回原始条目，不做任何模型名单硬编码；解析失败时如实报告，不回退到网上列表。
 */
export async function readModelCatalog(cli, options = {}) {
  const started = Date.now();
  const result = await runCli(cli, ['model', 'list', '--json'], { timeoutMs: 60000, ...options });
  const failure = classifyCliFailure(result);
  if (failure) return { ok: false, models: [], failure, raw: { stderrTail: result.stderr.slice(-800) }, durationMs: Date.now() - started };
  const payload = extractJsonResult(result.stdout);
  const list = payload?.result?.models;
  if (!Array.isArray(list)) {
    return {
      ok: false,
      models: [],
      failure: { code: 'CLI_CATALOG_INVALID', kind: 'invalid_output', retryable: true, message: '模型目录输出不是预期的 JSON 结构（result.models[]）' },
      raw: { stdoutTail: result.stdout.slice(-800) },
      durationMs: Date.now() - started,
    };
  }
  return { ok: true, models: list, failure: null, durationMs: Date.now() - started, raw: null };
}
