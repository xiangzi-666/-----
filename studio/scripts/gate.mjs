import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const studioRoot = join(repoRoot, 'studio');

const args = new Set(process.argv.slice(2));
if (args.has('--help') || args.has('-h')) {
  console.log(`用法: node studio/scripts/gate.mjs [选项]

选项:
  --only-syntax   仅对 studio/**/*.mjs 执行 node --check 语法检查
  --skip-build    跳过前端 vue-tsc + vite build
  --skip-health   跳过 stack-health.mjs 栈健康检查（离线门禁）
  -h, --help      显示帮助
`);
  process.exit(0);
}

const onlySyntax = args.has('--only-syntax');
const skipBuild = args.has('--skip-build');
const skipHealth = args.has('--skip-health');

const EXCLUDED_DIRS = new Set(['node_modules', 'public', '.git', '.studio-runtime']);

function collectMjsFiles(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) {
        collectMjsFiles(join(dir, entry.name), acc);
      }
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.mjs')) {
      acc.push(join(dir, entry.name));
    }
  }
  return acc;
}

function collectTestFiles() {
  const rootTests = readdirSync(studioRoot, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => join(studioRoot, entry.name))
    .sort();
  const publicSyntaxTest = join(studioRoot, 'test', 'public-syntax.test.mjs');
  if (existsSync(publicSyntaxTest)) {
    rootTests.push(publicSyntaxTest);
  }
  return rootTests;
}

function runStep(title, fn) {
  const started = Date.now();
  console.log(`\n=== [gate] ${title} ===`);
  const ok = fn();
  const elapsed = ((Date.now() - started) / 1000).toFixed(2);
  if (!ok) {
    console.error(`FAIL [gate] ${title} (${elapsed}s)`);
    process.exit(1);
  }
  console.log(`OK   [gate] ${title} (${elapsed}s)`);
}

function execInherited(command, commandArgs, { shell = false } = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell,
  });
  if (result.error) {
    console.error(result.error.message);
    return false;
  }
  return result.status === 0;
}

runStep('1/4 后端与脚本语法检查 (node --check)', () => {
  const files = collectMjsFiles(studioRoot);
  if (!files.length) {
    console.error('未发现任何 studio/**/*.mjs 文件');
    return false;
  }
  const failures = [];
  for (const file of files) {
    const check = spawnSync(process.execPath, ['--check', file], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    if (check.status !== 0) {
      failures.push({
        file: relative(repoRoot, file),
        output: (check.stderr || check.stdout || `exit ${check.status}`).trim(),
      });
    }
  }
  if (failures.length) {
    for (const item of failures) {
      console.error(`语法错误: ${item.file}\n${item.output}`);
    }
    return false;
  }
  console.log(`已校验 ${files.length} 个 .mjs 文件，语法全部通过。`);
  return true;
});

if (onlySyntax) {
  console.log('\n[gate] --only-syntax 完成。');
  process.exit(0);
}

if (!skipBuild) {
  runStep('2/4 前端类型检查与构建 (vue-tsc --noEmit && vite build)', () => {
    const ok = execInherited('npm', ['--prefix', 'studio/web', 'run', 'build'], {
      shell: process.platform === 'win32',
    });
    if (!ok) return false;
    const indexHtml = join(studioRoot, 'public', 'index.html');
    const assetsDir = join(studioRoot, 'public', 'assets');
    if (!existsSync(indexHtml) || !existsSync(assetsDir)) {
      console.error('前端构建缺少 studio/public/index.html 或 studio/public/assets/');
      return false;
    }
    return true;
  });
} else {
  console.log('\n=== [gate] 2/4 跳过前端构建 (--skip-build) ===');
}

runStep('3/4 自动化测试套件 (node --experimental-vm-modules --test)', () => {
  const testFiles = collectTestFiles();
  if (!testFiles.length) {
    console.error('未发现任何测试文件');
    return false;
  }
  console.log(`运行 ${testFiles.length} 个测试文件...`);
  return execInherited(process.execPath, ['--experimental-vm-modules', '--test', ...testFiles]);
});

if (!skipHealth) {
  runStep('4/4 全栈健康检查 (stack-health.mjs --require-tts)', () => {
    return execInherited(process.execPath, [
      '06_n8n调度/verify/stack-health.mjs',
      '--project',
      repoRoot,
      '--require-tts',
    ]);
  });
} else {
  console.log('\n=== [gate] 4/4 跳过栈健康检查 (--skip-health) ===');
}

console.log('\n[gate] 全部门禁检查通过。');
