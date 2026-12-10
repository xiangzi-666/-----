#!/usr/bin/env node
/**
 * 把「已交付但未登记」的资产补进 Godot 交付目录 catalog.json，并重建 dsl-compiler 的资产索引。
 *
 * 背景：sprint-01 的九件像素资产由 import_bundles.sh 直接复制到
 * projects/godot-asset-lab/assets/delivered/，没有经过资产服务的登记步骤，导致
 * catalog.json 仍是 19 件、编译器索引把新资产判成 descriptor_only（不可生产）。
 *
 * 本工具只做一件确定性的事：以 descriptor + 磁盘上真实交付文件为唯一事实，
 * 为缺失的 asset/version 追加 catalog 条目（不覆盖已有条目、不改 current），
 * 然后调用契约仓的 project_catalog.py 重建索引。
 *
 * 用法：
 *   node tools/sprint02/sync-delivered-catalog.mjs --check
 *   node tools/sprint02/sync-delivered-catalog.mjs --apply
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const ROOT = process.env.ANIMATIONLAB_ROOT ?? 'E:/AnimationLab';
const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const valueOf = (flag, fallback) => {
  const index = argv.indexOf(flag);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};

const catalogPath = valueOf('--catalog', path.join(ROOT, 'projects/godot-asset-lab/assets/delivered/catalog.json'));
const deliveredRoot = valueOf('--delivered', path.join(ROOT, 'projects/godot-asset-lab/assets/delivered'));
const descriptorRoot = valueOf('--descriptors', path.join(ROOT, 'assets/descriptors'));
const indexPath = valueOf('--index', path.join(ROOT, 'dsl-compiler/build/asset-index.i2.json'));
const service = valueOf('--service', 'http://127.0.0.1:8101');
const python = valueOf('--python', path.join(ROOT, '.venv-contracts/Scripts/python.exe'));
const projectCatalog = valueOf('--project-catalog', path.join(ROOT, 'contracts/tools/project_catalog.py'));
const apply = has('--apply');

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(file));
    else if (entry.isFile()) out.push(file);
  }
  return out;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

async function serviceIndex() {
  try {
    const response = await fetch(`${service.replace(/\/+$/, '')}/assets/index`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function sheetFacts(resPath) {
  const file = resPath.replace(/^res:\/\//, path.join(ROOT, 'projects/godot-asset-lab/'));
  if (!existsSync(file)) return null;
  const doc = readJson(file);
  const frames = Array.isArray(doc.frames) ? doc.frames : [];
  const durations = frames.map((frame) => Number(frame?.duration) || 0).filter((value) => value > 0);
  const count = frames.length || (doc.meta?.frameTags?.[0]?.to ? doc.meta.frameTags[0].to - doc.meta.frameTags[0].from + 1 : null);
  return {
    frames: count,
    frameDurations: durations,
    totalMs: durations.length ? durations.reduce((sum, value) => sum + value, 0) : null,
    width: doc.meta?.size?.w ?? null,
    height: doc.meta?.size?.h ?? null,
  };
}

function pickPrimary(assetId, files) {
  const name = assetId.split('/').pop();
  const preferred = [`${name}@8x.png`, `${name}@2x.png`, `${name}.png`];
  for (const candidate of preferred) {
    const found = files.find((file) => path.basename(file) === candidate);
    if (found) return found;
  }
  return files.find((file) => file.endsWith('.png')) ?? null;
}

function buildVersionEntry({ assetId, version, descriptor, files, registryVersion }) {
  const name = assetId.split('/').pop();
  const relDir = `res://assets/delivered/${assetId}/v${version}`;
  const base = path.join(deliveredRoot, assetId, `v${version}`);
  const firstClip = descriptor?.actions?.[0]?.clip ?? descriptor?.clip ?? null;
  const sheetPng = firstClip?.sheet_png ?? files.find((file) => file.endsWith(`_sheet.png`));
  const sheetJson = firstClip?.sheet_json ?? files.find((file) => file.endsWith(`_sheet.json`));
  const toRes = (file) => (file ? (file.startsWith('res://') ? file : `res://${path.relative(path.join(ROOT, 'projects/godot-asset-lab'), file).split(path.sep).join('/')}`) : null);
  const sheetRes = toRes(sheetPng);
  const sheetJsonRes = toRes(sheetJson);
  const facts = sheetFacts(sheetJsonRes ?? '');
  const primary = pickPrimary(assetId, files);
  const fileList = files.map((file) => ({
    path: path.relative(base, file).split(path.sep).join('/'),
    size_bytes: statSync(file).size,
    sha256: sha256(file),
  })).sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const contentHash = registryVersion?.content_hash
    ?? createHash('sha256').update(fileList.map((file) => `${file.path}:${file.sha256}`).join('\n')).digest('hex');
  return {
    version,
    dir: relDir,
    primary: primary ? `${relDir}/${path.basename(primary)}` : null,
    sheet_png: sheetRes,
    sheet_json: sheetJson ?? null,
    frames: facts?.frames ?? (descriptor?.actions?.[0]?.clip?.frame_count ?? 1),
    durations_ms: facts?.frameDurations?.length ? facts.frameDurations : (facts?.totalMs ? [facts.totalMs] : null),
    suggested_fps: facts?.frameDurations?.length ? Math.round((1000 / (facts.totalMs / facts.frameDurations.length)) * 100) / 100 : null,
    content_hash: contentHash,
    bundle_id: registryVersion?.bundle_id ?? null,
    installed_at: registryVersion?.created_at ?? new Date().toISOString(),
    files: fileList,
    metadata: {
      schema: 'catalog-sync/1',
      source: 'tools/sprint02/sync-delivered-catalog.mjs',
      descriptor: descriptor ? `asset-descriptor/1@${descriptor.version}` : null,
      notes: '由已交付文件与 descriptor 反推登记；资产本体未改动',
    },
  };
}

const catalog = readJson(catalogPath);
catalog.assets = catalog.assets ?? {};
const registry = await serviceIndex();
const registryAssets = new Map((registry?.assets ?? []).map((asset) => [asset.id, asset]));

const descriptorFiles = walk(descriptorRoot).filter((file) => /@\d+\.json$/.test(file));
const added = [];
const skipped = [];
const missingDirs = [];

for (const descriptorFile of descriptorFiles) {
  const descriptor = readJson(descriptorFile);
  const assetId = descriptor.asset_id;
  const version = descriptor.version;
  if (!assetId || !Number.isInteger(version)) {
    skipped.push({ file: descriptorFile, reason: 'descriptor 缺 asset_id/version' });
    continue;
  }
  const existing = catalog.assets[assetId];
  if (existing?.versions?.[String(version)]) continue;

  const dir = path.join(deliveredRoot, assetId, `v${version}`);
  if (!existsSync(dir)) {
    missingDirs.push({ assetId, version, dir });
    continue;
  }
  const files = walk(dir);
  const registryAsset = registryAssets.get(assetId);
  const registryVersion = registryAsset?.versions?.find((item) => Number(item.version) === version) ?? null;
  const entry = existing ?? {
    category: assetId.split('/')[0],
    name: assetId.split('/').slice(1).join('/'),
    display_name: descriptor.display_name ?? assetId,
    tags: descriptor.tags ?? [],
    current: version,
    versions: {},
  };
  entry.versions = entry.versions ?? {};
  entry.versions[String(version)] = buildVersionEntry({ assetId, version, descriptor, files, registryVersion });
  if (!existing) catalog.assets[assetId] = entry;
  added.push({ assetId, version, files: files.length, contentHash: entry.versions[String(version)].content_hash });
}

console.log(JSON.stringify({
  catalog: catalogPath,
  descriptors: descriptorFiles.length,
  added: added.length,
  addedAssets: added,
  skipped,
  missingDirs,
  apply,
}, null, 2));

if (!apply) {
  if (added.length) {
    console.error('检测到未登记资产：重跑并加 --apply 才会写入 catalog 并重建索引。');
    process.exitCode = 1;
  }
  process.exit();
}

if (added.length) {
  catalog.generated_at = catalog.generated_at ?? new Date().toISOString();
  const backup = `${catalogPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  writeFileSync(backup, readFileSync(catalogPath));
  const tmp = `${catalogPath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(catalog, null, 2)}\n`);
  renameSync(tmp, catalogPath);
  console.log(`catalog 已更新，备份：${backup}`);
}

const rebuild = spawnSync(python, [
  projectCatalog,
  '--catalog', catalogPath,
  '--out', indexPath,
  '--descriptor-dir', descriptorRoot,
  '--catalog-scope', 'all',
], { encoding: 'utf8' });
if (rebuild.status !== 0) {
  console.error(rebuild.stdout);
  console.error(rebuild.stderr);
  process.exit(rebuild.status ?? 1);
}
console.log(rebuild.stdout.trim().split('\n').slice(-12).join('\n'));

const index = readJson(indexPath);
const rows = Object.values(index.assets ?? {});
console.log(JSON.stringify({
  index: indexPath,
  assets: rows.length,
  productionEligible: rows.filter((row) => row.production_eligible).length,
  counts: index.counts ?? null,
}, null, 2));
mkdirSync(path.dirname(indexPath), { recursive: true });
