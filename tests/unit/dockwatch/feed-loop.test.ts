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
});
