import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerToolRoutes } from '../../../src/services/admin/adapters/fastify/routes/tools.js';
import { registerMcpUpstreamRoutes } from '../../../src/services/admin/adapters/fastify/routes/mcp/upstreams.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ToolService } from '../../../src/services/tools/base.js';
import { McpUpstreamManager } from '../../../src/services/upstreams/base.js';
import { loadRuntimeTools } from '../../../src/services/tools/runtime/loader.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import type { McpProxyToolConfig } from '../../../src/config/types.js';

// A tool definition carries its own credentials, `mint:` included. The admin
// API and the stored-row loaders accept it; the provider name is resolved at
// call time, per caller.

const httpBase = {
  type: 'http', name: 'get_user', namespace: 'myapi', description: 'Get a user',
  method: 'GET', url: 'https://api.example.com/users/{id}',
  params: [{ name: 'id', in: 'path', required: true }],
};
const bearerMint = { ...httpBase, auth: { type: 'bearer', token: { mint: 'gh' } } };
const headerMint = { ...httpBase, auth: { type: 'header', name: 'X-Key', value: { mint: 'gh' } } };
const upstreamMint = {
  name: 'my-up', service_dns: 'a.tools.svc', port: 8000,
  auth: { type: 'bearer', token: { mint: 'gh' } },
};

describe('admin tool routes accept tool-level mint', () => {
  let app: FastifyInstance;
  let store: SplicedockStore;

  beforeEach(async () => {
    const registry = new ToolRegistry();
    store = await SplicedockStore.open(':memory:');
    app = Fastify({ logger: false });
    registerToolRoutes(app, registry, new ToolService(registry), store);
    await app.ready();
  });
  afterEach(async () => { await app.close(); await store.close(); });

  it.each([
    ['bearer token', bearerMint],
    ['header value', headerMint],
  ])('POST stores an http tool with a minted %s', async (_label, payload) => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/tools', payload });
    expect(res.statusCode).toBe(201);
    const rows = await store.listRuntimeTools();
    expect((rows[0]!.config as { auth: unknown }).auth).toEqual(payload.auth);
  });

  it('PUT replaces static auth with a minted one', async () => {
    const valid = { ...httpBase, auth: { type: 'none' } };
    expect((await app.inject({ method: 'POST', url: '/api/v1/tools', payload: valid })).statusCode).toBe(201);

    const res = await app.inject({ method: 'PUT', url: '/api/v1/tools/myapi__get_user', payload: bearerMint });
    expect(res.statusCode).toBe(200);
    const rows = await store.listRuntimeTools();
    expect((rows[0]!.config as { auth: unknown }).auth).toEqual(bearerMint.auth);
  });
});

describe('admin mcp-upstream routes accept tool-level mint', () => {
  let app: FastifyInstance;
  let configs: McpProxyToolConfig[];

  beforeEach(async () => {
    configs = [];
    const log = { info: vi.fn(), warn: vi.fn() };
    const mgr = new McpUpstreamManager(
      configs, { removeUpstreamTools: vi.fn() } as never, { refreshOne: vi.fn(async () => undefined) }, undefined, log,
    );
    app = Fastify({ logger: false });
    registerMcpUpstreamRoutes(app, mgr, ['*.tools.svc']);
    await app.ready();
  });
  afterEach(async () => { await app.close(); });

  it('POST registers an upstream with minted auth', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/mcp-upstreams', payload: upstreamMint });
    expect(res.statusCode).toBe(201);
    expect(configs.map(c => c.name)).toEqual(['my-up']);
  });
});

describe('stored rows with tool-level mint reload', () => {
  const noopLog = { info() {}, warn() {} };
  let store: SplicedockStore;

  beforeEach(async () => { store = await SplicedockStore.open(':memory:'); });
  afterEach(async () => { await store.close(); });

  it('loadRuntimeTools loads a minted row', async () => {
    const registry = new ToolRegistry();
    await store.upsertRuntimeTool('myapi__get_user', 'http', bearerMint as never);

    const summary = await loadRuntimeTools(store, registry, new ToolService(registry), noopLog);

    expect(summary.loaded).toBe(1);
    expect(summary.skipped_invalid).toBe(0);
    expect(registry.getTool('myapi__get_user')).toBeDefined();
  });

  it('McpUpstreamManager.syncFromStore loads a minted upstream', async () => {
    await store.upsertRuntimeTool('my-up', 'mcp_proxy', { type: 'mcp_proxy', ...upstreamMint } as never);
    const configs: McpProxyToolConfig[] = [];
    const mgr = new McpUpstreamManager(
      configs, { removeUpstreamTools: vi.fn() } as never, { refreshOne: vi.fn(async () => undefined) },
      store, { info: vi.fn(), warn: vi.fn() },
    );

    await mgr.syncFromStore();

    expect(configs.map(c => c.name)).toEqual(['my-up']);
  });

  it('McpUpstreamManager.syncFromStore checks new upstreams at the same time, so a slow one holds up no other', async () => {
    for (const name of ['slow', 'works']) await store.upsertRuntimeTool(name, 'mcp_proxy', { type: 'mcp_proxy', ...upstreamMint, name } as never);
    const checked: string[] = [];
    let answer!: () => void;
    const refreshOne = vi.fn(async (cfg: McpProxyToolConfig) => {
      checked.push(cfg.name);
      if (cfg.name === 'slow') await new Promise<void>((resolve) => { answer = resolve; });
    });
    const mgr = new McpUpstreamManager([], { removeUpstreamTools: vi.fn() } as never, { refreshOne }, store, { info: vi.fn(), warn: vi.fn() });
    const sync = mgr.syncFromStore();
    await vi.waitFor(() => { expect(checked.sort()).toEqual(['slow', 'works']); });
    answer();
    await sync;
    await mgr.syncFromStore(); // nothing changed, nothing to check
    expect(refreshOne).toHaveBeenCalledTimes(2);
  });
});
