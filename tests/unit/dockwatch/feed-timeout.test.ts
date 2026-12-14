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
});
