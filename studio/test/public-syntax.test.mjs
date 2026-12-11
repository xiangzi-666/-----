/*
 * 前端模块语法门禁：
 * Sprint 4.2 上线时发现 views/director.js 的括号不配对会让整个工作台白屏
 * （ESM 顶层语法错误会让 main.js 的整条 import 链失败，页面只剩导航）。
 * 后端单测覆盖不到浏览器模块，这里用 V8 的 ESM 解析器对 public/js 全量做语法检查。
 *
 * 运行：node --experimental-vm-modules --test test/public-syntax.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const publicRoot = join(here, '..', 'public', 'js');

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.name.endsWith('.js')) acc.push(full);
  }
  return acc;
}

test('public/js 下所有浏览器模块都能被 ESM 解析器解析', () => {
  assert.ok(typeof vm.SourceTextModule === 'function', '需要以 --experimental-vm-modules 运行');
  const files = walk(publicRoot);
  assert.ok(files.length >= 10, `前端模块数量异常：${files.length}`);
  const broken = [];
  for (const file of files) {
    try {
      new vm.SourceTextModule(readFileSync(file, 'utf8'), { identifier: file });
    } catch (error) {
      broken.push(`${relative(publicRoot, file)}: ${error.message}`);
    }
  }
  assert.deepEqual(broken, [], `以下前端模块存在语法错误：\n${broken.join('\n')}`);
});
