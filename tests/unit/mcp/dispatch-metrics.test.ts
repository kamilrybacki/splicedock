import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { UnansweredCallError } from '../../../src/common/unanswered.js';
import { createPrometheusMetrics } from '../../../src/services/metrics/adapters/prometheus/index.js';
import { unusedBroker } from '../../helpers/broker.js';
import { mcpProxyTool } from '../../helpers/config.js';

const handlers = new Map<string, (req: unknown) => unknown>();

vi.mock('@modelcontextprotocol/server', () => ({
  Server: vi.fn().mockImplementation(function () {
    return {
      setRequestHandler: vi.fn((schema: string, handler: (req: unknown) => unknown) => { handlers.set(schema, (req: unknown, ctx?: unknown) => (handler as (r: unknown, c: unknown) => unknown)(req, ctx ?? { mcpReq: { signal: new AbortController().signal } })); }),
      connect: vi.fn(),
      getClientVersion: vi.fn(() => undefined),
    };
  }),
}));

const { buildMcpServer } = await import('../../../src/services/mcp/adapters/express/server.js');

function entry(name: string, driver: string) {
  const config = mcpProxyTool({ name: driver, service_dns: `${driver}.default.svc.cluster.local`, port: 8000, refresh_interval_ms: 600_000 });
  return { id: name, driver: 'mcp_proxy' as const, source: 'file' as const, config, mcpDef: { name, description: name, inputSchema: { type: 'object' as const } } };
}

describe('tool call metrics', () => {
  let metrics: ReturnType<typeof createPrometheusMetrics>;
  let call: (req: unknown) => Promise<{ isError?: boolean }>;
  const driver = { callTool: vi.fn() };

  beforeEach(() => {
    handlers.clear();
    driver.callTool.mockReset();
    const tools = new ToolRegistry();
    const profiles = new ProfileRegistry();
    tools.addFileTool(entry('alpha__search', 'alpha'));
    profiles.addFileProfile('p', { tools: ['alpha__*'] });
    metrics = createPrometheusMetrics();
    buildMcpServer('p', new ProfileService(profiles, tools), new Map([['alpha', driver]]) as never, tools,
      undefined, undefined, undefined, undefined, undefined, unusedBroker(), undefined, metrics);
    call = handlers.get('tools/call') as typeof call;
  });

  it('records duration on success and no error', async () => {
    driver.callTool.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    await call({ params: { name: 'alpha__search', arguments: {} } });
    const out = await metrics.registry.metrics();
    expect(out).toMatch(/splicedock_tool_call_duration_seconds_count\{[^}]*upstream="alpha"[^}]*tool="alpha__search"[^}]*\} 1/);
    expect(out).not.toMatch(/splicedock_tool_call_errors_total\{/);
  });

  it('counts tool_error when the result is an error', async () => {
    driver.callTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'bad' }] });
    await call({ params: { name: 'alpha__search', arguments: {} } });
    expect(await metrics.registry.metrics()).toMatch(/splicedock_tool_call_errors_total\{[^}]*kind="tool_error"[^}]*\} 1/);
  });

  it('counts exception when the driver throws', async () => {
    driver.callTool.mockRejectedValue(new Error('boom'));
    await call({ params: { name: 'alpha__search', arguments: {} } }).catch(() => undefined);
    const out = await metrics.registry.metrics();
    expect(out).toMatch(/splicedock_tool_call_errors_total\{[^}]*kind="exception"[^}]*\} 1/);
    expect(out).toMatch(/splicedock_tool_call_duration_seconds_count\{[^}]*\} 1/);
  });

  it('finds an MCP server whose name contains two underscores', async () => {
    const tools = new ToolRegistry();
    const profiles = new ProfileRegistry();
    for (const name of ['alpha', 'alpha__db']) tools.replaceToolsForUpstream(entry('x', name).config, [entry(`${name}__search`, name).mcpDef]);
    profiles.addFileProfile('p', { tools: ['*'] });
    const drivers = new Map(['alpha', 'alpha__db'].map((name) => [name, { callTool: async () => ({ content: [{ type: 'text', text: name }] }) }]));
    buildMcpServer('p', new ProfileService(profiles, tools), drivers as never, tools,
      undefined, undefined, undefined, undefined, undefined, unusedBroker(), undefined, metrics);
    const answer = await (handlers.get('tools/call') as typeof call)({ params: { name: 'alpha__db__search', arguments: {} } });
    expect(answer).toEqual({ content: [{ type: 'text', text: 'alpha__db' }] });
    expect(await metrics.registry.metrics()).toMatch(/splicedock_tool_call_duration_seconds_count\{[^}]*upstream="alpha__db"[^}]*\} 1/);
  });

  it('counts a call without an answer the same way, and tells the agent in the result', async () => {
    driver.callTool.mockRejectedValue(new UnansweredCallError("Upstream 'alpha'", 'it did not answer in time'));
    const text = "Upstream 'alpha' returned no result: it did not answer in time. The call may have taken effect, so check the state there before you send it again.";
    expect(await call({ params: { name: 'alpha__search', arguments: {} } })).toEqual({ content: [{ type: 'text', text }], isError: true });
    expect(await metrics.registry.metrics()).toMatch(/splicedock_tool_call_errors_total\{[^}]*kind="exception"[^}]*\} 1/);
  });
});
