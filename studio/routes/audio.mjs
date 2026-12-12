import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fail } from '../db.mjs';
import {
  getSupportedVoiceCapabilities, VOICE_PRESETS, TTS_DEFAULTS,
  synthesizeLine, sha256 as ttsSha256,
} from '../audio-tts.mjs';
import { listLocalAudioLibrary } from '../audio-sfx.mjs';
import { workbenchAudioSummary } from '../audio-workbench.mjs';

export async function handleAudioRoutes(ctx, { method, path, payload, response, reply }) {
  const { runtime, resolveTtsEndpoint, resourceHelpers, jobEngine } = ctx;
  const { resolveAuthorizedVoiceSample } = resourceHelpers;
  const { readJob } = jobEngine;

  if (method === 'GET' && path === '/api/audio/voices') {
    return reply(getSupportedVoiceCapabilities());
  }
  if (method === 'POST' && path === '/api/audio/preview') {
    const text = String(payload.text ?? '').trim();
    if (!text || text.length > 500) throw fail(400, '试听文本长度必须在 1 至 500 字之间');
    const preset = payload.voiceId ? VOICE_PRESETS.find(item => item.id === payload.voiceId) : null;
    const instruction = String(payload.instruction ?? preset?.instruction ?? '请以自然的普通话叙述。').trim().slice(0, 250)
      || '请以自然的普通话叙述。';
    const speedRaw = payload.speed !== undefined && payload.speed !== null && payload.speed !== ''
      ? Number(payload.speed)
      : (preset?.defaultSpeed ?? 1);
    if (!Number.isFinite(speedRaw) || speedRaw < TTS_DEFAULTS.minSpeed || speedRaw > TTS_DEFAULTS.maxSpeed) {
      throw fail(400, `语速必须在 ${TTS_DEFAULTS.minSpeed} 至 ${TTS_DEFAULTS.maxSpeed} 之间`);
    }
    const speed = Number(speedRaw.toFixed(3));
    const { url: ttsUrl, model: ttsModel } = resolveTtsEndpoint();
    if (!ttsUrl) throw fail(503, 'TTS 配音服务未配置，请先配置 STUDIO_TTS 或系统设置中的配音节点');

    let referenceBuffer = null;
    let referenceHash = '';
    if (payload.voiceSampleId) {
      const sample = resolveAuthorizedVoiceSample(payload.voiceSampleId);
      referenceBuffer = await readFile(join(runtime, 'uploads', `${sample.id}.wav`)).catch(err => {
        if (err.code === 'ENOENT') throw fail(404, `授权音色样本文件 ${sample.id}.wav 不存在`);
        throw err;
      });
      referenceHash = ttsSha256(referenceBuffer);
    }

    const cacheDir = join(runtime, 'video', 'audio', 'cache');
    let synth;
    try {
      synth = await synthesizeLine({
        url: ttsUrl,
        text,
        instruction,
        speed,
        model: ttsModel,
        reference: referenceBuffer,
        referenceHash,
        cacheDir,
        retries: 0,
      });
    } catch (error) {
      const msg = String(error?.message ?? error);
      const isUnreachable = /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|TimeoutError|abort/i.test(msg);
      const err = fail(isUnreachable ? 503 : 502, `音色试听失败：${msg}`);
      err.code = isUnreachable ? 'TTS_UNAVAILABLE' : 'TTS_ERROR';
      throw err;
    }
    if (payload.format === 'wav') {
      response.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': synth.buffer.length,
        'X-Audio-Duration': String(synth.duration),
        'X-Audio-Sample-Rate': String(synth.rate),
        'Cache-Control': 'no-store',
      });
      return response.end(synth.buffer);
    }
    return reply({
      ok: true,
      durationSec: synth.duration,
      sampleRate: synth.rate,
      bytes: synth.buffer.length,
      mime: 'audio/wav',
      audioBase64: synth.buffer.toString('base64'),
      fromCache: synth.fromCache,
      model: synth.model,
    });
  }
  if (method === 'GET' && path === '/api/audio/library') {
    return reply({ items: await listLocalAudioLibrary(join(runtime, 'video')) });
  }
  const audioJobMatch = /^\/api\/audio\/jobs\/([a-f0-9-]{36})$/.exec(path);
  if (audioJobMatch && method === 'GET') {
    const job = readJob(audioJobMatch[1]);
    if (!job) return reply({ error: '任务不存在' }, 404);
    const summary = await workbenchAudioSummary(join(runtime, 'jobs', job.id));
    return reply({ jobId: job.id, audio: summary, voices: getSupportedVoiceCapabilities() });
  }

  return undefined;
}
