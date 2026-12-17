import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { sqliteDb } from '../helpers/sqlite.js';
import { builtFeeds } from '../helpers/feeds.js';
import type { FeedProvider } from '../../src/contracts/outbound/dockwatch/provider.js';
import { migrateSqlite } from '../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../src/services/database/adapters/dockwatch-store.js';
import type { DockwatchRepository } from '../../src/contracts/outbound/dockwatch.js';
import { createThreatCafeProvider } from '../../src/services/dockwatch/adapters/threatcafe/provider.js';
import { createCertPlProvider } from '../../src/services/dockwatch/adapters/certpl/provider.js';
import { runFeed } from '../../src/services/dockwatch/scheduler.js';
import { indicatorMatchFacts } from '../../src/services/mcp-guard/indicator-match.js';
import { indicatorSnapshotFacts } from '../../src/services/mcp-guard/snapshot-facts.js';
import { startFeedLoop } from '../../src/dockwatch-feeds.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const KEY_ID = 'test-key';
const vuln = (id: string, verdict: string, name: string, versions?: string[], withdrawn?: string) => ({
  id, ...(withdrawn ? { withdrawn } : {}), database_specific: { verdict },
  affected: [{ package: { ecosystem: 'npm', name }, ...(versions ? { versions } : {}) }],
});

describe('extended OSINT feed behaviour', () => {
  let raw: Database.Database;
  let dw: DockwatchRepository;
  let server: http.Server;
  let tcBody: Buffer;
  let tcSig: string;
  let certBody: unknown[];
  let n = 0;
  const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const setTc = (doc: unknown, opts: { keyId?: string; tamper?: boolean } = {}) => {
    tcBody = Buffer.from(JSON.stringify(doc));
    const sig = sign(null, tcBody, privateKey).toString('base64');
    tcSig = JSON.stringify({ algorithm: 'Ed25519', key_id: opts.keyId ?? KEY_ID, sha256: createHash('sha256').update(tcBody).digest('hex'), signature_b64: sig });
    if (opts.tamper) tcBody = Buffer.from(JSON.stringify(doc) + ' ');
  };
  const future = () => new Date(Date.now() + 86_400_000).toISOString();
  const tc = () => createThreatCafeProvider({ baseUrl: base(), fetchFn: (u, i) => fetch(u, i), publicKeyPem: PEM, keyId: KEY_ID });
  const run = (provider: ReturnType<typeof tc>, id: string) =>
    runFeed({ repo: dw, provider, holder: 'x', now: () => 1000 + n++, leaseTtlMs: 10_000, runId: id });

  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    dw = createDockwatchStore(db);
    certBody = [];
    setTc({ expires: future(), vulnerabilities: [] });
    server = http.createServer((req, res) => {
      if (req.url === '/feed.json') res.end(tcBody);
      else if (req.url === '/feed.json.sig') res.end(tcSig);
      else if (req.url?.startsWith('/domains/v2/domains.json')) res.end(JSON.stringify(certBody));
      else { res.statusCode = 404; res.end(); }
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  });
  afterEach(async () => { raw.close(); await new Promise(r => server.close(r)); });

  it('signed threat.cafe feed: known_bad versions block that version only; vulnerable never blocks', async () => {
    setTc({ expires: future(), vulnerabilities: [
      vuln('A', 'known_bad', 'axios', ['1.14.1']),
      vuln('B', 'known_bad', 'evil-pkg'),
      vuln('C', 'vulnerable', 'lodash'),
    ] });
    expect((await run(tc(), 'r1')).status).toBe('published');
    const m = (name: string, version?: string) =>
      indicatorMatchFacts(dw, ['threatcafe'], { hosts: [], packages: [{ ecosystem: 'npm', name, version }] });
    expect((await m('axios', '1.14.1')).matches).toHaveLength(1);
    expect((await m('axios', '1.14.0')).matches).toHaveLength(0);
    expect((await m('evil-pkg', '9.9.9')).matches).toHaveLength(1);
    expect((await m('lodash', '4.0.0')).matches).toHaveLength(0);
  });

  it('rejects tampered bodies, foreign key ids and expired feeds, keeping the old snapshot', async () => {
    setTc({ expires: future(), vulnerabilities: [vuln('A', 'known_bad', 'evil-pkg')] });
    expect((await run(tc(), 'ok')).status).toBe('published');
    const bad: Array<[string, () => void]> = [
      ['tamper', () => setTc({ expires: future(), vulnerabilities: [] }, { tamper: true })],
      ['key id', () => setTc({ expires: future(), vulnerabilities: [] }, { keyId: 'other' })],
      ['expired', () => setTc({ expires: new Date(Date.now() - 1000).toISOString(), vulnerabilities: [] })],
    ];
    for (const [name, apply] of bad) {
      apply();
      const out = await run(tc(), `bad-${name}`);
      expect(['failed', 'aborted'], name).toContain(out.status);
      const found = await indicatorMatchFacts(dw, ['threatcafe'], { hosts: [], packages: [{ ecosystem: 'npm', name: 'evil-pkg' }] });
      expect(found.matches, name).toHaveLength(1);
    }
  });

  it('a withdrawn advisory stops blocking after the next publish', async () => {
    setTc({ expires: future(), vulnerabilities: [vuln('A', 'known_bad', 'evil-pkg')] });
    await run(tc(), 'r1');
    setTc({ expires: future(), vulnerabilities: [vuln('A', 'known_bad', 'evil-pkg', undefined, '2026-12-01T00:00:00Z'), vuln('Z', 'known_bad', 'other-pkg')] });
    expect((await run(tc(), 'r2')).status).toBe('published');
    const f = await indicatorMatchFacts(dw, ['threatcafe'], { hosts: [], packages: [{ ecosystem: 'npm', name: 'evil-pkg' }, { ecosystem: 'npm', name: 'other-pkg' }] });
    expect(f.matches.map(x => x.value)).toEqual(['npm:other-pkg']);
  });

  it('CERT.pl delisting (DeleteDate) unblocks a host on the next publish', async () => {
    const certp = () => createCertPlProvider({ baseUrl: base(), fetchFn: (u, i) => fetch(u, i) });
    const e = (d: string, del: string | null) => ({ RegisterPositionId: 1, DomainAddress: d, InsertDate: '2026-01-01', DeleteDate: del });
    const filler = Array.from({ length: 30 }, (_, i) => e(`f${i}.example`, null));
    certBody = [e('bad.example', null), e('keep.example', null), ...filler];
    await runFeed({ repo: dw, provider: certp(), holder: 'x', now: () => 1000 + n++, leaseTtlMs: 10_000, runId: 'c1' });
    const hit = (h: string) => indicatorMatchFacts(dw, ['certpl:domains'], { hosts: [h], packages: [] });
    expect((await hit('sub.bad.example')).matches).toHaveLength(1);
    certBody = [e('bad.example', '2026-12-01'), e('keep.example', null), ...filler];
    await runFeed({ repo: dw, provider: certp(), holder: 'x', now: () => 1000 + n++, leaseTtlMs: 10_000, runId: 'c2' });
    expect((await hit('sub.bad.example')).matches).toHaveLength(0);
    expect((await hit('keep.example')).matches).toHaveLength(1);
  });

  it('CERT.pl mass delisting trips the vanish guard and keeps the previous snapshot', async () => {
    const certp = () => createCertPlProvider({ baseUrl: base(), fetchFn: (u, i) => fetch(u, i) });
    const e = (d: string, del: string | null) => ({ RegisterPositionId: 1, DomainAddress: d, InsertDate: '2026-01-01', DeleteDate: del });
    const all = Array.from({ length: 20 }, (_, i) => `h${i}.example`);
    certBody = all.map(d => e(d, null));
    await runFeed({ repo: dw, provider: certp(), holder: 'x', now: () => 1000 + n++, leaseTtlMs: 10_000, runId: 'm1' });
    certBody = all.map(d => e(d, '2026-12-01'));
    const out = await runFeed({ repo: dw, provider: certp(), holder: 'x', now: () => 1000 + n++, leaseTtlMs: 10_000, runId: 'm2' });
    expect(out.status).not.toBe('published');
    const f = await indicatorMatchFacts(dw, ['certpl:domains'], { hosts: ['h0.example'], packages: [] });
    expect(f.matches).toHaveLength(1);
  });

  it('snapshot freshness: a stale source is not current, so the gate holds', async () => {
    await run(tc(), 'r1');
    const fresh = await indicatorSnapshotFacts(dw, ['threatcafe'], 60_000, 1000 + n);
    expect(fresh.current).toBe(true);
    const stale = await indicatorSnapshotFacts(dw, ['threatcafe'], 60_000, 1000 + n + 3_600_000);
    expect(stale.current).toBe(false);
    const missing = await indicatorSnapshotFacts(dw, ['threatcafe', 'certpl:domains'], 60_000, 1000 + n);
    expect(missing.current).toBe(false);
  });

  it('feed loop calls onPublished after a publish and not after a failure', async () => {
    vi.useFakeTimers();
    try {
      const onPublished = vi.fn(async () => undefined);
      const good: FeedProvider = { source: 'good', fetchFeed: async () => ({ indicators: [{ kind: 'host', value: 'a.example', severity: 'critical' }], assertions: [], retractedAdvisories: [], nextCursor: null, full: true, urlTemplate: 'u' }) };
      const stop = startFeedLoop({ repo: dw, built: builtFeeds([good]), intervalMs: 3_600_000, holder: 'h', onPublished });
      await vi.advanceTimersByTimeAsync(0);
      expect(onPublished).toHaveBeenCalledTimes(1);
      stop();
      const onBad = vi.fn(async () => undefined);
      const boom: FeedProvider = { source: 'boom', fetchFeed: async () => { throw new Error('nope'); } };
      const stop2 = startFeedLoop({ repo: dw, built: builtFeeds([boom]), intervalMs: 3_600_000, holder: 'h', onPublished: onBad });
      await vi.advanceTimersByTimeAsync(0);
      expect(onBad).not.toHaveBeenCalled();
      stop2();
    } finally { vi.useRealTimers(); }
  });
});
