// 工作流导出安全扫描 + 清单校验。
// 只阻断真正的凭据值/PEM/JWT/Bearer/Cookie；允许 value/data 等普通业务字段存在。
// 用法：node 06_n8n调度/verify/verify-workflow-export.mjs [--json] [--dir <export-dir>] [--expected-count 19] [--out <file>]
import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const args = process.argv.slice(2);
const dirIndex = args.indexOf('--dir');
const exportDir = resolve(repoRoot, dirIndex >= 0 ? args[dirIndex + 1] : '06_n8n调度/workflows/export/2026-12-09');
const countIndex = args.indexOf('--expected-count');
const expectedCount = countIndex >= 0 ? Number(args[countIndex + 1]) : 19;
const outIndex = args.indexOf('--out');
const outFile = outIndex >= 0 ? args[outIndex + 1] : null;

const SENSITIVE_KEYS = new Set([
  'password', 'passwd', 'secret', 'clientsecret', 'apikey', 'api_key', 'accesstoken', 'access_token',
  'refreshtoken', 'refresh_token', 'authorization', 'cookie', 'jwt', 'privatekey', 'private_key',
  'reviewrunnertoken', 'token',
]);
const SAFE_REFERENCE_PREFIXES = ['{{', '$env', 'from:', 'credential:', 'id:', 'name:'];
const SECRET_PATTERNS = [
  { name: 'pem-private-key', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: 'bearer-token', regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i },
  { name: 'cookie-header', regex: /\b(?:session|sid|auth)=[A-Za-z0-9._~%+-]{16,}/i },
];

function isSafeReference(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return SAFE_REFERENCE_PREFIXES.some(prefix => trimmed.startsWith(prefix)) || /^\$\{[^}]+\}$/.test(trimmed);
}

function addFinding(findings, path, reason, value) {
  findings.push({ path, reason, value: String(value ?? '').slice(0, 80) });
}

export function scanWorkflowObject(root, label) {
  const findings = [];
  function walk(value, path, sensitiveContext) {
    if (value === null || value === undefined) return;
    if (typeof value === 'string') {
      for (const pattern of SECRET_PATTERNS) {
        if (pattern.regex.test(value)) addFinding(findings, `${label}:${path}`, pattern.name, value);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`, sensitiveContext));
      return;
    }
    if (typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      const lower = key.toLowerCase().replace(/[-_]/g, '');
      const nextSensitive = sensitiveContext || SENSITIVE_KEYS.has(lower);
      if (key === 'credentials') {
        if (child && typeof child === 'object' && !Array.isArray(child)) {
          for (const [credName, reference] of Object.entries(child)) {
            if (!reference || typeof reference !== 'object') {
              addFinding(findings, `${label}:${path}.credentials.${credName}`, 'credential-not-reference', reference);
              continue;
            }
            const extra = Object.keys(reference).filter(item => !['id', 'name'].includes(item));
            if (extra.length) addFinding(findings, `${label}:${path}.credentials.${credName}`, 'credential-extra-fields', extra.join(','));
          }
        }
        continue;
      }
      if (nextSensitive && typeof child === 'string' && child.trim() && !isSafeReference(child)) {
        addFinding(findings, `${label}:${path}.${key}`, 'sensitive-value', child);
      }
      walk(child, `${path}.${key}`, nextSensitive);
    }
  }
  walk(root, '$', false);
  return findings;
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function verify() {
  const failures = [];
  const findings = [];
  const manifestPath = join(exportDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    failures.push(`缺少 ${manifestPath}`);
    return { result: 'FAIL', exportDir, count: 0, expectedCount, findings, failures };
  }
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); }
  catch (error) {
    failures.push(`manifest.json 不是合法 JSON: ${error.message}`);
    return { result: 'FAIL', exportDir, count: 0, expectedCount, findings, failures };
  }

  const workflows = Array.isArray(manifest.workflows) ? manifest.workflows : [];
  const requiredFields = ['id', 'name', 'active', 'updatedAt', 'file', 'sha256', 'source', 'n8n_version'];
  const seen = new Set();
  for (const item of workflows) {
    const missing = requiredFields.filter(field => item[field] === undefined || item[field] === null || item[field] === '');
    if (missing.length) failures.push(`${item.id ?? '?'}: 清单字段缺失 ${missing.join(',')}`);
    if (seen.has(String(item.id))) failures.push(`重复 ID ${item.id}`);
    seen.add(String(item.id));
    const file = resolve(exportDir, String(item.file ?? ''));
    if (!existsSync(file)) {
      failures.push(`${item.id}: 文件不存在 ${item.file}`);
      continue;
    }
    const actualHash = sha256(file);
    if (actualHash !== item.sha256) failures.push(`${item.id}: SHA256 不匹配`);
    try {
      const json = JSON.parse(readFileSync(file, 'utf8'));
      if (String(json.id) !== String(item.id)) failures.push(`${item.id}: 文件 ID 与清单不一致`);
      findings.push(...scanWorkflowObject(json, String(item.id)));
    } catch (error) {
      failures.push(`${item.id}: 工作流 JSON 解析失败 ${error.message}`);
    }
  }

  if (workflows.length !== expectedCount) failures.push(`工作流数量 ${workflows.length} != 期望 ${expectedCount}`);
  for (const finding of findings) failures.push(`${finding.path}: ${finding.reason}`);

  return {
    result: failures.length ? 'FAIL' : 'PASS',
    at: new Date().toISOString(),
    exportDir: exportDir.replace(/\\/g, '/'),
    exported_at: manifest.exported_at ?? null,
    n8n_version: manifest.n8n_version ?? null,
    image_digest: manifest.image_digest ?? null,
    source: manifest.source ?? null,
    count: workflows.length,
    expectedCount,
    findings,
    failures,
  };
}

const report = verify();
const output = JSON.stringify(report, null, 2) + '\n';
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  if (outFile) {
    const target = resolve(repoRoot, outFile);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, output, 'utf8');
  }
  console.log(output);
  process.exit(report.result === 'PASS' ? 0 : 1);
}
export { verify };
