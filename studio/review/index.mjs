/**
 * 生产评审编排：L1 技术检查 → 字幕/锚点对齐 → 语义/艺术评审 → 报告与证据索引。
 *
 * 设计原则：
 *   - 任一环节不能"静默跳过"：L1 不可用直接失败（fail-closed）；无多模态模型记 blocked，不记通过。
 *   - 报告与证据写到本任务独立目录，复制到任务根目录供工作台读取；不写入代码仓库。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveReviewRuntime, runL1, sha256File } from './l1.mjs';
import { parseSrt, checkSubtitleAndAnchors } from './srt.mjs';
import { buildBundle, runSemanticReview, summarizeHumanReview } from './semantic.mjs';
import { buildProductionReport, writeReviewOutputs } from './report.mjs';

const MIRROR_FILES = ['quality-review.json', 'review-evidence.json', 'quality-review.md',
  'review-l1.json', 'review-l1.sidecar.json', 'review-human.json'];

function fail(message) {
  const error = new Error(message);
  error.status = 422;
  return error;
}

function readJson(path, label) {
  if (!existsSync(path)) throw fail(`${label}不存在：${path}`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw fail(`${label}不是合法 JSON：${error.message}`);
  }
}

function readJsonIfExists(path) {
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

function normalizeExpected(request) {
  const expected = request.expected ?? {};
  const fps = Number(expected.fps);
  const duration = Number(expected.duration);
  const frames = Number(expected.frames);
  if (!Number.isFinite(fps) || fps <= 0) throw fail('expected.fps 无效');
  if (!Number.isFinite(duration) || duration <= 0) throw fail('expected.duration 无效');
  if (!Number.isFinite(frames) || frames <= 0) throw fail('expected.frames 无效');
  const lines = Array.isArray(expected.lines) ? expected.lines.map(String) : [];
  const anchors = Array.isArray(expected.anchors) ? expected.anchors : [];
  return {
    fps,
    duration,
    frames,
    width: expected.width ? Number(expected.width) : null,
    height: expected.height ? Number(expected.height) : null,
    lines,
    anchors: anchors.map((item, index) => ({
      line: Number.isInteger(item.line) ? item.line : index,
      text: String(item.text ?? lines[index] ?? ''),
      expectedStart: item.expectedStart != null ? Number(item.expectedStart) : null,
      expectedEnd: item.expectedEnd != null ? Number(item.expectedEnd) : null,
      eventId: item.eventId ?? null,
      shotId: item.shotId ?? null,
      // line-anchor/1：台词类型与逐条容差透传，srt 校验按类型取容差（action_sync 才是 RULE-SYNC）。
      kind: item.kind ?? null,
      toleranceMs: item.toleranceMs != null ? Number(item.toleranceMs) : null,
      source: item.source ?? expected.anchor_source ?? 'unknown',
    })),
    subtitlePolicy: expected.subtitle_policy ?? null,
    anchorSource: expected.anchor_source ?? (anchors.length ? 'provided' : 'none'),
    shots: Array.isArray(expected.shots) ? expected.shots : [],
  };
}

function subtitlePresence({ subtitlePath, burnIn, probe }) {
  const streamCount = Number(probe?.subtitle_streams ?? 0);
  if (subtitlePath && existsSync(subtitlePath)) {
    return { present: true, source: burnIn ? 'burned_srt' : 'external_srt', burn_in: Boolean(burnIn), stream_count: streamCount, visual_verification: burnIn ? 'not_ocr' : 'timeline_only' };
  }
  if (streamCount > 0) return { present: true, source: 'subtitle_stream', burn_in: false, stream_count: streamCount, visual_verification: 'stream_present' };
  return { present: false, source: 'none', burn_in: Boolean(burnIn), stream_count: streamCount, visual_verification: 'none' };
}

/**
 * @param {object} request
 * @param {string} request.job_id
 * @param {string} request.video 成片绝对路径
 * @param {string} [request.subtitle]
 * @param {boolean} [request.burn_in]
 * @param {string} request.render_manifest
 * @param {object} request.expected
 * @param {string} request.out_dir 本次评审证据目录（绝对路径）
 * @param {string} [request.mirror_dir] 任务根目录，报告副本写这里供工作台读取
 * @param {object|null} [request.model] 评审模型配置（可带 key，不写盘）
 * @param {object|null} [request.human_review]
 */
export async function reviewProduction(request, options = {}) {
  if (!request?.job_id) throw fail('缺少 job_id');
  if (!request?.video || !existsSync(request.video)) throw fail(`成片不存在：${request.video}`);
  if (!request?.out_dir) throw fail('缺少 out_dir');
  const expected = normalizeExpected(request);
  const gaps = [];
  let manifest = null;
  if (request.render_manifest) {
    manifest = readJson(request.render_manifest, '渲染 manifest');
    if (manifest.total_frames != null && Number(manifest.total_frames) !== expected.frames) {
      throw fail(`渲染 manifest 总帧数 ${manifest.total_frames} 与编译帧数 ${expected.frames} 不一致`);
    }
  } else {
    gaps.push('未提供渲染 manifest：帧数只能以 video-service probe 为准');
  }
  const videoHash = sha256File(request.video);
  const outDir = request.out_dir;
  mkdirSync(outDir, { recursive: true });
  const reviewRuntimeRoot = resolveReviewRuntime();

  const l1 = await runL1({
    videoPath: request.video,
    subtitlePath: request.subtitle,
    expect: { width: expected.width, height: expected.height, fps: expected.fps, duration: expected.duration, frames: expected.frames, requireAudio: request.require_audio !== false },
    outDir, workId: request.job_id, projectId: request.project_id ?? 'production',
    // runL1 的 runtimeDir 同时充当 PYTHONPATH 与被读配置的根，必须指向 review-runtime 本体，
    // 不能传制作台运行目录（否则模块与阈值都找不到）。
    runtimeDir: reviewRuntimeRoot,
  });

  const probe = l1.report?.technical?.probe ?? {};
  const presence = subtitlePresence({ subtitlePath: request.subtitle, burnIn: request.burn_in, probe });
  let cues = [];
  let parseProblems = [];
  if (request.subtitle && existsSync(request.subtitle)) {
    const parsed = parseSrt(readFileSync(request.subtitle, 'utf8'));
    cues = parsed.cues;
    parseProblems = parsed.problems;
  }
  if (request.subtitle && existsSync(request.subtitle)) copyFileSync(request.subtitle, join(outDir, 'subtitles.srt'));

  const subtitleCheck = checkSubtitleAndAnchors({
    cues, expected: expected.anchors.length ? expected.anchors : expected.lines.map((text, line) => ({ line, text })),
    fps: expected.fps, duration: expected.duration, subtitlePresence: presence,
    toleranceMs: options.subtitleAnchorToleranceMs ?? 1000,
    coverageMinRatio: options.subtitleCoverageMinRatio ?? 0.5,
    requireSubtitle: request.require_subtitle === true || (expected.subtitlePolicy !== 'off' && expected.lines.length > 0),
    subtitlePolicy: expected.subtitlePolicy ?? null,
    checkOrphans: options.subtitleCheckOrphans === true,
  });
  subtitleCheck.presence = presence;
  subtitleCheck.parse_problems = parseProblems;
  subtitleCheck.anchor_source = expected.anchorSource;

  const humanReview = request.human_review ?? null;
  if (humanReview) writeFileSync(join(outDir, 'review-human.json'), JSON.stringify(humanReview, null, 2));

  const bundle = buildBundle({
    videoPath: request.video, subtitlePath: request.subtitle, sidecar: l1.sidecar,
    shots: expected.shots, lines: expected.lines, outDir: join(outDir, 'semantic'),
  });
  const semantic = await runSemanticReview({
    bundle, model: request.model ?? null, humanReview, outDir: join(outDir, 'semantic'),
  });

  const artifact = {
    path: request.video,
    sha256: videoHash,
    bytes: readFileSync(request.video).length,
    duration_ms: probe.duration_ms ?? Math.round(expected.duration * 1000),
    width: probe.width ?? null, height: probe.height ?? null,
    fps: probe.fps ?? expected.fps, frames: probe.frame_count ?? expected.frames,
    subtitle_streams: probe.subtitle_streams ?? 0,
  };
  const inputs = {
    video: request.video,
    subtitle: request.subtitle ? { path: request.subtitle, sha256: sha256File(request.subtitle), burn_in: Boolean(request.burn_in), cue_count: cues.length } : null,
    render_manifest: request.render_manifest ? { path: request.render_manifest, sha256: sha256File(request.render_manifest), total_frames: manifest?.total_frames ?? null } : null,
    gaps,
    anchors: { path: request.anchors_path ?? null, source: expected.anchorSource, count: expected.anchors.length },
    expected: { fps: expected.fps, duration: expected.duration, frames: expected.frames, width: expected.width, height: expected.height, lines: expected.lines },
    model: request.model ? { url: request.model.url, model: request.model.model, capabilities: request.model.capabilities ?? null } : null,
    human_review: humanReview ? summarizeHumanReview(humanReview) : null,
  };

  const report = buildProductionReport({
    jobId: request.job_id, projectId: request.project_id ?? 'production',
    artifact, inputs, l1, subtitle: subtitleCheck, semantic,
  });

  // L1 原始报告复制进本目录，便于工作台按稳定文件名读取
  copyFileSync(l1.report_path, join(outDir, 'review-l1.json'));
  if (l1.sidecar_path && existsSync(l1.sidecar_path)) copyFileSync(l1.sidecar_path, join(outDir, 'review-l1.sidecar.json'));

  const entries = [
    { role: 'artifact_video', layer: 0, path: request.video, sha256: videoHash, description: '被评成片' },
    ...(request.render_manifest && existsSync(request.render_manifest) ? [{ role: 'render_manifest', layer: 1, path: request.render_manifest, sha256: inputs.render_manifest.sha256, description: '渲染清单（帧数/帧哈希根）' }] : []),
    { role: 'l1_report', layer: 1, path: l1.report_path, description: 'review-report/1.0.0 原始报告' },
    { role: 'l1_sidecar', layer: 1, path: l1.sidecar_path, description: 'L1 关联信息与证据路径' },
    ...(existsSync(join(outDir, 'subtitles.srt')) ? [{ role: 'subtitle_srt', layer: 1, path: join(outDir, 'subtitles.srt'), description: '烧录/外挂所用字幕' }] : []),
    { role: 'semantic_bundle', layer: 2, path: join(outDir, 'semantic', 'bundle.json'), description: '实际模态清单' },
  ];
  if (existsSync(join(outDir, 'semantic', 'semantic-result.json'))) entries.push({ role: 'semantic_result', layer: 2, path: join(outDir, 'semantic', 'semantic-result.json'), description: '语义评审状态（含受阻原因）' });
  if (existsSync(join(outDir, 'semantic', 'semantic-raw.json'))) entries.push({ role: 'semantic_model_raw', layer: 2, path: join(outDir, 'semantic', 'semantic-raw.json'), description: '多模态模型原始响应' });
  if (existsSync(join(outDir, 'review-human.json'))) entries.push({ role: 'human_review', layer: 4, path: join(outDir, 'review-human.json'), description: '人工审片意见快照' });
  for (const item of l1.sidecar?.evidence ?? []) {
    if (item.windows_path && existsSync(item.windows_path)) {
      entries.push({ role: item.role, layer: 1, path: item.windows_path, description: 'video-service 分析证据' });
    }
  }
  if (request.anchors_path && existsSync(request.anchors_path)) entries.push({ role: 'anchor_expectation', layer: 1, path: request.anchors_path, description: '预期台词/时间锚点' });
  if (request.expected?.shots_path && existsSync(request.expected.shots_path)) entries.push({ role: 'shot_timeline', layer: 1, path: request.expected.shots_path, description: '镜头时间线' });
  if (existsSync(join(outDir, 'review-request.json'))) entries.push({ role: 'review_request', layer: 1, path: join(outDir, 'review-request.json'), description: '本次评审输入快照（已脱敏）' });

  const { reportPath, indexPath, index } = writeReviewOutputs(report, { outDir, evidenceEntries: entries, baseDir: outDir });
  const mirrorDir = request.mirror_dir;
  if (mirrorDir) {
    mkdirSync(mirrorDir, { recursive: true });
    for (const name of MIRROR_FILES) {
      const source = join(outDir, name);
      if (existsSync(source)) copyFileSync(source, join(mirrorDir, name));
    }
    copyFileSync(reportPath, join(mirrorDir, 'quality-review.json'));
    copyFileSync(indexPath, join(mirrorDir, 'review-evidence.json'));
    copyFileSync(join(outDir, 'review-l1.json'), join(mirrorDir, 'review-l1.json'));
    if (existsSync(join(outDir, 'review-l1.sidecar.json'))) copyFileSync(join(outDir, 'review-l1.sidecar.json'), join(mirrorDir, 'review-l1.sidecar.json'));
    if (existsSync(join(outDir, 'review-human.json'))) copyFileSync(join(outDir, 'review-human.json'), join(mirrorDir, 'review-human.json'));
  }
  return { report, reportPath, indexPath, evidenceIndex: index, l1, subtitle: subtitleCheck, semantic, bundle, paths: { outDir, reportPath, indexPath } };
}

/** 从 studio job 记录构建评审请求（pipeline 接线使用；不读密钥，model 由调用方解密后传入）。 */
export function buildReviewRequest(job, { runtimeDir, anchorsPath = null, mirrorDir = null, outDir, model = null, projectId = null }) {
  const compose = job?.stages?.compose;
  const plan = job?.stages?.compile?.result;
  const voice = job?.stages?.voice?.result;
  if (!compose?.result?.output) throw fail('任务尚未合成成片，不能进入终审评审');
  if (!plan?.frames || !plan?.fps) throw fail('任务缺少编译结果（帧数/帧率）');
  const jobDir = join(runtimeDir, 'jobs', job.id);
  const video = join(runtimeDir, 'video', compose.result.output);
  const subtitle = voice?.subtitle ? join(runtimeDir, 'video', voice.subtitle) : null;
  const manifestPath = join(jobDir, 'render-manifest.json');
  const duration = plan.frames / plan.fps;
  const portrait = job.input?.outputLayout === 'portrait';
  const lines = Array.isArray(job.input?.lines)
    ? job.input.lines.map(item => typeof item === 'string' ? item : String(item?.text ?? ''))
    : [];
  const shots = readTimeline(jobDir, job)
    .map(shot => ({ id: shot.id, start: shot.start, end: shot.end, intent: shot.intent }));

  let anchors = [];
  let anchorSource = 'none';
  let anchorsPathUsed = null;
  const anchorFile = anchorsPath ?? join(jobDir, 'subtitle-anchors.json');
  const audioPlan = readJsonIfExists(join(jobDir, 'audio-plan.json'));
  if (anchorFile && existsSync(anchorFile)) {
    const parsed = JSON.parse(readFileSync(anchorFile, 'utf8'));
    anchors = (parsed.anchors ?? parsed.lines ?? []).map((item, line) => ({
      line: Number.isInteger(item.line) ? item.line : line, text: String(item.text ?? lines[line] ?? ''),
      expectedStart: item.expectedStart ?? item.expected_start ?? null, expectedEnd: item.expectedEnd ?? item.expected_end ?? null,
      eventId: item.eventId ?? item.event_id ?? null, shotId: item.shotId ?? item.shot_id ?? null, source: item.source ?? parsed.source ?? 'file',
    }));
    anchorSource = parsed.source ?? 'file';
    anchorsPathUsed = anchorFile;
  } else if (audioPlan?.mapping?.length && audioPlan?.anchors?.length) {
    // 与音效组约定：audio-plan.json 的 mapping(line→event anchor) + anchors(事件帧/秒) 即预期台词锚点
    const byId = new Map(audioPlan.anchors.map(anchor => [anchor.id, anchor]));
    const cues = audioPlan.cues ?? [];
    anchors = audioPlan.mapping.map((item, line) => {
      const anchor = byId.get(item.anchor);
      const cue = cues.find(entry => entry.line === line);
      return {
        line: Number.isInteger(item.line) ? item.line : line,
        text: String(item.text ?? lines[line] ?? ''),
        expectedStart: anchor?.time ?? null,
        expectedEnd: cue?.end ?? null,
        eventId: anchor?.id ?? null,
        shotId: anchor?.shot ?? null,
        kind: cue?.kind ?? item.kind ?? null,
        source: 'audio_plan_mapping',
      };
    });
    anchorSource = 'audio_plan_mapping';
    anchorsPathUsed = join(jobDir, 'audio-plan.json');
  } else if (Array.isArray(job.input?.starts) && lines.length && job.input.starts.filter(value => Number.isFinite(value)).length === lines.length) {
    anchors = lines.map((text, line) => ({ line, text, expectedStart: job.input.starts[line], expectedEnd: null, eventId: null, shotId: null, source: 'workbench_starts' }));
    anchorSource = 'workbench_starts';
  } else if (Array.isArray(job.input?.subtitleAnchors)) {
    anchors = job.input.subtitleAnchors.map((item, line) => ({ line, text: String(item.text ?? lines[line] ?? ''), expectedStart: item.expectedStart ?? null, expectedEnd: item.expectedEnd ?? null, eventId: item.eventId ?? null, shotId: item.shotId ?? null, source: 'job_input' }));
    anchorSource = 'job_input';
  }

  return {
    job_id: job.id,
    project_id: projectId ?? job.input?.projectId ?? 'production',
    video,
    subtitle,
    burn_in: Boolean(voice?.subtitle),
    render_manifest: manifestPath,
    out_dir: outDir,
    mirror_dir: mirrorDir ?? jobDir,
    anchors_path: anchorsPathUsed,
    model,
    human_review: humanNotes(job),
    expected: {
      fps: plan.fps, duration, frames: plan.frames,
      width: portrait ? 810 : plan.canvas?.width ?? null,
      height: portrait ? 1440 : plan.canvas?.height ?? null,
      lines,
      anchors,
      anchor_source: anchorSource,
      shots,
      shots_path: existsSync(join(jobDir, 'dsl.json')) ? join(jobDir, 'dsl.json') : null,
    },
  };
}

function readTimeline(jobDir, job) {
  for (const candidate of [join(jobDir, 'dsl.json'), null]) {
    if (!candidate || !existsSync(candidate)) continue;
    try {
      const dsl = JSON.parse(readFileSync(candidate, 'utf8'));
      const fps = dsl.project?.fps ?? job.stages?.compile?.result?.fps ?? 30;
      return (dsl.timeline ?? []).map(item => ({ id: item.id, start: item.start / fps, end: item.end / fps, intent: item.intent ?? '' }));
    } catch { /* 回退到内嵌 DSL */ }
  }
  // plan 模式：timeLine.json 是导演的镜头边界，按绝对帧给出。
  const planned = join(jobDir, 'timeline.json');
  if (existsSync(planned)) {
    try {
      const timeline = JSON.parse(readFileSync(planned, 'utf8'));
      const fps = timeline.fps ?? job.stages?.compile?.result?.fps ?? 30;
      return (timeline.shots ?? []).map(shot => ({
        id: shot.shotId, start: shot.startFrame / fps,
        end: (shot.startFrame + shot.durationFrames) / fps, intent: '',
      }));
    } catch { /* 继续回退 */ }
  }
  const dsl = job.input?.dsl;
  if (dsl?.timeline) {
    const fps = dsl.project?.fps ?? 30;
    return dsl.timeline.map(item => ({ id: item.id, start: item.start / fps, end: item.end / fps, intent: item.intent ?? '' }));
  }
  return [];
}

function humanNotes(job) {
  const notes = (job?.notes ?? []).map(note => ({ text: note.text, at: note.at, created: note.created }));
  if (!notes.length) return null;
  return { reviewer: 'workbench', reviewed_at: notes.at(-1)?.created ?? null, notes };
}

export { fail };
