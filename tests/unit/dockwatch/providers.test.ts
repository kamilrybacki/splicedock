import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RateLimitedError } from '../../../src/contracts/outbound/dockwatch/provider.js';
import { createCertPlProvider, normalizeDomain } from '../../../src/services/dockwatch/adapters/certpl/provider.js';
import { createThreatCafeProvider } from '../../../src/services/dockwatch/adapters/threatcafe/provider.js';

const routes = (m: Record<string, () => Response>) => async (url: string) => {
  const r = m[new URL(url).pathname];
  return r ? r() : new Response('nope', { status: 404 });
};

describe('certpl provider', () => {
  const body = JSON.stringify([
    { DomainAddress: 'Evil.Example.', DeleteDate: null },
    { DomainAddress: 'gone.example', DeleteDate: '2025-01-01' },
    { DomainAddress: 'bücher.example', DeleteDate: null },
    { DomainAddress: 'evil.example', DeleteDate: null },
    { DomainAddress: 'bad host', DeleteDate: null },
    { DomainAddress: 'tld', DeleteDate: null },
  ]);
  const mk = (res: () => Response) => createCertPlProvider({ baseUrl: 'http://x', fetchFn: routes({ '/domains/v2/domains.json': res }) });
  it('keeps live entries only, normalised, deduped, as a full feed', async () => {
    const r = await mk(() => new Response(body)).fetchFeed({ cursor: null });
    expect(r.full).toBe(true);
    expect(r.indicators.map(i => i.value)).toEqual(['evil.example', 'xn--bcher-kva.example']);
    expect(r.indicators.every(i => i.kind === 'host')).toBe(true);
  });
  it('maps 429 to RateLimitedError and rejects non-arrays', async () => {
    await expect(mk(() => new Response('', { status: 429, headers: { 'retry-after': '5' } })).fetchFeed({ cursor: null })).rejects.toBeInstanceOf(RateLimitedError);
    await expect(mk(() => new Response('{}')).fetchFeed({ cursor: null })).rejects.toThrow(/array/);
  });
  it('rejects oversized responses', async () => {
    const p = createCertPlProvider({ baseUrl: 'http://x', maxBytes: 10, fetchFn: routes({ '/domains/v2/domains.json': () => new Response(body) }) });
    await expect(p.fetchFeed({ cursor: null })).rejects.toThrow(/exceeds/);
  });
  it('normalizeDomain refuses URLs and ports', () => {
    expect(normalizeDomain('http://a.b')).toBeNull();
    expect(normalizeDomain('a.b:80')).toBeNull();
    expect(normalizeDomain(5)).toBeNull();
  });
});

describe('threat.cafe provider', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const other = generateKeyPairSync('ed25519');
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const vuln = (id: string, verdict: string, eco: string, name: string, versions: string[]) =>
    ({ id, database_specific: { verdict }, affected: [{ package: { ecosystem: eco, name }, versions }] });
  const feedObj = (over: Record<string, unknown> = {}) => ({
    expires: future,
    vulnerabilities: [
      vuln('TC-1', 'known_bad', 'npm', 'axios', ['1.14.1']),
      vuln('TC-2', 'known_bad', 'mcp', 'evil-mcp', []),
      vuln('TC-3', 'vulnerable', 'npm', 'lodash', ['4.0.0']),
      vuln('TC-4', 'no_known_bad', 'npm', 'react', ['18.0.0']),
      { ...vuln('TC-5', 'known_bad', 'npm', 'old', ['1.0.0']), withdrawn: '2026-01-01' },
    ],
    ...over,
  });
  const serve = (feedBytes: Buffer, over: { key?: typeof privateKey; keyId?: string; sha?: string; alg?: string } = {}) => {
    const sig = sign(null, feedBytes, over.key ?? privateKey).toString('base64');
    const sigDoc = { algorithm: over.alg ?? 'Ed25519', key_id: over.keyId ?? 'k1', sha256: over.sha ?? createHash('sha256').update(feedBytes).digest('hex'), signature_b64: sig };
    return routes({ '/feed.json': () => new Response(feedBytes.toString('utf8')), '/feed.json.sig': () => new Response(JSON.stringify(sigDoc)) });
  };
  const mk = (fetchFn: ReturnType<typeof routes>) => createThreatCafeProvider({ baseUrl: 'http://x', fetchFn, publicKeyPem: pem, keyId: 'k1' });
  const bytes = (o = feedObj()) => Buffer.from(JSON.stringify(o));

  it('emits known_bad only, per-version when versions exist, name-only otherwise', async () => {
    const r = await mk(serve(bytes())).fetchFeed({ cursor: null });
    expect(r.indicators.map(i => i.value).sort()).toEqual(['mcp:evil-mcp', 'npm:axios@1.14.1']);
    expect(r.indicators.some(i => i.value === 'npm:axios')).toBe(false);
    expect(r.retractedAdvisories).toEqual(['TC-5']);
    expect(r.full).toBe(true);
  });
  it('rejects a signature from a different key', async () => {
    await expect(mk(serve(bytes(), { key: other.privateKey })).fetchFeed({ cursor: null })).rejects.toThrow(/verification failed/);
  });
  it('rejects tampered bytes (signature over different content)', async () => {
    const good = bytes();
    const sig = sign(null, good, privateKey).toString('base64');
    const tampered = bytes(feedObj({ vulnerabilities: [] }));
    const f = routes({ '/feed.json': () => new Response(tampered), '/feed.json.sig': () => new Response(JSON.stringify({ algorithm: 'Ed25519', key_id: 'k1', signature_b64: sig })) });
    await expect(mk(f).fetchFeed({ cursor: null })).rejects.toThrow(/verification failed/);
  });
  it('rejects wrong key id, algorithm and digest', async () => {
    await expect(mk(serve(bytes(), { keyId: 'k2' })).fetchFeed({ cursor: null })).rejects.toThrow(/key id/);
    await expect(mk(serve(bytes(), { alg: 'RSA' })).fetchFeed({ cursor: null })).rejects.toThrow(/algorithm/);
    await expect(mk(serve(bytes(), { sha: 'deadbeef' })).fetchFeed({ cursor: null })).rejects.toThrow(/digest/);
  });
  it('rejects an expired feed or one without expiry', async () => {
    await expect(mk(serve(bytes(feedObj({ expires: '2020-01-01T00:00:00Z' })))).fetchFeed({ cursor: null })).rejects.toThrow(/expired/);
    await expect(mk(serve(bytes(feedObj({ expires: undefined })))).fetchFeed({ cursor: null })).rejects.toThrow(/expired/);
  });
});

import { FeedNotConfiguredError } from '../../../src/contracts/outbound/dockwatch/provider.js';
import { createUrlhausProvider } from '../../../src/services/dockwatch/adapters/urlhaus/provider.js';

describe('urlhaus provider', () => {
  it('sends the Auth-Key as a header and keeps online hosts only', async () => {
    let seen: Record<string, string> | undefined;
    let seenUrl = '';
    const p = createUrlhausProvider({
      baseUrl: 'https://x', getAuthKey: async () => 'test-key',
      fetchFn: async (u, init) => {
        seen = init?.headers; seenUrl = u;
        return new Response(JSON.stringify({ query_status: 'ok', urls: [
          { host: '1.2.3.4', url_status: 'online' }, { host: 'Bad.Example', url_status: 'online' },
          { host: 'old.example', url_status: 'offline' }, { host: '1.2.3.4', url_status: 'online' },
        ] }));
      },
    });
    const r = await p.fetchFeed({ cursor: null });
    expect(r.indicators.map(i => i.value)).toEqual(['1.2.3.4', 'bad.example']);
    expect(seen).toEqual({ 'Auth-Key': 'test-key' });
    expect(seenUrl).not.toContain('test-key');
    expect(r.urlTemplate).not.toContain('test-key');
  });
  it('without a key it throws FeedNotConfiguredError and sends no request', async () => {
    let calls = 0;
    const fetchFn = async () => { calls++; return new Response(''); };
    for (const k of [undefined, '', '   ']) {
      const p = createUrlhausProvider({ baseUrl: 'https://x', getAuthKey: async () => k, fetchFn });
      await expect(p.fetchFeed({ cursor: null })).rejects.toBeInstanceOf(FeedNotConfiguredError);
    }
    expect(calls).toBe(0);
  });
  it('resolves the key on every fetch (live replacement)', async () => {
    const used: string[] = [];
    let key = 'first-key';
    const p = createUrlhausProvider({ baseUrl: 'https://x', getAuthKey: async () => key, fetchFn: async (_u, init) => { used.push(init?.headers?.['Auth-Key'] ?? ''); return new Response(JSON.stringify({ query_status: 'ok', urls: [] })); } });
    await p.fetchFeed({ cursor: null });
    key = 'second-key';
    await p.fetchFeed({ cursor: null });
    expect(used).toEqual(['first-key', 'second-key']);
  });
  it('requires a healthy response', async () => {
    const p = createUrlhausProvider({ baseUrl: 'https://x', getAuthKey: async () => 'k-12345', fetchFn: async () => new Response(JSON.stringify({ query_status: 'no_results' })) });
    await expect(p.fetchFeed({ cursor: null })).rejects.toThrow(/query_status/);
  });
  it.each(['abc', 'abcd efgh', 'klucz-żółw-1', 'a'.repeat(257)])('an invalid effective key is not-configured: no request is built and the value never surfaces (%#)', async (bad) => {
    let calls = 0;
    const p = createUrlhausProvider({ baseUrl: 'https://x', getAuthKey: async () => bad, fetchFn: async () => { calls++; return new Response(''); } });
    const err = await p.fetchFeed({ cursor: null }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FeedNotConfiguredError);
    expect(String((err as Error).message)).not.toContain(bad);
    expect(calls).toBe(0);
  });
  it('refuses to send the Auth-Key over plain http (fixed message, no request, key not echoed)', async () => {
    let calls = 0;
    const p = createUrlhausProvider({ baseUrl: 'http://x', getAuthKey: async () => 'secret-key-1', fetchFn: async () => { calls++; return new Response(''); } });
    const err = await p.fetchFeed({ cursor: null }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/https/);
    expect((err as Error).message).not.toContain('secret-key-1');
    expect(calls).toBe(0);
  });
  it('never follows redirects with the Auth-Key attached', async () => {
    let init: { redirect?: string } | undefined;
    const p = createUrlhausProvider({ baseUrl: 'https://x', getAuthKey: async () => 'k-12345', fetchFn: async (_u, i) => { init = i; return new Response(JSON.stringify({ query_status: 'ok', urls: [] })); } });
    await p.fetchFeed({ cursor: null });
    expect(init?.redirect).toBe('error');
  });
  it('masks the key it used in transport errors, and uses fixed messages for upstream responses', async () => {
    const key = 'live-key-zzz9';
    const mkp = (fetchFn: () => Promise<Response>) => createUrlhausProvider({ baseUrl: 'https://x', getAuthKey: async () => key, fetchFn });
    const e1 = await mkp(async () => { throw new Error(`socket hang up (Auth-Key: ${key})`); }).fetchFeed({ cursor: null }).catch((e: Error) => e);
    expect((e1 as Error).message).not.toContain(key);
    const e2 = await mkp(async () => new Response(JSON.stringify({ query_status: `bad ${key}` }))).fetchFeed({ cursor: null }).catch((e: Error) => e);
    expect((e2 as Error).message).not.toContain(key);
    expect((e2 as Error).message).toMatch(/query_status/);
    const e3 = await mkp(async () => new Response(`<html>${key} not json`)).fetchFeed({ cursor: null }).catch((e: Error) => e);
    expect((e3 as Error).message).not.toContain(key);
    expect((e3 as Error).message).not.toContain('<html>');
    await expect(mkp(async () => new Response('', { status: 429 })).fetchFeed({ cursor: null })).rejects.toBeInstanceOf(RateLimitedError);
  });
});
