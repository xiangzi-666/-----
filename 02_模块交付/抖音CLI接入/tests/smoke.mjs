import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildArgs, DATA_DIR, MODULE_ROOT, runCli, ServiceError } from '../service/cli.mjs';
import { buildMaterialPack, dedupeItems, normalizeItem } from '../service/material.mjs';

const base = `http://127.0.0.1:${process.env.DOUYIN_SERVICE_PORT || 8120}`;
const token = (await readFile(path.join(DATA_DIR, 'service.token'), 'utf8')).trim();
const headers = { 'content-type': 'application/json', 'x-douyin-service-token': token };
const results = [];
const record = (name, status, detail) => results.push({ name, status, detail });

async function json(pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, { ...options, headers: { ...headers, ...(options.headers ?? {}) } });
  const data = await response.json();
  return { status: response.status, data };
}

try {
  const health = await fetch(`${base}/health`).then(response => response.json());
  assert.equal(health.ok, true);
  assert.equal(health.cli.status, 'ok');
  record('health', 'passed', { cli_status: health.cli.status });

  const denied = await fetch(`${base}/api/douyin/v1/capabilities`).then(response => response.status);
  assert.equal(denied, 401);
  record('token_required', 'passed', { status: denied });

  const capabilities = await json('/api/douyin/v1/capabilities');
  assert.equal(capabilities.status, 200);
  const ids = capabilities.data.data.items.map(item => item.id);
  assert.ok(ids.includes('content_search') && ids.includes('upload_publish'));
  assert.equal(capabilities.data.data.items.find(item => item.id === 'content_search').supported, false);
  assert.equal(capabilities.data.data.items.find(item => item.id === 'upload_publish').supported, false);
  record('capability_matrix_honest', 'passed', { item_count: ids.length });

  const auth = await json('/api/douyin/v1/auth/status');
  assert.equal(auth.status, 200);
  assert.ok(!('open_id' in auth.data.data));
  assert.ok('open_id_masked' in auth.data.data);
  record('auth_status_sanitized', 'passed', { logged_in: auth.data.data.logged_in });

  assert.deepEqual(buildArgs('videoText', { videoId: '123' }), ['video', 'text', '--video-id', '123']);
  assert.throws(() => buildArgs('videoList', { evil: 'x' }), error => error instanceof ServiceError && error.code === 'INVALID_PARAM');
  assert.throws(() => buildArgs('videoList', { count: '999' }), error => error instanceof ServiceError && error.code === 'INVALID_PARAM');
  record('fixed_command_whitelist', 'passed', {});

  const dry = await runCli('videoList', { count: '1', dryRun: true });
  assert.equal(dry.data.submitted, false);
  assert.equal(dry.data.scope, 'user.video.list.info');
  record('dry_run_no_network', 'passed', { url: dry.data.url, submitted: dry.data.submitted });

  const normalized = [
    normalizeItem({ item_id: '1', desc: 'A', high_quality_text: '文字A', create_time: 1700000000000 }, { command: 'test' }),
    normalizeItem({ item_id: '1', desc: 'A', high_quality_text: '文字A', create_time: 1700000000000 }, { command: 'test' }),
    normalizeItem({ item_id: '2', desc: '关键词测试', create_time: 1700000001000 }, { command: 'test' })
  ];
  const deduped = dedupeItems(normalized);
  assert.equal(deduped.removed_count, 1);
  const pack = buildMaterialPack({
    keyword: '关键词', source: 'provided', timeRange: { start: '0', end: '1', unit: 'ms' }, limit: 10,
    normalizedItems: deduped.items, dedupe: deduped.removed_count, warnings: []
  });
  assert.equal(pack.schema_version, 'douyin-material-pack/v1');
  assert.equal(pack.items.length, 2);
  assert.equal(pack.items[0].usage_notice.includes('不得复制'), true);
  record('material_pack_contract', 'passed', { schema_version: pack.schema_version, items: pack.items.length });

  const search = await json('/api/douyin/v1/research/search');
  assert.equal(search.status, 501);
  assert.equal(search.data.error.code, 'UNSUPPORTED_CAPABILITY');
  const publish = await json('/api/douyin/v1/publish/confirm', { method: 'POST', body: JSON.stringify({ confirm: true }) });
  assert.equal(publish.status, 501);
  record('unsupported_capabilities_return_501', 'passed', {});

  const badPath = await json('/api/douyin/v1/publish/preview', { method: 'POST', body: JSON.stringify({ video_path: 'C:/Windows/notepad.exe' }) });
  assert.equal(badPath.status, 400);
  assert.equal(badPath.data.error.code, 'PATH_OUT_OF_SCOPE');
  record('publish_path_scope', 'passed', {});

  const provided = await json('/api/douyin/v1/research/material-pack', {
    method: 'POST',
    body: JSON.stringify({ source: 'provided', keywords: ['原创'], limit: 5, reference_items: [{ item_id: '9001', desc: '原创参考', high_quality_text: '示例文本' }] })
  });
  assert.equal(provided.status, 200);
  assert.equal(provided.data.data.status, 'succeeded');
  assert.equal(provided.data.data.result.pack.items.length, 1);
  record('provided_material_job', 'passed', { job_id: provided.data.data.id, status: provided.data.data.status });

  const duplicate = await json('/api/douyin/v1/research/material-pack', {
    method: 'POST',
    body: JSON.stringify({ source: 'provided', keywords: ['原创'], limit: 5, reference_items: [{ item_id: '9001', desc: '原创参考', high_quality_text: '示例文本' }] })
  });
  assert.equal(duplicate.data.data.duplicate, true);
  record('duplicate_detection', 'passed', { job_id: duplicate.data.data.id });

  const summary = { ok: true, at: new Date().toISOString(), passed: results.filter(item => item.status === 'passed').length, total: results.length, results };
  const evidence = path.join(MODULE_ROOT, 'evidence', 'smoke_2026-12-08.json');
  await writeFile(evidence, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(summary, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: String(error?.stack ?? error), results }, null, 2));
  process.exitCode = 1;
}
