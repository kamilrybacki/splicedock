import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type { DockwatchWebPort, WebUiOptions } from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'dockwatch-page-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
let app: ReturnType<typeof Fastify> | undefined;

async function build(dockwatch?: DockwatchWebPort) {
  app = Fastify({ logger: false });
  registerWebUiRoutes(app, {
    expectedToken: TOKEN,
    snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }),
    detail: async () => null,
    auditList: async () => [],
    metricsList: async () => [],
    approvalsList: async () => [],
    approvalDetail: async () => null,
    ...(dockwatch ? { dockwatch } : {}),
  } as unknown as WebUiOptions);
  await app.ready();
  return app;
}
const get = (a: NonNullable<typeof app>, headers: Record<string, string> = { cookie }) =>
  a.inject({ method: 'GET', url: '/admin/dockwatch', headers });

afterEach(async () => { await app?.close(); app = undefined; });

describe('GET /admin/dockwatch', () => {
  it('redirects without a session', async () => {
    const res = await get(await build(), {});
    expect(res.statusCode).toBe(302);
  });

  it('renders not-configured when no port is wired', async () => {
    const res = await get(await build());
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Dockwatch not configured');
  });

  it('renders sources and the nav link', async () => {
    const res = await get(await build({
      maxAgeMs: 60_000,
      sources: async () => [{ source: 'urlhaus', revision: 2, publishedAt: Date.now(), fresh: true, indicatorCounts: { host: 3 } }],
    }));
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('urlhaus');
    expect(res.body).toContain('Healthy');
    expect(res.body).toContain('href="/admin/dockwatch"');
  });

  it('renders the error state without leaking the failure detail', async () => {
    const res = await get(await build({ maxAgeMs: 1, sources: async () => { throw new Error('db password=hunter2'); } }));
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Dockwatch unavailable');
    expect(res.body).not.toContain('hunter2');
  });
});
