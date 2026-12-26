import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type {
  CustomSourceDetail,
  CustomSourceSummary,
  CustomSourcesPort,
  WebUiOptions,
} from '../../../src/services/admin/adapters/fastify/web/types.js';

const token = 'sources-admin-fixture';
const cookie = `${ADMIN_SESSION_COOKIE}=${token}`;
const csrf = { cookie, 'x-splicedock-csrf': '1' };

const summary: CustomSourceSummary = {
  id: 'my-blocklist',
  name: 'My blocklist',
  activeVersion: 2,
  latestVersion: 3,
  mode: 'audit',
  updatedAt: 1,
};

const detail: CustomSourceDetail = {
  ...summary,
  versions: [{ version: 2, author: 'op', createdAt: 1 }],
  definitionVersion: 2,
  definition: { id: 'my-blocklist' },
};

function makePort(over: Partial<CustomSourcesPort> = {}): CustomSourcesPort {
  return {
    list: vi.fn(async () => [summary]),
    get: vi.fn(async (id: string) => (id === summary.id ? detail : undefined)),
    save: vi.fn(async () => ({ ok: true as const, id: summary.id, version: 4 })),
    activate: vi.fn(async () => true),
    deactivate: vi.fn(async () => undefined),
    setFeatured: vi.fn(async (id: string) => id === 'miswires'),
    setMode: vi.fn(async () => true),
    test: vi.fn(async () => ({ ok: true as const, indicators: 2, labels: { host: 2 }, sample: [] })),
    dryRun: vi.fn(async () => ({
      ok: true as const,
      rows: [{ index: 0, outcome: 'emitted', emitted: [{ kind: 'host', value: 'evil.example', label: 'malicious' }], drops: [], coerced: 0 }],
      totals: { rows: 1, emitted: 1, dropped: 0, failed: 0 },
      truncated: false,
    })),
    template: vi.fn(() => ({ apiVersion: 'dockwatch.splicedock/v1' })),
    ...over,
  };
}

describe('Custom Dockwatch sources API', () => {
  let app: ReturnType<typeof Fastify> | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function build(port: CustomSourcesPort, withRateLimit = false) {
    app = Fastify();
    if (withRateLimit) await app.register(rateLimit, { max: 1000, timeWindow: '1 minute' });
    registerWebUiRoutes(app, { expectedToken: token, dockwatchSources: port } as unknown as WebUiOptions);
    return app;
  }

  it('requires a session on reads', async () => {
    const port = makePort();
    const a = await build(port);
    expect((await a.inject({ method: 'GET', url: '/admin/dockwatch/sources' })).statusCode).toBe(302);
    expect((await a.inject({ method: 'GET', url: '/admin/dockwatch/sources/my-blocklist' })).statusCode).toBe(302);
    expect(port.list).not.toHaveBeenCalled();
  });

  it('lists sources and returns a detail, 404 for a missing one', async () => {
    const port = makePort();
    const a = await build(port);
    const list = await a.inject({ method: 'GET', url: '/admin/dockwatch/sources', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([summary]);
    const one = await a.inject({ method: 'GET', url: '/admin/dockwatch/sources/my-blocklist', headers: { cookie } });
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ id: 'my-blocklist', definition: { id: 'my-blocklist' } });
    const missing = await a.inject({ method: 'GET', url: '/admin/dockwatch/sources/nope', headers: { cookie } });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('returns one version on request and rejects anything that is not a version', async () => {
    const port = makePort();
    const a = await build(port);
    const get = (query: string) => a.inject({ method: 'GET', url: `/admin/dockwatch/sources/my-blocklist${query}`, headers: { cookie } });
    expect((await get('?version=3')).statusCode).toBe(200);
    expect(port.get).toHaveBeenLastCalledWith('my-blocklist', 3);
    await get('');
    expect(port.get).toHaveBeenLastCalledWith('my-blocklist', undefined);
    for (const query of ['?version=0', '?version=x', '?version=', '?version=1&version=2']) expect((await get(query)).statusCode, query).toBe(400);
    expect(port.get).toHaveBeenCalledTimes(2);
  });

  it('rejects an invalid id with 400 before any port call', async () => {
    const port = makePort();
    const a = await build(port);
    const res = await a.inject({ method: 'GET', url: '/admin/dockwatch/sources/Bad_ID', headers: { cookie } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    expect(port.get).not.toHaveBeenCalled();
  });

  it('requires the CSRF header on writes and passes 422 errors through without echoing the body', async () => {
    const secret = 'TOKEN-DO-NOT-ECHO';
    const save = vi.fn(async () => ({ ok: false as const, errors: ['fetch.url must be https'] }));
    const port = makePort({ save });
    const a = await build(port);
    const noCsrf = await a.inject({ method: 'POST', url: '/admin/dockwatch/sources', headers: { cookie }, payload: {} });
    expect(noCsrf.statusCode).toBe(403);
    expect(save).not.toHaveBeenCalled();
    const res = await a.inject({
      method: 'POST',
      url: '/admin/dockwatch/sources',
      headers: csrf,
      payload: { title: 'x', marker: secret },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({
      ok: false,
      error: { code: 'invalid_definition', message: 'The definition was refused', details: ['fetch.url must be https'] },
    });
    expect(res.body).not.toContain(secret);
    expect(save).toHaveBeenCalledWith({ title: 'x', marker: secret }, expect.any(String));
  });

  it('saves a new version and reports it', async () => {
    const port = makePort();
    const a = await build(port);
    const res = await a.inject({ method: 'POST', url: '/admin/dockwatch/sources', headers: csrf, payload: { id: 'my-blocklist' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, id: 'my-blocklist', version: 4 });
    expect(port.save).toHaveBeenCalledWith({ id: 'my-blocklist' }, expect.any(String));
  });

  it('runs a test with 200 even when the port refuses it, and rate limits it to 5/min', async () => {
    const port = makePort({ test: vi.fn(async () => ({ ok: false as const, error: 'Definition is not valid' })) });
    const a = await build(port, true);
    const res = await a.inject({ method: 'POST', url: '/admin/dockwatch/sources/test', headers: csrf, payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: false, error: 'Definition is not valid' });

    const results = [];
    for (let i = 0; i < 4; i += 1) {
      results.push((await a.inject({ method: 'POST', url: '/admin/dockwatch/sources/test', headers: csrf, payload: {} })).statusCode);
    }
    expect(results).not.toContain(429);
    const limited = await a.inject({ method: 'POST', url: '/admin/dockwatch/sources/test', headers: csrf, payload: {} });
    expect(limited.statusCode).toBe(429);
  });

  it('activates a version and maps a miss to 404', async () => {
    const port = makePort({ activate: vi.fn(async () => false) });
    const a = await build(port);
    const bad = await a.inject({
      method: 'POST',
      url: '/admin/dockwatch/sources/my-blocklist/activate',
      headers: csrf,
      payload: { version: 3 },
    });
    expect(bad.statusCode).toBe(404);
    expect(port.activate).toHaveBeenCalledWith('my-blocklist', 3, expect.any(String));

    const okPort = makePort();
    const b = await build(okPort);
    const ok = await b.inject({
      method: 'POST',
      url: '/admin/dockwatch/sources/my-blocklist/activate',
      headers: csrf,
      payload: { version: 3 },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true });
  });

  it('deactivates a source', async () => {
    const port = makePort();
    const a = await build(port);
    const res = await a.inject({ method: 'POST', url: '/admin/dockwatch/sources/my-blocklist/deactivate', headers: csrf });
    expect(res.statusCode).toBe(200);
    expect(port.deactivate).toHaveBeenCalledWith('my-blocklist', expect.any(String));
  });

  it('switches a built-in source, and only that', async () => {
    const port = makePort();
    const a = await build(port);
    const url = '/admin/dockwatch/sources/miswires/enabled';
    expect((await a.inject({ method: 'PUT', url, payload: { enabled: true } })).statusCode).toBe(302);
    expect((await a.inject({ method: 'PUT', url, headers: { cookie }, payload: { enabled: true } })).statusCode).toBe(403);
    expect((await a.inject({ method: 'PUT', url, headers: csrf, payload: { enabled: 'yes' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'PUT', url: '/admin/dockwatch/sources/No!/enabled', headers: csrf, payload: { enabled: true } })).statusCode).toBe(400);
    expect(port.setFeatured).not.toHaveBeenCalled();
    for (const enabled of [true, false]) {
      const res = await a.inject({ method: 'PUT', url, headers: csrf, payload: { enabled } });
      expect(res.json()).toEqual({ ok: true });
      expect(port.setFeatured).toHaveBeenLastCalledWith('miswires', enabled, expect.any(String));
    }
    const other = await a.inject({ method: 'PUT', url: '/admin/dockwatch/sources/my-blocklist/enabled', headers: csrf, payload: { enabled: true } });
    expect(other.statusCode).toBe(404);
    port.setFeatured = vi.fn(async () => { throw new Error('db detail'); });
    const failed = await a.inject({ method: 'PUT', url, headers: csrf, payload: { enabled: true } });
    expect(failed.statusCode).toBe(500);
    expect(failed.body).not.toContain('db detail');
  });

  it('validates the mode and requires confirmation for review and block', async () => {
    const port = makePort();
    const a = await build(port);
    const url = '/admin/dockwatch/sources/my-blocklist/mode';
    expect((await a.inject({ method: 'PUT', url, headers: csrf, payload: { mode: 'nuke' } })).statusCode).toBe(400);
    const noConfirm = await a.inject({ method: 'PUT', url, headers: csrf, payload: { mode: 'block' } });
    expect(noConfirm.statusCode).toBe(400);
    expect(noConfirm.json()).toMatchObject({ ok: false, error: { code: 'confirm_required' } });
    expect(port.setMode).not.toHaveBeenCalled();
    const review = await a.inject({ method: 'PUT', url, headers: csrf, payload: { mode: 'review', confirm: true } });
    expect(review.statusCode).toBe(200);
    expect(port.setMode).toHaveBeenCalledWith('my-blocklist', 'review', expect.any(String));
    const audit = await a.inject({ method: 'PUT', url, headers: csrf, payload: { mode: 'audit' } });
    expect(audit.statusCode).toBe(200);
    expect(port.setMode).toHaveBeenLastCalledWith('my-blocklist', 'audit', expect.any(String));
  });

  it('maps a port failure to a fixed message', async () => {
    const port = makePort({ list: vi.fn(async () => { throw new Error('db detail'); }) });
    const a = await build(port);
    const res = await a.inject({ method: 'GET', url: '/admin/dockwatch/sources', headers: { cookie } });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ ok: false, error: { code: 'sources_failed' } });
    expect(res.body).not.toContain('db detail');
  });

  it('dry run needs a session and CSRF, passes the port result through and rate limits to 20/min', async () => {
    const port = makePort();
    const a = await build(port, true);
    const body = { mode: 'process', source: 'function process(row) { return null; }', sample: '[]' };
    expect((await a.inject({ method: 'POST', url: '/admin/dockwatch/sources/dry-run', payload: body })).statusCode).not.toBe(200);
    const noCsrf = await a.inject({ method: 'POST', url: '/admin/dockwatch/sources/dry-run', headers: { cookie }, payload: body });
    expect(noCsrf.statusCode).toBe(403);
    expect(port.dryRun).not.toHaveBeenCalled();
    const ok = await a.inject({ method: 'POST', url: '/admin/dockwatch/sources/dry-run', headers: csrf, payload: body });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, totals: { rows: 1, emitted: 1 } });
    expect(port.dryRun).toHaveBeenCalledWith(body);
    const codes = [];
    for (let i = 0; i < 19; i += 1) {
      codes.push((await a.inject({ method: 'POST', url: '/admin/dockwatch/sources/dry-run', headers: csrf, payload: body })).statusCode);
    }
    expect(codes).not.toContain(429);
    const limited = await a.inject({ method: 'POST', url: '/admin/dockwatch/sources/dry-run', headers: csrf, payload: body });
    expect(limited.statusCode).toBe(429);
  });

  it('dry run maps a throwing port to a fixed 500 without echoing the source', async () => {
    const marker = 'SOURCE-MARKER-DO-NOT-ECHO';
    const port = makePort({ dryRun: vi.fn(async () => { throw new Error(marker); }) });
    const a = await build(port);
    const res = await a.inject({
      method: 'POST',
      url: '/admin/dockwatch/sources/dry-run',
      headers: csrf,
      payload: { mode: 'process', source: marker, sample: '[]' },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ ok: false, error: { code: 'sources_failed', message: 'Could not run the sample' } });
    expect(res.body).not.toContain(marker);
  });
});
