import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { builtFeeds } from '../../helpers/feeds.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import type { DockwatchRepository, SnapshotRow } from '../../../src/contracts/outbound/dockwatch.js';
import { indicatorEvidenceToken, indicatorSnapshotFacts } from '../../../src/services/mcp-guard/snapshot-facts.js';
import { gateIndicatorHooks } from '../../../src/dockwatch-gate.js';
import { startFeedLoop } from '../../../src/dockwatch-feeds.js';
import { runFeed } from '../../../src/services/dockwatch/index.js';
import { FeedNotConfiguredError, RateLimitedError } from '../../../src/contracts/outbound/dockwatch/provider.js';
import type { FeedProvider, FeedResult } from '../../../src/contracts/outbound/dockwatch/provider.js';

const snap = (source: string, publishedAt: number, revision = 1): SnapshotRow => ({ source, revision, runId: 'r', publishedAt });
const fakeRepo = (rows: Record<string, SnapshotRow | null>): Pick<DockwatchRepository, 'currentSnapshot'> => ({
  currentSnapshot: async (s) => rows[s] ?? null,
});

describe('indicatorSnapshotFacts: age boundary', () => {
  const NOW = 1_000_000;
  const MAX = 60_000;

  it('is current when the snapshot age equals maxAgeMs exactly', async () => {
    const repo = fakeRepo({ a: snap('a', NOW - MAX) });
    expect(await indicatorSnapshotFacts(repo, ['a'], MAX, NOW)).toEqual({ current: true });
  });

  it('is not current when the snapshot is 1ms older than maxAgeMs', async () => {
    const repo = fakeRepo({ a: snap('a', NOW - MAX - 1) });
    expect(await indicatorSnapshotFacts(repo, ['a'], MAX, NOW)).toEqual({ current: false });
  });

  it('is current for a snapshot published at "now" and with maxAgeMs of 0', async () => {
    const repo = fakeRepo({ a: snap('a', NOW) });
    expect(await indicatorSnapshotFacts(repo, ['a'], 0, NOW)).toEqual({ current: true });
    expect(await indicatorSnapshotFacts(repo, ['a'], 0, NOW + 1)).toEqual({ current: false });
  });

  it('keeps a snapshot published in the future current (clock skew does not deny)', async () => {
    const repo = fakeRepo({ a: snap('a', NOW + 5_000) });
    expect(await indicatorSnapshotFacts(repo, ['a'], MAX, NOW)).toEqual({ current: true });
  });
});

describe('indicatorSnapshotFacts: several sources', () => {
  const NOW = 1_000_000;
  const MAX = 60_000;

  it('is not current when only one of three sources is stale', async () => {
    const repo = fakeRepo({ a: snap('a', NOW - 10), b: snap('b', NOW - MAX - 1), c: snap('c', NOW - 20) });
    expect(await indicatorSnapshotFacts(repo, ['a', 'b', 'c'], MAX, NOW)).toEqual({ current: false });
  });

  it('is not current when one source never published, whatever its position', async () => {
    const repo = fakeRepo({ a: snap('a', NOW), c: snap('c', NOW) });
    expect(await indicatorSnapshotFacts(repo, ['never', 'a', 'c'], MAX, NOW)).toEqual({ current: false });
    expect(await indicatorSnapshotFacts(repo, ['a', 'never', 'c'], MAX, NOW)).toEqual({ current: false });
    expect(await indicatorSnapshotFacts(repo, ['a', 'c', 'never'], MAX, NOW)).toEqual({ current: false });
  });

  it('is current when every source is fresh, each at a different age', async () => {
    const repo = fakeRepo({ a: snap('a', NOW), b: snap('b', NOW - MAX), c: snap('c', NOW - 1) });
    expect(await indicatorSnapshotFacts(repo, ['a', 'b', 'c'], MAX, NOW)).toEqual({ current: true });
  });

  it('is not current when a later source throws after earlier ones were fine', async () => {
    const repo = {
      currentSnapshot: async (s: string) => {
        if (s === 'b') throw new Error('db down');
        return snap(s, NOW);
      },
    };
    expect(await indicatorSnapshotFacts(repo, ['a', 'b'], MAX, NOW)).toEqual({ current: false });
  });

  it('does not reject when the repo throws a non-Error value', async () => {
    const repo = { currentSnapshot: async () => { throw 'boom'; } };
    await expect(indicatorSnapshotFacts(repo, ['a'], MAX, NOW)).resolves.toEqual({ current: false });
  });

  it('does not reject when currentSnapshot throws synchronously', async () => {
    const repo = { currentSnapshot: () => { throw new Error('sync'); } } as unknown as Pick<DockwatchRepository, 'currentSnapshot'>;
    await expect(indicatorSnapshotFacts(repo, ['a'], MAX, NOW)).resolves.toEqual({ current: false });
  });

  it('treats a duplicated source name like a single source', async () => {
    const repo = fakeRepo({ a: snap('a', NOW) });
    expect(await indicatorSnapshotFacts(repo, ['a', 'a'], MAX, NOW)).toEqual({ current: true });
  });
});

describe('indicatorEvidenceToken: partial failure', () => {
  it('is null when only the second source throws', async () => {
    const repo = {
      currentSnapshot: async (s: string) => {
        if (s === 'b') throw new Error('x');
        return snap(s, 1, 4);
      },
    };
    expect(await indicatorEvidenceToken(repo, ['a', 'b'])).toBeNull();
  });

  it('changes when a single source publishes a newer revision', async () => {
    const before = await indicatorEvidenceToken(fakeRepo({ a: snap('a', 1, 1), b: snap('b', 1, 1) }), ['a', 'b']);
    const after = await indicatorEvidenceToken(fakeRepo({ a: snap('a', 1, 1), b: snap('b', 1, 2) }), ['a', 'b']);
    expect(before).toBe('a@1,b@1');
    expect(after).toBe('a@1,b@2');
  });

  it('does not depend on the caller-supplied source order or mutate it', async () => {
    const sources = ['z', 'a', 'm'];
    const repo = fakeRepo({ z: snap('z', 1, 3), a: snap('a', 1, 1), m: snap('m', 1, 2) });
    expect(await indicatorEvidenceToken(repo, sources)).toBe('a@1,m@2,z@3');
    expect(sources).toEqual(['z', 'a', 'm']);
  });
});

describe('gateIndicatorHooks with a failing store (fail closed)', () => {
  const NOW = 2_000_000;
  const throwing = {
    currentSnapshot: async () => { throw new Error('db down'); },
    findIndicators: async () => { throw new Error('db down'); },
  };
  const subject = { subject: { hosts: ['evil.example'], packages: [{ ecosystem: 'npm', name: 'x' }] } };
  const mk = (repo: Pick<DockwatchRepository, 'currentSnapshot' | 'findIndicators'>) =>
    gateIndicatorHooks({ repo, sources: ['s'], maxAgeMs: 60_000, enabled: async () => true, now: () => NOW });

  it('extraFacts reports incomplete matches and a non-current snapshot instead of throwing', async () => {
    const f = await mk(throwing).extraFacts(subject);
    expect(f['indicatorMatches']).toEqual({ complete: false, matches: [] });
    expect(f['indicatorSnapshot']).toEqual({ current: false });
  });

  it('evidence is null and evidenceFresh is false', async () => {
    const g = mk(throwing);
    expect(await g.evidence()).toBeNull();
    expect(await g.evidenceFresh()).toBe(false);
  });

  it('a throw only from findIndicators still yields incomplete matches', async () => {
    const repo = {
      currentSnapshot: async () => snap('s', NOW, 1),
      findIndicators: async () => { throw new Error('index corrupt'); },
    };
    const f = await mk(repo).extraFacts(subject);
    expect(f['indicatorMatches']).toEqual({ complete: false, matches: [] });
    expect(f['indicatorSnapshot']).toEqual({ current: true });
  });

  it('a source that never published is incomplete and not current', async () => {
    const repo = { currentSnapshot: async () => null, findIndicators: async () => [] };
    const g = mk(repo);
    const f = await g.extraFacts(subject);
    expect(f['indicatorMatches']).toEqual({ complete: false, matches: [] });
    expect(f['indicatorSnapshot']).toEqual({ current: false });
    expect(await g.evidence()).toBeNull();
    expect(await g.evidenceFresh()).toBe(false);
  });

  it('empty source list is never current, never complete', async () => {
    const g = gateIndicatorHooks({ repo: throwing, sources: [], maxAgeMs: 1, enabled: async () => true, now: () => NOW });
    const f = await g.extraFacts(subject);
    expect(f['indicatorMatches']).toEqual({ complete: false, matches: [] });
    expect(f['indicatorSnapshot']).toEqual({ current: false });
    expect(await g.evidence()).toBeNull();
  });
});

describe('gateIndicatorHooks: snapshot age at the boundary with a real store', () => {
  let raw: Database.Database;
  let repo: ReturnType<typeof createDockwatchStore>;
  const T0 = 5_000_000;
  const MAX = 30_000;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
    await repo.acquireLease('s', 'h', 10_000, T0);
    await repo.publishSnapshot({ source: 's', holder: 'h', runId: 'r', now: T0, assertions: [], indicators: [] }, 10_000);
  });
  afterEach(() => raw.close());

  const at = (now: number) => gateIndicatorHooks({ repo, sources: ['s'], maxAgeMs: MAX, enabled: async () => true, now: () => now });

  it('is fresh at exactly maxAgeMs and stale 1ms later', async () => {
    expect(await at(T0 + MAX).evidenceFresh()).toBe(true);
    expect(await at(T0 + MAX + 1).evidenceFresh()).toBe(false);
  });

  it('a second source that never published makes the whole gate stale', async () => {
    const g = gateIndicatorHooks({ repo, sources: ['s', 'other'], maxAgeMs: MAX, enabled: async () => true, now: () => T0 });
    expect(await g.evidenceFresh()).toBe(false);
    expect(await g.evidence()).toBeNull();
  });
});

describe('feed loop: provider failure keeps the last snapshot', () => {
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

  const hosts = (n: number, prefix = 'h'): FeedResult['indicators'] =>
    Array.from({ length: n }, (_, i) => ({ kind: 'host', value: `${prefix}${i}.example`, severity: 'high' }));
  const full = (indicators: FeedResult['indicators']): FeedResult => ({
    indicators, assertions: [], retractedAdvisories: [], nextCursor: null, full: true, urlTemplate: 'https://feed.example/{id}',
  });

  /** A provider whose Nth call runs the Nth step; the last step repeats. */
  const scripted = (steps: ReadonlyArray<() => Promise<FeedResult>>): FeedProvider & { calls: () => number } => {
    let n = 0;
    return {
      source: 's',
      fetchFeed: async () => steps[Math.min(n++, steps.length - 1)]!(),
      calls: () => n,
    };
  };

  it('keeps revision 1 and its indicators when later fetches throw, rate-limit or return garbage', async () => {
    const provider = scripted([
      async () => full(hosts(10)),
      async () => { throw new Error('upstream 500'); },
      async () => { throw new RateLimitedError(60_000); },
      async () => { throw 'not an error'; },
    ]);
    const onPublished = vi.fn(async () => undefined);
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 5_000, holder: 'h', onPublished });

    await vi.advanceTimersByTimeAsync(0);
    expect(provider.calls()).toBe(1);
    expect(onPublished).toHaveBeenCalledTimes(1);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000); // throws
    await vi.advanceTimersByTimeAsync(5_000); // rate limited -> retry in a minute
    await vi.advanceTimersByTimeAsync(60_000); // non-Error throw
    expect(provider.calls()).toBeGreaterThanOrEqual(4);

    const cur = await repo.currentSnapshot('s');
    expect(cur?.revision).toBe(1);
    expect(await repo.listIndicators('s', 1)).toHaveLength(10);
    expect(onPublished).toHaveBeenCalledTimes(1);
    stop();
  });

  it('a failed run does not stop the loop: the next success publishes revision 2', async () => {
    const provider = scripted([
      async () => full(hosts(10)),
      async () => { throw new Error('flaky'); },
      async () => full(hosts(10)),
    ]);
    const onPublished = vi.fn(async () => undefined);
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 5_000, holder: 'h', onPublished });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(2);
    expect(onPublished).toHaveBeenCalledTimes(2);
    stop();
  });

  it('a throwing onPublished does not stop the loop or lose the snapshot', async () => {
    const provider = scripted([async () => full(hosts(10))]);
    const onPublished = vi.fn(async () => { throw new Error('guard re-eval failed'); });
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 5_000, holder: 'h', onPublished });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onPublished).toHaveBeenCalledTimes(2);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(2);
    stop();
  });

  it('the vanish guard aborts through the loop: no new revision and onPublished is not called', async () => {
    const provider = scripted([
      async () => full(hosts(20)),
      async () => full(hosts(10)), // 50% vanished
    ]);
    const onPublished = vi.fn(async () => undefined);
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 5_000, holder: 'h', onPublished });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(provider.calls()).toBeGreaterThanOrEqual(2);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(1);
    expect(await repo.listIndicators('s', 1)).toHaveLength(20);
    expect(onPublished).toHaveBeenCalledTimes(1);
    stop();
  });

  it('a list that stays shorter is published after three intervals, and old copies are deleted', async () => {
    const provider = scripted([
      async () => full(hosts(20)),
      async () => full(hosts(20)),
      async () => full(hosts(20)),
      async () => full(hosts(20)),
      async () => full(hosts(10)), // from now on half of it is gone
    ]);
    const stop = startFeedLoop({ repo, built: builtFeeds([provider]), intervalMs: 5_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(4);
    expect(raw.prepare('SELECT DISTINCT revision FROM dockwatch_indicators ORDER BY revision').all()).toEqual([{ revision: 2 }, { revision: 3 }, { revision: 4 }]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(4);
    await vi.advanceTimersByTimeAsync(6_000);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(5);
    expect(await repo.listIndicators('s', 5)).toHaveLength(10);
    stop();
  });

  it('looks again before the list in use gets too old, without waiting for the whole interval', async () => {
    const provider = scripted([async () => full(hosts(20)), async () => full(hosts(10))]);
    const stop = startFeedLoop({
      repo, built: builtFeeds([provider]), intervalMs: 12_000_000, holder: 'h', onPublished: async () => undefined, maxAgeOf: () => 24_000_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(12_000_000);
    expect(provider.calls()).toBe(2);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(1); // refused, although the next regular run would come too late
    await vi.advanceTimersByTimeAsync(9_601_000);
    expect(provider.calls()).toBe(3);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(2);
    stop();
  });

  it('two providers are independent: one failing does not block the other', async () => {
    const bad: FeedProvider = { source: 'bad', fetchFeed: async () => { throw new Error('down'); } };
    const good: FeedProvider = { source: 'good', fetchFeed: async () => full(hosts(3)) };
    const stop = startFeedLoop({ repo, built: builtFeeds([bad, good]), intervalMs: 5_000, holder: 'h', onPublished: async () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect(await repo.currentSnapshot('bad')).toBeNull();
    expect((await repo.currentSnapshot('good'))?.revision).toBe(1);
    stop();
  });
});

describe('runFeed vanish guard boundary', () => {
  let raw: Database.Database;
  let repo: ReturnType<typeof createDockwatchStore>;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
  });
  afterEach(() => raw.close());

  const hosts = (n: number): FeedResult['indicators'] =>
    Array.from({ length: n }, (_, i) => ({ kind: 'host', value: `h${i}.example`, severity: 'high' }));
  const feed = (indicators: FeedResult['indicators'], isFull = true): FeedProvider => ({
    source: 's',
    fetchFeed: async () => ({ indicators, assertions: [], retractedAdvisories: [], nextCursor: null, full: isFull, urlTemplate: 'u' }),
  });
  const run = (provider: FeedProvider, runId: string, extra: { maxVanishFraction?: number; sizeWindow?: readonly [number, number] } = {}) =>
    runFeed({ repo, provider, holder: 'h', now: () => 1_000, leaseTtlMs: 10_000, runId, ...extra });

  it('allows exactly the maximum vanish fraction and aborts one indicator beyond it', async () => {
    expect((await run(feed(hosts(100)), 'r1')).status).toBe('published');
    // 10 of 100 vanish == 10% -> not "more than" the limit
    expect((await run(feed(hosts(90)), 'r2')).status).toBe('published');
    // 90 -> 80 is 11.1% -> aborted
    const out = await run(feed(hosts(80)), 'r3');
    expect(out.status).toBe('aborted');
    expect((await repo.currentSnapshot('s'))?.revision).toBe(2);
  });

  it('first sync is never guarded, even when empty', async () => {
    expect((await run(feed([]), 'r1')).status).toBe('published');
  });

  it('an empty full feed over a non-empty snapshot is aborted and the snapshot is retained', async () => {
    await run(feed(hosts(5)), 'r1');
    const out = await run(feed([]), 'r2');
    expect(out.status).toBe('aborted');
    expect(await repo.listIndicators('s', 1)).toHaveLength(5);
    expect((await repo.currentSnapshot('s'))?.revision).toBe(1);
  });

  describe('a list that stays shorter', () => {
    const HOUR = 3_600_000;
    const at = (hours: number, provider: FeedProvider, runId: string, maxAgeMs = 24 * HOUR) =>
      runFeed({ repo, provider, holder: 'h', now: () => hours * HOUR, leaseTtlMs: 10_000, runId, intervalMs: HOUR, maxAgeMs });
    const details = async (): Promise<string[]> => (await repo.listRecentRuns(10)).map((r) => r.detail);

    it('is refused for three refreshes and then accepted', async () => {
      await at(0, feed(hosts(100)), 'r0');
      const first = await at(1, feed(hosts(50)), 'r1');
      expect(first).toEqual({
        status: 'aborted', retryAfterMs: 2 * HOUR + 1_000,
        reason: 'abort: 50 of 100 indicators vanished (> 10%), a list this short is accepted from 1970-01-01T03:00:01.000Z',
      });
      expect((await at(2, feed(hosts(50)), 'r2')).status).toBe('aborted');
      expect(await at(3, feed(hosts(50)), 'r3')).toEqual({ status: 'published', revision: 2 });
      expect(await repo.listIndicators('s', 2)).toHaveLength(50);
      expect((await details())[0]).toBe('revision 2, 50 of 100 indicators vanished and did not come back');
    });

    it('starts from the beginning when the source sent its full list in between', async () => {
      await at(0, feed(hosts(100)), 'r0');
      expect((await at(1, feed(hosts(50)), 'r1')).status).toBe('aborted');
      expect((await at(2, feed(hosts(100)), 'r2')).status).toBe('published');
      expect((await at(3, feed(hosts(50)), 'r3')).status).toBe('aborted');
      expect((await at(4, feed(hosts(50)), 'r4')).status).toBe('aborted');
      expect((await at(5, feed(hosts(50)), 'r5')).status).toBe('published');
    });

    it('is accepted before the list in use gets too old', async () => {
      await at(0, feed(hosts(100)), 'r0');
      expect(await at(1, feed(hosts(50)), 'r1', 2 * HOUR)).toMatchObject({ status: 'aborted', retryAfterMs: 0.8 * HOUR + 1_000 });
      expect((await at(1.81, feed(hosts(50)), 'r2', 2 * HOUR)).status).toBe('published');
    });

    it('is never accepted when it is empty', async () => {
      await at(0, feed(hosts(5)), 'r0');
      const out = await at(1_000, feed([]), 'r1');
      expect(out).toEqual({ status: 'aborted', reason: 'abort: 5 of 5 indicators vanished, an empty list is never accepted' });
      expect((await repo.currentSnapshot('s'))?.revision).toBe(1);
    });

    it('is accepted at once when the source has a new definition, unless it is empty', async () => {
      const version = (definition: string, n: number): FeedProvider => ({ ...feed(hosts(n)), definition });
      await at(0, version('1', 100), 'r0');
      expect((await at(1, version('1', 50), 'r1')).status).toBe('aborted');
      expect((await at(1, version('2', 0), 'r2')).status).toBe('aborted');
      expect((await at(1, version('2', 50), 'r3')).status).toBe('published');
      expect((await details())).toContain('revision 2, 50 of 100 indicators vanished with the new definition');
      expect((await at(2, version('2', 20), 'r4')).status).toBe('aborted'); // the same definition again
    });
  });

  it('honours a stricter maxVanishFraction', async () => {
    await run(feed(hosts(100)), 'r1');
    expect((await run(feed(hosts(97)), 'r2', { maxVanishFraction: 0.02 })).status).toBe('aborted');
  });

  it('growth is never a vanish, but a sizeWindow can still reject a full feed that balloons', async () => {
    await run(feed(hosts(10)), 'r1');
    expect((await run(feed(hosts(11)), 'r2')).status).toBe('published');
    const out = await run(feed(hosts(100)), 'r3', { sizeWindow: [0.5, 2] });
    expect(out.status).toBe('aborted');
    expect((await repo.currentSnapshot('s'))?.revision).toBe(2);
  });

  it('a delta run that adds nothing keeps every existing indicator', async () => {
    await run(feed(hosts(10)), 'r1');
    expect((await run(feed([], false), 'r2')).status).toBe('published');
    expect(await repo.listIndicators('s', 2)).toHaveLength(10);
  });

  it('records a download that failed, with the reason and how long it took', async () => {
    let clock = 1_000;
    const slow = (error: Error): FeedProvider => ({ source: 's', fetchFeed: async () => { clock += 4_000; throw error; } });
    const once = (provider: FeedProvider, runId: string, signal?: AbortSignal) =>
      runFeed({ repo, provider, holder: 'h', now: () => clock, leaseTtlMs: 10_000, runId, secrets: ['s3cr3t-key'], ...(signal ? { signal } : {}) });
    await once(slow(new Error('HTTP 500 for s3cr3t-key')), 'r1');
    await once(slow(new RateLimitedError(1_000)), 'r2');
    expect(await repo.listRecentRuns(10)).toEqual([
      { id: 'r2', source: 's', startedAt: 5_000, finishedAt: 9_000, status: 'failed', detail: 'rate limited' },
      { id: 'r1', source: 's', startedAt: 1_000, finishedAt: 5_000, status: 'failed', detail: 'HTTP 500 for [REDACTED]' },
    ]);
    // Neither a missing key nor a shutdown is a failure of the source.
    await once({ source: 's', fetchFeed: async () => { throw new FeedNotConfiguredError('no-auth-key'); } }, 'r3');
    const stopped = new AbortController();
    stopped.abort();
    await once(slow(new Error('never')), 'r4', stopped.signal);
    expect(await repo.listRecentRuns(10)).toHaveLength(2);
  });

  it('a failed run leaves the lease released so the next run can proceed', async () => {
    await run(feed(hosts(10)), 'r1');
    const boom: FeedProvider = { source: 's', fetchFeed: async () => { throw new Error('nope'); } };
    expect((await run(boom, 'r2')).status).toBe('failed');
    expect((await run(feed(hosts(10)), 'r3')).status).toBe('published');
  });
});
