const token = process.argv[2];
const base = 'http://127.0.0.1:8788';
const id = process.argv[3];
const approve = process.argv[4] !== 'false';

async function call(path, body) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-ops-key': token, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

const confirm = await call(`/internal/ops/tasks/${id}/confirm`, { approve, by: 'ai3-e2e', notes: approve ? '同意发布流程（仅预检与记录）' : '不同意' });
console.log('confirm', confirm.status, JSON.stringify(confirm.json?.task ? { status: confirm.json.task.status, stage: confirm.json.task.current_stage } : confirm.json));
const resume = await call('/internal/ops/resume-all', { limit: 5 });
console.log('resume-all', resume.status, JSON.stringify(resume.json));
const after = await call(`/internal/ops/tasks/${id}`);
const task = after.json.task ?? after.json;
console.log('after', JSON.stringify({ status: task.status, stage: task.current_stage, code: task.error_code, error: task.error, stages: Object.fromEntries(Object.entries(task.stages).map(([k, v]) => [k, v.status + (v.code ? '/' + v.code : '')])), artifacts: task.artifact_refs.map(a => a.name) }, null, 1));
