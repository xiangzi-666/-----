#!/usr/bin/env node
// validate-tasks.mjs — 任务卡依赖 / 门禁 / 共享文件 / 阶段顺序 / 开发基点 /
// 启动表握手 / 阶段豁免 / 回滚边界 / 文档字段一致性 校验。
// 只依赖 Node 标准库；不读网络、不写业务数据。
//
// 用法（保持原有 CLI 不变）：
//   node docs/architecture-recovery/verify/validate-tasks.mjs
//   node docs/architecture-recovery/verify/validate-tasks.mjs --json
//   node docs/architecture-recovery/verify/validate-tasks.mjs --json --out <file>
//   node docs/architecture-recovery/verify/validate-tasks.mjs --strict-docs
//
// 测试用可选参数（不影响生产调用）：
//   --plan <tasks.json>  --cards <08.md>  --plan-doc <13.md>  --kickoff <15.md>
//
// 退出码：0 = 全部通过（warning 不算失败）；1 = 存在错误。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const recoveryDir = resolve(here, '..');
const argv = process.argv.slice(2);

function option(name, fallback = null) {
  const index = argv.indexOf(name);
  return index >= 0 && argv[index + 1] ? resolve(argv[index + 1]) : fallback;
}

const planPath = option('--plan', join(recoveryDir, 'tasks.json'));
const cardsPath = option('--cards', join(recoveryDir, '08_并行开发任务与AI分工.md'));
const planDocPath = option('--plan-doc', join(recoveryDir, '13_架构计划修订_2026-12-09.md'));
const kickoffPath = option('--kickoff', join(recoveryDir, '15_P1_开工卡_2026-12-09.md'));

const asJson = argv.includes('--json');
const strictDocs = argv.includes('--strict-docs');
const outIndex = argv.indexOf('--out');
const outFile = outIndex >= 0 ? argv[outIndex + 1] : null;

const errors = [];
const warnings = [];
const fail = (code, message, detail = null) => errors.push({ code, message, detail });
const warn = (code, message, detail = null) => warnings.push({ code, message, detail });

// ---------- 基础工具 ----------

const norm = (value) => String(value ?? '').replace(/\\/g, '/').replace(/`/g, '').replace(/\/+$/g, '').trim().toLowerCase();
const escapeRe = (value) => value.replace(/[.+^${}()|[\]\\]/g, '\\$&');

// 路径模式解析：支持精确路径、目录前缀（结尾 /）、* 单层、** 多层、
// Windows 反斜杠与大小写不敏感。dirScope 表示“该范围包含其下所有后代”。
function parsePattern(pattern) {
  const raw = String(pattern ?? '').replace(/\\/g, '/');
  const trimmed = raw.replace(/\/+$/g, '');
  if (!trimmed) return null;
  const dirScope = /\/+$/.test(raw) || trimmed.endsWith('/**');
  const tokens = trimmed.toLowerCase().split('/').map((segment) => {
    if (segment === '**') return { type: 'globstar' };
    if (!segment.includes('*')) return { type: 'literal', value: segment };
    return {
      type: 'segment',
      value: segment,
      re: new RegExp(`^${escapeRe(segment).replace(/\*/g, '[^/]*')}$`, 'i')
    };
  });
  return { tokens, dirScope, source: trimmed.toLowerCase() };
}

function matchPattern(pattern, file) {
  const parsed = parsePattern(pattern);
  if (!parsed) return false;
  const parts = String(file ?? '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase().split('/');
  const memo = new Map();
  const walk = (i, j) => {
    const key = `${i}:${j}`;
    if (memo.has(key)) return memo.get(key);
    let ok = false;
    const tokens = parsed.tokens;
    if (i === tokens.length) {
      ok = j === parts.length || parsed.dirScope;
    } else if (j === parts.length) {
      ok = tokens.slice(i).every((token) => token.type === 'globstar');
    } else {
      const token = tokens[i];
      if (token.type === 'globstar') ok = walk(i + 1, j) || walk(i, j + 1);
      else if (token.type === 'literal') ok = token.value === parts[j] && walk(i + 1, j + 1);
      else ok = token.re.test(parts[j]) && walk(i + 1, j + 1);
    }
    memo.set(key, ok);
    return ok;
  };
  return walk(0, 0);
}

function literalIntersects(token, literal) {
  if (token.type === 'globstar') return true;
  if (token.type === 'literal') return token.value === literal;
  return token.re.test(literal);
}

function wildcardIntersect(a, b) {
  if (a.value === b.value) return true;
  if (a.value === '*' || b.value === '*') return true;
  const split = (value) => ({
    prefix: value.slice(0, value.indexOf('*')),
    suffix: value.slice(value.lastIndexOf('*') + 1)
  });
  const sa = split(a.value);
  const sb = split(b.value);
  const prefixLength = Math.min(sa.prefix.length, sb.prefix.length);
  for (let k = 0; k < prefixLength; k += 1) if (sa.prefix[k] !== sb.prefix[k]) return false;
  const suffixLength = Math.min(sa.suffix.length, sb.suffix.length);
  for (let k = 1; k <= suffixLength; k += 1) {
    if (sa.suffix[sa.suffix.length - k] !== sb.suffix[sb.suffix.length - k]) return false;
  }
  return true;
}

function segmentsCompatible(a, b) {
  if (a.type === 'globstar' || b.type === 'globstar') return true;
  if (a.type === 'literal' && b.type === 'literal') return a.value === b.value;
  if (a.type === 'literal') return literalIntersects(b, a.value);
  if (b.type === 'literal') return literalIntersects(a, b.value);
  return wildcardIntersect(a, b);
}

function consumingOptions(parsed, index) {
  const token = parsed.tokens[index];
  if (!token) return null;
  if (token.type === 'globstar') return { token, next: index };
  return { token, next: index + 1 };
}

// 两个范围是否存在公共路径。两个通配符路径不能静默判为不相交：
// 用“段自动机 + 积状态 BFS”证明存在交集；只有能证明无交集才返回 false。
function patternsOverlap(a, b) {
  const pa = parsePattern(a);
  const pb = parsePattern(b);
  if (!pa || !pb) return false;
  if (pa.source === pb.source) return true;
  const seen = new Set();
  const queue = [[0, 0]];
  while (queue.length) {
    const [i, j] = queue.shift();
    const key = `${i}|${j}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (i === pa.tokens.length && j === pb.tokens.length) return true;
    if (i === pa.tokens.length && pa.dirScope) return true;
    if (j === pb.tokens.length && pb.dirScope) return true;
    if (i < pa.tokens.length && pa.tokens[i].type === 'globstar') queue.push([i + 1, j]);
    if (j < pb.tokens.length && pb.tokens[j].type === 'globstar') queue.push([i, j + 1]);
    const oa = consumingOptions(pa, i);
    const ob = consumingOptions(pb, j);
    if (oa && ob && segmentsCompatible(oa.token, ob.token)) queue.push([oa.next, ob.next]);
  }
  return false;
}

// task 声明的范围是否被共享文件条目覆盖（声明本身可能是通配符）。
function coversScope(entryPath, declared) {
  if (String(declared).includes('*')) return patternsOverlap(entryPath, declared);
  return matchPattern(entryPath, declared);
}

function readText(path) {
  if (!existsSync(path)) return null;
  return readFileSync(path, 'utf8');
}

function docIssue(code, message, detail = null) {
  if (strictDocs) fail(code, message, detail);
  else warn(code, message, detail);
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
const modelPrefixes = Object.keys(plan.models ?? {}).length
  ? Object.keys(plan.models)
  : ['Codex', 'DeepSeek-V4.1 Flash', 'CodeBuddy HY 4 Flash'];
const repoRoot = norm(plan.repo_root ?? 'E:/抖音流水线');

// ---------- 结构校验 ----------

for (const task of tasks) {
  const label = task.id ?? '(unknown)';
  const required = ['id', 'phase', 'title', 'status', 'model', 'effort', 'owner', 'depends_on', 'files', 'evidence_dir', 'acceptance', 'rollback', 'parallel_group'];
  for (const key of required) {
    if (!(key in task)) fail('schema.field', `${label} 缺少字段 ${key}`);
  }
  if (!/^T\d-\d$/.test(task.id ?? '')) fail('schema.id', `任务 id 格式非法：${task.id}`);
  if (!['done', 'pending', 'blocked'].includes(task.status)) fail('schema.status', `${label} status 非法：${task.status}`);
  if (!modelPrefixes.some((prefix) => String(task.model ?? '').startsWith(prefix))) {
    fail('schema.model', `${label} 模型不在允许清单：${task.model}`);
  }
  if (!allowedEfforts.has(task.effort)) fail('schema.effort', `${label} effort 非法：${task.effort}`);
  if (phaseIndex(task.phase) < 0) fail('schema.phase', `${label} phase 非法：${task.phase}`);
  if (!Array.isArray(task.files) || task.files.length === 0) fail('schema.files', `${label} files 为空`);
  if (task.status !== 'done') {
    if (!task.acceptance) fail('schema.acceptance', `${label} 未完成任务必须有 acceptance`);
    if (!task.rollback) fail('schema.rollback', `${label} 未完成任务必须有 rollback`);
    if (!task.evidence_dir) fail('schema.evidence', `${label} 未完成任务必须有 evidence_dir`);
  }
  if (typeof task.parallel_group !== 'number') fail('schema.group', `${label} parallel_group 必须是数字`);
}

for (const gate of gates) {
  if (!/^G\d-\d$/.test(gate.id ?? '')) fail('schema.gate', `门禁 id 格式非法：${gate.id}`);
  if (!gate.acceptance) fail('schema.gate', `${gate.id} 缺少 acceptance`);
  if (!Array.isArray(gate.depends_on)) fail('schema.gate', `${gate.id} 缺少 depends_on`);
}

// ---------- 证据目录 ----------

const evidenceRoot = 'docs/architecture-recovery/evidence/';
const evidenceOwners = new Map();
for (const task of tasks) {
  if (task.status === 'done') continue;
  const dir = norm(task.evidence_dir);
  if (!dir) continue;
  if (!dir.startsWith(evidenceRoot)) fail('evidence.path', `${task.id} evidence_dir 必须位于 ${evidenceRoot}：${task.evidence_dir}`);
  if (evidenceOwners.has(dir)) fail('evidence.duplicate', `${task.id} 与 ${evidenceOwners.get(dir)} 共用证据目录 ${task.evidence_dir}`);
  else evidenceOwners.set(dir, task.id);
}

// ---------- 开发基点 ----------

const devBase = plan.development_base;
if (!devBase || typeof devBase !== 'object') {
  fail('base.missing', 'tasks.json 缺少 development_base');
} else {
  if (devBase.same_parent_required !== true) fail('base.parent', 'development_base.same_parent_required 必须为 true');
  if (!String(devBase.record_file ?? '').includes('base-sha.txt')) fail('base.record', '必须声明 base-sha.txt 记录文件');
  if (!/^[0-9a-f]{40}$/i.test(String(devBase.base_parent ?? ''))) fail('base.parent', 'base_parent 必须是 40 位 SHA');
  if (devBase.base_commit && !/^[0-9a-f]{40}$/i.test(String(devBase.base_commit))) fail('base.commit', 'base_commit 若填写必须是 40 位 SHA');
  if (devBase.base_commit && String(devBase.base_commit).toLowerCase() === String(devBase.base_parent).toLowerCase()) {
    fail('base.commit', 'base_commit 不得等于 base_parent（不得直接从旧计划分支创建任务分支）');
  }
  const forbidden = (devBase.forbidden_base_refs ?? []).map((item) => String(item).toLowerCase());
  for (const required of ['main', 'origin/main', String(devBase.base_parent ?? '').toLowerCase(), 'integ/arch-docs-e9-20261209']) {
    if (!forbidden.includes(required)) fail('base.forbidden', `forbidden_base_refs 缺少 ${required}`);
  }
  const entries = Array.isArray(devBase.task_branches) ? devBase.task_branches : [];
  if (entries.length < 3) fail('base.task', 'development_base.task_branches 至少覆盖三个 P1 任务');
  const branchSet = new Set();
  const worktreeSet = new Set();
  const covered = new Set();
  for (const entry of entries) {
    const task = nodes.get(entry.task);
    if (!task) {
      fail('base.task', `development_base 引用了不存在的任务 ${entry.task}`);
      continue;
    }
    covered.add(entry.task);
    if (!String(entry.branch ?? '').startsWith('task/')) fail('base.branch', `${entry.task} 分支必须以 task/ 开头`);
    if (!String(entry.worktree ?? '').startsWith('.worktrees/')) fail('base.worktree', `${entry.task} worktree 必须位于 .worktrees/`);
    if (branchSet.has(entry.branch)) fail('base.branch', `分支重复：${entry.branch}`);
    if (worktreeSet.has(entry.worktree)) fail('base.worktree', `worktree 重复：${entry.worktree}`);
    branchSet.add(entry.branch);
    worktreeSet.add(entry.worktree);
    if (norm(entry.evidence_dir) !== norm(task.evidence_dir)) fail('base.task', `${entry.task} development_base 证据目录与任务卡不一致`);
    if (task.branch && task.branch !== entry.branch) fail('base.branch', `${entry.task} 任务卡 branch 与 development_base 不一致`);
    if (task.worktree && task.worktree !== entry.worktree) fail('base.worktree', `${entry.task} 任务卡 worktree 与 development_base 不一致`);
  }
  for (const required of ['T1-0', 'T1-1', 'T1-5']) {
    if (!covered.has(required)) fail('base.task', `development_base 未覆盖 ${required}`);
  }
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
const t52 = nodes.get('T5-2');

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
  for (const contract of ['C-03', 'C-04', 'C-06', 'C-07']) {
    if (!(t21.requires_contracts ?? []).includes(contract)) fail('gate.t21', `T2-1 requires_contracts 缺少 ${contract}`);
  }
} else {
  fail('gate.missing', '缺少 T2-1 任务卡');
}

if (t31) {
  for (const gateId of ['G2-0', 'G2-1']) {
    if (!(t31.depends_on ?? []).includes(gateId)) fail('gate.t31', `T3-1 必须显式依赖 ${gateId}`);
  }
  for (const contract of ['C-03', 'C-04', 'C-06']) {
    if (!(t31.requires_contracts ?? []).includes(contract)) fail('gate.t31', `T3-1 requires_contracts 缺少 ${contract}`);
  }
} else {
  fail('gate.missing', '缺少 T3-1 任务卡');
}

if (!t52) {
  fail('gate.missing', '缺少 T5-2 任务卡');
} else if (!(t52.depends_on ?? []).includes('T4-3')) {
  fail('gate.t52', 'T5-2 必须直接依赖 T4-3（抖音发布必须等第二部原创成片验收）');
} else if (!(t52.depends_on ?? []).includes('T5-1')) {
  fail('gate.t52', 'T5-2 必须直接依赖 T5-1');
}

// 所有 requires_contracts 的任务都必须传递到达 G2-1（pre_frozen 除外）。
for (const task of tasks) {
  const contracts = task.requires_contracts ?? [];
  if (!contracts.length) continue;
  const preFrozen = task.pre_frozen_contracts ?? [];
  if (preFrozen.length && contracts.every((contract) => preFrozen.includes(contract))) continue;
  const reach = reachable(task.id);
  if (!reach.has('G2-1')) fail('contract.gate', `${task.id} 声明契约 ${contracts.join(',')}，但未传递依赖 G2-1`);
}

// ---------- 阶段门禁与豁免 ----------

const exemptionRecords = Array.isArray(plan.phase_gate_exemptions) ? plan.phase_gate_exemptions : [];
if (!Array.isArray(plan.phase_gate_exemptions)) fail('phase.exempt', 'phase_gate_exemptions 必须是数组');
const exemptionTasks = new Set();

for (const record of exemptionRecords) {
  const task = nodes.get(record.task);
  const label = record.id ?? record.task ?? '(unknown)';
  if (!record.id) fail('phase.exempt', '豁免记录缺少 id');
  if (!task) {
    fail('phase.exempt.unknown', `豁免记录引用不存在的任务 ${record.task}`);
    continue;
  }
  exemptionTasks.add(record.task);
  if (String(record.reason ?? '').trim().length < 10) fail('phase.exempt', `${label} 缺少可审计的 reason`);
  if (!Array.isArray(record.allowed_scope) || !record.allowed_scope.length) fail('phase.exempt', `${label} 缺少 allowed_scope`);
  if (!Array.isArray(record.limits) || !record.limits.length) fail('phase.exempt', `${label} 缺少 limits`);
  if (!Array.isArray(record.must_still_meet) || !record.must_still_meet.length) fail('phase.exempt', `${label} 缺少 must_still_meet`);
  if (record.phase !== task.phase) fail('phase.exempt', `${label} 豁免阶段 ${record.phase} 与任务阶段 ${task.phase} 不一致`);
  if (task.phase_gate_exemption !== record.id) fail('phase.exempt', `${task.id} 未声明 phase_gate_exemption=${record.id}`);
  if (!String(task.phase_gate_exempt_reason ?? '').trim()) fail('phase.exempt', `${task.id} 缺少 phase_gate_exempt_reason`);
  for (const gateId of record.waives ?? []) {
    if (!(plan.phase_gates?.[record.phase] ?? []).includes(gateId)) fail('phase.exempt', `${label} 声称豁免 ${gateId}，但该阶段门禁集合不含它`);
  }
}
const declaredExemptions = new Set(plan.rules?.phase_gate_exemptions ?? []);
for (const id of exemptionTasks) if (!declaredExemptions.has(id)) fail('phase.exempt', `rules.phase_gate_exemptions 未登记 ${id}`);
for (const id of declaredExemptions) if (!exemptionTasks.has(id)) fail('phase.exempt', `rules.phase_gate_exemptions 登记了无豁免记录的 ${id}`);

for (const task of tasks) {
  const claimsExemption = Boolean(task.phase_gate_exemption || task.phase_gate_exempt_reason);
  if (claimsExemption && !exemptionTasks.has(task.id)) {
    fail('phase.exempt.unknown', `${task.id} 自行声明阶段豁免，但不在授权豁免清单中`);
    continue;
  }
  const gatesForPhase = plan.phase_gates?.[task.phase];
  if (!gatesForPhase || !gatesForPhase.length) continue;
  if (exemptionTasks.has(task.id)) {
    if (!task.phase_gate_exempt_reason) fail('phase.exempt', `${task.id} 豁免阶段门禁但缺少 phase_gate_exempt_reason`);
    continue;
  }
  const reach = reachable(task.id);
  for (const gateId of gatesForPhase) {
    if (!reach.has(gateId)) fail('phase.gate', `${task.id}(${task.phase}) 未传递依赖阶段门禁 ${gateId}`);
  }
}

if (exemptionTasks.has('T5-2')) fail('gate.t52', 'T5-2 不得豁免阶段门禁，必须等 T4-3');

// ---------- 启动表握手 ----------

const handshakes = Array.isArray(plan.handshakes) ? plan.handshakes : [];
const handshakeMap = new Map();

for (const handshake of handshakes) {
  const id = handshake.id;
  if (!id) {
    fail('handshake.missing', 'handshake 缺少 id');
    continue;
  }
  if (handshakeMap.has(id)) fail('handshake.missing', `handshake id 重复：${id}`);
  handshakeMap.set(id, handshake);
  const producer = nodes.get(handshake.producer);
  const consumer = nodes.get(handshake.consumer);
  if (!producer) fail('handshake.node', `${id} 的 producer 不存在：${handshake.producer}`);
  if (!consumer) fail('handshake.node', `${id} 的 consumer 不存在：${handshake.consumer}`);
  if (!producer || !consumer) continue;

  const deliverable = handshake.deliverable ?? {};
  if (!deliverable.name) fail('handshake.deliverable', `${id} 缺少 deliverable.name`);
  if (!Array.isArray(deliverable.evidence) || !deliverable.evidence.length) fail('handshake.deliverable', `${id} 缺少 deliverable.evidence`);
  if (!Array.isArray(deliverable.acceptance) || !deliverable.acceptance.length) fail('handshake.deliverable', `${id} 缺少 deliverable.acceptance`);
  if (!Array.isArray(handshake.gated_operations) || !handshake.gated_operations.length) fail('handshake.gated', `${id} 缺少 gated_operations`);

  const gatedIds = new Set();
  for (const operation of handshake.gated_operations ?? []) {
    if (!operation.id) fail('handshake.gated', `${id} 存在缺少 id 的 gated_operation`);
    else if (gatedIds.has(operation.id)) fail('handshake.gated', `${id} gated_operation id 重复：${operation.id}`);
    gatedIds.add(operation.id);
    if (!operation.command) fail('handshake.gated', `${id} 的 ${operation.id} 缺少可执行 command`);
  }
  if (!Array.isArray(handshake.consumer_parallel_work) || !handshake.consumer_parallel_work.length) {
    fail('handshake.gated', `${id} 必须声明 consumer 可并行的工作，避免整体阻塞`);
  }
  if (handshake.must_not_block_wholly !== true) fail('handshake.block', `${id} 必须显式声明 must_not_block_wholly=true`);
  if (!Array.isArray(handshake.verification_commands) || !handshake.verification_commands.length) {
    fail('handshake.workdir', `${id} 缺少 verification_commands`);
  }
  const verifyDir = norm(handshake.verification_workdir);
  if (!verifyDir) fail('handshake.workdir', `${id} 缺少 verification_workdir`);
  else if (producer.worktree && !verifyDir.endsWith(norm(producer.worktree))) {
    fail('handshake.workdir', `${id} 的 verification_workdir 必须位于 producer worktree ${producer.worktree}`);
  }

  if (!(producer.handshake_delivers ?? []).includes(id)) fail('handshake.declare', `${producer.id} 未声明 handshake_delivers=${id}`);
  if (!(consumer.handshake_waits ?? []).includes(id)) fail('handshake.declare', `${consumer.id} 未声明 handshake_waits=${id}`);
  if ((consumer.depends_on ?? []).includes(producer.id)) {
    fail('handshake.block', `${consumer.id} 不得把 ${producer.id} 写入 depends_on，整体前置会破坏并行`);
  }
  if (reachable(consumer.id).has(producer.id)) {
    fail('handshake.block', `${consumer.id} 通过依赖链整体依赖 ${producer.id}，握手退化为整体阻塞`);
  }

  const operations = consumer.operations ?? {};
  const parallelIds = new Set((operations.parallel_allowed ?? []).map((item) => item.id));
  for (const operation of operations.parallel_allowed ?? []) {
    if (!operation.id) fail('handshake.consumer', `${consumer.id} 可并行工作缺少 id`);
    if (gatedIds.has(operation.id)) fail('handshake.premature', `${consumer.id} 把受握手约束的 ${operation.id} 当作可并行工作`);
  }
  for (const operation of operations.gated_by_handshake ?? []) {
    if (!operation.id) fail('handshake.consumer', `${consumer.id} 受控操作缺少 id`);
    if (!gatedIds.has(operation.id)) fail('handshake.consumer', `${consumer.id} 的 ${operation.id} 不在握手 gated_operations 中`);
    if (!handshakeMap.has(operation.handshake) && !handshakes.some((item) => item.id === operation.handshake)) {
      fail('handshake.consumer', `${consumer.id} 的 ${operation.id} 引用了未知握手 ${operation.handshake}`);
    }
    if (!operation.command) fail('handshake.consumer', `${consumer.id} 的 ${operation.id} 缺少 command`);
  }
  for (const gatedId of gatedIds) {
    if (!(operations.gated_by_handshake ?? []).some((item) => item.id === gatedId)) {
      fail('handshake.consumer', `${consumer.id} 未在 operations.gated_by_handshake 声明受控操作 ${gatedId}`);
    }
  }
  for (const expected of handshake.consumer_parallel_work ?? []) {
    if (!parallelIds.has(expected)) fail('handshake.consumer', `${consumer.id} 的 consumer_parallel_work 未在 operations.parallel_allowed 中声明：${expected}`);
  }
}

if (!handshakeMap.has('startup-table-ready')) fail('handshake.missing', '缺少 startup-table-ready 握手定义');

if (!t11) {
  fail('handshake.startup_table', '缺少 T1-1，无法校验启动表');
} else {
  const table = t11.startup_table;
  if (!table || typeof table !== 'object') {
    fail('handshake.startup_table', 'T1-1 缺少 startup_table');
  } else {
    if (table.video_service_managed !== false) fail('handshake.startup_table', 'startup_table 必须把 video-service 标为 managed:false');
    if (!String(table.file ?? '').trim()) fail('handshake.startup_table', 'startup_table 缺少 file');
    if (!String(table.verify_script ?? '').trim()) fail('handshake.startup_table', 'startup_table 缺少 verify_script');
    if (!String(table.verify_workdir ?? '').trim()) fail('handshake.startup_table', 'startup_table 缺少 verify_workdir');
    if (!Array.isArray(table.verify_commands) || !table.verify_commands.length) fail('handshake.startup_table', 'startup_table 缺少 verify_commands');
    if (!String(table.dynamic_check ?? '').trim()) fail('handshake.startup_table', 'startup_table 缺少动态验证说明');
    const runtime = [...(table.production_services ?? []), ...(table.up_order ?? [])].map(norm);
    for (const forbidden of table.must_not_include ?? []) {
      const target = norm(forbidden);
      if (runtime.some((item) => item === target || item.includes(target))) {
        fail('handshake.startup_table', `startup_table 的生产启动列表错误包含 ${forbidden}`);
      }
    }
  }
}

// ---------- 回滚边界 ----------

const rollbackPolicy = plan.rollback_policy ?? {};
const forbiddenCommands = rollbackPolicy.forbidden_commands ?? [];
const neverRecurse = (rollbackPolicy.never_recurse_delete ?? []).map(norm);

function repoRelative(target) {
  const raw = String(target ?? '').replace(/\\/g, '/').replace(/^["']|["']$/g, '');
  const normalized = norm(raw);
  if (normalized.startsWith(repoRoot + '/')) return normalized.slice(repoRoot.length + 1);
  return normalized;
}

function scanRollback(text, task, where) {
  const raw = String(text ?? '');
  if (!raw.trim()) return;
  for (const command of forbiddenCommands) {
    const pattern = new RegExp(command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'i');
    if (pattern.test(raw)) fail('rollback.forbidden', `${where} 含禁止命令：${command}`);
  }
  const regex = /Remove-Item\s+(?:-LiteralPath\s+)?["']?([^"'\s;|]+)["']?([^\r\n]*)/gi;
  let match;
  while ((match = regex.exec(raw))) {
    const target = match[1];
    const flags = match[2] ?? '';
    if (!/-Recurse/i.test(flags)) continue;
    const relative = repoRelative(target);
    if (relative.startsWith('c:/') || relative.includes('doubao/chats')) {
      fail('rollback.evidence', `${where} 递归删除 C 盘历史证据：${target}`);
      continue;
    }
    const owned = (task?.rollback_owned_new_paths ?? []).map(norm);
    const isOwned = owned.some((item) => relative === item || relative.startsWith(item + '/'));
    if (isOwned) continue;
    const hit = neverRecurse.find((item) => relative === item || relative.startsWith(item + '/'));
    if (hit) fail('rollback.unsafe', `${where} 递归删除共享目录 ${target}（命中 never_recurse_delete: ${hit}）`);
    else fail('rollback.unsafe', `${where} 递归删除未登记路径 ${target}；只允许删除 rollback_owned_new_paths`);
  }
}

for (const task of tasks) {
  if (task.status === 'done') continue;
  scanRollback(task.rollback, task, `${task.id} rollback`);
}

for (const taskId of ['T1-0', 'T1-1', 'T1-5']) {
  const task = nodes.get(taskId);
  if (!task) continue;
  if (!Array.isArray(task.rollback_owned_new_paths) || !task.rollback_owned_new_paths.length) {
    fail('rollback.owned', `${taskId} 缺少 rollback_owned_new_paths，无法界定可回滚范围`);
  }
}

// 15 的回滚代码块也必须受同一策略约束。
const kickoff = readText(kickoffPath);
if (kickoff) {
  const lines = kickoff.split(/\r?\n/);
  let currentTask = null;
  let inRollback = false;
  let inFence = false;
  let buffer = [];
  for (const line of lines) {
    const heading = line.match(/^##\s+\d+\.\s+(T\d-\d)/);
    if (heading) currentTask = heading[1];
    if (/^###\s+[\d.]+\s*回滚/.test(line)) {
      inRollback = true;
      continue;
    }
    if (/^###\s/.test(line) && !/^###\s+[\d.]+\s*回滚/.test(line)) inRollback = false;
    if (/^```/.test(line)) {
      if (!inFence) {
        inFence = true;
        buffer = [];
      } else {
        inFence = false;
        if (inRollback) {
          const task = nodes.get(currentTask);
          if (!task) fail('rollback.owned', `15 的回滚代码块无法归属到任务（当前 ${currentTask ?? 'unknown'}）`);
          else scanRollback(buffer.join('\n'), task, `15 ${currentTask} 回滚代码块`);
        }
      }
      continue;
    }
    if (inFence) buffer.push(line);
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
  let bestLength = -1;
  for (const entry of shared) {
    if (!coversScope(entry.path, file)) continue;
    const length = norm(entry.path).length;
    if (length > bestLength) {
      best = entry;
      bestLength = length;
    }
  }
  return best;
}

for (const task of tasks) {
  if (task.status === 'done') continue;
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

const composeEntry = shared.find((entry) => norm(entry.path) === 'compose.yaml');
if (!composeEntry || composeEntry.owner !== 'T1-1') fail('shared.compose', 'compose.yaml 的 owner 必须是 T1-1');
if (t10 && (t10.files ?? []).some((file) => matchPattern('compose.yaml', file))) {
  fail('shared.compose', 'T1-0 不得直接修改 compose.yaml，只能提交变更申请');
}

// ---------- 并行组文件冲突 ----------

const groups = new Map();
for (const task of tasks) {
  if (task.status === 'done') continue;
  if (!groups.has(task.parallel_group)) groups.set(task.parallel_group, []);
  groups.get(task.parallel_group).push(task);
}

for (const [group, members] of groups) {
  for (let i = 0; i < members.length; i += 1) {
    for (let j = i + 1; j < members.length; j += 1) {
      const a = members[i];
      const b = members[j];
      const overlap = [];
      for (const fileA of a.files ?? []) {
        for (const fileB of b.files ?? []) {
          if (patternsOverlap(fileA, fileB)) overlap.push(`${fileA} ↔ ${fileB}`);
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
      if (matchPattern(forbidden, file) || matchPattern(file, forbidden)) {
        fail('files.conflict', `${task.id} 允许文件 ${file} 与禁止文件 ${forbidden} 冲突`);
      }
    }
  }
}

// ---------- 文档一致性：字段级比对 ----------

const cards = readText(cardsPath);
const planDoc = readText(planDocPath);
if (!cards) docIssue('docs.missing', `未找到 ${cardsPath}`);
if (!planDoc) docIssue('docs.missing', `未找到 ${planDocPath}`);

function extractBlock(text, name) {
  if (!text) return null;
  const regex = new RegExp(
    `<!--\\s*AUTO-GENERATED:\\s*${name}\\s*-->([\\s\\S]*?)<!--\\s*END AUTO-GENERATED:\\s*${name}\\s*-->`,
    'i'
  );
  const match = text.match(regex);
  return match ? match[1] : null;
}

function parseTable(block) {
  if (!block) return [];
  const rows = block
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    .map((line) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()));
  if (!rows.length) return [];
  const header = rows[0];
  const body = rows.slice(1).filter((row) => !row.every((cell) => /^[-: ]+$/.test(cell)));
  return body.map((row) => {
    const record = {};
    header.forEach((key, index) => {
      record[key.replace(/`/g, '').trim()] = (row[index] ?? '').trim();
    });
    return record;
  });
}

const cell = (value) => String(value ?? '').replace(/`/g, '').trim();
const listCell = (value, separator) => (cell(value) === '-' || !cell(value)
  ? []
  : cell(value).split(separator).map((item) => norm(item)).filter(Boolean));

function compareTaskRegistry(block) {
  if (!block) {
    docIssue('docs.block.missing', '08 缺少 AUTO-GENERATED: TASK REGISTRY 区间');
    return;
  }
  const rows = parseTable(block);
  if (!rows.length) {
    docIssue('docs.block.missing', '08 的 TASK REGISTRY 表格为空');
    return;
  }
  const byId = new Map();
  for (const row of rows) {
    const id = cell(row['任务 ID']);
    if (!id) {
      docIssue('docs.task.id', '08 TASK REGISTRY 存在缺少任务 ID 的行');
      continue;
    }
    if (byId.has(id)) docIssue('docs.task.id', `08 TASK REGISTRY 任务 ID 重复：${id}`);
    byId.set(id, row);
  }
  for (const task of tasks) {
    const row = byId.get(task.id);
    if (!row) {
      docIssue('docs.task', `08 TASK REGISTRY 缺少任务 ${task.id}`);
      continue;
    }
    const fields = [
      ['phase', cell(row['阶段']), String(task.phase)],
      ['title', cell(row['标题']), String(task.title)],
      ['owner', cell(row['负责人']), String(task.owner)],
      ['model', cell(row['模型']), String(task.model)],
      ['effort', cell(row['上下文规格']), String(task.effort)],
      ['parallel_group', cell(row['并行组']), String(task.parallel_group)],
      ['evidence_dir', norm(cell(row['证据路径'])), norm(task.evidence_dir)]
    ];
    for (const [field, actual, expected] of fields) {
      if (actual !== expected) {
        docIssue(`docs.task.${field}`, `08 ${task.id}.${field} 与 tasks.json 不一致`, { expected, actual });
      }
    }
    const deps = listCell(row['依赖'], ',');
    const expectedDeps = (task.depends_on ?? []).map(norm);
    if (deps.length !== expectedDeps.length || deps.some((item, index) => item !== expectedDeps[index])) {
      docIssue('docs.task.depends_on', `08 ${task.id}.depends_on 与 tasks.json 不一致`, { expected: expectedDeps, actual: deps });
    }
    const files = cell(row['文件边界']) === '-'
      ? []
      : cell(row['文件边界']).split(';').map((item) => norm(item)).filter(Boolean);
    const expectedFiles = (task.files ?? []).map(norm);
    if (files.length !== expectedFiles.length || files.some((item, index) => item !== expectedFiles[index])) {
      docIssue('docs.task.files', `08 ${task.id}.files 与 tasks.json 不一致`, { expected: expectedFiles, actual: files });
    }
  }
  for (const id of byId.keys()) if (!nodes.has(id)) docIssue('docs.task.extra', `08 TASK REGISTRY 含未知任务 ${id}`);
}

function compareGateRegistry(block) {
  if (!block) {
    docIssue('docs.block.missing', '13 缺少 AUTO-GENERATED: GATE REGISTRY 区间');
    return;
  }
  const rows = parseTable(block);
  if (!rows.length) {
    docIssue('docs.block.missing', '13 的 GATE REGISTRY 表格为空');
    return;
  }
  const byId = new Map();
  for (const row of rows) {
    const id = cell(row['门禁 ID']);
    if (!id) {
      docIssue('docs.gate.id', '13 GATE REGISTRY 存在缺少门禁 ID 的行');
      continue;
    }
    if (byId.has(id)) docIssue('docs.gate.id', `13 GATE REGISTRY 门禁 ID 重复：${id}`);
    byId.set(id, row);
  }
  for (const gate of gates) {
    const row = byId.get(gate.id);
    if (!row) {
      docIssue('docs.gate', `13 GATE REGISTRY 缺少门禁 ${gate.id}`);
      continue;
    }
    const fields = [
      ['phase', cell(row['阶段']), String(gate.phase)],
      ['title', cell(row['名称']), String(gate.title)],
      ['owner', cell(row['负责人']), String(gate.owner)],
      ['files', norm(cell(row['文件边界'])), norm((gate.files ?? []).join('; '))]
    ];
    for (const [field, actual, expected] of fields) {
      if (actual !== expected) {
        docIssue(`docs.gate.${field}`, `13 ${gate.id}.${field} 与 tasks.json 不一致`, { expected, actual });
      }
    }
    const deps = listCell(row['依赖'], ',');
    const expectedDeps = (gate.depends_on ?? []).map(norm);
    if (deps.length !== expectedDeps.length || deps.some((item, index) => item !== expectedDeps[index])) {
      docIssue('docs.gate.depends_on', `13 ${gate.id}.depends_on 与 tasks.json 不一致`, { expected: expectedDeps, actual: deps });
    }
    const excluded = listCell(row['显式排除'], ',');
    const expectedExcluded = (gate.not_depends_on ?? []).map(norm);
    if (excluded.length !== expectedExcluded.length || excluded.some((item, index) => item !== expectedExcluded[index])) {
      docIssue('docs.gate.not_depends_on', `13 ${gate.id}.not_depends_on 与 tasks.json 不一致`, { expected: expectedExcluded, actual: excluded });
    }
  }
  for (const id of byId.keys()) if (!nodes.has(id)) docIssue('docs.gate.extra', `13 GATE REGISTRY 含未知门禁 ${id}`);
}

if (strictDocs || cards) {
  compareTaskRegistry(extractBlock(cards, 'TASK REGISTRY'));
}
if (strictDocs || planDoc) {
  compareGateRegistry(extractBlock(planDoc, 'GATE REGISTRY'));
}

if (cards) {
  for (const task of tasks) if (!cards.includes(task.id)) warn('docs.task', `08 未提及任务 ${task.id}`);
}
if (planDoc) {
  for (const gate of gates) if (!planDoc.includes(gate.id)) warn('docs.gate', `13 未提及门禁 ${gate.id}`);
}

// ---------- 输出 ----------

const report = {
  at: new Date().toISOString(),
  planPath,
  schema: plan.schema ?? null,
  mainCommit: plan.main_commit ?? null,
  counts: {
    tasks: tasks.length,
    gates: gates.length,
    shared_files: shared.length,
    handshakes: handshakes.length,
    exemptions: exemptionRecords.length
  },
  summary: { ok: errors.length === 0, errors: errors.length, warnings: warnings.length },
  errors,
  warnings
};

if (outFile) {
  mkdirSync(dirname(resolve(outFile)), { recursive: true });
  writeFileSync(resolve(outFile), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`# 任务计划校验 ${report.at}`);
  console.log(`任务 ${tasks.length} / 门禁 ${gates.length} / 共享文件 ${shared.length} / 握手 ${handshakes.length} / 豁免 ${exemptionRecords.length}（基线 ${report.mainCommit ?? '未声明'}）`);
  for (const item of errors) console.log(`FAIL [${item.code}] ${item.message}`);
  for (const item of warnings) console.log(`WARN [${item.code}] ${item.message}`);
  console.log('');
  console.log(errors.length ? `结论：失败 ${errors.length} 项` : '结论：通过（0 error）');
}

process.exit(errors.length ? 1 : 0);
