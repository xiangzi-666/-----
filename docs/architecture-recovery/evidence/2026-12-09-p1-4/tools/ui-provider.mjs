import http from 'node:http';

const port = Number(process.argv[2] ?? 8901);
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: 'ui-model', meta: { n_ctx: 4096 } }] }));
  }
  if (!url.pathname.endsWith('/chat/completions')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end('{}');
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  const last = payload.messages?.at(-1)?.content;
  const image = Array.isArray(last) && last.some(part => part.type === 'image_url' || part.type === 'video_url');
  if (image) {
    res.writeHead(400, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: 'image input is not supported' }));
  }
  if (payload.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"可"}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"content":"用"}}]}\n\n');
    return res.end('data: [DONE]\n\n');
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  if (payload.tools) {
    return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_server_time', arguments: '{}' } }] } }] }));
  }
  if (payload.response_format) {
    return res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: '{"ok":true,"n":3}' } }] }));
  }
  res.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: '可用' } }], usage: { total_tokens: 3 } }));
}).listen(port, '127.0.0.1', () => console.log(`ui provider stub on ${port}`));
