import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReviewRequest } from '../index.mjs';

test('buildReviewRequest 消费音效组 audio-plan.json 的 mapping/anchors', () => {
  const runtime = mkdtempSync(join(tmpdir(), 'review-job-'));
  const jobDir = join(runtime, 'jobs', 'job-1');
  mkdirSync(jobDir, { recursive: true });
  mkdirSync(join(runtime, 'video', 'videos'), { recursive: true });
  mkdirSync(join(runtime, 'video', 'subtitles'), { recursive: true });
  writeFileSync(join(runtime, 'video', 'videos', 'job-1.mp4'), Buffer.from('video'));
  writeFileSync(join(runtime, 'video', 'subtitles', 'job-1.srt'), '1\n00:00:10,500 --> 00:00:12,000\n按下按钮。\n');
  writeFileSync(join(jobDir, 'render-manifest.json'), JSON.stringify({ total_frames: 300, fps: 30, resolution: { width: 320, height: 180 } }));
  writeFileSync(join(jobDir, 'audio-plan.json'), JSON.stringify({
    schema: 'audio-plan/1',
    anchors: [
      { id: 'shot-02-press', kind: 'event', shot: 'shot-02', frame: 105, time: 3.5 },
      { id: 'shot-03-exit', kind: 'event', shot: 'shot-03', frame: 285, time: 9.5 },
    ],
    mapping: [
      { line: 0, text: '按下按钮。', anchor: 'shot-02-press', source: 'inferred' },
      { line: 1, text: '转身离开。', anchor: 'shot-03-exit', source: 'inferred' },
    ],
    cues: [{ line: 0, start: 3.5, end: 5 }, { line: 1, start: 9.5, end: 11 }],
  }));
  const job = {
    id: 'job-1',
    input: { lines: ['按下按钮。', '转身离开。'], starts: [], outputLayout: 'landscape' },
    stages: {
      compile: { result: { frames: 300, fps: 30, canvas: { width: 320, height: 180 } } },
      voice: { result: { subtitle: 'subtitles/job-1.srt', audio: 'audio/mix.wav' } },
      compose: { result: { output: 'videos/job-1.mp4' } },
    },
  };
  const request = buildReviewRequest(job, { runtimeDir: runtime, outDir: join(jobDir, 'review') });
  assert.equal(request.video, join(runtime, 'video', 'videos', 'job-1.mp4'));
  assert.equal(request.subtitle, join(runtime, 'video', 'subtitles', 'job-1.srt'));
  assert.equal(request.burn_in, true);
  assert.equal(request.expected.duration, 10);
  assert.equal(request.expected.anchor_source, 'audio_plan_mapping');
  assert.equal(request.expected.anchors.length, 2);
  assert.equal(request.expected.anchors[0].eventId, 'shot-02-press');
  assert.equal(request.expected.anchors[0].expectedStart, 3.5);
  assert.equal(request.expected.anchors[0].shotId, 'shot-02');
  assert.equal(request.expected.anchors[1].expectedEnd, 11);
});
