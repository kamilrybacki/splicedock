import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { setLogSink } from '../../../src/common/logger.js';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type { ScanPolicyView, ScanPolicyWebPort, WebUiOptions } from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'scan-policy-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
const csrf = { cookie, 'x-splicedock-csrf': '1', 'content-type': 'application/json' };
const POLICY = { version: 1, builtins: {}, custom: [], judge: { enabled: false, criteria: [] }, exemptions: [] };
let app: ReturnType<typeof Fastify> | undefined;
let lines: string[] = [];

const view = (): ScanPolicyView => ({
  policy: POLICY, builtins: [], fixedChecks: [], exemptedPaths: [], judge: { configured: false, source: 'none' }, updatedAt: null, updatedBy: null,
});
const port = (over: Partial<ScanPolicyWebPort> = {}): ScanPolicyWebPort => ({
  get: async () => view(), save: async () => ({ ok: true }), reset: async () => undefined, ...over,
});

async function build(p?: ScanPolicyWebPort) {
  lines = [];
  setLogSink((l) => lines.push(l));
  app = Fastify({ logger: { level: 'trace', stream: { write: (l: string) => { lines.push(l); } } } });
  registerWebUiRoutes(app, {
    expectedToken: TOKEN,
    snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }),
    detail: async () => null, auditList: async () => [], metricsList: async () => [],
    approvalsList: async () => [], approvalDetail: async () => null,
    ...(p ? { scanPolicy: p } : {}),
  } as unknown as WebUiOptions);
  await app.ready();
  return app;
}
const put = (a: NonNullable<typeof app>, payload: unknown, headers: Record<string, string> = csrf) =>
  a.inject({ method: 'PUT', url: '/admin/dockwatch/scan-policy', headers, payload: payload as object });
const reset = (a: NonNullable<typeof app>, headers: Record<string, string> = { cookie, 'x-splicedock-csrf': '1' }) =>
  a.inject({ method: 'POST', url: '/admin/dockwatch/scan-policy/reset', headers });

afterEach(async () => { await app?.close(); app = undefined; setLogSink(() => {}); });

describe('PUT /admin/dockwatch/scan-policy', () => {
  it('redirects without a session and never calls the port', async () => {
    const save = vi.fn();
    const res = await put(await build(port({ save })), POLICY, { 'content-type': 'application/json', 'x-splicedock-csrf': '1' });
    expect(res.statusCode).toBe(302);
    expect(save).not.toHaveBeenCalled();
  });
  it('403 without the CSRF header', async () => {
    const save = vi.fn();
    const res = await put(await build(port({ save })), POLICY, { cookie, 'content-type': 'application/json' });
    expect(res.statusCode).toBe(403);
    expect(save).not.toHaveBeenCalled();
  });
  it('404 when no port is wired', async () => {
    expect((await put(await build(), POLICY)).statusCode).toBe(404);
  });
  it('passes the body and the actor to the port', async () => {
    const save = vi.fn(async () => ({ ok: true as const }));
    const res = await put(await build(port({ save })), POLICY);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(save).toHaveBeenCalledWith(POLICY, expect.any(String));
  });
  it('422 with the validation errors when the policy is refused', async () => {
    const res = await put(await build(port({ save: async () => ({ ok: false, errors: ['custom: duplicate id "custom-a"'] }) })), POLICY);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ ok: false, error: { code: 'invalid_policy', message: 'The policy was refused', details: ['custom: duplicate id "custom-a"'] } });
  });
  it('500 with a fixed message when the port throws, never quoting the policy', async () => {
    const marker = 'zz-prompt-marker-77';
    const res = await put(await build(port({ save: async () => { throw new Error(`db down ${marker}`); } })), POLICY);
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain(marker);
    expect(lines.join('\n')).not.toContain(marker);
  });
  it('400 on malformed JSON without echoing the body', async () => {
    const a = await build(port());
    const res = await a.inject({ method: 'PUT', url: '/admin/dockwatch/scan-policy', headers: csrf, payload: '{"prompt": "zz-bad-marker' });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain('zz-bad-marker');
  });
  it('413 on an oversized body', async () => {
    const res = await put(await build(port()), { ...POLICY, junk: 'x'.repeat(400_000) });
    expect(res.statusCode).toBe(413);
  });
  it('logs the actor and counts only, never rule text', async () => {
    const marker = 'zz-rule-text-marker';
    await put(await build(port()), { ...POLICY, custom: [{ id: 'custom-a', pattern: marker }] });
    expect(lines.join('\n')).not.toContain(marker);
  });
});

describe('POST /admin/dockwatch/scan-policy/reset', () => {
  it('requires a session and CSRF', async () => {
    const r = vi.fn();
    const a = await build(port({ reset: r }));
    expect((await reset(a, { 'x-splicedock-csrf': '1' })).statusCode).toBe(302);
    expect((await reset(a, { cookie })).statusCode).toBe(403);
    expect(r).not.toHaveBeenCalled();
  });
  it('resets with the actor', async () => {
    const r = vi.fn(async () => undefined);
    const res = await reset(await build(port({ reset: r })));
    expect(res.statusCode).toBe(200);
    expect(r).toHaveBeenCalledWith(expect.any(String));
  });
});

describe('GET /admin/dockwatch skill-scan section', () => {
  const get = (a: NonNullable<typeof app>, headers: Record<string, string> = { cookie }) =>
    a.inject({ method: 'GET', url: '/admin/dockwatch', headers });

  it('renders the editor even when Dockwatch itself is not configured', async () => {
    const res = await get(await build(port()));
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Dockwatch not configured');
    expect(res.body).toContain('id="skill-scan-editor"');
  });
  it('shows an unavailable panel (and logs a warning) when the port throws', async () => {
    const res = await get(await build(port({ get: async () => { throw new Error('db down'); } })));
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Skill scanning policy unavailable');
    expect(res.body).not.toContain('db down');
  });
  it('renders no skill-scan section when no port is wired', async () => {
    const res = await get(await build());
    expect(res.body).not.toContain('skill-scan-editor');
    expect(res.body).not.toContain('Skill scanning');
  });
  it('requires a session', async () => {
    expect((await get(await build(port()), {})).statusCode).toBe(302);
  });
});
