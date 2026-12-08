import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
export const moduleRoot = resolve(here, '..');
// 并行工作树可用 OPS_PROJECT_ROOT 指向正在运行的项目根，代码从本工作树加载、数据仍落在运行实例上。
export const projectRoot = resolve(process.env.OPS_PROJECT_ROOT ?? resolve(moduleRoot, '..'));
export const dataDir = process.env.OPS_DATA ?? join(projectRoot, '06_n8n调度', 'data');

function readSecret(file) {
  try { return readFileSync(file, 'utf8').trim(); } catch { return ''; }
}

const runtimeDir = process.env.STUDIO_RUNTIME ?? join(projectRoot, '.studio-runtime');

export const config = {
  port: Number(process.env.OPS_PORT ?? 8788),
  bind: process.env.OPS_BIND ?? '127.0.0.1',
  timezone: process.env.OPS_TZ ?? 'Asia/Shanghai',
  studio: process.env.OPS_STUDIO ?? 'http://127.0.0.1:8787',
  renderer: process.env.OPS_RENDERER ?? 'http://127.0.0.1:18767',
  douyin: process.env.OPS_DOUYIN ?? 'http://127.0.0.1:8120',
  agent: process.env.OPS_AGENT_URL ?? 'http://127.0.0.1:8787/internal/agents/run',
  director: process.env.OPS_DIRECTOR ?? 'http://127.0.0.1:17861',
  n8n: process.env.OPS_N8N ?? 'http://127.0.0.1:5678',
  runtime: runtimeDir,
  // 运行时密钥只从本地文件读取：不写日志、不进报告、不进 Git
  workerKey: readSecret(process.env.OPS_WORKER_KEY_FILE ?? join(runtimeDir, 'worker.key')),
  directorKey: readSecret(process.env.OPS_DIRECTOR_KEY_FILE ?? join(runtimeDir, 'director.key')),
  douyinToken: readSecret(process.env.OPS_DOUYIN_TOKEN_FILE ?? join(projectRoot, '02_模块交付', '抖音CLI接入', 'runtime', 'data', 'service.token')),
};

export const opsToken = (() => {
  const file = join(dataDir, 'ops.token');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  mkdirSync(dataDir, { recursive: true });
  const token = randomBytes(32).toString('hex');
  writeFileSync(file, token, { mode: 0o600 });
  return token;
})();
