import { DatabaseSync } from 'node:sqlite';
const file = process.argv[2] ?? 'E:/抖音流水线/.studio-runtime/studio.sqlite';
const db = new DatabaseSync(file, { readOnly: true });
const tables = db.prepare("select name from sqlite_master where type='table' order by name").all().map(r => r.name);
console.log('TABLES:', tables.join(', '));
for (const t of tables) {
  if (t.startsWith('sqlite_')) continue;
  try {
    const c = db.prepare(`select count(*) c from "${t}"`).get().c;
    console.log(`${t}\t${c}`);
  } catch (e) {
    console.log(`${t}\tERR ${e.message}`);
  }
}
