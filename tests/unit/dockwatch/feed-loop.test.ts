import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFeedLoop } from '../../../src/dockwatch-feeds.js';
import { RateLimitedError } from '../../../src/contracts/outbound/dockwatch/provider.js';
import type { FeedProvider } from '../../../src/contracts/outbound/dockwatch/provider.js';

import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { builtFeeds } from '../../helpers/feeds.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';

describe('startFeedLoop', () => {
  let raw: Database.Database;
  let repo: ReturnType<typeof createDockwatchStore>;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
    vi.useFakeTimers();
  });
  afterEach(() => { vi.useRealTimers(); raw.close(); });

  it('retries after retryAfterMs when rate limited, then stops without rescheduling', async () => {
    let calls = 0;
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new RateLimitedError(90_000); } } as unknown as FeedProvider;
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(89_000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);
    stop();
    const after = calls;
    await vi.advanceTimersByTimeAsync(7_200_000);
    expect(calls).toBe(after);
  });

  it.each([
    ['a second', 1_000, 60_000],
    ['forty days, more than a timer can wait', 40 * 24 * 3_600_000, 3_600_000],
  ])('waits between a minute and an hour when a source asks for %s', async (_label, asked, waited) => {
    let calls = 0;
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new RateLimitedError(asked); } } as unknown as FeedProvider;
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(waited - 1);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    stop();
  });

  it('does not fetch again and again when the interval is longer than a timer can wait', async () => {
    let calls = 0;
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new Error('nope'); } } as unknown as FeedProvider;
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 40 * 24 * 3_600_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(calls).toBe(1);
    stop();
  });

  it('skips runs while disabled, re-checks within 15s and resumes when re-enabled', async () => {
    let calls = 0;
    let enabled = false;
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new Error('nope'); } } as unknown as FeedProvider;
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined, enabled: async () => enabled });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(0);
    enabled = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(calls).toBeGreaterThan(0);
    stop();
  });

  it('a throwing enabled() is treated as enabled', async () => {
    let calls = 0;
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new Error('nope'); } } as unknown as FeedProvider;
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined, enabled: async () => { throw new Error('db'); } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBeGreaterThan(0);
    stop();
  });

  it('a hung fetch does not block the queued re-run forever: it ends at the deadline and the queued run starts', async () => {
    let calls = 0;
    const provider = { source: 's', fetchFeed: () => { calls++; return calls === 1 ? new Promise<never>(() => undefined) : Promise.reject(new Error('second')); } } as unknown as FeedProvider;
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined, fetchTimeoutMs: 5_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    stop.kick('s'); // key changed while the first fetch hangs: queues one re-run
    await vi.advanceTimersByTimeAsync(4_000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toBe(2);
    stop();
  });

  it('retries soon when another replica holds the lease, instead of waiting out the interval', async () => {
    let calls = 0;
    await repo.acquireLease('s', 'other-replica', 30_000, Date.now());
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new Error('nope'); } } as unknown as FeedProvider;
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(0);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(calls).toBeGreaterThan(0);
    stop();
  });
  it('kick() runs the feed now (idle timer reset) instead of waiting out the interval', async () => {
    let calls = 0;
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new Error('nope'); } } as unknown as FeedProvider;
    const loop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    loop.kick();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    loop.kick('other-source');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    loop();
    loop.kick();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
  });

  it('a kick during an in-flight fetch queues one re-run, so a key changed mid-fetch is not missed', async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const provider = { source: 's', fetchFeed: async () => { calls++; if (calls === 1) await new Promise<void>(r => { release = r; }); throw new Error('nope'); } } as unknown as FeedProvider;
    const loop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    loop.kick(); loop.kick(); loop.kick();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    loop();
  });

  it('a run that throws does not wedge later kicks', async () => {
    let calls = 0;
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new Error('boom'); } } as unknown as FeedProvider;
    const loop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined, enabled: async () => { if (calls === 0) throw new Error('db'); return true; } });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 3; i++) { loop.kick(); await vi.advanceTimersByTimeAsync(0); }
    expect(calls).toBeGreaterThanOrEqual(3);
    loop();
  });
});

describe('buildDockwatchStatusPort', () => {
  it('groups counts by kind, nulls an unpublished source, caches per revision and uses the guard freshness', async () => {
    const { buildDockwatchStatusPort } = await import('../../../src/dockwatch-feeds.js');
    const raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    const repo = createDockwatchStore(db);
    await repo.acquireLease('s', 'h', 10_000, 1000);
    await repo.publishSnapshot({ source: 's', holder: 'h', runId: 'r', now: 1000, assertions: [],
      indicators: [{ kind: 'host', value: 'a.example', severity: 'high' }, { kind: 'host', value: 'b.example', severity: 'high' }, { kind: 'package', value: 'npm:x', severity: 'critical' }] }, 10_000);
    const spy = vi.spyOn(repo, 'listIndicators');
    let t = 2000;
    const port = buildDockwatchStatusPort(repo, ['s', 'never'], 60_000, () => t);
    const [s, never] = await port.sources();
    expect(s).toMatchObject({ source: 's', revision: 1, publishedAt: 1000, fresh: true, indicatorCounts: { host: 2, package: 1 } });
    expect(never).toMatchObject({ source: 'never', revision: null, publishedAt: null, fresh: false, indicatorCounts: {} });
    const callsAfterFirst = spy.mock.calls.length;
    t = 1000 + 3_600_000;
    const [s2] = await port.sources();
    expect(s2?.fresh).toBe(false);
    expect(spy.mock.calls.length).toBe(callsAfterFirst);
    raw.close();
  });

});
