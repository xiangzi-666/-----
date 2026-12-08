import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './cli.mjs';

const FILES = {
  jobs: 'jobs.json',
  tasks: 'tasks.json',
  dedupe: 'dedupe.json',
  publish: 'publish-records.json'
};

export const newId = () => randomUUID();

async function read(name, fallback) {
  try {
    const text = await readFile(path.join(DATA_DIR, FILES[name]), 'utf8');
    const value = JSON.parse(text);
    return Array.isArray(fallback) && !Array.isArray(value) ? fallback : value;
  } catch {
    return fallback;
  }
}

async function write(name, value) {
  await mkdir(DATA_DIR, { recursive: true });
  const target = path.join(DATA_DIR, FILES[name]);
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temp, target);
}

export const store = {
  jobs: () => read('jobs', []),
  saveJobs: value => write('jobs', value),
  tasks: () => read('tasks', []),
  saveTasks: value => write('tasks', value),
  dedupe: () => read('dedupe', {}),
  saveDedupe: value => write('dedupe', value),
  publish: () => read('publish', []),
  savePublish: value => write('publish', value)
};

export async function serviceToken() {
  const configured = process.env.DOUYIN_SERVICE_TOKEN;
  if (configured) return configured.trim();
  const file = path.join(DATA_DIR, 'service.token');
  await mkdir(DATA_DIR, { recursive: true });
  try {
    await writeFile(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return (await readFile(file, 'utf8')).trim();
}
