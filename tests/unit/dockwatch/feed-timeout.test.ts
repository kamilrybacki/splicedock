import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { runFeed } from '../../../src/services/dockwatch/index.js';
import type { FeedProvider } from '../../../src/contracts/outbound/dockwatch/provider.js';

describe('runFeed fetch deadline', () => {
  let raw: Database.Database;
  let repo: ReturnType<typeof createDockwatchStore>;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
  });
  afterEach(() => raw.close());
  const base = { holder: 'h', leaseTtlMs: 10_000, now: () => 1000 };

  it('hands the provider a signal that is live during the fetch and aborts at the deadline', async () => {
    let seen: AbortSignal | undefined;
    let abortedAtStart: boolean | undefined;
    const provider: FeedProvider = {
      source: 's',
      fetchFeed: (req) => new Promise((_, reject) => {
        seen = req.signal;
        abortedAtStart = req.signal?.aborted;
        req.signal?.addEventListener('abort', () => reject(new Error('signal fired')));
      }),
    };
    const out = await runFeed({ repo, provider, runId: 'r0', ...base, fetchTimeoutMs: 25 });
    expect(abortedAtStart).toBe(false);
    expect(seen?.aborted).toBe(true);
    expect(out).toMatchObject({ status: 'failed' });
  });

  it('a fetch that never settles (ignores the signal) fails at the deadline with a fixed message and frees the lease', async () => {
    const provider: FeedProvider = { source: 's', fetchFeed: () => new Promise(() => undefined) };
    const started = Date.now();
    const out = await runFeed({ repo, provider, runId: 'r1', ...base, fetchTimeoutMs: 40 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(out).toEqual({ status: 'failed', reason: 'feed fetch timed out after 40ms' });
    expect(await repo.acquireLease('s', 'other', 10_000, 1000)).toBe(true);
  });
  describe('no result is published once the run is aborted or past its deadline', () => {
    const feed = { full: true, indicators: [{ kind: 'host', value: 'evil.example', severity: 'high' }], assertions: [], retractedAdvisories: [], nextCursor: null, urlTemplate: 'https://x/{cursor}' } as never;
    const spied = () => {
      const published: unknown[] = [];
      const spy = { ...repo, publishSnapshot: async (...a: Parameters<typeof repo.publishSnapshot>) => { published.push(a); return repo.publishSnapshot(...a); } };
      return { spy, published };
    };

    it('does not call the provider when the signal is already aborted', async () => {
      const { spy, published } = spied();
      let calls = 0;
      const provider: FeedProvider = { source: 's', fetchFeed: async () => { calls += 1; return feed; } };
      const ac = new AbortController();
      ac.abort();
      const out = await runFeed({ repo: spy, provider, runId: 'p0', ...base, signal: ac.signal });
      expect(calls).toBe(0);
      expect(published).toEqual([]);
      expect(out).toEqual({ status: 'failed', reason: 'feed fetch aborted' });
      expect(await repo.currentSnapshot('s')).toBeNull();
      expect(await repo.acquireLease('s', 'other', 10_000, 1000)).toBe(true);
    });

    it('does not publish a result the provider returns after the deadline elapsed', async () => {
      const { spy, published } = spied();
      // Busy loop: the deadline timer cannot fire while the thread is spinning, so only a
      // timestamp check after the provider resolves can notice the deadline has passed.
      const provider: FeedProvider = {
        source: 's',
        fetchFeed: async () => { const end = Date.now() + 50; while (Date.now() < end) { /* spin */ } return feed; },
      };
      const out = await runFeed({ repo: spy, provider, runId: 'p1', ...base, fetchTimeoutMs: 5 });
      expect(published).toEqual([]);
      expect(out).toEqual({ status: 'failed', reason: 'feed fetch timed out after 5ms' });
      expect(await repo.currentSnapshot('s')).toBeNull();
      expect(await repo.acquireLease('s', 'other', 10_000, 1000)).toBe(true);
    });

    it('does not publish a result that resolves after the loop signal aborted', async () => {
      const { spy, published } = spied();
      const ac = new AbortController();
      // Ignores the signal and resolves normally, but the abort happened first.
      const provider: FeedProvider = { source: 's', fetchFeed: async () => { ac.abort(); return feed; } };
      const out = await runFeed({ repo: spy, provider, runId: 'p2', ...base, signal: ac.signal });
      expect(published).toEqual([]);
      expect(out).toEqual({ status: 'failed', reason: 'feed fetch aborted' });
    });

    it('still publishes a result that arrives inside the deadline', async () => {
      const { spy, published } = spied();
      const provider: FeedProvider = { source: 's', fetchFeed: async () => feed };
      const out = await runFeed({ repo: spy, provider, runId: 'p3', ...base, fetchTimeoutMs: 5_000 });
      expect(out.status).toBe('published');
      expect(published).toHaveLength(1);
    });
  });
});
