/**
 * 豆包 CLI 宿主桥接服务（Sprint-4）。
 *
 * 为什么需要它：Studio 主体跑在 Docker 容器里，豆包 CLI 和登录状态在 Windows
 * 宿主机上。容器不能直接执行宿主 CLI，也不应该复制账号认证文件进容器。
 * 因此这里提供一个**只做固定几件事**的宿主进程：
 *
 *   GET  /health                 无鉴权的最小存活信息（stack 健康检查用）
 *   GET  /v1/status              鉴权：CLI 路径/版本/登录状态/队列
 *   GET  /v1/catalog             鉴权：真实模型目录（`model list --json`）
 *   GET  /v1/models              鉴权：OpenAI 形状的模型列表（供供应商连通性探测）
 *   POST /v1/run                 鉴权：一次非交互模型执行
 *   POST /v1/chat/completions    鉴权：OpenAI 兼容形状（供导演复核等既有 HTTP 调用方）
 *   POST /v1/cancel              鉴权：取消指定执行
 *   GET  /v1/runs/:id            鉴权：查询执行结果
 *
 * 硬边界：
 * - 可执行文件与参数全部由本进程决定，argv 数组直传，不经过 shell；
 * - 不接受任意命令、任意可执行文件、任意工作目录；
 * - 每轮执行一个独立临时工作目录，超时/取消时终止整棵进程树；
 * - 共享令牌只放在 .studio-runtime/doubao.key，不进源码、不进日志。
 */
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveCli, readCliVersion, readAuthStatus, readModelCatalog, runCli, classifyCliFailure, extractJsonResult, CLI_EFFORTS, CLI_PERMISSION_MODES } from './cliClient.mjs';
import { normalizeCatalog, catalogFingerprint } from './catalog.mjs';
import { messagesToPrompt } from './prompt.mjs';

export const BRIDGE_SCHEMA = 'studio.doubao.bridge/1';
export { messagesToPrompt };

function coded(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

function nowIso() { return new Date().toISOString(); }

function ensureInside(root, target) {
  const base = resolve(root);
  const full = resolve(target);
  const rel = relative(base, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw coded('CLI_WORKDIR_INVALID', '执行目录必须落在桥接允许的根目录内');
  return full;
}

async function readOrCreateToken(runtimeDir) {
  const envToken = String(process.env.DOUBAO_BRIDGE_TOKEN ?? '').trim();
  if (envToken) return { token: envToken, source: 'env' };
  const file = join(runtimeDir, 'doubao.key');
  try {
    const existing = (await readFile(file, 'utf8')).trim();
    if (existing) return { token: existing, source: 'runtime-file' };
  } catch { /* 首次启动，下面生成 */ }
  const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${token}\n`, { mode: 0o600 });
  return { token, source: 'runtime-file' };
}

/** 固定参数拼装：这里是唯一允许决定 CLI 参数的地方。 */
export function buildRunArgs({ prompt, modelId, effort, permissionMode, workdir }) {
  const args = ['-p', String(prompt ?? '')];
  if (modelId) args.push('--model', String(modelId));
  if (effort) {
    if (!CLI_EFFORTS.includes(effort)) throw coded('CLI_EFFORT_INVALID', `不支持的推理强度：${effort}（允许 ${CLI_EFFORTS.join('/')}）`);
    args.push('--effort', effort);
  }
  const mode = permissionMode ?? 'ask_risky';
  if (!CLI_PERMISSION_MODES.includes(mode)) throw coded('CLI_PERMISSION_MODE_INVALID', `不支持的权限模式：${mode}`);
  // 默认不对模型开放「始终允许」；智能体模式由调用方显式选择并单独登记。
  args.push('--permission-mode', mode);
  args.push('--output-format', 'json');
  if (workdir) args.push('-C', workdir);
  return args;
}

export async function startDoubaoBridge({
  runtimeDir = resolve(process.env.STUDIO_RUNTIME ?? '.studio-runtime'),
  port = Number(process.env.DOUBAO_BRIDGE_PORT ?? 8793) || 8793,
  host = process.env.DOUBAO_BRIDGE_HOST ?? '127.0.0.1',
  cliPath = process.env.DOUBAO_CLI_PATH ?? '',
  maxConcurrency = Number(process.env.DOUBAO_BRIDGE_CONCURRENCY ?? 2) || 2,
  maxQueue = Number(process.env.DOUBAO_BRIDGE_QUEUE ?? 20) || 20,
  // 仅测试用：注入受控 CLI 入口（固定可执行文件 + 前缀参数），生产不传。
  cliOverride = null,
  logger = console,
} = {}) {
  const cli = cliOverride ?? resolveCli({ configuredPath: cliPath });
  const runRoot = resolve(process.env.DOUBAO_RUN_ROOT ?? join(runtimeDir, 'doubao-runs'));
  const ledgerFile = join(runtimeDir, 'doubao-runs.jsonl');
  const cacheFile = join(runtimeDir, 'doubao-catalog.json');
  await mkdir(runRoot, { recursive: true });
  await mkdir(runtimeDir, { recursive: true });
  const { token, source: tokenSource } = await readOrCreateToken(runtimeDir);

  const runs = new Map();
  const queue = [];
  const active = new Map(); // runId -> AbortController
  let running = 0;

  const catalogCache = { value: null, at: 0 };
  let lastVersion = { ok: false, version: null, checkedAt: null };
  let lastAuth = { ok: false, loggedIn: null, checkedAt: null };

  function status() {
    return {
      schema: BRIDGE_SCHEMA,
      cli: {
        found: cli.found,
        kind: cli.kind,
        exe: cli.exe ? (cli.kind === 'npm-shim' ? cli.shimPath : cli.exe) : null,
        searched: cli.searched ?? null,
        version: lastVersion.version ?? null,
        versionCheckedAt: lastVersion.checkedAt ?? null,
      },
      auth: {
        loggedIn: lastAuth.loggedIn ?? null,
        accountHint: lastAuth.accountHint ?? null,
        checkedAt: lastAuth.checkedAt ?? null,
        note: lastAuth.note ?? '尚未检测',
      },
      catalog: {
        count: catalogCache.value?.count ?? null,
        fetchedAt: catalogCache.value?.fetchedAt ?? null,
        fingerprint: catalogCache.value ? catalogFingerprint(catalogCache.value) : null,
      },
      queue: { running, waiting: queue.length, maxConcurrency, maxQueue },
      capabilities: {
        modelCatalog: true,
        textModelExecution: true,
        jsonOutput: true,
        effortSelection: true,
        structuredOutputProtocol: false,
        openaiTools: false,
        imageInput: false,
        videoInput: false,
        fileInput: false,
        creditsQuery: false,
        multiplierQuery: false,
        agentTaskMode: true,
      },
      tokenSource,
    };
  }

  async function refreshStatus({ auth = true } = {}) {
    if (!cli.found) return status();
    const version = await readCliVersion(cli).catch(error => ({ ok: false, version: null, failure: { code: 'CLI_VERSION_FAILED', message: error.message } }));
    lastVersion = { ...version, checkedAt: nowIso() };
    if (auth) {
      const authStatus = await readAuthStatus(cli).catch(error => ({ ok: false, loggedIn: false, failure: { code: 'CLI_AUTH_FAILED', message: error.message } }));
      lastAuth = { ...authStatus, checkedAt: nowIso() };
    }
    return status();
  }

  async function catalog({ refresh = false } = {}) {
    if (!cli.found) throw coded('CLI_NOT_INSTALLED', '本机没有找到豆包 CLI，无法读取模型目录');
    if (!refresh && catalogCache.value && Date.now() - catalogCache.at < 60000) return catalogCache.value;
    const read = await readModelCatalog(cli);
    if (!read.ok) throw coded(read.failure?.code ?? 'CLI_CATALOG_FAILED', read.failure?.message ?? '模型目录读取失败', { retryable: read.failure?.retryable === true });
    const normalized = normalizeCatalog(read.models, { cliVersion: lastVersion.version ?? null });
    catalogCache.value = normalized;
    catalogCache.at = Date.now();
    await writeFile(cacheFile, JSON.stringify(normalized, null, 2), 'utf8').catch(() => {});
    return normalized;
  }

  async function recordRun(row) {
    await appendFile(ledgerFile, `${JSON.stringify(row)}\n`, 'utf8').catch(error => logger?.warn?.(`doubao bridge: 台账写入失败 ${error.message}`));
  }

  /**
   * 一次真实执行：排队 → 独立目录 → 固定 argv → 解析 JSON → 记录台账。
   * 不做任何“失败后换模型/换来源”的兜底。
   */
  async function executeRun(input = {}) {
    if (!cli.found) throw coded('CLI_NOT_INSTALLED', '本机没有找到豆包 CLI，不能执行模型请求');
    const timeoutMs = Math.min(Math.max(Number(input.timeoutMs ?? 0) || 180000, 5000), 900000);
    if (running >= maxConcurrency && queue.length >= maxQueue) {
      throw coded('CLI_QUEUE_FULL', `豆包 CLI 执行队列已满（运行 ${running}，排队 ${queue.length}）`, { retryable: true });
    }
    const runId = `dbcli_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const workdir = input.workdir
      ? ensureInside(runRoot, input.workdir)
      : join(runRoot, runId);
    await mkdir(workdir, { recursive: true });
    const record = {
      runId,
      status: 'queued',
      requestedModel: input.modelId ?? null,
      confirmedModel: null,
      effort: input.effort ?? null,
      permissionMode: input.permissionMode ?? 'ask_risky',
      requestedBy: String(input.requestedBy ?? 'studio').slice(0, 80),
      promptChars: [...String(input.prompt ?? '')].length,
      promptSha256: createHash('sha256').update(String(input.prompt ?? '')).digest('hex').slice(0, 16),
      workdir,
      createdAt: nowIso(),
      startedAt: null,
      endedAt: null,
      durationMs: null,
      text: null,
      sessionId: null,
      toolCalls: null,
      exitCode: null,
      error: null,
      stderrTail: null,
    };
    runs.set(runId, record);

    const runOnce = async () => {
      const controller = new AbortController();
      active.set(runId, controller);
      const args = buildRunArgs({ ...input, workdir });
      record.status = 'running';
      record.startedAt = nowIso();
      const started = Date.now();
      let result;
      try {
        result = await runCli(cli, args, { cwd: workdir, timeoutMs, signal: controller.signal });
      } finally {
        active.delete(runId);
      }
      record.endedAt = nowIso();
      record.durationMs = Date.now() - started;
      record.exitCode = result.code;
      record.stderrTail = result.stderr ? result.stderr.slice(-1500) : null;
      const failure = classifyCliFailure(result);
      if (failure) {
        record.status = failure.code === 'TASK_CANCELLED' ? 'cancelled' : failure.code === 'CLI_TIMEOUT' ? 'timeout' : 'error';
        record.error = { code: failure.code, message: failure.message, retryable: failure.retryable === true, kind: failure.kind ?? null };
        await recordRun({ ...record, storage: 'ledger' });
        return record;
      }
      const payload = extractJsonResult(result.stdout);
      if (!payload || payload.type !== 'result') {
        record.status = 'invalid_output';
        record.error = { code: 'CLI_OUTPUT_INVALID', message: '豆包 CLI 没有返回可解析的 JSON 结果', retryable: true };
        await recordRun({ ...record, storage: 'ledger' });
        return record;
      }
      const failedResult = payload.is_error === true || payload.subtype !== 'success';
      record.sessionId = payload.session_id ?? null;
      record.text = typeof payload.result?.content === 'string' ? payload.result.content : null;
      record.toolCalls = Array.isArray(payload.tool_calls) ? payload.tool_calls.length : null;
      record.resultType = payload.result?.type ?? null;
      record.logId = payload.log_id ?? null;
      // CLI 结果里没有“实际使用的模型”字段：保持 null，界面按“未知”显示。
      record.confirmedModel = typeof payload.model === 'string' ? payload.model : null;
      if (failedResult) {
        record.status = 'error';
        record.error = { code: 'CLI_TASK_FAILED', message: payload.error?.message ?? `CLI 任务状态 ${payload.subtype ?? 'unknown'}`, retryable: false };
      } else if (typeof record.text !== 'string') {
        record.status = 'invalid_output';
        record.error = { code: 'CLI_OUTPUT_INVALID', message: `CLI 返回的不是文本结果（type=${record.resultType ?? 'unknown'}）`, retryable: true };
      } else {
        record.status = 'ok';
      }
      await recordRun({ ...record, storage: 'ledger' });
      return record;
    };

    return new Promise((resolvePromise, rejectPromise) => {
      const start = () => {
        running += 1;
        runOnce()
          .then(value => resolvePromise(value))
          .catch(error => {
            record.status = 'error';
            record.error = { code: error.code ?? 'CLI_EXECUTION_FAILED', message: String(error.message ?? error).slice(0, 500), retryable: error.retryable === true };
            record.endedAt = nowIso();
            recordRun({ ...record, storage: 'ledger' }).catch(() => {});
            rejectPromise(error);
          })
          .finally(() => {
            running -= 1;
            const next = queue.shift();
            if (next) next();
          });
      };
      if (running < maxConcurrency) start();
      else queue.push(start);
    });
  }

  async function cancelRun(runId) {
    const controller = active.get(runId);
    if (controller) { controller.abort(); return { ok: true, cancelled: true, runId }; }
    const queued = runs.get(runId);
    if (queued?.status === 'queued') {
      queued.status = 'cancelled';
      queued.error = { code: 'TASK_CANCELLED', message: '排队中被取消', retryable: false };
      return { ok: true, cancelled: true, runId, queued: true };
    }
    return { ok: false, cancelled: false, runId, note: '该执行不在运行或排队中' };
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? '127.0.0.1'}`);
    const send = (status, body) => {
      const text = JSON.stringify(body);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
      res.end(text);
    };
    const authenticated = () => {
      // 两种来源都接受：桥接内部调用用 x-doubao-key；OpenAI 兼容调用方（能力探测、
      // 导演复核、pipeline.chat）只会带 Authorization: Bearer，令牌同样是桥接令牌。
      const direct = String(req.headers['x-doubao-key'] ?? '').trim();
      const bearer = String(req.headers.authorization ?? '').trim().replace(/^Bearer\s+/i, '');
      const provided = direct || bearer;
      return Boolean(provided) && provided === token;
    };
    try {
      if (url.pathname === '/health') {
        return send(200, { ok: true, service: 'doubao-cli-bridge', schema: BRIDGE_SCHEMA, cliFound: cli.found, running, waiting: queue.length });
      }
      if (!authenticated()) return send(401, { error: { code: 'BRIDGE_UNAUTHORIZED', message: '缺少或错误的桥接令牌' } });

      if (req.method === 'GET' && url.pathname === '/v1/status') {
        return send(200, await refreshStatus({ auth: true }));
      }
      if (req.method === 'GET' && url.pathname === '/v1/catalog') {
        const value = await catalog({ refresh: url.searchParams.get('refresh') === '1' });
        return send(200, value);
      }
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        const value = await catalog({});
        return send(200, {
          object: 'list',
          data: value.models.map(model => ({ id: model.displayName, object: 'model', owned_by: 'doubao-cli', cli_id: model.cliModelId })),
          note: 'id 为 CLI 展示名，--model 参数请使用 cli_id',
        });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/v1/runs/')) {
        const runId = url.pathname.slice('/v1/runs/'.length);
        const record = runs.get(runId);
        if (!record) return send(404, { error: { code: 'RUN_NOT_FOUND', message: `没有该执行记录：${runId}` } });
        return send(200, record);
      }
      if (req.method === 'POST' && url.pathname === '/v1/cancel') {
        const body = await readJsonBody(req);
        return send(200, await cancelRun(String(body.runId ?? '')));
      }
      if (req.method === 'POST' && (url.pathname === '/v1/run' || url.pathname === '/v1/chat/completions')) {
        const body = await readJsonBody(req);
        const chatShape = url.pathname === '/v1/chat/completions';
        if (chatShape && Array.isArray(body.tools) && body.tools.length) {
          // 导演循环等调用方会带 OpenAI tools；CLI 不提供原生 tool_calls，明确失败而不是静默丢参数。
          return send(400, {
            error: {
              code: 'DOUBAO_CLI_TOOLS_UNSUPPORTED',
              message: '豆包 CLI 不提供 OpenAI tool_calls 协议，带 tools 的请求被拒绝；请把该角色绑定到支持工具调用的来源，或使用文本阶段（复核/脚本）角色。',
            },
          });
        }
        const prompt = chatShape ? messagesToPrompt(body.messages) : String(body.prompt ?? '');
        const requestedModel = chatShape ? (body.model ?? null) : (body.modelId ?? body.model ?? null);
        const result = await executeRun({
          prompt,
          modelId: resolveModelId(requestedModel, catalogCache.value),
          effort: normalizeEffort(chatShape ? (body.reasoning_effort ?? body.effort) : body.effort),
          permissionMode: body.permissionMode ?? 'ask_risky',
          timeoutMs: body.timeoutMs,
          requestedBy: body.requestedBy ?? (chatShape ? 'openai-compat' : 'studio'),
          workdir: body.workdir ?? null,
        });
        if (chatShape) {
          if (result.status !== 'ok') {
            const httpStatus = result.status === 'timeout' ? 504 : result.status === 'cancelled' ? 499 : 502;
            return send(httpStatus, { error: { code: result.error?.code ?? 'CLI_EXECUTION_FAILED', message: result.error?.message ?? '豆包 CLI 执行失败', runId: result.runId } });
          }
          return send(200, {
            id: result.runId,
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: requestedModel ?? 'doubao-cli',
            choices: [{ index: 0, message: { role: 'assistant', content: result.text }, finish_reason: 'stop' }],
            // CLI 不返回 token 用量：这里不给 usage，避免把未知写成 0。
            doubao: { runId: result.runId, sessionId: result.sessionId, effort: result.effort, requestedModel: result.requestedModel, confirmedModel: result.confirmedModel, durationMs: result.durationMs },
          });
        }
        return send(result.status === 'ok' ? 200 : 200, {
          ok: result.status === 'ok',
          run: result,
          usage: null,
          usageNote: '豆包 CLI 不返回 token 用量与积分消耗，保持未知',
        });
      }
      return send(404, { error: { code: 'BRIDGE_NOT_FOUND', message: `桥接没有该接口：${req.method} ${url.pathname}` } });
    } catch (error) {
      const code = error.code ?? 'BRIDGE_ERROR';
      const status = ['CLI_QUEUE_FULL'].includes(code) ? 429
        : ['CLI_NOT_INSTALLED', 'CLI_NOT_LOGGED_IN'].includes(code) ? 503
          : ['CLI_PROMPT_REQUIRED', 'CLI_EFFORT_INVALID', 'CLI_PERMISSION_MODE_INVALID', 'CLI_UNSUPPORTED_INPUT', 'CLI_PROMPT_TOO_LONG', 'CLI_WORKDIR_INVALID'].includes(code) ? 400
            : 500;
      logger?.error?.(`doubao bridge: ${code} ${error.message}`);
      return send(status, { error: { code, message: String(error.message ?? error).slice(0, 500), retryable: error.retryable === true } });
    }
  });

  await new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(port, host, () => resolvePromise());
  });
  logger?.log?.(`doubao-cli bridge listening on http://${host}:${port}（cli=${cli.found ? cli.exe : 'not found'}，token=${tokenSource}）`);

  return {
    server,
    port: server.address()?.port ?? port,
    host,
    token,
    tokenSource,
    cli,
    status: () => status(),
    refreshStatus,
    catalog,
    executeRun,
    cancelRun,
    runs,
    async close() {
      for (const controller of active.values()) controller.abort();
      active.clear();
      await new Promise(resolvePromise => server.close(() => resolvePromise()));
    },
  };
}

/** 兼容「展示名」与「CLI 模型 ID」：目录里能唯一匹配展示名时才转换。 */
export function resolveModelId(requested, catalogValue) {
  if (!requested) return null;
  const models = catalogValue?.models ?? [];
  if (!models.length) return String(requested);
  const byId = models.find(model => model.cliModelId === requested || model.id === requested);
  if (byId) return byId.cliModelId;
  const exact = models.filter(model => model.displayName === requested);
  if (exact.length === 1) return exact[0].cliModelId;
  return String(requested);
}

export function normalizeEffort(value) {
  const effort = String(value ?? '').trim().toLowerCase();
  if (!effort) return null;
  return CLI_EFFORTS.includes(effort) ? effort : null;
}

async function readJsonBody(req, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw coded('BRIDGE_BODY_TOO_LARGE', '请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw coded('BRIDGE_BODY_INVALID', '请求体不是合法 JSON'); }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  startDoubaoBridge().then(instance => {
    const shutdown = async signal => {
      console.log(`doubao bridge: 收到 ${signal}，正在退出`);
      await instance.close();
      process.exit(0);
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  }).catch(error => {
    console.error(`doubao bridge 启动失败：${error.stack ?? error.message}`);
    process.exit(1);
  });
}
