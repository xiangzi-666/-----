#!/usr/bin/env node
// validate-tasks.mjs — 任务卡依赖 / 门禁 / 共享文件 / 阶段顺序校验。
// 只依赖 Node 标准库；不读网络、不写业务数据。
//
// 用法：
//   node docs/architecture-recovery/verify/validate-tasks.mjs
//   node docs/architecture-recovery/verify/validate-tasks.mjs --json
//   node docs/architecture-recovery/verify/validate-tasks.mjs --json --out <file>
//   node docs/architecture-recovery/verify/validate-tasks.mjs --strict-docs
//
// 退出码：0 = 全部通过（warning 不算失败）；1 = 存在错误。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const recoveryDir = resolve(here, '..');
const argv = process.argv.slice(2);
const planIndex = argv.indexOf('--plan');
const planPath = planIndex >= 0 ? resolve(argv[planIndex + 1]) : join(recoveryDir, 'tasks.json');
const cardsPath = join(recoveryDir, '08_并行开发任务与AI分工.md');
const planDocPath = join(recoveryDir, '13_架构计划修订_2026-12-09.md');

const asJson = argv.includes('--json');
const strictDocs = argv.includes('--strict-docs');
const outIndex = argv.indexOf('--out');
const outFile = outIndex >= 0 ? argv[outIndex + 1] : null;

const errors = [];
const warnings = [];
const fail = (code, message, detail = null) => errors.push({ code, message, detail });
const warn = (code, message, detail = null) => warnings.push({ code, message, detail });

// ---------- 基础工具 ----------

const norm = (value) => String(value).replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();

function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const body = escaped.replace(/\*\*/g, '§§').replace(/\*/g, '[^/]*').replace(/§§/g, '.*');
  return new RegExp(`^${body}$`, 'i');
}

// 目录写法（结尾 /）按前缀匹配；文件写法精确匹配，但也允许作为目录前缀。
function matches(pattern, file) {
  const p = norm(pattern);
  const f = norm(file);
  if (!p || !f) return false;
  if (p.includes('*')) return globToRegExp(p).test(f);
  if (p === f) return true;
  return f.startsWith(p + '/');
}

function patternsOverlap(a, b) {
  const pa = norm(a);
  const pb = norm(b);
  if (pa === pb) return true;
  if (pa.includes('*') && !pb.includes('*')) return matches(pa, pb);
  if (pb.includes('*') && !pa.includes('*')) return matches(pb, pa);
  return pa.startsWith(pb + '/') || pb.startsWith(pa + '/');
}

function readText(path) {
  if (!existsSync(path)) return null;
  return readFileSync(path, 'utf8');
}

// ---------- 载入 ----------

let plan;
try {
  plan = JSON.parse(readFileSync(planPath, 'utf8'));
} catch (error) {
  console.log(`FAIL 无法读取 ${planPath}: ${error.message}`);
  process.exit(1);
}

const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
const gates = Array.isArray(plan.gates) ? plan.gates : [];
const nodes = new Map();
for (const item of [...tasks, ...gates]) {
  if (!item || typeof item.id !== 'string') {
    fail('schema.id', '存在缺少 id 的任务/门禁');
    continue;
  }
  if (nodes.has(item.id)) fail('schema.duplicate', `id 重复：${item.id}`);
  nodes.set(item.id, item);
}

const phaseOrder = plan.phase_order ?? ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6'];
const phaseIndex = (phase) => phaseOrder.indexOf(phase);
const externalDeps = new Set(plan.external_deps ?? []);
const allowedEfforts = new Set(plan.allowed_efforts ?? []);
const modelPrefixes = ['Codex', 'DeepSeek-V4.1 Flash', 'CodeBuddy HY 4 Flash'];

// ---------- 结构校验 ----------

for (const task of tasks) {
  const required = ['id', 'phase', 'title', 'status', 'model', 'effort', 'owner', 'depends_on', 'files', 'evidence_dir', 'acceptance', 'rollback', 'parallel_group'];
  for (const key of required) {
    if (!(key in task)) fail('schema.field', `${task.id ?? '(unknown)'} 缺少字段 ${key}`);
  }
  if (!/^T\d-\d$/.test(task.id ?? '')) fail('schema.id', `任务 id 格式非法：${task.id}`);
  if (!['done', 'pending', 'blocked'].includes(task.status)) fail('schema.status', `${task.id} status 非法：${task.status}`);
  if (!modelPrefixes.some((prefix) => String(task.model ?? '').startsWith(prefix))) {
    fail('schema.model', `${task.id} 模型不在允许清单：${task.model}`);
  }
  if (!allowedEfforts.has(task.effort)) fail('schema.effort', `${task.id} effort 非法：${task.effort}`);
  if (phaseIndex(task.phase) < 0) fail('schema.phase', `${task.id} phase 非法：${task.phase}`);
  if (!Array.isArray(task.files) || task.files.length === 0) fail('schema.files', `${task.id} files 为空`);
  if (task.status === 'pending' && (!task.acceptance || !task.rollback || !task.evidence_dir)) {
    fail('schema.acceptance', `${task.id} 未完成任务必须有 acceptance/rollback/evidence_dir`);
  }
  if (typeof task.parallel_group !== 'number') fail('schema.group', `${task.id} parallel_group 必须是数字`);
}

for (const gate of gates) {
  if (!/^G\d-\d$/.test(gate.id ?? '')) fail('schema.gate', `门禁 id 格式非法：${gate.id}`);
  if (!gate.acceptance) fail('schema.gate', `${gate.id} 缺少 acceptance`);
  if (!Array.isArray(gate.depends_on)) fail('schema.gate', `${gate.id} 缺少 depends_on`);
}

// ---------- 依赖存在 / 阶段单调 / 循环 ----------

const depsOf = (node) => [
  ...(Array.isArray(node.depends_on) ? node.depends_on : []),
  ...(Array.isArray(node.completion_depends_on) ? node.completion_depends_on : [])
];

for (const node of nodes.values()) {
  for (const dep of depsOf(node)) {
    if (externalDeps.has(dep)) continue;
    if (!nodes.has(dep)) {
      fail('dep.missing', `${node.id} 依赖不存在的节点 ${dep}`);
      continue;
    }
    const depPhase = phaseIndex(nodes.get(dep).phase);
    const ownPhase = phaseIndex(node.phase);
    if (depPhase > ownPhase) fail('dep.phase', `${node.id}(${node.phase}) 依赖更晚阶段 ${dep}(${nodes.get(dep).phase})`);
  }
}

const color = new Map();
const stack = [];
let cycleReported = false;

function dfs(id) {
  color.set(id, 1);
  stack.push(id);
  for (const dep of depsOf(nodes.get(id))) {
    if (externalDeps.has(dep) || !nodes.has(dep)) continue;
    const state = color.get(dep) ?? 0;
    if (state === 0) dfs(dep);
    else if (state === 1 && !cycleReported) {
      const start = stack.indexOf(dep);
      fail('dep.cycle', `存在循环依赖：${[...stack.slice(start), dep].join(' → ')}`);
      cycleReported = true;
    }
  }
  stack.pop();
  color.set(id, 2);
}

for (const id of nodes.keys()) if ((color.get(id) ?? 0) === 0) dfs(id);

// ---------- 传递可达 ----------

const reachCache = new Map();

function reachable(startId) {
  if (reachCache.has(startId)) return reachCache.get(startId);
  const seen = new Set();
  const queue = [...depsOf(nodes.get(startId) ?? {})];
  while (queue.length) {
    const id = queue.shift();
    if (externalDeps.has(id) || seen.has(id) || !nodes.has(id)) continue;
    seen.add(id);
    queue.push(...depsOf(nodes.get(id)));
  }
  reachCache.set(startId, seen);
  return seen;
}

// ---------- 门禁硬断言 ----------

const g20 = nodes.get('G2-0');
const g21 = nodes.get('G2-1');
const t21 = nodes.get('T2-1');
const t31 = nodes.get('T3-1');
const t10 = nodes.get('T1-0');
const t11 = nodes.get('T1-1');

const requiredP1 = ['T1-0', 'T1-1', 'T1-2', 'T1-3', 'T1-4'];

if (g20) {
  const deps = new Set(g20.depends_on ?? []);
  for (const id of requiredP1) if (!deps.has(id)) fail('gate.g20', `G2-0 缺少直接依赖 ${id}`);
  if (deps.has('T1-5')) fail('gate.g20', 'G2-0 不得把 T1-5 作为前置');
} else {
  fail('gate.missing', '缺少 G2-0 门禁');
}

if (g21) {
  if (!(g21.depends_on ?? []).includes('G2-0')) fail('gate.g21', 'G2-1 必须直接依赖 G2-0');
} else {
  fail('gate.missing', '缺少 G2-1 门禁');
}

if (t21) {
  if (!(t21.depends_on ?? []).includes('G2-1')) fail('gate.t21', 'T2-1 必须直接依赖 G2-1');
  for (const c of ['C-03', 'C-04', 'C-06', 'C-07']) {
    if (!(t21.requires_contracts ?? []).includes(c)) fail('gate.t21', `T2-1 requires_contracts 缺少 ${c}`);
  }
} else {
  fail('gate.missing', '缺少 T2-1 任务卡');
}

if (t31) {
  for (const gateId of ['G2-0', 'G2-1']) {
    if (!(t31.depends_on ?? []).includes(gateId)) fail('gate.t31', `T3-1 必须显式依赖 ${gateId}`);
  }
  for (const c of ['C-03', 'C-04', 'C-06']) {
    if (!(t31.requires_contracts ?? []).includes(c)) fail('gate.t31', `T3-1 requires_contracts 缺少 ${c}`);
  }
} else {
  fail('gate.missing', '缺少 T3-1 任务卡');
}

// 所有 requires_contracts 的任务都必须传递到达 G2-1（pre_frozen 除外）。
for (const task of tasks) {
  const contracts = task.requires_contracts ?? [];
  if (!contracts.length) continue;
  const preFrozen = task.pre_frozen_contracts ?? [];
  if (preFrozen.length && contracts.every((c) => preFrozen.includes(c))) continue;
  const reach = reachable(task.id);
  if (!reach.has('G2-1')) fail('contract.gate', `${task.id} 声明契约 ${contracts.join(',')}，但未传递依赖 G2-1`);
}

// 阶段门禁：P2/P3/P4/P5/P6 任务必须到达阶段门禁，显式豁免除外。
const exemptions = new Set(plan.phase_gate_exemptions ?? (plan.rules?.phase_gate_exemptions ?? []));
for (const task of tasks) {
  const gatesForPhase = plan.phase_gates?.[task.phase];
  if (!gatesForPhase || !gatesForPhase.length) continue;
  if (exemptions.has(task.id)) {
    if (!task.phase_gate_exempt_reason) fail('phase.exempt', `${task.id} 豁免阶段门禁但缺少 phase_gate_exempt_reason`);
    continue;
  }
  const reach = reachable(task.id);
  for (const gateId of gatesForPhase) {
    if (!reach.has(gateId)) fail('phase.gate', `${task.id}(${task.phase}) 未传递依赖阶段门禁 ${gateId}`);
  }
}

// ---------- 共享文件 ----------

const shared = Array.isArray(plan.shared_files) ? plan.shared_files : [];
for (const entry of shared) {
  if (!entry.path) fail('shared.path', 'shared_files 存在缺少 path 的条目');
  if (entry.mode === 'exclusive') {
    if (!entry.owner) fail('shared.owner', `${entry.path} 缺少 owner`);
    else if (!nodes.has(entry.owner)) fail('shared.owner', `${entry.path} owner 不存在：${entry.owner}`);
  } else if (entry.mode === 'sequential') {
    if (!Array.isArray(entry.owners) || !entry.owners.length) fail('shared.owner', `${entry.path} 缺少 owners`);
    else for (const owner of entry.owners) if (!nodes.has(owner)) fail('shared.owner', `${entry.path} owner 不存在：${owner}`);
  } else {
    fail('shared.mode', `${entry.path} mode 非法：${entry.mode}`);
  }
}

function mostSpecificEntry(file) {
  let best = null;
  let bestLen = -1;
  for (const entry of shared) {
    if (!matches(entry.path, file)) continue;
    const len = norm(entry.path).length;
    if (len > bestLen) {
      best = entry;
      bestLen = len;
    }
  }
  return best;
}

for (const task of tasks) {
  if (task.status === 'done') continue; // 已完成任务只做历史记录，不再占用当前文件锁
  for (const file of task.files ?? []) {
    const entry = mostSpecificEntry(file);
    if (!entry) continue;
    if (entry.mode === 'exclusive' && entry.owner !== task.id) {
      fail('shared.conflict', `${task.id} 声明独占文件 ${file}，owner 是 ${entry.owner}`);
    }
    if (entry.mode === 'sequential' && !(entry.owners ?? []).includes(task.id)) {
      fail('shared.conflict', `${task.id} 声明顺序文件 ${file}，owners 是 ${(entry.owners ?? []).join('/')}`);
    }
  }
}

// compose.yaml 专项：owner 必须是 T1-1，T1-0 不得直接改。
const composeEntry = shared.find((entry) => norm(entry.path) === 'compose.yaml');
if (!composeEntry || composeEntry.owner !== 'T1-1') fail('shared.compose', 'compose.yaml 的 owner 必须是 T1-1');
if (t10 && (t10.files ?? []).some((file) => matches('compose.yaml', file))) {
  fail('shared.compose', 'T1-0 不得直接修改 compose.yaml，只能提交变更申请');
}

// ---------- 并行组文件冲突 ----------

const groups = new Map();
for (const task of tasks) {
  if (task.status === 'done') continue;
  const key = task.parallel_group;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(task);
}

for (const [group, members] of groups) {
  for (let i = 0; i < members.length; i += 1) {
    for (let j = i + 1; j < members.length; j += 1) {
      const a = members[i];
      const b = members[j];
      const overlap = [];
      for (const fa of a.files ?? []) {
        for (const fb of b.files ?? []) {
          if (patternsOverlap(fa, fb)) overlap.push(`${fa} ↔ ${fb}`);
        }
      }
      if (overlap.length) {
        fail('parallel.conflict', `并行组 ${group} 内 ${a.id} 与 ${b.id} 文件重叠：${overlap.slice(0, 3).join('; ')}`);
      }
    }
  }
}

// ---------- 允许/禁止文件冲突 ----------

for (const task of tasks) {
  for (const file of task.files ?? []) {
    for (const forbidden of task.forbidden_files ?? []) {
      if (matches(forbidden, file) || matches(file, forbidden)) {
        fail('files.conflict', `${task.id} 允许文件 ${file} 与禁止文件 ${forbidden} 冲突`);
      }
    }
  }
}

// ---------- 文档一致性（警告） ----------

const cards = readText(cardsPath);
const planDoc = readText(planDocPath);
if (!cards) warn('docs.missing', `未找到 ${cardsPath}`);
if (!planDoc) warn('docs.missing', `未找到 ${planDocPath}`);

if (cards) {
  for (const task of tasks) if (!cards.includes(task.id)) warn('docs.task', `08 未提及任务 ${task.id}`);
}
if (planDoc) {
  for (const gate of gates) if (!planDoc.includes(gate.id)) warn('docs.gate', `13 未提及门禁 ${gate.id}`);
}

if (strictDocs && warnings.some((item) => item.code.startsWith('docs.'))) {
  for (const item of warnings.filter((w) => w.code.startsWith('docs.'))) {
    errors.push({ code: item.code, message: `[strict] ${item.message}`, detail: item.detail });
  }
}

// ---------- 输出 ----------

const report = {
  at: new Date().toISOString(),
  planPath,
  mainCommit: plan.main_commit ?? null,
  counts: { tasks: tasks.length, gates: gates.length, sharedFiles: shared.length },
  summary: { ok: errors.length === 0, errors: errors.length, warnings: warnings.length },
  errors,
  warnings,
};

if (outFile) {
  mkdirSync(dirname(resolve(outFile)), { recursive: true });
  writeFileSync(resolve(outFile), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`# 任务计划校验 ${report.at}`);
  console.log(`任务 ${tasks.length} / 门禁 ${gates.length} / 共享文件 ${shared.length}（基线 ${report.mainCommit ?? '未声明'}）`);
  for (const item of errors) console.log(`FAIL [${item.code}] ${item.message}`);
  for (const item of warnings) console.log(`WARN [${item.code}] ${item.message}`);
  console.log('');
  console.log(errors.length ? `结论：失败 ${errors.length} 项` : '结论：通过（0 error）');
}

process.exit(errors.length ? 1 : 0);
