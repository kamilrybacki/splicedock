import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { builtFeeds } from '../../helpers/feeds.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { startFeedLoop } from '../../../src/dockwatch-feeds.js';
import type { FeedProvider } from '../../../src/contracts/outbound/dockwatch/provider.js';

function provider(source: string, fetchFeed: FeedProvider['fetchFeed']): FeedProvider {
  return { source, fetchFeed };
}

describe('startFeedLoop reconcile', () => {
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

  const start = (providers: readonly FeedProvider[], extra: Partial<Parameters<typeof startFeedLoop>[0]> = {}) =>
    startFeedLoop({ repo, built: builtFeeds(providers), intervalMs: 3_600_000, holder: 'h', onPublished: async () => undefined, ...extra });

  it('starts a loop for an added source immediately', async () => {
    let calls = 0;
    const p = provider('s', async () => { calls++; throw new Error('nope'); });
    const loop = start([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(0);
    loop.reconcile([p]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    loop();
  });

  it('stops a loop for a removed source', async () => {
    let calls = 0;
    const p = provider('s', async () => { calls++; throw new Error('nope'); });
    const loop = start([p]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    loop.reconcile([]);
    await vi.advanceTimersByTimeAsync(7_200_000);
    expect(calls).toBe(1);
    loop();
  });

  it('leaves an unchanged provider object untouched', async () => {
    let calls = 0;
    const p = provider('s', async () => { calls++; throw new Error('nope'); });
    const loop = start([p]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    loop.reconcile([p]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    loop();
  });

  it('replaces a provider object that changed for the same source', async () => {
    let a = 0;
    let b = 0;
    const p1 = provider('s', async () => { a++; throw new Error('nope'); });
    const p2 = provider('s', async () => { b++; throw new Error('nope'); });
    const loop = start([p1]);
    await vi.advanceTimersByTimeAsync(0);
    expect(a).toBe(1);
    loop.reconcile([p2]);
    await vi.advanceTimersByTimeAsync(0);
    expect(b).toBe(1);
    expect(a).toBe(1);
    loop();
  });

  it('a stopped run in flight does not reschedule after a replace', async () => {
    let aCalls = 0;
    let bCalls = 0;
    let releaseA: () => void = () => undefined;
    const p1 = provider('s', () => {
      aCalls++;
      return new Promise<never>((_, reject) => { releaseA = () => reject(new Error('late')); });
    });
    const p2 = provider('s', async () => { bCalls++; throw new Error('nope'); });
    const loop = start([p1]);
    await vi.advanceTimersByTimeAsync(0);
    expect(aCalls).toBe(1);
    loop.reconcile([p2]);
    await vi.advanceTimersByTimeAsync(0);
    expect(bCalls).toBe(1);
    releaseA();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(7_200_000);
    expect(aCalls).toBe(1);
    expect(bCalls).toBeGreaterThanOrEqual(2);
    loop();
  });

  it('reconcile after stop is a no-op', async () => {
    let calls = 0;
    const p1 = provider('s', async () => { calls++; throw new Error('nope'); });
    const p2 = provider('s2', async () => { calls++; throw new Error('nope'); });
    const loop = start([p1]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    loop();
    loop.reconcile([p2]);
    await vi.advanceTimersByTimeAsync(7_200_000);
    expect(calls).toBe(1);
  });

  it('honours intervalOf for the next run instead of intervalMs', async () => {
    let calls = 0;
    const p = provider('s', async () => { calls++; throw new Error('nope'); });
    const loop = start([p], { intervalOf: (s) => (s === 's' ? 1_000 : undefined) });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    loop();
  });
});
