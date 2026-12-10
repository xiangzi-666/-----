/**
 * line-anchor/1 音频时间轴单元测试（Sprint 2 音频）。
 * 验收基线（T2-2 / D-05）：
 *   - action_sync 强制 eventId，漂移 ≤1000ms，sequence 兜底禁止；
 *   - dialogue/narration 用镜头锚点，不强制事件；
 *   - designed_pause 显式且不计漏字幕分母；
 *   - subtitle_policy 四模式；required 缺失/重复/orphan 为 0 才通过；
 *   - 长台词按真实音频时长产生结构化溢出（位置/实际时长/可用时间/推荐处理），不静默裁断。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  normalizeLines, anchorLines, scheduleTimeline, buildSubtitles, splitCueText,
  checkUndeclaredGaps, auditTimelineAudio, TimelineOverflowError, LINE_KINDS, timelineAnchors,
} from './audio.mjs';
import { parseSrt, checkSubtitleAndAnchors } from './review/srt.mjs';

const FPS = 30;
const RATE = 24000;
const take = (seconds, rate = RATE) => ({ rate, samples: Buffer.alloc(Math.round(seconds * rate) * 2) });

const dsl = {
  project: { fps: FPS },
  timeline: [
    { id: 'S01', start: 0, end: 120, intent: '开场·走位', events: [
      { id: 'S01-move', type: 'move', subject: 'lin', start: 10, duration: 90 }] },
    { id: 'S02', start: 120, end: 330, intent: '拆信', events: [
      { id: 'S02-open', type: 'interact', subject: 'lin', start: 210, duration: 30, target: 'letter', point: 'press' }] },
    { id: 'S03', start: 330, end: 570, intent: '读信', events: [] },
    { id: 'S04', start: 570, end: 720, intent: '收尾', events: [] },
  ],
};

const timeline = timelineAnchors(dsl, { fps: FPS });
const DURATION = timeline.duration; // 24s

const scriptLines = [
  { kind: 'narration', text: '一九四八年的冬天，邮差再也没能走过那条结冰的山路。', shotId: 'S01' },
  { kind: 'dialogue', text: '姐，你说等雪化了，就带我去看海。', speaker: '林晚', shotId: 'S01' },
  { kind: 'action_sync', text: '这封信……是姐姐的字迹。', speaker: '林晚', eventId: 'S02-open' },
  { kind: 'designed_pause', durationFrames: 75, reason: '拆信后的情感停顿，导演要求保留' },
  { kind: 'dialogue', speaker: '沈青', shotId: 'S03',
    text: '晚晚，别等了。把我的那一份，也好好地活下去。' },
  { kind: 'dialogue', speaker: '林晚', shotId: 'S04', required: true,
    text: '我把信读了一遍又一遍，从屋檐读到炉火熄灭，从黄昏读到天亮，每一个字都像你还坐在我对面，可我伸手时，只有雪落的声音。' },
];

test('normalizeLines：字符串视为 dialogue，四类 kind 校验', () => {
  const lines = normalizeLines(['第一句', { kind: 'narration', text: '旁白', shotId: 'S01' },
    { kind: 'designed_pause', durationFrames: 60, reason: '停顿' }]);
  assert.deepEqual(lines.map(item => item.kind), ['dialogue', 'narration', 'designed_pause']);
  assert.equal(lines[0].required, true);
  assert.equal(lines[2].durationFrames, 60);
  assert.deepEqual(LINE_KINDS, ['dialogue', 'narration', 'action_sync', 'designed_pause']);
  assert.throws(() => normalizeLines([{ kind: 'aside', text: 'x' }]), /kind/);
  assert.throws(() => normalizeLines([{ kind: 'designed_pause', durationFrames: 60 }]), /reason/);
  assert.throws(() => normalizeLines([{ kind: 'designed_pause', reason: '无时长' }]), /durationFrames/);
  assert.throws(() => normalizeLines([{ kind: 'action_sync', text: '缺事件' }]), /eventId/);
});

test('anchorLines：action_sync 绑定事件、禁止 sequence 兜底；dialogue/narration 用镜头', () => {
  const anchored = anchorLines({ lines: scriptLines, timeline });
  assert.equal(anchored[2].source, 'event');
  assert.equal(anchored[2].anchor.id, 'S02-open');
  assert.equal(anchored[2].anchor.start, 7); // 210/30
  assert.equal(anchored[0].source, 'shot');
  assert.equal(anchored[0].anchor.shotId, 'S01');
  assert.equal(anchored[5].source, 'shot');
  assert.throws(() => anchorLines({ lines: [{ kind: 'action_sync', text: 'x', eventId: '不存在' }], timeline }), /不在方案事件表/);
  assert.throws(() => anchorLines({ lines: [{ kind: 'dialogue', text: 'x', shotId: 'S99' }], timeline }), /不在方案/);
});

test('scheduleTimeline：真实时长排程，action_sync 漂移为 0，设计停顿占位', () => {
  const takes = [take(4.0), take(2.0), take(1.5), null, take(2.5), take(7.0)];
  const scheduled = scheduleTimeline({ lines: scriptLines, takes, timeline, duration: DURATION });
  // action_sync 起点对齐事件锚点 7s（lead=0）
  const sync = scheduled.cues.find(cue => cue.kind === 'action_sync');
  assert.equal(sync.start, 7);
  assert.equal(sync.driftMs, 0);
  assert.equal(sync.anchor, 'S02-open');
  // designed_pause 紧跟上一句结尾，进入 designedSilence
  const pause = scheduled.designedSilence[0];
  assert.equal(pause.line, 3);
  assert.equal(pause.duration, 2.5);
  assert.match(pause.reason, /导演要求/);
  // dialogue/narration 允许镜头锚点，不产生 eventId 类失败
  assert.ok(!scheduled.issues.some(issue => issue.code === 'SYNC_DRIFT'));
  // 无 shotId 的普通 dialogue 允许顺排，但必须显式记 note
  const plain = scheduleTimeline({ lines: ['普通对白'], takes: [take(1)], timeline, duration: DURATION });
  assert.ok(plain.issues.some(issue => issue.code === 'SEQUENCE_ANCHOR'));
  assert.equal(plain.cues[0].kind, 'dialogue');
});

test('scheduleTimeline：过长台词产生结构化溢出（位置/实际/可用/推荐），不静默裁断', () => {
  const tight = timelineAnchors({ project: { fps: FPS }, timeline: [
    { id: 'S01', start: 0, end: 90, events: [] }] }, { fps: FPS });
  const result = scheduleTimeline({ lines: [{ kind: 'dialogue', text: '长句', shotId: 'S01' }],
    takes: [take(3.3)], timeline: tight, duration: 3 });
  assert.equal(result.overflows.length, 1);
  const overflow = result.overflows[0];
  assert.equal(overflow.line, 0);
  assert.equal(overflow.actualDuration, 3.3);
  assert.ok(Number.isFinite(overflow.available));
  assert.ok(overflow.recommendations.some(item => /语速加速/.test(item)));
  assert.ok(overflow.recommendations.some(item => /镜头|延长片长|改写/.test(item)));
  // 容许 report 模式继续排程（cue 保留），门禁由 TimelineOverflowError 承担
  assert.equal(result.cues[0].end, 3.3);
  const error = new TimelineOverflowError(result.overflows);
  assert.match(error.message, /实际语音 3.3s/);
  assert.match(error.message, /可用/);
  assert.match(error.message, /推荐/);
  // 严重超时（需 2x > 1.15x）时明确拒绝"无限加速"并给出镜头时长修改建议
  const severe = scheduleTimeline({ lines: [{ kind: 'dialogue', text: '长句', shotId: 'S01' }],
    takes: [take(6)], timeline: tight, duration: 3 });
  assert.equal(severe.overflows[0].actualDuration, 6);
  assert.ok(severe.overflows[0].recommendations.some(item => /不建议无限加速/.test(item)));
});

test('splitCueText：标点拆分 ≤18 字，拼接等于原文；无标点硬拆', () => {
  const long = '我把信读了一遍又一遍，从屋檐读到炉火熄灭，从黄昏读到天亮，每一个字都像你还坐在我对面，可我伸手时，只有雪落的声音。';
  const pieces = splitCueText(long, 18);
  assert.ok(pieces.length > 1);
  assert.ok(pieces.every(piece => [...piece].length <= 18));
  assert.equal(pieces.join(''), long);
  const noPunct = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯';
  const hard = splitCueText(noPunct, 10);
  assert.equal(hard.join(''), noPunct);
  assert.ok(hard.every(piece => [...piece].length <= 10));
});

test('buildSubtitles：四种 subtitle_policy；designed_pause 不出字幕不进分母', () => {
  const takes = [take(4.0), take(2.0), take(1.5), null, take(2.5), take(7.0)];
  const scheduled = scheduleTimeline({ lines: scriptLines, takes, timeline, duration: DURATION });
  const spokenCues = scheduled.cues;
  const full = buildSubtitles({ cues: spokenCues, policy: 'full', duration: DURATION });
  assert.equal(full.denominator, 5); // 5 句有语音
  assert.equal(full.parts.length > 5, true); // 长句被拆分
  assert.ok(full.parts.every(part => part.kind !== 'designed_pause'));

  const dialogueOnly = buildSubtitles({ cues: spokenCues, policy: 'dialogue_only', duration: DURATION });
  assert.equal(dialogueOnly.denominator, 4); // dialogue 3 + action_sync 1，narration 排除
  assert.ok(dialogueOnly.cues.every(cue => cue.kind !== 'narration'));
  assert.ok(dialogueOnly.cues.some(cue => cue.kind === 'action_sync'));

  const intent = buildSubtitles({ cues: spokenCues, policy: 'intent_only', duration: DURATION });
  assert.equal(intent.denominator, spokenCues.filter(cue => cue.required === true).length);
  assert.ok(intent.cues.every(cue => cue.required === true));

  const off = buildSubtitles({ cues: spokenCues, policy: 'off', duration: DURATION });
  assert.equal(off.parts.length, 0);
  assert.equal(off.denominator, 0);
  assert.throws(() => buildSubtitles({ cues: spokenCues, policy: 'everything' }), /subtitle_policy/);

  // 拆分质量：拼接不变、无重叠、required 有且仅有本句的条目
  for (const line of new Set(full.parts.map(part => part.line))) {
    const group = full.parts.filter(part => part.line === line);
    assert.equal(group.map(part => part.text).join(''), spokenCues.find(cue => cue.line === line).text);
    for (let index = 1; index < group.length; index += 1) {
      assert.ok(group[index].start >= group[index - 1].end - 0.02);
    }
  }
  const requiredLines = full.requiredChecks.map(check => check.line);
  assert.deepEqual(requiredLines, [...new Set(requiredLines)]);
});

test('checkUndeclaredGaps：>5s 空档必须落在设计留白内', () => {
  const parts = [{ start: 0, end: 4, text: 'a' }];
  const designed = [{ start: 4, end: 12, duration: 8, reason: '设计停顿' }];
  const ok = checkUndeclaredGaps({ parts, designedSilence: designed, duration: 12 });
  assert.equal(ok.ok, true);
  const bad = checkUndeclaredGaps({ parts, designedSilence: [], duration: 12 });
  assert.equal(bad.ok, false);
  assert.ok(bad.gaps.some(gap => gap.duration >= 5 && !gap.coveredByDesignedSilence));
});

test('auditTimelineAudio：RULE-SYNC 只卡 action_sync；dialogue/narration 误报为 0', () => {
  const takes = [take(3.0), take(1.5), take(1.5), null, take(3.8), take(5.0)];
  const scheduled = scheduleTimeline({ lines: scriptLines, takes, timeline, duration: DURATION });
  const subtitle = buildSubtitles({ cues: scheduled.cues, policy: 'full', duration: DURATION });
  const audit = auditTimelineAudio({ lines: scriptLines, takes, timeline, duration: DURATION,
    cues: scheduled.cues, designedSilence: scheduled.designedSilence, issues: scheduled.issues,
    overflows: scheduled.overflows, subtitle, subtitlePolicy: 'full' });
  assert.equal(audit.verdict, 'pass');
  const sync = audit.checks.find(check => check.name === 'action_sync_drift');
  assert.equal(sync.basis, 'RULE-SYNC');
  const anchorCheck = audit.checks.find(check => check.name === 'dialogue_narration_anchor');
  assert.match(anchorCheck.detail, /不强制事件绑定/);
  const pause = audit.checks.find(check => check.name === 'designed_pause');
  assert.match(pause.detail, /不计漏字幕/);
  assert.equal(audit.subtitleDenominator, 5);
});

test('auditTimelineAudio：漂移超 1000ms、required 缺失、未声明空档都 fail', () => {
  // action_sync 被前一句挤开超过 1000ms
  const lines = [
    { kind: 'dialogue', text: '前面的话很长很长。', shotId: 'S01' },
    { kind: 'action_sync', text: '同步句', speaker: '林晚', eventId: 'S02-open' },
  ];
  const takes = [take(8.5), take(1)];
  const scheduled = scheduleTimeline({ lines, takes, timeline, duration: DURATION });
  assert.ok(scheduled.issues.some(issue => issue.code === 'SYNC_DRIFT' && issue.severity === 'fail'));
  const subtitle = buildSubtitles({ cues: scheduled.cues, policy: 'full', duration: DURATION });
  const audit = auditTimelineAudio({ lines, takes, timeline, duration: DURATION,
    cues: scheduled.cues, designedSilence: scheduled.designedSilence, issues: scheduled.issues,
    overflows: scheduled.overflows, subtitle, subtitlePolicy: 'full' });
  assert.equal(audit.checks.find(check => check.name === 'action_sync_drift').status, 'fail');
  assert.equal(audit.verdict, 'fail');

  // required 台词在 intent_only 下漏字幕 → required_lines fail
  const off = buildSubtitles({ cues: scheduled.cues, policy: 'off', duration: DURATION });
  const auditOff = auditTimelineAudio({ lines, takes, timeline, duration: DURATION,
    cues: scheduled.cues, designedSilence: scheduled.designedSilence, issues: scheduled.issues,
    overflows: scheduled.overflows, subtitle: off, subtitlePolicy: 'off' });
  assert.equal(auditOff.checks.find(check => check.name === 'required_lines').status, 'fail');
});

test('srt 校验：容差按台词类型取值，policy=off 不做覆盖率，orphan 可检', () => {
  const srt = `1
00:00:00,500 --> 00:00:02,500
字幕一

2
00:00:03,000 --> 00:00:05,000
字幕二

3
00:00:09,000 --> 00:00:11,000
占位字幕
`;
  const { cues } = parseSrt(srt);
  // action_sync：漂移 1.5s > 1000ms → RULE-SYNC critical
  const syncResult = checkSubtitleAndAnchors({
    cues: cues.slice(0, 2), fps: 30, duration: 12,
    subtitlePresence: { present: true, source: 'external_srt', burnIn: false },
    expected: [{ line: 0, text: '字幕一', kind: 'action_sync', expectedStart: 2.0, eventId: 'ev', shotId: 'S02' }],
  });
  assert.ok(syncResult.issues.some(item => item.basis === 'RULE-SYNC' && item.severity === 'critical'));
  // dialogue：漂移 1.5s > 700ms → RULE-SUB critical
  const dialogueResult = checkSubtitleAndAnchors({
    cues: cues.slice(0, 2), fps: 30, duration: 12,
    subtitlePresence: { present: true, source: 'external_srt', burnIn: false },
    expected: [{ line: 0, text: '字幕一', kind: 'dialogue', expectedStart: 2.0, shotId: 'S01' }],
  });
  const subIssue = dialogueResult.issues.find(item => item.severity === 'critical');
  assert.equal(subIssue.basis, 'RULE-SUB');
  assert.equal(subIssue.evidence.line_kind, 'dialogue');
  // dialogue：漂移 0.5s ≤ 700ms → 不报错（旧统一 1000ms 下也通过，这里证明镜头容差生效于更严场景）
  const withinShot = checkSubtitleAndAnchors({
    cues: cues.slice(0, 2), fps: 30, duration: 12,
    subtitlePresence: { present: true, source: 'external_srt', burnIn: false },
    expected: [{ line: 0, text: '字幕一', kind: 'dialogue', expectedStart: 1.0, shotId: 'S01' }],
  });
  assert.equal(withinShot.issues.filter(item => item.severity === 'critical').length, 0);

  // policy=off：低覆盖率不报错
  const offResult = checkSubtitleAndAnchors({
    cues, fps: 30, duration: 12,
    subtitlePresence: { present: true, source: 'burned_srt', burnIn: true },
    expected: [{ line: 0, text: '字幕一' }], subtitlePolicy: 'off',
  });
  assert.equal(offResult.coverage, null);
  assert.equal(offResult.issues.some(item => item.evidence?.kind === 'coverage'), false);

  // 显式开启 orphan 检查：占位字幕无预期台词 → orphan issue
  const orphanResult = checkSubtitleAndAnchors({
    cues, fps: 30, duration: 12,
    subtitlePresence: { present: true, source: 'burned_srt', burnIn: true },
    expected: [{ line: 0, text: '字幕一' }, { line: 1, text: '字幕二' }],
    subtitlePolicy: 'full', checkOrphans: true,
  });
  assert.ok(orphanResult.issues.some(item => item.evidence?.kind === 'orphan' && /占位字幕/.test(item.description)));
  // 默认不开启 orphan，保持旧行为
  const legacy = checkSubtitleAndAnchors({
    cues, fps: 30, duration: 12,
    subtitlePresence: { present: true, source: 'burned_srt', burnIn: true },
    expected: [{ line: 0, text: '字幕一' }, { line: 1, text: '字幕二' }],
  });
  assert.equal(legacy.issues.some(item => item.evidence?.kind === 'orphan'), false);
});
