/**
 * 语义/艺术评审（L2/L3 接入位）。
 *
 * 关键约束：
 *   - 评审输入必须是实际产物：成片里的关键帧、音轨、烧录所用字幕、镜头时间锚点；
 *   - 没有可用多模态模型时只能记 blocked，不允许把 skipped 或"仅文本复核"算作多模态通过；
 *   - 九维评分给的是建议初值（3.5/5 通过线未标定），实际生效规则随报告输出；
 *   - 人工评审证据单独记账（layer 4），自由文本意见不能代替九维评分。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DIMENSIONS = [
  ['visual_narrative', '视觉叙事'], ['plot_logic', '剧情逻辑'], ['character_performance', '角色表演'],
  ['action_plausibility', '动作合理性'], ['cinematography', '镜头语言'], ['visual_continuity', '画面连贯性'],
  ['rhythm_emotion', '节奏与情绪'], ['dubbing_sync', '配音与画面配合'], ['ai_originality', 'AI 味与原创性'],
];

export const WEIGHTS = {
  visual_narrative: 0.12, plot_logic: 0.15, character_performance: 0.12, action_plausibility: 0.10,
  cinematography: 0.10, visual_continuity: 0.12, rhythm_emotion: 0.12, dubbing_sync: 0.10, ai_originality: 0.07,
};

const CATEGORY = {
  visual_narrative: 'narrative', plot_logic: 'logic', character_performance: 'performance',
  action_plausibility: 'action', cinematography: 'cinematography', visual_continuity: 'continuity',
  rhythm_emotion: 'rhythm_emotion', dubbing_sync: 'dubbing', ai_originality: 'originality',
};

export const ANCHORS = {
  visual_narrative: ['5 每个镜头推进叙事、关键信息靠画面', '4 大部分镜头有叙事功能', '3 有说明性空镜或信息重复', '2 多处画面与叙事脱节', '1 叙事主要靠旁白/字幕'],
  plot_logic: ['5 因果完整、伏笔回收', '4 逻辑通顺、个别动机略弱', '3 1 处因果断裂', '2 多处漏洞', '1 因果不成立'],
  character_performance: ['5 贴合设定、情绪有层次', '4 基本贴合', '3 及格但同质化', '2 机械感明显', '1 角色失真'],
  action_plausibility: ['5 符合物理与能力', '4 基本合理', '3 可见不合理但可理解', '2 多处穿帮', '1 违背常识'],
  cinematography: ['5 构图有意图、景别服务叙事', '4 成熟、个别机位平淡', '3 合格但缺设计感', '2 机位/景别混乱', '1 镜头语言失控'],
  visual_continuity: ['5 跨镜头完全一致', '4 个别细节差异', '3 可察觉不一致', '2 多处穿帮', '1 连贯性崩溃'],
  rhythm_emotion: ['5 张弛有度、高潮有力', '4 整体合理', '3 平淡/拖沓/仓促', '2 节奏失衡', '1 节奏失控'],
  dubbing_sync: ['5 口型/语气/语义都匹配', '4 基本同步', '3 可察觉不同步', '2 多处不匹配', '1 严重脱节'],
  ai_originality: ['5 无 AI 痕迹、风格统一', '4 轻微痕迹', '3 可察觉 AI 痕迹', '2 明显模板化', '1 严重 AI 味'],
};

export const EFFECTIVE_RULES = {
  source: '02_模块交付/评审系统/03_评审标准与锚点_v1.0.md（v1.0）、02_评审报告_schema_v1.0.json',
  layer1: 'video-service QC + review-runtime L1（未改动检测实现）',
  dimensions: DIMENSIONS.map(([key, name]) => ({ key, name, weight: WEIGHTS[key], anchors: ANCHORS[key] })),
  hard_fail_rules: ['RULE-FORMAT', 'RULE-RES', 'RULE-BLACK', 'RULE-FREEZE', 'RULE-SILENCE', 'RULE-SYNC',
    'RULE-SUB', 'RULE-DUR', 'RULE-SHOT', 'RULE-CORRUPT', 'RULE-NAR-MISS'],
  rule_severity: { 'RULE-SILENCE': 'critical（≥1.5s 非设计静音）', 'RULE-SYNC': 'critical（漂移 >100ms；台词-事件锚点 >1000ms）',
    'RULE-SUB': 'blocker（无字幕）/ critical（预期台词缺失、事件错位）/ major（覆盖率不足）', 'RULE-NAR-MISS': 'critical（需 L3+人工）' },
  thresholds: { silence_seconds: 1.5, sync_drift_ms: 100, subtitle_anchor_tolerance_ms: 1000, subtitle_coverage_min_ratio: 0.5 },
  threshold_status: '上列为生产生效初值；silence/sync 来自 03 标准，字幕锚点容差与覆盖率下限为本轮新增初值，待 06_测试与校准 标定',
  aesthetic_pass_weighted: 3.5, aesthetic_pass_note: '3.5/5 是建议初值，未标定；只影响建议分级，不参与硬失败判定',
  weights: WEIGHTS,
  score_policy: '同一维度取最差镜头锚点为主导分；模型 temperature=0；未评分不得记 3.5',
  final_gate: '技术通过不等于交付通过：成片初始状态恒为 pending_human_final，人工终审后才能 human_approved',
};

function hash(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function listEvidence(sidecar, role) {
  return (sidecar?.evidence ?? []).filter(item => item?.role === role && item?.windows_path && existsSync(item.windows_path))
    .map(item => ({ role, path: item.windows_path, sha256: hash(item.windows_path), bytes: readFileSync(item.windows_path).length }));
}

/** 采集实际可评审的模态，并落盘 bundle 清单（不含模型判断）。 */
export function buildBundle({ videoPath, subtitlePath, sidecar, shots = [], lines = [], outDir }) {
  const bundles = [];
  const frames = [...listEvidence(sidecar, 'keyframe'), ...listEvidence(sidecar, 'contact_sheet_evidence'),
    ...listEvidence(sidecar, 'contact_sheet_full')];
  const audio = listEvidence(sidecar, 'audio_track');
  const subtitle = subtitlePath && existsSync(subtitlePath)
    ? [{ role: 'subtitle', path: subtitlePath, sha256: hash(subtitlePath), bytes: readFileSync(subtitlePath).length }] : [];
  if (videoPath && existsSync(videoPath)) bundles.push({ role: 'video', path: videoPath, sha256: hash(videoPath), bytes: readFileSync(videoPath).length });
  bundles.push(...audio, ...subtitle, ...frames.slice(0, 12));
  const modalities = [];
  if (bundles.some(item => item.role === 'video')) modalities.push('video_file');
  if (audio.length) modalities.push('audio_track');
  if (subtitle.length) modalities.push('subtitle_text');
  if (frames.length) modalities.push('frames');
  const manifest = {
    schema: 'review-semantic-bundle/1.0',
    created_at: new Date().toISOString(),
    modalities,
    items: bundles,
    frame_count: Math.min(frames.length, 12),
    shots,
    lines,
    note: 'frames/audio/subtitle 均为本任务实际产物或其派生证据；未做 OCR，不含模型推断',
  };
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'bundle.json'), JSON.stringify(manifest, null, 2));
  }
  return manifest;
}

function normalizeBaseUrl(url) {
  return String(url ?? '').trim().replace(/\/+$/, '').replace('host.docker.internal', '127.0.0.1');
}

/** 探测生产可用的评审模型：可达性 + 是否具备图像输入能力。 */
export async function probeModel(config, { timeoutMs = 6000 } = {}) {
  const base = normalizeBaseUrl(config?.url);
  if (!base || !config?.model) {
    return { configured: false, reachable: false, multimodal: false, reason: 'MODEL_NOT_CONFIGURED', detail: '未配置评审模型 Base URL/模型名' };
  }
  try {
    const response = await fetch(`${base}/models`, {
      headers: config.key ? { authorization: `Bearer ${config.key}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { configured: true, reachable: false, multimodal: false, reason: 'MODEL_HTTP_ERROR', detail: `GET /models HTTP ${response.status}`, base_url: base };
    const payload = await response.json();
    const entry = (payload?.data ?? []).find(item => item?.id === config.model);
    const found = Boolean(entry);
    const declared = config.capabilities ?? {};
    const probeItems = Array.isArray(config?.probe?.items) ? config.probe.items : [];
    const probedImage = probeItems.some(item => (item?.id === 'imageInput' || item?.id === 'image') && item?.status === 'supported')
      || config?.probe?.capabilities?.imageInput === true
      || config?.probe?.capabilities?.imageInput === 'supported';
    const modelModalities = entry?.architecture?.input_modalities ?? entry?.capabilities ?? null;
    const detectedImage = (Array.isArray(modelModalities)
      && modelModalities.some(item => /image|vision/i.test(String(item))))
      || (modelModalities && typeof modelModalities === 'object' && !Array.isArray(modelModalities)
        && (modelModalities.image === true || modelModalities.imageInput === true
          || modelModalities.imageInput === 'supported' || modelModalities.vision === true));
    const declaredImage = declared.image === true || declared.image === 'supported'
      || declared.imageInput === true || declared.imageInput === 'supported'
      || declared.multimodal === true || declared.multimodal === 'supported';
    const multimodal = Boolean(declaredImage || probedImage || detectedImage);
    return {
      configured: true, reachable: true, multimodal, reason: multimodal ? null : 'MODEL_TEXT_ONLY',
      detail: multimodal ? '模型声明或运行时清单支持图像输入' : '模型能力记录为纯文本（image/multimodal=false）',
      base_url: base, model_listed: found, detected_modalities: modelModalities,
    };
  } catch (error) {
    return { configured: true, reachable: false, multimodal: false, reason: 'MODEL_UNREACHABLE', detail: String(error?.message ?? error).slice(0, 400), base_url: base };
  }
}

function parseModelJson(text) {
  return JSON.parse(String(text).trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
}

function validateScores(scores) {
  const errors = [];
  const normalized = {};
  for (const [name] of DIMENSIONS) {
    const entry = scores?.[name];
    const score = typeof entry === 'number' ? entry : entry?.score;
    if (!Number.isFinite(score)) { errors.push(`${name} 缺评分`); continue; }
    if (score < 1 || score > 5) errors.push(`${name} 超出 1-5`);
    if (Math.abs(score * 2 - Math.round(score * 2)) > 1e-9) errors.push(`${name} 非 0.5 步进`);
    normalized[name] = {
      score, comment: String(entry?.comment ?? entry?.reason ?? '').slice(0, 600),
      anchor: String(entry?.anchor ?? '').slice(0, 300),
    };
  }
  return { errors, scores: normalized };
}

function weightedScore(scores) {
  let total = 0;
  for (const [name, weight] of Object.entries(WEIGHTS)) total += (scores[name]?.score ?? 0) * weight;
  return Math.round(total * 100) / 100;
}

function modalityDescriptor(bundle, probe) {
  return {
    actual: bundle.modalities,
    frames: bundle.frame_count,
    audio: bundle.modalities.includes('audio_track'),
    subtitle: bundle.modalities.includes('subtitle_text'),
    video: bundle.modalities.includes('video_file'),
    model: probe ? { reachable: probe.reachable, multimodal: probe.multimodal, model: probe.model ?? null } : null,
  };
}

/** 纯文本辅助复核：只用字幕与镜头清单，不接触任何画面。永远不计入多模态通过。 */
async function runTextOnly({ bundle, model }) {
  try {
    const subtitleItem = bundle.items.find(item => item.role === 'subtitle');
    const dialogue = subtitleItem && existsSync(subtitleItem.path)
      ? readFileSync(subtitleItem.path, 'utf8').slice(0, 4000) : '';
    const shots = (bundle.shots ?? []).map(shot => `${shot.id} ${Number(shot.start).toFixed(2)}-${Number(shot.end).toFixed(2)}s ${shot.intent ?? ''}`).join('\n');
    const response = await fetch(`${normalizeBaseUrl(model.url)}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(model.key ? { authorization: `Bearer ${model.key}` } : {}) },
      signal: AbortSignal.timeout(120000),
      body: JSON.stringify({
        model: model.model, temperature: 0,
        messages: [
          { role: 'system', content: '你只拿到字幕文本与镜头时间清单，没有任何画面。只能检查文字层面的语义/时间一致性；不得评价画面、表演、构图。严格输出 JSON：{"issues":[{"shot_id","time_start_ms","time_end_ms","severity","dimension":"dubbing_sync|visual_narrative","description","suggestion"}],"notes":"..."}。' },
          { role: 'user', content: JSON.stringify({ shots, dialogue }) },
        ],
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = payload.choices?.[0]?.message?.content;
    const parsed = parseModelJson(text);
    const issues = (parsed.issues ?? []).slice(0, 12).map(item => ({
      severity: ['blocker', 'critical', 'major', 'minor', 'info'].includes(item.severity) ? item.severity : 'major',
      category: 'dubbing', layer: 2,
      description: String(item.description ?? '').slice(0, 800),
      evidence: { modality: 'text_only', dimension: item.dimension ?? null, model: payload.model ?? model.model },
      basis: 'TEXT-ONLY-AUX', suggestion: String(item.suggestion ?? '').slice(0, 800),
      needs_human: true, confidence: 0.4,
      location: { shot_id: item.shot_id ?? null, time_start_ms: item.time_start_ms ?? null, time_end_ms: item.time_end_ms ?? null },
    }));
    return { status: 'text_only', notes: String(parsed.notes ?? '').slice(0, 800), issues, model: payload.model ?? model.model };
  } catch (error) {
    return { status: 'failed', notes: '', issues: [], error: String(error?.message ?? error).slice(0, 400) };
  }
}

/**
 * @param {object} args
 * @param {object} args.bundle buildBundle 的返回
 * @param {object|null} args.model pipeline 中 reviewer 节点的模型配置
 * @param {object|null} args.humanReview 人工审片证据（notes 或九维评分）
 * @param {string} args.outDir
 */
export async function runSemanticReview({ bundle, model, humanReview = null, outDir }) {
  const probe = await probeModel(model);
  const baseResult = {
    status: 'blocked', layer: 2, created_at: new Date().toISOString(),
    modality: modalityDescriptor(bundle, { ...probe, model: model?.model ?? null }),
    probe,
    scores: {}, weighted: null, total: null,
    issues: [], counts_as_multimodal: false,
    reasons: [],
  };
  if (humanReview) baseResult.human = summarizeHumanReview(humanReview);

  if (!probe.reachable || !probe.multimodal) {
    if (probe.reachable && !probe.multimodal) {
      const auxiliary = await runTextOnly({ bundle, model });
      baseResult.status = 'text_only';
      baseResult.issues = auxiliary.issues;
      baseResult.text_only = auxiliary;
      baseResult.reasons.push({
        code: 'MODEL_TEXT_ONLY',
        detail: probe.detail,
        effect: '仅文本复核（字幕+镜头清单）已执行，但不接触画面；不计入多模态通过，九维评分保持空',
      });
    } else {
      baseResult.reasons.push({
        code: probe.reason ?? 'MODEL_NOT_AVAILABLE',
        detail: probe.detail,
        effect: '语义/艺术维度未评，aesthetic_scores 保持空对象；不能视为通过',
      });
      baseResult.status = 'blocked';
    }
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, 'semantic-result.json'), JSON.stringify(baseResult, null, 2));
    }
    return baseResult;
  }

  const frames = bundle.items.filter(item => ['keyframe', 'contact_sheet_evidence', 'contact_sheet_full'].includes(item.role)).slice(0, 10);
  const imageParts = frames.map(item => ({
    type: 'image_url',
    image_url: { url: `data:image/${item.path.toLowerCase().endsWith('.jpg') ? 'jpeg' : 'png'};base64,${readFileSync(item.path).toString('base64')}` },
  }));
  const shotList = (bundle.shots ?? []).map(shot => ({ id: shot.id, start: shot.start, end: shot.end, intent: shot.intent })).slice(0, 40);
  const subtitleItem = bundle.items.find(item => item.role === 'subtitle');
  const subtitleText = subtitleItem && existsSync(subtitleItem.path) ? readFileSync(subtitleItem.path, 'utf8').slice(0, 4000) : '';
  const instruction = [
    '你是独立 AI 动画审片员。输入包含成片关键帧、镜头时间锚点、字幕与台词。只依据可见/可读证据判断，不确定就标 needs_human。',
    `九维评分键：${DIMENSIONS.map(([key]) => key).join(', ')}。评分 1-5，允许 0.5 步进，必须给出命中锚点短语。`,
    '严格输出一个 JSON 对象：{"dimensions":{...九维，每维 {score,anchor,comment}}, "issues":[{"shot_id","time_start_ms","time_end_ms","severity":"blocker|critical|major|minor","dimension","description","suggestion","confidence"}]}。',
    '不要输出 Markdown，不要编造未提供的镜头。',
  ].join('\n');
  const userText = JSON.stringify({ shots: shotList, lines: bundle.lines, subtitle: subtitleText });
  try {
    const response = await fetch(`${normalizeBaseUrl(model.url)}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(model.key ? { authorization: `Bearer ${model.key}` } : {}) },
      signal: AbortSignal.timeout(180000),
      body: JSON.stringify({
        model: model.model, temperature: 0,
        messages: [{ role: 'system', content: instruction }, { role: 'user', content: [{ type: 'text', text: userText }, ...imageParts] }],
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${JSON.stringify(payload).slice(0, 500)}`);
    const text = payload.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('模型返回空内容');
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, 'semantic-raw.json'), JSON.stringify(payload, null, 2));
    }
    const parsed = parseModelJson(text);
    const validation = validateScores(parsed.dimensions);
    if (validation.errors.length) throw new Error(`九维评分不合规：${validation.errors.join('；')}`);
    const issues = (parsed.issues ?? []).filter(item => item && typeof item === 'object').map(item => ({
      severity: ['blocker', 'critical', 'major', 'minor', 'info'].includes(item.severity) ? item.severity : 'major',
      category: CATEGORY[item.dimension] ?? 'narrative',
      layer: 2,
      description: String(item.description ?? '').slice(0, 800),
      suggestion: String(item.suggestion ?? '').slice(0, 800),
      evidence: { model: payload.model ?? model.model, dimension: item.dimension ?? null, basis: '模态：关键帧/字幕' },
      basis: String(item.dimension ?? 'semantic'),
      needs_human: true, confidence: Number.isFinite(item.confidence) ? item.confidence : 0.6,
      location: {
        shot_id: item.shot_id ?? null,
        time_start_ms: Number.isFinite(item.time_start_ms) ? item.time_start_ms : null,
        time_end_ms: Number.isFinite(item.time_end_ms) ? item.time_end_ms : null,
      },
    }));
    return {
      ...baseResult, status: 'scored', counts_as_multimodal: true,
      model: payload.model ?? model.model,
      scores: validation.scores,
      weighted: weightedScore(validation.scores),
      total: Math.round(Object.values(validation.scores).reduce((sum, item) => sum + item.score, 0) / DIMENSIONS.length * 100) / 100,
      issues,
      reasons: [],
    };
  } catch (error) {
    baseResult.status = 'blocked';
    baseResult.reasons.push({ code: 'MODEL_CALL_OR_OUTPUT_FAILED', detail: String(error?.message ?? error).slice(0, 800), effect: '九维评分未落盘，不能视为通过' });
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, 'semantic-result.json'), JSON.stringify(baseResult, null, 2));
    }
    return baseResult;
  }
}

export function summarizeHumanReview(humanReview) {
  const scores = humanReview?.scores ?? null;
  const validated = scores ? validateScores(scores) : { errors: ['无九维评分'], scores: {} };
  const notes = (humanReview?.notes ?? []).map(note => typeof note === 'string' ? note : note?.text).filter(Boolean);
  return {
    layer: 4,
    status: validated.errors.length ? 'note_only' : 'scored',
    reviewer: String(humanReview?.reviewer ?? humanReview?.by ?? 'workbench').slice(0, 120),
    reviewed_at: humanReview?.reviewed_at ?? null,
    notes: notes.slice(0, 20),
    scores: validated.scores,
    errors: validated.errors,
    counts_as_multimodal: false,
    note: '人工意见只作为终审证据；自由文本意见不等同九维评分，不能替代模型评估或自动通过',
  };
}
