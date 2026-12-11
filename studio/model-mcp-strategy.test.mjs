/**
 * 导演执行策略（原生 Function Calling / MCP Agent）绑定判定测试。
 *
 * 目的：证明「不能简单删除全部能力校验」，也不能「把 tools 强制设 true」——
 * 两条策略各自用自己的实测能力做门禁，任一满足才允许绑定，并冻结实际执行策略。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CAPABILITY_ITEMS,
  MCP_CAPABILITY_IDS,
  PROBE_SET,
  ROLE_PROFILES,
  capabilityMatrix,
  probeFingerprint,
  PROBE_SCHEMA,
} from './modelCapability.mjs';

const provider = {
  id: 'p-cli', name: '豆包 CLI（账号积分）', protocol: 'doubao-cli',
  baseUrl: 'cli://doubao', billing: 'credit',
};

function cliModel({ capabilities = {}, items = [], testedAt = '2026-12-11T03:00:00.000Z' } = {}) {
  return {
    id: 'm-cli', providerId: provider.id, modelName: 'person-glm-5-3-flash-261111', role: 'director',
    capabilities: { text: true, ...capabilities },
    params: { reasoningEffort: 'low' },
    enabled: true,
    probe: {
      ok: true, latencyMs: 900, detail: '受控协议测试', testedAt,
      probeSchema: PROBE_SCHEMA,
      fingerprint: probeFingerprint({ baseUrl: provider.baseUrl, protocol: provider.protocol, modelName: 'person-glm-5-3-flash-261111', modelVersion: null }),
      items,
      evidence: items.map(item => ({ capability: item.id, ok: item.status === 'supported' })),
      capabilities: Object.fromEntries(items.map(item => [item.id, item.status === 'supported'])),
      serverModel: 'person-glm-5-3-flash-261111',
    },
  };
}

const NOW = Date.parse('2026-12-11T03:05:00Z');

test('MCP 能力项已登记，且不会被通用探测自动判定', () => {
  const ids = CAPABILITY_ITEMS.map(item => item.id);
  for (const id of MCP_CAPABILITY_IDS) {
    assert.ok(ids.includes(id), `${id} 必须登记在能力清单里`);
    assert.equal(PROBE_SET.includes(id), false, `${id} 不能进入 chat 通用探测集合`);
  }
});

test('导演角色登记两条执行策略，要求各自独立', () => {
  const strategies = ROLE_PROFILES.director.strategies;
  assert.equal(strategies.length, 2);
  assert.deepEqual(strategies.find(s => s.id === 'native-tools').required, ['text', 'tools', 'toolResult']);
  assert.deepEqual(strategies.find(s => s.id === 'mcp-agent').required, ['text', 'mcpClient', 'mcpTools', 'mcpToolCall']);
});

test('只有文本能力的 CLI 模型：两条策略都不满足，明确列出各自缺口', () => {
  const model = cliModel({ items: [{ id: 'text', status: 'supported', detail: 'ok', at: '2026-12-11T03:00:00.000Z' }] });
  const matrix = capabilityMatrix(model, provider, { now: NOW });
  assert.equal(matrix.readyForRole, false);
  assert.equal(matrix.satisfiedStrategy, null);
  const native = matrix.strategies.find(s => s.id === 'native-tools');
  const mcp = matrix.strategies.find(s => s.id === 'mcp-agent');
  assert.equal(native.ok, false);
  assert.deepEqual(native.gaps.map(g => g.id).sort(), ['toolResult', 'tools']);
  assert.equal(mcp.ok, false);
  assert.deepEqual(mcp.gaps.map(g => g.id).sort(), ['mcpClient', 'mcpToolCall', 'mcpTools']);
});

test('原生 tools + toolResult 实测通过：命中 native-tools 策略', () => {
  const model = cliModel({
    items: [
      { id: 'text', status: 'supported', detail: 'ok', at: '2026-12-11T03:00:00.000Z' },
      { id: 'tools', status: 'supported', detail: 'tool_calls', at: '2026-12-11T03:00:00.000Z' },
      { id: 'toolResult', status: 'supported', detail: '已回填', at: '2026-12-11T03:00:00.000Z' },
    ],
  });
  const matrix = capabilityMatrix(model, provider, { now: NOW });
  assert.equal(matrix.readyForRole, true);
  assert.equal(matrix.satisfiedStrategy, 'native-tools');
});

test('MCP 三项实测通过但无 tools：命中 mcp-agent 策略，且不要求 tools', () => {
  const model = cliModel({
    capabilities: { tools: false, toolResult: false, mcpClient: true, mcpTools: true, mcpToolCall: true },
    items: [
      { id: 'text', status: 'supported', detail: 'ok', at: '2026-12-11T03:00:00.000Z' },
      { id: 'mcpClient', status: 'supported', detail: 'ACP session/new + initialize 通过', at: '2026-12-11T03:00:00.000Z' },
      { id: 'mcpTools', status: 'supported', detail: 'tools/list 返回 12 个工具', at: '2026-12-11T03:00:00.000Z' },
      { id: 'mcpToolCall', status: 'supported', detail: 'tools/call get_engine_capabilities 返回真实清单', at: '2026-12-11T03:00:00.000Z' },
    ],
  });
  const matrix = capabilityMatrix(model, provider, { now: NOW });
  assert.equal(matrix.readyForRole, true, 'MCP 策略满足即可绑定导演');
  assert.equal(matrix.satisfiedStrategy, 'mcp-agent');
});

test('声明 MCP 支持但没有任何实测取证：仍是未验证，不允许绑定', () => {
  const model = cliModel({
    capabilities: { mcpClient: true, mcpTools: true, mcpToolCall: true },
    items: [{ id: 'text', status: 'supported', detail: 'ok', at: '2026-12-11T03:00:00.000Z' }],
  });
  const matrix = capabilityMatrix(model, provider, { now: NOW });
  assert.equal(matrix.readyForRole, false, '声明不等于实测');
  const mcp = matrix.strategies.find(s => s.id === 'mcp-agent');
  assert.equal(mcp.ok, false);
  assert.deepEqual(mcp.gaps.map(g => g.id).sort(), ['mcpClient', 'mcpToolCall', 'mcpTools']);
});

test('探测过期时两条策略都不放行（策略不能绕过探测有效期）', () => {
  const stale = capabilityMatrix(
    cliModel({
      items: [
        { id: 'text', status: 'supported', detail: 'ok', at: '2026-01-01T00:00:00.000Z' },
        { id: 'tools', status: 'supported', detail: 'ok', at: '2026-01-01T00:00:00.000Z' },
        { id: 'toolResult', status: 'supported', detail: 'ok', at: '2026-01-01T00:00:00.000Z' },
      ],
      testedAt: '2026-01-01T00:00:00.000Z',
    }),
    provider,
    { now: NOW },
  );
  assert.equal(stale.probe.state, 'stale');
  assert.equal(stale.readyForRole, false);
});
