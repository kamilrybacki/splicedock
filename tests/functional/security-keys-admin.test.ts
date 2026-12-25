import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { splicedockConfigSchema } from '../../src/config/schema.js';
import { ADMIN_SESSION_COOKIE } from '../../src/services/admin/adapters/fastify/auth.js';
import { createAdminServer } from '../../src/services/admin/adapters/fastify/server.js';
import { ApprovalService } from '../../src/services/approvals/base.js';
import { AuditBuffer } from '../../src/services/audit/base.js';
import { SplicedockStore } from '../../src/services/database/adapters/store.js';
import { ToolMetrics } from '../../src/services/metrics/base.js';
import { PolicyStore } from '../../src/services/policy/base.js';
import { ProfileService } from '../../src/services/profiles/base.js';
import { ProfileRegistry } from '../../src/services/profiles/registry.js';
import { ToolService } from '../../src/services/tools/base.js';
import { ToolRegistry } from '../../src/services/tools/registry.js';
import { idOf } from '../helpers/approval.js';
import { builtinCliProfiles } from '../helpers/cli-profiles.js';

const TOKEN = 'local-test-admin';
const ORIGIN = 'https://splicedock.example.com';
const headers = { authorization: `Bearer ${TOKEN}` };
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;

let admin: FastifyInstance;
let store: SplicedockStore;
let approvals: ApprovalService;

beforeAll(async () => {
  vi.stubEnv('SPLICEDOCK_ADMIN_TOKEN', TOKEN);
  const config = splicedockConfigSchema.parse({ server: { consent: { rp_id: 'splicedock.example.com', origin: ORIGIN } } });
  store = await SplicedockStore.open(':memory:');
  approvals = new ApprovalService({ store, ttlMs: 600_000, sweepIntervalMs: 0 });
  const tools = new ToolRegistry();
  const profiles = new ProfileRegistry();
  admin = await createAdminServer(tools, profiles, new ToolService(tools), new ProfileService(profiles, tools), new Map(), config, undefined, {
    store, approvalService: approvals, policyStore: new PolicyStore(store, () => undefined),
    auditBuffer: new AuditBuffer(), toolMetrics: new ToolMetrics(store), cliProfiles: builtinCliProfiles,
  });
});
afterAll(async () => {
  await admin.close();
  approvals.stop();
  await store.close();
  vi.unstubAllEnvs();
});

const caller = { profile: 'coding', tokenId: 'token-A', authenticated: true };
const hold = async (path: string, strong: boolean): Promise<string> =>
  idOf(await approvals.makeHook('gh', '/srv/app', caller, strong)({ tool: 'gh', argv: path.split(' '), rule: 'approval_subcommand_paths', matched: path }));

describe('security keys on the admin port', () => {
  it.each([
    ['GET', '/api/v1/webauthn/enroll'],
    ['POST', '/api/v1/webauthn/register/options'],
    ['POST', '/api/v1/webauthn/register/verify'],
    ['GET', '/api/v1/webauthn/credentials'],
    ['DELETE', '/api/v1/webauthn/credentials/some-key'],
  ] as const)('needs an admin sign-in for %s %s', async (method, url) => {
    const status = async (sent: Record<string, string>) => (await admin.inject({ method, url, headers: sent })).statusCode;
    expect(await status({})).toBe(401);
    expect(await status({ authorization: 'Bearer another-token' })).toBe(401);
    expect(await status({ cookie: `${ADMIN_SESSION_COOKIE}=another-token` })).toBe(401);
    expect(await status(headers)).not.toBe(401);
  });

  it('says on every page which request needs a key', async () => {
    const strong = await hold('repo delete', true);
    const normal = await hold('pr merge', false);
    const read = async (url: string) => (await admin.inject({ url, headers: { cookie } })).body;
    for (const [id, needsKey] of [[strong, true], [normal, false]] as const) {
      expect((await read(`/admin/approvals/${id}`)).includes('Hardware key tap')).toBe(needsKey);
      expect((await read(`/admin/approvals?status=pending&id=${id}`)).includes('Hardware key tap')).toBe(needsKey);
    }
    const items = (await read('/admin/')).split('<li').filter(item => item.includes('is waiting for your approval'));
    expect(items.map(item => [item.includes('repo delete'), item.includes('Security key')])).toEqual(expect.arrayContaining([[true, true], [false, false]]));
    expect(items).toHaveLength(2);
  });

  it('hands out a link that opens the page for the key', async () => {
    const id = await hold('repo archive', true);
    const refused = await admin.inject({ method: 'POST', url: `/api/v1/approvals/${id}/approve`, headers });
    expect([refused.statusCode, refused.json().error.code]).toEqual([409, 'webauthn_required']);
    const { url } = (await admin.inject({ method: 'POST', url: `/api/v1/approvals/${id}/consent-link`, headers })).json().data;
    expect(new URL(url).origin).toBe(ORIGIN);
    const page = await admin.inject(new URL(url).pathname);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<pre>gh repo archive</pre>');
  });
});
