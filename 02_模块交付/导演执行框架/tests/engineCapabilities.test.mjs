import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CAPABILITIES, capabilitySummary, loadCapabilities, Sprint1Error } from '../runner/sprint1Runner.mjs';

test('随仓能力清单可加载，且明确是 draft', () => {
  const loaded = loadCapabilities(DEFAULT_CAPABILITIES);
  assert.equal(loaded.doc.schema, 'engine-capabilities/0');
  assert.equal(loaded.doc.status, 'draft');
  assert.match(loaded.sha256, /^[0-9a-f]{64}$/);
  const summary = capabilitySummary(loaded.doc);
  assert.equal(summary.confirmed, false);
  assert.deepEqual(summary.canvas, { width: 320, height: 180, fps: 30, groundY: 139 });
});

test('能力清单缺字段/状态非法时直接拒绝，不用默认值掩盖', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sprint1-cap-'));
  const broken = path.join(dir, 'broken.json');
  writeFileSync(broken, JSON.stringify({ schema: 'engine-capabilities/0' }));
  assert.throws(() => loadCapabilities(broken), (error) => error instanceof Sprint1Error && error.code === 'CAPABILITIES_INVALID');

  const badStatus = path.join(dir, 'status.json');
  writeFileSync(badStatus, JSON.stringify({
    schema: 'engine-capabilities/0', contractVersion: 'x', status: '正式',
    canvas: { width: 320, height: 180, fps: 30, groundY: 139 },
    eventTypes: [], cameraActions: [], unsupported: [], draftFields: [],
  }));
  assert.throws(() => loadCapabilities(badStatus), /status 非法/);
});

test('不存在的清单不会静默回落到基线', () => {
  assert.throws(() => loadCapabilities(path.join(os.tmpdir(), 'definitely-missing-capabilities.json')), (error) => error.code === 'CAPABILITIES_MISSING');
});

test('关键能力结论与实测一致：facing 不可 set_state，close_up zoom 属 draft', () => {
  const { doc } = loadCapabilities(DEFAULT_CAPABILITIES);
  assert.equal(doc.actorFacingSetState, false);
  assert.ok(doc.unsupported.includes('set-state-facing'));
  assert.ok(doc.draftFields.includes('camera.close_up.zoom'));
  assert.ok(doc.unsupported.includes('transition-not-cut'));
});
