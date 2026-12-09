/**
 * L1 生产适配器：调用 E:\AnimationLab\review-runtime 的既有 CLI，不重写任何 FFmpeg/QC 检测。
 *
 * 生效口径：
 *   - 检测阈值与质量阈值复用 review.config.json 的 final-cut-29s profile（像素动画允许短定格）；
 *   - 仅把静音/字幕/音画同步的严重度恢复为 profile_defaults 的基线值（RULE-SILENCE=critical，
 *     非设计静音 ≥1.5s；RULE-SYNC=critical，漂移 >100ms；RULE-SUB 缺失=blocker）；
 *   - 分辨率/时长/帧数期望由本任务的编译结果与输出画幅推导，不另设阈值表。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

export const REVIEW_RUNTIME_VERSION = '1.0.0';

export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function resolveReviewRuntime(env = process.env) {
  const configured = env.REVIEW_RUNTIME_DIR;
  const fallback = 'E:\\AnimationLab\\review-runtime';
  const root = resolve(configured || fallback);
  if (!existsSync(join(root, 'review_runtime', 'l1.py'))) {
    throw new Error(`找不到 review-runtime：${root}（可用 REVIEW_RUNTIME_DIR 指定）`);
  }
  return root;
}

/** 读取 review-runtime 的现有配置并生成生产 profile。 */
export function buildProductionConfig(runtimeDir, expect) {
  const basePath = join(runtimeDir, 'config', 'review.config.json');
  const base = JSON.parse(readFileSync(basePath, 'utf8'));
  const source = base.profiles['final-cut-29s'];
  if (!source) throw new Error('review.config.json 缺少 final-cut-29s profile，拒绝自造阈值');
  const defaults = base.profile_defaults ?? {};
  const policy = {
    ...(defaults.policy ?? {}),
    ...(source.policy ?? {}),
    // 恢复基线硬失败口径（03_评审标准与锚点_v1.0.md §1）
    silence_severity: (defaults.policy ?? {}).silence_severity ?? 'critical',
    silence_hard_seconds: (defaults.policy ?? {}).silence_hard_seconds ?? 1.5,
    silence_ratio_max: (defaults.policy ?? {}).silence_ratio_max ?? 0.6,
    silence_ratio_severity: (defaults.policy ?? {}).silence_ratio_severity ?? 'major',
    sync_severity: (defaults.policy ?? {}).sync_severity ?? 'critical',
    missing_subtitle: (defaults.policy ?? {}).missing_subtitle ?? 'blocker',
  };
  const production = {
    ...source,
    description: '生产链成片终审门（final-cut-29s 阈值 + 基线静音/同步/字幕严重度）',
    name: 'production-final',
    artifact_type: 'final_cut',
    gate: 'gate_b_final',
    expect,
    policy,
  };
  const config = {
    video_service: base.video_service,
    mounts: base.mounts,
    staging: base.staging,
    output_dir: base.output_dir,
    report_schema: base.report_schema,
    profile_defaults: defaults,
    profiles: { 'production-final': production },
  };
  return config;
}

function runProcess(command, args, { cwd, env, timeoutMs }) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`review-runtime 超时（${timeoutMs}ms）`));
    }, timeoutMs);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr });
    });
  });
}

/**
 * @param {object} args
 * @param {string} args.videoPath 成片绝对路径
 * @param {string} [args.subtitlePath] 外挂/烧录所用 SRT
 * @param {{width?:number,height?:number,fps?:number,duration?:number,frames?:number,requireAudio?:boolean}} args.expect
 * @param {string} args.outDir 本次证据目录
 */
export async function runL1({
  videoPath, subtitlePath, expect = {}, outDir, workId = 'local', projectId = 'production',
  runtimeDir, python = process.env.REVIEW_PYTHON || 'python', timeoutMs = 1200000, env = process.env,
}) {
  if (!videoPath || !existsSync(videoPath)) throw new Error(`成片不存在：${videoPath}`);
  const runtime = runtimeDir || resolveReviewRuntime(env);
  if (!outDir || !isAbsolute(outDir)) throw new Error('outDir 必须是绝对路径');
  const l1Dir = join(outDir, 'l1');
  mkdirSync(l1Dir, { recursive: true });

  const normalized = {
    ...(expect.width ? { width: Number(expect.width) } : {}),
    ...(expect.height ? { height: Number(expect.height) } : {}),
    ...(expect.fps ? { fps: Number(expect.fps) } : {}),
    ...(expect.duration != null ? { duration_seconds: Number(expect.duration), frame_count: Number(expect.frames ?? Math.round(expect.duration * expect.fps)) } : {}),
    require_audio: expect.requireAudio !== false,
  };
  const config = buildProductionConfig(runtime, normalized);
  const configPath = join(l1Dir, 'review.config.generated.json');
  writeFileSync(configPath, JSON.stringify(config, null, 2));

  const args = ['-m', 'review_runtime', '--config', configPath, 'review'];
  args.push('--input', videoPath);
  args.push('--profile', 'production-final');
  args.push('--work-id', String(workId));
  args.push('--project-id', String(projectId));
  args.push('--out-dir', l1Dir);
  args.push('--with-evidence');
  if (normalized.width) args.push('--expect-width', String(normalized.width));
  if (normalized.height) args.push('--expect-height', String(normalized.height));
  if (normalized.fps) args.push('--expect-fps', String(normalized.fps));
  if (normalized.duration_seconds != null) args.push('--expect-duration', String(normalized.duration_seconds));
  if (normalized.frame_count != null) args.push('--expect-frames', String(normalized.frame_count));
  if (normalized.require_audio) args.push('--require-audio');
  if (subtitlePath && existsSync(subtitlePath)) args.push('--subtitle', subtitlePath);
  args.push('--quiet');

  const childEnv = { ...env, PYTHONPATH: runtime, PYTHONIOENCODING: 'utf-8' };
  const result = await runProcess(python, args, { cwd: runtime, env: childEnv, timeoutMs });
  writeFileSync(join(l1Dir, 'cli.stdout.log'), result.stdout, 'utf8');
  writeFileSync(join(l1Dir, 'cli.stderr.log'), result.stderr, 'utf8');
  if (result.code === 3) throw new Error(`review-runtime 运行错误（退出码 3）：${(result.stderr || result.stdout).slice(0, 1600)}`);
  if (![0, 1, 2].includes(result.code)) throw new Error(`review-runtime 异常退出码 ${result.code}：${(result.stderr || result.stdout).slice(0, 1600)}`);

  const reportPath = join(l1Dir, 'review.json');
  const sidecarPath = join(l1Dir, 'review.sidecar.json');
  if (!existsSync(reportPath)) throw new Error('review-runtime 未生成 review.json');
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const sidecar = existsSync(sidecarPath) ? JSON.parse(readFileSync(sidecarPath, 'utf8')) : null;
  if (report?.schema_version !== '1.0.0' || !report?.verdict) throw new Error('review.json 不是 review-report/1.0.0');
  if (report.artifact_id !== `sha256:${sha256File(videoPath)}`) throw new Error('L1 报告的被评对象哈希与当前成片不一致');

  return {
    runtime: { dir: runtime, version: REVIEW_RUNTIME_VERSION, python, args, config_path: configPath, exit_code: result.code },
    report, sidecar, report_path: reportPath, sidecar_path: sidecarPath, out_dir: l1Dir,
  };
}
