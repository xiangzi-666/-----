// startup-table-ready 静态验证：启动表不得拉起 legacy video-service 或 8790。
// 用法：node 06_n8n调度/verify/verify-startup-table.mjs --json [--out <file>]
// 退出码：0 PASS；1 FAIL。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const outFile = outIndex >= 0 ? args[outIndex + 1] : null;

const forbidden = ['8790', 'studio-integ-20261209', 'video-service'];
const componentScripts = [
  'stack.ps1',
  'Start-Stack.ps1',
  'Start-Daemon.ps1',
  'studio/Start-Studio.ps1',
  'studio/Start-Renderer.ps1',
  '06_n8n调度/启动调度适配器.ps1',
];

const failures = [];
const forbiddenHits = [];
const checkedFiles = [];

function read(rel) {
  const file = resolve(repoRoot, rel);
  checkedFiles.push(rel);
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    failures.push(`无法读取 ${rel}: ${error.message}`);
    return '';
  }
}

function stripComments(text) {
  return text
    .split(/\r?\n/)
    .map(line => {
      const index = line.indexOf('#');
      return (index >= 0 ? line.slice(0, index) : line).trim();
    })
    .filter(Boolean);
}

function findForbidden(lines, source) {
  lines.forEach((line, index) => {
    for (const token of forbidden) {
      if (line.includes(token)) forbiddenHits.push({ source, line: index + 1, token, text: line.slice(0, 200) });
    }
  });
}

const portsText = read('stack/ports.json');
let ports = null;
try {
  ports = JSON.parse(portsText);
} catch (error) {
  failures.push(`stack/ports.json 不是合法 JSON: ${error.message}`);
}

let videoServiceManaged = null;
if (ports) {
  const videoService = ports.services?.['video-service'];
  videoServiceManaged = videoService?.managed ?? null;
  if (!videoService) {
    failures.push('stack/ports.json 缺少 services.video-service 条目');
  } else if (videoService.managed !== false) {
    failures.push('stack/ports.json 中 video-service.managed 必须为 false');
  }

  for (const key of ['production_services', 'up_order']) {
    const list = ports[key];
    if (!Array.isArray(list)) {
      failures.push(`stack/ports.json 缺少数组 ${key}`);
      continue;
    }
    for (const token of forbidden) {
      const hits = list.filter(item => typeof item === 'string' && item.includes(token));
      if (hits.length) {
        failures.push(`${key} 不得包含 ${token}: ${hits.join(', ')}`);
        forbiddenHits.push({ source: `stack/ports.json#${key}`, token, text: hits.join(', ') });
      }
    }
  }

  if (!ports.runtime_root || ports.runtime_root !== 'E:/抖音流水线') {
    failures.push('stack/ports.json 的 runtime_root 必须固定为 E:/抖音流水线');
  }
}

// stack.ps1 的 up 路径不得出现 legacy/8790 标记；doctor 可在 up 路径之外检查它们。
const stackText = read('stack.ps1');
const begin = stackText.indexOf('# BEGIN UP PATH');
const end = stackText.indexOf('# END UP PATH');
if (begin < 0 || end < 0 || end < begin) {
  failures.push('stack.ps1 缺少成对的 # BEGIN UP PATH / # END UP PATH 标记');
} else {
  const upSection = stackText.slice(begin, end);
  findForbidden(stripComments(upSection), 'stack.ps1#up');
}

// 间接调用的组件启动脚本同样不得重新拉起 legacy。
for (const rel of componentScripts.slice(1)) {
  const text = read(rel);
  if (text) findForbidden(stripComments(text), rel);
}

// 去重
const seen = new Set();
const uniqueHits = forbiddenHits.filter(hit => {
  const key = `${hit.source}:${hit.line ?? ''}:${hit.token}:${hit.text}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});

if (uniqueHits.length) failures.push(`组件脚本 up 路径出现禁止标记 ${uniqueHits.length} 处（见 forbidden_hits）`);

const report = {
  name: 'startup-table-ready',
  at: new Date().toISOString(),
  result: failures.length ? 'FAIL' : 'PASS',
  repo_root: repoRoot.replace(/\\/g, '/'),
  video_service_managed: videoServiceManaged,
  production_services: ports?.production_services ?? null,
  up_order: ports?.up_order ?? null,
  forbidden_tokens: forbidden,
  forbidden_hits: uniqueHits,
  checked_files: checkedFiles,
  failures,
};

const output = JSON.stringify(report, null, 2) + '\n';
if (outFile) {
  const target = resolve(repoRoot, outFile);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, output, 'utf8');
}
console.log(output);
process.exit(failures.length ? 1 : 0);
