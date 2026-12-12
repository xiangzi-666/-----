// Windows graphics worker. Run in the user’s logged-in graphical session.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile, copyFile, stat } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { createHash, timingSafeEqual } from 'node:crypto';

const run = promisify(execFile);
const runtime = resolve(process.env.STUDIO_RUNTIME ?? '.studio-runtime');
const lab = process.env.ANIMATION_LAB ?? 'E:/AnimationLab';
const compiler = process.env.STUDIO_DSL_COMPILER ?? join(lab, 'dsl-compiler');
const python = process.env.STUDIO_PYTHON ?? join(lab, '.venv-contracts', 'Scripts', 'python.exe');
const harness = process.env.STUDIO_RENDER_HARNESS ?? join(lab, 'tools', 'ir-runtime', 'Invoke-IRRender.ps1');
const index = process.env.STUDIO_ASSET_INDEX ?? join(compiler, 'build', 'asset-index.i2.json');
const key = Buffer.from((await readFile(join(runtime, 'worker.key'), 'utf8')).trim());
const busy = new Set();
const utf8 = new TextDecoder('utf-8', { fatal: true });
const gb = new TextDecoder('gb18030');

function decode(value) {
  if (!value?.length) return '';
  try { return utf8.decode(value); } catch { return gb.decode(value); }
}

async function command(commandPath, args, cwd, timeout, log) {
  try {
    const result = await run(commandPath, args, { cwd, timeout, windowsHide: true, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } });
    await writeFile(log, decode(result.stdout) + decode(result.stderr));
  } catch (error) {
    const output = decode(error.stderr) || decode(error.stdout) || error.message;
    await writeFile(log, `${decode(error.stdout)}\n${decode(error.stderr)}\n${error.message}`);
    throw new Error(output.slice(-1800));
  }
}

function relocateRuntimePath(value, runtimeDir) {
  if (typeof value !== 'string' || !value) return value;
  const norm = value.replaceAll('\\', '/');
  if (norm === '/runtime' || norm.startsWith('/runtime/')) {
    const rel = norm.slice('/runtime/'.length);
    return rel ? join(runtimeDir, rel) : runtimeDir;
  }
  const marker = '/.studio-runtime/';
  const idx = norm.indexOf(marker);
  if (idx >= 0) {
    return join(runtimeDir, norm.slice(idx + marker.length));
  }
  return value;
}

export async function prepareHostAssetIndex(jobDir, inputIndex, runtimeDir) {
  const rawDoc = JSON.parse(await readFile(inputIndex, 'utf8'));
  const assets = rawDoc?.assets && typeof rawDoc.assets === 'object' ? rawDoc.assets : {};
  const nextAssets = {};
  const customDescDir = join(jobDir, 'custom-descriptors');
  let customDirReady = false;

  for (const [ref, rawRow] of Object.entries(assets)) {
    if (!rawRow || typeof rawRow !== 'object') {
      nextAssets[ref] = rawRow;
      continue;
    }
    const row = { ...rawRow };
    if (typeof row.descriptor_path === 'string') {
      row.descriptor_path = relocateRuntimePath(row.descriptor_path, runtimeDir);
    }
    if (typeof row.sheet_png === 'string') {
      row.sheet_png = relocateRuntimePath(row.sheet_png, runtimeDir);
    }
    if (typeof row.sheet_json === 'string') {
      row.sheet_json = relocateRuntimePath(row.sheet_json, runtimeDir);
    }

    if (typeof row.descriptor_path === 'string' && row.descriptor_path) {
      try {
        const rawDescText = await readFile(row.descriptor_path, 'utf8');
        const desc = JSON.parse(rawDescText);
        let descChanged = false;
        if (Array.isArray(desc?.actions)) {
          desc.actions = desc.actions.map((act) => {
            if (!act || typeof act !== 'object' || !act.clip || typeof act.clip !== 'object') return act;
            const clip = { ...act.clip };
            let clipChanged = false;
            if (typeof clip.sheet_png === 'string') {
              const relocated = relocateRuntimePath(clip.sheet_png, runtimeDir);
              if (relocated !== clip.sheet_png) {
                clip.sheet_png = relocated;
                clipChanged = true;
              }
            }
            if (typeof clip.sheet_json === 'string') {
              const relocated = relocateRuntimePath(clip.sheet_json, runtimeDir);
              if (relocated !== clip.sheet_json) {
                clip.sheet_json = relocated;
                clipChanged = true;
              }
            }
            if (clipChanged) {
              descChanged = true;
              return { ...act, clip };
            }
            return act;
          });
        }
        if (descChanged) {
          if (!customDirReady) {
            await mkdir(customDescDir, { recursive: true });
            customDirReady = true;
          }
          const safeName = String(ref).replace(/[^a-zA-Z0-9_.-]/g, '_');
          const resolvedDescPath = join(customDescDir, `${safeName}.json`);
          const resolvedBytes = Buffer.from(JSON.stringify(desc, null, 2) + '\n', 'utf8');
          await writeFile(resolvedDescPath, resolvedBytes);
          row.descriptor_path = resolvedDescPath;
          row.descriptor_sha256 = createHash('sha256').update(resolvedBytes).digest('hex');
        }
      } catch {
        // 描述符缺失或不可读时保留重定位后的原路径，交由 dslcompiler 报错
      }
    }
    nextAssets[ref] = row;
  }

  const resolvedIndexPath = join(jobDir, 'asset-index.resolved.json');
  await writeFile(resolvedIndexPath, JSON.stringify({ ...rawDoc, assets: nextAssets }, null, 2) + '\n', 'utf8');
  return resolvedIndexPath;
}

async function compile(id) {
  const directory = join(runtime, 'jobs', id);
  const dsl = join(directory, 'dsl.json');
  const ir = join(directory, 'ir.json');
  const pinned = join(directory, 'asset-index.json');
  const rawIndex = await stat(pinned).then(() => pinned, () => index);
  const inputIndex = await prepareHostAssetIndex(directory, rawIndex, runtime);
  await command(python, ['-m', 'dslcompiler', 'compile', '--dsl', dsl, '--index', inputIndex,
    '--out', ir, '--report', join(directory, 'compile-report.json')], compiler, 90000, join(directory, 'compile.log'));
  await command(python, ['-m', 'dslcompiler', 'validate', '--ir', ir, '--dsl', dsl], compiler, 90000, join(directory, 'validate.log'));
  await command(python, [join(lab, 'contracts', 'tools', 'check_asset_refs.py'), '--index', inputIndex,
    '--dsl', dsl, '--ir', ir, '--scope', 'task', '--fail-on-nonproduction', '--json-out', join(directory, 'assets.json')],
  lab, 90000, join(directory, 'assets.log'));
  const data = JSON.parse(await readFile(ir, 'utf8'));
  return { fps: data.project.fps, frames: data.project.frame_count, canvas: data.project.canvas,
    assets: data.assets.map(asset => asset.ref) };
}

async function compilePlan(id) {
  const directory = join(runtime, 'jobs', id);
  const plan = join(directory, 'plan.json');
  const binding = join(directory, 'binding.json');
  const ir = join(directory, 'ir.json');
  const pinned = join(directory, 'asset-index.json');
  const rawIndex = await stat(pinned).then(() => pinned, () => index);
  const inputIndex = await prepareHostAssetIndex(directory, rawIndex, runtime);
  await command(python, ['-m', 'dslcompiler', 'compile-plan', '--plan', plan, '--binding', binding,
    '--out', ir, '--project-id', id, '--report', join(directory, 'compile-report.json'), '--index', inputIndex],
  compiler, 180000, join(directory, 'compile.log'));
  const data = JSON.parse(await readFile(ir, 'utf8'));
  // 交付画布固定 1920×1080（源 320×180 整数 ×6）；源尺寸保留在 sourceCanvas 供审片核对。
  const output = { width: 1920, height: 1080 };
  return { fps: data.project.fps, frames: data.project.frame_count, sourceCanvas: data.project.canvas,
    canvas: output, assets: (data.assets ?? []).map(asset => asset.ref) };
}

async function render(id) {
  if (busy.size) throw new Error('Godot 正在渲染，稍后可重试');
  busy.add(id);
  try {
    const directory = join(runtime, 'jobs', id);
    const destination = join(runtime, 'renders', id);
    const attempt = join(destination, `attempt-${Date.now()}`);
    await mkdir(attempt, { recursive: true });
    await command(process.env.STUDIO_PWSH ?? 'pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', harness,
      '-IrPath', join(directory, 'ir.json'), '-RunRoot', attempt], lab, 600000, join(directory, 'render.log'));
    const summaryName = (await readdir(attempt)).find(name => name.startsWith('ir-render-summary-'));
    if (!summaryName) throw new Error('Godot 没有生成渲染清单，请检查 Windows 图形会话');
    const summary = JSON.parse(await readFile(join(attempt, summaryName), 'utf8'));
    if (summary.determinism_verdict !== 'identical' || summary.identical_frames !== summary.total_frames || !summary.total_frames) {
      throw new Error('逐帧验收失败');
    }
    const first = summary.runs[0];
    await copyFile(first.manifest, join(directory, 'render-manifest.json'));
    await copyFile(first.verify, join(directory, 'render-verify.json'));
    return { frames: summary.total_frames, hash: first.root_sha256,
      directory: `renders/${relative(join(runtime, 'renders'), first.frames_dir).replaceAll('\\', '/')}` };
  } finally {
    busy.delete(id);
  }
}

const server = http.createServer(async (request, response) => {
  const send = (code, value) => {
    response.writeHead(code, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  if (request.method === 'GET' && request.url === '/health') {
    const ready = await Promise.all([python, index, harness].map(file => stat(file).then(() => true, () => false)));
    return send(ready.every(Boolean) ? 200 : 503, { ready: ready.every(Boolean), busy: Boolean(busy.size) });
  }
  const supplied = Buffer.from(request.headers['x-studio-key'] ?? '');
  if (supplied.length !== key.length || !timingSafeEqual(supplied, key)) return send(401, { error: '执行密钥无效' });
  const requestPath = /^\/(compile-plan|compile|render)\/([a-f0-9-]{36})$/.exec(request.url);
  if (!requestPath || request.method !== 'POST') return send(404, { error: '处理入口不存在' });
  try {
    const action = requestPath[1] === 'compile-plan' ? compilePlan : requestPath[1] === 'compile' ? compile : render;
    send(200, await action(requestPath[2]));
  } catch (error) {
    send(422, { error: error.message });
  }
});
server.requestTimeout = 0;
server.listen(Number(process.env.STUDIO_RENDER_PORT ?? 18767), process.env.STUDIO_RENDER_BIND ?? '127.0.0.1');
