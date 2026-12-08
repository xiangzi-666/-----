import { DatabaseSync, backup } from 'node:sqlite';
import { mkdir, cp, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [command, sourceArg, destinationArg] = process.argv.slice(2);
const source = resolve(sourceArg);

function verify(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const result = db.prepare('PRAGMA quick_check').get().quick_check;
    if (result !== 'ok') throw new Error(`SQLite 校验异常：${result}`);
    return result;
  } finally { db.close(); }
}

async function snapshot(file, destination) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { await backup(db, destination); } finally { db.close(); }
  return verify(destination);
}

if (command === 'sqlite') {
  console.log(await snapshot(source, resolve(destinationArg)));
} else if (command === 'verify') {
  console.log(verify(source));
} else if (command === 'studio') {
  const destination = resolve(destinationArg);
  await mkdir(destination);
  await snapshot(join(source, 'studio.sqlite'), join(destination, 'studio.sqlite'));
  const videoDatabase = join(source, 'video', 'state', 'jobs.db');
  if (await stat(videoDatabase).then(() => true, () => false)) {
    await mkdir(join(destination, 'video', 'state'), { recursive: true });
    await snapshot(videoDatabase, join(destination, 'video', 'state', 'jobs.db'));
  }
  const paths = ['asset-index.json', 'settings.key', 'worker.key', 'uploads', 'thumbnails', 'jobs', 'renders', 'video/audio', 'video/subtitles', 'video/videos'];
  for (const name of paths) {
    if (!await stat(join(source, name)).then(() => true, () => false)) continue;
    await cp(join(source, name), join(destination, name), { recursive: true, errorOnExist: true, force: false });
  }
  await writeFile(join(destination, 'backup.json'), JSON.stringify({ created: new Date().toISOString(), paths }, null, 2));
  console.log('studio sqlite: ok');
} else {
  throw new Error('用法：backup.mjs sqlite 源DB 目标DB | verify DB | studio 源目录 目标目录');
}
