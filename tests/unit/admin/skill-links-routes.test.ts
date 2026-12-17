import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type {
  SkillLinksPort,
  SkillsCatalog,
  WebUiOptions,
} from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'skill-links-route-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
let app: ReturnType<typeof Fastify> | undefined;

const entry = (name: string) => ({
  name, description: `${name} skill`, path: `ops/${name}`, uri: `skill://ops/${name}/SKILL.md`,
  digest: `sha256:${'cd'.repeat(32)}`, fileCount: 1, totalBytes: 10, profiles: ['workspace'],
});
const CATALOG: SkillsCatalog = {
  enabled: true, pod: 'splicedock-0', lastRefreshedAt: 1_700_000_000_000,
  served: [entry('alpha'), entry('beta')], rejections: [],
};
const LINKS: SkillLinksPort = {
  links: async () => new Map([
    ['ops/alpha', [{ tool: 'vault__read', source: 'reference' as const }, { tool: '<b>x</b>', source: 'override' as const }]],
    ['ops/beta', []],
  ]),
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

const get = async (a: ReturnType<typeof Fastify>) =>
  a.inject({ method: 'GET', url: '/admin/skills', headers: { cookie } });

afterEach(async () => { await app?.close(); app = undefined; });

describe('GET /admin/skills linked tools', () => {
  it('shows each linked tool with its provenance, escaped', async () => {
    const res = await get(await build({ skillsCatalog: async () => CATALOG, skillLinks: LINKS }));
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Linked tools (discovery hints)');
    expect(res.body).toMatch(/data-link-source="reference"[^>]*>[\s\S]*?vault__read/);
    expect(res.body).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(res.body).not.toContain('<b>x</b>');
    expect(res.body).toMatch(/none/);
  });

  it('hides the section when hints are off (port returns undefined)', async () => {
    const res = await get(await build({ skillsCatalog: async () => CATALOG, skillLinks: { links: async () => undefined } }));
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('Linked tools (discovery hints)');
  });

  it('hides the section and keeps the page when the port throws', async () => {
    const res = await get(await build({
      skillsCatalog: async () => CATALOG,
      skillLinks: { links: async () => { throw new Error('db password=hunter2'); } },
    }));
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('alpha');
    expect(res.body).not.toContain('Linked tools (discovery hints)');
    expect(res.body).not.toContain('hunter2');
  });

  it('hides the section without a port', async () => {
    const res = await get(await build({ skillsCatalog: async () => CATALOG }));
    expect(res.body).not.toContain('Linked tools (discovery hints)');
  });
});
