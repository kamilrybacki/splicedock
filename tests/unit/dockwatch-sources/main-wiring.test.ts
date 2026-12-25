import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../src/common/logger.js';
import type { FeedProvider } from '../../../src/contracts/outbound/dockwatch/provider.js';
import { startFeedLoop } from '../../../src/dockwatch-feeds.js';
import { connectCustomSourceFeeds } from '../../../src/dockwatch-sources-admin.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { sqliteDb } from '../../helpers/sqlite.js';

const provider = (source: string): FeedProvider => ({
  source,
  fetchFeed: async () => ({
    indicators: [], assertions: [], retractedAdvisories: [], nextCursor: null, full: true, urlTemplate: '',
  }),
});

afterEach(() => { vi.useRealTimers(); });

describe('custom source feed wiring', () => {
  it('applies boot providers, picks up replica changes, and stops polling', async () => {
    vi.useFakeTimers();
    const builtin = provider('certpl:hosts');
    const first = provider('custom:first');
    const second = provider('custom:second');
    let custom = [first];
    const reconcile = vi.fn<() => Promise<{ changed: boolean }>>()
      .mockResolvedValueOnce({ changed: false })
      .mockImplementationOnce(async () => {
        custom = [second];
        return { changed: true };
      });
    const applyProviders = vi.fn();
    const wiring = connectCustomSourceFeeds({ reconcile, providers: () => custom }, [builtin], applyProviders);
    expect(applyProviders).toHaveBeenLastCalledWith([builtin, first]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(applyProviders).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(applyProviders).toHaveBeenLastCalledWith([builtin, second]);
    wiring.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reconcile).toHaveBeenCalledTimes(2);
  });

  it('serializes an admin change behind polling and reapplies even when unchanged', async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<{ changed: boolean }>();
    const reconcile = vi.fn<() => Promise<{ changed: boolean }>>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ changed: false });
    const applyProviders = vi.fn();
    const wiring = connectCustomSourceFeeds({ reconcile, providers: () => [] }, [], applyProviders);
    await vi.advanceTimersByTimeAsync(30_000);
    const changed = wiring.onChanged();
    expect(reconcile).toHaveBeenCalledTimes(1);
    pending.resolve({ changed: false });
    await changed;
    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(applyProviders).toHaveBeenCalledTimes(2);
    wiring.stop();
  });

  it('checks the admitted servers again after every change, and only then', async () => {
    vi.useFakeTimers();
    const reconcile = vi.fn<() => Promise<{ changed: boolean }>>()
      .mockResolvedValueOnce({ changed: false })
      .mockResolvedValueOnce({ changed: true })
      .mockResolvedValue({ changed: true });
    const reassess = vi.fn(async () => { throw new Error('upstream down'); });
    const wiring = connectCustomSourceFeeds({ reconcile, providers: () => [] }, [], vi.fn(), reassess);
    await wiring.onChanged();
    expect(reassess).not.toHaveBeenCalled();
    await wiring.onChanged();
    expect(reassess).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000); // a change made on another replica
    expect(reassess).toHaveBeenCalledTimes(2);
    wiring.stop();
  });

  it('answers a change without waiting for the servers to be checked', async () => {
    const reconcile = vi.fn(async () => ({ changed: true }));
    const reassess = vi.fn(() => new Promise<void>(() => undefined)); // an upstream that never answers
    const wiring = connectCustomSourceFeeds({ reconcile, providers: () => [] }, [], vi.fn(), reassess);
    await wiring.onChanged();
    await wiring.onChanged();
    expect(reassess).toHaveBeenCalledTimes(2);
    wiring.stop();
  });

  it('keeps an untrusted custom provider failure out of feed loop logs', async () => {
    vi.useFakeTimers();
    const raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const custom: FeedProvider = {
      source: 'custom:bad-feed',
      fetchFeed: async () => { throw new Error('untrusted feed contents'); },
    };
    const stop = startFeedLoop({
      repo: createDockwatchStore(db), holder: 'test', intervalMs: 60_000,
      built: { providers: [custom], secrets: [], configured: async () => true },
      onPublished: async () => {},
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(warn).toHaveBeenCalledWith('dockwatch feed run did not publish', {
        source: custom.source, status: 'failed', reason: 'Custom source fetch or processing failed',
      });
    } finally {
      stop();
      warn.mockRestore();
      raw.close();
    }
  });
});
