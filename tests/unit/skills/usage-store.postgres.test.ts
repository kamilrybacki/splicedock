// The upsert must merge on real Postgres too (CASE instead of a SQLite-only MAX(a, b),
// BIGINT columns). Runs only when SPLICEDOCK_TEST_PG_DSN points at a reachable server.

import { afterAll, describe, expect, it } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { TEST_PG_DSN, PG_SKIP_REASON, createIsolatedSchema, type IsolatedSchema } from '../../helpers/pg-test.js';

const schemas: IsolatedSchema[] = [];
afterAll(async () => { await Promise.all(schemas.map((s) => s.drop())); });

describe.skipIf(!TEST_PG_DSN)(TEST_PG_DSN ? 'skill usage store (Postgres)' : `skill usage store (Postgres) [skipped: ${PG_SKIP_REASON}]`, () => {
  it('sums two replicas into one bucket, keeps the newest last_ts, and returns numbers', async () => {
    const schema = await createIsolatedSchema(TEST_PG_DSN!);
    schemas.push(schema);
    const a = await SplicedockStore.open(schema.dsn);
    const b = await SplicedockStore.open(schema.dsn);
    try {
      const big = 1_765_530_900_000; // epoch ms: does not fit INTEGER
      await a.addSkillUsage([{ skill: 'alpha', profile: 'dev', hour: 490_000, reads: 2, last_ts: big }]);
      await b.addSkillUsage([{ skill: 'alpha', profile: 'dev', hour: 490_000, reads: 3, last_ts: big - 1000 }]);
      const rows = await a.listSkillUsage(0);
      expect(rows).toEqual([{ skill: 'alpha', profile: 'dev', hour: 490_000, reads: 5, last_ts: big }]);
      await a.pruneSkillUsage(490_001);
      expect(await a.listSkillUsage(0)).toEqual([]);
    } finally {
      await a.close?.();
      await b.close?.();
    }
  });
});
