import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { buildFeedProviders, startFeedLoop } from '../../../src/dockwatch-feeds.js';
import { runFeed } from '../../../src/services/dockwatch/index.js';
import { FeedNotConfiguredError, type FeedProvider } from '../../../src/contracts/outbound/dockwatch/provider.js';

const cfg = [{ type: 'urlhaus' as const, base_url: 'https://urlhaus-api.abuse.ch', auth_key_env: 'K' }];
const okBody = () => new Response(JSON.stringify({ query_status: 'ok', urls: [{ host: 'bad.example', url_status: 'online' }] }));

describe('urlhaus live key', () => {
  let raw: Database.Database;
  let repo: ReturnType<typeof createDockwatchStore>;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
  });
  afterEach(() => { vi.useRealTimers(); raw.close(); });

  const base = { holder: 'h', leaseTtlMs: 10_000, now: () => 1000 };

  it('runFeed: a not-configured provider is skipped, sends nothing, releases its lease', async () => {
    const provider: FeedProvider = { source: 's', fetchFeed: async () => { throw new FeedNotConfiguredError('no-auth-key'); } };
    const out = await runFeed({ repo, provider, runId: 'r1', ...base });
    expect(out).toEqual({ status: 'skipped', reason: 'no-auth-key' });
    expect(await repo.acquireLease('s', 'other', 10_000, 1000)).toBe(true);
  });

  it('runFeed: secrets may be a live function and redaction masks a key resolved at run time', async () => {
    const provider: FeedProvider = { source: 's', fetchFeed: async () => { throw new Error('boom key=live-secret-77 enc=live%20secret'); } };
    let secrets = ['old-secret-1'];
    const out = await runFeed({ repo, provider, runId: 'r2', ...base, secrets: () => secrets });
    expect(out).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(out)).toContain('live-secret-77');
    secrets = ['live-secret-77', 'live secret'];
    const out2 = await runFeed({ repo, provider, runId: 'r3', ...base, secrets: () => secrets });
    expect(JSON.stringify(out2)).not.toContain('live-secret-77');
    expect(JSON.stringify(out2)).not.toContain('live%20secret');
  });

  it('buildFeedProviders always builds urlhaus; the live secrets list holds every key it resolved', async () => {
    let key: string | undefined;
    const b = buildFeedProviders(cfg, { urlhaus: async () => key }, async () => okBody());
    expect(b.providers.map((p) => p.source)).toEqual(['urlhaus:hosts']);
    expect(await b.configured('urlhaus:hosts')).toBe(false);
    expect(await b.configured('certpl:domains')).toBe(true);
    expect(typeof b.secrets === 'function' ? b.secrets() : b.secrets).toEqual([]);
    await expect(b.providers[0]!.fetchFeed({ cursor: null })).rejects.toBeInstanceOf(FeedNotConfiguredError);
    key = 'key-one-1111';
    expect(await b.configured('urlhaus:hosts')).toBe(true);
    await b.providers[0]!.fetchFeed({ cursor: null });
    key = 'key-two-2222';
    await b.providers[0]!.fetchFeed({ cursor: null });
    const s = typeof b.secrets === 'function' ? b.secrets() : b.secrets;
    expect(s).toEqual(expect.arrayContaining(['key-one-1111', 'key-two-2222']));
  });

  it('a key replaced between two ticks is used by the second fetch; missing-then-set recovers quickly', async () => {
    vi.useFakeTimers();
    const used: string[] = [];
    let key: string | undefined;
    const b = buildFeedProviders(cfg, { urlhaus: async () => key }, async (_u, init) => { used.push(init?.headers?.['Auth-Key'] ?? ''); return okBody(); });
    const stop = startFeedLoop({ repo, built: b, intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect(used).toEqual([]); // no key: no request
    key = 'first-key-1';
    await vi.advanceTimersByTimeAsync(60_000); // short recheck, not the full hour
    expect(used).toEqual(['first-key-1']);
    key = 'second-key-2';
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(used).toEqual(['first-key-1', 'second-key-2']);
    stop();
  });
});
