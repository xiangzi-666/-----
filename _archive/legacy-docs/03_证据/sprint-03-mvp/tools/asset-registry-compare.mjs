import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const SERVICE = 'http://127.0.0.1:8101';
const index = JSON.parse(readFileSync('E:/抖音流水线/.studio-runtime/asset-index.json', 'utf8'));
const assetRoot = 'E:/AnimationLab/projects/godot-asset-lab';
const registry = await (await fetch(`${SERVICE}/assets/index`)).json();
const byId = new Map(registry.assets.map(item => [item.id, item]));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

for (const item of Object.values(index.assets ?? {})) {
  if (!item.production_eligible) continue;
  const assetId = item.asset_id;
  const reg = byId.get(assetId);
  if (!reg) { console.log(`${item.ref}\tREGISTRY-MISSING`); continue; }
  const matched = (reg.versions ?? []).find(v => v.content_hash === item.content_hash);
  // 逐文件比对：磁盘交付文件是否等于该版本记录的 sha
  const version = matched ?? (reg.versions ?? []).at(-1);
  let filesOk = true; let compared = 0;
  for (const f of version?.files ?? []) {
    if (!/\.(png|json)$/i.test(f.path)) continue;
    const local = join(assetRoot, 'assets', 'delivered', `${assetId}/${(item.ref.match(/@(\d+)$/) ?? [])[1] ? 'v' + item.ref.match(/@(\d+)$/)[1] : 'v1'}`, f.path);
    if (!existsSync(local)) continue;
    compared++;
    if (sha(local) !== f.sha256) filesOk = false;
  }
  console.log([
    item.ref, `registryCurrent=v${reg.current_version}`, `hashMatchVersion=v${version?.version}`,
    `bundle=${version?.bundle_id}`, `files=${compared}`, `filesMatch=${filesOk}`,
    `changed=${reg.changed_since_delivery}`,
  ].join('\t'));
}
