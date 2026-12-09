import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProductionReport, validateProductionReport } from '../report.mjs';
import { EFFECTIVE_RULES } from '../semantic.mjs';

const l1Pass = {
  report: {
    report_id: 'l1-1', reviewer: { layer1: 'video-service@1.0.0' }, technical: {}, issues: [],
    verdict: { result: 'pass', technical_pass: true },
  },
};
const l1Fail = {
  report: {
    report_id: 'l1-2', reviewer: { layer1: 'video-service@1.0.0' }, technical: {},
    issues: [{ id: 'ISS-001', severity: 'critical', category: 'audio', layer: 1, location: { time_start_ms: 6000 }, description: '静音 11.75s', evidence: {}, basis: 'RULE-SILENCE', suggestion: '补音效', needs_human: false, confidence: 0.9 }],
    verdict: { result: 'fail', technical_pass: false },
  },
};
const subtitleClean = { presence: { present: true, source: 'burned_srt' }, issues: [], matched: [], unmatched: [], coverage: null };
const semanticBlocked = {
  status: 'blocked', counts_as_multimodal: false, reasons: [{ code: 'MODEL_UNREACHABLE', detail: 'fetch failed' }],
  scores: {}, weighted: null, total: null, issues: [], modality: { actual: ['video_file', 'frames'] },
  human: { layer: 4, status: 'note_only', notes: ['同意作为基准'], scores: {}, counts_as_multimodal: false },
};
const semanticScored = {
  status: 'scored', counts_as_multimodal: true, reasons: [], issues: [],
  scores: Object.fromEntries(Object.keys(EFFECTIVE_RULES.weights).map(key => [key, { score: 4.5, comment: 'ok', anchor: '4 以上' }])),
  weighted: 4.5, total: 4.5, modality: { actual: ['video_file', 'audio_track', 'subtitle_text', 'frames'] }, human: null,
};

function make(overrides = {}) {
  return buildProductionReport({
    jobId: 'job-1', projectId: 'p-1',
    artifact: { path: 'final.mp4', sha256: 'abc', bytes: 1, duration_ms: 18000 },
    inputs: { video: 'final.mp4' },
    l1: overrides.l1 ?? l1Pass, subtitle: overrides.subtitle ?? subtitleClean,
    semantic: overrides.semantic ?? semanticBlocked,
  });
}

test('技术通过但语义受阻：不得宣告通过，成片停在待人工终审', () => {
  const report = make();
  assert.equal(report.verdict.result, 'conditional_pass');
  assert.equal(report.verdict.technical_pass, true);
  assert.equal(report.verdict.final_state, 'pending_human_final');
  assert.equal(report.verdict.gate_decision, 'hold_for_human');
  assert.equal(report.rules_effective.dimensions.length, 9);
  assert.deepEqual(report.aesthetic_scores, {});
  assert.ok(report.verdict.delivery_blocks.includes('semantic_not_scored'));
  assert.deepEqual(validateProductionReport(report), []);
});

test('命中硬失败：阻止通过，final_state=fail，报告保留问题', () => {
  const report = make({ l1: l1Fail });
  assert.equal(report.hard_fail.failed, true);
  assert.equal(report.verdict.result, 'fail');
  assert.equal(report.verdict.final_state, 'fail');
  assert.equal(report.verdict.gate_decision, 'rework');
  assert.equal(report.issues[0].basis, 'RULE-SILENCE');
  assert.equal(report.workbench.display_status, 'fail');
});

test('多模态评分完整且过线：评审 pass，但仍需人工终审', () => {
  const report = make({ semantic: semanticScored });
  assert.equal(report.verdict.result, 'pass');
  assert.equal(report.aesthetic_weighted, 4.5);
  assert.equal(report.layers.semantic.counts_as_multimodal, true);
  assert.equal(report.verdict.final_state, 'pending_human_final');
  assert.equal(report.workbench.badge, 'pending');
});

test('仅有文本复核：不计入多模态通过', () => {
  const report = make({ semantic: { ...semanticBlocked, status: 'text_only', text_only: { status: 'text_only', notes: '文本层一致' } } });
  assert.equal(report.verdict.result, 'conditional_pass');
  assert.equal(report.layers.semantic.counts_as_multimodal, false);
  assert.deepEqual(report.aesthetic_scores, {});
});

test('九维评分不完整时报告校验拒绝', () => {
  const report = make({ semantic: { ...semanticScored, scores: { visual_narrative: { score: 4 } } } });
  assert.ok(validateProductionReport(report).length > 0);
});

test('硬失败与 final_state 不一致时校验拒绝', () => {
  const report = make({ l1: l1Fail });
  report.verdict.final_state = 'pending_human_final';
  assert.ok(validateProductionReport(report).some(message => message.includes('final_state')));
});
