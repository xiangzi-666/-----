import { execFile } from 'node:child_process';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

const tmpHost = 'e:/抖音流水线/.studio-runtime/tmp';
await mkdir(tmpHost, { recursive: true });

async function tryText(text, instruction = '以沉稳的男性旁白音色朗读，语速平缓，吐字清晰。') {
  const nonce = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await writeFile(join(tmpHost, `req-${nonce}.json`), JSON.stringify({ text, instruction, speed: 1 }));
  const script = [
    "const fs=require('node:fs');",
    `const payload=fs.readFileSync('/runtime/tmp/req-${nonce}.json','utf8');`,
    "fetch('http://studio-tts:5000/speech',{method:'POST',headers:{'content-type':'application/json'},body:payload})",
    '.then(async r=>{',
    `const b=Buffer.from(await r.arrayBuffer());fs.writeFileSync('/runtime/tmp/res-${nonce}.bin',b);`,
    `fs.writeFileSync('/runtime/tmp/meta-${nonce}.json',JSON.stringify({status:r.status,model:r.headers.get('x-tts-model')}));})`,
    ".catch(e=>{console.error('ERR '+String(e));process.exit(1);});",
  ].join('');
  const t0 = Date.now();
  await new Promise((ok, no) => execFile('docker', ['exec', 'douyin-studio-studio-1', 'node', '-e', script],
    { timeout: 150000 }, (e) => e ? no(e) : ok()));
  const meta = JSON.parse(await readFile(join(tmpHost, `meta-${nonce}.json`), 'utf8'));
  const body = await readFile(join(tmpHost, `res-${nonce}.bin`));
  let duration = null;
  if (meta.status === 200) duration = Number(body.readUInt32LE(24)) ? (body.readUInt32LE(40) / 2 / body.readUInt32LE(24)).toFixed(2) : null;
  console.log(`${meta.status} ${duration ?? body.toString('utf8').slice(0, 90)}s 「${text.slice(0, 14)}…」 ${Math.round((Date.now() - t0) / 1000)}s`);
  for (const [stem, suffix] of [[`req-${nonce}`, '.json'], [`res-${nonce}`, '.bin'], [`meta-${nonce}`, '.json']]) {
    await rm(join(tmpHost, stem + suffix), { force: true });
  }
}

const candidates = process.argv.slice(2);
for (const text of candidates) await tryText(text);
