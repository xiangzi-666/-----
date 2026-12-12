import { createHash, randomUUID } from 'node:crypto';
import { writeFile, unlink } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fail } from '../db.mjs';
import {
  assetCatalog,
  assetDetail,
  referenceView,
  validateAssetDescriptor,
  registerCustomAsset,
  deleteCustomAsset,
  generateCustomDescriptorDraft,
} from '../resourceMeta.mjs';

export function createResourceHelpers({ db, runtime, uuid }) {
  function resource(id) {
    return JSON.parse(db.prepare('SELECT record FROM resources WHERE id=?').get(id)?.record ?? '{}');
  }

  function saveResource(record) {
    db.prepare('INSERT INTO resources VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record')
      .run(record.id, JSON.stringify(record));
  }

  function resourceOverrides() {
    const map = new Map();
    for (const row of db.prepare('SELECT id, record FROM resources WHERE id LIKE ?').all('%@%')) {
      try { map.set(row.id, JSON.parse(row.record)); } catch { /* 忽略损坏行 */ }
    }
    return map;
  }

  async function catalog() {
    return assetCatalog({ runtimeDir: runtime, overrides: resourceOverrides() });
  }

  const references = () => db.prepare('SELECT record FROM resources WHERE id NOT LIKE ?')
    .all('%@%')
    .map(row => referenceView(JSON.parse(row.record)));

  const resources = async (include = 'production') => [
    ...await assetCatalog({ runtimeDir: runtime, include, overrides: resourceOverrides() }),
    ...references(),
  ];

  function resolveAuthorizedVoiceSample(sampleRef) {
    const id = typeof sampleRef === 'string' ? sampleRef.trim() : String(sampleRef?.id ?? '').trim();
    if (!id || !uuid.test(id)) throw fail(400, '请选择已标记授权且未归档的 WAV 音色');
    const sample = resource(id);
    if (!sample?.id || sample.suffix !== '.wav' || !sample.voiceAllowed || sample.archived) {
      throw fail(400, '请选择已标记授权且未归档的 WAV 音色');
    }
    return { id: sample.id, name: sample.name, sha256: sample.sha256 };
  }

  function validateVoiceMapSamples(voiceMap) {
    if (!voiceMap || typeof voiceMap !== 'object') return;
    for (const cfg of Object.values(voiceMap)) {
      if (cfg?.voiceSampleId) resolveAuthorizedVoiceSample(cfg.voiceSampleId);
    }
  }

  return {
    resource,
    saveResource,
    resourceOverrides,
    catalog,
    references,
    resources,
    resolveAuthorizedVoiceSample,
    validateVoiceMapSamples,
  };
}

export async function handleResourceRoutes(ctx, { method, path, payload, requestIn, response, reply }) {
  const { db, sealer, runtime, stream, readCapabilitiesSafe, resourceHelpers } = ctx;
  const { saveResource, resourceOverrides, resources } = resourceHelpers;

  if (path === '/api/engine/capabilities') {
    if (!['GET', 'HEAD'].includes(method)) throw fail(405, '仅支持 GET');
    const raw = await readCapabilitiesSafe();
    const list = Array.isArray(raw?.capabilities) ? raw.capabilities : [];
    return reply({
      available: Boolean(raw),
      schema: raw?.schema ?? null,
      contractVersion: raw?.contractVersion ?? null,
      status: raw?.status ?? null,
      verified: list.filter(item => item?.status === 'verified'),
      limited: list.filter(item => item?.status === 'limited'),
      unsupported: Array.isArray(raw?.unsupported) ? raw.unsupported : [],
      canvas: raw?.canvas ?? null,
      defaults: raw?.defaults ?? null,
      notes: Array.isArray(raw?.notes) ? raw.notes : [],
      raw,
    });
  }

  if (path === '/api/resources/custom/validate') {
    if (method !== 'POST') throw fail(405, '仅支持 POST');
    const candidate = payload?.descriptor !== undefined ? payload.descriptor : payload;
    return reply(validateAssetDescriptor(candidate));
  }

  if (path === '/api/resources/custom/draft') {
    if (method !== 'POST') throw fail(405, '仅支持 POST');
    const result = await generateCustomDescriptorDraft({
      name: payload?.name,
      kind: payload?.kind ?? 'character',
      slug: payload?.slug ?? null,
      prompt: payload?.prompt ?? '',
      db,
      sealer,
      requireModel: payload?.requireModel === true,
      modelOverride: payload?.modelOverride ?? null,
    });
    return reply(result);
  }

  if (path === '/api/resources/custom') {
    if (method !== 'POST') throw fail(405, '仅支持 POST');
    const result = await registerCustomAsset({
      runtimeDir: runtime,
      descriptor: payload?.descriptor !== undefined ? payload.descriptor : payload,
      spriteBase64: payload?.spriteBase64 ?? null,
      spriteFilename: payload?.spriteFilename ?? 'sprite.png',
      approved: payload?.approved === true,
      allowNoSprite: payload?.allowNoSprite === true,
    });
    return reply(result, 201);
  }

  if (method === 'GET' && path === '/api/resources') {
    const include = new URL(requestIn.url, 'http://localhost').searchParams.get('include') === 'all' ? 'all' : 'production';
    return reply(await resources(include));
  }

  const thumbnail = /^\/api\/thumbnails\/([a-f0-9]{64}\.png)$/.exec(path);
  if (thumbnail && ['GET', 'HEAD'].includes(method)) {
    return stream(requestIn, response, join(runtime, 'thumbnails', thumbnail[1]));
  }

  if (path === '/api/resources' && method === 'POST') {
    const input = payload;
    const suffix = extname(String(input.filename)).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.gif', '.webp', '.wav', '.mp3', '.mp4'].includes(suffix)) {
      throw fail(400, '支持 PNG、JPG、GIF、WebP、WAV、MP3 和 MP4');
    }
    const id = randomUUID();
    const bytes = Buffer.from(input.base64 ?? '', 'base64');
    if (!bytes.length) throw fail(400, '文件为空');
    await writeFile(join(runtime, 'uploads', id + suffix), bytes, { flag: 'wx' });
    const nowIso = new Date().toISOString();
    const cleanName = String(input.name ?? input.filename ?? '').trim().slice(0, 150) || String(input.filename).slice(0, 150);
    const kind = typeof input.kind === 'string' && input.kind.trim() ? input.kind.trim().slice(0, 40) : '参考文件';
    const category = typeof input.category === 'string' && input.category.trim() ? input.category.trim().slice(0, 40) : 'reference';
    const notes = typeof input.notes === 'string' ? input.notes.slice(0, 1000) : '';
    const voiceAllowed = suffix === '.wav' && Boolean(input.voiceAllowed);
    const reviewStatus = input.registerForReview ? 'pending_review' : 'unreviewed';
    const record = {
      id,
      name: cleanName,
      suffix,
      production: false,
      kind,
      category,
      notes,
      archived: false,
      voiceAllowed,
      uploaded: true,
      reviewStatus,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveResource(record);
    return reply({ ...referenceView(record), id: record.id, name: record.name, suffix: record.suffix, sha256: record.sha256 }, 201);
  }

  if (path.startsWith('/api/resources/') && path.endsWith('/register')) {
    if (method !== 'POST') throw fail(405, '仅支持 POST');
    const rawId = path.slice('/api/resources/'.length, -'/register'.length);
    const id = decodeURIComponent(rawId);
    const entry = (await resources('all')).find(item => item.id === id);
    if (!entry) throw fail(404, '素材不存在');
    if (entry.ref) {
      const err = fail(409, '生产索引资产由描述符审核管理，不支持参考资产登记');
      err.code = 'ASSET_INDEX_PROTECTED';
      throw err;
    }
    const input = payload;
    const reviewStatus = typeof input.reviewStatus === 'string' && input.reviewStatus.trim()
      ? input.reviewStatus.trim()
      : 'pending_review';
    if (!['unreviewed', 'pending_review', 'approved_reference'].includes(reviewStatus)) {
      throw fail(400, 'reviewStatus 必须为 unreviewed、pending_review 或 approved_reference');
    }
    const stored = JSON.parse(db.prepare('SELECT record FROM resources WHERE id=?').get(entry.id)?.record ?? '{}');
    const record = {
      ...stored,
      id: entry.id,
      name: input.name !== undefined ? (String(input.name).trim().slice(0, 150) || stored.name || entry.name) : (stored.name ?? entry.name),
      kind: input.kind !== undefined ? String(input.kind).trim().slice(0, 40) : (stored.kind ?? entry.kind),
      category: input.category !== undefined ? String(input.category).trim().slice(0, 40) : (stored.category ?? entry.category ?? 'reference'),
      notes: input.notes !== undefined ? String(input.notes).slice(0, 1000) : (stored.notes ?? entry.notes ?? ''),
      reviewStatus,
      updatedAt: new Date().toISOString(),
    };
    saveResource(record);
    return reply(referenceView(record));
  }

  if (path.startsWith('/api/resources/')) {
    const id = decodeURIComponent(path.slice('/api/resources/'.length));
    const entry = (await resources('all')).find(item => item.id === id);
    if (!entry) throw fail(404, '素材不存在');
    const wantMeta = new URL(requestIn.url, 'http://localhost').searchParams.get('meta') === '1';
    if (method === 'GET' && entry.suffix && !wantMeta) {
      return stream(requestIn, response, join(runtime, 'uploads', entry.id + entry.suffix));
    }
    if (method === 'GET') {
      if (entry.ref) return reply(await assetDetail({ runtimeDir: runtime, id: entry.ref, overrides: resourceOverrides() }));
      return reply(entry);
    }
    if (['POST', 'PUT', 'PATCH'].includes(method)) {
      const input = payload;
      const stored = JSON.parse(db.prepare('SELECT record FROM resources WHERE id=?').get(entry.id)?.record ?? '{}');
      const nextName = input.name !== undefined
        ? (String(input.name).trim().slice(0, 150) || stored.name || entry.name)
        : (stored.name ?? entry.name);
      const nextNotes = input.notes !== undefined
        ? String(input.notes).slice(0, 1000)
        : (stored.notes ?? entry.notes ?? '');
      const nextArchived = input.archived !== undefined
        ? Boolean(input.archived)
        : Boolean(stored.archived ?? entry.archived);
      const nextVoiceAllowed = entry.suffix === '.wav'
        ? (input.voiceAllowed !== undefined ? Boolean(input.voiceAllowed) : Boolean(stored.voiceAllowed))
        : false;
      const nextReviewStatus = !entry.ref && typeof input.reviewStatus === 'string' && ['unreviewed', 'pending_review', 'approved_reference'].includes(input.reviewStatus)
        ? input.reviewStatus
        : stored.reviewStatus;
      const record = {
        ...stored,
        id: entry.id,
        name: nextName,
        notes: nextNotes,
        archived: nextArchived,
        voiceAllowed: nextVoiceAllowed,
        kind: input.kind !== undefined ? String(input.kind).trim().slice(0, 40) : (stored.kind ?? entry.kind),
        category: input.category !== undefined ? String(input.category).trim().slice(0, 40) : (stored.category ?? entry.category),
        tags: Array.isArray(input.tags) ? input.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 40) : stored.tags,
        ...(nextReviewStatus ? { reviewStatus: nextReviewStatus } : {}),
        updatedAt: new Date().toISOString(),
      };
      saveResource(record);
      if (entry.ref) {
        return reply(await assetDetail({ runtimeDir: runtime, id: entry.ref, overrides: resourceOverrides() }));
      }
      return reply(referenceView(record));
    }
    if (method === 'DELETE') {
      const reqSearch = new URL(requestIn.url, 'http://localhost').searchParams;
      const soft = ['1', 'true'].includes(String(reqSearch.get('soft') ?? '').toLowerCase());
      if (entry.customAsset) {
        await deleteCustomAsset({ runtimeDir: runtime, id: entry.ref ?? entry.id });
        db.prepare('DELETE FROM resources WHERE id=?').run(entry.id);
        return reply({ ok: true, deleted: true, customAsset: true, id: entry.id });
      }
      if (entry.ref) {
        if (soft) {
          const stored = JSON.parse(db.prepare('SELECT record FROM resources WHERE id=?').get(entry.id)?.record ?? '{}');
          const record = {
            ...stored,
            id: entry.id,
            name: stored.name ?? entry.name,
            archived: true,
            updatedAt: new Date().toISOString(),
          };
          saveResource(record);
          return reply({ ok: true, archived: true, softDeleted: true, id: entry.id });
        }
        const err = fail(409, '资产索引条目不支持物理删除，请使用归档（archived: true）或传入 ?soft=1 移出活跃库');
        err.code = 'ASSET_INDEX_PROTECTED';
        throw err;
      }
      if (entry.suffix) {
        await unlink(join(runtime, 'uploads', entry.id + entry.suffix)).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      db.prepare('DELETE FROM resources WHERE id=?').run(entry.id);
      return reply({ ok: true, deleted: true, id: entry.id });
    }
  }

  return undefined;
}
