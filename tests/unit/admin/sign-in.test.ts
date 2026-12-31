import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { ADMIN_SESSION_COOKIE, AUTHELIA_HEADER } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type { WebUiOptions } from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'sign-in-test-placeholder';
const NOT_KEPT = 'your browser did not keep the session';
let app: ReturnType<typeof Fastify> | undefined;

async function build(more: Partial<WebUiOptions> = {}) {
  app = Fastify({ logger: false });
  registerWebUiRoutes(app, { expectedToken: TOKEN, tokenEnv: 'SPLICEDOCK_ADMIN_TOKEN', ...more } as unknown as WebUiOptions);
  await app.ready();
  return app;
}

afterEach(async () => { await app?.close(); app = undefined; });

describe('admin sign-in', () => {
  it('leads to the admin UI when the browser kept the session', async () => {
    const a = await build();
    const signIn = await a.inject({ method: 'POST', url: '/admin/login', payload: { token: TOKEN } });
    expect(signIn.statusCode).toBe(302);
    const cookie = String(signIn.headers['set-cookie']).split(';')[0];
    expect(cookie).toBe(`${ADMIN_SESSION_COOKIE}=${TOKEN}`);

    const next = await a.inject({ url: String(signIn.headers.location), headers: { cookie } });
    expect(next.statusCode).toBe(302);
    expect(next.headers.location).toBe('/admin/');
  });

  it.each([[undefined, 8 * 3600], [720, 720 * 3600]])('keeps the browser signed in for as long as the setting says (%s)', async (sessionHours, seconds) => {
    const a = await build({ sessionHours, autheliaBypassSecret: 'proxy-placeholder' });
    const signIn = await a.inject({ method: 'POST', url: '/admin/login', payload: { token: TOKEN } });
    expect(String(signIn.headers['set-cookie'])).toContain(`; Max-Age=${seconds};`);
    for (const url of ['/admin/login', '/admin']) {
      const byProxy = await a.inject({ url, headers: { [AUTHELIA_HEADER]: 'proxy-placeholder' } });
      expect(String(byProxy.headers['set-cookie'])).toContain(`; Max-Age=${seconds};`);
    }
  });

  it('gives the reason when the browser dropped the session cookie', async () => {
    const a = await build();
    const signIn = await a.inject({ method: 'POST', url: '/admin/login', payload: { token: TOKEN } });
    const next = await a.inject({ url: String(signIn.headers.location) });
    expect(next.statusCode).toBe(200);
    expect(next.body).toContain(NOT_KEPT);
    expect(next.body).toContain('over HTTPS');
    expect(next.body).toContain('name="token"');
  });

  it('says so only right after the sign-in, because the address keeps the marker', async () => {
    const a = await build();
    const page = async (at: unknown) => (await a.inject({ url: `/admin/login?signed_in=${at}` })).body;
    expect(await page(Date.now())).toContain(NOT_KEPT);
    for (const at of [Date.now() - 60_000, '', 'yes']) expect(await page(at)).not.toContain('role="alert"');
  });

  it('does not let a wrong session in', async () => {
    const a = await build();
    const res = await a.inject({ url: `/admin/login?signed_in=${Date.now()}`, headers: { cookie: `${ADMIN_SESSION_COOKIE}=other` } });
    expect(res.statusCode).toBe(200);
    expect(res.headers.location).toBeUndefined();
  });

  it('shows no message before a sign-in, and only the error after a wrong token', async () => {
    const a = await build();
    expect((await a.inject({ url: '/admin/login' })).body).not.toContain('role="alert"');
    const wrong = await a.inject({ method: 'POST', url: '/admin/login', payload: { token: 'other' } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.body).toContain('Invalid token.');
    expect(wrong.body).not.toContain(NOT_KEPT);
  });
});
