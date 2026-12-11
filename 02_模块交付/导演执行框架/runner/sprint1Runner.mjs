#!/usr/bin/env node
/**
 * Sprint-1 生产执行入口（主仓侧）。
 *
 * 职责只有三件事，刻意不复制任何导演逻辑：
 *   1. 把导演仓产出的 plan/binding 交给真实 DSL Compiler（dslcompiler compile-plan）；
 *   2. 把编译出的 IR 交给真实 Godot 执行器（tools/ir-runtime/Invoke-IRRender.ps1）；
 *   3. 把每一步的哈希、帧数、双跑一致性收成 evidence.json，失败就明确报错退出。
 *
 * 若给定导演输入（--input），会先调用导演仓 CLI 生成 plan/binding；导演本身不在本仓实现。
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const LAB_ROOT = 'E:/AnimationLab';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE_DIR = path.dirname(HERE);
const REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const DEFAULT_CAPABILITIES = path.join(MODULE_DIR, 'capabilities', 'engine-capabilities.draft.json');

/**
 * 导演仓路径：Sprint-1 分支在 worktree 里，不是主工作树。
 * 解析顺序：环境变量 → worktree（Sprint-1 分支）→ 主工作树。
 */
function defaultDirectorRepo() {
  const candidates = [
    path.join(LAB_ROOT, 'worktrees', 'sprint-01-director-core'),
    path.join(LAB_ROOT, 'director-agent'),
  ];
  return candidates.find((candidate) => existsSync(path.join(candidate, 'dist', 'cli.js'))) ?? candidates[candidates.length - 1];
}

export const DEFAULT_PATHS = {
  directorRepo: process.env.SPRINT1_DIRECTOR_REPO ?? defaultDirectorRepo(),
  compilerDir: process.env.SPRINT1_COMPILER_DIR ?? path.join(LAB_ROOT, 'dsl-compiler'),
  pythonExe: process.env.SPRINT1_PYTHON ?? path.join(LAB_ROOT, '.venv-contracts', 'Scripts', 'python.exe'),
  renderScript: process.env.SPRINT1_RENDER_SCRIPT ?? path.join(LAB_ROOT, 'tools', 'ir-runtime', 'Invoke-IRRender.ps1'),
  runsDir: process.env.SPRINT1_RUNS_DIR ?? path.join(LAB_ROOT, 'director-runs'),
  pwshExe: process.env.SPRINT1_PWSH ?? 'pwsh',
  nodeExe: process.env.SPRINT1_NODE ?? process.execPath,
};

export class Sprint1Error extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = 'Sprint1Error';
    this.code = code;
    this.detail = detail;
  }
}

export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** 能力清单：缺字段直接拒绝，不用默认值掩盖。 */
export function loadCapabilities(file) {
  if (!existsSync(file)) throw new Sprint1Error('CAPABILITIES_MISSING', `引擎能力清单不存在：${file}`);
  const doc = readJson(file);
  const required = ['schema', 'contractVersion', 'status', 'canvas', 'eventTypes', 'cameraActions', 'unsupported', 'draftFields'];
  const missing = required.filter((key) => doc[key] === undefined);
  if (missing.length > 0) {
    throw new Sprint1Error('CAPABILITIES_INVALID', `能力清单缺少字段：${missing.join(', ')}`, { file });
  }
  if (!['confirmed', 'draft', 'baseline-unconfirmed'].includes(doc.status)) {
    throw new Sprint1Error('CAPABILITIES_INVALID', `能力清单 status 非法：${doc.status}`, { file });
  }
  for (const key of ['width', 'height', 'fps', 'groundY']) {
    if (typeof doc.canvas?.[key] !== 'number') {
      throw new Sprint1Error('CAPABILITIES_INVALID', `能力清单 canvas.${key} 必须是数字`, { file });
    }
  }
  return { doc, sha256: sha256File(file), path: file };
}

export function capabilitySummary(doc) {
  return {
    status: doc.status,
    confirmed: doc.status === 'confirmed',
    contractVersion: doc.contractVersion,
    canvas: doc.canvas,
    draftFields: doc.draftFields,
    unsupported: doc.unsupported,
    actorFacingSetState: doc.actorFacingSetState ?? null,
  };
}

/**
 * 编译前闸门：binding 有未绑定项、键重复、机位 cue 越界，都不进编译器。
 * 与 dsl-compiler 的 plan_frontend 口径一致，这里只做"明显不该编"的早退。
 */
export function assertBindingCompilable(binding) {
  if (binding?.schema !== 'plan-binding/1') {
    throw new Sprint1Error('BINDING_INVALID', `binding.schema 必须是 plan-binding/1，实际 ${binding?.schema}`);
  }
  const unbound = Array.isArray(binding.unbound) ? binding.unbound : [];
  if (unbound.length > 0) {
    throw new Sprint1Error('BINDING_UNBOUND', `binding.unbound 非空（${unbound.length} 项），编译器会拒编`, unbound);
  }
  const cameraMap = binding.camera_map ?? {};
  const eventMap = binding.event_map ?? {};
  for (const shotId of Object.keys(eventMap)) {
    if (!Array.isArray(cameraMap[shotId])) {
      throw new Sprint1Error('BINDING_INVALID', `镜头 ${shotId} 有事件但没有机位 cue，编译后会是空镜头`);
    }
  }
  for (const [shotId, cues] of Object.entries(cameraMap)) {
    if (!Array.isArray(cues) || cues.length === 0) {
      throw new Sprint1Error('BINDING_INVALID', `camera_map[${shotId}] 必须是非空数组`);
    }
    for (const cue of cues) {
      if (typeof cue.start !== 'number' || typeof cue.duration !== 'number') {
        throw new Sprint1Error('BINDING_INVALID', `camera_map[${shotId}] 需要 start/duration（镜头内相对帧）`);
      }
      if (cue.start < 0 || cue.duration <= 0) {
        throw new Sprint1Error('BINDING_INVALID', `camera_map[${shotId}] 的 start/duration 非法：${cue.start}/${cue.duration}`);
      }
    }
  }
  return { ok: true, unbound: 0 };
}

export function buildPlanStep({ paths, input, runsDir }) {
  const cli = path.join(paths.directorRepo, 'dist', 'cli.js');
  return {
    name: 'director-plan',
    file: paths.nodeExe,
    args: [cli, 'plan', '--input', input, '--out-dir', runsDir],
    cwd: paths.directorRepo,
    requires: [cli, input],
  };
}

export function buildCompileStep({ paths, plan, binding, out, projectId }) {
  return {
    name: 'dsl-compile',
    file: paths.pythonExe,
    args: ['-m', 'dslcompiler', 'compile-plan', '--plan', plan, '--binding', binding, '--out', out, '--project-id', projectId],
    cwd: paths.compilerDir,
    requires: [plan, binding],
  };
}

export function buildRenderStep({ paths, ir }) {
  return {
    name: 'ir-render',
    file: paths.pwshExe,
    args: ['-NoProfile', '-File', paths.renderScript, '-IrPath', ir],
    cwd: paths.compilerDir,
    requires: [ir],
  };
}

export function runStep(step, { logFile, echo = false } = {}) {
  for (const file of step.requires ?? []) {
    if (!existsSync(file)) throw new Sprint1Error('STEP_INPUT_MISSING', `${step.name} 缺少输入文件：${file}`, { step: step.name, file });
  }
  const result = spawnSync(step.file, step.args, { cwd: step.cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const log = [
    `$ ${step.file} ${step.args.join(' ')}`,
    `# cwd: ${step.cwd}`,
    `# exit: ${result.status}`,
    '--- stdout ---',
    result.stdout ?? '',
    '--- stderr ---',
    result.stderr ?? '',
  ].join('\n');
  if (logFile) writeFileSync(logFile, log);
  if (echo) process.stderr.write(log + '\n');
  if (result.error) throw new Sprint1Error('STEP_SPAWN_FAILED', `${step.name} 启动失败：${result.error.message}`, { step: step.name });
  if (result.status !== 0) {
    throw new Sprint1Error('STEP_FAILED', `${step.name} 退出码 ${result.status}`, { step: step.name, log: logFile ?? null, tail: (result.stdout ?? '').slice(-2000) });
  }
  return { name: step.name, exitCode: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', logFile: logFile ?? null };
}

/** 从导演 CLI 的输出里取本次 runId 与产物路径（导演仓把摘要写在 stdout，错误走 stderr）。 */
export function parseDirectorOutput(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Sprint1Error('DIRECTOR_OUTPUT_INVALID', '导演 CLI 没有输出 JSON');
  let doc;
  try {
    doc = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    throw new Sprint1Error('DIRECTOR_OUTPUT_INVALID', `导演 CLI 输出无法解析：${error.message}`);
  }
  const artifacts = doc.artifacts ?? {};
  if (!artifacts.plan || !artifacts.binding) {
    throw new Sprint1Error(
      'DIRECTOR_OUTPUT_INVALID',
      `导演 CLI 输出缺少 plan/binding（该仓库可能没有 plan 子命令，检查 SPRINT1_DIRECTOR_REPO 是否指向 Sprint-1 分支）`,
      doc,
    );
  }
  return { runId: doc.runId, status: doc.status, artifacts, blockedFindings: doc.blockedFindings ?? [] };
}

/** 渲染摘要 → 可用于验收的归一化证据。 */
export function parseRenderSummary(summaryPath) {
  if (!existsSync(summaryPath)) throw new Sprint1Error('RENDER_SUMMARY_MISSING', `渲染摘要不存在：${summaryPath}`);
  const doc = readJson(summaryPath);
  const runs = (doc.runs ?? []).map((run) => {
    const verify = run.verify && existsSync(run.verify) ? readJson(run.verify) : null;
    return {
      runId: run.run_id,
      framesDir: run.frames_dir,
      rootSha256: run.root_sha256,
      exitCode: run.exit_code,
      durationMs: run.duration_ms,
      verify: verify ? { ok: verify.ok ?? null, frames: verify.frames ?? null, identical: verify.identical ?? null, failures: verify.failures ?? [] } : null,
    };
  });
  return {
    projectId: doc.project_id,
    irSha256: doc.ir_sha256,
    totalFrames: doc.total_frames,
    resolution: doc.resolution,
    fps: doc.fps,
    determinism: doc.determinism_verdict,
    identicalFrames: doc.identical_frames ?? null,
    runs,
  };
}

export function summarizeGit(repo) {
  const result = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  const branch = spawnSync('git', ['-C', repo, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' });
  return { head: result.stdout.trim(), branch: branch.status === 0 ? branch.stdout.trim() : null };
}

/**
 * 全链路执行。
 * options: { input?, plan?, binding?, runDir?, projectId?, runsDir?, paths?, skipRender?, capabilitiesPath? }
 */
export function runSprint1(options) {
  const paths = { ...DEFAULT_PATHS, ...(options.paths ?? {}) };
  const capabilities = loadCapabilities(options.capabilitiesPath ?? DEFAULT_CAPABILITIES);
  const steps = [];
  let runDir = options.runDir ?? null;
  let plan = options.plan ?? null;
  let binding = options.binding ?? null;

  if (!plan || !binding) {
    if (!options.input) throw new Sprint1Error('INPUT_MISSING', '需要 --plan/--binding，或 --input 让导演仓先生成');
    const planStep = buildPlanStep({ paths, input: options.input, runsDir: options.runsDir ?? paths.runsDir });
    const done = runStep(planStep, { logFile: null });
    steps.push({ name: done.name, exitCode: done.exitCode, logFile: done.logFile });
    const parsed = parseDirectorOutput(`${done.stdout}\n${done.stderr}`);
    if (parsed.status === 'blocked') {
      throw new Sprint1Error('DIRECTOR_BLOCKED', `导演阶段 blocked，不进入编译：${parsed.blockedFindings.map((f) => f.code).join(', ')}`, parsed);
    }
    plan = parsed.artifacts.plan;
    binding = parsed.artifacts.binding;
    runDir = runDir ?? path.dirname(plan);
    options = { ...options, director: parsed };
  }
  runDir = runDir ?? path.dirname(plan);
  mkdirSync(runDir, { recursive: true });

  const bindingDoc = readJson(binding);
  assertBindingCompilable(bindingDoc);

  const projectId = options.projectId ?? path.basename(runDir);
  const ir = path.join(runDir, 'ir.json');
  const compile = buildCompileStep({ paths, plan, binding, out: ir, projectId });
  const compileDone = runStep(compile, { logFile: path.join(runDir, 'step-compile.log') });
  steps.push({ name: compileDone.name, exitCode: compileDone.exitCode, logFile: compileDone.logFile });

  let render = null;
  let summary = null;
  if (!options.skipRender) {
    const renderStep = buildRenderStep({ paths, ir });
    const renderDone = runStep(renderStep, { logFile: path.join(runDir, 'step-render.log') });
    steps.push({ name: renderDone.name, exitCode: renderDone.exitCode, logFile: renderDone.logFile });
    const summaryPath = path.join(LAB_ROOT, 'renders', projectId, 'frames', `ir-render-summary-${projectId}.json`);
    summary = parseRenderSummary(summaryPath);
    render = { summaryPath, ...summary };
    if (summary.determinism !== 'identical') {
      throw new Sprint1Error('RENDER_NOT_DETERMINISTIC', `双跑不一致：${summary.determinism}`, summary);
    }
  }

  const evidence = {
    schema: 'sprint1-evidence/1',
    generatedAt: new Date().toISOString(),
    projectId,
    runDir,
    director: options.director ?? null,
    capabilities: { path: capabilities.path, sha256: capabilities.sha256, ...capabilitySummary(capabilities.doc) },
    hashes: {
      plan: sha256File(plan),
      binding: sha256File(binding),
      ir: existsSync(ir) ? sha256File(ir) : null,
    },
    render,
    steps: steps.map((step) => ({ name: step.name, exitCode: step.exitCode, log: step.logFile })),
    repos: {
      pipeline: summarizeGit(REPO_ROOT),
      director: summarizeGit(paths.directorRepo),
      compiler: summarizeGit(paths.compilerDir),
    },
  };
  writeFileSync(path.join(runDir, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  return { status: 'pass', runDir, evidence };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    if (key === 'skip-render' || key === 'print') {
      out[key === 'skip-render' ? 'skipRender' : 'print'] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Sprint1Error('ARGS_INVALID', `参数 ${arg} 缺少值`);
    out[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    i += 1;
  }
  return out;
}

const isMain = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = runSprint1({
      input: args.input ?? null,
      plan: args.plan ?? null,
      binding: args.binding ?? null,
      runDir: args.runDir ?? null,
      projectId: args.projectId ?? null,
      capabilitiesPath: args.capabilities ?? null,
      skipRender: Boolean(args.skipRender),
    });
    if (args.print) process.stdout.write(JSON.stringify(result.evidence, null, 2) + '\n');
    else process.stdout.write(`SPRINT1_OK ${result.evidence.projectId} frames=${result.evidence.render?.totalFrames ?? 'skipped'} determinism=${result.evidence.render?.determinism ?? 'skipped'} evidence=${path.join(result.runDir, 'evidence.json')}\n`);
    process.exit(0);
  } catch (error) {
    const code = error instanceof Sprint1Error ? error.code : 'UNEXPECTED';
    process.stderr.write(`SPRINT1_FAIL ${code}: ${error.message}\n`);
    if (error.detail) process.stderr.write(JSON.stringify(error.detail, null, 2) + '\n');
    process.exit(1);
  }
}
