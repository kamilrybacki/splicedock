import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createAdminServer } from '../../src/services/admin/adapters/fastify/server.js';
import { builtinCliProfiles } from '../helpers/cli-profiles.js';
import { splicedockConfigSchema } from '../../src/config/schema.js';
import { SplicedockStore } from '../../src/services/database/adapters/store.js';
import { ApprovalService } from '../../src/services/approvals/base.js';
import { ToolRegistry } from '../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../src/services/profiles/registry.js';
import { ToolService } from '../../src/services/tools/base.js';
import { ProfileService } from '../../src/services/profiles/base.js';
import { PolicyStore } from '../../src/services/policy/base.js';
import { AuditBuffer } from '../../src/services/audit/base.js';
import { ToolMetrics } from '../../src/services/metrics/base.js';
import { CircuitBreaker } from '../../src/services/policy/breaker/index.js';

const TOKEN = 'admin-errors-test-placeholder';
const TOKEN_ENV = 'GATEWAY_ADMIN_TOKEN';
const httpTool = { type: 'http', name: 'get_user', namespace: 'crm', description: 'Get a user', method: 'GET', url: 'https://api.example.com/users' };

describe('errors of the admin API', () => {
  let store: SplicedockStore;
  let admin: FastifyInstance;
  let tools: ToolRegistry;
  let approvals: ApprovalService;

  beforeEach(async () => {
    vi.stubEnv(TOKEN_ENV, TOKEN);
    const config = splicedockConfigSchema.parse({
      server: { admin_token_env: TOKEN_ENV },
      tools: [{ ...httpTool, name: 'from_file' }, { type: 'mcp_proxy', name: 'up', service_dns: 'up.svc', port: 8000 }],
    });
    store = await SplicedockStore.open(':memory:');
    tools = new ToolRegistry();
    const service = new ToolService(tools);
    const [file, server] = config.tools;
    tools.addFileTool({ id: 'crm__from_file', driver: 'http', source: 'file', config: file!, mcpDef: { name: 'crm__from_file', inputSchema: { type: 'object' } } });
    tools.replaceToolsForUpstream(server!, [{ name: 'up__search', inputSchema: { type: 'object' } }]);
    const profiles = new ProfileRegistry();
    approvals = new ApprovalService({ store, grantsEnabled: true, sweepIntervalMs: 0 });
    admin = await createAdminServer(tools, profiles, service, new ProfileService(profiles, tools), new Map(), config, undefined, {
      store, approvalService: approvals, breaker: await CircuitBreaker.create(store.consentDatabase(), config.server.breaker),
      policyStore: new PolicyStore(store, () => undefined), auditBuffer: new AuditBuffer(), toolMetrics: new ToolMetrics(store), cliProfiles: builtinCliProfiles,
    });
  });
  afterEach(async () => { await admin.close(); await store.close(); vi.unstubAllEnvs(); });

  const call = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    admin.inject({ method, url, headers: { authorization: `Bearer ${TOKEN}` }, ...(payload ? { payload } : {}) });
  const upstreamTool = { ...httpTool, namespace: 'up', name: 'search' };

  it.each([
    ['POST', '/api/v1/breaker/global/open', undefined, 404, 'not_found'],
    ['POST', '/api/v1/breaker/profile%3Anobody/trip', undefined, 404, 'not_found'],
    ['POST', '/api/v1/grants/no-such-grant/revoke', undefined, 404, 'not_found'],
    ['POST', '/api/v1/grant-exceptions', undefined, 400, 'bad_request'],
    ['POST', '/api/v1/grant-exceptions', { tool: 'kubectl delete' }, 400, 'bad_request'],
    ['POST', '/api/v1/grant-exceptions', { tool: 'kubectl', verb_path: 'delete;' }, 400, 'bad_request'],
    ['POST', '/api/v1/grant-exceptions', { tool: 'kubectl', remove: 'yes' }, 400, 'bad_request'],
    ['POST', '/api/v1/profile-tokens', { profile: 'dev' }, 400, 'invalid_ttl'],
    ['POST', '/api/v1/profile-tokens/nobody/revoke', {}, 400, 'invalid_reason'],
    ['POST', '/api/v1/profile-tokens/nobody/revoke', { reason: 'manual' }, 404, 'not_found'],
    ['PUT', '/api/v1/tools/crm__get_user', httpTool, 404, 'not_found'],
    ['PUT', '/api/v1/tools/crm__from_file', { ...httpTool, name: 'from_file' }, 409, 'conflict'],
    ['PUT', '/api/v1/tools/up__search', upstreamTool, 409, 'conflict'],
  ] as const)('%s %s says what is wrong', async (method, url, payload, status, code) => {
    const res = await call(method, url, payload);
    expect(res.statusCode).toBe(status);
    const { error } = res.json() as { error: { code: string; message: string } };
    expect(error.code).toBe(code);
    expect(error.message.length).toBeGreaterThan(10);
  });

  it('tells a token that was revoked before from one that does not exist', async () => {
    const { id } = (await call('POST', '/api/v1/profile-tokens', { profile: 'dev', expires_in_seconds: 60 })).json().data;
    expect((await call('POST', `/api/v1/profile-tokens/${id}/revoke`, { reason: 'manual' })).statusCode).toBe(204);
    const again = await call('POST', `/api/v1/profile-tokens/${id}/revoke`, { reason: 'manual' });
    expect([again.statusCode, again.json().error.code]).toEqual([409, 'already_revoked']);
    expect(again.json().error.message).toContain(id);
  });

  it('revokes a grant once and accepts a second click', async () => {
    const db = store.consentDatabase();
    await db.prepare(`INSERT INTO standing_grants (id, tool, verb_path, profile, token_id, resource_kind, namespace, object_count_max, flags_allowed,
      context_refs, created_by, created_at, expires_at, use_count, use_count_max) VALUES ('g1','kubectl','delete','dev','t','pod','ns',1,'[]','[]','test',?,?,0,20)`).run(Date.now(), Date.now() + 60_000);
    expect((await call('POST', '/api/v1/grants/g1/revoke')).json()).toEqual({ ok: true });
    const first = await db.prepare('SELECT revoked_at FROM standing_grants').get();
    expect((await call('POST', '/api/v1/grants/g1/revoke')).json()).toEqual({ ok: true });
    expect(await db.prepare('SELECT revoked_at FROM standing_grants').get()).toEqual(first);
  });

  it('keeps a tool as it was when the change could not be saved', async () => {
    expect((await call('POST', '/api/v1/tools', httpTool)).statusCode).toBe(201);
    const save = vi.spyOn(store, 'upsertRuntimeTool').mockRejectedValueOnce(new Error('disk full'));
    expect((await call('PUT', '/api/v1/tools/crm__get_user', { ...httpTool, description: 'Changed' })).statusCode).toBe(500);
    expect(tools.getTool('crm__get_user')?.config.description).toBe('Get a user');
    save.mockRestore();
    expect((await call('PUT', '/api/v1/tools/crm__get_user', { ...httpTool, description: 'Changed' })).statusCode).toBe(200);
    expect(tools.getTool('crm__get_user')?.config.description).toBe('Changed');
  });

  it('names the configured variable on the sign-in page', async () => {
    const page = (await admin.inject({ url: '/admin/login' })).body;
    expect(page).toContain(`>${TOKEN_ENV}</code>`);
    expect(page).not.toContain('SPLICEDOCK_ADMIN_TOKEN');
  });
});
