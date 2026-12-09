import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBundle, runSemanticReview, EFFECTIVE_RULES } from '../semantic.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const SCORES = Object.fromEntries(Object.keys(EFFECTIVE_RULES.weights).map(key => [key, { score: 4.5, anchor: '4 大部分镜头有叙事功能', comment: '证据充分' }]));

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'review-semantic-'));
  const frame = join(dir, 'kf_000.png');
  writeFileSync(frame, PNG);
  const subtitle = join(dir, 'subtitles.srt');
  writeFileSync(subtitle, '1\n00:00:01,000 --> 00:00:02,000\n按下按钮。\n');
  const video = join(dir, 'final.mp4');
  writeFileSync(video, Buffer.from('not-a-real-video'));
  const sidecar = { evidence: [{ role: 'keyframe', windows_path: frame, service_path: 'x' }, { role: 'audio_track', windows_path: subtitle, service_path: 'x' }] };
  return { dir, frame, subtitle, video, sidecar };
}

function startStub({ vision = true } = {}) {
  const server = createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({ data: [{ id: 'stub-vl-4b' }] }));
    }
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(body); } catch { /* ignore */ }
      const hasImage = (payload.messages ?? []).some(message => Array.isArray(message.content)
        && message.content.some(part => part.type === 'image_url'));
      const content = hasImage && vision
        ? JSON.stringify({ dimensions: SCORES, issues: [{ shot_id: 'shot-02', time_start_ms: 10500, time_end_ms: 11000, severity: 'major', dimension: 'dubbing_sync', description: '台词早于按压', suggestion: '按事件重排', confidence: 0.7 }] })
        : JSON.stringify({ issues: [{ shot_id: 'shot-02', time_start_ms: 10500, severity: 'minor', dimension: 'dubbing_sync', description: '文本层疑似错位', suggestion: '人工复核' }], notes: '仅文本层' });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ model: 'stub-vl-4b', choices: [{ message: { content } }] }));
    });
  });
  return new Promise(resolvePromise => server.listen(0, '127.0.0.1', () => resolvePromise({ server, url: `http://127.0.0.1:${server.address().port}/v1` })));
}

test('多模态计分路径：消费实际帧/字幕，写九维与问题定位', async () => {
  const { dir, sidecar } = fixture();
  const stub = await startStub({ vision: true });
  try {
    const bundle = buildBundle({ videoPath: join(dir, 'final.mp4'), subtitlePath: join(dir, 'subtitles.srt'), sidecar, shots: [{ id: 'shot-02', start: 10, end: 12 }], lines: ['按下按钮。'], outDir: dir });
    const result = await runSemanticReview({
      bundle, model: { url: stub.url, model: 'stub-vl-4b', capabilities: { image: true } }, outDir: dir,
    });
    assert.equal(result.status, 'scored');
    assert.equal(result.counts_as_multimodal, true);
    assert.ok(Math.abs(result.weighted - 4.5) < 1e-9);
    assert.equal(Object.keys(result.scores).length, 9);
    assert.equal(result.issues[0].location.shot_id, 'shot-02');
    assert.equal(result.issues[0].category, 'dubbing');
    assert.equal(result.modality.actual.includes('frames'), true);
    assert.equal(result.modality.actual.includes('subtitle_text'), true);
  } finally {
    stub.server.close();
  }
});

test('模型只有文本能力：执行文本辅助但不计入多模态通过', async () => {
  const { dir, sidecar } = fixture();
  const stub = await startStub({ vision: false });
  try {
    const bundle = buildBundle({ videoPath: join(dir, 'final.mp4'), subtitlePath: join(dir, 'subtitles.srt'), sidecar, outDir: dir });
    const result = await runSemanticReview({
      bundle, model: { url: stub.url, model: 'stub-vl-4b', capabilities: { image: false } }, outDir: dir,
    });
    assert.equal(result.status, 'text_only');
    assert.equal(result.counts_as_multimodal, false);
    assert.deepEqual(result.scores, {});
    assert.ok(result.reasons.some(reason => reason.code === 'MODEL_TEXT_ONLY'));
  } finally {
    stub.server.close();
  }
});

test('模型不可达：blocked，不产生分数', async () => {
  const { dir, sidecar } = fixture();
  const bundle = buildBundle({ videoPath: join(dir, 'final.mp4'), subtitlePath: join(dir, 'subtitles.srt'), sidecar, outDir: dir });
  const result = await runSemanticReview({
    bundle, model: { url: 'http://127.0.0.1:9/v1', model: 'nope', capabilities: { image: true } }, outDir: dir,
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.counts_as_multimodal, false);
  assert.ok(result.reasons.some(reason => reason.code === 'MODEL_UNREACHABLE'));
});
