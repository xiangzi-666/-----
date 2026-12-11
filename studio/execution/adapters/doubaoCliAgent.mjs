/**
 * 豆包 CLI 智能体任务适配器（agent 语义，Sprint-4）。
 *
 * 与 `doubao-cli`（模型语义）明确区分：
 * - 这里执行的是**有副作用**的智能体任务：会读写指定工作目录、可能运行命令；
 * - 必须显式给出独立工作目录（且落在桥接允许根目录内），默认不继承业务仓库；
 * - 权限模式默认 ask_risky，只有调用方声明 permissions.alwaysAllow 时才放开；
 * - 返回值是产物 + 过程摘要，不按 chat completion 假设 token 用量。
 */
import { stat, readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { executionResult } from '../contracts.mjs';
import { validateAgentTask } from './agentCli.mjs';
import { bridgeRun, describeBridgeFailure } from '../../doubao/client.mjs';

function coded(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

async function listArtifacts(root, max = 200) {
  const out = [];
  async function walk(dir, depth) {
    if (out.length >= max || depth > 4) return;
    let entries = [];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= max) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full, depth + 1); continue; }
      if (!entry.isFile()) continue;
      const info = await stat(full).catch(() => null);
      if (!info) continue;
      out.push({ path: relative(root, full).split(sep).join('/'), bytes: info.size, mtime: info.mtime.toISOString() });
    }
  }
  await walk(root, 0);
  return out;
}

export function createDoubaoCliAgentAdapter({ id = 'doubao-cli-agent', label = '豆包 CLI 智能体', runner = bridgeRun, allowedRoots = [] } = {}) {
  return {
    id,
    label,
    semantics: 'agent',

    async execute(request, options = {}) {
      const startedMs = Date.now();
      const startedAt = new Date().toISOString();
      const agent = request.agent ?? {};
      const context = request.context ?? {};
      const timeoutMs = Number(context.timeoutMs ?? options.timeoutMs ?? 0) || 300000;

      // 契约校验：工作目录、超时、argv 白名单（argv 由桥接固定，这里只校验目录边界）。
      const roots = allowedRoots.length ? allowedRoots : [resolve(process.env.DOUBAO_RUN_ROOT ?? join(process.env.STUDIO_RUNTIME ?? '.studio-runtime', 'doubao-runs'))];
      const checked = validateAgentTask({
        instruction: agent.instruction,
        workdir: agent.workdir,
        timeoutMs,
        argv: ['doubao', '-p'],
        authRef: 'sealed:doubao-cli-login',
        allowedRoots: roots,
      });

      const permissionMode = agent.permissions?.alwaysAllow === true ? 'always_allow' : 'ask_risky';
      let outcome;
      try {
        outcome = await runner({
          prompt: agent.instruction,
          modelId: request.model?.modelName ?? null,
          effort: request.model?.params?.reasoningEffort ?? null,
          permissionMode,
          timeoutMs,
          workdir: checked.workdir,
          requestedBy: `${context.agentRole ?? 'studio'}:agent`,
          signal: options.signal ?? null,
        });
      } catch (error) {
        return executionResult({
          ok: false, status: error.code === 'TASK_CANCELLED' ? 'cancelled' : 'error',
          adapterId: id,
          model: { providerId: request.model?.providerId, modelId: request.model?.modelId, modelName: request.model?.modelName },
          error: { code: error.code ?? 'DOUBAO_AGENT_FAILED', message: describeBridgeFailure(error), retryable: error.retryable ?? null },
          meta: { startedAt, endedAt: new Date().toISOString(), durationMs: Date.now() - startedMs, stage: context.stage ?? null },
        });
      }

      const run = outcome?.run ?? outcome ?? {};
      const artifacts = await listArtifacts(checked.workdir);
      const events = [
        { type: 'cli.queued', runId: run.runId ?? null, at: run.createdAt ?? startedAt },
        { type: 'cli.started', runId: run.runId ?? null, at: run.startedAt ?? startedAt },
        { type: run.status === 'ok' ? 'cli.finished' : 'cli.failed', runId: run.runId ?? null, at: run.endedAt ?? new Date().toISOString(), status: run.status ?? null },
      ];
      if (run.status !== 'ok') {
        return executionResult({
          ok: false,
          status: run.status === 'cancelled' ? 'cancelled' : run.status === 'timeout' ? 'timeout' : 'error',
          adapterId: id,
          model: { providerId: request.model?.providerId, modelId: request.model?.modelId, modelName: request.model?.modelName },
          output: { events, artifacts },
          error: { code: run.error?.code ?? 'DOUBAO_AGENT_FAILED', message: run.error?.message ?? '豆包 CLI 智能体任务失败', retryable: run.error?.retryable ?? null },
          usage: null,
          meta: { startedAt, endedAt: run.endedAt ?? new Date().toISOString(), durationMs: Date.now() - startedMs, cliRunId: run.runId ?? null, stage: context.stage ?? null },
        });
      }
      const expected = Array.isArray(agent.expectedArtifacts) ? agent.expectedArtifacts : [];
      const missing = expected.filter(item => !artifacts.some(file => file.path === item || file.path.endsWith(`/${item}`)));
      return executionResult({
        ok: true,
        status: 'ok',
        adapterId: id,
        model: { providerId: request.model?.providerId, modelId: request.model?.modelId, modelName: request.model?.modelName },
        output: { text: run.text ?? null, artifacts, events },
        usage: null,
        meta: {
          startedAt, endedAt: run.endedAt ?? new Date().toISOString(), durationMs: Date.now() - startedMs,
          cliRunId: run.runId ?? null, cliSessionId: run.sessionId ?? null,
          requestedModel: run.requestedModel ?? null, confirmedModel: null, modelConfirmed: false,
          permissionMode, expectedArtifactsMissing: missing,
          exitCode: run.exitCode ?? null,
        },
      });
    },
  };
}
