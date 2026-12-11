#!/usr/bin/env node
/**
 * 交付溯源对齐：把资产服务 registry 的 bundle_id / 版本并进 Studio 的资产索引。
 *
 * 背景（Sprint-3 收口已知问题）：交付目录按 v1 建，但 character/postman_eli、
 * expression/surprise_pop 的文件实际来自 registry v2 bundle。文件哈希与 registry v2
 * 记录逐字节一致（changed_since_delivery=false），只是「目录/引用标签」落后。
 *
 * 这里只做只读比对 + 写两个元数据字段（bundle_id / registry_version），
 * 不改 content_hash、不改 ref、不改 current，也不搬动任何交付文件——
 * 已冻结的方案引用（@1）必须保持可复现。
 *
 * 用法：
 *   node tools/sprint03/reconcile-asset-provenance.mjs --check
 *   node tools/sprint03/reconcile-asset-provenance.mjs --apply
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const INDEX = process.env.STUDIO_ASSET_INDEX
  ?? path.join(process.env.STUDIO_RUNTIME ?? 'E:/抖音流水线/.studio-runtime', 'asset-index.json');
const SERVICE = process.env.ASSET_SERVICE ?? 'http://127.0.0.1:8101';
const apply = process.argv.includes('--apply');

const index = JSON.parse(readFileSync(INDEX, 'utf8'));
const registry = await (await fetch(`${SERVICE}/assets/index`, { signal: AbortSignal.timeout(15000) })).json();
const byId = new Map((registry.assets ?? []).map(item => [item.id, item]));

const rows = [];
for (const [key, item] of Object.entries(index.assets ?? {})) {
  const reg = byId.get(item.asset_id);
  if (!reg) continue;
  const matched = (reg.versions ?? []).find(version => version.content_hash === item.content_hash) ?? null;
  const registryVersion = matched?.version ?? null;
  const drift = registryVersion != null && item.version != null && Number(registryVersion) !== Number(item.version);
  rows.push({ key, ref: item.ref, labelVersion: item.version, registryVersion, bundleId: matched?.bundle_id ?? null, drift });
}

const drift = rows.filter(row => row.drift);
for (const row of rows) {
  console.log(`${row.ref}\tlabel=v${row.labelVersion}\tregistry=v${row.registryVersion}\tbundle=${row.bundleId}\tdrift=${row.drift}`);
}
console.log(`\nchecked=${rows.length} drift=${drift.length}`);

if (apply) {
  for (const row of rows) {
    const item = index.assets[row.key];
    item.bundle_id = row.bundleId ?? item.bundle_id ?? null;
    item.registry_version = row.registryVersion ?? item.registry_version ?? null;
  }
  index.provenance_reconciled_at = new Date().toISOString();
  index.provenance_reconcile_note = 'bundle_id/registry_version 由工具从资产服务 registry 回填；ref、content_hash、current 未改写。';
  writeFileSync(INDEX, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  console.log(`APPLIED ${INDEX}`);
}
