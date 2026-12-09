#!/usr/bin/env node
// render-task-registry.mjs — 从 tasks.json 生成 08 的任务注册表与 13 的门禁注册表。
// 用途：避免人工抄写任务字段造成文档漂移；校验器读取同一区间做字段级比对。
//
// 用法：
//   node docs/architecture-recovery/verify/render-task-registry.mjs --write
//   node docs/architecture-recovery/verify/render-task-registry.mjs --check
//
// 只依赖 Node 标准库。

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const recoveryDir = resolve(here, '..');
const planPath = join(recoveryDir, 'tasks.json');
const cardsPath = join(recoveryDir, '08_并行开发任务与AI分工.md');
const planDocPath = join(recoveryDir, '13_架构计划修订_2026-12-09.md');
const mode = process.argv.includes('--check') ? 'check' : 'write';

const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const tasks = plan.tasks ?? [];
const gates = plan.gates ?? [];

const cell = (value) => {
  const text = String(value ?? '');
  if (text.includes('|')) throw new Error(`字段含表格分隔符：${text}`);
  return text;
};

const list = (values) => (values?.length ? values.map((item) => `\`${item}\``).join('; ') : '-');
const deps = (values) => (values?.length ? values.join(', ') : '-');

function taskTable() {
  const header = '| 任务 ID | 阶段 | 标题 | 负责人 | 模型 | 上下文规格 | 依赖 | 并行组 | 文件边界 | 证据路径 |';
  const divider = '|---|---|---|---|---|---|---|---|---|---|';
  const rows = tasks.map((task) => `| ${cell(task.id)} | ${cell(task.phase)} | ${cell(task.title)} | ${cell(task.owner)} | ${cell(task.model)} | ${cell(task.effort)} | ${deps(task.depends_on)} | ${task.parallel_group} | ${list(task.files)} | \`${cell(task.evidence_dir)}\` |`);
  return [header, divider, ...rows].join('\n');
}

function gateTable() {
  const header = '| 门禁 ID | 阶段 | 名称 | 依赖 | 显式排除 | 负责人 | 文件边界 |';
  const divider = '|---|---|---|---|---|---|---|';
  const rows = gates.map((gate) => `| ${cell(gate.id)} | ${cell(gate.phase)} | ${cell(gate.title)} | ${deps(gate.depends_on)} | ${deps(gate.not_depends_on)} | ${cell(gate.owner)} | ${list(gate.files)} |`);
  return [header, divider, ...rows].join('\n');
}

function block(name, body) {
  return `<!-- AUTO-GENERATED: ${name} -->\n<!-- 由 verify/render-task-registry.mjs 从 tasks.json 生成；禁止手工修改本区间。 -->\n${body}\n<!-- END AUTO-GENERATED: ${name} -->`;
}

function replaceBlock(text, name, body, path) {
  const regex = new RegExp(
    `<!--\\s*AUTO-GENERATED:\\s*${name}\\s*-->[\\s\\S]*?<!--\\s*END AUTO-GENERATED:\\s*${name}\\s*-->`,
    'i'
  );
  if (!regex.test(text)) throw new Error(`${path} 缺少 ${name} 标记区间`);
  return text.replace(regex, block(name, body));
}

function sync(path, name, body) {
  if (!existsSync(path)) throw new Error(`文件不存在：${path}`);
  const before = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const after = replaceBlock(before, name, body, path);
  if (mode === 'check') {
    // 比较时统一换行，避免 Git 的 CRLF 工作树把 --check 误报为 UPDATED。
    return { path, changed: before !== after };
  }
  if (before !== after) writeFileSync(path, after, 'utf8');
  return { path, changed: before !== after };
}

const results = [
  sync(cardsPath, 'TASK REGISTRY', taskTable()),
  sync(planDocPath, 'GATE REGISTRY', gateTable())
];

for (const result of results) {
  console.log(`${result.changed ? 'UPDATED' : 'IN_SYNC'} ${result.path}`);
}
if (mode === 'check' && results.some((item) => item.changed)) process.exit(1);
