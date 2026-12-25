import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { toolSchema } from '../../../src/config/schema.js';
import type { McpProxyToolConfig } from '../../../src/config/types.js';
import type { InvalidationKind } from '../../../src/contracts/outbound/invalidation/bus.js';
import type { RuntimeToolDriver } from '../../../src/contracts/outbound/repositories.js';
import {
  registerToolProposalRoutes,
  type ToolProposalRoutesDeps,
} from '../../../src/services/admin/adapters/fastify/routes/tool-proposals.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { ToolService } from '../../../src/services/tools/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { McpUpstreamManager } from '../../../src/services/upstreams/base.js';

const HTTP_CONFIG = {
  type: 'http', name: 'get_user', namespace: 'myapi', description: 'Get a user',
  method: 'GET', url: 'https://api.example.com/users/{id}',
  params: [{ name: 'id', in: 'path', required: true }], auth: { type: 'none' },
};
const CLI_CONFIG = {
  type: 'cli', name: 'lookup', namespace: 'net', description: 'DNS lookup',
  command: 'dig', args: ['+short'], params: [],
};
const MCP_CONFIG = { type: 'mcp_proxy', name: 'docs', service_dns: 'docs.mcp.svc.cluster.local', port: 8000 };
const PASSTHROUGH_CONFIG = { type: 'cli_passthrough', name: 'kubectl', description: 'kubectl', command: 'kubectl' };

interface SeedOpts {
  readonly id: string;
  readonly toolId: string;
  readonly driver: RuntimeToolDriver;
  readonly config: object;
  readonly auth?: object | null;
}

function mcpConfig(raw: object): McpProxyToolConfig {
  const parsed = toolSchema.parse(raw);
  if (parsed.type !== 'mcp_proxy') throw new Error('not an mcp_proxy config');
  return parsed;
}

interface Published { readonly kind: InvalidationKind; readonly key: string | undefined }

describe('tool proposal admin routes', () => {
  let app: FastifyInstance;
  let store: SplicedockStore;
  let registry: ToolRegistry;
  let published: Published[];
  let upstreamConfigs: McpProxyToolConfig[];
  let refreshOne: ReturnType<typeof vi.fn<(cfg: McpProxyToolConfig) => Promise<void>>>;
  let deps: ToolProposalRoutesDeps;

  const seed = async (o: SeedOpts): Promise<void> => {
    await store.insertToolProposal({
      id: o.id,
      tool_id: o.toolId,
      driver: o.driver,
      proposal_json: JSON.stringify(o.config),
      auth_requirement_json: o.auth ? JSON.stringify(o.auth) : null,
      rationale: 'because',
      findings_json: '[]',
      matching_profiles_json: '["ops"]',
      proposed_by: 'agent',
      created_at: 1000,
    });
  };
  const seedHttp = (id = 'p-http'): Promise<void> => seed({ id, toolId: 'myapi__get_user', driver: 'http', config: HTTP_CONFIG });
  const seedCli = (id = 'p-cli'): Promise<void> => seed({ id, toolId: 'net__lookup', driver: 'cli', config: CLI_CONFIG });
  const seedMcp = (id = 'p-mcp', config: object = MCP_CONFIG): Promise<void> =>
    seed({ id, toolId: 'docs', driver: 'mcp_proxy', config });

  const build = async (override: Partial<ToolProposalRoutesDeps> = {}, hook?: (a: FastifyInstance) => void): Promise<void> => {
    deps = {
      store,
      toolRegistry: registry,
      toolService: new ToolService(registry),
      cliWhitelist: ['dig'],
      mcpUpstreamAllowlist: ['*.mcp.svc.cluster.local'],
      invalidation: { publish: async (kind, key) => { published.push({ kind, key }); } },
      mcpUpstreams: new McpUpstreamManager(
        upstreamConfigs, registry, { refreshOne }, store, { info: () => undefined, warn: () => undefined },
      ),
      ...override,
    };
    app = Fastify({ logger: false });
    hook?.(app);
    registerToolProposalRoutes(app, deps);
    await app.ready();
  };

  beforeEach(async () => {
    store = await SplicedockStore.open(':memory:');
    registry = new ToolRegistry();
    published = [];
    upstreamConfigs = [];
    refreshOne = vi.fn(async () => undefined);
    await build();
  });
  afterEach(async () => { await app.close(); await store.close(); });

  const post = (url: string, payload?: object) =>
    app.inject({ method: 'POST', url, ...(payload ? { payload } : {}) });
  const errCode = (res: { json(): unknown }): string => {
    const body = res.json();
    if (typeof body !== 'object' || body === null || !('error' in body)) throw new Error('no error envelope');
    const e = (body as { error: { code: string } }).error;
    return e.code;
  };

  // A concurrent request decides the proposal between this request's pending
  // check and its UPDATE: the route reads a stale pending row, the guarded
  // UPDATE matches nothing, and the route must not report its own success.
  const loseRace = async (id: string): Promise<void> => {
    const stale = await store.getToolProposal(id);
    if (!stale) throw new Error(`seed ${id} first`);
    await store.resolveToolProposal(id, 'rejected', 'eve', 1, 'first');
    vi.spyOn(store, 'getToolProposal').mockResolvedValueOnce(stale);
  };

  describe('a request that loses the decision race', () => {
    it('approve answers 409 already_decided and keeps the winning decision', async () => {
      await seedHttp();
      await loseRace('p-http');
      const res = await post('/api/v1/tool-proposals/p-http/approve');
      expect(res.statusCode).toBe(409);
      expect(errCode(res)).toBe('already_decided');
      expect(await store.getToolProposal('p-http')).toMatchObject({ status: 'rejected', decided_by: 'eve' });
    });

    it.each([
      ['tool', 'p-http', 'myapi__get_user'],
      ['MCP server', 'p-mcp', 'docs'],
    ])('approve leaves no %s behind that was rejected meanwhile', async (_kind, id, toolId) => {
      await (id === 'p-http' ? seedHttp() : seedMcp());
      await loseRace(id);
      expect((await post(`/api/v1/tool-proposals/${id}/approve`)).statusCode).toBe(409);
      expect(registry.getAllTools()).toEqual([]);
      expect(upstreamConfigs).toEqual([]);
      expect(await store.listRuntimeTools()).toEqual([]);
      expect(published).toEqual([{ kind: 'tools', key: toolId }, { kind: 'tools', key: toolId }]);
    });

    it('approve keeps the tool when the other decision was an approval as well', async () => {
      await seedHttp();
      const stale = await store.getToolProposal('p-http');
      await store.resolveToolProposal('p-http', 'approved', 'eve', 1, 'first');
      vi.spyOn(store, 'getToolProposal').mockResolvedValueOnce(stale);
      expect((await post('/api/v1/tool-proposals/p-http/approve')).statusCode).toBe(409);
      expect(registry.getTool('myapi__get_user')).toBeDefined();
    });

    it('reject answers 409 already_decided and keeps the winning note', async () => {
      await seedHttp();
      await loseRace('p-http');
      const res = await post('/api/v1/tool-proposals/p-http/reject', { note: 'late' });
      expect(res.statusCode).toBe(409);
      expect(errCode(res)).toBe('already_decided');
      expect((await store.getToolProposal('p-http'))?.decision_note).toBe('first');
    });

    it('complete stays idempotent and echoes the winning status', async () => {
      await seedHttp();
      await loseRace('p-http');
      const res = await post('/api/v1/tool-proposals/p-http/complete');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, id: 'p-http', status: 'rejected' });
    });
  });

  describe('GET /api/v1/tool-proposals', () => {
    it('lists nothing on an empty store', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/tool-proposals' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: [] });
    });

    it('returns parsed views and filters by each valid status', async () => {
      await seedHttp('a');
      await seedCli('b');
      await seedMcp('c');
      await post('/api/v1/tool-proposals/b/reject');
      await post('/api/v1/tool-proposals/c/complete');

      const all = (await app.inject({ method: 'GET', url: '/api/v1/tool-proposals' })).json().data;
      expect(all).toHaveLength(3);
      const first = all.find((p: { id: string }) => p.id === 'a');
      expect(first).toMatchObject({ toolId: 'myapi__get_user', driver: 'http', status: 'pending', proposedBy: 'agent', matchingProfiles: ['ops'], findings: [] });
      expect(first.config.url).toBe('https://api.example.com/users/{id}');

      for (const [status, id] of [['pending', 'a'], ['rejected', 'b'], ['approved', 'c']] as const) {
        const res = await app.inject({ method: 'GET', url: `/api/v1/tool-proposals?status=${status}` });
        expect(res.statusCode).toBe(200);
        expect(res.json().data.map((p: { id: string }) => p.id)).toEqual([id]);
      }
    });

    it('400s on an unknown status', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/tool-proposals?status=done' });
      expect(res.statusCode).toBe(400);
      expect(errCode(res)).toBe('bad_request');
    });

    it('400s on an empty status value instead of treating it as unfiltered', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/tool-proposals?status=' });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('GET /api/v1/tool-proposals/:id', () => {
    it('returns the proposal view including its auth requirement', async () => {
      await seed({ id: 'x', toolId: 'myapi__get_user', driver: 'http', config: HTTP_CONFIG, auth: { type: 'bearer', hint: 'api token' } });
      const res = await app.inject({ method: 'GET', url: '/api/v1/tool-proposals/x' });
      expect(res.statusCode).toBe(200);
      expect(res.json().data).toMatchObject({ id: 'x', authRequirement: { type: 'bearer', hint: 'api token' }, rationale: 'because' });
    });

    it('404s on an unknown id', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/tool-proposals/missing' });
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toEqual({ code: 'not_found', message: "Proposal 'missing' not found" });
    });
  });

  describe('POST /:id/approve', () => {
    it('404s on an unknown proposal', async () => {
      expect((await post('/api/v1/tool-proposals/nope/approve')).statusCode).toBe(404);
    });

    it('approves an http proposal: persists, registers, publishes and resolves', async () => {
      await seedHttp();
      const res = await post('/api/v1/tool-proposals/p-http/approve');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, id: 'p-http', toolId: 'myapi__get_user', status: 'approved' });

      const entry = registry.getTool('myapi__get_user');
      expect(entry).toMatchObject({ driver: 'http', source: 'runtime' });
      const runtime = await store.listRuntimeTools();
      expect(runtime.map(r => [r.id, r.driver, r.created_by])).toEqual([['myapi__get_user', 'http', 'admin-ui']]);
      expect(published).toEqual([{ kind: 'tools', key: 'myapi__get_user' }]);
      const row = await store.getToolProposal('p-http');
      expect(row).toMatchObject({ status: 'approved', decided_by: 'admin-ui', decision_note: 'Approved via Admin UI' });
    });

    it('works without an invalidation publisher', async () => {
      await app.close();
      await build({ invalidation: undefined });
      await seedHttp();
      expect((await post('/api/v1/tool-proposals/p-http/approve')).statusCode).toBe(200);
      expect(published).toEqual([]);
    });

    it('attributes the decision to the authenticated admin identity', async () => {
      await app.close();
      await build({}, a => a.addHook('onRequest', async (req) => { req.adminIdentity = 'alice@example.com'; }));
      await seedHttp();
      await post('/api/v1/tool-proposals/p-http/approve');
      expect((await store.getToolProposal('p-http'))?.decided_by).toBe('alice@example.com');
      expect((await store.listRuntimeTools())[0]?.created_by).toBe('alice@example.com');
    });

    it('approves a whitelisted cli proposal', async () => {
      await seedCli();
      const res = await post('/api/v1/tool-proposals/p-cli/approve');
      expect(res.statusCode).toBe(200);
      expect(registry.getTool('net__lookup')).toMatchObject({ driver: 'cli', source: 'runtime' });
      expect(published).toEqual([{ kind: 'tools', key: 'net__lookup' }]);
    });

    it.each([
      ['not on the whitelist', ['host']],
      ['the whitelist is empty', []],
    ])('400s on a cli proposal when %s, leaving it pending', async (_label, cliWhitelist) => {
      await app.close();
      await build({ cliWhitelist });
      await seedCli();
      const res = await post('/api/v1/tool-proposals/p-cli/approve');
      expect(res.statusCode).toBe(400);
      expect(res.json().error.message).toBe("CLI command 'dig' is not in server.cli_whitelist");
      expect(registry.getTool('net__lookup')).toBeUndefined();
      expect((await store.getToolProposal('p-cli'))?.status).toBe('pending');
      expect(await store.listRuntimeTools()).toEqual([]);
    });

    it('400s on a cli proposal when no whitelist is configured at all', async () => {
      await app.close();
      await build({ cliWhitelist: undefined });
      await seedCli();
      expect((await post('/api/v1/tool-proposals/p-cli/approve')).statusCode).toBe(400);
    });

    it('409s when a tool with the same id is already registered', async () => {
      await seedHttp();
      await post('/api/v1/tool-proposals/p-http/approve');
      await seedHttp('p-http-2');
      const res = await post('/api/v1/tool-proposals/p-http-2/approve');
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toEqual({ code: 'conflict', message: "Tool 'myapi__get_user' already exists" });
      expect((await store.getToolProposal('p-http-2'))?.status).toBe('pending');
    });

    it('409s when a tool and an MCP server would share their id, and changes nothing', async () => {
      const server = { ...MCP_CONFIG, name: 'myapi__get_user' };
      await store.upsertRuntimeTool('myapi__get_user', 'mcp_proxy', mcpConfig(server));
      await seedHttp();
      const tool = await post('/api/v1/tool-proposals/p-http/approve');
      expect([tool.statusCode, tool.json().error.message]).toEqual([409, "An MCP server is called 'myapi__get_user' already"]);
      expect(registry.getTool('myapi__get_user')).toBeUndefined();

      await store.deleteRuntimeTool('myapi__get_user', 'mcp_proxy');
      expect((await post('/api/v1/tool-proposals/p-http/approve')).statusCode).toBe(200);
      await seed({ id: 'p-server', toolId: 'myapi__get_user', driver: 'mcp_proxy', config: server });
      const upstream = await post('/api/v1/tool-proposals/p-server/approve');
      expect([upstream.statusCode, upstream.json().error.message]).toEqual([409, "A tool is called 'myapi__get_user' already"]);
      expect(upstreamConfigs).toEqual([]);
      expect((await store.getToolProposal('p-server'))?.status).toBe('pending');
    });

    it('409s on an already decided proposal and does not re-register', async () => {
      await seedHttp();
      await post('/api/v1/tool-proposals/p-http/reject');
      const res = await post('/api/v1/tool-proposals/p-http/approve');
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toEqual({ code: 'already_decided', message: "Proposal 'p-http' is already rejected" });
      expect(registry.getTool('myapi__get_user')).toBeUndefined();
    });

    it.each(['bearer', 'basic', 'header'])('refuses 1-click approval when %s credentials are required', async (type) => {
      await seed({ id: 'auth', toolId: 'myapi__get_user', driver: 'http', config: HTTP_CONFIG, auth: { type, hint: 'needs a secret' } });
      const res = await post('/api/v1/tool-proposals/auth/approve');
      expect(res.statusCode).toBe(400);
      expect(errCode(res)).toBe('credentials_required');
      expect(res.json().error.message).toContain(`requires ${type} credentials`);
      expect(res.json().error.message).toContain('/admin/tools/new?proposal=auth');
      expect(registry.getTool('myapi__get_user')).toBeUndefined();
      expect((await store.getToolProposal('auth'))?.status).toBe('pending');
    });

    it('url-encodes the proposal id in the credentials hint', async () => {
      await seed({ id: 'a b', toolId: 'myapi__get_user', driver: 'http', config: HTTP_CONFIG, auth: { type: 'bearer', hint: 'tok' } });
      const res = await post('/api/v1/tool-proposals/a%20b/approve');
      expect(res.json().error.message).toContain('proposal=a%20b');
    });

    it('allows approval when the declared auth requirement is none', async () => {
      await seed({ id: 'open', toolId: 'myapi__get_user', driver: 'http', config: HTTP_CONFIG, auth: { type: 'none', hint: 'public API' } });
      expect((await post('/api/v1/tool-proposals/open/approve')).statusCode).toBe(200);
    });

    it('422s when the stored config no longer passes schema validation', async () => {
      await seed({ id: 'bad', toolId: 'myapi__get_user', driver: 'http', config: { ...HTTP_CONFIG, method: 'TRACE' } });
      const res = await post('/api/v1/tool-proposals/bad/approve');
      expect(res.statusCode).toBe(422);
      expect(errCode(res)).toBe('validation_error');
      expect((await store.getToolProposal('bad'))?.status).toBe('pending');
    });

    it('400s on a cli_passthrough proposal, which cannot be created at runtime', async () => {
      await seed({ id: 'pt', toolId: 'kubectl', driver: 'cli', config: PASSTHROUGH_CONFIG });
      const res = await post('/api/v1/tool-proposals/pt/approve');
      expect(res.statusCode).toBe(400);
      expect(res.json().error.message).toBe('cli_passthrough proposals are not supported');
      expect((await store.getToolProposal('pt'))?.status).toBe('pending');
    });

    describe('mcp_proxy', () => {
      it('upserts the upstream, publishes by name and resolves the proposal', async () => {
        await seedMcp();
        const res = await post('/api/v1/tool-proposals/p-mcp/approve');
        expect(res.statusCode).toBe(200);
        expect(upstreamConfigs.map(c => c.name)).toEqual(['docs']);
        expect(refreshOne).toHaveBeenCalledTimes(1);
        expect(published).toEqual([{ kind: 'tools', key: 'docs' }]);
        expect((await store.getToolProposal('p-mcp'))?.status).toBe('approved');
        expect((await store.listRuntimeTools()).map(r => r.id)).toEqual(['docs']);
      });

      it('503s when the upstream manager is not enabled', async () => {
        await app.close();
        await build({ mcpUpstreams: undefined });
        await seedMcp();
        const res = await post('/api/v1/tool-proposals/p-mcp/approve');
        expect(res.statusCode).toBe(503);
        expect(errCode(res)).toBe('unavailable');
        expect((await store.getToolProposal('p-mcp'))?.status).toBe('pending');
      });

      it('403s when the host is outside the allowlist', async () => {
        await seedMcp('evil', { ...MCP_CONFIG, service_dns: 'evil.example.com' });
        const res = await post('/api/v1/tool-proposals/evil/approve');
        expect(res.statusCode).toBe(403);
        expect(res.json().error.message).toBe("Host 'evil.example.com' is not in server.mcp_upstream_allowlist");
        expect(upstreamConfigs).toEqual([]);
        expect(refreshOne).not.toHaveBeenCalled();
      });

      it('403s for every host when no allowlist is configured (fail closed)', async () => {
        await app.close();
        await build({ mcpUpstreamAllowlist: undefined });
        await seedMcp();
        expect((await post('/api/v1/tool-proposals/p-mcp/approve')).statusCode).toBe(403);
      });

      it('409s when an upstream with that name already exists', async () => {
        upstreamConfigs.push(mcpConfig(MCP_CONFIG));
        await app.close();
        await build();
        await seedMcp();
        const res = await post('/api/v1/tool-proposals/p-mcp/approve');
        expect(res.statusCode).toBe(409);
        expect(res.json().error.message).toBe("Upstream 'docs' already exists");
        expect(refreshOne).not.toHaveBeenCalled();
        expect((await store.getToolProposal('p-mcp'))?.status).toBe('pending');
      });
    });
  });

  describe('POST /:id/complete', () => {
    it('marks a pending proposal approved with the wizard note', async () => {
      await seedHttp();
      const res = await post('/api/v1/tool-proposals/p-http/complete');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, id: 'p-http', status: 'approved' });
      expect(await store.getToolProposal('p-http')).toMatchObject({
        status: 'approved', decided_by: 'admin-ui', decision_note: 'Saved via Add Tool wizard',
      });
      expect(registry.getTool('myapi__get_user')).toBeUndefined();
    });

    it('records the admin identity as the actor', async () => {
      await app.close();
      await build({}, a => a.addHook('onRequest', async (req) => { req.adminIdentity = 'bob'; }));
      await seedHttp();
      await post('/api/v1/tool-proposals/p-http/complete');
      expect((await store.getToolProposal('p-http'))?.decided_by).toBe('bob');
    });

    it('is idempotent: an already decided proposal reports its status untouched', async () => {
      await seedHttp();
      await post('/api/v1/tool-proposals/p-http/reject', { note: 'no' });
      const res = await post('/api/v1/tool-proposals/p-http/complete');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, id: 'p-http', status: 'rejected' });
      expect((await store.getToolProposal('p-http'))?.decision_note).toBe('no');
    });

    it('404s on an unknown proposal', async () => {
      expect((await post('/api/v1/tool-proposals/nope/complete')).statusCode).toBe(404);
    });
  });

  describe('POST /:id/reject', () => {
    it('rejects with a trimmed note', async () => {
      await seedHttp();
      const res = await post('/api/v1/tool-proposals/p-http/reject', { note: '  too broad  ' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, id: 'p-http', status: 'rejected' });
      expect(await store.getToolProposal('p-http')).toMatchObject({ status: 'rejected', decided_by: 'admin-ui', decision_note: 'too broad' });
      expect(registry.getTool('myapi__get_user')).toBeUndefined();
    });

    it('truncates the note to 400 characters', async () => {
      await seedHttp();
      await post('/api/v1/tool-proposals/p-http/reject', { note: 'x'.repeat(900) });
      expect((await store.getToolProposal('p-http'))?.decision_note).toBe('x'.repeat(400));
    });

    it.each([
      ['no body', undefined],
      ['a body without a note', {}],
      ['a whitespace-only note', { note: '   ' }],
      ['an empty note', { note: '' }],
      ['a non-string note', { note: 42 }],
    ])('stores a null note for %s', async (_label, body) => {
      await seedHttp();
      const res = await post('/api/v1/tool-proposals/p-http/reject', body);
      expect(res.statusCode).toBe(200);
      expect((await store.getToolProposal('p-http'))?.decision_note).toBeNull();
    });

    it('records the admin identity as the actor', async () => {
      await app.close();
      await build({}, a => a.addHook('onRequest', async (req) => { req.adminIdentity = 'carol'; }));
      await seedHttp();
      await post('/api/v1/tool-proposals/p-http/reject');
      expect((await store.getToolProposal('p-http'))?.decided_by).toBe('carol');
    });

    it('404s on an unknown proposal and 409s on an already decided one', async () => {
      expect((await post('/api/v1/tool-proposals/nope/reject')).statusCode).toBe(404);
      await seedHttp();
      await post('/api/v1/tool-proposals/p-http/complete');
      const res = await post('/api/v1/tool-proposals/p-http/reject', { note: 'late' });
      expect(res.statusCode).toBe(409);
      expect(errCode(res)).toBe('already_decided');
      expect((await store.getToolProposal('p-http'))?.status).toBe('approved');
    });
  });
});
