import { describe, it, expect, afterEach } from 'vitest';
import Fastify from 'fastify';
import { runInNewContext } from 'node:vm';
import { inflateSync } from 'node:zlib';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import { ADMIN_CSS } from '../../../src/services/admin/adapters/fastify/web/admin-css.generated.js';
import { renderApprovalsPage } from '../../../src/services/admin/adapters/fastify/web/pages/approvals.js';
import { renderIconPng, SERVICE_WORKER } from '../../../src/services/admin/adapters/fastify/web/pwa.js';
import type { WebUiOptions } from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'approvals-test-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
let app: ReturnType<typeof Fastify> | undefined;

async function build() {
  app = Fastify({ logger: false });
  const opts = {
    expectedToken: TOKEN,
    snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }),
    detail: async () => null,
    auditList: async () => [],
    metricsList: async () => [],
    approvalsList: async () => [],
    approvalDetail: async () => null,
  } as unknown as WebUiOptions;
  registerWebUiRoutes(app, opts);
  await app.ready();
  return app;
}

afterEach(async () => { await app?.close(); app = undefined; });

describe('approvals page', () => {
  it('redirects the legacy swipe URL to login without a session', async () => {
    const a = await build();
    const r = await a.inject({ method: 'GET', url: '/admin/swipe' });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('/admin/login');
  });

  it('redirects the legacy swipe URL to approvals with a session', async () => {
    const a = await build();
    const r = await a.inject({ method: 'GET', url: '/admin/swipe', headers: { cookie } });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('/admin/approvals');
  });

  it.each(['/', '/admin'])('opens the admin UI at the short address %s', async (url) => {
    const a = await build();
    expect((await a.inject({ url })).headers.location).toBe('/admin/login');
    expect((await a.inject({ url, headers: { cookie } })).headers.location).toBe('/admin/');
  });

  it('embeds the decision queue, the push opt-in and the manifest link', async () => {
    const a = await build();
    const r = await a.inject({ method: 'GET', url: '/admin/approvals', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.body).toContain('class="q"');
    expect(r.body).toContain('data-q-push-enable');
    expect(r.body).toContain('<link rel="manifest" href="/admin/manifest.webmanifest" crossorigin="use-credentials"');
  });

  it('client scripts never write user data through innerHTML and encode the id', () => {
    const body = renderApprovalsPage({
      rows: [{ id: 'a', tool: 'kubectl', argv: ['get'], rule: 'approval_subcommand_paths', matched: null, status: 'pending', requested_at: 1, expires_at: 2 }],
      activeTab: 'pending',
    });
    expect(body).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    expect(body).toContain("'/api/v1/approvals/' + encodeURIComponent(id)");
    expect(body).toContain('webauthn_required');
  });

  it('keeps the decision bar and the page end clear of the home indicator', () => {
    const rules = (selector: string): string => ADMIN_CSS.split('}').filter((rule) => rule.startsWith(`${selector}{`)).join('}');
    expect(rules('.q-decide')).toMatch(/[{;]bottom:calc\([^;]*env\(safe-area-inset-bottom\)/);
    expect(rules('.q')).toMatch(/[{;]padding-bottom:calc\([^;]*env\(safe-area-inset-bottom\)/);
  });
});

/** Runs the service worker against fake clients and returns what a click on its notification did. */
async function clickNotification(openWindows: readonly string[]): Promise<string[]> {
  const calls: string[] = [];
  const windows = openWindows.map((url) => {
    const client = {
      url,
      focus: async () => { calls.push(`focus ${url}`); return client; },
      navigate: async (to: string) => { calls.push(`navigate ${to}`); return client; },
    };
    return client;
  });
  const listeners = new Map<string, (event: unknown) => void>();
  runInNewContext(SERVICE_WORKER, {
    self: {
      addEventListener: (type: string, listener: (event: unknown) => void) => { listeners.set(type, listener); },
      clients: { matchAll: async () => windows, openWindow: async (to: string) => { calls.push(`open ${to}`); } },
    },
    URL,
  });
  let handled: Promise<unknown> | undefined;
  listeners.get('notificationclick')?.({
    notification: { close: () => { calls.push('close'); } },
    waitUntil: (work: Promise<unknown>) => { handled = work; },
  });
  await handled;
  return calls;
}

describe('pwa assets', () => {
  it('serves an installable manifest scoped to /admin/', async () => {
    const a = await build();
    const r = await a.inject({ method: 'GET', url: '/admin/manifest.webmanifest' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/application\/manifest\+json/);
    const m = r.json();
    expect(m.start_url).toBe('/admin/approvals');
    // Installed apps are matched by this id; changing it orphans them.
    expect(m.id).toBe('/admin/swipe');
    expect(m.scope).toBe('/admin/');
    expect(m.display).toBe('standalone');
    const sizes = m.icons.map((i: { sizes: string }) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
  });

  it('serves a network-only service worker that is never cached', async () => {
    const a = await build();
    const r = await a.inject({ method: 'GET', url: '/admin/sw.js' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/javascript/);
    expect(r.headers['cache-control']).toBe('no-cache');
    expect(r.body).toContain("addEventListener('fetch'");
    expect(r.body).not.toMatch(/caches\.open/);
  });

  it('service worker always shows a generic notification on push', async () => {
    const a = await build();
    const body = (await a.inject({ method: 'GET', url: '/admin/sw.js' })).body;
    expect(body).toContain("addEventListener('push'");
    expect(body).toContain('e.waitUntil(self.registration.showNotification(');
    expect(body).toContain("tag: 'splicedock-approval'");
    expect(body).toContain('renotify: true');
  });

  it('a click on the notification opens the approvals queue', async () => {
    expect(await clickNotification(['https://admin.example.test/admin/tools'])).toEqual(['close', 'open /admin/approvals']);
  });

  it('a click reloads an approvals window that is already open, so it shows the new request', async () => {
    const open = 'https://admin.example.test/admin/approvals?status=approved';
    expect(await clickNotification(['https://admin.example.test/admin/tools', open]))
      .toEqual(['close', `focus ${open}`, 'navigate /admin/approvals']);
  });

  it.each([192, 512, 180])('serves a valid %ipx PNG icon', async (size) => {
    const a = await build();
    const r = await a.inject({ method: 'GET', url: `/admin/icon-${size}.png` });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    const buf = r.rawPayload;
    expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(buf.readUInt32BE(16)).toBe(size);
    expect(buf.readUInt32BE(20)).toBe(size);
  });

  it('404s unknown icon sizes', async () => {
    const a = await build();
    const r = await a.inject({ method: 'GET', url: '/admin/icon-77.png' });
    expect(r.statusCode).toBe(404);
  });

  it('icon pixel data decodes to size rows of RGBA', () => {
    const png = renderIconPng(48);
    const idat = png.indexOf('IDAT');
    const len = png.readUInt32BE(idat - 4);
    const raw = inflateSync(png.subarray(idat + 4, idat + 4 + len));
    expect(raw.length).toBe(48 * (1 + 48 * 4));
  });
});
