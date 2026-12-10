import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildCompileStep,
  buildPlanStep,
  buildRenderStep,
  DEFAULT_PATHS,
  parseDirectorOutput,
  parseRenderSummary,
  runSprint1,
  Sprint1Error,
} from '../runner/sprint1Runner.mjs';

test('三步命令行按真实接口拼装：compile-plan / Invoke-IRRender / director plan', () => {
  const compile = buildCompileStep({
    paths: DEFAULT_PATHS,
    plan: 'E:/runs/x/plan.json',
    binding: 'E:/runs/x/binding.json',
    out: 'E:/runs/x/ir.json',
    projectId: 'last-letter',
  });
  assert.equal(compile.file, DEFAULT_PATHS.pythonExe);
  assert.deepEqual(compile.args.slice(0, 3), ['-m', 'dslcompiler', 'compile-plan']);
  assert.equal(compile.cwd, DEFAULT_PATHS.compilerDir, '模块导入依赖 cwd 在 dsl-compiler 根');

  const render = buildRenderStep({ paths: DEFAULT_PATHS, ir: 'E:/runs/x/ir.json' });
  assert.deepEqual(render.args, ['-NoProfile', '-File', DEFAULT_PATHS.renderScript, '-IrPath', 'E:/runs/x/ir.json']);

  const plan = buildPlanStep({ paths: DEFAULT_PATHS, input: 'E:/in.json', runsDir: DEFAULT_PATHS.runsDir });
  assert.ok(plan.args[0].endsWith(path.join('dist', 'cli.js')));
});

test('导演 CLI 输出被解析成 runId + plan/binding 路径；blocked 不进入编译', () => {
  const ok = parseDirectorOutput(JSON.stringify({ runId: 'r1', status: 'warning', artifacts: { plan: 'p.json', binding: 'b.json' }, blockedFindings: [] }));
  assert.equal(ok.runId, 'r1');
  assert.equal(ok.artifacts.plan, 'p.json');

  const blocked = parseDirectorOutput(JSON.stringify({ runId: 'r2', status: 'blocked', artifacts: { plan: 'p.json', binding: 'b.json' }, blockedFindings: [{ code: 'PROP_SUBSTITUTED' }] }));
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.blockedFindings[0].code, 'PROP_SUBSTITUTED');

  assert.throws(() => parseDirectorOutput('no json here'), (error) => error.code === 'DIRECTOR_OUTPUT_INVALID');
});

test('渲染摘要归一化为验收证据，缺摘要不假装成功', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sprint1-evidence-'));
  const verify = path.join(dir, 'verify.json');
  writeFileSync(verify, JSON.stringify({ ok: true, frames: 360, identical: 360 }));
  const summary = path.join(dir, 'summary.json');
  writeFileSync(summary, JSON.stringify({
    project_id: 'last-letter',
    ir_sha256: 'a'.repeat(64),
    total_frames: 360,
    resolution: [320, 180],
    fps: 30,
    determinism_verdict: 'identical',
    identical_frames: 360,
    runs: [{ run_id: 'run-a', frames_dir: dir, root_sha256: 'b'.repeat(64), verify, exit_code: 0, duration_ms: 2900 }],
  }));
  const evidence = parseRenderSummary(summary);
  assert.equal(evidence.totalFrames, 360);
  assert.equal(evidence.determinism, 'identical');
  assert.equal(evidence.runs[0].verify.frames, 360);

  assert.throws(() => parseRenderSummary(path.join(dir, 'missing.json')), (error) => error.code === 'RENDER_SUMMARY_MISSING');
});

test('给不出 plan/binding 也没有 input 时立即失败，不做任何渲染', () => {
  assert.throws(() => runSprint1({}), (error) => error instanceof Sprint1Error && error.code === 'INPUT_MISSING');
});

test('真实链路（可选）：对已有 run 目录只做编译，evidence 记录两仓 HEAD', { skip: process.env.SPRINT1_INTEGRATION !== '1' }, () => {
  const runDir = process.env.SPRINT1_RUN_DIR;
  assert.ok(runDir, 'SPRINT1_RUN_DIR 必须指向一个已完成导演阶段的 run 目录');
  const result = runSprint1({ plan: path.join(runDir, 'plan.json'), binding: path.join(runDir, 'binding.json'), runDir, projectId: 'sprint1-integration', skipRender: true });
  assert.equal(result.evidence.hashes.plan.length, 64);
  assert.equal(result.evidence.hashes.ir.length, 64);
  assert.equal(result.evidence.capabilities.status, 'draft');
});
