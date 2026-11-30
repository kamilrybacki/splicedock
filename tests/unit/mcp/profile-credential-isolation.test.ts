import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import type { McpProxyDriver } from '../../../src/services/upstreams/adapters/mcp/driver.js';
import type { McpProxyToolConfig } from '../../../src/config/types.js';
import { unusedBroker } from '../../helpers/broker.js';

const handlers = new Map<string, (req: unknown) => unknown>();
const built = vi.hoisted(() => ({ configs: [] as Array<{ name: string; auth?: unknown }>, connectError: null as Error | null }));

vi.mock('@modelcontextprotocol/sdk/server/index.js', () => ({
  Server: vi.fn().mockImplementation(function () {
    return {
      setRequestHandler: vi.fn((schema: string, handler: (req: unknown) => unknown) => {
        handlers.set(schema, handler);
      }),
      connect: vi.fn(),
      getClientVersion: vi.fn(() => undefined),
    };
  }),
}));

vi.mock('@modelcontextprotocol/sdk/types.js', () => ({
  ListToolsRequestSchema: 'ListToolsRequestSchema',
  CallToolRequestSchema: 'CallToolRequestSchema',
}));

vi.mock('@modelcontextprotocol/sdk/server/sse.js', () => ({
  SSEServerTransport: vi.fn(),
}));

vi.mock('../../../src/services/upstreams/adapters/mcp/driver.js', () => ({
  proxyDriverKey: (namespace: string, identity?: { profile: string; agent: string | null }) =>
    identity === undefined
      ? namespace
      : `${namespace}\u0000${identity.profile}\u0000${identity.agent === null ? '0' : `1${identity.agent}`}`,
  usesMintedCredential: (auth?: { value?: unknown; token?: unknown }) =>
    auth !== undefined && JSON.stringify(auth).includes('"mint"'),
  proxyDriverNamespace: (key: string) => key.split('\u0000')[0],
  McpProxyDriver: class {
    constructor(public readonly config: { name: string; auth?: unknown }) {
      built.configs.push(config);
    }
    async connect(): Promise<void> {
      if (built.connectError) throw built.connectError;
    }
    async callTool(): Promise<unknown> {
      return { content: [{ type: 'text', text: 'ok' }] };
    }
  },
}));

const { buildMcpServer } = await import('../../../src/services/mcp/adapters/express/server.js');

const BASE_AUTH = { type: 'bearer' as const, token: { from: 'env:BASE_TOKEN' } };
const MINT_AUTH = { type: 'bearer' as const, token: { mint: 'vault_token' } };

function makeProxyConfig(auth: unknown = BASE_AUTH): McpProxyToolConfig {
  return {
    type: 'mcp_proxy',
    name: 'vault',
    service_dns: 'vault-headless.default.svc.cluster.local',
    port: 8000,
    transport: 'streamable_http',
    refresh_interval_ms: 600_000,
    auth,
  } as McpProxyToolConfig;
}

function makeRegistry(auth: unknown = BASE_AUTH): { profileService: ProfileService; toolRegistry: ToolRegistry } {
  const toolRegistry = new ToolRegistry();
  const proxyConfig = makeProxyConfig(auth);
  toolRegistry.addFileTool({
    id: 'vault__read_secret',
    driver: 'mcp_proxy',
    source: 'file',
    config: proxyConfig,
    mcpDef: { name: 'vault__read_secret', description: 'read', inputSchema: { type: 'object' as const } },
  });
  const profileRegistry = new ProfileRegistry();
  profileRegistry.addFileProfile('worker', { tools: ['vault__*'] });
  profileRegistry.addFileProfile('plain', { tools: ['vault__*'] });
  return { profileService: new ProfileService(profileRegistry, toolRegistry), toolRegistry };
}

function callHandler(): Promise<{ content: Array<{ text: string }>; isError?: boolean }> {
  const handler = handlers.get('CallToolRequestSchema') as (
    req: unknown,
    extra: unknown,
  ) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
  return handler({ params: { name: 'vault__read_secret', arguments: {} } }, { signal: undefined });
}

const resolver = { resolve: async () => ['10.0.0.1'] } as never;

function build(profile: string, drivers: Map<string, McpProxyDriver>, auth: unknown = MINT_AUTH, agent: string | null = null) {
  const { profileService, toolRegistry } = makeRegistry(auth);
  buildMcpServer(
    profile,
    profileService,
    drivers,
    toolRegistry,
    [],
    [makeProxyConfig(auth)],
    resolver,
    agent,
    undefined,
    unusedBroker());
}

describe('tool-level minted mcp_proxy credentials', () => {
  beforeEach(() => {
    handlers.clear();
    built.configs.length = 0;
    built.connectError = null;
  });

  it('gives each profile its own driver when the tool auth is minted', async () => {
    const drivers = new Map<string, McpProxyDriver>();
    build('worker', drivers);
    await callHandler();
    build('plain', drivers);
    await callHandler();

    expect(drivers.has('vault\u0000worker\u00000')).toBe(true);
    expect(drivers.has('vault\u0000plain\u00000')).toBe(true);
    expect(drivers.has('vault')).toBe(false);
    expect(built.configs).toHaveLength(2);
  });

  it('shares one driver across profiles when the tool auth is static', async () => {
    const drivers = new Map<string, McpProxyDriver>([['vault', { callTool: async () => ({ content: [] }) } as unknown as McpProxyDriver]]);
    build('worker', drivers, BASE_AUTH);
    await callHandler();
    build('plain', drivers, BASE_AUTH);
    await callHandler();

    expect(built.configs).toHaveLength(0);
    expect(drivers.size).toBe(1);
  });

  it('gives each agent of one profile its own driver', async () => {
    const drivers = new Map<string, McpProxyDriver>();
    build('worker', drivers, MINT_AUTH, 'builder');
    await callHandler();
    build('worker', drivers, MINT_AUTH, 'reviewer');
    await callHandler();

    expect(built.configs).toHaveLength(2);
    expect(drivers.has('vault\u0000worker\u00001builder')).toBe(true);
    expect(drivers.has('vault\u0000worker\u00001reviewer')).toBe(true);
    expect(drivers.size).toBe(2);
  });

  it('does not reuse the driver of an agent named "_" for a caller without an agent', async () => {
    const drivers = new Map<string, McpProxyDriver>();
    build('worker', drivers, MINT_AUTH, '_');
    await callHandler();
    build('worker', drivers, MINT_AUTH, null);
    await callHandler();

    expect(built.configs).toHaveLength(2);
    expect(drivers.size).toBe(2);
  });

  it('reuses an already-open profile-scoped connection', async () => {
    const drivers = new Map<string, McpProxyDriver>();
    build('worker', drivers);
    await callHandler();
    await callHandler();

    expect(built.configs).toHaveLength(1);
  });

  it('surfaces an identity refusal from the lazy connect instead of hiding it', async () => {
    built.connectError = new Error('credential_identity_unauthenticated');
    const drivers = new Map<string, McpProxyDriver>();
    build('worker', drivers);

    await expect(callHandler()).rejects.toThrow('credential_identity_unauthenticated');
    expect(drivers.size).toBe(0);
  });

  it('still reports a missing driver when the lazy connect fails for another reason', async () => {
    built.connectError = new Error('ECONNREFUSED');
    const drivers = new Map<string, McpProxyDriver>();
    build('worker', drivers);

    await expect(callHandler()).rejects.toThrow(/No proxy driver/);
  });
});
