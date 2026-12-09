/**
 * 宿主评审运行器（生产接线用）。
 *
 * 为什么需要它：制作台跑在 n8n 容器里（只有 node，没有 python/ffmpeg），
 * 而 L1 依赖宿主 `review-runtime`（python + ffmpeg）。所以把评审放在宿主机执行，
 * 容器内的 quality 阶段通过 HTTP 调用本运行器；两者用同一份运行目录（video 卷共享）。
 *
 * 用法（宿主，loopback）：
 *   $env:RUNNER_RUNTIME='E:\验收_2026-12-09\runtime'
 *   $env:RUNNER_PROJECT='E:\抖音流水线\.worktrees\final-merge'
 *   $env:REVIEW_RUNNER_TOKEN='<token>'
 *   node studio/review/runner.mjs            # 默认 127.0.0.1:8791
 *
 * 接口：GET /health → {ready, runtime}
 *       POST /review    header x-review-key，body {request:{...}}（request 里的路径可以是容器路径）
 * 路径映射：/runtime → RUNNER_RUNTIME，/project → RUNNER_PROJECT；已是宿主绝对路径原样使用。
 */
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { reviewProduction } from './index.mjs';

const PORT = Number(process.env.REVIEW_RUNNER_PORT ?? 8791);
const BIND = process.env.REVIEW_RUNNER_BIND ?? '127.0.0.1';
const RUNTIME = resolve(process.env.RUNNER_RUNTIME ?? '.studio-runtime');
const VIDEO = process.env.RUNNER_VIDEO ? resolve(process.env.RUNNER_VIDEO) : null;
const PROJECT = resolve(process.env.RUNNER_PROJECT ?? '.');
const TOKEN = (process.env.REVIEW_RUNNER_TOKEN ?? '').trim();

function mapPath(value) {
  if (typeof value !== 'string' || !value) return value;
  // 注意：不能把剩下的 "/video/..." 直接交给 path.resolve（Windows 会解析成盘符根），要先去掉前导分隔符。
  const strip = text => text.replace(/^[/\\]+/, '');
  // 制作台容器里的 /runtime/video 挂的是视频服务共享卷，和宿主运行目录下的 video 不是同一路径，
  // 配置了 RUNNER_VIDEO 时必须优先按它映射。
  if (VIDEO && value.startsWith('/runtime/video')) return resolve(VIDEO, strip(value.slice('/runtime/video'.length)));
  if (value.startsWith('/runtime')) return resolve(RUNTIME, strip(value.slice('/runtime'.length)));
  if (value.startsWith('/project')) return resolve(PROJECT, strip(value.slice('/project'.length)));
  return value;
}

function mapRequest(input) {
  const request = { ...input };
  for (const key of ['video', 'subtitle', 'render_manifest', 'out_dir', 'mirror_dir', 'anchors_path']) {
    if (request[key]) request[key] = mapPath(request[key]);
  }
  if (request.expected?.shots_path) request.expected = { ...request.expected, shots_path: mapPath(request.expected.shots_path) };
  return request;
}

function authorized(header) {
  if (!TOKEN) return false;
  const supplied = Buffer.from(String(header ?? ''));
  const expected = Buffer.from(TOKEN);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function send(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(payload));
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/health') {
      return send(response, 200, { ready: existsSync(RUNTIME), runtime: RUNTIME, project: PROJECT, hasToken: Boolean(TOKEN) });
    }
    if (request.method === 'POST' && url.pathname === '/review') {
      if (!authorized(request.headers['x-review-key'])) return send(response, 401, { error: '评审运行器密钥无效' });
      const body = JSON.parse(await readBody(request) || '{}');
      if (!body?.request?.job_id) return send(response, 400, { error: '缺少 review request' });
      const review = await reviewProduction(mapRequest(body.request), { runtimeDir: RUNTIME });
      return send(response, 200, { report: review.report, evidenceIndex: review.evidenceIndex,
        paths: review.paths, l1: { exit_code: review.l1?.runtime?.exit_code ?? null } });
    }
    return send(response, 404, { error: '未知路由' });
  } catch (error) {
    return send(response, error.status ?? 500, { error: String(error.message ?? error).slice(0, 2000) });
  }
});
server.requestTimeout = 0;
server.listen(PORT, BIND);
