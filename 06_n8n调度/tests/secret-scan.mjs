#!/usr/bin/env node
/**
 * 仓库密钥泄漏回归检查。
 * 只扫描 Git 跟踪（含暂存区）的文本文件，不读取运行时 data/ 与 .studio-runtime/。
 * 命中 JWT / OpenAI 风格 key 时以退出码 1 阻断提交。
 */
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const patterns = [
  'eyJ[A-Za-z0-9_-]{30,}',
  'sk-[A-Za-z0-9]{20,}',
  'X-N8N-API-KEY[":= ]+[A-Za-z0-9._-]{20,}',
];

let failed = false;
for (const pattern of patterns) {
  try {
    const output = execFileSync('git', ['grep', '--cached', '-n', '-I', '-E', pattern, '--', '.'], {
      cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (output) {
      failed = true;
      console.error(`发现疑似明文密钥（pattern=${pattern}）：`);
      console.error(output.split('\n').slice(0, 20).map(line => `  ${line.slice(0, 160)}`).join('\n'));
    }
  } catch (error) {
    if (error.status !== 1) throw error; // git grep 无命中时返回 1
  }
}

if (failed) {
  console.error('密钥扫描未通过：请把密钥移到未跟踪的运行时文件，再重新提交。');
  process.exit(1);
}
console.log('密钥扫描通过：跟踪文件与暂存区没有 JWT / sk- 明文。');
