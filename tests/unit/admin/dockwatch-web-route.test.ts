import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('renders the event log from the port and survives a failing events() call', async () => {
    const base = { maxAgeMs: 60_000, sources: async () => [{ source: 'urlhaus', revision: 2, publishedAt: Date.now(), fresh: true, indicatorCounts: {} }] };
    const res = await get(await build({ ...base, events: async () => [{ at: Date.now(), level: 'warn', category: 'guard', subject: 'mcp_proxy:vault', message: 'held: awaiting-review', count: 1 }] }));
    expect(res.body).toContain('Event log');
    expect(res.body).toContain('awaiting-review');
    await app?.close();
    const bad = await get(await build({ ...base, events: async () => { throw new Error('db down'); } }));
    expect(bad.statusCode).toBe(200);
    expect(bad.body).toContain('Event log unavailable');
    expect(bad.body).toContain('urlhaus');
  });
});

describe('dockwatch approval queue', () => {
  const view = { subjectKey: 'mcp_proxy:vault', subjectDigest: 'sd1', findingsDigest: 'fd1', findingsJson: '{"reasons":["awaiting-review"]}', createdAt: Date.now() - 60_000 };
  const dw: DockwatchWebPort = { maxAgeMs: 1000, sources: async () => [] };

  async function buildWith(reviews: unknown) {
    app = Fastify({ logger: false });
    registerWebUiRoutes(app, {
      expectedToken: TOKEN,
      snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }),
      detail: async () => null, auditList: async () => [], metricsList: async () => [],
      approvalsList: async () => [], approvalDetail: async () => null,
      dockwatch: dw, mcpReviews: reviews,
    } as unknown as WebUiOptions);
    await app.ready();
    return app;
  }
  const post = (a: NonNullable<typeof app>, payload: unknown, headers: Record<string, string>) =>
    a.inject({ method: 'POST', url: '/admin/dockwatch/reviews/decide', headers: { 'content-type': 'application/json', ...headers }, payload: payload as object });
  const body = { subject_key: 'mcp_proxy:vault', subject_digest: 'sd1', findings_digest: 'fd1', decision: 'approved' };

  it('renders pending reviews on the page and shows held count badge in top nav', async () => {
    const a = await buildWith({ listPending: async () => [view], decide: async () => ({ outcome: 'requested' }) });
    const res = await get(a);
    expect(res.body).toContain('Awaiting approval');
    expect(res.body).toContain('mcp_proxy:vault');
    expect(res.body).toContain('awaiting-review');
    expect(res.body).toContain('aria-label="1 held"');
  });

  it('shows what is new since the last approval, and drops what it does not understand', async () => {
    const changes = { since: Date.now() - 86_400_000, added: 1, changed: 1, removed: 0, withText: 1, tools: [{ tool: 'add', state: 'changed', parts: ['description'], gone: 'Adds numbers' }, { tool: 'evil', state: '<b>' }, { tool: 'odd', state: 'new', parts: [1] }, { tool: 'odd', kind: '<b>', state: 'new' }, { tool: 'greet', kind: 'prompt', state: 'new' }, null] };
    const of = (more: object) => ({ ...view, findingsJson: JSON.stringify({ reasons: ['awaiting-review'], readFirst: [{ tool: 'add', passage: 'Adds two numbers', marked: false }], ...more }) });
    const page = async (more: object): Promise<string> => {
      const res = await get(await buildWith({ listPending: async () => [of(more)], decide: async () => ({ outcome: 'requested' }) }));
      await app?.close();
      return res.body;
    };
    const html = await page({ changes });
    expect(html).toContain('1 new · 1 changed</p>');
    expect(html).toContain('Adds numbers');
    expect(html).not.toMatch(/evil|odd/);
    expect(html).toContain('greet</span> (prompt)');
    for (const wrong of [{ changes: null }, { changes: { ...changes, tools: 'x' } }, { changes: { ...changes, since: 'today' } }]) {
      expect(await page(wrong)).toContain('Read first');
    }
  });

  it('survives a throwing review port and survives unparseable findings', async () => {
    const a = await buildWith({ listPending: async () => { throw new Error('db down'); }, decide: async () => ({ outcome: 'requested' }) });
    const res = await get(a);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Approval queue unavailable');
    await app?.close();
    const b = await buildWith({ listPending: async () => [{ ...view, findingsJson: '{nope' }], decide: async () => ({ outcome: 'requested' }) });
    expect((await get(b)).statusCode).toBe(200);
  });

  it('decide requires a session and the CSRF header', async () => {
    const decide = vi.fn(async () => ({ outcome: 'requested' as const, approvalId: 'ap1' }));
    const a = await buildWith({ listPending: async () => [], decide });
    expect((await post(a, body, {})).statusCode).toBe(302);
    expect((await post(a, body, { cookie })).statusCode).toBe(403);
    expect(decide).not.toHaveBeenCalled();
  });

  it('decide opens an approval as the session actor', async () => {
    const decide = vi.fn(async () => ({ outcome: 'requested' as const, approvalId: 'ap1' }));
    const a = await buildWith({ listPending: async () => [], decide });
    const res = await post(a, body, { cookie, 'x-splicedock-csrf': '1' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, outcome: 'requested', approval_id: 'ap1' });
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ subjectKey: 'mcp_proxy:vault', subjectDigest: 'sd1', findingsDigest: 'fd1', status: 'approved' }));
    expect((decide.mock.calls[0] as unknown as [{ by: string }])[0].by.length).toBeGreaterThan(0);
  });

  it('decide rejects a bad body and maps stale to 409', async () => {
    const a = await buildWith({ listPending: async () => [], decide: async () => ({ outcome: 'stale' as const }) });
    expect((await post(a, { subject_key: '' }, { cookie, 'x-splicedock-csrf': '1' })).statusCode).toBe(400);
    const res = await post(a, body, { cookie, 'x-splicedock-csrf': '1' });
    expect(res.statusCode).toBe(409);
    expect(res.json().ok).toBe(false);
  });

  it('decide is 503 without a review port', async () => {
    const a = await buildWith(undefined);
    expect((await post(a, body, { cookie, 'x-splicedock-csrf': '1' })).statusCode).toBe(503);
  });
});
