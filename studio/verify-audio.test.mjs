import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  timelineAnchors, inferLineAnchors, scheduleDialogue, formatSrt, timecode,
  dialogueCoverage, speechSpans, planInfoCues, validateDesignSilence,
  planSound, classifySilence, auditAudio, keyTimes, DEFAULTS,
} from './audio.mjs';
import { ensureAudioAssets, hash, RATE } from './audio-sfx.mjs';

const dsl = {
  dsl: 'director-dsl', schemaVersion: '0.1',
  project: { fps: 30, width: 320, height: 180 },
  scenes: [{ id: 'platform_dusk', bounds: { left: 8, right: 306 } }],
  timeline: [
    { id: 'shot-01', start: 0, end: 150, intent: '走近', events: [
      { id: 'shot-01-move', type: 'move', subject: 'scout', start: 5, duration: 125, to: { x: 140, y: 139 } }] },
    { id: 'shot-02', start: 150, end: 390, intent: '按压 8s', events: [
      { id: 'shot-02-move', type: 'move', subject: 'scout', start: 155, duration: 155, to: { x: 189, y: 139 } },
      { id: 'shot-02-press', type: 'interact', subject: 'scout', start: 315, duration: 45, target: 'button', point: 'press' },
      { id: 'shot-02-signal', type: 'set_state', subject: 'button', start: 323, duration: 0, state: { signal: 'on' } }] },
    { id: 'shot-03', start: 390, end: 540, intent: '离开', events: [
      { id: 'shot-03-move', type: 'move', subject: 'scout', start: 395, duration: 125, to: { x: 140, y: 139 } }] },
  ],
};

/** 生成一段"真实"PCM16：只在 [activeFrom, activeTo) 有正弦，其余为数字静音。 */
function take(duration, activeFrom = 0, activeTo = duration, rate = RATE) {
  const samples = Buffer.alloc(Math.round(duration * rate) * 2);
  for (let index = Math.round(activeFrom * rate); index < Math.round(activeTo * rate); index += 1) {
    samples.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 220 * index / rate) * 8000), index * 2);
  }
  return { rate, samples };
}

const library = {
  'sfx/button-press@1': { id: 'sfx/button-press@1', path: 'audio/sfx/button-press@1.wav', sha256: 'a'.repeat(64) },
  'sfx/signal-on@1': { id: 'sfx/signal-on@1', path: 'audio/sfx/signal-on@1.wav', sha256: 'b'.repeat(64) },
  'sfx/step@1': { id: 'sfx/step@1', path: 'audio/sfx/step@1.wav', sha256: 'c'.repeat(64) },
  'ambience/platform-dusk': { id: 'ambience/platform-dusk', path: 'audio/sfx/ambience.wav', sha256: 'd'.repeat(64) },
};

test('从已确认方案提取镜头与关键事件帧', () => {
  const timeline = timelineAnchors(dsl, { fps: 30 });
  assert.equal(timeline.frames, 540);
  assert.equal(timeline.duration, 18);
  assert.deepEqual(timeline.shots.map(shot => shot.id), ['shot-01', 'shot-02', 'shot-03']);
  const press = timeline.events.find(event => event.id === 'shot-02-press');
  assert.equal(press.startFrame, 315);
  assert.equal(press.start, 10.5);
  assert.equal(press.kind, 'press');
  assert.equal(timeline.events.find(event => event.id === 'shot-02-signal').kind, 'signal');
  assert.equal(timeline.events.find(event => event.id === 'shot-01-move').kind, 'move');
});

test('镜头不连续时拒绝排程', () => {
  const broken = structuredClone(dsl);
  broken.timeline[1].start = 160;
  assert.throws(() => timelineAnchors(broken), /不连续/);
});

test('台词按语义找到按键、亮灯与离开锚点，找不到时标注无锚点', () => {
  const timeline = timelineAnchors(dsl);
  const mapping = inferLineAnchors(['检修员按下按钮，信号亮了。', '他退后一步，确认灯稳定。', '然后转身离开。'], timeline);
  assert.equal(mapping[0].anchor.id, 'shot-02-press');
  assert.equal(mapping[0].source, 'keyword');
  assert.equal(mapping[1].anchor.id, 'shot-02-signal');
  assert.equal(mapping[2].anchor.id, 'shot-03-move');
  assert.equal(mapping[2].source, 'keyword');
  const extra = inferLineAnchors(['检修员按下按钮，信号亮了。', '他退后一步，确认灯稳定。', '然后转身离开。', '画面收黑。'], timeline);
  assert.equal(extra[3].anchor, null);
  assert.equal(extra[3].source, 'none');
});

test('没有显式起点时用真实音频长度排到锚点上，旁白不再早于按键', () => {
  const timeline = timelineAnchors(dsl);
  const takes = [take(1.2, 0.05, 1.15), take(1.0, 0.1, 0.9), take(0.8, 0.05, 0.7)];
  const mapping = [
    { anchor: timeline.events.find(event => event.id === 'shot-02-press'), source: 'explicit' },
    { anchor: timeline.events.find(event => event.id === 'shot-03-move'), source: 'explicit' },
    { anchor: null, source: 'none' },
  ];
  const { cues, issues } = scheduleDialogue({ lines: ['按下按钮，信号灯亮了。', '灯稳了，转身离开。', '收工。'], takes, timeline, mapping, duration: 18 });
  assert.equal(cues[0].text, '按下按钮，信号灯亮了。');
  assert.equal(cues[0].start, 10.15);
  assert.equal(cues[0].end, 11.35);
  assert.equal(cues[0].anchor, 'shot-02-press');
  assert(cues[0].lead > 0 && cues[0].lead <= DEFAULTS.maxLead);
  assert.equal(cues[1].anchor, 'shot-03-move');
  assert.equal(cues[1].start, 13.217);
  assert(cues[2].start, 14.417);
  assert(issues.some(issue => issue.code === 'NO_ANCHOR'));
});

test('显式起点早于锚点超过上限时拒绝（D-04 回归）', () => {
  const timeline = timelineAnchors(dsl);
  const takes = [take(2.04, 0.05, 2.0), take(2.12, 0.05, 2.1), take(1.4, 0.05, 1.3)];
  const mapping = [
    { anchor: timeline.events.find(event => event.id === 'shot-02-press'), source: 'explicit' },
    { anchor: timeline.events.find(event => event.id === 'shot-03-move'), source: 'explicit' },
    { anchor: null, source: 'none' },
  ];
  assert.throws(() => scheduleDialogue({ lines: ['检修员按下按钮，信号亮了。', '他退后一步，确认灯稳定。', '然后转身离开。'],
    takes, timeline, mapping, starts: [0, 2.24, 4.56], duration: 18 }), /旁白会先于画面动作/);
});

test('句间自动让位、超片长与跨镜头分别留记录', () => {
  const timeline = timelineAnchors(dsl);
  const takes = [take(0.8), take(0.8), take(0.8)];
  const mapping = [
    { anchor: timeline.events.find(event => event.id === 'shot-02-press'), source: 'explicit' },
    { anchor: timeline.events.find(event => event.id === 'shot-03-move'), source: 'explicit' },
    { anchor: null, source: 'none' },
  ];
  const { cues, issues } = scheduleDialogue({ lines: ['甲', '乙', '丙'], takes, timeline, mapping, duration: 18 });
  assert.equal(cues[1].start, 13.217);
  assert.equal(cues[2].start, 14.217);
  assert.throws(() => scheduleDialogue({ lines: ['长'], takes: [take(3)], timeline, mapping: [mapping[1]], duration: 16 }),
    /只剩/);
  const late = scheduleDialogue({ lines: ['甲'], takes: [take(1)], timeline,
    mapping: [{ anchor: { ...timeline.shots[2], kind: 'shot' } }], starts: [13.2], duration: 18 });
  assert.equal(late.cues[0].crossShot, false);
  const shifted = scheduleDialogue({ lines: ['甲'], takes: [take(1)], timeline,
    mapping: [{ anchor: { ...timeline.shots[0], kind: 'shot' } }], starts: [4.8], duration: 18 });
  assert.equal(shifted.cues[0].crossShot, true);
  assert(shifted.issues.some(issue => issue.code === 'CROSS_SHOT'));
  assert(issues.some(issue => issue.code === 'NO_ANCHOR'));
});

test('SRT 只用台词原文并给出毫秒时间码', () => {
  const srt = formatSrt([{ line: 0, text: '按下按钮，信号灯亮了。', start: 10.15, end: 11.35 }]);
  assert.equal(srt, '1\n00:00:10,150 --> 00:00:11,350\n按下按钮，信号灯亮了。\n');
  assert.equal(timecode(2.24), '00:00:02,240');
  assert.throws(() => formatSrt([{ line: 0, text: '  ', start: 0, end: 1 }]), /没有文本/);
});

test('字幕覆盖逐句核对，文本被改写会被发现', () => {
  const lines = ['第一句。', '第二句。'];
  const takes = [take(1.0, 0.1, 0.95), take(0.8, 0.05, 0.75)];
  const timeline = timelineAnchors(dsl);
  const { cues } = scheduleDialogue({ lines, takes, timeline, mapping: [{ anchor: null }, { anchor: null }], starts: [0, 1.2], duration: 18 });
  const coverage = dialogueCoverage({ lines, cues, takes, rate: RATE });
  assert.equal(coverage.lineRatio, 1);
  assert.equal(coverage.speechRatio, 1);
  assert.equal(coverage.missing.length, 0);
  const tampered = [{ ...cues[0], text: '第一句' }, cues[1]];
  assert.equal(dialogueCoverage({ lines, cues: tampered, takes, rate: RATE }).lineRatio, 0.5);
  const span = speechSpans([take(1, 0.25, 0.5)], RATE)[0];
  assert(Math.abs(span.start - 0.25) < 0.01);
  assert(Math.abs(span.end - 0.5) < 0.01);
  const noCue = dialogueCoverage({ lines, cues: [cues[0]], takes, rate: RATE });
  assert.equal(noCue.lineRatio, 0.5);
  assert.equal(noCue.cues, 1);
});

test('信息字幕只认登记过的锚点，不改写文本', () => {
  const timeline = timelineAnchors(dsl);
  const cues = planInfoCues({ timeline, captions: [{ anchor: 'shot-02-signal', text: '【指示灯亮起】', duration: 1.2 }] });
  assert.equal(cues[0].start, 10.767);
  assert.equal(cues[0].end, 11.967);
  assert.equal(cues[0].caption, 0);
  assert.throws(() => planInfoCues({ timeline, captions: [{ anchor: 'no-such', text: 'X' }] }), /不在方案里/);
});

test('设计留白必须写理由、在片长内且不压台词', () => {
  const cues = [{ line: 0, start: 0.4, end: 2.6 }];
  const ok = validateDesignSilence([{ start: 4.5, end: 5.5, reason: '走位结束后的停顿，留给画面' }], { duration: 18, cues });
  assert.equal(ok.intervals[0].duration, 1);
  assert.equal(ok.totalSeconds, 1);
  assert.throws(() => validateDesignSilence([{ start: 4.5, end: 5.5 }], { duration: 18, cues }), /缺少理由/);
  assert.throws(() => validateDesignSilence([{ start: 0.5, end: 1.5, reason: '压台词' }], { duration: 18, cues }), /与第 1 句台词重叠/);
  assert.throws(() => validateDesignSilence([{ start: 17.5, end: 19, reason: '超片长' }], { duration: 18 }), /超出片长/);
});

test('音效由关键事件帧触发：按键、亮灯、迈步各按事件起点排', () => {
  const timeline = timelineAnchors(dsl);
  const designed = validateDesignSilence([{ start: 4.5, end: 5.5, reason: '停顿' }], { duration: 18 }).intervals;
  const sound = planSound({ timeline, duration: 18, library, designedSilence: designed });
  const press = sound.layers.filter(layer => layer.trigger === 'shot-02-press');
  assert.equal(press.length, 1);
  assert.equal(press[0].asset, 'sfx/button-press@1');
  assert.equal(press[0].at, 10.5);
  const chime = sound.layers.filter(layer => layer.trigger === 'shot-02-signal');
  assert.equal(chime.length, 1);
  assert.equal(chime[0].at, 10.767);
  const steps = sound.layers.filter(layer => layer.trigger === 'shot-03-move');
  assert(steps.length >= 3);
  assert(steps.every(layer => layer.at >= 13.167 && layer.at <= 17.167));
  assert.equal(sound.layers.length, sound.counts.total);
  assert(sound.layers.length <= DEFAULTS.maxSfx);
  assert.equal(sound.ambience.asset, 'ambience/platform-dusk');
  assert.equal(sound.ambience.designedSilence[0].start, 4.5);
});

test('非设计静音与设计留白分开判定', () => {
  const designed = [{ start: 4.5, end: 5.5, duration: 1, reason: '停顿' }];
  const unexpected = classifySilence([{ start: 5.85, end: 18, duration: 12.15 }], designed);
  assert.equal(unexpected.unexpected.length, 1);
  assert.equal(unexpected.unexpected[0].duration, 12.15);
  const declared = classifySilence([{ start: 4.6, end: 5.4, duration: 0.8 }], designed);
  assert.equal(declared.unexpected.length, 0);
});

test('音频验收：旧样片的 12.15s 静音与旁白错位会判失败，修好后通过', () => {
  const timeline = timelineAnchors(dsl);
  const lines = ['检修员按下按钮，信号亮了。', '他退后一步，确认灯稳定。', '然后转身离开。'];
  const takes = [take(2.04, 0.05, 2.0), take(2.12, 0.05, 2.1), take(1.4, 0.05, 1.3)];
  const baseline = auditAudio({ mode: 'plan', lines, cues: [], takes, rate: RATE, duration: 18,
    silence: [{ start: 5.85, end: 18, duration: 12.15 }], designedSilence: [],
    coverage: { lineRatio: 0, speechRatio: 0, missing: [{ line: 0 }], gaps: [] }, issues: [] });
  assert.equal(baseline.verdict, 'fail');
  assert(baseline.checks.some(check => check.name === 'non_design_silence' && check.status === 'fail'));

  const mapping = [
    { anchor: timeline.events.find(event => event.id === 'shot-02-press'), source: 'explicit' },
    { anchor: timeline.events.find(event => event.id === 'shot-03-move'), source: 'explicit' },
    { anchor: null, source: 'none' },
  ];
  const scheduled = scheduleDialogue({ lines, takes, timeline, mapping, duration: 18 });
  const designed = validateDesignSilence([{ start: 4.5, end: 5.5, reason: '走位结束后的停顿' }], { duration: 18, cues: scheduled.cues }).intervals;
  const coverage = dialogueCoverage({ lines, cues: scheduled.cues, takes, rate: RATE });
  const fixed = auditAudio({ mode: 'plan', lines, cues: scheduled.cues, takes, rate: RATE, duration: 18,
    silence: [{ start: 4.6, end: 5.4, duration: 0.8 }], designedSilence: designed, coverage, issues: scheduled.issues });
  assert.equal(fixed.verdict, 'pass');
  assert(fixed.checks.every(check => check.status !== 'fail'));

  const legacy = auditAudio({ mode: 'legacy', lines, cues: [], takes: [], duration: 18 });
  assert.equal(legacy.verdict, 'skipped');
});

test('关键时间对照把帧、音效、台词放在一行', () => {
  const timeline = timelineAnchors(dsl);
  const { cues } = scheduleDialogue({ lines: ['按下按钮，信号灯亮了。'], takes: [take(1.2)], timeline,
    mapping: [{ anchor: timeline.events.find(event => event.id === 'shot-02-press'), source: 'explicit' }], duration: 18 });
  const sound = planSound({ timeline, duration: 18, library });
  const table = keyTimes({ timeline, cues, library, sound });
  const press = table.rows.find(row => row.event === 'shot-02-press');
  assert.equal(press.frame, 315);
  assert.equal(press.time, 10.5);
  assert.equal(press.sfx[0].at, 10.5);
  assert.equal(press.lines[0].line, 0);
  assert.equal(table.rows.find(row => row.event === 'shot-02-signal').sfx[0].at, 10.767);
});

test('音效库确定性合成：同参数两次生成哈希一致，并记录来源、许可与时长', async () => {
  const directory = join('.studio-runtime', 'dev-scratch', 'audio-test');
  const first = await ensureAudioAssets({ directory, duration: 18, gaps: [{ start: 4.5, end: 5.5 }] });
  const second = await ensureAudioAssets({ directory, duration: 18, gaps: [{ start: 4.5, end: 5.5 }] });
  assert.equal(first['sfx/button-press@1'].sha256, second['sfx/button-press@1'].sha256);
  assert.equal(first['ambience/platform-dusk'].sha256, second['ambience/platform-dusk'].sha256);
  assert.match(first['sfx/button-press@1'].license, /原创/);
  assert.equal(first['sfx/button-press@1'].source, 'synthetic:studio/audio-sfx.mjs@1');
  assert(Math.abs(first['ambience/platform-dusk'].duration - 18) < 0.01);
  const wav = await readFile(join(directory, first['sfx/button-press@1'].path));
  assert.equal(hash(wav), first['sfx/button-press@1'].sha256);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  const index = JSON.parse(await readFile(join(directory, 'audio', 'audio-index.json'), 'utf8'));
  assert.equal(index.schema, 'audio-index/1');
  // Sprint 2：3 条音效 + 环境底噪 + BGM 音乐床（bgm/letter-winter，原创合成）。
  assert.equal(Object.keys(index.entries).length, 5);
  assert.equal(first['bgm/letter-winter'].sha256, second['bgm/letter-winter'].sha256);
  assert.match(first['bgm/letter-winter'].license, /原创/);
  assert(Math.abs(first['bgm/letter-winter'].duration - 18) < 0.01);
});
