import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { setLogSink } from '../../../src/common/logger.js';
import { MIN_SECRET_LEN } from '../../../src/common/secret-limits.js';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type { FeatureSecretsPort, SecretFieldView, WebUiOptions } from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'feature-secret-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
const csrf = { cookie, 'x-splicedock-csrf': '1', 'content-type': 'application/json' };
const MARKER = 'zz-marker-9f3a1c-not-a-real-key';
let app: ReturnType<typeof Fastify> | undefined;
let lines: string[] = [];

const field = (over: Partial<SecretFieldView> = {}): SecretFieldView => ({
  id: 'urlhaus', label: 'URLhaus Auth-Key', description: 'abuse.ch key for the urlhaus:hosts feed',
  envName: 'SPLICEDOCK_URLHAUS_AUTH_KEY', state: 'missing', envSet: false, uiStored: 'none',
  available: true, updatedAt: null, updatedBy: null, ...over,
});
const port = (over: Partial<FeatureSecretsPort> = {}): FeatureSecretsPort => ({
  list: async () => [field()],
  set: async () => ({ ok: true }),
  clear: async () => ({ ok: true }),
  ...over,
});

async function build(p?: FeatureSecretsPort) {
  lines = [];
  setLogSink((l) => lines.push(l));
  app = Fastify({ logger: { level: 'trace', stream: { write: (l: string) => { lines.push(l); } } } });
  registerWebUiRoutes(app, {
    expectedToken: TOKEN,
    snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }),
    detail: async () => null, auditList: async () => [], metricsList: async () => [],
    approvalsList: async () => [], approvalDetail: async () => null,
    ...(p ? { featureSecrets: p } : {}),
  } as unknown as WebUiOptions);
  await app.ready();
  return app;
}
const put = (a: NonNullable<typeof app>, id: string, payload: unknown, headers: Record<string, string> = csrf) =>
  a.inject({ method: 'PUT', url: `/admin/config/secrets/${id}`, headers, payload: payload as object });
const delHeaders = { cookie, 'x-splicedock-csrf': '1' }; // a DELETE has no body, so no content-type
const del = (a: NonNullable<typeof app>, id: string, headers: Record<string, string> = delHeaders) =>
  a.inject({ method: 'DELETE', url: `/admin/config/secrets/${id}`, headers });

afterEach(async () => { await app?.close(); app = undefined; setLogSink(() => {}); });

describe('PUT /admin/config/secrets/:id', () => {
  it('redirects without a session and never calls the port', async () => {
    const set = vi.fn();
    const res = await put(await build(port({ set })), 'urlhaus', { value: 'k' }, { 'content-type': 'application/json', 'x-splicedock-csrf': '1' });
    expect(res.statusCode).toBe(302);
    expect(set).not.toHaveBeenCalled();
  });
  it('403 without the CSRF header', async () => {
    const set = vi.fn();
    const res = await put(await build(port({ set })), 'urlhaus', { value: 'k' }, { cookie, 'content-type': 'application/json' });
    expect(res.statusCode).toBe(403);
    expect(set).not.toHaveBeenCalled();
  });
  it('404 when no port is wired', async () => {
    expect((await put(await build(), 'urlhaus', { value: 'k' })).statusCode).toBe(404);
  });
  it.each([[{}], [{ value: 5 }], [{ value: 'k', extra: 1 }], [{ value: 'x'.repeat(5000) }]])('400 on bad body, without echoing it', async (body) => {
    const set = vi.fn();
    const res = await put(await build(port({ set })), 'urlhaus', body);
    expect([400, 413]).toContain(res.statusCode);
    expect(set).not.toHaveBeenCalled();
  });
  it('rejects a value shorter than the minimum at the route, without calling the port', async () => {
    const set = vi.fn();
    const res = await put(await build(port({ set })), 'urlhaus', { value: 'x'.repeat(MIN_SECRET_LEN - 1) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ ok: false, error: { code: 'bad_request', message: 'Expected {"value": string}' } });
    expect(set).not.toHaveBeenCalled();
  });
  it('accepts a value of exactly the minimum length', async () => {
    const set = vi.fn(async () => ({ ok: true as const }));
    const res = await put(await build(port({ set })), 'urlhaus', { value: 'x'.repeat(MIN_SECRET_LEN) });
    expect(res.statusCode).toBe(200);
    expect(set).toHaveBeenCalledTimes(1);
  });
  it('passes the value and the actor to the port; the response carries no value', async () => {
    const set = vi.fn(async () => ({ ok: true as const }));
    const res = await put(await build(port({ set })), 'urlhaus', { value: MARKER });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(set).toHaveBeenCalledWith('urlhaus', MARKER, expect.any(String));
    expect(res.body).not.toContain(MARKER);
    expect(lines.join('')).not.toContain(MARKER);
  });
  it('maps port refusals to fixed messages (unknown 400, invalid 400, unavailable 503)', async () => {
    const a = await build(port({ set: async (id, v) => (id === 'nope' ? { ok: false, reason: 'unknown' } : v === 'bad' ? { ok: false, reason: 'invalid' } : { ok: false, reason: 'unavailable' }) }));
    expect((await put(a, 'nope', { value: MARKER })).statusCode).toBe(400);
    const invalid = await put(a, 'urlhaus', { value: 'bad' });
    expect(invalid.statusCode).toBe(400);
    const unavailable = await put(a, 'urlhaus', { value: MARKER });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body).not.toContain(MARKER);
  });
  it('500 with a fixed message that does not leak the value or the error', async () => {
    const res = await put(await build(port({ set: async (_i, v) => { throw new Error(`db failure for ${v}`); } })), 'urlhaus', { value: MARKER });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain(MARKER);
    expect(lines.join('')).not.toContain(MARKER);
  });
  it('a malformed JSON body does not echo its content in the response or the logs', async () => {
    const a = await build(port());
    const res = await a.inject({ method: 'PUT', url: '/admin/config/secrets/urlhaus', headers: csrf, payload: `{"value": ${MARKER}` });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain(MARKER);
    expect(lines.join('')).not.toContain(MARKER);
  });
});

describe('DELETE /admin/config/secrets/:id', () => {
  it('redirects without a session, 403 without CSRF', async () => {
    const clear = vi.fn();
    const a = await build(port({ clear }));
    expect((await del(a, 'urlhaus', { 'x-splicedock-csrf': '1' })).statusCode).toBe(302);
    expect((await del(a, 'urlhaus', { cookie })).statusCode).toBe(403);
    expect(clear).not.toHaveBeenCalled();
  });
  it('clears with the actor; 400 unknown; 500 fixed message', async () => {
    const clear = vi.fn(async (id: string) => (id === 'nope' ? ({ ok: false, reason: 'unknown' } as const) : ({ ok: true } as const)));
    const a = await build(port({ clear }));
    expect((await del(a, 'urlhaus')).json()).toEqual({ ok: true });
    expect(clear).toHaveBeenCalledWith('urlhaus', expect.any(String));
    expect((await del(a, 'nope')).statusCode).toBe(400);
    const b = await build(port({ clear: async () => { throw new Error('boom ' + MARKER); } }));
    const res = await del(b, 'urlhaus');
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain(MARKER);
  });
});

describe('Guard → Guard settings secrets panel', () => {
  const getConfig = (a: NonNullable<typeof app>) => a.inject({ method: 'GET', url: '/admin/guard/settings', headers: { cookie } });
  const render = async (over: Partial<SecretFieldView>) => (await getConfig(await build(port({ list: async () => [field(over)] })))).body;

  it('renders a write-only password input with no value attribute', async () => {
    const body = await render({ state: 'ui', uiStored: 'set', updatedAt: 1_700_000_000_000, updatedBy: 'admin' });
    expect(body).toMatch(/<input[^>]*type="password"[^>]*data-secret-input="urlhaus"/);
    expect(body).toContain('autocomplete="off"');
    expect(body).not.toMatch(/data-secret-input="urlhaus"[^>]*value=/);
    expect(body).toContain('set in UI');
    expect(body).toContain('SPLICEDOCK_URLHAUS_AUTH_KEY');
  });
  it('shows the four states', async () => {
    expect(await render({ state: 'missing' })).toContain('No key saved');
    expect(await render({ state: 'unreadable', uiStored: 'unreadable' })).toContain('stored key unreadable, re-enter');
    const env = await render({ state: 'env', envSet: true });
    expect(env).toContain('set by env (overrides)');
    expect(env).toContain('env wins');
  });
  it('env override still allows storing a UI value (input enabled)', async () => {
    const body = await render({ state: 'env', envSet: true, uiStored: 'set' });
    expect(body).not.toMatch(/data-secret-input="urlhaus"[^>]*disabled/);
  });
  it('disables the field when storing is unavailable', async () => {
    const body = await render({ available: false });
    expect(body).toMatch(/data-secret-input="urlhaus"[^>]*disabled/);
  });
  it('escapes strings and never contains a stored value', async () => {
    const body = await render({ label: '<script>alert(1)</script>', updatedBy: '<img src=x>' });
    expect(body).not.toContain('<script>alert(1)</script>');
    expect(body).not.toContain('<img src=x>');
  });
  it('the panel is absent without a port', async () => {
    expect((await getConfig(await build())).body).not.toContain('data-secret-input');
  });
});
