import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFeedLoop } from '../../../src/dockwatch-feeds.js';
import { RateLimitedError } from '../../../src/contracts/outbound/dockwatch/provider.js';
import type { FeedProvider } from '../../../src/contracts/outbound/dockwatch/provider.js';

import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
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
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new RateLimitedError(5_000); } } as unknown as FeedProvider;
    const stop = startFeedLoop({ repo, built: { providers: [provider], secrets: [] }, intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    const first = calls;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toBeGreaterThan(first);
    stop();
    const after = calls;
    await vi.advanceTimersByTimeAsync(7_200_000);
    expect(calls).toBe(after);
  });

  it('skips runs while disabled, re-checks within 15s and resumes when re-enabled', async () => {
    let calls = 0;
    let enabled = false;
    const provider = { source: 's', fetchFeed: async () => { calls++; throw new Error('nope'); } } as unknown as FeedProvider;
    const stop = startFeedLoop({ repo, built: { providers: [provider], secrets: [] }, intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined, enabled: async () => enabled });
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
    const stop = startFeedLoop({ repo, built: { providers: [provider], secrets: [] }, intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined, enabled: async () => { throw new Error('db'); } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBeGreaterThan(0);
    stop();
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
