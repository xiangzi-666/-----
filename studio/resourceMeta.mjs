import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { resolveAgentConfig } from './models.mjs';
import { chat } from './pipeline.mjs';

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

export async function loadCustomAssetCatalog(runtimeDir) {
  if (!runtimeDir) return { schema: 'custom-asset-catalog/1', assets: {} };
  const bytes = await readFile(join(runtimeDir, 'custom-assets', 'catalog.json')).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!bytes) return { schema: 'custom-asset-catalog/1', assets: {} };
  const parsed = JSON.parse(bytes.toString('utf8'));
  return {
    schema: parsed?.schema ?? 'custom-asset-catalog/1',
    updated_at: parsed?.updated_at ?? null,
    assets: parsed?.assets && typeof parsed.assets === 'object' ? parsed.assets : {},
  };
}

export async function loadAssetIndex(runtimeDir) {
  const bytes = await readFile(join(runtimeDir, 'asset-index.json')).catch(error => {
    if (error.code === 'ENOENT') return Buffer.from('{}');
    throw error;
  });
  const base = JSON.parse(bytes.toString('utf8'));
  const custom = await loadCustomAssetCatalog(runtimeDir);
  const customEntries = Object.entries(custom.assets ?? {});
  if (!customEntries.length) return base;
  return {
    ...base,
    assets: {
      ...(custom.assets ?? {}),
      ...(base.assets && typeof base.assets === 'object' ? base.assets : {}),
    },
  };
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
    customAsset: Boolean(item.custom_asset),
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

const CUSTOM_KINDS = ['character', 'scene', 'prop'];
const ASSET_ID_RE = /^(character|scene|prop)\/[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_FACING = new Set(['left', 'right']);

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * 校验 asset-descriptor/1 描述符结构与引擎硬约束。
 * 返回 { ok, errors, warnings, normalized }。
 */
export function validateAssetDescriptor(descriptor) {
  const errors = [];
  const warnings = [];
  let input = descriptor;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      return { ok: false, errors: ['描述符不是合法 JSON'], warnings: [], normalized: null };
    }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['描述符必须是 JSON 对象'], warnings: [], normalized: null };
  }

  if (input.schema !== 'asset-descriptor/1') {
    errors.push(`schema 必须为 "asset-descriptor/1"，当前为 ${JSON.stringify(input.schema ?? null)}`);
  }

  const kind = typeof input.kind === 'string' ? input.kind.trim() : '';
  if (!CUSTOM_KINDS.includes(kind)) {
    errors.push(`kind 必须为 character、scene 或 prop，当前为 ${JSON.stringify(input.kind ?? null)}`);
  }

  const assetId = typeof input.asset_id === 'string' ? input.asset_id.trim() : '';
  if (!ASSET_ID_RE.test(assetId)) {
    errors.push('asset_id 必须形如 character/<slug>、scene/<slug> 或 prop/<slug>（仅小写字母、数字、_、-）');
  } else if (CUSTOM_KINDS.includes(kind) && assetId.split('/')[0] !== kind) {
    errors.push(`asset_id 前缀（${assetId.split('/')[0]}）必须与 kind（${kind}）一致`);
  }

  const version = input.version;
  if (!Number.isInteger(version) || version < 1) {
    errors.push('version 必须为正整数（>= 1）');
  }

  const displayName = typeof input.display_name === 'string' ? input.display_name.trim() : '';
  if (!displayName) {
    errors.push('display_name 不能为空');
  }

  const canvas = input.canvas;
  if (!canvas || typeof canvas !== 'object' || Array.isArray(canvas)) {
    errors.push('缺少 canvas 对象（需包含 width、height）');
  } else {
    if (!isFiniteNumber(canvas.width) || canvas.width <= 0) errors.push('canvas.width 必须为正数');
    if (!isFiniteNumber(canvas.height) || canvas.height <= 0) errors.push('canvas.height 必须为正数');
    if (canvas.pixels_per_unit !== undefined && canvas.pixels_per_unit !== 1) {
      warnings.push('canvas.pixels_per_unit 建议保持冻结值 1');
    }
    if (kind === 'scene' && (canvas.width !== 320 || canvas.height !== 180)) {
      warnings.push('Godot 逻辑场景画布默认锁定 320×180');
    }
  }

  const origin = input.origin;
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) {
    errors.push('缺少 origin 对象（需包含 anchor 与 local）');
  } else {
    if (typeof origin.anchor !== 'string' || !origin.anchor.trim()) {
      errors.push('origin.anchor 不能为空');
    }
    if (!Array.isArray(origin.local) || origin.local.length !== 2 || !origin.local.every(isFiniteNumber)) {
      errors.push('origin.local 必须为长度为 2 的数值数组 [x, y]');
    }
  }

  const bounds = input.bounds;
  if (!bounds || typeof bounds !== 'object' || Array.isArray(bounds)) {
    errors.push('缺少 bounds 对象（需包含 left、top、right、bottom）');
  } else {
    const keys = ['left', 'top', 'right', 'bottom'];
    const allNumbers = keys.every(k => isFiniteNumber(bounds[k]));
    if (!allNumbers) {
      errors.push('bounds.left / top / right / bottom 必须均为有限数值');
    } else {
      if (!(bounds.left < bounds.right)) errors.push('bounds.left 必须小于 bounds.right');
      if (!(bounds.top < bounds.bottom)) errors.push('bounds.top 必须小于 bounds.bottom');
    }
  }

  const facing = input.facing;
  if (!facing || typeof facing !== 'object' || Array.isArray(facing)) {
    errors.push('缺少 facing 对象（需包含 default 与 supported）');
  } else {
    if (!VALID_FACING.has(facing.default)) {
      errors.push('facing.default 必须为 "left" 或 "right"');
    }
    if (!Array.isArray(facing.supported) || !facing.supported.length || !facing.supported.every(v => VALID_FACING.has(v))) {
      errors.push('facing.supported 必须为非空数组，元素仅限 "left" 或 "right"');
    }
  }

  if (kind === 'character') {
    if (!Array.isArray(input.actions) || !input.actions.length) {
      errors.push('character 资产必须包含非空 actions[] 动作定义');
    } else {
      input.actions.forEach((act, idx) => {
        if (!act || typeof act !== 'object') {
          errors.push(`actions[${idx}] 必须是对象`);
          return;
        }
        if (typeof act.id !== 'string' || !act.id.trim()) {
          errors.push(`actions[${idx}].id 不能为空`);
        }
        if (act.frames !== undefined && (!Number.isInteger(act.frames) || act.frames < 1)) {
          errors.push(`actions[${idx}].frames 必须为正整数`);
        }
        if (act.fps !== undefined && act.fps !== 30) {
          warnings.push(`actions[${idx}].fps 建议为引擎冻结帧率 30`);
        }
      });
    }
  }

  if (kind === 'scene') {
    const sc = input.scene;
    if (!sc || typeof sc !== 'object' || Array.isArray(sc)) {
      errors.push('scene 资产必须包含 scene 对象（ground_y、walk_bounds）');
    } else {
      if (!isFiniteNumber(sc.ground_y)) {
        errors.push('scene.ground_y 必须为有限数值');
      }
      if (!sc.walk_bounds || typeof sc.walk_bounds !== 'object'
        || !isFiniteNumber(sc.walk_bounds.left) || !isFiniteNumber(sc.walk_bounds.right)
        || !(sc.walk_bounds.left < sc.walk_bounds.right)) {
        errors.push('scene.walk_bounds 必须包含 left < right 的有限数值');
      }
    }
  }

  const normalized = errors.length === 0 ? {
    ...input,
    schema: 'asset-descriptor/1',
    asset_id: assetId,
    version,
    kind,
    display_name: displayName.slice(0, 150),
    status: typeof input.status === 'string' && input.status.trim() ? input.status.trim() : 'pending_review',
    tags: Array.isArray(input.tags) ? input.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 40) : [],
    canvas: {
      pixels_per_unit: 1,
      scale: 1,
      ...canvas,
      width: Number(canvas.width),
      height: Number(canvas.height),
    },
    origin: {
      anchor: origin.anchor.trim(),
      local: [Number(origin.local[0]), Number(origin.local[1])],
    },
    bounds: {
      left: Number(bounds.left),
      top: Number(bounds.top),
      right: Number(bounds.right),
      bottom: Number(bounds.bottom),
    },
    facing: {
      mirror: facing.mirror !== undefined ? Boolean(facing.mirror) : true,
      ...facing,
      default: facing.default,
      supported: [...new Set(facing.supported)],
    },
    ...(input.rig !== undefined ? { rig: input.rig } : {}),
    ...(kind === 'character' ? {
      ...(Array.isArray(input.foot_anchor) && input.foot_anchor.length === 2 && input.foot_anchor.every(isFiniteNumber)
        ? { foot_anchor: [Number(input.foot_anchor[0]), Number(input.foot_anchor[1])] }
        : {}),
      ...(typeof input.default_action === 'string' && input.default_action.trim()
        ? { default_action: input.default_action.trim() }
        : {}),
      ...(input.contact_points && typeof input.contact_points === 'object' && !Array.isArray(input.contact_points)
        ? { contact_points: input.contact_points }
        : {}),
      actions: input.actions.map(act => ({
        fps: 30,
        loop: true,
        ...act,
        id: act.id.trim(),
        display_name: (typeof act.display_name === 'string' && act.display_name.trim()) ? act.display_name.trim() : act.id.trim(),
        frames: Number.isInteger(act.frames) ? act.frames : 16,
      })),
    } : {}),
    ...(kind === 'scene' ? {
      scene: {
        obstacles: [],
        ...input.scene,
        ...(input.scene.stage && typeof input.scene.stage === 'object'
          ? {
            stage: {
              ...input.scene.stage,
              ...(isFiniteNumber(input.scene.stage.width) ? { width: Number(input.scene.stage.width) } : {}),
              ...(isFiniteNumber(input.scene.stage.height) ? { height: Number(input.scene.stage.height) } : {}),
            },
          }
          : {}),
        ...(input.scene.backdrop && typeof input.scene.backdrop === 'object'
          ? { backdrop: { ...input.scene.backdrop } }
          : {}),
        ground_y: Number(input.scene.ground_y),
        walk_bounds: {
          left: Number(input.scene.walk_bounds.left),
          right: Number(input.scene.walk_bounds.right),
        },
      },
    } : {}),
    ...(kind === 'prop' && input.prop && typeof input.prop === 'object' && !Array.isArray(input.prop) ? {
      prop: {
        ...input.prop,
        ...(Array.isArray(input.prop.interaction_points) ? { interaction_points: input.prop.interaction_points } : {}),
        ...(Array.isArray(input.prop.interaction_types) ? { interaction_types: input.prop.interaction_types } : {}),
        ...(Array.isArray(input.prop.states) ? { states: input.prop.states } : {}),
      },
    } : {}),
  } : null;

  return { ok: errors.length === 0, errors, warnings, normalized };
}

function descriptorError(status, code, message, extra = {}) {
  return Object.assign(new Error(message), { status, code, ...extra });
}

const customCatalogLocks = new Map();

async function withCustomCatalogLock(runtimeDir, task) {
  const lockKey = resolve(runtimeDir);
  const previous = customCatalogLocks.get(lockKey) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(() => task());
  customCatalogLocks.set(lockKey, current);
  try {
    return await current;
  } finally {
    if (customCatalogLocks.get(lockKey) === current) {
      customCatalogLocks.delete(lockKey);
    }
  }
}

function parsePngSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return width > 0 && height > 0 ? [width, height] : null;
}

function parseSheetJsonInput(sheetJson) {
  if (sheetJson === null || sheetJson === undefined) return null;
  if (typeof sheetJson === 'object' && !Buffer.isBuffer(sheetJson) && !Array.isArray(sheetJson)) {
    return sheetJson;
  }
  const rawText = Buffer.isBuffer(sheetJson)
    ? sheetJson.toString('utf8')
    : String(sheetJson).trim();
  if (!rawText) return null;
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    try {
      const cleaned = rawText.replace(/^data:application\/json;base64,/i, '').replace(/^data:[^;]+;base64,/i, '');
      const decoded = Buffer.from(cleaned, 'base64').toString('utf8');
      const parsed = JSON.parse(decoded);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

function buildFrameDurations(totalFrames, frameCount) {
  const count = Math.max(1, Number(frameCount) || 1);
  const total = Math.max(count, Number.isInteger(totalFrames) ? totalFrames : count);
  const base = Math.floor(total / count);
  const rem = total % count;
  return Array.from({ length: count }, (_, i) => base + (i < rem ? 1 : 0));
}

/**
 * 将校验后的自定义 asset-descriptor/1 与可选精灵图注册到 runtimeDir/custom-assets/。
 * 不改动内置 asset-index.json，只在 custom-assets/catalog.json 维护自定义条目。
 */
export async function registerCustomAsset({
  runtimeDir,
  descriptor,
  spriteBase64 = null,
  spriteFilename = 'sprite.png',
  sheetJson = null,
  approved = false,
  allowNoSprite = false,
} = {}) {
  if (!runtimeDir) throw descriptorError(500, 'RUNTIME_DIR_REQUIRED', '缺少 runtimeDir');
  const validation = validateAssetDescriptor(descriptor);
  if (!validation.ok) {
    throw descriptorError(
      400,
      'INVALID_ASSET_DESCRIPTOR',
      `自定义资产描述符校验失败：${validation.errors.join('；')}`,
      { errors: validation.errors, warnings: validation.warnings },
    );
  }
  const normalized = validation.normalized;
  let spriteBuffer = null;
  let spriteExt = '.png';
  if (typeof spriteBase64 === 'string' && spriteBase64.trim()) {
    const cleaned = spriteBase64.trim().replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
    spriteBuffer = Buffer.from(cleaned, 'base64');
    if (!spriteBuffer.length) {
      throw descriptorError(400, 'INVALID_SPRITE', '精灵图内容为空');
    }
    if (spriteBuffer.length > 8 * 1024 * 1024) {
      throw descriptorError(413, 'SPRITE_TOO_LARGE', '精灵图大小不能超过 8 MiB');
    }
    const ext = extname(String(spriteFilename || 'sprite.png')).toLowerCase();
    if (ext && !['.png', '.webp'].includes(ext)) {
      throw descriptorError(400, 'INVALID_SPRITE_FORMAT', '精灵图仅支持 PNG 或 WebP 格式');
    }
    spriteExt = ext || '.png';
  }

  const isApproved = approved === true;
  if (isApproved && !spriteBuffer && allowNoSprite !== true) {
    throw descriptorError(
      400,
      'SPRITE_REQUIRED',
      '批准自定义资产进入生产需要上传 PNG/WebP 精灵图，或显式设置 allowNoSprite=true',
    );
  }

  return withCustomCatalogLock(runtimeDir, async () => {
    const nowIso = new Date().toISOString();
    const ref = `${normalized.asset_id}@${normalized.version}`;
    const safeSlug = ref.replace(/[@/]/g, '_');
    const customDir = join(runtimeDir, 'custom-assets');
    const descriptorsDir = join(customDir, 'descriptors');
    const spritesDir = join(customDir, 'sprites');
    await mkdir(descriptorsDir, { recursive: true });
    await mkdir(spritesDir, { recursive: true });

    let spritePath = null;
    let sheetJsonPath = null;
    let parsedSheetJson = parseSheetJsonInput(sheetJson);
    if (spriteBuffer) {
      spritePath = join(spritesDir, `${safeSlug}${spriteExt}`);
      await writeFile(spritePath, spriteBuffer);
      if (!parsedSheetJson || !Array.isArray(parsedSheetJson.frames) || !parsedSheetJson.frames.length) {
        const ihdr = parsePngSize(spriteBuffer);
        const fw = ihdr?.[0] ?? Math.max(1, Math.round(Number(normalized.canvas?.width ?? 32)));
        const fh = ihdr?.[1] ?? Math.max(1, Math.round(Number(normalized.canvas?.height ?? 32)));
        parsedSheetJson = {
          frames: [{
            filename: `${safeSlug}#0`,
            frame: { x: 0, y: 0, w: fw, h: fh },
            rotated: false,
            trimmed: false,
            spriteSourceSize: { x: 0, y: 0, w: fw, h: fh },
            sourceSize: { w: fw, h: fh },
            duration: 100,
          }],
          meta: { app: 'studio-custom-asset', format: 'RGBA8888', size: { w: fw, h: fh } },
        };
      }
      sheetJsonPath = join(spritesDir, `${safeSlug}_sheet.json`);
      await writeFile(sheetJsonPath, JSON.stringify(parsedSheetJson, null, 2) + '\n', 'utf8');
    }

    const sheetFrameCount = Array.isArray(parsedSheetJson?.frames) && parsedSheetJson.frames.length > 0
      ? parsedSheetJson.frames.length
      : 1;

    const descriptorPayload = {
      ...normalized,
      status: isApproved ? 'approved' : 'pending_review',
      provenance: normalized.provenance?.source
        ? normalized.provenance
        : { source: 'studio-custom-asset', created_at: nowIso },
      ...(spritePath && normalized.kind === 'character' && Array.isArray(normalized.actions) && normalized.actions.length
        ? {
          actions: normalized.actions.map((act) => {
            const existingDurs = Array.isArray(act.clip?.frame_durations_frames) ? act.clip.frame_durations_frames : null;
            const totalFrames = Number.isInteger(act.frames) && act.frames >= sheetFrameCount
              ? act.frames
              : sheetFrameCount;
            const durs = existingDurs && existingDurs.length === sheetFrameCount && existingDurs.reduce((s, d) => s + Number(d || 0), 0) === totalFrames
              ? existingDurs
              : buildFrameDurations(totalFrames, sheetFrameCount);
            return {
              ...act,
              frames: totalFrames,
              clip: {
                ...(act.clip && typeof act.clip === 'object' ? act.clip : {}),
                mode: 'sheet',
                sheet_png: spritePath,
                sheet_json: sheetJsonPath,
                frame_count: sheetFrameCount,
                frame_durations_frames: durs,
              },
            };
          }),
        }
        : {}),
    };

    const descriptorBytes = Buffer.from(JSON.stringify(descriptorPayload, null, 2) + '\n', 'utf8');
    const descriptorPath = join(descriptorsDir, `${safeSlug}.json`);
    await writeFile(descriptorPath, descriptorBytes);

    const descriptorSha = sha256(descriptorBytes);
    const contentHash = spriteBuffer ? sha256(spriteBuffer) : descriptorSha;
    if (spriteBuffer && spriteExt === '.png') {
      const thumbDir = join(runtimeDir, 'thumbnails');
      await mkdir(thumbDir, { recursive: true });
      await writeFile(join(thumbDir, `${contentHash}.png`), spriteBuffer);
    }

    const existingCatalog = await loadCustomAssetCatalog(runtimeDir);
    const entry = {
      ref,
      asset_id: normalized.asset_id,
      version: normalized.version,
      kind: normalized.kind,
      display_name: normalized.display_name,
      content_hash: contentHash,
      frames: normalized.kind === 'character' ? (descriptorPayload.actions?.[0]?.frames ?? null) : null,
      durations_ms: null,
      sheet_png: spritePath,
      sheet_json: sheetJsonPath,
      descriptor_path: descriptorPath,
      descriptor_status: isApproved ? 'approved' : 'pending_review',
      descriptor_sha256: descriptorSha,
      descriptor_missing: false,
      quarantined: false,
      production_eligible: isApproved,
      production_block_reason: isApproved ? null : 'pending_review',
      exclusion_reasons: isApproved ? [] : ['自定义资产尚未批准进生产（pending_review）'],
      interaction: null,
      custom_asset: true,
      registered_at: existingCatalog.assets?.[ref]?.registered_at ?? nowIso,
      updated_at: nowIso,
    };

    const nextCatalog = {
      schema: 'custom-asset-catalog/1',
      updated_at: nowIso,
      assets: {
        ...(existingCatalog.assets ?? {}),
        [ref]: entry,
      },
    };
    const catalogPath = join(customDir, 'catalog.json');
    const tmpCatalogPath = join(customDir, `.catalog.${process.pid}.${randomUUID()}.tmp`);
    await writeFile(tmpCatalogPath, JSON.stringify(nextCatalog, null, 2) + '\n', 'utf8');
    try {
      await rename(tmpCatalogPath, catalogPath);
    } catch (error) {
      await unlink(tmpCatalogPath).catch(() => {});
      throw error;
    }

    const view = await assetView(entry);
    return {
      ref,
      entry,
      descriptor: descriptorPayload,
      validation,
      view,
      catalogPath,
      descriptorPath,
      spritePath,
    };
  });
}

/**
 * 物理删除用户通过工作台注册的自定义资产（仅限 custom-assets/catalog.json 里的条目）。
 */
export async function deleteCustomAsset({ runtimeDir, id } = {}) {
  if (!runtimeDir) throw descriptorError(500, 'RUNTIME_DIR_REQUIRED', '缺少 runtimeDir');
  const key = String(id ?? '').trim();
  if (!key) throw descriptorError(400, 'ASSET_ID_REQUIRED', '缺少资产 ID');
  return withCustomCatalogLock(runtimeDir, async () => {
    const customDir = join(runtimeDir, 'custom-assets');
    const existingCatalog = await loadCustomAssetCatalog(runtimeDir);
    const assets = { ...(existingCatalog.assets ?? {}) };
    const matchedKey = Object.keys(assets).find(k => k === key || assets[k]?.ref === key || assets[k]?.asset_id === key);
    if (!matchedKey) return { ok: false, deleted: false, id: key };
    const entry = assets[matchedKey];
    delete assets[matchedKey];
    const nextCatalog = {
      schema: 'custom-asset-catalog/1',
      updated_at: new Date().toISOString(),
      assets,
    };
    const catalogPath = join(customDir, 'catalog.json');
    const tmpCatalogPath = join(customDir, `.catalog.${process.pid}.${randomUUID()}.tmp`);
    await writeFile(tmpCatalogPath, JSON.stringify(nextCatalog, null, 2) + '\n', 'utf8');
    try {
      await rename(tmpCatalogPath, catalogPath);
    } catch (error) {
      await unlink(tmpCatalogPath).catch(() => {});
      throw error;
    }
    for (const filePath of [entry?.descriptor_path, entry?.sheet_png, entry?.sheet_json]) {
      if (typeof filePath === 'string' && filePath.includes('custom-assets')) {
        await unlink(filePath).catch(() => {});
      }
    }
    return { ok: true, deleted: true, customAsset: true, id: matchedKey };
  });
}

function slugifyName(name, kind) {
  const ascii = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (ascii && /^[a-z0-9]/.test(ascii)) return ascii;
  const shortHash = createHash('sha256').update(`${kind}:${name}`).digest('hex').slice(0, 8);
  return `custom_${shortHash}`;
}

export function buildDeterministicDescriptorTemplate({ name, kind = 'character', slug = null, prompt = '' } = {}) {
  const cleanKind = CUSTOM_KINDS.includes(kind) ? kind : 'character';
  const cleanName = String(name ?? '').trim() || `自定义${KIND_LABELS[cleanKind] ?? cleanKind}`;
  const cleanSlug = slug && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug) ? slug : slugifyName(cleanName, cleanKind);
  const nowIso = new Date().toISOString();
  const base = {
    schema: 'asset-descriptor/1',
    asset_id: `${cleanKind}/${cleanSlug}`,
    version: 1,
    kind: cleanKind,
    status: 'pending_review',
    display_name: cleanName.slice(0, 150),
    tags: ['custom', cleanKind, ...(prompt ? ['draft'] : [])],
    provenance: {
      source: 'studio-deterministic-template',
      created_at: nowIso,
      ...(prompt ? { notes: String(prompt).slice(0, 400) } : {}),
    },
  };
  if (cleanKind === 'scene') {
    return {
      ...base,
      canvas: { width: 320, height: 180, pixels_per_unit: 1, scale: 1 },
      origin: { anchor: 'top_left', local: [0, 0] },
      bounds: { left: 0, top: 0, right: 320, bottom: 180 },
      facing: { default: 'right', supported: ['right'], mirror: false },
      scene: {
        ground_y: 139,
        walk_bounds: { left: 16, right: 304 },
        obstacles: [],
      },
    };
  }
  if (cleanKind === 'prop') {
    return {
      ...base,
      canvas: { width: 24, height: 24, pixels_per_unit: 1, scale: 1 },
      origin: { anchor: 'base_center', local: [12, 23] },
      bounds: { left: -10, top: -20, right: 10, bottom: 0 },
      facing: { default: 'right', supported: ['left', 'right'], mirror: true },
      prop: {
        states: [{ id: 'idle' }, { id: 'active' }],
        interaction_points: [{ id: 'use', kind: 'press', world_offset: [0, -12], facing: 'left', state: 'active' }],
      },
    };
  }
  return {
    ...base,
    canvas: { width: 32, height: 32, pixels_per_unit: 1, scale: 1 },
    origin: { anchor: 'foot_anchor', local: [16, 31] },
    bounds: { left: -8, top: -30, right: 8, bottom: 0 },
    facing: { default: 'right', supported: ['left', 'right'], mirror: true },
    contact_points: { 'hand:press': [10, -15] },
    actions: [
      { id: 'idle', display_name: '待机', frames: 16, fps: 30, loop: true },
      { id: 'walk', display_name: '行走', frames: 24, fps: 30, loop: true },
    ],
  };
}

function parseJsonObjectFromText(text) {
  const raw = String(text ?? '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw;
  const match = /\{[\s\S]*\}/.exec(candidate);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 生成自定义 asset-descriptor/1 草稿：
 * 若绑定了可用的 `asset_generator` 模型，则调用模型补全描述；否则生成确定性模板。
 */
export async function generateCustomDescriptorDraft({
  name,
  kind = 'character',
  slug = null,
  prompt = '',
  db = null,
  sealer = null,
  chatFn = null,
  requireModel = false,
  modelOverride = null,
} = {}) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw descriptorError(400, 'NAME_REQUIRED', '请填写自定义资产名称');
  const cleanKind = String(kind ?? 'character').trim();
  if (!CUSTOM_KINDS.includes(cleanKind)) {
    throw descriptorError(400, 'INVALID_KIND', '资产类型必须为 character、scene 或 prop');
  }

  const template = buildDeterministicDescriptorTemplate({ name: cleanName, kind: cleanKind, slug, prompt });
  const templateValidation = validateAssetDescriptor(template);

  let boundConfig = null;
  let modelStatus = null;
  if (db && sealer) {
    try {
      boundConfig = resolveAgentConfig(db, sealer, 'asset_generator', modelOverride, { requireReady: true });
    } catch (error) {
      if (requireModel) throw error;
      modelStatus = {
        ready: false,
        code: error.code ?? 'MODEL_NOT_CONFIGURED',
        message: error.message ?? String(error),
      };
    }
  } else if (requireModel) {
    throw descriptorError(409, 'MODEL_BINDING_MISSING', '未配置数据库连接，无法调用 asset_generator 模型');
  }

  if (!boundConfig) {
    return {
      descriptor: templateValidation.normalized ?? template,
      validation: templateValidation,
      source: 'deterministic_template',
      modelEvaluated: false,
      modelInfo: null,
      modelStatus,
    };
  }

  const caller = typeof chatFn === 'function' ? chatFn : chat;
  const messages = [
    {
      role: 'system',
      content: '你是 Godot 2D 像素动画资产描述符助手。请严格输出一个合法 JSON 对象，符合 asset-descriptor/1 规范，不要输出多余解释。',
    },
    {
      role: 'user',
      content: JSON.stringify({
        task: '基于名称和说明补全或优化以下 asset-descriptor/1 模板（保持 schema、kind、asset_id、canvas/origin/bounds/facing 合法）',
        name: cleanName,
        kind: cleanKind,
        prompt: String(prompt ?? '').slice(0, 1000),
        template,
      }),
    },
  ];

  try {
    const res = await caller(boundConfig, messages);
    const parsed = parseJsonObjectFromText(res?.text ?? '');
    if (parsed) {
      const merged = {
        ...template,
        ...parsed,
        schema: 'asset-descriptor/1',
        kind: cleanKind,
        asset_id: parsed.asset_id && ASSET_ID_RE.test(String(parsed.asset_id)) && String(parsed.asset_id).startsWith(`${cleanKind}/`)
          ? String(parsed.asset_id)
          : template.asset_id,
        version: Number.isInteger(parsed.version) && parsed.version >= 1 ? parsed.version : 1,
        display_name: typeof parsed.display_name === 'string' && parsed.display_name.trim() ? parsed.display_name.trim() : template.display_name,
      };
      const modelValidation = validateAssetDescriptor(merged);
      if (modelValidation.ok) {
        return {
          descriptor: modelValidation.normalized,
          validation: modelValidation,
          source: 'asset_generator_model',
          modelEvaluated: true,
          modelInfo: {
            agentRole: 'asset_generator',
            modelId: boundConfig.modelId ?? null,
            modelName: boundConfig.providerModelName ?? boundConfig.model ?? null,
            providerName: boundConfig.providerName ?? null,
          },
          modelStatus: { ready: true },
        };
      }
    }
    if (requireModel) {
      throw descriptorError(502, 'ASSET_DRAFT_INVALID_OUTPUT', 'asset_generator 模型未能输出合法的 asset-descriptor/1 JSON');
    }
  } catch (error) {
    if (requireModel) throw error;
    modelStatus = {
      ready: true,
      fallback: true,
      code: error.code ?? 'ASSET_GENERATOR_FAILED',
      message: error.message ?? String(error),
    };
  }

  return {
    descriptor: templateValidation.normalized ?? template,
    validation: templateValidation,
    source: 'deterministic_template',
    modelEvaluated: false,
    modelInfo: null,
    modelStatus,
  };
}
