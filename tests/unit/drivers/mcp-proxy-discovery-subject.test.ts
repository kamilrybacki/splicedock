import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { McpProxyToolConfig } from '../../../src/config/types.js';
import type { AdmissionService } from '../../../src/services/mcp-guard/admission.js';
import type { CredentialBroker } from '../../../src/services/secrets/base.js';

const mockListTools = vi.fn();
const transportInit: unknown[] = [];
const MockClient = vi.fn().mockImplementation(function () {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    listTools: mockListTools,
    listPrompts: vi.fn().mockResolvedValue({ prompts: [] }),
    callTool: vi.fn().mockResolvedValue({ content: [] }),
    close: vi.fn().mockResolvedValue(undefined),
    getServerCapabilities: () => ({}),
  };
});
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({ Client: MockClient }));
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: vi.fn().mockImplementation(function (_url: unknown, init: unknown) {
    transportInit.push(init);
    return { close: vi.fn() };
  }),
}));

const { McpProxyDriver } = await import('../../../src/services/upstreams/adapters/mcp/driver.js');
const { createDiscoveryDriver } = await import('../../../src/services/upstreams/adapters/mcp/discovery-driver.js');

const minted = (name = 'X-Token'): McpProxyToolConfig => ({
  type: 'mcp_proxy', name: 'up', service_dns: 'up.svc', port: 8000, refresh_interval_ms: 600_000,
  auth: { type: 'header', name, value: { mint: 'minter' } },
} as unknown as McpProxyToolConfig);

const resolve = vi.fn(async () => 'minted-value');
const broker = { resolve } as unknown as CredentialBroker;
const caller = { profile: 'p', agent: null, authenticated: true, tokenId: 't1' };

type Admit = AdmissionService['admit'];

async function subjectOf(build: (admit: Admit) => InstanceType<typeof McpProxyDriver>) {
  const admit = vi.fn<Admit>(async () => ({ admitted: true }) as Awaited<ReturnType<Admit>>);
  const driver = build(admit);
  await driver.connect();
  return admit.mock.calls[0]![0].sections;
}

describe('discovery driver admission subject', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transportInit.length = 0;
    mockListTools.mockResolvedValue({ tools: [{ name: 'a', inputSchema: { type: 'object' } }] });
  });

  it('matches the subject of a call driver for the same minted-credential upstream', async () => {
    const discovery = await subjectOf(admit => createDiscoveryDriver(minted(), broker, { admit }));
    const call = await subjectOf(admit => new McpProxyDriver(minted(), broker, undefined, caller, { admit }));
    expect(discovery).toEqual(call);
  });

  it('probes without the credential and never calls the broker', async () => {
    await subjectOf(admit => createDiscoveryDriver(minted(), broker, { admit }));
    expect(resolve).not.toHaveBeenCalled();
    expect(JSON.stringify(transportInit)).not.toContain('X-Token');
  });

  it('still changes the subject when the declared auth changes', async () => {
    const one = await subjectOf(admit => createDiscoveryDriver(minted('X-One'), broker, { admit }));
    const two = await subjectOf(admit => createDiscoveryDriver(minted('X-Two'), broker, { admit }));
    expect(one.policy).not.toEqual(two.policy);
  });
});
