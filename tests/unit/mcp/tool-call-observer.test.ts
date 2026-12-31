import { describe, it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import type { ToolCallRecord } from '../../../src/services/tools/hooks.js';
import type { CallGuard } from '../../../src/services/mcp-guard/call-guard.js';
import type { McpProxyDriver } from '../../../src/services/upstreams/adapters/mcp/driver.js';
import { unusedBroker } from '../../helpers/broker.js';
import { cliPassthroughTool, mcpProxyTool } from '../../helpers/config.js';

function makeServer(opts: {
  toolReg: ToolRegistry;
  proxyDrivers?: Map<string, McpProxyDriver>;
  callGuard?: CallGuard;
  onToolCall: (r: ToolCallRecord) => void;
}) {
  const profiles = new ProfileRegistry();
  profiles.addFileProfile('ops', { tools: ['*'] });
  return buildMcpServer(
    'ops',
    new ProfileService(profiles, opts.toolReg),
    opts.proxyDrivers ?? new Map(),
    opts.toolReg,
    [],
    undefined,
    undefined,
    'agent-1',
    undefined,
    unusedBroker(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    opts.callGuard,
    [],
    undefined,
    opts.onToolCall,
  );
}

describe('onToolCall observer in MCP dispatch', () => {
  it('records mcp_proxy calls under configName with subtool name and never leaks args', async () => {
    const toolReg = new ToolRegistry();
    toolReg.replaceToolsForUpstream(
      mcpProxyTool({ name: 'grafana', service_dns: 'grafana.local', port: 8000, transport: 'streamable_http' }),
      [{ name: 'grafana__query_prometheus', description: 'q', inputSchema: { type: 'object' } }],
    );
    const fakeDriver = { callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })) };
    const seen: ToolCallRecord[] = [];
    const server = makeServer({
      toolReg,
      proxyDrivers: new Map([['grafana', fakeDriver as unknown as McpProxyDriver]]),
      onToolCall: (r) => seen.push(r),
    });
    const client = new Client({ name: 'test', version: '1.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);

    await client.callTool({ name: 'grafana__query_prometheus', arguments: { expr: 'SUPER_SECRET_ARG' } });
    await client.close();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      tool: 'grafana',
      decision: 'allow',
      rule: 'query_prometheus',
      argv_len: 1,
    });
    expect(JSON.stringify(seen)).not.toContain('SUPER_SECRET_ARG');
  });

  it('records MCP Guard call denials as deny under configName', async () => {
    const toolReg = new ToolRegistry();
    toolReg.replaceToolsForUpstream(
      mcpProxyTool({ name: 'grafana', service_dns: 'grafana.local', port: 8000, transport: 'streamable_http' }),
      [{ name: 'grafana__query_prometheus', description: 'q', inputSchema: { type: 'object' } }],
    );
    const callGuard: CallGuard = {
      isAdmitted: async () => true,
      releaseDenial: async () => null,
      checkCall: async () => ({ allowed: false, reason: 'outbound-secret', ruleIds: ['secret-exfil'] }),
      previewCall: async () => ({ allowed: true }),
      checkResult: async result => ({ ok: true, result, masked: 0 }),
      sendsPlaceholder: async () => false,
      recordSensitiveRead: async () => true,
    };
    const seen: ToolCallRecord[] = [];
    const server = makeServer({ toolReg, callGuard, onToolCall: (r) => seen.push(r) });
    const client = new Client({ name: 'test', version: '1.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);

    await client.callTool({ name: 'grafana__query_prometheus', arguments: { expr: 'x' } });
    await client.close();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      tool: 'grafana',
      decision: 'deny',
      rule: 'mcp_guard.secret-exfil',
      argv_len: 1,
    });
  });

  it('records http calls under configName', async () => {
    const toolReg = new ToolRegistry();
    toolReg.addFileTool({
      id: 'ask',
      driver: 'http',
      source: 'file',
      config: { type: 'http', name: 'ask', namespace: 'jev', description: 'a', method: 'GET', url: 'http://127.0.0.1:1', params: [], auth: { type: 'none' } },
      mcpDef: { name: 'ask', description: 'a', inputSchema: { type: 'object' } },
    });
    const seen: ToolCallRecord[] = [];
    const server = makeServer({ toolReg, onToolCall: (r) => seen.push(r) });
    const client = new Client({ name: 'test', version: '1.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);

    await client.callTool({ name: 'ask', arguments: { q: 'hi' } }).catch(() => undefined);
    await client.close();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ tool: 'ask', decision: 'allow', argv_len: 1 });
    expect(seen[0]?.rule).toBeUndefined();
  });

  it('records a cli call outside the whitelist as deny', async () => {
    const toolReg = new ToolRegistry();
    toolReg.addFileTool({
      id: 'demo__version',
      driver: 'cli',
      source: 'file',
      config: { type: 'cli', name: 'version', namespace: 'demo', description: 'v', command: 'node', args: ['--version'], params: [], timeout_ms: 1000, env: [], auth: 'none' },
      mcpDef: { name: 'demo__version', description: 'v', inputSchema: { type: 'object' } },
    });
    const seen: ToolCallRecord[] = [];
    const server = makeServer({ toolReg, onToolCall: (r) => seen.push(r) });
    const client = new Client({ name: 'test', version: '1.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);

    expect((await client.callTool({ name: 'demo__version', arguments: {} })).isError).toBe(true);
    await client.close();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ tool: 'version', decision: 'deny', rule: 'cli_whitelist' });
  });

  it('does not double-record cli_passthrough calls', async () => {
    const toolReg = new ToolRegistry();
    toolReg.addFileTool({
      id: 'gh__help',
      driver: 'cli_passthrough',
      source: 'file',
      config: cliPassthroughTool({ name: 'gh', command: 'gh', description: 'gh', timeout_ms: 1000, env: [] }),
      mcpDef: { name: 'gh__help', description: 'gh', inputSchema: { type: 'object' } },
    });
    const seen: ToolCallRecord[] = [];
    const server = makeServer({ toolReg, onToolCall: (r) => seen.push(r) });
    const client = new Client({ name: 'test', version: '1.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);

    await client.callTool({ name: 'gh__help', arguments: {} }).catch(() => undefined);
    await client.close();

    expect(seen).toHaveLength(0);
  });
});
