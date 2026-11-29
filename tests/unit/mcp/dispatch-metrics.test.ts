import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { createPrometheusMetrics } from '../../../src/services/metrics/adapters/prometheus/index.js';
import type { McpProxyToolConfig } from '../../../src/config/types.js';
import { unusedBroker } from '../../helpers/broker.js';

const handlers = new Map<string, (req: unknown) => unknown>();

vi.mock('@modelcontextprotocol/sdk/server/index.js', () => ({
  Server: vi.fn().mockImplementation(function () {
    return {
      setRequestHandler: vi.fn((schema: string, handler: (req: unknown) => unknown) => { handlers.set(schema, handler); }),
      connect: vi.fn(),
      getClientVersion: vi.fn(() => undefined),
    };
  }),
}));
vi.mock('@modelcontextprotocol/sdk/types.js', () => ({
  ListToolsRequestSchema: 'ListToolsRequestSchema',
  CallToolRequestSchema: 'CallToolRequestSchema',
}));
vi.mock('@modelcontextprotocol/sdk/server/sse.js', () => ({ SSEServerTransport: vi.fn() }));

const { buildMcpServer } = await import('../../../src/services/mcp/adapters/express/server.js');

function entry(name: string, driver: string) {
  const config: McpProxyToolConfig = { type: 'mcp_proxy', name: driver, service_dns: `${driver}.default.svc.cluster.local`, port: 8000, refresh_interval_ms: 600_000 };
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
      undefined, undefined, undefined, undefined, undefined, undefined, unusedBroker(), undefined, metrics);
    call = handlers.get('CallToolRequestSchema') as typeof call;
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
});
