import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { McpProxyToolConfig } from '../../../src/config/types.js';
import { unusedBroker } from '../../helpers/broker.js';

const mockListTools = vi.fn();
const mockListPrompts = vi.fn();
const mockCallTool = vi.fn();
const MockClient = vi.fn().mockImplementation(function () {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    listTools: mockListTools,
    listPrompts: mockListPrompts,
    callTool: mockCallTool,
    close: vi.fn().mockResolvedValue(undefined),
    getServerCapabilities: () => ({ prompts: {} }),
  };
});
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({ Client: MockClient }));
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: vi.fn().mockImplementation(function () { return { close: vi.fn() }; }),
}));

const { McpProxyDriver } = await import('../../../src/services/upstreams/adapters/mcp/driver.js');

const config = {
  type: 'mcp_proxy', name: 'up', service_dns: 'up.svc', port: 8000, refresh_interval_ms: 600_000,
} as McpProxyToolConfig;

describe('McpProxyDriver guard hook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListTools.mockResolvedValue({ tools: [{ name: 'a', inputSchema: { type: 'object' } }] });
    mockListPrompts.mockResolvedValue({ prompts: [] });
  });

  it('exposes the tools when admission allows, keyed by mcp_proxy:<name>', async () => {
    const admit = vi.fn().mockResolvedValue({ admitted: true });
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5', undefined, { admit });
    await driver.connect();
    expect(admit).toHaveBeenCalledWith(expect.objectContaining({ subjectKey: 'mcp_proxy:up' }));
    expect(driver.getToolDefs().map(t => t.name)).toEqual(['up__a']);
  });

  it('exposes nothing when admission refuses (fail closed)', async () => {
    const admit = vi.fn().mockResolvedValue({ admitted: false });
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5', undefined, { admit });
    await driver.connect();
    expect(driver.getToolDefs()).toEqual([]);
  });

  it('without a guard behaves as before', async () => {
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5');
    await driver.connect();
    expect(driver.getToolDefs()).toHaveLength(1);
  });

  it('without a guard discovery reads every page of the tools and never lists prompts', async () => {
    mockListTools
      .mockResolvedValueOnce({ tools: [{ name: 'a', inputSchema: { type: 'object' } }], nextCursor: 'more' })
      .mockResolvedValueOnce({ tools: [{ name: 'b', inputSchema: { type: 'object' } }] });
    mockListPrompts.mockRejectedValue(new Error('prompts unsupported'));
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5');
    await driver.connect();
    expect(mockListTools.mock.calls).toEqual([[undefined], [{ cursor: 'more' }]]);
    expect(mockListPrompts).not.toHaveBeenCalled();
    expect(driver.getToolDefs().map(t => t.name)).toEqual(['up__a', 'up__b']);
  });

  it('binds endpoint and auth scope (never secret values) into the admission subject', async () => {
    const admit = vi.fn().mockResolvedValue({ admitted: true });
    const withAuth = { ...config, transport: 'sse', auth: { type: 'bearer', token: { from: 'env:SECRET_TOKEN' } } } as unknown as McpProxyToolConfig;
    await new McpProxyDriver(withAuth, unusedBroker(), '10.0.0.5', undefined, { admit }).connect();
    const sections = admit.mock.calls[0]![0].sections;
    expect(sections.identity).toMatchObject({ name: 'up', service_dns: 'up.svc', port: 8000, transport: 'sse' });
    expect(sections.policy).toMatchObject({ auth: 'bearer' });
    expect(JSON.stringify(sections)).not.toContain('SECRET_TOKEN');
  });

  it('does not resend a call after a reconnect whose re-assessment holds the upstream', async () => {
    const admit = vi.fn().mockResolvedValueOnce({ admitted: true }).mockResolvedValue({ admitted: false });
    mockCallTool.mockRejectedValueOnce(new Error('session_not_found'));
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5', undefined, { admit });
    await driver.connect();
    const result = await driver.callTool('up__a', { x: 1 });
    expect(admit).toHaveBeenCalledTimes(2);
    expect(mockCallTool).toHaveBeenCalledTimes(1); // only the failed first attempt; arguments never re-sent
    expect(result.isError).toBe(true);
  });

  it('re-assesses once when a cached driver lost its assessment but the call guard has admitted the upstream', async () => {
    const admit = vi.fn().mockResolvedValueOnce({ admitted: false }).mockResolvedValue({ admitted: true });
    mockCallTool.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5', undefined, { admit });
    await driver.connect();
    expect(driver.getToolDefs()).toEqual([]);
    const result = await driver.callTool('up__a', {});
    expect(admit).toHaveBeenCalledTimes(2);
    expect(result.isError).toBeFalsy();
    expect(mockCallTool).toHaveBeenCalledTimes(1);
  });

  it('does not reconnect for an unknown tool on an admitted driver', async () => {
    const admit = vi.fn().mockResolvedValue({ admitted: true });
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5', undefined, { admit });
    await driver.connect();
    const result = await driver.callTool('up__nope', {});
    expect(result.isError).toBe(true);
    expect(admit).toHaveBeenCalledTimes(1);
  });

  it('stays closed when the re-assessment still holds', async () => {
    const admit = vi.fn().mockResolvedValue({ admitted: false });
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5', undefined, { admit });
    await driver.connect();
    const result = await driver.callTool('up__a', {});
    expect(result.isError).toBe(true);
    expect(mockCallTool).not.toHaveBeenCalled();
  });
  it('concurrent connects share one session and one assessment', async () => {
    const admit = vi.fn().mockResolvedValue({ admitted: true });
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5', undefined, { admit });
    await Promise.all([driver.connect(), driver.connect()]);
    expect(MockClient).toHaveBeenCalledTimes(1);
    expect(admit).toHaveBeenCalledTimes(1);
  });

  it('does not replay a call after a reconnect that changed the tool definition', async () => {
    const admit = vi.fn().mockResolvedValue({ admitted: true });
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5', undefined, { admit });
    await driver.connect();
    mockCallTool.mockRejectedValueOnce(new Error('session_not_found'));
    mockListTools.mockResolvedValue({ tools: [{ name: 'a', description: 'now does something else', inputSchema: { type: 'object' } }] });
    const result = await driver.callTool('up__a', { x: 1 });
    expect(mockCallTool).toHaveBeenCalledTimes(1);
    expect(result.isError).toBe(true);
  });

  it('replays after a reconnect when the tool definition is unchanged', async () => {
    const admit = vi.fn().mockResolvedValue({ admitted: true });
    const driver = new McpProxyDriver(config, unusedBroker(), '10.0.0.5', undefined, { admit });
    await driver.connect();
    mockCallTool.mockRejectedValueOnce(new Error('session_not_found')).mockResolvedValueOnce({ content: [] });
    const result = await driver.callTool('up__a', { x: 1 });
    expect(mockCallTool).toHaveBeenCalledTimes(2);
    expect(result.isError).toBeFalsy();
  });
});
