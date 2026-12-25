import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type { FeatureToggleView, FeatureTogglesPort, DockwatchWebPort, WebUiOptions } from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'feature-toggle-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
const csrf = { cookie, 'x-splicedock-csrf': '1', 'content-type': 'application/json' };
let app: ReturnType<typeof Fastify> | undefined;

const view = (over: Partial<FeatureToggleView> = {}): FeatureToggleView => ({
  key: 'dockwatch.enforcement', label: 'Dockwatch enforcement', description: 'Gate remote proxies', warning: 'Off = fail-open',
  enabled: true, available: true, updatedAt: null, updatedBy: null, ...over,
});

async function build(port?: FeatureTogglesPort, dockwatch?: DockwatchWebPort) {
  app = Fastify({ logger: false });
  registerWebUiRoutes(app, {
    expectedToken: TOKEN,
    snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }),
    detail: async () => null, auditList: async () => [], metricsList: async () => [],
    approvalsList: async () => [], approvalDetail: async () => null,
    ...(port ? { featureToggles: port } : {}),
    ...(dockwatch ? { dockwatch } : {}),
  } as unknown as WebUiOptions);
  await app.ready();
  return app;
}
const post = (a: NonNullable<typeof app>, key: string, payload: unknown, headers: Record<string, string> = csrf) =>
  a.inject({ method: 'POST', url: `/admin/config/features/${key}`, headers, payload: payload as object });

afterEach(async () => { await app?.close(); app = undefined; });

describe('POST /admin/config/features/:key', () => {
  it('redirects without a session', async () => {
    const set = vi.fn();
    const res = await post(await build({ list: async () => [], set }), 'x', { enabled: false }, { 'content-type': 'application/json', 'x-splicedock-csrf': '1' });
    expect(res.statusCode).toBe(302);
    expect(set).not.toHaveBeenCalled();
  });
  it('403 without CSRF header', async () => {
    const set = vi.fn();
    const res = await post(await build({ list: async () => [], set }), 'x', { enabled: false }, { cookie, 'content-type': 'application/json' });
    expect(res.statusCode).toBe(403);
    expect(set).not.toHaveBeenCalled();
  });
  it('404 when no port wired', async () => {
    expect((await post(await build(), 'x', { enabled: true })).statusCode).toBe(404);
  });
  it.each([[{}], [{ enabled: 'yes' }], [{ enabled: true, extra: 1 }]])('400 on bad body %j', async (body) => {
    const set = vi.fn();
    const res = await post(await build({ list: async () => [], set }), 'dockwatch.enforcement', body);
    expect(res.statusCode).toBe(400);
    expect(set).not.toHaveBeenCalled();
  });
  it('400 on unknown key, 503 when unavailable', async () => {
    const a = await build({ list: async () => [], set: async (k) => (k === 'nope' ? { ok: false, reason: 'unknown' } : { ok: false, reason: 'unavailable' }) });
    expect((await post(a, 'nope', { enabled: true })).statusCode).toBe(400);
    expect((await post(a, 'dockwatch.feeds', { enabled: true })).statusCode).toBe(503);
  });
  it('200 happy path passes enabled and the actor', async () => {
    const set = vi.fn(async () => ({ ok: true as const }));
    const res = await post(await build({ list: async () => [], set }), 'dockwatch.enforcement', { enabled: false });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, enabled: false });
    expect(set).toHaveBeenCalledWith('dockwatch.enforcement', false, expect.any(String));
  });
  it('500 with a fixed message when the store throws', async () => {
    const res = await post(await build({ list: async () => [], set: async () => { throw new Error('db password=hunter2'); } }), 'dockwatch.enforcement', { enabled: true });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('hunter2');
  });
});

describe('Guard → Guard settings features panel', () => {
  const getConfig = (a: NonNullable<typeof app>) => a.inject({ method: 'GET', url: '/admin/guard/settings', headers: { cookie } });
  it('renders toggles with state, warning when off, and escapes strings', async () => {
    const res = await getConfig(await build({ list: async () => [
      view({ enabled: false, updatedAt: 1_700_000_000_000, updatedBy: '<img src=x>' }),
      view({ key: 'dockwatch.feeds', label: '<script>alert(1)</script>', enabled: true, available: false }),
    ], set: async () => ({ ok: true }) }));
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('data-feature-key="dockwatch.enforcement"');
    expect(res.body).toContain('aria-checked="false"');
    expect(res.body).toContain('Off = fail-open');
    expect(res.body).not.toContain('<img src=x>');
    expect(res.body).not.toContain('<script>alert(1)</script>');
    expect(res.body).toContain('not available here');
  });
  it('never shows a switch as On that cannot act on this gateway', async () => {
    const res = await getConfig(await build({ list: async () => [view({ enabled: true, available: false })], set: async () => ({ ok: true }) }));
    expect(res.body).toContain('<span>Not running</span>');
    expect(res.body).not.toContain('<span>On</span>');
    expect(res.body).not.toContain('aria-checked="true"');
  });
  it('shows the warning while ON too and wires a confirm for switching off', async () => {
    const res = await getConfig(await build({ list: async () => [view({ enabled: true, warning: 'Off = fail-open "x"' })], set: async () => ({ ok: true }) }));
    expect(res.body).toContain('Off = fail-open');
    expect(res.body).toContain('data-warning="Off = fail-open &quot;x&quot;"');
    expect(res.body).toContain('window.confirm');
  });
  it('omits the panel when no port, and survives list() failure', async () => {
    expect((await getConfig(await build())).body).not.toContain('data-feature-key');
    await app?.close();
    const res = await getConfig(await build({ list: async () => { throw new Error('boom'); }, set: async () => ({ ok: true }) }));
    expect(res.statusCode).toBe(200);
  });
});

describe('Dockwatch page when enforcement is off', () => {
  const dw: DockwatchWebPort = { maxAgeMs: 1000, sources: async () => [{ source: 's', revision: null, publishedAt: null, fresh: false, indicatorCounts: {} }] };
  const getPage = (a: NonNullable<typeof app>) => a.inject({ method: 'GET', url: '/admin/dockwatch', headers: { cookie } });
  it('shows the disabled state with no Degraded banner', async () => {
    const res = await getPage(await build({ list: async () => [view({ enabled: false })], set: async () => ({ ok: true }) }, dw));
    expect(res.body).toContain('enforcement is off');
    expect(res.body).not.toContain('Degraded');
  });
  it.each([
    ['configured off', [view({ key: 'mcp_guard.enabled', available: false })], 'MCP guard is off'],
    ['switched off', [view({ key: 'mcp_guard.enabled', enabled: false })], 'MCP guard is off'],
    ['blocking off', [view({ key: 'mcp_guard.enabled' }), view({ key: 'mcp_guard.blocking', enabled: false })], 'findings do not hide an upstream'],
    ['Dockwatch blocking off', [view({ key: 'mcp_guard.enabled' }), view({ key: 'dockwatch.blocking', enabled: false })], 'threat matches are only logged'],
    ['all on', [view({ key: 'mcp_guard.enabled' }), view({ key: 'mcp_guard.blocking' }), view({ key: 'dockwatch.blocking' })], 'stale feed holds admission'],
  ] as const)('reads the MCP guard switches: %s', async (_name, features, hint) => {
    const res = await getPage(await build({ list: async () => features, set: async () => ({ ok: true }) }, dw));
    expect(res.body).toContain(hint);
  });
  it('tells switched-off feeds from missing ones', async () => {
    const none: DockwatchWebPort = { maxAgeMs: 1000, sources: async () => [] };
    const guard = view({ key: 'mcp_guard.enabled' });
    const off = await getPage(await build({ list: async () => [guard, view({ key: 'dockwatch.feed.urlhaus_hosts', enabled: false })], set: async () => ({ ok: true }) }, none));
    expect(off.body).toContain('every built-in feed is switched off');
    await app?.close();
    const missing = await getPage(await build({ list: async () => [guard], set: async () => ({ ok: true }) }, none));
    expect(missing.body).toContain('no built-in feeds configured');
  });
  it('still shows health when enforcement is on', async () => {
    const res = await getPage(await build({ list: async () => [view()], set: async () => ({ ok: true }) }, dw));
    expect(res.body).toContain('Degraded');
  });
});
