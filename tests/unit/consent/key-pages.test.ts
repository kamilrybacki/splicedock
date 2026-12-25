import { afterEach, describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import Fastify, { type FastifyInstance } from 'fastify';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { ConsentStore } from '../../../src/services/approvals/consent/store.js';
import { WebAuthnConsent } from '../../../src/services/approvals/adapters/fastify/webauthn.js';
import { registerConsentRoutes, registerEnrollmentRoutes } from '../../../src/services/approvals/adapters/fastify/server.js';
import type { ApprovalRowInsert } from '../../../src/contracts/outbound/repositories.js';

const ORIGIN = 'https://gateway.example.com';
let open: { app: FastifyInstance; db: SplicedockStore } | undefined;
afterEach(async () => { await open?.app.close(); await open?.db.close(); open = undefined; });

async function setup(change: Partial<ApprovalRowInsert> = {}) {
  const db = await SplicedockStore.open(':memory:');
  const app = Fastify();
  open = { app, db };
  const store = await ConsentStore.open(db.consentDatabase());
  const now = Date.now();
  await db.insertApproval({
    id: 'op', tool: 'gh', argv_hash: 'x', argv_json: JSON.stringify(['repo', 'delete', 'owner/name --yes']), rule: 'approval_subcommand_paths',
    matched: 'repo delete', requested_at: now, expires_at: now + 600_000, profile: 'coding', token_id: 'token-A', cwd: '/srv/app', ...change,
  });
  const link = await store.bind('op');
  const consent = new WebAuthnConsent(store, { enabled: true, rp_id: 'example.com', origin: ORIGIN, max_attempts: 3, rate_limit_per_minute: 100, hardware_roots: ['a root'] });
  await app.register(async scope => registerConsentRoutes(scope, consent));
  registerEnrollmentRoutes(app, consent);
  return { app, store, consent, link };
}

/** Runs the script of a page with the few browser functions it uses. */
function browser(html: string, reply: (path: string, body: unknown) => { status: number; body: unknown }, credentials: Record<string, unknown> = {}) {
  const parts = new Map<string, { textContent: string; value: string; disabled: boolean; onclick?: () => Promise<void> }>();
  const part = (id: string) => {
    if (!parts.has(id)) parts.set(id, { textContent: '', value: '', disabled: false });
    return parts.get(id)!;
  };
  const asked: string[] = [];
  runInNewContext(/<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(html)![1]!, {
    document: {
      documentElement: { classList: { add: () => {} } }, getElementById: part,
    },
    localStorage: { getItem: () => null }, location: { pathname: '/consent/link' }, navigator: { credentials }, atob, btoa,
    fetch: async (path: string, init: { body: string }) => {
      asked.push(path);
      const { status, body } = reply(path, JSON.parse(init.body));
      return { ok: status < 400, status, json: async () => body };
    },
  });
  const press = async (id: string) => { await part(id).onclick!(); return part('status').textContent; };
  return { part, asked, press };
}

describe('the page where a security key approves', () => {
  it('shows the whole call, who asks, where it runs and until when', async () => {
    const { app, link } = await setup();
    const { body, headers } = await app.inject(`/consent/${link}`);
    expect(body).toContain('<pre>gh repo delete &quot;owner/name --yes&quot;</pre>');
    for (const shown of ['<dd>coding</dd>', '<dd>token-A</dd>', '<dd>/srv/app</dd>', 'op_hash']) expect(body).toContain(shown);
    expect(body).toMatch(/<dd>20\d\d-\d\d-\d\d \d\d:\d\d:\d\d UTC<\/dd>/);
    expect(body).toContain('width=device-width');
    const nonce = /<script nonce="([^"]+)">/.exec(body)![1]!;
    expect(headers['content-security-policy']).toBe(`default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
    expect(body).toContain(`<style nonce="${nonce}">`);
  });

  it('shows the arguments of a tool call without secrets, and no directory', async () => {
    const { app, link } = await setup({ tool: 'shop__drop', rule: 'args_policy', cwd: 'args:v1', argv_json: JSON.stringify(['{"id":"7","password":"hunter2"}']) });
    const { body } = await app.inject(`/consent/${link}`);
    expect(body).toContain('shop__drop {&quot;id&quot;:&quot;7&quot;,&quot;password&quot;:&quot;[redacted]&quot;}');
    expect(body).not.toContain('args:v1');
    expect(body).not.toContain('hunter2');
  });

  it('says so when no enrolled key can approve, and does not ask for one', async () => {
    const { app, link, consent, store } = await setup();
    const html = (await app.inject(`/consent/${link}`)).body;
    const options = await consent.options(link);
    const page = browser(html, () => ({ status: 200, body: options }));
    expect(await page.press('approve')).toContain('No enrolled key can approve this.');
    expect(page.asked).toEqual(['/consent/link/options']);
    expect((await store.get('op'))?.consent_attempts).toBe(0);
  });

  it('explains a refusal, and switches the buttons off once it is decided', async () => {
    const { app, link } = await setup();
    const html = (await app.inject(`/consent/${link}`)).body;
    const gone = browser(html, () => ({ status: 404, body: {} }));
    expect(await gone.press('approve')).toContain('This link no longer works.');
    expect(await gone.press('reject')).toContain('Not rejected.');
    expect(gone.part('approve').disabled).toBe(false);
    const fine = browser(html, () => ({ status: 200, body: {} }));
    expect(await fine.press('reject')).toBe('Rejected. The call will not run.');
    expect([fine.part('approve').disabled, fine.part('reject').disabled]).toEqual([true, true]);
  });
});

describe('the page that enrolls a security key', () => {
  const page = async (label: string, reply: Parameters<typeof browser>[1]) => {
    const { app } = await setup();
    const view = browser((await app.inject('/api/v1/webauthn/enroll')).body, reply);
    view.part('label').value = label;
    return view;
  };

  it('checks the label before it asks for the key', async () => {
    const view = await page('klucz główny', () => ({ status: 200, body: {} }));
    expect(await view.press('enroll')).toContain('Use letters, digits');
    expect(view.asked).toEqual([]);
  });

  it.each([
    ['hardware_trust_unconfigured', 'server.consent.hardware_roots is empty.'],
    ['disabled', 'server.consent.enabled is false.'],
  ])('gives the reason of a refusal: %s', async (code, reason) => {
    const view = await page('primary', () => ({ status: 403, body: { error: { code } } }));
    expect(await view.press('enroll')).toBe(`Registration refused: ${code}. ${reason}`);
  });
});

describe('GET /api/v1/webauthn/credentials', () => {
  it('lists the keys in use, and which of them the present roots trust', async () => {
    const { app, store, consent } = await setup();
    const { createHash } = await import('node:crypto');
    const policy = createHash('sha256').update(JSON.stringify(['a root'])).digest('hex');
    const add = 'INSERT INTO webauthn_credentials(id,public_key,sign_count,label,created_at,revoked_at,trust_policy) VALUES(?,?,1,?,?,?,?)';
    await store.db.prepare(add).run('k1', Buffer.from('x'), 'primary', 5, null, policy);
    await store.db.prepare(add).run('k2', Buffer.from('x'), 'other roots', 6, null, 'else');
    await store.db.prepare(add).run('k3', Buffer.from('x'), 'revoked', 7, 8, policy);
    const list = async () => (await app.inject('/api/v1/webauthn/credentials')).json().data;
    expect(await list()).toEqual([
      { id: 'k1', label: 'primary', created_at: 5, last_used_at: null, trusted: true },
      { id: 'k2', label: 'other roots', created_at: 6, last_used_at: null, trusted: false },
    ]);
    consent.config.hardware_roots = [];
    expect((await list()).map((k: { trusted: boolean }) => k.trusted)).toEqual([false, false]);
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/webauthn/credentials/k1' })).statusCode).toBe(200);
    expect((await list()).map((k: { id: string }) => k.id)).toEqual(['k2']);
  });
});
