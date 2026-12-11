/**
 * 诊断用最小 MCP stdio 服务：把 helper 发来的原始帧写入文件，便于判断
 * 「MCP 服务没被启动」还是「启动了但握手失败」。
 *
 * 只用于证据采集，不参与生产；不要把业务工具挂到这里。
 */
import { appendFileSync, writeFileSync } from 'node:fs';

const LOG = process.env.MCP_SPY_LOG;
if (!LOG) {
  process.stderr.write('[mcp-spy] MCP_SPY_LOG 未设置\n');
  process.exit(2);
}
writeFileSync(LOG, '');
const log = (...parts) => appendFileSync(LOG, parts.join(' ') + '\n');

log(`spawned pid=${process.pid}`);
log(`cwd=${process.cwd()}`);
log(`argv=${JSON.stringify(process.argv.slice(2))}`);

let buffer = '';
process.stdin.on('data', (chunk) => {
  const text = chunk.toString('utf8');
  log(`RAW ${JSON.stringify(text.slice(0, 600))}`);
  buffer += text;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line || !line.startsWith('{')) continue;
    log(`FRAME ${line.slice(0, 400)}`);
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (message.id === undefined || message.id === null) continue;
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: message.params?.protocolVersion ?? '2024-11-05',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'mcp-spy', version: '0.0.1' },
          }
        : message.method === 'tools/list'
          ? { tools: [] }
          : null;
    const payload = result
      ? { jsonrpc: '2.0', id: message.id, result }
      : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'not found' } };
    log(`SEND ${JSON.stringify(payload).slice(0, 300)}`);
    process.stdout.write(JSON.stringify(payload) + '\n');
  }
});
log('ready');
