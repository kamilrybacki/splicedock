import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createReplayProjectionStore } from '../../../src/services/database/adapters/replay-projection-store.js';
import type { Projection, ReplayProjectionRepository } from '../../../src/contracts/outbound/replay-projection.js';

const row = (phase: 'preview' | 'live', seq: number): Projection => ({
  tool: 't', phase, seq, kind: 'http', method: 'GET', target: 'https://x.test/a', bodyDigest: 'd'.repeat(64), bytes: 10,
});

describe('replay projection store (sqlite)', () => {
  let raw: Database.Database;
  let repo: ReplayProjectionRepository;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createReplayProjectionStore(db);
  });
  afterEach(() => raw.close());

  it('round-trips a run in phase/seq order and is idempotent', async () => {
    await repo.record('p', 'r1', [row('live', 0), row('preview', 0), row('preview', 1)], 100, 1000);
    await repo.record('p', 'r1', [row('preview', 0)], 100, 1000);
    const got = await repo.listByRun('p', 'r1', 200);
    expect(got.map(g => `${g.phase}:${g.seq}`)).toEqual(['preview:0', 'preview:1', 'live:0']);
  });

  it('hides expired rows and purges them', async () => {
    await repo.record('p', 'r1', [row('preview', 0)], 100, 1000);
    expect(await repo.listByRun('p', 'r1', 1100)).toEqual([]);
    expect(await repo.purgeExpired(1100)).toBe(1);
  });

  it('isolates runs by profile', async () => {
    await repo.record('a', 'r1', [row('preview', 0)], 100, 1000);
    expect(await repo.listByRun('b', 'r1', 200)).toEqual([]);
    expect(await repo.listByRun('a', 'r1', 200)).toHaveLength(1);
  });
});
