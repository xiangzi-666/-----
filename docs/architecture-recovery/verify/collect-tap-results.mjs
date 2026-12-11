#!/usr/bin/env node
// collect-tap-results.mjs — 把 node:test 的 TAP 输出整理成 JSON 证据。
// 用法：
//   node --test --test-reporter=tap validate-tasks.test.mjs > negative-tests.tap
//   node collect-tap-results.mjs --in negative-tests.tap --out negative-tests.json
// 只依赖 Node 标准库。

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);
const inputIndex = argv.indexOf('--in');
const outputIndex = argv.indexOf('--out');
if (inputIndex < 0 || outputIndex < 0) {
  console.error('用法：collect-tap-results.mjs --in <tap> --out <json>');
  process.exit(2);
}

const text = readFileSync(resolve(argv[inputIndex + 1]), 'utf8');
const tests = [];
let total = null;
let passed = null;
let failed = null;

for (const line of text.split(/\r?\n/)) {
  const match = line.match(/^(ok|not ok)\s+\d+\s+-\s+(.*)$/);
  if (match && !/^\s+/.test(line)) {
    tests.push({ name: match[2].trim(), ok: match[1] === 'ok' });
  }
  const count = line.match(/^#\s+(tests|pass|fail)\s+(\d+)$/);
  if (count) {
    if (count[1] === 'tests') total = Number(count[2]);
    if (count[1] === 'pass') passed = Number(count[2]);
    if (count[1] === 'fail') failed = Number(count[2]);
  }
}

const report = {
  generated_at: new Date().toISOString(),
  runner: 'node --test --test-reporter=tap',
  total: total ?? tests.length,
  passed: passed ?? tests.filter((item) => item.ok).length,
  failed: failed ?? tests.filter((item) => !item.ok).length,
  ok: (failed ?? 0) === 0,
  tests
};

writeFileSync(resolve(argv[outputIndex + 1]), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed, ok: report.ok }));
process.exit(report.ok ? 0 : 1);
