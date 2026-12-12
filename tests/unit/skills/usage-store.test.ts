// skill_usage persistence: additive per-hour buckets shared by every replica.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';

const HOUR = 3_600_000;

describe('skill usage store', () => {
  let store: SplicedockStore;
  beforeEach(async () => { store = await SplicedockStore.open(':memory:'); });
  afterEach(async () => { await store.close?.(); });

  it('adds deltas from two writers into the same bucket', async () => {
    await store.addSkillUsage([{ skill: 'alpha', profile: 'dev', hour: 100, reads: 2, last_ts: 100 * HOUR + 5 }]);
    await store.addSkillUsage([{ skill: 'alpha', profile: 'dev', hour: 100, reads: 3, last_ts: 100 * HOUR + 9 }]);
    const rows = await store.listSkillUsage(0);
    expect(rows).toEqual([{ skill: 'alpha', profile: 'dev', hour: 100, reads: 5, last_ts: 100 * HOUR + 9 }]);
  });

  it('keeps the newest last_ts when an older delta arrives later', async () => {
    await store.addSkillUsage([{ skill: 'a', profile: 'p', hour: 1, reads: 1, last_ts: 900 }]);
    await store.addSkillUsage([{ skill: 'a', profile: 'p', hour: 1, reads: 1, last_ts: 100 }]);
    expect((await store.listSkillUsage(0))[0]).toMatchObject({ reads: 2, last_ts: 900 });
  });

  it('lists only buckets at or after sinceHour', async () => {
    await store.addSkillUsage([
      { skill: 'a', profile: 'p', hour: 10, reads: 1, last_ts: 1 },
      { skill: 'a', profile: 'p', hour: 20, reads: 1, last_ts: 2 },
    ]);
    expect((await store.listSkillUsage(15)).map((r) => r.hour)).toEqual([20]);
  });

  it('prunes buckets older than the retention hour', async () => {
    await store.addSkillUsage([
      { skill: 'a', profile: 'p', hour: 10, reads: 1, last_ts: 1 },
      { skill: 'a', profile: 'p', hour: 20, reads: 1, last_ts: 2 },
    ]);
    await store.pruneSkillUsage(15);
    expect((await store.listSkillUsage(0)).map((r) => r.hour)).toEqual([20]);
  });

  it('is a no-op for an empty batch', async () => {
    await store.addSkillUsage([]);
    expect(await store.listSkillUsage(0)).toEqual([]);
  });
});

describe('skill usage store: node-postgres row shapes', () => {
  it('coerces BIGINT columns that arrive as strings into numbers', async () => {
    const { listSkillUsage } = await import('../../../src/services/database/adapters/skill-usage-store.js');
    const fakeDb = {
      prepare: () => ({
        all: async () => [{ skill: 'alpha', profile: 'dev', hour: '490000', reads: '42', last_ts: '1765530900000' }],
      }),
    };
    const rows = await listSkillUsage(fakeDb as never, 0);
    expect(rows).toEqual([{ skill: 'alpha', profile: 'dev', hour: 490000, reads: 42, last_ts: 1765530900000 }]);
    expect(typeof rows[0]?.reads).toBe('number');
  });
});
