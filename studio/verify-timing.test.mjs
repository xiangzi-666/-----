import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { assembleVoice, chat } from './pipeline.mjs';
import { sample } from './samples/platform-confirmation.mjs';

const take = (seconds, rate = 24000) => ({ rate, samples: Buffer.alloc(seconds * rate * 2) });

test('逐句音频按实测时长生成时间轴和字幕', () => {
  const result = assembleVoice(['第一句。', '第二句。'], [take(1.2), take(0.9)], 3, [0.2, 1.7]);
  assert.equal(result.audio.length, 3 * 24000 * 2 + 44);
  assert.match(result.srt, /00:00:00,200 --> 00:00:01,400/);
  assert.match(result.srt, /00:00:01,700 --> 00:00:02,600/);
  assert.deepEqual(result.cues.map(cue => cue.line), [0, 1]);
});

test('拒绝重叠、超长和混合采样率', () => {
  assert.throws(() => assembleVoice(['甲', '乙'], [take(1), take(1)], 3, [0, 0.5]), /重叠/);
  assert.throws(() => assembleVoice(['甲'], [take(2)], 1), /超出镜头/);
  assert.throws(() => assembleVoice(['甲', '乙'], [take(1), take(1, 44100)], 3), /采样率/);
});

test('竖屏试片保留项目引擎画布与固定接触点', () => {
  const { project, timeline } = sample.dsl;
  assert.deepEqual([project.width, project.height, project.fps], [320, 180, 30]);
  assert.equal(sample.outputLayout, 'portrait');
  assert.equal(timeline.at(-1).end, 900);
  assert(timeline.every((shot, index) => index === 0 || shot.start === timeline[index - 1].end));
  assert.equal(timeline.flatMap(shot => shot.events).filter(event => event.type === 'interact').length, 1);
  assert.equal(timeline[0].events.find(event => event.id === 'button-pressed').start, 132);
});

test('导演和复核请求分别使用自己的端点、模型和认证', async () => {
  const seen = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { model } = JSON.parse(Buffer.concat(chunks));
    seen.push({ endpoint: request.url, key: request.headers.authorization, model });
    response.end(JSON.stringify({ model, choices: [{ message: { content: 'OK' } }], usage: { total_tokens: 15 } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const messages = [{ role: 'user', content: 'ok' }];
    await chat({ url: `${base}/director/v1`, key: 'test-director', model: 'director-test' }, messages);
    const answer = await chat({ url: `${base}/review/v1`, key: 'test-review', model: 'review-test' }, messages);
    assert.deepEqual(seen, [
      { endpoint: '/director/v1/chat/completions', key: 'Bearer test-director', model: 'director-test' },
      { endpoint: '/review/v1/chat/completions', key: 'Bearer test-review', model: 'review-test' },
    ]);
    assert.deepEqual(answer, { model: 'review-test', tokens: 15, text: 'OK' });
  } finally { server.close(); }
});
