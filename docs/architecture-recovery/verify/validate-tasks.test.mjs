#!/usr/bin/env node
// validate-tasks.test.mjs — 校验器的正向/负向测试。
// 使用 Node 自带 node:test，不引入第三方依赖；所有负向用例只修改临时副本，
// 不触碰真实的 tasks.json / 08 / 13 / 15。

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const validator = join(here, 'validate-tasks.mjs');
const tasksPath = join(here, '..', 'tasks.json');
const cardsPath = join(here, '..', '08_并行开发任务与AI分工.md');
const planDocPath = join(here, '..', '13_架构计划修订_2026-12-09.md');
const kickoffPath = join(here, '..', '15_P1_开工卡_2026-12-09.md');

function loadPlan() {
  return JSON.parse(readFileSync(tasksPath, 'utf8'));
}

function runArgs(args) {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const stdout = result.stdout ?? '';
  let report = null;
  try {
    report = JSON.parse(stdout);
  } catch {
    report = null;
  }
  return { status: result.status, stdout, stderr: result.stderr ?? '', report };
}

function runPlan(mutator, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'validate-tasks-'));
  const plan = loadPlan();
  mutator(plan);
  const planPath = join(dir, 'tasks.json');
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
  const cards = options.cards ?? cardsPath;
  const planDoc = options.planDoc ?? planDocPath;
  const args = [validator, '--json', '--plan', planPath, '--cards', cards, '--plan-doc', planDoc, '--kickoff', kickoffPath];
  if (options.strictDocs) args.push('--strict-docs');
  const result = runArgs(args);
  rmSync(dir, { recursive: true, force: true });
  return result;
}

function hasError(report, code) {
  return Boolean(report?.errors?.some((item) => item.code === code));
}

function errorCodes(report) {
  return (report?.errors ?? []).map((item) => item.code);
}

function withTask(plan, id, mutate) {
  const task = plan.tasks.find((item) => item.id === id);
  if (!task) throw new Error(`任务不存在：${id}`);
  mutate(task);
}

function setTableCell(text, id, columnIndex, value, expectedColumns) {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => {
    if (!line.trim().startsWith(`| ${id} |`)) return false;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
    return cells.length === expectedColumns;
  });
  if (index < 0) throw new Error(`表格行不存在：${id}（期望 ${expectedColumns} 列）`);
  const cells = lines[index].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
  cells[columnIndex] = value;
  lines[index] = `| ${cells.join(' | ')} |`;
  return lines.join('\n');
}

function tempDoc(originalPath, id, columnIndex, value, expectedColumns) {
  const dir = mkdtempSync(join(tmpdir(), 'validate-doc-'));
  const target = join(dir, 'doc.md');
  writeFileSync(target, setTableCell(readFileSync(originalPath, 'utf8'), id, columnIndex, value, expectedColumns), 'utf8');
  return target;
}

test('正常任务计划：普通校验与 strict-docs 均通过', () => {
  const normal = runArgs([validator, '--json']);
  assert.equal(normal.status, 0, normal.stdout);
  assert.equal(normal.report.summary.errors, 0);

  const strict = runArgs([validator, '--json', '--strict-docs']);
  assert.equal(strict.status, 0, strict.stdout);
  assert.equal(strict.report.summary.errors, 0);
});

test('两个任务循环依赖：失败并报 dep.cycle', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-0', (task) => { task.depends_on = ['T1-1']; });
    withTask(plan, 'T1-1', (task) => { task.depends_on = ['T1-0']; });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'dep.cycle'), errorCodes(result.report).join(','));
});

test('依赖不存在：失败并报 dep.missing', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-2', (task) => { task.depends_on = ['T9-9']; });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'dep.missing'));
});

test('P2 任务绕过 G2-1：失败并报 phase.gate', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T2-1', (task) => { task.depends_on = ['T2-2']; });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'phase.gate'));
});

test('T3-2 缺少豁免理由：失败并报 phase.exempt', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T3-2', (task) => { delete task.phase_gate_exempt_reason; });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'phase.exempt'));
});

test('未授权任务添加豁免：失败并报 phase.exempt.unknown', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T2-1', (task) => {
      task.phase_gate_exemption = 'EX-T2-1';
      task.phase_gate_exempt_reason = '未授权任务试图绕过 G2-1';
    });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'phase.exempt.unknown'));
});

test('T5-2 不依赖 T4-3：失败并报 gate.t52', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T5-2', (task) => { task.depends_on = ['T5-1']; });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'gate.t52'));
});

test('两个任务共享独占文件：失败并报 shared.conflict', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-5', (task) => { task.files.push('stack.ps1'); });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'shared.conflict'));
});

test('两个通配符目录重叠：失败并报 parallel.conflict', () => {
  const result = runPlan((plan) => {
    // 并行组冲突只对未完成任务生效；这里显式把任务置为 pending，测试规则本身而不受真实验收状态影响。
    withTask(plan, 'T1-0', (task) => { task.status = 'pending'; task.files = ['assets/**']; });
    withTask(plan, 'T1-5', (task) => { task.status = 'pending'; task.files = ['assets/generated/**']; });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'parallel.conflict'));
});

test('允许文件与禁止文件冲突：失败并报 files.conflict', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-5', (task) => { task.files.push('studio/pipeline.mjs'); });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'files.conflict'));
});

test('T1-0 提前停止 legacy：失败并报 handshake.premature', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-0', (task) => {
      task.operations.parallel_allowed.push({ id: 'stop-legacy-video-service', title: '提前停机' });
    });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'handshake.premature'));
});

test('T1-1 启动表错误包含 8790：失败并报 handshake.startup_table', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-1', (task) => {
      task.startup_table.production_services.push('8790');
    });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'handshake.startup_table'));
});

test('T1-0 被整体设为 T1-1 前置：失败并报 handshake.block', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-0', (task) => { task.depends_on = ['T1-1']; });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'handshake.block'));
});

test('文档负责人与任务数据不一致：strict-docs 失败并报 docs.task.owner', () => {
  const cards = tempDoc(cardsPath, 'T1-1', 3, '前端负责人', 10);
  const result = runPlan(() => {}, { cards, strictDocs: true });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'docs.task.owner'), errorCodes(result.report).join(','));
});

test('文档模型与任务数据不一致：strict-docs 失败并报 docs.task.model', () => {
  const cards = tempDoc(cardsPath, 'T1-1', 4, 'Codex', 10);
  const result = runPlan(() => {}, { cards, strictDocs: true });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'docs.task.model'));
});

test('文档门禁与 tasks.json 不一致：strict-docs 失败并报 docs.gate.depends_on', () => {
  const planDoc = tempDoc(planDocPath, 'G2-0', 3, 'T1-0, T1-1, T1-2, T1-3', 7);
  const result = runPlan(() => {}, { planDoc, strictDocs: true });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'docs.gate.depends_on'));
});

test('删除必要的回滚信息：失败并报 schema.rollback', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-5', (task) => { delete task.rollback; });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'schema.rollback'));
});

test('删除必要的证据路径：失败并报 schema.evidence', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-5', (task) => { delete task.evidence_dir; });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'schema.evidence'));
});

test('危险回滚：递归删除共享导出目录，失败并报 rollback.unsafe', () => {
  const result = runPlan((plan) => {
    withTask(plan, 'T1-1', (task) => {
      // 回滚扫描跳过已完成任务；显式置 pending 以验证规则本身。
      task.status = 'pending';
      task.rollback = 'Remove-Item E:\\抖音流水线\\06_n8n调度\\workflows\\export -Recurse -Force';
    });
  });
  assert.equal(result.status, 1);
  assert.ok(hasError(result.report, 'rollback.unsafe'));
});

test('通配符重叠表：六组路径按预期判冲突/不冲突', () => {
  const cases = [
    ['assets/**', 'assets/generated/**', true],
    ['studio/**', 'studio/public/app.js', true],
    ['docs/**/README.md', 'docs/architecture/README.md', true],
    ['assets/*.png', 'assets/generated/*.png', false],
    ['studio/server.mjs', 'studio/server.mjs', true],
    ['docs/a/**', 'docs/b/**', false]
  ];
  for (const [a, b, expected] of cases) {
    const result = runPlan((plan) => {
      withTask(plan, 'T1-0', (task) => { task.status = 'pending'; task.files = [a]; });
      withTask(plan, 'T1-5', (task) => { task.status = 'pending'; task.files = [b]; });
    });
    const actual = hasError(result.report, 'parallel.conflict');
    assert.equal(actual, expected, `${a} ↔ ${b} 预期 ${expected ? '冲突' : '不冲突'}，实际 ${actual}; codes=${errorCodes(result.report).join(',')}`);
  }
});

