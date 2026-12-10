// T1-2 受控测试执行器：只在 STUDIO_TEST_PIPELINE=fake 时由 server.mjs 加载。
// 用于真实 HTTP 接口下的状态机验证（幂等、乱序、取消后迟到回调、重启恢复），不参与生产。
// 证据文件会明确标注 “fake pipeline”，不得把本执行结果当成真实渲染/评审结果。
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stages } from '../workflow.mjs';

export function createFakePipeline({ runtime }) {
  const attempts = new Map();
  return Object.fromEntries(stages.map(name => [name, async (job, signal) => {
    const key = `${job.id}:${name}`;
    const attempt = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attempt);
    const brief = String(job.input?.brief ?? '');
    const failOnce = brief.includes(`[fail:${name}]`) && attempt === 1;
    const slow = brief.includes(`[slow:${name}]`);
    await delay(slow ? 800 : (name === 'direct' ? 250 : 40), undefined, { signal });
    if (failOnce) {
      const error = Object.assign(new Error(`受控测试失败：${name} 第 ${attempt} 次`), { code: 'TEST_STAGE_FAILED', status: 422 });
      if (name === 'quality') error.review = { status: 'fail', technical_pass: false, verdict: 'fail', semantic: 'blocked', blocking: ['test_fail'], report: 'quality-review.json' };
      throw error;
    }
    if (name === 'compose') {
      await mkdir(join(runtime, 'video', 'videos'), { recursive: true });
      await writeFile(join(runtime, 'video', 'videos', `${job.id}.mp4`), Buffer.from('T1-2-FAKE-VIDEO'));
      return { output: `video/videos/${job.id}.mp4`, audio: { mix: null, verdict: 'skipped' } };
    }
    if (name === 'quality') {
      return {
        report: 'quality-review.json', evidence: 'review-evidence.json', l1: 'review-l1.json',
        verdict: 'pass', technicalPass: true, finalStatus: 'pending_human_final', gateDecision: 'human_required',
        blocking: [], semantic: 'blocked', aestheticWeighted: null,
      };
    }
    if (name === 'direct') {
      return { dsl: { dsl: 'director-dsl', project: { fps: 30 }, timeline: [{ id: 'shot-01', start: 0, end: 150, scene: 'test' }] }, tokens: 10 };
    }
    return { ok: true, stage: name, attempt };
  }]));
}
