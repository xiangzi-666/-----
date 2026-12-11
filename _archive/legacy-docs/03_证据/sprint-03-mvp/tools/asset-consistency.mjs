import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const index = JSON.parse(readFileSync('E:/抖音流水线/.studio-runtime/asset-index.json', 'utf8'));
const assetRoot = 'E:/AnimationLab/projects/godot-asset-lab';
const toLocal = (p) => {
  const tail = String(p ?? '').replaceAll('\\', '/').split('assets/')[1];
  return tail ? join(assetRoot, 'assets', tail) : null;
};
const rows = [];
for (const [ref, item] of Object.entries(index.assets ?? {})) {
  const sheet = toLocal(item.sheet_png);
  rows.push({
    ref, kind: item.kind, version: item.version, current: item.current,
    eligible: item.production_eligible,
    sheet: sheet, sheetExists: sheet ? existsSync(sheet) : null,
  });
}
const broken = rows.filter(r => r.sheetExists === false);
console.log(`assets=${rows.length} missing-sheet=${broken.length}`);
for (const b of broken) console.log('MISSING', b.ref, '->', b.sheet);

console.log('\n--- catalog dirs vs registry ---');
const catalogs = new Map();
for (const r of rows) {
  const [kind, name] = r.ref.replace(/@\d+$/, '').split('/');
  catalogs.set(`${kind}/${name}`, r);
}
const mismatches = [];
for (const [key, r] of catalogs) {
  const [kind, name] = key.split('/');
  const dir = join(assetRoot, 'assets', 'delivered', kind, name);
  if (!existsSync(dir)) { mismatches.push({ key, note: '目录不存在', registryCurrent: r.current }); continue; }
  const versions = readdirSync(dir).filter(v => /^v\d+$/.test(v)).sort();
  const hasCurrent = versions.includes(`v${r.current}`);
  if (!hasCurrent) mismatches.push({ key, note: `registry current=v${r.current}，目录只有 ${versions.join(',') || '空'}` });
}
console.log(`version-mismatch=${mismatches.length}`);
for (const m of mismatches) console.log(JSON.stringify(m));
