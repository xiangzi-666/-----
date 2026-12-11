/**
 * MCP 探测结果合并：只覆盖真实握手取证到的四项能力，其它条目原样保留。
 *
 * 背景：Sprint 4.2 上线时该函数对 probeItemsOf() 的返回值直接调用 .filter()，
 * 而 probeItemsOf 返回的是 Map，导致 /api/models/:id/mcp-test 抛
 * 「probeItemsOf(...).filter is not a function」，工作台整条 MCP 绑定链路不可用。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeMcpProbeItems } from './models.mjs';

const probe = {
  ok: true,
  capabilities: { mcpClient: true, mcpTools: true, mcpToolCall: true, text: true },
  details: { mcpToolCall: 'session/new 成功；tools/list 1 次；tools/call 1 次' },
};

test('模型没有历史探测记录时也能合并（Map 转数组，不抛类型错误）', () => {
  const items = mergeMcpProbeItems({ probe: null }, probe, '2026-12-11T12:00:00.000Z');
  assert.ok(Array.isArray(items));
  const byId = Object.fromEntries(items.map(item => [item.id, item]));
  for (const id of ['mcpClient', 'mcpTools', 'mcpToolCall', 'text']) {
    assert.equal(byId[id]?.status, 'supported', `${id} 应为 supported`);
    assert.equal(byId[id]?.source, 'mcp-probe');
    assert.equal(byId[id]?.testedAt, '2026-12-11T12:00:00.000Z');
  }
});

test('保留非 MCP 条目，只替换四项 MCP 能力，且不写入未取证项', () => {
  const model = {
    probe: {
      items: [
        { id: 'structuredOutput', status: 'supported', detail: '旧探测', source: 'rule-probe' },
        { id: 'mcpToolCall', status: 'unsupported', detail: '旧结论', source: 'legacy' },
      ],
    },
  };
  const items = mergeMcpProbeItems(model, probe, '2026-12-11T12:00:00.000Z');
  const byId = Object.fromEntries(items.map(item => [item.id, item]));
  assert.equal(byId.structuredOutput.status, 'supported', '非 MCP 条目必须保留');
  assert.equal(byId.structuredOutput.source, 'rule-probe');
  assert.equal(byId.mcpToolCall.status, 'supported', '旧结论应被真实握手取证覆盖');
  assert.equal(byId.mcpToolCall.source, 'mcp-probe');
  assert.equal(byId.mcpToolCall.detail, probe.details.mcpToolCall);
});

test('探测失败时四项记为 unsupported，不伪造 supported', () => {
  const items = mergeMcpProbeItems({}, { ok: false, capabilities: { mcpClient: true } }, '2026-12-11T12:00:00.000Z');
  const byId = Object.fromEntries(items.map(item => [item.id, item]));
  assert.equal(byId.mcpClient.status, 'supported');
  assert.equal(byId.mcpTools.status, 'unsupported');
  assert.equal(byId.mcpToolCall.status, 'unsupported');
  assert.match(byId.mcpTools.detail ?? '', /未取得证据/);
});
