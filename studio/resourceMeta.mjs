import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * 素材适配层（AST-01 / UI-05 / D-08）。
 *
 * 目标：让列表与详情都能回答「这是谁做的、能不能用、能做什么动作、哈希是否一致、
 * 预览在哪、审没审过」。规则：
 * 1. 只写能核对的来源：asset-descriptor/1 的 provenance 原样透出并标 declared（作者声明），
 *    不替资产编造授权方；描述符文件哈希现场重算，用于核对索引记录。
 * 2. 缺失就明说：没有许可字段、没有审核时间、没有描述符，都进 legacy.missing，不用空字符串冒充。
 * 3. 旧记录兼容：id / name / kind / production / sha256 / thumbnail / archived / suffix 保持原语义，
 *    前端现有引用不改也不会断。
 */

const KIND_LABELS = {
  character: '角色', action: '动作', prop: '道具', scene: '场景',
  effect: '特效', expression: '表情', actor: '演员', reference: '参考文件',
};

const DESCRIPTOR_LIMIT = 1024 * 1024;

export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export async function loadAssetIndex(runtimeDir) {
  const bytes = await readFile(join(runtimeDir, 'asset-index.json')).catch(error => {
    if (error.code === 'ENOENT') return Buffer.from('{}');
    throw error;
  });
  return JSON.parse(bytes.toString('utf8'));
}

function indexEntryRef(item) {
  return item?.ref ?? `${item?.asset_id ?? ''}@${item?.version ?? ''}`;
}

/**
 * 素材索引里记录的是宿主绝对路径；制作台跑在容器里时这类路径不可读。
 * 配置了 STUDIO_ASSET_ROOT（容器内挂载点）时，按 "…/assets/…" 之后的部分重定位，
 * 只做路径换算，不编造描述符内容。
 */
function relocate(path) {
  const root = (process.env.STUDIO_ASSET_ROOT ?? '').trim();
  if (!root || !path) return null;
  const tail = path.replaceAll('\\', '/').split('/assets/')[1];
  if (!tail) return null;
  return join(root, tail);
}

/** 读描述符：可读则解析并重算哈希，不可读只报状态，不猜内容。 */
async function loadDescriptor(path) {
  if (!path) return { state: 'missing', path: null, error: null, json: null, sha256: null, size: null };
  if (!/\.json$/i.test(path)) return { state: 'unreadable', path, error: '描述符路径不是 JSON', json: null, sha256: null, size: null };
  const candidates = [path, relocate(path)].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      if (!info.isFile()) continue;
      if (info.size > DESCRIPTOR_LIMIT) return { state: 'unreadable', path, error: `描述符超过 ${DESCRIPTOR_LIMIT} 字节`, json: null, sha256: null, size: info.size };
      const bytes = await readFile(candidate);
      return { state: 'loaded', path, error: null, json: JSON.parse(bytes.toString('utf8')), sha256: sha256(bytes), size: info.size };
    } catch (error) {
      if (candidate === candidates.at(-1)) {
        return { state: 'unreadable', path, error: `${error.code ?? ''} ${error.message ?? error}`.trim(), json: null, sha256: null, size: null };
      }
    }
  }
  return { state: 'unreadable', path, error: '描述符不可读', json: null, sha256: null, size: null };
}

const NON_EXECUTABLE_KINDS = new Set(['effect', 'expression']);

function availabilityOf(item) {
  const kind = item.kind ?? String(indexEntryRef(item) ?? '').split('/')[0];
  if (item.archived) return { state: 'archived', productionEligible: false, canUseInProduction: false, executable: false, reasons: ['已归档'] };
  if (item.quarantined) {
    return {
      state: 'quarantined', productionEligible: false, canUseInProduction: false, executable: false,
      reasons: item.exclusion_reasons ?? [item.production_block_reason ?? '已隔离'],
    };
  }
  if (item.production_eligible && item.descriptor_status === 'approved') {
    if (NON_EXECUTABLE_KINDS.has(kind)) {
      return {
        state: 'non_executable', productionEligible: true, canUseInProduction: false, executable: false,
        reasons: [`${kind} 类资产尚未接入 Godot/dslcompiler 实例层播放，禁止导演方案调用`],
      };
    }
    return { state: 'production', productionEligible: true, canUseInProduction: true, executable: true, reasons: [] };
  }
  if (item.descriptor_missing) {
    return { state: 'missing_descriptor', productionEligible: false, canUseInProduction: false, executable: false, reasons: ['缺少 asset-descriptor/1，不能被 DSL/IR 引用'] };
  }
  if (item.descriptor_status && item.descriptor_status !== 'approved') {
    return { state: 'pending_review', productionEligible: false, canUseInProduction: false, executable: false, reasons: [`描述符状态 ${item.descriptor_status}，只有 approved 可进生产`] };
  }
  return {
    state: 'excluded', productionEligible: false, canUseInProduction: false, executable: false,
    reasons: item.exclusion_reasons ?? [item.production_block_reason ?? '未通过生产索引'],
  };
}

function sourceOf(item, descriptor) {
  const provenance = descriptor?.state === 'loaded' ? descriptor.json?.provenance : null;
  if (provenance?.source) {
    return {
      state: 'recorded',
      declaredBy: 'asset-descriptor/1 provenance',
      text: String(provenance.source).slice(0, 400),
      legacyRef: provenance.legacy_ref ?? null,
      createdAt: provenance.created_at ?? null,
      migratedBy: provenance.migrated_by ?? null,
      notes: provenance.notes ? String(provenance.notes).slice(0, 600) : null,
      verified: false,
      verifyNote: '来源由描述符作者声明，未经第三方核对；核对方式是追到产出脚本或作者记录',
    };
  }
  return {
    state: 'missing',
    declaredBy: null,
    text: null,
    verified: false,
    note: descriptor?.state === 'loaded' ? '描述符没有 provenance.source' : '没有可读的描述符，来源不可追溯',
  };
}

function licenseOf(descriptor) {
  const license = descriptor?.state === 'loaded' ? descriptor.json?.license : null;
  if (license) {
    return { state: 'recorded', spdx: license.spdx ?? null, text: license.text ?? null, allowedUses: license.allowed_uses ?? null, note: null };
  }
  return {
    state: 'missing', spdx: null, text: null, allowedUses: null,
    note: descriptor?.state === 'loaded'
      ? 'asset-descriptor/1 没有许可字段（schema additionalProperties:false），许可需在外部授权台账登记'
      : '没有可读的描述符，许可未知',
  };
}

function actionsOf(descriptor) {
  if (descriptor?.state !== 'loaded') return [];
  const actions = Array.isArray(descriptor.json?.actions) ? descriptor.json.actions : [];
  return actions.map(action => ({
    id: action.id,
    name: action.display_name ?? action.id,
    frames: Number(action.frames ?? action.clip?.frame_count ?? 0) || null,
    fps: Number(action.fps ?? 30),
    loop: Boolean(action.loop),
    contactFrame: action.contact_frame ?? null,
    startState: action.start_state ?? null,
    endState: action.end_state ?? null,
    postures: action.requirements?.postures ?? [],
    facing: action.requirements?.facing?.mode ?? 'any',
    sheet: action.clip?.sheet_png ?? null,
  }));
}

function statesOf(descriptor) {
  if (descriptor?.state !== 'loaded') return [];
  const states = descriptor.json?.prop?.states;
  if (Array.isArray(states)) return states.map(state => (typeof state === 'string' ? state : state?.id)).filter(Boolean);
  return [];
}

function interactionOf(item, descriptor) {
  if (item.interaction) {
    return {
      capable: item.interaction.capable, known: Boolean(item.interaction.known),
      basis: item.interaction.basis ?? null, issues: item.interaction.issues ?? [],
      evidence: item.interaction.evidence ?? {},
    };
  }
  if (descriptor?.state === 'loaded') {
    const points = descriptor.json?.prop?.interaction_points ?? [];
    const actions = descriptor.json?.actions ?? [];
    return {
      capable: Boolean(points.length || actions.some(action => action.contact_frame !== null && action.contact_frame !== undefined)),
      known: true,
      basis: points.length ? 'prop.interaction_points' : 'character.actions[].contact_frame',
      issues: [],
      evidence: { points: points.map(point => point.id), actions: actions.filter(action => action.contact_frame != null).map(action => ({ id: action.id, contactFrame: action.contact_frame })) },
    };
  }
  return { capable: null, known: false, basis: null, issues: ['没有描述符，无法判定交互能力'], evidence: {} };
}

function reviewOf(item, descriptor) {
  const status = descriptor?.state === 'loaded' ? descriptor.json?.status : item.descriptor_status;
  return {
    state: status ?? 'unknown',
    approved: status === 'approved',
    reviewedAt: descriptor?.json?.reviewed_at ?? null,
    reviewer: descriptor?.json?.reviewer ?? null,
    basis: status ? 'asset-descriptor/1 status' : '索引未记录描述符状态',
    note: status === 'approved' ? '描述符状态为 approved；审核时间与审核人未在契约中记录' : null,
  };
}

function compatibilityOf(descriptor) {
  if (descriptor?.state !== 'loaded') return { state: 'unknown', canvas: null, anchor: null, bounds: null, facing: null, issues: ['没有可读描述符，无法校验比例/锚点/色板'] };
  const json = descriptor.json;
  const issues = [];
  if (!json.canvas?.width || !json.canvas?.height) issues.push('缺少画布尺寸');
  if (!json.origin?.anchor) issues.push('缺少锚点定义');
  if (!json.bounds) issues.push('缺少 bounds');
  const bounds = json.bounds;
  if (bounds && !(bounds.left < bounds.right && bounds.top < bounds.bottom)) issues.push('bounds 反向或为空');
  if (json.canvas?.pixels_per_unit && json.canvas.pixels_per_unit !== 1) issues.push('pixels_per_unit 不等于冻结值 1');
  return {
    state: issues.length ? 'issues' : 'ok',
    canvas: json.canvas ?? null,
    anchor: json.origin ?? null,
    bounds: bounds ?? null,
    facing: json.facing ?? null,
    issues,
  };
}

function previewOf(item, descriptor) {
  const thumbnail = /^[a-f0-9]{64}$/.test(item.content_hash ?? '') ? `/api/thumbnails/${item.content_hash}.png` : null;
  const clip = descriptor?.state === 'loaded' ? descriptor.json?.actions?.[0]?.clip : null;
  return {
    thumbnail,
    url: thumbnail,
    sheet: item.sheet_png ?? clip?.sheet_png ?? null,
    frames: Number(item.frames ?? clip?.frame_count ?? 0) || null,
    fps: Number(descriptor?.json?.fps ?? 30),
    durations: item.durations_ms ?? null,
    note: thumbnail ? null : '没有内容哈希，无法生成缩略图',
  };
}

function resolveOverride(overrides, ref, item) {
  if (!overrides) return null;
  if (overrides instanceof Map) {
    return overrides.get(ref) ?? (item?.asset_id ? overrides.get(item.asset_id) : null) ?? null;
  }
  if (typeof overrides === 'object') {
    return overrides[ref] ?? (item?.asset_id ? overrides[item.asset_id] : null) ?? null;
  }
  return null;
}

/** 索引条目 → 列表/详情视图。 */
export async function assetView(item, { descriptor, override = null } = {}) {
  const ref = indexEntryRef(item);
  const loaded = descriptor ?? await loadDescriptor(item.descriptor_path);
  const kind = item.kind ?? String(ref).split('/')[0];
  const archived = override?.archived !== undefined ? Boolean(override.archived) : Boolean(item.archived);
  const availability = availabilityOf({ ...item, archived });
  const hash = {
    content: item.content_hash ?? null,
    descriptor: item.descriptor_sha256 ?? null,
    algorithm: 'sha256',
    descriptorVerified: loaded.state === 'loaded' && item.descriptor_sha256 ? loaded.sha256 === item.descriptor_sha256 : null,
    descriptorSize: loaded.size,
  };
  const actions = actionsOf(loaded);
  const states = statesOf(loaded);
  const preview = previewOf(item, loaded);
  const missing = [];
  if (!item.content_hash) missing.push('hash.content');
  if (loaded.state !== 'loaded') missing.push('descriptor');
  if (!loaded.json?.provenance?.source && loaded.state === 'loaded') missing.push('source.text');
  missing.push('license');
  if (!loaded.json?.reviewed_at) missing.push('review.reviewedAt');
  if (!loaded.json?.reviewer) missing.push('review.reviewer');
  if (loaded.state === 'loaded' && !item.descriptor_sha256) missing.push('hash.descriptor');

  const baseName = item.display_name || loaded.json?.display_name || String(ref).split('@')[0].split('/').pop() || ref;
  const baseDisplayName = item.display_name ?? loaded.json?.display_name ?? null;
  const overrideName = typeof override?.name === 'string' && override.name.trim() ? override.name.trim() : null;
  const notes = typeof override?.notes === 'string' ? override.notes : (item.notes ?? '');
  const tags = Array.isArray(override?.tags) ? override.tags : (loaded.json?.tags ?? []);

  return {
    id: ref,
    ref,
    name: overrideName || baseName,
    displayName: overrideName ?? baseDisplayName,
    kind,
    kindLabel: KIND_LABELS[kind] ?? kind,
    category: kind,
    version: item.version ?? null,
    versionLabel: item.version === undefined || item.version === null ? null : String(item.version),
    production: availability.canUseInProduction,
    executable: availability.executable ?? availability.canUseInProduction,
    archived,
    notes,
    sha256: hash.content,
    thumbnail: preview.thumbnail,
    availability,
    source: sourceOf(item, loaded),
    license: licenseOf(loaded),
    hash,
    preview,
    actions,
    states,
    interaction: interactionOf(item, loaded),
    review: reviewOf(item, loaded),
    compatibility: compatibilityOf(loaded),
    tags,
    updatedAt: override?.updatedAt ?? null,
    descriptor: {
      state: loaded.state,
      path: loaded.path,
      error: loaded.error,
      schema: loaded.json?.schema ?? null,
    },
    // 交付溯源：交付目录里的 v1 目录可能承载 registry 的 v2 bundle（内容一致、标签滞后）。
    // 不改写已冻结的 @1 引用，只把真实 bundle 与偏差显式标出来，避免「登记版本」被误读。
    provenance: item.bundle_id || item.registry_version
      ? {
        bundleId: item.bundle_id ?? null,
        registryVersion: item.registry_version ?? null,
        labelVersion: item.version ?? null,
        versionDrift: item.registry_version != null && item.version != null && Number(item.registry_version) !== Number(item.version),
        note: item.registry_version != null && Number(item.registry_version) !== Number(item.version)
          ? `交付目录按 v${item.version} 登记，实际内容来自 registry v${item.registry_version}（bundle ${item.bundle_id ?? '未知'}）；内容哈希与文件一致。`
          : null,
      }
      : null,
    legacy: {
      missing,
      note: missing.length ? `缺少 ${missing.join('、')}：按现有证据不填充` : null,
    },
  };
}

/** 上传/参考文件记录 → 同一套字段，缺什么写什么。 */
export function referenceView(record) {
  const kind = record.kind ?? 'reference';
  const reviewStatus = record.reviewStatus ?? 'unreviewed';
  const missing = ['source', 'license'];
  if (reviewStatus === 'unreviewed') missing.push('review.state');
  if (!record.sha256) missing.push('hash.content');
  return {
    id: record.id,
    ref: null,
    name: record.name,
    displayName: record.name,
    kind,
    kindLabel: KIND_LABELS[kind] ?? kind,
    category: record.category ?? 'reference',
    version: null,
    versionLabel: null,
    production: false,
    executable: false,
    archived: Boolean(record.archived),
    uploaded: Boolean(record.uploaded),
    reviewStatus,
    sha256: record.sha256 ?? null,
    thumbnail: null,
    availability: {
      state: record.archived ? 'archived' : 'reference',
      productionEligible: false, canUseInProduction: false, executable: false,
      reasons: record.archived ? ['已归档'] : ['参考文件不进入生产素材链'],
    },
    source: { state: 'missing', declaredBy: null, text: null, verified: false, note: '上传文件没有登记来源' },
    license: { state: 'missing', spdx: null, text: null, allowedUses: null, note: '上传文件没有登记许可' },
    hash: { content: record.sha256 ?? null, descriptor: null, algorithm: 'sha256', descriptorVerified: null },
    preview: {
      thumbnail: null,
      url: `/api/resources/${encodeURIComponent(record.id)}`,
      sheet: null, frames: null, fps: null, durations: null,
      note: /^\.(png|jpe?g|gif|webp|mp4)$/i.test(record.suffix ?? '') ? '按原始文件预览' : '该类型不支持预览',
    },
    actions: [],
    states: [],
    interaction: { capable: null, known: false, basis: null, issues: ['参考文件没有交互定义'], evidence: {} },
    review: {
      state: reviewStatus,
      approved: reviewStatus === 'approved_reference',
      reviewedAt: record.reviewedAt ?? null,
      reviewer: record.reviewer ?? null,
      basis: reviewStatus === 'unreviewed' ? '工作台未记录审核' : '工作台参考资产登记',
      note: null,
    },
    compatibility: { state: 'unknown', canvas: null, anchor: null, bounds: null, facing: null, issues: ['没有 asset-descriptor/1'] },
    tags: Array.isArray(record.tags) ? record.tags : [],
    descriptor: { state: 'none', path: null, error: null, schema: null },
    notes: record.notes ?? '',
    voiceAllowed: Boolean(record.voiceAllowed),
    suffix: record.suffix ?? null,
    createdAt: record.createdAt ?? null,
    updatedAt: record.updatedAt ?? null,
    legacy: { missing, note: missing.length ? `缺少 ${missing.join('、')}：按现有证据不填充` : null },
  };
}

/**
 * 生产素材目录：默认只给可进生产的条目（与原 catalog() 行为一致），
 * include='all' 时连被排除的存量一起列出，并带排除原因。
 */
export async function assetCatalog({ runtimeDir, include = 'production', overrides = null } = {}) {
  const index = await loadAssetIndex(runtimeDir);
  const entries = Object.values(index.assets ?? {});
  const usable = entries.filter(item => {
    const ref = indexEntryRef(item);
    if (!ref) return false;
    const ov = resolveOverride(overrides, ref, item);
    const isArchived = ov?.archived !== undefined ? Boolean(ov.archived) : Boolean(item.archived);
    if (isArchived) return false;
    return item.production_eligible && item.descriptor_path && item.descriptor_status === 'approved' && !item.quarantined;
  });
  const chosen = include === 'all' ? entries.filter(item => indexEntryRef(item)) : usable;
  const views = [];
  for (const item of chosen) {
    const ref = indexEntryRef(item);
    views.push(await assetView(item, { override: resolveOverride(overrides, ref, item) }));
  }
  return views;
}

/** 详情：按 ref 或 id 找一条，附带描述符原文摘录。 */
export async function assetDetail({ runtimeDir, id, overrides = null }) {
  const index = await loadAssetIndex(runtimeDir);
  const entries = Object.values(index.assets ?? {});
  const item = entries.find(entry => indexEntryRef(entry) === id || entry.asset_id === id);
  if (!item) return null;
  const descriptor = await loadDescriptor(item.descriptor_path);
  const ref = indexEntryRef(item);
  const view = await assetView(item, { descriptor, override: resolveOverride(overrides, ref, item) });
  return {
    ...view,
    descriptorExcerpt: descriptor.state === 'loaded' ? {
      schema: descriptor.json.schema,
      assetId: descriptor.json.asset_id,
      version: descriptor.json.version,
      kind: descriptor.json.kind,
      status: descriptor.json.status,
      canvas: descriptor.json.canvas,
      origin: descriptor.json.origin,
      bounds: descriptor.json.bounds,
      facing: descriptor.json.facing,
      contactPoints: descriptor.json.contact_points ?? null,
      propPoints: descriptor.json.prop?.interaction_points ?? null,
      scene: descriptor.json.scene ?? null,
      provenance: descriptor.json.provenance ?? null,
      actions: descriptor.json.actions ?? null,
      tags: descriptor.json.tags ?? [],
    } : null,
    index: {
      availableVersions: item.available_versions ?? [],
      current: item.current ?? null,
      catalogSource: item.catalog_table_source ?? null,
      descriptorStatus: item.descriptor_status ?? null,
      exclusionReasons: item.exclusion_reasons ?? [],
    },
  };
}
