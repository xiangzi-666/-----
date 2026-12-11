/*
 * 前端构建产物与源码门禁：
 * 验证 Vite 构建产物（studio/public/index.html 与 studio/public/assets/*.js）完整、
 * 可被 V8 ESM 解析器解析，且产物与源码中不包含整页强制刷新（location.reload）
 * 或旧版浅白底色（#f5f6f4）。
 *
 * 运行：node --experimental-vm-modules --test test/public-syntax.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const studioRoot = join(here, '..');
const publicDir = join(studioRoot, 'public');
const assetsDir = join(publicDir, 'assets');
const webSrcDir = join(studioRoot, 'web', 'src');

function walk(dir, extFilter, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, extFilter, acc);
    else if (!extFilter || extFilter(entry.name)) acc.push(full);
  }
  return acc;
}

test('public/index.html 存在且 public/assets 下所有构建 JS 模块都能被 ESM 解析器解析', () => {
  assert.ok(typeof vm.SourceTextModule === 'function', '需要以 --experimental-vm-modules 运行');
  const indexHtmlPath = join(publicDir, 'index.html');
  assert.ok(existsSync(indexHtmlPath), '缺少 studio/public/index.html');
  const indexHtml = readFileSync(indexHtmlPath, 'utf8');
  assert.ok(indexHtml.includes('<div id="app">') || indexHtml.includes('<script'), 'index.html 内容异常');

  const files = walk(assetsDir, (name) => name.endsWith('.js'));
  assert.ok(files.length >= 1, `前端构建 JS 包数量异常：${files.length}`);
  const broken = [];
  for (const file of files) {
    try {
      new vm.SourceTextModule(readFileSync(file, 'utf8'), { identifier: file });
    } catch (error) {
      broken.push(`${relative(assetsDir, file)}: ${error.message}`);
    }
  }
  assert.deepEqual(broken, [], `以下前端构建模块存在语法错误：\n${broken.join('\n')}`);
});

test('public/ 与 web/src/ 不含 location.reload 或 #f5f6f4 浅白背景回归', () => {
  const publicFiles = walk(publicDir, (name) => /\.(html|js|css)$/i.test(name));
  const srcFiles = walk(webSrcDir, (name) => /\.(ts|tsx|js|jsx|vue|css|html)$/i.test(name));
  assert.ok(publicFiles.length >= 2, `public/ 产物文件数量异常：${publicFiles.length}`);
  assert.ok(srcFiles.length >= 1, `web/src/ 源码文件数量异常：${srcFiles.length}`);

  const violations = [];
  for (const file of [...publicFiles, ...srcFiles]) {
    const content = readFileSync(file, 'utf8');
    if (/\blocation\.reload\b/.test(content)) {
      violations.push(`${relative(studioRoot, file)}: 包含禁止的 location.reload`);
    }
    if (/#f5f6f4/i.test(content)) {
      violations.push(`${relative(studioRoot, file)}: 包含禁止的浅白底色 #f5f6f4`);
    }
  }
  assert.deepEqual(violations, [], `以下前端文件存在违规内容：\n${violations.join('\n')}`);
});
