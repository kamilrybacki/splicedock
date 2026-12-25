import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import Fastify, { type FastifyInstance } from 'fastify';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { ConsentStore } from '../../../src/services/approvals/consent/store.js';
import { WebAuthnConsent } from '../../../src/services/approvals/adapters/fastify/webauthn.js';
import { registerConsentRoutes, registerEnrollmentRoutes } from '../../../src/services/approvals/adapters/fastify/server.js';
import type { ApprovalRowInsert } from '../../../src/contracts/outbound/repositories.js';
import { softKey } from '../../helpers/security-key.js';

const ORIGIN = 'https://gateway.example.com';
const ROOTS = ['a root'];
const TRUST_POLICY = createHash('sha256').update(JSON.stringify(ROOTS)).digest('hex');
let open: { app: FastifyInstance; db: SplicedockStore } | undefined;
afterEach(async () => { await open?.app.close(); await open?.db.close(); open = undefined; });

async function setup(change: Partial<ApprovalRowInsert> = {}) {
  const db = await SplicedockStore.open(':memory:');
  const app = Fastify();
  app.decorateRequest('adminIdentity', 'admin');
  open = { app, db };
  const store = await ConsentStore.open(db.consentDatabase());
  const now = Date.now();
  await db.insertApproval({
    id: 'op', tool: 'gh', argv_hash: 'x', argv_json: JSON.stringify(['repo', 'delete', 'owner/name --yes']), rule: 'approval_subcommand_paths',
    matched: 'repo delete', requested_at: now, expires_at: now + 600_000, profile: 'coding', token_id: 'token-A', cwd: '/srv/app', ...change,
  });
  const link = await store.bind('op');
  const consent = new WebAuthnConsent(store, { enabled: true, rp_id: 'example.com', origin: ORIGIN, max_attempts: 3, rate_limit_per_minute: 100, hardware_roots: ROOTS });
  await app.register(async scope => registerConsentRoutes(scope, consent));
  registerEnrollmentRoutes(app, consent);
  return { app, store, consent, link };
}

/** Status 0: the connection breaks. */
interface Answer { status: number; body?: unknown }
type Reply = (path: string, body: unknown) => Answer | Promise<Answer>;

/** Runs the script of a page with the few browser functions it uses. */
function browser(html: string, reply: Reply, credentials: Record<string, unknown> = {}, pathname = '/consent/link') {
  const parts = new Map<string, { textContent: string; value: string; disabled: boolean; onclick?: () => Promise<void> }>();
  const part = (id: string) => {
    if (!parts.has(id)) parts.set(id, { textContent: '', value: '', disabled: false });
    return parts.get(id)!;
  };
  const asked: string[] = [];
  runInNewContext(/<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(html)![1]!, {
    document: { documentElement: { classList: { add: () => {} } }, getElementById: part },
    localStorage: { getItem: () => null }, location: { pathname }, navigator: { credentials }, atob, btoa, AbortController,
    fetch: async (path: string, init: { body: string }) => {
      asked.push(path);
      const { status, body } = await reply(path, JSON.parse(init.body));
      if (status === 0) throw new TypeError('Failed to fetch');
      return { ok: status < 400, status, json: async () => { if (body === undefined) throw new SyntaxError('not JSON'); return body; } };
    },
  });
  const press = async (id: string) => { await part(id).onclick!(); return part('status').textContent; };
  const off = () => ['approve', 'reject'].map(id => part(id).disabled);
  return { part, asked, press, off };
}

/** The page of the open request, with its requests answered by the routes. With `lost` that answer arrives in
 *  place of the one to a decision. */
async function approvalPage({ app, link }: Awaited<ReturnType<typeof setup>>, credentials: Record<string, unknown>, lost?: Answer) {
  const path = `/consent/${link}`;
  return browser((await app.inject(path)).body, async (url, payload) => {
    const res = await app.inject({ method: 'POST', url, headers: { origin: ORIGIN }, payload: payload as object });
    return lost && !url.endsWith('/options') ? lost : { status: res.statusCode, body: res.json() };
  }, credentials, path);
}

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'));

/** Enrolls a software key and returns the browser function that signs with it. */
async function enrolledKey(store: ConsentStore, signed: (challenge: string) => string = challenge => challenge) {
  const key = softKey();
  await store.db.prepare('INSERT INTO webauthn_credentials(id,public_key,sign_count,label,created_at,trust_policy) VALUES(?,?,1,?,?,?)').run(key.id, key.cose, 'primary', 1, TRUST_POLICY);
  let counter = 1;
  return async ({ publicKey }: { publicKey: { challenge: Uint8Array } }) => {
    const { id, type, response } = key.assertion(signed(Buffer.from(publicKey.challenge).toString('base64url')), ++counter, ORIGIN);
    return {
      id, type, rawId: bytes(id), authenticatorAttachment: 'cross-platform', getClientExtensionResults: () => ({}),
      response: { clientDataJSON: bytes(response.clientDataJSON), authenticatorData: bytes(response.authenticatorData), signature: bytes(response.signature), userHandle: null },
    };
  };
}

/** What a page may load and run: nothing but its own style and script. */
function expectOwnPolicy({ body, headers }: { body: string; headers: Record<string, unknown> }) {
  const nonce = /<script nonce="([^"]+)">/.exec(body)![1]!;
  expect(headers['content-security-policy']).toBe(`default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
  expect(body).toContain(`<style nonce="${nonce}">`);
  expect([headers['cache-control'], headers['referrer-policy']]).toEqual(['no-store', 'no-referrer']);
}

describe('the page where a security key approves', () => {
  it('shows the whole call, who asks, where it runs and until when', async () => {
    const { app, link } = await setup();
    const page = await app.inject(`/consent/${link}`);
    expect(page.body).toContain('<pre>gh repo delete &quot;owner/name --yes&quot;</pre>');
    for (const shown of ['<dd>coding</dd>', '<dd>token-A</dd>', '<dd>/srv/app</dd>', 'op_hash']) expect(page.body).toContain(shown);
    expect(page.body).toMatch(/<dd>20\d\d-\d\d-\d\d \d\d:\d\d:\d\d UTC<\/dd>/);
    expect(page.body).toContain('width=device-width');
    expectOwnPolicy(page);
  });

  it('writes out what nobody can see, also in the directory, and keeps the order of the arguments', async () => {
    const { app, link } = await setup({ argv_json: JSON.stringify(['pr', 'merge', 'אב', '7\u200b']), cwd: '/srv/\u202eppa' });
    const { body } = await app.inject(`/consent/${link}`);
    expect(body).toContain('<pre>gh pr merge <bdi>אב</bdi> 7\\u200b</pre>');
    expect(body).toContain('<dd>/srv/\\u202eppa</dd>');
  });

  it('shows the arguments of a tool call without secrets, and no directory', async () => {
    const { app, link } = await setup({ tool: 'shop__drop', rule: 'args_policy', cwd: 'args:v1', argv_json: JSON.stringify(['{"id":"7","password":"hunter2"}']) });
    const { body } = await app.inject(`/consent/${link}`);
    expect(body).toContain('shop__drop {&quot;id&quot;:&quot;7&quot;,&quot;password&quot;:&quot;[redacted]&quot;}');
    expect(body).not.toContain('args:v1');
    expect(body).not.toContain('hunter2');
  });

  it('approves with an enrolled key', async () => {
    const s = await setup();
    const page = await approvalPage(s, { get: await enrolledKey(s.store) });
    expect(await page.press('approve')).toBe('Approved. The call runs when the agent sends it again.');
    expect(page.asked).toEqual([`/consent/${s.link}/options`, `/consent/${s.link}/verify`]);
    expect(page.off()).toEqual([true, true]);
    expect(await s.store.get('op')).toMatchObject({ status: 'approved', consent_method: 'webauthn' });
  });

  it('rejects without a key', async () => {
    const s = await setup();
    const page = await approvalPage(s, {});
    expect(await page.press('reject')).toBe('Rejected. The call will not run.');
    expect(page.off()).toEqual([true, true]);
    expect((await s.store.get('op'))?.status).toBe('rejected');
  });

  it('lets the user try again after a failed check, until the gateway rejects the request', async () => {
    const s = await setup();
    const page = await approvalPage(s, { get: await enrolledKey(s.store, () => 'another challenge') });
    for (let check = 1; check < 3; check++) {
      expect(await page.press('approve')).toContain('Not approved. The gateway did not accept this key.');
      expect(page.off()).toEqual([false, false]);
    }
    expect(await page.press('approve')).toBe('Not approved. Too many checks failed, so the gateway rejected the request.');
    expect(page.off()).toEqual([true, true]);
    expect((await s.store.get('op'))?.status).toBe('rejected');
  });

  it('says so when no enrolled key can approve, and does not ask for one', async () => {
    const s = await setup();
    const page = await approvalPage(s, {});
    expect(await page.press('approve')).toContain('No enrolled key can approve this.');
    expect(page.asked).toEqual([`/consent/${s.link}/options`]);
    expect(page.off()).toEqual([false, false]);
    expect((await s.store.get('op'))?.consent_attempts).toBe(0);
  });

  it('keeps the decision when Reject is pressed while the browser asks for the key', async () => {
    const s = await setup();
    await enrolledKey(s.store);
    let asked = () => {};
    const prompt = new Promise<void>(resolve => { asked = resolve; });
    const page = await approvalPage(s, {
      get: ({ signal }: { signal: AbortSignal }) => new Promise((_, refuse) => {
        signal.addEventListener('abort', () => refuse(new Error('The prompt was closed.')));
        asked();
      }),
    });
    const waiting = page.press('approve');
    await prompt;
    expect(page.off()).toEqual([true, false]);
    expect(await page.press('reject')).toBe('Rejected. The call will not run.');
    expect(await waiting).toBe('Rejected. The call will not run.');
    expect(page.off()).toEqual([true, true]);
  });

  it.each<[string, Answer, string]>([
    ['the gateway', { status: 403, body: { error: { code: 'some_code', message: 'A reason in words.' } } }, 'A reason in words.'],
    ['a proxy in front', { status: 403 }, 'The gateway answered with HTTP 403.'],
    ['a proxy that sends JSON', { status: 429, body: { error: 'Too Many Requests' } }, 'The gateway answered with HTTP 429.'],
  ])('gives the reason of a refusal by %s, and can be used again', async (_name, answer, reason) => {
    const { app, link } = await setup();
    const page = browser((await app.inject(`/consent/${link}`)).body, () => answer);
    expect(await page.press('approve')).toBe(`Not approved. ${reason}`);
    expect(await page.press('reject')).toBe(`Not rejected. ${reason}`);
    expect(page.off()).toEqual([false, false]);
  });

  it.each<[string, Answer, string]>([
    ['the connection breaks', { status: 0 }, 'The gateway did not answer.'],
    ['a proxy gives up', { status: 504 }, 'The gateway answered with HTTP 504.'],
  ])('claims nothing about a decision whose answer got lost: %s', async (_name, lost, reason) => {
    const s = await setup();
    const page = await approvalPage(s, { get: await enrolledKey(s.store) }, lost);
    const unsure = `${reason} Your decision may have arrived all the same. The approvals page shows the status.`;
    expect(await page.press('approve')).toBe(unsure);
    expect((await s.store.get('op'))?.status).toBe('approved');
    expect(await page.press('reject')).toBe(unsure);
    expect(page.off()).toEqual([false, false]);
    expect(await page.press('approve')).toMatch(/^This link no longer works\. The request was decided /);
    expect(page.off()).toEqual([true, true]);
  });

  it('does not blame the key when somebody else was faster', async () => {
    const s = await setup();
    const sign = await enrolledKey(s.store);
    const page = await approvalPage(s, { get: async (options: Parameters<typeof sign>[0]) => { await s.store.reject(s.link, Date.now()); return await sign(options); } });
    expect(await page.press('approve')).toMatch(/^This link no longer works\. The request was decided /);
    expect(page.off()).toEqual([true, true]);
  });

  it('does not blame the key for a database that fails, and counts no attempt', async () => {
    const s = await setup();
    const sign = await enrolledKey(s.store);
    s.store.takeChallenge = async () => { throw new Error('no such table'); };
    const { id } = await s.consent.options(s.link);
    const { response, ...key } = await sign({ publicKey: { challenge: bytes('YQ') } });
    const text = (part: Uint8Array) => Buffer.from(part).toString('base64url');
    const assertion = { ...key, rawId: key.id, clientExtensionResults: {}, response: { clientDataJSON: text(response.clientDataJSON), authenticatorData: text(response.authenticatorData), signature: text(response.signature) } };
    await expect(s.consent.verify(s.link, id, assertion as never)).rejects.toThrow('no such table');
    expect((await s.store.get('op'))?.consent_attempts).toBe(0);
  });

  it('ends when the link stops working while the page is open', async () => {
    const s = await setup();
    const page = await approvalPage(s, {});
    await s.store.bind('op');
    expect(await page.press('approve')).toMatch(/^This link no longer works\./);
    expect(page.off()).toEqual([true, true]);
  });
});

describe('a link that does not work', () => {
  it('explains itself on a page, and leads back to the admin UI', async () => {
    const { app, link, store, consent } = await setup();
    const dead = async (url: string) => {
      const page = await app.inject(url);
      expect(page.statusCode).toBe(404);
      expect(page.body).toContain('<h1>This link does not work</h1>');
      expect(page.body).toContain('href="/admin/approvals"');
      expectOwnPolicy(page);
    };
    await dead('/consent/unknown');
    const newer = await store.bind('op');
    await dead(`/consent/${link}`);
    expect((await app.inject(`/consent/${newer}`)).statusCode).toBe(200);
    consent.config.enabled = false;
    await dead(`/consent/${newer}`);
    const post = await app.inject({ method: 'POST', url: `/consent/${newer}/options`, headers: { origin: ORIGIN } });
    expect([post.statusCode, post.json().error]).toEqual([403, { code: 'disabled', message: 'server.consent.enabled is false.' }]);
  });
});

describe('the page that enrolls a security key', () => {
  const ROOT = readFileSync(new URL('../../fixtures/attestation-only/root.pem', import.meta.url)).toString();
  const page = async (label: string, reply: Reply, credentials: Record<string, unknown> = {}) => {
    const { app } = await setup();
    const res = await app.inject('/api/v1/webauthn/enroll');
    expectOwnPolicy(res);
    const view = browser(res.body, reply, credentials);
    view.part('label').value = label;
    return view;
  };

  it('checks the label before it asks for the key', async () => {
    const view = await page('klucz główny', () => ({ status: 200, body: {} }));
    expect(await view.press('enroll')).toContain('Use letters, digits');
    expect(view.asked).toEqual([]);
  });

  it('shows the id of a new key, and takes the next one', async () => {
    let disabled: boolean | undefined;
    const view = await page('primary', path => (path.endsWith('/options')
      ? { status: 200, body: { id: 'c1', challenge: 'YQ', user: { id: 'YQ' }, excludeCredentials: [] } }
      : { status: 200, body: { data: { id: 'key-1', label: 'primary' } } }), {
      create: async () => {
        disabled = view.part('enroll').disabled;
        return { id: 'key-1', type: 'public-key', rawId: bytes('YQ'), getClientExtensionResults: () => ({}), response: { clientDataJSON: bytes('YQ'), attestationObject: bytes('YQ'), getTransports: () => ['usb'] } };
      },
    });
    expect(await view.press('enroll')).toBe('Key enrolled. Its id, which you need to revoke it: key-1');
    expect(disabled).toBe(true);
    expect(view.part('enroll').disabled).toBe(false);
  });

  it.each<[string, Answer, string]>([
    ['the gateway', { status: 403, body: { error: { code: 'some_code', message: 'A reason in words.' } } }, 'some_code. A reason in words.'],
    ['a proxy in front', { status: 502 }, 'The gateway answered with HTTP 502.'],
  ])('gives the reason of a refusal by %s, and can be used again', async (_name, answer, reason) => {
    const view = await page('primary', () => answer);
    expect(await view.press('enroll')).toBe(`Not enrolled: ${reason}`);
    expect(view.part('enroll').disabled).toBe(false);
  });

  it('is refused by both routes for the reason that applies', async () => {
    const reasons = {
      disabled: 'server.consent.enabled is false', origin_refused: 'server.consent.origin', bad_attestation: 'fits this key',
      hardware_trust_unconfigured: 'hardware_roots is empty', hardware_trust_unreadable: 'is not a certificate',
    };
    const { app, consent } = await setup();
    const post = async (step: string, headers: Record<string, string> = { origin: ORIGIN }) => {
      const res = await app.inject({ method: 'POST', url: `/api/v1/webauthn/register/${step}`, headers, payload: {} });
      const { error } = res.json();
      if (error) expect(error.message).toContain(reasons[error.code as keyof typeof reasons]);
      return error?.code ?? res.statusCode;
    };
    const both = async (headers?: Record<string, string>) => [await post('options', headers), await post('verify', headers)];
    const twice = (code: string) => [code, code];

    expect(await both()).toEqual(twice('hardware_trust_unreadable'));
    consent.config.hardware_roots = [];
    expect(await both()).toEqual(twice('hardware_trust_unconfigured'));
    consent.config.hardware_roots = [ROOT];
    expect(await both({ origin: 'https://other.example.com' })).toEqual(twice('origin_refused'));
    expect(await both()).toEqual([200, 'bad_attestation']);
    // A script sends no Origin.
    expect(await both({})).toEqual([200, 'bad_attestation']);
    consent.config.enabled = false;
    expect(await both()).toEqual(twice('disabled'));
  });

  it('gives the user two minutes, as the page that approves does', async () => {
    const { app, consent, link } = await setup();
    consent.config.hardware_roots = [ROOT];
    const enroll = await app.inject({ method: 'POST', url: '/api/v1/webauthn/register/options' });
    expect([enroll.json().timeout, (await consent.options(link)).timeout]).toEqual([120_000, 120_000]);
  });
});

describe('GET /api/v1/webauthn/credentials', () => {
  it('lists the keys in use, and which of them the present roots trust', async () => {
    const { app, store, consent } = await setup();
    const add = 'INSERT INTO webauthn_credentials(id,public_key,sign_count,label,created_at,revoked_at,trust_policy) VALUES(?,?,1,?,?,?,?)';
    await store.db.prepare(add).run('k1', Buffer.from('x'), 'primary', 5, null, TRUST_POLICY);
    await store.db.prepare(add).run('k2', Buffer.from('x'), 'other roots', 6, null, 'else');
    await store.db.prepare(add).run('k3', Buffer.from('x'), 'revoked', 7, 8, TRUST_POLICY);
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
