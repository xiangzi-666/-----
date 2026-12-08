/**
 * 生产评审报告（production-review/1.0）与证据索引。
 * 状态语义明确区分：
 *   - technical_pass：L1 技术检查无 blocker/critical；
 *   - verdict.result：review-report 口径的 pass/conditional_pass/fail；
 *   - verdict.final_state：成片交付状态，未人工终审前恒为 pending_human_final；
 *   - hard_fail.failed：命中适用硬失败，阻止通过（报告保留，任务失败）。
 */
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EFFECTIVE_RULES, WEIGHTS, DIMENSIONS } from './semantic.mjs';

const SEVERITY_ORDER = ['blocker', 'critical', 'major', 'minor', 'info'];
const SEVERITY_RANK = Object.fromEntries(SEVERITY_ORDER.map((level, index) => [level, index]));

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function timeText(ms) {
  if (!Number.isFinite(ms)) return '';
  const seconds = Math.max(0, ms) / 1000;
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${(seconds - minutes * 60).toFixed(2).padStart(5, '0')}`;
}

function normalizeIssue(item, prefix, index) {
  return {
    id: item.id ?? `${prefix}-${String(index + 1).padStart(3, '0')}`,
    severity: SEVERITY_RANK[item.severity] != null ? item.severity : 'major',
    category: item.category ?? 'technical',
    layer: Number.isInteger(item.layer) ? item.layer : 1,
    location: item.location ?? {},
    description: String(item.description ?? ''),
    evidence: item.evidence ?? {},
    basis: String(item.basis ?? ''),
    suggestion: String(item.suggestion ?? ''),
    needs_human: Boolean(item.needs_human),
    confidence: Number.isFinite(item.confidence) ? item.confidence : 0.8,
  };
}

function summarize(l1, issues, semantic) {
  const counts = Object.fromEntries(SEVERITY_ORDER.map(level => [level, 0]));
  for (const item of issues) counts[item.severity] += 1;
  const hard = issues.filter(item => ['blocker', 'critical'].includes(item.severity));
  return {
    counts,
    hard,
    technicalPass: hard.length === 0,
    majors: issues.filter(item => item.severity === 'major'),
    semanticScored: semantic?.status === 'scored',
  };
}

/**
 * @param {object} args
 * @param {object} args.l1 runL1 的返回
 * @param {object} args.subtitle 字幕判定结果（srt.mjs checkSubtitleAndAnchors + presence）
 * @param {object} args.semantic runSemanticReview 的返回
 */
export function buildProductionReport({ jobId, projectId, artifact, inputs, l1, subtitle, semantic }) {
  const l1Issues = (l1?.report?.issues ?? []).map(item => normalizeIssue(item, 'L1', 0));
  const subtitleIssues = (subtitle?.issues ?? []).map((item, index) => normalizeIssue(item, 'SUB', index));
  const semanticIssues = (semantic?.issues ?? []).map((item, index) => normalizeIssue(item, 'SEM', index));
  const issues = [...l1Issues, ...subtitleIssues, ...semanticIssues].sort((a, b) =>
    ((a.location?.time_start_ms ?? -1) - (b.location?.time_start_ms ?? -1))
    || (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]));
  issues.forEach((item, index) => { item.id = `ISS-${String(index + 1).padStart(3, '0')}`; });

  const summary = summarize(l1, issues, semantic);
  const hardItems = summary.hard;
  const hardFailed = hardItems.length > 0;

  const aestheticScores = summary.semanticScored ? semantic.scores : {};
  const aestheticWeighted = summary.semanticScored ? semantic.weighted : null;
  const aestheticTotal = summary.semanticScored ? semantic.total : null;
  const aestheticPass = summary.semanticScored && aestheticWeighted >= EFFECTIVE_RULES.aesthetic_pass_weighted && summary.majors.length === 0;

  let result = 'conditional_pass';
  if (hardFailed) result = 'fail';
  else if (aestheticPass) result = 'pass';

  const gateDecision = hardFailed ? 'rework' : 'hold_for_human';
  const finalState = hardFailed ? 'fail' : 'pending_human_final';

  const deliveryBlocks = [];
  if (hardFailed) deliveryBlocks.push(...hardItems.map(item => item.id));
  if (!summary.semanticScored) deliveryBlocks.push('semantic_not_scored');
  if (finalState === 'pending_human_final') deliveryBlocks.push('human_final_review');

  const summaryText = [
    `L1 技术检查${summary.technicalPass ? '通过' : '不通过'}（${l1?.report?.reviewer?.layer1 ?? 'review-runtime'}）`,
    `问题 ${issues.length} 项（${SEVERITY_ORDER.map(level => `${level} ${summary.counts[level]}`).join(' / ')}）`,
    summary.semanticScored
      ? `九维加权 ${aestheticWeighted}/5（建议线 ${EFFECTIVE_RULES.aesthetic_pass_weighted}，未标定）`
      : `语义/艺术评审未完成（${(semantic?.reasons ?? []).map(item => item.code).join('、') || semantic?.status || 'unknown'}）`,
    hardFailed ? '命中硬失败，阻止通过' : '成片初始状态：待人工终审',
  ].join('；');

  const workbench = {
    display_status: finalState === 'fail' ? 'fail' : 'pending_final_review',
    status_label: finalState === 'fail' ? '硬失败 · 阻止通过' : '技术通过 · 待人工终审',
    badge: finalState === 'fail' ? 'fail' : 'pending',
    technical_pass: summary.technicalPass,
    aesthetic_state: summary.semanticScored ? 'scored' : (semantic?.status ?? 'blocked'),
    aesthetic_weighted: aestheticWeighted,
    blocking_count: hardItems.length,
    issue_count: issues.length,
    top_issues: issues.slice(0, 5).map(item => ({
      id: item.id, severity: item.severity, basis: item.basis,
      time: timeText(item.location?.time_start_ms ?? 0), shot_id: item.location?.shot_id ?? null,
      text: item.description.slice(0, 120),
    })),
    links: {
      report: 'quality-review.json', evidence: 'review-evidence.json', video: 'final.mp4',
      l1: 'review-l1.json', l1_sidecar: 'review-l1.sidecar.json', human_notes: 'review-human.json',
    },
  };

  return {
    schema_version: 'production-review/1.0',
    report_id: randomUUID(),
    job_id: jobId,
    project_id: projectId,
    created_at: new Date().toISOString(),
    artifact,
    inputs,
    rules_effective: EFFECTIVE_RULES,
    layers: {
      l1: {
        report_id: l1?.report?.report_id ?? null,
        path: 'review-l1.json',
        verdict: l1?.report?.verdict?.result ?? null,
        technical_pass: l1?.report?.verdict?.technical_pass ?? null,
        reviewer: l1?.report?.reviewer ?? null,
        issue_count: l1Issues.length,
        runtime: l1?.runtime ?? null,
      },
      subtitle: {
        path: 'subtitles.srt',
        presence: subtitle?.presence ?? null,
        coverage: subtitle?.coverage ?? null,
        matched_lines: subtitle?.matched ?? [],
        unmatched_lines: subtitle?.unmatched ?? [],
        issue_count: subtitleIssues.length,
      },
      semantic: {
        status: semantic?.status ?? 'blocked',
        counts_as_multimodal: Boolean(semantic?.counts_as_multimodal),
        modality: semantic?.modality ?? null,
        probe: semantic?.probe ?? null,
        reasons: semantic?.reasons ?? [],
        text_only: semantic?.text_only ?? null,
        model: semantic?.model ?? null,
        issue_count: semanticIssues.length,
      },
      human: {
        ...(semantic?.human ?? { layer: 4, status: 'none', note: '本任务没有可用的九维人工评分' }),
        conflicts: (hardFailed && semantic?.human?.status === 'note_only')
          ? ['人工自由文本意见与 L1 硬失败证据冲突：该意见不能作为放行依据，需人工重新复核'] : [],
      },
    },
    issues,
    hard_fail: { failed: hardFailed, items: hardItems },
    aesthetic_scores: aestheticScores,
    aesthetic_weighted: aestheticWeighted,
    aesthetic_total: aestheticTotal,
    verdict: {
      result,
      technical_pass: summary.technicalPass,
      final_state: finalState,
      gate_decision: gateDecision,
      delivery_blocked: deliveryBlocks.length > 0,
      delivery_blocks: deliveryBlocks,
      summary: summaryText,
      next_action: hardFailed
        ? '按硬失败项修复（静音/字幕/音画/规格）后重新渲染并重跑生产评审；报告保留作为失败证据。'
        : '技术检查已过，语义评分与人工终审未完成前不得发布：请在审片工作台完成九维评分与终审。',
    },
    workbench,
  };
}

export function validateProductionReport(report) {
  const errors = [];
  if (report?.schema_version !== 'production-review/1.0') errors.push('schema_version 必须为 production-review/1.0');
  for (const key of ['report_id', 'job_id', 'artifact', 'inputs', 'rules_effective', 'layers', 'issues', 'hard_fail', 'verdict', 'workbench']) {
    if (report?.[key] == null) errors.push(`缺少字段 ${key}`);
  }
  if (!['pass', 'conditional_pass', 'fail'].includes(report?.verdict?.result)) errors.push('verdict.result 非法');
  if (!['fail', 'pending_human_final', 'human_approved', 'human_rejected'].includes(report?.verdict?.final_state)) errors.push('verdict.final_state 非法');
  if (report?.hard_fail?.failed && report?.verdict?.final_state !== 'fail') errors.push('硬失败时 final_state 必须为 fail');
  if (!report?.hard_fail?.failed && report?.verdict?.final_state === 'fail') errors.push('未命中硬失败时不得标 fail');
  for (const dimension of DIMENSIONS.map(([key]) => key)) {
    const score = report?.aesthetic_scores?.[dimension]?.score;
    if (score != null && (score < 1 || score > 5)) errors.push(`${dimension} 分数越界`);
  }
  if (report?.aesthetic_scores && Object.keys(report.aesthetic_scores).length
    && Object.keys(report.aesthetic_scores).length !== DIMENSIONS.length) errors.push('九维评分不完整');
  return errors;
}

/** 证据索引：所有条目都指向真实文件，并记录 sha256，避免"声称有证据"。 */
export function buildEvidenceIndex({ report, entries, baseDir }) {
  const now = new Date().toISOString();
  const items = entries.filter(item => item?.path && existsSync(item.path)).map((item, index) => ({
    id: `EV-${String(index + 1).padStart(3, '0')}`,
    role: item.role,
    layer: item.layer ?? null,
    path: item.path,
    relative_to: baseDir,
    sha256: item.sha256 ?? sha256File(item.path),
    bytes: readFileSync(item.path).length,
    description: item.description ?? '',
    exists: true,
  }));
  const missing = entries.filter(item => item?.path && !existsSync(item.path)).map(item => ({ role: item.role, path: item.path }));
  return {
    schema_version: 'review-evidence-index/1.0',
    report_id: report.report_id,
    job_id: report.job_id,
    generated_at: now,
    base_dir: baseDir,
    items,
    missing,
    counts: { total: items.length, missing: missing.length, by_layer: items.reduce((acc, item) => {
      acc[item.layer ?? 'n/a'] = (acc[item.layer ?? 'n/a'] ?? 0) + 1; return acc;
    }, {}) },
  };
}

export function markdownSummary(report) {
  const lines = [
    `# 生产评审报告 · ${report.job_id}`,
    '',
    `- 生成时间：${report.created_at}`,
    `- 成片：\`${report.artifact.path}\`（${report.artifact.bytes} B，sha256 ${report.artifact.sha256.slice(0, 16)}…）`,
    `- 技术检查：${report.verdict.technical_pass ? '通过' : '不通过'}；评审结论：**${report.verdict.result}**`,
    `- 成片状态：**${report.verdict.final_state}**（gate=${report.verdict.gate_decision}）`,
    `- 语义评审：${report.layers.semantic.status}（多模态计分=${report.layers.semantic.counts_as_multimodal}）`,
    '',
    '## 问题',
    '',
  ];
  if (!report.issues.length) lines.push('无。');
  for (const item of report.issues) {
    lines.push(`- ${item.id} **${item.severity}** \`${item.basis}\` | ${item.description}`);
  }
  lines.push('', '## 生效规则', '', `- ${report.rules_effective.aesthetic_pass_note}`);
  lines.push(`- 硬失败规则：${report.rules_effective.hard_fail_rules.join('、')}`);
  lines.push('', '## 证据', '', '- 见 `review-evidence.json`；L1 原始报告 `review-l1.json`。');
  return lines.join('\n');
}

export function writeReviewOutputs(report, { outDir, evidenceEntries, baseDir }) {
  mkdirSync(outDir, { recursive: true });
  const validation = validateProductionReport(report);
  if (validation.length) throw new Error(`生产评审报告不合规：${validation.join('；')}`);
  report.validation = { schema: 'production-review/1.0', valid: true, checked_at: new Date().toISOString() };
  const reportPath = join(outDir, 'quality-review.json');
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  const index = buildEvidenceIndex({ report, entries: evidenceEntries, baseDir });
  const indexPath = join(outDir, 'review-evidence.json');
  writeFileSync(indexPath, JSON.stringify(index, null, 2));
  writeFileSync(join(outDir, 'quality-review.md'), markdownSummary(report), 'utf8');
  return { reportPath, indexPath, index };
}
