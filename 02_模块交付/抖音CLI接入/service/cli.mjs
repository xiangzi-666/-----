import { spawn } from 'node:child_process';
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const MODULE_ROOT = path.resolve(import.meta.dirname, '..');
export const RUNTIME_DIR = path.join(MODULE_ROOT, 'runtime');
export const DATA_DIR = path.join(RUNTIME_DIR, 'data');
export const CONFIG_DIR = process.env.DOUYIN_OPEN_CLI_CONFIG_DIR || path.join(RUNTIME_DIR, 'config');
export const CLI_PATH = process.env.DOUYIN_CLI_PATH || path.join(RUNTIME_DIR, 'bin', 'douyin-open-cli.exe');

const MIN_INTERVAL_MS = Number(process.env.DOUYIN_CLI_MIN_INTERVAL_MS || 2000);
const MAX_CALLS_PER_HOUR = Number(process.env.DOUYIN_CLI_MAX_CALLS_PER_HOUR || 120);
const MAX_OUTPUT_BYTES = 1024 * 1024;
const HOUR_MS = 3600_000;

export class ServiceError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.name = 'ServiceError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const MAX_I64 = (1n << 63n) - 1n;

function int(min, max) {
  return value => {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new ServiceError(400, 'INVALID_PARAM', '整数超出安全范围');
    const text = String(value);
    if (!/^-?\d+$/.test(text)) throw new ServiceError(400, 'INVALID_PARAM', '参数必须是整数');
    const num = BigInt(text);
    if (num < BigInt(min) || num > BigInt(max === 'i64' ? MAX_I64 : max)) throw new ServiceError(400, 'INVALID_PARAM', `参数必须在 ${min} 到 ${max} 之间`);
    return text;
  };
}

function shortText(max = 256) {
  return value => {
    const text = String(value);
    if (text.length > max || /[\u0000-\u001f\u007f]/.test(text)) throw new ServiceError(400, 'INVALID_PARAM', '文本参数非法或过长');
    return text;
  };
}

function boolTrue(value) {
  if (value !== true && value !== 'true' && value !== 1) throw new ServiceError(400, 'INVALID_PARAM', '布尔参数必须为 true');
  return true;
}

const count = int(1, 30);
const timestamp = int(0, 'i64');
const videoId = int(1, 'i64');

export const SPECS = Object.freeze({
  version: { args: ['--version'], timeoutMs: 15_000, plain: true },
  updateCheck: { args: ['self', 'update', '--check'], timeoutMs: 30_000 },
  authStatus: { args: ['auth', 'status'], timeoutMs: 30_000 },
  authBegin: { args: ['auth', 'login', '--begin'], timeoutMs: 90_000 },
  authComplete: { args: ['auth', 'login', '--complete'], timeoutMs: 90_000 },
  authLogout: { args: ['auth', 'logout'], timeoutMs: 30_000 },
  videoList: {
    args: ['video', 'list'], timeoutMs: 60_000,
    flags: { count: '--count', minTime: '--min-time', maxTime: '--max-time', extra: '--extra', dryRun: '--dry-run' },
    validators: { count, minTime: timestamp, maxTime: timestamp, extra: shortText(), dryRun: boolTrue }
  },
  videoText: {
    args: ['video', 'text'], timeoutMs: 60_000,
    flags: { videoId: '--video-id', dryRun: '--dry-run' },
    validators: { videoId, dryRun: boolTrue }
  },
  videoParse: {
    args: ['video', 'parse'], timeoutMs: 60_000,
    flags: { videoId: '--video-id', dryRun: '--dry-run' },
    validators: { videoId, dryRun: boolTrue }
  },
  favorites: {
    args: ['user', 'favorites'], timeoutMs: 60_000,
    flags: { count: '--count', minTime: '--min-time', maxTime: '--max-time', extra: '--extra', dryRun: '--dry-run' },
    validators: { count, minTime: timestamp, maxTime: timestamp, extra: shortText(), dryRun: boolTrue }
  }
});

export function buildArgs(name, params = {}) {
  const spec = SPECS[name];
  if (!spec) throw new ServiceError(500, 'UNKNOWN_COMMAND', '命令不在白名单内');
  if (!spec.flags) {
    if (Object.keys(params).length) throw new ServiceError(400, 'INVALID_PARAM', '该命令不接受业务参数');
    return [...spec.args];
  }
  const args = [...spec.args];
  for (const [key, raw] of Object.entries(params)) {
    const flag = spec.flags[key];
    if (!flag) throw new ServiceError(400, 'INVALID_PARAM', `不支持参数 ${key}`);
    const value = spec.validators[key](raw);
    if (value === true) args.push(flag);
    else args.push(flag, String(value));
  }
  return args;
}

function redact(text) {
  return String(text)
    .replace(/(access[_-]?token|refresh[_-]?token|token|cookie|secret|authorization|private[_-]?key)["'\s:=]+[^"'\s,}\]]+/gi, '$1=[REDACTED]')
    .replace(/[A-Za-z0-9+/]{80,}={0,2}/g, '[REDACTED_BLOB]')
    .slice(0, 4000);
}

export function extractJson(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) throw new ServiceError(502, 'EMPTY_CLI_OUTPUT', 'CLI 没有输出');
  try { return JSON.parse(raw); } catch { }
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('{') || line.startsWith('['));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(lines[i]); } catch { }
  }
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(raw.slice(first, last + 1)); } catch { }
  }
  throw new ServiceError(502, 'INVALID_CLI_JSON', 'CLI 输出不是有效 JSON', { excerpt: redact(raw) });
}

const callHistory = new Map();
let queue = Promise.resolve();

async function acquire(name) {
  for (;;) {
    const now = Date.now();
    const recent = (callHistory.get(name) || []).filter(time => now - time < HOUR_MS);
    if (recent.length >= MAX_CALLS_PER_HOUR) {
      const retry = Math.ceil((HOUR_MS - (now - recent[0])) / 1000);
      throw new ServiceError(429, 'LOCAL_RATE_LIMIT', '本地调用频率已达上限', { retry_after_seconds: retry });
    }
    const last = recent.at(-1) ?? 0;
    const wait = MIN_INTERVAL_MS - (now - last);
    if (wait > 0) { await delay(wait); continue; }
    recent.push(now);
    callHistory.set(name, recent);
    return;
  }
}

async function logCli(record) {
  try {
    await mkdir(DATA_DIR, { recursive: true });
    await appendFile(path.join(DATA_DIR, 'cli.log'), `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`);
  } catch { }
}

function cliEnv() {
  return { ...process.env, DOUYIN_OPEN_CLI_CONFIG_DIR: CONFIG_DIR };
}

async function invoke(name, args, timeoutMs) {
  await acquire(name);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(CLI_PATH, args, {
      shell: false,
      windowsHide: true,
      env: cliEnv(),
      cwd: RUNTIME_DIR,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.stdout.on('data', chunk => { if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => { if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk.toString('utf8'); });
    child.on('error', error => {
      clearTimeout(timer);
      reject(new ServiceError(502, 'CLI_SPAWN_FAILED', '无法启动官方 CLI', { reason: redact(error.message) }));
    });
    child.on('close', code => {
      clearTimeout(timer);
      const duration = Date.now() - started;
      const base = { command: name, args: args.map(flag => flag.startsWith('--') ? flag : '[VALUE]'), duration_ms: duration };
      if (killed) {
        logCli({ ...base, ok: false, code: 'REQUEST_TIMEOUT' });
        reject(new ServiceError(504, 'REQUEST_TIMEOUT', 'CLI 执行超时', { timeout_ms: timeoutMs }));
        return;
      }
      resolve({ stdout, stderr, duration, exitCode: code });
    });
  });
}

export async function runCli(name, params = {}) {
  const task = async () => {
    const spec = SPECS[name];
    if (!spec) throw new ServiceError(500, 'UNKNOWN_COMMAND', '命令不在白名单内');
    const args = buildArgs(name, params);
    const { stdout, stderr, duration, exitCode } = await invoke(name, args, spec.timeoutMs);
    if (spec.plain) {
      await logCli({ command: name, args, ok: true, duration_ms: duration });
      return { ok: true, data: { raw: redact(stdout).trim() }, meta: { schema_version: '1' } };
    }
    let payload;
    try { payload = extractJson(stdout); }
    catch (error) {
      await logCli({ command: name, args: args.map(flag => flag.startsWith('--') ? flag : '[VALUE]'), ok: false, code: error.code, duration_ms: duration });
      throw error;
    }
    const logId = payload?.meta?.log_id ?? payload?.data?.log_id ?? payload?.log_id;
    const base = { command: name, args: args.map(flag => flag.startsWith('--') ? flag : '[VALUE]'), duration_ms: duration, log_id: logId };
    if (payload.ok === false) {
      const error = payload.error ?? {};
      const api = payload.data ?? {};
      const code = error.code ?? error.reason ?? `API_ERROR_${api.err_no ?? 'UNKNOWN'}`;
      const message = error.message ?? (api.err_no ? `err_no=${api.err_no} message=${api.err_msg ?? ''}` : 'CLI 业务返回失败');
      await logCli({ ...base, ok: false, code, exit_code: exitCode });
      throw new ServiceError(502, code, redact(message), {
        log_id: logId,
        err_no: api.err_no ?? null,
        err_msg: redact(api.err_msg ?? ''),
        details: error.details ? redact(JSON.stringify(error.details)) : undefined
      });
    }
    if (exitCode !== 0) {
      await logCli({ ...base, ok: false, code: `CLI_EXIT_${exitCode}` });
      throw new ServiceError(502, `CLI_EXIT_${exitCode}`, 'CLI 返回非零退出码但输出无法解析为业务错误', { stderr: redact(stderr) });
    }
    if (payload.ok !== true) {
      await logCli({ ...base, ok: false, code: 'UNEXPECTED_CLI_OUTPUT' });
      throw new ServiceError(502, 'UNEXPECTED_CLI_OUTPUT', 'CLI 输出缺少 ok 字段', { excerpt: redact(stdout) });
    }
    await logCli({ ...base, ok: true });
    return { ...payload, _stderr: stderr ? redact(stderr) : undefined };
  };
  const result = queue.then(task, task);
  queue = result.catch(() => { });
  return result;
}

export function cliIdentity() {
  return {
    cli_path: CLI_PATH,
    config_dir: CONFIG_DIR,
    runtime_dir: RUNTIME_DIR,
    skill_path: path.join(RUNTIME_DIR, 'skills', 'douyin-open-cli'),
    platform: process.platform,
    arch: process.arch,
    shell: false,
    min_interval_ms: MIN_INTERVAL_MS,
    max_calls_per_hour: MAX_CALLS_PER_HOUR
  };
}
