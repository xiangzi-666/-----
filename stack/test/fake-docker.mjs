// 受控负向测试用的 docker 替身。只在 STACK_TEST_DOCKER 指向它时被调用，不接触真实 Docker。
// 行为由环境变量控制，默认全部成功（exit 0）。
const args = process.argv.slice(2);
const logFile = process.env.FAKE_DOCKER_LOG;
if (logFile) {
  const { appendFileSync } = await import('node:fs');
  try { appendFileSync(logFile, args.join(' ') + '\n'); } catch { /* 日志失败不影响判定 */ }
}
const num = (name, fallback = 0) => {
  const raw = process.env[name];
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const print = (text) => { if (text !== undefined) process.stdout.write(String(text) + '\n'); };

const flagsWithValue = new Set(['-f', '--file', '--format', '--tail', '--project-directory']);
const positionals = [];
for (let i = 0; i < args.length; i += 1) {
  const token = args[i];
  if (flagsWithValue.has(token)) { i += 1; continue; }
  if (token.startsWith('-')) continue;
  positionals.push(token);
}

const command = positionals[0] ?? '';
const sub = positionals[1] ?? '';

if (command === 'compose') {
  if (sub === 'stop') process.exit(num('FAKE_COMPOSE_STOP_EXIT', num('FAKE_DOCKER_EXIT')));
  if (sub === 'restart') process.exit(num('FAKE_COMPOSE_RESTART_EXIT', num('FAKE_DOCKER_EXIT')));
  if (sub === 'up') process.exit(num('FAKE_COMPOSE_UP_EXIT', num('FAKE_DOCKER_EXIT')));
  if (sub === 'ps') { print(''); process.exit(0); }
  if (sub === 'logs') process.exit(0);
  process.exit(num('FAKE_DOCKER_EXIT'));
}

if (command === 'inspect') {
  const formatIndex = args.indexOf('--format');
  const format = formatIndex >= 0 ? args[formatIndex + 1] : '';
  const exit = num('FAKE_INSPECT_EXIT');
  if (exit !== 0) process.exit(exit);
  const target = positionals[positionals.length - 1] ?? '';
  const runningList = String(process.env.FAKE_STATE_RUNNING_CONTAINERS ?? '')
    .split(',').map(item => item.trim()).filter(Boolean);
  let state = process.env.FAKE_STATE ?? 'exited';
  if (runningList.includes(target)) state = 'running';
  if (format.includes('State.Status')) print(state);
  else if (format.includes('RestartPolicy.Name')) print(process.env.FAKE_RESTART ?? 'no');
  else if (format.includes('.Mounts')) print('[]');
  else print('running');
  process.exit(0);
}

if (command === 'port') {
  const exit = num('FAKE_PORT_EXIT');
  if (exit !== 0) process.exit(exit);
  print(process.env.FAKE_PORT_OUT ?? '');
  process.exit(0);
}

if (command === 'stop') process.exit(num('FAKE_STOP_EXIT', num('FAKE_DOCKER_EXIT')));
if (command === 'cp' || command === 'exec') process.exit(0);
process.exit(num('FAKE_DOCKER_EXIT'));
