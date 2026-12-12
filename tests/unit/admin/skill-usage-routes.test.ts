import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type {
  SkillsCatalog,
  SkillUsagePort,
  WebUiOptions,
} from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'skill-usage-route-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
let app: ReturnType<typeof Fastify> | undefined;

const entry = (name: string) => ({
  name, description: `${name} skill`, path: name, uri: `skill://${name}/SKILL.md`,
  digest: `sha256:${'cd'.repeat(32)}`, fileCount: 1, totalBytes: 10, profiles: ['workspace'],
});
const CATALOG: SkillsCatalog = {
  enabled: true, pod: 'splicedock-0', lastRefreshedAt: 1_700_000_000_000,
  served: [entry('alpha'), entry('beta')], rejections: [],
};
const USAGE: SkillUsagePort = {
  stats: async () => new Map([['alpha', { reads24h: 7, lastRead: Date.UTC(2026, 11, 12, 9, 15) }]]),
};
const THROWING: SkillUsagePort = {
  stats: async () => { throw new Error('db password=hunter2'); },
};

async function build(extra: Partial<WebUiOptions> = {}) {
  app = Fastify({ logger: false });
  registerWebUiRoutes(app, {
    expectedToken: TOKEN,
    snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }),
    detail: async () => null,
    auditList: async () => [],
    metricsList: async () => [],
    approvalsList: async () => [],
    approvalDetail: async () => null,
    ...extra,
  } as unknown as WebUiOptions);
  await app.ready();
  return app;
}

afterEach(async () => { await app?.close(); app = undefined; });

describe('GET /admin/ skill usage', () => {
  it('shows "not enabled" when there is no skills catalog', async () => {
    const a = await build();
    const res = await a.inject({ method: 'GET', url: '/admin/', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatch(/skills not enabled/i);
  });

  it('shows the served count and the reads from the usage port', async () => {
    const a = await build({ skillsCatalog: async () => CATALOG, skillUsage: USAGE });
    const res = await a.inject({ method: 'GET', url: '/admin/', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('2 served');
    expect(res.body).toContain('alpha');
  });

  it('degrades to "usage unavailable" without leaking details when stats() throws', async () => {
    const a = await build({ skillsCatalog: async () => CATALOG, skillUsage: THROWING });
    const res = await a.inject({ method: 'GET', url: '/admin/', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatch(/usage unavailable/i);
    expect(res.body).toContain('2 served');
    expect(res.body).not.toContain('hunter2');
  });

  it('shows "not enabled" when the catalog supplier throws', async () => {
    const a = await build({
      skillsCatalog: async () => { throw new Error('boom'); },
      skillUsage: USAGE,
    });
    const res = await a.inject({ method: 'GET', url: '/admin/', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatch(/skills not enabled/i);
  });
});

describe('GET /admin/skills skill usage', () => {
  it('shows per-skill reads from the usage port', async () => {
    const a = await build({ skillsCatalog: async () => CATALOG, skillUsage: USAGE });
    const res = await a.inject({ method: 'GET', url: '/admin/skills', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('7 reads · 24h');
    expect(res.body).toContain('0 reads · 24h');
  });

  it('still renders the catalog, without usage, when stats() throws', async () => {
    const a = await build({ skillsCatalog: async () => CATALOG, skillUsage: THROWING });
    const res = await a.inject({ method: 'GET', url: '/admin/skills', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('alpha');
    expect(res.body).not.toContain('reads · 24h');
    expect(res.body).not.toContain('hunter2');
  });
});
