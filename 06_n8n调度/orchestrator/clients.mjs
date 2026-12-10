import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { config, dataDir } from './config.mjs';

const utf8 = 'utf-8';

export class UpstreamError extends Error {
  constructor(message, { status, code, detail } = {}) {
    super(message);
    this.status = status ?? 502;
    this.code = code ?? 'UPSTREAM_ERROR';
    this.detail = detail;
  }
}

async function call(url, { method = 'GET', body, headers = {}, timeout = 60000 } = {}) {
  const response = await fetch(url, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
  if (!response.ok) {
    const code = payload?.error?.code ?? payload?.code ?? payload?.error_code ?? `HTTP_${response.status}`;
    const message = payload?.error?.message ?? payload?.error?.detail ?? (typeof payload?.error === 'string' ? payload.error : null) ?? `HTTP ${response.status}`;
    throw new UpstreamError(`${new URL(url).hostname} HTTP ${response.status}：${String(message).slice(0, 800)}`, {
      status: response.status, code, detail: payload,
    });
  }
  return { status: response.status, payload };
}

const studioHeaders = { 'x-studio-request': '1' };

/** 工作台（AI-1/AI-2）公开接口，只消费既有契约。 */
export function studio(method, path, body) {
  return call(`${config.studio}${path}`, { method, body, headers: studioHeaders });
}

/** 工作台内部阶段接口（n8n → studio 冻结契约），密钥只从 worker.key 读取。 */
export function studioStage(stage, body) {
  return call(`${config.studio}/internal/stages/${stage}`, {
    method: 'POST', body, headers: { 'x-studio-key': config.workerKey }, timeout: 900000,
  });
}

/** Godot/编译桥。 */
export function renderer(method, path, body) {
  return call(`${config.renderer}${path}`, {
    method, body, headers: { 'x-studio-key': config.workerKey }, timeout: 660000,
  });
}

/** AI-6 douyin-service：只调用 CLI 已实测支持的能力。 */
export function douyin(method, path, body) {
  if (!config.douyinToken) throw new UpstreamError('缺少 douyin-service 令牌文件', { status: 503, code: 'DOUYIN_TOKEN_MISSING' });
  return call(`${config.douyin}${path}`, {
    method, body, headers: { 'X-Douyin-Service-Token': config.douyinToken }, timeout: 180000,
  });
}

/** AI-2 统一模型管理层的旧约定入口（仅保留给未迁移调用；导演链已改走独立导演服务）。 */
export function agentRun(agentKey, input, outputSchema) {
  return call(config.agent, {
    method: 'POST',
    body: { agent_key: agentKey, input, output_schema: outputSchema },
    headers: { 'x-studio-key': config.workerKey },
    timeout: 180000,
  });
}

/** 工作台内部接口（x-studio-key 鉴权）：读取导演模型绑定等运行态配置。 */
export function studioInternal(path, body) {
  return call(`${config.studio}${path}`, {
    method: 'POST', body, headers: { 'x-studio-key': config.workerKey }, timeout: 15000,
  });
}

/** 独立导演服务（17861）：提交、查询、结果。密钥只从 .studio-runtime/director.key 读取。 */
function directorCall(method, path, body, timeout = 30000) {
  if (!config.directorKey) throw new UpstreamError('缺少导演服务令牌（.studio-runtime/director.key）', { status: 503, code: 'DIRECTOR_TOKEN_MISSING' });
  return call(`${config.director}${path}`, {
    method, body, headers: { 'x-director-key': config.directorKey }, timeout,
  });
}

export function directorSubmit(body) {
  return directorCall('POST', '/v1/tasks', body);
}

export function directorTask(taskId) {
  return directorCall('GET', `/v1/tasks/${encodeURIComponent(taskId)}`);
}

export function directorResult(taskId) {
  return directorCall('GET', `/v1/tasks/${encodeURIComponent(taskId)}/result`);
}

export function directorRework(taskId, body) {
  return directorCall('POST', `/v1/tasks/${encodeURIComponent(taskId)}/rework`, body);
}

export async function agentAvailable(agentKey) {
  try {
    const { payload } = await studio('GET', '/api/agent-bindings');
    const binding = payload?.[agentKey];
    // enabled 只表示角色没被停用；未绑定模型/链路未接入时仍然 enabled=true。
    // W5 的 AI 内容评审必须只在“已绑定且能力探测通过”时执行，否则应显式 skip，不能拿 404 把任务打失败。
    return Boolean(binding?.enabled && binding?.ready);
  } catch {
    return false;
  }
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function hashFile(file) {
  return sha256(readFileSync(file));
}

export function fileInfo(file) {
  if (!existsSync(file)) return null;
  const stat = statSync(file);
  return { path: file, bytes: stat.size, sha256: hashFile(file), modified: stat.mtime.toISOString() };
}

/** 任务级产物目录：06_n8n调度/data/tasks/<task_id>。 */
export function writeArtifact(taskId, name, value) {
  const file = join(dataDir, 'tasks', taskId, name);
  mkdirSync(dirname(file), { recursive: true });
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value, null, 2), utf8);
  writeFileSync(file, bytes);
  return { path: file, bytes: bytes.length, sha256: sha256(bytes) };
}

export function readArtifact(taskId, name) {
  return readFileSync(join(dataDir, 'tasks', taskId, name), utf8);
}
