import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER, buildAdminTokenSet } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type {
  SkillsCatalog,
  SkillsRefreshResult,
  WebUiOptions,
} from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'skills-route-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
let app: ReturnType<typeof Fastify> | undefined;

const CATALOG: SkillsCatalog = {
  enabled: true,
  pod: 'splicedock-0',
  lastRefreshedAt: 1_700_000_000_000,
  served: [
    { name: 'alpha', description: 'Alpha skill', path: 'alpha', uri: 'skill://alpha/SKILL.md', digest: `sha256:${'cd'.repeat(32)}`, fileCount: 1, totalBytes: 10, profiles: ['workspace'] },
  ],
  rejections: [],
};

async function build(extra: Partial<WebUiOptions> = {}, withRateLimit = false) {
  app = Fastify({ logger: false });
  // Production registers the plugin globally (admin server.ts); per-route
  // `config.rateLimit` is silently ignored without it.
  if (withRateLimit) await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
  const opts = {
    expectedToken: TOKEN,
    snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }),
    detail: async () => null,
    auditList: async () => [],
    metricsList: async () => [],
    approvalsList: async () => [],
    approvalDetail: async () => null,
    ...extra,
  } as unknown as WebUiOptions;
  registerWebUiRoutes(app, opts);
  await app.ready();
  return app;
}

afterEach(async () => { await app?.close(); app = undefined; });

describe('GET /admin/skills', () => {
  it('redirects to login without a session', async () => {
    const a = await build({ skillsCatalog: async () => CATALOG });
    const res = await a.inject({ method: 'GET', url: '/admin/skills' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/admin/login');
  });

  it('renders the catalog for a session and highlights the nav entry', async () => {
    const a = await build({ skillsCatalog: async () => CATALOG });
    const res = await a.inject({ method: 'GET', url: '/admin/skills', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('alpha');
    expect(res.body).toContain('splicedock-0');
    expect(res.body).toContain('href="/admin/skills"');
    expect(res.body).toContain('aria-current="page"');
  });

  it('degrades to an unavailable notice when no supplier is wired', async () => {
    const a = await build();
    const res = await a.inject({ method: 'GET', url: '/admin/skills', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatch(/unavailable/i);
  });

  it('degrades without leaking details when the supplier throws', async () => {
    const a = await build({ skillsCatalog: async () => { throw new Error('db password=hunter2'); } });
    const res = await a.inject({ method: 'GET', url: '/admin/skills', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatch(/unavailable/i);
    expect(res.body).not.toContain('hunter2');
  });
});

describe('POST /admin/skills/refresh', () => {
  const result: SkillsRefreshResult = { count: 3, rejections: 1 };

  function wired() {
    const refreshSkills = vi.fn<() => Promise<SkillsRefreshResult>>(async () => result);
    const publish = vi.fn<(kind: 'skills', key?: string) => Promise<void>>(async () => undefined);
    return { refreshSkills, publish };
  }

  it('redirects without a session and does not refresh', async () => {
    const { refreshSkills, publish } = wired();
    const a = await build({ refreshSkills, invalidation: { publish } });
    const res = await a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { [CSRF_HEADER]: '1' } });
    expect(res.statusCode).toBe(302);
    expect(refreshSkills).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('rejects a session request without the CSRF header', async () => {
    const { refreshSkills, publish } = wired();
    const a = await build({ refreshSkills, invalidation: { publish } });
    const res = await a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { cookie } });
    expect(res.statusCode).toBe(403);
    expect(refreshSkills).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('refreshes, publishes and reports the outcome', async () => {
    const { refreshSkills, publish } = wired();
    const a = await build({ refreshSkills, invalidation: { publish } });
    const res = await a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { cookie, [CSRF_HEADER]: '1' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, count: 3, rejections: 1 });
    expect(refreshSkills).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith('skills');
  });

  it('still succeeds when publishing to sibling replicas fails', async () => {
    const { refreshSkills } = wired();
    const publish = vi.fn(async () => { throw new Error('bus down'); });
    const a = await build({ refreshSkills, invalidation: { publish } });
    const res = await a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { cookie, [CSRF_HEADER]: '1' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
  });

  it('works without an invalidation publisher (single replica)', async () => {
    const { refreshSkills } = wired();
    const a = await build({ refreshSkills });
    const res = await a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { cookie, [CSRF_HEADER]: '1' } });
    expect(res.statusCode).toBe(200);
  });

  it('returns a generic 500, publishes nothing and leaks nothing when refresh throws', async () => {
    const publish = vi.fn(async () => undefined);
    const refreshSkills = vi.fn(async () => { throw new Error('ENOENT /secret/path token=abc'); });
    const a = await build({ refreshSkills, invalidation: { publish } });
    const res = await a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { cookie, [CSRF_HEADER]: '1' } });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ ok: false, error: { code: 'refresh_failed', message: 'Skill rescan failed' } });
    expect(res.body).not.toContain('secret');
    expect(publish).not.toHaveBeenCalled();
  });

  it('returns 503 when skills are not wired', async () => {
    const a = await build();
    const res = await a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { cookie, [CSRF_HEADER]: '1' } });
    expect(res.statusCode).toBe(503);
  });

  it('logs an audit line naming the actor but never the token', async () => {
    const { refreshSkills } = wired();
    const info = vi.fn();
    const a = await build({ refreshSkills });
    // The route logs through the shared logger; spy on it.
    const { logger } = await import('../../../src/common/logger.js');
    const spy = vi.spyOn(logger, 'info').mockImplementation(info as never);
    try {
      await a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { cookie, [CSRF_HEADER]: '1' } });
    } finally {
      spy.mockRestore();
    }
    const calls = info.mock.calls.map(c => JSON.stringify(c));
    const audit = calls.find(c => c.includes('Skills rescan requested'));
    expect(audit).toBeDefined();
    expect(audit).not.toContain(TOKEN);
  });

  it('is rate limited: the 11th rescan within a minute gets 429 and does not refresh', async () => {
    const { refreshSkills } = wired();
    const a = await build({ refreshSkills }, true);
    const post = () => a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { cookie, [CSRF_HEADER]: '1' } });
    for (let i = 0; i < 10; i += 1) expect((await post()).statusCode).toBe(200);
    expect((await post()).statusCode).toBe(429);
    expect(refreshSkills).toHaveBeenCalledTimes(10);
  });

  it('audits the named token identity as the actor, never the token', async () => {
    const NAMED = 'named-token-placeholder';
    const { refreshSkills } = wired();
    const a = await build({ refreshSkills, tokens: buildAdminTokenSet(TOKEN, [{ name: 'ci-bot', token: NAMED }]) });
    const { logger } = await import('../../../src/common/logger.js');
    const spy = vi.spyOn(logger, 'info').mockImplementation((() => undefined) as never);
    try {
      await a.inject({ method: 'POST', url: '/admin/skills/refresh', headers: { cookie: `${ADMIN_SESSION_COOKIE}=${NAMED}`, [CSRF_HEADER]: '1' } });
      const audit = spy.mock.calls.find(c => c[0] === 'Skills rescan requested');
      expect(audit?.[1]).toEqual({ actor: 'ci-bot' });
      expect(JSON.stringify(spy.mock.calls)).not.toContain(NAMED);
    } finally {
      spy.mockRestore();
    }
  });
});
