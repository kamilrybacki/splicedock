import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import type { DockwatchRepository, PublishInput } from '../../../src/contracts/outbound/dockwatch.js';

const pub = (over: Partial<PublishInput> = {}): PublishInput => ({
  source: 'osv', holder: 'a', runId: 'r1', now: 10,
  indicators: [{ kind: 'package', value: 'npm:evil@1', severity: 'critical' }],
  assertions: [{ advisoryId: 'MAL-1', packageKey: 'npm:evil', withdrawn: false }],
  ...over,
});

describe('dockwatch store (sqlite)', () => {
  let raw: Database.Database;
  let repo: DockwatchRepository;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
  });
  afterEach(() => raw.close());

  it('lease is exclusive, renewable by the holder, and takeable after expiry', async () => {
    expect(await repo.acquireLease('osv', 'a', 100, 0)).toBe(true);
    expect(await repo.acquireLease('osv', 'b', 100, 50)).toBe(false);
    expect(await repo.acquireLease('osv', 'a', 100, 60)).toBe(true);
    expect(await repo.acquireLease('osv', 'b', 100, 159)).toBe(false);
    expect(await repo.acquireLease('osv', 'b', 100, 160)).toBe(true);
    expect(await repo.acquireLease('urlhaus', 'b', 100, 0)).toBe(true);
  });

  it('publishSnapshot bulk-inserts across chunk boundaries, drops duplicates and keeps every distinct row', async () => {
    await repo.acquireLease('osv', 'a', 1000, 0);
    const n = 2500;
    const indicators = Array.from({ length: n }, (_, i) => ({ kind: 'host', value: `h${i}.example`, severity: 'high' }));
    const assertions = Array.from({ length: n }, (_, i) => ({ advisoryId: `MAL-${i}`, packageKey: `npm:p${i}`, withdrawn: i % 2 === 0 }));
    const snap = await repo.publishSnapshot(pub({ indicators: [...indicators, ...indicators.slice(0, 300)], assertions: [...assertions, ...assertions.slice(0, 300)] }), 1000);
    expect(snap?.revision).toBe(1);
    expect(await repo.listIndicators('osv', 1)).toHaveLength(n);
    const stored = await repo.listAssertions('osv', 1);
    expect(stored).toHaveLength(n);
    expect(stored.filter((a) => a.withdrawn)).toHaveLength(n / 2);
  });

  it('findIndicators returns only matching (kind, value) rows at the given revision', async () => {
    await repo.acquireLease('osv', 'a', 1000, 0);
    await repo.publishSnapshot(pub({ indicators: [
      { kind: 'host', value: 'evil.example', severity: 'high' },
      { kind: 'host', value: 'other.example', severity: 'high' },
      { kind: 'package', value: 'npm:evil@1', severity: 'critical' },
    ] }), 1000);
    expect(await repo.findIndicators('osv', 1, 'host', ['evil.example', 'nope.example'])).toEqual([
      { kind: 'host', value: 'evil.example', severity: 'high' },
    ]);
    expect(await repo.findIndicators('osv', 1, 'host', [])).toEqual([]);
    expect(await repo.findIndicators('osv', 2, 'host', ['evil.example'])).toEqual([]);
    const many = Array.from({ length: 1200 }, (_, i) => `x${i}.example`);
    expect(await repo.findIndicators('osv', 1, 'host', [...many, 'other.example'])).toHaveLength(1);
  });

  it('release frees the lease only for its holder', async () => {
    await repo.acquireLease('osv', 'a', 100, 0);
    await repo.releaseLease('osv', 'b');
    expect(await repo.acquireLease('osv', 'b', 100, 1)).toBe(false);
    await repo.releaseLease('osv', 'a');
    expect(await repo.acquireLease('osv', 'b', 100, 2)).toBe(true);
  });

  it('publishes atomically with rising revisions', async () => {
    await repo.acquireLease('osv', 'a', 1000, 0);
    const s1 = await repo.publishSnapshot(pub(), 1000);
    const s2 = await repo.publishSnapshot(pub({ runId: 'r2', now: 20, indicators: [] }), 1000);
    expect([s1?.revision, s2?.revision]).toEqual([1, 2]);
    expect(await repo.listIndicators('osv', 1)).toHaveLength(1);
    expect(await repo.listIndicators('osv', 2)).toHaveLength(0);
    expect(await repo.listAssertions('osv', 1)).toEqual([{ advisoryId: 'MAL-1', packageKey: 'npm:evil', withdrawn: false }]);
    expect((await repo.currentSnapshot('osv'))?.revision).toBe(2);
  });

  it('refuses to publish without a live lease and leaves the old snapshot', async () => {
    await repo.acquireLease('osv', 'a', 1000, 0);
    await repo.publishSnapshot(pub(), 1000);
    expect(await repo.publishSnapshot(pub({ holder: 'b', now: 20 }), 1000)).toBeNull();
    expect(await repo.publishSnapshot(pub({ now: 5000 }), 1000)).toBeNull(); // expired
    expect((await repo.currentSnapshot('osv'))?.revision).toBe(1);
  });

  it('a failure mid-publish rolls back and keeps the old snapshot', async () => {
    await repo.acquireLease('osv', 'a', 1000, 0);
    await repo.publishSnapshot(pub(), 1000);
    const bad = pub({ now: 20, indicators: [{ kind: 'k', value: 'v', severity: null as unknown as string }] });
    await expect(repo.publishSnapshot(bad, 1000)).rejects.toThrow();
    expect((await repo.currentSnapshot('osv'))?.revision).toBe(1);
    expect(await repo.changesSince('osv', 0, 10)).toHaveLength(1);
  });

  it('change log replays idempotently from a checkpoint', async () => {
    await repo.acquireLease('osv', 'a', 1000, 0);
    for (let i = 0; i < 3; i++) await repo.publishSnapshot(pub({ now: 10 + i }), 1000);
    const first = await repo.changesSince('osv', 0, 10);
    expect(first.map((c) => c.revision)).toEqual([1, 2, 3]);
    expect(await repo.changesSince('osv', 0, 10)).toEqual(first);
    expect((await repo.changesSince('osv', 2, 10)).map((c) => c.revision)).toEqual([3]);
  });

  it('prunes old snapshots but keeps the change log and the newest', async () => {
    await repo.acquireLease('osv', 'a', 1000, 0);
    for (let i = 0; i < 4; i++) await repo.publishSnapshot(pub({ now: 10 + i }), 1000);
    expect(await repo.pruneSnapshots('osv', 2)).toBe(2);
    expect(await repo.listIndicators('osv', 1)).toHaveLength(0);
    expect(await repo.listIndicators('osv', 4)).toHaveLength(1);
    expect((await repo.currentSnapshot('osv'))?.revision).toBe(4);
    expect(await repo.changesSince('osv', 0, 10)).toHaveLength(4);
    expect(await repo.pruneSnapshots('none', 2)).toBe(0);
  });

  it('tracks runs without storing credentials', async () => {
    await repo.startRun({ id: 'r', source: 'urlhaus', startedAt: 1, urlTemplate: 'https://x/{key}/f.csv' });
    await repo.finishRun('r', 'failed', 'HTTP 429', 2);
    expect(raw.prepare('SELECT status, url_template FROM dockwatch_feed_runs').get()).toEqual({
      status: 'failed', url_template: 'https://x/{key}/f.csv',
    });
  });

  it('metadata cache honours expiry', async () => {
    await repo.putMetadata('k', '{"a":1}', 1, 100);
    expect(await repo.getMetadata('k', 99)).toBe('{"a":1}');
    expect(await repo.getMetadata('k', 100)).toBeNull();
    expect(await repo.getMetadata('absent', 1)).toBeNull();
  });
});
