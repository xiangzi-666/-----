import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSrt, coverage, checkSubtitleAndAnchors } from '../srt.mjs';

const OLD_SRT = `\uFEFF1
00:00:00,000 --> 00:00:02,040
检修员按下按钮，信号亮了。

2
00:00:02,240 --> 00:00:04,360
他退后一步，确认灯稳定。

3
00:00:04,560 --> 00:00:05,960
然后转身离开。
`;

const ANCHORS = [
  { line: 0, text: '检修员按下按钮，信号亮了。', expectedStart: 10.5, expectedEnd: 12.5, eventId: 'shot-02-press', shotId: 'shot-02' },
  { line: 1, text: '他退后一步，确认灯稳定。', expectedStart: 13.17, expectedEnd: 15.2, eventId: 'shot-03-move', shotId: 'shot-03' },
  { line: 2, text: '然后转身离开。', expectedStart: 15.4, expectedEnd: 18, eventId: 'shot-03-move', shotId: 'shot-03' },
];

test('parseSrt 容忍 BOM/CRLF 并保留正文', () => {
  const parsed = parseSrt(OLD_SRT.replace(/\n/g, '\r\n'));
  assert.equal(parsed.cues.length, 3);
  assert.equal(parsed.cues[0].text, '检修员按下按钮，信号亮了。');
  assert.equal(parsed.cues[0].start, 0);
  assert.equal(parsed.cues[2].end, 5960);
  assert.equal(parsed.problems.length, 0);
});

test('coverage 计算并集覆盖率与最长空档', () => {
  const { cues } = parseSrt(OLD_SRT);
  const result = coverage(cues, 18);
  assert.ok(Math.abs(result.ratio - 0.3089) < 0.002, `ratio=${result.ratio}`);
  assert.equal(result.covered_ms, 5560);
  assert.ok(result.gaps.some(gap => gap.start === 5960 && gap.end === 18000));
});

test('烧录/外挂字幕存在时，预期台词按事件锚点判定错位', () => {
  const { cues } = parseSrt(OLD_SRT);
  const result = checkSubtitleAndAnchors({
    cues, expected: ANCHORS, fps: 30, duration: 18,
    subtitlePresence: { present: true, source: 'burned_srt', burnIn: true },
    toleranceMs: 1000,
  });
  assert.equal(result.unmatched.length, 0);
  const sync = result.issues.filter(item => item.basis === 'RULE-SYNC');
  assert.equal(sync.length, 3);
  assert.ok(sync.every(item => item.severity === 'critical'));
  assert.equal(sync[0].evidence.kind, 'event_anchor');
  assert.equal(sync[0].evidence.drift_ms, -10500);
  assert.equal(sync[0].location.shot_id, 'shot-02');
  assert.ok(result.coverage.ratio < 0.5);
  assert.ok(result.issues.some(item => item.basis === 'RULE-SUB' && item.evidence.kind === 'coverage'));
});

test('有台词但没有可核验字幕 → RULE-SUB blocker', () => {
  const result = checkSubtitleAndAnchors({
    cues: [], expected: ANCHORS, fps: 30, duration: 18,
    subtitlePresence: { present: false, source: 'none', burnIn: true },
  });
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].kind ?? result.issues[0].evidence.kind, 'missing');
  assert.equal(result.issues[0].severity, 'blocker');
});

test('预期台词缺一句 → RULE-SUB critical（区别于字幕整体缺失）', () => {
  const onlyTwo = `1
00:00:06,000 --> 00:00:08,000
检修员按下按钮，信号亮了。

2
00:00:08,200 --> 00:00:10,000
他退后一步，确认灯稳定。
`;
  const { cues } = parseSrt(onlyTwo);
  const result = checkSubtitleAndAnchors({
    cues, expected: ANCHORS, fps: 30, duration: 18,
    subtitlePresence: { present: true, source: 'burned_srt', burnIn: true },
    toleranceMs: 1000,
  });
  assert.equal(result.unmatched.length, 1);
  const missing = result.issues.find(item => item.basis === 'RULE-SUB' && item.evidence.kind === 'expected_line');
  assert.equal(missing.severity, 'critical');
  assert.equal(missing.evidence.line, 2);
});

test('无对白且不要求字幕时不做字幕缺失判定', () => {
  const result = checkSubtitleAndAnchors({
    cues: [], expected: [], fps: 30, duration: 29,
    subtitlePresence: { present: false, source: 'none', burnIn: false },
  });
  assert.equal(result.issues.length, 0);
});
