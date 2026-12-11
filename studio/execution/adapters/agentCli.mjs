/**
 * 智能体任务型适配器契约（Codex / Antigravity / 豆包 CLI 等）。
 *
 * 本轮**不安装、不接入**任何 CLI 工具，也不伪造连接成功：
 * 这些适配器在注册表里一律 not_installed / unavailable，调用会明确报错。
 *
 * 这里把未来实现必须满足的边界先固化成可执行校验，避免以后有人把
 * “任意命令字符串丢给 shell”当成适配器实现：
 * - 独立工作目录，且必须落在允许的根目录内；
 * - 不在 shell 里拼接命令，argv 数组 + 可执行文件白名单；
 * - 认证用引用（token 文件/环境变量名），不接受明文塞进命令行；
 * - 必带超时与取消信号，超时先 TERM 再 KILL；
 * - 过程事件与文件产物是可选字段，不能按 chat completion 假设 usage。
 */
import { resolve as resolvePath, sep } from 'node:path';

export const AGENT_TASK_CONTRACT = {
  schemaVersion: 'studio.execution.agent.v1',
  required: ['instruction', 'workdir', 'timeoutMs'],
  produces: ['events', 'artifacts', 'exitCode', 'usage?'],
  constraints: [
    'workdir 必须位于允许根目录内',
    'argv 必须以白名单可执行文件开头，禁止 shell 字符串',
    '认证只接受引用，不接受明文密钥',
    '必须支持超时与取消',
  ],
};

function coded(code, message) {
  return Object.assign(new Error(message), { code });
}

/** 校验一次智能体任务请求；不执行任何进程。 */
export function validateAgentTask({ instruction, workdir, argv, timeoutMs, authRef, allowedRoots = [] } = {}) {
  const problems = [];
  if (!String(instruction ?? '').trim()) problems.push({ field: 'instruction', reason: 'missing' });
  if (!workdir) problems.push({ field: 'workdir', reason: 'missing' });
  if (!(Number(timeoutMs) > 0)) problems.push({ field: 'timeoutMs', reason: 'missing_or_invalid' });
  if (!Array.isArray(argv) || !argv.length) problems.push({ field: 'argv', reason: 'missing' });
  if (argv && argv.some(item => {
    const value = String(item);
    // 整条命令字符串（含空格）或 shell 元字符都不允许：只能传 argv 数组。
    if (!value.startsWith('-') && /\s/.test(value)) return true;
    return /[;&|<>`$]/.test(value);
  })) {
    problems.push({ field: 'argv', reason: 'shell_metacharacter' });
  }
  if (authRef && /\s/.test(String(authRef))) problems.push({ field: 'authRef', reason: 'must_be_reference_not_secret' });
  const root = workdir ? resolvePath(workdir) : null;
  if (root && allowedRoots.length) {
    const allowed = allowedRoots.some(base => {
      const normalized = resolvePath(base);
      return root === normalized || root.startsWith(`${normalized}${sep}`);
    });
    if (!allowed) problems.push({ field: 'workdir', reason: 'outside_allowed_roots' });
  }
  if (problems.length) {
    throw Object.assign(coded('AGENT_TASK_CONTRACT_VIOLATION', `智能体任务请求不满足执行边界：${problems.map(item => `${item.field}:${item.reason}`).join(', ')}`), { problems });
  }
  return { ok: true, workdir: root, argv: [...argv], timeoutMs: Number(timeoutMs), authRef: authRef ?? null };
}

/** CLI 型适配器的注册描述：本轮只有描述，没有执行实现。 */
export function cliAdapterDescriptor({ id, label, notes }) {
  return {
    id,
    label,
    semantics: 'agent',
    status: 'not_installed',
    implemented: false,
    protocols: [],
    kinds: ['language', 'agent'],
    capabilities: AGENT_TASK_CONTRACT.produces,
    notes,
    configFields: [
      { key: 'command', label: '可执行文件', type: 'text', required: true, placeholder: id, help: '必须是白名单内的可执行文件，不接受整条命令字符串' },
      { key: 'workdir', label: '工作目录', type: 'text', required: false, placeholder: '', help: '留空则使用独立临时目录' },
      { key: 'authRef', label: '认证引用', type: 'text', required: false, secret: false, help: '环境变量名或令牌文件路径，禁止填明文密钥' },
      { key: 'timeoutMs', label: '超时（毫秒）', type: 'number', required: true, default: 300000 },
      { key: 'allowedRoots', label: '允许目录', type: 'json', required: false, help: 'JSON 数组；工作目录必须落在其中' },
    ],
  };
}
